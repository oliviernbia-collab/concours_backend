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
  // Photo de profil : chemin relatif à l'API (/api/v1/avatars/<nom aléatoire>), null = initiales
  user.avatar_url = user.avatar_file ? `/avatars/${user.avatar_file}` : null;
  delete user.avatar_file;
  const roles = await query(
    'SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?',
    [id]
  );
  user.roles = roles.map((r) => r.code);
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

const hasRole = (user, ...roles) => !!user && (user.roles.includes('admin') || user.roles.some((r) => roles.includes(r)));

module.exports = { signToken, loadUser, authenticate, requireRole, hasRole };
