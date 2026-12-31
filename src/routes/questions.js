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
const { computeResult } = require('../services/scoring');
const { notifyRoles } = require('../utils/notify');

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
  if (req.query.reserve === '1') where.push('q.is_reserve = 1');
  if (req.query.q) { where.push('(q.content LIKE ? OR q.chapter LIKE ? OR q.competence LIKE ?)'); params.push(...Array(3).fill(`%${req.query.q}%`)); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = await query(
    `SELECT q.id, q.type, q.difficulty, q.chapter, q.competence, q.points, q.version, q.status, q.is_reserve, q.compromised_at, q.compromised_reason, q.created_at,
            LEFT(q.content, 220) AS content, sub.name AS subject, sub.color, l.name AS level, se.code AS series,
            (SELECT COUNT(*) FROM exam_questions eq WHERE eq.question_id = q.id) AS used_in
       FROM questions q JOIN subjects sub ON sub.id = q.subject_id JOIN levels l ON l.id = q.level_id
       LEFT JOIN series se ON se.id = q.series_id ${w}
      ORDER BY q.updated_at DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  const [{ total }] = await query(`SELECT COUNT(*) AS total FROM questions q ${w}`, params);
  const stats = await query('SELECT status, COUNT(*) AS n FROM questions GROUP BY status');
  const [{ reserve }] = await query("SELECT COUNT(*) AS reserve FROM questions WHERE is_reserve = 1 AND status = 'validated'");
  stats.push({ status: 'reserve', n: reserve });
  await audit(req, 'question.list', 'question', null, { filters: req.query });
  res.json({ data: rows, total, page, limit, stats });
});

// GET /questions/:id — détail avec les choix (et la bonne réponse : réservé à la pédagogie).
router.get('/:id', async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return next(); // /coverage, /curriculum… : routes déclarées plus bas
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
  if (q.status === 'compromised') throw forbidden('Question compromise : elle ne peut plus être modifiée ni réutilisée.');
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
  const q = await one('SELECT id, created_by, status FROM questions WHERE id = ?', [req.params.id]);
  if (!q) throw notFound('Question introuvable');
  // Une question compromise (fuite) ne revient jamais dans la banque active
  if (q.status === 'compromised') throw forbidden('Question compromise : elle ne peut plus être réutilisée. Créez une nouvelle question.');
  const v = req.body.status === 'validated';
  await query('UPDATE questions SET status = ?, validated_by = ?, validated_at = ? WHERE id = ?', [req.body.status, v ? req.user.id : null, v ? new Date() : null, q.id]);
  await audit(req, 'question.status', 'question', q.id, { status: req.body.status });
  res.json({ ok: true });
});

/* ----------------------------------------------------------------------------
 * Couverture du programme : plan des chapitres attendus (curriculum_chapters) comparé à la banque.
 * Un chapitre est « couvert » quand il atteint son objectif de questions validées.
 * Les questions sans série comptent pour toutes les séries du niveau.
 * -------------------------------------------------------------------------- */
router.get('/coverage', async (req, res) => {
  const params = [];
  const where = [];
  if (req.query.level_id) { where.push('cc.level_id = ?'); params.push(req.query.level_id); }
  if (req.query.subject_id) { where.push('cc.subject_id = ?'); params.push(req.query.subject_id); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const chapters = await query(
    `SELECT cc.*, su.name AS subject, su.color, lv.name AS level, se.code AS series,
            COUNT(q.id) AS validated_questions,
            SUM(q.difficulty = 1) AS easy, SUM(q.difficulty = 2) AS medium, SUM(q.difficulty = 3) AS hard
       FROM curriculum_chapters cc
       JOIN subjects su ON su.id = cc.subject_id JOIN levels lv ON lv.id = cc.level_id LEFT JOIN series se ON se.id = cc.series_id
       LEFT JOIN questions q ON q.subject_id = cc.subject_id AND q.level_id = cc.level_id AND q.chapter = cc.chapter
            AND q.status = 'validated' AND (cc.series_id IS NULL OR q.series_id IS NULL OR q.series_id = cc.series_id)
       ${w} GROUP BY cc.id ORDER BY lv.id, su.id, se.code, cc.position`, params
  );
  // Chapitres présents dans la banque mais absents du plan (à rattacher ou à corriger)
  const offPlan = await query(
    `SELECT su.name AS subject, lv.name AS level, q.chapter, COUNT(*) AS questions
       FROM questions q JOIN subjects su ON su.id = q.subject_id JOIN levels lv ON lv.id = q.level_id
      WHERE q.status <> 'compromised' ${req.query.level_id ? 'AND q.level_id = ?' : ''} ${req.query.subject_id ? 'AND q.subject_id = ?' : ''}
        AND NOT EXISTS (SELECT 1 FROM curriculum_chapters cc WHERE cc.subject_id = q.subject_id AND cc.level_id = q.level_id AND cc.chapter = q.chapter)
      GROUP BY q.subject_id, q.level_id, q.chapter ORDER BY lv.name, su.name`, params
  );
  const total = chapters.length;
  const covered = chapters.filter((c) => c.validated_questions >= c.target_questions).length;
  const empty = chapters.filter((c) => !c.validated_questions).length;
  const needed = chapters.reduce((n, c) => n + Math.max(0, c.target_questions - c.validated_questions), 0);
  res.json({ summary: { total, covered, empty, needed, rate: total ? Math.round((covered / total) * 100) : 0 }, chapters, off_plan: offPlan });
});

const chapterSchema = z.object({
  subject_id: z.coerce.number().int().positive(), level_id: z.coerce.number().int().positive(),
  series_id: z.preprocess((v) => (v === '' || v === undefined ? null : v), z.coerce.number().int().positive().nullable()).optional(),
  chapter: z.string().trim().min(2).max(120),
  target_questions: z.coerce.number().int().min(1).max(200).default(6),
  validated: z.boolean().default(false),
});
// Ajout / modification / suppression d'un chapitre du plan (comité pédagogique)
router.post('/curriculum', validate(chapterSchema), async (req, res) => {
  const b = req.body;
  const [{ pos }] = await query('SELECT COALESCE(MAX(position), 0) + 1 AS pos FROM curriculum_chapters WHERE subject_id = ? AND level_id = ?', [b.subject_id, b.level_id]);
  const r = await query('INSERT INTO curriculum_chapters (subject_id, level_id, series_id, chapter, position, target_questions, validated) VALUES (?,?,?,?,?,?,?)',
    [b.subject_id, b.level_id, b.series_id || null, b.chapter, pos, b.target_questions, b.validated ? 1 : 0]);
  await audit(req, 'curriculum.create', 'curriculum_chapter', r.insertId, { chapter: b.chapter });
  res.status(201).json({ id: r.insertId });
});
router.patch('/curriculum/:id', validate(z.object({
  chapter: z.string().trim().min(2).max(120).optional(),
  target_questions: z.coerce.number().int().min(1).max(200).optional(),
  validated: z.boolean().optional(),
})), async (req, res) => {
  const cols = Object.keys(req.body);
  if (!cols.length) throw badRequest('Aucune modification');
  const r = await query(`UPDATE curriculum_chapters SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...cols.map((c) => (typeof req.body[c] === 'boolean' ? Number(req.body[c]) : req.body[c])), req.params.id]);
  if (!r.affectedRows) throw notFound('Chapitre introuvable');
  await audit(req, 'curriculum.update', 'curriculum_chapter', req.params.id, req.body);
  res.json({ ok: true });
});
router.delete('/curriculum/:id', async (req, res) => {
  await query('DELETE FROM curriculum_chapters WHERE id = ?', [req.params.id]);
  await audit(req, 'curriculum.delete', 'curriculum_chapter', req.params.id);
  res.json({ ok: true });
});

