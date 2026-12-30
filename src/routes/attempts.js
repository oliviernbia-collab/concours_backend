/**
 * Passation des épreuves par les candidats : démarrage, reprise après coupure, sauvegarde des réponses,
 * soumission définitive et signalement d'incident. Le temps restant est TOUJOURS calculé par le serveur.
 */
const router = require('express').Router();
const { z } = require('zod');
const { query, one, transaction } = require('../config/db');
const { requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { shuffle } = require('../utils/helpers');
const { computeResult } = require('../services/scoring');
const { saveGraceSeconds } = require('../config/env');
const { notFound, badRequest, forbidden, conflict } = require('../utils/errors');

router.use(requireRole('candidat'));

// Raccourcis : fiche candidat de l'utilisateur et chargement d'une tentative qui lui appartient.
function requireStudent(req) {
  if (!req.user.student) throw forbidden('Réservé aux candidats inscrits');
  return req.user.student;
}

async function ownAttempt(req, id) {
  const st = requireStudent(req);
  const a = await one('SELECT * FROM attempts WHERE id = ? AND student_id = ?', [id, st.id]);
  if (!a) throw notFound('Tentative introuvable');
  return a;
}

/** Soumission définitive, transactionnelle et idempotente. */
async function finalize(attemptId, reason = 'submitted') {
  return transaction(async (conn) => {
    const [[a]] = await conn.query('SELECT * FROM attempts WHERE id = ? FOR UPDATE', [attemptId]);
    if (!a) throw notFound('Tentative introuvable');
    if (a.submitted_at) return { already: true, attempt: a };
    const now = new Date();
    const submittedAt = now > new Date(a.deadline_at) ? new Date(a.deadline_at) : now;
    await conn.query('UPDATE attempts SET submitted_at = ?, status = ? WHERE id = ?', [submittedAt, reason === 'expired' ? 'expired' : 'submitted', a.id]);
    const r = await computeResult(conn, a.id);
    return { already: false, result: r };
  });
}

/** Clôture automatique des tentatives dont l'échéance serveur (+ tolérance) est dépassée. */
async function expireOverdue() {
  const rows = await query(
    `SELECT id FROM attempts WHERE status = 'in_progress' AND deadline_at < (NOW() - INTERVAL ? SECOND) LIMIT 200`, [saveGraceSeconds]
  );
  for (const r of rows) await finalize(r.id, 'expired').catch((e) => console.error('[expire]', e.message));
  return rows.length;
}

// GET /attempts/mine — historique des tentatives du candidat.
router.get('/mine', async (req, res) => {
  const st = requireStudent(req);
  res.json(await query(
    `SELECT a.id, a.exam_id, a.status, a.started_at, a.deadline_at, a.submitted_at, e.title, sub.name AS subject, sub.color
       FROM attempts a JOIN exams e ON e.id = a.exam_id JOIN subjects sub ON sub.id = e.subject_id
      WHERE a.student_id = ? ORDER BY a.started_at DESC`, [st.id]));
});

/** Démarrage ou reprise encadrée après coupure. */
router.post('/start', validate(z.object({ exam_id: z.number().int().positive(), accept_rules: z.literal(true, { message: 'Vous devez accepter le règlement de l’épreuve' }) })), async (req, res) => {
  const st = requireStudent(req);
  if (st.status !== 'verified') throw forbidden('Votre inscription doit être vérifiée pour composer');
  const exam = await one('SELECT * FROM exams WHERE id = ?', [req.body.exam_id]);
  if (!exam || exam.status !== 'published') throw notFound('Épreuve indisponible');
  if (exam.edition_id !== st.edition_id || exam.level_id !== st.level_id || (exam.series_id && exam.series_id !== st.series_id)) {
    throw forbidden('Cette épreuve ne correspond pas à votre niveau / série');
  }
  const now = new Date();
  if (now < new Date(exam.window_start)) throw forbidden("L'épreuve n'est pas encore ouverte");
  if (now >= new Date(exam.window_end)) throw forbidden('La fenêtre de composition est fermée');

  const existing = await one('SELECT * FROM attempts WHERE exam_id = ? AND student_id = ?', [exam.id, st.id]);
  if (existing) {
    if (existing.submitted_at) throw conflict('Vous avez déjà soumis cette épreuve');
    if (new Date(existing.deadline_at) <= now) {
      await finalize(existing.id, 'expired');
      throw conflict('Le temps imparti est écoulé ; vos réponses sauvegardées ont été soumises.');
    }
    await query('UPDATE attempts SET reconnections = reconnections + 1 WHERE id = ?', [existing.id]);
    await audit(req, 'attempt.resume', 'attempt', existing.id, { reconnections: existing.reconnections + 1 });
    return res.json({ attempt_id: existing.id, resumed: true });
  }

  const qs = await query('SELECT question_id FROM exam_questions WHERE exam_id = ? ORDER BY position', [exam.id]);
  if (!qs.length) throw badRequest("L'épreuve ne contient pas de questions");
  const order = (exam.shuffle_questions ? shuffle(qs) : qs).map((q) => q.question_id);
  // Variantes (§5.3) : l'ordre des choix de chaque QCM est aussi mélangé pour ce candidat
  const choiceRows = await query('SELECT id, question_id FROM question_choices WHERE question_id IN (?) ORDER BY position', [order]);
  const choiceOrder = {};
  for (const qid of order) {
    const ids = choiceRows.filter((c) => c.question_id === qid).map((c) => c.id);
    if (ids.length) choiceOrder[qid] = exam.shuffle_questions ? shuffle(ids) : ids;
  }
  // Adaptations raisonnables (§5.3) : temps majoré accordé au candidat (0, 25, 33 ou 50 %).
  // La part majorée peut dépasser la fermeture de la fenêtre, le temps normal non.
  const { extra_time_pct: extra = 0 } = (await one('SELECT extra_time_pct FROM students WHERE id = ?', [st.id])) || {};
  const baseMs = exam.duration_minutes * 60000;
  const extraMs = Math.round((baseMs * extra) / 100);
  const deadline = new Date(Math.min(now.getTime() + baseMs + extraMs, new Date(exam.window_end).getTime() + extraMs));
  try {
    const r = await query(
      'INSERT INTO attempts (exam_id, student_id, started_at, deadline_at, question_order, choice_order, ip_address) VALUES (?,?,?,?,?,?,?)',
      [exam.id, st.id, now, deadline, JSON.stringify(order), JSON.stringify(choiceOrder), req.ip]
    );
    await audit(req, 'attempt.start', 'attempt', r.insertId, { exam_id: exam.id, extra_time_pct: extra });
    res.status(201).json({ attempt_id: r.insertId, resumed: false });
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') { // double clic / requêtes concurrentes
      const a = await one('SELECT id FROM attempts WHERE exam_id = ? AND student_id = ?', [exam.id, st.id]);
      return res.json({ attempt_id: a.id, resumed: true });
    }
    throw e;
  }
});

