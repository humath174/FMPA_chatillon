// Application FMPA – logique serveur (utilisée par Netlify Functions et par le serveur local).
// Données stockées dans PostgreSQL (Supabase).
const express = require('express');
const crypto = require('crypto');
const ExcelJS = require('exceljs');
const QRCode = require('qrcode');
const db = require('./db');
// PDF et mail chargés seulement quand on s'en sert : un problème de ces modules ne bloque jamais le reste de l'application
const fichePdf = (f) => require('./fichePdf').fichePdf(f);
const envoyerFiche = (f) => require('./mail').envoyerFiche(f);
const mailConfigure = () => { try { return require('./mail').mailConfigure(); } catch (e) { return 'ERREUR : ' + e.message; } };
const destinataires = () => { try { return require('./mail').destinataires(); } catch { return ''; } };

const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || 'pompiers').trim().replace(/^["']|["']$/g, '');
const SESSION_MS = 12 * 60 * 60 * 1000;

const STATUTS = {
  present: 'Présent (FMPA faite)',
  absent: 'Absent',
  autre: 'Autre',
};
// Complément possible uniquement pour un agent présent
const SERVICES = { garde: 'Garde', astreinte: 'Astreinte', autre: 'Autre' };
const STATUT_COURT = { present: 'P', absent: 'A', autre: 'X' };
const COULEURS = { present: 'FFC6EFCE', absent: 'FFFFC7CE', garde: 'FFFFEB9C', autre: 'FFD9E1F2' };

const LIBRE = 'libre'; // manœuvre sans équipe
const uid = () => crypto.randomBytes(6).toString('hex');
const clean = (v, max = 200) => String(v ?? '').trim().slice(0, max);
// Ordre des grades (du plus haut au plus bas) ; grades inconnus à la fin
const ORDRE_GRADES = ['CNE', 'LTN', 'ADC', 'ADJ', 'SCH', 'SGT', 'CCH', 'CPL', 'SAP1', 'SAP2', 'MSP', 'INF'];
const ALIAS_GRADES = { CAPITAINE: 'CNE', LIEUTENANT: 'LTN', LT: 'LTN', ADJUDANTCHEF: 'ADC', ADJUDANT: 'ADJ', SERGENTCHEF: 'SCH', SERGENT: 'SGT',
  CAPORALCHEF: 'CCH', CAPORAL: 'CPL', SAPEUR1: 'SAP1', SAPEUR2: 'SAP2', SAPEUR: 'SAP2', SAP: 'SAP2', '1CL': 'SAP1', '2CL': 'SAP2', INFP: 'INF', INFIRMIER: 'INF', INFIRMIERE: 'INF' };
const rangGrade = (g) => {
  const k = String(g || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const i = ORDRE_GRADES.indexOf(ALIAS_GRADES[k] || k);
  return i < 0 ? ORDRE_GRADES.length : i;
};
const gradeSaisi = (g) => (/^infp$|^infirmi[eè]re?$/i.test(String(g).trim()) ? 'INF' : g);
const sortAgents = (a, b) => rangGrade(a.grade) - rangGrade(b.grade) || a.nom.localeCompare(b.nom, 'fr') || a.prenom.localeCompare(b.prenom, 'fr');
const sortEquipes = (a, b) => a.nom.localeCompare(b.nom, 'fr', { numeric: true });
const frDate = (d) => d.split('-').reverse().join('/');

// Heures d'intervention (HH:MM)
const HEURE = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutes = (h) => { const [a, b] = h.split(':').map(Number); return a * 60 + b; };
const dureeMin = (i) => { let d = minutes(i.fin) - minutes(i.debut); if (d < 0) d += 1440; return d; }; // passe minuit
const fmtDuree = (m) => (m >= 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}` : `${m} min`);
// anciennes saisies : statut "garde" => présent + garde
function normaliser(l) {
  const base = { ...l, interventions: l.interventions || [], precision: l.precision || '' };
  if (base.statut === 'garde') return { ...base, statut: 'present', service: l.service || 'garde' };
  return { ...base, service: l.service === 'dispo' ? 'astreinte' : l.service || '' };
}

// ---------- Authentification sans état (jeton signé, compatible serverless) ----------
const cle = () => crypto.createHash('sha256').update('fmpa:' + (process.env.SESSION_SECRET || '') + ':' + ADMIN_PASSWORD).digest();
const signer = (exp) => crypto.createHmac('sha256', cle()).update(String(exp)).digest('hex');

function creerJeton() {
  const exp = Date.now() + SESSION_MS;
  return `${exp}.${signer(exp)}`;
}
function jetonValide(t) {
  const [exp, sig] = String(t || '').split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const attendu = Buffer.from(signer(exp));
  const recu = Buffer.from(sig);
  return attendu.length === recu.length && crypto.timingSafeEqual(attendu, recu);
}
function getCookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp('(?:^|; )' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}
function requireAdmin(req, res, next) {
  if (!jetonValide(getCookie(req, 'fmpa_admin'))) return res.status(401).json({ error: 'Non connecté' });
  next();
}
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
const estHttps = (req) => req.secure || (req.headers['x-forwarded-proto'] || '').startsWith('https');

// ---------- Accès aux données ----------
async function listeEquipes() {
  const { rows } = await db.query('select id, nom from equipes');
  return rows.sort(sortEquipes);
}
async function listeAgents() {
  const { rows } = await db.query(
    `select a.id, a.grade, a.nom, a.prenom, a.equipe_id as "equipeId", coalesce(e.nom, '—') as equipe
       from agents a left join equipes e on e.id = a.equipe_id`
  );
  return rows.sort(sortAgents);
}
async function listeFmpa(q) {
  const cond = [];
  const params = [];
  if (q.from) { params.push(q.from); cond.push(`date >= $${params.length}`); }
  if (q.to) { params.push(q.to); cond.push(`date <= $${params.length}`); }
  if (q.equipe) { params.push(q.equipe); cond.push(`equipe_id = $${params.length}`); }
  if (q.id) { params.push(q.id); cond.push(`id = $${params.length}`); }
  const { rows } = await db.query(
    `select id, date, equipe_id as "equipeId", equipe, theme, responsable, formateur2, duree, heure_debut as "heureDebut", heure_fin as "heureFin", formateurs, created_at as "createdAt", lignes
       from fmpa ${cond.length ? 'where ' + cond.join(' and ') : ''}
      order by date desc, created_at desc`,
    params
  );
  return rows.map((r) => ({
    ...r,
    formateurs: (r.formateurs && r.formateurs.length ? r.formateurs : [r.responsable, r.formateur2]).filter(Boolean),
    createdAt: new Date(r.createdAt).toISOString(),
    lignes: r.lignes.map(normaliser),
  }));
}

// petite aide : transforme une fonction async en route Express qui renvoie les erreurs proprement
const h = (fn) => (req, res, next) =>
  fn(req, res, next).catch((e) => {
    console.error(e);
    if (!res.headersSent) res.status(e.status || 500).json({ error: e.status ? e.message : 'Erreur serveur (base de données ?)' });
  });
const erreur = (status, message) => Object.assign(new Error(message), { status });

// ---------- Routes ----------
const r = express.Router();
r.use(express.json({ limit: '1mb' }));
r.use((req, res, next) => (/^\/(diagnostic|admin\/(login|logout|check))$/.test(req.path) ? next() : db.pret().then(() => next(), (e) => { console.error(e); res.status(500).json({ error: 'Base de données inaccessible' }); })));
r.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

// --- Public (saisie) ---
r.get('/equipes', h(async (req, res) => res.json(await listeEquipes())));
r.get('/agents', h(async (req, res) => res.json(await listeAgents())));

r.post('/fmpa', h(async (req, res) => {
  const b = req.body || {};
  const equipes = await listeEquipes();
  const agents = await listeAgents();
  const equipe = b.equipeId === LIBRE ? { id: LIBRE, nom: 'Sans équipe' } : equipes.find((e) => e.id === b.equipeId);
  if (!equipe) throw erreur(400, 'Équipe inconnue');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) throw erreur(400, 'Date invalide');
  if (!clean(b.theme)) throw erreur(400, 'Nom de la FMPA requis');
  const heureDebut = clean(b.heureDebut, 5);
  const heureFin = clean(b.heureFin, 5);
  if ((heureDebut || heureFin) && !(HEURE.test(heureDebut) && HEURE.test(heureFin)))
    throw erreur(400, "Indiquez l'heure de début et l'heure de fin de la FMPA");
  const formateurs = (Array.isArray(b.formateurs) ? b.formateurs : []).map((x) => clean(x, 100)).filter(Boolean).slice(0, 10);
  const duree = heureDebut ? fmtDuree(dureeMin({ debut: heureDebut, fin: heureFin })) : '';
  if (!Array.isArray(b.lignes) || !b.lignes.length) throw erreur(400, 'Aucun agent');

  const vus = new Set();
  const lignes = [];
  for (const l of b.lignes) {
    const ag = agents.find((a) => a.id === l.agentId);
    if (!ag || vus.has(ag.id)) continue;
    if (!STATUTS[l.statut]) throw erreur(400, `Statut manquant pour ${ag.nom} ${ag.prenom}`);
    vus.add(ag.id);
    // Garde / dispo + heures d'intervention : seulement pour un agent présent
    let service = '';
    let precision = '';
    const interventions = [];
    if (l.statut === 'present' && SERVICES[l.service]) {
      service = l.service;
      if (service === 'autre') precision = clean(l.precision, 80);
      for (const it of service === 'autre' ? [] : Array.isArray(l.interventions) ? l.interventions.slice(0, 20) : []) {
        if (!it || (!it.debut && !it.fin)) continue;
        if (!HEURE.test(it.debut || '') || !HEURE.test(it.fin || ''))
          throw erreur(400, `Heures d'intervention invalides pour ${ag.nom} ${ag.prenom}`);
        interventions.push({ debut: it.debut, fin: it.fin });
      }
    }
    lignes.push({
      agentId: ag.id, grade: ag.grade, nom: ag.nom, prenom: ag.prenom,
      equipeOrigine: ag.equipe, renfort: equipe.id !== LIBRE && ag.equipeId !== equipe.id,
      statut: l.statut, service, precision, interventions, commentaire: clean(l.commentaire),
    });
  }
  if (!lignes.length) throw erreur(400, 'Aucun agent valide');
  const id = uid();
  await db.query(
    `insert into fmpa (id, date, equipe_id, equipe, theme, responsable, formateur2, duree, heure_debut, heure_fin, formateurs, lignes)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, b.date, equipe.id, equipe.nom, clean(b.theme), formateurs[0] || '', formateurs[1] || '', duree, heureDebut, heureFin,
      JSON.stringify(formateurs), JSON.stringify(lignes)]
  );
  // Envoi de la fiche PDF par mail (une erreur d'envoi n'empêche pas l'enregistrement)
  let mail;
  try { mail = await envoyerFicheId(id); } catch (e) { console.error('Envoi du mail impossible :', e.message); mail = 'erreur'; }
  res.json({ ok: true, id, mail });
}));

// ---------- Fiche PDF et mail ----------
async function fmpaPourFiche(id) {
  const [f] = await listeFmpa({ id });
  if (!f) throw erreur(404, 'FMPA introuvable');
  return { ...f, lignes: f.lignes.slice().sort(sortAgents) };
}
const envoyerFicheId = async (id) => envoyerFiche(await fmpaPourFiche(id));

r.get('/admin/fiche-pdf/:id', requireAdmin, h(async (req, res) => {
  const f = await fmpaPourFiche(req.params.id);
  const nom = `Fiche_FMPA_${f.date}_${f.theme}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '_').slice(0, 80) + '.pdf';
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${nom}"`);
  res.send(await fichePdf(f));
}));
r.post('/admin/fmpa/:id/mail', requireAdmin, h(async (req, res) => {
  let etat;
  try { etat = await envoyerFicheId(req.params.id); } catch (e) {
    if (e.status) throw e;
    throw erreur(502, "Envoi impossible : " + String(e.message).slice(0, 200));
  }
  if (etat === 'non_configure') throw erreur(400, "L'envoi de mail n'est pas configuré (variables SMTP_HOST, SMTP_USER, SMTP_PASS sur Netlify).");
  res.json({ ok: true, to: destinataires() });
}));

