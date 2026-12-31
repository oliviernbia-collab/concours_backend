/**
 * Jeu de données de démonstration — toutes les dates sont relatives à « maintenant »
 * pour que des épreuves soient ouvertes au moment des tests.
 * Usage : npm run db:reset  (recrée la base puis exécute ce script)
 */
require('dotenv').config({ quiet: true });
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { pool, transaction } = require('../src/config/db');
const { computeResult } = require('../src/services/scoring');
const QUESTIONS = require('./questions-data');
const { ensureSuperAdmin } = require('./superadmin');

/* ---------------------------- utilitaires ---------------------------- */
let seed = 20270101;
const rand = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const pick = (a) => a[Math.floor(rand() * a.length)];
const between = (a, b) => a + rand() * (b - a);
const NOW = new Date();
const addDays = (n, h = 0, m = 0) => { const d = new Date(NOW.getTime() + n * 86400000); if (h || m) d.setUTCHours(h, m, 0, 0); return d; };
const day = (d) => d.toISOString().slice(0, 10);
const ref = () => `CIE-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
const code = () => crypto.randomBytes(6).toString('base64').replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 8);
const q = (sql, p) => pool.query(sql, p).then(([r]) => r);

const FIRST_F = ['Aya', 'Adjoua', 'Akissi', 'Fatou', 'Awa', 'Aminata', 'Mariam', 'Christelle', 'Grâce', 'Esther', 'Salimata', 'Affoué', 'Ange', 'Prisca', 'Naomie', 'Ruth', 'Kadidja', 'Laetitia', 'Emmanuella', 'Assita'];
const FIRST_M = ['Koffi', 'Yao', 'Kouassi', 'Moussa', 'Ibrahim', 'Serge', 'Didier', 'Junior', 'Arnaud', 'Kader', 'Konan', 'Lassina', 'Jean-Marc', 'Emmanuel', 'Wilfried', 'Ismaël', 'Franck', 'Hervé', 'Souleymane', 'Brice'];
const LAST = ['KOUAMÉ', 'KONÉ', 'TRAORÉ', "N'GUESSAN", 'COULIBALY', 'YAO', 'OUATTARA', 'BAMBA', 'DIABATÉ', 'KOUADIO', 'KONAN', 'TOURÉ', 'DIALLO', 'AKA', 'ASSI', 'KRA', 'EHUI', 'TANO', 'BROU', 'GNAGNE', 'SANOGO', 'DOSSO', 'AMANI', "N'DRI", 'KOFFI', 'SILUÉ', 'YÉO', 'GOULI', 'ZADI', 'TAPÉ'];

const OPEN_ANSWERS = [
  'Je commence par identifier les données de l’énoncé, puis j’applique la méthode du cours étape par étape. Le résultat obtenu est cohérent avec l’ordre de grandeur attendu.',
  'Premièrement, je pose le problème. Ensuite, je calcule chaque grandeur séparément. Enfin, je conclus en vérifiant mon résultat.',
  'Réponse : je pense que la démarche consiste à utiliser la formule vue en classe. Après calcul, je trouve la valeur demandée mais je ne suis pas sûr de l’unité.',
  'Introduction : le sujet pose une question essentielle. Dans une première partie, j’expose les arguments favorables ; dans une seconde, je nuance. Conclusion : la position la plus juste est intermédiaire.',
  'Je n’ai pas eu le temps de terminer mais voici mon raisonnement : la première étape est correcte, la suite reste à compléter.',
];

(async () => {
  // Garde-fou : les données de démonstration (mots de passe connus) ne doivent jamais aller en production
  if (process.env.NODE_ENV === 'production') {
    console.error('❌ seed.js charge des comptes de démonstration aux mots de passe publics : interdit quand NODE_ENV=production.');
    process.exit(1);
  }
  const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM users');
  if (n > 0) {
    console.log('ℹ️  La base contient déjà des données. Lancez « npm run db:reset » pour tout recréer.');
    process.exit(0);
  }
  console.log('⏳ Peuplement de db_concours…');

  /* ---------------------------- référentiels ---------------------------- */
  const roles = [
    ['admin', 'Administrateur général', 'Configure les sessions, règles, comptes, autorisations, résultats et publications.'],
    ['organisation', "Comité d'organisation", 'Calendrier, inscriptions, centres, convocations, logistique, communications.'],
    ['pedagogie', 'Responsable pédagogique', 'Programmes, barèmes, banques de questions, sujets, règles de départage.'],
    ['correcteur', 'Correcteur / jury', 'Corrige les réponses ouvertes et valide les notes attribuées.'],
    ['etablissement', "Responsable d'établissement", "Administre le dossier de l'école et soumet les candidats."],
    ['surveillant', 'Surveillant de centre', 'Vérifie présence et identité, consigne les incidents de la finale.'],
    ['candidat', 'Élève candidat', 'Consulte ses convocations, passe les épreuves et voit ses résultats.'],
    ['sponsor', 'Partenaire / sponsor', 'Accède aux rapports de visibilité et statistiques agrégées.'],
  ];
  // Référentiels déjà créés par la migration 007 : INSERT IGNORE (aucun doublon)
  await q('INSERT IGNORE INTO roles (code, label, description) VALUES ?', [roles]);
  const roleId = Object.fromEntries((await q('SELECT id, code FROM roles')).map((r) => [r.code, r.id]));

  const REGIONS = ['Abidjan', 'Yamoussoukro', 'Bas-Sassandra', 'Comoé', 'Denguélé', 'Gôh-Djiboua', 'Lacs', 'Lagunes', 'Montagnes', 'Sassandra-Marahoué', 'Savanes', 'Vallée du Bandama', 'Woroba', 'Zanzan'];
  await q('INSERT IGNORE INTO regions (name) VALUES ?', [REGIONS.map((r) => [r])]);
  const regionId = Object.fromEntries((await q('SELECT id, name FROM regions')).map((r) => [r.name, r.id]));

  await q("INSERT IGNORE INTO levels (code, name) VALUES ('3E','3e'), ('TLE','Terminale')");
  const lvl = Object.fromEntries((await q('SELECT id, code FROM levels')).map((r) => [r.code, r.id]));
  await q('INSERT IGNORE INTO series (level_id, code, name) VALUES ?', [[[lvl.TLE, 'A', 'Série A (littéraire)'], [lvl.TLE, 'C', 'Série C (mathématiques)'], [lvl.TLE, 'D', 'Série D (sciences expérimentales)']]]);
  const ser = Object.fromEntries((await q('SELECT id, code FROM series')).map((r) => [r.code, r.id]));

  await q('INSERT IGNORE INTO subjects (code, name, color, icon) VALUES ?', [[
    ['FR', 'Français', '#7C3AED', 'feather-pointed'],
    ['EN', 'Anglais', '#0F9D8A', 'language'],
    ['MATH', 'Mathématiques', '#2563EB', 'square-root-variable'],
    ['PC', 'Physique-Chimie', '#F59E0B', 'flask'],
  ]]);
  const sub = Object.fromEntries((await q('SELECT id, code, name FROM subjects')).map((r) => [r.code, r]));

  /* ---------------------------- comptes de gestion ---------------------------- */
  const mkUser = async (email, pwd, first, last, roleCodes, phone = null) => {
    const r = await q('INSERT INTO users (email, phone, password_hash, first_name, last_name, last_login) VALUES (?,?,?,?,?,?)', [
      email, phone, bcrypt.hashSync(pwd, 10), first, last, addDays(-Math.floor(between(0, 5))),
    ]);
    await q('INSERT INTO user_roles (user_id, role_id) VALUES ?', [roleCodes.map((c) => [r.insertId, roleId[c]])]);
    return r.insertId;
  };
  // Aucun compte administrateur de démonstration : le seul administrateur est le super administrateur du .env
  const orga = await mkUser('organisation@concours.ci', 'Orga@2027', 'Adjoua', "N'GUESSAN", ['organisation'], '+2250700000002');
  const pedago = await mkUser('pedagogie@concours.ci', 'Pedago@2027', 'Kouassi', 'YAO', ['pedagogie'], '+2250700000003');
  const corr1 = await mkUser('correcteur1@concours.ci', 'Jury@2027', 'Mariam', 'TRAORÉ', ['correcteur']);
  const corr2 = await mkUser('correcteur2@concours.ci', 'Jury@2027', 'Serge', 'KOUADIO', ['correcteur']);
  const surv = await mkUser('surveillant@concours.ci', 'Surveil@2027', 'Lassina', 'OUATTARA', ['surveillant']);
  const sponsorUser = await mkUser('sponsor@concours.ci', 'Sponsor@2027', 'Christelle', 'AKA', ['sponsor']);

  /* ---------------------------- édition ---------------------------- */
  const RULES = `RÈGLEMENT DU CONCOURS INTERSCOLAIRE D'EXCELLENCE — ÉDITION 2027 (version 1.0)

