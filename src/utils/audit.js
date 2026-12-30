/**
 * Journal d'audit : trace des opérations sensibles (qui, quoi, quand, résultat).
 */
const { query } = require('../config/db');

/**
 * Journalise une opération sensible (acteur, action, cible, résultat, métadonnées minimales).
 * N'interrompt jamais la requête si l'écriture échoue.
 */
async function audit(req, action, targetType = null, targetId = null, meta = null, result = 'success', conn = null) {
  try {
    const sql = `INSERT INTO audit_logs (user_id, action, target_type, target_id, result, meta, ip_address)
                 VALUES (?,?,?,?,?,?,?)`;
    const params = [
      req?.user?.id || null, action, targetType, targetId != null ? String(targetId) : null,
      result, meta ? JSON.stringify(meta) : null, req?.ip || null,
    ];
    if (conn) await conn.query(sql, params);
    else await query(sql, params);
  } catch (e) {
    console.error('[audit] échec écriture', e.message);
  }
}

module.exports = { audit };
