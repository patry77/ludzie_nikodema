'use strict';
// Magazyn wiki na zaszyfrowanej bazie SQLite (data/wiki.db, wspolna z kontami - zob. db.js).
// Tabele: pages (strony i przekierowania), revisions (historia po id strony - przezywa zmiane nazwy, limit na strone),
// recent (ostatnie zmiany), links (linki wewnetrzne zywych stron -> backlinki), media (obrazy jako BLOB),
// pages_fts (FTS5 na tekscie zlozonym foldText: bez wielkosci liter i polskich znakow).
// Zapisy: synchroniczne transakcje (BEGIN IMMEDIATE) - w obrebie procesu nic sie nie przeplata, miedzy procesami blokuje SQLite.
// Przy pierwszym otwarciu: jednorazowy import starych plikow JSON (wiki-pages.json, wiki-revisions/, wiki-media/),
// po udanym imporcie pliki dostaja nazwe *.migrated-<czas> (nic nie jest kasowane).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { slugify, isValidSlug, extractLinks, foldText, tokenize, plainText, infoboxText, infoboxLinks } = require('./markdownLinks');
const { openWikiDb, ensureSchema } = require('./db');

const LIMITS = {
  title: 120,
  content: 500000,
  categories: 12,
  category: 40,
  summary: 200,
  infoboxTitle: 120,
  infoboxCaption: 200,
  infoboxFields: 40,
  infoboxLabel: 60,
  infoboxValue: 1000,
};
const INFOBOX_IMAGE_RE = /^\/api\/wiki\/media\/[a-f0-9-]{36}\.(jpg|png|webp|gif)$/;
const REVISION_CAP = 500;
const RECENT_CAP = 1000;
const SEARCH_CANDIDATES = 300;
const MEDIA_NAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif|mp4|webm|pdf|docx|xlsx|pptx|odt|ods|txt|zip)$/;
const MEDIA_MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', webm: 'video/webm',
  pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet' };

class WikiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.body = { error: message, code, ...extra };
  }
}

// ---------- walidacja wejscia ----------
const CTRL_RE = /[\u0000-\u001f\u007f]/g;

function cleanTitle(v) {
  if (typeof v !== 'string') throw new WikiError(400, 'invalid', 'Tytuł musi być tekstem');
  const t = v.replace(CTRL_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!t) throw new WikiError(400, 'invalid', 'Tytuł nie może być pusty');
  if (t.length > LIMITS.title) throw new WikiError(400, 'invalid', `Tytuł może mieć najwyżej ${LIMITS.title} znaków`);
  return t;
}

function cleanContent(v) {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new WikiError(400, 'invalid', 'Treść musi być tekstem');
  const c = v.replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
  if (c.length > LIMITS.content) throw new WikiError(400, 'invalid', `Treść może mieć najwyżej ${LIMITS.content} znaków`);
  return c;
}

function cleanCategories(v) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new WikiError(400, 'invalid', 'Kategorie muszą być listą');
  if (v.length > LIMITS.categories * 4) throw new WikiError(400, 'invalid', `Najwyżej ${LIMITS.categories} kategorii`);
  const out = [];
  const seen = new Set();
  for (const raw of v) {
    if (typeof raw !== 'string') throw new WikiError(400, 'invalid', 'Kategoria musi być tekstem');
    const c = raw.replace(CTRL_RE, ' ').replace(/\s+/g, ' ').trim();
    if (!c) continue;
    if (c.length > LIMITS.category) throw new WikiError(400, 'invalid', `Kategoria może mieć najwyżej ${LIMITS.category} znaków`);
    const key = foldText(c);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  if (out.length > LIMITS.categories) throw new WikiError(400, 'invalid', `Najwyżej ${LIMITS.categories} kategorii`);
  return out;
}

function cleanSummary(v) {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new WikiError(400, 'invalid', 'Opis zmiany musi być tekstem');
  const s = v.replace(CTRL_RE, ' ').replace(/\s+/g, ' ').trim();
  if (s.length > LIMITS.summary) throw new WikiError(400, 'invalid', `Opis zmiany może mieć najwyżej ${LIMITS.summary} znaków`);
  return s;
}

const oneLine = (s) => s.replace(CTRL_RE, ' ').replace(/\s+/g, ' ').trim();
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Karta wiki: undefined = bez zmian, null = brak karty, obiekt = nowa karta (znormalizowana).
// Wynik zawsze w postaci { title, image, imageCaption, fields: [{ label, value }] }; karta bez zadnej tresci -> null.
function cleanInfobox(v) {
  if (v === undefined) return undefined;
  if (v === null) return null;
  const bad = (msg) => new WikiError(400, 'invalid', msg);
  if (!isPlainObject(v)) throw bad('Karta wiki musi być obiektem');
  const str = (x, name) => {
    if (x === undefined || x === null) return '';
    if (typeof x !== 'string') throw bad(`${name} karty wiki musi być tekstem`);
    return x;
  };
  const title = oneLine(str(v.title, 'Tytuł'));
  if (title.length > LIMITS.infoboxTitle) throw bad(`Tytuł karty wiki może mieć najwyżej ${LIMITS.infoboxTitle} znaków`);
  const image = str(v.image, 'Obraz').trim();
  if (image && !INFOBOX_IMAGE_RE.test(image)) throw bad('Obraz karty wiki musi być obrazem wgranym do wiki');
  const imageCaption = oneLine(str(v.imageCaption, 'Podpis obrazu'));
  if (imageCaption.length > LIMITS.infoboxCaption) throw bad(`Podpis obrazu może mieć najwyżej ${LIMITS.infoboxCaption} znaków`);
  let rawFields = v.fields;
  if (rawFields === undefined || rawFields === null) rawFields = [];
  if (!Array.isArray(rawFields)) throw bad('Pola karty wiki muszą być listą');
  if (rawFields.length > LIMITS.infoboxFields * 4) throw bad(`Karta wiki może mieć najwyżej ${LIMITS.infoboxFields} pól`);
  const fields = [];
  for (const f of rawFields) {
    if (!isPlainObject(f)) throw bad('Nieprawidłowe pole karty wiki');
    const label = oneLine(str(f.label, 'Nazwa pola'));
    const value = str(f.value, 'Wartość pola')
      .replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();
    if (!label) continue;
    if (label.length > LIMITS.infoboxLabel) throw bad(`Nazwa pola karty wiki może mieć najwyżej ${LIMITS.infoboxLabel} znaków`);
    if (value.length > LIMITS.infoboxValue) throw bad(`Wartość pola karty wiki może mieć najwyżej ${LIMITS.infoboxValue} znaków`);
    fields.push({ label, value });
  }
  if (fields.length > LIMITS.infoboxFields) throw bad(`Karta wiki może mieć najwyżej ${LIMITS.infoboxFields} pól`);
  if (!title && !image && !imageCaption && !fields.length) return null;
  return { title, image, imageCaption, fields };
}