Article 1 — Objet
Le concours vise à valoriser l'excellence académique des élèves de 3e et de Terminale de Côte d'Ivoire dans quatre disciplines : Français, Anglais, Mathématiques et Physique-Chimie.

Article 2 — Éligibilité
Le concours est ouvert aux élèves régulièrement inscrits en classe de 3e ou de Terminale dans un établissement reconnu et validé par le comité d'organisation. L'établissement est responsable de la véracité des informations transmises.

Article 3 — Inscription
Chaque candidat est inscrit par son établissement et reçoit un identifiant unique. Pour les mineurs, l'autorisation du responsable légal est obligatoire avant la validation de l'inscription.

Article 4 — Qualifications en ligne
Chaque épreuve est notée sur 100 et se déroule dans une fenêtre horaire publiée. La durée est décomptée par le serveur à partir du démarrage : l'horloge du téléphone ne fait pas foi. Les réponses sont sauvegardées automatiquement ; en cas de coupure, le candidat peut reprendre sa copie tant que le temps imparti n'est pas écoulé. À l'échéance, la copie est soumise automatiquement.

Article 5 — Barème
QCM à réponse unique : points attribués à la bonne réponse, sans pénalité. Réponses ouvertes : barème analytique, correction anonyme par un correcteur habilité, double correction possible et arbitrage en cas d'écart supérieur à 25 % du barème. Une question annulée est neutralisée pour tous les candidats.

Article 6 — Classement et départage
Les classements sont établis par niveau et par discipline. En cas d'égalité : durée de composition la plus courte, puis soumission la plus ancienne. Sont qualifiés pour la finale les 10 premiers de chaque épreuve ayant obtenu au moins 50/100.

Article 7 — Réclamations
Le candidat dispose de 5 jours à compter de la publication des résultats provisoires pour déposer une réclamation motivée. Le jury rend une décision motivée et toute modification est historisée.

Article 8 — Finale
Les finalistes sont convoqués dans un centre officiel. La présence et l'identité sont vérifiées par un surveillant. Le palmarès est proclamé après validation du jury et établissement d'un procès-verbal.

Article 9 — Fraude
Toute tentative de fraude entraîne l'annulation de la copie et peut entraîner l'exclusion du concours.

