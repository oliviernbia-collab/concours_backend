/**
 * Migrations versionnées : fait évoluer une base EXISTANTE sans perdre ses données.
 *
 * - Chaque évolution est un fichier database/migrations/NNN_description.sql, appliqué une seule fois,
 *   dans l'ordre des numéros, puis enregistré dans la table schema_migrations.
 * - schema.sql reste la « base de départ » (version 000) ; init.js applique ensuite toutes les migrations.
 * - En production, une sauvegarde est faite automatiquement avant d'appliquer quoi que ce soit.
 *
 * Usage : npm run migrate            (applique les migrations en attente)
 *         npm run migrate -- --status (liste l'état sans rien modifier)
 *
 * Règle pour l'équipe : ne JAMAIS modifier une migration déjà appliquée ; en créer une nouvelle.
 */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const mysql = require('mysql2/promise');

const DIR = path.join(__dirname, 'migrations');

async function migrate({ statusOnly = false, quiet = false } = {}) {
  const log = (...a) => !quiet && console.log(...a);
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    ssl: require('../src/config/dbSsl').dbSsl(), // TLS si DB_SSL=true
    database: process.env.DB_NAME || 'db_concours',
    multipleStatements: true,
  });
  try {
    await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(20) PRIMARY KEY, name VARCHAR(160) NOT NULL, applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB`);
    const [rows] = await conn.query('SELECT version FROM schema_migrations');
    const done = new Set(rows.map((r) => r.version));
    const files = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort() : [];
    const pending = files.filter((f) => !done.has(f.slice(0, 3)));

    if (statusOnly) {
      for (const f of files) log(`${done.has(f.slice(0, 3)) ? '✔ appliquée ' : '… en attente'}  ${f}`);
      if (!files.length) log('Aucune migration.');
      return pending.length;
    }
    if (!pending.length) { log('✅ Base à jour : aucune migration en attente.'); return 0; }

    // Sécurité : sauvegarde automatique avant migration en production
    if (process.env.NODE_ENV === 'production') {
      log('⏳ Sauvegarde préalable…');
      execFileSync(process.execPath, [path.join(__dirname, 'backup.js')], { stdio: 'inherit', env: process.env });
    }
    for (const f of pending) {
      const sql = fs.readFileSync(path.join(DIR, f), 'utf8');
      log(`⏳ ${f}`);
      await conn.query(sql); // MySQL valide immédiatement les changements de structure (DDL)
      await conn.query('INSERT INTO schema_migrations (version, name) VALUES (?, ?)', [f.slice(0, 3), f]);
      log(`✅ ${f} appliquée`);
    }
    return pending.length;
  } finally {
    await conn.end();
  }
}

module.exports = { migrate };

if (require.main === module) {
  migrate({ statusOnly: process.argv.includes('--status') }).catch((e) => {
    console.error(`❌ Migration interrompue : ${e.message}`);
    console.error('   Corrigez le fichier en cause puis relancez : les migrations déjà réussies ne seront pas rejouées.');
    process.exitCode = 1;
  });
}
