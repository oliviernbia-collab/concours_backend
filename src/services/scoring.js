/**
 * Moteur de notation : calcule la note d'une copie (QCM automatiques + réponses rédigées corrigées),
 * en tenant compte des questions neutralisées. Utilisé à la soumission, après correction et après neutralisation.
 */
const { round2 } = require('../utils/helpers');

/**
 * Note finale d'une réponse ouverte à partir des corrections validées :
 *  - arbitrage (tour 3) prioritaire ;
 *  - sinon moyenne de la double correction (tours 1 et 2) ;
 *  - sinon 1re correction validée ; sinon null (en attente).
 */
function openScore(records) {
  const valid = records.filter((r) => r.validated);
  const arb = valid.filter((r) => r.round === 3).pop();
  if (arb) return Number(arb.score);
  const r1 = valid.filter((r) => r.round === 1).pop();
  const r2 = valid.filter((r) => r.round === 2).pop();
  if (r1 && r2) return (Number(r1.score) + Number(r2.score)) / 2;
  if (r1) return Number(r1.score);
  return null;
}

/**
 * (Re)calcule le résultat d'une tentative dans la transaction `conn`.
 * Les questions neutralisées sont retirées du total pour tous les candidats ;
 * la note est ramenée sur le barème de l'épreuve (max_score, 100 par défaut).
 */
async function computeResult(conn, attemptId, { bumpVersion = false } = {}) {
  const [[att]] = await conn.query(
    `SELECT a.*, e.max_score FROM attempts a JOIN exams e ON e.id = a.exam_id WHERE a.id = ? FOR UPDATE`, [attemptId]
  );
  if (!att || !att.submitted_at) return null;

  const [items] = await conn.query(
    `SELECT eq.question_id, eq.points, eq.neutralized, q.type, an.id AS answer_id, an.choice_id, qc.is_correct
       FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
       LEFT JOIN answers an ON an.attempt_id = ? AND an.question_id = eq.question_id
       LEFT JOIN question_choices qc ON qc.id = an.choice_id
      WHERE eq.exam_id = ?`,
    [attemptId, att.exam_id]
  );

  const answerIds = items.filter((i) => i.type === 'open' && i.answer_id).map((i) => i.answer_id);
  const records = answerIds.length
    ? (await conn.query('SELECT answer_id, score, round, validated FROM grading_records WHERE answer_id IN (?)', [answerIds]))[0]
    : [];

  let earned = 0;
  let total = 0;
  let pending = 0;
  for (const it of items) {
    if (it.neutralized) continue;
    total += Number(it.points);
    if (it.type === 'mcq') {
      const s = it.is_correct ? Number(it.points) : 0; // pas de pénalité par défaut
      earned += s;
      if (it.answer_id) await conn.query('UPDATE answers SET auto_score = ? WHERE id = ?', [s, it.answer_id]);
    } else if (it.answer_id) {
      const s = openScore(records.filter((r) => r.answer_id === it.answer_id));
      if (s === null) pending += 1;
      else earned += Math.min(s, Number(it.points));
    }
  }

  const score = total > 0 ? round2((earned / total) * Number(att.max_score)) : 0;
  const duration = Math.max(0, Math.round((new Date(att.submitted_at) - new Date(att.started_at)) / 1000));
  await conn.query(
    `INSERT INTO results (attempt_id, student_id, exam_id, score, max_score, duration_seconds, pending_manual, status, calc_version)
     VALUES (?,?,?,?,?,?,?, 'provisional', 1)
     ON DUPLICATE KEY UPDATE score = VALUES(score), max_score = VALUES(max_score), pending_manual = VALUES(pending_manual),
       duration_seconds = VALUES(duration_seconds), computed_at = NOW()${bumpVersion ? ', calc_version = calc_version + 1' : ''}`,
    [attemptId, att.student_id, att.exam_id, score, att.max_score, duration, pending]
  );
  await conn.query(`UPDATE attempts SET status = ? WHERE id = ?`, [pending ? 'submitted' : 'graded', attemptId]);
  return { score, pending };
}

module.exports = { computeResult, openScore };