Article 10 — Données personnelles
Les données collectées sont limitées au strict nécessaire, accessibles aux seules personnes habilitées et ne sont jamais transmises aux partenaires sous forme nominative.`;

  const ed = await q(
    `INSERT INTO editions (name, year, registration_start, registration_end, qualif_start, qualif_end, appeal_days, final_date, finalists_per_exam, qualif_threshold, rules_version, rules_text, status)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'qualification')`,
    ["Concours Interscolaire d'Excellence 2027", 2027, day(addDays(-50)), day(addDays(30)), addDays(-10, 8), addDays(45, 18), 5, day(addDays(100)), 10, 50, '1.0', RULES]
  );
  const EID = ed.insertId;
  await q('INSERT INTO calendar_events (edition_id, step, title, start_date, end_date, description) VALUES ?', [[
    [EID, 1, 'Publication du règlement et ouverture des inscriptions', day(addDays(-50)), day(addDays(30)), 'Les établissements créent leur dossier et inscrivent leurs candidats.'],
    [EID, 2, 'Validation des établissements et des candidats', day(addDays(-40)), day(addDays(32)), 'Contrôle des dossiers et des autorisations parentales.'],
    [EID, 3, 'Qualifications en ligne', day(addDays(-10)), day(addDays(45)), 'Épreuves de 45 à 60 minutes dans des fenêtres horaires publiées.'],
    [EID, 4, 'Correction et résultats provisoires', day(addDays(-6)), day(addDays(55)), 'Correction des questions ouvertes et contrôle des anomalies.'],
    [EID, 5, 'Réclamations et résultats définitifs', day(addDays(-1)), day(addDays(65)), '5 jours pour déposer une réclamation motivée.'],
    [EID, 6, 'Finale nationale en présentiel', day(addDays(100)), day(addDays(101)), 'Dans les centres officiels annoncés.'],
    [EID, 7, 'Proclamation du palmarès et remise des prix', day(addDays(108)), null, 'Cérémonie officielle en présence des partenaires.'],
  ]]);

  /* ---------------------------- établissements ---------------------------- */
  const SCHOOLS = [
    ["Lycée Classique d'Abidjan", 'public', 'Abidjan', 'Cocody', 'Abidjan'],
    ['Lycée Sainte-Marie de Cocody', 'confessionnel', 'Abidjan', 'Cocody', 'Abidjan'],
    ['Groupe Scolaire Les Lauréats', 'prive', 'Abidjan', 'Yopougon', 'Abidjan'],
    ['Lycée Scientifique de Yamoussoukro', 'public', 'Yamoussoukro', 'Yamoussoukro', 'Yamoussoukro'],
    ['Lycée Municipal de Bouaké', 'public', 'Vallée du Bandama', 'Gbêkê', 'Bouaké'],
    ['Collège Moderne de Korhogo', 'public', 'Savanes', 'Poro', 'Korhogo'],
    ['Lycée Moderne de Daloa', 'public', 'Sassandra-Marahoué', 'Haut-Sassandra', 'Daloa'],
    ['Lycée Moderne de San-Pédro', 'public', 'Bas-Sassandra', 'San-Pédro', 'San-Pédro'],
    ['Collège Notre-Dame de Man', 'confessionnel', 'Montagnes', 'Tonkpi', 'Man'],
    ['Lycée Moderne d’Abengourou', 'public', 'Comoé', 'Indénié-Djuablin', 'Abengourou'],
    ['Lycée Moderne de Bondoukou', 'public', 'Zanzan', 'Gontougo', 'Bondoukou'],
    ['Lycée Moderne de Gagnoa', 'public', 'Gôh-Djiboua', 'Gôh', 'Gagnoa'],
    ['Collège Privé Excellence de Dimbokro', 'prive', 'Lacs', "N'Zi", 'Dimbokro'],
  ];
  const schools = [];
  for (const [i, [name, type, region, district, city]] of SCHOOLS.entries()) {
    const status = i === 12 ? 'pending' : 'validated';
    const c = `CI-${region.normalize('NFD').replace(/[̀-ͯ]/g, '').slice(0, 3).toUpperCase()}-${String(i + 1).padStart(4, '0')}`;
    const r = await q(
      `INSERT INTO schools (name, code, type, region_id, district, city, email, phone, principal_name, status, validated_by, validated_at, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [name, c, type, regionId[region], district, city, `contact${i + 1}@ecoles.ci`, `+22527${String(20000000 + i * 1371).slice(0, 8)}`,
        `${pick(['M.', 'Mme'])} ${pick(LAST)} ${pick([...FIRST_M, ...FIRST_F])}`, status, status === 'validated' ? orga : null, status === 'validated' ? addDays(-45 + i) : null, addDays(-48 + i)]
    );
    const email = i === 0 ? 'etablissement@concours.ci' : `directeur.${c.toLowerCase()}@concours.ci`;
    const uid = await mkUser(email, 'Ecole@2027', pick([...FIRST_M, ...FIRST_F]), pick(LAST), ['etablissement']);
    await q('INSERT INTO school_users (user_id, school_id, function_title, valid_from) VALUES (?,?,?,?)', [uid, r.insertId, i === 0 ? 'Censeur, référent du concours' : 'Responsable du concours', day(addDays(-48))]);
    schools.push({ id: r.insertId, status, uid, region });
  }
  // Région administrative (31 régions, migration 006) : déduite du nom de région saisi, sinon du chef-lieu
  await q('UPDATE schools s JOIN admin_regions ar ON ar.name = s.district AND ar.district_id = s.region_id SET s.admin_region_id = ar.id');
  await q('UPDATE schools s JOIN admin_regions ar ON ar.capital = s.city AND ar.district_id = s.region_id SET s.admin_region_id = ar.id WHERE s.admin_region_id IS NULL');

  /* ---------------------------- candidats ---------------------------- */
  const candHash = bcrypt.hashSync('Candidat@2027', 10);
  const counters = { '3E': 0, TLE: 0 };
  const students = [];
  const mkStudent = async ({ school, level, series, gender, first, last, email = null, status = 'verified', consent = true, ability }) => {
    counters[level] += 1;
    const total = counters['3E'] + counters.TLE;
    const number = `27${level === 'TLE' ? 'T' : '3'}${String(total).padStart(5, '0')}`;
    const created = addDays(-Math.floor(between(2, 48)), 9 + Math.floor(rand() * 8));
    const u = await q('INSERT INTO users (email, password_hash, first_name, last_name, created_at) VALUES (?,?,?,?,?)', [email, candHash, first, last, created]);
    await q('INSERT INTO user_roles (user_id, role_id) VALUES (?,?)', [u.insertId, roleId.candidat]);
    const birthYear = NOW.getUTCFullYear() - (level === 'TLE' ? 18 : 15) - Math.floor(rand() * 2);
    const r = await q(
      `INSERT INTO students (user_id, school_id, edition_id, candidate_number, first_name, last_name, birth_date, gender, level_id, series_id, status, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [u.insertId, school.id, EID, number, first, last, `${birthYear}-${String(1 + Math.floor(rand() * 12)).padStart(2, '0')}-${String(1 + Math.floor(rand() * 27)).padStart(2, '0')}`,
        gender, lvl[level], series ? ser[series] : null, status, created]
    );
    await q('INSERT INTO consents (student_id, guardian_name, guardian_phone, info_notice_given, authorization_given, recorded_by, recorded_at) VALUES (?,?,?,?,?,?,?)', [
      r.insertId, `${pick(['M.', 'Mme'])} ${last}`, `+22507${String(Math.floor(rand() * 1e8)).padStart(8, '0')}`, 1, consent ? 1 : 0, school.uid, created,
    ]);
    const st = { id: r.insertId, user_id: u.insertId, level, series, school, status, ability: ability ?? between(0.3, 0.95), number };
    students.push(st);
    return st;
  };

  const validated = schools.filter((s) => s.status === 'validated');
  // Comptes candidats de démonstration
  const demo3 = await mkStudent({ school: validated[0], level: '3E', gender: 'F', first: 'Aya', last: 'KOUAMÉ', email: 'candidat@concours.ci', ability: 0.93 });
  const demoT = await mkStudent({ school: validated[0], level: 'TLE', series: 'C', gender: 'M', first: 'Koffi', last: 'BROU', email: 'candidat.tle@concours.ci', ability: 0.88 });
  for (const s of validated) {
    const size = s.region === 'Abidjan' ? 14 : 9 + Math.floor(rand() * 4);
    for (let i = 0; i < size; i++) {
      const gender = rand() < 0.48 ? 'F' : 'M';
      const level = i % 2 === 0 ? '3E' : 'TLE';
      const r = rand();
      await mkStudent({
        school: s, level, series: level === 'TLE' ? pick(['A', 'C', 'C', 'D', 'D']) : null, gender,
        first: pick(gender === 'F' ? FIRST_F : FIRST_M), last: pick(LAST),
        status: r < 0.06 ? 'pending' : r < 0.08 ? 'rejected' : 'verified', consent: r >= 0.03,
      });
    }
  }

  /* ---------------------------- banque de questions ---------------------------- */
  const qIds = {}; // `${subject}-${level}` => [{id, type, points, choices:[{id,correct}]}]
  for (const item of QUESTIONS) {
    const type = item.type === 'open' ? 'open' : 'mcq';
    const points = type === 'open' ? item.pts || 20 : 8;
    const r = await q(
      `INSERT INTO questions (subject_id, level_id, chapter, competence, difficulty, type, content, expected_answer, explanation, points, status, created_by, validated_by, validated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?, 'validated', ?, ?, ?)`,
      [sub[item.s].id, lvl[item.l], item.ch, item.c, item.d, type, item.q, type === 'open' ? item.exp : null, item.e || null, points, pedago, pedago, addDays(-30)]
    );
    const key = `${item.s}-${item.l}`;
    const entry = { id: r.insertId, type, points, choices: [] };
    if (type === 'mcq') {
      for (const [i, label] of item.o.entries()) {
        const c = await q('INSERT INTO question_choices (question_id, label, is_correct, position) VALUES (?,?,?,?)', [r.insertId, label, i === item.a ? 1 : 0, i + 1]);
        entry.choices.push({ id: c.insertId, correct: i === item.a });
      }
    }
    (qIds[key] ||= []).push(entry);
  }
  // Quelques questions en attente de validation pédagogique
  const drafts = [
    ['MATH', '3E', 'Quel est le PGCD de 84 et 126 ?', ['14', '21', '42', '7'], 2],
    ['FR', 'TLE', 'Quel auteur a écrit « L’Enfant noir » ?', ['Camara Laye', 'Birago Diop', 'Seydou Badian', 'Jean-Marie Adiaffi'], 0],
    ['EN', '3E', 'Choose the correct plural of "child":', ['childs', 'children', 'childrens', 'childes'], 1],
    ['PC', 'TLE', 'La quantité de matière s’exprime en :', ['gramme', 'mole', 'litre', 'mol/L'], 1],
  ];
  for (const [s, l, content, opts, a] of drafts) {
    const r = await q(`INSERT INTO questions (subject_id, level_id, chapter, difficulty, type, content, points, status, created_by) VALUES (?,?,?,?, 'mcq', ?, 8, 'draft', ?)`, [sub[s].id, lvl[l], 'Proposition', 1, content, pedago]);
    await q('INSERT INTO question_choices (question_id, label, is_correct, position) VALUES ?', [opts.map((o, i) => [r.insertId, o, i === a ? 1 : 0, i + 1])]);
  }

  /* ---------------------------- épreuves ---------------------------- */
  // scénario : passé publié définitif / passé provisoire / passé à corriger / passé prêt / ouvert
  const PLAN = [
    { s: 'MATH', l: '3E', start: -9, end: -7, scenario: 'final' },
    { s: 'FR', l: '3E', start: -8, end: -6, scenario: 'provisional' },
    { s: 'MATH', l: 'TLE', start: -5, end: -3, scenario: 'grading' },
    { s: 'PC', l: 'TLE', start: -4, end: -2, scenario: 'ready' },
    { s: 'EN', l: '3E', start: -1, end: 20, scenario: 'open' },
    { s: 'PC', l: '3E', start: -1, end: 21, scenario: 'open' },
    { s: 'FR', l: 'TLE', start: -1, end: 22, scenario: 'open' },
    { s: 'EN', l: 'TLE', start: -1, end: 23, scenario: 'open' },
  ];
  // Terminale : une épreuve par série où la matière est évaluée (config/series.js), classement séparé par série
  const { SUBJECTS_BY_SERIES } = require('../src/config/series');
  const EXPANDED = PLAN.flatMap((p) => (p.l !== 'TLE' ? [p] : Object.keys(SUBJECTS_BY_SERIES).filter((c) => SUBJECTS_BY_SERIES[c].includes(p.s)).map((series) => ({ ...p, series }))));
  const exams = [];
  for (const p of EXPANDED) {
    const isPast = p.end < 0;
    const duration = p.l === 'TLE' ? 60 : 45;
    const r = await q(
      `INSERT INTO exams (edition_id, subject_id, level_id, series_id, phase, title, instructions, duration_minutes, window_start, window_end, max_score, shuffle_questions, status, created_at)
       VALUES (?,?,?,?, 'qualification', ?, ?, ?, ?, ?, 100, 1, ?, ?)`,
      [EID, sub[p.s].id, lvl[p.l], p.series ? ser[p.series] : null, `Qualification ${sub[p.s].name} — ${p.l === 'TLE' ? `Terminale ${p.series}` : '3e'}`,
        `Épreuve individuelle de ${duration} minutes notée sur 100. Les QCM n'ont qu'une seule bonne réponse, sans pénalité. Vos réponses sont sauvegardées automatiquement. Le chronomètre est calculé par le serveur ; à la fin du temps imparti, votre copie est soumise automatiquement. En cas de coupure, reconnectez-vous rapidement : vous reprendrez là où vous vous êtes arrêté.`,
        duration, addDays(p.start, 7, 0), addDays(p.end, 20, 0), isPast ? 'closed' : 'published', addDays(-20)]
    );
    const qs = qIds[`${p.s}-${p.l}`];
    await q('INSERT INTO exam_questions (exam_id, question_id, points, position) VALUES ?', [qs.map((x, i) => [r.insertId, x.id, x.points, i + 1])]);
    exams.push({ ...p, id: r.insertId, duration, qs });
  }
  // Une épreuve de réserve en brouillon (plan de rotation en cas de fuite)
  await q(
    `INSERT INTO exams (edition_id, subject_id, level_id, series_id, phase, title, duration_minutes, window_start, window_end, status) VALUES (?,?,?,?, 'qualification', ?, 60, ?, ?, 'draft')`,
    [EID, sub.MATH.id, lvl.TLE, ser.C, 'Sujet de réserve — Mathématiques Terminale C', addDays(30, 8), addDays(31, 20)]
  );

  /* ---------------------------- copies simulées ---------------------------- */
  const examByKey = (s, l) => exams.find((e) => e.s === s && e.l === l);
  const simulate = async (exam, participation = 0.92) => {
    const pool_ = students.filter((s) => s.level === exam.l && s.status === 'verified' && (!exam.series || s.series === exam.series));
    const attempts = [];
    for (const st of pool_) {
      const isDemo = st === demo3 || st === demoT;
      if (exam.scenario === 'open' && (isDemo || rand() > 0.35)) continue; // épreuves ouvertes : quelques copies seulement
      if (!isDemo && rand() > participation) continue;
      const started = new Date(addDays(exam.start, 8).getTime() + Math.floor(rand() * (exam.scenario === 'open' ? 0.3 : 1.2) * 86400000));
      const deadline = new Date(started.getTime() + exam.duration * 60000);
      const used = Math.floor(between(0.45, 0.98) * exam.duration * 60);
      const submitted = new Date(started.getTime() + used * 1000);
      const order = [...exam.qs].sort(() => rand() - 0.5).map((x) => x.id);
      const a = await q(
        'INSERT INTO attempts (exam_id, student_id, started_at, deadline_at, submitted_at, status, question_order, reconnections, ip_address) VALUES (?,?,?,?,?,?,?,?,?)',
        [exam.id, st.id, started, deadline, submitted, 'submitted', JSON.stringify(order), rand() < 0.1 ? 1 : 0, '41.202.' + Math.floor(rand() * 255) + '.' + Math.floor(rand() * 255)]
      );
      const rows = [];
      for (const qq of exam.qs) {
        if (qq.type === 'mcq') {
          if (rand() < 0.04) continue; // question sans réponse
          const good = rand() < st.ability;
          const choice = good ? qq.choices.find((c) => c.correct) : pick(qq.choices.filter((c) => !c.correct));
          rows.push([a.insertId, qq.id, choice.id, null, submitted]);
        } else {
          rows.push([a.insertId, qq.id, null, pick(OPEN_ANSWERS), submitted]);
        }
      }
      if (rows.length) await q('INSERT INTO answers (attempt_id, question_id, choice_id, text_answer, saved_at) VALUES ?', [rows]);
      attempts.push({ id: a.insertId, st });
    }
    return attempts;
  };

  const grade = async (exam, attempts, { ratio = 1, double = 0 } = {}) => {
    const openQ = exam.qs.find((x) => x.type === 'open');
    for (const a of attempts) {
      if (rand() > ratio) continue;
      const [[ans]] = await pool.query('SELECT id FROM answers WHERE attempt_id = ? AND question_id = ?', [a.id, openQ.id]);
      if (!ans) continue;
      const s1 = Math.round(Math.min(openQ.points, Math.max(0, a.st.ability * openQ.points + between(-3, 3))) * 2) / 2;
      await q('INSERT INTO grading_records (answer_id, grader_id, score, comment, round, validated, locked) VALUES (?,?,?,?,1,1,?)', [
        ans.id, corr1, s1, pick(['Démarche correcte, rédaction à améliorer.', 'Bonne maîtrise de la méthode.', 'Raisonnement incomplet.', 'Très bonne copie, résultat juste et bien justifié.', 'Quelques erreurs de calcul.']), exam.scenario === 'final' ? 1 : 0,
      ]);
      if (rand() < double) {
        const gap = rand() < 0.25 ? between(5, 8) : between(-2, 2);
        const s2 = Math.round(Math.min(openQ.points, Math.max(0, s1 + gap)) * 2) / 2;
        await q('INSERT INTO grading_records (answer_id, grader_id, score, comment, round, validated, locked) VALUES (?,?,?,?,2,1,?)', [ans.id, corr2, s2, 'Double correction.', exam.scenario === 'final' ? 1 : 0]);
        if (Math.abs(s1 - s2) > 0.25 * openQ.points && exam.scenario === 'final') {
          await q('INSERT INTO grading_records (answer_id, grader_id, score, comment, round, validated, locked) VALUES (?,?,?,?,3,1,1)', [ans.id, pedago, Math.round(((s1 + s2) / 2) * 2) / 2, 'Arbitrage du responsable pédagogique.']);
        }
      }
    }
  };

  const computeAll = async (attempts) => transaction(async (conn) => {
    for (const a of attempts) await computeResult(conn, a.id);
  });

  const all = {};
  for (const exam of exams) {
    all[exam.id] = await simulate(exam);
    if (exam.scenario === 'final') await grade(exam, all[exam.id], { double: 0.35 });
    if (exam.scenario === 'provisional' || exam.scenario === 'ready') await grade(exam, all[exam.id], { double: 0.15 });
    if (exam.scenario === 'grading') await grade(exam, all[exam.id], { ratio: 0.55 });
    await computeAll(all[exam.id]);
  }
  // Une copie en cours sur une épreuve ouverte (composition en direct)
  const live = students.find((s) => s.level === '3E' && s.status === 'verified' && s !== demo3 && !all[examByKey('EN', '3E').id].some((a) => a.st === s));
  if (live) {
    const ex = examByKey('EN', '3E');
    await q('INSERT INTO attempts (exam_id, student_id, started_at, deadline_at, status, question_order) VALUES (?,?,?,?, "in_progress", ?)', [
      ex.id, live.id, new Date(NOW.getTime() - 10 * 60000), new Date(NOW.getTime() + 35 * 60000), JSON.stringify(ex.qs.map((x) => x.id)),
    ]);
  }

  /* ---------------------------- cas de démonstration : anomalies, reprise, temps majoré ---------------------------- */
  // Épreuve « Mathématiques Terminale » (non publiée) : on y place des situations à examiner
  {
    const mt = examByKey('MATH', 'TLE');
    const list = all[mt.id].filter((a) => a.st !== demoT);
    const mcqs = mt.qs.filter((x) => x.type === 'mcq');
    // 1) Deux copies aux mauvaises réponses identiques (indice de copiage)
    const [a1, a2, fast, incid] = list;
    for (const qq of mcqs.slice(0, 6)) {
      const wrongChoice = qq.choices.find((c) => !c.correct);
      for (const a of [a1, a2]) {
        await q('INSERT INTO answers (attempt_id, question_id, choice_id) VALUES (?,?,?) ON DUPLICATE KEY UPDATE choice_id = VALUES(choice_id)', [a.id, qq.id, wrongChoice.id]);
      }
    }
    // 2) Copie rendue en 8 minutes avec toutes les réponses justes
    for (const qq of mcqs) {
      await q('INSERT INTO answers (attempt_id, question_id, choice_id) VALUES (?,?,?) ON DUPLICATE KEY UPDATE choice_id = VALUES(choice_id)', [fast.id, qq.id, qq.choices.find((c) => c.correct).id]);
    }
    await q('UPDATE attempts SET started_at = DATE_SUB(submitted_at, INTERVAL 8 MINUTE) WHERE id = ?', [fast.id]);
    await computeAll([a1, a2, fast]);
    // 3) Incident de coupure signalé par un candidat : la reprise encadrée est possible (épreuve non publiée)
    await q('INSERT INTO incidents (attempt_id, student_id, category, description, status, reported_by, created_at) VALUES (?,?,?,?,?,?,?)', [
      incid.id, incid.st.id, 'technique', 'Panne de courant générale au lycée à la 20e minute ; copie soumise automatiquement avant que je puisse terminer.', 'open', incid.st.user_id, addDays(-4, 9),
    ]);
    // 4) Candidat bénéficiant d'un tiers-temps (adaptation raisonnable)
    const tiers = students.find((x) => x.level === '3E' && x.status === 'verified' && x !== demo3);
    if (tiers) await q("UPDATE students SET extra_time_pct = 33, special_needs = 'Dyslexie : tiers-temps accordé' WHERE id = ?", [tiers.id]);
  }

  /* ---------------------------- publication des résultats ---------------------------- */
  const m3 = examByKey('MATH', '3E');
  const f3 = examByKey('FR', '3E');
  await q("UPDATE exams SET results_published = 1, results_published_at = ?, results_final = 1 WHERE id = ?", [addDays(-6, 10), m3.id]);
  await q("UPDATE results SET status = 'final' WHERE exam_id = ?", [m3.id]);
  await q("UPDATE exams SET results_published = 1, results_published_at = ? WHERE id = ?", [addDays(-1, 10), f3.id]);
  await q("UPDATE results SET status = 'validated' WHERE exam_id = ?", [f3.id]);

  /* ---------------------------- classements ---------------------------- */
  const RULE = 'Score décroissant, puis durée de composition croissante, puis soumission la plus ancienne';
  const rankExam = async (exam, scope = 'national') => {
    const rows = await q(
      `SELECT r.student_id, r.score, rg.name AS region FROM results r JOIN attempts a ON a.id = r.attempt_id
         JOIN students st ON st.id = r.student_id JOIN schools sc ON sc.id = st.school_id JOIN regions rg ON rg.id = sc.region_id
        WHERE r.exam_id = ? ORDER BY r.score DESC, r.duration_seconds ASC, a.submitted_at ASC`, [exam.id]);
    const groups = scope === 'national' ? { '': rows } : rows.reduce((g, r) => ((g[r.region] ||= []).push(r), g), {});
    const ids = [];
    for (const [value, list] of Object.entries(groups)) {
      const rk = await q(`INSERT INTO rankings (edition_id, exam_id, scope, scope_value, rule, version, status, created_by, published_by, published_at) VALUES (?,?,?,?,?,1,'published',?,?,?)`, [
        EID, exam.id, scope, value || null, RULE, orga, orga, addDays(-1, 12),
      ]);
      await q('INSERT INTO ranking_entries (ranking_id, student_id, position, score, qualified) VALUES ?', [
        list.map((x, i) => [rk.insertId, x.student_id, i + 1, x.score, scope === 'national' && i < 10 && x.score >= 50 ? 1 : 0]),
      ]);
      ids.push(rk.insertId);
    }
    return ids;
  };
  const [rkM3] = await rankExam(m3);
  await rankExam(m3, 'region');
  await rankExam(f3);

  /* ---------------------------- finale ---------------------------- */
  await q('INSERT INTO venues (name, city, region_id, address, capacity) VALUES ?', [[
    ['Centre national des examens — Plateau', 'Abidjan', regionId.Abidjan, 'Boulevard de la République, Plateau', 300],
    ['Centre régional des examens de Yamoussoukro', 'Yamoussoukro', regionId.Yamoussoukro, 'Quartier Habitat', 200],
    ['Centre régional des examens de Bouaké', 'Bouaké', regionId['Vallée du Bandama'], 'Quartier Commerce', 250],
  ]]);
  const [venue] = await q('SELECT id FROM venues ORDER BY id LIMIT 1');
  const fe = await q(
    'INSERT INTO final_events (edition_id, venue_id, subject_id, level_id, event_date, start_time, end_time, instructions) VALUES (?,?,?,?,?,?,?,?)',
    [EID, venue.id, sub.MATH.id, lvl['3E'], day(addDays(100)), '08:00', '11:00', 'Présentez-vous 45 minutes avant le début muni(e) de votre convocation et de votre carte scolaire. Calculatrice non programmable autorisée. Téléphones interdits en salle.']
  );
  await q('INSERT INTO final_events (edition_id, venue_id, subject_id, level_id, event_date, start_time, end_time, instructions) VALUES (?,?,?,?,?,?,?,?)', [
    EID, venue.id, sub.FR.id, lvl['3E'], day(addDays(100)), '14:00', '17:00', 'Présentez-vous 45 minutes avant le début muni(e) de votre convocation et de votre carte scolaire.',
  ]);
  const qualified = await q('SELECT re.student_id, st.user_id, re.position FROM ranking_entries re JOIN students st ON st.id = re.student_id WHERE re.ranking_id = ? AND re.qualified = 1 ORDER BY re.position', [rkM3]);
  for (const [i, x] of qualified.entries()) {
    await q('INSERT INTO convocations (final_event_id, student_id, code, seat_number) VALUES (?,?,?,?)', [fe.insertId, x.student_id, `CONV-${code()}`, String(i + 1).padStart(3, '0')]);
  }

  /* ---------------------------- certificats & récompenses ---------------------------- */
  const m3results = await q('SELECT r.student_id FROM results r WHERE r.exam_id = ?', [m3.id]);
  for (const r of m3results) {
    const qx = qualified.find((x) => x.student_id === r.student_id);
    const type = qx ? (qx.position <= 3 ? 'laureat' : 'finaliste') : 'participation';
    const mention = qx ? (qx.position <= 3 ? `Lauréat(e) — ${qx.position}${qx.position === 1 ? 'er' : 'e'} rang national` : `Finaliste — ${qx.position}e rang national`) : 'Participation aux qualifications';
    await q('INSERT INTO certificates (student_id, edition_id, exam_id, type, reference, mention, issued_by, issued_at) VALUES (?,?,?,?,?,?,?,?)', [r.student_id, EID, m3.id, type, ref(), mention, orga, addDays(-5)]);
  }

  /* ---------------------------- partenaires ---------------------------- */
  // Partenaires potentiels fournis par le porteur du projet (logos servis par le site web : /images/partners/…).
  // Les partenaires fictifs initiaux (Fondation Savoir Pour Tous, Académie des Sciences Juniors,
  // Cercle des Lettres Ivoiriennes, Éburnie Télécom) ont été retirés à la demande du porteur.
  await q('INSERT INTO sponsors (name, tier, subject_id, logo_url, website, contact_name, contact_email, commitment, amount_fcfa, in_kind, visibility, status, user_id) VALUES ?', [[
    ['OliTech', 'technique', null, '/images/partners/olitech.png', null, 'Responsable OliTech', null, 'Partenaire technique : développement et accompagnement numérique de la plateforme', 0, 'Conception et maintenance de la plateforme', 'Logo sur le site, l’application et les supports de la finale', 'signed', sponsorUser],
    ['Association des Étudiants d’Assoumoukro (AEA)', 'institutionnel', null, '/images/partners/aea.jpg', null, 'Bureau de l’AEA', null, 'Mobilisation des établissements et appui logistique lors de la finale', 0, 'Bénévoles et encadrement', 'Logo sur le site et mention lors de la cérémonie', 'signed', null],
  ]]);
  const [mainSponsor] = await q("SELECT id FROM sponsors WHERE name = 'OliTech' LIMIT 1");
  for (const x of qualified.slice(0, 3)) {
    await q('INSERT INTO awards (edition_id, student_id, type, title, rank_obtained, sponsor_id) VALUES (?,?,?,?,?,?)', [EID, x.student_id, 'prix', `Prix de la meilleure qualification — Mathématiques 3e (${x.position}${x.position === 1 ? 'er' : 'e'})`, x.position, mainSponsor.id]);
  }

  /* ---------------------------- réclamations ---------------------------- */
  const f3res = await q('SELECT r.id, r.student_id, r.score FROM results r WHERE r.exam_id = ? ORDER BY r.score LIMIT 6', [f3.id]);
  for (const r of f3res.slice(0, 2)) {
    await q('INSERT INTO appeals (student_id, result_id, reason, score_before, created_at) VALUES (?,?,?,?,?)', [r.student_id, r.id,
      'Je conteste la note de ma réponse rédigée : j’ai bien présenté deux arguments illustrés d’exemples comme demandé et ma note me semble sous-évaluée. Je demande une seconde lecture de ma copie.', r.score, addDays(0, 8)]);
  }
  const m3low = await q('SELECT r.id, r.student_id, r.score FROM results r WHERE r.exam_id = ? ORDER BY r.score LIMIT 1', [m3.id]);
  if (m3low[0]) {
    await q('INSERT INTO appeals (student_id, result_id, reason, status, decision, score_before, score_after, decided_by, decided_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', [
      m3low[0].student_id, m3low[0].id, 'Je pense qu’une de mes réponses au QCM a mal été enregistrée car j’ai eu une coupure de connexion pendant l’épreuve.',
      'rejected', 'Après vérification du journal de sauvegarde, la réponse enregistrée est bien celle transmise par le candidat avant la coupure. La note est maintenue.', m3low[0].score, m3low[0].score, pedago, addDays(-3), addDays(-5),
    ]);
  }

  /* ---------------------------- incidents ---------------------------- */
  const someAttempt = all[f3.id][3];
  if (someAttempt) {
    await q('INSERT INTO incidents (attempt_id, student_id, category, description, status, reported_by, created_at) VALUES (?,?,?,?,?,?,?)', [
      someAttempt.id, someAttempt.st.id, 'technique', 'Coupure électrique dans le quartier pendant 10 minutes, reconnexion depuis un autre téléphone.', 'open', someAttempt.st.user_id, addDays(-7),
    ]);
  }
  await q('INSERT INTO incidents (category, description, decision, status, reported_by, created_at) VALUES (?,?,?,?,?,?)', [
    'technique', 'Lenteurs signalées par plusieurs établissements de la région des Savanes entre 10 h et 10 h 20.', 'Fenêtre prolongée de 20 minutes pour les candidats concernés, après vérification des journaux.', 'resolved', orga, addDays(-8),
  ]);

  /* ---------------------------- contenus du site ---------------------------- */
  const NEWS = [
    ['Lancement officiel de la 1re édition du Concours Interscolaire d’Excellence', 'Annonce', 'Les inscriptions sont ouvertes pour les élèves de 3e et de Terminale de toutes les régions du pays.',
      'Le comité d’organisation a le plaisir d’annoncer le lancement officiel de la première édition du Concours Interscolaire d’Excellence. Ouvert aux élèves de 3e et de Terminale, le concours couvre quatre disciplines : Français, Anglais, Mathématiques et Physique-Chimie.\n\nLes établissements peuvent dès à présent créer leur dossier sur la plateforme, puis inscrire leurs candidats. Les qualifications se déroulent en ligne, sur smartphone ou ordinateur, et les meilleurs candidats seront convoqués à une grande finale en présentiel.', -40],
    ['Qualifications en ligne : mode d’emploi pour les candidats', 'Conseils', 'Chronomètre, sauvegarde automatique, reprise après coupure : tout ce qu’il faut savoir avant de composer.',
      'Chaque épreuve dure entre 45 et 60 minutes et doit être commencée dans la fenêtre horaire publiée. Le chronomètre est calculé par le serveur : même si votre téléphone s’éteint, le temps continue de s’écouler.\n\nVos réponses sont sauvegardées automatiquement à chaque modification. En cas de coupure, reconnectez-vous rapidement : vous retrouverez votre copie à l’endroit exact où vous l’avez laissée. À la fin du temps imparti, la copie est soumise automatiquement.', -12],
    ['Résultats provisoires de Français 3e publiés', 'Résultats', 'Les candidats disposent de 5 jours pour déposer une éventuelle réclamation motivée.',
      'Les résultats provisoires de l’épreuve de Français (3e) sont disponibles dans l’espace candidat. Conformément au règlement, une période de réclamation de 5 jours est ouverte. Toute réclamation doit être motivée ; le jury rendra une décision écrite.', -1],
    ['OliTech et l’AEA rejoignent l’aventure', 'Partenaires', 'Deux premiers partenaires s’engagent aux côtés du concours : OliTech et l’Association des Étudiants d’Assoumoukro.',
      'Nous remercions OliTech, partenaire technique de la plateforme, ainsi que l’Association des Étudiants d’Assoumoukro (AEA), qui accompagnera la mobilisation des établissements et la logistique de la finale. Conformément au règlement, aucun partenaire n’intervient dans la notation ni dans la sélection des finalistes.', -20],
  ];
  for (const [title, category, excerpt, content, d] of NEWS) {
    const slug = title.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    await q("INSERT INTO news (title, slug, excerpt, content, category, status, published_at, author_id) VALUES (?,?,?,?,?, 'published', ?, ?)", [title, slug, excerpt, content, category, addDays(d, 9), orga]);
  }
  await q('INSERT INTO faqs (question, answer, position) VALUES ?', [[
    ['Qui peut participer au concours ?', 'Les élèves régulièrement inscrits en classe de 3e ou de Terminale dans un établissement validé par le comité d’organisation, dans toutes les régions de Côte d’Ivoire.', 1],
    ['L’inscription est-elle payante ?', 'Non. Le concours est financé par des partenaires et mécènes ; aucun frais n’est demandé aux candidats.', 2],
    ['Comment un élève s’inscrit-il ?', 'C’est l’établissement qui inscrit ses candidats sur la plateforme. Chaque candidat reçoit un numéro unique et un mot de passe provisoire pour se connecter.', 3],
    ['Que se passe-t-il en cas de coupure internet pendant l’épreuve ?', 'Vos réponses sont sauvegardées en continu. Reconnectez-vous rapidement pour reprendre votre copie ; le temps est décompté par le serveur. Signalez l’incident depuis l’écran de l’épreuve.', 4],
    ['Comment sont départagés les ex æquo ?', 'Par la durée de composition la plus courte, puis par l’heure de soumission la plus ancienne. Ces règles sont publiées dans le règlement.', 5],
    ['Comment vérifier l’authenticité d’un certificat ?', 'Chaque certificat porte une référence unique. Saisissez-la dans la rubrique « Vérifier un certificat » du site.', 6],
  ]]);

  /* ---------------------------- avis / feedbacks ---------------------------- */
  await q('INSERT INTO feedbacks (user_id, author_name, author_role, category, rating, message, status, reply, moderated_by, moderated_at, source, created_at) VALUES ?', [[
    [demo3.user_id, 'Aya K.', 'Candidat — 3e', 'epreuves', 5, 'La plateforme est très simple à utiliser. Même avec une coupure de connexion, j’ai retrouvé toutes mes réponses en me reconnectant !', 'approved', null, orga, addDays(-4), 'mobile', addDays(-5)],
    [schools[0].uid, 'Responsable L.', 'Établissement — Lycée Classique d’Abidjan', 'organisation', 5, 'L’inscription de nos élèves s’est faite en quelques minutes et le suivi des résultats est très clair. Bravo à l’équipe d’organisation.', 'approved', 'Merci pour votre confiance et votre mobilisation !', orga, addDays(-3), 'web', addDays(-6)],
    [demoT.user_id, 'Koffi B.', 'Candidat — Terminale C', 'plateforme', 4, 'Le chronomètre et la sauvegarde automatique rassurent beaucoup. J’aimerais pouvoir revoir les corrections après les résultats.', 'approved', 'Bonne suggestion : les explications seront affichées après la publication définitive.', orga, addDays(-2), 'web', addDays(-3)],
    [null, 'Parent d’élève', 'Visiteur', 'organisation', 5, 'Une belle initiative pour motiver nos enfants. Merci de valoriser l’excellence dans toutes les régions.', 'approved', null, orga, addDays(-1), 'web', addDays(-2)],
    [null, 'Mme Touré', 'Visiteur', 'suggestion', 4, 'Serait-il possible d’ajouter des annales des années précédentes pour aider les élèves à se préparer ?', 'pending', null, null, null, 'web', addDays(0)],
    [null, 'Anonyme', 'Visiteur', 'plateforme', 2, 'Le site était un peu lent dans ma région au moment de l’épreuve.', 'pending', null, null, null, 'mobile', addDays(0)],
  ]]);

  /* ---------------------------- notifications ---------------------------- */
  const notifRows = [
    [demo3.user_id, 'registration', 'Inscription validée', 'Votre inscription au concours est validée. Bonne préparation !', addDays(-30)],
    [demo3.user_id, 'result', 'Résultats définitifs', 'Les résultats définitifs de « Qualification Mathématiques — 3e » sont publiés.', addDays(-6)],
    [demo3.user_id, 'qualification', 'Félicitations, vous êtes qualifiée !', 'Vous faites partie des finalistes en Mathématiques. Votre convocation est disponible.', addDays(-1)],
    [demo3.user_id, 'exam', 'Nouvelle épreuve programmée', 'Qualification Anglais — 3e est ouverte. Durée 45 min.', addDays(-1)],
    [demoT.user_id, 'exam', 'Nouvelle épreuve programmée', 'Qualification Français — Terminale est ouverte. Durée 60 min.', addDays(-1)],
    [orga, 'school', 'Nouvel établissement inscrit', 'Collège Privé Excellence de Dimbokro attend une validation.', addDays(-35)],
    [orga, 'appeal', 'Nouvelle réclamation', 'Réclamation déposée sur « Qualification Français — 3e ».', addDays(0)],
    [pedago, 'appeal', 'Nouvelle réclamation', 'Réclamation déposée sur « Qualification Français — 3e ».', addDays(0)],
  ];
  await q('INSERT INTO notifications (user_id, type, title, body, created_at) VALUES ?', [notifRows]);

  await q('INSERT INTO audit_logs (user_id, action, target_type, target_id, meta, created_at) VALUES ?', [[
    [orga, 'results.publish_final', 'exam', String(m3.id), null, addDays(-6, 10)],
    [orga, 'ranking.publish', 'exam', String(m3.id), JSON.stringify({ scope: 'national' }), addDays(-1, 12)],
    [orga, 'results.publish_provisional', 'exam', String(f3.id), null, addDays(-1, 10)],
    [pedago, 'appeal.decide', 'appeal', '3', JSON.stringify({ status: 'rejected' }), addDays(-3)],
  ]]);

  // Compte super administrateur défini dans .env (jamais dans le code)
  const sa = await ensureSuperAdmin(pool);

  const [[c1]] = await pool.query('SELECT COUNT(*) AS n FROM students');
  const [[c2]] = await pool.query('SELECT COUNT(*) AS n FROM attempts');
  console.log(`✅ Données créées : ${SCHOOLS.length} établissements, ${c1.n} candidats, ${QUESTIONS.length + drafts.length} questions, ${exams.length + 1} épreuves, ${c2.n} copies.`);
  console.log(`
  ${sa ? `Super administrateur : ${sa.email} (mot de passe défini dans .env)
` : ''}
  Comptes de démonstration :
    Comité d'organisation  organisation@concours.ci     Orga@2027
    Resp. pédagogique      pedagogie@concours.ci        Pedago@2027
    Correcteurs            correcteur1@concours.ci      Jury@2027   (et correcteur2@)
    Surveillant            surveillant@concours.ci      Surveil@2027
    Partenaire             sponsor@concours.ci          Sponsor@2027
    Établissement          etablissement@concours.ci    Ecole@2027
    Candidat 3e            candidat@concours.ci         Candidat@2027  (ou n° ${demo3.number})
    Candidat Terminale C   candidat.tle@concours.ci     Candidat@2027  (ou n° ${demoT.number})
  `);
  await pool.end();
})().catch(async (e) => {
  console.error('❌', e);
  await pool.end();
  process.exit(1);
});
