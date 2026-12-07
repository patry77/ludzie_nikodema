'use strict';
// Testy modulu wiki: node backend/wiki/test/wiki.test.js
// Prawdziwy express na losowym porcie, dane w katalogu tymczasowym, requireUser zastapiony atrapa.

const assert = require('assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const express = require('express');
const registerWikiRoutes = require('../wikiRoutes');
const { slugify, extractLinks, foldText, plainText } = require('../markdownLinks');

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push([true, name]);
    console.log(`PASS  ${name}`);
  } catch (e) {
    results.push([false, name]);
    const where = e && e.stack ? (e.stack.split('\n').find((l) => l.includes('wiki.test.js')) || '').trim() : '';
    console.log(`FAIL  ${name}\n      ${e && e.message ? e.message.replace(/\n/g, '\n      ') : e}\n      ${where}`);
  }
}

// atrapa requireUser: uzytkownik z naglowka x-test-user
function requireUser(req, res, next) {
  const id = req.get('x-test-user');
  if (!id) return res.status(401).json({ error: 'Wymagane logowanie', code: 'auth' });
  req.wikiUser = { id, username: id, displayName: `Osoba ${id}` };
  next();
}

async function startServer(dataDir, options) {
  const app = express();
  app.use(express.json({ limit: '50mb' })); // jak w server.js
  const { store } = registerWikiRoutes({ app, requireUser, dataDir, options });
  await store.ready();
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, { body, user = 'u1', raw, headers = {} } = {}) => {
    const h = { ...headers };
    if (user) h['x-test-user'] = user;
    let payload;
    if (raw !== undefined) { payload = raw; if (!h['content-type']) h['content-type'] = 'application/octet-stream'; }
    else if (body !== undefined) { payload = JSON.stringify(body); h['content-type'] = 'application/json'; }
    const r = await fetch(base + url, { method, headers: h, body: payload });
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, data, headers: r.headers };
  };
  return { call, close: () => new Promise((r) => server.close(r)), base, store };
}

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-test-'));
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 2)]);
const GIF = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(40, 3)]);
const WEBP = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.alloc(4), Buffer.from('WEBPVP8 ', 'latin1'), Buffer.alloc(30)]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

