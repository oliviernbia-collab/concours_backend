/**
 * Configuration de l'application Express : sécurité (Helmet, CORS, limitation de débit),
 * analyse JSON, journalisation HTTP, et montage de toutes les routes sous /api/v1.
 */
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const { rateLimit } = require('express-rate-limit');
const { corsOrigins, env } = require('./config/env');
const { authenticate } = require('./middleware/auth');
const { notFoundHandler, errorHandler } = require('./middleware/error');
const openapi = require('./openapi');

const app = express();
// Derrière un proxy (Nginx, hébergeur) : on récupère la vraie IP du client pour les journaux et le rate limiting.
app.set('trust proxy', 1);
app.disable('x-powered-by');
// En-têtes HTTP de sécurité (XSS, clickjacking, sniffing MIME…).
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
// CORS : en développement tout est autorisé ; en production seules les origines de CORS_ORIGINS passent.
app.use(cors({
  origin: (origin, cb) => {
    // Applications mobiles natives : pas d'en-tête Origin.
    if (!origin || env !== 'production' || corsOrigins.includes(origin)) return cb(null, true);
    cb(new Error('Origine non autorisée'));
  },
}));
// Corps JSON limité à 200 Ko (protection anti-abus).
app.use(express.json({ limit: '200kb' }));
// Journal des requêtes HTTP dans la console.
if (env !== 'test') app.use(morgan(env === 'production' ? 'combined' : 'dev'));

// Protection anti-abus globale
app.use('/api/', rateLimit({ windowMs: 60 * 1000, limit: 600, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'Trop de requêtes, ralentissez.' } }));

// Routeur de la version 1 de l'API.
const v1 = express.Router();
v1.get('/health', (_req, res) => res.json({ status: 'ok', time: new Date() }));
v1.get('/docs', (_req, res) => res.json(openapi));

// Routes publiques (sans connexion) : authentification et site public.
v1.use('/auth', require('./routes/auth'));
v1.use('/public', require('./routes/public'));
v1.use('/public', require('./routes/feedbacks').publicRouter); // avis : dépôt + témoignages

// Toutes les routes suivantes exigent une session valide.
v1.use(authenticate);
v1.use('/dashboard', require('./routes/dashboard'));
v1.use('/schools', require('./routes/schools'));
v1.use('/students', require('./routes/students'));
v1.use('/editions', require('./routes/editions'));
v1.use('/questions', require('./routes/questions'));
v1.use('/exams', require('./routes/exams'));
v1.use('/attempts', require('./routes/attempts'));
v1.use('/grading', require('./routes/grading'));
v1.use('/results', require('./routes/results'));
v1.use('/rankings', require('./routes/rankings'));
v1.use('/appeals', require('./routes/appeals'));
v1.use('/finals', require('./routes/finals'));
v1.use('/awards', require('./routes/awards'));
v1.use('/sponsors', require('./routes/sponsors'));
v1.use('/notifications', require('./routes/notifications'));
v1.use('/content', require('./routes/content'));
v1.use('/feedbacks', require('./routes/feedbacks').adminRouter);
v1.use('/admin', require('./routes/admin'));

// Montage final + gestion des routes inconnues et des erreurs.
app.use('/api/v1', v1);
app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
