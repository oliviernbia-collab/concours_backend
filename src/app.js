/**
 * Configuration de l'application Express : sécurité (Helmet, CORS, limitation de débit),
 * analyse JSON, journalisation HTTP, et montage de toutes les routes sous /api/v1.
 */
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const { corsOrigins, env } = require('./config/env');
const { authenticate } = require('./middleware/auth');
const { notFoundHandler, errorHandler } = require('./middleware/error');
const openapi = require('./openapi');

const app = express();
// Derrière un proxy (Nginx, hébergeur) : on récupère la vraie IP du client pour les journaux et le rate limiting.
app.set('trust proxy', 1);
app.disable('x-powered-by');
// Pas d'empreinte ETag : sinon les appels répétés (cloche des notifications, tableaux de bord)
// renvoient « 304 Not Modified » et le navigateur garde des données privées dans son cache.
app.set('etag', false);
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
// Corps JSON limité à 200 Ko (protection anti-abus), sauf pour les actualités : photo de couverture
// jointe (600 Ko maximum une fois décodée, soit ~800 Ko en base64). Route réservée à l'organisation.
// Webhook Jèko : corps BRUT conservé (la signature HMAC porte sur les octets exacts), monté avant tout analyseur JSON
const donations = require('./routes/donations');
app.post('/api/v1/webhooks/jeko', express.raw({ type: '*/*', limit: '100kb' }), (req, res, next) => donations.webhook(req, res).catch(next));
const jsonSmall = express.json({ limit: '200kb' });
const jsonNews = express.json({ limit: '1mb' });
app.use((req, res, next) => (req.path.startsWith('/api/v1/content/news') ? jsonNews : jsonSmall)(req, res, next));
// Journal des requêtes HTTP dans la console.
if (env !== 'test') app.use(morgan(env === 'production' ? 'combined' : 'dev'));

// Réponses de l'API jamais mises en cache (données personnelles, notes, copies : §8).
// Les fichiers PDF générés reçoivent aussi cet en-tête : ils sont toujours produits à la demande.
app.use('/api/', (_req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' });
  next();
});

// Protection anti-abus globale
// Limite par compte connecté (et non par IP : salles informatiques, opérateurs mobiles) — voir middleware/rateLimits.js
app.use('/api/', require('./middleware/rateLimits').apiLimiter);

// Routeur de la version 1 de l'API.
const v1 = express.Router();

// Filtres numériques de l'URL (?exam_id=, ?page=, ?limit=…) : chiffres uniquement, sinon erreur 400.
// Évite qu'une valeur comme « 1 OR 1=1 » soit silencieusement convertie par MySQL. Une valeur vide reste permise.
v1.use((req, res, next) => {
  for (const [k, v] of Object.entries(req.query)) {
    if ((/(^|_)id$/.test(k) || k === 'page' || k === 'limit') && v !== '' && !/^\d{1,10}$/.test(String(v))) {
      return res.status(400).json({ error: `Paramètre « ${k} » invalide : nombre entier attendu.` });
    }
  }
  next();
});
v1.get('/health', (_req, res) => res.json({ status: 'ok', time: new Date() }));
v1.get('/docs', (_req, res) => res.json(openapi));

// Photos de profil : servies sans session (une balise <img> n'envoie pas de jeton), mais sous un nom
// aléatoire de 128 bits impossible à deviner. Mise en cache privée autorisée (le nom change à chaque photo).
const images = require('./utils/avatar');
v1.get('/avatars/:file', images.avatars.serve);
// Photos des actualités : publiques (les actualités publiées le sont aussi)
v1.get('/news-images/:file', images.newsImages.serve);

// Routes publiques (sans connexion) : authentification et site public.
v1.use('/auth', require('./routes/auth'));
v1.use('/public', require('./routes/public'));
v1.use('/public', require('./routes/feedbacks').publicRouter); // avis : dépôt + témoignages
v1.use('/public', require('./routes/contact').publicRouter); // bouton « Contact » : message au super administrateur
v1.use('/public', donations.publicRouter); // « Je veux soutenir » : dons par mobile money (Jèko)

// Toutes les routes suivantes exigent une session valide.
v1.use(authenticate);
// Double authentification obligatoire pour l'administration et les jurys (§8)
v1.use(require('./middleware/auth').requireMfaSetup);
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
v1.use('/contact-messages', require('./routes/contact').adminRouter); // boîte de réception du super administrateur
v1.use('/donations', donations.adminRouter); // dons reçus : super administrateur uniquement
v1.use('/admin', require('./routes/admin'));
v1.use('/privacy', require('./routes/privacy')); // données personnelles : conservation, accès, suppression (§8)

// Montage final + gestion des routes inconnues et des erreurs.
app.use('/api/v1', v1);
app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
