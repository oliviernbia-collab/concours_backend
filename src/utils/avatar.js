/**
 * Stockage des images (photos de profil, photos des actualités) et des vidéos (actualités).
 *
 * Deux modes, choisis automatiquement :
 *  - CLOUDINARY_URL renseignée dans .env (cloudinary://<clé>:<secret>@<nom-du-cloud>) : les fichiers
 *    sont envoyés sur Cloudinary (dossiers concours/avatars, concours/news) ; la base garde l'adresse https.
 *  - sinon : stockage local dans storage/<dossier>/ sous un nom aléatoire (mode développement).
 *
 * Dans les deux cas, le serveur vérifie d'abord le VRAI type du fichier (octets de signature,
 * pas seulement l'extension) et sa taille : Cloudinary ne reçoit que des images contrôlées.
 * Les vidéos, trop lourdes pour transiter par l'API, sont envoyées directement par le navigateur
 * à Cloudinary grâce à une signature à usage limité délivrée par le serveur (videoUploadSignature).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cloudinary = require('cloudinary').v2;
const { badRequest } = require('./errors');

// Configuration Cloudinary, au choix dans backend/.env :
//  - les 3 valeurs affichées par la console : CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET
//  - ou une seule ligne : CLOUDINARY_URL=cloudinary://<API Key>:<API Secret>@<Cloud name>
const { CLOUDINARY_CLOUD_NAME: CN, CLOUDINARY_API_KEY: AK, CLOUDINARY_API_SECRET: AS } = process.env;
const CLOUD = !!((CN && AK && AS) || process.env.CLOUDINARY_URL);
if (CN && AK && AS) cloudinary.config({ cloud_name: CN.trim(), api_key: AK.trim(), api_secret: AS.trim(), secure: true });
else if (CLOUD) cloudinary.config({ secure: true }); // lit CLOUDINARY_URL
const cloudName = () => cloudinary.config().cloud_name;

// Signatures binaires des formats acceptés
const FORMATS = [
  { ext: 'jpg', mime: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'png', mime: 'image/png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: 'webp', mime: 'image/webp', test: (b) => b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
];

// Nom de fichier local valide : 32 caractères hexadécimaux + extension connue (empêche tout « ../ »)
const FILE_RE = /^[a-f0-9]{32}\.(jpg|png|webp)$/;
const isRemote = (stored) => /^https:\/\//.test(String(stored || ''));
const mimeOf = (name) => FORMATS.find((f) => name.endsWith(`.${f.ext}`))?.mime || 'application/octet-stream';

/** Adresse Cloudinary acceptée : uniquement les fichiers de NOTRE cloud (aucune adresse externe arbitraire). */
function isOurCloudinaryUrl(url, type = 'video') {
  if (!CLOUD) return false;
  return new RegExp(`^https://res\\.cloudinary\\.com/${cloudName()}/${type}/upload/[A-Za-z0-9_./,-]+$`).test(String(url || ''));
}

/** Identifiant Cloudinary (public_id) d'une adresse : …/upload/v123/concours/news/abc.jpg → concours/news/abc */
function publicIdOf(url) {
  const m = /\/upload\/(?:v\d+\/)?(.+?)(\.[a-z0-9]+)?$/i.exec(url);
  return m ? m[1] : null;
}

/** Supprime un fichier Cloudinary (silencieux en cas d'échec : un fichier orphelin n'est pas bloquant). */
async function destroyRemote(url, resourceType = 'image') {
  if (!CLOUD || !isRemote(url)) return;
  const id = publicIdOf(url);
  if (id) await cloudinary.uploader.destroy(id, { resource_type: resourceType }).catch(() => {});
}

/**
 * Crée un espace de stockage d'images : dossier <dirName>, taille maximale en octets,
 * visibilité du cache local (« private » pour les photos de personnes, « public » pour le contenu du site).
 */
