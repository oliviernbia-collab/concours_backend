/**
 * Épreuves (module M06) : création, composition du sujet (manuelle ou tirage aléatoire équilibré),
 * publication, clôture et neutralisation d'une question annulée (avec recalcul de toutes les copies).
 */
const router = require('express').Router();
const { z } = require('zod');
const { query, one, transaction } = require('../config/db');
const { requireRole, hasRole } = require('../middleware/auth');
const { validate, validatePartial } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { notify } = require('../utils/notify');
const { shuffle } = require('../utils/helpers');
const { computeResult } = require('../services/scoring');
const { notFound, badRequest, forbidden } = require('../utils/errors');

const MANAGERS = ['pedagogie', 'organisation'];

// Requête de base : épreuve + matière, niveau, série, édition et compteurs de copies.
const baseSelect = `
  SELECT e.*, sub.name AS subject, sub.code AS subject_code, sub.color, sub.icon, l.name AS level, l.code AS level_code,
         se.code AS series, ed.name AS edition, ed.year,
         (SELECT COUNT(*) FROM exam_questions eq WHERE eq.exam_id = e.id) AS questions_count,
         (SELECT COUNT(*) FROM attempts a WHERE a.exam_id = e.id) AS attempts_count,
         (SELECT COUNT(*) FROM attempts a WHERE a.exam_id = e.id AND a.submitted_at IS NOT NULL) AS submitted_count
    FROM exams e JOIN subjects sub ON sub.id = e.subject_id JOIN levels l ON l.id = e.level_id
    LEFT JOIN series se ON se.id = e.series_id JOIN editions ed ON ed.id = e.edition_id`;

