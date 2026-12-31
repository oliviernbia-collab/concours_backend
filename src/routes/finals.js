/**
 * Finale en présentiel (module M10) : centres, sessions, convocations des qualifiés,
 * pointage de présence, incidents, notes de la finale et procès-verbal du jury.
 */
const router = require('express').Router();
const { z } = require('zod');
const { query, one, transaction } = require('../config/db');
const { requireRole, hasRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { audit } = require('../utils/audit');
const { notify } = require('../utils/notify');
const { randomCode } = require('../utils/helpers');
const { notFound, badRequest, forbidden } = require('../utils/errors');
const PDFDocument = require('pdfkit');
const path = require('path');
const fs = require('fs');

// Logo officiel imprimé sur les documents de la finale
const LOGO = path.join(__dirname, '..', '..', 'assets', 'logo.jpg');
const NAVY = '#0F2B4C';
const fmtDay = (d) => new Date(d).toLocaleDateString('fr-FR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** En-tête commun des PDF : logo, titre, bandeau tricolore. */
function pdfHeader(doc, title, subtitle) {
  const W = doc.page.width;
  doc.rect(0, 0, W / 3, 6).fill('#F77F00');
  doc.rect(W / 3, 0, W / 3, 6).fill('#FFFFFF');
  doc.rect((2 * W) / 3, 0, W / 3, 6).fill('#009E60');
  if (fs.existsSync(LOGO)) doc.image(LOGO, 40, 24, { fit: [70, 70] });
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(18).text(title, 120, 34, { width: W - 160 });
  doc.fillColor('#475569').font('Helvetica').fontSize(10.5).text(subtitle, 120, 58, { width: W - 160 });
  doc.moveTo(40, 104).lineTo(W - 40, 104).lineWidth(1).stroke('#E2E8F0');
}

const ORG = ['organisation'];

/* ------------------------------ Centres ------------------------------ */
router.get('/venues', requireRole(...ORG, 'surveillant'), async (_req, res) => {
  res.json(await query('SELECT v.*, r.name AS region FROM venues v LEFT JOIN regions r ON r.id = v.region_id ORDER BY v.name'));
});

// Création d'un centre d'examen.
const venueSchema = z.object({
  name: z.string().trim().min(3).max(160), city: z.string().trim().min(2).max(80),
  region_id: z.coerce.number().int().positive().nullish(), address: z.string().trim().max(255).nullish(),
  capacity: z.coerce.number().int().min(1).max(100000),
});
router.post('/venues', requireRole(...ORG), validate(venueSchema), async (req, res) => {
  const b = req.body;
  const r = await query('INSERT INTO venues (name, city, region_id, address, capacity) VALUES (?,?,?,?,?)', [b.name, b.city, b.region_id || null, b.address || null, b.capacity]);
  await audit(req, 'venue.create', 'venue', r.insertId);
  res.status(201).json({ id: r.insertId });
});

/* ------------------------------ Sessions de finale ------------------------------ */
// Requête de base d'une session de finale avec ses compteurs (convoqués, présents, incidents).
const eventSelect = `
  SELECT fe.*, v.name AS venue, v.city, v.capacity, v.address, sub.name AS subject, sub.color, l.name AS level, ed.name AS edition,
         (SELECT COUNT(*) FROM convocations c WHERE c.final_event_id = fe.id) AS convoked,
         (SELECT COUNT(*) FROM convocations c JOIN attendance at ON at.convocation_id = c.id AND at.present = 1 WHERE c.final_event_id = fe.id) AS present,
         (SELECT COUNT(*) FROM incidents i WHERE i.final_event_id = fe.id) AS incidents
    FROM final_events fe JOIN venues v ON v.id = fe.venue_id JOIN subjects sub ON sub.id = fe.subject_id
    JOIN levels l ON l.id = fe.level_id JOIN editions ed ON ed.id = fe.edition_id`;

// GET /finals/events — toutes les sessions.
router.get('/events', requireRole(...ORG, 'surveillant', 'pedagogie', 'correcteur'), async (_req, res) => {
  res.json(await query(`${eventSelect} ORDER BY fe.event_date, fe.start_time`));
});

// GET /finals/events/:id — détail avec feuille de présence et incidents.
router.get('/events/:id', requireRole(...ORG, 'surveillant', 'pedagogie', 'correcteur'), async (req, res) => {
  const e = await one(`${eventSelect} WHERE fe.id = ?`, [req.params.id]);
  if (!e) throw notFound('Session de finale introuvable');
  // Feuille de présence
  e.convocations = await query(
    `SELECT c.id, c.student_id, c.code, c.seat_number, c.final_score, c.final_rank, st.candidate_number, st.first_name, st.last_name, sc.name AS school,
            COALESCE(at.present,0) AS present, COALESCE(at.identity_checked,0) AS identity_checked, at.checked_at,
            COALESCE(at.status,'pending') AS attendance_status, at.arrival_time, at.reason AS attendance_reason
       FROM convocations c JOIN students st ON st.id = c.student_id JOIN schools sc ON sc.id = st.school_id
       LEFT JOIN attendance at ON at.convocation_id = c.id WHERE c.final_event_id = ? ORDER BY c.seat_number`, [e.id]
  );
  e.incident_list = await query(
    `SELECT i.*, CONCAT(st.first_name,' ',st.last_name) AS student, CONCAT(u.first_name,' ',u.last_name) AS reporter
       FROM incidents i LEFT JOIN students st ON st.id = i.student_id LEFT JOIN users u ON u.id = i.reported_by
      WHERE i.final_event_id = ? ORDER BY i.created_at DESC`, [e.id]
  );
  res.json(e);
});

// Création d'une session de finale.
const eventSchema = z.object({
  edition_id: z.coerce.number().int().positive(), venue_id: z.coerce.number().int().positive(),
  subject_id: z.coerce.number().int().positive(), level_id: z.coerce.number().int().positive(),
  event_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), start_time: z.string().regex(/^\d{2}:\d{2}/), end_time: z.string().regex(/^\d{2}:\d{2}/),
  instructions: z.string().max(5000).nullish(),
  // Tolérance de retard : au-delà, le candidat n'est plus admis (règle annoncée sur la convocation)
  late_tolerance_minutes: z.coerce.number().int().min(0).max(60).default(15),
});
router.post('/events', requireRole(...ORG), validate(eventSchema), async (req, res) => {
  const b = req.body;
  const r = await query(
    'INSERT INTO final_events (edition_id, venue_id, subject_id, level_id, event_date, start_time, end_time, late_tolerance_minutes, instructions) VALUES (?,?,?,?,?,?,?,?,?)',
    [b.edition_id, b.venue_id, b.subject_id, b.level_id, b.event_date, b.start_time, b.end_time, b.late_tolerance_minutes, b.instructions || null]
  );
  await audit(req, 'final.create', 'final_event', r.insertId);
  res.status(201).json({ id: r.insertId });
});

/** Génère les convocations à partir du dernier classement national publié (qualifiés uniquement). */
router.post('/events/:id/convocations', requireRole(...ORG), async (req, res) => {
  const e = await one(`${eventSelect} WHERE fe.id = ?`, [req.params.id]);
  if (!e) throw notFound('Session de finale introuvable');
  const ranking = await one(
    `SELECT r.id FROM rankings r JOIN exams x ON x.id = r.exam_id
      WHERE x.edition_id = ? AND x.subject_id = ? AND x.level_id = ? AND x.phase = 'qualification' AND r.scope = 'national' AND r.status = 'published'
      ORDER BY r.published_at DESC LIMIT 1`, [e.edition_id, e.subject_id, e.level_id]
  );
  if (!ranking) throw badRequest('Aucun classement national publié pour cette matière / ce niveau');
  const qualified = await query('SELECT re.student_id, st.user_id FROM ranking_entries re JOIN students st ON st.id = re.student_id WHERE re.ranking_id = ? AND re.qualified = 1 ORDER BY re.position', [ranking.id]);
  if (qualified.length > e.capacity) throw badRequest(`Capacité du centre insuffisante (${e.capacity} places pour ${qualified.length} qualifiés)`);
  const created = await transaction(async (conn) => {
    let n = 0;
    for (const [i, q] of qualified.entries()) {
      const [r] = await conn.query('INSERT IGNORE INTO convocations (final_event_id, student_id, code, seat_number) VALUES (?,?,?,?)', [
        e.id, q.student_id, `CONV-${randomCode(8)}`, String(i + 1).padStart(3, '0'),
      ]);
      n += r.affectedRows;
    }
    return n;
  });
  await audit(req, 'final.convocations', 'final_event', e.id, { created });
  await notify(qualified.map((q) => q.user_id), 'Convocation à la finale',
    `Finale de ${e.subject} (${e.level}) le ${new Date(e.event_date).toLocaleDateString('fr-FR')} à ${e.start_time.slice(0, 5)} — ${e.venue}, ${e.city}. Munissez-vous d'une pièce d'identité scolaire. Au-delà de ${e.late_tolerance_minutes} min de retard, l'accès à la salle est refusé (sauf cas de force majeure justifié).`, 'convocation');
  res.json({ ok: true, created, qualified: qualified.length });
});

/**
 * Pointage de présence (§5.4 « Absence / retard ») — règles explicites appliquées par le serveur :
 *  - present      : arrivé à l'heure (au plus tard à l'heure de début)
 *  - late         : en retard mais DANS la tolérance (late_tolerance_minutes) → admis, sans temps supplémentaire
 *  - absent       : non présenté, ou arrivé au-delà de la tolérance → non admis
 *  - excused      : absence justifiée (force majeure) — motif obligatoire ; décision de reprogrammation par l'organisation
 *  - disqualified : exclusion (fraude, comportement…) — motif obligatoire, décision réservée à l'organisation,
 *                   incident consigné automatiquement
 * Seuls les statuts present / late permettent de recevoir une note de finale.
 */
const ATTENDANCE = ['present', 'late', 'absent', 'excused', 'disqualified'];
const toMinutes = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };

