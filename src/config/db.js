/**
 * Connexion MySQL (pool de connexions) et petites fonctions utilitaires :
 * query() → toutes les lignes, one() → première ligne, transaction() → exécution atomique.
 */
const mysql = require('mysql2/promise');
const { db } = require('./env');

// Pool partagé : 20 connexions maximum, dates en UTC, décimaux convertis en nombres JS.
const pool = mysql.createPool({
  ...db,
  waitForConnections: true,
  connectionLimit: 20,
  dateStrings: false,
  timezone: 'Z',
  decimalNumbers: true,
  charset: 'utf8mb4',
});

// Toutes les dates sont manipulées en UTC (Africa/Abidjan = GMT) : NOW() et les Date JS concordent.
pool.pool.on('connection', (conn) => conn.query("SET time_zone = '+00:00'"));

/** Requête simple : renvoie les lignes. */
async function query(sql, params = []) {
  const [rows] = await pool.query(sql, params);
  return rows;
}

/** Renvoie la première ligne ou null. */
async function one(sql, params = []) {
  const rows = await query(sql, params);
  return rows[0] || null;
}

/** Exécute fn(conn) dans une transaction SQL. */
async function transaction(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const out = await fn(conn);
    await conn.commit();
    return out;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

module.exports = { pool, query, one, transaction };
