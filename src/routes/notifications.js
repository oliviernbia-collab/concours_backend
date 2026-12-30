/**
 * Notifications in-app (module M13) : lecture, marquage comme lu et diffusion par rôle / niveau.
 */
const router = require('express').Router();
const { z } = require('zod');
const { query } = require('../config/db');
const { requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { notify } = require('../utils/notify');

// GET /notifications — les 100 dernières notifications + nombre de non lues.
router.get('/', async (req, res) => {
  const rows = await query('SELECT id, type, title, body, read_at, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 100', [req.user.id]);
  res.json({ data: rows, unread: rows.filter((r) => !r.read_at).length });
});

// PATCH /notifications/:id/read — marque une notification comme lue.
router.patch('/:id/read', async (req, res) => {
  await query('UPDATE notifications SET read_at = NOW() WHERE id = ? AND user_id = ? AND read_at IS NULL', [req.params.id, req.user.id]);
  res.json({ ok: true });
});

// POST /notifications/read-all — tout marquer comme lu.
router.post('/read-all', async (req, res) => {
  await query('UPDATE notifications SET read_at = NOW() WHERE user_id = ? AND read_at IS NULL', [req.user.id]);
  res.json({ ok: true });
});

/** Diffusion par l'organisation à un rôle (et éventuellement un niveau pour les candidats). */
router.post('/broadcast', requireRole('organisation'), validate(z.object({
  role: z.enum(['candidat', 'etablissement', 'correcteur', 'surveillant', 'sponsor', 'pedagogie']),
  level_id: z.number().int().positive().nullish(),
  title: z.string().trim().min(3).max(160),
  body: z.string().trim().min(5).max(2000),
})), async (req, res) => {
  const b = req.body;
  let rows;
  if (b.role === 'candidat' && b.level_id) {
    rows = await query(`SELECT user_id FROM students WHERE level_id = ? AND status = 'verified' AND user_id IS NOT NULL`, [b.level_id]);
  } else {
    rows = await query('SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE r.code = ?', [b.role]);
  }
  await notify(rows.map((r) => r.user_id), b.title, b.body, 'broadcast');
  await audit(req, 'notification.broadcast', 'role', b.role, { count: rows.length, level_id: b.level_id });
  res.json({ ok: true, sent: rows.length });
});

module.exports = router;
