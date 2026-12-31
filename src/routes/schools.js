/**
 * Établissements (module M02) : liste, détail, création, modification et validation administrative.
 * Un responsable d'établissement ne voit que son propre établissement.
 */
const router = require('express').Router();
const { z } = require('zod');
const { query, one } = require('../config/db');
const { requireRole, hasRole } = require('../middleware/auth');
const { validate, validatePartial } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { notify } = require('../utils/notify');
const { paginate } = require('../utils/helpers');
const { notFound, forbidden, badRequest } = require('../utils/errors');
const { checkAdminRegion } = require('../utils/geo');

const STAFF = ['organisation'];

// Vérifie que l'utilisateur a le droit de consulter cet établissement.
function scopeCheck(req, schoolId) {
  if (hasRole(req.user, ...STAFF)) return;
  if (req.user.school?.id === Number(schoolId)) return;
  throw forbidden('Vous ne pouvez consulter que votre établissement');
}

// GET /schools — liste paginée avec filtres (statut, région, recherche).
router.get('/', requireRole('organisation', 'etablissement', 'pedagogie'), async (req, res) => {
  const { limit, offset, page } = paginate(req.query);
  const where = [];
  const params = [];
  if (!hasRole(req.user, 'organisation', 'pedagogie')) { where.push('s.id = ?'); params.push(req.user.school?.id || 0); }
  if (req.query.status) { where.push('s.status = ?'); params.push(req.query.status); }
  if (req.query.region_id) { where.push('s.region_id = ?'); params.push(req.query.region_id); }
  if (req.query.admin_region_id) { where.push('s.admin_region_id = ?'); params.push(req.query.admin_region_id); }
  if (req.query.q) { where.push('(s.name LIKE ? OR s.code LIKE ? OR s.city LIKE ?)'); params.push(...Array(3).fill(`%${req.query.q}%`)); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = await query(
    `SELECT s.*, r.name AS region, ar.name AS admin_region,
            (SELECT COUNT(*) FROM students st WHERE st.school_id = s.id) AS students_count,
            (SELECT COUNT(*) FROM students st WHERE st.school_id = s.id AND st.status='verified') AS verified_count
       FROM schools s JOIN regions r ON r.id = s.region_id LEFT JOIN admin_regions ar ON ar.id = s.admin_region_id ${w}
      ORDER BY FIELD(s.status,'pending','validated','suspended','rejected'), s.name LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  const [{ total }] = await query(`SELECT COUNT(*) AS total FROM schools s ${w}`, params);
  res.json({ data: rows, total, page, limit });
});

// GET /schools/:id — fiche complète : contacts, historique des participations, répartition par niveau.
router.get('/:id', async (req, res) => {
  scopeCheck(req, req.params.id);
  const s = await one('SELECT s.*, r.name AS region, ar.name AS admin_region FROM schools s JOIN regions r ON r.id = s.region_id LEFT JOIN admin_regions ar ON ar.id = s.admin_region_id WHERE s.id = ?', [req.params.id]);
  if (!s) throw notFound('Établissement introuvable');
  s.contacts = await query(
    `SELECT u.id, u.first_name, u.last_name, u.email, u.phone, su.function_title FROM school_users su
       JOIN users u ON u.id = su.user_id WHERE su.school_id = ?`, [s.id]
  );
  s.participations = await query(
    `SELECT ed.year, ed.name, COUNT(st.id) AS candidates, SUM(st.status='verified') AS verified
       FROM students st JOIN editions ed ON ed.id = st.edition_id WHERE st.school_id = ? GROUP BY ed.id ORDER BY ed.year DESC`, [s.id]
  );
  s.by_level = await query(
    `SELECT l.name AS level, COUNT(*) AS n FROM students st JOIN levels l ON l.id = st.level_id WHERE st.school_id = ? GROUP BY l.id`, [s.id]
  );
  res.json(s);
});

// Champs autorisés pour créer / modifier un établissement.
const schoolSchema = z.object({
  name: z.string().trim().min(3).max(160),
  type: z.enum(['public', 'prive', 'confessionnel']),
  region_id: z.coerce.number().int().positive(), // district
  admin_region_id: z.preprocess((v) => (v === '' || v === undefined ? null : v), z.coerce.number().int().positive().nullable()).optional(), // région (hors districts autonomes)
  district: z.string().trim().max(80).nullish(), // commune / localité
  city: z.string().trim().max(80).nullish(),
  address: z.string().trim().max(255).nullish(),
  email: z.string().trim().toLowerCase().email().nullish().or(z.literal('')),
  phone: z.string().trim().max(30).nullish(),
  principal_name: z.string().trim().max(120).nullish(),
});

// POST /schools — création directe par l'organisation (dossier validé d'office).
router.post('/', requireRole(...STAFF), validate(schoolSchema), async (req, res) => {
  const b = req.body;
  const [{ n }] = await query('SELECT COUNT(*) AS n FROM schools');
  const region = await one('SELECT name FROM regions WHERE id=?', [b.region_id]);
  if (!region) throw badRequest('District inconnu');
  b.admin_region_id = await checkAdminRegion(b.region_id, b.admin_region_id); // région cohérente avec le district
  const code = `CI-${region.name.normalize('NFD').replace(/[̀-ͯ]/g, '').slice(0, 3).toUpperCase()}-${String(n + 1).padStart(4, '0')}`;
  const r = await query(
    `INSERT INTO schools (name, code, type, region_id, admin_region_id, district, city, address, email, phone, principal_name, status, validated_by, validated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?, 'validated', ?, NOW())`,
    [b.name, code, b.type, b.region_id, b.admin_region_id, b.district || null, b.city || null, b.address || null, b.email || null, b.phone || null, b.principal_name || null, req.user.id]
  );
  await audit(req, 'school.create', 'school', r.insertId, { code });
  res.status(201).json({ id: r.insertId, code });
});

// PUT /schools/:id — mise à jour du dossier.
router.put('/:id', validatePartial(schoolSchema), async (req, res) => {
  scopeCheck(req, req.params.id);
  if ('region_id' in req.body || 'admin_region_id' in req.body) {
    // District et région doivent rester cohérents (valeurs finales = existantes + modifications)
    const cur = await one('SELECT region_id, admin_region_id FROM schools WHERE id = ?', [req.params.id]);
    const districtId = req.body.region_id ?? cur.region_id;
    req.body.admin_region_id = await checkAdminRegion(districtId, 'admin_region_id' in req.body ? req.body.admin_region_id : cur.admin_region_id);
  }
  const fields = Object.keys(req.body);
  if (!fields.length) throw badRequest('Aucune modification');
  await query(`UPDATE schools SET ${fields.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`, [...fields.map((f) => req.body[f] || null), req.params.id]);
  await audit(req, 'school.update', 'school', req.params.id, { fields });
  res.json({ ok: true });
});

const decision = z.object({
  status: z.enum(['validated', 'rejected', 'suspended', 'pending']),
  reason: z.string().trim().max(255).optional(),
});

/** Validation administrative d'un dossier d'établissement (traçée). */
router.patch('/:id/status', requireRole(...STAFF), validate(decision), async (req, res) => {
  const s = await one('SELECT id, name, status FROM schools WHERE id = ?', [req.params.id]);
  if (!s) throw notFound('Établissement introuvable');
  if (req.body.status === 'rejected' && !req.body.reason) throw badRequest('Un motif est requis pour un rejet');
  await query('UPDATE schools SET status = ?, rejection_reason = ?, validated_by = ?, validated_at = NOW() WHERE id = ?', [
    req.body.status, req.body.reason || null, req.user.id, s.id,
  ]);
  await audit(req, 'school.status', 'school', s.id, { from: s.status, to: req.body.status, reason: req.body.reason });
  const managers = await query('SELECT user_id FROM school_users WHERE school_id = ?', [s.id]);
  const labels = { validated: 'validé', rejected: 'rejeté', suspended: 'suspendu', pending: 'remis en attente' };
  await notify(managers.map((m) => m.user_id), 'Dossier établissement', `Le dossier de ${s.name} a été ${labels[req.body.status]}.${req.body.reason ? ' Motif : ' + req.body.reason : ''}`, 'school');
  res.json({ ok: true });
});

module.exports = router;
