/**
 * Tests d'acceptation de l'API (cahier des charges §10) — exécutés sur la base ISOLÉE db_concours_test
 * par « npm test » (voir test/run.js). L'application est démarrée dans le processus sur un port libre.
 */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const app = require('../src/app');
const { pool } = require('../src/config/db');
const totp = require('../src/utils/totp');

let server;
let B;

// Appel HTTP : renvoie { status, body, headers }
async function call(method, path, token, body) {
  const r = await fetch(B + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const type = r.headers.get('content-type') || '';
  const data = type.includes('json') ? await r.json() : await r.text();
  return { status: r.status, body: data, headers: r.headers };
}
const login = async (identifier, password) => (await call('POST', '/auth/login', null, { identifier, password })).body.token;
const q = async (sql, params) => (await pool.query(sql, params))[0];

before(async () => {
  assert.equal(process.env.DB_NAME, 'db_concours_test', 'les tests doivent tourner sur la base de test');
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  B = `http://127.0.0.1:${server.address().port}/api/v1`;
});
after(async () => { server.close(); await pool.end(); });

/* ------------------------------------------------------------------ */
describe('Authentification et sécurité (§8)', () => {
  test('connexion par numéro de candidat', async () => {
    const r = await call('POST', '/auth/login', null, { identifier: '27300001', password: 'Candidat@2027' });
    assert.equal(r.status, 200);
    assert.ok(r.body.user.roles.includes('candidat'));
  });

  test('mauvais mot de passe refusé, compte verrouillé après 5 échecs', async () => {
    for (let i = 0; i < 5; i++) {
      const r = await call('POST', '/auth/login', null, { identifier: 'surveillant@concours.ci', password: 'faux' });
      assert.equal(r.status, 401);
    }
    const r = await call('POST', '/auth/login', null, { identifier: 'surveillant@concours.ci', password: 'Surveil@2027' });
    assert.equal(r.status, 401, 'même le bon mot de passe est refusé pendant le verrouillage');
    assert.match(r.body.error, /verrouillé/);
  });

  test('double authentification : configuration, activation puis code exigé à la connexion', async () => {
    const t = await login('correcteur2@concours.ci', 'Jury@2027');
    const setup = await call('POST', '/auth/2fa/setup', t);
    assert.equal(setup.status, 200);
    assert.match(setup.body.otpauth_url, /^otpauth:\/\/totp\//);
    const now = () => totp.codeAt(setup.body.secret, Math.floor(Date.now() / 30000));
    assert.equal((await call('POST', '/auth/2fa/enable', t, { code: '000000' })).status, 400);
    assert.equal((await call('POST', '/auth/2fa/enable', t, { code: now() })).status, 200);
    // La connexion demande maintenant le code
    const step1 = await call('POST', '/auth/login', null, { identifier: 'correcteur2@concours.ci', password: 'Jury@2027' });
    assert.equal(step1.body.mfa_required, true);
    assert.equal(step1.body.token, undefined, 'aucun jeton de session sans le code');
    assert.equal((await call('POST', '/auth/mfa', null, { mfa_token: step1.body.mfa_token, code: '123456' })).status, 401);
    const step2 = await call('POST', '/auth/mfa', null, { mfa_token: step1.body.mfa_token, code: now() });
    assert.equal(step2.status, 200);
    assert.ok(step2.body.token);
  });

  test('contrôle des rôles : un candidat ne voit pas la banque de questions', async () => {
    const t = await login('candidat@concours.ci', 'Candidat@2027');
    assert.equal((await call('GET', '/questions', t)).status, 403);
    assert.equal((await call('GET', '/admin/audit', t)).status, 403);
  });

  test('accès sans jeton refusé', async () => {
    assert.equal((await call('GET', '/dashboard')).status, 401);
  });
});

/* ------------------------------------------------------------------ */
describe('Passation des épreuves (M06, §10 intégrité)', () => {
  let t;
  let examId;
  let attemptId;

  before(async () => {
    t = await login('candidat@concours.ci', 'Candidat@2027');
    const exams = (await call('GET', '/exams', t)).body;
    examId = exams.find((e) => e.can_start).id;
  });

  test('démarrage : minuterie calculée par le serveur', async () => {
    const r = await call('POST', '/attempts/start', t, { exam_id: examId, accept_rules: true });
    assert.equal(r.status, 201);
    attemptId = r.body.attempt_id;
    const a = (await call('GET', `/attempts/${attemptId}`, t)).body;
    assert.ok(a.remaining_seconds > 0 && a.remaining_seconds <= 45 * 60);
  });

  test('les bonnes réponses ne sont jamais envoyées au candidat', async () => {
    const r = await call('GET', `/attempts/${attemptId}`, t);
    assert.ok(!JSON.stringify(r.body).includes('is_correct'));
    assert.ok(!JSON.stringify(r.body).includes('expected_answer'));
  });

  test('ordre des choix propre au candidat et stable entre deux chargements', async () => {
    const a = (await call('GET', `/attempts/${attemptId}`, t)).body;
    const b = (await call('GET', `/attempts/${attemptId}`, t)).body;
    assert.deepEqual(a.questions.map((x) => x.choices.map((c) => c.id)), b.questions.map((x) => x.choices.map((c) => c.id)));
    const [row] = await q('SELECT choice_order FROM attempts WHERE id = ?', [attemptId]);
    assert.ok(row.choice_order, 'ordre des choix enregistré');
  });

  test('sauvegarde, reprise et soumission idempotente', async () => {
    const a = (await call('GET', `/attempts/${attemptId}`, t)).body;
    const answers = a.questions.map((x) => (x.type === 'mcq' ? { question_id: x.id, choice_id: x.choices[0].id } : { question_id: x.id, text_answer: 'Réponse.' }));
    assert.equal((await call('PUT', `/attempts/${attemptId}/answers`, t, { answers })).body.saved, answers.length);
    const resume = await call('POST', '/attempts/start', t, { exam_id: examId, accept_rules: true });
    assert.equal(resume.body.resumed, true);
    assert.equal(resume.body.attempt_id, attemptId);
    assert.equal((await call('POST', `/attempts/${attemptId}/submit`, t)).body.already_submitted, false);
    assert.equal((await call('POST', `/attempts/${attemptId}/submit`, t)).body.already_submitted, true);
    const [{ n }] = await q('SELECT COUNT(*) AS n FROM results WHERE attempt_id = ?', [attemptId]);
    assert.equal(n, 1, 'un seul résultat');
  });

  test('aucune modification après la soumission', async () => {
    const r = await call('PUT', `/attempts/${attemptId}/answers`, t, { answers: [{ question_id: 1, choice_id: null }] });
    assert.equal(r.status, 409);
  });

  test('temps majoré (adaptations raisonnables §5.3)', async () => {
    const orga = await login('organisation@concours.ci', 'Orga@2027');
    // Candidat de 3e vérifié qui n'a pas encore composé l'épreuve ouverte
    const [st] = await q(
      `SELECT st.id, st.candidate_number FROM students st WHERE st.status = 'verified' AND st.level_id = 1
          AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.student_id = st.id AND a.exam_id = ?) LIMIT 1`, [examId]
    );
    assert.equal((await call('PUT', `/students/${st.id}`, orga, { extra_time_pct: 50 })).status, 200);
    const ts = await login(st.candidate_number, 'Candidat@2027');
    const r = await call('POST', '/attempts/start', ts, { exam_id: examId, accept_rules: true });
    const a = (await call('GET', `/attempts/${r.body.attempt_id}`, ts)).body;
    assert.ok(a.remaining_seconds > 45 * 60 + 20 * 60, `45 min + 50 % ≈ 67 min (reçu ${Math.round(a.remaining_seconds / 60)} min)`);
  });
});

/* ------------------------------------------------------------------ */
describe('Modifications partielles : aucun champ non envoyé n’est écrasé', () => {
  test('modifier le règlement ne remet pas l’édition en brouillon', async () => {
    const orga = await login('organisation@concours.ci', 'Orga@2027');
    const [before1] = await q('SELECT status, appeal_days, finalists_per_exam FROM editions WHERE id = 1');
    assert.equal((await call('PUT', '/editions/1', orga, { rules_version: '1.1' })).status, 200);
    const [after1] = await q('SELECT status, appeal_days, finalists_per_exam, rules_version FROM editions WHERE id = 1');
    assert.equal(after1.status, before1.status);
    assert.equal(after1.appeal_days, before1.appeal_days);
    assert.equal(after1.finalists_per_exam, before1.finalists_per_exam);
    assert.equal(after1.rules_version, '1.1');
  });

  test('modifier le nom d’un candidat ne retire pas l’autorisation parentale', async () => {
    const orga = await login('organisation@concours.ci', 'Orga@2027');
    const [st] = await q('SELECT st.id FROM students st JOIN consents c ON c.student_id = st.id WHERE c.authorization_given = 1 LIMIT 1');
    assert.equal((await call('PUT', `/students/${st.id}`, orga, { first_name: 'Prénom' })).status, 200);
    const [c] = await q('SELECT authorization_given FROM consents WHERE student_id = ?', [st.id]);
    assert.equal(c.authorization_given, 1);
  });
});

/* ------------------------------------------------------------------ */
describe('Résultats, réouverture, anomalies, classements (M07-M09, §13)', () => {
  let orga;
  before(async () => { orga = await login('organisation@concours.ci', 'Orga@2027'); });

  test('réouverture encadrée d’une copie soumise (épreuve non publiée)', async () => {
    const [a] = await q(`SELECT a.id FROM attempts a JOIN exams e ON e.id = a.exam_id WHERE e.results_published = 0 AND a.submitted_at IS NOT NULL LIMIT 1`);
    assert.equal((await call('POST', `/admin/attempts/${a.id}/reopen`, orga, { minutes: 10, reason: 'court' })).status, 400, 'motif trop court refusé');
    const r = await call('POST', `/admin/attempts/${a.id}/reopen`, orga, { minutes: 10, reason: 'Coupure électrique attestée par le chef d’établissement' });
    assert.equal(r.status, 200);
    const [row] = await q('SELECT status, submitted_at, reopen_count FROM attempts WHERE id = ?', [a.id]);
    assert.equal(row.status, 'in_progress');
    assert.equal(row.submitted_at, null);
    assert.equal(row.reopen_count, 1);
    const [log] = await q(`SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'attempt.reopen' AND target_id = ?`, [String(a.id)]);
    assert.equal(log.n, 1, 'réouverture journalisée');
  });

  test('réouverture interdite quand les résultats sont publiés', async () => {
    const [a] = await q(`SELECT a.id FROM attempts a JOIN exams e ON e.id = a.exam_id WHERE e.results_published = 1 LIMIT 1`);
    assert.equal((await call('POST', `/admin/attempts/${a.id}/reopen`, orga, { minutes: 10, reason: 'Coupure électrique attestée' })).status, 403);
  });

  test('analyse des anomalies', async () => {
    const r = await call('GET', '/admin/anomalies?exam_id=1', orga);
    assert.equal(r.status, 200);
    assert.ok(r.body.analysed > 0);
    assert.ok(Array.isArray(r.body.anomalies));
  });

  test('classement des établissements : 3 participants minimum', async () => {
    const r = await call('GET', '/rankings/schools?exam_id=1', orga);
    assert.equal(r.status, 200);
    for (const s of r.body.data) {
      if (s.participants < 3) assert.equal(s.position, null);
      else assert.ok(s.position >= 1);
    }
  });

  test('copie corrigée : disponible après résultats définitifs, refusée avant', async () => {
    const t = await login('candidat@concours.ci', 'Candidat@2027');
    const mine = (await call('GET', '/results/mine', t)).body;
    const fin = mine.find((r) => r.results_final);
    const prov = mine.find((r) => !r.results_final);
    const ok = await call('GET', `/results/${fin.id}/review`, t);
    assert.equal(ok.status, 200);
    assert.ok(ok.body.items.some((i) => i.choices.some((c) => c.correct)), 'bonne réponse révélée');
    assert.equal((await call('GET', `/results/${prov.id}/review`, t)).status, 403);
  });

  test('un candidat ne peut pas consulter la copie d’un autre', async () => {
    const t = await login('candidat@concours.ci', 'Candidat@2027');
    const [other] = await q(`SELECT r.id FROM results r JOIN students st ON st.id = r.student_id WHERE st.candidate_number <> '27300001' LIMIT 1`);
    assert.equal((await call('GET', `/results/${other.id}/review`, t)).status, 404);
  });
});

/* ------------------------------------------------------------------ */
describe('Documents et exports (M10, M11, M14)', () => {
  test('convocation PDF pour le candidat, refusée à un autre candidat', async () => {
    const t = await login('candidat@concours.ci', 'Candidat@2027');
    const [conv] = (await call('GET', '/finals/my-convocations', t)).body;
    const r = await fetch(`${B}/finals/convocations/${conv.code}/pdf`, { headers: { Authorization: `Bearer ${t}` } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/pdf');
    const other = await login('candidat.tle@concours.ci', 'Candidat@2027');
    assert.equal((await fetch(`${B}/finals/convocations/${conv.code}/pdf`, { headers: { Authorization: `Bearer ${other}` } })).status, 403);
  });

  test('feuille de présence PDF pour l’organisation', async () => {
    const orga = await login('organisation@concours.ci', 'Orga@2027');
    const r = await fetch(`${B}/finals/events/1/attendance.pdf`, { headers: { Authorization: `Bearer ${orga}` } });
    assert.equal(r.status, 200);
    assert.ok((await r.arrayBuffer()).byteLength > 1000);
  });

  test('vérification publique d’un certificat', async () => {
    const [c] = await q('SELECT reference FROM certificates LIMIT 1');
    assert.equal((await call('GET', `/public/verify/${c.reference}`)).body.valid, true);
    assert.equal((await call('GET', '/public/verify/CIE-INEXISTANT')).status, 404);
  });

  test('export CSV protégé contre l’injection de formules', async () => {
    const orga = await login('organisation@concours.ci', 'Orga@2027');
    await q("UPDATE students SET last_name = '=HYPERLINK(\"x\")' WHERE id = 3");
    const csv = (await call('GET', '/admin/exports/students', orga)).body;
    assert.ok(!/;=HYPERLINK/.test(csv), 'la formule est neutralisée');
    assert.ok(csv.includes("'=HYPERLINK"));
  });

  test('avis : validation des données et modération', async () => {
    assert.equal((await call('POST', '/public/feedback', null, { author_name: 'X', rating: 9, message: 'court' })).status, 400);
    assert.equal((await call('POST', '/public/feedback', null, { author_name: 'Test', rating: 5, message: 'Très bonne plateforme !' })).status, 201);
    const pub = (await call('GET', '/public/testimonials')).body;
    assert.ok(pub.items.every((i) => !('status' in i) || i.status === 'approved'));
  });
});

describe('Photo de profil et messages de contact', () => {
  test('photo : type réel vérifié, remplacement, suppression, nom non devinable', async () => {
    const orga = await login('organisation@concours.ci', 'Orga@2027');
    // PNG 1 × 1 valide (complété pour dépasser le seuil minimal)
    const png = Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), Buffer.alloc(200)]);
    const ok = await call('PUT', '/auth/avatar', orga, { image: `data:image/png;base64,${png.toString('base64')}` });
    assert.equal(ok.status, 200);
    assert.match(ok.body.avatar_url, /^\/avatars\/[a-f0-9]{32}\.png$/);
    assert.equal((await call('GET', '/auth/me', orga)).body.user.avatar_url, ok.body.avatar_url);
    // Texte déguisé en image : refusé
    const fake = Buffer.from('<script>alert(1)</script>'.repeat(10)).toString('base64');
    assert.equal((await call('PUT', '/auth/avatar', orga, { image: `data:image/png;base64,${fake}` })).status, 400);
    // Sans session : refusé ; nom de fichier forgé : 404
    assert.equal((await call('PUT', '/auth/avatar', null, { image: 'data:image/png;base64,AAAA' })).status, 401);
    assert.equal((await call('GET', '/avatars/..%2F..%2F.env')).status, 404);
    assert.equal((await call('DELETE', '/auth/avatar', orga)).body.avatar_url, null);
    assert.equal((await call('GET', ok.body.avatar_url)).status, 404, 'ancien fichier supprimé du disque');
  });

  test('contact : envoi, boîte réservée au super administrateur, réponse notifiée', async () => {
    // Visiteur sans moyen de le recontacter : refusé
    assert.equal((await call('POST', '/public/contact', null, { name: 'Awa', subject: 'Question', message: 'Bonjour, comment inscrire mon fils ?' })).status, 400);
    assert.equal((await call('POST', '/public/contact', null, { name: 'Awa', phone: '0700000000', subject: 'Question', message: 'Bonjour, comment inscrire mon fils ?' })).status, 201);
    const orga = await login('organisation@concours.ci', 'Orga@2027');
    assert.equal((await call('POST', '/public/contact', orga, { subject: 'Exports', message: 'Je ne trouve pas les exports CSV.' })).status, 201);
    // Seul l'administrateur lit la boîte
    assert.equal((await call('GET', '/contact-messages', orga)).status, 403);
    const admin = await login(process.env.SUPERADMIN_EMAIL, process.env.SUPERADMIN_PASSWORD);
    const box = (await call('GET', '/contact-messages', admin)).body;
    assert.ok(box.stats.unread >= 2);
    assert.ok((await call('GET', '/contact-messages/unread-count', admin)).body.unread >= 2);
    // Réponse à l'utilisateur connecté → notification
    const mine = box.data.find((m) => m.subject === 'Exports');
    const r = await call('PATCH', `/contact-messages/${mine.id}`, admin, { reply: 'Menu Pilotage, puis Exports.' });
    assert.equal(r.body.notified, true);
    const notifs = (await call('GET', '/notifications', orga)).body.data;
    assert.ok(notifs.some((n) => n.title.includes('Exports')));
  });
});

describe('Actualités : auteur, modificateur et photo', () => {
  test('création avec photo, auteur enregistré, modification tracée, photo publique', async () => {
    const orga = await login('organisation@concours.ci', 'Orga@2027');
    const admin = await login(process.env.SUPERADMIN_EMAIL, process.env.SUPERADMIN_PASSWORD);
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300)]).toString('base64');
    const created = await call('POST', '/content/news', orga, {
      title: 'Test photo actualité', content: 'Contenu de test suffisamment long.', status: 'published', cover_image: `data:image/jpeg;base64,${jpg}`,
    });
    assert.equal(created.status, 201);
    let n = (await call('GET', `/content/news/${created.body.id}`, orga)).body;
    assert.match(n.cover_url, /^\/news-images\/[a-f0-9]{32}\.jpg$/);
    assert.ok(n.author_name, 'auteur enregistré');
    // Photo visible sans connexion (actualité publique)
    assert.equal((await call('GET', n.cover_url)).status, 200);
    // Modification par l'administrateur : photo conservée, modificateur tracé
    await call('PUT', `/content/news/${n.id}`, admin, { title: 'Test photo actualité', content: 'Contenu modifié suffisamment long.', status: 'published' });
    const m = (await call('GET', `/content/news/${n.id}`, admin)).body;
    assert.equal(m.cover_url, n.cover_url, 'photo inchangée si non envoyée');
    assert.ok(m.updated_by_name && m.updated_at);
    // Retrait de la photo : fichier supprimé
    await call('PUT', `/content/news/${n.id}`, admin, { title: 'Test photo actualité', content: 'Contenu modifié suffisamment long.', status: 'published', cover_image: null });
    assert.equal((await call('GET', n.cover_url)).status, 404);
    // Sans connexion : publication refusée
    assert.equal((await call('POST', '/content/news', null, { title: 'xxxxx', content: 'y'.repeat(30) })).status, 401);
    n = (await call('GET', `/public/news/${(await call('GET', `/content/news/${n.id}`, admin)).body.slug}`)).body;
    assert.ok(n.author_name.endsWith('.'), 'public : prénom + initiale seulement');
  });
});
