/**
 * Correction des réponses rédigées (module M07) : file anonymisée, 1re correction, double correction
 * et arbitrage (écart > 25 % du barème). Chaque note recalcule le résultat de la copie.
 */
const router = require('express').Router();
const crypto = require('crypto');
const { z } = require('zod');
const { query, one, transaction } = require('../config/db');
const { requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { computeResult } = require('../services/scoring');
const { notFound, badRequest, forbidden } = require('../utils/errors');

router.use(requireRole('correcteur', 'pedagogie'));

const ARBITRATION_GAP = 0.25; // écart > 25 % du barème entre 2 correcteurs => arbitrage

// Copie anonymisée : le correcteur ne voit jamais l'identité du candidat.
const anonCode = (attemptId) => 'COPIE-' + crypto.createHash('sha256').update(`copie:${attemptId}`).digest('hex').slice(0, 8).toUpperCase();

/**
 * File de correction des réponses ouvertes.
 * mode = first (1re correction) | second (double correction) | arbitration
 */
router.get('/queue', async (req, res) => {
  const mode = ['first', 'second', 'arbitration'].includes(req.query.mode) ? req.query.mode : 'first';
  const params = [];
  let examFilter = '';
  if (req.query.exam_id) { examFilter = 'AND a.exam_id = ?'; params.push(req.query.exam_id); }
  const rows = await query(
    `SELECT an.id AS answer_id, an.attempt_id, an.text_answer, an.saved_at, q.id AS question_id, q.content, q.expected_answer,
            eq.points, e.id AS exam_id, e.title AS exam, sub.name AS subject, sub.color, e.results_final,
            (SELECT COUNT(*) FROM grading_records g WHERE g.answer_id = an.id AND g.round = 1 AND g.validated = 1) AS r1,
            (SELECT COUNT(*) FROM grading_records g WHERE g.answer_id = an.id AND g.round = 2 AND g.validated = 1) AS r2,
            (SELECT COUNT(*) FROM grading_records g WHERE g.answer_id = an.id AND g.round = 3 AND g.validated = 1) AS r3,
            (SELECT g.score FROM grading_records g WHERE g.answer_id = an.id AND g.round = 1 AND g.validated = 1 ORDER BY g.id DESC LIMIT 1) AS s1,
            (SELECT g.score FROM grading_records g WHERE g.answer_id = an.id AND g.round = 2 AND g.validated = 1 ORDER BY g.id DESC LIMIT 1) AS s2,
            (SELECT GROUP_CONCAT(g.grader_id) FROM grading_records g WHERE g.answer_id = an.id) AS graders
       FROM answers an JOIN attempts a ON a.id = an.attempt_id AND a.submitted_at IS NOT NULL
       JOIN questions q ON q.id = an.question_id AND q.type = 'open'
       JOIN exam_questions eq ON eq.exam_id = a.exam_id AND eq.question_id = q.id AND eq.neutralized = 0
       JOIN exams e ON e.id = a.exam_id JOIN subjects sub ON sub.id = e.subject_id
      WHERE e.results_final = 0 ${examFilter}
      ORDER BY an.saved_at LIMIT 500`,
    params
  );
  const me = String(req.user.id);
  const filtered = rows.filter((r) => {
    const already = (r.graders || '').split(',').includes(me);
    if (mode === 'first') return !r.r1;
    if (mode === 'second') return r.r1 && !r.r2 && !already;
    return r.r1 && r.r2 && !r.r3 && Math.abs(r.s1 - r.s2) > ARBITRATION_GAP * r.points && !already;
  });
  const counts = {
    first: rows.filter((r) => !r.r1).length,
    second: rows.filter((r) => r.r1 && !r.r2).length,
    arbitration: rows.filter((r) => r.r1 && r.r2 && !r.r3 && Math.abs(r.s1 - r.s2) > ARBITRATION_GAP * r.points).length,
    done: rows.filter((r) => r.r1).length,
  };
  res.json({
    mode,
    counts,
    data: filtered.slice(0, 100).map((r) => ({
      answer_id: r.answer_id, copy: anonCode(r.attempt_id), exam: r.exam, exam_id: r.exam_id, subject: r.subject, color: r.color,
      question: r.content, expected_answer: r.expected_answer, points: r.points, text_answer: r.text_answer,
      previous: mode === 'arbitration' ? [r.s1, r.s2] : undefined,
    })),
  });
});

// Note saisie par le correcteur + tour de correction (1, 2 ou 3).
const gradeSchema = z.object({
  score: z.number().min(0),
  comment: z.string().trim().max(500).optional(),
  round: z.number().int().min(1).max(3),
});

// POST /grading/:answerId — enregistre une note (contrôles : barème, correcteur différent, arbitrage réservé).
router.post('/:answerId', validate(gradeSchema), async (req, res) => {
  const ans = await one(
    `SELECT an.*, eq.points, e.results_final, a.exam_id FROM answers an JOIN attempts a ON a.id = an.attempt_id
       JOIN exams e ON e.id = a.exam_id JOIN exam_questions eq ON eq.exam_id = a.exam_id AND eq.question_id = an.question_id
      WHERE an.id = ?`, [req.params.answerId]
  );
  if (!ans) throw notFound('Réponse introuvable');
  if (ans.results_final) throw forbidden('Notes verrouillées : résultats définitifs publiés');
  if (req.body.score > Number(ans.points)) throw badRequest(`La note ne peut dépasser ${ans.points} points`);
  const prev = await query('SELECT grader_id, round, locked FROM grading_records WHERE answer_id = ?', [ans.id]);
  if (prev.some((p) => p.locked)) throw forbidden('Note verrouillée');
  if (req.body.round > 1 && prev.some((p) => p.grader_id === req.user.id)) throw forbidden('Une double correction / un arbitrage doit être fait par un autre correcteur');
  if (req.body.round === 2 && !prev.some((p) => p.round === 1)) throw badRequest('La 1re correction est requise');
  if (req.body.round === 3 && !(prev.some((p) => p.round === 1) && prev.some((p) => p.round === 2))) throw badRequest('Arbitrage possible après double correction uniquement');
  if (req.body.round === 3 && !(await one('SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND r.code IN ("pedagogie","admin")', [req.user.id]))) {
    throw forbidden("L'arbitrage est réservé au responsable pédagogique");
  }
  const out = await transaction(async (conn) => {
    await conn.query(
      'INSERT INTO grading_records (answer_id, grader_id, score, comment, round, validated) VALUES (?,?,?,?,?,1)',
      [ans.id, req.user.id, req.body.score, req.body.comment || null, req.body.round]
    );
    return computeResult(conn, ans.attempt_id, { bumpVersion: true });
  });
  await audit(req, 'grading.record', 'answer', ans.id, { round: req.body.round, score: req.body.score });
  res.status(201).json({ ok: true, result: out });
});

// GET /grading/stats — avancement de la correction par épreuve.
router.get('/stats', async (_req, res) => {
  const rows = await query(
    `SELECT e.id, e.title, sub.name AS subject,
            COUNT(an.id) AS open_answers,
            SUM(EXISTS(SELECT 1 FROM grading_records g WHERE g.answer_id = an.id AND g.validated = 1)) AS graded
       FROM answers an JOIN attempts a ON a.id = an.attempt_id AND a.submitted_at IS NOT NULL
       JOIN questions q ON q.id = an.question_id AND q.type = 'open'
       JOIN exams e ON e.id = a.exam_id JOIN subjects sub ON sub.id = e.subject_id
      GROUP BY e.id ORDER BY e.id`
  );
  res.json(rows);
});

module.exports = router;
