/**
 * Restauration d'une sauvegarde (§10 : procédure de restauration testée, RTO 8 h).
 * ATTENTION : remplace entièrement la base par le contenu du fichier.
 *
 * Usage : npm run restore -- storage/backups/db_concours-20261230-0200.sql --yes
 *         (sans --yes, le script affiche ce qu'il ferait et s'arrête)
 */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { decrypt } = require('./backupCrypto');

const fileArg = process.argv.slice(2).find((a) => !a.startsWith('--'));
const confirmed = process.argv.includes('--yes');
const XAMPP_MYSQL = 'C:/xampp/mysql/bin/mysql.exe';
const BIN = process.env.MYSQL_PATH || (fs.existsSync(XAMPP_MYSQL) ? XAMPP_MYSQL : 'mysql');

if (!fileArg) {
  const dir = path.join(__dirname, '..', 'storage', 'backups');
  const list = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => /\.sql(\.enc)?$/.test(n)).sort().reverse() : [];
  console.log('Usage : npm run restore -- <fichier.sql> --yes');
  console.log(list.length ? `Sauvegardes disponibles :\n${list.map((n) => `  storage/backups/${n}`).join('\n')}` : 'Aucune sauvegarde dans storage/backups/.');
  process.exit(0);
}
const file = path.resolve(fileArg);
if (!fs.existsSync(file)) { console.error(`❌ Fichier introuvable : ${file}`); process.exit(1); }
if (!confirmed) {
  console.log(`⚠️  Ceci va REMPLACER la base par ${path.basename(file)}.\n   Relancez avec --yes pour confirmer.`);
  process.exit(0);
}

const args = [`--host=${process.env.DB_HOST || '127.0.0.1'}`, `--port=${process.env.DB_PORT || 3306}`, `--user=${process.env.DB_USER || 'root'}`, ...(process.env.DB_SSL === 'true' ? ['--ssl-mode=VERIFY_IDENTITY', ...(process.env.DB_SSL_CA ? [`--ssl-ca=${process.env.DB_SSL_CA}`] : [])] : []), '--default-character-set=utf8mb4'];
const child = spawn(BIN, args, { env: { ...process.env, MYSQL_PWD: process.env.DB_PASSWORD || '' } });
let errText = '';
child.stderr.on('data', (d) => { errText += d; });
// Sauvegarde chiffrée : déchiffrée en mémoire (l'étiquette GCM rejette un fichier altéré)
if (file.endsWith('.enc')) {
  if (!process.env.BACKUP_ENCRYPTION_KEY) { console.error('❌ BACKUP_ENCRYPTION_KEY requise pour restaurer une sauvegarde chiffrée.'); process.exit(1); }
  let plain;
  try { plain = decrypt(fs.readFileSync(file), process.env.BACKUP_ENCRYPTION_KEY); } catch (e) { console.error(`❌ ${e.message}`); process.exit(1); }
  child.stdin.end(plain);
} else {
  fs.createReadStream(file).pipe(child.stdin);
}
child.on('error', (e) => { console.error(`❌ Client mysql introuvable (${BIN}) : ${e.message}. Renseignez MYSQL_PATH dans .env.`); process.exitCode = 1; });
child.on('close', (code) => {
  if (code === 0) console.log(`✅ Base restaurée depuis ${path.basename(file)}.`);
  else { console.error(`❌ Échec de la restauration (code ${code}) ${errText.trim()}`); process.exitCode = 1; }
});
