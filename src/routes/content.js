/**
 * Contenus du site public gérés par l'organisation (et l'administrateur) : actualités et FAQ.
 * Chaque actualité garde son auteur (author_id), le dernier modificateur (updated_by / updated_at)
 * et une photo de couverture facultative (storage/news/, nom aléatoire).
 */
const router = require('express').Router();
const { z } = require('zod');
const { query, one } = require('../config/db');
const { requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { slugify } = require('../utils/helpers');
const { notFound, badRequest } = require('../utils/errors');
const { newsImages, urlOf, isOurCloudinaryUrl, destroyRemote, videoUploadSignature, CLOUD } = require('../utils/avatar');

// Adresse publique de la photo (Cloudinary ou chemin local de l'API), null si aucune
const coverUrl = (n) => { n.cover_url = urlOf(n.cover_file, '/news-images'); delete n.cover_file; return n; };
// Nom affiché d'un utilisateur (auteur / modificateur) et son rôle principal
const WHO = (alias, u) => `CONCAT(${u}.first_name, ' ', ${u}.last_name) AS ${alias}`;

router.use(requireRole('organisation'));

// Actualités : liste, détail, création, modification, suppression.
router.get('/news', async (_req, res) => {
  const rows = await query(
    `SELECT n.id, n.title, n.slug, n.excerpt, n.category, n.status, n.published_at, n.created_at, n.updated_at, n.cover_file, n.video_url,
            ${WHO('author_name', 'a')}, ${WHO('updated_by_name', 'm')}
       FROM news n LEFT JOIN users a ON a.id = n.author_id LEFT JOIN users m ON m.id = n.updated_by
      ORDER BY n.created_at DESC`
  );
  res.json(rows.map(coverUrl));
});
router.get('/news/:id', async (req, res) => {
  const n = await one(
    `SELECT n.*, ${WHO('author_name', 'a')}, ${WHO('updated_by_name', 'm')}
       FROM news n LEFT JOIN users a ON a.id = n.author_id LEFT JOIN users m ON m.id = n.updated_by WHERE n.id = ?`,
    [req.params.id]
  );
  if (!n) throw notFound();
  res.json(coverUrl(n));
});

const newsSchema = z.object({
  title: z.string().trim().min(5).max(200), excerpt: z.string().trim().max(400).nullish(),
  content: z.string().trim().min(20).max(50000), category: z.string().trim().max(60).default('Actualité'),
  status: z.enum(['draft', 'published']).default('draft'),
  // Photo de couverture : data URL = nouvelle photo ; null = retirer ; absent = inchangée
  cover_image: z.string().max(900000).nullish(),
  // Vidéo : adresse Cloudinary obtenue après envoi direct ; null = retirer ; absent = inchangée
  video_url: z.string().max(255).nullish(),
});

// La vidéo doit provenir de NOTRE compte Cloudinary (aucune adresse externe arbitraire)
function checkVideo(url) {
  if (url && !isOurCloudinaryUrl(url, 'video')) throw badRequest('Vidéo invalide : envoyez-la depuis le formulaire (Cloudinary).');
}

// Signature d'envoi direct d'une vidéo vers Cloudinary (le fichier ne transite pas par l'API)
router.post('/media/video-signature', (_req, res) => {
  if (!CLOUD) return res.status(503).json({ error: 'Vidéos indisponibles : Cloudinary n’est pas configuré (CLOUDINARY_URL dans backend/.env).' });
  res.json(videoUploadSignature());
});
router.get('/media/config', (_req, res) => res.json({ cloudinary: CLOUD }));

router.post('/news', validate(newsSchema), async (req, res) => {
  const b = req.body;
  const slug = `${slugify(b.title)}-${Date.now().toString(36)}`;
  checkVideo(b.video_url);
  const cover = b.cover_image ? await newsImages.save(b.cover_image) : null; // contrôle du type réel et de la taille
  const r = await query('INSERT INTO news (title, slug, excerpt, content, cover_file, video_url, category, status, published_at, author_id) VALUES (?,?,?,?,?,?,?,?,?,?)', [
    b.title, slug, b.excerpt || null, b.content, cover, b.video_url || null, b.category, b.status, b.status === 'published' ? new Date() : null, req.user.id,
  ]);
  await audit(req, 'news.create', 'news', r.insertId);
  res.status(201).json({ id: r.insertId, slug });
});

router.put('/news/:id', validate(newsSchema), async (req, res) => {
  const b = req.body;
  const old = await one('SELECT cover_file, video_url FROM news WHERE id = ?', [req.params.id]);
  if (!old) throw notFound();
  checkVideo(b.video_url);
  const video = b.video_url === undefined ? old.video_url : b.video_url || null;
  // Photo : remplacée, retirée ou conservée
  let cover = old.cover_file;
  if (b.cover_image) cover = await newsImages.save(b.cover_image);
  else if (b.cover_image === null) cover = null;
  await query('UPDATE news SET title=?, excerpt=?, content=?, cover_file=?, video_url=?, category=?, status=?, published_at = IF(? = "published", COALESCE(published_at, NOW()), NULL), updated_by=?, updated_at=NOW() WHERE id = ?', [
    b.title, b.excerpt || null, b.content, cover, video, b.category, b.status, b.status, req.user.id, req.params.id,
  ]);
  if (cover !== old.cover_file) await newsImages.remove(old.cover_file);
  if (video !== old.video_url) await destroyRemote(old.video_url, 'video');
  await audit(req, 'news.update', 'news', req.params.id);
  res.json({ ok: true });
});

router.delete('/news/:id', async (req, res) => {
  const old = await one('SELECT cover_file, video_url FROM news WHERE id = ?', [req.params.id]);
  await query('DELETE FROM news WHERE id = ?', [req.params.id]);
  await newsImages.remove(old?.cover_file);
  await destroyRemote(old?.video_url, 'video');
  await audit(req, 'news.delete', 'news', req.params.id);
  res.json({ ok: true });
});

// FAQ : création, modification, suppression.
const faqSchema = z.object({ question: z.string().trim().min(5).max(255), answer: z.string().trim().min(5).max(5000), position: z.coerce.number().int().min(1).default(1) });
router.post('/faqs', validate(faqSchema), async (req, res) => {
  const r = await query('INSERT INTO faqs (question, answer, position) VALUES (?,?,?)', [req.body.question, req.body.answer, req.body.position]);
  res.status(201).json({ id: r.insertId });
});
router.put('/faqs/:id', validate(faqSchema), async (req, res) => {
  await query('UPDATE faqs SET question=?, answer=?, position=? WHERE id=?', [req.body.question, req.body.answer, req.body.position, req.params.id]);
  res.json({ ok: true });
});
router.delete('/faqs/:id', async (req, res) => {
  await query('DELETE FROM faqs WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
});

module.exports = router;
