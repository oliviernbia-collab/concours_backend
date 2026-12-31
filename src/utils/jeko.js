/**
 * Client de l'API de paiement Jèko (https://developer.jeko.africa) : Wave, MTN, Orange, Moov, Djamo.
 *
 * ⚠️ Jèko n'a PAS d'environnement de test : chaque paiement est réel. Utilisez une boutique dédiée
 * aux essais (conseil de la documentation Jèko) avant d'ouvrir les dons au public.
 *
 * Variables de backend/.env :
 *   JEKO_API_KEY, JEKO_API_KEY_ID  : clé API et son identifiant (Dashboard → Paramètres → API & Webhooks)
 *   JEKO_STORE_ID                  : identifiant de la boutique qui reçoit les dons
 *   JEKO_WEBHOOK_SECRET            : secret du webhook (affiché UNE seule fois à sa création)
 *   JEKO_API_URL (facultatif)      : https://api.jeko.africa par défaut
 */
const crypto = require('crypto');

const BASE = () => (process.env.JEKO_API_URL || 'https://api.jeko.africa').replace(/\/$/, '');
const configured = () => !!(process.env.JEKO_API_KEY && process.env.JEKO_API_KEY_ID && process.env.JEKO_STORE_ID);

class JekoError extends Error {
  constructor(message, status, code) { super(message); this.status = status; this.code = code; }
}

// Messages compréhensibles pour les erreurs documentées par Jèko
const MESSAGES = {
  unauthorized: 'Clés API Jèko invalides.',
  insufficient_scope: 'La clé API Jèko n’a pas la permission payments:write.',
  business_not_enabled_for_api_access: 'Le compte Jèko n’est pas encore activé pour l’API (vérification « Création du compte »).',
  partner_api_ip_not_whitelisted: 'L’adresse IP du serveur n’est pas autorisée dans Jèko.',
  store_not_found: 'Boutique Jèko introuvable (JEKO_STORE_ID).',
  unsupported_payment_method: 'Moyen de paiement non pris en charge.',
  payment_method_disabled: 'Ce moyen de paiement est momentanément indisponible. Choisissez-en un autre.',
  monthly_collection_limit_exceeded: 'Plafond mensuel de collecte atteint. Réessayez plus tard.',
  operating_balance_limit_exceeded: 'Plafond du compte atteint. Réessayez plus tard.',
  validation_error: 'Données de paiement refusées par Jèko.',
};

async function call(method, path, body) {
  let res;
  try {
    res = await fetch(`${BASE()}${path}`, {
      method,
      headers: { 'X-API-KEY': process.env.JEKO_API_KEY, 'X-API-KEY-ID': process.env.JEKO_API_KEY_ID, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new JekoError('Le service de paiement ne répond pas. Réessayez dans quelques instants.', 503);
  }
  let data = null;
  try { data = await res.json(); } catch { /* corps vide */ }
  if (!res.ok) {
    const code = data?.id || data?.code || data?.error;
    throw new JekoError(MESSAGES[code] || 'Le paiement n’a pas pu être initié.', res.status, code);
  }
  return data;
}

/**
 * Crée une demande de paiement « redirect » (Jèko Checkout).
 * amountXof en francs CFA (converti en centimes : 1 XOF = 100) ; renvoie { id, status, redirectUrl, … }.
 */
function createPaymentRequest({ amountXof, reference, paymentMethod, successUrl, errorUrl }) {
  return call('POST', '/partner_api/payment_requests', {
    storeId: process.env.JEKO_STORE_ID,
    amountCents: amountXof * 100,
    currency: 'XOF',
    reference,
    paymentDetails: { type: 'redirect', data: { paymentMethod, successUrl, errorUrl } },
  });
}

/** État d'une demande de paiement : status = pending | success | error (+ errorReason, transaction). */
const getPaymentRequest = (id) => call('GET', `/partner_api/payment_requests/${encodeURIComponent(id)}`);

/**
 * Vérifie la signature d'un webhook : HMAC-SHA256 du corps BRUT avec le secret, en hexadécimal minuscule
 * (en-tête Jeko-Signature). Comparaison en temps constant.
 */
function verifyWebhook(rawBody, signature) {
  const secret = process.env.JEKO_WEBHOOK_SECRET;
  if (!secret || !signature || !Buffer.isBuffer(rawBody)) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signature).trim().toLowerCase(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { configured, createPaymentRequest, getPaymentRequest, verifyWebhook, JekoError };