function imageStore(dirName, maxBytes, cache = 'private') {
  const DIR = path.join(__dirname, '..', '..', 'storage', dirName);
  const kb = Math.round(maxBytes / 1024);

  /** Contrôle l'image puis l'enregistre ; renvoie la valeur à stocker en base (nom local ou adresse https). */
  async function save(dataUrl) {
    const m = /^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ''));
    if (!m) throw badRequest('Image invalide : formats acceptés JPEG, PNG ou WebP.');
    const buf = Buffer.from(m[1], 'base64');
    if (buf.length < 100) throw badRequest('Image vide ou illisible.');
    if (buf.length > maxBytes) throw badRequest(`Image trop lourde (${kb} Ko maximum après réduction).`);
    const fmt = FORMATS.find((f) => f.test(buf));
    if (!fmt) throw badRequest('Format non reconnu : utilisez une image JPEG, PNG ou WebP.');

    if (CLOUD) {
      // Envoi sur Cloudinary (nom aléatoire, pas de réécriture d'un fichier existant)
      const r = await cloudinary.uploader.upload(`data:${fmt.mime};base64,${buf.toString('base64')}`, {
        folder: `concours/${dirName}`, resource_type: 'image', public_id: crypto.randomBytes(16).toString('hex'), overwrite: false,
      }).catch((e) => { throw badRequest(`Envoi de l’image impossible (Cloudinary) : ${e.message || 'erreur inconnue'}`); });
      return r.secure_url;
    }
    fs.mkdirSync(DIR, { recursive: true });
    const name = `${crypto.randomBytes(16).toString('hex')}.${fmt.ext}`;
    fs.writeFileSync(path.join(DIR, name), buf);
    return name;
  }

  /** Supprime une image (Cloudinary ou locale ; silencieux si elle n'existe plus). */
  async function remove(stored) {
    if (!stored) return;
    if (isRemote(stored)) return destroyRemote(stored, 'image');
    if (FILE_RE.test(stored)) fs.rmSync(path.join(DIR, stored), { force: true });
  }

  /** Chemin disque d'une image locale, ou null si le nom est invalide / le fichier absent. */
  function pathOf(name) {
    if (!FILE_RE.test(String(name))) return null;
    const p = path.join(DIR, name);
    return fs.existsSync(p) ? p : null;
  }

  /** Route Express qui sert les images locales de ce dossier (cache autorisé : le nom change à chaque image). */
  function serve(req, res) {
    const p = pathOf(req.params.file);
    if (!p) return res.status(404).json({ error: 'Image introuvable' });
    res.set({ 'Content-Type': mimeOf(req.params.file), 'Cache-Control': `${cache}, max-age=604800, immutable`, 'X-Content-Type-Options': 'nosniff' });
    res.removeHeader('Pragma');
    res.sendFile(p);
  }

  return { save, remove, pathOf, serve };
}

/** Adresse affichable d'une valeur stockée : https (Cloudinary) telle quelle, sinon chemin de l'API. */
const urlOf = (stored, prefix) => (!stored ? null : isRemote(stored) ? stored : `${prefix}/${stored}`);

/**
 * Signature d'envoi direct d'une vidéo vers Cloudinary (valable 1 heure, dossier imposé).
 * Le navigateur envoie la vidéo à https://api.cloudinary.com/v1_1/<cloud>/video/upload avec ces champs.
 */
function videoUploadSignature() {
  if (!CLOUD) return null;
  const { api_key: apiKey, api_secret: apiSecret } = cloudinary.config();
  const params = { timestamp: Math.floor(Date.now() / 1000), folder: 'concours/news-videos' };
  return { cloud_name: cloudName(), api_key: apiKey, ...params, signature: cloudinary.utils.api_sign_request(params, apiSecret) };
}

// Photos de profil : 256 × 256 px, 120 Ko maximum
const avatars = imageStore('avatars', 120 * 1024, 'private');
// Photos des actualités : 1200 px de large, 600 Ko maximum
const newsImages = imageStore('news', 600 * 1024, 'public');

module.exports = {
  CLOUD, imageStore, avatars, newsImages, mimeOf, urlOf, isRemote,
  isOurCloudinaryUrl, destroyRemote, videoUploadSignature,
  // Noms historiques utilisés par les routes de profil
  saveAvatar: avatars.save, removeAvatar: avatars.remove, avatarPath: avatars.pathOf,
};