router.patch('/convocations/:id/attendance', requireRole('surveillant', ...ORG), validate(z.object({
  // Ancien format accepté : { present: true|false }
  status: z.enum(ATTENDANCE).optional(),
  present: z.boolean().optional(),
  identity_checked: z.boolean().default(false),
  arrival_time: z.string().regex(/^\d{2}:\d{2}/, 'Heure d’arrivée invalide (HH:MM)').nullish(),
  reason: z.string().trim().max(500).nullish(),
})), async (req, res) => {
  const c = await one(
    `SELECT c.id, c.student_id, fe.id AS event_id, fe.status, fe.start_time, fe.late_tolerance_minutes
       FROM convocations c JOIN final_events fe ON fe.id = c.final_event_id WHERE c.id = ?`, [req.params.id]
  );
  if (!c) throw notFound('Convocation introuvable');
  if (c.status === 'done' && !hasRole(req.user, ...ORG)) throw forbidden('Session clôturée');
  const b = req.body;
  let status = b.status || (b.present === false ? 'absent' : 'present');
  const reason = b.reason || null;
  let arrival = b.arrival_time ? b.arrival_time.slice(0, 5) : null;

  if (status === 'present' || status === 'late') {
    if (!arrival) arrival = new Date().toISOString().slice(11, 16); // heure GMT d'Abidjan
    const delay = toMinutes(arrival) - toMinutes(c.start_time);
    if (delay > c.late_tolerance_minutes) {
      throw badRequest(`Retard de ${delay} min, au-delà de la tolérance de ${c.late_tolerance_minutes} min : le candidat ne peut pas être admis. Pointez-le « absent », ou « absence justifiée » avec un motif en cas de force majeure.`);
    }
    status = delay > 0 ? 'late' : 'present'; // le statut découle de l'heure d'arrivée
  } else {
    arrival = status === 'absent' ? null : arrival;
  }
  if ((status === 'excused' || status === 'disqualified') && (!reason || reason.length < 5)) {
    throw badRequest(status === 'excused' ? 'Indiquez le motif de l’absence justifiée.' : 'Indiquez le motif de la disqualification.');
  }
  if (status === 'disqualified' && !hasRole(req.user, ...ORG)) {
    throw forbidden('La disqualification est une décision du comité d’organisation : consignez un incident, l’organisation statuera.');
  }
  const admitted = status === 'present' || status === 'late';
  await transaction(async (conn) => {
    await conn.query(
      `INSERT INTO attendance (convocation_id, status, present, identity_checked, arrival_time, reason, checked_by, checked_at) VALUES (?,?,?,?,?,?,?,NOW())
       ON DUPLICATE KEY UPDATE status = VALUES(status), present = VALUES(present), identity_checked = VALUES(identity_checked),
         arrival_time = VALUES(arrival_time), reason = VALUES(reason), checked_by = VALUES(checked_by), checked_at = NOW()`,
      [c.id, status, admitted ? 1 : 0, admitted && b.identity_checked ? 1 : 0, arrival, reason, req.user.id]
    );
    // Un candidat non admis ne peut pas conserver de note de finale
    if (!admitted) await conn.query('UPDATE convocations SET final_score = NULL, final_rank = NULL WHERE id = ?', [c.id]);
    // Disqualification et absence justifiée : incident consigné (traçabilité de la décision)
    if (status === 'disqualified' || status === 'excused') {
      await conn.query('INSERT INTO incidents (final_event_id, student_id, category, description, decision, status, reported_by) VALUES (?,?,?,?,?,?,?)', [
        c.event_id, c.student_id, status === 'disqualified' ? 'fraude' : 'absence', reason,
        status === 'disqualified' ? 'Candidat disqualifié par décision du comité d’organisation' : 'Absence justifiée (force majeure) — reprogrammation à décider par l’organisation',
        status === 'disqualified' ? 'resolved' : 'open', req.user.id,
      ]);
    }
  });
  await audit(req, 'final.attendance', 'convocation', c.id, { status, arrival, reason });
  res.json({ ok: true, status, arrival_time: arrival });
});

