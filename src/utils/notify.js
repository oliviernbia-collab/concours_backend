/**
 * Envoi de notifications dans l'application (in-app) à un ou plusieurs utilisateurs, ou à des rôles entiers.
 */
const { query } = require('../config/db');

/** Crée des notifications in-app (l'e-mail / SMS pourra être branché via une file asynchrone). */
async function notify(userIds, title, body, type = 'info', conn = null) {
  const ids = [...new Set([].concat(userIds).filter(Boolean))];
  if (!ids.length) return;
  const values = ids.map((id) => [id, 'in_app', type, title, body, 'sent']);
  const sql = 'INSERT INTO notifications (user_id, channel, type, title, body, status) VALUES ?';
  if (conn) await conn.query(sql, [values]);
  else await query(sql, [values]);
}

/** Notifie tous les utilisateurs ayant l'un des rôles donnés. */
async function notifyRoles(roles, title, body, type = 'info') {
  const rows = await query(
    `SELECT DISTINCT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE r.code IN (?)`,
    [roles]
  );
  await notify(rows.map((r) => r.user_id), title, body, type);
}

module.exports = { notify, notifyRoles };
