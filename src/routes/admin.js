/**
 * Administration : utilisateurs et rôles (admin), journal d'audit, incidents
 * et exports CSV autorisés (chaque export est journalisé).
 */
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { query, one, transaction } = require('../config/db');
const { requireRole, hasRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { notify } = require('../utils/notify');
const { paginate } = require('../utils/helpers');
const { notFound, badRequest, forbidden } = require('../utils/errors');
const { ROLE_LABELS } = require('../config/roles');

/* ------------------------------ Utilisateurs & rôles (admin) ------------------------------ */
router.get('/roles', requireRole('admin'), async (_req, res) => res.json(await query('SELECT * FROM roles ORDER BY id')));

// GET /admin/users — comptes de gestion (les candidats sont exclus par défaut).
router.get('/users', requireRole('admin'), async (req, res) => {
  const { limit, offset, page } = paginate(req.query);
  const where = [];
  const params = [];
  if (req.query.role) { where.push('EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND r.code = ?)'); params.push(req.query.role); }
  else where.push(`NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND r.code = 'candidat')`);
  if (req.query.q) { where.push('(u.first_name LIKE ? OR u.last_name LIKE ? OR u.email LIKE ?)'); params.push(...Array(3).fill(`%${req.query.q}%`)); }
  const w = `WHERE ${where.join(' AND ')}`;
  const rows = await query(
    `SELECT u.id, u.email, u.phone, u.first_name, u.last_name, u.status, u.last_login, u.created_at,
            u.totp_enabled,
            (SELECT GROUP_CONCAT(r.code) FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id) AS roles
       FROM users u ${w} ORDER BY u.created_at DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
  const [{ total }] = await query(`SELECT COUNT(*) AS total FROM users u ${w}`, params);
  res.json({ data: rows.map((r) => ({ ...r, roles: r.roles ? r.roles.split(',') : [] })), total, page, limit });
});

// Création d'un compte nominatif (mot de passe fort : 10 caractères minimum).
const userSchema = z.object({
  first_name: z.string().trim().min(2).max(80), last_name: z.string().trim().min(2).max(80),
  email: z.string().trim().toLowerCase().email(), phone: z.string().trim().max(30).optional().or(z.literal('')),
  password: z.string().min(10, '10 caractères minimum pour un compte de gestion').regex(/[A-Z]/).regex(/[0-9]/),
  roles: z.array(z.enum(Object.keys(ROLE_LABELS))).min(1),
  school_id: z.number().int().positive().nullish(),
});

/** Comptes nominatifs uniquement (pas de compte générique partagé). */
router.post('/users', requireRole('admin'), validate(userSchema), async (req, res) => {
  const b = req.body;
  if (b.roles.includes('candidat')) throw badRequest('Les comptes candidats sont créés par les établissements');
  if (b.roles.includes('etablissement') && !b.school_id) throw badRequest('Établissement requis pour ce rôle');
  const id = await transaction(async (conn) => {
    const [u] = await conn.query('INSERT INTO users (email, phone, password_hash, first_name, last_name) VALUES (?,?,?,?,?)', [
      b.email, b.phone || null, await bcrypt.hash(b.password, 12), b.first_name, b.last_name,
    ]);
    await conn.query('INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code IN (?)', [u.insertId, b.roles]);
    if (b.school_id) await conn.query('INSERT INTO school_users (user_id, school_id, valid_from) VALUES (?,?,CURDATE())', [u.insertId, b.school_id]);
    return u.insertId;
  });
  await audit(req, 'user.create', 'user', id, { roles: b.roles });
  res.status(201).json({ id });
});

// PATCH /admin/users/:id — suspension, changement de rôles, révocation des sessions.
router.patch('/users/:id', requireRole('admin'), validate(z.object({
  status: z.enum(['active', 'suspended']).optional(),
  roles: z.array(z.enum(Object.keys(ROLE_LABELS))).min(1).optional(),
  revoke_sessions: z.boolean().optional(),
  reset_2fa: z.boolean().optional(), // téléphone perdu : l'utilisateur devra reconfigurer sa double authentification
})), async (req, res) => {
  const u = await one('SELECT id FROM users WHERE id = ?', [req.params.id]);
  if (!u) throw notFound('Utilisateur introuvable');
  if (u.id === req.user.id && (req.body.status === 'suspended' || (req.body.roles && !req.body.roles.includes('admin')))) {
    throw forbidden('Vous ne pouvez pas retirer vos propres droits d’administration');
  }
  await transaction(async (conn) => {
    if (req.body.status) await conn.query('UPDATE users SET status = ?, token_version = token_version + 1 WHERE id = ?', [req.body.status, u.id]);
    if (req.body.roles) {
      await conn.query('DELETE FROM user_roles WHERE user_id = ?', [u.id]);
      await conn.query('INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code IN (?)', [u.id, req.body.roles]);
      await conn.query('UPDATE users SET token_version = token_version + 1 WHERE id = ?', [u.id]);
    }
    if (req.body.revoke_sessions) await conn.query('UPDATE users SET token_version = token_version + 1 WHERE id = ?', [u.id]);
    if (req.body.reset_2fa) await conn.query('UPDATE users SET totp_enabled = 0, totp_secret = NULL, token_version = token_version + 1 WHERE id = ?', [u.id]);
  });
  await audit(req, 'user.update', 'user', u.id, req.body);
  res.json({ ok: true });
});

/* ------------------------------ Journal d'audit ------------------------------ */
// GET /admin/audit — journal d'audit paginé et filtrable.
router.get('/audit', requireRole('admin'), async (req, res) => {
  const { limit, offset, page } = paginate(req.query);
  const where = [];
  const params = [];
  if (req.query.action) { where.push('al.action LIKE ?'); params.push(`${req.query.action}%`); }
  if (req.query.result) { where.push('al.result = ?'); params.push(req.query.result); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = await query(
    `SELECT al.*, CONCAT(u.first_name,' ',u.last_name) AS actor, u.email AS actor_email
       FROM audit_logs al LEFT JOIN users u ON u.id = al.user_id ${w} ORDER BY al.id DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
  const [{ total }] = await query(`SELECT COUNT(*) AS total FROM audit_logs al ${w}`, params);
  res.json({ data: rows, total, page, limit });
});

// GET /admin/incidents — incidents techniques et de la finale.
router.get('/incidents', requireRole('organisation'), async (_req, res) => {
  res.json(await query(
    `SELECT i.*, CONCAT(st.first_name,' ',st.last_name) AS student, st.candidate_number, e.title AS exam,
            a.submitted_at AS attempt_submitted_at, a.reopen_count, e.results_published
       FROM incidents i LEFT JOIN students st ON st.id = i.student_id LEFT JOIN attempts a ON a.id = i.attempt_id
       LEFT JOIN exams e ON e.id = a.exam_id ORDER BY i.status, i.created_at DESC LIMIT 300`));
});

// PATCH /admin/incidents/:id — décision et clôture d'un incident.
router.patch('/incidents/:id', requireRole('organisation'), validate(z.object({ decision: z.string().trim().min(5).max(2000) })), async (req, res) => {
  await query('UPDATE incidents SET decision = ?, status = "resolved" WHERE id = ?', [req.body.decision, req.params.id]);
  await audit(req, 'incident.resolve', 'incident', req.params.id);
  res.json({ ok: true });
});

/* ------------------------------ Analyse des anomalies (§13) ------------------------------ */
// Indices à examiner (jamais des preuves) : copies très rapides et très bien notées, reconnexions
// répétées, même adresse IP pour des établissements différents, mauvaises réponses identiques.
router.get('/anomalies', requireRole('organisation', 'pedagogie'), async (req, res) => {
  if (!req.query.exam_id) throw badRequest('exam_id requis');
  const exam = await one('SELECT id, title, duration_minutes FROM exams WHERE id = ?', [req.query.exam_id]);
  if (!exam) throw notFound('Épreuve introuvable');
  const atts = await query(
    `SELECT a.id, a.student_id, a.started_at, a.submitted_at, a.reconnections, a.reopen_count, a.ip_address,
            r.score, r.duration_seconds, st.candidate_number, st.first_name, st.last_name, st.school_id, sc.name AS school
       FROM attempts a JOIN students st ON st.id = a.student_id JOIN schools sc ON sc.id = st.school_id
       LEFT JOIN results r ON r.attempt_id = a.id
      WHERE a.exam_id = ? AND a.submitted_at IS NOT NULL`, [exam.id]
  );
  const who = (a) => ({ attempt_id: a.id, candidate_number: a.candidate_number, name: `${a.last_name} ${a.first_name}`, school: a.school, score: a.score });
  const out = [];

  // 1) Copie très rapide ET très bien notée
  for (const a of atts) {
    if (a.duration_seconds != null && a.score != null && a.duration_seconds < exam.duration_minutes * 60 * 0.3 && a.score >= 75) {
      out.push({ type: 'rapide', severity: 'moyenne', ...who(a), detail: `Copie rendue en ${Math.round(a.duration_seconds / 60)} min (moins de 30 % du temps) avec ${a.score}/100` });
    }
  }
  // 2) Reconnexions répétées / réouvertures
  for (const a of atts) {
    if (a.reconnections >= 3) out.push({ type: 'reconnexions', severity: 'faible', ...who(a), detail: `${a.reconnections} reprises de la copie pendant l'épreuve` });
  }
  // 3) Même adresse IP pour des candidats d'établissements différents
  const byIp = {};
  for (const a of atts) if (a.ip_address) (byIp[a.ip_address] ||= []).push(a);
  for (const [ip, list] of Object.entries(byIp)) {
    const schools = new Set(list.map((x) => x.school_id));
    if (list.length >= 2 && schools.size >= 2) {
      for (const a of list) out.push({ type: 'ip', severity: 'moyenne', ...who(a), detail: `Adresse IP ${ip} partagée par ${list.length} candidats de ${schools.size} établissements` });
    }
  }
  // 4) Mauvaises réponses identiques entre deux copies (indice le plus fort de copiage)
  const ans = await query(
    `SELECT an.attempt_id, an.question_id, an.choice_id, qc.is_correct FROM answers an
       JOIN attempts a ON a.id = an.attempt_id AND a.exam_id = ? AND a.submitted_at IS NOT NULL
       JOIN question_choices qc ON qc.id = an.choice_id`, [exam.id]
  );
  const wrong = {}; // tentative → { question: choix faux }
  for (const x of ans) if (!x.is_correct) (wrong[x.attempt_id] ||= {})[x.question_id] = x.choice_id;
  const ids = Object.keys(wrong).map(Number);
  const byId = Object.fromEntries(atts.map((a) => [a.id, a]));
  if (ids.length <= 3000) {
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const A = wrong[ids[i]], B = wrong[ids[j]];
        const common = Object.keys(A).filter((q) => B[q] === A[q]).length;
        const union = new Set([...Object.keys(A), ...Object.keys(B)]).size;
        if (common >= 4 && common / union >= 0.8) {
          const a = byId[ids[i]], b = byId[ids[j]];
          out.push({
            type: 'similarite', severity: 'forte', ...who(a), paired_with: who(b),
            detail: `${common} mauvaises réponses identiques avec ${b.last_name} ${b.first_name} (${b.school})${a.school_id === b.school_id ? ', même établissement' : ''}`,
          });
        }
      }
    }
  }
  const order = { forte: 0, moyenne: 1, faible: 2 };
  out.sort((x, y) => order[x.severity] - order[y.severity]);
  await audit(req, 'anomalies.view', 'exam', exam.id, { count: out.length });
  res.json({ exam, analysed: atts.length, anomalies: out });
});

