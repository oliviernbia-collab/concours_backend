/**
 * Lecture et validation des variables d'environnement (.env).
 * Toutes les valeurs sensibles (mot de passe MySQL, secret JWT) viennent d'ici, jamais du code.
 */
require('dotenv').config({ quiet: true });

const required = ['JWT_SECRET', 'DB_NAME'];
for (const k of required) {
  if (!process.env[k]) throw new Error(`Variable d'environnement manquante : ${k}`);
}

module.exports = {
  env: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT || 4000),
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME,
    ssl: require('./dbSsl').dbSsl(), // TLS si DB_SSL=true (recommandé en production, requis avec MySQL 8)
  },
  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '8h',
  corsOrigins: (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  saveGraceSeconds: Number(process.env.SAVE_GRACE_SECONDS || 30),
};
