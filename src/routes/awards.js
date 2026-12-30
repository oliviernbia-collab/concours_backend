/**
 * Récompenses et certificats (module M11) : prix et suivi de remise,
 * génération en lot des certificats et PDF vérifiables grâce à une référence unique.
 */
const router = require('express').Router();
const PDFDocument = require('pdfkit');
const path = require('path');
const fs = require('fs');

// Logo officiel du concours, imprimé en tête des certificats.
const LOGO = path.join(__dirname, '..', '..', 'assets', 'logo.jpg');
const crypto = require('crypto');
const { z } = require('zod');
const { query, one } = require('../config/db');
const { requireRole, hasRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { notify } = require('../utils/notify');
const { notFound, badRequest, forbidden } = require('../utils/errors');

const ORG = ['organisation'];

/* ------------------------------ Récompenses ------------------------------ */
// GET /awards — liste des récompenses attribuées.
router.get('/', requireRole(...ORG, 'sponsor'), async (_req, res) => {
  res.json(await query(
    `SELECT a.*, CONCAT(st.first_name,' ',st.last_name) AS student, st.candidate_number, sc.name AS school, sp.name AS sponsor
       FROM awards a JOIN students st ON st.id = a.student_id JOIN schools sc ON sc.id = st.school_id
       LEFT JOIN sponsors sp ON sp.id = a.sponsor_id ORDER BY a.created_at DESC`));
});

// POST /awards — attribution d'une récompense.
router.post('/', requireRole(...ORG), validate(z.object({
  edition_id: z.number().int().positive(), student_id: z.number().int().positive(),
  type: z.enum(['trophee', 'prix', 'attestation', 'bourse']), title: z.string().trim().min(3).max(160),
  rank_obtained: z.number().int().positive().nullish(), sponsor_id: z.number().int().positive().nullish(),
})), async (req, res) => {
  const b = req.body;
  const r = await query('INSERT INTO awards (edition_id, student_id, type, title, rank_obtained, sponsor_id) VALUES (?,?,?,?,?,?)', [
    b.edition_id, b.student_id, b.type, b.title, b.rank_obtained || null, b.sponsor_id || null,
  ]);
  await audit(req, 'award.create', 'award', r.insertId);
  res.status(201).json({ id: r.insertId });
});

// PATCH /awards/:id/deliver — marque la récompense comme remise.
router.patch('/:id/deliver', requireRole(...ORG), async (req, res) => {
  await query('UPDATE awards SET delivered = 1, delivered_at = NOW() WHERE id = ?', [req.params.id]);
  await audit(req, 'award.deliver', 'award', req.params.id);
  res.json({ ok: true });
});

/* ------------------------------ Certificats ------------------------------ */
// Référence publique de vérification, ex. CIE-3F9A12BC07.
const newRef = () => `CIE-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;

// GET /awards/certificates — certificats visibles selon le rôle.
router.get('/certificates', async (req, res) => {
  let where = '';
  const params = [];
  if (!hasRole(req.user, ...ORG)) {
    if (req.user.student) { where = 'WHERE c.student_id = ?'; params.push(req.user.student.id); }
    else if (req.user.school) { where = 'WHERE st.school_id = ?'; params.push(req.user.school.id); }
    else throw forbidden();
  }
  res.json(await query(
    `SELECT c.*, CONCAT(st.first_name,' ',st.last_name) AS holder, st.candidate_number, sc.name AS school, sub.name AS subject, ed.name AS edition
       FROM certificates c JOIN students st ON st.id = c.student_id JOIN schools sc ON sc.id = st.school_id
       JOIN editions ed ON ed.id = c.edition_id LEFT JOIN exams ex ON ex.id = c.exam_id LEFT JOIN subjects sub ON sub.id = ex.subject_id
       ${where} ORDER BY c.issued_at DESC LIMIT 1000`, params));
});

/**
 * Génération en lot pour une épreuve aux résultats définitifs :
 * participation (tous), finaliste (qualifiés au classement national publié).
 */
router.post('/certificates/generate', requireRole(...ORG), validate(z.object({ exam_id: z.number().int().positive() })), async (req, res) => {
  const exam = await one('SELECT * FROM exams WHERE id = ?', [req.body.exam_id]);
  if (!exam) throw notFound('Épreuve introuvable');
  if (!exam.results_final) throw badRequest('Les résultats définitifs doivent être publiés');
  const participants = await query('SELECT r.student_id, st.user_id FROM results r JOIN students st ON st.id = r.student_id WHERE r.exam_id = ?', [exam.id]);
  const qualified = await query(
    `SELECT re.student_id, re.position FROM ranking_entries re JOIN rankings rk ON rk.id = re.ranking_id
      WHERE rk.exam_id = ? AND rk.scope = 'national' AND rk.status = 'published' AND re.qualified = 1`, [exam.id]
  );
  let created = 0;
  for (const p of participants) {
    const q = qualified.find((x) => x.student_id === p.student_id);
    const type = q ? (q.position <= 3 ? 'laureat' : 'finaliste') : 'participation';
    const mention = q ? (q.position <= 3 ? `Lauréat(e) — ${q.position}${q.position === 1 ? 'er' : 'e'} rang national` : `Finaliste — ${q.position}e rang national`) : 'Participation aux qualifications';
    const r = await query('INSERT IGNORE INTO certificates (student_id, edition_id, exam_id, type, reference, mention, issued_by) VALUES (?,?,?,?,?,?,?)', [
      p.student_id, exam.edition_id, exam.id, type, newRef(), mention, req.user.id,
    ]);
    created += r.affectedRows;
  }
  await audit(req, 'certificate.generate', 'exam', exam.id, { created });
  await notify(participants.map((p) => p.user_id), 'Certificat disponible', `Votre certificat pour « ${exam.title} » est disponible au téléchargement.`, 'certificate');
  res.json({ ok: true, created });
});

/** Certificat PDF vérifiable (référence publique + URL de vérification). */
router.get('/certificates/:reference/pdf', async (req, res) => {
  const c = await one(
    `SELECT c.*, st.first_name, st.last_name, st.school_id, st.candidate_number, sc.name AS school, rg.name AS region,
            ed.name AS edition, ed.year, sub.name AS subject, l.name AS level
       FROM certificates c JOIN students st ON st.id = c.student_id JOIN schools sc ON sc.id = st.school_id JOIN regions rg ON rg.id = sc.region_id
       JOIN editions ed ON ed.id = c.edition_id LEFT JOIN exams ex ON ex.id = c.exam_id
       LEFT JOIN subjects sub ON sub.id = ex.subject_id LEFT JOIN levels l ON l.id = st.level_id
      WHERE c.reference = ?`, [req.params.reference]
  );
  if (!c) throw notFound('Certificat introuvable');
  const allowed = hasRole(req.user, ...ORG) || req.user.student?.id === c.student_id || req.user.school?.id === c.school_id;
  if (!allowed) throw forbidden();
  if (c.revoked) throw forbidden('Certificat révoqué');

  // Mise en page du certificat (A4 paysage) : cadres, bandeau tricolore, logos, textes.
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 0 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="certificat-${c.reference}.pdf"`);
  doc.pipe(res);
  const W = doc.page.width, H = doc.page.height;
  const navy = '#0F2B4C', blue = '#2563EB', gold = '#C9971C', orange = '#F77F00', green = '#009E60';
  doc.rect(0, 0, W, H).fill('#FFFFFF');
  doc.rect(24, 24, W - 48, H - 48).lineWidth(3).stroke(navy);
  doc.rect(34, 34, W - 68, H - 68).lineWidth(1).stroke(gold);
  // Bandeau tricolore (orange, blanc, vert)
  doc.rect(34, 34, (W - 68) / 3, 8).fill(orange);
  doc.rect(34 + (W - 68) * 2 / 3, 34, (W - 68) / 3, 8).fill(green);
  // Logos en coin (gauche et droite) pour un rendu officiel
  if (fs.existsSync(LOGO)) {
    doc.image(LOGO, 52, 52, { fit: [96, 96] });
    doc.image(LOGO, W - 148, 52, { fit: [96, 96] });
  }
  doc.fillColor(blue).font('Helvetica-Bold').fontSize(13).text('RÉPUBLIQUE DE CÔTE D’IVOIRE — CONCOURS INTERSCOLAIRE D’EXCELLENCE', 0, 70, { align: 'center', characterSpacing: 1 });
  doc.fillColor(navy).font('Helvetica-Bold').fontSize(29).text(c.type === 'participation' ? 'ATTESTATION DE PARTICIPATION' : 'CERTIFICAT D’EXCELLENCE', 150, 110, { align: 'center', width: W - 300 });
  doc.fillColor('#475569').font('Helvetica').fontSize(15).text('Le comité d’organisation certifie que', 0, 185, { align: 'center' });
  doc.fillColor(navy).font('Helvetica-Bold').fontSize(34).text(`${c.first_name} ${c.last_name}`, 0, 215, { align: 'center' });
  doc.fillColor('#475569').font('Helvetica').fontSize(14).text(`Candidat n° ${c.candidate_number} — ${c.school} (${c.region})`, 0, 262, { align: 'center' });
  doc.fillColor(gold).font('Helvetica-Bold').fontSize(20).text(c.mention || '', 0, 300, { align: 'center' });
  doc.fillColor('#334155').font('Helvetica').fontSize(14).text(`Épreuve de ${c.subject || '—'} · Classe de ${c.level || '—'} · ${c.edition}`, 0, 335, { align: 'center' });
  doc.fontSize(11).fillColor('#64748B').text(`Délivré le ${new Date(c.issued_at).toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' })}`, 80, H - 140);
  doc.text('Le Président du comité d’organisation', W - 380, H - 140, { width: 300, align: 'right' });
  doc.moveTo(W - 300, H - 95).lineTo(W - 80, H - 95).stroke('#CBD5E1');
  doc.fillColor(navy).font('Helvetica-Bold').fontSize(11).text(`Référence de vérification : ${c.reference}`, 80, H - 100);
  doc.font('Helvetica').fillColor('#64748B').fontSize(9).text(`Vérifiable sur la plateforme officielle, rubrique « Vérifier un certificat ».`, 80, H - 84);
  doc.end();
  await audit(req, 'certificate.download', 'certificate', c.id);
});

module.exports = router;
