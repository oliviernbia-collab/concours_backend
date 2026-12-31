/**
 * Routes d'authentification (/api/v1/auth) : connexion, profil, déconnexion de toutes les sessions,
 * changement de mot de passe et inscription publique d'un établissement.
 */
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { query, one, transaction } = require('../config/db');
const jwt = require('jsonwebtoken');
const { signToken, loadUser, authenticate } = require('../middleware/auth');
const { jwtSecret } = require('../config/env');
const totp = require('../utils/totp');
const { checkAdminRegion } = require('../utils/geo');
const { validate } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { notifyRoles } = require('../utils/notify');
const { unauthorized, badRequest, conflict, forbidden } = require('../utils/errors');

const MAX_FAILED = 5;
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', 12);
const LOCK_MINUTES = 15;

// Limitation des tentatives de connexion : 30 essais / 15 min par adresse IP.
// Limitation : par identifiant + IP, avec un plafond large par IP (voir middleware/rateLimits.js)
const { loginLimiter: perIdentifier, loginIpCeiling } = require('../middleware/rateLimits');
const loginLimiter = [loginIpCeiling, perIdentifier];

const loginSchema = z.object({
  identifier: z.string().trim().min(3, 'Identifiant requis').max(160),
  password: z.string().min(1, 'Mot de passe requis').max(200),
});

/** Connexion par e-mail, téléphone ou numéro de candidat. */
// POST /auth/login — accepte e-mail, téléphone ou numéro de candidat ; verrouille le compte après 5 échecs.
router.post('/login', loginLimiter, validate(loginSchema), async (req, res) => {
  const { identifier, password } = req.body;
  let user = await one('SELECT * FROM users WHERE email = ? OR phone = ? LIMIT 1', [identifier.toLowerCase(), identifier]);
  if (!user) {
    user = await one(
      'SELECT u.* FROM students s JOIN users u ON u.id = s.user_id WHERE s.candidate_number = ? LIMIT 1',
      [identifier.toUpperCase()]
    );
  }
  if (!user) {
    await bcrypt.compare(password, DUMMY_HASH); // temps de réponse constant
    await audit(req, 'auth.login', 'user', null, { identifier }, 'failure');
    throw unauthorized('Identifiant ou mot de passe incorrect');
  }
  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    throw unauthorized('Compte temporairement verrouillé après plusieurs échecs. Réessayez plus tard.');
  }
  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) {
    const failed = user.failed_logins + 1;
    const lock = failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60000) : null;
    await query('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?', [lock ? 0 : failed, lock, user.id]);
    await audit({ ...req, user: { id: user.id } }, 'auth.login', 'user', user.id, { lock: !!lock }, 'failure');
    throw unauthorized('Identifiant ou mot de passe incorrect');
  }
  if (user.status !== 'active') throw unauthorized("Ce compte n'est pas actif. Contactez l'organisation.");
  // Double authentification activée : on délivre un jeton intermédiaire (5 min) qui attend le code à 6 chiffres
  if (user.totp_enabled) {
    const mfaToken = jwt.sign({ sub: user.id, purpose: 'mfa', tv: user.token_version }, jwtSecret, { expiresIn: '5m' });
    await audit({ ...req, user: { id: user.id } }, 'auth.mfa_challenge', 'user', user.id);
    return res.json({ mfa_required: true, mfa_token: mfaToken });
  }
  await query('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login = NOW() WHERE id = ?', [user.id]);
  const full = await loadUser(user.id);
  await audit({ ...req, user: full }, 'auth.login', 'user', user.id);
  res.json({ token: signToken(user), user: full });
});

// GET /auth/me — profil de l'utilisateur connecté (rôles, établissement, fiche candidat).
// POST /auth/mfa — 2e étape de connexion : code de l'application d'authentification
router.post('/mfa', loginLimiter, validate(z.object({ mfa_token: z.string().min(10), code: z.string().trim().regex(/^\d{6}$/, 'Code à 6 chiffres') })), async (req, res) => {
  let payload;
  try { payload = jwt.verify(req.body.mfa_token, jwtSecret); } catch { throw unauthorized('Étape de vérification expirée : reconnectez-vous'); }
  if (payload.purpose !== 'mfa') throw unauthorized('Jeton invalide');
  const user = await one('SELECT * FROM users WHERE id = ?', [payload.sub]);
  if (!user || user.status !== 'active' || user.token_version !== payload.tv) throw unauthorized('Session invalide');
  if (!totp.verify(user.totp_secret, req.body.code)) {
    await audit({ ...req, user: { id: user.id } }, 'auth.mfa', 'user', user.id, null, 'failure');
    throw unauthorized('Code incorrect ou expiré');
  }
  await query('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login = NOW() WHERE id = ?', [user.id]);
  const full = await loadUser(user.id);
  await audit({ ...req, user: full }, 'auth.login', 'user', user.id, { mfa: true });
  res.json({ token: signToken(user), user: full });
});