// POST /finals/events/:id/incidents — le surveillant consigne un incident.
router.post('/events/:id/incidents', requireRole('surveillant', ...ORG), validate(z.object({
  student_id: z.number().int().positive().nullish(), category: z.enum(['technique', 'fraude', 'retard', 'absence', 'autre']),
  description: z.string().trim().min(5).max(2000), decision: z.string().trim().max(2000).nullish(),
})), async (req, res) => {
  const b = req.body;
  const r = await query('INSERT INTO incidents (final_event_id, student_id, category, description, decision, status, reported_by) VALUES (?,?,?,?,?,?,?)', [
    req.params.id, b.student_id || null, b.category, b.description, b.decision || null, b.decision ? 'resolved' : 'open', req.user.id,
  ]);
  await audit(req, 'final.incident', 'final_event', req.params.id, { category: b.category });
  res.status(201).json({ id: r.insertId });
});

/** Saisie des notes de la finale et procès-verbal du jury, puis clôture. */
router.post('/events/:id/results', requireRole('pedagogie', 'correcteur', ...ORG), validate(z.object({
  scores: z.array(z.object({ convocation_id: z.number().int(), score: z.number().min(0).max(100) })).min(1),
  jury_minutes: z.string().trim().min(20, 'Le procès-verbal doit être renseigné').max(20000),
  close: z.boolean().default(false),
})), async (req, res) => {
  const e = await one('SELECT * FROM final_events WHERE id = ?', [req.params.id]);
  if (!e) throw notFound('Session introuvable');
  if (e.status === 'done') throw forbidden('Session déjà clôturée');
  // Notes réservées aux candidats admis (présents ou en retard dans la tolérance)
  const admitted = new Set((await query(
    "SELECT c.id FROM convocations c JOIN attendance at ON at.convocation_id = c.id AND at.status IN ('present','late') WHERE c.final_event_id = ?", [e.id]
  )).map((r) => r.id));
  const refused = req.body.scores.filter((x) => !admitted.has(x.convocation_id));
  if (refused.length) throw badRequest(`${refused.length} note(s) refusée(s) : candidat absent, non pointé ou disqualifié.`);
  await transaction(async (conn) => {
    for (const s of req.body.scores) {
      await conn.query('UPDATE convocations SET final_score = ? WHERE id = ? AND final_event_id = ?', [s.score, s.convocation_id, e.id]);
    }
    const [rows] = await conn.query(
      `SELECT c.id FROM convocations c JOIN attendance at ON at.convocation_id = c.id AND at.status IN ('present','late')
        WHERE c.final_event_id = ? AND c.final_score IS NOT NULL ORDER BY c.final_score DESC, c.id`, [e.id]
    );
    for (const [i, r] of rows.entries()) await conn.query('UPDATE convocations SET final_rank = ? WHERE id = ?', [i + 1, r.id]);
    await conn.query('UPDATE final_events SET jury_minutes = ?, status = ? WHERE id = ?', [req.body.jury_minutes, req.body.close ? 'done' : 'ongoing', e.id]);
    await audit(req, req.body.close ? 'final.close' : 'final.scores', 'final_event', e.id, { count: req.body.scores.length }, 'success', conn);
  });
  res.json({ ok: true });
});

