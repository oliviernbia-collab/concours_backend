/**
 * Authentification et autorisations :
 * - signToken : création du jeton JWT après connexion
 * - authenticate : vérifie le jeton de chaque requête protégée
 * - requireRole / hasRole : contrôle des droits par rôle (l'admin a tous les droits)
 */
const jwt = require('jsonwebtoken');
const { jwtSecret, jwtExpiresIn } = require('../config/env');
const { one, query } = require('../config/db');
const { unauthorized, forbidden } = require('../utils/errors');
const { urlOf } = require('../utils/avatar');

/**
 * Double authentification des rôles sensibles (§8 « authentification renforcée pour les administrateurs et jurys ») :
 *  - rôles concernés : MFA_REQUIRED_ROLES (par défaut admin, organisation, pedagogie, correcteur) ;
 *  - FACULTATIVE par défaut (choix de l'organisation) : chacun peut l'activer dans « Mon profil & sécurité » ;
 *  - MFA_ENFORCE=true dans .env la rend obligatoire pour ces rôles (accès bloqué tant qu'elle n'est pas configurée).
 */
const mfaEnforced = () => process.env.MFA_ENFORCE === 'true';
const mfaRoles = () => (process.env.MFA_REQUIRED_ROLES || 'admin,organisation,pedagogie,correcteur').split(',').map((r) => r.trim()).filter(Boolean);

function signToken(user) {
  return jwt.sign({ sub: user.id, tv: user.token_version }, jwtSecret, { expiresIn: jwtExpiresIn });
}

/** Charge l'utilisateur, ses rôles, son établissement et sa fiche candidat. */
async function loadUser(id) {
  const user = await one(
    'SELECT id, email, phone, first_name, last_name, avatar_file, status, token_version, last_login, totp_enabled FROM users WHERE id = ?',
    [id]
  );
  if (!user) return null;
  // Photo de profil : adresse Cloudinary (https) ou chemin local de l'API (/avatars/<nom aléatoire>), null = initiales
  user.avatar_url = urlOf(user.avatar_file, '/avatars');
  // Super administrateur = compte dont l'e-mail est SUPERADMIN_EMAIL (.env) : seul à voir les dons
  const superEmail = (process.env.SUPERADMIN_EMAIL || '').trim().toLowerCase();
  user.is_superadmin = false; // complété après le chargement des rôles (il faut aussi le rôle admin)
  user._superEmail = !!superEmail && (user.email || '').toLowerCase() === superEmail;
  delete user.avatar_file;
  const roles = await query(
    'SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?',
    [id]
  );
  user.roles = roles.map((r) => r.code);
  user.is_superadmin = user._superEmail && user.roles.includes('admin');
  // 2FA exigée pour ce rôle ? Tant qu'elle n'est pas configurée, l'accès est limité à sa configuration
  user.mfa_required = mfaEnforced() && user.roles.some((r) => mfaRoles().includes(r));
  user.mfa_setup_required = user.mfa_required && !user.totp_enabled;
  delete user._superEmail;
  const school = await one(
    `SELECT s.id, s.name, s.code, s.status FROM school_users su JOIN schools s ON s.id = su.school_id
     WHERE su.user_id = ? AND (su.valid_to IS NULL OR su.valid_to >= CURDATE()) LIMIT 1`,
    [id]
  );
  user.school = school || null;
  const student = await one(
    `SELECT st.id, st.candidate_number, st.school_id, st.edition_id, st.level_id, st.series_id, st.status,
            l.name AS level_name, se.code AS series_code, sc.name AS school_name
       FROM students st JOIN levels l ON l.id = st.level_id
       LEFT JOIN series se ON se.id = st.series_id
       JOIN schools sc ON sc.id = st.school_id
      WHERE st.user_id = ? ORDER BY st.edition_id DESC LIMIT 1`,
    [id]
  );
  user.student = student || null;
  return user;
}

/** Vérifie le jeton Bearer. Les sessions sont révocables via token_version. */
async function authenticate(req, _res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next(unauthorized());
  let payload;
  try {
    payload = jwt.verify(token, jwtSecret);
  } catch {
    return next(unauthorized('Session expirée ou invalide'));
  }
  const user = await loadUser(payload.sub);
  if (!user || user.status !== 'active' || user.token_version !== payload.tv) {
    return next(unauthorized('Session révoquée'));
  }
  req.user = user;
  next();
}

/** Autorise si l'utilisateur possède au moins un des rôles. L'admin a tous les droits. */
const requireRole = (...roles) => (req, _res, next) => {
  if (!req.user) return next(unauthorized());
  if (req.user.roles.includes('admin') || req.user.roles.some((r) => roles.includes(r))) return next();
  next(forbidden("Vous n'avez pas les droits nécessaires pour cette action"));
};

/**
 * Bloque l'espace connecté tant que la double authentification obligatoire n'est pas configurée.
 * Les routes /auth (profil, configuration 2FA, déconnexion) restent accessibles : elles sont montées avant.
 */
function requireMfaSetup(req, res, next) {
  if (req.user?.mfa_setup_required) {
    return res.status(403).json({ error: 'Double authentification obligatoire pour votre rôle : configurez-la pour accéder à votre espace.', code: 'mfa_setup_required' });
  }
  next();
}

/** Réservé au super administrateur (e-mail SUPERADMIN_EMAIL + rôle admin) : dons, données financières. */
const requireSuperAdmin = (req, _res, next) => {
  if (!req.user) return next(unauthorized());
  if (req.user.is_superadmin) return next();
  next(forbidden('Réservé au super administrateur'));
};

const hasRole = (user, ...roles) => !!user && (user.roles.includes('admin') || user.roles.some((r) => roles.includes(r)));

module.exports = { signToken, loadUser, authenticate, requireRole, requireSuperAdmin, requireMfaSetup, hasRole };
