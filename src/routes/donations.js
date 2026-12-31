/**
 * Module « Je veux soutenir » : dons en argent par mobile money via Jèko.
 *
 * Parcours :
 *  1. POST /public/donations           : le visiteur choisit montant + opérateur → don « pending » créé,
 *                                         demande de paiement Jèko, renvoi de l'adresse de paiement (redirectUrl)
 *  2. Le donateur paie dans son application (Wave, MTN, Orange, Moov, Djamo), puis revient sur /don/merci
 *  3. POST /webhooks/jeko               : Jèko confirme (TRANSACTION_COMPLETED, signature HMAC vérifiée)
 *     GET  /public/donations/:reference : la page de retour interroge l'état ; si le webhook n'est pas encore
 *                                         arrivé, le serveur demande directement l'état à Jèko
 *  4. GET  /donations                   : liste + totaux, RÉSERVÉE AU SUPER ADMINISTRATEUR
 *
 * Un don n'est marqué « réussi » que sur confirmation de Jèko (jamais sur le seul retour du navigateur).
 */
const { Router } = require('express');
const crypto = require('crypto');
const { z } = require('zod');
const { query, one } = require('../config/db');
const { requireSuperAdmin } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { donationLimiter } = require('../middleware/rateLimits');
const { audit } = require('../utils/audit');
const { notify } = require('../utils/notify');
const { badRequest, notFound } = require('../utils/errors');
const jeko = require('../utils/jeko');

const METHODS = ['wave', 'mtn', 'orange', 'moov', 'djamo'];
const MIN_XOF = 100;        // minimum Moov (le plus strict des opérateurs)
const MAX_XOF = 2000000;    // maximum par transaction (tous opérateurs)

// Adresse publique du site (retour après paiement) : HTTPS exigé par Jèko
const webUrl = () => (process.env.PUBLIC_WEB_URL || '').replace(/\/$/, '');

/** Notifie le super administrateur (et lui seul) d'un don confirmé. */
async function notifySuperAdmin(d) {
  const email = (process.env.SUPERADMIN_EMAIL || '').trim().toLowerCase();
  if (!email) return;
  const sa = await one('SELECT id FROM users WHERE LOWER(email) = ?', [email]);
  if (sa) await notify(sa.id, 'Nouveau don reçu', `${d.donor_name || 'Un donateur anonyme'} a donné ${d.amount_xof.toLocaleString('fr-FR')} F CFA via ${d.payment_method.toUpperCase()}.`, 'donation');
}

/**
 * Enregistre le résultat d'un paiement (idempotent : un don déjà réussi n'est jamais modifié).
 * tx = objet transaction de Jèko (webhook ou consultation d'état).
 */
async function markSuccess(d, tx = {}) {
  const r = await query(
    `UPDATE donations SET status = 'success', error_reason = NULL, jeko_transaction_id = ?, fees_xof = ?, payer_label = ?, paid_at = NOW()
      WHERE id = ? AND status <> 'success'`,
    [tx.id || null, tx.fees?.amount != null ? Math.round(tx.fees.amount / 100) : null,
      [tx.counterpartLabel, tx.counterpartIdentifier].filter(Boolean).join(' · ').slice(0, 160) || null, d.id]
  );
  if (r.affectedRows) {
    await query("INSERT INTO audit_logs (action, target_type, target_id, meta) VALUES ('donation.paid', 'donation', ?, ?)", [String(d.id), JSON.stringify({ amount_xof: d.amount_xof, method: d.payment_method })]);
    await notifySuperAdmin(d);
  }
}

/** Interroge Jèko pour un don encore en attente, et met la base à jour. */
async function refreshFromJeko(d) {
  if (d.status !== 'pending' || !d.jeko_request_id || !jeko.configured()) return d;
  try {
    const pr = await jeko.getPaymentRequest(d.jeko_request_id);
    if (pr.status === 'success') await markSuccess(d, pr.transaction || {});
    else if (pr.status === 'error') await query("UPDATE donations SET status = 'error', error_reason = ? WHERE id = ? AND status = 'pending'", [pr.errorReason || 'FAILED', d.id]);
  } catch { /* Jèko momentanément indisponible : on garde « pending », la page réessaiera */ }
  return one('SELECT * FROM donations WHERE id = ?', [d.id]);
}

/* ----------------------------------------------------------------------------
 * Routes publiques (montées sous /public)
 * -------------------------------------------------------------------------- */
const publicRouter = Router();

const donationSchema = z.object({
  amount: z.coerce.number().int('Montant en francs entiers').min(MIN_XOF, `Montant minimum : ${MIN_XOF} F CFA`).max(MAX_XOF, 'Montant maximum : 2 000 000 F CFA'),
  method: z.enum(METHODS, { message: 'Choisissez Wave, MTN, Orange, Moov ou Djamo' }),
  anonymous: z.boolean().default(false),
  name: z.string().trim().max(120).optional().or(z.literal('')),
  email: z.string().trim().toLowerCase().email('E-mail invalide').max(160).optional().or(z.literal('')),
  phone: z.string().trim().max(30).optional().or(z.literal('')),
  message: z.string().trim().max(500).optional().or(z.literal('')),
});

