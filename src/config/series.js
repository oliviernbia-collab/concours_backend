/**
 * Matières évaluées par série de Terminale (§5.3 « en Terminale, aux séries retenues »).
 * Proposition à faire valider par le comité pédagogique : la Physique-Chimie n'est pas enseignée en série A.
 * Les codes correspondent à subjects.code et series.code.
 */
const SUBJECTS_BY_SERIES = {
  A: ['FR', 'EN', 'MATH'],
  C: ['FR', 'EN', 'MATH', 'PC'],
  D: ['FR', 'EN', 'MATH', 'PC'],
};

module.exports = { SUBJECTS_BY_SERIES };
