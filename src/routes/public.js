/**
 * Routes publiques (/api/v1/public) consultables sans connexion : référentiels, accueil, règlement,
 * calendrier, actualités, FAQ, partenaires, palmarès publié et vérification des certificats.
 */
const router = require('express').Router();
const { query, one } = require('../config/db');
const { notFound } = require('../utils/errors');

// Édition en cours = la plus récente qui n'est plus en brouillon.
async function currentEdition() {
  return one(`SELECT id, name, year, registration_start, registration_end, qualif_start, qualif_end, final_date,
                     finalists_per_exam, qualif_threshold, tie_break_rule, rules_version, status
                FROM editions WHERE status <> 'draft' ORDER BY year DESC LIMIT 1`);
}

// GET /public/referentials — listes déroulantes : régions, niveaux, séries, matières.
router.get('/referentials', async (_req, res) => {
  const [regions, adminRegions, levels, series, subjects] = await Promise.all([
    query('SELECT id, name FROM regions ORDER BY name'), // 14 districts
    query('SELECT id, district_id, name, capital FROM admin_regions ORDER BY name'), // 31 régions
    query('SELECT id, code, name FROM levels ORDER BY id'),
    query('SELECT id, level_id, code, name FROM series ORDER BY level_id, code'),
    query('SELECT id, code, name, color, icon FROM subjects ORDER BY id'),
  ]);
  // Matières évaluées par série de Terminale (règle appliquée aussi par le serveur à la création d'une épreuve)
  res.json({ regions, admin_regions: adminRegions, levels, series, subjects, subjects_by_series: require('../config/series').SUBJECTS_BY_SERIES });
});

/** Page d'accueil : édition en cours, chiffres agrégés (jamais nominatifs), calendrier, actualités, partenaires. */
router.get('/home', async (_req, res) => {
  const edition = await currentEdition();
  const eid = edition?.id || 0;
  const [stats] = await query(
    `SELECT (SELECT COUNT(*) FROM schools WHERE status='validated') AS schools,
            (SELECT COUNT(*) FROM students WHERE edition_id=? AND status='verified') AS candidates,
            (SELECT COUNT(DISTINCT region_id) FROM schools WHERE status='validated') AS regions,
            (SELECT COUNT(*) FROM subjects) AS subjects`,
    [eid]
  );
  const [calendar, news, sponsors] = await Promise.all([
    query('SELECT step, title, start_date, end_date, description FROM calendar_events WHERE edition_id=? ORDER BY step', [eid]),
    query(`SELECT id, title, slug, excerpt, category, published_at, IF(cover_file IS NULL, NULL, IF(cover_file LIKE 'https://%', cover_file, CONCAT('/news-images/', cover_file))) AS cover_url FROM news WHERE status='published' ORDER BY published_at DESC LIMIT 3`),
    query(`SELECT id, name, tier, logo_url, website FROM sponsors WHERE status IN ('signed','active') ORDER BY FIELD(tier,'principal','institutionnel','discipline','technique','media'), name`),
  ]);
  res.json({ edition, stats, calendar, news, sponsors });
});

// GET /public/rules — règlement officiel et paramètres de l'édition.
router.get('/rules', async (_req, res) => {
  const e = await one(`SELECT name, year, rules_version, rules_text, tie_break_rule, qualif_threshold, finalists_per_exam, appeal_days
                         FROM editions WHERE status <> 'draft' ORDER BY year DESC LIMIT 1`);
  res.json(e || {});
});

// GET /public/calendar — les étapes du calendrier publié.
router.get('/calendar', async (_req, res) => {
  const e = await currentEdition();
  res.json(e ? await query('SELECT step, title, start_date, end_date, description FROM calendar_events WHERE edition_id=? ORDER BY step', [e.id]) : []);
});

// GET /public/news — liste des actualités publiées.
router.get('/news', async (_req, res) => {
  res.json(await query(`SELECT id, title, slug, excerpt, category, published_at, IF(cover_file IS NULL, NULL, IF(cover_file LIKE 'https://%', cover_file, CONCAT('/news-images/', cover_file))) AS cover_url FROM news WHERE status='published' ORDER BY published_at DESC`));
});

// GET /public/news/:slug — détail d'une actualité.
router.get('/news/:slug', async (req, res) => {
  const n = await one(`SELECT n.id, n.title, n.slug, n.excerpt, n.content, n.category, n.published_at,
            IF(n.cover_file IS NULL, NULL, IF(n.cover_file LIKE 'https://%', n.cover_file, CONCAT('/news-images/', n.cover_file))) AS cover_url, n.video_url,
            CONCAT(a.first_name, ' ', LEFT(a.last_name, 1), '.') AS author_name
       FROM news n LEFT JOIN users a ON a.id = n.author_id WHERE n.slug=? AND n.status='published'`, [req.params.slug]);
  if (!n) throw notFound('Article introuvable');
  res.json(n);
});

// GET /public/faqs — questions fréquentes.
router.get('/faqs', async (_req, res) => res.json(await query('SELECT id, question, answer FROM faqs ORDER BY position')));

// GET /public/partners — partenaires engagés (signés ou actifs) avec leur logo.
router.get('/partners', async (_req, res) => {
  res.json(await query(`SELECT id, name, tier, logo_url, website, visibility FROM sponsors WHERE status IN ('signed','active') ORDER BY name`));
});

/**
 * Palmarès officiellement publié : seuls les classements au statut « published » sont exposés,
 * limités aux qualifiés, avec un nom abrégé (minimisation des données de mineurs).
 */
router.get('/results', async (_req, res) => {
  const rankings = await query(
    `SELECT r.id, r.version, r.published_at, e.id AS exam_id, e.title, sub.name AS subject, sub.color, l.name AS level,
            se.code AS series
       FROM rankings r JOIN exams e ON e.id = r.exam_id JOIN subjects sub ON sub.id = e.subject_id
       JOIN levels l ON l.id = e.level_id LEFT JOIN series se ON se.id = e.series_id
      WHERE r.status='published' AND r.scope='national' ORDER BY l.id, sub.id`
  );
  for (const r of rankings) {
    r.entries = await query(
      `SELECT re.position, re.score, CONCAT(st.first_name, ' ', LEFT(st.last_name,1), '.') AS name, sc.name AS school, rg.name AS region
         FROM ranking_entries re JOIN students st ON st.id = re.student_id JOIN schools sc ON sc.id = st.school_id
         JOIN regions rg ON rg.id = sc.region_id
        WHERE re.ranking_id = ? AND re.qualified = 1 ORDER BY re.position LIMIT 10`,
      [r.id]
    );
  }
  res.json(rankings);
});

/** Vérification publique d'un certificat par sa référence. */
router.get('/verify/:reference', async (req, res) => {
  const c = await one(
    `SELECT c.reference, c.type, c.mention, c.issued_at, c.revoked, ed.name AS edition,
            CONCAT(st.first_name,' ',st.last_name) AS holder, sc.name AS school, sub.name AS subject
       FROM certificates c JOIN students st ON st.id = c.student_id JOIN schools sc ON sc.id = st.school_id
       JOIN editions ed ON ed.id = c.edition_id LEFT JOIN exams ex ON ex.id = c.exam_id
       LEFT JOIN subjects sub ON sub.id = ex.subject_id
      WHERE c.reference = ?`,
    [req.params.reference.toUpperCase()]
  );
  if (!c) return res.status(404).json({ valid: false, error: 'Aucun certificat ne correspond à cette référence.' });
  res.json({ valid: !c.revoked, certificate: c });
});

module.exports = router;
module.exports.currentEdition = currentEdition;
