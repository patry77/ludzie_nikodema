'use strict';
// Testy kont wiki: node backend/wiki/test/auth.test.js
// Prawdziwy express na losowym porcie, dane w katalogu tymczasowym (backend/data nie jest dotykane).

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cu = require('../cryptoUtil');
const registerWikiAuth = require('../auth');
const { openWikiDb } = require('../db');

const ADMIN = 'test-admin-pass';
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-auth-test-'));
const realNow = Date.now;
let clockOffset = 0;
Date.now = () => realNow() + clockOffset;
delete process.env.WIKI_DATA_KEY;
delete process.env.NODE_ENV;

let ipCounter = 1;
const freshIp = () => `10.0.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

// Serwer testowy jak w server.js: trust proxy, json, auth + przykladowa trasa chroniona
async function startServer(dataDir, opts = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  const auth = registerWikiAuth({ app, isAdminRequest: (req) => req.headers['x-admin-password'] === ADMIN, dataDir, isPasswordLoginDisabled: opts.isPasswordLoginDisabled });
  app.get('/api/wiki/admin-check', (req, res) => res.json({ admin: auth.adminFromSession(req), count: auth.countActiveAdmins() }));
  app.get('/api/wiki/session-user', (req, res) => res.json({ user: auth.userFromSession(req) }));
  app.post('/api/wiki/session-user', (req, res) => res.json({ user: auth.userFromSession(req) }));
  app.get('/api/wiki/lookup/:id', (req, res) => res.json({ info: auth.lookup(req.params.id) }));
  app.get('/api/wiki/ping', auth.requireUser, (req, res) => res.json({ user: req.wikiUser }));
  app.post('/api/wiki/ping', auth.requireUser, (req, res) => res.json({ ok: true }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    auth,
    base,
    async stop() {
      auth.close();
      await auth.flush();
      await new Promise((r) => server.close(r));
      auth.shutdown(); // zamyka wspolna baze (jak server.js przy SIGTERM)
    },
  };
}

// Klient: pamieta ciasteczko wiki_session, domyslnie wysyla X-Wiki-Client i staly adres IP
function client(srv, { ip = freshIp() } = {}) {
  const c = {
    cookie: null,
    ip,
    async req(method, url, body, headers = {}) {
      const h = { 'x-forwarded-for': c.ip, ...headers };
      if (!('x-wiki-client' in h) && method !== 'GET') h['x-wiki-client'] = '1';
      if (h['x-wiki-client'] === null) delete h['x-wiki-client'];
      if (c.cookie) h.cookie = `wiki_session=${c.cookie}`;
      if (body !== undefined) h['content-type'] = 'application/json';
      const res = await fetch(srv.base + url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
      const setCookies = res.headers.getSetCookie();
      const sc = setCookies.find((x) => x.startsWith('wiki_session='));
      if (sc) {
        const val = sc.split(';')[0].slice('wiki_session='.length);
        c.cookie = val && !/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(sc) ? val : null;
      }
      let json = null;
      try {
        json = await res.json();
      } catch (e) {}
      return { status: res.status, body: json, headers: res.headers, setCookie: sc || null };
    },
  };
  return c;
}

const admin = (srv) => {
  const a = client(srv);
  const orig = a.req;
  a.req = (m, u, b, h = {}) => orig(m, u, b, { 'x-admin-password': ADMIN, ...h });
  return a;
};

// Podglad bazy (to samo polaczenie, ktorego uzywa dzialajacy serwer)
const dbUsers = (dir) => openWikiDb(dir).prepare('SELECT data FROM wiki_users ORDER BY rowid').all().map((r) => JSON.parse(r.data));
const dbSessions = (dir) => openWikiDb(dir).prepare('SELECT token_hash AS hash, user_id AS userId, created_at AS createdAt, refreshed_at AS refreshedAt FROM wiki_sessions').all();
const sha256File = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

let userSeq = 0;
async function makeActiveUser(srv, opts = {}) {
  const username = opts.username || `user_${++userSeq}_${crypto.randomBytes(2).toString('hex')}`;
  const password = opts.password || 'Bardzo-Dobre-Haslo-1';
  const c = client(srv);
  const r = await c.req('POST', '/api/wiki/auth/register', { username, password, displayName: opts.displayName, note: opts.note });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  const list = await admin(srv).req('GET', '/api/wiki/admin/users');
  const u = list.body.users.find((x) => x.username === username);
  const ap = await admin(srv).req('POST', `/api/wiki/admin/users/${u.id}/approve`);
  assert.strictEqual(ap.status, 200);
  const login = await c.req('POST', '/api/wiki/auth/login', { username, password });
  assert.strictEqual(login.status, 200, JSON.stringify(login.body));
  return { c, username, password, id: u.id };
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ---------- cryptoUtil ----------
test('cryptoUtil: scrypt hash/verify, format i rehash', async () => {
  const h = await cu.hashPassword('Sekretne-haslo-123');
  assert.match(h, /^scrypt\$32768\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
  assert.strictEqual(Buffer.from(h.split('$')[5], 'base64').length, 64);
  assert.strictEqual(Buffer.from(h.split('$')[4], 'base64').length, 16);
  assert.strictEqual(await cu.verifyPassword('Sekretne-haslo-123', h), true);
  assert.strictEqual(await cu.verifyPassword('Sekretne-haslo-124', h), false);
  assert.strictEqual(await cu.verifyPassword('x', 'smieci'), false);
  assert.strictEqual(cu.needsRehash(h), false);
  // starszy, tanszy hash: poprawnie weryfikowany, ale do przehashowania
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync('stare-haslo-1', salt, 64, { N: 2 ** 14, r: 8, p: 1 });
  const old = `scrypt$16384$8$1$${salt.toString('base64')}$${key.toString('base64')}`;
  assert.strictEqual(await cu.verifyPassword('stare-haslo-1', old), true);
  assert.strictEqual(cu.needsRehash(old), true);
});

test('cryptoUtil: AES-256-GCM, wykrywanie podmiany, klucz w pliku i z env', async () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'key-'));
  const k1 = cu.loadOrCreateKey(dir);
  assert.strictEqual(k1.length, 32);
  assert.ok(cu.loadOrCreateKey(dir).equals(k1), 'klucz ma byc staly miedzy uruchomieniami');
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(path.join(dir, '.wiki-key')).mode & 0o777, 0o600);
  const blob = cu.encrypt('Zażółć gęślą jaźń', k1);
  assert.notStrictEqual(cu.encrypt('Zażółć gęślą jaźń', k1), blob, 'losowe IV');
  assert.strictEqual(cu.decrypt(blob, k1), 'Zażółć gęślą jaźń');
  const parts = blob.split(':');
  const ct = Buffer.from(parts[3], 'base64');
  ct[0] ^= 1;
  assert.strictEqual(cu.decrypt([parts[0], parts[1], parts[2], ct.toString('base64')].join(':'), k1), null);
  assert.strictEqual(cu.decrypt(blob, crypto.randomBytes(32)), null);
  process.env.WIKI_DATA_KEY = crypto.randomBytes(32).toString('hex');
  try {
    const k2 = cu.loadOrCreateKey(fs.mkdtempSync(path.join(tmpRoot, 'key-')));
    assert.strictEqual(k2.toString('hex'), process.env.WIKI_DATA_KEY);
  } finally {
    delete process.env.WIKI_DATA_KEY;
  }
});

test('cryptoUtil: mutex wykonuje zadania po kolei', async () => {
  const lock = cu.createMutex();
  const order = [];
  await Promise.all([
    lock(async () => {
      await new Promise((r) => setTimeout(r, 30));
      order.push(1);
    }),
    lock(async () => {
      throw new Error('blad nie blokuje kolejki');
    }).catch(() => order.push('e')),
    lock(async () => order.push(3)),
  ]);
  assert.deepStrictEqual(order, [1, 'e', 3]);
});

// ---------- serwer ----------
let srv;
let dataDir;

test('start serwera na tymczasowym katalogu', async () => {
  dataDir = fs.mkdtempSync(path.join(tmpRoot, 'data-'));
  srv = await startServer(dataDir);
  assert.ok(fs.existsSync(path.join(dataDir, '.wiki-key')));
});

test('CSRF: zapis bez X-Wiki-Client / z obcego Origin / cross-site = 403; naglowki no-store i nosniff', async () => {
  const c = client(srv);
  const body = { username: 'csrf_user', password: 'Dlugie-haslo-99' };
  let r = await c.req('POST', '/api/wiki/auth/register', body, { 'x-wiki-client': null });
  assert.strictEqual(r.status, 403);
  assert.strictEqual(r.body.code, 'csrf');
  r = await c.req('POST', '/api/wiki/auth/register', body, { origin: 'https://evil.example' });
  assert.strictEqual(r.status, 403);
  r = await c.req('POST', '/api/wiki/auth/register', body, { origin: 'null' });
  assert.strictEqual(r.status, 403);
  r = await c.req('POST', '/api/wiki/auth/register', body, { 'sec-fetch-site': 'cross-site' });
  assert.strictEqual(r.status, 403);
  r = await c.req('POST', '/api/wiki/auth/login', body, { 'x-wiki-client': '0' });
  assert.strictEqual(r.status, 403);
  r = await c.req('DELETE', '/api/wiki/admin/users/x', undefined, { 'x-wiki-client': null, 'x-admin-password': ADMIN });
  assert.strictEqual(r.status, 403);
  // zgodny Origin (bezposrednio i przez X-Forwarded-Host)
  r = await c.req('POST', '/api/wiki/auth/register', body, { origin: srv.base });
  assert.strictEqual(r.status, 201);
  r = await c.req('POST', '/api/wiki/auth/register', { ...body, username: 'csrf_user2' }, { origin: 'https://wiki.example.pl', 'x-forwarded-host': 'wiki.example.pl' });
  assert.strictEqual(r.status, 201);
  r = await c.req('GET', '/api/wiki/auth/me');
  assert.strictEqual(r.headers.get('cache-control'), 'no-store');
  assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
});

test('rejestracja: walidacja loginu, hasla, nazwy, notatki', async () => {
  const c = client(srv);
  const bad = [
    [{ username: 'ab', password: 'Dlugie-haslo-99' }, 400],
    [{ username: 'zly login', password: 'Dlugie-haslo-99' }, 400],
    [{ username: 'a'.repeat(25), password: 'Dlugie-haslo-99' }, 400],
    [{ username: ['tablica'], password: 'Dlugie-haslo-99' }, 400],
    [{ username: 'okuser1', password: 'krotkie' }, 400],
    [{ username: 'okuser1', password: '1234567890123' }, 400],
    [{ username: 'okuser1', password: 'aaaaaaaaaaaa' }, 400],
    [{ username: 'okuser1234', password: 'OKUSER1234' }, 400],
    [{ username: 'okuser1', password: 'x'.repeat(201) + 'y' }, 400],
    [{ username: 'okuser1', password: 12345678901 }, 400],
    [{ username: 'okuser1', password: 'Dlugie-haslo-99', displayName: 'x'.repeat(41) }, 400],
    [{ username: 'okuser1', password: 'Dlugie-haslo-99', note: 'x'.repeat(301) }, 400],
    [{ username: 'okuser1', password: 'Dlugie-haslo-99', note: { a: 1 } }, 400],
  ];
  for (const [body, status] of bad) {
    const r = await c.req('POST', '/api/wiki/auth/register', body);
    assert.strictEqual(r.status, status, JSON.stringify(body).slice(0, 80));
    assert.ok(typeof r.body.error === 'string');
  }
});

test('rejestracja -> pending; duplikat bez wzgledu na wielkosc liter = 409; notatka zaszyfrowana w bazie', async () => {
  const c = client(srv);
  const r = await c.req('POST', '/api/wiki/auth/register', { username: 'Kasia.N', password: 'Kasia-ma-kota-7', displayName: '  Kasia  ', note: 'Jestem siostrą Nikodema TAJNE123' });
  assert.strictEqual(r.status, 201);
  assert.deepStrictEqual(r.body, { status: 'pending' });
  assert.strictEqual(r.setCookie, null, 'rejestracja nie loguje');
  const dup = await client(srv).req('POST', '/api/wiki/auth/register', { username: 'kasia.n', password: 'Inne-haslo-123' });
  assert.strictEqual(dup.status, 409);
  const users = dbUsers(dataDir);
  const raw = JSON.stringify(users);
  assert.ok(!raw.includes('TAJNE123'), 'notatka nie moze byc jawnie w rekordzie');
  assert.ok(!raw.includes('Kasia-ma-kota-7'), 'haslo nie moze byc w bazie');
  assert.ok(!fs.existsSync(path.join(dataDir, 'wiki-users.json')), 'brak plikow JSON kont');
  // plik bazy zaszyfrowany (SQLCipher): bez naglowka SQLite i bez jawnych danych
  const file = fs.readFileSync(path.join(dataDir, 'wiki.db'));
  assert.notStrictEqual(file.subarray(0, 16).toString('latin1'), 'SQLite format 3\u0000');
  assert.ok(!file.includes('Kasia.N') && !file.includes('kasia.n'), 'login nie moze byc jawnie w pliku bazy');
  const u = users.find((x) => x.username === 'Kasia.N');
  assert.strictEqual(u.status, 'pending');
  assert.strictEqual(u.displayName, 'Kasia');
  assert.match(u.passwordHash, /^scrypt\$/);
  assert.match(u.noteEnc, /^v1:/);
});

test('logowanie: konto pending -> 403 pending; zle haslo i nieistniejace konto -> identyczne 401', async () => {
  const c = client(srv);
  let r = await c.req('POST', '/api/wiki/auth/login', { username: 'kasia.n', password: 'Kasia-ma-kota-7' });
  assert.strictEqual(r.status, 403);
  assert.strictEqual(r.body.code, 'pending');
  assert.strictEqual(r.setCookie, null);
  const wrong = await client(srv).req('POST', '/api/wiki/auth/login', { username: 'Kasia.N', password: 'zle-haslo-xyz' });
  const missing = await client(srv).req('POST', '/api/wiki/auth/login', { username: 'nie_ma_mnie', password: 'zle-haslo-xyz' });
  assert.strictEqual(wrong.status, 401);
  assert.strictEqual(missing.status, 401);
  assert.deepStrictEqual(wrong.body, missing.body);
  assert.strictEqual(wrong.body.error, 'Nieprawidłowy login lub hasło');
  r = await c.req('POST', '/api/wiki/auth/login', { username: 'kasia.n' });
  assert.strictEqual(r.status, 400);
});

test('logowanie: czas odpowiedzi dla nieistniejacego konta podobny jak dla zlego hasla (atrapa scrypt)', async () => {
  const time = async (username) => {
    const t = process.hrtime.bigint();
    await client(srv).req('POST', '/api/wiki/auth/login', { username, password: 'zle-haslo-xyz' });
    return Number(process.hrtime.bigint() - t) / 1e6;
  };
  let a = 0;
  let b = 0;
  for (let i = 0; i < 3; i++) {
    a += await time('csrf_user');
    b += await time(`ghost_${i}`);
  }
  const ratio = a / b;
  assert.ok(ratio > 0.4 && ratio < 2.5, `istniejacy ${a.toFixed(0)} ms vs nieistniejacy ${b.toFixed(0)} ms`);
  assert.ok(b > 20, 'nieistniejace konto tez liczy scrypt');
});

test('/me bez sesji -> 401 code auth; smieciowe ciasteczko -> 401 i czyszczenie', async () => {
  const c = client(srv);
  let r = await c.req('GET', '/api/wiki/auth/me');
  assert.strictEqual(r.status, 401);
  assert.deepStrictEqual(r.body, { error: 'Wymagane logowanie', code: 'auth' });
  c.cookie = crypto.randomBytes(32).toString('base64url');
  r = await c.req('GET', '/api/wiki/auth/me');
  assert.strictEqual(r.status, 401);
  assert.ok(r.setCookie && /Expires=Thu, 01 Jan 1970/.test(r.setCookie));
  c.cookie = 'x'.repeat(5000);
  r = await c.req('GET', '/api/wiki/auth/me');
  assert.strictEqual(r.status, 401);
});

test('admin: brak hasla -> 401; lista (pending na gorze, notatka odszyfrowana, bez hasha); akceptacja; nieznane konto/akcja -> 404', async () => {
  let r = await client(srv).req('GET', '/api/wiki/admin/users');
  assert.strictEqual(r.status, 401);
  r = await client(srv).req('GET', '/api/wiki/admin/users', undefined, { 'x-admin-password': 'zle' });
  assert.strictEqual(r.status, 401);
  const a = admin(srv);
  r = await a.req('GET', '/api/wiki/admin/users');
  assert.strictEqual(r.status, 200);
  const kasia = r.body.users.find((u) => u.username === 'Kasia.N');
  assert.strictEqual(kasia.note, 'Jestem siostrą Nikodema TAJNE123');
  assert.strictEqual(kasia.status, 'pending');
  assert.ok(!JSON.stringify(r.body).includes('scrypt$'), 'hash hasla nie wycieka');
  assert.deepStrictEqual(Object.keys(kasia).sort(), ['approvedAt', 'avatar', 'createdAt', 'displayName', 'id', 'lastLoginAt', 'note', 'permissions', 'role', 'status', 'username']);
  assert.strictEqual(r.body.users[0].status, 'pending');
  // pending na gorze: po akceptacji jednego z kont lista nadal ma najpierw pending
  r = await a.req('POST', `/api/wiki/admin/users/${kasia.id}/approve`);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.user.status, 'active');
  assert.ok(r.body.user.approvedAt);
  r = await a.req('GET', '/api/wiki/admin/users');
  const statuses = r.body.users.map((u) => u.status);
  assert.ok(statuses.lastIndexOf('pending') < statuses.indexOf('active') || !statuses.includes('pending'));
  r = await a.req('POST', '/api/wiki/admin/users/nie-ma/approve');
  assert.strictEqual(r.status, 404);
  r = await a.req('POST', `/api/wiki/admin/users/${kasia.id}/promote`);
  assert.strictEqual(r.status, 404);
  r = await a.req('POST', `/api/wiki/admin/users/${kasia.id}/__proto__`);
  assert.strictEqual(r.status, 404);
});

test('logowanie po akceptacji: ciasteczko HttpOnly/SameSite=Lax/Path=/ 30 dni, Secure za HTTPS proxy; token tylko jako skrot na serwerze', async () => {
  const c = client(srv);
  let r = await c.req('POST', '/api/wiki/auth/login', { username: 'KASIA.n', password: 'Kasia-ma-kota-7' });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(Object.keys(r.body.user).sort(), ['avatar', 'displayName', 'id', 'permissions', 'role', 'username']);
  assert.strictEqual(r.body.user.username, 'Kasia.N');
  assert.match(r.setCookie, /HttpOnly/);
  assert.match(r.setCookie, /SameSite=Lax/);
  assert.match(r.setCookie, /Path=\//);
  assert.match(r.setCookie, /Max-Age=2592000/);
  assert.doesNotMatch(r.setCookie, /Secure/);
  assert.match(c.cookie, /^[A-Za-z0-9_-]{43}$/);
  r = await c.req('GET', '/api/wiki/auth/me');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.user.displayName, 'Kasia');
  assert.strictEqual(r.setCookie, null, '/me nie tworzy nowej sesji ani nie odswieza swiezej');
  const sessRaw = JSON.stringify(dbSessions(dataDir));
  assert.ok(!sessRaw.includes(c.cookie), 'surowy token nie moze byc zapisany');
  assert.ok(sessRaw.includes(cu.hashToken(c.cookie)));
  const users = dbUsers(dataDir);
  assert.ok(users.find((u) => u.username === 'Kasia.N').lastLoginAt);
  const sec = client(srv);
  r = await sec.req('POST', '/api/wiki/auth/login', { username: 'kasia.n', password: 'Kasia-ma-kota-7' }, { 'x-forwarded-proto': 'https' });
  assert.strictEqual(r.status, 200);
  assert.match(r.setCookie, /Secure/);
});

test('sesja przetrwa restart serwera (nowa instancja na tych samych danych)', async () => {
  const { c } = await makeActiveUser(srv, { username: 'restart_me' });
  await srv.stop();
  srv = await startServer(dataDir);
  const r = await client(srv, { ip: c.ip }).req('GET', '/api/wiki/auth/me', undefined, { cookie: `wiki_session=${c.cookie}` });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.user.username, 'restart_me');
});

test('sesja przesuwna: odswiezenie po >12 h, wygasa po 30 dniach bez aktywnosci, twardy limit 365 dni', async () => {
  const { c } = await makeActiveUser(srv);
  const base = clockOffset;
  try {
    clockOffset = base + 11 * 3600 * 1000;
    let r = await c.req('GET', '/api/wiki/ping');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.setCookie, null, 'przed 12 h bez odswiezania');
    clockOffset = base + 13 * 3600 * 1000;
    r = await c.req('GET', '/api/wiki/ping');
    assert.strictEqual(r.status, 200);
    assert.match(r.setCookie || '', /Max-Age=2592000/, 'po 12 h ciasteczko odswiezone');
    // 29 dni od ostatniego odswiezenia - nadal wazna
    clockOffset = base + 13 * 3600 * 1000 + 29 * 86400 * 1000;
    r = await c.req('GET', '/api/wiki/auth/me');
    assert.strictEqual(r.status, 200);
    // aktywnosc co 20 dni az do twardego limitu 365 dni od logowania
    let day = 13 / 24 + 29;
    while (day + 20 < 365) {
      day += 20;
      clockOffset = base + day * 86400 * 1000;
      r = await c.req('GET', '/api/wiki/auth/me');
      assert.strictEqual(r.status, 200, `dzien ${day.toFixed(1)}`);
    }
    // ciasteczko nie dluzsze niz pozostaly czas do limitu
    const m = /Max-Age=(\d+)/.exec(r.setCookie || '');
    if (m) assert.ok(Number(m[1]) <= (365 - day) * 86400 + 1);
    clockOffset = base + 365.1 * 86400 * 1000;
    r = await c.req('GET', '/api/wiki/auth/me');
    assert.strictEqual(r.status, 401, 'po 365 dniach od logowania sesja wygasa mimo aktywnosci');

    // osobno: 31 dni bez aktywnosci
    clockOffset = base;
    const u2 = await makeActiveUser(srv);
    clockOffset = base + 31 * 86400 * 1000;
    r = await u2.c.req('GET', '/api/wiki/auth/me');
    assert.strictEqual(r.status, 401);
  } finally {
    clockOffset = base;
  }
});

test('throttling: po 5 bledach na login blokada 5 min (429 + retryAfter), rosnie do 1 h, nawet dobre haslo zablokowane', async () => {
  const u = await makeActiveUser(srv);
  const base = clockOffset;
  try {
    for (let i = 0; i < 5; i++) {
      const r = await client(srv).req('POST', '/api/wiki/auth/login', { username: u.username, password: 'zle-haslo-' + i });
      assert.strictEqual(r.status, 401);
    }
    let r = await client(srv).req('POST', '/api/wiki/auth/login', { username: u.username, password: u.password });
    assert.strictEqual(r.status, 429);
    assert.ok(r.body.retryAfter > 250 && r.body.retryAfter <= 300, String(r.body.retryAfter));
    assert.strictEqual(r.headers.get('retry-after'), String(r.body.retryAfter));
    // ta sama blokada dla nieistniejacego konta (brak wycieku, ktore konta istnieja)
    for (let i = 0; i < 5; i++) await client(srv).req('POST', '/api/wiki/auth/login', { username: 'ghost_lock', password: 'zle-haslo-' + i });
    r = await client(srv).req('POST', '/api/wiki/auth/login', { username: 'ghost_lock', password: 'cokolwiek-123' });
    assert.strictEqual(r.status, 429);
    // po 5 min kolejny blad -> 10 min
    clockOffset = base + 5 * 60 * 1000 + 1000;
    r = await client(srv).req('POST', '/api/wiki/auth/login', { username: u.username, password: 'znowu-zle-1' });
    assert.strictEqual(r.status, 401);
    r = await client(srv).req('POST', '/api/wiki/auth/login', { username: u.username, password: u.password });
    assert.strictEqual(r.status, 429);
    assert.ok(r.body.retryAfter > 550 && r.body.retryAfter <= 600, String(r.body.retryAfter));
    // kolejne bledy -> maks. 1 h
    for (let k = 0; k < 6; k++) {
      clockOffset += 61 * 60 * 1000;
      await client(srv).req('POST', '/api/wiki/auth/login', { username: u.username, password: 'zle-' + k + '-xxxxxx' });
    }
    r = await client(srv).req('POST', '/api/wiki/auth/login', { username: u.username, password: u.password });
    assert.strictEqual(r.status, 429);
    assert.ok(r.body.retryAfter <= 3600 && r.body.retryAfter > 3500, String(r.body.retryAfter));
    // po odczekaniu dobre haslo dziala i zeruje licznik
    clockOffset += 61 * 60 * 1000;
    r = await client(srv).req('POST', '/api/wiki/auth/login', { username: u.username, password: u.password });
    assert.strictEqual(r.status, 200);
    r = await client(srv).req('POST', '/api/wiki/auth/login', { username: u.username, password: 'zle-raz-jeszcze' });
    assert.strictEqual(r.status, 401);
  } finally {
    clockOffset = base;
  }
});

test('throttling: 20 nieudanych prob z jednego IP / 10 min -> 429', async () => {
  const ip = freshIp();
  const u = await makeActiveUser(srv);
  for (let i = 0; i < 20; i++) {
    const r = await client(srv, { ip }).req('POST', '/api/wiki/auth/login', { username: `ipspray_${i}`, password: 'zle-haslo-123' });
    assert.strictEqual(r.status, 401, `proba ${i}`);
  }
  let r = await client(srv, { ip }).req('POST', '/api/wiki/auth/login', { username: u.username, password: u.password });
  assert.strictEqual(r.status, 429);
  assert.ok(r.body.retryAfter > 0 && r.body.retryAfter <= 600);
  r = await client(srv).req('POST', '/api/wiki/auth/login', { username: u.username, password: u.password });
  assert.strictEqual(r.status, 200, 'inny IP nie jest blokowany');
});

test('rejestracja: limit 5 / godzine / IP', async () => {
  const ip = freshIp();
  for (let i = 0; i < 5; i++) {
    const r = await client(srv, { ip }).req('POST', '/api/wiki/auth/register', { username: `reg_lim_${i}`, password: 'Dlugie-haslo-99' });
    assert.strictEqual(r.status, 201);
  }
  const r = await client(srv, { ip }).req('POST', '/api/wiki/auth/register', { username: 'reg_lim_x', password: 'Dlugie-haslo-99' });
  assert.strictEqual(r.status, 429);
  assert.ok(r.body.retryAfter > 3500);
});

test('zmiana hasla: zle obecne -> 400; poprawna uniewaznia inne sesje, zostawia biezaca', async () => {
  const u = await makeActiveUser(srv);
  const other = client(srv);
  assert.strictEqual((await other.req('POST', '/api/wiki/auth/login', { username: u.username, password: u.password })).status, 200);
  let r = await u.c.req('POST', '/api/wiki/auth/change-password', { currentPassword: 'nie-to-haslo', newPassword: 'Nowe-haslo-2026' });
  assert.strictEqual(r.status, 400);
  assert.strictEqual(r.body.code, 'bad_password');
  r = await u.c.req('POST', '/api/wiki/auth/change-password', { currentPassword: u.password, newPassword: '1111111111' });
  assert.strictEqual(r.status, 400);
  r = await u.c.req('POST', '/api/wiki/auth/change-password', { currentPassword: u.password, newPassword: 'Nowe-haslo-2026' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await u.c.req('GET', '/api/wiki/auth/me')).status, 200, 'biezaca sesja zostaje');
  assert.strictEqual((await other.req('GET', '/api/wiki/auth/me')).status, 401, 'inne sesje uniewaznione');
  assert.strictEqual((await client(srv).req('POST', '/api/wiki/auth/login', { username: u.username, password: u.password })).status, 401);
  assert.strictEqual((await client(srv).req('POST', '/api/wiki/auth/login', { username: u.username, password: 'Nowe-haslo-2026' })).status, 200);
  r = await client(srv).req('POST', '/api/wiki/auth/change-password', { currentPassword: 'x', newPassword: 'Nowe-haslo-2027' });
  assert.strictEqual(r.status, 401);
});

test('profil: zmiana nazwy wyswietlanej z walidacja', async () => {
  const u = await makeActiveUser(srv);
  let r = await u.c.req('PATCH', '/api/wiki/auth/profile', { displayName: ' Nowa\u0000 Nazwa ' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.user.displayName, 'Nowa Nazwa');
  r = await u.c.req('PATCH', '/api/wiki/auth/profile', { displayName: 'x'.repeat(41) });
  assert.strictEqual(r.status, 400);
  r = await u.c.req('PATCH', '/api/wiki/auth/profile', { displayName: 5 });
  assert.strictEqual(r.status, 400);
  r = await u.c.req('PATCH', '/api/wiki/auth/profile', { displayName: '' });
  assert.strictEqual(r.body.user.displayName, u.username);
  r = await u.c.req('GET', '/api/wiki/ping');
  assert.strictEqual(r.body.user.displayName, u.username);
});

test('wylogowanie: kasuje sesje serwerowo (stary token juz nie dziala); logout-all kasuje wszystkie', async () => {
  const u = await makeActiveUser(srv);
  const token = u.c.cookie;
  let r = await u.c.req('POST', '/api/wiki/auth/logout');
  assert.strictEqual(r.status, 200);
  assert.match(r.setCookie, /wiki_session=;/);
  r = await client(srv).req('GET', '/api/wiki/auth/me', undefined, { cookie: `wiki_session=${token}` });
  assert.strictEqual(r.status, 401);
  assert.strictEqual((await client(srv).req('POST', '/api/wiki/auth/logout')).status, 200, 'wylogowanie bez sesji tez 200');

  const a = client(srv);
  const b = client(srv);
  for (const x of [a, b]) assert.strictEqual((await x.req('POST', '/api/wiki/auth/login', { username: u.username, password: u.password })).status, 200);
  r = await a.req('POST', '/api/wiki/auth/logout-all');
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await b.req('GET', '/api/wiki/auth/me')).status, 401);
  assert.strictEqual((await client(srv).req('POST', '/api/wiki/auth/logout-all')).status, 401);
});

test('maks. 10 sesji na konto: najdawniej uzywana wypada', async () => {
  const u = await makeActiveUser(srv);
  const first = u.c;
  const rest = [];
  for (let i = 0; i < 10; i++) {
    const c = client(srv);
    assert.strictEqual((await c.req('POST', '/api/wiki/auth/login', { username: u.username, password: u.password })).status, 200);
    rest.push(c);
  }
  assert.strictEqual((await first.req('GET', '/api/wiki/auth/me')).status, 401);
  for (const c of rest) assert.strictEqual((await c.req('GET', '/api/wiki/auth/me')).status, 200);
});

test('admin: disable/reject kasuja sesje i blokuja logowanie, enable przywraca, reset hasla, usuniecie konta', async () => {
  const a = admin(srv);
  const u = await makeActiveUser(srv);
  let r = await a.req('POST', `/api/wiki/admin/users/${u.id}/disable`);
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await u.c.req('GET', '/api/wiki/auth/me')).status, 401);
  r = await client(srv).req('POST', '/api/wiki/auth/login', { username: u.username, password: u.password });
  assert.strictEqual(r.status, 403);
  assert.strictEqual(r.body.code, 'disabled');
  r = await a.req('POST', `/api/wiki/admin/users/${u.id}/enable`);
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await u.c.req('POST', '/api/wiki/auth/login', { username: u.username, password: u.password })).status, 200);
  r = await a.req('POST', `/api/wiki/admin/users/${u.id}/reject`);
  assert.strictEqual(r.body.user.status, 'rejected');
  assert.strictEqual((await u.c.req('GET', '/api/wiki/auth/me')).status, 401);
  assert.strictEqual((await client(srv).req('POST', '/api/wiki/auth/login', { username: u.username, password: u.password })).body.code, 'disabled');
  await a.req('POST', `/api/wiki/admin/users/${u.id}/approve`);

  // reset hasla: walidacja, uniewaznia sesje, nowe haslo dziala
  assert.strictEqual((await u.c.req('POST', '/api/wiki/auth/login', { username: u.username, password: u.password })).status, 200);
  r = await a.req('POST', `/api/wiki/admin/users/${u.id}/reset-password`, { password: 'krotkie' });
  assert.strictEqual(r.status, 400);
  r = await a.req('POST', `/api/wiki/admin/users/${u.id}/reset-password`, { password: 'Reset-przez-admina-1' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await u.c.req('GET', '/api/wiki/auth/me')).status, 401);
  assert.strictEqual((await client(srv).req('POST', '/api/wiki/auth/login', { username: u.username, password: 'Reset-przez-admina-1' })).status, 200);
  r = await a.req('POST', '/api/wiki/admin/users/nie-ma/reset-password', { password: 'Reset-przez-admina-1' });
  assert.strictEqual(r.status, 404);
  r = await client(srv).req('POST', `/api/wiki/admin/users/${u.id}/reset-password`, { password: 'Reset-przez-admina-2' });
  assert.strictEqual(r.status, 401);

  // usuniecie
  const c2 = client(srv);
  await c2.req('POST', '/api/wiki/auth/login', { username: u.username, password: 'Reset-przez-admina-1' });
  assert.strictEqual((await client(srv).req('DELETE', `/api/wiki/admin/users/${u.id}`)).status, 401);
  r = await a.req('DELETE', `/api/wiki/admin/users/${u.id}`);
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await c2.req('GET', '/api/wiki/auth/me')).status, 401);
  assert.strictEqual((await client(srv).req('POST', '/api/wiki/auth/login', { username: u.username, password: 'Reset-przez-admina-1' })).status, 401);
  assert.strictEqual((await a.req('DELETE', `/api/wiki/admin/users/${u.id}`)).status, 404);
  assert.ok(!dbSessions(dataDir).some((s) => s.userId === u.id), 'sesje usunietego konta skasowane z bazy');
  // login wolny ponownie
  r = await client(srv).req('POST', '/api/wiki/auth/register', { username: u.username, password: 'Dlugie-haslo-99' });
  assert.strictEqual(r.status, 201);
});

test('trasa chroniona requireUser: POST wymaga sesji i naglowka', async () => {
  const u = await makeActiveUser(srv);
  assert.strictEqual((await u.c.req('POST', '/api/wiki/ping', {})).status, 200);
  assert.strictEqual((await u.c.req('POST', '/api/wiki/ping', {}, { 'x-wiki-client': null })).status, 403);
  assert.strictEqual((await client(srv).req('POST', '/api/wiki/ping', {})).status, 401);
});

test('rownolegle rejestracje tego samego loginu: tylko jedna wygrywa, baza spojna', async () => {
  const results = await Promise.all(
    Array.from({ length: 4 }, (_, i) => client(srv).req('POST', '/api/wiki/auth/register', { username: i % 2 ? 'RACE_user' : 'race_user', password: `Wyscig-haslo-${i}0` }))
  );
  const codes = results.map((r) => r.status).sort();
  assert.deepStrictEqual(codes, [201, 409, 409, 409]);
  const users = dbUsers(dataDir);
  assert.strictEqual(users.filter((u) => u.usernameLower === 'race_user').length, 1);
  assert.ok(!fs.readdirSync(dataDir).some((f) => f.endsWith('.tmp')), 'brak plikow tymczasowych');
});

test('rola admin: make-admin tylko dla aktywnych, adminFromSession, countActiveAdmins, ochrona ostatniego admina', async () => {
  let pwDisabled = false;
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'admins-'));
  const s = await startServer(dir, { isPasswordLoginDisabled: () => pwDisabled });
  try {
    const a = admin(s);
    const u = await makeActiveUser(s);
    await client(s).req('POST', '/api/wiki/auth/register', { username: 'pending_adm', password: 'Dlugie-haslo-99' });
    const pending = (await a.req('GET', '/api/wiki/admin/users')).body.users.find((x) => x.username === 'pending_adm');
    let r = await a.req('POST', `/api/wiki/admin/users/${pending.id}/make-admin`);
    assert.strictEqual(r.status, 409);
    assert.strictEqual((await u.c.req('GET', '/api/wiki/admin-check')).body.admin, null);
    r = await a.req('POST', `/api/wiki/admin/users/${u.id}/make-admin`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.user.role, 'admin');
    r = await u.c.req('GET', '/api/wiki/admin-check');
    assert.strictEqual(r.body.admin.role, 'admin');
    assert.strictEqual(r.body.count, 1);
    pwDisabled = true;
    assert.strictEqual((await a.req('POST', `/api/wiki/admin/users/${u.id}/revoke-admin`)).status, 409);
    assert.strictEqual((await a.req('POST', `/api/wiki/admin/users/${u.id}/disable`)).status, 409);
    assert.strictEqual((await a.req('POST', `/api/wiki/admin/users/${u.id}/reject`)).status, 409);
    pwDisabled = false;
    r = await a.req('POST', `/api/wiki/admin/users/${u.id}/revoke-admin`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.user.role, 'user');
    assert.strictEqual((await u.c.req('GET', '/api/wiki/admin-check')).body.count, 0);
  } finally {
    await s.stop();
  }
});

test('uszkodzony stary plik kont nie zostaje nadpisany ani przemianowany (import i zapis kont wylaczone)', async () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'broken-'));
  fs.writeFileSync(path.join(dir, 'wiki-users.json'), '{ to nie jest json');
  const origErr = console.error;
  console.error = () => {};
  let s;
  try {
    s = await startServer(dir);
    const r = await client(s).req('POST', '/api/wiki/auth/register', { username: 'po_awarii', password: 'Dlugie-haslo-99' });
    assert.strictEqual(r.status, 500);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'wiki-users.json'), 'utf8'), '{ to nie jest json');
    assert.ok(!fs.readdirSync(dir).some((f) => f.includes('.migrated-')));
  } finally {
    console.error = origErr;
    if (s) await s.stop();
  }
});

test('zly klucz: baza sie nie otwiera, plik nienaruszony, trasy kont 500, poprawny klucz dalej dziala', async () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'wrongkey-'));
  let s = await startServer(dir);
  const u = await makeActiveUser(s, { username: 'klucz_user' });
  await s.stop();
  const dbFile = path.join(dir, 'wiki.db');
  const before = sha256File(dbFile);
  assert.notStrictEqual(fs.readFileSync(dbFile).subarray(0, 16).toString('latin1'), 'SQLite format 3\u0000');
  const origErr = console.error;
  console.error = () => {};
  process.env.WIKI_DATA_KEY = crypto.randomBytes(32).toString('hex');
  try {
    assert.throws(() => openWikiDb(dir), /Nie można otworzyć zaszyfrowanej bazy/);
    s = await startServer(dir);
    let r = await client(s).req('POST', '/api/wiki/auth/register', { username: 'zly_klucz', password: 'Dlugie-haslo-99' });
    assert.strictEqual(r.status, 500);
    r = await client(s).req('POST', '/api/wiki/auth/login', { username: u.username, password: u.password });
    assert.strictEqual(r.status, 500);
    r = await client(s).req('GET', '/api/wiki/auth/me', undefined, { cookie: `wiki_session=${u.c.cookie}` });
    assert.strictEqual(r.status, 500);
    assert.strictEqual((await admin(s).req('GET', '/api/wiki/admin/users')).status, 500);
    assert.strictEqual(s.auth.countActiveAdmins(), 0);
    await s.stop();
    s = null;
    assert.strictEqual(sha256File(dbFile), before, 'plik bazy nie moze zostac zmieniony');
  } finally {
    delete process.env.WIKI_DATA_KEY;
    console.error = origErr;
    if (s) await s.stop();
  }
  // z wlasciwym kluczem wszystko na miejscu (konto i sesja)
  s = await startServer(dir);
  try {
    const r = await client(s).req('GET', '/api/wiki/auth/me', undefined, { cookie: `wiki_session=${u.c.cookie}` });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.user.username, 'klucz_user');
  } finally {
    await s.stop();
  }
});

test('import starych plikow wiki-users.json / wiki-sessions.json: hasla, notatki, ID, role i wazne sesje przeniesione; pliki *.migrated-*', async () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'legacy-'));
  const key = cu.loadOrCreateKey(dir);
  const t = Date.now();
  const iso = new Date(t - 40 * 86400 * 1000).toISOString();
  const mk = async (id, username, password, extra = {}) => ({
    id,
    username,
    usernameLower: username.toLowerCase(),
    displayName: username,
    passwordHash: await cu.hashPassword(password),
    status: 'active',
    noteEnc: '',
    createdAt: iso,
    approvedAt: iso,
    lastLoginAt: null,
    ...extra,
  });
  const users = [
    await mk('11111111-1111-4111-8111-111111111111', 'Stary.Admin', 'Stare-haslo-admina-1', { role: 'admin', noteEnc: cu.encrypt('notatka TAJNA-LEGACY', key) }),
    await mk('22222222-2222-4222-8222-222222222222', 'stary_user', 'Stare-haslo-usera-1'),
    await mk('33333333-3333-4333-8333-333333333333', 'czekajacy', 'Stare-haslo-czeka-1', { status: 'pending', approvedAt: null }),
    { id: 'zly-rekord' }, // pominiety
  ];
  const tokAdmin = cu.newToken();
  const tokUser = cu.newToken();
  const tokExpired = cu.newToken();
  const tokOrphan = cu.newToken();
  const sessions = {
    [cu.hashToken(tokAdmin)]: { userId: users[0].id, createdAt: t - 5 * 86400 * 1000, refreshedAt: t - 86400 * 1000 },
    [cu.hashToken(tokUser)]: { userId: users[1].id, createdAt: t - 3600 * 1000, refreshedAt: t - 3600 * 1000 },
    [cu.hashToken(tokExpired)]: { userId: users[1].id, createdAt: t - 60 * 86400 * 1000, refreshedAt: t - 31 * 86400 * 1000 },
    [cu.hashToken(tokOrphan)]: { userId: 'nie-istnieje', createdAt: t, refreshedAt: t },
  };
  fs.writeFileSync(path.join(dir, 'wiki-users.json'), JSON.stringify({ users }, null, 2));
  fs.writeFileSync(path.join(dir, 'wiki-sessions.json'), JSON.stringify({ sessions }));
  const origLog = console.log;
  console.log = () => {};
  let s;
  try {
    s = await startServer(dir);
  } finally {
    console.log = origLog;
  }
  try {
    const files = fs.readdirSync(dir);
    assert.ok(!files.includes('wiki-users.json') && !files.includes('wiki-sessions.json'), 'stare pliki przemianowane');
    assert.ok(files.some((f) => /^wiki-users\.json\.migrated-/.test(f)));
    assert.ok(files.some((f) => /^wiki-sessions\.json\.migrated-/.test(f)));
    // stara sesja dziala bez ponownego logowania
    let r = await client(s).req('GET', '/api/wiki/auth/me', undefined, { cookie: `wiki_session=${tokUser}` });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.user.id, users[1].id);
    r = await client(s).req('GET', '/api/wiki/admin-check', undefined, { cookie: `wiki_session=${tokAdmin}` });
    assert.strictEqual(r.body.admin.username, 'Stary.Admin');
    assert.strictEqual(r.body.count, 1);
    assert.strictEqual((await client(s).req('GET', '/api/wiki/auth/me', undefined, { cookie: `wiki_session=${tokExpired}` })).status, 401);
    assert.strictEqual(dbSessions(dir).length, 2, 'wygasla i osierocona sesja pominiete');
    // stare haslo dziala, notatka odszyfrowana, ID bez zmian, kolejnosc i status zachowane
    r = await client(s).req('POST', '/api/wiki/auth/login', { username: 'stary.admin', password: 'Stare-haslo-admina-1' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.user.id, users[0].id);
    r = await client(s).req('POST', '/api/wiki/auth/login', { username: 'czekajacy', password: 'Stare-haslo-czeka-1' });
    assert.strictEqual(r.body.code, 'pending');
    const list = (await admin(s).req('GET', '/api/wiki/admin/users')).body.users;
    assert.strictEqual(list.length, 3);
    assert.strictEqual(list.find((x) => x.username === 'Stary.Admin').note, 'notatka TAJNA-LEGACY');
    assert.strictEqual(list.find((x) => x.username === 'Stary.Admin').role, 'admin');
    assert.match(dbUsers(dir)[0].noteEnc, /^v1:/);
    // unikalnosc loginu obejmuje zaimportowane konta
    r = await client(s).req('POST', '/api/wiki/auth/register', { username: 'STARY_USER', password: 'Dlugie-haslo-99' });
    assert.strictEqual(r.status, 409);
    await s.stop();
    // ponowny start: brak ponownego importu (nawet gdy ktos podrzuci stare pliki)
    fs.writeFileSync(path.join(dir, 'wiki-users.json'), JSON.stringify({ users: [await mk('44444444-4444-4444-8444-444444444444', 'podrzucony', 'Stare-haslo-podrz-1')] }));
    s = await startServer(dir);
    assert.strictEqual(dbUsers(dir).length, 3);
    assert.ok(fs.existsSync(path.join(dir, 'wiki-users.json')), 'plik nieuzywany zostaje nietkniety');
  } finally {
    if (s) await s.stop();
  }
});

// ---------- uruchomienie ----------

// ---------- uprawnienia i awatary ----------
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const putAvatar = (srv, u, body, type = 'image/png') =>
  fetch(`${srv.base}/api/wiki/auth/avatar`, { method: 'PUT', headers: { cookie: `wiki_session=${u.c.cookie}`, 'x-wiki-client': '1', 'x-forwarded-for': u.c.ip, 'content-type': type }, body });

test('uprawnienia: nadawane przez admina, widoczne w publicUser i userFromSession; admin ma wszystkie', async () => {
  const u = await makeActiveUser(srv);
  const a = admin(srv);
  assert.deepStrictEqual((await u.c.req('GET', '/api/wiki/auth/me')).body.user.permissions, []);
  assert.strictEqual((await a.req('POST', `/api/wiki/admin/users/${u.id}/permissions`, { permissions: ['root'] })).status, 400);
  assert.strictEqual((await a.req('POST', `/api/wiki/admin/users/${u.id}/permissions`, { permissions: 'wakacje' })).status, 400);
  assert.strictEqual((await a.req('POST', '/api/wiki/admin/users/nie-ma/permissions', { permissions: [] })).status, 404);
  assert.strictEqual((await client(srv).req('POST', `/api/wiki/admin/users/${u.id}/permissions`, { permissions: ['wakacje'] })).status, 401);
  const r = await a.req('POST', `/api/wiki/admin/users/${u.id}/permissions`, { permissions: ['wakacje', 'wakacje'] });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body.user.permissions, ['wakacje']);
  assert.deepStrictEqual((await u.c.req('GET', '/api/wiki/auth/me')).body.user.permissions, ['wakacje']);
  assert.deepStrictEqual((await u.c.req('GET', '/api/wiki/session-user')).body.user.permissions, ['wakacje']);
  // odebranie
  await a.req('POST', `/api/wiki/admin/users/${u.id}/permissions`, { permissions: [] });
  assert.deepStrictEqual((await u.c.req('GET', '/api/wiki/auth/me')).body.user.permissions, []);
  // administrator ma wszystkie uprawnienia
  await a.req('POST', `/api/wiki/admin/users/${u.id}/make-admin`);
  assert.deepStrictEqual((await u.c.req('GET', '/api/wiki/auth/me')).body.user.permissions, ['wakacje']);
});

test('userFromSession: zapisy (POST) z obcym Origin sa odrzucane, GET dziala', async () => {
  const u = await makeActiveUser(srv);
  assert.ok((await u.c.req('GET', '/api/wiki/session-user')).body.user);
  const host = new URL(srv.base).host;
  assert.ok((await u.c.req('POST', '/api/wiki/session-user', {}, { origin: `http://${host}` })).body.user);
  // obcy Origin na /api/wiki zatrzymuje juz csrfGuard (403); userFromSession sam tez odrzuca
  assert.strictEqual((await u.c.req('POST', '/api/wiki/session-user', {}, { origin: 'https://evil.example' })).status, 403);
  assert.strictEqual((await client(srv).req('GET', '/api/wiki/session-user')).body.user, null);
});

