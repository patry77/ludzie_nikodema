'use strict';
// Konta wiki: rejestracja (konto czeka na akceptacje admina), logowanie, sesje w ciasteczku, panel admina.
// Pliki: data/wiki-users.json  { users: [User] }   (note zaszyfrowane AES-256-GCM)
//        data/wiki-sessions.json { sessions: { [sha256(token)]: { userId, createdAt, refreshedAt } } }
// Do klienta trafia tylko token w ciasteczku HttpOnly; na serwerze zapisany jest wylacznie jego skrot.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cu = require('./cryptoUtil');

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

function publicUser(u) {
  return u ? { id: u.id, username: u.username, displayName: u.displayName || u.username, role: u.role === 'admin' ? 'admin' : 'user' } : null;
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
  const USERS_FILE = path.join(dataDir, 'wiki-users.json');
  const SESSIONS_FILE = path.join(dataDir, 'wiki-sessions.json');
  const key = cu.loadOrCreateKey(dataDir);
  const usersLock = cu.createMutex();
  const sessionsLock = cu.createMutex();
  const now = () => Date.now();

  // ---------- Stan: uzytkownicy ----------
  let usersBroken = false;
  let state = { users: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
    if (!parsed || !Array.isArray(parsed.users)) throw new Error('zły format');
    state = { users: parsed.users };
  } catch (e) {
    if (e.code !== 'ENOENT') {
      // nie nadpisuj uszkodzonego pliku pustym stanem - zapis kont zablokowany do czasu naprawy
      usersBroken = true;
      console.error(`Wiki: nie można odczytać ${USERS_FILE} (${e.message}) - zapis kont wyłączony`);
    }
  }

  const findById = (id) => state.users.find((u) => u.id === id) || null;
  const findByName = (name) => {
    const lower = String(name).toLowerCase();
    return state.users.find((u) => u.usernameLower === lower) || null;
  };

  // Zmiana kont: na kopii stanu, zapis atomowy, dopiero potem podmiana (blad zapisu nie zostawia polowicznych zmian)
  function mutateUsers(fn) {
    return usersLock(async () => {
      if (usersBroken) throw new Error('Plik kont wiki jest uszkodzony');
      const draft = structuredClone(state);
      const result = fn(draft);
      await cu.writeFileAtomic(USERS_FILE, JSON.stringify(draft, null, 2));
      state = draft;
      return result;
    });
  }

  // ---------- Stan: sesje ----------
  const sessions = new Map(); // sha256(token) -> { userId, createdAt, refreshedAt }
  const sessionValid = (s, t) => s && t - s.refreshedAt < SESSION_IDLE_MS && t - s.createdAt < SESSION_MAX_MS;
  try {
    const parsed = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
    const t = now();
    for (const [h, s] of Object.entries((parsed && parsed.sessions) || {})) {
      if (/^[0-9a-f]{64}$/.test(h) && s && typeof s.userId === 'string' && Number.isFinite(s.createdAt) && Number.isFinite(s.refreshedAt) && sessionValid(s, t)) {
        sessions.set(h, { userId: s.userId, createdAt: s.createdAt, refreshedAt: s.refreshedAt });
      }
    }
  } catch (e) {
    if (e.code !== 'ENOENT') console.error(`Wiki: nie można odczytać pliku sesji (${e.message}) - start bez sesji`);
  }

  let saveTimer = null;
  function saveSessionsNow() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    return sessionsLock(() => {
      const obj = {};
      for (const [h, s] of sessions) obj[h] = s;
      return cu.writeFileAtomic(SESSIONS_FILE, JSON.stringify({ sessions: obj }));
    });
  }
  // debounce dla mniej waznych zmian (odswiezenie sesji przesuwnej, sprzatanie)
  function scheduleSessionsSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveSessionsNow().catch((e) => console.error('Wiki: błąd zapisu sesji:', e.message));
    }, 2000);
  }

  // Usuwa sesje uzytkownika (opcjonalnie poza jedna); zapis natychmiastowy
  async function killSessions(userId, exceptHash) {
    let changed = false;
    for (const [h, s] of sessions) {
      if (s.userId === userId && h !== exceptHash) {
        sessions.delete(h);
        changed = true;
      }
    }
    if (changed) await saveSessionsNow();
  }

  const isSecure = (req) => req.secure || process.env.NODE_ENV === 'production' || process.env.WIKI_COOKIE_SECURE === '1';
  function setSessionCookie(req, res, token, session) {
    const maxAge = Math.max(0, Math.min(SESSION_IDLE_MS, session.createdAt + SESSION_MAX_MS - now()));
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: isSecure(req), path: '/', maxAge });
  }
  function clearSessionCookie(req, res) {
    res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'lax', secure: isSecure(req), path: '/' });
  }

  async function createSession(req, res, user) {
    const token = cu.newToken();
    const t = now();
    const session = { userId: user.id, createdAt: t, refreshedAt: t };
    sessions.set(cu.hashToken(token), session);
    // maks. 10 sesji na konto: wypadaja najdawniej uzywane
    const own = [...sessions].filter(([, s]) => s.userId === user.id).sort((a, b) => a[1].refreshedAt - b[1].refreshedAt);
    while (own.length > MAX_SESSIONS_PER_USER) sessions.delete(own.shift()[0]);
    await saveSessionsNow();
    setSessionCookie(req, res, token, session);
  }

  // Sesja z ciasteczka: { token, hash, session, user } albo null (wygasla/nieaktywne konto -> kasowana)
  function readSession(req) {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (!token || !TOKEN_RE.test(token)) return null;
    const hash = cu.hashToken(token);
    const session = sessions.get(hash);
    if (!session) return null;
    const user = findById(session.userId);
    if (!sessionValid(session, now()) || !user || user.status !== 'active') {
      sessions.delete(hash);
      scheduleSessionsSave();
      return null;
    }
    return { token, hash, session, user };
  }

  // Przedluzenie sesji przesuwnej (najwyzej raz na 12 h)
  function touch(req, res, s) {
    const t = now();
    if (t - s.session.refreshedAt > REFRESH_AFTER_MS) {
      s.session.refreshedAt = t;
      scheduleSessionsSave();
      setSessionCookie(req, res, s.token, s.session);
    }
  }

  function requireUser(req, res, next) {
    const s = readSession(req);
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
    let changed = false;
    for (const [h, s] of sessions) {
      if (!sessionValid(s, t)) {
        sessions.delete(h);
        changed = true;
      }
    }
    if (changed) scheduleSessionsSave();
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
      const outcome = await mutateUsers((draft) => {
        const lower = username.toLowerCase();
        if (draft.users.some((u) => u.usernameLower === lower)) return 'taken';
        if (draft.users.filter((u) => u.status === 'pending').length >= MAX_PENDING) return 'full';
        draft.users.push({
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
        });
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
      await mutateUsers((draft) => {
        const u = draft.users.find((x) => x.id === user.id);
        if (!u) return;
        u.lastLoginAt = new Date().toISOString();
        if (newHash && u.passwordHash === oldHash) u.passwordHash = newHash;
      });
      const fresh = findById(user.id);
      if (!fresh || fresh.status !== 'active') return res.status(401).json(ERR_BAD_LOGIN);

      // stara sesja z tej przegladarki (jesli byla) nie jest juz potrzebna
      const prevToken = parseCookies(req.headers.cookie)[COOKIE];
      if (prevToken && TOKEN_RE.test(prevToken)) sessions.delete(cu.hashToken(prevToken));
      await createSession(req, res, fresh);
      res.json({ user: publicUser(fresh) });
    } catch (e) {
      fail500(res, e, 'login');
    }
  });

  app.post('/api/wiki/auth/logout', async (req, res) => {
    try {
      const token = parseCookies(req.headers.cookie)[COOKIE];
      if (token && TOKEN_RE.test(token) && sessions.delete(cu.hashToken(token))) await saveSessionsNow();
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
      await mutateUsers((draft) => {
        const u = draft.users.find((x) => x.id === user.id);
        if (u) {
          u.passwordHash = passwordHash;
          u.passwordChangedAt = new Date().toISOString();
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
      await mutateUsers((draft) => {
        const u = draft.users.find((x) => x.id === user.id);
        if (u) u.displayName = dn.value;
      });
      res.json({ user: publicUser(findById(user.id)) });
    } catch (e) {
      fail500(res, e, 'profile');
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
    note: u.noteEnc ? cu.decrypt(u.noteEnc, key) ?? '(nie można odszyfrować)' : '',
    createdAt: u.createdAt,
    approvedAt: u.approvedAt || null,
    lastLoginAt: u.lastLoginAt || null,
  });

  app.get('/api/wiki/admin/users', requireAdmin, (req, res) => {
    const users = state.users
      .slice()
      .sort((a, b) => (a.status === 'pending') - (b.status === 'pending') || String(a.createdAt).localeCompare(String(b.createdAt)))
      .reverse()
      .map(adminView);
    res.json({ users });
  });

  // przy wylaczonym hasle panelu ostatni aktywny admin nie moze zostac zablokowany/odrzucony/odsuniety
  const lastAdminGuard = (u, draft) =>
    isPasswordLoginDisabled() && u.role === 'admin' && u.status === 'active' && !draft.users.some((x) => x.id !== u.id && x.role === 'admin' && x.status === 'active');
  const ACTIONS = {
    approve: (u) => {
      u.status = 'active';
      u.approvedAt = new Date().toISOString();
    },
    reject: (u, draft) => {
      if (lastAdminGuard(u, draft)) return 'last';
      u.status = 'rejected';
    },
    disable: (u, draft) => {
      if (lastAdminGuard(u, draft)) return 'last';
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
    'revoke-admin': (u, draft) => {
      const others = draft.users.filter((x) => x.id !== u.id && x.role === 'admin' && x.status === 'active').length;
      if (isPasswordLoginDisabled() && others === 0) return 'last';
      delete u.role;
      return true;
    },
  };

  app.post('/api/wiki/admin/users/:id/:action', requireAdmin, async (req, res, next) => {
    const { id, action } = req.params;
    if (action === 'reset-password') return next();
    try {
      if (!Object.prototype.hasOwnProperty.call(ACTIONS, action)) return res.status(404).json({ error: 'Nieznana operacja' });
      let refused = null;
      const found = await mutateUsers((draft) => {
        const u = draft.users.find((x) => x.id === id);
        if (!u) return false;
        const r = ACTIONS[action](u, draft);
        if (r === false) refused = 'Tylko aktywne konto może zostać administratorem';
        if (r === 'last') refused = 'To ostatni administrator, a logowanie hasłem do panelu jest wyłączone – nie można go zablokować ani odebrać mu roli';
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
      const found = await mutateUsers((draft) => {
        const u = draft.users.find((x) => x.id === user.id);
        if (!u) return false;
        u.passwordHash = passwordHash;
        u.passwordChangedAt = new Date().toISOString();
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
      const found = await mutateUsers((draft) => {
        const i = draft.users.findIndex((x) => x.id === req.params.id);
        if (i < 0) return false;
        draft.users.splice(i, 1);
        return true;
      });
      if (!found) return res.status(404).json({ error: 'Nie znaleziono konta' });
      await killSessions(req.params.id);
      res.json({ ok: true });
    } catch (e) {
      fail500(res, e, 'admin delete');
    }
  });

  // flush/close: dla testow i ewentualnego zamykania procesu
  async function flush() {
    await saveSessionsNow();
  }
  function close() {
    clearInterval(cleanup);
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
  }

  // ---------- Administrator panelu przez konto ----------
  const countActiveAdmins = () => state.users.filter((u) => u.role === 'admin' && u.status === 'active').length;

  // Synchroniczne sprawdzenie sesji administratora (do isAdminRequest). Dla zapisow (nie GET) wymaga zgodnego Origin
  // (ochrona CSRF dla zwyklych tras panelu, ktore nie maja naglowka X-Wiki-Client).
  function adminFromSession(req) {
    const s = readSession(req);
    if (!s || s.user.role !== 'admin') return null;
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

  return { requireUser, publicUser, csrfGuard, flush, close, adminFromSession, countActiveAdmins };
};

module.exports.passwordProblem = passwordProblem;
module.exports.parseCookies = parseCookies;
