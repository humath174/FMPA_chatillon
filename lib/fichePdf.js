// Fiche FMPA en PDF (reproduction du modèle papier), générée côté serveur pour l'envoi par mail.
const PDFDocument = require('pdfkit');

const frDate = (d) => String(d || '').split('-').reverse().join('/');
const POS = { garde: 'G', astreinte: 'Ast' };
const LIGNES_EQUIPE = 14;
const LIGNES_AUTRES = 2;
const LIGNES_ENC = 2;

// f : FMPA (lignes déjà triées par grade puis nom). Renvoie un Buffer PDF.
function fichePdf(f) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 25, info: { Title: `Fiche FMPA – ${f.theme} – ${frDate(f.date)}` } });
    const morceaux = [];
    doc.on('data', (c) => morceaux.push(c));
    doc.on('end', () => resolve(Buffer.concat(morceaux)));
    doc.on('error', reject);

    const X = 25;
    const W = doc.page.width - 50;
    const BAS = doc.page.height - 25;
    const R = 'Times-Roman', B = 'Times-Bold', I = 'Times-Italic';
    doc.lineWidth(0.7).strokeColor('#000').fillColor('#000');

    // texte centré verticalement dans une cellule, coupé avec « … » s'il est trop long
    const texte = (t, x, y, w, h, { font = R, size = 10, align = 'left', pad = 3 } = {}) => {
      if (t === undefined || t === null || t === '') return;
      doc.font(font).fontSize(size);
      const lignes = String(t).split('\n');
      const hl = size * 1.1;
      let yy = y + (h - hl * lignes.length) / 2 + 1;
      for (const l of lignes) {
        doc.text(l, x + pad, yy, { width: w - 2 * pad, align, lineBreak: false, ellipsis: true, height: hl });
        yy += hl;
      }
    };
    const rect = (x, y, w, h) => doc.rect(x, y, w, h).stroke();
    const ligneH = (y, x1 = X, x2 = X + W) => doc.moveTo(x1, y).lineTo(x2, y).stroke();
    const coche = (x, y, w, h) => { // ✔ dessiné
      const cx = x + w / 2, cy = y + h / 2;
      doc.save().lineWidth(1.4).moveTo(cx - 5, cy).lineTo(cx - 1.5, cy + 4).lineTo(cx + 6, cy - 5).stroke().restore();
    };
    const caseVide = (x, y, w, h) => doc.rect(x + w / 2 - 4, y + h / 2 - 4, 8, 8).stroke();
    const cols = (parts) => { let x = X; return parts.map((p) => { const c = { x, w: (W * p) / 100 }; x += c.w; return c; }); };
    // nom : grade (petit) NOM (gras) Prénom
    const nomAgent = (l, x, y, w, h, extra = '') => {
      const yy = y + (h - 10) / 2 + 1;
      doc.font(R).fontSize(8).text(l.grade ? l.grade + ' ' : '', x + 3, yy + 1.5, { continued: true, lineBreak: false, width: w - 6, height: 12, ellipsis: true })
        .font(B).fontSize(10).text(String(l.nom || '').toUpperCase() + ' ', { continued: true })
        .font(R).text((l.prenom || '') + extra);
    };
    const presence = (l, c, y, h) => {
      if (l.statut === 'present') coche(c.x, y, c.w, h);
      else texte(l.statut === 'absent' ? 'Absent' : 'Autre', c.x, y, c.w, h, { font: I, size: 9, align: 'center' });
    };
    const position = (l) => (l.statut !== 'present' || !l.service ? '' : POS[l.service] || l.precision || 'Autre');

    let y = 25;
    // Bandeau
    doc.save().rect(X, y, W, 24).fill('#ebebeb').restore();
    rect(X, y, W, 24);
    texte('FICHE DE PRÉSENCE F.M.P.A.', X, y, W, 24, { font: B, size: 13, align: 'center' });
    y += 32;

    // Date / horaire / lieu
    ligneH(y); ligneH(y + 22);
    const xl = X + W * 0.62;
    doc.moveTo(xl, y).lineTo(xl, y + 22).stroke();
    const yy = y + 6;
    doc.font(B).fontSize(12).text('Date :', X + 2, yy, { underline: true, continued: true }).font(R).text('  ' + frDate(f.date), { underline: false });
    doc.font(B).fontSize(12).text('Horaire:', X + W * 0.25, yy, { underline: true, continued: true })
      .font(R).text(`  de ${f.heureDebut || '          '}   à ${f.heureFin || ''}`, { underline: false });
    doc.font(B).fontSize(12).text('Lieu:', xl + 4, yy, { underline: true, continued: true }).font(R).text('  ' + (f.lieu || ''), { underline: false });
    y += 22;
    // Thème
    doc.font(B).fontSize(12).text('Thème :', X + 2, y + 5, { continued: true }).font(R).text('  ' + (f.theme || ''), { width: W - 4, height: 32, ellipsis: true });
    y += 40;
    ligneH(y);
    y += 4;

    // Encadrement
    doc.font(R).fontSize(8).text('(1) Cocher la case correspondant à votre profil', X, y, { width: W, align: 'right' });
    y += 11;
    const ce = cols([36, 9, 17, 38]);
    rect(ce[0].x, y, ce[0].w, 34); texte('ENCADREMENT(S)', ce[0].x, y, ce[0].w, 34, { font: B, size: 9.5, align: 'center' });
    rect(ce[1].x, y, ce[1].w + ce[2].w, 14); texte('Profil (1)', ce[1].x, y, ce[1].w + ce[2].w, 14, { font: B, size: 9, align: 'center' });
    rect(ce[1].x, y + 14, ce[1].w, 20); texte('Acc Pro', ce[1].x, y + 14, ce[1].w, 20, { size: 8.5, align: 'center' });
    rect(ce[2].x, y + 14, ce[2].w, 20); texte('For Acc /Concepteur\nFormateur S.U.A.P.', ce[2].x, y + 14, ce[2].w, 20, { size: 7.5, align: 'center' });
    rect(ce[3].x, y, ce[3].w, 34); texte('Signature (en fin de manœuvre)', ce[3].x, y, ce[3].w, 34, { font: B, size: 9, align: 'center' });
    y += 34;
    const formateurs = f.formateurs || [];
    for (let i = 0; i < Math.max(LIGNES_ENC, formateurs.length); i++) {
      const h = 22;
      ce.forEach((c) => rect(c.x, y, c.w, h));
      if (formateurs[i]) {
        texte(formateurs[i], ce[0].x, y, ce[0].w, h, { font: B, size: 10 });
        caseVide(ce[1].x, y, ce[1].w, h); caseVide(ce[2].x, y, ce[2].w, h);
      }
      y += h;
    }
    y += 10;

    // SP équipe
    const cs = cols([24, 19, 8, 9.5, 9.5, 18, 12]);
    const enteteSp = () => {
      const h = 26;
      [[0, 'SP équipe', B, 9.5], [1, 'Positionnement\nPostée (G) / Astreinte (Ast)', B, 7.5], [2, 'Présent', B, 9], [5, 'Signature\n(en fin de manœuvre)', B, 8.5], [6, 'Agent\nprévenu (2)', R, 8.5]]
        .forEach(([i, t, font, size]) => { rect(cs[i].x, y, cs[i].w, h); texte(t, cs[i].x, y, cs[i].w, h, { font, size, align: 'center' }); });
      rect(cs[3].x, y, cs[3].w + cs[4].w, h); texte("Horaire d'intervention", cs[3].x, y, cs[3].w + cs[4].w, h, { font: B, size: 9, align: 'center' });
      y += h;
    };
    enteteSp();
    const equipe = f.lignes.filter((l) => !l.renfort);
    const autres = f.lignes.filter((l) => l.renfort);
    const nEq = Math.max(LIGNES_EQUIPE, equipe.length);
    const hSp = equipe.length > LIGNES_EQUIPE ? 20 : 22;
    for (let i = 0; i < nEq; i++) {
      const l = equipe[i];
      const its = l ? l.interventions || [] : [];
      const h = Math.max(hSp, its.length * 11 + 6);
      if (y + h > BAS) { doc.addPage(); y = 25; enteteSp(); }
      cs.forEach((c) => rect(c.x, y, c.w, h));
      if (l) {
        nomAgent(l, cs[0].x, y, cs[0].w, h);
        texte(position(l), cs[1].x, y, cs[1].w, h, { align: 'center' });
        presence(l, cs[2], y, h);
        texte(its.map((x) => x.debut).join('\n'), cs[3].x, y, cs[3].w, h, { align: 'center', size: 9.5 });
        texte(its.map((x) => x.fin).join('\n'), cs[4].x, y, cs[4].w, h, { align: 'center', size: 9.5 });
      }
      y += h;
    }
    y += 8;

    // SP supplémentaire
    const nAu = Math.max(LIGNES_AUTRES, autres.length);
    if (y + 18 + nAu * 20 + 110 > BAS) { doc.addPage(); y = 25; }
    const ca = cols([13, 26, 13, 31, 17]);
    texte('SP', ca[0].x, y + 18, ca[0].w, 16, { font: B, size: 12, align: 'center' });
    texte('supplémentaire', ca[0].x, y + 32, ca[0].w, 12, { font: B, size: 8.5, align: 'center' });
    [[1, 'Autre(s) SP', B], [2, 'Présent', B], [3, 'Signature (en fin de manœuvre)', B], [4, 'Agent prévenu (2)', R]]
      .forEach(([i, t, font]) => { rect(ca[i].x, y, ca[i].w, 18); texte(t, ca[i].x, y, ca[i].w, 18, { font, size: 9, align: 'center' }); });
    y += 18;
    for (let i = 0; i < nAu; i++) {
      const l = autres[i];
      const h = 20;
      ca.slice(1).forEach((c) => rect(c.x, y, c.w, h));
      if (l) {
        nomAgent(l, ca[1].x, y, ca[1].w, h, l.equipeOrigine ? ` (${l.equipeOrigine})` : '');
        presence(l, ca[2], y, h);
        if (position(l)) texte(position(l), ca[2].x + ca[2].w / 2, y, ca[2].w / 2, h, { size: 9, align: 'center' });
      }
      y += h;
    }
    y += 10;

    // Note (2), observation, procédure, Web Act
    ligneH(y);
    doc.font(R).fontSize(8).text("(2) En Cas de NON validation du Sapeurs pompiers : prévenir celui ci, informer le Chef de CIS et/ou son adjoint et/ou le C.L.F.S. du CIS par mail.", X + 2, y + 3, { width: W - 4 });
    y += 15;
    ligneH(y);
    y += 4;
    doc.font(B).fontSize(11).text('Observation :', X + 2, y, { underline: true });
    doc.font(B).fontSize(11).text('Procédure mise en place :', X + W / 2 + 10, y, { underline: true });
    const obs = f.lignes.filter((l) => l.commentaire).map((l) => `${l.nom} ${l.prenom} : ${l.commentaire}`).join('\n');
    const hObs = Math.max(50, Math.min(BAS - y - 40, 200));
    if (obs) doc.font(R).fontSize(9).text(obs, X + 2, y + 15, { width: W / 2 - 10, height: hObs - 15, ellipsis: true });
    y += hObs;
    ligneH(y);
    doc.font(B).fontSize(11).text('Web Act', X, y + 6, { width: W - 14, align: 'right' });
    doc.rect(X + W - 10, y + 6, 9, 9).stroke();

    doc.end();
  });
}

module.exports = { fichePdf, frDate };
