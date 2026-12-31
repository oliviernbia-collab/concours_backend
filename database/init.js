/** Crée (ou recrée) la base db_concours à partir de schema.sql. */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    ssl: require('../src/config/dbSsl').dbSsl(), // TLS si DB_SSL=true
    multipleStatements: true,
  });
  // Le nom de la base vient de DB_NAME (db_concours par défaut, db_concours_test pour les tests)
  const dbName = process.env.DB_NAME || 'db_concours';
  if (!/^[A-Za-z0-9_]+$/.test(dbName)) throw new Error('DB_NAME invalide');
  // Garde-fou : ce script SUPPRIME puis recrée la base ; interdit en production
  if (process.env.NODE_ENV === 'production') throw new Error('init.js supprime la base : interdit quand NODE_ENV=production');
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8').split('db_concours').join(dbName);
  await conn.query(sql);
  await conn.end();
  // Puis les migrations versionnées : une base neuve est directement à jour
  await require('./migrate').migrate();
  console.log(`✅ Base ${process.env.DB_NAME || 'db_concours'} créée.`);
})().catch((e) => {
  console.error('❌', e.message);
  process.exit(1);
});
