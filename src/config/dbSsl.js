/**
 * Connexion chiffrée (TLS) à MySQL, recommandée en production (§8) et nécessaire avec MySQL 8 :
 * son mode d'authentification par défaut (caching_sha2_password) exige TLS pour transmettre le mot de passe.
 *  - DB_SSL=true            : active TLS (certificat du serveur vérifié)
 *  - DB_SSL_CA=/chemin/ca.pem : autorité de certification du serveur MySQL (hébergeur, certificat interne)
 * Sans DB_SSL : connexion non chiffrée (MariaDB / XAMPP en local).
 */
const fs = require('fs');

function dbSsl() {
  if (process.env.DB_SSL !== 'true') return undefined;
  const ssl = { rejectUnauthorized: true, minVersion: 'TLSv1.2' };
  if (process.env.DB_SSL_CA) ssl.ca = fs.readFileSync(process.env.DB_SSL_CA, 'utf8');
  return ssl;
}

module.exports = { dbSsl };