/* ----------------------------------------------------------------------------
 * Sujets de réserve et procédure en cas de fuite (§8 « plan de rotation des sujets », §13 « Fuite des sujets »)
 * -------------------------------------------------------------------------- */

// PATCH /questions/:id/reserve — met une question validée de côté (exclue des tirages, utilisée en remplacement)
router.patch('/:id/reserve', validate(z.object({ is_reserve: z.boolean() })), async (req, res) => {
  const q = await one('SELECT id, status FROM questions WHERE id = ?', [req.params.id]);
  if (!q) throw notFound('Question introuvable');
  if (req.body.is_reserve && q.status !== 'validated') throw badRequest('Seule une question validée peut être placée en réserve.');
  const used = await one('SELECT COUNT(*) AS n FROM exam_questions WHERE question_id = ?', [q.id]);
  if (req.body.is_reserve && used.n) throw badRequest('Question déjà utilisée dans une épreuve : elle ne peut pas servir de réserve.');
  await query('UPDATE questions SET is_reserve = ? WHERE id = ?', [req.body.is_reserve ? 1 : 0, q.id]);
  await audit(req, 'question.reserve', 'question', q.id, { is_reserve: req.body.is_reserve });
  res.json({ ok: true });
});

/**
 * POST /questions/:id/compromise — déclare une question compromise (fuite) et sécurise les épreuves concernées :
 *  - épreuve pas encore composée : remplacement automatique par une question de réserve équivalente
 *    (même matière, niveau, série et difficulté ; à défaut une question validée non utilisée), même barème et position ;
 *  - épreuve déjà composée : neutralisation et recalcul identique pour tous les candidats (§5.4 « Question annulée ») ;
 *  - résultats définitifs : aucune modification (historique officiel conservé), signalée dans le rapport.
 * La question compromise ne peut plus être tirée ni réutilisée.
 */