const infoboxJson = (ib) => (ib ? JSON.stringify(ib) : null);
const sameInfobox = (a, b) => infoboxJson(a) === infoboxJson(b);

function cleanBaseRev(v) {
  if (v === undefined || v === null) return null;
  if (!Number.isSafeInteger(v) || v < 0) throw new WikiError(400, 'invalid', 'Nieprawidłowy numer wersji (baseRev)');
  return v;
}

function requireSlug(slug) {
  if (!isValidSlug(slug)) throw new WikiError(400, 'bad-slug', 'Nieprawidłowy adres strony');
  return slug;
}

function userRef(user) {
  const name = String((user && (user.displayName || user.username)) || 'nieznany').replace(CTRL_RE, ' ').slice(0, 60);
  return { id: String((user && user.id) || ''), name };
}

function suggestedTitle(slug) {
  const t = String(slug || '').replace(/-+/g, ' ').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : '';
}

const sameCats = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []);

function publicPage(p) {
  if (!p) return null;
  const out = {
    id: p.id, slug: p.slug, title: p.title, content: p.content || '', categories: p.categories || [], infobox: p.infobox || null, rev: p.rev,
    createdAt: p.createdAt, createdBy: p.createdBy, updatedAt: p.updatedAt, updatedBy: p.updatedBy,
  };
  if (p.deleted) out.deleted = true;
  if (p.redirectTo) out.redirectTo = p.redirectTo;
  return out;
}

// Lista stron: czy jest karta wiki i jej obraz (miniatura)
function listInfobox(json) {
  const ib = parseJson(json, null);
  return { hasInfobox: !!ib, image: (ib && typeof ib.image === 'string' && ib.image) || '' };
}

const isLive = (p) => p && !p.deleted && !p.redirectTo;

function excerptOf(content) {
  const t = plainText(content);
  return t.length > 200 ? `${t.slice(0, 200).replace(/\s+\S*$/, '')}…` : t;
}

function parseJson(s, def) {
  if (s === null || s === undefined) return def;
  try {
    return JSON.parse(s);
  } catch (e) {
    return def;
  }
}

const SEED_CONTENT = `# Witaj w naszej wiki!

To wspólne miejsce na wszystko, co warto zapamiętać: przepisy, wspomnienia, zasady gier, plany na święta i wakacje.
Każda zalogowana osoba może tu **dodawać** i *poprawiać* strony — śmiało!

## Jak zacząć
- Kliknij **„Edytuj”**, żeby zmienić tę stronę.
- Wybierz **„Nowa strona”**, żeby dodać coś od zera.
- Link do innej strony wpiszesz tak: \`[[Przepisy wigilijne]]\` → [[Przepisy wigilijne]].
- Link z własnym tekstem: \`[[Przepisy wigilijne|nasze przepisy]]\` → [[Przepisy wigilijne|nasze przepisy]].
- Czerwony link oznacza, że takiej strony jeszcze nie ma — kliknij go, żeby ją utworzyć.

## Formatowanie (markdown)
| Wpisujesz | Wychodzi |
|---|---|
| \`**pogrubienie**\` | **pogrubienie** |
| \`*kursywa*\` | *kursywa* |
| \`## Nagłówek\` | nagłówek sekcji |
| \`- punkt\` | lista |
| \`- [ ] zadanie\` | lista zadań |

> Cytat zaczynasz od znaku \`>\`.

- [x] Założyć wiki
- [ ] Spisać rodzinne przepisy
- [ ] Dodać zdjęcia z ostatniej Wigilii

Zdjęcie dodasz przyciskiem obrazka w edytorze albo po prostu wklejając je ze schowka.

Historia każdej strony jest zapisywana, więc żadna zmiana nie przepadnie — zawsze można wrócić do starszej wersji.
`;

// Schemat modulu 'wiki-store' (kolejne kroki = migracje; nie zmieniaj istniejacych krokow, dopisuj nowe)
const SCHEMA = [
  `
  CREATE TABLE pages (
    rid INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    categories TEXT NOT NULL DEFAULT '[]',
    rev INTEGER NOT NULL,
    created_at TEXT,
    created_by TEXT,
    updated_at TEXT,
    updated_by TEXT,
    deleted INTEGER NOT NULL DEFAULT 0,
    redirect_to TEXT,
    excerpt TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX pages_redirect_idx ON pages(redirect_to);
  CREATE TABLE revisions (
    page_id TEXT NOT NULL,
    rev INTEGER NOT NULL,
    slug TEXT,
    title TEXT,
    content TEXT NOT NULL DEFAULT '',
    categories TEXT NOT NULL DEFAULT '[]',
    by_json TEXT,
    at TEXT,
    summary TEXT NOT NULL DEFAULT '',
    kind TEXT,
    size INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (page_id, rev)
  );
  CREATE TABLE recent (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    page_id TEXT,
    slug TEXT,
    title TEXT,
    rev INTEGER,
    kind TEXT,
    by_json TEXT,
    at TEXT,
    summary TEXT
  );
  CREATE TABLE links (
    from_id TEXT NOT NULL,
    to_slug TEXT NOT NULL,
    PRIMARY KEY (from_id, to_slug)
  );
  CREATE INDEX links_to_idx ON links(to_slug);
  CREATE TABLE media (
    file TEXT PRIMARY KEY,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at TEXT,
    created_by TEXT,
    data BLOB NOT NULL
  );
  CREATE VIRTUAL TABLE pages_fts USING fts5(title, body, cats, tokenize = 'unicode61 remove_diacritics 2');
  `,
  // 2: karta wiki (infobox) jako JSON; NULL = brak karty. Tekst karty trafia do kolumny body indeksu FTS.
  `
  ALTER TABLE pages ADD COLUMN infobox TEXT;
  ALTER TABLE revisions ADD COLUMN infobox TEXT;
  `,
];

