'use strict';
// Trasy API gier teleturniejowych (na razie jeden format: "1 z 10").
// Stan gier trzymany w pamieci i zapisywany do data/games.json (przezywa restart serwera).
// Klienci (TV, prowadzacy, telefony uczestnikow) odpytuja GET /state co ~1 s; przy braku zmian dostaja krotka odpowiedz.

const fs = require('fs');
const path = require('path');
const engine = require('./jedenZDziesieciu');
const { SAMPLE_QUESTIONS } = require('./sampleQuestions');
const { MUSIC_QUESTIONS } = require('./musicQuestions');
const fam = require('./familiada');
const kahoot = require('./kahoot');
const ogniwo = require('./ogniwo');
const klamczuch = require('./klamczuch');
const { FAMILIADA_SAMPLE_QUESTIONS } = require('./familiadaQuestions');
const crypto = require('crypto');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // bez I i O (mylace z 1 i 0)
const BOT_NAMES = ['Ania', 'Bartek', 'Celina', 'Darek', 'Ewa', 'Franek', 'Gosia', 'Heniek', 'Iza', 'Janek'];
const JOIN_LIMIT_PER_10_MIN = 40;

module.exports = function registerGameRoutes({ app, isAdminRequest, getUser = () => null, readQuestions, dataDir }) {
  const FILE = path.join(dataDir, 'games.json');
  const PHOTO_DIR = path.join(dataDir, 'game-photos');
  const games = new Map();
  const joinAttempts = new Map();
  const photoLimits = new Map();
  const FAM_QUESTIONS_FILE = path.join(dataDir, 'familiada-questions.json');
  let saveTimer = null;
  // Kazdy format ma wlasny silnik o tym samym interfejsie (tick / viewFor)
  const ENGINES = { [fam.FORMAT_ID]: fam, [kahoot.FORMAT_ID]: kahoot, [ogniwo.FORMAT_ID]: ogniwo, [klamczuch.FORMAT_ID]: klamczuch };
  const engineOf = (g) => ENGINES[g.format] || engine;

  // ---------- Zapis / odczyt ----------
  function load() {
    try {
      const list = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      for (const g of list) games.set(g.code, g);
    } catch (e) {
      /* brak pliku = brak gier */
    }
    cleanup();
  }

  function saveSoon() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      try {
        fs.mkdirSync(dataDir, { recursive: true });
        const tmp = `${FILE}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify([...games.values()]));
        fs.renameSync(tmp, FILE);
      } catch (e) {
        console.error('Nie udało się zapisać games.json:', e.message);
      }
    }, 800);
  }

  // Zdjecia uczestnikow: osobne pliki (nie trafiaja do stanu gry); kasowane razem z gra
  const photoPath = (code, playerId) => path.join(PHOTO_DIR, `${code}_${String(playerId).replace(/[^a-f0-9-]/gi, '')}.jpg`);

  function deletePhotos(code) {
    try {
      for (const f of fs.readdirSync(PHOTO_DIR)) {
        if (f.startsWith(`${code}_`)) fs.unlinkSync(path.join(PHOTO_DIR, f));
      }
    } catch (e) {
      /* brak katalogu = brak zdjec */
    }
  }

  function cleanup() {
    const now = Date.now();
    for (const [code, g] of games) {
      const age = now - (g.finishedAt || g.createdAt);
      const limit = g.status === 'finished' ? 3 * 864e5 : g.test ? 12 * 36e5 : 2 * 864e5;
      if (age > limit) {
        games.delete(code);
        deletePhotos(code);
      }
    }
    saveSoon();
  }

  load();
  setInterval(cleanup, 60 * 60 * 1000).unref();

  // ---------- Zegar gier (timeouty, boty) ----------
  setInterval(() => {
    const now = Date.now();
    for (const g of games.values()) {
      if (g.status !== 'running') continue;
      try {
        if (engineOf(g).tick(g, now)) {
          g.version++;
          saveSoon();
        }
      } catch (e) {
        console.error(`Błąd zegara gry ${g.code}:`, e.message);
      }
    }
  }, 500).unref();

  // ---------- Pomocnicze ----------
  const num = (v, min, max, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback;
  };

  function sanitizeConfig(input, base) {
    const c = { ...base };
    if (!input || typeof input !== 'object') return c;
    if (input.answerSeconds !== undefined) c.answerSeconds = num(input.answerSeconds, 5, 120, c.answerSeconds);
    if (input.buzzSeconds !== undefined) c.buzzSeconds = num(input.buzzSeconds, 5, 60, c.buzzSeconds);
    if (input.designateSeconds !== undefined) c.designateSeconds = num(input.designateSeconds, 10, 120, c.designateSeconds);
    if (input.autoAdvanceSeconds !== undefined) c.autoAdvanceSeconds = num(input.autoAdvanceSeconds, 0, 60, c.autoAdvanceSeconds);
    if (input.botAccuracy !== undefined) c.botAccuracy = num(input.botAccuracy, 0.05, 0.98, c.botAccuracy);
    if (input.botSpeed !== undefined) c.botSpeed = num(input.botSpeed, 0.05, 3, c.botSpeed || 1);
    return c;
  }

  function sanitizeKahootConfig(input, base) {
    const c = { ...base };
    if (!input || typeof input !== 'object') return c;
    if (input.questionSeconds !== undefined) c.questionSeconds = num(input.questionSeconds, 5, 120, c.questionSeconds);
    if (input.totalQuestions !== undefined) c.totalQuestions = Math.round(num(input.totalQuestions, 3, 50, c.totalQuestions));
    if (input.botAccuracy !== undefined) c.botAccuracy = num(input.botAccuracy, 0.05, 0.98, c.botAccuracy);
    if (input.botSpeed !== undefined) c.botSpeed = num(input.botSpeed, 0.05, 3, c.botSpeed || 1);
    if (input.auto !== undefined) c.auto = !!input.auto;
    if (input.resultsSeconds !== undefined) c.resultsSeconds = num(input.resultsSeconds, 3, 30, c.resultsSeconds || 8);
    return c;
  }

  function sanitizeOgniwoConfig(input, base) {
    const c = { ...base };
    if (!input || typeof input !== 'object') return c;
    if (input.roundSeconds !== undefined) c.roundSeconds = num(input.roundSeconds, 30, 300, c.roundSeconds);
    if (input.roundShrink !== undefined) c.roundShrink = num(input.roundShrink, 0, 30, c.roundShrink);
    if (input.answerSeconds !== undefined) c.answerSeconds = num(input.answerSeconds, 5, 60, c.answerSeconds);
    if (input.voteSeconds !== undefined) c.voteSeconds = num(input.voteSeconds, 10, 180, c.voteSeconds);
    if (input.duelQuestions !== undefined) c.duelQuestions = Math.round(num(input.duelQuestions, 2, 10, c.duelQuestions));
    if (input.botAccuracy !== undefined) c.botAccuracy = num(input.botAccuracy, 0.05, 0.98, c.botAccuracy);
    if (input.botSpeed !== undefined) c.botSpeed = num(input.botSpeed, 0.05, 3, c.botSpeed || 1);
    return c;
  }

  function sanitizeKlamczuchConfig(input, base) {
    const c = { ...base };
    if (!input || typeof input !== 'object') return c;
    if (input.answerSeconds !== undefined) c.answerSeconds = num(input.answerSeconds, 8, 90, c.answerSeconds);
    if (input.voteSeconds !== undefined) c.voteSeconds = num(input.voteSeconds, 15, 240, c.voteSeconds);
    if (input.botAccuracy !== undefined) c.botAccuracy = num(input.botAccuracy, 0.05, 0.98, c.botAccuracy);
    if (input.botSpeed !== undefined) c.botSpeed = num(input.botSpeed, 0.05, 3, c.botSpeed || 1);
    if (input.cheaters !== undefined) c.cheaters = Math.round(num(input.cheaters, 1, 5, c.cheaters || 1));
    return c;
  }

  function sanitizeFamConfig(input, base) {
    const c = { ...base };
    if (!input || typeof input !== 'object') return c;
    if (input.targetScore !== undefined) c.targetScore = num(input.targetScore, 50, 1000, c.targetScore);
    if (input.finalTarget !== undefined) c.finalTarget = num(input.finalTarget, 50, 500, c.finalTarget);
    if (input.final1Seconds !== undefined) c.final1Seconds = num(input.final1Seconds, 5, 60, c.final1Seconds);
    if (input.final2Seconds !== undefined) c.final2Seconds = num(input.final2Seconds, 5, 90, c.final2Seconds);
    return c;
  }

  // Zapis zdjecia uczestnika (JPEG, walidacja rozmiaru i naglowka, limit zmian)
  function storePhoto(g, member, photo, now) {
    const data = typeof photo === 'string' ? photo : '';
    if (data.length > 600000) throw new Error('Zdjęcie jest za duże');
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(data);
    if (!m) throw new Error('Nieprawidłowe zdjęcie (wymagany format JPEG)');
    const buf = Buffer.from(m[1], 'base64');
    if (buf.length < 200 || buf.length > 300 * 1024) throw new Error('Zdjęcie ma niepoprawny rozmiar');
    if (buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) throw new Error('To nie jest plik JPEG');
    const rec = (photoLimits.get(member.id) || []).filter((t) => now - t < 60 * 1000);
    if (rec.length >= 8) throw new Error('Za dużo zmian zdjęcia. Spróbuj za minutę.');
    rec.push(now);
    photoLimits.set(member.id, rec);
    fs.mkdirSync(PHOTO_DIR, { recursive: true });
    fs.writeFileSync(photoPath(g.code, member.id), buf);
    member.photoV = (member.photoV || 0) + 1;
  }

  function readFamQuestions() {
    try {
      const parsed = JSON.parse(fs.readFileSync(FAM_QUESTIONS_FILE, 'utf8'));
      return Array.isArray(parsed.questions) ? parsed.questions : [];
    } catch (e) {
      return [];
    }
  }

  function writeFamQuestions(list) {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(FAM_QUESTIONS_FILE, JSON.stringify({ questions: list }, null, 2));
  }

  function newCode() {
    for (let attempt = 0; attempt < 200; attempt++) {
      let code = '';
      for (let i = 0; i < 4; i++) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
      if (!games.has(code)) return code;
    }
    throw new Error('Nie udało się wygenerować kodu gry');
  }

  const toEnginePool = (list) =>
    list.map((q) => ({
      id: q.id,
      typ: q.typ,
      pytanie: q.pytanie,
      odp_a: q.odp_a,
      odp_b: q.odp_b,
      odp_c: q.odp_c,
      odp_d: q.odp_d,
      poprawna_odpowiedz: q.poprawna_odpowiedz,
      alt: q.alt || [],
      media: q.media || null,
      link: q.link || null,
      start: q.start || 0,
      end: q.end || 0,
    }));

  // Nazwana baza pytan (np. "Internet"): pytania maja pole `bank`; puste = glowna baza z formularza
  const bankName = (v) => (typeof v === 'string' ? v.trim().slice(0, 40) : '');
  const inBank = (q, bank) => (q.bank || '') === bank;

  // Pula pytan z WIELU zrodel naraz. body.sources = ["sample", "music", "bank", "bank:Internet", ...]:
  //  sample = wbudowana wiedza ogolna, music = wbudowana muzyczna, bank = glowna baza z formularza, bank:<nazwa> = nazwana baza.
  // Starsze pola (source + bank) nadal dzialaja. `filter` zawęża pule do pytan pasujacych do trybu (np. tylko ABCD).
  async function resolvePool(body, filter = () => true) {
    // Reczny wybor konkretnych pytan z dowolnych baz (wbudowanych i wlasnych): body.questionIds = [id, ...]
    const picked = Array.isArray(body.questionIds) ? [...new Set(body.questionIds.filter((x) => typeof x === 'string' && x.length <= 64))].slice(0, 1000) : [];
    if (picked.length) {
      const want = new Set(picked);
      const all = [...SAMPLE_QUESTIONS, ...MUSIC_QUESTIONS, ...((await readQuestions()).questions || [])].filter((q) => want.has(q.id));
      const seenIds = new Set();
      const pool = toEnginePool(all).filter((q) => !seenIds.has(q.id) && seenIds.add(q.id)).filter(filter);
      return { pool, sources: ['wybrane'], label: 'wybrane', usesBank: false, excludeInside: false, picked: picked.length };
    }
    let src = Array.isArray(body.sources) ? body.sources.filter((s) => typeof s === 'string') : [];
    if (!src.length) {
      const one = bankName(body.bank);
      src = [body.source === 'bank' ? (one ? `bank:${one}` : 'bank') : body.source === 'music' ? 'music' : 'sample'];
    }
    src = [...new Set(src)].slice(0, 20);
    const excludeInside = body.inside === false;
    const list = [];
    let usesBank = false;
    let bankData = null;
    for (const s of src) {
      if (s === 'sample') list.push(...toEnginePool(SAMPLE_QUESTIONS));
      else if (s === 'music') list.push(...toEnginePool(MUSIC_QUESTIONS));
      else if (s === 'bank' || s.startsWith('bank:')) {
        usesBank = true;
        if (!bankData) bankData = (await readQuestions()).questions || [];
        const name = s === 'bank' ? '' : bankName(s.slice(5));
        list.push(...toEnginePool(bankData.filter((q) => inBank(q, name) && !(excludeInside && q.inside))));
      }
    }
    const seen = new Set();
    const pool = list.filter((q) => !seen.has(q.id) && seen.add(q.id)).filter(filter);
    return { pool, sources: src, label: src.join('+'), usesBank, excludeInside };
  }

  const getGame = (code) => games.get(String(code || '').toUpperCase());

  const summary = (g) => ({
    code: g.code,
    format: g.format,
    test: g.test,
    status: g.status,
    stage: g.stage !== undefined ? g.stage : g.phase,
    teams: g.teams ? g.teams.map((t) => t.name) : undefined,
    players: g.players.length,
    source: g.source,
    createdAt: g.createdAt,
  });

  const touch = (g) => {
    g.version++;
    saveSoon();
  };

  const fail = (res, status, message) => res.status(status).json({ error: message });

  // Tworzenie, prowadzenie i usuwanie gier oraz edytor pytan wymagaja zalogowania (konto wiki) albo sesji administratora.
  // Dolaczanie do gier, widok TV i widok gracza sa otwarte dla niezalogowanych.
  const isHostRequest = (req) => !!getUser(req) || isAdminRequest(req);

  const requireAdmin = (req, res) => {
    if (isHostRequest(req)) return true;
    res.status(401).json({ error: 'Zaloguj się, aby tworzyć i prowadzić gry.', code: 'login' });
    return false;
  };

  // Gracz = token gracza; w trybie testowym admin moze dzialac jako dowolny gracz (parametr as / playerId)
  function resolvePlayer(req, game, asId) {
    const token = (req.query && req.query.token) || (req.body && req.body.token);
    if (token) {
      const p = game.players.find((x) => x.token === token);
      if (p) return p;
    }
    if (game.test && isHostRequest(req) && asId) {
      return game.players.find((x) => x.id === asId) || null;
    }
    return null;
  }

  // ---------- Przedstawianie z kamera (WebRTC) ----------
  // Serwer tylko przekazuje wiadomosci sygnalizacyjne (hello/offer/answer/ice); obraz idzie prosto z telefonu do TV.
  // Dziala tylko w poczekalni (przed startem gry). Stan trzymany w pamieci - nie trafia do games.json.
  const intros = new Map(); // kod gry -> { presenterId, rev, status, seq, msgs }
  const SIGNAL_TYPES = ['hello', 'offer', 'answer', 'ice', 'bye'];
  const INTRO_STATUSES = ['waiting', 'connecting', 'live', 'failed', 'frames'];

  const introView = (g) => {
    const it = intros.get(g.code);
    if (!it || g.status !== 'lobby') return null;
    const p = g.players.find((x) => x.id === it.presenterId);
    if (!p) return null;
    // numer stanowiska pokazujemy tylko w "1 z 10" (tam gracze stoja za numerowanymi stanowiskami)
    return {
      presenterId: p.id,
      name: p.name,
      rev: it.rev,
      status: it.status,
      mode: it.mode || 'auto',
      mic: it.mic !== false,
      seat: g.format === engine.FORMAT_ID && p.seat ? p.seat : null,
      hasPhoto: !!p.photoV,
      photoV: p.photoV || 0,
    };
  };

  app.post('/api/games/:code/intro', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const g = getGame(req.params.code);
    if (!g) return fail(res, 404, 'Nie znaleziono gry');
    const body = req.body || {};
    if (body.action === 'stop') {
      intros.delete(g.code);
      touch(g);
      return res.json({ success: true });
    }
    if (body.action === 'mic') {
      // prowadzacy wycisza / wlacza mikrofon przedstawiajacej sie osoby (telefon i TV stosuja to u siebie)
      const it = intros.get(g.code);
      if (!it) return fail(res, 400, 'Przedstawianie nie jest włączone');
      it.mic = !!body.enabled;
      touch(g);
      return res.json({ success: true, mic: it.mic });
    }
    if (body.action === 'mode') {
      const it = intros.get(g.code);
      if (!it) return fail(res, 400, 'Przedstawianie nie jest włączone');
      if (!['auto', 'live', 'frames'].includes(body.mode)) return fail(res, 400, 'Nieznany tryb');
      it.mode = body.mode;
      // przy zmianie trybu telefon i TV ustalaja status od nowa
      it.status = body.mode === 'frames' ? 'frames' : 'connecting';
      touch(g);
      return res.json({ success: true });
    }
    if (body.action !== 'start') return fail(res, 400, 'Nieznana akcja');
    if (g.status !== 'lobby') return fail(res, 400, 'Przedstawianie jest możliwe tylko przed startem gry');
    const p = g.players.find((x) => x.id === body.playerId);
    if (!p) return fail(res, 404, 'Nie znaleziono osoby');
    if (p.isBot) return fail(res, 400, 'Bot nie ma kamery');
    intros.set(g.code, { presenterId: p.id, rev: crypto.randomUUID(), status: 'waiting', mode: 'auto', seq: 0, msgs: [] });
    touch(g);
    res.json({ success: true });
  });

  function signalAuth(req, res, g, role, body) {
    const it = intros.get(g.code);
    if (!it || g.status !== 'lobby') {
      res.json({ active: false });
      return null;
    }
    if (String(body.rev) !== it.rev) {
      res.json({ active: false, stale: true });
      return null;
    }
    if (role === 'phone') {
      const p = resolvePlayer(req, g, body.as);
      if (!p || p.id !== it.presenterId) {
        fail(res, 403, 'To nie Ty się teraz przedstawiasz');
        return null;
      }
    } else if (role !== 'tv') {
      fail(res, 400, 'Nieznana rola');
      return null;
    }
    return it;
  }

  app.post('/api/games/:code/signal', (req, res) => {
    const g = getGame(req.params.code);
    if (!g) return fail(res, 404, 'Nie znaleziono gry');
    const body = req.body || {};
    const role = body.role;
    const it = signalAuth(req, res, g, role, body);
    if (!it) return undefined;
    if (body.type === 'status') {
      if (role !== 'tv' || !INTRO_STATUSES.includes(body.value)) return fail(res, 400, 'Nieprawidłowy status');
      if (it.status !== body.value) {
        it.status = body.value;
        touch(g);
      }
      return res.json({ success: true });
    }
    if (!SIGNAL_TYPES.includes(body.type)) return fail(res, 400, 'Nieznany typ wiadomości');
    const data = body.data === undefined ? null : body.data;
    if (JSON.stringify(data).length > 30000) return fail(res, 413, 'Wiadomość jest za duża');
    it.seq += 1;
    it.msgs.push({ id: it.seq, to: role === 'tv' ? 'phone' : 'tv', type: body.type, sid: String(body.sid || '').slice(0, 64), data });
    if (it.msgs.length > 300) it.msgs.splice(0, it.msgs.length - 300);
    res.json({ success: true, id: it.seq });
  });

  // Tryb zastepczy dla przegladarek bez WebRTC (np. niektore telewizory): telefon wysyla klatki JPEG, TV je pobiera (bez dzwieku)
  app.post('/api/games/:code/intro-frame', (req, res) => {
    const g = getGame(req.params.code);
    if (!g) return fail(res, 404, 'Nie znaleziono gry');
    const body = req.body || {};
    const it = signalAuth(req, res, g, 'phone', body);
    if (!it) return undefined;
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(typeof body.frame === 'string' ? body.frame : '');
    if (!m) return fail(res, 400, 'Nieprawidłowa klatka');
    const buf = Buffer.from(m[1], 'base64');
    if (buf.length > 200 * 1024) return fail(res, 413, 'Klatka jest za duża');
    it.frame = buf;
    it.frameV = (it.frameV || 0) + 1;
    res.json({ success: true });
  });

  app.get('/api/games/:code/intro-frame', (req, res) => {
    const g = getGame(req.params.code);
    const it = g && intros.get(g.code);
    if (!it || !it.frame || String(req.query.rev) !== it.rev) return res.status(404).end();
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
    res.send(it.frame);
  });

  app.get('/api/games/:code/signal', (req, res) => {
    const g = getGame(req.params.code);
    if (!g) return fail(res, 404, 'Nie znaleziono gry');
    const role = req.query.role;
    const it = signalAuth(req, res, g, role, { rev: req.query.rev, as: req.query.as });
    if (!it) return undefined;
    const since = Number(req.query.since) || 0;
    res.set('Cache-Control', 'no-store');
    res.json({ active: true, status: it.status, msgs: it.msgs.filter((m) => m.to === role && m.id > since) });
  });

  // ---------- Trasy ----------
  app.get('/api/games/formats', (req, res) => {
    res.json([
      {
        id: engine.FORMAT_ID,
        label: '1 z 10',
        minPlayers: engine.MIN_PLAYERS,
        maxPlayers: engine.MAX_PLAYERS,
        defaults: engine.DEFAULT_CONFIG,
      },
      {
        id: kahoot.FORMAT_ID,
        label: 'Kahoot',
        minPlayers: kahoot.MIN_PLAYERS,
        maxPlayers: kahoot.MAX_PLAYERS,
        defaults: kahoot.DEFAULT_CONFIG,
      },
      {
        id: ogniwo.FORMAT_ID,
        label: 'Najsłabsze ogniwo',
        minPlayers: ogniwo.MIN_PLAYERS,
        maxPlayers: ogniwo.MAX_PLAYERS,
        defaults: ogniwo.DEFAULT_CONFIG,
      },
      {
        id: klamczuch.FORMAT_ID,
        label: 'Kłamczuch',
        minPlayers: klamczuch.MIN_PLAYERS,
        maxPlayers: klamczuch.MAX_PLAYERS,
        defaults: klamczuch.DEFAULT_CONFIG,
      },
      {
        id: fam.FORMAT_ID,
        label: 'Familiada',
        minPlayers: 0,
        maxPlayers: 20,
        defaults: fam.DEFAULT_CONFIG,
      },
    ]);
  });

  // Wbudowane pytania teleturnieju (wiedza ogolna + muzyczne) do podgladu w panelu admina; odpowiedzi tylko z ?answers=1
  app.get('/api/games/builtin-questions', (req, res) => {
    // ostro: tylko haslo admina (nie 'gamesOpen'), bo zawiera odpowiedzi
    if (!isAdminRequest(req)) return fail(res, 401, 'Brak uprawnień. Zaloguj się do panelu administracyjnego.');
    const withAnswers = req.query.answers === '1';
    const mark = (list, builtin) => list.map((q) => {
      const { odp_a, odp_b, odp_c, odp_d, poprawna_odpowiedz, alt, ...rest } = q;
      return withAnswers ? { ...q, builtin } : { ...rest, builtin };
    });
    res.json({ questions: [...mark(SAMPLE_QUESTIONS, 'sample'), ...mark(MUSIC_QUESTIONS, 'music')] });
  });

  // Lista pytan ze WSZYSTKICH baz (bez odpowiedzi) do recznego wyboru pytan przy tworzeniu gry
  app.get('/api/games/question-pick', async (req, res) => {
    try {
      if (!requireAdmin(req, res)) return;
      const own = (await readQuestions()).questions || [];
      const row = (q, builtin) => ({
        id: q.id,
        pytanie: String(q.pytanie || '').slice(0, 300),
        typ: q.typ,
        media: q.media || null,
        kategoria: q.kategoria || '',
        bank: builtin ? '' : q.bank || '',
        builtin,
        inside: !!q.inside,
        abcd: q.typ === 'abcd',
        plain: !q.link && (q.typ === 'abcd' || q.typ === 'otwarte'),
      });
      res.json({
        // kolejnosc jak w panelu administratora: wlasne pytania od najnowszych, potem wbudowane
        questions: [
          ...[...own].sort((x, y) => String(y.dodano || '').localeCompare(String(x.dodano || ''))).map((q) => row(q, '')),
          ...SAMPLE_QUESTIONS.map((q) => row(q, 'sample')),
          ...MUSIC_QUESTIONS.map((q) => row(q, 'music')),
        ],
      });
    } catch (error) {
      fail(res, 500, 'Nie udało się pobrać listy pytań');
    }
  });

  // Liczba pytan w banku (i ile z nich to "inside") - bez tresci, do wyboru puli przy starcie gry
  app.get('/api/games/bank-stats', async (req, res) => {
    try {
      if (!requireAdmin(req, res)) return;
      const data = await readQuestions();
      const all = data.questions || [];
      // total = wszystkie pytania, abcd = tylko zamkniete (Kahoot), plain = bez filmu/muzyki (Najslabsze ogniwo); *inside = z etykieta "inside"
      const stat = (list) => {
        const abcd = list.filter((q) => q.typ === 'abcd');
        const plain = list.filter((q) => !q.link && (q.typ === 'abcd' || q.typ === 'otwarte'));
        return {
          total: list.length,
          inside: list.filter((q) => q.inside).length,
          abcd: abcd.length,
          insideAbcd: abcd.filter((q) => q.inside).length,
          plain: plain.length,
          insidePlain: plain.filter((q) => q.inside).length,
        };
      };
      // glowna baza = pytania bez nazwanej bazy ("Moje pytania z formularza"); nazwane bazy (np. "Internet") sa osobnymi pulami
      const main = stat(all.filter((q) => !q.bank));
      const names = [...new Set(all.filter((q) => q.bank).map((q) => q.bank))].sort((a, b) => a.localeCompare(b, 'pl'));
      res.json({
        ...main,
        main,
        sample: stat(SAMPLE_QUESTIONS),
        music: stat(MUSIC_QUESTIONS),
        banks: names.map((name) => ({ name, ...stat(all.filter((q) => q.bank === name)) })),
      });
    } catch (error) {
      fail(res, 500, 'Nie udało się policzyć pytań');
    }
  });

  app.get('/api/games', (req, res) => {
    if (!requireAdmin(req, res)) return;
    res.json([...games.values()].map(summary).sort((a, b) => b.createdAt - a.createdAt));
  });

  app.post('/api/games', async (req, res) => {
    try {
      if (!requireAdmin(req, res)) return;
      // Gry sa domyslnie otwarte dla wszystkich: limit, zeby nikt nie zapchal pamieci i games.json tysiacami gier
      if (games.size >= 60) return fail(res, 429, 'Za dużo aktywnych gier. Zakończ stare gry i spróbuj ponownie.');
      const body = req.body || {};
      if (body.format === fam.FORMAT_ID) {
        const testFam = !!body.test;
        const src = ['custom', 'all'].includes(body.source) ? body.source : 'sample';
        const custom = readFamQuestions();
        let famPool = src === 'custom' ? custom : src === 'all' ? [...FAMILIADA_SAMPLE_QUESTIONS, ...custom] : FAMILIADA_SAMPLE_QUESTIONS;
        if (famPool.length < 12) return fail(res, 400, `W puli jest za mało pytań (${famPool.length}, potrzeba co najmniej 12). Dodaj własne albo użyj wbudowanej puli.`);
        const fgame = fam.createGame({ code: newCode(), test: testFam, source: src, pool: famPool, config: sanitizeFamConfig(body.config, { ...fam.DEFAULT_CONFIG }) });
        let famTester = null;
        if (testFam) {
          famTester = fam.addMember(fgame, { name: 'Ty (test)', team: 0, isBot: false });
          ['Ania', 'Bartek', 'Celina'].forEach((n) => fam.addMember(fgame, { name: `Bot ${n}`, team: 0, isBot: true }));
          ['Darek', 'Ewa', 'Franek', 'Gosia'].forEach((n) => fam.addMember(fgame, { name: `Bot ${n}`, team: 1, isBot: true }));
        }
        games.set(fgame.code, fgame);
        saveSoon();
        return res.json({ code: fgame.code, test: testFam, playerId: famTester ? famTester.id : null, token: famTester ? famTester.token : null });
      }
      if (body.format === ogniwo.FORMAT_ID) {
        const otest = !!body.test;
        // Najslabsze ogniwo: pytania ABCD i otwarte, bez filmow i muzyki
        const ores = await resolvePool(body, (q) => !q.link && (q.typ === 'abcd' || q.typ === 'otwarte'));
        const opool = ores.pool;
        const osource = ores.label;
        const oexclude = ores.excludeInside;
        if (opool.length < 10) return fail(res, 400, `W wybranych bazach jest za mało pytań bez filmów i muzyki (${opool.length}, potrzeba co najmniej 10).`);
        const obase = otest ? { ...ogniwo.DEFAULT_CONFIG, roundSeconds: 45, minRoundSeconds: 25, answerSeconds: 10, voteSeconds: 20 } : { ...ogniwo.DEFAULT_CONFIG };
        const ogame = ogniwo.createGame({
          code: newCode(),
          test: otest,
          source: osource,
          insideIncluded: ores.usesBank ? !oexclude : null,
          pool: opool,
          config: sanitizeOgniwoConfig(body.config, obase),
        });
        let otester = null;
        if (otest) {
          otester = ogniwo.addPlayer(ogame, { name: 'Ty (test)', isBot: false });
          for (let i = 0; i < 5; i++) ogniwo.addPlayer(ogame, { name: `Bot ${BOT_NAMES[i]}`, isBot: true });
        }
        games.set(ogame.code, ogame);
        saveSoon();
        return res.json({ code: ogame.code, test: otest, playerId: otester ? otester.id : null, token: otester ? otester.token : null });
      }
      if (body.format === klamczuch.FORMAT_ID) {
        const ctest = !!body.test;
        const csrc = ['custom', 'all'].includes(body.source) ? body.source : 'sample';
        const ccustom = readFamQuestions();
        const cpool = csrc === 'custom' ? ccustom : csrc === 'all' ? [...FAMILIADA_SAMPLE_QUESTIONS, ...ccustom] : FAMILIADA_SAMPLE_QUESTIONS;
        if (cpool.length < 8) return fail(res, 400, `W puli jest za mało pytań (${cpool.length}, potrzeba co najmniej 8). Dodaj własne pytania Familiady albo użyj wbudowanej puli.`);
        const cbase = ctest ? { ...klamczuch.DEFAULT_CONFIG, answerSeconds: 15, voteSeconds: 25 } : { ...klamczuch.DEFAULT_CONFIG };
        const cgame = klamczuch.createGame({ code: newCode(), test: ctest, source: csrc, pool: cpool, config: sanitizeKlamczuchConfig(body.config, cbase) });
        let ctester = null;
        if (ctest) {
          ctester = klamczuch.addPlayer(cgame, { name: 'Ty (test)', isBot: false });
          for (let i = 0; i < 5; i++) klamczuch.addPlayer(cgame, { name: `Bot ${BOT_NAMES[i]}`, isBot: true });
        }
        games.set(cgame.code, cgame);
        saveSoon();
        return res.json({ code: cgame.code, test: ctest, playerId: ctester ? ctester.id : null, token: ctester ? ctester.token : null });
      }
      if (body.format === kahoot.FORMAT_ID) {
        const ktest = !!body.test;
        // Kahoot: tylko pytania zamkniete (ABCD)
        const kres = await resolvePool(body, (q) => q.typ === 'abcd');
        const kpool = kres.pool;
        const ksource = kres.label;
        const excludeInside = kres.excludeInside;
        if (kpool.length < 5) return fail(res, 400, `W wybranych bazach jest za mało pytań ABCD (${kpool.length}${kres.usesBank && excludeInside ? ', bez pytań „inside”' : ''}). Kahoot używa tylko pytań zamkniętych.`);
        const kbase = ktest ? { ...kahoot.DEFAULT_CONFIG, questionSeconds: 12 } : { ...kahoot.DEFAULT_CONFIG };
        const kgame = kahoot.createGame({
          code: newCode(),
          test: ktest,
          source: ksource,
          insideIncluded: kres.usesBank ? !excludeInside : null,
          pool: kpool,
          config: sanitizeKahootConfig(body.config, kbase),
        });
        let ktester = null;
        if (ktest) {
          ktester = kahoot.addPlayer(kgame, { name: 'Ty (test)', isBot: false });
          for (let i = 0; i < 7; i++) kahoot.addPlayer(kgame, { name: `Bot ${BOT_NAMES[i]}`, isBot: true });
        }
        games.set(kgame.code, kgame);
        saveSoon();
        return res.json({ code: kgame.code, test: ktest, playerId: ktester ? ktester.id : null, token: ktester ? ktester.token : null });
      }
      if (body.format && body.format !== engine.FORMAT_ID) return fail(res, 400, 'Nieznany format teleturnieju');
      const test = !!body.test;
      // 1 z 10: wszystkie rodzaje pytan. Pytania "inside" (zrozumiale tylko dla paczki) mozna wylaczyc (body.inside === false)
      const res1 = await resolvePool(body);
      const pool = res1.pool;
      const source = res1.label;
      if (pool.length < 5) return fail(res, 400, `W wybranych bazach jest za mało pytań (${pool.length}${res1.usesBank && res1.excludeInside ? ', bez pytań „inside”' : ''}). Dodaj ich więcej na /teleturniej albo wybierz więcej baz.`);

      const baseConfig = test
        ? { ...engine.DEFAULT_CONFIG, autoAdvanceSeconds: 0, answerSeconds: 15 }
        : { ...engine.DEFAULT_CONFIG };
      const game = engine.createGame({
        code: newCode(),
        test,
        source,
        insideIncluded: res1.usesBank ? !res1.excludeInside : null,
        pool,
        config: sanitizeConfig(body.config, baseConfig),
      });

      let tester = null;
      if (test) {
        tester = engine.addPlayer(game, { name: 'Ty (test)', isBot: false });
        for (let i = 0; i < 9; i++) engine.addPlayer(game, { name: `Bot ${BOT_NAMES[i]}`, isBot: true });
      }
      games.set(game.code, game);
      saveSoon();
      res.json({ code: game.code, test, playerId: tester ? tester.id : null, token: tester ? tester.token : null });
    } catch (error) {
      console.error('Error creating game:', error);
      fail(res, 500, error.message || 'Nie udało się utworzyć gry');
    }
  });

  app.delete('/api/games/:code', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const g = getGame(req.params.code);
    if (!g) return fail(res, 404, 'Nie znaleziono gry');
    games.delete(g.code);
    deletePhotos(g.code);
    saveSoon();
    res.json({ success: true });
  });

  // Stan gry dla widoku TV / prowadzacego / gracza
  app.get('/api/games/:code/state', (req, res) => {
    const g = getGame(req.params.code);
    if (!g) return fail(res, 404, 'Nie znaleziono gry o takim kodzie');
    const role = req.query.role;
    const now = Date.now();
    try {
      if (g.status === 'running') {
        if (engineOf(g).tick(g, now)) touch(g);
      }
      let player = null;
      if (role === 'host') {
        if (!requireAdmin(req, res)) return;
      } else if (role === 'player') {
        player = resolvePlayer(req, g, req.query.as);
        if (!player) return fail(res, 401, 'Nie rozpoznano gracza - dołącz do gry ponownie');
      } else if (role !== 'tv') {
        return fail(res, 400, 'Nieznana rola widoku');
      }
      if (String(req.query.since) === String(g.version) && !req.query.force) {
        return res.json({ unchanged: true, version: g.version, now });
      }
      res.set('Cache-Control', 'no-store');
      const view = engineOf(g).viewFor(g, role, player, now);
      view.intro = introView(g);
      view.mediaCmd = g.mediaCmd || null;
      view.insideIncluded = g.insideIncluded === undefined ? null : g.insideIncluded;
      res.json(view);
    } catch (error) {
      console.error('Error building game state:', error);
      fail(res, 500, 'Błąd serwera');
    }
  });

  // Dolaczenie z telefonu
  app.post('/api/games/:code/join', (req, res) => {
    const g = getGame(req.params.code);
    if (!g) return fail(res, 404, 'Nie znaleziono gry o takim kodzie');
    const now = Date.now();
    const ip = req.ip || 'unknown';
    const recent = (joinAttempts.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
    if (recent.length >= JOIN_LIMIT_PER_10_MIN) return fail(res, 429, 'Zbyt wiele prób. Spróbuj za chwilę.');
    recent.push(now);
    joinAttempts.set(ip, recent);
    try {
      if (g.format === fam.FORMAT_ID) {
        const teamRaw = req.body && req.body.team;
        const pf = fam.addMember(g, { name: req.body && req.body.name, team: teamRaw === 0 || teamRaw === 1 ? teamRaw : null, isBot: false });
        touch(g);
        return res.json({ playerId: pf.id, token: pf.token, name: pf.name, team: pf.team });
      }
      const p = engineOf(g).addPlayer(g, { name: req.body && req.body.name, isBot: false });
      touch(g);
      res.json({ playerId: p.id, token: p.token, seat: p.seat, name: p.name });
    } catch (error) {
      fail(res, 400, error.message);
    }
  });

  // Akcje prowadzacego
  app.post('/api/games/:code/host', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const g = getGame(req.params.code);
    if (!g) return fail(res, 404, 'Nie znaleziono gry');
    const body = req.body || {};
    const now = Date.now();
    try {
      if (g.format === fam.FORMAT_ID) {
        if (body.action === 'config') g.config = sanitizeFamConfig(body.config, g.config);
        else if (body.action === 'memberPhoto') {
          const target = g.players.find((p) => p.id === body.playerId);
          if (!target) throw new Error('Nie znaleziono osoby');
          storePhoto(g, target, body.photo, now);
        } else if (body.action === 'removeMemberPhoto') {
          const target = g.players.find((p) => p.id === body.playerId);
          if (!target) throw new Error('Nie znaleziono osoby');
          try {
            fs.unlinkSync(photoPath(g.code, target.id));
          } catch (e) {
            /* nie bylo zdjecia */
          }
          target.photoV = 0;
        } else if (body.action === 'kick') {
          fam.hostAction(g, body, now);
          try {
            fs.unlinkSync(photoPath(g.code, body.playerId));
          } catch (e) {
            /* nie bylo zdjecia */
          }
        } else fam.hostAction(g, body, now);
        touch(g);
        return res.json({ success: true, version: g.version });
      }
      if (g.format === ogniwo.FORMAT_ID || g.format === klamczuch.FORMAT_ID) {
        const E = engineOf(g);
        const isOg = g.format === ogniwo.FORMAT_ID;
        switch (body.action) {
          case 'start':
            E.start(g, now);
            break;
          case 'next':
            E.advance(g, now);
            break;
          case 'pause':
            E.pause(g, now);
            break;
          case 'resume':
            E.resume(g, now);
            break;
          case 'kick':
            E.removePlayer(g, body.playerId);
            break;
          case 'addBot': {
            const used = new Set(g.players.map((p) => p.name));
            const name = BOT_NAMES.map((n) => `Bot ${n}`).find((n) => !used.has(n)) || `Bot ${g.players.length + 1}`;
            E.addPlayer(g, { name, isBot: true });
            break;
          }
          case 'removeBot': {
            // usuwa ostatnio dodanego bota (tylko w poczekalni)
            const bots = g.players.filter((p) => p.isBot);
            if (!bots.length) throw new Error('Nie ma botów do usunięcia');
            E.removePlayer(g, bots[bots.length - 1].id);
            break;
          }
          case 'config':
            if (g.status !== 'lobby') throw new Error('Ustawienia można zmieniać tylko przed startem');
            g.config = isOg ? sanitizeOgniwoConfig(body.config, g.config) : sanitizeKlamczuchConfig(body.config, g.config);
            break;
          case 'judge':
            if (!isOg) throw new Error('Nieznana akcja prowadzącego');
            E.judge(g, !!body.correct, now);
            break;
          case 'bank':
            if (!isOg) throw new Error('Nieznana akcja prowadzącego');
            if (g.phase !== 'round' || !g.r || !g.r.cur) throw new Error('Teraz nie można bankować');
            E.bank(g, g.r.cur.playerId, now);
            break;
          case 'skip':
            if (isOg) E.skipQuestion(g, now);
            else E.swapQuestion(g, now);
            break;
          case 'mark':
            if (isOg) throw new Error('Nieznana akcja prowadzącego');
            E.mark(g, body.idx === undefined ? null : body.idx, now);
            break;
          case 'end':
            if (g.status === 'running') E.finish(g, now, 'Gra zakończona przez prowadzącego');
            break;
          default:
            throw new Error('Nieznana akcja prowadzącego');
        }
        touch(g);
        return res.json({ success: true, version: g.version });
      }
      if (g.format === kahoot.FORMAT_ID) {
        // Kahoot: prowadzacy moze tylko przejsc dalej albo wstrzymac gre (poza poczekalnia: start, ustawienia, boty)
        switch (body.action) {
          case 'start':
            kahoot.start(g, now);
            break;
          case 'next':
            kahoot.advance(g, now);
            break;
          case 'pause':
            kahoot.pause(g, now);
            break;
          case 'resume':
            kahoot.resume(g, now);
            break;
          case 'kick':
            kahoot.removePlayer(g, body.playerId);
            break;
          case 'addBot': {
            const used = new Set(g.players.map((p) => p.name));
            const name = BOT_NAMES.map((n) => `Bot ${n}`).find((n) => !used.has(n)) || `Bot ${g.players.length + 1}`;
            kahoot.addPlayer(g, { name, isBot: true });
            break;
          }
          case 'removeBot': {
            // usuwa ostatnio dodanego bota (tylko w poczekalni)
            const bots = g.players.filter((p) => p.isBot);
            if (!bots.length) throw new Error('Nie ma botów do usunięcia');
            kahoot.removePlayer(g, bots[bots.length - 1].id);
            break;
          }
          case 'config':
            if (g.status !== 'lobby') throw new Error('Ustawienia można zmieniać tylko przed startem');
            g.config = sanitizeKahootConfig(body.config, g.config);
            break;
          case 'end':
            if (g.status === 'running') kahoot.finish(g, now, 'Gra zakończona przez prowadzącego');
            break;
          default:
            throw new Error('Nieznana akcja prowadzącego');
        }
        touch(g);
        return res.json({ success: true, version: g.version });
      }
      switch (body.action) {
        case 'start':
          engine.start(g, now);
          break;
        case 'next':
          if (g.status !== 'running' || !g.current || g.current.status !== 'revealed') throw new Error('Najpierw trzeba zakończyć bieżące pytanie');
          engine.advance(g, now);
          break;
        case 'judge':
          engine.judge(g, !!body.correct, now);
          break;
        case 'approve':
          engine.approve(g, now);
          break;
        case 'skip':
          engine.replaceQuestion(g, now);
          break;
        case 'pause':
          engine.pause(g, now);
          break;
        case 'resume':
          engine.resume(g, now);
          break;
        case 'designate': {
          const by = body.byId || (g.awaiting && g.awaiting.byId);
          engine.designate(g, by, body.targetId, now);
          break;
        }
        case 'kick':
          engine.removePlayer(g, body.playerId);
          break;
        case 'addBot': {
          const used = new Set(g.players.map((p) => p.name));
          const name = BOT_NAMES.map((n) => `Bot ${n}`).find((n) => !used.has(n)) || `Bot ${g.players.length + 1}`;
          engine.addPlayer(g, { name, isBot: true });
          break;
        }
        case 'removeBot': {
          // usuwa ostatnio dodanego bota (tylko w poczekalni)
          const bots = g.players.filter((p) => p.isBot);
          if (!bots.length) throw new Error('Nie ma botów do usunięcia');
          engine.removePlayer(g, bots[bots.length - 1].id);
          break;
        }
        case 'config':
          g.config = sanitizeConfig(body.config, g.config);
          break;
        case 'media': {
          if (!['play', 'pause', 'restart'].includes(body.cmd)) throw new Error('Nieznana komenda multimediów');
          if (!g.current || !g.current.q || !g.current.q.link) throw new Error('To pytanie nie ma filmu ani utworu');
          g.mediaCmd = { n: ((g.mediaCmd && g.mediaCmd.n) || 0) + 1, cmd: body.cmd, qid: g.current.q.id };
          break;
        }
        case 'end':
          if (g.status === 'running') engine.finish(g, now, 'Gra zakończona przez prowadzącego');
          break;
        default:
          throw new Error('Nieznana akcja prowadzącego');
      }
      touch(g);
      res.json({ success: true, version: g.version });
    } catch (error) {
      fail(res, 400, error.message);
    }
  });

  // Zdjecie uczestnika (publiczne po kodzie gry i id gracza; adres zawiera numer wersji, wiec przegladarka je cache'uje)
  app.get('/api/games/:code/photo/:playerId', (req, res) => {
    const g = getGame(req.params.code);
    if (!g || !g.players.some((p) => p.id === req.params.playerId && p.photoV)) return res.status(404).end();
    fs.readFile(photoPath(g.code, req.params.playerId), (err, buf) => {
      if (err) return res.status(404).end();
      res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
      res.send(buf);
    });
  });

  // ---------- Pytania Familiady (wlasne, edytor w hubie) ----------
  app.get('/api/familiada/questions', (req, res) => {
    if (!requireAdmin(req, res)) return;
    res.json({ custom: readFamQuestions(), sample: FAMILIADA_SAMPLE_QUESTIONS, sampleCount: FAMILIADA_SAMPLE_QUESTIONS.length });
  });

  app.post('/api/familiada/questions', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const body = req.body || {};
    const pytanie = typeof body.pytanie === 'string' ? body.pytanie.trim() : '';
    if (!pytanie || pytanie.length > 200) return fail(res, 400, 'Wpisz pytanie (maks. 200 znaków)');
    const raw = Array.isArray(body.odpowiedzi) ? body.odpowiedzi : [];
    const answers = raw
      .map((a) => ({ tekst: typeof a.tekst === 'string' ? a.tekst.trim().toUpperCase() : '', punkty: Number(a.punkty) }))
      .filter((a) => a.tekst);
    if (answers.length < 3 || answers.length > 6) return fail(res, 400, 'Pytanie musi mieć od 3 do 6 odpowiedzi');
    for (const a of answers) {
      if ([...a.tekst].length > fam.MAX_ANSWER_CHARS) return fail(res, 400, `Odpowiedź „${a.tekst}” ma więcej niż ${fam.MAX_ANSWER_CHARS} znaków (tablica tyle nie pomieści)`);
      if (!Number.isInteger(a.punkty) || a.punkty < 1 || a.punkty > 99) return fail(res, 400, `Punkty muszą być liczbą całkowitą 1–99 (odpowiedź „${a.tekst}”)`);
    }
    if (new Set(answers.map((a) => a.tekst)).size !== answers.length) return fail(res, 400, 'Odpowiedzi nie mogą się powtarzać');
    answers.sort((x, y) => y.punkty - x.punkty);
    const list = readFamQuestions();
    list.push({ id: `fam-${crypto.randomUUID()}`, pytanie, odpowiedzi: answers, dodano: new Date().toISOString() });
    writeFamQuestions(list);
    res.json({ success: true, count: list.length });
  });

  app.delete('/api/familiada/questions/:id', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const list = readFamQuestions();
    const next = list.filter((q) => q.id !== req.params.id);
    if (next.length === list.length) return fail(res, 404, 'Nie znaleziono pytania');
    writeFamQuestions(next);
    res.json({ success: true });
  });

  // Akcje uczestnika (telefon)
  app.post('/api/games/:code/player', (req, res) => {
    const g = getGame(req.params.code);
    if (!g) return fail(res, 404, 'Nie znaleziono gry');
    const body = req.body || {};
    const player = resolvePlayer(req, g, body.as);
    if (!player) return fail(res, 401, 'Nie rozpoznano gracza - dołącz do gry ponownie');
    const now = Date.now();
    try {
      if (g.format === fam.FORMAT_ID && body.action !== 'photo' && body.action !== 'removePhoto') {
        fam.memberAction(g, player, body, now);
        touch(g);
        return res.json({ success: true, version: g.version });
      }
      if (g.format === ogniwo.FORMAT_ID && ['answer', 'bank', 'vote'].includes(body.action)) {
        if (body.action === 'answer') ogniwo.submitAnswer(g, player.id, body.value, now);
        else if (body.action === 'bank') ogniwo.bank(g, player.id, now);
        else ogniwo.vote(g, player.id, body.targetId, now);
        touch(g);
        return res.json({ success: true, version: g.version });
      }
      if (g.format === klamczuch.FORMAT_ID && body.action === 'vote') {
        klamczuch.vote(g, player.id, body.targetId, now);
        touch(g);
        return res.json({ success: true, version: g.version });
      }
      if (g.format === kahoot.FORMAT_ID && body.action === 'answer') {
        kahoot.submitAnswer(g, player.id, body.value, now);
        touch(g);
        return res.json({ success: true, version: g.version });
      }
      if (g.format === kahoot.FORMAT_ID && body.action === 'start') {
        const first = g.players.filter((x) => !x.isBot).sort((x, y) => x.joinedAt - y.joinedAt)[0];
        if (!g.config.auto || !first || first.id !== player.id) return fail(res, 403, 'Start może dać tylko prowadzący (albo pierwszy gracz w trybie automatycznym)');
        kahoot.start(g, now);
        touch(g);
        return res.json({ success: true, version: g.version });
      }
      switch (body.action) {
        case 'answer':
          engine.submitAnswer(g, player.id, body.value, now);
          break;
        case 'buzz':
          engine.buzz(g, player.id, now);
          break;
        case 'designate':
          engine.designate(g, player.id, body.targetId, now);
          break;
        case 'photo':
          storePhoto(g, player, body.photo, now);
          break;
        case 'removePhoto':
          try {
            fs.unlinkSync(photoPath(g.code, player.id));
          } catch (e) {
            /* nie bylo zdjecia */
          }
          player.photoV = 0;
          break;
        default:
          throw new Error('Nieznana akcja gracza');
      }
      touch(g);
      res.json({ success: true, version: g.version });
    } catch (error) {
      fail(res, 400, error.message);
    }
  });
};
