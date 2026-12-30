/**
 * Création (ou mise à jour) du compte super administrateur à partir des variables du fichier .env :
 * SUPERADMIN_EMAIL, SUPERADMIN_PASSWORD, SUPERADMIN_FIRST_NAME, SUPERADMIN_LAST_NAME.
 * Les identifiants ne sont jamais écrits dans le code source.
 *
 * Usage : npm run superadmin   (appelé aussi automatiquement à la fin de « npm run db:seed »)
 */
require('dotenv').config({ quiet: true });
const bcrypt = require('bcryptjs');

async function ensureSuperAdmin(pool) {
  const email = (process.env.SUPERADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.SUPERADMIN_PASSWORD || '';
  if (!email || !password) return null; // rien de configuré : on ne crée rien
  const first = process.env.SUPERADMIN_FIRST_NAME || 'Super';
  const last = process.env.SUPERADMIN_LAST_NAME || 'Administrateur';
  // Robustesse : 12 caractères, majuscule, minuscule, chiffre et symbole (refus en production, avertissement sinon)
  const weak = [password.length >= 12, /[A-Z]/.test(password), /[a-z]/.test(password), /\d/.test(password), /[^A-Za-z0-9]/.test(password)].filter((ok) => !ok).length;
  if (weak) {
    const msg = 'Mot de passe du super administrateur trop faible (attendu : 12 caractères avec majuscule, minuscule, chiffre et symbole).';
    if (process.env.NODE_ENV === 'production') throw new Error(msg);
    console.warn(`⚠️  ${msg} Accepté en développement uniquement.`);
  }
  const hash = bcrypt.hashSync(password, 12);

  // Création ou mise à jour (mot de passe réinitialisé, compte réactivé et déverrouillé)
  const [[existing]] = await pool.query('SELECT id FROM users WHERE email = ?', [email]);
  let id = existing?.id;
  if (id) {
    await pool.query(
      `UPDATE users SET password_hash = ?, first_name = ?, last_name = ?, status = 'active',
              failed_logins = 0, locked_until = NULL, token_version = token_version + 1 WHERE id = ?`,
      [hash, first, last, id]
    );
  } else {
    const [r] = await pool.query(
      "INSERT INTO users (email, password_hash, first_name, last_name, status) VALUES (?,?,?,?, 'active')",
      [email, hash, first, last]
    );
    id = r.insertId;
  }
  // Rôle « admin » = tous les droits sur la plateforme
  await pool.query("INSERT IGNORE INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code = 'admin'", [id]);
  await pool.query("INSERT INTO audit_logs (user_id, action, target_type, target_id) VALUES (?, 'user.superadmin', 'user', ?)", [id, String(id)]);
  return { id, email };
}

module.exports = { ensureSuperAdmin };

// Exécution directe : node database/superadmin.js
if (require.main === module) {
  const { pool } = require('../src/config/db');
  ensureSuperAdmin(pool)
    .then((r) => console.log(r ? `✅ Super administrateur prêt : ${r.email}` : 'ℹ️  SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD non renseignés dans .env'))
    .catch((e) => { console.error('❌', e.message); process.exitCode = 1; })
    .finally(() => pool.end());
}
