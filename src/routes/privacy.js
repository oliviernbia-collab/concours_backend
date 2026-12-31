/**
 * Données personnelles (§8 : minimisation, durées de conservation, procédure de correction et de suppression ;
 * protection particulière des mineurs). Réservé à l'administration.
 *
 * Politique appliquée :
 *  - Durée de conservation des données nominatives : DATA_RETENTION_MONTHS (24 mois par défaut) après la fin
 *    de l'édition (date de la finale, ou fin des qualifications). Au-delà, l'édition peut être ANONYMISÉE.
 *  - Anonymisation (et non suppression brute) : les notes, classements et statistiques restent exacts et
 *    traçables, mais ne sont plus rattachés à une personne identifiable (nom, date de naissance, contacts,
 *    responsable légal, compte de connexion, photo).
 *  - Droit d'accès : export de toutes les données d'un candidat (JSON).
 *  - Droit de suppression : anonymisation individuelle sur demande légitime, motif journalisé.
 *  - Correction : modification de la fiche candidat (module Candidats), déjà journalisée.
 *
 * GET  /privacy/overview                       : éditions, échéance de conservation, état
 * POST /privacy/editions/:id/anonymize         : anonymisation d'une édition échue (confirmation « ANONYMISER »)
 * GET  /privacy/students/search?q=             : recherche d'un candidat (n°, nom)
 * GET  /privacy/students/:id/export            : export des données d'un candidat (droit d'accès)
 * POST /privacy/students/:id/anonymize         : anonymisation individuelle (droit de suppression)
 */
