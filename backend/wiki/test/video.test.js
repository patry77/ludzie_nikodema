'use strict';
// Testy wideo na wiki: node backend/wiki/test/video.test.js (upload MP4/WebM, Range, odrzucanie smieci, limit)
const assert = require('assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const express = require('express');
const registerWikiRoutes = require('../wikiRoutes');
const { closeWikiDb } = require('../db');

delete process.env.WIKI_DATA_KEY;
const requireUser = (req, res, next) => {
  const id = req.get('x-test-user');
  if (!id) return res.status(401).json({ error: 'auth' });
  req.wikiUser = { id, username: id, displayName: id };
  next();
};
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom', 'latin1'), Buffer.alloc(0x1000, 7)]);
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic', 'latin1'), Buffer.alloc(64)]);
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(4), Buffer.from('B\x82\x84webm', 'latin1'), Buffer.alloc(200, 5)]);

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-video-'));
  const app = express();
  app.use(express.json({ limit: '50mb' }));
  const { store } = registerWikiRoutes({ app, requireUser, dataDir: dir, options: { videoLimit: 6 } });
  await store.ready();
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, { raw, headers = {}, user = 'u1' } = {}) => {
    const h = { ...headers };
    if (user) h['x-test-user'] = user;
    const r = await fetch(base + url, { method, headers: h, body: raw });
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, headers: r.headers, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  let fail = 0;
  const t = async (name, fn) => { try { await fn(); console.log('PASS ', name); } catch (e) { fail++; console.log('FAIL ', name, '\n  ', e.message); } };

  let mp4Url;
  await t('mp4 i webm przyjmowane, obce pliki odrzucane', async () => {
    let r = await call('POST', '/api/wiki/media/video', { raw: MP4 });
    assert.strictEqual(r.status, 201);
    assert.ok(/^\/api\/wiki\/media\/[0-9a-f-]{36}\.mp4$/.test(r.data.url));
    mp4Url = r.data.url;
    r = await call('POST', '/api/wiki/media/video', { raw: WEBM });
    assert.strictEqual(r.status, 201);
    assert.ok(r.data.url.endsWith('.webm'));
    for (const bad of [HEIC, Buffer.from('<html>'.repeat(10)), Buffer.alloc(64)]) {
      r = await call('POST', '/api/wiki/media/video', { raw: bad });
      assert.strictEqual(r.status, 415);
    }
    r = await call('POST', '/api/wiki/media/video', { user: null, raw: MP4 });
    assert.strictEqual(r.status, 401);
    // zwykla trasa obrazow nie przyjmuje wideo
    r = await call('POST', '/api/wiki/media', { raw: MP4 });
    assert.strictEqual(r.status, 415);
  });
  await t('odczyt i zakresy Range', async () => {
    let r = await call('GET', mp4Url);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers.get('content-type'), 'video/mp4');
    assert.strictEqual(r.headers.get('accept-ranges'), 'bytes');
    assert.ok(r.data.equals(MP4));
    r = await call('GET', mp4Url, { headers: { range: 'bytes=10-19' } });
    assert.strictEqual(r.status, 206);
    assert.strictEqual(r.headers.get('content-range'), `bytes 10-19/${MP4.length}`);
    assert.ok(r.data.equals(MP4.subarray(10, 20)));
    r = await call('GET', mp4Url, { headers: { range: 'bytes=-5' } });
    assert.strictEqual(r.status, 206);
    assert.ok(r.data.equals(MP4.subarray(MP4.length - 5)));
    r = await call('GET', mp4Url, { headers: { range: `bytes=${MP4.length - 3}-` } });
    assert.strictEqual(r.status, 206);
    assert.strictEqual(r.data.length, 3);
    r = await call('GET', mp4Url, { headers: { range: `bytes=${MP4.length + 5}-` } });
    assert.strictEqual(r.status, 416);
    r = await call('GET', mp4Url, { headers: { range: 'bytes=9-2' } });
    assert.strictEqual(r.status, 416);
    r = await call('GET', mp4Url, { user: null });
    assert.strictEqual(r.status, 401);
  });
  await t('duzy film jest kompresowany w tle (ffmpeg)', async () => {
    const { spawnSync } = require('child_process');
    const src = path.join(dir, 'in.mp4');
    const g = spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
      '-c:v', 'libx264', '-b:v', '12M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src], { stdio: 'ignore' });
    assert.strictEqual(g.status, 0, 'ffmpeg nie wygenerowal pliku testowego');
    const big = fs.readFileSync(src);
    assert.ok(big.length > 3 * 1024 * 1024, `plik testowy za maly: ${big.length}`);
    let r = await call('POST', '/api/wiki/media/video', { user: 'enc', raw: big });
    assert.strictEqual(r.status, 202, JSON.stringify(r.data));
    const id = r.data.jobId;
    // drugie wideo tego samego uzytkownika w trakcie przetwarzania -> 429
    r = await call('POST', '/api/wiki/media/video', { user: 'enc', raw: big });
    assert.strictEqual(r.status, 429);
    // cudze zadanie niewidoczne
    r = await call('GET', `/api/wiki/media/video/jobs/${id}`, { user: 'obcy' });
    assert.strictEqual(r.status, 404);
    let st;
    for (let i = 0; i < 60; i++) {
      st = (await call('GET', `/api/wiki/media/video/jobs/${id}`, { user: 'enc' })).data;
      if (st.state !== 'processing') break;
      await new Promise((x) => setTimeout(x, 500));
    }
    assert.strictEqual(st.state, 'ready', JSON.stringify(st));
    r = await call('GET', st.url, { user: 'enc' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers.get('content-type'), 'video/mp4');
    assert.ok(r.data.length < big.length, `po kompresji ${r.data.length} >= ${big.length}`);
    // plik wygladajacy na mp4, ale nie do przekodowania -> zadanie konczy sie bledem
    const junk = Buffer.concat([MP4, Buffer.alloc(4 * 1024 * 1024, 9)]);
    r = await call('POST', '/api/wiki/media/video', { user: 'junk', raw: junk });
    assert.strictEqual(r.status, 202);
    for (let i = 0; i < 60; i++) {
      st = (await call('GET', `/api/wiki/media/video/jobs/${r.data.jobId}`, { user: 'junk' })).data;
      if (st.state !== 'processing') break;
      await new Promise((x) => setTimeout(x, 500));
    }
    assert.strictEqual(st.state, 'failed');
    assert.ok(st.error);
    r = await call('GET', '/api/wiki/media/video/jobs/nie-ma', { user: 'junk' });
    assert.strictEqual(r.status, 404);
  });
  await t('zalaczniki: pdf/docx/txt, walidacja zawartosci, pobieranie jako attachment', async () => {
    const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF');
    const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(60, 1)]);
    let r = await call('POST', '/api/wiki/media/file?ext=pdf', { user: 'att', raw: PDF });
    assert.strictEqual(r.status, 201);
    assert.ok(r.data.url.endsWith('.pdf'));
    const g = await call('GET', r.data.url, { user: 'att' });
    assert.strictEqual(g.status, 200);
    assert.strictEqual(g.headers.get('content-type'), 'application/pdf');
    assert.ok(/^attachment/.test(g.headers.get('content-disposition')));
    assert.strictEqual(g.headers.get('x-content-type-options'), 'nosniff');
    r = await call('POST', '/api/wiki/media/file?ext=docx', { user: 'att', raw: ZIP });
    assert.strictEqual(r.status, 201);
    r = await call('POST', '/api/wiki/media/file?ext=txt', { user: 'att', raw: Buffer.from('zwykly tekst zazolc') });
    assert.strictEqual(r.status, 201);
    // niezgodna zawartosc / niedozwolone rozszerzenia / brak sesji
    for (const [ext, buf] of [['pdf', ZIP], ['docx', PDF], ['txt', Buffer.alloc(30)], ['html', Buffer.from('<script>1</script>')], ['svg', Buffer.from('<svg/>')], ['exe', Buffer.from('MZ')], ['', PDF]]) {
      r = await call('POST', `/api/wiki/media/file?ext=${ext}`, { user: 'att', raw: buf });
      assert.strictEqual(r.status, 415, ext);
    }
    r = await call('POST', '/api/wiki/media/file', { user: 'att', raw: PDF });
    assert.strictEqual(r.status, 415);
    r = await call('POST', '/api/wiki/media/file?ext=pdf', { user: null, raw: PDF });
    assert.strictEqual(r.status, 401);
    r = await call('POST', '/api/wiki/media/file?ext=pdf', { user: 'att', raw: Buffer.concat([PDF, Buffer.alloc(21 * 1024 * 1024)]) });
    assert.strictEqual(r.status, 413);
  });
  await t('za duze wideo -> 413, limit zapytan -> 429', async () => {
    const big = Buffer.concat([MP4, Buffer.alloc(101 * 1024 * 1024)]);
    let r = await call('POST', '/api/wiki/media/video', { user: 'big', raw: big });
    assert.strictEqual(r.status, 413);
    for (let i = 0; i < 6; i++) await call('POST', '/api/wiki/media/video', { user: 'lim', raw: MP4 });
    r = await call('POST', '/api/wiki/media/video', { user: 'lim', raw: MP4 });
    assert.strictEqual(r.status, 429);
  });

  await new Promise((r) => server.close(r));
  try { closeWikiDb(dir); } catch (e) { /* ignore */ }
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(fail ? `${fail} FAIL` : 'ALL PASS');
  process.exit(fail ? 1 : 0);
})();
