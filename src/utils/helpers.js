/**
 * Fonctions utilitaires : codes aléatoires, mélange sécurisé, pagination, slug, arrondi.
 */
const crypto = require('crypto');

const randomCode = (len = 8) =>
  crypto.randomBytes(len).toString('base64').replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, len);

/** Mélange de Fisher-Yates avec un générateur cryptographique. */
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Pagination standard ?page=&limit= */
function paginate(q) {
  const limit = Math.min(Math.max(parseInt(q.limit, 10) || 20, 1), 200);
  const page = Math.max(parseInt(q.page, 10) || 1, 1);
  return { limit, page, offset: (page - 1) * limit };
}

const slugify = (s) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

const round2 = (n) => Math.round(Number(n) * 100) / 100;

module.exports = { randomCode, shuffle, paginate, slugify, round2 };