test('avatar: wgranie, publiczny odczyt, wersja w adresie, usuniecie; zle pliki odrzucane', async () => {
  const u = await makeActiveUser(srv);
  assert.strictEqual((await u.c.req('GET', '/api/wiki/auth/me')).body.user.avatar, null);
  assert.strictEqual((await fetch(`${srv.base}/api/avatars/${u.id}`)).status, 404);
  // bez sesji
  const anon = { c: { cookie: 'x'.repeat(43), ip: freshIp() } };
  assert.strictEqual((await putAvatar(srv, anon, PNG_1X1)).status, 401);
  // zly format / za duzy / SVG
  assert.strictEqual((await putAvatar(srv, u, Buffer.from('to nie jest obraz, tylko tekst'))).status, 415);
  assert.strictEqual((await putAvatar(srv, u, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'image/svg+xml')).status, 415);
  assert.strictEqual((await putAvatar(srv, u, Buffer.concat([PNG_1X1, Buffer.alloc(200 * 1024)]))).status, 413);
  // brak naglowka X-Wiki-Client = CSRF
  const noCsrf = await fetch(`${srv.base}/api/wiki/auth/avatar`, { method: 'PUT', headers: { cookie: `wiki_session=${u.c.cookie}`, 'content-type': 'image/png' }, body: PNG_1X1 });
  assert.strictEqual(noCsrf.status, 403);
  // poprawny
  const ok = await putAvatar(srv, u, PNG_1X1);
  assert.strictEqual(ok.status, 200);
  const user = (await ok.json()).user;
  assert.ok(user.avatar.startsWith(`/api/avatars/${u.id}?v=`) && /=\d+$/.test(user.avatar), user.avatar);
  const img = await fetch(srv.base + user.avatar); // publiczny
  assert.strictEqual(img.status, 200);
  assert.strictEqual(img.headers.get('content-type'), 'image/png');
  assert.strictEqual(img.headers.get('x-content-type-options'), 'nosniff');
  assert.match(img.headers.get('cache-control'), /immutable/);
  assert.ok(Buffer.from(await img.arrayBuffer()).equals(PNG_1X1));
  assert.strictEqual((await fetch(`${srv.base}/api/avatars/../../etc/passwd`)).status, 404);
  assert.strictEqual((await fetch(`${srv.base}/api/avatars/not-a-uuid`)).status, 404);
  // lookup (autor obiektu): nazwa i awatar, bez loginu
  const info = (await client(srv).req('GET', `/api/wiki/lookup/${u.id}`)).body.info;
  assert.deepStrictEqual(Object.keys(info).sort(), ['avatar', 'name']);
  // usuniecie
  const del = await u.c.req('DELETE', '/api/wiki/auth/avatar');
  assert.strictEqual(del.status, 200);
  assert.strictEqual(del.body.user.avatar, null);
  assert.strictEqual((await fetch(`${srv.base}/api/avatars/${u.id}`)).status, 404);
});

test('avatar znika razem z kontem (usuniecie konta przez admina)', async () => {
  const u = await makeActiveUser(srv);
  await putAvatar(srv, u, PNG_1X1);
  assert.strictEqual((await fetch(`${srv.base}/api/avatars/${u.id}`)).status, 200);
  assert.strictEqual((await admin(srv).req('DELETE', `/api/wiki/admin/users/${u.id}`)).status, 200);
  assert.strictEqual((await fetch(`${srv.base}/api/avatars/${u.id}`)).status, 404);
});

(async () => {
  let passed = 0;
  let failed = 0;
  for (const t of tests) {
    const start = realNow();
    try {
      await t.fn();
      passed++;
      console.log(`PASS  ${t.name} (${realNow() - start} ms)`);
    } catch (e) {
      failed++;
      console.log(`FAIL  ${t.name}\n      ${(e && e.stack) || e}`);
    }
  }
  if (srv) await srv.stop();
  Date.now = realNow;
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log(`\n${passed} PASS, ${failed} FAIL`);
  process.exit(failed ? 1 : 0);
})();
