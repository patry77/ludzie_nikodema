'use strict';
// Magazyn wiki.
// data/wiki-pages.json            { version: 1, pages: { [slug]: Page }, recent: RecentEntry[] }
// data/wiki-revisions/<pageId>.json  { pageId, revisions: Revision[] }   (rewizje po id strony - przezywaja zmiane nazwy)
// Zapisy: mutex procesu (na katalog danych) + zapis atomowy (plik tymczasowy, fsync, rename).

const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { slugify, isValidSlug, extractLinks, foldText, tokenize, plainText } = require('./markdownLinks');

const LIMITS = {
  title: 120,
  content: 500000,
  categories: 12,
  category: 40,
  summary: 200,
};
const REVISION_CAP = 500;
const RECENT_CAP = 1000;
const REV_CACHE_PAGES = 50;
const ID_RE = /^[a-z0-9-]{1,64}$/;

class WikiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.body = { error: message, code, ...extra };
  }
}

// Mutex procesu: jedna kolejka na katalog danych (nawet gdyby powstaly dwa magazyny na tym samym katalogu)
const LOCKS = new Map();
function withLock(key, fn) {
  const prev = LOCKS.get(key) || Promise.resolve();
  const run = prev.then(() => fn());
  const tail = run.then(() => {}, () => {});
  LOCKS.set(key, tail);
  tail.then(() => { if (LOCKS.get(key) === tail) LOCKS.delete(key); });
  return run;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function atomicWrite(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const fh = await fs.open(tmp, 'w');
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  for (let i = 0; ; i++) {
    try {
      await fs.rename(tmp, file);
      return;
    } catch (e) {
      // Windows potrafi chwilowo blokowac plik docelowy
      if (i < 6 && ['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { await sleep(25 * (i + 1)); continue; }
      await fs.unlink(tmp).catch(() => {});
      throw e;
    }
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
    id: p.id, slug: p.slug, title: p.title, content: p.content || '', categories: p.categories || [], rev: p.rev,
    createdAt: p.createdAt, createdBy: p.createdBy, updatedAt: p.updatedAt, updatedBy: p.updatedBy,
  };
  if (p.deleted) out.deleted = true;
  if (p.redirectTo) out.redirectTo = p.redirectTo;
  return out;
}

const isLive = (p) => p && !p.deleted && !p.redirectTo;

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

function createStore({ dataDir, revisionCap = REVISION_CAP, recentCap = RECENT_CAP } = {}) {
  if (!dataDir) throw new Error('createStore: brak dataDir');
  const PAGES_FILE = path.join(dataDir, 'wiki-pages.json');
  const REV_DIR = path.join(dataDir, 'wiki-revisions');
  const lockKey = path.resolve(dataDir).toLowerCase();

  let pages = new Map(); // slug -> page
  let recent = [];
  const links = new Map(); // slug -> string[] (tylko zywe strony)
  const docCache = new Map(); // slug -> dane do wyszukiwania
  const revCache = new Map(); // pageId -> Revision[]
  let ready = null;

  const lock = (fn) => withLock(lockKey, fn);

  function reindex(slugs) {
    for (const s of slugs) {
      docCache.delete(s);
      const p = pages.get(s);
      if (isLive(p)) links.set(s, extractLinks(p.content));
      else links.delete(s);
    }
  }

  async function persistPages(nextPages, nextRecent) {
    const obj = { version: 1, pages: Object.fromEntries(nextPages), recent: nextRecent };
    await atomicWrite(PAGES_FILE, JSON.stringify(obj));
  }

  const revFile = (pageId) => {
    if (!ID_RE.test(pageId)) throw new Error('Nieprawidłowe id strony');
    return path.join(REV_DIR, `${pageId}.json`);
  };

  async function getRevs(pageId) {
    if (revCache.has(pageId)) {
      const r = revCache.get(pageId);
      revCache.delete(pageId);
      revCache.set(pageId, r);
      return r;
    }
    let revs = [];
    try {
      const parsed = JSON.parse(await fs.readFile(revFile(pageId), 'utf8'));
      if (Array.isArray(parsed.revisions)) revs = parsed.revisions;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    revCache.set(pageId, revs);
    while (revCache.size > REV_CACHE_PAGES) revCache.delete(revCache.keys().next().value);
    return revs;
  }

  async function load() {
    let raw = null;
    try {
      raw = await fs.readFile(PAGES_FILE, 'utf8');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    if (raw === null) {
      // pierwsze uruchomienie: strona startowa
      const now = new Date().toISOString();
      const by = { id: 'system', name: 'Wiki' };
      const page = {
        id: crypto.randomUUID(), slug: 'start', title: 'Strona główna', content: SEED_CONTENT,
        categories: ['Pomoc'], rev: 1, createdAt: now, createdBy: by, updatedAt: now, updatedBy: by,
      };
      const rev = makeRev(page, 'create', 'Utworzenie wiki', by, now);
      await atomicWrite(revFile(page.id), JSON.stringify({ pageId: page.id, revisions: [rev] }));
      const next = new Map([['start', page]]);
      const nextRecent = [recentEntry(page, rev)];
      await persistPages(next, nextRecent);
      pages = next;
      recent = nextRecent;
    } else {
      // uszkodzony plik NIE jest nadpisywany - blad i reczna naprawa
      const parsed = JSON.parse(raw);
      const map = new Map();
      for (const [slug, p] of Object.entries((parsed && parsed.pages) || {})) {
        if (isValidSlug(slug) && p && typeof p === 'object') map.set(slug, p);
      }
      pages = map;
      recent = Array.isArray(parsed.recent) ? parsed.recent : [];
    }
    links.clear();
    docCache.clear();
    reindex([...pages.keys()]);
  }

  function ensureReady() {
    if (!ready) {
      ready = lock(load).catch((e) => { ready = null; throw e; });
    }
    return ready;
  }

  function makeRev(page, kind, summary, by, at) {
    return {
      pageId: page.id, rev: page.rev, slug: page.slug, title: page.title, content: page.content || '',
      categories: page.categories || [], by, at, summary: summary || '', kind,
    };
  }

  function recentEntry(page, rev) {
    return { pageId: page.id, slug: page.slug, title: page.title, rev: rev.rev, kind: rev.kind, by: rev.by, at: rev.at, summary: rev.summary };
  }

  // Zatwierdzenie zmiany: najpierw rewizja, potem plik stron; pamiec aktualizowana dopiero po udanym zapisie
  async function commit(nextPages, changedSlugs, page, rev) {
    let nextRecent = recent;
    if (rev) {
      const old = await getRevs(page.id);
      const revs = old.filter((r) => r.rev < rev.rev).concat(rev);
      if (revs.length > revisionCap) revs.splice(0, revs.length - revisionCap);
      await atomicWrite(revFile(page.id), JSON.stringify({ pageId: page.id, revisions: revs }));
      revCache.set(page.id, revs);
      nextRecent = [recentEntry(page, rev), ...recent].slice(0, recentCap);
    }
    await persistPages(nextPages, nextRecent);
    pages = nextPages;
    recent = nextRecent;
    reindex(changedSlugs);
  }

  // Podaza za przekierowaniami (max 5 skokow); zwraca tez strony usuniete
  function resolve(slug) {
    let p = pages.get(slug);
    let redirectedFrom;
    for (let i = 0; p && p.redirectTo && i < 5; i++) {
      redirectedFrom = redirectedFrom || slug;
      p = pages.get(p.redirectTo);
    }
    if (p && p.redirectTo) p = undefined;
    return { page: p, redirectedFrom };
  }

  function livePage(slug) {
    const p = pages.get(slug);
    if (!p || p.redirectTo) throw new WikiError(404, 'missing', 'Nie ma takiej strony', { slug, suggestedTitle: suggestedTitle(slug) });
    if (p.deleted) throw new WikiError(409, 'deleted', 'Strona jest w koszu', { slug });
    return p;
  }

  // ---------- odczyty ----------
  async function getPage(slug) {
    await ensureReady();
    const { page, redirectedFrom } = resolve(slug);
    if (!page || page.deleted) {
      throw new WikiError(404, 'missing', 'Nie ma takiej strony', {
        slug, suggestedTitle: suggestedTitle(slug), ...(page && page.deleted ? { deleted: true } : {}),
      });
    }
    return { page: publicPage(page), backlinks: backlinksOf(page.slug), ...(redirectedFrom ? { redirectedFrom } : {}) };
  }

  function backlinksOf(slug) {
    const aliases = new Set([slug]);
    for (const [s, p] of pages) if (p.redirectTo === slug) aliases.add(s);
    const out = [];
    for (const [s, ls] of links) {
      if (s === slug) continue;
      if (ls.some((l) => aliases.has(l))) out.push({ slug: s, title: pages.get(s).title });
    }
    return out.sort((a, b) => a.title.localeCompare(b.title, 'pl'));
  }

  async function backlinks(slug) {
    await ensureReady();
    return backlinksOf(slug);
  }

  function docFor(p) {
    let d = docCache.get(p.slug);
    if (d && d.rev === p.rev && d.id === p.id) return d;
    const plain = plainText(p.content);
    d = {
      id: p.id, rev: p.rev, plain, fPlain: foldText(plain), fTitle: foldText(p.title),
      titleTokens: tokenize(p.title, 100).join(' '), fCats: (p.categories || []).map(foldText),
    };
    docCache.set(p.slug, d);
    return d;
  }

  function excerpt(p) {
    const t = docFor(p).plain;
    return t.length > 200 ? `${t.slice(0, 200).replace(/\s+\S*$/, '')}…` : t;
  }

  async function listPages({ q = '', category = '', sort = 'title', limit = 50, offset = 0 } = {}) {
    await ensureReady();
    const fq = foldText(q.trim());
    const fc = foldText(category.trim());
    let list = [...pages.values()].filter(isLive);
    if (fc) list = list.filter((p) => (p.categories || []).some((c) => foldText(c) === fc));
    if (fq) list = list.filter((p) => docFor(p).fTitle.includes(fq) || docFor(p).fCats.some((c) => c.includes(fq)));
    if (sort === 'updated') list.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    else list.sort((a, b) => a.title.localeCompare(b.title, 'pl'));
    const total = list.length;
    const pageItems = list.slice(offset, offset + limit).map((p) => ({
      slug: p.slug, title: p.title, categories: p.categories || [], updatedAt: p.updatedAt, updatedBy: p.updatedBy, excerpt: excerpt(p),
    }));
    return { pages: pageItems, total };
  }

  async function titles() {
    await ensureReady();
    const out = [];
    for (const p of pages.values()) {
      if (p.deleted) continue;
      if (p.redirectTo) out.push({ slug: p.slug, title: p.title, redirectTo: p.redirectTo });
      else out.push({ slug: p.slug, title: p.title });
    }
    return out.sort((a, b) => a.title.localeCompare(b.title, 'pl'));
  }

  async function listDeleted() {
    await ensureReady();
    return [...pages.values()].filter((p) => p.deleted && !p.redirectTo)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      .map((p) => ({ slug: p.slug, title: p.title, categories: p.categories || [], deletedAt: p.updatedAt, deletedBy: p.updatedBy, rev: p.rev }));
  }

  async function categories() {
    await ensureReady();
    const m = new Map();
    for (const p of pages.values()) {
      if (!isLive(p)) continue;
      for (const c of p.categories || []) {
        const k = foldText(c);
        const e = m.get(k);
        if (e) e.count++;
        else m.set(k, { name: c, count: 1 });
      }
    }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name, 'pl'));
  }

  async function random() {
    await ensureReady();
    const live = [...pages.values()].filter(isLive);
    if (!live.length) return null;
    return live[crypto.randomInt(live.length)].slug;
  }

  async function recentChanges(limit = 50) {
    await ensureReady();
    const byId = new Map();
    for (const p of pages.values()) if (!p.redirectTo) byId.set(p.id, p);
    return recent.slice(0, limit).map((e) => {
      const cur = byId.get(e.pageId);
      return { slug: cur ? cur.slug : e.slug, title: e.title, rev: e.rev, kind: e.kind, by: e.by, at: e.at, summary: e.summary };
    });
  }

  function countOcc(hay, needle, cap) {
    let n = 0;
    for (let i = hay.indexOf(needle); i !== -1 && n < cap; i = hay.indexOf(needle, i + needle.length)) n++;
    return n;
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

  async function search(q, limit = 20) {
    await ensureReady();
    const tokens = tokenize(q);
    if (!tokens.length) return [];
    const joined = tokens.join(' ');
    const results = [];
    for (const p of pages.values()) {
      if (!isLive(p)) continue;
      const d = docFor(p);
      let score = 0;
      let ok = true;
      for (const t of tokens) {
        let s = 0;
        const ti = countOcc(d.fTitle, t, 3);
        if (ti) s += 30 * ti + (hasWordStart(d.fTitle, t) ? 10 : 0);
        const ci = countOcc(d.fPlain, t, 20);
        if (ci) s += ci + (hasWordStart(d.fPlain, t) ? 2 : 0);
        if (d.fCats.some((c) => c.includes(t))) s += 5;
        if (!s) { ok = false; break; }
        score += s;
      }
      if (!ok) continue;
      if (d.titleTokens === joined) score += 50;
      else if (d.titleTokens.startsWith(joined)) score += 20;
      const { snippet, matches } = makeSnippet(d.plain, d.fPlain, tokens);
      results.push({ slug: p.slug, title: p.title, snippet, matches, score, categories: p.categories || [] });
    }
    results.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'pl'));
    return results.slice(0, limit);
  }

  async function history(slug) {
    await ensureReady();
    const { page } = resolve(slug);
    if (!page) throw new WikiError(404, 'missing', 'Nie ma takiej strony', { slug, suggestedTitle: suggestedTitle(slug) });
    const revs = await getRevs(page.id);
    return {
      slug: page.slug, title: page.title, ...(page.deleted ? { deleted: true } : {}),
      revisions: revs.slice().reverse().map((r) => ({
        rev: r.rev, title: r.title, by: r.by, at: r.at, summary: r.summary, kind: r.kind, size: (r.content || '').length,
      })),
    };
  }

  async function revision(slug, revNo) {
    await ensureReady();
    const { page } = resolve(slug);
    if (!page) throw new WikiError(404, 'missing', 'Nie ma takiej strony', { slug, suggestedTitle: suggestedTitle(slug) });
    const r = (await getRevs(page.id)).find((x) => x.rev === revNo);
    if (!r) throw new WikiError(404, 'no-revision', 'Nie ma takiej wersji strony');
    return { ...r, slug: page.slug };
  }

  // ---------- zapisy (zawsze pod mutexem) ----------
  async function savePage(slug, input, user) {
    requireSlug(slug);
    const title = cleanTitle(input.title);
    const content = cleanContent(input.content);
    const cats = cleanCategories(input.categories);
    const summary = cleanSummary(input.summary);
    const baseRev = cleanBaseRev(input.baseRev);
    await ensureReady();
    return lock(async () => {
      const by = userRef(user);
      const now = new Date().toISOString();
      const cur = pages.get(slug);
      const next = new Map(pages);
      const creating = !baseRev; // null lub 0
      if (!cur || cur.redirectTo) {
        if (!creating) {
          throw new WikiError(409, 'conflict', 'Strona została w międzyczasie usunięta lub przeniesiona', { current: null });
        }
        const page = {
          id: crypto.randomUUID(), slug, title, content, categories: cats, rev: 1,
          createdAt: now, createdBy: by, updatedAt: now, updatedBy: by,
        };
        const rev = makeRev(page, 'create', summary, by, now);
        next.set(slug, page);
        await commit(next, [slug], page, rev);
        return { status: 'created', page: publicPage(page) };
      }
      if (cur.deleted) {
        // ponowne utworzenie strony z kosza - historia zostaje
        if (!creating && baseRev !== cur.rev) throw new WikiError(409, 'conflict', 'Strona została zmieniona przez kogoś innego', { current: publicPage(cur) });
        const page = { ...cur, title, content, categories: cats, rev: cur.rev + 1, updatedAt: now, updatedBy: by };
        delete page.deleted;
        const rev = makeRev(page, 'create', summary, by, now);
        next.set(slug, page);
        await commit(next, [slug], page, rev);
        return { status: 'created', page: publicPage(page) };
      }
      if (baseRev !== cur.rev) {
        throw new WikiError(409, 'conflict', 'Ktoś zmienił tę stronę w międzyczasie', { current: publicPage(cur) });
      }
      if (cur.title === title && cur.content === content && sameCats(cur.categories, cats)) {
        return { status: 'unchanged', page: publicPage(cur) };
      }
      const page = { ...cur, title, content, categories: cats, rev: cur.rev + 1, updatedAt: now, updatedBy: by };
      const rev = makeRev(page, 'edit', summary, by, now);
      next.set(slug, page);
      await commit(next, [slug], page, rev);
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
    await ensureReady();
    return lock(async () => {
      const by = userRef(user);
      const now = new Date().toISOString();
      const cur = livePage(slug);
      if (target === slug) {
        if (cur.title === newTitle) return { status: 'unchanged', page: publicPage(cur) };
        const page = { ...cur, title: newTitle, rev: cur.rev + 1, updatedAt: now, updatedBy: by };
        const next = new Map(pages).set(slug, page);
        await commit(next, [slug], page, makeRev(page, 'rename', summary || `Zmiana tytułu: „${cur.title}” → „${newTitle}”`, by, now));
        return { status: 'renamed', page: publicPage(page) };
      }
      if (slug === 'start') throw new WikiError(400, 'protected', 'Nie można zmienić adresu strony głównej (można zmienić jej tytuł)');
      const existing = pages.get(target);
      if (existing && !existing.redirectTo) {
        throw new WikiError(409, 'exists', 'Strona o tym adresie już istnieje', { slug: target });
      }
      const next = new Map(pages);
      const page = { ...cur, slug: target, title: newTitle, rev: cur.rev + 1, updatedAt: now, updatedBy: by };
      next.delete(slug);
      next.set(target, page);
      next.set(slug, {
        id: crypto.randomUUID(), slug, title: cur.title, content: '', categories: [], rev: 1,
        createdAt: now, createdBy: by, updatedAt: now, updatedBy: by, redirectTo: target,
      });
      // przekierowania na stary adres wskazuja od razu na nowy (bez lancuchow)
      const changed = [slug, target];
      for (const [s, p] of next) {
        if (p.redirectTo === slug && s !== slug) { next.set(s, { ...p, redirectTo: target }); changed.push(s); }
      }
      const rev = makeRev(page, 'rename', summary || `Przeniesiono z „${cur.title}” (${slug})`, by, now);
      await commit(next, changed, page, rev);
      return { status: 'renamed', page: publicPage(page), redirectFrom: slug };
    });
  }

  async function deletePage(slug, input, user) {
    requireSlug(slug);
    const summary = cleanSummary(input && input.summary);
    await ensureReady();
    return lock(async () => {
      const by = userRef(user);
      const now = new Date().toISOString();
      const cur = pages.get(slug);
      if (!cur) throw new WikiError(404, 'missing', 'Nie ma takiej strony', { slug, suggestedTitle: suggestedTitle(slug) });
      if (cur.redirectTo) {
        // samo przekierowanie usuwamy calkiem (nie ma tresci)
        const next = new Map(pages);
        next.delete(slug);
        await commit(next, [slug], null, null);
        return { status: 'redirect-removed' };
      }
      if (slug === 'start') throw new WikiError(400, 'protected', 'Strony głównej nie można usunąć');
      if (cur.deleted) throw new WikiError(409, 'deleted', 'Strona jest już w koszu');
      const page = { ...cur, deleted: true, rev: cur.rev + 1, updatedAt: now, updatedBy: by };
      const next = new Map(pages).set(slug, page);
      await commit(next, [slug], page, makeRev(page, 'delete', summary, by, now));
      return { status: 'deleted', page: publicPage(page) };
    });
  }

  async function restoreDeleted(slug, input, user) {
    requireSlug(slug);
    const summary = cleanSummary(input && input.summary);
    await ensureReady();
    return lock(async () => {
      const by = userRef(user);
      const now = new Date().toISOString();
      const cur = pages.get(slug);
      if (!cur || cur.redirectTo) throw new WikiError(404, 'missing', 'Nie ma takiej strony w koszu', { slug });
      if (!cur.deleted) throw new WikiError(409, 'not-deleted', 'Strona nie jest w koszu');
      const page = { ...cur, rev: cur.rev + 1, updatedAt: now, updatedBy: by };
      delete page.deleted;
      const next = new Map(pages).set(slug, page);
      await commit(next, [slug], page, makeRev(page, 'undelete', summary, by, now));
      return { status: 'restored', page: publicPage(page) };
    });
  }

  async function restoreRevision(slug, input, user) {
    requireSlug(slug);
    const revNo = input && input.rev;
    if (!Number.isSafeInteger(revNo) || revNo < 1) throw new WikiError(400, 'invalid', 'Nieprawidłowy numer wersji');
    const summary = cleanSummary(input.summary);
    await ensureReady();
    return lock(async () => {
      const by = userRef(user);
      const now = new Date().toISOString();
      const cur = livePage(slug);
      const old = (await getRevs(cur.id)).find((r) => r.rev === revNo);
      if (!old) throw new WikiError(404, 'no-revision', 'Nie ma takiej wersji strony');
      if (cur.title === old.title && cur.content === old.content && sameCats(cur.categories, old.categories)) {
        return { status: 'unchanged', page: publicPage(cur) };
      }
      const page = {
        ...cur, title: old.title, content: old.content, categories: old.categories || [], rev: cur.rev + 1, updatedAt: now, updatedBy: by,
      };
      const next = new Map(pages).set(slug, page);
      await commit(next, [slug], page, makeRev(page, 'restore', summary || `Przywrócono wersję ${revNo}`, by, now));
      return { status: 'restored', page: publicPage(page) };
    });
  }

  return {
    ready: ensureReady,
    getPage, backlinks, listPages, titles, listDeleted, categories, random, recentChanges, search,
    history, revision, savePage, renamePage, deletePage, restoreDeleted, restoreRevision,
  };
}

module.exports = { createStore, WikiError, LIMITS, atomicWrite };