// ---------- Programme annuel et suivi ----------
const MOIS = /^\d{4}-(0[1-9]|1[0-2])$/;
const normTheme = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// une FMPA correspond au thème programmé si les noms sont identiques (ou l'un contient l'autre), sans tenir compte des accents/majuscules
const memeTheme = (a, b) => { const x = normTheme(a); const y = normTheme(b); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };
const aujourdhuiParis = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

async function lireProgramme(debut, fin) {
  const { rows } = await db.query('select mois, equipe_id as "equipeId", theme from programme where mois >= $1 and mois <= $2 order by mois', [debut, fin]);
  return rows;
}

r.get('/programme', h(async (req, res) => {
  const mois = String(req.query.mois || '');
  if (!MOIS.test(mois)) throw erreur(400, 'Mois invalide');
  res.json(await lireProgramme(mois, mois));
}));

r.get('/admin/programme', requireAdmin, h(async (req, res) => {
  const annee = /^\d{4}$/.test(req.query.annee || '') ? req.query.annee : aujourdhuiParis().slice(0, 4);
  res.json(await lireProgramme(`${annee}-01`, `${annee}-12`));
}));

// { mois, equipeId | equipeId: 'toutes', theme } ; thème vide = suppression
r.put('/admin/programme', requireAdmin, h(async (req, res) => {
  const b = req.body || {};
  if (!MOIS.test(b.mois || '')) throw erreur(400, 'Mois invalide');
  const theme = clean(b.theme, 200);
  const equipes = await listeEquipes();
  const cibles = b.equipeId === 'toutes' ? equipes.map((e) => e.id) : equipes.filter((e) => e.id === b.equipeId).map((e) => e.id);
  if (!cibles.length) throw erreur(400, 'Équipe inconnue');
  for (const id of cibles) {
    if (theme) {
      await db.query(`insert into programme (mois, equipe_id, theme) values ($1,$2,$3)
        on conflict (mois, equipe_id) do update set theme = excluded.theme`, [b.mois, id, theme]);
    } else {
      await db.query('delete from programme where mois = $1 and equipe_id = $2', [b.mois, id]);
    }
  }
  res.json({ ok: true });
}));

