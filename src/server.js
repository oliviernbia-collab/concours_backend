/**
 * Point d'entrée de l'API : vérifie la connexion MySQL, démarre le serveur HTTP
 * et lance la tâche périodique qui soumet automatiquement les copies dont le temps est écoulé.
 */
const app = require('./app');
const { port } = require('./config/env');
const { pool } = require('./config/db');
const { expireOverdue } = require('./routes/attempts');

// Démarrage : on teste MySQL avant d'ouvrir le port pour éviter une API « à moitié » fonctionnelle.
async function start() {
  try {
    await pool.query('SELECT 1');
  } catch (e) {
    console.error('❌ Connexion MySQL impossible :', e.message);
    console.error('   Vérifiez que MySQL (XAMPP) est démarré et lancez « npm run db:reset ».');
    process.exit(1);
  }
  // Démarrage du serveur HTTP ; message explicite si le port est déjà pris par une autre instance.
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`✅ API Concours d'Excellence démarrée sur http://localhost:${port}/api/v1`);
  });
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`❌ Le port ${port} est déjà utilisé : une autre instance de l'API tourne sans doute. Arrêtez-la puis relancez.`);
      process.exit(1);
    }
    throw err;
  });
  // Tâche périodique : soumission automatique des copies dont l'échéance serveur est dépassée.
  // Toutes les 30 s : clôture des tentatives dont l'échéance serveur (+ tolérance) est dépassée.
  setInterval(() => expireOverdue().catch((e) => console.error('[expire]', e.message)), 30 * 1000);
}

start();
