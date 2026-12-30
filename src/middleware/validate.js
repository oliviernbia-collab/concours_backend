/**
 * Validation des données entrantes avec Zod (côté serveur, obligatoire même si le front valide aussi).
 */
const { badRequest } = require('../utils/errors');

/** Valide req.body (ou req.query) avec un schéma zod. */
const validate = (schema, source = 'body') => (req, _res, next) => {
  const parsed = schema.safeParse(req[source]);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    return next(badRequest('Données invalides', details));
  }
  if (source === 'body') req.body = parsed.data;
  else req.validQuery = parsed.data;
  next();
};

/**
 * Validation d'une MODIFICATION partielle (PUT) : seuls les champs réellement envoyés sont conservés.
 * Indispensable car schema.partial() applique quand même les valeurs par défaut (.default()) :
 * sans ce filtre, modifier un seul champ écraserait les autres (statut d'édition remis en
 * « brouillon », autorisation parentale remise à « non », partenaire repassé en « prospect »…).
 */
const validatePartial = (schema) => (req, res, next) => {
  const sent = new Set(Object.keys(req.body || {}));
  validate(schema.partial())(req, res, (err) => {
    if (err) return next(err);
    req.body = Object.fromEntries(Object.entries(req.body).filter(([k]) => sent.has(k)));
    next();
  });
};

module.exports = { validate, validatePartial };
