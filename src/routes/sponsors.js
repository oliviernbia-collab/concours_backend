/**
 * Partenaires (module M12) : fiches, engagements et visibilité (organisation),
 * et rapport agrégé pour les sponsors — sans aucune donnée individuelle d'élève.
 */
const router = require('express').Router();
const { z } = require('zod');
const { query, one } = require('../config/db');
const { requireRole } = require('../middleware/auth');
const { validate, validatePartial } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { notFound, badRequest } = require('../utils/errors');

/** Rapport agrégé pour les partenaires : aucune donnée individuelle d'élève. */
router.get('/report', requireRole('sponsor', 'organisation'), async (req, res) => {
  const edition = await one(`SELECT id, name, year FROM editions WHERE status <> 'draft' ORDER BY year DESC LIMIT 1`);
  const eid = edition?.id || 0;
  const [totals] = await query(
    `SELECT (SELECT COUNT(*) FROM schools WHERE status='validated') AS schools,
            (SELECT COUNT(*) FROM students WHERE edition_id=? AND status='verified') AS candidates,
            (SELECT COUNT(*) FROM students WHERE edition_id=? AND status='verified' AND gender='F') AS girls,
            (SELECT COUNT(*) FROM attempts a JOIN exams e ON e.id=a.exam_id WHERE e.edition_id=? AND a.submitted_at IS NOT NULL) AS copies,
            (SELECT COUNT(DISTINCT c.student_id) FROM convocations c JOIN final_events fe ON fe.id=c.final_event_id WHERE fe.edition_id=?) AS finalists,
            (SELECT COUNT(*) FROM certificates WHERE edition_id=?) AS certificates`,
    [eid, eid, eid, eid, eid]
  );
  const byRegion = await query(
    `SELECT rg.name AS region, COUNT(st.id) AS candidates FROM regions rg
       LEFT JOIN schools sc ON sc.region_id = rg.id LEFT JOIN students st ON st.school_id = sc.id AND st.edition_id = ? AND st.status='verified'
      GROUP BY rg.id ORDER BY candidates DESC`, [eid]);
  const bySubject = await query(
    `SELECT sub.name AS subject, sub.color, COUNT(r.id) AS copies, ROUND(AVG(r.score),1) AS average
       FROM subjects sub LEFT JOIN exams e ON e.subject_id = sub.id AND e.edition_id = ? LEFT JOIN results r ON r.exam_id = e.id
      GROUP BY sub.id ORDER BY sub.id`, [eid]);
  const sponsor = req.user.roles.includes('sponsor') ? await one('SELECT name, tier, commitment, visibility, amount_fcfa FROM sponsors WHERE user_id = ?', [req.user.id]) : null;
  res.json({ edition, totals, byRegion, bySubject, sponsor });
});

// Toutes les routes suivantes sont réservées au comité d'organisation.
router.use(requireRole('organisation'));

// GET /sponsors — liste des partenaires.
router.get('/', async (_req, res) => {
  res.json(await query('SELECT sp.*, sub.name AS subject FROM sponsors sp LEFT JOIN subjects sub ON sub.id = sp.subject_id ORDER BY FIELD(sp.status,"active","signed","prospect","ended"), sp.amount_fcfa DESC'));
});

// Champs d'une fiche partenaire (logo : URL absolue ou chemin /images/...).
const spSchema = z.object({
  name: z.string().trim().min(2).max(160),
  tier: z.enum(['principal', 'discipline', 'technique', 'institutionnel', 'media']),
  subject_id: z.coerce.number().int().positive().nullish(),
  logo_url: z.string().trim().max(255).regex(/^(https?:\/\/|\/)/, 'URL absolue ou chemin commençant par /').nullish().or(z.literal('')),
  website: z.string().trim().url().max(255).nullish().or(z.literal('')),
  contact_name: z.string().trim().max(120).nullish(),
  contact_email: z.string().trim().email().max(160).nullish().or(z.literal('')),
  commitment: z.string().max(5000).nullish(),
  amount_fcfa: z.coerce.number().int().min(0).default(0),
  in_kind: z.string().trim().max(255).nullish(),
  visibility: z.string().trim().max(255).nullish(),
  status: z.enum(['prospect', 'signed', 'active', 'ended']).default('prospect'),
});

// POST /sponsors — ajout d'un partenaire.
router.post('/', validate(spSchema), async (req, res) => {
  const b = req.body;
  const cols = Object.keys(b);
  const r = await query(`INSERT INTO sponsors (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, cols.map((c) => b[c] || (c === 'amount_fcfa' ? 0 : null)));
  await audit(req, 'sponsor.create', 'sponsor', r.insertId);
  res.status(201).json({ id: r.insertId });
});

// PUT /sponsors/:id — modification.
router.put('/:id', validatePartial(spSchema), async (req, res) => {
  if (!(await one('SELECT id FROM sponsors WHERE id = ?', [req.params.id]))) throw notFound('Partenaire introuvable');
  const cols = Object.keys(req.body);
  if (!cols.length) throw badRequest('Aucune modification');
  await query(`UPDATE sponsors SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...cols.map((c) => req.body[c] ?? null), req.params.id]);
  await audit(req, 'sponsor.update', 'sponsor', req.params.id, { fields: cols });
  res.json({ ok: true });
});

// DELETE /sponsors/:id — suppression.
router.delete('/:id', async (req, res) => {
  await query('DELETE FROM sponsors WHERE id = ?', [req.params.id]);
  await audit(req, 'sponsor.delete', 'sponsor', req.params.id);
  res.json({ ok: true });
});

module.exports = router;