/** Liste : la vue candidat ne montre que les épreuves publiées de son niveau / sa série. */
router.get('/', async (req, res) => {
  if (hasRole(req.user, ...MANAGERS, 'correcteur', 'surveillant')) {
    const where = [];
    const params = [];
    for (const k of ['edition_id', 'subject_id', 'level_id', 'status', 'phase']) {
      if (req.query[k]) { where.push(`e.${k} = ?`); params.push(req.query[k]); }
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    return res.json(await query(`${baseSelect} ${w} ORDER BY e.window_start DESC, l.id, sub.id`, params));
  }
  const st = req.user.student;
  if (!st) throw forbidden();
  const rows = await query(
    `${baseSelect} WHERE e.status IN ('published','closed') AND e.edition_id = ? AND e.level_id = ?
       AND (e.series_id IS NULL OR e.series_id = ?) AND e.phase = 'qualification' ORDER BY e.window_start`,
    [st.edition_id, st.level_id, st.series_id || 0]
  );
  const attempts = await query(
    `SELECT a.id, a.exam_id, a.status, a.started_at, a.deadline_at, a.submitted_at FROM attempts a WHERE a.student_id = ?`, [st.id]
  );
  const now = Date.now();
  for (const e of rows) {
    e.attempt = attempts.find((a) => a.exam_id === e.id) || null;
    e.is_open = new Date(e.window_start).getTime() <= now && new Date(e.window_end).getTime() > now && e.status === 'published';
    e.can_start = e.is_open && st.status === 'verified' && (!e.attempt || e.attempt.status === 'in_progress');
  }
  res.json(rows);
});

// GET /exams/:id — détail ; le contenu du sujet n'est envoyé qu'aux responsables pédagogiques.
router.get('/:id', async (req, res) => {
  const e = await one(`${baseSelect} WHERE e.id = ?`, [req.params.id]);
  if (!e) throw notFound('Épreuve introuvable');
  if (hasRole(req.user, 'pedagogie')) {
    e.questions = await query(
      `SELECT eq.question_id AS id, eq.points, eq.position, eq.neutralized, q.type, q.difficulty, q.chapter, q.competence,
              q.status, LEFT(q.content, 300) AS content
         FROM exam_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = ? ORDER BY eq.position`, [e.id]
    );
    e.total_points = e.questions.filter((q) => !q.neutralized).reduce((s, q) => s + Number(q.points), 0);
  } else if (!hasRole(req.user, 'organisation', 'correcteur', 'surveillant')) {
    // Candidat : aucune question ni clé de correction avant le démarrage.
    if (!req.user.student || req.user.student.level_id !== e.level_id || e.status === 'draft') throw forbidden();
  }
  res.json(e);
});

const dt = z.string().regex(/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/, 'Date/heure invalide');
// Champs d'une épreuve (fenêtre horaire, durée, barème…).
const examSchema = z.object({
  edition_id: z.coerce.number().int().positive(),
  subject_id: z.coerce.number().int().positive(),
  level_id: z.coerce.number().int().positive(),
  series_id: z.coerce.number().int().positive().nullish(),
  phase: z.enum(['qualification', 'final']).default('qualification'),
  title: z.string().trim().min(3).max(160),
  instructions: z.string().max(5000).nullish(),
  duration_minutes: z.coerce.number().int().min(5).max(480),
  window_start: dt,
  window_end: dt,
  max_score: z.coerce.number().min(10).max(1000).default(100),
  shuffle_questions: z.boolean().default(true),
});

/**
 * Règle des séries (§5.3) : une épreuve de Terminale vise UNE série (classement séparé par série) ;
 * la matière doit être évaluée dans cette série ; une épreuve de 3e n'a pas de série.
 */
const { SUBJECTS_BY_SERIES } = require('../config/series');
async function checkSeries({ level_id: levelId, series_id: seriesId, subject_id: subjectId }) {
  const level = await one('SELECT code FROM levels WHERE id = ?', [levelId]);
  if (!level) throw badRequest('Niveau inconnu');
  const series = await query('SELECT id, code, name FROM series WHERE level_id = ?', [levelId]);
  if (!series.length) {
    if (seriesId) throw badRequest('Ce niveau n’a pas de série : laissez le champ « Série » vide.');
    return null;
  }
  const se = series.find((x) => x.id === Number(seriesId));
  if (!se) throw badRequest(`Choisissez la série de l’épreuve (${series.map((x) => x.code).join(', ')}) : chaque série a son épreuve et son classement.`);
  const subject = await one('SELECT code, name FROM subjects WHERE id = ?', [subjectId]);
  const allowed = SUBJECTS_BY_SERIES[se.code];
  if (subject && allowed && !allowed.includes(subject.code)) throw badRequest(`${subject.name} n’est pas évalué(e) en ${se.name}.`);
  return se.id;
}

// POST /exams — création d'une épreuve (brouillon).
router.post('/', requireRole(...MANAGERS), validate(examSchema), async (req, res) => {
  const b = req.body;
  if (new Date(b.window_end) <= new Date(b.window_start)) throw badRequest('La fenêtre de fin doit être après le début');
  b.series_id = await checkSeries(b);
  const r = await query(
    `INSERT INTO exams (edition_id, subject_id, level_id, series_id, phase, title, instructions, duration_minutes, window_start, window_end, max_score, shuffle_questions)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [b.edition_id, b.subject_id, b.level_id, b.series_id || null, b.phase, b.title, b.instructions || null, b.duration_minutes, new Date(b.window_start), new Date(b.window_end), b.max_score, b.shuffle_questions ? 1 : 0]
  );
  await audit(req, 'exam.create', 'exam', r.insertId);
  res.status(201).json({ id: r.insertId });
});

// PUT /exams/:id — modification ; durée et barème figés dès qu'un candidat a composé.
router.put('/:id', requireRole(...MANAGERS), validatePartial(examSchema), async (req, res) => {
  const e = await one('SELECT * FROM exams WHERE id = ?', [req.params.id]);
  if (!e) throw notFound('Épreuve introuvable');
  const started = await one('SELECT id FROM attempts WHERE exam_id = ? LIMIT 1', [e.id]);
  const b = { ...req.body };
  if (started) {
    const locked = ['duration_minutes', 'max_score', 'subject_id', 'level_id', 'series_id'].filter((k) => b[k] !== undefined && Number(b[k] ?? 0) !== Number(e[k] ?? 0));
    if (locked.length) throw forbidden(`Des candidats ont déjà composé : impossible de modifier ${locked.join(', ')}`);
  }
  if (['level_id', 'series_id', 'subject_id'].some((k) => k in b)) {
    // Cohérence niveau / série / matière avec les valeurs finales
    b.series_id = await checkSeries({ level_id: b.level_id ?? e.level_id, series_id: 'series_id' in b ? b.series_id : e.series_id, subject_id: b.subject_id ?? e.subject_id });
  }
  for (const k of ['window_start', 'window_end']) if (b[k]) b[k] = new Date(b[k]);
  if (b.shuffle_questions !== undefined) b.shuffle_questions = b.shuffle_questions ? 1 : 0;
  const cols = Object.keys(b);
  if (!cols.length) throw badRequest('Aucune modification');
  await query(`UPDATE exams SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...cols.map((c) => b[c] ?? null), e.id]);
  await audit(req, 'exam.update', 'exam', e.id, { fields: cols });
  res.json({ ok: true });
});

/** Composition manuelle du sujet : liste de questions validées avec points. */
router.put('/:id/questions', requireRole('pedagogie'), validate(z.object({
  questions: z.array(z.object({ question_id: z.number().int(), points: z.number().min(0.5).max(100) })).min(1).max(200),
})), async (req, res) => {
  const e = await one('SELECT * FROM exams WHERE id = ?', [req.params.id]);
  if (!e) throw notFound('Épreuve introuvable');
  if (e.status !== 'draft') throw forbidden('Le sujet ne peut être modifié qu’en brouillon');
  const ids = req.body.questions.map((q) => q.question_id);
  const valid = await query(`SELECT id FROM questions WHERE id IN (?) AND status = 'validated' AND subject_id = ? AND level_id = ?`, [ids, e.subject_id, e.level_id]);
  if (valid.length !== new Set(ids).size) throw badRequest('Toutes les questions doivent être validées et correspondre à la matière / au niveau');
  await transaction(async (conn) => {
    await conn.query('DELETE FROM exam_questions WHERE exam_id = ?', [e.id]);
    await conn.query('INSERT INTO exam_questions (exam_id, question_id, points, position) VALUES ?', [req.body.questions.map((q, i) => [e.id, q.question_id, q.points, i + 1])]);
  });
  await audit(req, 'exam.set_questions', 'exam', e.id, { count: ids.length });
  res.json({ ok: true });
});

