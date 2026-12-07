'use strict';
// Trasy wiki pod /api/wiki (strony, historia, wyszukiwanie, media). Kazda trasa wymaga zalogowania (requireUser z auth.js).
// Ochrone CSRF i naglowki no-store/nosniff zapewnia middleware z auth.js zamontowany wczesniej na /api/wiki.

const express = require('express');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { createStore, WikiError } = require('./store');

const WINDOW_MS = 10 * 60 * 1000;
const MEDIA_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif)$/;
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
const MEDIA_MAX = 10 * 1024 * 1024;

// Rozpoznanie typu obrazu po zawartosci (nie ufamy Content-Type ani nazwie). SVG celowo nieobslugiwane.
function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  const head6 = buf.toString('latin1', 0, 6);
  if (head6 === 'GIF87a' || head6 === 'GIF89a') return 'gif';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

// Limit zdarzen na uzytkownika w oknie czasowym
function makeLimiter(max, windowMs = WINDOW_MS) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, arr] of hits) if (!arr.length || now - arr[arr.length - 1] >= windowMs) hits.delete(k);
  }, windowMs).unref();
  return (key) => {
    const now = Date.now();
    const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) {
      hits.set(key, arr);
      return Math.max(1, Math.ceil((arr[0] + windowMs - now) / 1000));
    }
    arr.push(now);
    hits.set(key, arr);
    return 0;
  };
}

// Parametr zapytania: tylko pojedynczy tekst
function qstr(v, max, name) {
  if (v === undefined) return '';
  if (typeof v !== 'string') throw new WikiError(400, 'invalid', `Nieprawidłowy parametr ${name}`);
  if (v.length > max) throw new WikiError(400, 'invalid', `Parametr ${name} jest za długi`);
  return v;
}

function qint(v, def, min, max, name) {
  if (v === undefined || v === '') return def;
  if (typeof v !== 'string' || !/^\d{1,9}$/.test(v)) throw new WikiError(400, 'invalid', `Nieprawidłowy parametr ${name}`);
  return Math.min(max, Math.max(min, Number(v)));
}

const bodyObj = (req) => {
  const b = req.body;
  if (b === undefined || b === null) return {};
  if (typeof b !== 'object' || Array.isArray(b) || Buffer.isBuffer(b)) throw new WikiError(400, 'invalid', 'Nieprawidłowe dane żądania');
  return b;
};