// GET /finals/events/:id/attendance.pdf — feuille de présence imprimable (surveillant, organisation)
router.get('/events/:id/attendance.pdf', requireRole('surveillant', ...ORG), async (req, res) => {
  const e = await one(`${eventSelect} WHERE fe.id = ?`, [req.params.id]);
  if (!e) throw notFound('Session introuvable');
  const rows = await query(
    `SELECT c.code, c.seat_number, st.candidate_number, st.first_name, st.last_name, sc.name AS school
       FROM convocations c JOIN students st ON st.id = c.student_id JOIN schools sc ON sc.id = st.school_id
      WHERE c.final_event_id = ? ORDER BY c.seat_number`, [e.id]
  );
  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="feuille-presence-${e.id}.pdf"`);
  doc.pipe(res);
  pdfHeader(doc, `Feuille de présence — Finale ${e.subject} (${e.level})`, `${fmtDay(e.event_date)} · ${e.start_time.slice(0, 5)}–${e.end_time.slice(0, 5)} · ${e.venue}, ${e.city}`);
  // Tableau : place, n° candidat, nom, établissement, présence, identité, signature
  const cols = [[40, 34, 'Place'], [74, 70, 'N° candidat'], [144, 140, 'Nom et prénom'], [284, 130, 'Établissement'], [414, 40, 'Présent'], [454, 40, 'Identité'], [494, 61, 'Signature']];
  let y = 118;
  const head = () => {
    doc.rect(40, y, 515, 22).fill(NAVY);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8.5);
    for (const [x, w, t] of cols) doc.text(t, x + 4, y + 7, { width: w - 6 });
    y += 22;
  };
  head();
  doc.font('Helvetica').fontSize(9);
  rows.forEach((r, i) => {
    if (y > 770) { doc.addPage(); y = 40; head(); doc.font('Helvetica').fontSize(9); }
    if (i % 2) doc.rect(40, y, 515, 26).fill('#F8FAFC');
    doc.fillColor('#0F172A');
    doc.text(r.seat_number || '', 44, y + 9, { width: 28 });
    doc.text(r.candidate_number, 78, y + 9, { width: 64 });
    doc.text(`${r.last_name} ${r.first_name}`, 148, y + 9, { width: 134 });
    doc.text(r.school, 288, y + 5, { width: 124, height: 20 });
    for (const x of [428, 468]) doc.rect(x, y + 7, 12, 12).lineWidth(0.8).stroke('#94A3B8');
    doc.moveTo(498, y + 20).lineTo(551, y + 20).lineWidth(0.5).stroke('#CBD5E1');
    y += 26;
  });
  y += 16;
  if (y > 740) { doc.addPage(); y = 60; }
  doc.fillColor('#334155').fontSize(9.5).text(`Total convoqués : ${rows.length}    Présents : ______    En retard (admis) : ______    Absents : ______`, 40, y);
  doc.fontSize(8.5).fillColor('#64748B').text(`Règle : tolérance de retard ${e.late_tolerance_minutes} min après ${e.start_time.slice(0, 5)} ; au-delà, accès refusé (absence justifiée possible avec motif). Toute disqualification est décidée par le comité d’organisation et consignée.`, 40, y + 14, { width: 515 });
  y += 14;
  doc.text('Nom et signature du surveillant : ________________________________', 40, y + 22);
  doc.end();
  await audit(req, 'final.attendance_pdf', 'final_event', e.id);
});

// GET /finals/convocations/:code/pdf — convocation imprimable (candidat concerné ou organisation)
router.get('/convocations/:code/pdf', async (req, res) => {
  const c = await one(
    `SELECT c.*, st.user_id, st.candidate_number, st.first_name, st.last_name, sc.name AS school, l.name AS level_name,
            fe.event_date, fe.start_time, fe.end_time, fe.instructions, v.name AS venue, v.city, v.address, sub.name AS subject
       FROM convocations c JOIN students st ON st.id = c.student_id JOIN schools sc ON sc.id = st.school_id
       JOIN levels l ON l.id = st.level_id JOIN final_events fe ON fe.id = c.final_event_id
       JOIN venues v ON v.id = fe.venue_id JOIN subjects sub ON sub.id = fe.subject_id
      WHERE c.code = ?`, [req.params.code]
  );
  if (!c) throw notFound('Convocation introuvable');
  if (!hasRole(req.user, ...ORG) && req.user.id !== c.user_id) throw forbidden();
  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="convocation-${c.code}.pdf"`);
  doc.pipe(res);
  pdfHeader(doc, 'CONVOCATION — FINALE NATIONALE', "Concours Interscolaire d'Excellence — Côte d'Ivoire");
  const line = (label, value, y) => {
    doc.fillColor('#64748B').font('Helvetica').fontSize(10).text(label, 60, y);
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(12).text(value, 200, y - 1, { width: 340 });
  };
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(22).text(`${c.subject} — ${c.level_name}`, 60, 130);
  line('Candidat', `${c.last_name} ${c.first_name}`, 180);
  line('N° de candidat', c.candidate_number, 205);
  line('Établissement', c.school, 230);
  line('Date', fmtDay(c.event_date), 265);
  line('Horaires', `${c.start_time.slice(0, 5)} – ${c.end_time.slice(0, 5)} (présence 45 min avant)`, 290);
  line('Centre', `${c.venue}, ${c.city}`, 315);
  if (c.address) line('Adresse', c.address, 340);
  line('Place n°', c.seat_number || '—', 365);
  // Code de convocation encadré
  doc.roundedRect(60, 405, 475, 60, 10).lineWidth(1.5).stroke('#C9971C');
  doc.fillColor('#64748B').font('Helvetica').fontSize(10).text('Code de convocation (à présenter à l’entrée)', 60, 418, { width: 475, align: 'center' });
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(20).text(c.code, 60, 435, { width: 475, align: 'center', characterSpacing: 2 });
  doc.fillColor('#334155').font('Helvetica-Bold').fontSize(11).text('Consignes', 60, 495);
  doc.font('Helvetica').fontSize(10).text(c.instructions || 'Munissez-vous de cette convocation et de votre carte scolaire.', 60, 512, { width: 475 });
  doc.fontSize(9.5).fillColor('#64748B').text('Signature du candidat', 60, 640).text('Visa du surveillant', 380, 640);
  doc.rect(60, 655, 170, 60).lineWidth(0.8).stroke('#CBD5E1');
  doc.rect(365, 655, 170, 60).stroke('#CBD5E1');
  doc.end();
  await audit(req, 'final.convocation_pdf', 'convocation', c.id);
});

/** Convocations du candidat connecté. */
router.get('/my-convocations', requireRole('candidat'), async (req, res) => {
  if (!req.user.student) throw forbidden();
  res.json(await query(
    `SELECT c.code, c.seat_number, c.final_rank, fe.event_date, fe.start_time, fe.end_time, fe.instructions, fe.status,
            v.name AS venue, v.city, v.address, sub.name AS subject, sub.color, l.name AS level
       FROM convocations c JOIN final_events fe ON fe.id = c.final_event_id JOIN venues v ON v.id = fe.venue_id
       JOIN subjects sub ON sub.id = fe.subject_id JOIN levels l ON l.id = fe.level_id
      WHERE c.student_id = ? ORDER BY fe.event_date`, [req.user.student.id]));
});

module.exports = router;
