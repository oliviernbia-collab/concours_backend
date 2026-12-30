/**
 * Liste des rôles de la plateforme (cahier des charges §3) et leurs libellés.
 */
/** Rôles définis à la section 3 du cahier des charges. */
const ROLES = {
  ADMIN: 'admin',               // Administrateur général
  ORGANISATION: 'organisation', // Comité d'organisation
  PEDAGOGIE: 'pedagogie',       // Responsable pédagogique
  CORRECTEUR: 'correcteur',     // Correcteur / jury
  ETABLISSEMENT: 'etablissement', // Responsable d'établissement
  SURVEILLANT: 'surveillant',   // Surveillant de centre
  CANDIDAT: 'candidat',         // Élève candidat
  SPONSOR: 'sponsor',           // Partenaire / sponsor
};

const ROLE_LABELS = {
  admin: 'Administrateur général',
  organisation: "Comité d'organisation",
  pedagogie: 'Responsable pédagogique',
  correcteur: 'Correcteur / jury',
  etablissement: "Responsable d'établissement",
  surveillant: 'Surveillant de centre',
  candidat: 'Élève candidat',
  sponsor: 'Partenaire / sponsor',
};

const STAFF = [ROLES.ADMIN, ROLES.ORGANISATION];

module.exports = { ROLES, ROLE_LABELS, STAFF };
