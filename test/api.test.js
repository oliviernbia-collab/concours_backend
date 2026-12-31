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

describe('Dons « Je veux soutenir » (Jèko simulé)', () => {
  const http = require('http');
  const crypto = require('crypto');
  let mock; let lastBody; const requests = {};
  before(async () => {
    // Faux serveur Jèko reproduisant l'API documentée (aucun vrai paiement)
    mock = http.createServer((req, res) => {
      let raw = ''; req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.headers['x-api-key'] !== 'k-test' || req.headers['x-api-key-id'] !== 'kid-test') { res.statusCode = 401; return res.end(JSON.stringify({ id: 'unauthorized' })); }
        if (req.method === 'POST' && req.url === '/partner_api/payment_requests') {
          lastBody = JSON.parse(raw);
          const id = crypto.randomUUID();
          requests[id] = { id, status: 'pending', reference: lastBody.reference };
          return res.end(JSON.stringify({ ...requests[id], redirectUrl: `https://pay.jeko.africa/pay_request/pr/${id}` }));
        }
        const m = /^\/partner_api\/payment_requests\/(.+)$/.exec(req.url);
        if (m && requests[m[1]]) return res.end(JSON.stringify(requests[m[1]]));
        res.statusCode = 404; res.end('{}');
      });
    }).listen(0);
    await new Promise((r) => mock.once('listening', r));
    Object.assign(process.env, { JEKO_API_URL: `http://127.0.0.1:${mock.address().port}`, JEKO_API_KEY: 'k-test', JEKO_API_KEY_ID: 'kid-test', JEKO_STORE_ID: 'store-test', JEKO_WEBHOOK_SECRET: 'whsec-test' });
  });
  after(() => mock.close());

  const sign = (body) => crypto.createHmac('sha256', 'whsec-test').update(body).digest('hex');
  const hook = (body, signature, event = 'TRANSACTION_COMPLETED') => fetch(`${B}/webhooks/jeko`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Jeko-Signature': signature, 'Jeko-Event': event }, body });

  test('don : demande Jèko correcte, confirmation par webhook signé, réservé au super administrateur', async () => {
    // Validation : montant minimum, opérateur, nom ou anonymat
    assert.equal((await call('POST', '/public/donations', null, { amount: 50, method: 'wave', name: 'Awa' })).status, 400);
    assert.equal((await call('POST', '/public/donations', null, { amount: 5000, method: 'paypal', name: 'Awa' })).status, 400);
    assert.equal((await call('POST', '/public/donations', null, { amount: 5000, method: 'wave' })).status, 400);
    const r = await call('POST', '/public/donations', null, { amount: 5000, method: 'mtn', name: 'Awa Koné', message: 'Bravo !' });
    assert.equal(r.status, 201);
    assert.match(r.body.redirect_url, /^https:\/\/pay\.jeko\.africa\//);
    // Requête envoyée à Jèko : montant en centimes, XOF, redirect, opérateur choisi
    assert.equal(lastBody.amountCents, 500000);
    assert.equal(lastBody.currency, 'XOF');
    assert.equal(lastBody.storeId, 'store-test');
    assert.equal(lastBody.paymentDetails.type, 'redirect');
    assert.equal(lastBody.paymentDetails.data.paymentMethod, 'mtn');
    assert.ok(lastBody.paymentDetails.data.successUrl.includes(r.body.reference));
    assert.equal((await call('GET', `/public/donations/${r.body.reference}`)).body.status, 'pending');

    const [d] = await q('SELECT * FROM donations WHERE reference = ?', [r.body.reference]);
    const tx = JSON.stringify({ id: 'txn_1', amount: { amount: 500000, currency: 'XOF' }, fees: { amount: 7500, currency: 'XOF' }, status: 'success', counterpartLabel: 'Awa K', counterpartIdentifier: '+2250700000000', paymentMethod: 'mtn', transactionType: 'payment', transactionDetails: { id: d.jeko_request_id, reference: d.reference } });
    // Signature falsifiée : refusée, le don reste en attente
    assert.equal((await hook(tx, 'deadbeef')).status, 401);
    assert.equal((await call('GET', `/public/donations/${r.body.reference}`)).body.status, 'pending');
    // Montant incohérent (signature valide) : refusé
    const bad = tx.replace('"amount":500000', '"amount":100');
    assert.equal((await hook(bad, sign(bad))).status, 409);
    // Webhook valide : don confirmé (et rejoué sans effet : idempotent)
    assert.equal((await hook(tx, sign(tx))).status, 200);
    assert.equal((await hook(tx, sign(tx))).status, 200);
    const [paid] = await q('SELECT status, fees_xof FROM donations WHERE id = ?', [d.id]);
    assert.equal(paid.status, 'success');
    assert.equal(paid.fees_xof, 75);

    // Accès : seul le super administrateur voit les dons
    const orga = await login('organisation@concours.ci', 'Orga@2027');
    assert.equal((await call('GET', '/donations', orga)).status, 403);
    assert.equal((await call('GET', '/donations')).status, 401);
    const sa = await login(process.env.SUPERADMIN_EMAIL, process.env.SUPERADMIN_PASSWORD);
    assert.equal((await call('GET', '/auth/me', sa)).body.user.is_superadmin, true);
    const list = (await call('GET', '/donations', sa)).body;
    assert.equal(list.stats.total_xof, 5000);
    assert.ok(list.data.some((x) => x.donor_name === 'Awa Koné'));
    const notifs = (await call('GET', '/notifications', sa)).body.data;
    assert.equal(notifs.filter((n) => n.title === 'Nouveau don reçu').length, 1, 'une seule notification malgré le webhook rejoué');
  });

  test('don : sans webhook, la page de retour obtient l’état directement auprès de Jèko', async () => {
    const r = await call('POST', '/public/donations', null, { amount: 2000, method: 'wave', anonymous: true });
    const [d] = await q('SELECT jeko_request_id FROM donations WHERE reference = ?', [r.body.reference]);
    requests[d.jeko_request_id] = { id: d.jeko_request_id, status: 'error', errorReason: 'EXPIRED' };
    const s = (await call('GET', `/public/donations/${r.body.reference}`)).body;
    assert.equal(s.status, 'error');
    assert.equal(s.error_reason, 'EXPIRED');
    assert.ok(!('donor_name' in s), 'aucune donnée personnelle exposée');
  });
});