/** État de la tentative : questions (sans clés de correction), réponses sauvegardées, temps restant serveur. */
router.get('/:id', async (req, res) => {
  let a = await ownAttempt(req, req.params.id);
  if (!a.submitted_at && new Date(a.deadline_at).getTime() + saveGraceSeconds * 1000 < Date.now()) {
    await finalize(a.id, 'expired');
    a = await ownAttempt(req, req.params.id);
  }
  const exam = await one(
    `SELECT e.id, e.title, e.instructions, e.duration_minutes, e.max_score, sub.name AS subject, sub.color, l.name AS level
       FROM exams e JOIN subjects sub ON sub.id = e.subject_id JOIN levels l ON l.id = e.level_id WHERE e.id = ?`, [a.exam_id]
  );
  const order = JSON.parse(a.question_order);
  const questions = await query(
    `SELECT q.id, q.type, q.content, eq.points, eq.neutralized FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
      WHERE eq.exam_id = ?`, [a.exam_id]
  );
  const choices = await query(
    'SELECT id, question_id, label FROM question_choices WHERE question_id IN (?) ORDER BY position', [order]
  ); // is_correct n'est JAMAIS sélectionné ici
  const answers = await query('SELECT question_id, choice_id, text_answer, saved_at FROM answers WHERE attempt_id = ?', [a.id]);
  const byId = Object.fromEntries(questions.map((q) => [q.id, q]));
  // Ordre des choix propre à ce candidat (copies anciennes : ordre par défaut)
  const choiceOrder = a.choice_order ? JSON.parse(a.choice_order) : {};
  const orderedChoices = (qid) => {
    const list = choices.filter((c) => c.question_id === qid);
    const wanted = choiceOrder[qid];
    if (!wanted) return list;
    return [...list].sort((x, y) => wanted.indexOf(x.id) - wanted.indexOf(y.id));
  };
  res.json({
    attempt: { id: a.id, status: a.status, started_at: a.started_at, deadline_at: a.deadline_at, submitted_at: a.submitted_at, reopen_count: a.reopen_count },
    server_now: new Date(),
    remaining_seconds: a.submitted_at ? 0 : Math.max(0, Math.floor((new Date(a.deadline_at) - Date.now()) / 1000)),
    exam,
    questions: order.filter((id) => byId[id]).map((id, i) => ({
      ...byId[id], number: i + 1, choices: orderedChoices(id).map(({ id: cid, label }) => ({ id: cid, label })),
    })),
    answers,
  });
});

