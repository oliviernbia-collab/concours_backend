/**
 * Sauvegarde de la base (§8, §10 : sauvegardes automatisées, RPO 24 h).
 * Crée storage/backups/<base>-AAAAMMJJ-HHMM.sql avec mysqldump (transaction cohérente, routines incluses)
 * et conserve les BACKUP_KEEP dernières sauvegardes (14 par défaut).
 *
 * Usage : npm run backup
 * Planification quotidienne conseillée (Planificateur de tâches Windows ou cron) — voir docs/deploiement.md.
 * Chemin de mysqldump : variable MYSQLDUMP_PATH, sinon celui de XAMPP, sinon « mysqldump » du PATH.
 */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { encrypt } = require('./backupCrypto');

const DB = process.env.DB_NAME || 'db_concours';
const DIR = path.join(__dirname, '..', 'storage', 'backups');
const KEEP = Number(process.env.BACKUP_KEEP || 14);
const XAMPP_DUMP = 'C:/xampp/mysql/bin/mysqldump.exe';
const BIN = process.env.MYSQLDUMP_PATH || (fs.existsSync(XAMPP_DUMP) ? XAMPP_DUMP : 'mysqldump');

if (!/^[A-Za-z0-9_]+$/.test(DB)) throw new Error('DB_NAME invalide');
if (process.env.NODE_ENV === 'production' && !process.env.BACKUP_ENCRYPTION_KEY) throw new Error('BACKUP_ENCRYPTION_KEY obligatoire en production (sauvegardes chiffrées, §8)');
fs.mkdirSync(DIR, { recursive: true });

const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
const file = path.join(DIR, `${DB}-${stamp}.sql`);
const args = [
  `--host=${process.env.DB_HOST || '127.0.0.1'}`, `--port=${process.env.DB_PORT || 3306}`, `--user=${process.env.DB_USER || 'root'}`, ...(process.env.DB_SSL === 'true' ? ['--ssl-mode=VERIFY_IDENTITY', ...(process.env.DB_SSL_CA ? [`--ssl-ca=${process.env.DB_SSL_CA}`] : [])] : []),
  '--single-transaction', '--routines', '--triggers', '--default-character-set=utf8mb4', '--databases', DB,
];
// Le mot de passe passe par l'environnement (MYSQL_PWD) pour ne pas apparaître dans la liste des processus
const env = { ...process.env, MYSQL_PWD: process.env.DB_PASSWORD || '' };

const out = fs.createWriteStream(file);
const child = spawn(BIN, args, { env });
let errText = '';
child.stdout.pipe(out);
child.stderr.on('data', (d) => { errText += d; });
child.on('error', (e) => { console.error(`❌ mysqldump introuvable (${BIN}) : ${e.message}. Renseignez MYSQLDUMP_PATH dans .env.`); process.exitCode = 1; });
child.on('close', (code) => {
  out.end(() => {
    if (code !== 0) {
      fs.rmSync(file, { force: true }); // fichier incomplet : supprimé
      console.error(`❌ Échec de la sauvegarde (code ${code}) ${errText.trim()}`);
      process.exitCode = 1;
      return;
    }
    // Chiffrement si une phrase secrète est configurée : le fichier en clair est supprimé aussitôt
    let final = file;
    if (process.env.BACKUP_ENCRYPTION_KEY) {
      final = `${file}.enc`;
      fs.writeFileSync(final, encrypt(fs.readFileSync(file), process.env.BACKUP_ENCRYPTION_KEY));
      fs.rmSync(file, { force: true });
    } else {
      console.warn('⚠️  Sauvegarde NON chiffrée : définissez BACKUP_ENCRYPTION_KEY dans .env (obligatoire en production).');
    }
    const size = fs.statSync(final).size;
    console.log(`✅ Sauvegarde créée : ${path.relative(process.cwd(), final)} (${(size / 1024).toFixed(0)} Ko)${final.endsWith('.enc') ? ' — chiffrée AES-256-GCM' : ''}`);
    // Rotation : on ne garde que les KEEP dernières sauvegardes de cette base, dans ce dossier uniquement
    const mine = fs.readdirSync(DIR).filter((n) => n.startsWith(`${DB}-`) && /\.sql(\.enc)?$/.test(n)).sort();
    for (const old of mine.slice(0, Math.max(0, mine.length - KEEP))) {
      fs.rmSync(path.join(DIR, old), { force: true });
      console.log(`   ancienne sauvegarde retirée : ${old}`);
    }
  });
});
