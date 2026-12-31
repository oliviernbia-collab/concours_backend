/**
 * Classements (module M08) : instantanés versionnés calculés à partir des résultats
 * (jamais modifiés à la main), au niveau national ou régional, puis publiés.
 */
const router = require('express').Router();
const { z } = require('zod');
const { query, one, transaction } = require('../config/db');
const { requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { notify } = require('../utils/notify');
const { notFound, badRequest } = require('../utils/errors');

router.use(requireRole('organisation', 'pedagogie'));

// GET /rankings — liste des classements calculés (toutes versions).
router.get('/', async (req, res) => {
  const where = req.query.exam_id ? 'WHERE r.exam_id = ?' : '';
  res.json(await query(
    `SELECT r.*, e.title AS exam, sub.name AS subject, sub.color, l.name AS level,
            (SELECT COUNT(*) FROM ranking_entries re WHERE re.ranking_id = r.id) AS entries,
            (SELECT COUNT(*) FROM ranking_entries re WHERE re.ranking_id = r.id AND re.qualified = 1) AS qualified,
            CONCAT(u.first_name,' ',u.last_name) AS published_by_name
       FROM rankings r JOIN exams e ON e.id = r.exam_id JOIN subjects sub ON sub.id = e.subject_id JOIN levels l ON l.id = e.level_id
       LEFT JOIN users u ON u.id = r.published_by ${where} ORDER BY r.created_at DESC LIMIT 200`,
    req.query.exam_id ? [req.query.exam_id] : []));
});

// GET /rankings/:id — détail d'un classement (rangs, notes, qualifiés).
// GET /rankings/schools?exam_id= — classement des établissements pour une épreuve (M08).
// Fondé sur la moyenne des candidats (et non sur leur nombre brut) ; 3 participants minimum pour être classé.
router.get('/schools', async (req, res) => {
  if (!req.query.exam_id) throw badRequest('exam_id requis');
  const MIN = 3;
  const rows = await query(
    `SELECT sc.id, sc.name, sc.code, rg.name AS region, COUNT(r.id) AS participants,
            ROUND(AVG(r.score), 2) AS average, MAX(r.score) AS best,
            SUM(EXISTS(SELECT 1 FROM ranking_entries re JOIN rankings rk ON rk.id = re.ranking_id
                        WHERE rk.exam_id = r.exam_id AND rk.scope = 'national' AND rk.status = 'published'
                          AND re.student_id = r.student_id AND re.qualified = 1)) AS qualified
       FROM results r JOIN students st ON st.id = r.student_id JOIN schools sc ON sc.id = st.school_id
       JOIN regions rg ON rg.id = sc.region_id
      WHERE r.exam_id = ?
      -- Toutes les colonnes affichées sont regroupées : requête valide en mode strict (ONLY_FULL_GROUP_BY de MySQL 8)
      GROUP BY sc.id, sc.name, sc.code, rg.name ORDER BY average DESC, participants DESC`, [req.query.exam_id]
  );
  let pos = 0;
  const ranked = rows.map((r) => ({ ...r, position: r.participants >= MIN ? ++pos : null }));
  res.json({ min_participants: MIN, rule: 'Moyenne des candidats de l’établissement (3 participants minimum), puis nombre de participants', data: ranked });
});

router.get('/:id', async (req, res) => {
  const r = await one(`SELECT r.*, e.title AS exam FROM rankings r JOIN exams e ON e.id = r.exam_id WHERE r.id = ?`, [req.params.id]);
  if (!r) throw notFound('Classement introuvable');
  r.entries = await query(
    `SELECT re.position, re.score, re.qualified, st.candidate_number, st.first_name, st.last_name, sc.name AS school, rg.name AS region
       FROM ranking_entries re JOIN students st ON st.id = re.student_id JOIN schools sc ON sc.id = st.school_id JOIN regions rg ON rg.id = sc.region_id
      WHERE re.ranking_id = ? ORDER BY re.position`, [r.id]
  );
  res.json(r);
});

/**
 * Calcul contrôlé d'un classement : nouvel instantané versionné (jamais de modification manuelle).
 * Départage : score décroissant, durée de composition croissante, soumission la plus ancienne.
 */
router.post('/compute', validate(z.object({ exam_id: z.number().int().positive(), scope: z.enum(['national', 'region']).default('national') })), async (req, res) => {
  const exam = await one(`SELECT e.*, ed.finalists_per_exam, ed.qualif_threshold, ed.tie_break_rule FROM exams e JOIN editions ed ON ed.id = e.edition_id WHERE e.id = ?`, [req.body.exam_id]);
  if (!exam) throw notFound('Épreuve introuvable');
  if (!exam.results_published) throw badRequest('Les résultats doivent être publiés (au moins provisoirement) avant le classement');
  const rows = await query(
    `SELECT r.student_id, r.score, r.duration_seconds, a.submitted_at, rg.name AS region
       FROM results r JOIN attempts a ON a.id = r.attempt_id JOIN students st ON st.id = r.student_id
       JOIN schools sc ON sc.id = st.school_id JOIN regions rg ON rg.id = sc.region_id
      WHERE r.exam_id = ? ORDER BY r.score DESC, r.duration_seconds ASC, a.submitted_at ASC`, [exam.id]
  );
  if (!rows.length) throw badRequest('Aucun résultat à classer');
  const groups = req.body.scope === 'national' ? { '': rows } : rows.reduce((g, r) => ((g[r.region] ||= []).push(r), g), {});
  const created = await transaction(async (conn) => {
    const ids = [];
    for (const [value, list] of Object.entries(groups)) {
      const [[{ v }]] = await conn.query('SELECT COALESCE(MAX(version),0) AS v FROM rankings WHERE exam_id = ? AND scope = ? AND scope_value <=> ?', [exam.id, req.body.scope, value || null]);
      const [r] = await conn.query('INSERT INTO rankings (edition_id, exam_id, scope, scope_value, rule, version, created_by) VALUES (?,?,?,?,?,?,?)', [
        exam.edition_id, exam.id, req.body.scope, value || null, exam.tie_break_rule, v + 1, req.user.id,
      ]);
      const entries = list.map((x, i) => [r.insertId, x.student_id, i + 1, x.score,
        req.body.scope === 'national' && i < exam.finalists_per_exam && x.score >= Number(exam.qualif_threshold) ? 1 : 0]);
      await conn.query('INSERT INTO ranking_entries (ranking_id, student_id, position, score, qualified) VALUES ?', [entries]);
      ids.push(r.insertId);
    }
    return ids;
  });
  await audit(req, 'ranking.compute', 'exam', exam.id, { scope: req.body.scope, rankings: created });
  res.status(201).json({ ok: true, rankings: created });
});

// POST /rankings/:id/publish — publie cette version et archive la précédente ; notifie les qualifiés.
router.post('/:id/publish', requireRole('organisation'), async (req, res) => {
  const r = await one('SELECT * FROM rankings WHERE id = ?', [req.params.id]);
  if (!r) throw notFound('Classement introuvable');
  await transaction(async (conn) => {
    await conn.query(`UPDATE rankings SET status = 'archived' WHERE exam_id = ? AND scope = ? AND scope_value <=> ? AND status = 'published'`, [r.exam_id, r.scope, r.scope_value]);
    await conn.query(`UPDATE rankings SET status = 'published', published_by = ?, published_at = NOW() WHERE id = ?`, [req.user.id, r.id]);
    await audit(req, 'ranking.publish', 'ranking', r.id, { version: r.version, scope: r.scope }, 'success', conn);
  });
  if (r.scope === 'national') {
    const q = await query('SELECT st.user_id FROM ranking_entries re JOIN students st ON st.id = re.student_id WHERE re.ranking_id = ? AND re.qualified = 1', [r.id]);
    await notify(q.map((x) => x.user_id), 'Félicitations, vous êtes qualifié(e) !', 'Vous faites partie des finalistes. Votre convocation pour la finale sera disponible dans votre espace.', 'qualification');
  }
  res.json({ ok: true });
});

module.exports = router;
