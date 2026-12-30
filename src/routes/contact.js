/**
 * Module « Contact » : les utilisateurs écrivent au super administrateur.
 * - POST   /public/contact               : envoi d'un message (visiteur ou utilisateur connecté), limité en débit
 * - GET    /contact-messages             : boîte de réception (administrateur uniquement) + compteurs
 * - GET    /contact-messages/unread-count: nombre de messages non lus (pastille de la barre latérale)
 * - PATCH  /contact-messages/:id         : marquer lu / archiver / répondre (réponse notifiée à l'expéditeur connecté)
 * - DELETE /contact-messages/:id         : suppression définitive
 */
const { Router } = require('express');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { query, one } = require('../config/db');
const { jwtSecret } = require('../config/env');
const { loadUser, requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { contactLimiter } = require('../middleware/rateLimits');
const { audit } = require('../utils/audit');
const { notify, notifyRoles } = require('../utils/notify');
const { badRequest, notFound } = require('../utils/errors');

/* ----------------------------------------------------------------------------
 * Envoi d'un message (route publique, montée sous /public)
 * -------------------------------------------------------------------------- */
const publicRouter = Router();

const contactSchema = z.object({
  name: z.string().trim().min(2, 'Indiquez votre nom').max(120).optional(),
  email: z.string().trim().toLowerCase().email('E-mail invalide').max(160).optional().or(z.literal('')),
  phone: z.string().trim().max(30).optional().or(z.literal('')),
  subject: z.string().trim().min(3, 'Objet trop court').max(160),
  message: z.string().trim().min(10, 'Votre message doit contenir au moins 10 caractères').max(3000),
  source: z.enum(['web', 'mobile']).default('web'),
});

// Utilisateur connecté (facultatif) : jeton vérifié, session non révoquée
async function optionalUser(req) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return null;
  try {
    const p = jwt.verify(h.slice(7), jwtSecret);
    const u = await loadUser(p.sub);
    return u && u.status === 'active' && u.token_version === p.tv ? u : null;
  } catch { return null; }
}

publicRouter.post('/contact', contactLimiter, validate(contactSchema), async (req, res) => {
  const b = req.body;
  const user = await optionalUser(req);
  // Visiteur : nom + un moyen de le recontacter obligatoires
  const name = user ? `${user.first_name} ${user.last_name}` : b.name;
  const email = user ? user.email : b.email || null;
  const phone = user ? user.phone : b.phone || null;
  if (!name) throw badRequest('Indiquez votre nom.');
  if (!user && !email && !phone) throw badRequest('Indiquez un e-mail ou un téléphone pour que nous puissions vous répondre.');

  const r = await query(
    'INSERT INTO contact_messages (user_id, name, email, phone, subject, message, source) VALUES (?,?,?,?,?,?,?)',
    [user?.id || null, name, email, phone, b.subject, b.message, b.source]
  );
  await audit({ ...req, user }, 'contact.create', 'contact_message', r.insertId);
  // Le super administrateur (rôle admin) est prévenu dans sa cloche de notifications
  await notifyRoles(['admin'], 'Nouveau message de contact', `${name} : ${b.subject}`, 'contact');
  res.status(201).json({ message: 'Votre message a bien été envoyé à l’administration. Nous vous répondrons dans les meilleurs délais.' });
});

/* ----------------------------------------------------------------------------
 * Boîte de réception (montée sous /contact-messages, session obligatoire, admin uniquement)
 * -------------------------------------------------------------------------- */
const adminRouter = Router();
adminRouter.use(requireRole('admin'));

const STATUSES = ['new', 'read', 'replied', 'archived'];

adminRouter.get('/unread-count', async (_req, res) => {
  const [r] = await query("SELECT COUNT(*) AS n FROM contact_messages WHERE status = 'new'");
  res.json({ unread: Number(r.n) });
});

adminRouter.get('/', async (req, res) => {
  const params = [];
  let where = "WHERE m.status <> 'archived'";
  if (STATUSES.includes(req.query.status)) { where = 'WHERE m.status = ?'; params.push(req.query.status); }
  const data = await query(
    `SELECT m.*, CONCAT(u.first_name, ' ', u.last_name) AS replied_by_name
       FROM contact_messages m LEFT JOIN users u ON u.id = m.replied_by
       ${where} ORDER BY FIELD(m.status,'new','read','replied','archived'), m.created_at DESC LIMIT 300`,
    params
  );
  const [stats] = await query(
    `SELECT COUNT(*) AS total, SUM(status='new') AS unread, SUM(status='replied') AS replied, SUM(status='archived') AS archived FROM contact_messages`
  );
  res.json({ data, stats });
});

adminRouter.patch('/:id', validate(z.object({
  status: z.enum(['new', 'read', 'archived']).optional(),
  reply: z.string().trim().min(2, 'Réponse trop courte').max(3000).optional(),
})), async (req, res) => {
  const m = await one('SELECT * FROM contact_messages WHERE id = ?', [req.params.id]);
  if (!m) throw notFound('Message introuvable');
  if (req.body.reply) {
    await query("UPDATE contact_messages SET reply = ?, status = 'replied', replied_by = ?, replied_at = NOW() WHERE id = ?", [req.body.reply, req.user.id, m.id]);
    // Expéditeur connecté : réponse dans ses notifications (site et application)
    if (m.user_id) await notify(m.user_id, `Réponse de l’administration : ${m.subject}`, req.body.reply, 'contact');
    await audit(req, 'contact.reply', 'contact_message', m.id);
  } else if (req.body.status) {
    await query('UPDATE contact_messages SET status = ? WHERE id = ?', [req.body.status, m.id]);
    await audit(req, 'contact.status', 'contact_message', m.id, { status: req.body.status });
  }
  res.json({ ok: true, notified: !!(req.body.reply && m.user_id) });
});

adminRouter.delete('/:id', async (req, res) => {
  await query('DELETE FROM contact_messages WHERE id = ?', [req.params.id]);
  await audit(req, 'contact.delete', 'contact_message', req.params.id);
  res.json({ ok: true });
});

module.exports = { publicRouter, adminRouter };
