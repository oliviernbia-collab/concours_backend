/**
 * Résultats : consultation par le candidat, par l'établissement et par l'organisation,
 * puis publication provisoire (ouvre les réclamations) et définitive (verrouille les notes).
 */
const router = require('express').Router();
const { z } = require('zod');
const { query, one, transaction } = require('../config/db');
const { requireRole, hasRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { notify } = require('../utils/notify');
const { notFound, badRequest, forbidden } = require('../utils/errors');
const { openScore } = require('../services/scoring');

/** Résultats du candidat connecté, visibles selon le calendrier de publication. */
router.get('/mine', requireRole('candidat'), async (req, res) => {
  const st = req.user.student;
  if (!st) throw forbidden();
  const rows = await query(
    `SELECT r.id, r.score, r.max_score, r.status, r.calc_version, r.duration_seconds, e.id AS exam_id, e.title, e.results_final,
            e.results_published_at, sub.name AS subject, sub.color, sub.icon, ed.appeal_days,
            (SELECT re.position FROM ranking_entries re JOIN rankings rk ON rk.id = re.ranking_id
              WHERE rk.exam_id = e.id AND rk.scope = 'national' AND rk.status = 'published' AND re.student_id = r.student_id LIMIT 1) AS national_rank,
            (SELECT re.qualified FROM ranking_entries re JOIN rankings rk ON rk.id = re.ranking_id
              WHERE rk.exam_id = e.id AND rk.scope = 'national' AND rk.status = 'published' AND re.student_id = r.student_id LIMIT 1) AS qualified,
            (SELECT COUNT(*) FROM results r2 WHERE r2.exam_id = e.id) AS participants,
            (SELECT ROUND(AVG(r2.score),2) FROM results r2 WHERE r2.exam_id = e.id) AS average,
            (SELECT ap.status FROM appeals ap WHERE ap.result_id = r.id LIMIT 1) AS appeal_status
       FROM results r JOIN exams e ON e.id = r.exam_id JOIN subjects sub ON sub.id = e.subject_id JOIN editions ed ON ed.id = e.edition_id
      WHERE r.student_id = ? AND e.results_published = 1 ORDER BY e.window_start`, [st.id]
  );
  const now = Date.now();
  for (const r of rows) {
    const deadline = new Date(r.results_published_at).getTime() + r.appeal_days * 86400000;
    r.appeal_deadline = new Date(deadline);
    r.can_appeal = !r.results_final && !r.appeal_status && now < deadline;
  }
  res.json(rows);
});

// GET /results/:id/review — copie corrigée du candidat, visible après les résultats DÉFINITIFS :
// sa réponse, la bonne réponse, l'explication et les points obtenus pour chaque question.
router.get('/:id/review', requireRole('candidat'), async (req, res) => {
  const st = req.user.student;
  const r = await one(
    `SELECT r.*, a.question_order, a.id AS attempt_id, e.title, e.results_final, sub.name AS subject
       FROM results r JOIN attempts a ON a.id = r.attempt_id JOIN exams e ON e.id = r.exam_id JOIN subjects sub ON sub.id = e.subject_id
      WHERE r.id = ? AND r.student_id = ?`, [req.params.id, st?.id || 0]
  );
  if (!r) throw notFound('Résultat introuvable');
  if (!r.results_final) throw forbidden('La copie corrigée sera disponible après la publication des résultats définitifs');
  const order = JSON.parse(r.question_order);
  const qs = await query(
    `SELECT q.id, q.type, q.content, q.explanation, q.expected_answer, eq.points, eq.neutralized
       FROM exam_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = ?`, [r.exam_id]
  );
  const choices = await query('SELECT id, question_id, label, is_correct FROM question_choices WHERE question_id IN (?) ORDER BY position', [order]);
  const answers = await query('SELECT id, question_id, choice_id, text_answer, auto_score FROM answers WHERE attempt_id = ?', [r.attempt_id]);
  const grades = answers.length
    ? await query('SELECT answer_id, score, round, validated, comment FROM grading_records WHERE answer_id IN (?)', [answers.map((x) => x.id)])
    : [];
  const byId = Object.fromEntries(qs.map((q) => [q.id, q]));
  const items = order.filter((id) => byId[id]).map((id, i) => {
    const q = byId[id];
    const an = answers.find((x) => x.question_id === id);
    let obtained = null;
    let comment = null;
    if (q.type === 'mcq') obtained = an ? Number(an.auto_score || 0) : 0;
    else if (an) {
      const g = grades.filter((x) => x.answer_id === an.id);
      obtained = openScore(g);
      comment = g.filter((x) => x.validated && x.comment).map((x) => x.comment).pop() || null;
    } else obtained = 0;
    return {
      number: i + 1, type: q.type, content: q.content, points: Number(q.points), neutralized: !!q.neutralized,
      explanation: q.explanation, expected_answer: q.type === 'open' ? q.expected_answer : null,
      choices: choices.filter((c) => c.question_id === id).map((c) => ({ id: c.id, label: c.label, correct: !!c.is_correct, chosen: an?.choice_id === c.id })),
      text_answer: an?.text_answer || null, obtained, comment,
    };
  });
  await audit(req, 'result.review', 'result', r.id);
  res.json({ title: r.title, subject: r.subject, score: r.score, max_score: r.max_score, items });
});

/** Résultats publiés des candidats d'un établissement. */
router.get('/school', requireRole('etablissement'), async (req, res) => {
  const schoolId = req.user.school?.id;
  if (!schoolId) throw forbidden();
  res.json(await query(
    `SELECT r.score, r.max_score, r.status, st.candidate_number, st.first_name, st.last_name, l.name AS level, se.code AS series,
            e.title, sub.name AS subject, sub.color,
            (SELECT re.position FROM ranking_entries re JOIN rankings rk ON rk.id = re.ranking_id
              WHERE rk.exam_id = e.id AND rk.scope='national' AND rk.status='published' AND re.student_id = st.id LIMIT 1) AS national_rank
       FROM results r JOIN students st ON st.id = r.student_id JOIN exams e ON e.id = r.exam_id JOIN subjects sub ON sub.id = e.subject_id
       JOIN levels l ON l.id = st.level_id LEFT JOIN series se ON se.id = st.series_id
      WHERE st.school_id = ? AND e.results_published = 1 ORDER BY e.id, r.score DESC`, [schoolId]));
});

/** Vue organisation / pédagogie : tous les résultats d'une épreuve. */
// GET /results?exam_id= — tous les résultats d'une épreuve + distribution des notes.
router.get('/', requireRole('organisation', 'pedagogie', 'correcteur'), async (req, res) => {
  if (!req.query.exam_id) throw badRequest('exam_id requis');
  const exam = await one('SELECT id, title, results_published, results_final, results_published_at FROM exams WHERE id = ?', [req.query.exam_id]);
  if (!exam) throw notFound('Épreuve introuvable');
  const rows = await query(
    `SELECT r.id, r.score, r.max_score, r.status, r.pending_manual, r.calc_version, r.duration_seconds, r.computed_at,
            st.id AS student_id, st.candidate_number, st.first_name, st.last_name, sc.name AS school, rg.name AS region
       FROM results r JOIN students st ON st.id = r.student_id JOIN schools sc ON sc.id = st.school_id JOIN regions rg ON rg.id = sc.region_id
      WHERE r.exam_id = ? ORDER BY r.score DESC, r.duration_seconds ASC`, [exam.id]
  );
  const dist = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const r of rows) dist[Math.min(9, Math.floor((r.score / r.max_score) * 10))] += 1;
  res.json({ exam, data: rows, distribution: dist, pending_manual: rows.reduce((s, r) => s + r.pending_manual, 0) });
});

