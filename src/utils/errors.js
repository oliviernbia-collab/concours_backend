/**
 * Erreurs HTTP typées (400, 401, 403, 404, 409) utilisées dans toutes les routes.
 */
class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}
const badRequest = (m, d) => new HttpError(400, m, d);
const unauthorized = (m = 'Authentification requise') => new HttpError(401, m);
const forbidden = (m = 'Accès refusé') => new HttpError(403, m);
const notFound = (m = 'Ressource introuvable') => new HttpError(404, m);
const conflict = (m) => new HttpError(409, m);

module.exports = { HttpError, badRequest, unauthorized, forbidden, notFound, conflict };
