/**
 * Double authentification par code temporaire (TOTP, RFC 6238), compatible avec
 * Google Authenticator, Microsoft Authenticator, FreeOTP, etc.
 * Code à 6 chiffres renouvelé toutes les 30 s ; une période d'écart est tolérée (horloge du téléphone).
 * Implémentation avec le module crypto de Node : aucune dépendance externe.
 */
const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; // base32 (RFC 4648)

/** Génère un secret aléatoire de 160 bits encodé en base32. */
function generateSecret() {
  const bytes = crypto.randomBytes(20);
  let bits = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i + 5 <= bits.length; i += 5) out += ALPHABET[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}

function base32Decode(secret) {
  const clean = secret.replace(/=+$/, '').replace(/\s/g, '').toUpperCase();
  let bits = '';
  for (const c of clean) {
    const v = ALPHABET.indexOf(c);
    if (v < 0) throw new Error('Secret base32 invalide');
    bits += v.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

/** Code à 6 chiffres pour un compteur de temps donné (HOTP, RFC 4226). */
function codeAt(secret, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(bin % 1e6).padStart(6, '0');
}

/** Vérifie un code saisi (période courante ± 1), en temps constant. */
function verify(secret, code, now = Date.now()) {
  if (!secret || !/^\d{6}$/.test(String(code || ''))) return false;
  const counter = Math.floor(now / 30000);
  let ok = false;
  for (const delta of [-1, 0, 1]) {
    const expected = Buffer.from(codeAt(secret, counter + delta));
    const given = Buffer.from(String(code));
    if (crypto.timingSafeEqual(expected, given)) ok = true;
  }
  return ok;
}

/** Lien otpauth:// à scanner (QR code) ou à saisir dans l'application d'authentification. */
function otpauthUrl(secret, account, issuer = "Concours d'Excellence") {
  return `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

module.exports = { generateSecret, verify, otpauthUrl, codeAt };