module.exports = function registerWikiRoutes({ app, requireUser, dataDir, options = {} }) {
  if (typeof requireUser !== 'function') throw new Error('registerWikiRoutes: brak requireUser');
  const store = createStore({ dataDir, revisionCap: options.revisionCap });
  const MEDIA_DIR = path.join(dataDir, 'wiki-media');
  const writeLimit = makeLimiter(options.writeLimit || 120);
  const uploadLimit = makeLimiter(options.uploadLimit || 30);
  const router = express.Router();
  const json = express.json({ limit: '3mb' });
  const raw = express.raw({ type: () => true, limit: MEDIA_MAX });

  // przygotowanie danych (seed strony start) od razu przy starcie; bledy zglosza sie przy pierwszym zadaniu
  store.ready().catch((e) => console.error('Wiki: nie udało się wczytać danych:', e.message));

  const wrap = (fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (e instanceof WikiError) return res.status(e.status).json(e.body);
      console.error('Wiki error:', e);
      res.status(500).json({ error: 'Błąd serwera wiki. Spróbuj ponownie.', code: 'server' });
    }
  };

  const userKey = (req) => String((req.wikiUser && req.wikiUser.id) || req.ip || 'anon');

  const limitWith = (limiter) => (req, res, next) => {
    const wait = limiter(userKey(req));
    if (!wait) return next();
    res.set('Retry-After', String(wait));
    res.status(429).json({ error: `Za dużo zmian w krótkim czasie. Spróbuj za ${wait} s.`, code: 'rate', retryAfter: wait });
  };
  const writes = limitWith(writeLimit);
  const uploads = limitWith(uploadLimit);

  // Bledy parsowania ciala jako JSON z polskim komunikatem
  const parse = (parser) => (req, res, next) => parser(req, res, (err) => {
    if (!err) return next();
    if (err.type === 'entity.too.large' || err.status === 413) return res.status(413).json({ error: 'Za duże dane (limit przekroczony)', code: 'too-large' });
    res.status(400).json({ error: 'Nieprawidłowe dane żądania', code: 'invalid' });
  });

  // ---------- strony ----------
  router.get('/pages', requireUser, wrap(async (req, res) => {
    const q = qstr(req.query.q, 200, 'q');
    const category = qstr(req.query.category, 40, 'category');
    const sort = qstr(req.query.sort, 10, 'sort') === 'updated' ? 'updated' : 'title';
    const limit = qint(req.query.limit, 50, 1, 500, 'limit');
    const offset = qint(req.query.offset, 0, 0, 1e9, 'offset');
    res.json(await store.listPages({ q, category, sort, limit, offset }));
  }));

  router.get('/titles', requireUser, wrap(async (req, res) => {
    res.json({ titles: await store.titles() });
  }));

  router.get('/pages/:slug', requireUser, wrap(async (req, res) => {
    res.json(await store.getPage(req.params.slug));
  }));

  router.put('/pages/:slug', requireUser, writes, parse(json), wrap(async (req, res) => {
    const r = await store.savePage(req.params.slug, bodyObj(req), req.wikiUser);
    if (r.status === 'created') return res.status(201).json({ page: r.page });
    res.json({ page: r.page, ...(r.status === 'unchanged' ? { unchanged: true } : {}) });
  }));

  router.post('/pages/:slug/rename', requireUser, writes, parse(json), wrap(async (req, res) => {
    const r = await store.renamePage(req.params.slug, bodyObj(req), req.wikiUser);
    res.json({ page: r.page, ...(r.status === 'unchanged' ? { unchanged: true } : {}), ...(r.redirectFrom ? { redirectFrom: r.redirectFrom } : {}) });
  }));

  router.delete('/pages/:slug', requireUser, writes, parse(json), wrap(async (req, res) => {
    const r = await store.deletePage(req.params.slug, bodyObj(req), req.wikiUser);
    res.json({ success: true, status: r.status, ...(r.page ? { page: r.page } : {}) });
  }));

  router.post('/pages/:slug/restore-deleted', requireUser, writes, parse(json), wrap(async (req, res) => {
    const r = await store.restoreDeleted(req.params.slug, bodyObj(req), req.wikiUser);
    res.json({ page: r.page });
  }));

  router.get('/deleted', requireUser, wrap(async (req, res) => {
    res.json({ pages: await store.listDeleted() });
  }));

  // ---------- historia ----------
  router.get('/pages/:slug/history', requireUser, wrap(async (req, res) => {
    res.json(await store.history(req.params.slug));
  }));

  router.get('/pages/:slug/history/:rev', requireUser, wrap(async (req, res) => {
    if (!/^\d{1,9}$/.test(req.params.rev)) throw new WikiError(400, 'invalid', 'Nieprawidłowy numer wersji');
    res.json({ revision: await store.revision(req.params.slug, Number(req.params.rev)) });
  }));

  router.post('/pages/:slug/restore', requireUser, writes, parse(json), wrap(async (req, res) => {
    const r = await store.restoreRevision(req.params.slug, bodyObj(req), req.wikiUser);
    res.json({ page: r.page, ...(r.status === 'unchanged' ? { unchanged: true } : {}) });
  }));

  // ---------- przegladanie ----------
  router.get('/search', requireUser, wrap(async (req, res) => {
    const q = qstr(req.query.q, 200, 'q');
    const limit = qint(req.query.limit, 20, 1, 100, 'limit');
    res.json({ results: await store.search(q, limit) });
  }));

  router.get('/recent', requireUser, wrap(async (req, res) => {
    const limit = qint(req.query.limit, 50, 1, 500, 'limit');
    res.json({ changes: await store.recentChanges(limit) });
  }));

  router.get('/categories', requireUser, wrap(async (req, res) => {
    res.json({ categories: await store.categories() });
  }));

  router.get('/random', requireUser, wrap(async (req, res) => {
    const slug = await store.random();
    res.json({ slug: slug || 'start' });
  }));

  // ---------- media ----------
  router.post('/media', requireUser, uploads, parse(raw), wrap(async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) {
      throw new WikiError(400, 'invalid', 'Wyślij plik obrazu (JPG, PNG, WebP lub GIF)');
    }
    const ext = sniffImage(req.body);
    if (!ext) throw new WikiError(415, 'bad-type', 'Nieobsługiwany format. Dozwolone: JPG, PNG, WebP, GIF');
    const name = `${crypto.randomUUID()}.${ext}`;
    await fsp.mkdir(MEDIA_DIR, { recursive: true });
    await fsp.writeFile(path.join(MEDIA_DIR, name), req.body, { flag: 'wx' });
    res.status(201).json({ url: `/api/wiki/media/${name}` });
  }));

  router.get('/media/:file', requireUser, wrap(async (req, res) => {
    const m = MEDIA_RE.exec(req.params.file);
    if (!m) throw new WikiError(404, 'missing', 'Nie ma takiego pliku');
    const file = path.join(MEDIA_DIR, m[0]);
    let st;
    try {
      st = await fsp.stat(file);
    } catch (e) {
      throw new WikiError(404, 'missing', 'Nie ma takiego pliku');
    }
    if (!st.isFile()) throw new WikiError(404, 'missing', 'Nie ma takiego pliku');
    res.set({
      'Content-Type': MIME[m[1]],
      'Content-Length': String(st.size),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=86400',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Content-Disposition': 'inline',
    });
    const stream = fs.createReadStream(file);
    stream.on('error', () => { if (!res.headersSent) res.status(500).end(); else res.destroy(); });
    stream.pipe(res);
  }));

  app.use('/api/wiki', router);
  return { store };
};

module.exports.sniffImage = sniffImage;
