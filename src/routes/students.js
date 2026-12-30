/**
 * Candidats (module M03) : inscription par l'établissement, consentement parental,
 * vérification en lot par l'organisation, réinitialisation du mot de passe et suppression.
 */
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { query, one, transaction } = require('../config/db');
const { requireRole, hasRole } = require('../middleware/auth');
const { validate, validatePartial } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { notify } = require('../utils/notify');
const { paginate, randomCode } = require('../utils/helpers');
const { currentEdition } = require('./public');
const { notFound, forbidden, badRequest } = require('../utils/errors');

const STAFF = ['organisation'];

// Charge un candidat et vérifie que l'utilisateur peut y accéder (organisation, son établissement ou lui-même).
async function loadAndCheck(req, id) {
  const st = await one('SELECT * FROM students WHERE id = ?', [id]);
  if (!st) throw notFound('Candidat introuvable');
  if (hasRole(req.user, ...STAFF)) return st;
  if (req.user.school?.id === st.school_id) return st;
  if (req.user.student?.id === st.id) return st;
  throw forbidden();
}

// GET /students — liste paginée filtrable (établissement, niveau, série, statut, recherche).
router.get('/', requireRole('organisation', 'etablissement', 'pedagogie'), async (req, res) => {
  const { limit, offset, page } = paginate(req.query);
  const where = [];
  const params = [];
  if (!hasRole(req.user, 'organisation', 'pedagogie')) { where.push('st.school_id = ?'); params.push(req.user.school?.id || 0); }
  for (const [k, col] of [['school_id', 'st.school_id'], ['level_id', 'st.level_id'], ['series_id', 'st.series_id'], ['status', 'st.status'], ['edition_id', 'st.edition_id']]) {
    if (req.query[k]) { where.push(`${col} = ?`); params.push(req.query[k]); }
  }
  if (req.query.q) { where.push('(st.first_name LIKE ? OR st.last_name LIKE ? OR st.candidate_number LIKE ?)'); params.push(...Array(3).fill(`%${req.query.q}%`)); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = await query(
    `SELECT st.id, st.candidate_number, st.first_name, st.last_name, st.birth_date, st.gender, st.status, st.created_at,
            l.name AS level, se.code AS series, sc.name AS school, sc.id AS school_id, rg.name AS region,
            COALESCE(c.authorization_given,0) AS consent, st.special_needs, st.extra_time_pct
       FROM students st JOIN levels l ON l.id = st.level_id LEFT JOIN series se ON se.id = st.series_id
       JOIN schools sc ON sc.id = st.school_id JOIN regions rg ON rg.id = sc.region_id
       LEFT JOIN consents c ON c.student_id = st.id ${w}
      ORDER BY st.created_at DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  const [{ total }] = await query(`SELECT COUNT(*) AS total FROM students st ${w}`, params);
  res.json({ data: rows, total, page, limit });
});

// GET /students/:id — fiche détaillée avec le consentement du responsable légal.
router.get('/:id', async (req, res) => {
  const st = await loadAndCheck(req, req.params.id);
  const detail = await one(
    `SELECT st.*, l.name AS level, se.code AS series, sc.name AS school, u.email, u.phone
       FROM students st JOIN levels l ON l.id = st.level_id LEFT JOIN series se ON se.id = st.series_id
       JOIN schools sc ON sc.id = st.school_id LEFT JOIN users u ON u.id = st.user_id WHERE st.id = ?`, [st.id]
  );
  detail.consent = await one('SELECT guardian_name, guardian_phone, info_notice_given, authorization_given, recorded_at FROM consents WHERE student_id = ?', [st.id]);
  res.json(detail);
});

// Données demandées à l'inscription (limitées au strict nécessaire).
const studentSchema = z.object({
  first_name: z.string().trim().min(2).max(80),
  last_name: z.string().trim().min(2).max(80),
  birth_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date au format AAAA-MM-JJ'),
  gender: z.enum(['F', 'M']),
  level_id: z.coerce.number().int().positive(),
  series_id: z.coerce.number().int().positive().nullish(),
  school_id: z.coerce.number().int().positive().optional(),
  email: z.string().trim().toLowerCase().email().optional().or(z.literal('')),
  phone: z.string().trim().max(30).optional().or(z.literal('')),
  special_needs: z.string().trim().max(255).optional(),
  extra_time_pct: z.coerce.number().int().refine((v) => [0, 25, 33, 50].includes(v), 'Temps majoré : 0, 25, 33 ou 50 %').default(0),
  guardian_name: z.string().trim().max(120).optional(),
  guardian_phone: z.string().trim().max(30).optional(),
  info_notice_given: z.boolean().default(false),
  authorization_given: z.boolean().default(false),
});

/** Inscription d'un candidat par son établissement : identifiant unique + compte candidat. */
router.post('/', requireRole('etablissement', ...STAFF), validate(studentSchema), async (req, res) => {
  const b = req.body;
  const schoolId = hasRole(req.user, ...STAFF) ? b.school_id : req.user.school?.id;
  if (!schoolId) throw badRequest('Établissement requis');
  const school = await one('SELECT id, status FROM schools WHERE id = ?', [schoolId]);
  if (!school) throw notFound('Établissement introuvable');
  if (school.status !== 'validated') throw forbidden("L'établissement doit être validé avant d'inscrire des candidats");
  const edition = await currentEdition();
  if (!edition) throw badRequest('Aucune édition ouverte');
  const today = new Date().toISOString().slice(0, 10);
  const regEnd = new Date(edition.registration_end).toISOString().slice(0, 10);
  if (!hasRole(req.user, ...STAFF) && today > regEnd) throw forbidden('La période d’inscription est close');

  const level = await one('SELECT id, code FROM levels WHERE id = ?', [b.level_id]);
  if (!level) throw badRequest('Niveau inconnu');
  if (level.code === 'TLE' && !b.series_id) throw badRequest('La série est obligatoire en Terminale');
  if (level.code !== 'TLE') b.series_id = null;
  if (b.series_id && !(await one('SELECT id FROM series WHERE id = ? AND level_id = ?', [b.series_id, level.id]))) throw badRequest('Série invalide pour ce niveau');

  const tempPassword = `Ci${randomCode(6)}${Math.floor(10 + Math.random() * 89)}`;
  const out = await transaction(async (conn) => {
    const [[{ n }]] = await conn.query('SELECT COUNT(*) AS n FROM students WHERE edition_id = ?', [edition.id]);
    const number = `${String(edition.year).slice(2)}${level.code === 'TLE' ? 'T' : '3'}${String(n + 1).padStart(5, '0')}`;
    const hash = await bcrypt.hash(tempPassword, 10);
    const [u] = await conn.query('INSERT INTO users (email, phone, password_hash, first_name, last_name) VALUES (?,?,?,?,?)', [
      b.email || null, b.phone || null, hash, b.first_name, b.last_name.toUpperCase(),
    ]);
    await conn.query(`INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code='candidat'`, [u.insertId]);
    const [s] = await conn.query(
      `INSERT INTO students (user_id, school_id, edition_id, candidate_number, first_name, last_name, birth_date, gender, level_id, series_id, special_needs, extra_time_pct, status)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'pending')`,
      [u.insertId, schoolId, edition.id, number, b.first_name, b.last_name.toUpperCase(), b.birth_date, b.gender, b.level_id, b.series_id || null, b.special_needs || null, b.extra_time_pct || 0]
    );
    await conn.query(
      'INSERT INTO consents (student_id, guardian_name, guardian_phone, info_notice_given, authorization_given, recorded_by) VALUES (?,?,?,?,?,?)',
      [s.insertId, b.guardian_name || null, b.guardian_phone || null, b.info_notice_given ? 1 : 0, b.authorization_given ? 1 : 0, req.user.id]
    );
    await audit(req, 'student.create', 'student', s.insertId, { number }, 'success', conn);
    return { id: s.insertId, candidate_number: number };
  });
  // Le mot de passe provisoire n'est retourné qu'une seule fois, à transmettre au candidat.
  res.status(201).json({ ...out, temporary_password: tempPassword });
});

// PUT /students/:id — correction d'une inscription (bloquée après vérification, sauf pour l'organisation).
router.put('/:id', validatePartial(studentSchema), async (req, res) => {
  const st = await loadAndCheck(req, req.params.id);
  if (!hasRole(req.user, ...STAFF, 'etablissement')) throw forbidden();
  if (st.status === 'verified' && !hasRole(req.user, ...STAFF)) throw forbidden('Candidat déjà vérifié : contactez l’organisation pour toute correction');
  const allowed = ['first_name', 'last_name', 'birth_date', 'gender', 'level_id', 'series_id', 'special_needs', 'extra_time_pct'];
  const fields = allowed.filter((f) => req.body[f] !== undefined);
  if (fields.length) {
    await query(`UPDATE students SET ${fields.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`, [...fields.map((f) => req.body[f]), st.id]);
  }
  const c = ['guardian_name', 'guardian_phone', 'info_notice_given', 'authorization_given'].filter((f) => req.body[f] !== undefined);
  if (c.length) {
    await query(
      `INSERT INTO consents (student_id, ${c.join(',')}, recorded_by) VALUES (?, ${c.map(() => '?').join(',')}, ?)
       ON DUPLICATE KEY UPDATE ${c.map((f) => `${f} = VALUES(${f})`).join(', ')}, recorded_by = VALUES(recorded_by), recorded_at = NOW()`,
      [st.id, ...c.map((f) => (typeof req.body[f] === 'boolean' ? Number(req.body[f]) : req.body[f])), req.user.id]
    );
  }
  await audit(req, 'student.update', 'student', st.id, { fields: [...fields, ...c] });
  res.json({ ok: true });
});

// Vérification en lot : jusqu'à 500 candidats à la fois.
const statusSchema = z.object({ status: z.enum(['verified', 'rejected', 'pending']), ids: z.array(z.number().int()).min(1).max(500) });

/** Vérification (en lot) des listes de candidats par le comité d'organisation. */
router.patch('/status', requireRole(...STAFF), validate(statusSchema), async (req, res) => {
  const { status, ids } = req.body;
  if (status === 'verified') {
    const missing = await query('SELECT st.id FROM students st LEFT JOIN consents c ON c.student_id = st.id WHERE st.id IN (?) AND COALESCE(c.authorization_given,0) = 0', [ids]);
    if (missing.length) throw badRequest(`${missing.length} candidat(s) sans autorisation parentale enregistrée`, { ids: missing.map((m) => m.id) });
  }
  const r = await query('UPDATE students SET status = ? WHERE id IN (?)', [status, ids]);
  await audit(req, 'student.status', 'student', ids.join(',').slice(0, 40), { status, count: r.affectedRows });
  const users = await query('SELECT user_id FROM students WHERE id IN (?)', [ids]);
  if (status !== 'pending') {
    await notify(users.map((u) => u.user_id), 'Inscription au concours', status === 'verified' ? 'Votre inscription est validée. Vous pouvez consulter vos épreuves.' : "Votre inscription n'a pas été retenue. Rapprochez-vous de votre établissement.", 'registration');
  }
  res.json({ ok: true, updated: r.affectedRows });
});

// POST /students/:id/reset-password — génère un nouveau mot de passe provisoire.
router.post('/:id/reset-password', requireRole('etablissement', ...STAFF), async (req, res) => {
  const st = await loadAndCheck(req, req.params.id);
  const pwd = `Ci${randomCode(6)}${Math.floor(10 + Math.random() * 89)}`;
  await query('UPDATE users SET password_hash = ?, token_version = token_version + 1, failed_logins = 0, locked_until = NULL WHERE id = ?', [await bcrypt.hash(pwd, 10), st.user_id]);
  await audit(req, 'student.reset_password', 'student', st.id);
  res.json({ candidate_number: st.candidate_number, temporary_password: pwd });
});

// DELETE /students/:id — suppression possible seulement si non vérifié et n'ayant pas composé.
router.delete('/:id', requireRole('etablissement', ...STAFF), async (req, res) => {
  const st = await loadAndCheck(req, req.params.id);
  if (st.status === 'verified') throw forbidden('Un candidat vérifié ne peut pas être supprimé');
  const att = await one('SELECT id FROM attempts WHERE student_id = ? LIMIT 1', [st.id]);
  if (att) throw forbidden('Ce candidat a déjà composé');
  await transaction(async (conn) => {
    await conn.query('DELETE FROM students WHERE id = ?', [st.id]);
    if (st.user_id) await conn.query('DELETE FROM users WHERE id = ?', [st.user_id]);
  });
  await audit(req, 'student.delete', 'student', st.id, { number: st.candidate_number });
  res.json({ ok: true });
});

module.exports = router;