const router = require('express').Router();
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { query, one, transaction } = require('../config/db');
const { requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { removeAvatar } = require('../utils/avatar');
const { badRequest, notFound } = require('../utils/errors');

router.use(requireRole('admin'));

const RETENTION_MONTHS = () => Math.max(1, Number(process.env.DATA_RETENTION_MONTHS || 24));

/** Fin d'édition (finale, sinon fin des qualifications) et échéance de conservation. */
function retention(e) {
  const end = new Date(e.final_date || e.qualif_end);
  const until = new Date(end);
  until.setUTCMonth(until.getUTCMonth() + RETENTION_MONTHS());
  return { ended_at: end, retention_until: until, expired: e.status === 'closed' && until <= new Date() };
}

/**
 * Anonymise un candidat dans une transaction : identité, date de naissance, besoins spécifiques, responsable
 * légal, compte de connexion (désactivé), photo, notifications et messages personnels.
 * Conserve : n° de candidat (pseudonyme), établissement, niveau, notes, classements, certificats (référence).
 */
async function anonymizeStudent(conn, st) {
  const label = `ANONYME-${st.id}`;
  await conn.query(
    `UPDATE students SET first_name = 'Candidat', last_name = ?, birth_date = NULL, gender = NULL, special_needs = NULL,
            anonymized_at = NOW() WHERE id = ?`, [label, st.id]
  );
  await conn.query('UPDATE consents SET guardian_name = NULL, guardian_phone = NULL WHERE student_id = ?', [st.id]);
  if (st.user_id) {
    const [[u]] = await conn.query('SELECT avatar_file FROM users WHERE id = ?', [st.user_id]);
    // Compte désactivé, mot de passe inutilisable, sessions révoquées
    const unusable = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
    await conn.query(
      `UPDATE users SET email = NULL, phone = NULL, first_name = 'Candidat', last_name = ?, avatar_file = NULL, password_hash = ?,
              totp_secret = NULL, totp_enabled = 0, status = 'suspended', token_version = token_version + 1 WHERE id = ?`,
      [label, unusable, st.user_id]
    );
    await conn.query('DELETE FROM notifications WHERE user_id = ?', [st.user_id]);
    await conn.query("UPDATE contact_messages SET name = 'Anonyme', email = NULL, phone = NULL, message = '[supprimé]' WHERE user_id = ?", [st.user_id]);
    await conn.query("UPDATE feedbacks SET author_name = 'Anonyme' WHERE user_id = ?", [st.user_id]);
    if (u?.avatar_file) await removeAvatar(u.avatar_file).catch(() => {});
  }
}

// Vue d'ensemble : éditions et échéances de conservation
router.get('/overview', async (_req, res) => {
  const eds = await query(
    `SELECT e.id, e.name, e.year, e.status, e.final_date, e.qualif_end, e.anonymized_at,
            (SELECT COUNT(*) FROM students s WHERE s.edition_id = e.id) AS students,
            (SELECT COUNT(*) FROM students s WHERE s.edition_id = e.id AND s.anonymized_at IS NULL) AS identifiable
       FROM editions e ORDER BY e.year DESC`
  );
  res.json({ retention_months: RETENTION_MONTHS(), editions: eds.map((e) => ({ ...e, ...retention(e) })) });
});

// Anonymisation d'une édition entière, uniquement après l'échéance de conservation
router.post('/editions/:id/anonymize', validate(z.object({ confirm: z.literal('ANONYMISER', { message: 'Tapez ANONYMISER pour confirmer' }) })), async (req, res) => {
  const e = await one('SELECT * FROM editions WHERE id = ?', [req.params.id]);
  if (!e) throw notFound('Édition introuvable');
  const r = retention(e);
  if (e.status !== 'closed') throw badRequest('L’édition doit être clôturée avant toute anonymisation.');
  if (!r.expired) throw badRequest(`Durée de conservation non écoulée : anonymisation possible à partir du ${r.retention_until.toISOString().slice(0, 10)}.`);
  const count = await transaction(async (conn) => {
    const [rows] = await conn.query('SELECT id, user_id FROM students WHERE edition_id = ? AND anonymized_at IS NULL', [e.id]);
    for (const st of rows) await anonymizeStudent(conn, st);
    await conn.query('UPDATE editions SET anonymized_at = NOW() WHERE id = ?', [e.id]);
    await audit(req, 'privacy.anonymize_edition', 'edition', e.id, { students: rows.length }, 'success', conn);
    return rows.length;
  });
  res.json({ ok: true, anonymized: count });
});

// Recherche d'un candidat (pour une demande d'accès ou de suppression)
router.get('/students/search', async (req, res) => {
  const term = String(req.query.q || '').trim();
  if (term.length < 2) return res.json([]);
  res.json(await query(
    `SELECT st.id, st.candidate_number, st.first_name, st.last_name, st.anonymized_at, sc.name AS school, ed.name AS edition
       FROM students st JOIN schools sc ON sc.id = st.school_id JOIN editions ed ON ed.id = st.edition_id
      WHERE st.candidate_number LIKE ? OR st.last_name LIKE ? OR st.first_name LIKE ? ORDER BY st.last_name LIMIT 20`,
    [`%${term}%`, `%${term}%`, `%${term}%`]
  ));
});

// Droit d'accès : export complet des données d'un candidat
router.get('/students/:id/export', async (req, res) => {
  const st = await one(
    `SELECT st.*, sc.name AS school, l.name AS level, se.code AS series, ed.name AS edition
       FROM students st JOIN schools sc ON sc.id = st.school_id JOIN levels l ON l.id = st.level_id
       LEFT JOIN series se ON se.id = st.series_id JOIN editions ed ON ed.id = st.edition_id WHERE st.id = ?`, [req.params.id]
  );
  if (!st) throw notFound('Candidat introuvable');
  const data = {
    export_date: new Date().toISOString(),
    candidat: st,
    responsable_legal_et_consentement: await query('SELECT guardian_name, guardian_phone, info_notice_given, authorization_given, recorded_at FROM consents WHERE student_id = ?', [st.id]),
    compte: st.user_id ? await one('SELECT email, phone, status, last_login, created_at FROM users WHERE id = ?', [st.user_id]) : null,
    resultats: await query('SELECT r.score, r.status, r.duration_seconds, x.title AS epreuve FROM results r JOIN exams x ON x.id = r.exam_id WHERE r.student_id = ?', [st.id]),
    reclamations: await query('SELECT reason, status, decision, score_before, score_after, created_at, decided_at FROM appeals WHERE student_id = ?', [st.id]),
    convocations_finale: await query('SELECT code, seat_number, final_score, final_rank FROM convocations WHERE student_id = ?', [st.id]),
    certificats: await query('SELECT type, reference, mention, issued_at, revoked FROM certificates WHERE student_id = ?', [st.id]),
  };
  await audit(req, 'privacy.export', 'student', st.id);
  res.setHeader('Content-Disposition', `attachment; filename="donnees-${st.candidate_number}.json"`);
  res.json(data);
});

// Droit de suppression : anonymisation individuelle sur demande (motif obligatoire, journalisé)
router.post('/students/:id/anonymize', validate(z.object({ reason: z.string().trim().min(10, 'Indiquez le motif et l’origine de la demande (10 caractères minimum)').max(500) })), async (req, res) => {
  const st = await one('SELECT id, user_id, anonymized_at, candidate_number FROM students WHERE id = ?', [req.params.id]);
  if (!st) throw notFound('Candidat introuvable');
  if (st.anonymized_at) throw badRequest('Candidat déjà anonymisé.');
  await transaction(async (conn) => {
    await anonymizeStudent(conn, st);
    await audit(req, 'privacy.anonymize_student', 'student', st.id, { reason: req.body.reason, candidate_number: st.candidate_number }, 'success', conn);
  });
  res.json({ ok: true });
});

module.exports = router;