describe('Éditions : modification des informations et du calendrier', () => {
  test('nom et dates modifiables, cohérence vérifiée, étape modifiable, droits contrôlés', async () => {
    const orga = await login('organisation@concours.ci', 'Orga@2027');
    const [ed] = await q('SELECT * FROM editions ORDER BY year DESC LIMIT 1');
    // Nom + date de finale (format du navigateur pour les dates-heures)
    const ok = await call('PUT', `/editions/${ed.id}`, orga, { name: 'Concours Interscolaire d’Excellence 2027 — test', final_date: '2027-05-20', qualif_end: '2027-04-30T18:00' });
    assert.equal(ok.status, 200);
    const [after] = await q('SELECT name, final_date, qualif_end, appeal_days FROM editions WHERE id = ?', [ed.id]);
    assert.equal(after.name, 'Concours Interscolaire d’Excellence 2027 — test');
    assert.equal(after.appeal_days, ed.appeal_days, 'champ non envoyé conservé');
    // Incohérences refusées : fin d'inscription avant le début, finale avant la fin des qualifications
    assert.equal((await call('PUT', `/editions/${ed.id}`, orga, { registration_end: '2020-01-01' })).status, 400);
    assert.equal((await call('PUT', `/editions/${ed.id}`, orga, { final_date: '2027-04-01' })).status, 400);
    // Étape du calendrier : modification
    const [ev] = await q('SELECT * FROM calendar_events WHERE edition_id = ? ORDER BY step LIMIT 1', [ed.id]);
    const up = await call('PUT', `/editions/${ed.id}/calendar/${ev.id}`, orga, { step: ev.step, title: 'Ouverture des inscriptions (modifiée)', start_date: '2026-11-15', end_date: '2026-11-30' });
    assert.equal(up.status, 200);
    assert.equal((await q('SELECT title FROM calendar_events WHERE id = ?', [ev.id]))[0].title, 'Ouverture des inscriptions (modifiée)');
    assert.equal((await call('PUT', `/editions/${ed.id}/calendar/${ev.id}`, orga, { step: 1, title: 'X fin avant début', start_date: '2026-11-15', end_date: '2026-11-01' })).status, 400);
    // Un établissement ne peut rien modifier
    const school = await login('etablissement@concours.ci', 'Ecole@2027');
    assert.equal((await call('PUT', `/editions/${ed.id}`, school, { name: 'Piratage' })).status, 403);
    assert.equal((await call('PUT', `/editions/${ed.id}/calendar/${ev.id}`, school, { step: 1, title: 'Piratage', start_date: '2026-11-15' })).status, 403);
  });
});

