'use strict';
// Konta wiki: rejestracja (konto czeka na akceptacje admina), logowanie, sesje w ciasteczku, panel admina.
// Dane w zaszyfrowanej bazie data/wiki.db (db.js, SQLCipher):
//   wiki_users    (id, username_lower UNIQUE, status, role, data = rekord User jako JSON; noteEnc dodatkowo AES-256-GCM)
//   wiki_sessions (token_hash = sha256(token), user_id -> wiki_users ON DELETE CASCADE, created_at, refreshed_at)
// Do klienta trafia tylko token w ciasteczku HttpOnly; na serwerze zapisany jest wylacznie jego skrot.
// Stare pliki wiki-users.json / wiki-sessions.json sa jednorazowo importowane i zmieniane na *.migrated-<czas>.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cu = require('./cryptoUtil');
const { openWikiDb, ensureSchema, closeWikiDb } = require('./db');

const COOKIE = 'wiki_session';
const DAY = 24 * 60 * 60 * 1000;
const SESSION_IDLE_MS = 30 * DAY; // sesja przesuwna: 30 dni od ostatniej aktywnosci
const SESSION_MAX_MS = 365 * DAY; // twardy limit od zalogowania
const REFRESH_AFTER_MS = 12 * 60 * 60 * 1000; // odswiezaj nie czesciej niz co 12 h
const MAX_SESSIONS_PER_USER = 10;

const IP_WINDOW_MS = 10 * 60 * 1000;
const IP_MAX_FAILS = 20;
const USER_FREE_FAILS = 5; // po tylu bledach blokada
const USER_LOCK_BASE_MS = 5 * 60 * 1000; // 5 min, potem podwajana
const USER_LOCK_MAX_MS = 60 * 60 * 1000; // do 1 h
const USER_FAIL_RESET_MS = 24 * 60 * 60 * 1000;
const REG_WINDOW_MS = 60 * 60 * 1000;
const REG_MAX = 5;
const MAX_PENDING = 100; // bezpiecznik na zasypanie pliku zgloszeniami

const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,24}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const STATUSES = ['pending', 'active', 'rejected', 'disabled'];
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const ERR_AUTH = { error: 'Wymagane logowanie', code: 'auth' };
const ERR_BAD_LOGIN = { error: 'Nieprawidłowy login lub hasło' };

const cleanText = (s) => String(s).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
const bodyOf = (req) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});
const retryAfter = (res, ms, error) => {
  const sec = Math.max(1, Math.ceil(ms / 1000));
  res.set('Retry-After', String(sec));
  return res.status(429).json({ error: error || `Zbyt wiele prób. Spróbuj ponownie za ${sec} s.`, code: 'rate', retryAfter: sec });
};

// Zasady hasla; zwraca komunikat bledu albo null
function passwordProblem(password, username) {
  if (typeof password !== 'string' || password.length < 10) return 'Hasło musi mieć co najmniej 10 znaków';
  if (password.length > 200) return 'Hasło może mieć maks. 200 znaków';
  if (username && password.toLowerCase() === String(username).toLowerCase()) return 'Hasło nie może być takie samo jak login';
  if (/^\d+$/.test(password)) return 'Hasło nie może składać się z samych cyfr';
  if (new Set(password).size <= 1) return 'Hasło jest zbyt proste';
  return null;
}

// displayName: undefined/'' -> fallback; zwraca { value } albo { error }
function parseDisplayName(raw, fallback) {
  if (raw === undefined || raw === null) return { value: fallback };
  if (typeof raw !== 'string') return { error: 'Niepoprawna nazwa wyświetlana' };
  const v = cleanText(raw);
  if (v.length > 40) return { error: 'Nazwa wyświetlana może mieć maks. 40 znaków' };
  return { value: v || fallback };
}

// Uprawnienia nadawane w panelu admina (administrator ma wszystkie): wakacje = dodawanie obiektow na stronie Wakacje
const PERMISSIONS = ['wakacje'];
const permissionsOf = (u) => (u.role === 'admin' ? PERMISSIONS.slice() : Array.isArray(u.permissions) ? u.permissions.filter((p) => PERMISSIONS.includes(p)) : []);
const AVATAR_MAX = 150 * 1024;

// Rozpoznanie obrazu po zawartosci (JPEG/PNG/WebP); SVG i GIF nie sa dozwolone
function sniffAvatar(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName || u.username,
    role: u.role === 'admin' ? 'admin' : 'user',
    permissions: permissionsOf(u),
    avatar: u.avatarV ? `/api/avatars/${u.id}?v=${u.avatarV}` : null,
  };
}

function parseCookies(header) {
  const out = {};
  if (typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k || Object.prototype.hasOwnProperty.call(out, k)) continue;
    out[k] = part.slice(i + 1).trim();
  }
  return out;
}

