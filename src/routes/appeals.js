/**
 * Réclamations (module M09) : dépôt par le candidat dans le délai prévu,
 * examen par le jury, décision motivée et historique de la note avant / après.
 */
const router = require('express').Router();
const { z } = require('zod');
const { query, one, transaction } = require('../config/db');
const { requireRole, hasRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { notify, notifyRoles } = require('../utils/notify');
const { round2 } = require('../utils/helpers');
const { notFound, badRequest, forbidden } = require('../utils/errors');

const JURY = ['pedagogie', 'correcteur', 'organisation'];

// GET /appeals — le jury voit tout, l'établissement ses élèves, le candidat ses propres réclamations.
router.get('/', async (req, res) => {
  const where = [];
  const params = [];
  if (hasRole(req.user, ...JURY)) {
    if (req.query.status) { where.push('ap.status = ?'); params.push(req.query.status); }
  } else if (req.user.school && hasRole(req.user, 'etablissement')) {
    where.push('st.school_id = ?'); params.push(req.user.school.id);
  } else if (req.user.student) {
    where.push('ap.student_id = ?'); params.push(req.user.student.id);
  } else throw forbidden();
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  res.json(await query(
    `SELECT ap.*, r.score AS current_score, r.max_score, e.title AS exam, sub.name AS subject, sub.color,
            st.candidate_number, st.first_name, st.last_name, sc.name AS school,
            CONCAT(u.first_name,' ',u.last_name) AS decided_by_name
       FROM appeals ap JOIN results r ON r.id = ap.result_id JOIN exams e ON e.id = r.exam_id JOIN subjects sub ON sub.id = e.subject_id
       JOIN students st ON st.id = ap.student_id JOIN schools sc ON sc.id = st.school_id LEFT JOIN users u ON u.id = ap.decided_by
       ${w} ORDER BY FIELD(ap.status,'submitted','in_review','accepted','rejected'), ap.created_at DESC`, params));
});

/** Dépôt d'une réclamation par le candidat, dans le délai défini par l'édition. */
router.post('/', requireRole('candidat'), validate(z.object({ result_id: z.number().int().positive(), reason: z.string().trim().min(20, 'Motivez votre réclamation (20 caractères minimum)').max(3000) })), async (req, res) => {
  const st = req.user.student;
  const r = await one(
    `SELECT r.*, e.results_published, e.results_published_at, e.results_final, e.title, ed.appeal_days
       FROM results r JOIN exams e ON e.id = r.exam_id JOIN editions ed ON ed.id = e.edition_id WHERE r.id = ? AND r.student_id = ?`,
    [req.body.result_id, st?.id || 0]
  );
  if (!r) throw notFound('Résultat introuvable');
  if (!r.results_published || r.results_final) throw forbidden('Les réclamations ne sont pas ouvertes pour cette épreuve');
  if (Date.now() > new Date(r.results_published_at).getTime() + r.appeal_days * 86400000) throw forbidden('Le délai de réclamation est dépassé');
  const ins = await query('INSERT INTO appeals (student_id, result_id, reason, score_before) VALUES (?,?,?,?)', [st.id, r.id, req.body.reason, r.score]);
  await audit(req, 'appeal.create', 'appeal', ins.insertId, { result_id: r.id });
  await notifyRoles(['pedagogie', 'organisation'], 'Nouvelle réclamation', `Réclamation déposée sur « ${r.title} ».`, 'appeal');
  res.status(201).json({ id: ins.insertId });
});

// Décision du jury : statut, motivation et nouvelle note éventuelle.
const decideSchema = z.object({
  status: z.enum(['in_review', 'accepted', 'rejected']),
  decision: z.string().trim().max(3000).optional(),
  new_score: z.number().min(0).optional(),
});

/** Décision motivée ; toute modification de note est historisée (avant / après, décideur, horodatage). */
router.patch('/:id', requireRole('pedagogie', 'correcteur'), validate(decideSchema), async (req, res) => {
  const ap = await one('SELECT ap.*, r.max_score, r.exam_id, st.user_id FROM appeals ap JOIN results r ON r.id = ap.result_id JOIN students st ON st.id = ap.student_id WHERE ap.id = ?', [req.params.id]);
  if (!ap) throw notFound('Réclamation introuvable');
  if (['accepted', 'rejected'].includes(ap.status)) throw forbidden('Réclamation déjà tranchée');
  const b = req.body;
  if (b.status !== 'in_review' && (!b.decision || b.decision.length < 10)) throw badRequest('Une décision motivée est obligatoire');
  if (b.new_score !== undefined && b.new_score > ap.max_score) throw badRequest(`Note maximale : ${ap.max_score}`);
  await transaction(async (conn) => {
    if (b.status === 'accepted' && b.new_score !== undefined) {
      await conn.query('UPDATE results SET score = ?, calc_version = calc_version + 1, computed_at = NOW() WHERE id = ?', [round2(b.new_score), ap.result_id]);
    }
    await conn.query('UPDATE appeals SET status = ?, decision = ?, score_after = ?, decided_by = ?, decided_at = ? WHERE id = ?', [
      b.status, b.decision || null, b.status === 'accepted' && b.new_score !== undefined ? round2(b.new_score) : (b.status === 'in_review' ? null : ap.score_before),
      b.status === 'in_review' ? null : req.user.id, b.status === 'in_review' ? null : new Date(), ap.id,
    ]);
    await audit(req, 'appeal.decide', 'appeal', ap.id, { status: b.status, before: ap.score_before, after: b.new_score }, 'success', conn);
  });
  if (b.status !== 'in_review') {
    await notify(ap.user_id, 'Décision sur votre réclamation', b.status === 'accepted' ? `Réclamation acceptée. ${b.decision}` : `Réclamation rejetée. ${b.decision}`, 'appeal');
  }
  res.json({ ok: true });
});

module.exports = router;