/** Tirage aléatoire équilibré par difficulté depuis la banque validée. */
router.post('/:id/draw', requireRole('pedagogie'), validate(z.object({
  easy: z.number().int().min(0).max(50).default(4),
  medium: z.number().int().min(0).max(50).default(4),
  hard: z.number().int().min(0).max(50).default(2),
})), async (req, res) => {
  const e = await one('SELECT * FROM exams WHERE id = ?', [req.params.id]);
  if (!e) throw notFound('Épreuve introuvable');
  if (e.status !== 'draft') throw forbidden('Le sujet ne peut être modifié qu’en brouillon');
  const picked = [];
  for (const [diff, n] of [[1, req.body.easy], [2, req.body.medium], [3, req.body.hard]]) {
    if (!n) continue;
    const pool = await query(
      // Les questions de réserve restent de côté (remplacement en cas de fuite)
      `SELECT id, points FROM questions WHERE status='validated' AND is_reserve = 0 AND subject_id=? AND level_id=? AND (series_id IS NULL OR series_id <=> ?) AND difficulty=?`,
      [e.subject_id, e.level_id, e.series_id, diff]
    );
    if (pool.length < n) throw badRequest(`Banque insuffisante : ${pool.length} question(s) de difficulté ${diff} disponible(s), ${n} demandée(s)`);
    picked.push(...shuffle(pool).slice(0, n));
  }
  if (!picked.length) throw badRequest('Aucune question demandée');
  await transaction(async (conn) => {
    await conn.query('DELETE FROM exam_questions WHERE exam_id = ?', [e.id]);
    await conn.query('INSERT INTO exam_questions (exam_id, question_id, points, position) VALUES ?', [picked.map((q, i) => [e.id, q.id, q.points, i + 1])]);
  });
  await audit(req, 'exam.draw', 'exam', e.id, { count: picked.length });
  res.json({ ok: true, count: picked.length });
});

/** Publication / clôture d'une épreuve. */
router.patch('/:id/status', requireRole(...MANAGERS), validate(z.object({ status: z.enum(['draft', 'published', 'closed']) })), async (req, res) => {
  const e = await one(`${baseSelect} WHERE e.id = ?`, [req.params.id]);
  if (!e) throw notFound('Épreuve introuvable');
  if (req.body.status === 'published' && !e.questions_count) throw badRequest("Impossible de publier une épreuve sans questions");
  if (req.body.status === 'draft' && e.attempts_count) throw forbidden('Des candidats ont déjà composé');
  await query('UPDATE exams SET status = ? WHERE id = ?', [req.body.status, e.id]);
  await audit(req, 'exam.status', 'exam', e.id, { from: e.status, to: req.body.status });
  if (req.body.status === 'published') {
    const users = await query(
      `SELECT user_id FROM students WHERE status='verified' AND edition_id=? AND level_id=? AND (? IS NULL OR series_id = ?)`,
      [e.edition_id, e.level_id, e.series_id, e.series_id]
    );
    await notify(users.map((u) => u.user_id), 'Nouvelle épreuve programmée', `${e.title} : ouverture le ${new Date(e.window_start).toLocaleString('fr-FR', { timeZone: 'Africa/Abidjan' })}. Durée ${e.duration_minutes} min.`, 'exam');
  }
  res.json({ ok: true });
});

/** Neutralisation d'une question annulée : recalcul identique pour tous les candidats concernés. */
router.post('/:id/questions/:qid/neutralize', requireRole('pedagogie'), validate(z.object({ reason: z.string().trim().min(5).max(255), neutralized: z.boolean().default(true) })), async (req, res) => {
  const eq = await one('SELECT * FROM exam_questions WHERE exam_id = ? AND question_id = ?', [req.params.id, req.params.qid]);
  if (!eq) throw notFound('Question absente de cette épreuve');
  const exam = await one('SELECT results_final FROM exams WHERE id = ?', [req.params.id]);
  if (exam.results_final) throw forbidden('Résultats définitifs : neutralisation impossible');
  const count = await transaction(async (conn) => {
    await conn.query('UPDATE exam_questions SET neutralized = ? WHERE exam_id = ? AND question_id = ?', [req.body.neutralized ? 1 : 0, req.params.id, req.params.qid]);
    const [atts] = await conn.query('SELECT id FROM attempts WHERE exam_id = ? AND submitted_at IS NOT NULL', [req.params.id]);
    for (const a of atts) await computeResult(conn, a.id, { bumpVersion: true });
    await conn.query('UPDATE results SET status = "provisional" WHERE exam_id = ?', [req.params.id]);
    return atts.length;
  });
  await audit(req, 'exam.neutralize', 'exam', req.params.id, { question_id: req.params.qid, reason: req.body.reason, recalculated: count });
  res.json({ ok: true, recalculated: count });
});

module.exports = router;