// Suivi : pour chaque mois, chaque équipe et chaque agent, la FMPA programmée est-elle faite ?
// statut : fait | retard (mois passé) | encours (mois actuel) | avenir | aucun (pas de thème programmé)
r.get('/admin/suivi', requireAdmin, h(async (req, res) => {
  const auj = aujourdhuiParis();
  const moisCourant = auj.slice(0, 7);
  const annee = /^\d{4}$/.test(req.query.annee || '') ? req.query.annee : auj.slice(0, 4);
  const listeMois = Array.from({ length: 12 }, (_, i) => `${annee}-${String(i + 1).padStart(2, '0')}`);
  const [equipes, agents, prog, fmpas] = await Promise.all([
    listeEquipes(), listeAgents(), lireProgramme(`${annee}-01`, `${annee}-12`),
    listeFmpa({ from: `${annee}-01-01`, to: `${annee}-12-31` }),
  ]);
  const theme = {}; // mois -> equipeId -> thème
  prog.forEach((p) => ((theme[p.mois] ||= {})[p.equipeId] = p.theme));
  const chrono = fmpas.slice().sort((a, b) => a.date.localeCompare(b.date));
  const nonFait = (m) => (m < moisCourant ? 'retard' : m === moisCourant ? 'encours' : 'avenir');

  const equipesSuivi = equipes.map((e) => ({
    id: e.id, nom: e.nom,
    mois: Object.fromEntries(listeMois.map((m) => {
      const t = theme[m]?.[e.id];
      if (!t) return [m, { statut: 'aucun' }];
      // FMPA de l'équipe sur ce thème (dans le mois, sinon rattrapée plus tard dans l'année)
      const f = chrono.find((x) => x.equipeId === e.id && x.date.slice(0, 7) === m && memeTheme(x.theme, t))
        || chrono.find((x) => x.equipeId === e.id && x.date.slice(0, 7) > m && memeTheme(x.theme, t));
      return [m, f ? { statut: 'fait', theme: t, date: f.date, horsDelai: f.date.slice(0, 7) !== m } : { statut: nonFait(m), theme: t }];
    })),
  }));

  const agentsSuivi = agents.map((a) => {
    let retards = 0, faits = 0, prevus = 0;
    const mois = Object.fromEntries(listeMois.map((m) => {
      const t = theme[m]?.[a.equipeId];
      if (!t) return [m, { statut: 'aucun' }];
      prevus++;
      // présent à une FMPA de ce thème (avec son équipe ou en renfort), à n'importe quel moment de l'année
      const f = chrono.find((x) => memeTheme(x.theme, t) && x.lignes.some((l) => l.agentId === a.id && l.statut === 'present'));
      if (f) { faits++; return [m, { statut: 'fait', theme: t, date: f.date }]; }
      const st = nonFait(m);
      if (st === 'retard') retards++;
      // motif s'il a été noté absent / autre sur la FMPA de son équipe
      const l = chrono.filter((x) => memeTheme(x.theme, t)).flatMap((x) => x.lignes).find((x) => x.agentId === a.id);
      return [m, { statut: st, theme: t, motif: l ? (l.statut === 'absent' ? 'Absent' : 'Autre') + (l.commentaire ? ' : ' + l.commentaire : '') : '' }];
    }));
    return { ...a, mois, retards, faits, prevus };
  });

  res.json({ annee, moisCourant, mois: listeMois, equipes: equipesSuivi, agents: agentsSuivi });
}));

