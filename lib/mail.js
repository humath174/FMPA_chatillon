// Envoi de la fiche FMPA par mail (SMTP) à chaque enregistrement.
// Variables d'environnement : SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM (facultatif), MAIL_TO (facultatif).
const nodemailer = require('nodemailer');
const { fichePdf, frDate } = require('./fichePdf');

const DESTINATAIRE_DEFAUT = 'fs.chat@sdis01.fr';
const STATUTS = { present: 'Présent', absent: 'Absent', autre: 'Autre' };
const SERVICES = { garde: 'Garde', astreinte: 'Astreinte', autre: 'Autre' };
const env = (k) => (process.env[k] || '').trim().replace(/^["']|["']$/g, '');

const mailConfigure = () => !!(env('SMTP_HOST') && env('SMTP_USER') && env('SMTP_PASS'));
const destinataires = () => env('MAIL_TO') || DESTINATAIRE_DEFAUT;

function corps(f) {
  const ligne = (l) => {
    const svc = l.statut === 'present' && l.service ? ` – ${SERVICES[l.service]}${l.precision ? ' (' + l.precision + ')' : ''}` : '';
    const inter = (l.interventions || []).length ? ` – intervention(s) ${l.interventions.map((i) => `${i.debut}-${i.fin}`).join(', ')}` : '';
    const com = l.commentaire ? ` – ${l.commentaire}` : '';
    return `  • ${l.grade ? l.grade + ' ' : ''}${l.nom} ${l.prenom} : ${STATUTS[l.statut]}${svc}${inter}${l.renfort ? ' – renfort ' + l.equipeOrigine : ''}${com}`;
  };
  const n = (s) => f.lignes.filter((l) => l.statut === s).length;
  return [
    'Bonjour,',
    '',
    'Une FMPA vient d\'être enregistrée :',
    '',
    `Thème : ${f.theme}`,
    `Date : ${frDate(f.date)}`,
    `Horaire : ${f.heureDebut && f.heureFin ? `de ${f.heureDebut} à ${f.heureFin}` : f.duree || '—'}`,
    `Équipe : ${f.equipe}`,
    `Formateur(s) : ${(f.formateurs || []).join(', ') || '—'}`,
    '',
    `Effectif : ${f.lignes.length} – Présents : ${n('present')} – Absents : ${n('absent')} – Autre : ${n('autre')}`,
    '',
    ...f.lignes.map(ligne),
    '',
    'La fiche de présence est en pièce jointe (PDF).',
    '',
    '— Application FMPA',
  ].join('\n');
}

let transport;
function getTransport() {
  if (transport) return transport;
  const port = Number(env('SMTP_PORT')) || 587;
  transport = nodemailer.createTransport({
    host: env('SMTP_HOST'),
    port,
    secure: port === 465,
    auth: { user: env('SMTP_USER'), pass: env('SMTP_PASS') },
    connectionTimeout: 7000,
    greetingTimeout: 7000,
    socketTimeout: 8000,
  });
  return transport;
}

// Renvoie 'envoye' ou 'non_configure' ; lève une erreur si l'envoi échoue.
async function envoyerFiche(f) {
  if (!mailConfigure()) return 'non_configure';
  const pdf = await fichePdf(f);
  const nomFichier = `Fiche_FMPA_${f.date}_${f.theme}`.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w.-]+/g, '_').slice(0, 80) + '.pdf';
  await getTransport().sendMail({
    from: env('MAIL_FROM') || env('SMTP_USER'),
    to: destinataires(),
    subject: `FMPA du ${frDate(f.date)} – ${f.equipe} – ${f.theme}`,
    text: corps(f),
    attachments: [{ filename: nomFichier, content: pdf, contentType: 'application/pdf' }],
  });
  return 'envoye';
}

module.exports = { envoyerFiche, mailConfigure, destinataires };
