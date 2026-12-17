'use strict';
// Trasy wiki pod /api/wiki (strony, historia, wyszukiwanie, media - obrazy jako BLOB w bazie wiki). Kazda trasa wymaga zalogowania (requireUser z auth.js).
// Ochrone CSRF i naglowki no-store/nosniff zapewnia middleware z auth.js zamontowany wczesniej na /api/wiki.

const path = require('path');
const express = require('express');
const { createVideoJobs } = require('./videoJobs');
const { createStore, WikiError, MEDIA_NAME_RE: MEDIA_RE, MEDIA_MIME: MIME } = require('./store');

const WINDOW_MS = 10 * 60 * 1000;
const MEDIA_MAX = 10 * 1024 * 1024;
const VIDEO_MAX = 40 * 1024 * 1024; // wynik / limit bez ffmpeg
const VIDEO_IN_MAX = 100 * 1024 * 1024; // wejscie przy kompresji (nginx: client_max_body_size 100M)
const VIDEO_DIRECT_MAX = 3 * 1024 * 1024; // male MP4 zapisujemy bez przekodowania

// Wideo rozpoznajemy po zawartosci: MP4 (box ftyp ze znana marka) albo WebM/Matroska (EBML)
const MP4_BRAND_RE = /^(isom|iso\d|mp4\d|avc1|M4V |dash|mmp4|msnv|f4v )/;
// allowMov: filmy z telefonow (QuickTime) - tylko gdy zostana przekodowane
function sniffVideo(buf, allowMov = false) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return null;
  if (buf.toString('latin1', 4, 8) === 'ftyp') {
    const brand = buf.toString('latin1', 8, 12);
    if (MP4_BRAND_RE.test(brand) || (allowMov && brand === 'qt  ')) return brand === 'qt  ' ? 'mov' : 'mp4';
  }
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3 && buf.subarray(0, 64).includes(Buffer.from('webm'))) return 'webm';
  return null;
}

