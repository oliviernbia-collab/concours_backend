/**
 * Chiffrement des sauvegardes (§8 : sauvegardes chiffrées), AES-256-GCM.
 * Clé dérivée (scrypt) de la phrase secrète BACKUP_ENCRYPTION_KEY, avec un sel aléatoire par fichier.
 * Format du fichier .sql.enc : « CIEBK1 » (6 o) | sel (16 o) | IV (12 o) | données chiffrées | étiquette GCM (16 o).
 * L'étiquette GCM garantit qu'un fichier modifié ou corrompu sera refusé à la restauration.
 */
const crypto = require('crypto');

const MAGIC = Buffer.from('CIEBK1');
const key = (pass, salt) => crypto.scryptSync(pass, salt, 32);

function encrypt(plain, pass) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(pass, salt), iv);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, salt, iv, body, c.getAuthTag()]);
}

function decrypt(buf, pass) {
  if (!buf.subarray(0, 6).equals(MAGIC)) throw new Error('Fichier non reconnu (sauvegarde chiffrée attendue)');
  const salt = buf.subarray(6, 22);
  const iv = buf.subarray(22, 34);
  const tag = buf.subarray(buf.length - 16);
  const d = crypto.createDecipheriv('aes-256-gcm', key(pass, salt), iv);
  d.setAuthTag(tag);
  try {
    return Buffer.concat([d.update(buf.subarray(34, buf.length - 16)), d.final()]);
  } catch {
    throw new Error('Déchiffrement impossible : clé incorrecte ou fichier altéré');
  }
}

module.exports = { encrypt, decrypt };