// Diagnostic : indique seulement si la configuration est vue par le serveur (aucune valeur secrète)
r.get('/diagnostic', h(async (req, res) => {
  const d = {
    ADMIN_PASSWORD_definie: !!process.env.ADMIN_PASSWORD,
    mot_de_passe_utilise: process.env.ADMIN_PASSWORD ? 'celui de la variable ADMIN_PASSWORD' : 'PAR DÉFAUT : pompiers',
    DATABASE_URL_definie: !!process.env.DATABASE_URL,
  };
  try { d.mail = await require('./mail').diagnosticMail(); } catch (e) { d.mail = 'ERREUR de chargement : ' + e.message; }
  try { await db.pret(); d.base_de_donnees = 'OK'; } catch (e) { d.base_de_donnees = 'ERREUR : ' + String(e.message).replace(/\/\/[^@\s]*@/g, '//***@'); }
  res.json(d);
}));

// --- Chef de centre ---
r.post('/admin/login', (req, res) => {
  if (!safeEqual(String((req.body || {}).password || '').trim(), ADMIN_PASSWORD)) {
    return setTimeout(() => res.status(401).json({ error: 'Mot de passe incorrect' }), 800);
  }
  const secure = estHttps(req) ? '; Secure' : '';
  res.setHeader('Set-Cookie', `fmpa_admin=${creerJeton()}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${secure}`);
  res.json({ ok: true });
});
r.post('/admin/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'fmpa_admin=; Path=/; Max-Age=0');
  res.json({ ok: true });
});
r.get('/admin/check', requireAdmin, (req, res) => res.json({ ok: true }));

r.get('/admin/fmpa', requireAdmin, h(async (req, res) => res.json(await listeFmpa(req.query))));
r.delete('/admin/fmpa/:id', requireAdmin, h(async (req, res) => {
  await db.query('delete from fmpa where id = $1', [req.params.id]);
  res.json({ ok: true });
}));