(async () => {
  const dirs = [];

  // ---------- funkcje czyste ----------
  await test('slugify: przyklady', () => {
    assert.strictEqual(slugify('Zażółć gęślą jaźń'), 'zazolc-gesla-jazn');
    assert.strictEqual(slugify('ZAŻÓŁĆ GĘŚLĄ JAŹŃ'), 'zazolc-gesla-jazn');
    assert.strictEqual(slugify('  Przepisy wigilijne!  '), 'przepisy-wigilijne');
    assert.strictEqual(slugify('Łódź -- Kraków / 2026'), 'lodz-krakow-2026');
    assert.strictEqual(slugify('Café Noël'), 'cafe-noel');
    assert.strictEqual(slugify('???'), '');
    assert.strictEqual(slugify(null), '');
    const long = slugify('a'.repeat(79) + ' bbbb');
    assert.ok(long.length <= 80 && !long.endsWith('-'));
    assert.strictEqual(slugify('x'.repeat(200)).length, 80);
  });

  await test('extractLinks: [[...]], aliasy, linki markdown, pomija kod', () => {
    const md = 'Zob. [[Przepisy wigilijne]] i [[Babcia Zosia|babcię]] oraz [[start]] i [[Karp#Smażenie]].\n'
      + '[tu](/wiki/strona/zazolc-gesla-jazn) [obce](https://x.pl)\n'
      + '```\n[[W kodzie]]\n```\n`[[Inline]]`';
    assert.deepStrictEqual(extractLinks(md).sort(), ['babcia-zosia', 'karp', 'przepisy-wigilijne', 'start', 'zazolc-gesla-jazn'].sort());
    assert.deepStrictEqual(extractLinks(42), []);
  });

  await test('foldText zachowuje dlugosc i usuwa polskie znaki', () => {
    const s = 'Żółw ŁĄKA ćma İx';
    assert.strictEqual(foldText(s).length, s.length);
    assert.strictEqual(foldText('Żółw ŁĄKA ćma'), 'zolw laka cma');
    assert.strictEqual(plainText('# Tytuł\n**gruby** [[A|b]] ![alt](x.png)'), 'Tytuł gruby b alt');
  });

  // ---------- serwer ----------
  const dir = tmpDir();
  dirs.push(dir);
  let srv = await startServer(dir);
  let { call } = srv;

  await test('seed: strona start po polsku', async () => {
    const r = await call('GET', '/api/wiki/pages/start');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.page.slug, 'start');
    assert.ok(/Witaj/.test(r.data.page.content));
    assert.ok(r.data.page.content.includes('[['));
    assert.ok(fs.existsSync(path.join(dir, 'wiki-pages.json')));
  });

  await test('brak sesji -> 401 na wszystkich trasach', async () => {
    for (const [m, u] of [['GET', '/api/wiki/pages'], ['GET', '/api/wiki/pages/start'], ['PUT', '/api/wiki/pages/x'], ['GET', '/api/wiki/search?q=a'], ['POST', '/api/wiki/media'], ['GET', '/api/wiki/titles']]) {
      const r = await call(m, u, { user: null, body: m === 'PUT' ? { title: 'X' } : undefined });
      assert.strictEqual(r.status, 401, `${m} ${u}`);
    }
  });

  await test('CRUD: tworzenie, odczyt, edycja, brak zmian', async () => {
    let r = await call('PUT', '/api/wiki/pages/przepisy-wigilijne', { body: { title: 'Przepisy wigilijne', content: 'Barszcz i **pierogi**.', categories: ['Kuchnia', 'Święta'], summary: 'pierwsza wersja', baseRev: null } });
    assert.strictEqual(r.status, 201);
    assert.strictEqual(r.data.page.rev, 1);
    assert.strictEqual(r.data.page.createdBy.name, 'Osoba u1');
    r = await call('GET', '/api/wiki/pages/przepisy-wigilijne');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.data.page.categories, ['Kuchnia', 'Święta']);
    r = await call('PUT', '/api/wiki/pages/przepisy-wigilijne', { user: 'u2', body: { title: 'Przepisy wigilijne', content: 'Barszcz, pierogi i karp.', categories: ['Kuchnia', 'Święta'], baseRev: 1 } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.page.rev, 2);
    assert.strictEqual(r.data.page.updatedBy.name, 'Osoba u2');
    r = await call('PUT', '/api/wiki/pages/przepisy-wigilijne', { body: { title: 'Przepisy wigilijne', content: 'Barszcz, pierogi i karp.', categories: ['Kuchnia', 'Święta'], baseRev: 2 } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.unchanged, true);
    assert.strictEqual(r.data.page.rev, 2);
    r = await call('GET', '/api/wiki/pages/nie-ma-mnie');
    assert.strictEqual(r.status, 404);
    assert.strictEqual(r.data.code, 'missing');
    assert.strictEqual(r.data.suggestedTitle, 'Nie ma mnie');
  });

  await test('walidacja wejscia', async () => {
    const bad = [
      [{ title: '', content: 'x' }, 400],
      [{ title: 5, content: 'x' }, 400],
      [{ title: 'a'.repeat(121), content: 'x' }, 400],
      [{ title: 'Ok', content: 123 }, 400],
      [{ title: 'Ok', content: 'x'.repeat(500001) }, 400],
      [{ title: 'Ok', categories: 'nie-lista' }, 400],
      [{ title: 'Ok', categories: Array.from({ length: 13 }, (_, i) => `k${i}`) }, 400],
      [{ title: 'Ok', categories: ['x'.repeat(41)] }, 400],
      [{ title: 'Ok', categories: [{}] }, 400],
      [{ title: 'Ok', summary: 's'.repeat(201) }, 400],
      [{ title: 'Ok', baseRev: '1' }, 400],
      [{ title: 'Ok', baseRev: -1 }, 400],
    ];
    for (const [body, code] of bad) {
      const r = await call('PUT', '/api/wiki/pages/walidacja', { body });
      assert.strictEqual(r.status, code, JSON.stringify(body).slice(0, 80));
    }
    let r = await call('PUT', '/api/wiki/pages/Zle_Slug', { body: { title: 'x' } });
    assert.strictEqual(r.status, 400);
    r = await call('PUT', '/api/wiki/pages/walidacja', { body: [1, 2] });
    assert.strictEqual(r.status, 400);
    r = await call('GET', '/api/wiki/pages?limit=abc');
    assert.strictEqual(r.status, 400);
    r = await call('GET', '/api/wiki/search?q=a&q=b');
    assert.strictEqual(r.status, 400);
    // max dlugosc tresci przechodzi
    r = await call('PUT', '/api/wiki/pages/duza', { body: { title: 'Duża', content: 'ż'.repeat(500000) } });
    assert.strictEqual(r.status, 201);
    // duplikaty kategorii scalane bez wzgledu na wielkosc liter i ogonki
    r = await call('PUT', '/api/wiki/pages/kategorie-test', { body: { title: 'Kat', categories: ['Święta', 'swieta', ' ', 'Inne'] } });
    assert.deepStrictEqual(r.data.page.categories, ['Święta', 'Inne']);
  });

  await test('konflikt edycji -> 409 z aktualna wersja', async () => {
    let r = await call('PUT', '/api/wiki/pages/przepisy-wigilijne', { body: { title: 'Przepisy wigilijne', content: 'stara baza', baseRev: 1 } });
    assert.strictEqual(r.status, 409);
    assert.strictEqual(r.data.code, 'conflict');
    assert.strictEqual(r.data.current.rev, 2);
    assert.strictEqual(r.data.current.content, 'Barszcz, pierogi i karp.');
    // tworzenie na istniejacej stronie (baseRev null) to tez konflikt
    r = await call('PUT', '/api/wiki/pages/przepisy-wigilijne', { body: { title: 'X', content: 'y', baseRev: null } });
    assert.strictEqual(r.status, 409);
    // edycja nieistniejacej strony z baseRev
    r = await call('PUT', '/api/wiki/pages/duch', { body: { title: 'Duch', content: 'y', baseRev: 3 } });
    assert.strictEqual(r.status, 409);
  });

  await test('backlinki z [[...]] i linkow markdown, takze przez przekierowanie', async () => {
    let r = await call('PUT', '/api/wiki/pages/babcia-zosia', { body: { title: 'Babcia Zosia', content: 'Jej [[Przepisy wigilijne|przepisy]] są najlepsze.' } });
    assert.strictEqual(r.status, 201);
    r = await call('PUT', '/api/wiki/pages/wigilia-2026', { body: { title: 'Wigilia 2026', content: 'Menu: [lista](/wiki/strona/przepisy-wigilijne)\n```\n[[Babcia Zosia]]\n```' } });
    assert.strictEqual(r.status, 201);
    r = await call('GET', '/api/wiki/pages/przepisy-wigilijne');
    assert.deepStrictEqual(r.data.backlinks.map((b) => b.slug).sort(), ['babcia-zosia', 'start', 'wigilia-2026']);
    r = await call('GET', '/api/wiki/pages/babcia-zosia');
    assert.deepStrictEqual(r.data.backlinks, []); // link w bloku kodu sie nie liczy
  });

  await test('zmiana nazwy zostawia przekierowanie; backlinki nadal dzialaja', async () => {
    let r = await call('POST', '/api/wiki/pages/przepisy-wigilijne/rename', { body: { newTitle: 'Potrawy wigilijne' } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.strictEqual(r.data.page.slug, 'potrawy-wigilijne');
    assert.strictEqual(r.data.page.rev, 3);
    r = await call('GET', '/api/wiki/pages/przepisy-wigilijne');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.page.slug, 'potrawy-wigilijne');
    assert.strictEqual(r.data.redirectedFrom, 'przepisy-wigilijne');
    assert.deepStrictEqual(r.data.backlinks.map((b) => b.slug).sort(), ['babcia-zosia', 'start', 'wigilia-2026']);
    // druga zmiana nazwy: stare przekierowanie wskazuje od razu na najnowszy adres
    r = await call('POST', '/api/wiki/pages/potrawy-wigilijne/rename', { body: { newTitle: 'Dania wigilijne', newSlug: 'dania' } });
    assert.strictEqual(r.status, 200);
    r = await call('GET', '/api/wiki/titles');
    const t = Object.fromEntries(r.data.titles.map((x) => [x.slug, x]));
    assert.strictEqual(t['przepisy-wigilijne'].redirectTo, 'dania');
    assert.strictEqual(t['potrawy-wigilijne'].redirectTo, 'dania');
    assert.ok(!t.dania.redirectTo);
    // historia idzie za strona
    r = await call('GET', '/api/wiki/pages/dania/history');
    assert.deepStrictEqual(r.data.revisions.map((x) => x.kind), ['rename', 'rename', 'edit', 'create']);
    // nie wolno nadpisac istniejacej strony
    r = await call('POST', '/api/wiki/pages/dania/rename', { body: { newTitle: 'Babcia Zosia' } });
    assert.strictEqual(r.status, 409);
    assert.strictEqual(r.data.code, 'exists');
    // powrot na stary adres (bedacy przekierowaniem) jest dozwolony
    r = await call('POST', '/api/wiki/pages/dania/rename', { body: { newTitle: 'Przepisy wigilijne' } });
    assert.strictEqual(r.status, 200);
    r = await call('GET', '/api/wiki/pages/dania');
    assert.strictEqual(r.data.page.slug, 'przepisy-wigilijne');
    // adresu strony glownej nie mozna zmienic, tytul tak
    r = await call('POST', '/api/wiki/pages/start/rename', { body: { newTitle: 'Inna' } });
    assert.strictEqual(r.status, 400);
    r = await call('POST', '/api/wiki/pages/start/rename', { body: { newTitle: 'Start wiki', newSlug: 'start' } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.page.title, 'Start wiki');
  });

  await test('usuwanie miekkie, kosz, przywracanie; start chroniony', async () => {
    let r = await call('DELETE', '/api/wiki/pages/babcia-zosia');
    assert.strictEqual(r.status, 200);
    r = await call('GET', '/api/wiki/pages/babcia-zosia');
    assert.strictEqual(r.status, 404);
    assert.strictEqual(r.data.deleted, true);
    r = await call('GET', '/api/wiki/deleted');
    assert.deepStrictEqual(r.data.pages.map((p) => p.slug), ['babcia-zosia']);
    r = await call('GET', '/api/wiki/pages?limit=500');
    assert.ok(!r.data.pages.some((p) => p.slug === 'babcia-zosia'));
    r = await call('GET', '/api/wiki/pages/przepisy-wigilijne');
    assert.deepStrictEqual(r.data.backlinks.map((b) => b.slug).sort(), ['start', 'wigilia-2026']);
    r = await call('DELETE', '/api/wiki/pages/babcia-zosia');
    assert.strictEqual(r.status, 409);
    r = await call('POST', '/api/wiki/pages/babcia-zosia/restore-deleted');
    assert.strictEqual(r.status, 200);
    assert.ok(!r.data.page.deleted);
    r = await call('GET', '/api/wiki/pages/babcia-zosia/history');
    assert.deepStrictEqual(r.data.revisions.map((x) => x.kind), ['undelete', 'delete', 'create']);
    r = await call('DELETE', '/api/wiki/pages/start');
    assert.strictEqual(r.status, 400);
    r = await call('DELETE', '/api/wiki/pages/nie-istnieje');
    assert.strictEqual(r.status, 404);
    // ponowne utworzenie strony z kosza zachowuje historie
    await call('DELETE', '/api/wiki/pages/kategorie-test');
    r = await call('PUT', '/api/wiki/pages/kategorie-test', { body: { title: 'Kat 2', content: 'nowa', baseRev: null } });
    assert.strictEqual(r.status, 201);
    assert.strictEqual(r.data.page.rev, 3);
  });

  await test('historia, pelna rewizja i przywracanie wersji', async () => {
    let r = await call('GET', '/api/wiki/pages/przepisy-wigilijne/history');
    assert.strictEqual(r.status, 200);
    const revs = r.data.revisions;
    assert.strictEqual(revs[0].rev, 5);
    assert.strictEqual(revs[revs.length - 1].rev, 1);
    assert.strictEqual(revs[revs.length - 1].size, 'Barszcz i **pierogi**.'.length);
    r = await call('GET', '/api/wiki/pages/przepisy-wigilijne/history/1');
    assert.strictEqual(r.data.revision.content, 'Barszcz i **pierogi**.');
    assert.strictEqual(r.data.revision.summary, 'pierwsza wersja');
    r = await call('GET', '/api/wiki/pages/przepisy-wigilijne/history/99');
    assert.strictEqual(r.status, 404);
    r = await call('GET', '/api/wiki/pages/przepisy-wigilijne/history/abc');
    assert.strictEqual(r.status, 400);
    r = await call('POST', '/api/wiki/pages/przepisy-wigilijne/restore', { body: { rev: 1 } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.page.rev, 6);
    assert.strictEqual(r.data.page.content, 'Barszcz i **pierogi**.');
    assert.strictEqual(r.data.page.title, 'Przepisy wigilijne');
    r = await call('GET', '/api/wiki/pages/przepisy-wigilijne/history');
    assert.strictEqual(r.data.revisions[0].kind, 'restore');
    assert.strictEqual(r.data.revisions[0].summary, 'Przywrócono wersję 1');
    r = await call('POST', '/api/wiki/pages/przepisy-wigilijne/restore', { body: { rev: 'x' } });
    assert.strictEqual(r.status, 400);
  });

  await test('wyszukiwanie: bez ogonkow, tytul wazniejszy, snippet z pozycjami', async () => {
    await call('PUT', '/api/wiki/pages/pierogi-ruskie', { body: { title: 'Pierogi ruskie', content: 'Ciasto, ziemniaki, twaróg i cebula. Lepimy razem przy stole.' } });
    await call('PUT', '/api/wiki/pages/swieta-u-cioci', { body: { title: 'Święta u cioci', content: 'Najpierw opłatek, potem zupa. ' + 'bla '.repeat(40) + 'Na deser były pierogi z makiem i mnóstwo pierogów z kapustą.' } });
    let r = await call('GET', '/api/wiki/search?q=PIEROGI');
    assert.strictEqual(r.status, 200);
    const slugs = r.data.results.map((x) => x.slug);
    assert.strictEqual(slugs[0], 'pierogi-ruskie');
    assert.ok(slugs.includes('swieta-u-cioci'));
    const ciocia = r.data.results.find((x) => x.slug === 'swieta-u-cioci');
    assert.ok(ciocia.snippet.startsWith('…'));
    assert.ok(ciocia.matches.length >= 1);
    for (const [s, l] of ciocia.matches) assert.strictEqual(foldText(ciocia.snippet.substr(s, l)), 'pierogi');
    assert.ok(r.data.results[0].score > ciocia.score);
    // bez polskich znakow znajduje tekst z polskimi znakami i odwrotnie
    r = await call('GET', '/api/wiki/search?q=swieta%20cioci');
    assert.strictEqual(r.data.results[0].slug, 'swieta-u-cioci');
    r = await call('GET', '/api/wiki/search?q=' + encodeURIComponent('twarog opłatek'));
    assert.strictEqual(r.data.results.length, 0); // AND: zaden dokument nie ma obu
    r = await call('GET', '/api/wiki/search?q=' + encodeURIComponent('opłatek'));
    assert.strictEqual(r.data.results[0].slug, 'swieta-u-cioci');
    const m = r.data.results[0].matches[0];
    assert.strictEqual(r.data.results[0].snippet.substr(m[0], m[1]), 'opłatek');
    r = await call('GET', '/api/wiki/search?q=');
    assert.deepStrictEqual(r.data.results, []);
    // usuniete strony nie sa wyszukiwane
    await call('DELETE', '/api/wiki/pages/pierogi-ruskie');
    r = await call('GET', '/api/wiki/search?q=pierogi');
    assert.ok(!r.data.results.some((x) => x.slug === 'pierogi-ruskie'));
    await call('POST', '/api/wiki/pages/pierogi-ruskie/restore-deleted');
  });

  await test('lista stron, filtry, kategorie, ostatnie zmiany, losowa', async () => {
    let r = await call('GET', '/api/wiki/pages?category=' + encodeURIComponent('swieta'));
    assert.deepStrictEqual(r.data.pages.map((p) => p.slug), ['przepisy-wigilijne']);
    r = await call('GET', '/api/wiki/pages?sort=title&limit=2&offset=1');
    assert.strictEqual(r.data.pages.length, 2);
    assert.ok(r.data.total >= 7);
    assert.ok(typeof r.data.pages[0].excerpt === 'string');
    r = await call('GET', '/api/wiki/pages?q=' + encodeURIComponent('swieta u'));
    assert.deepStrictEqual(r.data.pages.map((p) => p.slug), ['swieta-u-cioci']);
    r = await call('GET', '/api/wiki/pages?sort=updated');
    assert.strictEqual(r.data.pages[0].slug, 'pierogi-ruskie');
    r = await call('GET', '/api/wiki/categories');
    assert.ok(r.data.categories.some((c) => c.name === 'Pomoc' && c.count === 1));
    r = await call('GET', '/api/wiki/recent?limit=3');
    assert.strictEqual(r.data.changes.length, 3);
    assert.strictEqual(r.data.changes[0].slug, 'pierogi-ruskie');
    assert.strictEqual(r.data.changes[0].kind, 'undelete');
    r = await call('GET', '/api/wiki/recent?limit=500');
    const renamed = r.data.changes.filter((c) => c.title === 'Potrawy wigilijne');
    assert.ok(renamed.length && renamed.every((c) => c.slug === 'przepisy-wigilijne')); // aktualny adres strony
    r = await call('GET', '/api/wiki/random');
    const t = await call('GET', '/api/wiki/titles');
    assert.ok(t.data.titles.some((x) => x.slug === r.data.slug && !x.redirectTo));
  });

  await test('media: upload, odczyt, typy, traversal, autoryzacja', async () => {
    const urls = {};
    for (const [name, buf, ext] of [['png', PNG, 'png'], ['jpg', JPG, 'jpg'], ['gif', GIF, 'gif'], ['webp', WEBP, 'webp']]) {
      const r = await call('POST', '/api/wiki/media', { raw: buf, headers: { 'content-type': 'image/' + name } });
      assert.strictEqual(r.status, 201, name);
      assert.ok(new RegExp(`^/api/wiki/media/[0-9a-f-]{36}\\.${ext}$`).test(r.data.url), r.data.url);
      urls[name] = r.data.url;
    }
    let r = await call('GET', urls.png);
    assert.strictEqual(r.status, 200);
    assert.ok(Buffer.compare(r.data, PNG) === 0);
    assert.strictEqual(r.headers.get('content-type'), 'image/png');
    assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
    assert.strictEqual(r.headers.get('cache-control'), 'private, max-age=86400');
    r = await call('GET', urls.webp);
    assert.strictEqual(r.headers.get('content-type'), 'image/webp');
    // bez logowania
    r = await call('GET', urls.png, { user: null });
    assert.strictEqual(r.status, 401);
    // SVG i inne smieci odrzucone, nawet z naglowkiem image/png
    r = await call('POST', '/api/wiki/media', { raw: SVG, headers: { 'content-type': 'image/svg+xml' } });
    assert.strictEqual(r.status, 415);
    r = await call('POST', '/api/wiki/media', { raw: Buffer.from('<html><script>x</script></html>'), headers: { 'content-type': 'image/png' } });
    assert.strictEqual(r.status, 415);
    r = await call('POST', '/api/wiki/media', { raw: Buffer.alloc(0) });
    assert.strictEqual(r.status, 400);
    r = await call('POST', '/api/wiki/media', { body: { a: 1 } });
    assert.strictEqual(r.status, 400);
    // za duzy plik
    r = await call('POST', '/api/wiki/media', { raw: Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]), headers: { 'content-type': 'image/png' } });
    assert.strictEqual(r.status, 413);
    // proby wyjscia poza katalog
    fs.writeFileSync(path.join(dir, 'sekret.json'), '{"tajne":1}');
    for (const u of ['/api/wiki/media/..%2Fsekret.json', '/api/wiki/media/..%2F..%2Fwiki-pages.json', '/api/wiki/media/%2e%2e%5csekret.json',
      '/api/wiki/media/../wiki-pages.json', '/api/wiki/media/sekret.json', '/api/wiki/media/00000000-0000-0000-0000-000000000000.png',
      '/api/wiki/media/00000000-0000-0000-0000-000000000000.svg', '/api/wiki/media/' + urls.png.split('/').pop().toUpperCase()]) {
      r = await call('GET', u);
      assert.ok(r.status === 404, `${u} -> ${r.status}`);
      assert.ok(!Buffer.isBuffer(r.data) || !r.data.toString().includes('tajne'));
    }
  });

  await test('limit wgrywania: 30 / 10 min na uzytkownika', async () => {
    let last;
    for (let i = 0; i < 31; i++) last = await call('POST', '/api/wiki/media', { user: 'uploader', raw: GIF, headers: { 'content-type': 'image/gif' } });
    assert.strictEqual(last.status, 429);
    assert.ok(last.data.retryAfter > 0);
    assert.ok(Number(last.headers.get('retry-after')) > 0);
    const other = await call('POST', '/api/wiki/media', { user: 'inny', raw: GIF, headers: { 'content-type': 'image/gif' } });
    assert.strictEqual(other.status, 201);
  });

  await test('limit zapisow: 120 / 10 min na uzytkownika', async () => {
    const statuses = [];
    for (let i = 0; i < 121; i++) {
      const r = await call('PUT', `/api/wiki/pages/limit-${i}`, { user: 'spammer', body: { title: `Limit ${i}`, content: 'x' } });
      statuses.push(r.status);
    }
    assert.strictEqual(statuses.filter((s) => s === 201).length, 120);
    assert.strictEqual(statuses[120], 429);
    const r = await call('PUT', '/api/wiki/pages/limit-inny', { user: 'ktos', body: { title: 'Inny', content: 'x' } });
    assert.strictEqual(r.status, 201);
    const g = await call('GET', '/api/wiki/pages/limit-1', { user: 'spammer' });
    assert.strictEqual(g.status, 200); // odczyty bez limitu
  });

  await test('rownolegle zapisy nie gubia danych', async () => {
    const N = 40;
    const creates = await Promise.all(Array.from({ length: N }, (_, i) => call('PUT', `/api/wiki/pages/rownolegla-${i}`, { user: `p${i % 5}`, body: { title: `Równoległa ${i}`, content: `treść ${i}` } })));
    assert.ok(creates.every((r) => r.status === 201));
    // 10 rownoleglych edycji tej samej strony z tym samym baseRev: dokladnie jedna wygrywa
    const edits = await Promise.all(Array.from({ length: 10 }, (_, i) => call('PUT', '/api/wiki/pages/rownolegla-0', { user: `e${i}`, body: { title: 'Równoległa 0', content: `wersja ${i}`, baseRev: 1 } })));
    assert.strictEqual(edits.filter((r) => r.status === 200).length, 1);
    assert.strictEqual(edits.filter((r) => r.status === 409).length, 9);
    // 20 edycji sekwencyjnie-rownoleglych roznych stron + zmiana nazwy w tym samym czasie
    await Promise.all([
      ...Array.from({ length: 20 }, (_, i) => call('PUT', `/api/wiki/pages/rownolegla-${i + 1}`, { user: 'x', body: { title: `Równoległa ${i + 1}`, content: `edytowana ${i + 1}`, baseRev: 1 } })),
      call('POST', '/api/wiki/pages/rownolegla-30/rename', { user: 'y', body: { newTitle: 'Przeniesiona 30' } }),
    ]);
    // nowy proces (nowy magazyn) czyta wszystko z dysku
    await srv.close();
    srv = await startServer(dir);
    call = srv.call;
    for (let i = 0; i < N; i++) {
      const r = await call('GET', `/api/wiki/pages/rownolegla-${i}`);
      assert.strictEqual(r.status, 200, `rownolegla-${i}`);
      if (i >= 1 && i <= 20) assert.strictEqual(r.data.page.content, `edytowana ${i}`);
      if (i === 30) assert.strictEqual(r.data.page.slug, 'przeniesiona-30');
    }
    const h = await call('GET', '/api/wiki/pages/rownolegla-0/history');
    assert.strictEqual(h.data.revisions.length, 2);
    const leftovers = fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'));
    assert.deepStrictEqual(leftovers, []);
  });

  await srv.close();

  await test('limit rewizji: najstarsze odpadaja, najnowsza zostaje', async () => {
    const d = tmpDir();
    dirs.push(d);
    const s = await startServer(d, { revisionCap: 5 });
    let rev = 0;
    for (let i = 0; i < 9; i++) {
      const r = await s.call('PUT', '/api/wiki/pages/capped', { body: { title: 'Capped', content: `v${i}`, baseRev: rev } });
      assert.ok(r.status === 201 || r.status === 200);
      rev = r.data.page.rev;
    }
    const h = await s.call('GET', '/api/wiki/pages/capped/history');
    assert.deepStrictEqual(h.data.revisions.map((x) => x.rev), [9, 8, 7, 6, 5]);
    const last = await s.call('GET', '/api/wiki/pages/capped/history/9');
    assert.strictEqual(last.data.revision.content, 'v8');
    await s.close();
  });

  await test('uszkodzony plik danych nie jest nadpisywany', async () => {
    const d = tmpDir();
    dirs.push(d);
    fs.writeFileSync(path.join(d, 'wiki-pages.json'), '{ to nie jest json');
    const app = express();
    app.use(express.json());
    const origErr = console.error;
    console.error = () => {};
    try {
      const { store } = registerWikiRoutes({ app, requireUser, dataDir: d });
      await assert.rejects(store.ready());
      await assert.rejects(store.savePage('x', { title: 'X' }, { id: '1' }));
    } finally {
      console.error = origErr;
    }
    assert.strictEqual(fs.readFileSync(path.join(d, 'wiki-pages.json'), 'utf8'), '{ to nie jest json');
  });

  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  const failed = results.filter((r) => !r[0]).length;
  console.log(`\n${results.length - failed}/${results.length} PASS${failed ? `, ${failed} FAIL` : ''}`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