describe('Finale : règles d’absence et de retard (§5.4)', () => {
  test('tolérance appliquée par le serveur, motifs obligatoires, disqualification réservée, notes des seuls admis', async () => {
    await q("UPDATE final_events SET start_time = '08:00:00', late_tolerance_minutes = 15, status = 'planned' WHERE id = 1");
    const conv = await q('SELECT id FROM convocations WHERE final_event_id = 1 ORDER BY id LIMIT 4');
    // Le test de verrouillage (plus haut) bloque volontairement ce compte : on le débloque
    await q("UPDATE users SET locked_until = NULL, failed_logins = 0 WHERE email = 'surveillant@concours.ci'");
    const surv = await login('surveillant@concours.ci', 'Surveil@2027');
    const orga = await login('organisation@concours.ci', 'Orga@2027');
    const mark = (tk, c, body) => call('PATCH', `/finals/convocations/${c.id}/attendance`, tk, body);
    // À l'heure → présent ; 10 min de retard → « en retard (admis) »
    assert.equal((await mark(surv, conv[0], { status: 'present', arrival_time: '07:55', identity_checked: true })).body.status, 'present');
    assert.equal((await mark(surv, conv[1], { status: 'present', arrival_time: '08:10' })).body.status, 'late');
    // 30 min de retard → refusé (au-delà de la tolérance)
    const tooLate = await mark(surv, conv[2], { status: 'present', arrival_time: '08:30' });
    assert.equal(tooLate.status, 400);
    assert.match(tooLate.body.error, /tolérance/);
    // Absence justifiée : motif obligatoire, incident consigné
    assert.equal((await mark(surv, conv[2], { status: 'excused' })).status, 400);
    assert.equal((await mark(surv, conv[2], { status: 'excused', reason: 'Panne du car scolaire, attestation du proviseur' })).status, 200);
    // Disqualification : refusée au surveillant, acceptée pour l'organisation avec motif
    assert.equal((await mark(surv, conv[3], { status: 'disqualified', reason: 'Téléphone utilisé pendant l’épreuve' })).status, 403);
    assert.equal((await mark(orga, conv[3], { status: 'disqualified', reason: 'Téléphone utilisé pendant l’épreuve' })).status, 200);
    const inc = await q("SELECT category FROM incidents WHERE final_event_id = 1 AND student_id IN (SELECT student_id FROM convocations WHERE id IN (?, ?))", [conv[2].id, conv[3].id]);
    assert.ok(inc.some((i) => i.category === 'fraude') && inc.some((i) => i.category === 'absence'));
    // Notes : seuls les admis (présent / en retard) peuvent être notés
    const pv = 'Jury réuni au complet, épreuve déroulée sans incident majeur.';
    assert.equal((await call('POST', '/finals/events/1/results', orga, { scores: [{ convocation_id: conv[3].id, score: 90 }], jury_minutes: pv })).status, 400);
    assert.equal((await call('POST', '/finals/events/1/results', orga, { scores: [{ convocation_id: conv[0].id, score: 88 }, { convocation_id: conv[1].id, score: 75 }], jury_minutes: pv })).status, 200);
    const ranks = await q('SELECT id, final_rank FROM convocations WHERE id IN (?, ?) ORDER BY final_rank', [conv[0].id, conv[1].id]);
    assert.deepEqual(ranks.map((r) => r.final_rank), [1, 2]);
  });
});