/**
 * Publication des résultats d'une épreuve (transactionnelle) :
 *  - final=false : résultats provisoires (ouvre la période de réclamation)
 *  - final=true  : résultats définitifs, notes verrouillées
 */
router.post('/exams/:examId/publish', requireRole('organisation'), validate(z.object({ final: z.boolean().default(false) })), async (req, res) => {
  const exam = await one(`SELECT e.*, ed.appeal_days FROM exams e JOIN editions ed ON ed.id = e.edition_id WHERE e.id = ?`, [req.params.examId]);
  if (!exam) throw notFound('Épreuve introuvable');
  const [{ pending }] = await query('SELECT COALESCE(SUM(pending_manual),0) AS pending FROM results WHERE exam_id = ?', [exam.id]);
  if (pending > 0) throw badRequest(`${pending} réponse(s) ouverte(s) restent à corriger`);
  const inProgress = await one(`SELECT COUNT(*) AS n FROM attempts WHERE exam_id = ? AND status = 'in_progress'`, [exam.id]);
  if (inProgress.n) throw badRequest(`${inProgress.n} copie(s) encore en cours de composition`);
  if (req.body.final) {
    if (!exam.results_published) throw badRequest('Publiez d’abord les résultats provisoires');
    const open = await one(`SELECT COUNT(*) AS n FROM appeals ap JOIN results r ON r.id = ap.result_id WHERE r.exam_id = ? AND ap.status IN ('submitted','in_review')`, [exam.id]);
    if (open.n) throw badRequest(`${open.n} réclamation(s) non traitée(s)`);
  }
  await transaction(async (conn) => {
    await conn.query('UPDATE results SET status = ? WHERE exam_id = ?', [req.body.final ? 'final' : 'validated', exam.id]);
    await conn.query(
      'UPDATE exams SET results_published = 1, results_published_at = COALESCE(results_published_at, NOW()), results_final = ?, status = "closed" WHERE id = ?',
      [req.body.final ? 1 : 0, exam.id]
    );
    if (req.body.final) {
      await conn.query(
        `UPDATE grading_records g JOIN answers an ON an.id = g.answer_id JOIN attempts a ON a.id = an.attempt_id SET g.locked = 1 WHERE a.exam_id = ?`, [exam.id]
      );
    }
    await audit(req, req.body.final ? 'results.publish_final' : 'results.publish_provisional', 'exam', exam.id, null, 'success', conn);
  });
  const users = await query('SELECT st.user_id FROM results r JOIN students st ON st.id = r.student_id WHERE r.exam_id = ?', [exam.id]);
  await notify(users.map((u) => u.user_id), req.body.final ? 'Résultats définitifs' : 'Résultats provisoires disponibles',
    req.body.final ? `Les résultats définitifs de « ${exam.title} » sont publiés.` : `Vos résultats provisoires de « ${exam.title} » sont disponibles. Vous disposez de ${exam.appeal_days} jours pour une éventuelle réclamation.`, 'result');
  res.json({ ok: true });
});

module.exports = router;