// Équipes
r.post('/admin/equipes', requireAdmin, h(async (req, res) => {
  const nom = clean(req.body.nom, 60);
  if (!nom) throw erreur(400, 'Nom requis');
  await db.query('insert into equipes (id, nom) values ($1, $2)', [uid(), nom]);
  res.json({ ok: true });
}));
r.put('/admin/equipes/:id', requireAdmin, h(async (req, res) => {
  const nom = clean(req.body.nom, 60);
  if (!nom) throw erreur(400, 'Nom requis');
  await db.query('update equipes set nom = $2 where id = $1', [req.params.id, nom]);
  res.json({ ok: true });
}));
r.delete('/admin/equipes/:id', requireAdmin, h(async (req, res) => {
  const { rows } = await db.query('select count(*)::int as n from agents where equipe_id = $1', [req.params.id]);
  if (rows[0].n) throw erreur(400, "L'équipe contient encore des agents : déplacez-les ou supprimez-les d'abord.");
  await db.query('delete from equipes where id = $1', [req.params.id]);
  res.json({ ok: true });
}));

// Agents
async function agentFromBody(b) {
  const a = { grade: gradeSaisi(clean(b.grade, 40)), nom: clean(b.nom, 60).toUpperCase(), prenom: clean(b.prenom, 60), equipeId: b.equipeId };
  if (!a.nom) throw erreur(400, 'Nom requis');
  const { rows } = await db.query('select 1 from equipes where id = $1', [a.equipeId || '']);
  if (!rows.length) throw erreur(400, 'Équipe inconnue');
  return a;
}
r.post('/admin/agents', requireAdmin, h(async (req, res) => {
  const a = await agentFromBody(req.body);
  await db.query('insert into agents (id, grade, nom, prenom, equipe_id) values ($1,$2,$3,$4,$5)', [uid(), a.grade, a.nom, a.prenom, a.equipeId]);
  res.json({ ok: true });
}));
r.put('/admin/agents/:id', requireAdmin, h(async (req, res) => {
  const a = await agentFromBody(req.body);
  const { rowCount } = await db.query('update agents set grade=$2, nom=$3, prenom=$4, equipe_id=$5 where id=$1', [req.params.id, a.grade, a.nom, a.prenom, a.equipeId]);
  if (!rowCount) throw erreur(404, 'Agent introuvable');
  res.json({ ok: true });
}));
r.delete('/admin/agents/:id', requireAdmin, h(async (req, res) => {
  await db.query('delete from agents where id = $1', [req.params.id]);
  res.json({ ok: true });
}));

