/**
 * Stockage des images envoyées par les applications (photos de profil, photos des actualités).
 * - L'application (web ou mobile) recadre et réduit l'image avant l'envoi,
 *   puis l'envoie en JSON sous forme de « data URL » base64.
 * - Le serveur vérifie le VRAI type du fichier (octets de signature, pas seulement l'extension),
 *   limite la taille et l'enregistre sous un nom aléatoire impossible à deviner dans storage/<dossier>/.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { badRequest } = require('./errors');

// Signatures binaires des formats acceptés
const FORMATS = [
  { ext: 'jpg', mime: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'png', mime: 'image/png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: 'webp', mime: 'image/webp', test: (b) => b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
];

// Nom de fichier valide : 32 caractères hexadécimaux + extension connue (empêche tout « ../ »)
const FILE_RE = /^[a-f0-9]{32}\.(jpg|png|webp)$/;

const mimeOf = (name) => FORMATS.find((f) => name.endsWith(`.${f.ext}`))?.mime || 'application/octet-stream';

/**
 * Crée un espace de stockage d'images : dossier storage/<dirName>, taille maximale en octets,
 * visibilité du cache (« private » pour les photos de personnes, « public » pour le contenu du site).
 */
function imageStore(dirName, maxBytes, cache = 'private') {
  const DIR = path.join(__dirname, '..', '..', 'storage', dirName);
  const kb = Math.round(maxBytes / 1024);

  /** Décode, contrôle et enregistre l'image ; renvoie le nom du fichier créé. */
  function save(dataUrl) {
    const m = /^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ''));
    if (!m) throw badRequest('Image invalide : formats acceptés JPEG, PNG ou WebP.');
    const buf = Buffer.from(m[1], 'base64');
    if (buf.length < 100) throw badRequest('Image vide ou illisible.');
    if (buf.length > maxBytes) throw badRequest(`Image trop lourde (${kb} Ko maximum après réduction).`);
    const fmt = FORMATS.find((f) => f.test(buf));
    if (!fmt) throw badRequest('Format non reconnu : utilisez une image JPEG, PNG ou WebP.');
    fs.mkdirSync(DIR, { recursive: true });
    const name = `${crypto.randomBytes(16).toString('hex')}.${fmt.ext}`;
    fs.writeFileSync(path.join(DIR, name), buf);
    return name;
  }

  /** Supprime une image (silencieux si elle n'existe plus). */
  function remove(name) {
    if (name && FILE_RE.test(name)) fs.rmSync(path.join(DIR, name), { force: true });
  }

  /** Chemin disque d'une image, ou null si le nom est invalide / le fichier absent. */
  function pathOf(name) {
    if (!FILE_RE.test(String(name))) return null;
    const p = path.join(DIR, name);
    return fs.existsSync(p) ? p : null;
  }

  /** Route Express qui sert les images de ce dossier (cache autorisé : le nom change à chaque image). */
  function serve(req, res) {
    const p = pathOf(req.params.file);
    if (!p) return res.status(404).json({ error: 'Image introuvable' });
    res.set({ 'Content-Type': mimeOf(req.params.file), 'Cache-Control': `${cache}, max-age=604800, immutable`, 'X-Content-Type-Options': 'nosniff' });
    res.removeHeader('Pragma');
    res.sendFile(p);
  }

  return { save, remove, pathOf, serve };
}

// Photos de profil : 256 × 256 px, 120 Ko maximum
const avatars = imageStore('avatars', 120 * 1024, 'private');
// Photos des actualités : 1200 px de large, 600 Ko maximum
const newsImages = imageStore('news', 600 * 1024, 'public');

module.exports = {
  imageStore, avatars, newsImages, mimeOf,
  // Noms historiques utilisés par les routes de profil
  saveAvatar: avatars.save, removeAvatar: avatars.remove, avatarPath: avatars.pathOf,
};