router.get('/me', authenticate, (req, res) => res.json({ user: req.user }));

// POST /auth/2fa/setup — génère un nouveau secret (non actif tant qu'un code n'a pas été confirmé)
router.post('/2fa/setup', authenticate, async (req, res) => {
  const secret = totp.generateSecret();
  await query('UPDATE users SET totp_secret = ?, totp_enabled = 0 WHERE id = ?', [secret, req.user.id]);
  await audit(req, 'auth.2fa_setup', 'user', req.user.id);
  res.json({ secret, otpauth_url: totp.otpauthUrl(secret, req.user.email || `utilisateur-${req.user.id}`) });
});

// POST /auth/2fa/enable — confirme avec un premier code : la double authentification devient obligatoire
router.post('/2fa/enable', authenticate, validate(z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Code à 6 chiffres') })), async (req, res) => {
  const u = await one('SELECT totp_secret FROM users WHERE id = ?', [req.user.id]);
  if (!u?.totp_secret) throw badRequest('Lancez d’abord la configuration');
  if (!totp.verify(u.totp_secret, req.body.code)) throw badRequest('Code incorrect : vérifiez l’heure de votre téléphone et réessayez');
  await query('UPDATE users SET totp_enabled = 1 WHERE id = ?', [req.user.id]);
  await audit(req, 'auth.2fa_enable', 'user', req.user.id);
  res.json({ ok: true });
});

// POST /auth/2fa/disable — désactivation (mot de passe + code exigés)
router.post('/2fa/disable', authenticate, validate(z.object({ password: z.string().min(1), code: z.string().trim().regex(/^\d{6}$/, 'Code à 6 chiffres') })), async (req, res) => {
  const u = await one('SELECT password_hash, totp_secret, totp_enabled FROM users WHERE id = ?', [req.user.id]);
  if (!u.totp_enabled) throw badRequest('La double authentification n’est pas activée');
  // Rôles sensibles : la 2FA est obligatoire, elle ne peut pas être désactivée (changement de téléphone : réinitialisation par l'administration)
  if (req.user.mfa_required) throw forbidden('Double authentification obligatoire pour votre rôle : elle ne peut pas être désactivée. En cas de changement de téléphone, demandez une réinitialisation à l’administration.');
  if (!(await bcrypt.compare(req.body.password, u.password_hash))) throw badRequest('Mot de passe incorrect');
  if (!totp.verify(u.totp_secret, req.body.code)) throw badRequest('Code incorrect');
  await query('UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?', [req.user.id]);
  await audit(req, 'auth.2fa_disable', 'user', req.user.id);
  res.json({ ok: true });
});

/** Déconnexion de toutes les sessions (révocation par version de jeton). */
router.post('/logout-all', authenticate, async (req, res) => {
  await query('UPDATE users SET token_version = token_version + 1 WHERE id = ?', [req.user.id]);
  await audit(req, 'auth.logout_all', 'user', req.user.id);
  res.json({ ok: true });
});

// Règles du nouveau mot de passe : 8 caractères, une majuscule, un chiffre.
const pwdSchema = z.object({
  current_password: z.string().min(1),
  new_password: z
    .string()
    .min(8, 'Au moins 8 caractères')
    .regex(/[A-Z]/, 'Au moins une majuscule')
    .regex(/[0-9]/, 'Au moins un chiffre'),
});