const answerItem = z.object({
  question_id: z.number().int().positive(),
  choice_id: z.number().int().positive().nullish(),
  text_answer: z.string().max(10000).nullish(),
});

/** Sauvegarde d'une ou plusieurs réponses (synchronisation après coupure acceptée en lot). */
router.put('/:id/answers', validate(z.object({ answers: z.array(answerItem).min(1).max(200) })), async (req, res) => {
  const a = await ownAttempt(req, req.params.id);
  if (a.submitted_at) throw conflict('Épreuve déjà soumise : modification impossible');
  if (Date.now() > new Date(a.deadline_at).getTime() + saveGraceSeconds * 1000) {
    await finalize(a.id, 'expired');
    throw conflict('Temps écoulé : vos réponses sauvegardées ont été soumises');
  }
  const order = JSON.parse(a.question_order);
  const ids = req.body.answers.map((x) => x.question_id);
  if (ids.some((id) => !order.includes(id))) throw badRequest('Question hors sujet');
  const types = Object.fromEntries((await query('SELECT id, type FROM questions WHERE id IN (?)', [ids])).map((q) => [q.id, q.type]));
  const choiceRows = await query('SELECT id, question_id FROM question_choices WHERE question_id IN (?)', [ids]);
  const values = req.body.answers.map((x) => {
    if (types[x.question_id] === 'mcq') {
      if (x.choice_id && !choiceRows.some((c) => c.id === x.choice_id && c.question_id === x.question_id)) throw badRequest('Choix invalide');
      return [a.id, x.question_id, x.choice_id || null, null];
    }
    return [a.id, x.question_id, null, x.text_answer ?? null];
  });
  await query(
    `INSERT INTO answers (attempt_id, question_id, choice_id, text_answer) VALUES ?
     ON DUPLICATE KEY UPDATE choice_id = VALUES(choice_id), text_answer = VALUES(text_answer), save_count = save_count + 1, saved_at = NOW()`,
    [values]
  );
  res.json({ saved: values.length, saved_at: new Date(), remaining_seconds: Math.max(0, Math.floor((new Date(a.deadline_at) - Date.now()) / 1000)) });
});

// POST /attempts/:id/submit — soumission volontaire (idempotente : un second appel ne change rien).
router.post('/:id/submit', async (req, res) => {
  const a = await ownAttempt(req, req.params.id);
  const out = await finalize(a.id, 'submitted');
  if (!out.already) await audit(req, 'attempt.submit', 'attempt', a.id);
  res.json({ ok: true, already_submitted: out.already, message: 'Votre copie a bien été enregistrée.' });
});

// POST /attempts/:id/incident — le candidat signale un problème (coupure, affichage…).
router.post('/:id/incident', validate(z.object({ description: z.string().trim().min(10).max(1000), category: z.enum(['technique', 'autre']).default('technique') })), async (req, res) => {
  const a = await ownAttempt(req, req.params.id);
  await query('INSERT INTO incidents (attempt_id, student_id, category, description, reported_by) VALUES (?,?,?,?,?)', [
    a.id, a.student_id, req.body.category, req.body.description, req.user.id,
  ]);
  await query('UPDATE attempts SET incident_note = ? WHERE id = ?', [req.body.description.slice(0, 255), a.id]);
  await audit(req, 'attempt.incident', 'attempt', a.id);
  res.status(201).json({ ok: true });
});

module.exports = router;
module.exports.expireOverdue = expireOverdue;
