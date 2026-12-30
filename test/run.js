/**
 * Lanceur des tests : prépare une base ISOLÉE (db_concours_test), jamais la base de démonstration,
 * puis exécute les tests avec le moteur intégré de Node (node --test).
 *
 * Usage : npm test
 */
const { execFileSync, spawnSync } = require('child_process');
const path = require('path');

// Administrateur propre à la base de test (créé par le seed via ensureSuperAdmin) :
// les tests ne dépendent ni d'un compte de démonstration ni du vrai super administrateur du .env
const env = {
  ...process.env, DB_NAME: 'db_concours_test', NODE_ENV: 'test',
  SUPERADMIN_EMAIL: 'admin.test@concours.ci', SUPERADMIN_PASSWORD: 'Admin@2027-Test!',
};
const root = path.join(__dirname, '..');

// Sécurité : on vérifie que la base visée par le schéma est bien la base de test
const schema = require('fs').readFileSync(path.join(root, 'database', 'schema.sql'), 'utf8').split('db_concours').join(env.DB_NAME);
if (!schema.includes('DROP DATABASE IF EXISTS db_concours_test;')) {
  console.error('Arrêt : la base de test ne peut pas être isolée.');
  process.exit(1);
}

console.log('⏳ Préparation de la base de test db_concours_test…');
execFileSync(process.execPath, ['database/init.js'], { cwd: root, env, stdio: 'inherit' });
execFileSync(process.execPath, ['database/seed.js'], { cwd: root, env, stdio: ['ignore', 'ignore', 'inherit'] });

const r = spawnSync(process.execPath, ['--test', '--test-concurrency=1', 'test/**/*.test.js'] /* motif explicite : run.js n'est pas un test */, { cwd: root, env, stdio: 'inherit' });
process.exit(r.status ?? 1);
