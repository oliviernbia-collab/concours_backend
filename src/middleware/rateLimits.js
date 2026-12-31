/**
 * Limitation anti-abus (§8), pensée pour les réseaux partagés de Côte d'Ivoire.
 *
 * Problème évité : une salle informatique ou les abonnés d'un même opérateur mobile sortent souvent
 * par UNE SEULE adresse IP. Une limite par IP bloquerait toute une classe le jour de l'épreuve.
 *
 * Règles :
 *  - utilisateur connecté  → limite par COMPTE (jeton vérifié), plus par IP ;
 *  - visiteur anonyme      → limite par IP, volontairement large ;
 *  - connexion / 2FA       → limite par IDENTIFIANT + IP (40 élèves d'une salle se connectent ensemble),
 *                            complétée par un plafond large par IP contre la pulvérisation de mots de passe ;
 *    le verrouillage du compte après 5 échecs reste la protection principale contre la force brute.
 *
 * Toutes les limites sont désactivées pendant « npm test » (NODE_ENV=test).
 */
const jwt = require('jsonwebtoken');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { jwtSecret } = require('../config/env');

const skip = () => process.env.NODE_ENV === 'test';
const common = { standardHeaders: 'draft-8', legacyHeaders: false, skip };
const ipKey = (req) => ipKeyGenerator(req.ip); // gère correctement les adresses IPv6

/** Identifiant de l'utilisateur si le jeton est valide (signature vérifiée), sinon null. */
function userIdFromToken(req) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return null;
  try { return jwt.verify(h.slice(7), jwtSecret).sub || null; } catch { return null; }
}

/** API générale : 300 requêtes / minute par compte connecté, 3 000 / minute par IP pour les anonymes. */
const apiLimiter = rateLimit({
  ...common,
  windowMs: 60 * 1000,
  limit: (req) => (userIdFromToken(req) ? 300 : 3000),
  keyGenerator: (req) => {
    const uid = userIdFromToken(req);
    return uid ? `user:${uid}` : `ip:${ipKey(req)}`;
  },
  message: { error: 'Trop de requêtes en peu de temps. Patientez quelques secondes.' },
});

/** Connexion : 10 essais / 15 min pour un même identifiant depuis une même IP. */
const loginLimiter = rateLimit({
  ...common,
  windowMs: 15 * 60 * 1000,
  limit: 10,
  keyGenerator: (req) => {
    const id = String(req.body?.identifier || req.body?.email || req.body?.mfa_token?.slice(-16) || '').trim().toLowerCase();
    return `login:${ipKey(req)}:${id}`;
  },
  message: { error: 'Trop de tentatives pour cet identifiant. Réessayez dans quelques minutes.' },
});

/** Plafond large par IP sur la connexion (attaque par pulvérisation sur de nombreux comptes). */
const loginIpCeiling = rateLimit({
  ...common,
  windowMs: 15 * 60 * 1000,
  limit: 600, // une salle de 40 élèves qui se trompent plusieurs fois reste largement en dessous
  keyGenerator: (req) => `login-ip:${ipKey(req)}`,
  message: { error: 'Trop de tentatives de connexion depuis ce réseau. Réessayez plus tard.' },
});

/** Dépôt d'avis : 20 / heure par IP (plusieurs élèves d'un même établissement peuvent en déposer). */
const feedbackLimiter = rateLimit({
  ...common,
  windowMs: 60 * 60 * 1000,
  limit: 20,
  keyGenerator: (req) => { const uid = userIdFromToken(req); return uid ? `fb-user:${uid}` : `fb-ip:${ipKey(req)}`; },
  message: { error: 'Vous avez envoyé plusieurs avis récemment. Merci de réessayer plus tard.' },
});

/** Messages de contact : 10 / heure par compte ou par IP (anti-spam de la boîte du super administrateur). */
const contactLimiter = rateLimit({
  ...common,
  windowMs: 60 * 60 * 1000,
  limit: 10,
  keyGenerator: (req) => { const uid = userIdFromToken(req); return uid ? `ct-user:${uid}` : `ct-ip:${ipKey(req)}`; },
  message: { error: 'Vous avez envoyé plusieurs messages récemment. Merci de réessayer dans une heure.' },
});

/** Dons : 15 demandes de paiement / heure par IP (empêche de créer des milliers de dons « en attente »). */
const donationLimiter = rateLimit({
  ...common,
  windowMs: 60 * 60 * 1000,
  limit: 15,
  keyGenerator: (req) => `don-ip:${ipKey(req)}`,
  message: { error: 'Trop de tentatives de don depuis ce réseau. Réessayez dans une heure.' },
});

module.exports = { apiLimiter, loginLimiter, loginIpCeiling, feedbackLimiter, contactLimiter, donationLimiter };
