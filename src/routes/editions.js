/**
 * Éditions / sessions (module M04) : dates d'inscription et de qualification, seuils, nombre de finalistes,
 * phase en cours, règlement versionné et étapes du calendrier public.
 */
const router = require('express').Router();
const { z } = require('zod');
const { query, one } = require('../config/db');
const { requireRole } = require('../middleware/auth');
const { validate, validatePartial } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { notFound, badRequest, conflict } = require('../utils/errors');

// Dates : « 2027-04-09T08:00 » (champ date-heure du navigateur) → « 2027-04-09 08:00 » pour MySQL
const normDates = (b) => {
  for (const k of ['registration_start', 'registration_end', 'qualif_start', 'qualif_end', 'final_date', 'start_date', 'end_date']) {
    if (typeof b[k] === 'string') b[k] = b[k].replace('T', ' ').slice(0, 19);
  }
  return b;
};

// Cohérence du calendrier de l'édition (valeurs finales = existantes + modifications)
function checkDates(e) {
  // Valeur en millisecondes : objet Date (lu en base, UTC) ou texte « AAAA-MM-JJ[ HH:MM] » (saisi, heure GMT d'Abidjan)
  const d = (v) => {
    if (!v) return null;
    if (v instanceof Date) return v.getTime();
    const t = String(v).replace(' ', 'T');
    return Date.parse(t.length <= 10 ? `${t}T00:00:00Z` : `${t}Z`);
  };
  const day = (v) => new Date(d(v)).toISOString().slice(0, 10);
  if (d(e.registration_end) < d(e.registration_start)) throw badRequest('La fin des inscriptions doit être après leur début.');
  if (d(e.qualif_end) < d(e.qualif_start)) throw badRequest('La fin des qualifications doit être après leur début.');
  if (d(e.qualif_start) < d(e.registration_start)) throw badRequest('Les qualifications ne peuvent pas commencer avant l’ouverture des inscriptions.');
  if (e.final_date && day(e.final_date) < day(e.qualif_end)) throw badRequest('La finale doit avoir lieu après les qualifications.');
}

// Année déjà utilisée par une autre édition (colonne unique)
const yearTaken = (err) => err && err.code === 'ER_DUP_ENTRY';

// GET /editions — toutes les éditions avec leur nombre d'épreuves et de candidats.
router.get('/', async (_req, res) => {
  res.json(await query(
    `SELECT e.*, (SELECT COUNT(*) FROM exams x WHERE x.edition_id = e.id) AS exams_count,
            (SELECT COUNT(*) FROM students s WHERE s.edition_id = e.id) AS students_count
       FROM editions e ORDER BY year DESC`));
});

// GET /editions/:id — détail + calendrier.
router.get('/:id', async (req, res) => {
  const e = await one('SELECT * FROM editions WHERE id = ?', [req.params.id]);
  if (!e) throw notFound('Édition introuvable');
  e.calendar = await query('SELECT * FROM calendar_events WHERE edition_id = ? ORDER BY step', [e.id]);
  res.json(e);
});

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}/, 'Date invalide');
// Paramètres d'une édition.
const editionSchema = z.object({
  name: z.string().trim().min(3).max(160),
  year: z.coerce.number().int().min(2024).max(2100),
  registration_start: date,
  registration_end: date,
  qualif_start: date,
  qualif_end: date,
  appeal_days: z.coerce.number().int().min(1).max(30).default(5),
  final_date: date.nullish(),
  finalists_per_exam: z.coerce.number().int().min(1).max(500).default(10),
  qualif_threshold: z.coerce.number().min(0).max(100).default(50),
  tie_break_rule: z.string().trim().max(255).optional(),
  rules_version: z.string().trim().max(20).default('1.0'),
  rules_text: z.string().max(50000).nullish(),
  status: z.enum(['draft', 'registration', 'qualification', 'grading', 'appeals', 'final', 'closed']).default('draft'),
});

// POST /editions — création d'une édition.
router.post('/', requireRole('organisation'), validate(editionSchema), async (req, res) => {
  const b = normDates(req.body);
  checkDates(b);
  const cols = Object.keys(b);
  const r = await query(`INSERT INTO editions (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, cols.map((c) => b[c] ?? null))
    .catch((e) => { throw yearTaken(e) ? conflict(`Une édition existe déjà pour l’année ${b.year}.`) : e; });
  await audit(req, 'edition.create', 'edition', r.insertId, { year: b.year });
  res.status(201).json({ id: r.insertId });
});

// PUT /editions/:id — modification (dont le changement de phase, journalisé).
router.put('/:id', requireRole('organisation'), validatePartial(editionSchema), async (req, res) => {
  const cols = Object.keys(normDates(req.body));
  if (!cols.length) throw badRequest('Aucune modification');
  const current = await one('SELECT * FROM editions WHERE id = ?', [req.params.id]);
  if (!current) throw notFound('Édition introuvable');
  checkDates({ ...current, ...req.body }); // les dates modifiées restent cohérentes avec les autres
  await query(`UPDATE editions SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...cols.map((c) => req.body[c] ?? null), req.params.id])
    .catch((e) => { throw yearTaken(e) ? conflict(`Une édition existe déjà pour l’année ${req.body.year}.`) : e; });
  await audit(req, 'edition.update', 'edition', req.params.id, { fields: cols, status: req.body.status });
  res.json({ ok: true });
});

// Étape du calendrier affichée sur le site public.
const calSchema = z.object({
  step: z.coerce.number().int().min(1).max(20),
  title: z.string().trim().min(2).max(160),
  start_date: date,
  end_date: date.nullish(),
  description: z.string().trim().max(255).nullish(),
});

// POST /editions/:id/calendar — ajout d'une étape.
router.post('/:id/calendar', requireRole('organisation'), validate(calSchema), async (req, res) => {
  const b = normDates(req.body);
  if (b.end_date && b.end_date < b.start_date) throw badRequest('La date de fin doit être après la date de début.');
  const r = await query('INSERT INTO calendar_events (edition_id, step, title, start_date, end_date, description) VALUES (?,?,?,?,?,?)', [
    req.params.id, b.step, b.title, b.start_date, b.end_date || null, b.description || null,
  ]);
  await audit(req, 'calendar.create', 'edition', req.params.id, { step: b.step, title: b.title });
  res.status(201).json({ id: r.insertId });
});

// PUT /editions/:id/calendar/:eventId — modification d'une étape (intitulé, dates, description, numéro).
router.put('/:id/calendar/:eventId', requireRole('organisation'), validate(calSchema), async (req, res) => {
  const b = normDates(req.body);
  if (b.end_date && b.end_date < b.start_date) throw badRequest('La date de fin doit être après la date de début.');
  const r = await query('UPDATE calendar_events SET step = ?, title = ?, start_date = ?, end_date = ?, description = ? WHERE id = ? AND edition_id = ?', [
    b.step, b.title, b.start_date, b.end_date || null, b.description || null, req.params.eventId, req.params.id,
  ]);
  if (!r.affectedRows) throw notFound('Étape introuvable');
  await audit(req, 'calendar.update', 'edition', req.params.id, { event: Number(req.params.eventId), title: b.title });
  res.json({ ok: true });
});

// DELETE — suppression d'une étape.
router.delete('/:id/calendar/:eventId', requireRole('organisation'), async (req, res) => {
  await query('DELETE FROM calendar_events WHERE id = ? AND edition_id = ?', [req.params.eventId, req.params.id]);
  await audit(req, 'calendar.delete', 'edition', req.params.id, { event: Number(req.params.eventId) });
  res.json({ ok: true });
});

module.exports = router;
