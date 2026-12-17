// Klient API wiki: zawsze ciasteczko sesji (same-origin), naglowek X-Wiki-Client przy zapisach.
// Zadnych hasel ani tokenow w localStorage/sessionStorage - sesja zyje tylko w ciasteczku HttpOnly.

const API_URL = process.env.REACT_APP_API_URL || '/api';
export const WIKI_API = `${API_URL}/wiki`;

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data || {};
    this.code = this.data.code;
  }
}

// Wywolywane przy 401 (ustawia je WikiAuthProvider) - pokazuje modal "Sesja wygasla"
let unauthorizedHandler = null;
export const setUnauthorizedHandler = (fn) => {
  unauthorizedHandler = fn;
};

const retryText = (res, data) => {
  const sec = Number(data.retryAfter || res.headers.get('Retry-After'));
  return Number.isFinite(sec) && sec > 0 ? `Za dużo prób. Spróbuj za ${Math.ceil(sec)} s.` : 'Za dużo prób. Spróbuj za chwilę.';
};

/**
 * api('/pages/start') -> dane JSON albo wyjatek ApiError.
 * opts: { method, body (obiekt -> JSON), raw (Blob/File wysylany bez zmian), auth: false (nie zglaszaj 401 jako wygasniecia) }
 */
export async function api(path, opts = {}) {
  const method = (opts.method || 'GET').toUpperCase();
  const headers = {};
  if (method !== 'GET') headers['X-Wiki-Client'] = '1';
  let body;
  if (opts.raw) {
    body = opts.raw;
    headers['Content-Type'] = opts.raw.type || 'application/octet-stream';
  } else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch(`${WIKI_API}${path}`, { method, headers, body, credentials: 'same-origin', signal: opts.signal });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError('Brak połączenia z serwerem. Sprawdź internet i spróbuj ponownie.', 0);
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  if (res.status === 401 && opts.auth !== false && unauthorizedHandler) unauthorizedHandler();
  let message = data.error || `Błąd serwera (${res.status})`;
  if (res.status === 429) message = retryText(res, data);
  if (res.status === 413) message = 'Plik lub treść jest za duża.';
  throw new ApiError(message, res.status, data);
}

// Slug z tytulu - identyczne zachowanie jak backendowe slugify (markdownLinks.js):
// male litery, polskie znaki -> ASCII, wszystko poza [a-z0-9] -> '-', max 80 znakow.
// "Zażółć gęślą jaźń" -> "zazolc-gesla-jazn"
const PL = { ą: 'a', ć: 'c', ę: 'e', ł: 'l', ń: 'n', ó: 'o', ś: 's', ź: 'z', ż: 'z' };
export function slugify(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[ąćęłńóśźż]/g, (c) => PL[c])
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
}

// Porownywanie bez wielkosci liter i polskich znakow (wyszukiwanie w podpowiedziach)
export const fold = (s) => slugify(s).replace(/-/g, ' ');

export const pagePath = (slug) => `/wiki/strona/${encodeURIComponent(slug)}`;
export const categoryPath = (name) => `/wiki/kategoria/${encodeURIComponent(name)}`;

export const fmtDate = (iso) => {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('pl-PL', { dateStyle: 'medium', timeStyle: 'short' });
  } catch (e) {
    return '';
  }
};

export const userName = (u) => (u && (u.name || u.displayName || u.username)) || 'ktoś';

export const KIND_LABELS = {
  create: 'utworzenie',
  edit: 'edycja',
  restore: 'przywrócenie wersji',
  rename: 'zmiana nazwy',
  delete: 'usunięcie',
  undelete: 'przywrócenie z kosza',
};

// Identyfikator filmu YouTube z linku (watch?v=, youtu.be/, shorts/, embed/, live/); null gdy to nie YouTube
export function youtubeId(url) {
  let u;
  try {
    u = new URL(String(url || '').trim());
  } catch (e) {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.replace(/^(www\.|m\.)/, '');
  let id = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else {
      const m = /^\/(?:shorts|embed|live)\/([^/]+)/.exec(u.pathname);
      if (m) id = m[1];
    }
  }
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}

export const isVideoUrl = (src) => /^\/api\/wiki\/media\/[a-f0-9-]{36}\.(mp4|webm)$/.test(src || '');

export const ATTACH_EXTS = ['pdf', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'txt', 'zip'];
export const fileExt = (name) => ((/\.([A-Za-z0-9]+)$/.exec(name || '') || [])[1] || '').toLowerCase();
export const isAttachmentUrl = (href) => /^\/api\/wiki\/media\/[a-f0-9-]{36}\.(pdf|docx|xlsx|pptx|odt|ods|txt|zip)$/.test(href || '');

// Zalacznik plikowy (PDF, dokumenty Office/ODF, TXT, ZIP; maks. 20 MB)
export async function uploadAttachment(file) {
  const ext = fileExt(file && file.name);
  if (!ATTACH_EXTS.includes(ext)) throw new ApiError(`Dozwolone załączniki: ${ATTACH_EXTS.join(', ')}.`, 400);
  if (file.size > 20 * 1024 * 1024) throw new ApiError('Plik jest za duży (maks. 20 MB).', 413);
  const data = await api(`/media/file?ext=${ext}`, { method: 'POST', raw: file });
  return data.url;
}

// Wgrywanie wideo z dysku (MP4/MOV/WebM, do 100 MB). Duze filmy serwer kompresuje w tle (202 + jobId) - odpytujemy do skutku.
export async function uploadVideo(file, onStatus) {
  if (!file || !/^video\/(mp4|webm|quicktime)$/.test(file.type)) {
    throw new ApiError('Można wgrać tylko wideo MP4, MOV lub WebM.', 400);
  }
  if (file.size > 100 * 1024 * 1024) throw new ApiError('Wideo jest za duże (maks. 100 MB).', 413);
  const data = await api('/media/video', { method: 'POST', raw: file });
  if (data.url) return data.url;
  if (!data.jobId) throw new ApiError('Nieoczekiwana odpowiedź serwera.', 500);
  if (onStatus) onStatus('Kompresowanie wideo…');
  const deadline = Date.now() + 12 * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2500));
    const st = await api(`/media/video/jobs/${data.jobId}`);
    if (st.state === 'ready') return st.url;
    if (st.state === 'failed') throw new ApiError(st.error || 'Nie udało się przetworzyć wideo.', 422);
  }
  throw new ApiError('Przetwarzanie wideo trwa zbyt długo. Spróbuj krótszego pliku.', 504);
}

// Wgrywanie obrazu: surowe bajty w ciele zadania
export async function uploadImage(file) {
  if (!file || !/^image\/(png|jpe?g|webp|gif)$/.test(file.type)) {
    throw new ApiError('Można wgrać tylko obraz JPG, PNG, WebP lub GIF.', 400);
  }
  if (file.size > 10 * 1024 * 1024) throw new ApiError('Obraz jest za duży (maks. 10 MB).', 413);
  const data = await api('/media', { method: 'POST', raw: file });
  return data.url;
}