describe('Fuite de sujets : réserve, remplacement, neutralisation (§8, §13)', () => {
  test('réserve exclue des tirages ; question compromise remplacée ou neutralisée selon l’état de l’épreuve', async () => {
    const ped = await login('pedagogie@concours.ci', 'Pedago@2027');
    // Épreuve de test pas encore composée, avec une question A
    const [src] = await q("SELECT eq.question_id, x.* FROM exam_questions eq JOIN exams x ON x.id = eq.exam_id JOIN questions qq ON qq.id = eq.question_id WHERE qq.status = 'validated' LIMIT 1");
    const [qa] = await q('SELECT * FROM questions WHERE id = ?', [src.question_id]);
    const ins = await q(
      `INSERT INTO exams (edition_id, subject_id, level_id, series_id, phase, title, duration_minutes, window_start, window_end, max_score, status)
       VALUES (?,?,?,?, 'qualification', 'Épreuve test fuite', 30, NOW(), DATE_ADD(NOW(), INTERVAL 7 DAY), 100, 'draft')`,
      [src.edition_id, qa.subject_id, qa.level_id, qa.series_id]
    );
    const draftExam = ins.insertId;
    await q('INSERT INTO exam_questions (exam_id, question_id, points, position) VALUES (?,?,?,1)', [draftExam, qa.id, qa.points]);
    // Question de réserve équivalente (même matière, niveau, difficulté), jamais utilisée
    const [res] = await q(
      `INSERT INTO questions (subject_id, level_id, series_id, chapter, competence, difficulty, type, content, points, version, status, created_by)
       SELECT subject_id, level_id, series_id, chapter, competence, difficulty, type, CONCAT('[Réserve] ', content), points, 1, 'validated', created_by FROM questions WHERE id = ?`, [qa.id]
    ).then((r) => [r]);
    assert.equal((await call('PATCH', `/questions/${res.insertId}/reserve`, ped, { is_reserve: true })).status, 200);
    // Une question déjà utilisée ne peut pas devenir réserve
    assert.equal((await call('PATCH', `/questions/${qa.id}/reserve`, ped, { is_reserve: true })).status, 400);

    // Fuite déclarée : épreuve non composée → remplacement par la réserve ; épreuve composée → neutralisation
    const r = await call('POST', `/questions/${qa.id}/compromise`, ped, { reason: 'Sujet diffusé sur un réseau social' });
    assert.equal(r.status, 200);
    const draft = r.body.report.find((x) => x.exam_id === draftExam);
    assert.equal(draft.action, 'replaced');
    assert.equal(draft.replacement_id, res.insertId, 'la question de réserve est utilisée en priorité');
    const [now] = await q('SELECT question_id FROM exam_questions WHERE exam_id = ?', [draftExam]);
    assert.equal(now.question_id, res.insertId);
    const attempted = r.body.report.find((x) => x.exam_id === src.id);
    assert.ok(['neutralized', 'unchanged', 'replaced'].includes(attempted.action));
    if (attempted.action === 'neutralized') {
      const [eq] = await q('SELECT neutralized FROM exam_questions WHERE exam_id = ? AND question_id = ?', [src.id, qa.id]);
      assert.equal(eq.neutralized, 1);
    }
    // La question compromise ne peut plus être revalidée ni modifiée ; la réserve est consommée
    assert.equal((await call('PATCH', `/questions/${qa.id}/status`, ped, { status: 'validated' })).status, 403);
    assert.equal((await q('SELECT is_reserve FROM questions WHERE id = ?', [res.insertId]))[0].is_reserve, 0);
    assert.ok((await q("SELECT 1 FROM audit_logs WHERE action = 'question.compromise' AND target_id = ?", [String(qa.id)])).length);
    // Un correcteur n'a pas accès à la banque
    const corr = await login('correcteur1@concours.ci', 'Jury@2027');
    assert.equal((await call('POST', `/questions/${res.insertId}/compromise`, corr, { reason: 'tentative' })).status, 403);
  });
});