/* ------------------------------ Réouverture encadrée d'une copie (§5.4, §7) ------------------------------ */
// Après un incident justifié (coupure, panne…), l'organisation peut rouvrir une copie soumise
// pour une durée limitée. Interdit dès que les résultats de l'épreuve sont publiés.
// Chaque réouverture est motivée, journalisée et notifiée au candidat.
router.post('/attempts/:id/reopen', requireRole('organisation'), validate(z.object({
  minutes: z.coerce.number().int().min(5, '5 minutes minimum').max(180, '180 minutes maximum'),
  reason: z.string().trim().min(10, 'Motif obligatoire (10 caractères minimum)').max(500),
  incident_id: z.coerce.number().int().positive().optional(),
})), async (req, res) => {
  const a = await one(
    `SELECT a.*, e.title, e.results_published, st.user_id FROM attempts a JOIN exams e ON e.id = a.exam_id
       JOIN students st ON st.id = a.student_id WHERE a.id = ?`, [req.params.id]
  );
  if (!a) throw notFound('Copie introuvable');
  if (!a.submitted_at) throw badRequest('Cette copie est encore en cours : pas besoin de la rouvrir');
  if (a.results_published) throw forbidden('Les résultats de cette épreuve sont publiés : réouverture impossible');
  if (a.reopen_count >= 2) throw forbidden('Cette copie a déjà été rouverte 2 fois');
  const deadline = new Date(Date.now() + req.body.minutes * 60000);
  await transaction(async (conn) => {
    await conn.query(
      `UPDATE attempts SET submitted_at = NULL, status = 'in_progress', deadline_at = ?, reopen_count = reopen_count + 1,
              incident_note = ? WHERE id = ?`, [deadline, req.body.reason.slice(0, 255), a.id]
    );
    // Le résultat sera recalculé à la nouvelle soumission
    await conn.query('DELETE FROM results WHERE attempt_id = ?', [a.id]);
    if (req.body.incident_id) {
      await conn.query(`UPDATE incidents SET status = 'resolved', decision = ? WHERE id = ?`, [
        `Reprise autorisée : ${req.body.minutes} min. ${req.body.reason}`, req.body.incident_id,
      ]);
    }
    await audit(req, 'attempt.reopen', 'attempt', a.id, { minutes: req.body.minutes, reason: req.body.reason, incident_id: req.body.incident_id }, 'success', conn);
  });
  await notify(a.user_id, 'Reprise de votre épreuve autorisée',
    `Suite à l'incident signalé, vous pouvez reprendre « ${a.title} » pendant ${req.body.minutes} minutes. Vos réponses déjà enregistrées sont conservées.`, 'exam');
  res.json({ ok: true, deadline_at: deadline });
});

