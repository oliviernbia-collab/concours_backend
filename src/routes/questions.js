/**
 * Banque de questions (module M05), réservée aux responsables pédagogiques :
 * QCM et réponses rédigées, versionnement, validation, archivage. Chaque consultation est journalisée.
 */
const router = require('express').Router();
const { z } = require('zod');
const { query, one, transaction } = require('../config/db');
const { requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { paginate } = require('../utils/helpers');
const { notFound, badRequest, forbidden } = require('../utils/errors');

// Banque cloisonnée : accès réservé aux responsables pédagogiques (et admin).
router.use(requireRole('pedagogie'));

// GET /questions — liste paginée et filtrable + compteurs par statut.
router.get('/', async (req, res) => {
  const { limit, offset, page } = paginate(req.query);
  const where = [];
  const params = [];
  for (const k of ['subject_id', 'level_id', 'series_id', 'status', 'type', 'difficulty']) {
    if (req.query[k]) { where.push(`q.${k} = ?`); params.push(req.query[k]); }
  }
  if (req.query.q) { where.push('(q.content LIKE ? OR q.chapter LIKE ? OR q.competence LIKE ?)'); params.push(...Array(3).fill(`%${req.query.q}%`)); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = await query(
    `SELECT q.id, q.type, q.difficulty, q.chapter, q.competence, q.points, q.version, q.status, q.created_at,
            LEFT(q.content, 220) AS content, sub.name AS subject, sub.color, l.name AS level, se.code AS series,
            (SELECT COUNT(*) FROM exam_questions eq WHERE eq.question_id = q.id) AS used_in
       FROM questions q JOIN subjects sub ON sub.id = q.subject_id JOIN levels l ON l.id = q.level_id
       LEFT JOIN series se ON se.id = q.series_id ${w}
      ORDER BY q.updated_at DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  const [{ total }] = await query(`SELECT COUNT(*) AS total FROM questions q ${w}`, params);
  const stats = await query('SELECT status, COUNT(*) AS n FROM questions GROUP BY status');
  await audit(req, 'question.list', 'question', null, { filters: req.query });
  res.json({ data: rows, total, page, limit, stats });
});

// GET /questions/:id — détail avec les choix (et la bonne réponse : réservé à la pédagogie).
router.get('/:id', async (req, res) => {
  const q = await one('SELECT * FROM questions WHERE id = ?', [req.params.id]);
  if (!q) throw notFound('Question introuvable');
  q.choices = await query('SELECT id, label, is_correct, position FROM question_choices WHERE question_id = ? ORDER BY position', [q.id]);
  await audit(req, 'question.view', 'question', q.id); // consultation sensible journalisée
  res.json(q);
});

// Schéma d'un choix de QCM et d'une question.
const choice = z.object({ label: z.string().trim().min(1).max(1000), is_correct: z.boolean().default(false) });
const qSchema = z.object({
  subject_id: z.coerce.number().int().positive(),
  level_id: z.coerce.number().int().positive(),
  series_id: z.coerce.number().int().positive().nullish(),
  chapter: z.string().trim().max(120).nullish(),
  competence: z.string().trim().max(120).nullish(),
  difficulty: z.coerce.number().int().min(1).max(3).default(2),
  type: z.enum(['mcq', 'open']),
  content: z.string().trim().min(5).max(10000),
  expected_answer: z.string().max(10000).nullish(),
  explanation: z.string().max(10000).nullish(),
  points: z.coerce.number().min(0.5).max(100).default(5),
  choices: z.array(choice).max(8).default([]),
});

// Un QCM doit avoir au moins 2 choix et exactement une bonne réponse.
function checkChoices(b) {
  if (b.type === 'mcq') {
    if (b.choices.length < 2) throw badRequest('Un QCM doit comporter au moins 2 choix');
    if (b.choices.filter((c) => c.is_correct).length !== 1) throw badRequest('Un QCM à réponse unique doit avoir exactement une bonne réponse');
  }
}

// POST /questions — création (statut brouillon).
router.post('/', validate(qSchema), async (req, res) => {
  const b = req.body;
  checkChoices(b);
  const id = await transaction(async (conn) => {
    const [r] = await conn.query(
      `INSERT INTO questions (subject_id, level_id, series_id, chapter, competence, difficulty, type, content, expected_answer, explanation, points, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [b.subject_id, b.level_id, b.series_id || null, b.chapter || null, b.competence || null, b.difficulty, b.type, b.content, b.expected_answer || null, b.explanation || null, b.points, req.user.id]
    );
    if (b.type === 'mcq') {
      await conn.query('INSERT INTO question_choices (question_id, label, is_correct, position) VALUES ?', [b.choices.map((c, i) => [r.insertId, c.label, c.is_correct ? 1 : 0, i + 1])]);
    }
    return r.insertId;
  });
  await audit(req, 'question.create', 'question', id);
  res.status(201).json({ id });
});

/** Modification : une question validée repasse en brouillon avec une nouvelle version. */
router.put('/:id', validate(qSchema), async (req, res) => {
  const q = await one('SELECT id, status, version FROM questions WHERE id = ?', [req.params.id]);
  if (!q) throw notFound('Question introuvable');
  const used = await one(
    `SELECT eq.exam_id FROM exam_questions eq JOIN exams e ON e.id = eq.exam_id WHERE eq.question_id = ? AND e.status <> 'draft' LIMIT 1`, [q.id]
  );
  if (used) throw forbidden('Question utilisée dans une épreuve publiée : créez une nouvelle question ou neutralisez-la.');
  const b = req.body;
  checkChoices(b);
  await transaction(async (conn) => {
    await conn.query(
      `UPDATE questions SET subject_id=?, level_id=?, series_id=?, chapter=?, competence=?, difficulty=?, type=?, content=?, expected_answer=?, explanation=?, points=?,
              version = version + 1, status = 'draft', validated_by = NULL, validated_at = NULL WHERE id = ?`,
      [b.subject_id, b.level_id, b.series_id || null, b.chapter || null, b.competence || null, b.difficulty, b.type, b.content, b.expected_answer || null, b.explanation || null, b.points, q.id]
    );
    await conn.query('DELETE FROM question_choices WHERE question_id = ?', [q.id]);
    if (b.type === 'mcq') {
      await conn.query('INSERT INTO question_choices (question_id, label, is_correct, position) VALUES ?', [b.choices.map((c, i) => [q.id, c.label, c.is_correct ? 1 : 0, i + 1])]);
    }
  });
  await audit(req, 'question.update', 'question', q.id, { version: q.version + 1 });
  res.json({ ok: true, version: q.version + 1 });
});

// PATCH /questions/:id/status — validation, retour en brouillon ou archivage.
router.patch('/:id/status', validate(z.object({ status: z.enum(['draft', 'validated', 'archived']) })), async (req, res) => {
  const q = await one('SELECT id, created_by FROM questions WHERE id = ?', [req.params.id]);
  if (!q) throw notFound('Question introuvable');
  const v = req.body.status === 'validated';
  await query('UPDATE questions SET status = ?, validated_by = ?, validated_at = ? WHERE id = ?', [req.body.status, v ? req.user.id : null, v ? new Date() : null, q.id]);
  await audit(req, 'question.status', 'question', q.id, { status: req.body.status });
  res.json({ ok: true });
});

module.exports = router;