module.exports = function registerWikiAuth({ app, isAdminRequest, dataDir, isPasswordLoginDisabled = () => false }) {
  const LEGACY_USERS_FILE = path.join(dataDir, 'wiki-users.json');
  const LEGACY_SESSIONS_FILE = path.join(dataDir, 'wiki-sessions.json');
  const key = cu.loadOrCreateKey(dataDir);
  const now = () => Date.now();
  const sessionValid = (s, t) => s && t - s.refreshedAt < SESSION_IDLE_MS && t - s.createdAt < SESSION_MAX_MS;

  // ---------- Baza ----------
  // Blad otwarcia (zly klucz, uszkodzony plik) nie zatrzymuje serwera: trasy kont zwracaja 500, plik bazy nie jest ruszany.
  // usersBroken: stary plik kont istnieje, ale jest nieczytelny - zapis kont zablokowany, zeby nie zgubic kont przy imporcie.
  const rowUser = (row) => (row ? JSON.parse(row.data) : null);
  const userParams = (u) => ({ id: u.id, lower: u.usernameLower, status: u.status, role: u.role === 'admin' ? 'admin' : null, data: JSON.stringify(u) });
  let db = null;
  let usersBroken = false;
  let q = null; // przygotowane zapytania
  try {
    db = openWikiDb(dataDir);
    ensureSchema(db, 'auth', [
      `CREATE TABLE wiki_users (
         id TEXT PRIMARY KEY,
         username_lower TEXT NOT NULL UNIQUE,
         status TEXT NOT NULL,
         role TEXT,
         data TEXT NOT NULL
       );
       CREATE TABLE wiki_sessions (
         token_hash TEXT PRIMARY KEY,
         user_id TEXT NOT NULL REFERENCES wiki_users(id) ON DELETE CASCADE,
         created_at INTEGER NOT NULL,
         refreshed_at INTEGER NOT NULL
       );
       CREATE INDEX wiki_sessions_user ON wiki_sessions(user_id);`,
      // awatary uzytkownikow (male obrazy; plik wskazuje wersja avatarV w rekordzie konta)
      `CREATE TABLE wiki_avatars (
         user_id TEXT PRIMARY KEY REFERENCES wiki_users(id) ON DELETE CASCADE,
         mime TEXT NOT NULL,
         data BLOB NOT NULL
       );`,
    ]);
    q = {
      userById: db.prepare('SELECT data FROM wiki_users WHERE id = ?'),
      userByName: db.prepare('SELECT data FROM wiki_users WHERE username_lower = ?'),
      allUsers: db.prepare('SELECT data FROM wiki_users ORDER BY rowid'),
      countUsers: db.prepare('SELECT count(*) AS n FROM wiki_users'),
      countPending: db.prepare("SELECT count(*) AS n FROM wiki_users WHERE status = 'pending'"),
      countAdmins: db.prepare("SELECT count(*) AS n FROM wiki_users WHERE role = 'admin' AND status = 'active' AND id <> ?"),
      insertUser: db.prepare('INSERT INTO wiki_users(id, username_lower, status, role, data) VALUES(@id, @lower, @status, @role, @data)'),
      updateUser: db.prepare('UPDATE wiki_users SET username_lower = @lower, status = @status, role = @role, data = @data WHERE id = @id'),
      deleteUser: db.prepare('DELETE FROM wiki_users WHERE id = ?'),
      session: db.prepare('SELECT user_id AS userId, created_at AS createdAt, refreshed_at AS refreshedAt FROM wiki_sessions WHERE token_hash = ?'),
      insertSession: db.prepare('INSERT OR REPLACE INTO wiki_sessions(token_hash, user_id, created_at, refreshed_at) VALUES(?, ?, ?, ?)'),
      touchSession: db.prepare('UPDATE wiki_sessions SET refreshed_at = ? WHERE token_hash = ?'),
      deleteSession: db.prepare('DELETE FROM wiki_sessions WHERE token_hash = ?'),
      // ponad limit: wypadaja najdawniej uzywane (rowid rozstrzyga remisy - kolejnosc logowan)
      trimSessions: db.prepare(
        'DELETE FROM wiki_sessions WHERE token_hash IN (SELECT token_hash FROM wiki_sessions WHERE user_id = ? ORDER BY refreshed_at DESC, rowid DESC LIMIT -1 OFFSET ?)'
      ),
      killSessions: db.prepare('DELETE FROM wiki_sessions WHERE user_id = ? AND token_hash <> ?'),
      avatarGet: db.prepare('SELECT mime, data FROM wiki_avatars WHERE user_id = ?'),
      avatarSet: db.prepare('INSERT OR REPLACE INTO wiki_avatars(user_id, mime, data) VALUES(?, ?, ?)'),
      avatarDel: db.prepare('DELETE FROM wiki_avatars WHERE user_id = ?'),
      expireSessions: db.prepare('DELETE FROM wiki_sessions WHERE ? - refreshed_at >= ? OR ? - created_at >= ?'),
    };
    importLegacy();
  } catch (e) {
    console.error(`Wiki: baza kont niedostępna (${e.message}) - logowanie i zapis kont wyłączone`);
    db = null;
    q = null;
  }

  const DB_DOWN = 'Baza kont wiki jest niedostępna';
  const ensureDb = () => {
    if (!q) throw new Error(DB_DOWN);
  };
  const findById = (id) => (ensureDb(), rowUser(q.userById.get(String(id))));
  const findByName = (name) => (ensureDb(), rowUser(q.userByName.get(String(name).toLowerCase())));
  const listUsers = () => (ensureDb(), q.allUsers.all().map(rowUser));
  const otherActiveAdmins = (id) => q.countAdmins.get(String(id)).n;
  const saveUser = (u) => q.updateUser.run(userParams(u));

  // Zmiana kont: fn wykonywane w jednej transakcji SQL (blad = wycofanie calosci; better-sqlite3 jest synchroniczne,
  // wiec transakcje nie przeplataja sie). Zwraca Promise dla zgodnosci z wywolaniami.
  async function mutateUsers(fn) {
    ensureDb();
    if (usersBroken) throw new Error('Plik kont wiki jest uszkodzony');
    return db.transaction(fn)();
  }

  // Usuwa sesje uzytkownika (opcjonalnie poza jedna); zapis natychmiastowy
  async function killSessions(userId, exceptHash) {
    ensureDb();
    q.killSessions.run(String(userId), exceptHash || '');
  }

  // ---------- Jednorazowy import starych plikow JSON ----------
  // Tylko gdy tabela kont jest pusta. Hashe hasel, zaszyfrowane pola i ID kont przenoszone bez zmian (sesje dzialaja dalej).
  // Pliki zmieniane na *.migrated-<czas> dopiero po zatwierdzeniu transakcji; nic nie jest kasowane.
  function importLegacy() {
    if (q.countUsers.get().n > 0) return;
    const readLegacy = (file) => {
      try {
        return { data: JSON.parse(fs.readFileSync(file, 'utf8')) };
      } catch (e) {
        return e.code === 'ENOENT' ? null : { error: e };
      }
    };
    const usersRaw = readLegacy(LEGACY_USERS_FILE);
    const sessionsRaw = readLegacy(LEGACY_SESSIONS_FILE);
    if (!usersRaw && !sessionsRaw) return;
    if (usersRaw && (usersRaw.error || !usersRaw.data || !Array.isArray(usersRaw.data.users))) {
      // nie importuj czesciowo i nie zakladaj nowych kont obok nieprzeniesionych - plik zostaje nietkniety
      usersBroken = true;
      console.error(`Wiki: nie można odczytać ${LEGACY_USERS_FILE} (${usersRaw.error ? usersRaw.error.message : 'zły format'}) - import i zapis kont wyłączone`);
      return;
    }
    if (sessionsRaw && sessionsRaw.error) console.error(`Wiki: nie można odczytać pliku sesji (${sessionsRaw.error.message}) - sesje nie zostaną przeniesione`);

    const imported = new Set();
    let skipped = 0;
    let sessionCount = 0;
    db.transaction(() => {
      for (const u of (usersRaw && usersRaw.data.users) || []) {
        if (!u || typeof u.id !== 'string' || typeof u.username !== 'string' || typeof u.passwordHash !== 'string' || !STATUSES.includes(u.status)) {
          skipped++;
          continue;
        }
        const rec = { ...u, usernameLower: typeof u.usernameLower === 'string' ? u.usernameLower : u.username.toLowerCase() };
        try {
          q.insertUser.run(userParams(rec));
          imported.add(rec.id);
        } catch (e) {
          if (!/UNIQUE|PRIMARY KEY/i.test(e.message)) throw e;
          skipped++; // duplikat id/loginu - pierwszy wygrywa
        }
      }
      const t = now();
      const sess = (sessionsRaw && !sessionsRaw.error && sessionsRaw.data && sessionsRaw.data.sessions) || {};
      for (const [h, s] of Object.entries(sess)) {
        if (/^[0-9a-f]{64}$/.test(h) && s && imported.has(s.userId) && Number.isFinite(s.createdAt) && Number.isFinite(s.refreshedAt) && sessionValid(s, t)) {
          q.insertSession.run(h, s.userId, s.createdAt, s.refreshedAt);
          sessionCount++;
        }
      }
      for (const id of imported) q.trimSessions.run(id, MAX_SESSIONS_PER_USER);
    })();

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    for (const [file, raw] of [
      [LEGACY_USERS_FILE, usersRaw],
      [LEGACY_SESSIONS_FILE, sessionsRaw],
    ]) {
      if (!raw || raw.error) continue;
      try {
        fs.renameSync(file, `${file}.migrated-${stamp}`);
      } catch (e) {
        console.error(`Wiki: nie można zmienić nazwy ${file} (${e.message}) - dane są już w bazie`);
      }
    }
    console.log(`Wiki: zaimportowano ${imported.size} kont i ${sessionCount} sesji do bazy${skipped ? ` (pominięto ${skipped} niepoprawnych)` : ''}`);
  }

  const isSecure = (req) => req.secure || process.env.NODE_ENV === 'production' || process.env.WIKI_COOKIE_SECURE === '1';
  function setSessionCookie(req, res, token, session) {
    const maxAge = Math.max(0, Math.min(SESSION_IDLE_MS, session.createdAt + SESSION_MAX_MS - now()));
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: isSecure(req), path: '/', maxAge });
  }
  function clearSessionCookie(req, res) {
    res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'lax', secure: isSecure(req), path: '/' });
  }

  async function createSession(req, res, user, prevHash) {
    const token = cu.newToken();
    const t = now();
    const session = { userId: user.id, createdAt: t, refreshedAt: t };
    ensureDb();
    // prevHash: stara sesja z tej przegladarki (przy ponownym logowaniu) nie jest juz potrzebna
    db.transaction(() => {
      if (prevHash) q.deleteSession.run(prevHash);
      q.insertSession.run(cu.hashToken(token), user.id, t, t);
      // maks. 10 sesji na konto: wypadaja najdawniej uzywane
      q.trimSessions.run(user.id, MAX_SESSIONS_PER_USER);
    })();
    setSessionCookie(req, res, token, session);
  }

  // Sesja z ciasteczka: { token, hash, session, user } albo null (wygasla/nieaktywne konto -> kasowana)
  function readSession(req) {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (!token || !TOKEN_RE.test(token)) return null;
    ensureDb();
    const hash = cu.hashToken(token);
    const session = q.session.get(hash);
    if (!session) return null;
    const user = findById(session.userId);
    if (!sessionValid(session, now()) || !user || user.status !== 'active') {
      q.deleteSession.run(hash);
      return null;
    }
    return { token, hash, session, user };
  }

  // Przedluzenie sesji przesuwnej (najwyzej raz na 12 h - nie piszemy do bazy przy kazdym zadaniu)
  function touch(req, res, s) {
    const t = now();
    if (t - s.session.refreshedAt > REFRESH_AFTER_MS) {
      s.session.refreshedAt = t;
      q.touchSession.run(t, s.hash);
      setSessionCookie(req, res, s.token, s.session);
    }
  }

  function requireUser(req, res, next) {
    let s;
    try {
      s = readSession(req);
    } catch (e) {
      return fail500(res, e, 'session');
    }
    if (!s) {
      if (req.headers.cookie && req.headers.cookie.includes(`${COOKIE}=`)) clearSessionCookie(req, res);
      return res.status(401).json(ERR_AUTH);
    }
    touch(req, res, s);
    req.wikiUser = publicUser(s.user);
    req.wikiSessionHash = s.hash;
    next();
  }

  // ---------- Ochrona CSRF + naglowki dla calego /api/wiki ----------
  const extraOrigins = String(process.env.WIKI_ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => {
      try {
        return new URL(o.trim()).host.toLowerCase();
      } catch (e) {
        return '';
      }
    })
    .filter(Boolean);

  function csrfGuard(req, res, next) {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    if (SAFE_METHODS.has(req.method)) return next();
    const deny = () => res.status(403).json({ error: 'Odrzucono żądanie (ochrona CSRF). Odśwież stronę.', code: 'csrf' });
    if (req.get('x-wiki-client') !== '1') return deny();
    if (req.get('sec-fetch-site') === 'cross-site') return deny();
    const origin = req.get('origin');
    if (origin !== undefined) {
      let host;
      try {
        host = new URL(origin).host.toLowerCase();
      } catch (e) {
        return deny();
      }
      const allowed = [String(req.get('x-forwarded-host') || '').split(',')[0].trim(), req.get('host') || '']
        .map((h) => h.toLowerCase())
        .filter(Boolean)
        .concat(extraOrigins);
      if (!host || !allowed.includes(host)) return deny();
    }
    next();
  }
  app.use('/api/wiki', csrfGuard);

  // ---------- Limity prob ----------
  const ipFails = new Map(); // ip -> [czasy nieudanych logowan]
  const userFails = new Map(); // username (lower) -> { count, last, lockedUntil }
  const regAttempts = new Map(); // ip -> [czasy rejestracji]

  const recentOf = (map, k, windowMs) => (map.get(k) || []).filter((t) => now() - t < windowMs);
  function ipBlockedMs(ip) {
    const recent = recentOf(ipFails, ip, IP_WINDOW_MS);
    ipFails.set(ip, recent);
    return recent.length >= IP_MAX_FAILS ? recent[0] + IP_WINDOW_MS - now() : 0;
  }
  function userBlockedMs(lower) {
    const f = userFails.get(lower);
    if (!f) return 0;
    if (now() - f.last > USER_FAIL_RESET_MS) {
      userFails.delete(lower);
      return 0;
    }
    return Math.max(0, f.lockedUntil - now());
  }
  function recordFail(ip, lower) {
    const t = now();
    if (ip) ipFails.set(ip, [...recentOf(ipFails, ip, IP_WINDOW_MS), t]);
    const f = userFails.get(lower) && t - userFails.get(lower).last <= USER_FAIL_RESET_MS ? userFails.get(lower) : { count: 0, last: t, lockedUntil: 0 };
    f.count += 1;
    f.last = t;
    if (f.count >= USER_FREE_FAILS) f.lockedUntil = t + Math.min(USER_LOCK_BASE_MS * 2 ** (f.count - USER_FREE_FAILS), USER_LOCK_MAX_MS);
    userFails.set(lower, f);
  }

  // Atrapa hasha dla nieistniejacych kont (staly czas odpowiedzi)
  const dummyHash = cu.hashPassword(crypto.randomBytes(24).toString('hex'));
  dummyHash.catch(() => {});

  // Okresowe sprzatanie wygaslych sesji i starych licznikow
  const cleanup = setInterval(() => {
    const t = now();
    try {
      if (q) q.expireSessions.run(t, SESSION_IDLE_MS, t, SESSION_MAX_MS);
    } catch (e) {
      console.error('Wiki: błąd sprzątania sesji:', e.message);
    }
    for (const [k] of ipFails) if (!recentOf(ipFails, k, IP_WINDOW_MS).length) ipFails.delete(k);
    for (const [k] of regAttempts) if (!recentOf(regAttempts, k, REG_WINDOW_MS).length) regAttempts.delete(k);
    for (const [k, f] of userFails) if (t - f.last > USER_FAIL_RESET_MS) userFails.delete(k);
  }, 60 * 60 * 1000);
  cleanup.unref();

  const fail500 = (res, e, where) => {
    console.error(`Wiki auth (${where}):`, e && e.message);
    return res.status(500).json({ error: 'Błąd serwera. Spróbuj ponownie.' });
  };

  // ---------- Trasy konta ----------
  app.post('/api/wiki/auth/register', async (req, res) => {
    try {
      const ip = req.ip || 'unknown';
      const recent = recentOf(regAttempts, ip, REG_WINDOW_MS);
      if (recent.length >= REG_MAX) return retryAfter(res, recent[0] + REG_WINDOW_MS - now(), 'Zbyt wiele rejestracji z tego adresu. Spróbuj później.');

      const b = bodyOf(req);
      const username = typeof b.username === 'string' ? b.username.trim() : '';
      if (!USERNAME_RE.test(username)) return res.status(400).json({ error: 'Login: 3–24 znaki, litery, cyfry oraz _ . -' });
      const pwErr = passwordProblem(b.password, username);
      if (pwErr) return res.status(400).json({ error: pwErr });
      const dn = parseDisplayName(b.displayName, username);
      if (dn.error) return res.status(400).json({ error: dn.error });
      if (b.note !== undefined && b.note !== null && typeof b.note !== 'string') return res.status(400).json({ error: 'Niepoprawna notatka' });
      const note = typeof b.note === 'string' ? b.note.replace(/\u0000/g, '').trim() : '';
      if (note.length > 300) return res.status(400).json({ error: 'Notatka może mieć maks. 300 znaków' });

      regAttempts.set(ip, [...recent, now()]);
      const passwordHash = await cu.hashPassword(b.password);
      const outcome = await mutateUsers(() => {
        const lower = username.toLowerCase();
        if (q.userByName.get(lower)) return 'taken';
        if (q.countPending.get().n >= MAX_PENDING) return 'full';
        try {
          q.insertUser.run(
            userParams({
              id: crypto.randomUUID(),
              username,
              usernameLower: lower,
              displayName: dn.value,
              passwordHash,
              status: 'pending',
              noteEnc: note ? cu.encrypt(note, key) : '',
              createdAt: new Date().toISOString(),
              approvedAt: null,
              lastLoginAt: null,
            })
          );
        } catch (e) {
          // UNIQUE(username_lower) - ostatnia linia obrony przed duplikatem
          if (e.code === 'SQLITE_CONSTRAINT_UNIQUE') return 'taken';
          throw e;
        }
        return 'ok';
      });
      if (outcome === 'taken') return res.status(409).json({ error: 'Ta nazwa użytkownika jest już zajęta' });
      if (outcome === 'full') return res.status(503).json({ error: 'Zbyt wiele zgłoszeń czeka na akceptację. Spróbuj później.' });
      res.status(201).json({ status: 'pending' });
    } catch (e) {
      fail500(res, e, 'register');
    }
  });

  app.post('/api/wiki/auth/login', async (req, res) => {
    try {
      const b = bodyOf(req);
      if (typeof b.username !== 'string' || typeof b.password !== 'string' || !b.username.trim() || !b.password) {
        return res.status(400).json({ error: 'Podaj login i hasło' });
      }
      if (b.username.length > 100 || b.password.length > 1000) return res.status(401).json(ERR_BAD_LOGIN);
      const ip = req.ip || 'unknown';
      const lower = b.username.trim().toLowerCase();

      const blocked = Math.max(ipBlockedMs(ip), userBlockedMs(lower));
      if (blocked > 0) return retryAfter(res, blocked);

      const user = findByName(lower);
      // zawsze liczymy scrypt (atrapa dla nieistniejacego konta)
      const ok = await cu.verifyPassword(b.password, user ? user.passwordHash : await dummyHash);
      if (!user || !ok) {
        recordFail(ip, lower);
        return res.status(401).json(ERR_BAD_LOGIN);
      }
      userFails.delete(lower);
      if (user.status === 'pending') return res.status(403).json({ code: 'pending', error: 'Konto czeka na akceptację administratora' });
      if (user.status !== 'active') return res.status(403).json({ code: 'disabled', error: 'Konto jest zablokowane. Skontaktuj się z administratorem.' });

      // przehashowanie przy zmianie parametrow scrypt
      const newHash = cu.needsRehash(user.passwordHash) ? await cu.hashPassword(b.password) : null;
      const oldHash = user.passwordHash;
      await mutateUsers(() => {
        const u = findById(user.id);
        if (!u) return;
        u.lastLoginAt = new Date().toISOString();
        if (newHash && u.passwordHash === oldHash) u.passwordHash = newHash;
        saveUser(u);
      });
      const fresh = findById(user.id);
      if (!fresh || fresh.status !== 'active') return res.status(401).json(ERR_BAD_LOGIN);

      // stara sesja z tej przegladarki (jesli byla) nie jest juz potrzebna
      const prevToken = parseCookies(req.headers.cookie)[COOKIE];
      await createSession(req, res, fresh, prevToken && TOKEN_RE.test(prevToken) ? cu.hashToken(prevToken) : null);
      res.json({ user: publicUser(fresh) });
    } catch (e) {
      fail500(res, e, 'login');
    }
  });

  app.post('/api/wiki/auth/logout', async (req, res) => {
    try {
      const token = parseCookies(req.headers.cookie)[COOKIE];
      if (token && TOKEN_RE.test(token)) {
        ensureDb();
        q.deleteSession.run(cu.hashToken(token));
      }
      clearSessionCookie(req, res);
      res.json({ ok: true });
    } catch (e) {
      fail500(res, e, 'logout');
    }
  });

  app.post('/api/wiki/auth/logout-all', requireUser, async (req, res) => {
    try {
      await killSessions(req.wikiUser.id);
      clearSessionCookie(req, res);
      res.json({ ok: true });
    } catch (e) {
      fail500(res, e, 'logout-all');
    }
  });

  // /me tylko sprawdza istniejaca sesje (nie tworzy nowej)
  app.get('/api/wiki/auth/me', requireUser, (req, res) => {
    res.json({ user: req.wikiUser });
  });

  app.post('/api/wiki/auth/change-password', requireUser, async (req, res) => {
    try {
      const b = bodyOf(req);
      const user = findById(req.wikiUser.id);
      if (typeof b.currentPassword !== 'string' || !b.currentPassword || b.currentPassword.length > 1000) {
        return res.status(400).json({ error: 'Podaj obecne hasło' });
      }
      const pwErr = passwordProblem(b.newPassword, user.username);
      if (pwErr) return res.status(400).json({ error: pwErr });

      const blocked = userBlockedMs(user.usernameLower);
      if (blocked > 0) return retryAfter(res, blocked);
      if (!(await cu.verifyPassword(b.currentPassword, user.passwordHash))) {
        recordFail(null, user.usernameLower);
        return res.status(400).json({ error: 'Obecne hasło jest nieprawidłowe', code: 'bad_password' });
      }
      userFails.delete(user.usernameLower);
      const passwordHash = await cu.hashPassword(b.newPassword);
      await mutateUsers(() => {
        const u = findById(user.id);
        if (u) {
          u.passwordHash = passwordHash;
          u.passwordChangedAt = new Date().toISOString();
          saveUser(u);
        }
      });
      await killSessions(user.id, req.wikiSessionHash);
      res.json({ ok: true });
    } catch (e) {
      fail500(res, e, 'change-password');
    }
  });

  app.patch('/api/wiki/auth/profile', requireUser, async (req, res) => {
    try {
      const b = bodyOf(req);
      if (typeof b.displayName !== 'string') return res.status(400).json({ error: 'Podaj nazwę wyświetlaną' });
      const user = findById(req.wikiUser.id);
      const dn = parseDisplayName(b.displayName, user.username);
      if (dn.error) return res.status(400).json({ error: dn.error });
      await mutateUsers(() => {
        const u = findById(user.id);
        if (u) {
          u.displayName = dn.value;
          saveUser(u);
        }
      });
      res.json({ user: publicUser(findById(user.id)) });
    } catch (e) {
      fail500(res, e, 'profile');
    }
  });

  // ---------- Avatar ----------
  // Obraz wgrywany jako surowe bajty (przegladarka zmniejsza go do ~256x256); zapis i usuniecie tylko dla wlasnego konta
  const express = require('express');
  const avatarBody = (req, res, next) =>
    express.raw({ type: () => true, limit: AVATAR_MAX })(req, res, (err) => {
      if (!err) return next();
      res.status(err.type === 'entity.too.large' ? 413 : 400).json({ error: err.type === 'entity.too.large' ? 'Awatar jest za duży (maks. 150 KB)' : 'Nieprawidłowe dane' });
    });

  app.put('/api/wiki/auth/avatar', requireUser, avatarBody, async (req, res) => {
    try {
      const mime = sniffAvatar(req.body);
      if (!mime) return res.status(415).json({ error: 'Nieobsługiwany format. Dozwolone: JPG, PNG, WebP' });
      const id = req.wikiUser.id;
      await mutateUsers(() => {
        const u = findById(id);
        if (!u) return;
        q.avatarSet.run(id, mime, req.body);
        u.avatarV = Date.now();
        saveUser(u);
      });
      res.json({ user: publicUser(findById(id)) });
    } catch (e) {
      fail500(res, e, 'avatar');
    }
  });

  app.delete('/api/wiki/auth/avatar', requireUser, async (req, res) => {
    try {
      const id = req.wikiUser.id;
      await mutateUsers(() => {
        const u = findById(id);
        if (!u) return;
        q.avatarDel.run(id);
        delete u.avatarV;
        saveUser(u);
      });
      res.json({ user: publicUser(findById(id)) });
    } catch (e) {
      fail500(res, e, 'avatar-delete');
    }
  });

  // Publiczny odczyt awatara (wyswietlany m.in. przy obiektach na stronie Wakacje); nazwa pliku = UUID konta
  app.get('/api/avatars/:id', (req, res) => {
    try {
      if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).end();
      ensureDb();
      const row = q.avatarGet.get(req.params.id);
      if (!row) return res.status(404).end();
      res.set({
        'Content-Type': row.mime,
        'Content-Length': String(row.data.length),
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cache-Control': req.query.v ? 'public, max-age=604800, immutable' : 'public, max-age=300', // adres z ?v=<wersja> mozna cache'owac dlugo
      });
      res.end(row.data);
    } catch (e) {
      res.status(404).end();
    }
  });

  // ---------- Admin (naglowek x-admin-password) ----------
  const requireAdmin = (req, res, next) => {
    if (!isAdminRequest(req)) return res.status(401).json({ error: 'Brak uprawnień. Zaloguj się ponownie do panelu.' });
    next();
  };
  const adminView = (u) => ({
    id: u.id,
    username: u.username,
    displayName: u.displayName || u.username,
    status: u.status,
    role: u.role === 'admin' ? 'admin' : 'user',
    permissions: permissionsOf(u),
    avatar: u.avatarV ? `/api/avatars/${u.id}?v=${u.avatarV}` : null,
    note: u.noteEnc ? cu.decrypt(u.noteEnc, key) ?? '(nie można odszyfrować)' : '',
    createdAt: u.createdAt,
    approvedAt: u.approvedAt || null,
    lastLoginAt: u.lastLoginAt || null,
  });

  app.get('/api/wiki/admin/users', requireAdmin, (req, res) => {
    try {
      const users = listUsers()
        .sort((a, b) => (a.status === 'pending') - (b.status === 'pending') || String(a.createdAt).localeCompare(String(b.createdAt)))
        .reverse()
        .map(adminView);
      res.json({ users });
    } catch (e) {
      fail500(res, e, 'admin users');
    }
  });

  // przy wylaczonym hasle panelu ostatni aktywny admin nie moze zostac zablokowany/odrzucony/odsuniety
  // (wywolywane wewnatrz transakcji mutateUsers - licznik spojny z zapisem)
  const lastAdminGuard = (u) => isPasswordLoginDisabled() && u.role === 'admin' && u.status === 'active' && otherActiveAdmins(u.id) === 0;
  const ACTIONS = {
    approve: (u) => {
      u.status = 'active';
      u.approvedAt = new Date().toISOString();
    },
    reject: (u) => {
      if (lastAdminGuard(u)) return 'last';
      u.status = 'rejected';
    },
    disable: (u) => {
      if (lastAdminGuard(u)) return 'last';
      u.status = 'disabled';
    },
    enable: (u) => {
      u.status = 'active';
      if (!u.approvedAt) u.approvedAt = new Date().toISOString();
    },
    // rola administratora panelu (logowanie do panelu kontem wiki zamiast hasla)
    'make-admin': (u) => {
      if (u.status !== 'active') return false;
      u.role = 'admin';
      return true;
    },
    'revoke-admin': (u) => {
      if (isPasswordLoginDisabled() && otherActiveAdmins(u.id) === 0) return 'last';
      delete u.role;
      return true;
    },
  };

  // Uprawnienia konta (np. dodawanie obiektow na stronie Wakacje): { permissions: ['wakacje'] }
  app.post('/api/wiki/admin/users/:id/permissions', requireAdmin, async (req, res) => {
    try {
      const list = bodyOf(req).permissions;
      if (!Array.isArray(list) || list.some((p) => typeof p !== 'string' || !PERMISSIONS.includes(p))) {
        return res.status(400).json({ error: 'Nieznane uprawnienie' });
      }
      const next = [...new Set(list)];
      const found = await mutateUsers(() => {
        const u = findById(req.params.id);
        if (!u) return false;
        u.permissions = next;
        saveUser(u);
        return true;
      });
      if (!found) return res.status(404).json({ error: 'Nie znaleziono konta' });
      res.json({ user: adminView(findById(req.params.id)) });
    } catch (e) {
      fail500(res, e, 'admin permissions');
    }
  });

  app.post('/api/wiki/admin/users/:id/:action', requireAdmin, async (req, res, next) => {
    const { id, action } = req.params;
    if (action === 'reset-password') return next();
    try {
      if (!Object.prototype.hasOwnProperty.call(ACTIONS, action)) return res.status(404).json({ error: 'Nieznana operacja' });
      let refused = null;
      const found = await mutateUsers(() => {
        const u = findById(id);
        if (!u) return false;
        const r = ACTIONS[action](u);
        if (r === false) refused = 'Tylko aktywne konto może zostać administratorem';
        if (r === 'last') refused = 'To ostatni administrator, a logowanie hasłem do panelu jest wyłączone – nie można go zablokować ani odebrać mu roli';
        if (!refused) saveUser(u);
        return !refused;
      });
      if (refused) return res.status(409).json({ error: refused });
      if (!found) return res.status(404).json({ error: 'Nie znaleziono konta' });
      const user = findById(id);
      if (user.status !== 'active') await killSessions(id);

      userFails.delete(user.usernameLower);
      res.json({ user: adminView(user) });
    } catch (e) {
      fail500(res, e, `admin ${action}`);
    }
  });

  app.post('/api/wiki/admin/users/:id/reset-password', requireAdmin, async (req, res) => {
    try {
      const user = findById(req.params.id);
      if (!user) return res.status(404).json({ error: 'Nie znaleziono konta' });
      const pwErr = passwordProblem(bodyOf(req).password, user.username);
      if (pwErr) return res.status(400).json({ error: pwErr });
      const passwordHash = await cu.hashPassword(bodyOf(req).password);
      const found = await mutateUsers(() => {
        const u = findById(user.id);
        if (!u) return false;
        u.passwordHash = passwordHash;
        u.passwordChangedAt = new Date().toISOString();
        saveUser(u);
        return true;
      });
      if (!found) return res.status(404).json({ error: 'Nie znaleziono konta' });
      await killSessions(user.id);
      userFails.delete(user.usernameLower);
      res.json({ ok: true });
    } catch (e) {
      fail500(res, e, 'admin reset-password');
    }
  });

  // Usuniecie konta i jego sesji (tresci wiki zostaja, autorstwo zapisane tekstem)
  app.delete('/api/wiki/admin/users/:id', requireAdmin, async (req, res) => {
    try {
      // sesje konta znikaja razem z nim (ON DELETE CASCADE; jawne usuniecie na wypadek wylaczonych kluczy obcych)
      const found = await mutateUsers(() => {
        q.killSessions.run(String(req.params.id), '');
        return q.deleteUser.run(String(req.params.id)).changes > 0;
      });
      if (!found) return res.status(404).json({ error: 'Nie znaleziono konta' });
      res.json({ ok: true });
    } catch (e) {
      fail500(res, e, 'admin delete');
    }
  });

  // flush/close: zgodnosc z testami. Zapisy ida od razu do bazy, wiec flush nic nie robi; close zatrzymuje timery,
  // ale NIE zamyka bazy (wspolnej ze store) - to robi shutdown().
  async function flush() {}
  function close() {
    clearInterval(cleanup);
  }
  // Zamkniecie procesu (SIGINT/SIGTERM w server.js): wywolac raz, po zakonczeniu pracy store. Idempotentne.
  let isShutDown = false;
  function shutdown() {
    close();
    if (isShutDown) return;
    isShutDown = true;
    q = null;
    db = null;
    closeWikiDb(dataDir);
  }

  // Dane publiczne konta po ID (nazwa wyswietlana i awatar) - np. autor obiektu na stronie Wakacje
  function lookup(id) {
    try {
      const u = findById(id);
      return u && u.status === 'active' ? { name: u.displayName || u.username, avatar: u.avatarV ? `/api/avatars/${u.id}?v=${u.avatarV}` : null } : null;
    } catch (e) {
      return null;
    }
  }

  // ---------- Administrator panelu przez konto ----------
  const countActiveAdmins = () => {
    try {
      return q ? otherActiveAdmins('') : 0;
    } catch (e) {
      console.error('Wiki: błąd odczytu kont administratorów:', e.message);
      return 0;
    }
  };

  // Synchroniczne sprawdzenie sesji administratora (do isAdminRequest). Dla zapisow (nie GET) wymaga zgodnego Origin
  // (ochrona CSRF dla zwyklych tras panelu, ktore nie maja naglowka X-Wiki-Client). Blad bazy = brak uprawnien.
  function adminFromSession(req) {
    return userFromSession(req, true);
  }

  // Zalogowany uzytkownik (dowolna rola) albo null - do tras poza /api/wiki (np. "moje pytania"); te same reguly Origin
  function userFromSession(req, adminOnlyRole = false) {
    let s = null;
    try {
      s = readSession(req);
    } catch (e) {
      return null;
    }
    if (!s || (adminOnlyRole && s.user.role !== 'admin')) return null;
    if (!SAFE_METHODS.has(req.method)) {
      if (req.get('sec-fetch-site') === 'cross-site') return null;
      const origin = req.get('origin');
      if (origin === undefined) {
        if (!['same-origin', 'none'].includes(req.get('sec-fetch-site') || '')) return null;
      } else {
        let host = '';
        try {
          host = new URL(origin).host.toLowerCase();
        } catch (e) {
          return null;
        }
        const allowed = [String(req.get('x-forwarded-host') || '').split(',')[0].trim(), req.get('host') || ''].map((h) => h.toLowerCase()).filter(Boolean).concat(extraOrigins);
        if (!host || !allowed.includes(host)) return null;
      }
    }
    return publicUser(s.user);
  }

  return { requireUser, publicUser, csrfGuard, flush, close, shutdown, adminFromSession, userFromSession: (req) => userFromSession(req, false), lookup, countActiveAdmins };
};

module.exports.passwordProblem = passwordProblem;
module.exports.parseCookies = parseCookies;
