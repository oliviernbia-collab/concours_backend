/**
 * Module « Avis / feedbacks ».
 * - POST /public/feedback       : dépôt d'un avis (visiteur ou utilisateur connecté), limité en débit
 * - GET  /public/testimonials   : avis approuvés affichés sur l'accueil
 * - GET  /feedbacks             : liste + statistiques de satisfaction (organisation)
 * - PATCH /feedbacks/:id        : modération (approuver / rejeter / répondre)
 */
const { Router } = require('express');
const jwt = require('jsonwebtoken');
const { rateLimit } = require('express-rate-limit');
const { z } = require('zod');
const { query, one } = require('../config/db');
const { jwtSecret } = require('../config/env');
const { requireRole, loadUser } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { notifyRoles, notify } = require('../utils/notify');
const { notFound } = require('../utils/errors');

const ROLE_LABELS = {
  candidat: 'Candidat', etablissement: 'Établissement', organisation: "Comité d'organisation", pedagogie: 'Équipe pédagogique',
  correcteur: 'Correcteur', surveillant: 'Surveillant', sponsor: 'Partenaire', admin: 'Administration',
};

/* ----------------------------------------------------------------------------
 * Routes publiques (montées sous /public)
 * -------------------------------------------------------------------------- */
const publicRouter = Router();

// Anti-abus : 5 avis par heure et par adresse IP au maximum.
const feedbackLimiter = rateLimit({
  skip: () => process.env.NODE_ENV === 'test', // désactivé uniquement pendant « npm test »
  windowMs: 60 * 60 * 1000, limit: 5, standardHeaders: 'draft-8', legacyHeaders: false,
  message: { error: 'Vous avez envoyé plusieurs avis récemment. Merci de réessayer plus tard.' },
});

const feedbackSchema = z.object({
  author_name: z.string().trim().min(2, 'Nom requis').max(120).optional(),
  category: z.enum(['plateforme', 'epreuves', 'organisation', 'suggestion', 'autre']).default('plateforme'),
  rating: z.coerce.number().int().min(1, 'Note entre 1 et 5').max(5, 'Note entre 1 et 5'),
  message: z.string().trim().min(10, 'Votre message doit contenir au moins 10 caractères').max(2000),
  source: z.enum(['web', 'mobile']).default('web'),
});

// Dépôt d'un avis : si un jeton valide est fourni, l'avis est rattaché à l'utilisateur
// (nom et rôle renseignés automatiquement) ; sinon le nom saisi est obligatoire.
publicRouter.post('/feedback', feedbackLimiter, validate(feedbackSchema), async (req, res) => {
  const b = req.body;
  let user = null;
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    try {
      const payload = jwt.verify(header.slice(7), jwtSecret);
      user = await loadUser(payload.sub);
    } catch { /* jeton invalide : avis traité comme anonyme */ }
  }
  if (!user && !b.author_name) return res.status(400).json({ error: 'Indiquez votre nom pour envoyer un avis.' });

  // Libellé affiché : on ne publie que le prénom + l'initiale du nom (minimisation des données).
  const name = user ? `${user.first_name} ${user.last_name[0]}.` : b.author_name;
  let role = 'Visiteur';
  if (user?.student) role = `Candidat — ${user.student.level_name}${user.student.series_code ? ' ' + user.student.series_code : ''}`;
  else if (user?.school) role = `Établissement — ${user.school.name}`;
  else if (user) role = ROLE_LABELS[user.roles[0]] || 'Utilisateur';

  const r = await query(
    'INSERT INTO feedbacks (user_id, author_name, author_role, category, rating, message, source) VALUES (?,?,?,?,?,?,?)',
    [user?.id || null, name, role, b.category, b.rating, b.message, b.source]
  );
  await audit({ ...req, user }, 'feedback.create', 'feedback', r.insertId, { rating: b.rating });
  await notifyRoles(['organisation'], 'Nouvel avis reçu', `${name} a laissé une note de ${b.rating}/5.`, 'feedback');
  res.status(201).json({ message: 'Merci ! Votre avis a bien été envoyé. Il sera publié après validation.' });
});

// Témoignages approuvés (les 9 plus récents) + note moyenne globale.
publicRouter.get('/testimonials', async (_req, res) => {
  const items = await query(
    `SELECT id, author_name, author_role, category, rating, message, reply, created_at
       FROM feedbacks WHERE status = 'approved' ORDER BY created_at DESC LIMIT 9`
  );
  const [stats] = await query(`SELECT COUNT(*) AS total, ROUND(AVG(rating), 1) AS average FROM feedbacks WHERE status = 'approved'`);
  res.json({ items, stats });
});

/* ----------------------------------------------------------------------------
 * Routes de modération (montées sous /feedbacks, authentifiées)
 * -------------------------------------------------------------------------- */
const adminRouter = Router();
adminRouter.use(requireRole('organisation'));

// Liste filtrable + indicateurs de satisfaction (moyenne, répartition des notes, par catégorie).
adminRouter.get('/', async (req, res) => {
  const params = [];
  let where = '';
  if (req.query.status) { where = 'WHERE status = ?'; params.push(req.query.status); }
  const data = await query(`SELECT * FROM feedbacks ${where} ORDER BY FIELD(status,'pending','approved','rejected'), created_at DESC LIMIT 300`, params);
  const [stats] = await query(
    `SELECT COUNT(*) AS total, ROUND(AVG(rating),2) AS average, SUM(status='pending') AS pending,
            SUM(rating >= 4) AS satisfied FROM feedbacks`
  );
  const distribution = await query('SELECT rating, COUNT(*) AS n FROM feedbacks GROUP BY rating ORDER BY rating');
  const byCategory = await query('SELECT category, COUNT(*) AS n, ROUND(AVG(rating),1) AS average FROM feedbacks GROUP BY category');
  res.json({ data, stats, distribution, byCategory });
});

// Modération : statut + réponse publique facultative ; l'auteur connecté est notifié.
adminRouter.patch('/:id', validate(z.object({
  status: z.enum(['pending', 'approved', 'rejected']),
  reply: z.string().trim().max(1000).optional(),
})), async (req, res) => {
  const f = await one('SELECT * FROM feedbacks WHERE id = ?', [req.params.id]);
  if (!f) throw notFound('Avis introuvable');
  await query('UPDATE feedbacks SET status = ?, reply = ?, moderated_by = ?, moderated_at = NOW() WHERE id = ?', [
    req.body.status, req.body.reply || null, req.user.id, f.id,
  ]);
  await audit(req, 'feedback.moderate', 'feedback', f.id, { status: req.body.status });
  if (f.user_id && req.body.reply) await notify(f.user_id, 'Réponse à votre avis', req.body.reply, 'feedback');
  res.json({ ok: true });
});

adminRouter.delete('/:id', async (req, res) => {
  await query('DELETE FROM feedbacks WHERE id = ?', [req.params.id]);
  await audit(req, 'feedback.delete', 'feedback', req.params.id);
  res.json({ ok: true });
});

module.exports = { publicRouter, adminRouter };