// POST /auth/change-password — change le mot de passe et révoque les autres sessions.
router.post('/change-password', authenticate, validate(pwdSchema), async (req, res) => {
  const u = await one('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
  if (!(await bcrypt.compare(req.body.current_password, u.password_hash))) throw badRequest('Mot de passe actuel incorrect');
  const hash = await bcrypt.hash(req.body.new_password, 12);
  await query('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?', [hash, req.user.id]);
  await audit(req, 'auth.change_password', 'user', req.user.id);
  const user = await one('SELECT id, token_version FROM users WHERE id = ?', [req.user.id]);
  res.json({ ok: true, token: signToken(user) });
});

/* ----------------------------------------------------------------------------
 * Photo de profil (tous les utilisateurs connectés)
 * PUT    /auth/avatar  { image: "data:image/jpeg;base64,…" } : ajoute ou remplace la photo
 * DELETE /auth/avatar                                          : retire la photo (retour aux initiales)
 * -------------------------------------------------------------------------- */
const { saveAvatar, removeAvatar, urlOf } = require('../utils/avatar');

router.put('/avatar', authenticate, validate(z.object({ image: z.string().min(20).max(180000) })), async (req, res) => {
  const name = await saveAvatar(req.body.image); // contrôle du type réel et de la taille, puis Cloudinary ou disque
  const old = await one('SELECT avatar_file FROM users WHERE id = ?', [req.user.id]);
  await query('UPDATE users SET avatar_file = ? WHERE id = ?', [name, req.user.id]);
  await removeAvatar(old?.avatar_file);
  await audit(req, 'user.avatar_update', 'user', req.user.id);
  res.json({ ok: true, avatar_url: urlOf(name, '/avatars') });
});

router.delete('/avatar', authenticate, async (req, res) => {
  const old = await one('SELECT avatar_file FROM users WHERE id = ?', [req.user.id]);
  await query('UPDATE users SET avatar_file = NULL WHERE id = ?', [req.user.id]);
  await removeAvatar(old?.avatar_file);
  await audit(req, 'user.avatar_delete', 'user', req.user.id);
  res.json({ ok: true, avatar_url: null });
});

/** Inscription publique d'un établissement : dossier en attente de validation administrative. */
const schoolSignup = z.object({
  school_name: z.string().trim().min(3).max(160),
  school_type: z.enum(['public', 'prive', 'confessionnel']),
  region_id: z.coerce.number().int().positive(), // district
  admin_region_id: z.preprocess((v) => (v === '' || v === undefined ? null : v), z.coerce.number().int().positive().nullable()).optional(), // région (hors districts autonomes)
  district: z.string().trim().max(80).optional(), // commune / localité
  city: z.string().trim().min(2).max(80),
  school_phone: z.string().trim().max(30).optional(),
  principal_name: z.string().trim().min(3).max(120),
  first_name: z.string().trim().min(2).max(80),
  last_name: z.string().trim().min(2).max(80),
  email: z.string().trim().toLowerCase().email('E-mail invalide'),
  phone: z.string().trim().min(8).max(30),
  password: z.string().min(8).regex(/[A-Z]/, 'Au moins une majuscule').regex(/[0-9]/, 'Au moins un chiffre'),
  function_title: z.string().trim().max(80).default('Responsable du concours'),
});

router.post('/register-school', loginLimiter, validate(schoolSignup), async (req, res) => {
  const adminRegionId = await checkAdminRegion(req.body.region_id, req.body.admin_region_id); // région cohérente avec le district
  const b = req.body;
  if (await one('SELECT id FROM users WHERE email = ? OR phone = ?', [b.email, b.phone])) {
    throw conflict('Un compte existe déjà avec cet e-mail ou ce téléphone.');
  }
  const out = await transaction(async (conn) => {
    const [[region]] = await conn.query('SELECT id, name FROM regions WHERE id = ?', [b.region_id]);
    if (!region) throw badRequest('Région inconnue');
    const [[{ n }]] = await conn.query('SELECT COUNT(*) AS n FROM schools');
    const code = `CI-${region.name.slice(0, 3).toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '')}-${String(n + 1).padStart(4, '0')}`;
    const [s] = await conn.query(
      `INSERT INTO schools (name, code, type, region_id, admin_region_id, district, city, email, phone, principal_name, status)
       VALUES (?,?,?,?,?,?,?,?,?,?, 'pending')`,
      [b.school_name, code, b.school_type, b.region_id, adminRegionId, b.district || null, b.city, b.email, b.school_phone || b.phone, b.principal_name]
    );
    const hash = await bcrypt.hash(b.password, 12);
    const [u] = await conn.query(
      'INSERT INTO users (email, phone, password_hash, first_name, last_name, status) VALUES (?,?,?,?,?,"active")',
      [b.email, b.phone, hash, b.first_name, b.last_name]
    );
    await conn.query(`INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code = 'etablissement'`, [u.insertId]);
    await conn.query('INSERT INTO school_users (user_id, school_id, function_title, valid_from) VALUES (?,?,?,CURDATE())', [
      u.insertId, s.insertId, b.function_title,
    ]);
    return { school_id: s.insertId, user_id: u.insertId, code };
  });
  await audit({ ...req, user: { id: out.user_id } }, 'school.register', 'school', out.school_id);
  await notifyRoles(['admin', 'organisation'], 'Nouvel établissement inscrit', `${b.school_name} (${out.code}) attend une validation.`, 'school');
  res.status(201).json({ message: 'Dossier créé. Il sera examiné par le comité d’organisation.', ...out });
});

module.exports = router;