describe('Données personnelles : conservation, accès, suppression (§8)', () => {
  test('export, anonymisation individuelle et par édition échue ; notes conservées ; accès réservé', async () => {
    const sa = await login(process.env.SUPERADMIN_EMAIL, process.env.SUPERADMIN_PASSWORD);
    const orga = await login('organisation@concours.ci', 'Orga@2027');
    assert.equal((await call('GET', '/privacy/overview', orga)).status, 403, 'réservé à l’administration');
    const ov = (await call('GET', '/privacy/overview', sa)).body;
    assert.equal(ov.retention_months, 24);
    // Édition en cours : anonymisation refusée
    const current = ov.editions[0];
    assert.equal((await call('POST', `/privacy/editions/${current.id}/anonymize`, sa, { confirm: 'ANONYMISER' })).status, 400);

    // Droit d'accès puis droit de suppression pour un candidat avec compte
    const [st] = await q('SELECT st.id, st.user_id, st.candidate_number, st.school_id FROM students st JOIN results r ON r.student_id = st.id WHERE st.user_id IS NOT NULL LIMIT 1');
    const exp = await call('GET', `/privacy/students/${st.id}/export`, sa);
    assert.equal(exp.status, 200);
    assert.equal(exp.body.candidat.candidate_number, st.candidate_number);
    assert.ok(Array.isArray(exp.body.resultats) && exp.body.resultats.length);
    const [scoreBefore] = await q('SELECT COUNT(*) AS n, SUM(score) AS total FROM results WHERE student_id = ?', [st.id]);
    assert.equal((await call('POST', `/privacy/students/${st.id}/anonymize`, sa, { reason: 'court' })).status, 400, 'motif obligatoire');
    assert.equal((await call('POST', `/privacy/students/${st.id}/anonymize`, sa, { reason: 'Demande écrite du responsable légal reçue le 02/01' })).status, 200);
    const [anon] = await q('SELECT first_name, last_name, birth_date, anonymized_at FROM students WHERE id = ?', [st.id]);
    assert.equal(anon.last_name, `ANONYME-${st.id}`);
    assert.equal(anon.birth_date, null);
    assert.ok(anon.anonymized_at);
    const [u] = await q('SELECT email, phone, status FROM users WHERE id = ?', [st.user_id]);
    assert.deepEqual([u.email, u.phone, u.status], [null, null, 'suspended']);
    const [scoreAfter] = await q('SELECT COUNT(*) AS n, SUM(score) AS total FROM results WHERE student_id = ?', [st.id]);
    assert.deepEqual(scoreAfter, scoreBefore, 'notes et classements conservés');
    assert.equal((await call('POST', `/privacy/students/${st.id}/anonymize`, sa, { reason: 'Deuxième demande identique' })).status, 400);

    // Édition ancienne, clôturée et échue : anonymisation complète
    const ed = await q("INSERT INTO editions (name, year, registration_start, registration_end, qualif_start, qualif_end, final_date, status) VALUES ('Édition 2020', 2020, '2019-11-01', '2019-12-01', '2020-01-10 08:00', '2020-02-10 18:00', '2020-04-01', 'closed')");
    const [lv] = await q('SELECT id FROM levels LIMIT 1');
    await q("INSERT INTO students (school_id, edition_id, candidate_number, first_name, last_name, level_id, status) VALUES (?, ?, 'CIE-2020-0001', 'Awa', 'KONÉ', ?, 'verified')", [st.school_id, ed.insertId, lv.id]);
    assert.equal((await call('POST', `/privacy/editions/${ed.insertId}/anonymize`, sa, { confirm: 'oui' })).status, 400, 'confirmation explicite exigée');
    const r = await call('POST', `/privacy/editions/${ed.insertId}/anonymize`, sa, { confirm: 'ANONYMISER' });
    assert.equal(r.body.anonymized, 1);
    assert.equal((await q("SELECT COUNT(*) AS n FROM students WHERE edition_id = ? AND last_name = 'KONÉ'", [ed.insertId]))[0].n, 0);
  });
});