router.post('/:id/compromise', validate(z.object({ reason: z.string().trim().min(5, 'Décrivez la fuite (5 caractères minimum)').max(500) })), async (req, res) => {
  const q = await one('SELECT * FROM questions WHERE id = ?', [req.params.id]);
  if (!q) throw notFound('Question introuvable');
  if (q.status === 'compromised') throw badRequest('Question déjà déclarée compromise.');
  const report = await transaction(async (conn) => {
    await conn.query("UPDATE questions SET status = 'compromised', is_reserve = 0, compromised_at = NOW(), compromised_reason = ? WHERE id = ?", [req.body.reason, q.id]);
    const [uses] = await conn.query(
      `SELECT eq.exam_id, eq.points, eq.position, eq.neutralized, x.title, x.results_final, x.subject_id, x.level_id, x.series_id,
              (SELECT COUNT(*) FROM attempts a WHERE a.exam_id = x.id) AS attempts
         FROM exam_questions eq JOIN exams x ON x.id = eq.exam_id WHERE eq.question_id = ?`, [q.id]
    );
    const out = [];
    for (const u of uses) {
      if (u.results_final) { out.push({ exam_id: u.exam_id, exam: u.title, action: 'unchanged', detail: 'Résultats définitifs publiés : aucune modification.' }); continue; }
      if (u.attempts > 0) {
        // Déjà composée : neutralisation + recalcul de toutes les copies soumises
        await conn.query('UPDATE exam_questions SET neutralized = 1 WHERE exam_id = ? AND question_id = ?', [u.exam_id, q.id]);
        const [atts] = await conn.query('SELECT id FROM attempts WHERE exam_id = ? AND submitted_at IS NOT NULL', [u.exam_id]);
        for (const a of atts) await computeResult(conn, a.id, { bumpVersion: true });
        if (atts.length) await conn.query('UPDATE results SET status = "provisional" WHERE exam_id = ?', [u.exam_id]);
        out.push({ exam_id: u.exam_id, exam: u.title, action: 'neutralized', detail: `Question neutralisée, ${atts.length} copie(s) recalculée(s).` });
        continue;
      }
      // Pas encore composée : remplacement (réserve en priorité)
      const [[rep]] = await conn.query(
        `SELECT id FROM questions WHERE status = 'validated' AND subject_id = ? AND level_id = ? AND (series_id IS NULL OR series_id <=> ?)
            AND difficulty = ? AND id NOT IN (SELECT question_id FROM exam_questions WHERE exam_id = ?)
          ORDER BY is_reserve DESC, (SELECT COUNT(*) FROM exam_questions e2 WHERE e2.question_id = questions.id) ASC, RAND() LIMIT 1`,
        [u.subject_id, u.level_id, u.series_id, q.difficulty, u.exam_id]
      );
      if (!rep) {
        await conn.query('DELETE FROM exam_questions WHERE exam_id = ? AND question_id = ?', [u.exam_id, q.id]);
        out.push({ exam_id: u.exam_id, exam: u.title, action: 'removed', detail: 'Aucune question de remplacement disponible : question retirée, sujet à compléter.' });
        continue;
      }
      await conn.query('UPDATE exam_questions SET question_id = ? WHERE exam_id = ? AND question_id = ?', [rep.id, u.exam_id, q.id]);
      await conn.query('UPDATE questions SET is_reserve = 0 WHERE id = ?', [rep.id]); // la réserve est consommée
      out.push({ exam_id: u.exam_id, exam: u.title, action: 'replaced', replacement_id: rep.id, detail: `Remplacée par la question n° ${rep.id}.` });
    }
    await audit(req, 'question.compromise', 'question', q.id, { reason: req.body.reason, exams: out.map((o) => ({ exam: o.exam_id, action: o.action })) }, 'success', conn);
    return out;
  });
  await notifyRoles(['pedagogie'], 'Question compromise', `Question n° ${q.id} déclarée compromise : ${report.length} épreuve(s) traitée(s).`, 'security');
  res.json({ ok: true, report });
});

module.exports = router;
