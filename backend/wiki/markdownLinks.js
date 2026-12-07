'use strict';
// Wspolne narzedzia tekstowe wiki: slugify, wyciaganie linkow wewnetrznych, skladanie znakow do wyszukiwania.
// UWAGA: frontend ma wlasna kopie slugify - zachowanie musi byc identyczne:
//   1) toLowerCase, 2) polskie znaki -> ASCII (ą->a, ć->c, ę->e, ł->l, ń->n, ó->o, ś->s, ź->z, ż->z),
//   3) NFD i usuniecie znakow laczacych (U+0300-U+036F), 4) kazdy ciag znakow spoza [a-z0-9] -> '-',
//   5) obciecie '-' z poczatku i konca, 6) max 80 znakow (po przycieciu znow bez '-' na koncu).
//   Przyklad: 'Zażółć gęślą jaźń' -> 'zazolc-gesla-jazn'.

const PL = { 'ą': 'a', 'ć': 'c', 'ę': 'e', 'ł': 'l', 'ń': 'n', 'ó': 'o', 'ś': 's', 'ź': 'z', 'ż': 'z' };
const SLUG_MAX = 80;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function slugify(title) {
  if (typeof title !== 'string') return '';
  let s = title.toLowerCase().replace(/[ąćęłńóśźż]/g, (c) => PL[c]);
  s = s.normalize('NFD').replace(/[̀-ͯ]/g, '');
  s = s.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (s.length > SLUG_MAX) s = s.slice(0, SLUG_MAX).replace(/-+$/, '');
  return s;
}

function isValidSlug(slug) {
  return typeof slug === 'string' && slug.length <= SLUG_MAX && SLUG_RE.test(slug);
}

// Skladanie pojedynczej jednostki UTF-16: male litery, bez diakrytykow. Zachowuje dlugosc tekstu,
// dzieki temu pozycje trafien w tekscie zlozonym odpowiadaja pozycjom w oryginale.
const foldCache = new Map();
function foldUnit(c) {
  const code = c.charCodeAt(0);
  if (code < 128) return code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : c;
  let r = foldCache.get(c);
  if (r !== undefined) return r;
  let l = c.toLowerCase();
  if (l.length !== 1) l = c;
  l = PL[l] || l;
  const d = l.normalize('NFD');
  r = d.length >= 1 && d.charCodeAt(0) < 0xd800 ? d[0] : l;
  if (r.length !== 1) r = c;
  foldCache.set(c, r);
  return r;
}

function foldText(s) {
  if (typeof s !== 'string' || !s) return '';
  let out = '';
  for (let i = 0; i < s.length; i++) out += foldUnit(s[i]);
  return out;
}

// Tokeny do wyszukiwania (po zlozeniu): litery i cyfry
function tokenize(s, max = 8) {
  const m = foldText(String(s || '')).match(/[\p{L}\p{N}]+/gu) || [];
  return [...new Set(m)].slice(0, max);
}

// Usuwa bloki kodu, zeby linki w przykladach kodu nie liczyly sie jako prawdziwe
function stripCode(md) {
  return md
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/~~~[\s\S]*?(~~~|$)/g, ' ')
    .replace(/`[^`\n]*`/g, ' ');
}

const WIKI_LINK_RE = /\[\[([^[\]\n|]{1,200})(?:\|[^[\]\n]{0,200})?\]\]/g;
const MD_LINK_RE = /\]\(\s*<?\/wiki\/strona\/([^)\s#?>]+)/g;

// Zwraca unikalne slugi stron, do ktorych linkuje tresc ([[Tytul]], [[Tytul|tekst]], [[slug]], ](/wiki/strona/slug))
function extractLinks(content) {
  if (typeof content !== 'string' || !content) return [];
  const text = stripCode(content);
  const out = new Set();
  let m;
  WIKI_LINK_RE.lastIndex = 0;
  while ((m = WIKI_LINK_RE.exec(text))) {
    const s = slugify(m[1].split('#')[0]);
    if (s) out.add(s);
  }
  MD_LINK_RE.lastIndex = 0;
  while ((m = MD_LINK_RE.exec(text))) {
    let raw = m[1];
    try { raw = decodeURIComponent(raw); } catch (e) { /* zostaw surowy */ }
    const s = slugify(raw);
    if (s) out.add(s);
  }
  return [...out];
}

// Zwykly tekst z markdownu (do zajawek i wyszukiwania); jedna linia
function plainText(md) {
  if (typeof md !== 'string' || !md) return '';
  return md
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/~~~[^\n]*\n?/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^[\]\n|]+)\|([^[\]\n]*)\]\]/g, '$2')
    .replace(/\[\[([^[\]\n]+)\]\]/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>\n]{1,200}>/g, ' ')
    .replace(/^\s{0,3}(#{1,6}|>+|[-*+]\s+\[[ xX]\]|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/gm, ' ')
    .replace(/[*_~`|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Karta wiki (infobox): tekst do wyszukiwania (tytul, podpis, etykiety i wartosci pol) - jedna linia
function infoboxText(ib) {
  if (!ib || typeof ib !== 'object') return '';
  const parts = [ib.title, ib.imageCaption];
  for (const f of Array.isArray(ib.fields) ? ib.fields : []) if (f) parts.push(f.label, f.value);
  return parts.filter((x) => typeof x === 'string' && x).map(plainText).filter(Boolean).join(' ');
}

// Linki wewnetrzne z wartosci pol karty wiki (te same reguly co w tresci, z pominieciem kodu)
function infoboxLinks(ib) {
  const out = new Set();
  for (const f of ib && Array.isArray(ib.fields) ? ib.fields : []) {
    if (f && typeof f.value === 'string') for (const l of extractLinks(f.value)) out.add(l);
  }
  return [...out];
}

module.exports = { slugify, isValidSlug, extractLinks, foldText, tokenize, plainText, infoboxText, infoboxLinks, SLUG_MAX };
