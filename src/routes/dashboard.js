/**
 * Tableaux de bord (module M14) : indicateurs et graphiques adaptés au rôle
 * (organisation / pédagogie, établissement, candidat, partenaire).
 */
const router = require('express').Router();
const { query, one } = require('../config/db');
const { hasRole } = require('../middleware/auth');

// Édition en cours.
async function edition() {
  return one(`SELECT * FROM editions WHERE status <> 'draft' ORDER BY year DESC LIMIT 1`);
}

/** Tableau de bord adapté au rôle principal de l'utilisateur. */
router.get('/', async (req, res) => {
  const ed = await edition();
  const eid = ed?.id || 0;
  const u = req.user;

  // Vue « équipe » : KPI nationaux, graphiques d'inscriptions, régions, matières, épreuves et activité récente.
  if (hasRole(u, 'organisation', 'pedagogie', 'correcteur', 'surveillant')) {
    const [k] = await query(
      `SELECT (SELECT COUNT(*) FROM schools) AS schools,
              (SELECT COUNT(*) FROM schools WHERE status='validated') AS schools_validated,
              (SELECT COUNT(*) FROM schools WHERE status='pending') AS schools_pending,
              (SELECT COUNT(*) FROM students WHERE edition_id=?) AS students,
              (SELECT COUNT(*) FROM students WHERE edition_id=? AND status='verified') AS students_verified,
              (SELECT COUNT(*) FROM students WHERE edition_id=? AND status='pending') AS students_pending,
              (SELECT COUNT(*) FROM exams WHERE edition_id=?) AS exams,
              (SELECT COUNT(*) FROM exams WHERE edition_id=? AND status='published') AS exams_published,
              (SELECT COUNT(*) FROM attempts a JOIN exams e ON e.id=a.exam_id WHERE e.edition_id=? AND a.status='in_progress') AS attempts_live,
              (SELECT COUNT(*) FROM attempts a JOIN exams e ON e.id=a.exam_id WHERE e.edition_id=? AND a.submitted_at IS NOT NULL) AS copies,
              (SELECT COALESCE(SUM(pending_manual),0) FROM results) AS to_grade,
              (SELECT COUNT(*) FROM appeals WHERE status IN ('submitted','in_review')) AS appeals_open,
              (SELECT COUNT(*) FROM questions WHERE status='validated') AS questions_validated,
              (SELECT COUNT(*) FROM questions WHERE status='draft') AS questions_draft,
              (SELECT COUNT(*) FROM incidents WHERE status='open') AS incidents_open,
              (SELECT COUNT(*) FROM sponsors WHERE status IN ('signed','active')) AS sponsors,
              (SELECT COALESCE(SUM(amount_fcfa),0) FROM sponsors WHERE status IN ('signed','active')) AS sponsor_amount,
              (SELECT COUNT(DISTINCT c.student_id) FROM convocations c) AS finalists`,
      [eid, eid, eid, eid, eid, eid, eid]
    );
    const registrations = await query(
      `SELECT DATE_FORMAT(created_at, '%Y-%m') AS month, COUNT(*) AS n FROM students WHERE edition_id = ? GROUP BY month ORDER BY month`, [eid]);
    const byRegion = await query(
      `SELECT rg.name AS region, COUNT(st.id) AS n FROM regions rg LEFT JOIN schools sc ON sc.region_id = rg.id
         LEFT JOIN students st ON st.school_id = sc.id AND st.edition_id = ? GROUP BY rg.id ORDER BY n DESC`, [eid]);
    const bySubject = await query(
      `SELECT sub.name AS subject, sub.color, COUNT(r.id) AS copies, ROUND(AVG(r.score),1) AS average, MAX(r.score) AS best
         FROM subjects sub LEFT JOIN exams e ON e.subject_id = sub.id AND e.edition_id = ? LEFT JOIN results r ON r.exam_id = e.id
        GROUP BY sub.id ORDER BY sub.id`, [eid]);
    const byLevel = await query(
      `SELECT l.name AS level, COUNT(st.id) AS n FROM levels l LEFT JOIN students st ON st.level_id = l.id AND st.edition_id = ? GROUP BY l.id`, [eid]);
    const gender = await query(`SELECT gender, COUNT(*) AS n FROM students WHERE edition_id = ? GROUP BY gender`, [eid]);
    const upcoming = await query(
      `SELECT e.id, e.title, e.window_start, e.window_end, e.status, sub.name AS subject, sub.color, sub.icon, l.name AS level,
              (SELECT COUNT(*) FROM attempts a WHERE a.exam_id = e.id) AS attempts
         FROM exams e JOIN subjects sub ON sub.id = e.subject_id JOIN levels l ON l.id = e.level_id
        WHERE e.edition_id = ? ORDER BY e.window_start LIMIT 8`, [eid]);
    const activity = hasRole(u, 'organisation')
      ? await query(
        `SELECT al.action, al.target_type, al.target_id, al.result, al.created_at, CONCAT(us.first_name,' ',us.last_name) AS actor
           FROM audit_logs al LEFT JOIN users us ON us.id = al.user_id ORDER BY al.id DESC LIMIT 8`)
      : [];
    return res.json({ kind: 'staff', edition: ed, kpis: k, charts: { registrations, byRegion, bySubject, byLevel, gender }, upcoming, activity });
  }

  // Vue établissement : ses candidats, ses copies, ses moyennes comparées au national.
  if (hasRole(u, 'etablissement') && u.school) {
    const sid = u.school.id;
    const [k] = await query(
      `SELECT COUNT(*) AS students, SUM(status='verified') AS verified, SUM(status='pending') AS pending, SUM(status='rejected') AS rejected,
              SUM(level_id = 1) AS level3, SUM(level_id = 2) AS levelT, SUM(gender='F') AS girls
         FROM students WHERE school_id = ? AND edition_id = ?`, [sid, eid]);
    const [p] = await query(
      `SELECT COUNT(DISTINCT a.student_id) AS participants, COUNT(a.id) AS copies,
              (SELECT COUNT(DISTINCT c.student_id) FROM convocations c JOIN students s ON s.id = c.student_id WHERE s.school_id = ?) AS finalists
         FROM attempts a JOIN students st ON st.id = a.student_id WHERE st.school_id = ? AND a.submitted_at IS NOT NULL`, [sid, sid]);
    const bySubject = await query(
      `SELECT sub.name AS subject, sub.color, ROUND(AVG(r.score),1) AS average, COUNT(r.id) AS copies
         FROM subjects sub LEFT JOIN exams e ON e.subject_id = sub.id AND e.results_published = 1
         LEFT JOIN results r ON r.exam_id = e.id AND r.student_id IN (SELECT id FROM students WHERE school_id = ?)
        GROUP BY sub.id ORDER BY sub.id`, [sid]);
    const nationalBySubject = await query(
      `SELECT sub.name AS subject, ROUND(AVG(r.score),1) AS average FROM subjects sub
         LEFT JOIN exams e ON e.subject_id = sub.id AND e.results_published = 1 LEFT JOIN results r ON r.exam_id = e.id GROUP BY sub.id ORDER BY sub.id`);
    const school = await one('SELECT s.*, r.name AS region FROM schools s JOIN regions r ON r.id = s.region_id WHERE s.id = ?', [sid]);
    return res.json({ kind: 'school', edition: ed, school, kpis: { ...k, ...p }, charts: { bySubject, nationalBySubject } });
  }

  // Vue partenaire : le front affiche le rapport agrégé dédié.
  if (hasRole(u, 'sponsor')) return res.json({ kind: 'sponsor', edition: ed });

  // Vue candidat : ses épreuves, ses notes publiées, ses convocations et certificats.
  if (u.student) {
    const st = u.student;
    const exams = await query(
      `SELECT e.id, e.title, e.window_start, e.window_end, e.duration_minutes, e.status, sub.name AS subject, sub.color, sub.icon,
              a.status AS attempt_status, a.submitted_at
         FROM exams e JOIN subjects sub ON sub.id = e.subject_id LEFT JOIN attempts a ON a.exam_id = e.id AND a.student_id = ?
        WHERE e.edition_id = ? AND e.level_id = ? AND (e.series_id IS NULL OR e.series_id = ?) AND e.status IN ('published','closed') AND e.phase='qualification'
        ORDER BY e.window_start`, [st.id, st.edition_id, st.level_id, st.series_id || 0]);
    const results = await query(
      `SELECT r.score, r.max_score, sub.name AS subject, sub.color FROM results r JOIN exams e ON e.id = r.exam_id JOIN subjects sub ON sub.id = e.subject_id
        WHERE r.student_id = ? AND e.results_published = 1`, [st.id]);
    const [{ convocations }] = await query('SELECT COUNT(*) AS convocations FROM convocations WHERE student_id = ?', [st.id]);
    const [{ certificates }] = await query('SELECT COUNT(*) AS certificates FROM certificates WHERE student_id = ?', [st.id]);
    return res.json({
      kind: 'student', edition: ed, student: st,
      kpis: {
        exams: exams.length,
        done: exams.filter((e) => e.submitted_at).length,
        average: results.length ? Math.round((results.reduce((s, r) => s + r.score, 0) / results.length) * 10) / 10 : null,
        convocations, certificates,
      },
      exams, results,
    });
  }
  res.json({ kind: 'none', edition: ed });
});

module.exports = router;