/* ------------------------------ Exports autorisés (CSV) ------------------------------ */
// Conversion en CSV (séparateur « ; », BOM UTF-8 pour Excel, protection contre l'injection de formules).
const csv = (rows) => {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  const esc = (v) => {
    if (v == null) return '';
    let s = v instanceof Date ? v.toISOString() : String(v);
    if (/^[=+\-@]/.test(s)) s = `'${s}`; // protection contre l'injection de formules
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + [cols.join(';'), ...rows.map((r) => cols.map((c) => esc(r[c])).join(';'))].join('\n');
};

// GET /admin/exports/:type — export CSV (students, results, schools) ; un établissement n'exporte que ses données.
router.get('/exports/:type', requireRole('organisation', 'etablissement'), async (req, res) => {
  const schoolOnly = !hasRole(req.user, 'organisation');
  const sid = req.user.school?.id || 0;
  let rows;
  switch (req.params.type) {
    case 'students':
      rows = await query(
        `SELECT st.candidate_number AS numero, st.last_name AS nom, st.first_name AS prenom, st.gender AS sexe, l.name AS niveau, se.code AS serie,
                sc.name AS etablissement, rg.name AS region, st.status AS statut
           FROM students st JOIN levels l ON l.id = st.level_id LEFT JOIN series se ON se.id = st.series_id
           JOIN schools sc ON sc.id = st.school_id JOIN regions rg ON rg.id = sc.region_id
          ${schoolOnly ? 'WHERE st.school_id = ?' : ''} ORDER BY sc.name, st.last_name`, schoolOnly ? [sid] : []);
      break;
    case 'results':
      rows = await query(
        `SELECT st.candidate_number AS numero, st.last_name AS nom, st.first_name AS prenom, sc.name AS etablissement, e.title AS epreuve,
                r.score AS note, r.max_score AS bareme, r.status AS statut
           FROM results r JOIN students st ON st.id = r.student_id JOIN schools sc ON sc.id = st.school_id JOIN exams e ON e.id = r.exam_id
          WHERE e.results_published = 1 ${schoolOnly ? 'AND st.school_id = ?' : ''} ORDER BY e.id, r.score DESC`, schoolOnly ? [sid] : []);
      break;
    case 'schools':
      if (schoolOnly) throw forbidden();
      rows = await query(`SELECT s.code, s.name AS nom, s.type, rg.name AS region, s.district, s.city AS ville, s.status AS statut FROM schools s JOIN regions rg ON rg.id = s.region_id ORDER BY s.name`);
      break;
    default:
      throw notFound('Export inconnu');
  }
  await audit(req, 'export', 'export', req.params.type, { rows: rows.length });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.type}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(csv(rows));
});

module.exports = router;