function createStore({ dataDir, revisionCap = REVISION_CAP, recentCap = RECENT_CAP } = {}) {
  if (!dataDir) throw new Error('createStore: brak dataDir');
  let st = null; // { db, S }

  // ---------- przygotowanie bazy ----------
  function prepareAll(db) {
    const P = (sql) => db.prepare(sql);
    return {
      count: P('SELECT count(*) AS n FROM pages'),
      bySlug: P('SELECT * FROM pages WHERE slug = ?'),
      byId: P('SELECT * FROM pages WHERE id = ?'),
      insertPage: P(`INSERT INTO pages (id, slug, title, content, categories, rev, created_at, created_by, updated_at, updated_by, deleted, redirect_to, excerpt, infobox)
        VALUES (@id, @slug, @title, @content, @categories, @rev, @created_at, @created_by, @updated_at, @updated_by, @deleted, @redirect_to, @excerpt, @infobox)`),
      updatePage: P(`UPDATE pages SET slug = @slug, title = @title, content = @content, categories = @categories, rev = @rev,
        created_at = @created_at, created_by = @created_by, updated_at = @updated_at, updated_by = @updated_by,
        deleted = @deleted, redirect_to = @redirect_to, excerpt = @excerpt, infobox = @infobox WHERE id = @id`),
      deletePage: P('DELETE FROM pages WHERE id = ?'),
      retarget: P('UPDATE pages SET redirect_to = ? WHERE redirect_to = ? AND slug <> ?'),
      ftsDel: P('DELETE FROM pages_fts WHERE rowid = ?'),
      ftsIns: P('INSERT INTO pages_fts (rowid, title, body, cats) VALUES (?, ?, ?, ?)'),
      linksDel: P('DELETE FROM links WHERE from_id = ?'),
      linkIns: P('INSERT OR IGNORE INTO links (from_id, to_slug) VALUES (?, ?)'),
      revIns: P(`INSERT OR REPLACE INTO revisions (page_id, rev, slug, title, content, categories, by_json, at, summary, kind, size, infobox)
        VALUES (@page_id, @rev, @slug, @title, @content, @categories, @by_json, @at, @summary, @kind, @size, @infobox)`),
      revDropNewer: P('DELETE FROM revisions WHERE page_id = ? AND rev >= ?'),
      revCap: P(`DELETE FROM revisions WHERE page_id = @id AND rev <= (
        SELECT rev FROM revisions WHERE page_id = @id ORDER BY rev DESC LIMIT 1 OFFSET @cap)`),
      revList: P('SELECT rev, title, by_json, at, summary, kind, size, infobox IS NOT NULL AS has_infobox FROM revisions WHERE page_id = ? ORDER BY rev DESC'),
      revGet: P('SELECT * FROM revisions WHERE page_id = ? AND rev = ?'),
      recentIns: P(`INSERT INTO recent (page_id, slug, title, rev, kind, by_json, at, summary)
        VALUES (@page_id, @slug, @title, @rev, @kind, @by_json, @at, @summary)`),
      recentCap: P('DELETE FROM recent WHERE seq <= (SELECT seq FROM recent ORDER BY seq DESC LIMIT 1 OFFSET ?)'),
      recentList: P(`SELECT r.*, p.slug AS cur_slug FROM recent r
        LEFT JOIN pages p ON p.id = r.page_id AND p.redirect_to IS NULL ORDER BY r.seq DESC LIMIT ?`),
      backlinks: P(`SELECT DISTINCT p.slug, p.title FROM links l JOIN pages p ON p.id = l.from_id
        WHERE p.deleted = 0 AND p.redirect_to IS NULL AND p.slug <> @slug
          AND (l.to_slug = @slug OR l.to_slug IN (SELECT slug FROM pages WHERE redirect_to = @slug))`),
      liveList: P(`SELECT slug, title, categories, updated_at, updated_by, excerpt, infobox FROM pages
        WHERE deleted = 0 AND redirect_to IS NULL ORDER BY rid`),
      liveCats: P('SELECT categories FROM pages WHERE deleted = 0 AND redirect_to IS NULL ORDER BY rid'),
      titles: P('SELECT slug, title, redirect_to FROM pages WHERE deleted = 0'),
      deletedList: P('SELECT slug, title, categories, updated_at, updated_by, rev FROM pages WHERE deleted = 1 AND redirect_to IS NULL ORDER BY rid'),
      random: P('SELECT slug FROM pages WHERE deleted = 0 AND redirect_to IS NULL ORDER BY random() LIMIT 1'),
      search: P(`SELECT p.slug, p.title, p.content, p.categories, p.infobox, bm25(pages_fts, 10.0, 1.0, 3.0) AS bm
        FROM pages_fts JOIN pages p ON p.rid = pages_fts.rowid
        WHERE pages_fts MATCH ? AND p.deleted = 0 AND p.redirect_to IS NULL
        ORDER BY bm LIMIT ?`),
      mediaIns: P('INSERT INTO media (file, mime, size, created_at, created_by, data) VALUES (?, ?, ?, ?, ?, ?)'),
      mediaInsIgnore: P('INSERT OR IGNORE INTO media (file, mime, size, created_at, created_by, data) VALUES (?, ?, ?, ?, ?, ?)'),
      mediaGet: P('SELECT mime, size, data FROM media WHERE file = ?'),
    };
  }

  function init() {
    if (st && st.db.open) return st;
    st = null;
    const db = openWikiDb(dataDir);
    ensureSchema(db, 'wiki-store', SCHEMA);
    const S = prepareAll(db);
    const ctx = { db, S };
    if (S.count.get().n === 0) {
      importLegacy(ctx);
      if (S.count.get().n === 0) seed(ctx);
    }
    st = ctx;
    return st;
  }

  // ---------- konwersje wierszy ----------
  function rowToPage(r) {
    if (!r) return undefined;
    const p = {
      id: r.id, slug: r.slug, title: r.title, content: r.content || '', categories: parseJson(r.categories, []), infobox: parseJson(r.infobox, null), rev: r.rev,
      createdAt: r.created_at, createdBy: parseJson(r.created_by, null), updatedAt: r.updated_at, updatedBy: parseJson(r.updated_by, null),
    };
    if (r.deleted) p.deleted = true;
    if (r.redirect_to) p.redirectTo = r.redirect_to;
    return p;
  }

  function pageParams(p) {
    return {
      id: p.id, slug: p.slug, title: p.title, content: p.content || '', categories: JSON.stringify(p.categories || []), rev: p.rev,
      created_at: p.createdAt || null, created_by: p.createdBy ? JSON.stringify(p.createdBy) : null,
      updated_at: p.updatedAt || null, updated_by: p.updatedBy ? JSON.stringify(p.updatedBy) : null,
      deleted: p.deleted ? 1 : 0, redirect_to: p.redirectTo || null, excerpt: isLive(p) ? excerptOf(p.content) : '',
      infobox: infoboxJson(p.infobox),
    };
  }

  // Indeks wyszukiwania i linki - tylko dla zywych stron
  function syncDerived(S, id) {
    const r = S.byId.get(id);
    if (!r) return;
    S.ftsDel.run(r.rid);
    S.linksDel.run(r.id);
    if (r.deleted || r.redirect_to) return;
    const cats = parseJson(r.categories, []);
    const ib = parseJson(r.infobox, null);
    const body = [plainText(r.content), infoboxText(ib)].filter(Boolean).join(' ');
    S.ftsIns.run(r.rid, foldText(r.title), foldText(body), cats.map(foldText).join(' | '));
    for (const s of new Set([...extractLinks(r.content), ...infoboxLinks(ib)])) S.linkIns.run(r.id, s);
  }

  function insertPage(S, p) {
    S.insertPage.run(pageParams(p));
    syncDerived(S, p.id);
  }

  function updatePage(S, p) {
    S.updatePage.run(pageParams(p));
    syncDerived(S, p.id);
  }

  function removePage(S, id) {
    const r = S.byId.get(id);
    if (!r) return;
    S.ftsDel.run(r.rid);
    S.linksDel.run(id);
    S.deletePage.run(id);
  }

  function revParams(r) {
    const content = typeof r.content === 'string' ? r.content : '';
    return {
      page_id: r.pageId, rev: r.rev, slug: r.slug || null, title: r.title || '', content,
      categories: JSON.stringify(Array.isArray(r.categories) ? r.categories : []), by_json: r.by ? JSON.stringify(r.by) : null,
      at: r.at || null, summary: typeof r.summary === 'string' ? r.summary : '', kind: r.kind || 'edit', size: content.length,
      infobox: infoboxJson(r.infobox),
    };
  }

  function rowToRev(r) {
    return {
      pageId: r.page_id, rev: r.rev, slug: r.slug, title: r.title, content: r.content || '',
      categories: parseJson(r.categories, []), infobox: parseJson(r.infobox, null), by: parseJson(r.by_json, null), at: r.at,
      summary: r.summary || '', kind: r.kind,
    };
  }

  function makeRev(page, kind, summary, by, at) {
    return {
      pageId: page.id, rev: page.rev, slug: page.slug, title: page.title, content: page.content || '',
      categories: page.categories || [], infobox: page.infobox || null, by, at, summary: summary || '', kind,
    };
  }

  // Nowa rewizja + wpis w ostatnich zmianach + przyciecie historii (najnowsza zawsze zostaje)
  function addRevision(S, page, rev) {
    S.revDropNewer.run(page.id, rev.rev);
    S.revIns.run(revParams(rev));
    S.revCap.run({ id: page.id, cap: Math.max(1, revisionCap) });
    S.recentIns.run({
      page_id: page.id, slug: page.slug, title: page.title, rev: rev.rev, kind: rev.kind,
      by_json: JSON.stringify(rev.by), at: rev.at, summary: rev.summary,
    });
    S.recentCap.run(Math.max(1, recentCap));
  }

  function seed({ db, S }) {
    const now = new Date().toISOString();
    const by = { id: 'system', name: 'Wiki' };
    const page = {
      id: crypto.randomUUID(), slug: 'start', title: 'Strona główna', content: SEED_CONTENT,
      categories: ['Pomoc'], rev: 1, createdAt: now, createdBy: by, updatedAt: now, updatedBy: by,
    };
    db.transaction(() => {
      if (S.count.get().n !== 0) return;
      insertPage(S, page);
      addRevision(S, page, makeRev(page, 'create', 'Utworzenie wiki', by, now));
    }).immediate();
  }

  // ---------- jednorazowy import starego formatu (pliki JSON) ----------
  function importLegacy({ db, S }) {
    const pagesFile = path.join(dataDir, 'wiki-pages.json');
    const revDir = path.join(dataDir, 'wiki-revisions');
    const mediaDir = path.join(dataDir, 'wiki-media');
    const present = [pagesFile, revDir, mediaDir].filter((p) => fs.existsSync(p));
    if (!present.length) return;

    // 1) odczyt i walidacja wszystkiego PRZED zapisem; uszkodzony plik = blad, nic nie jest zmieniane
    let legacyPages = {};
    let legacyRecent = [];
    if (fs.existsSync(pagesFile)) {
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(pagesFile, 'utf8'));
      } catch (e) {
        throw new Error(`Import wiki: uszkodzony plik ${pagesFile} (${e.message}) - napraw go ręcznie`);
      }
      legacyPages = (parsed && typeof parsed.pages === 'object' && parsed.pages) || {};
      legacyRecent = Array.isArray(parsed && parsed.recent) ? parsed.recent : [];
    }
    const legacyRevs = [];
    if (fs.existsSync(revDir)) {
      for (const f of fs.readdirSync(revDir)) {
        if (!f.endsWith('.json')) continue; // np. pozostalosci .tmp
        const file = path.join(revDir, f);
        let parsed;
        try {
          parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch (e) {
          throw new Error(`Import wiki: uszkodzony plik ${file} (${e.message}) - napraw go ręcznie`);
        }
        const pageId = (parsed && typeof parsed.pageId === 'string' && parsed.pageId) || f.slice(0, -5);
        const revs = (Array.isArray(parsed && parsed.revisions) ? parsed.revisions : [])
          .filter((r) => r && typeof r === 'object' && Number.isSafeInteger(r.rev) && r.rev > 0);
        legacyRevs.push({ pageId, revs });
      }
    }
    const legacyMedia = [];
    if (fs.existsSync(mediaDir)) {
      for (const f of fs.readdirSync(mediaDir)) {
        const m = MEDIA_NAME_RE.exec(f);
        if (!m) continue; // obce pliki zostaja w przemianowanym katalogu
        const file = path.join(mediaDir, f);
        const stat = fs.statSync(file);
        if (!stat.isFile()) continue;
        legacyMedia.push({ file: f, mime: MEDIA_MIME[m[1]], data: fs.readFileSync(file), at: stat.mtime.toISOString() });
      }
    }

    // 2) jedna transakcja na wszystko
    let counts;
    db.transaction(() => {
      if (S.count.get().n !== 0) return;
      const ids = new Set();
      const slugs = new Set();
      let np = 0;
      for (const [slug, p] of Object.entries(legacyPages)) {
        if (!isValidSlug(slug) || !p || typeof p !== 'object' || slugs.has(slug)) continue;
        let id = typeof p.id === 'string' && p.id ? p.id : crypto.randomUUID();
        if (ids.has(id)) id = crypto.randomUUID();
        ids.add(id);
        slugs.add(slug);
        insertPage(S, {
          id, slug, title: typeof p.title === 'string' && p.title ? p.title : suggestedTitle(slug),
          content: typeof p.content === 'string' ? p.content : '',
          categories: Array.isArray(p.categories) ? p.categories.filter((c) => typeof c === 'string') : [],
          rev: Number.isSafeInteger(p.rev) && p.rev > 0 ? p.rev : 1,
          createdAt: p.createdAt, createdBy: p.createdBy, updatedAt: p.updatedAt, updatedBy: p.updatedBy,
          deleted: !!p.deleted, redirectTo: typeof p.redirectTo === 'string' && p.redirectTo ? p.redirectTo : undefined,
        });
        np++;
      }
      let nr = 0;
      for (const { pageId, revs } of legacyRevs) {
        const sorted = revs.slice().sort((a, b) => a.rev - b.rev).slice(-Math.max(1, revisionCap));
        for (const r of sorted) {
          S.revIns.run(revParams({ ...r, pageId, infobox: null }));
          nr++;
        }
      }
      // ostatnie zmiany: w pliku najnowsze na poczatku, w tabeli najnowsze maja najwyzszy seq
      const rec = legacyRecent.filter((e) => e && typeof e === 'object').slice(0, Math.max(1, recentCap)).reverse();
      for (const e of rec) {
        S.recentIns.run({
          page_id: e.pageId || null, slug: e.slug || null, title: e.title || '', rev: Number.isSafeInteger(e.rev) ? e.rev : null,
          kind: e.kind || null, by_json: e.by ? JSON.stringify(e.by) : null, at: e.at || null, summary: e.summary || '',
        });
      }
      for (const m of legacyMedia) S.mediaInsIgnore.run(m.file, m.mime, m.data.length, m.at, null, m.data);
      counts = { pages: np, revisions: nr, recent: rec.length, media: legacyMedia.length };
    }).immediate();
    if (!counts) return;

    // 3) dopiero po udanym zapisie: zmiana nazw starych plikow (nie kasujemy)
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    for (const p of present) {
      try {
        fs.renameSync(p, `${p}.migrated-${stamp}`);
      } catch (e) {
        console.error(`Wiki: import udany, ale nie udało się zmienić nazwy ${p}: ${e.message}`);
      }
    }
    console.log(`Wiki: zaimportowano stare dane do bazy (stron: ${counts.pages}, rewizji: ${counts.revisions}, ostatnich zmian: ${counts.recent}, obrazów: ${counts.media})`);
  }

  // ---------- pomocnicze odczyty ----------
  function getBySlug(S, slug) {
    return rowToPage(S.bySlug.get(slug));
  }

  // Podaza za przekierowaniami (max 5 skokow); zwraca tez strony usuniete
  function resolve(S, slug) {
    let p = getBySlug(S, slug);
    let redirectedFrom;
    for (let i = 0; p && p.redirectTo && i < 5; i++) {
      redirectedFrom = redirectedFrom || slug;
      p = getBySlug(S, p.redirectTo);
    }
    if (p && p.redirectTo) p = undefined;
    return { page: p, redirectedFrom };
  }

  function livePage(S, slug) {
    const p = getBySlug(S, slug);
    if (!p || p.redirectTo) throw new WikiError(404, 'missing', 'Nie ma takiej strony', { slug, suggestedTitle: suggestedTitle(slug) });
    if (p.deleted) throw new WikiError(409, 'deleted', 'Strona jest w koszu', { slug });
    return p;
  }

  function backlinksOf(S, slug) {
    return S.backlinks.all({ slug }).map((r) => ({ slug: r.slug, title: r.title }))
      .sort((a, b) => a.title.localeCompare(b.title, 'pl'));
  }

  // Zapis w transakcji BEGIN IMMEDIATE; blad (np. WikiError) wycofuje wszystko
  function write(fn) {
    const { db, S } = init();
    return db.transaction(() => fn(S)).immediate();
  }

  // ---------- odczyty ----------
  async function getPage(slug) {
    const { S } = init();
    const { page, redirectedFrom } = resolve(S, slug);
    if (!page || page.deleted) {
      throw new WikiError(404, 'missing', 'Nie ma takiej strony', {
        slug, suggestedTitle: suggestedTitle(slug), ...(page && page.deleted ? { deleted: true } : {}),
      });
    }
    return { page: publicPage(page), backlinks: backlinksOf(S, page.slug), ...(redirectedFrom ? { redirectedFrom } : {}) };
  }

  async function backlinks(slug) {
    return backlinksOf(init().S, slug);
  }

  async function listPages({ q = '', category = '', sort = 'title', limit = 50, offset = 0 } = {}) {
    const { S } = init();
    const fq = foldText(q.trim());
    const fc = foldText(category.trim());
    let list = S.liveList.all().map((r) => ({ ...r, cats: parseJson(r.categories, []) }));
    if (fc) list = list.filter((p) => p.cats.some((c) => foldText(c) === fc));
    if (fq) list = list.filter((p) => foldText(p.title).includes(fq) || p.cats.some((c) => foldText(c).includes(fq)));
    if (sort === 'updated') list.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
    else list.sort((a, b) => a.title.localeCompare(b.title, 'pl'));
    const total = list.length;
    const pageItems = list.slice(offset, offset + limit).map((p) => ({
      slug: p.slug, title: p.title, categories: p.cats, updatedAt: p.updated_at, updatedBy: parseJson(p.updated_by, null), excerpt: p.excerpt,
      ...listInfobox(p.infobox),
    }));
    return { pages: pageItems, total };
  }

  async function titles() {
    const { S } = init();
    return S.titles.all()
      .map((r) => (r.redirect_to ? { slug: r.slug, title: r.title, redirectTo: r.redirect_to } : { slug: r.slug, title: r.title }))
      .sort((a, b) => a.title.localeCompare(b.title, 'pl'));
  }

  async function listDeleted() {
    const { S } = init();
    return S.deletedList.all()
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
      .map((r) => ({
        slug: r.slug, title: r.title, categories: parseJson(r.categories, []), deletedAt: r.updated_at, deletedBy: parseJson(r.updated_by, null), rev: r.rev,
      }));
  }

  async function categories() {
    const { S } = init();
    const m = new Map();
    for (const r of S.liveCats.all()) {
      for (const c of parseJson(r.categories, [])) {
        const k = foldText(c);
        const e = m.get(k);
        if (e) e.count++;
        else m.set(k, { name: c, count: 1 });
      }
    }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name, 'pl'));
  }

  async function random() {
    const r = init().S.random.get();
    return r ? r.slug : null;
  }

  async function recentChanges(limit = 50) {
    const { S } = init();
    return S.recentList.all(limit).map((e) => ({
      slug: e.cur_slug || e.slug, title: e.title, rev: e.rev, kind: e.kind, by: parseJson(e.by_json, null), at: e.at, summary: e.summary || '',
    }));
  }

  const isWordStart = (hay, i) => i === 0 || !/[\p{L}\p{N}]/u.test(hay[i - 1]);

  function hasWordStart(hay, needle) {
    for (let i = hay.indexOf(needle), n = 0; i !== -1 && n < 50; i = hay.indexOf(needle, i + 1), n++) {
      if (isWordStart(hay, i)) return true;
    }
    return false;
  }

  function makeSnippet(plain, fPlain, tokens, size = 200) {
    let first = -1;
    for (const t of tokens) {
      const i = fPlain.indexOf(t);
      if (i >= 0 && (first < 0 || i < first)) first = i;
    }
    let start = first > 60 ? first - 60 : 0;
    if (start > 0) {
      const sp = plain.indexOf(' ', start);
      if (sp !== -1 && sp < first) start = sp + 1;
    }
    let end = Math.min(plain.length, start + size);
    if (end < plain.length) {
      const sp = plain.lastIndexOf(' ', end);
      if (sp > start + size / 2 && sp > first) end = sp;
    }
    const prefix = start > 0 ? '…' : '';
    const suffix = end < plain.length ? '…' : '';
    const fSlice = fPlain.slice(start, end);
    const raw = [];
    for (const t of tokens) {
      for (let i = fSlice.indexOf(t), n = 0; i !== -1 && n < 50; i = fSlice.indexOf(t, i + t.length), n++) raw.push([i + prefix.length, t.length]);
    }
    raw.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    const matches = [];
    let last = -1;
    for (const m of raw) {
      if (m[0] >= last) { matches.push(m); last = m[0] + m[1]; }
    }
    return { snippet: prefix + plain.slice(start, end) + suffix, matches };
  }

  // FTS5: kazde slowo jako prefiks ("slowo"*), wszystkie slowa wymagane (AND); maks. 8 slow (tokenize).
  // Wynik = bm25 (tytul x10, kategorie x3, tresc x1) przeskalowany do 0..10 + premie za trafienia w tytule.
  async function search(q, limit = 20) {
    const { S } = init();
    const tokens = tokenize(q);
    if (!tokens.length) return [];
    const match = tokens.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' AND ');
    let rows;
    try {
      rows = S.search.all(match, SEARCH_CANDIDATES);
    } catch (e) {
      return []; // np. slowo, ktore tokenizer FTS w calosci pomija
    }
    if (!rows.length) return [];
    const joined = tokens.join(' ');
    const best = Math.min(...rows.map((r) => r.bm)) || -1;
    const results = rows.map((r) => {
      const fTitle = foldText(r.title);
      let bonus = 0;
      for (const t of tokens) if (hasWordStart(fTitle, t)) bonus += 30;
      const titleTokens = tokenize(r.title, 100).join(' ');
      if (titleTokens === joined) bonus += 50;
      else if (titleTokens.startsWith(joined)) bonus += 20;
      const rel = best < 0 ? Math.max(0, r.bm / best) : 0;
      let plain = plainText(r.content);
      const fContent = foldText(plain);
      if (!tokens.some((t) => fContent.includes(t))) {
        const ibText = infoboxText(parseJson(r.infobox, null));
        if (ibText && tokens.some((t) => foldText(ibText).includes(t))) plain = ibText;
      }
      const { snippet, matches } = makeSnippet(plain, foldText(plain), tokens);
      return {
        slug: r.slug, title: r.title, snippet, matches, score: Math.round((bonus + 10 * rel) * 100) / 100,
        categories: parseJson(r.categories, []),
      };
    });
    results.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'pl'));
    return results.slice(0, limit);
  }

  async function history(slug) {
    const { S } = init();
    const { page } = resolve(S, slug);
    if (!page) throw new WikiError(404, 'missing', 'Nie ma takiej strony', { slug, suggestedTitle: suggestedTitle(slug) });
    return {
      slug: page.slug, title: page.title, ...(page.deleted ? { deleted: true } : {}),
      revisions: S.revList.all(page.id).map((r) => ({
        rev: r.rev, title: r.title, by: parseJson(r.by_json, null), at: r.at, summary: r.summary || '', kind: r.kind, size: r.size, hasInfobox: !!r.has_infobox,
      })),
    };
  }

  async function revision(slug, revNo) {
    const { S } = init();
    const { page } = resolve(S, slug);
    if (!page) throw new WikiError(404, 'missing', 'Nie ma takiej strony', { slug, suggestedTitle: suggestedTitle(slug) });
    const r = S.revGet.get(page.id, revNo);
    if (!r) throw new WikiError(404, 'no-revision', 'Nie ma takiej wersji strony');
    return { ...rowToRev(r), slug: page.slug };
  }

  // ---------- zapisy (transakcje) ----------
  async function savePage(slug, input, user) {
    requireSlug(slug);
    const title = cleanTitle(input.title);
    const content = cleanContent(input.content);
    const cats = cleanCategories(input.categories);
    const summary = cleanSummary(input.summary);
    const baseRev = cleanBaseRev(input.baseRev);
    const infobox = cleanInfobox(input.infobox); // undefined = bez zmian
    return write((S) => {
      const by = userRef(user);
      const now = new Date().toISOString();
      const cur = getBySlug(S, slug);
      const creating = !baseRev; // null lub 0
      if (!cur || cur.redirectTo) {
        if (!creating) {
          throw new WikiError(409, 'conflict', 'Strona została w międzyczasie usunięta lub przeniesiona', { current: null });
        }
        // tworzenie na adresie przekierowania zastepuje przekierowanie
        if (cur) removePage(S, cur.id);
        const page = {
          id: crypto.randomUUID(), slug, title, content, categories: cats, infobox: infobox || null, rev: 1,
          createdAt: now, createdBy: by, updatedAt: now, updatedBy: by,
        };
        insertPage(S, page);
        addRevision(S, page, makeRev(page, 'create', summary, by, now));
        return { status: 'created', page: publicPage(page) };
      }
      if (cur.deleted) {
        // ponowne utworzenie strony z kosza - historia zostaje
        if (!creating && baseRev !== cur.rev) throw new WikiError(409, 'conflict', 'Strona została zmieniona przez kogoś innego', { current: publicPage(cur) });
        const ib = infobox !== undefined ? infobox : (creating ? null : cur.infobox || null);
        const page = { ...cur, title, content, categories: cats, infobox: ib, rev: cur.rev + 1, updatedAt: now, updatedBy: by };
        delete page.deleted;
        updatePage(S, page);
        addRevision(S, page, makeRev(page, 'create', summary, by, now));
        return { status: 'created', page: publicPage(page) };
      }
      if (baseRev !== cur.rev) {
        throw new WikiError(409, 'conflict', 'Ktoś zmienił tę stronę w międzyczasie', { current: publicPage(cur) });
      }
      const ib = infobox !== undefined ? infobox : cur.infobox || null;
      if (cur.title === title && cur.content === content && sameCats(cur.categories, cats) && sameInfobox(cur.infobox, ib)) {
        return { status: 'unchanged', page: publicPage(cur) };
      }
      const page = { ...cur, title, content, categories: cats, infobox: ib, rev: cur.rev + 1, updatedAt: now, updatedBy: by };
      updatePage(S, page);
      addRevision(S, page, makeRev(page, 'edit', summary, by, now));
      return { status: 'updated', page: publicPage(page) };
    });
  }

  async function renamePage(slug, input, user) {
    requireSlug(slug);
    const newTitle = cleanTitle(input.newTitle);
    let target;
    if (input.newSlug === undefined || input.newSlug === null || input.newSlug === '') target = slugify(newTitle);
    else if (typeof input.newSlug !== 'string') throw new WikiError(400, 'bad-slug', 'Nieprawidłowy nowy adres strony');
    else target = slugify(input.newSlug);
    if (!isValidSlug(target)) throw new WikiError(400, 'bad-slug', 'Z tego tytułu nie da się utworzyć adresu strony');
    const summary = cleanSummary(input.summary);
    return write((S) => {
      const by = userRef(user);
      const now = new Date().toISOString();
      const cur = livePage(S, slug);
      if (target === slug) {
        if (cur.title === newTitle) return { status: 'unchanged', page: publicPage(cur) };
        const page = { ...cur, title: newTitle, rev: cur.rev + 1, updatedAt: now, updatedBy: by };
        updatePage(S, page);
        addRevision(S, page, makeRev(page, 'rename', summary || `Zmiana tytułu: „${cur.title}” → „${newTitle}”`, by, now));
        return { status: 'renamed', page: publicPage(page) };
      }
      if (slug === 'start') throw new WikiError(400, 'protected', 'Nie można zmienić adresu strony głównej (można zmienić jej tytuł)');
      const existing = getBySlug(S, target);
      if (existing && !existing.redirectTo) {
        throw new WikiError(409, 'exists', 'Strona o tym adresie już istnieje', { slug: target });
      }
      if (existing) removePage(S, existing.id); // przekierowanie na docelowym adresie znika
      const page = { ...cur, slug: target, title: newTitle, rev: cur.rev + 1, updatedAt: now, updatedBy: by };
      updatePage(S, page);
      insertPage(S, {
        id: crypto.randomUUID(), slug, title: cur.title, content: '', categories: [], infobox: null, rev: 1,
        createdAt: now, createdBy: by, updatedAt: now, updatedBy: by, redirectTo: target,
      });
      // przekierowania na stary adres wskazuja od razu na nowy (bez lancuchow)
      S.retarget.run(target, slug, slug);
      addRevision(S, page, makeRev(page, 'rename', summary || `Przeniesiono z „${cur.title}” (${slug})`, by, now));
      return { status: 'renamed', page: publicPage(page), redirectFrom: slug };
    });
  }

  async function deletePage(slug, input, user) {
    requireSlug(slug);
    const summary = cleanSummary(input && input.summary);
    return write((S) => {
      const by = userRef(user);
      const now = new Date().toISOString();
      const cur = getBySlug(S, slug);
      if (!cur) throw new WikiError(404, 'missing', 'Nie ma takiej strony', { slug, suggestedTitle: suggestedTitle(slug) });
      if (cur.redirectTo) {
        // samo przekierowanie usuwamy calkiem (nie ma tresci)
        removePage(S, cur.id);
        return { status: 'redirect-removed' };
      }
      if (slug === 'start') throw new WikiError(400, 'protected', 'Strony głównej nie można usunąć');
      if (cur.deleted) throw new WikiError(409, 'deleted', 'Strona jest już w koszu');
      const page = { ...cur, deleted: true, rev: cur.rev + 1, updatedAt: now, updatedBy: by };
      updatePage(S, page);
      addRevision(S, page, makeRev(page, 'delete', summary, by, now));
      return { status: 'deleted', page: publicPage(page) };
    });
  }

  async function restoreDeleted(slug, input, user) {
    requireSlug(slug);
    const summary = cleanSummary(input && input.summary);
    return write((S) => {
      const by = userRef(user);
      const now = new Date().toISOString();
      const cur = getBySlug(S, slug);
      if (!cur || cur.redirectTo) throw new WikiError(404, 'missing', 'Nie ma takiej strony w koszu', { slug });
      if (!cur.deleted) throw new WikiError(409, 'not-deleted', 'Strona nie jest w koszu');
      const page = { ...cur, rev: cur.rev + 1, updatedAt: now, updatedBy: by };
      delete page.deleted;
      updatePage(S, page);
      addRevision(S, page, makeRev(page, 'undelete', summary, by, now));
      return { status: 'restored', page: publicPage(page) };
    });
  }

  async function restoreRevision(slug, input, user) {
    requireSlug(slug);
    const revNo = input && input.rev;
    if (!Number.isSafeInteger(revNo) || revNo < 1) throw new WikiError(400, 'invalid', 'Nieprawidłowy numer wersji');
    const summary = cleanSummary(input.summary);
    return write((S) => {
      const by = userRef(user);
      const now = new Date().toISOString();
      const cur = livePage(S, slug);
      const row = S.revGet.get(cur.id, revNo);
      if (!row) throw new WikiError(404, 'no-revision', 'Nie ma takiej wersji strony');
      const old = rowToRev(row);
      if (cur.title === old.title && cur.content === old.content && sameCats(cur.categories, old.categories) && sameInfobox(cur.infobox, old.infobox)) {
        return { status: 'unchanged', page: publicPage(cur) };
      }
      const page = {
        ...cur, title: old.title, content: old.content, categories: old.categories || [], infobox: old.infobox || null, rev: cur.rev + 1, updatedAt: now, updatedBy: by,
      };
      updatePage(S, page);
      addRevision(S, page, makeRev(page, 'restore', summary || `Przywrócono wersję ${revNo}`, by, now));
      return { status: 'restored', page: publicPage(page) };
    });
  }

  // ---------- media (BLOB) ----------
  async function addMedia(ext, data, user) {
    const mime = MEDIA_MIME[ext];
    if (!mime || !Buffer.isBuffer(data)) throw new Error('addMedia: nieprawidłowe dane');
    const name = `${crypto.randomUUID()}.${ext}`;
    write((S) => S.mediaIns.run(name, mime, data.length, new Date().toISOString(), user && user.id ? String(user.id) : null, data));
    return name;
  }

  // null gdy brak; nazwa musi byc juz zwalidowana (MEDIA_NAME_RE)
  async function getMedia(file) {
    if (!MEDIA_NAME_RE.test(file)) return null;
    const r = init().S.mediaGet.get(file);
    return r ? { mime: r.mime, size: r.size, data: r.data } : null;
  }

  return {
    ready: async () => { init(); },
    getPage, backlinks, listPages, titles, listDeleted, categories, random, recentChanges, search,
    history, revision, savePage, renamePage, deletePage, restoreDeleted, restoreRevision, addMedia, getMedia,
  };
}

module.exports = { createStore, WikiError, LIMITS, MEDIA_NAME_RE, MEDIA_MIME, SCHEMA };