// Import en masse : une ligne par agent "Équipe;Grade;NOM;Prénom"
r.post('/admin/import', requireAdmin, h(async (req, res) => {
  const lignes = String(req.body.texte || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const equipes = await listeEquipes();
  const agents = await listeAgents();
  let ajoutes = 0;
  const erreurs = [];
  for (const [i, l] of lignes.entries()) {
    const p = l.split(/[;\t]/).map((s) => s.trim());
    if (p.length < 3) { erreurs.push(`Ligne ${i + 1} ignorée : "${l}"`); continue; }
    const [eqNom, grade, nomBrut, prenom = ''] = p;
    const nom = nomBrut.toUpperCase();
    if (/^[ée]quipe$/i.test(eqNom) && /^nom$/i.test(nomBrut)) continue; // ligne d'en-tête
    if (!eqNom || !nom) { erreurs.push(`Ligne ${i + 1} ignorée : "${l}"`); continue; }
    let eq = equipes.find((e) => e.nom.toLowerCase() === eqNom.toLowerCase());
    if (!eq) {
      eq = { id: uid(), nom: eqNom.slice(0, 60) };
      await db.query('insert into equipes (id, nom) values ($1, $2)', [eq.id, eq.nom]);
      equipes.push(eq);
    }
    if (agents.some((a) => a.nom === nom && a.prenom.toLowerCase() === prenom.toLowerCase())) {
      erreurs.push(`Déjà présent : ${nom} ${prenom}`);
      continue;
    }
    const a = { id: uid(), grade: gradeSaisi(grade.slice(0, 40)), nom: nom.slice(0, 60), prenom: prenom.slice(0, 60), equipeId: eq.id };
    await db.query('insert into agents (id, grade, nom, prenom, equipe_id) values ($1,$2,$3,$4,$5)', [a.id, a.grade, a.nom, a.prenom, a.equipeId]);
    agents.push(a);
    ajoutes++;
  }
  res.json({ ok: true, ajoutes, erreurs });
}));

// QR code (PNG) vers la page de saisie
const baseUrl = (req) =>
  (process.env.PUBLIC_URL || process.env.URL || `${estHttps(req) ? 'https' : 'http'}://${req.get('host')}`).replace(/\/$/, '');
r.get('/admin/baseurl', requireAdmin, (req, res) => res.json({ url: baseUrl(req) }));
r.get('/admin/qrcode.png', requireAdmin, h(async (req, res) => {
  const url = baseUrl(req) + '/' + (req.query.equipe ? `?equipe=${encodeURIComponent(req.query.equipe)}` : '');
  res.type('png').send(await QRCode.toBuffer(url, { width: 600, margin: 2, errorCorrectionLevel: 'M' }));
}));

// ---------- Export Excel ----------
function styleEntete(row) {
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  row.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  row.eachCell((c) => {
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC0392B' } };
  });
  row.height = 30;
}

r.get('/admin/export.xlsx', requireAdmin, h(async (req, res) => {
  const liste = (await listeFmpa(req.query)).reverse(); // ordre chronologique
  const agentsActuels = await listeAgents();
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Application FMPA';
  wb.created = new Date();
  const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
  const dureeInter = (l) => l.interventions.reduce((t, i) => t + dureeMin(i), 0);
  const heures = (l) => l.interventions.map((i) => `${i.debut}-${i.fin}`).join(' ; ');
  const dureeFmpa = (f) => (f.heureDebut && f.heureFin ? fmtDuree(dureeMin({ debut: f.heureDebut, fin: f.heureFin })) : f.duree || '');
  const serviceTxt = (l) => (l.service ? SERVICES[l.service] + (l.precision ? ` (${l.precision})` : '') : '');
  const SERV_COURT = { garde: 'G', astreinte: 'AST', autre: 'AUT' };

  // 1. Détail : une ligne par agent et par FMPA
  const ws = wb.addWorksheet('Détail FMPA', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = [
    { header: 'Date', key: 'date', width: 12 },
    { header: 'Équipe de la FMPA', key: 'equipe', width: 16 },
    { header: 'Nom de la FMPA', key: 'theme', width: 32 },
    { header: 'Heure début', key: 'hd', width: 10 },
    { header: 'Heure fin', key: 'hf', width: 10 },
    { header: 'Durée', key: 'duree', width: 9 },
    { header: 'Formateur(s)', key: 'formateurs', width: 34 },
    { header: 'Grade', key: 'grade', width: 12 },
    { header: 'Nom', key: 'nom', width: 18 },
    { header: 'Prénom', key: 'prenom', width: 16 },
    { header: "Équipe d'origine", key: 'origine', width: 16 },
    { header: 'Renfort autre équipe', key: 'renfort', width: 12 },
    { header: 'Statut', key: 'statut', width: 20 },
    { header: 'Garde / Astreinte / Autre', key: 'service', width: 22 },
    { header: "Heures d'intervention", key: 'heures', width: 24 },
    { header: 'Durée interventions', key: 'dinter', width: 13 },
    { header: 'Commentaire', key: 'commentaire', width: 30 },
  ];
  styleEntete(ws.getRow(1));
  for (const f of liste) {
    for (const l of f.lignes) {
      const row = ws.addRow({
        date: frDate(f.date), equipe: f.equipe, theme: f.theme, hd: f.heureDebut, hf: f.heureFin, duree: dureeFmpa(f),
        formateurs: f.formateurs.join(' ; '),
        grade: l.grade, nom: l.nom, prenom: l.prenom, origine: l.equipeOrigine,
        renfort: l.renfort ? 'Oui' : 'Non', statut: STATUTS[l.statut],
        service: serviceTxt(l), heures: heures(l),
        dinter: l.interventions.length ? fmtDuree(dureeInter(l)) : '', commentaire: l.commentaire,
      });
      row.getCell('statut').fill = fill(COULEURS[l.statut]);
      if (l.service) row.getCell('service').fill = fill(COULEURS.garde);
    }
  }
  ws.autoFilter = { from: 'A1', to: 'Q1' };

  // 2. Tableau croisé agents × séances
  const tab = wb.addWorksheet('Tableau de présence', { views: [{ state: 'frozen', xSplit: 4, ySplit: 1 }] });
  const parId = new Map(agentsActuels.map((a) => [a.id, a]));
  liste.forEach((f) => f.lignes.forEach((l) => {
    if (!parId.has(l.agentId)) parId.set(l.agentId, { id: l.agentId, grade: l.grade, nom: l.nom, prenom: l.prenom, equipe: l.equipeOrigine });
  }));
  const agents = [...parId.values()].sort((a, b) => a.equipe.localeCompare(b.equipe, 'fr', { numeric: true }) || sortAgents(a, b));
  const n = liste.length;
  tab.addRow(['Équipe', 'Grade', 'Nom', 'Prénom', ...liste.map((f) => `${frDate(f.date)}\n${f.equipe}\n${f.theme}`),
    'Présent', 'Absent', 'Autre', 'dont Garde', 'dont Astreinte', 'dont Autre service', 'Taux présence']);
  styleEntete(tab.getRow(1));
  tab.getRow(1).height = 60;
  [14, 12, 18, 14].forEach((w, i) => (tab.getColumn(i + 1).width = w));
  for (let i = 0; i < n; i++) tab.getColumn(5 + i).width = 14;
  for (let k = 0; k < 7; k++) tab.getColumn(5 + n + k).width = 13;
  for (const a of agents) {
    const cpt = { present: 0, absent: 0, autre: 0, garde: 0, astreinte: 0, autreService: 0 };
    const lignesAg = liste.map((f) => f.lignes.find((x) => x.agentId === a.id) || null);
    lignesAg.forEach((l) => {
      if (!l) return;
      cpt[l.statut]++;
      if (l.service) cpt[l.service === 'autre' ? 'autreService' : l.service]++;
    });
    const total = cpt.present + cpt.absent + cpt.autre;
    const row = tab.addRow([a.equipe, a.grade, a.nom, a.prenom,
      ...lignesAg.map((l) => (l ? STATUT_COURT[l.statut] + (l.service ? '-' + SERV_COURT[l.service] : '') : '')),
      cpt.present, cpt.absent, cpt.autre, cpt.garde, cpt.astreinte, cpt.autreService, total ? cpt.present / total : '']);
    row.alignment = { horizontal: 'center' };
    [1, 2, 3, 4].forEach((c) => (row.getCell(c).alignment = { horizontal: 'left' }));
    lignesAg.forEach((l, i) => {
      if (l) row.getCell(5 + i).fill = fill(l.service ? COULEURS.garde : COULEURS[l.statut]);
    });
    row.getCell(5 + n + 6).numFmt = '0%';
  }
  tab.addRow([]);
  tab.addRow(['Légende : P = Présent (FMPA faite) · A = Absent · X = Autre · P-G = présent et de garde · P-AST = présent et d\'astreinte · P-AUT = présent, autre service · vide = non concerné']);

  // 3. Séances
  const ss = wb.addWorksheet('Séances');
  ss.columns = [
    { header: 'Date', key: 'date', width: 12 },
    { header: 'Équipe', key: 'equipe', width: 16 },
    { header: 'Nom de la FMPA', key: 'theme', width: 34 },
    { header: 'Heure début', key: 'hd', width: 10 },
    { header: 'Heure fin', key: 'hf', width: 10 },
    { header: 'Durée', key: 'duree', width: 9 },
    { header: 'Formateur(s)', key: 'formateurs', width: 34 },
    { header: 'Présents', key: 'p', width: 10 },
    { header: 'dont renforts', key: 'r', width: 12 },
    { header: 'Absents', key: 'a', width: 10 },
    { header: 'Autre', key: 'x', width: 9 },
    { header: 'dont Garde', key: 'g', width: 11 },
    { header: 'dont Astreinte', key: 'as', width: 13 },
    { header: 'dont Autre service', key: 'au', width: 16 },
    { header: 'Interventions', key: 'ni', width: 13 },
    { header: 'Saisie le', key: 'saisie', width: 18 },
  ];
  styleEntete(ss.getRow(1));
  for (const f of liste) {
    const c = (s) => f.lignes.filter((l) => l.statut === s).length;
    const sv = (s) => f.lignes.filter((l) => l.service === s).length;
    ss.addRow({
      date: frDate(f.date), equipe: f.equipe, theme: f.theme, hd: f.heureDebut, hf: f.heureFin, duree: dureeFmpa(f), formateurs: f.formateurs.join(' ; '),
      p: c('present'), r: f.lignes.filter((l) => l.renfort && l.statut === 'present').length,
      a: c('absent'), x: c('autre'), g: sv('garde'), as: sv('astreinte'), au: sv('autre'),
      ni: f.lignes.reduce((t, l) => t + l.interventions.length, 0),
      saisie: new Date(f.createdAt).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' }),
    });
  }

  // 4. Gardes / astreintes / autres services et interventions
  const gi = wb.addWorksheet('Gardes-Astreintes & interv.', { views: [{ state: 'frozen', ySplit: 1 }] });
  gi.columns = [
    { header: 'Date', key: 'date', width: 12 },
    { header: 'Nom de la FMPA', key: 'theme', width: 30 },
    { header: 'Équipe', key: 'equipe', width: 14 },
    { header: 'Grade', key: 'grade', width: 12 },
    { header: 'Nom', key: 'nom', width: 18 },
    { header: 'Prénom', key: 'prenom', width: 16 },
    { header: 'Service', key: 'service', width: 24 },
    { header: 'Début intervention', key: 'debut', width: 12 },
    { header: 'Fin intervention', key: 'fin', width: 12 },
    { header: 'Durée', key: 'duree', width: 18 },
  ];
  styleEntete(gi.getRow(1));
  for (const f of liste) {
    for (const l of f.lignes.filter((x) => x.service)) {
      const lst = l.interventions.length ? l.interventions : [null];
      for (const it of lst) {
        gi.addRow({
          date: frDate(f.date), theme: f.theme, equipe: l.equipeOrigine, grade: l.grade, nom: l.nom, prenom: l.prenom,
          service: serviceTxt(l), debut: it ? it.debut : '', fin: it ? it.fin : '',
          duree: it ? fmtDuree(dureeMin(it)) : l.service === 'autre' ? '' : 'Aucune intervention',
        });
      }
    }
  }
  gi.autoFilter = { from: 'A1', to: 'J1' };

  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const nom = `FMPA_${req.query.from || 'debut'}_${req.query.to || 'fin'}.xlsx`.replace(/[^\w.-]/g, '');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${nom}"`);
  res.send(buf);
}));

// ---------- Fiche individuelle d'une FMPA (Excel) ----------
r.get('/admin/fiche-xlsx/:id', requireAdmin, h(async (req, res) => {
  const [f] = await listeFmpa({ id: req.params.id });
  if (!f) throw erreur(404, 'FMPA introuvable');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Application FMPA';
  const ws = wb.addWorksheet('Fiche FMPA', {
    pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } },
  });
  [5, 12, 20, 16, 14, 11, 20, 24, 28, 22].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  const bord = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };

  ws.mergeCells('A1:J1');
  Object.assign(ws.getCell('A1'), { value: 'FICHE DE FORMATION – FMPA' });
  ws.getCell('A1').font = { bold: true, size: 18, color: { argb: 'FFC0392B' } };
  ws.getCell('A1').alignment = { horizontal: 'center' };
  ws.getRow(1).height = 30;

  const horaire = f.heureDebut && f.heureFin
    ? `${f.heureDebut} → ${f.heureFin}  (durée ${fmtDuree(dureeMin({ debut: f.heureDebut, fin: f.heureFin }))})`
    : f.duree || '';
  const infos = [
    ['Nom de la FMPA', f.theme], ['Date', frDate(f.date)], ['Équipe', f.equipe],
    ['Horaires', horaire], ['Formateur(s)', f.formateurs.join('  ;  ')],
  ];
  infos.forEach(([k, v], i) => {
    const row = 3 + i;
    ws.mergeCells(`A${row}:B${row}`); ws.mergeCells(`C${row}:J${row}`);
    ws.getCell(`A${row}`).value = k; ws.getCell(`A${row}`).font = { bold: true };
    ws.getCell(`A${row}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } };
    ws.getCell(`C${row}`).value = v;
    ['A', 'B', 'C', 'J'].forEach((c) => (ws.getCell(`${c}${row}`).border = bord));
  });

  const enteteRow = 3 + infos.length + 1;
  const entete = ws.getRow(enteteRow);
  entete.values = ['N°', 'Grade', 'Nom', 'Prénom', "Équipe d'origine", 'Statut', 'Service', 'Interventions', 'Observations', 'Émargement'];
  entete.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  entete.alignment = { horizontal: 'center', vertical: 'middle' };
  entete.height = 22;
  entete.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC0392B' } }; c.border = bord; });

  const lignes = f.lignes.slice().sort(sortAgents);
  lignes.forEach((l, i) => {
    const obs = [l.renfort ? `Renfort (${l.equipeOrigine})` : '', l.commentaire].filter(Boolean).join(' – ');
    const row = ws.addRow([i + 1, l.grade, l.nom, l.prenom, l.equipeOrigine, STATUTS[l.statut].replace(' (FMPA faite)', ''),
      l.service ? SERVICES[l.service] + (l.precision ? ` (${l.precision})` : '') : '',
      l.interventions.map((x) => `${x.debut} → ${x.fin}`).join(' ; '), obs, '']);
    row.height = 24;
    row.alignment = { vertical: 'middle', wrapText: true };
    row.eachCell({ includeEmpty: true }, (c) => (c.border = bord));
    row.getCell(6).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COULEURS[l.statut] } };
    if (l.service) row.getCell(7).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COULEURS.garde } };
  });

  const c = (st) => lignes.filter((l) => l.statut === st).length;
  const bas = ws.rowCount + 2;
  ws.mergeCells(`A${bas}:J${bas}`);
  ws.getCell(`A${bas}`).value = `Effectif : ${lignes.length}   •   Présents : ${c('present')}   •   Absents : ${c('absent')}   •   Autre : ${c('autre')}`;
  ws.getCell(`A${bas}`).font = { bold: true };
  ws.mergeCells(`A${bas + 2}:E${bas + 2}`); ws.mergeCells(`F${bas + 2}:J${bas + 2}`);
  ws.getCell(`A${bas + 2}`).value = 'Signature du (des) formateur(s) :';
  ws.getCell(`F${bas + 2}`).value = 'Visa du chef de centre :';
  ws.getRow(bas + 2).font = { bold: true };
  ws.getRow(bas + 3).height = 45;

  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const nom = `Fiche_FMPA_${f.date}_${f.theme}`.replace(/[^\w.-]+/g, '_').slice(0, 80) + '.xlsx';
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${nom}"`);
  res.send(buf);
}));

// ---------- Application ----------
function creerApp() {
  const app = express();
  app.set('trust proxy', true);
  // Netlify peut transmettre le chemin d'origine (/api/...) ou celui de la fonction
  app.use(['/api', '/.netlify/functions/api'], r);
  return app;
}

module.exports = { creerApp };