describe('Double authentification obligatoire pour l’administration et les jurys (§8)', () => {
  test('accès bloqué tant que la 2FA n’est pas configurée ; candidats non concernés ; désactivation interdite', async () => {
    process.env.MFA_ENFORCE = 'true';
    try {
      // Point de départ : compte de jury sans 2FA (un test précédent l'a activée sur ce compte)
      await q("UPDATE users SET totp_enabled = 0, totp_secret = NULL, locked_until = NULL, failed_logins = 0 WHERE email = 'correcteur2@concours.ci'");
      const corr = await login('correcteur2@concours.ci', 'Jury@2027');
      const me = (await call('GET', '/auth/me', corr)).body.user;
      assert.equal(me.mfa_required, true);
      assert.equal(me.mfa_setup_required, true);
      // Espace bloqué (code explicite), mais la configuration reste possible
      const blocked = await call('GET', '/grading/queue', corr);
      assert.equal(blocked.status, 403);
      assert.equal(blocked.body.code, 'mfa_setup_required');
      const setup = (await call('POST', '/auth/2fa/setup', corr)).body;
      assert.ok(setup.secret);
      assert.equal((await call('POST', '/auth/2fa/enable', corr, { code: totp.codeAt(setup.secret, Math.floor(Date.now() / 30000)) })).status, 200);
      // Activée : l'accès est rétabli après une connexion avec code
      const step1 = (await call('POST', '/auth/login', null, { identifier: 'correcteur2@concours.ci', password: 'Jury@2027' })).body;
      assert.equal(step1.mfa_required, true);
      const full = (await call('POST', '/auth/mfa', null, { mfa_token: step1.mfa_token, code: totp.codeAt(setup.secret, Math.floor(Date.now() / 30000)) })).body;
      assert.notEqual((await call('GET', '/grading/queue', full.token)).status, 403);
      // Désactivation interdite pour ce rôle
      const dis = await call('POST', '/auth/2fa/disable', full.token, { password: 'Jury@2027', code: totp.codeAt(setup.secret, Math.floor(Date.now() / 30000)) });
      assert.equal(dis.status, 403);
      // Rôles non concernés (candidat, établissement) : aucun blocage
      const school = await login('etablissement@concours.ci', 'Ecole@2027');
      const sm = (await call('GET', '/auth/me', school)).body.user;
      assert.equal(sm.mfa_required, false);
      assert.equal((await call('GET', '/dashboard', school)).status, 200);
    } finally {
      delete process.env.MFA_ENFORCE;
      await q("UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE email = 'correcteur2@concours.ci'");
    }
  });
});

describe('Géographie : 14 districts et 31 régions', () => {
  test('référentiel complet ; région obligatoire et cohérente avec le district (sauf districts autonomes)', async () => {
    const ref = (await call('GET', '/public/referentials')).body;
    assert.equal(ref.regions.length, 14, '14 districts');
    assert.equal(ref.admin_regions.length, 31, '31 régions');
    const gbeke = ref.admin_regions.find((r) => r.name === 'Gbêkê');
    assert.equal(ref.regions.find((d) => d.id === gbeke.district_id).name, 'Vallée du Bandama');
    const abidjan = ref.regions.find((d) => d.name === 'Abidjan');
    const poro = ref.admin_regions.find((r) => r.name === 'Poro');
    const orga = await login('organisation@concours.ci', 'Orga@2027');
    const base = { name: 'Lycée test géographie', type: 'public', city: 'Bouaké' };
    // District non autonome sans région → refusé ; région d'un autre district → refusé
    assert.equal((await call('POST', '/schools', orga, { ...base, region_id: gbeke.district_id })).status, 400);
    assert.equal((await call('POST', '/schools', orga, { ...base, region_id: gbeke.district_id, admin_region_id: poro.id })).status, 400);
    // Correct
    const ok = await call('POST', '/schools', orga, { ...base, region_id: gbeke.district_id, admin_region_id: gbeke.id });
    assert.equal(ok.status, 201);
    assert.equal((await call('GET', `/schools/${ok.body.id}`, orga)).body.admin_region, 'Gbêkê');
    // District autonome : pas de région (valeur vide acceptée)
    const auto = await call('POST', '/schools', orga, { ...base, name: 'Lycée test Abidjan', city: 'Abidjan', region_id: abidjan.id, admin_region_id: '' });
    assert.equal(auto.status, 201);
    // Données de démonstration : établissements hors districts autonomes tous rattachés
    const [{ n }] = await q('SELECT COUNT(*) AS n FROM schools s WHERE s.admin_region_id IS NULL AND EXISTS (SELECT 1 FROM admin_regions ar WHERE ar.district_id = s.region_id) AND s.name NOT LIKE \'%test%\'');
    assert.equal(n, 0);
  });
});

