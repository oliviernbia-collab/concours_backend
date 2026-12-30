/**
 * Contenus du site public gérés par l'organisation : actualités et FAQ.
 */
const router = require('express').Router();
const { z } = require('zod');
const { query, one } = require('../config/db');
const { requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { slugify } = require('../utils/helpers');
const { notFound } = require('../utils/errors');

router.use(requireRole('organisation'));

// Actualités : liste, détail, création, modification, suppression.
router.get('/news', async (_req, res) => res.json(await query('SELECT id, title, slug, excerpt, category, status, published_at, created_at FROM news ORDER BY created_at DESC')));
router.get('/news/:id', async (req, res) => {
  const n = await one('SELECT * FROM news WHERE id = ?', [req.params.id]);
  if (!n) throw notFound();
  res.json(n);
});

const newsSchema = z.object({
  title: z.string().trim().min(5).max(200), excerpt: z.string().trim().max(400).nullish(),
  content: z.string().trim().min(20).max(50000), category: z.string().trim().max(60).default('Actualité'),
  status: z.enum(['draft', 'published']).default('draft'),
});

router.post('/news', validate(newsSchema), async (req, res) => {
  const b = req.body;
  const slug = `${slugify(b.title)}-${Date.now().toString(36)}`;
  const r = await query('INSERT INTO news (title, slug, excerpt, content, category, status, published_at, author_id) VALUES (?,?,?,?,?,?,?,?)', [
    b.title, slug, b.excerpt || null, b.content, b.category, b.status, b.status === 'published' ? new Date() : null, req.user.id,
  ]);
  await audit(req, 'news.create', 'news', r.insertId);
  res.status(201).json({ id: r.insertId, slug });
});

router.put('/news/:id', validate(newsSchema), async (req, res) => {
  const b = req.body;
  await query('UPDATE news SET title=?, excerpt=?, content=?, category=?, status=?, published_at = IF(? = "published", COALESCE(published_at, NOW()), NULL) WHERE id = ?', [
    b.title, b.excerpt || null, b.content, b.category, b.status, b.status, req.params.id,
  ]);
  await audit(req, 'news.update', 'news', req.params.id);
  res.json({ ok: true });
});

router.delete('/news/:id', async (req, res) => {
  await query('DELETE FROM news WHERE id = ?', [req.params.id]);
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