// Zalaczniki (dokumenty): rozszerzenie z listy + zgodnosc z zawartoscia. Zawsze pobierane (attachment), nigdy wyswietlane na stronie.
const FILE_MAX = 20 * 1024 * 1024;
const ATTACH_EXT = ['pdf', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'txt', 'zip'];
function attachmentOk(ext, buf) {
  if (!Buffer.isBuffer(buf) || !buf.length || !ATTACH_EXT.includes(ext)) return false;
  if (ext === 'pdf') return buf.subarray(0, 1024).includes(Buffer.from('%PDF-'));
  if (ext === 'txt') return !buf.subarray(0, 8192).includes(0);
  return buf.length > 22 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04; // ZIP (docx/xlsx/pptx/odt/ods/zip)
}
const IMAGE_VIDEO_EXT = /\.(jpg|png|webp|gif|mp4|webm)$/;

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
  const writeLimit = makeLimiter(options.writeLimit || 120);
  const uploadLimit = makeLimiter(options.uploadLimit || 30);
  const router = express.Router();
  const json = express.json({ limit: '3mb' });
  const raw = express.raw({ type: () => true, limit: MEDIA_MAX });
  const videoJobs = createVideoJobs({
    tmpDir: options.videoTmpDir || path.join(dataDir, 'wiki-video-tmp'),
    outMax: VIDEO_MAX,
    save: async (buf, userId) => `/api/wiki/media/${await store.addMedia('mp4', buf, { id: userId })}`,
  });
  const rawFile = express.raw({ type: () => true, limit: FILE_MAX });
  const rawVideo = express.raw({ type: () => true, limit: videoJobs.available ? VIDEO_IN_MAX : VIDEO_MAX });
  const videoLimit = makeLimiter(options.videoLimit || 6);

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
  const videoUploads = limitWith(videoLimit);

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
    const name = await store.addMedia(ext, req.body, req.wikiUser);
    res.status(201).json({ url: `/api/wiki/media/${name}` });
  }));

  // Wideo z dysku (MP4/WebM), osobny, mniejszy limit zapytan niz obrazy
  router.post('/media/video', requireUser, videoUploads, parse(rawVideo), wrap(async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) {
      throw new WikiError(400, 'invalid', 'Wyślij plik wideo (MP4 lub WebM)');
    }
    const ext = sniffVideo(req.body, videoJobs.available);
    if (!ext) throw new WikiError(415, 'bad-type', 'Nieobsługiwany format. Dozwolone: MP4 (H.264), MOV lub WebM');
    // duze i nietypowe filmy kompresujemy w tle (ffmpeg); odpowiedz 202 + numer zadania do odpytywania
    if (videoJobs.available && (ext === 'mov' || req.body.length > VIDEO_DIRECT_MAX)) {
      const id = videoJobs.start(String(req.wikiUser.id), req.body);
      if (!id) throw new WikiError(429, 'busy', 'Poprzednie wideo jest jeszcze przetwarzane. Poczekaj chwilę i spróbuj ponownie.');
      return res.status(202).json({ jobId: id });
    }
    if (req.body.length > VIDEO_MAX) throw new WikiError(413, 'too-large', 'Wideo jest za duże (maks. 40 MB)');
    const name = await store.addMedia(ext, req.body, req.wikiUser);
    res.status(201).json({ url: `/api/wiki/media/${name}` });
  }));

  // Zalacznik plikowy (np. PDF): ?ext=pdf, surowe bajty w ciele
  router.post('/media/file', requireUser, uploads, parse(rawFile), wrap(async (req, res) => {
    const ext = typeof req.query.ext === 'string' ? req.query.ext.toLowerCase() : '';
    if (!ATTACH_EXT.includes(ext)) throw new WikiError(415, 'bad-type', `Nieobsługiwany format. Dozwolone: ${ATTACH_EXT.join(', ')}`);
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new WikiError(400, 'invalid', 'Wyślij plik');
    if (!attachmentOk(ext, req.body)) throw new WikiError(415, 'bad-type', 'Zawartość pliku nie pasuje do jego typu');
    const name = await store.addMedia(ext, req.body, req.wikiUser);
    res.status(201).json({ url: `/api/wiki/media/${name}`, size: req.body.length });
  }));

  router.get('/media/video/jobs/:id', requireUser, wrap(async (req, res) => {
    const st = /^[0-9a-f-]{36}$/.test(req.params.id) ? videoJobs.get(req.params.id, String(req.wikiUser.id)) : null;
    if (!st) throw new WikiError(404, 'missing', 'Nie ma takiego zadania (mogło wygasnąć)');
    res.json(st);
  }));

  router.get('/media/:file', requireUser, wrap(async (req, res) => {
    const m = MEDIA_RE.exec(req.params.file);
    if (!m) throw new WikiError(404, 'missing', 'Nie ma takiego pliku');
    const media = await store.getMedia(m[0]);
    if (!media) throw new WikiError(404, 'missing', 'Nie ma takiego pliku');
    const total = media.data.length;
    const headers = {
      'Content-Type': MIME[m[1]],
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=86400',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Content-Disposition': IMAGE_VIDEO_EXT.test(m[0]) ? 'inline' : `attachment; filename="zalacznik.${m[1]}"`,
      'Accept-Ranges': 'bytes',
    };
    // Zakresy bajtow (Range) - potrzebne do przewijania wideo
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
    if (range && (range[1] || range[2])) {
      let start;
      let end;
      if (range[1] === '') {
        start = Math.max(0, total - Number(range[2]));
        end = total - 1;
      } else {
        start = Number(range[1]);
        end = range[2] === '' ? total - 1 : Math.min(Number(range[2]), total - 1);
      }
      if (!(start <= end) || start >= total) {
        res.set({ ...headers, 'Content-Range': `bytes */${total}` });
        return res.status(416).end();
      }
      res.set({ ...headers, 'Content-Range': `bytes ${start}-${end}/${total}`, 'Content-Length': String(end - start + 1) });
      res.status(206);
      return res.end(media.data.subarray(start, end + 1));
    }
    res.set({ ...headers, 'Content-Length': String(total) });
    res.end(media.data);
  }));

  app.use('/api/wiki', router);
  return { store };
};

module.exports.sniffImage = sniffImage;
module.exports.sniffVideo = sniffVideo;
module.exports.attachmentOk = attachmentOk;