describe('Terminale : une épreuve et un classement par série (§5.3)', () => {
  test('série obligatoire en Terminale, interdite en 3e, matière cohérente ; candidats limités à leur série', async () => {
    const ped = await login('pedagogie@concours.ci', 'Pedago@2027');
    const ref = (await call('GET', '/public/referentials')).body;
    const tle = ref.levels.find((l) => l.code === 'TLE');
    const l3 = ref.levels.find((l) => l.code === '3E');
    const A = ref.series.find((s) => s.code === 'A');
    const C = ref.series.find((s) => s.code === 'C');
    const pc = ref.subjects.find((s) => s.code === 'PC');
    const [ed] = await q('SELECT id FROM editions ORDER BY year DESC LIMIT 1');
    const base = { edition_id: ed.id, subject_id: pc.id, title: 'Test séries', duration_minutes: 60, window_start: '2027-03-01T08:00', window_end: '2027-03-02T18:00' };
    assert.equal((await call('POST', '/exams', ped, { ...base, level_id: tle.id })).status, 400, 'série obligatoire en Terminale');
    const noPcInA = await call('POST', '/exams', ped, { ...base, level_id: tle.id, series_id: A.id });
    assert.equal(noPcInA.status, 400);
    assert.match(noPcInA.body.error, /série A/i);
    assert.equal((await call('POST', '/exams', ped, { ...base, level_id: l3.id, series_id: C.id })).status, 400, 'pas de série en 3e');
    assert.equal((await call('POST', '/exams', ped, { ...base, level_id: tle.id, series_id: C.id })).status, 201);
    // Données : toutes les épreuves de Terminale ont une série, et aucune copie d'une autre série
    const [{ n }] = await q("SELECT COUNT(*) AS n FROM exams x JOIN levels l ON l.id = x.level_id AND l.code = 'TLE' WHERE x.series_id IS NULL");
    assert.equal(n, 0);
    const [{ wrong }] = await q('SELECT COUNT(*) AS wrong FROM attempts a JOIN exams x ON x.id = a.exam_id JOIN students st ON st.id = a.student_id WHERE x.series_id IS NOT NULL AND x.series_id <> st.series_id');
    assert.equal(wrong, 0);
  });
});

describe('Plan du programme et couverture de la banque', () => {
  test('plan complet par niveau et série, couverture calculée sur les questions validées, plan modifiable', async () => {
    const ped = await login('pedagogie@concours.ci', 'Pedago@2027');
    const cov = (await call('GET', '/questions/coverage', ped)).body;
    assert.equal(cov.summary.total, 92);
    // Terminale : Mathématiques par série (A, C, D), Physique-Chimie seulement en C et D
    const series = (s) => [...new Set(cov.chapters.filter((c) => c.subject === s && c.level === 'Terminale').map((c) => c.series))].sort();
    assert.deepEqual(series('Mathématiques'), ['A', 'C', 'D']);
    assert.deepEqual(series('Physique-Chimie'), ['C', 'D']);
    assert.ok(cov.off_plan.some((o) => o.chapter === 'Proposition'), 'chapitres hors plan signalés');
    // Une question validée sur un chapitre du plan augmente la couverture
    const ch = cov.chapters.find((c) => c.level === '3e' && c.subject === 'Mathématiques' && c.chapter === 'Trigonométrie');
    assert.equal(ch.validated_questions, 0);
    await q("INSERT INTO questions (subject_id, level_id, chapter, difficulty, type, content, points, version, status) VALUES (?, ?, 'Trigonométrie', 2, 'mcq', 'cos 60° = ?', 5, 1, 'validated')", [ch.subject_id, ch.level_id]);
    const after = (await call('GET', '/questions/coverage', ped)).body.chapters.find((c) => c.id === ch.id);
    assert.equal(after.validated_questions, 1);
    assert.equal(Number(after.medium), 1);
    // Modification du plan par la pédagogie ; refusée à un correcteur
    assert.equal((await call('PATCH', `/questions/curriculum/${ch.id}`, ped, { target_questions: 10, validated: true })).status, 200);
    assert.equal((await q('SELECT target_questions, validated FROM curriculum_chapters WHERE id = ?', [ch.id]))[0].target_questions, 10);
    const corr = await login('correcteur1@concours.ci', 'Jury@2027');
    assert.equal((await call('GET', '/questions/coverage', corr)).status, 403);
    // /questions/:id fonctionne toujours (la route ne capture plus « coverage »)
    assert.equal((await call('GET', `/questions/${ch.id}`, ped)).status !== 500, true);
  });
});