publicRouter.post('/donations', donationLimiter, validate(donationSchema), async (req, res) => {
  if (!jeko.configured()) return res.status(503).json({ error: 'Les dons en ligne ne sont pas encore ouverts. Merci de votre générosité, revenez bientôt !' });
  if (!/^https:\/\//.test(webUrl()) && process.env.NODE_ENV !== 'test') {
    return res.status(503).json({ error: 'Dons indisponibles : l’adresse publique du site (PUBLIC_WEB_URL) doit être en HTTPS.' });
  }
  const b = req.body;
  if (!b.anonymous && (!b.name || b.name.length < 2)) throw badRequest('Indiquez votre nom, ou cochez « Don anonyme ».');

  // Référence unique transmise à Jèko (5 à 100 caractères) : sert aussi à retrouver le don au retour
  const reference = `DON-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  const ins = await query(
    'INSERT INTO donations (reference, amount_xof, payment_method, donor_name, donor_email, donor_phone, message) VALUES (?,?,?,?,?,?,?)',
    [reference, b.amount, b.method, b.anonymous ? null : b.name, b.email || null, b.phone || null, b.message || null]
  );
  const back = `${webUrl() || 'https://localhost'}/don/merci?ref=${reference}`;
  try {
    const pr = await jeko.createPaymentRequest({ amountXof: b.amount, reference, paymentMethod: b.method, successUrl: back, errorUrl: `${back}&echec=1` });
    await query('UPDATE donations SET jeko_request_id = ? WHERE id = ?', [pr.id, ins.insertId]);
    await audit(req, 'donation.create', 'donation', ins.insertId, { amount_xof: b.amount, method: b.method });
    res.status(201).json({ reference, redirect_url: pr.redirectUrl });
  } catch (e) {
    await query("UPDATE donations SET status = 'error', error_reason = ? WHERE id = ?", [String(e.code || 'INIT_FAILED').slice(0, 40), ins.insertId]);
    res.status(e.status && e.status < 500 ? 400 : 502).json({ error: e.message });
  }
});

// État d'un don (page de retour) : uniquement le statut et le montant, aucune donnée personnelle
publicRouter.get('/donations/:reference', async (req, res) => {
  if (!/^DON-\d{8}-[A-F0-9]{10}$/.test(req.params.reference)) throw notFound('Don introuvable');
  let d = await one('SELECT * FROM donations WHERE reference = ?', [req.params.reference]);
  if (!d) throw notFound('Don introuvable');
  d = await refreshFromJeko(d);
  res.json({ reference: d.reference, status: d.status, amount_xof: d.amount_xof, method: d.payment_method, error_reason: d.error_reason });
});

/* ----------------------------------------------------------------------------
 * Webhook Jèko (monté AVANT l'analyse JSON : la signature porte sur le corps brut)
 * -------------------------------------------------------------------------- */
async function webhook(req, res) {
  if (!jeko.verifyWebhook(req.body, req.get('Jeko-Signature'))) return res.status(401).json({ error: 'Signature invalide' });
  // Réponse rapide (Jèko attend un 2xx en moins de 30 s), traitement idempotent
  if (req.get('Jeko-Event') !== 'TRANSACTION_COMPLETED') return res.json({ ok: true, ignored: true });
  let tx;
  try { tx = JSON.parse(req.body.toString('utf8')); } catch { return res.status(400).json({ error: 'JSON invalide' }); }
  if (tx.status !== 'success' || tx.transactionType !== 'payment') return res.json({ ok: true, ignored: true });
  const ref = tx.transactionDetails?.reference;
  const d = ref && (await one('SELECT * FROM donations WHERE reference = ?', [ref]));
  if (!d) return res.json({ ok: true, ignored: true }); // paiement d'une autre application de la boutique
  // Contrôle de cohérence : même demande de paiement et même montant que le don enregistré
  if ((d.jeko_request_id && tx.transactionDetails?.id && tx.transactionDetails.id !== d.jeko_request_id)
    || (tx.amount?.amount != null && Math.round(tx.amount.amount / 100) !== d.amount_xof)) {
    await query("INSERT INTO audit_logs (action, target_type, target_id, meta) VALUES ('donation.mismatch', 'donation', ?, ?)", [String(d.id), JSON.stringify({ tx: tx.id })]);
    return res.status(409).json({ error: 'Transaction incohérente avec le don' });
  }
  await markSuccess(d, tx);
  res.json({ ok: true });
}

/* ----------------------------------------------------------------------------
 * Espace du super administrateur (monté sous /donations, session obligatoire)
 * -------------------------------------------------------------------------- */
const adminRouter = Router();
adminRouter.use(requireSuperAdmin);

adminRouter.get('/', async (req, res) => {
  const params = [];
  let where = '';
  if (['pending', 'success', 'error'].includes(req.query.status)) { where = 'WHERE status = ?'; params.push(req.query.status); }
  const data = await query(`SELECT * FROM donations ${where} ORDER BY created_at DESC LIMIT 500`, params);
  const [stats] = await query(
    `SELECT COALESCE(SUM(IF(status='success', amount_xof, 0)), 0) AS total_xof, SUM(status='success') AS donors,
            COALESCE(SUM(IF(status='success', fees_xof, 0)), 0) AS fees_xof, SUM(status='pending') AS pending,
            ROUND(AVG(IF(status='success', amount_xof, NULL))) AS average_xof FROM donations`
  );
  const byMethod = await query(`SELECT payment_method, COUNT(*) AS n, SUM(amount_xof) AS total_xof FROM donations WHERE status='success' GROUP BY payment_method ORDER BY total_xof DESC`);
  res.json({ data, stats, byMethod, configured: jeko.configured() });
});

// Revérifier auprès de Jèko un don resté « en attente »
adminRouter.post('/:id/refresh', async (req, res) => {
  const d = await one('SELECT * FROM donations WHERE id = ?', [req.params.id]);
  if (!d) throw notFound('Don introuvable');
  res.json(await refreshFromJeko(d));
});

module.exports = { publicRouter, adminRouter, webhook };
