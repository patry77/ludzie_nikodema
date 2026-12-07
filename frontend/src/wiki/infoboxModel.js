// Karta wiki (infobox) - logika bez widoku: szablony, normalizacja do postaci zapisywanej,
// porownanie wersji oraz wspolne podpowiedzi [[ ]] (edytor tresci i pola karty).
import { fold, slugify } from './wikiApi';

export const IB_MAX_FIELDS = 40;
export const IB_MAX_LABEL = 60;
export const IB_MAX_VALUE = 1000;
export const IB_MAX_TITLE = 120;
export const IB_MAX_CAPTION = 300;

// Szablony: tylko poczatkowe listy pol (bez wartosci). fields: null = bez karty.
export const IB_PRESETS = [
  { key: 'ogolna', label: 'Ogólna', fields: ['Typ', 'Data', 'Miejsce', 'Osoby'] },
  { key: 'osoba', label: 'Osoba', fields: ['Imię i nazwisko', 'Data urodzenia', 'Miejsce', 'Zawód', 'Relacje'] },
  { key: 'miejsce', label: 'Miejsce', fields: ['Lokalizacja', 'Adres', 'Kraj', 'Pierwszy raz', 'Polecane'] },
  { key: 'wydarzenie', label: 'Wydarzenie', fields: ['Data', 'Miejsce', 'Uczestnicy', 'Okazja', 'Wynik'] },
  { key: 'przepis', label: 'Przepis', fields: ['Kuchnia', 'Czas', 'Porcje', 'Trudność', 'Autor'] },
  { key: 'pusta', label: 'Pusta karta', fields: [] },
  { key: 'brak', label: 'Bez karty', fields: null },
];
export const IB_DEFAULT_PRESET = 'ogolna';

// Podpowiedzi nazw pol
export const IB_LABEL_SUGGESTIONS = Array.from(
  new Set([
    ...IB_PRESETS.flatMap((p) => p.fields || []),
    'Pseudonim', 'Rok', 'Kiedy', 'Gdzie', 'Kto', 'Status', 'Ulubione', 'Ciekawostka', 'Strona www', 'Telefon', 'Cena',
    'Składniki', 'Rodzina', 'Dzieci', 'Partner', 'Hobby', 'Organizator', 'Pogoda', 'Nocleg', 'Dojazd', 'Ocena', 'Źródło',
  ])
).sort((a, b) => a.localeCompare(b, 'pl'));

let idSeq = 0;
const nextId = () => {
  idSeq += 1;
  return `f${Date.now().toString(36)}${idSeq}`;
};

export const MEDIA_URL_RE = /^\/api\/wiki\/media\/[A-Za-z0-9-]+\.(png|jpe?g|webp|gif)$/i;
export const isMediaUrl = (u) => typeof u === 'string' && MEDIA_URL_RE.test(u);

const str = (v) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
const cleanLabel = (s) => str(s).replace(/\s+/g, ' ').trim().slice(0, IB_MAX_LABEL);

// Nowa karta edytora z szablonu (null dla "Bez karty")
export const fromPreset = (key) => {
  const p = IB_PRESETS.find((x) => x.key === key) || IB_PRESETS[0];
  if (!p.fields) return null;
  return { title: '', image: '', imageCaption: '', fields: p.fields.map((label) => ({ id: nextId(), label, value: '' })) };
};

export const newField = (label = '') => ({ id: nextId(), label, value: '' });

// Karta z serwera/szkicu -> stan edytora (pola z id dla Reacta i przeciagania)
export const toEditorForm = (ib) => {
  if (!ib || typeof ib !== 'object') return null;
  return {
    title: str(ib.title),
    image: isMediaUrl(ib.image) ? ib.image : '',
    imageCaption: str(ib.imageCaption),
    fields: (Array.isArray(ib.fields) ? ib.fields : []).slice(0, IB_MAX_FIELDS).map((f) => ({ id: nextId(), label: str(f && f.label), value: str(f && f.value) })),
  };
};

/**
 * Postac zapisywana (i porownywana): przyciete teksty, bez pustych wierszy; karta bez obrazu
 * i bez zadnej niepustej wartosci -> null. Funkcja idempotentna.
 */
export const normalizeInfobox = (ib) => {
  if (!ib || typeof ib !== 'object') return null;
  const fields = (Array.isArray(ib.fields) ? ib.fields : [])
    .map((f) => ({ label: cleanLabel(f && f.label), value: str(f && f.value).trim().slice(0, IB_MAX_VALUE) }))
    .filter((f) => f.label || f.value)
    .slice(0, IB_MAX_FIELDS);
  const image = isMediaUrl(ib.image) ? ib.image : '';
  if (!image && !fields.some((f) => f.value)) return null;
  return {
    title: str(ib.title).replace(/\s+/g, ' ').trim().slice(0, IB_MAX_TITLE),
    image,
    imageCaption: str(ib.imageCaption).trim().slice(0, IB_MAX_CAPTION),
    fields,
  };
};

export const sameInfobox = (a, b) => JSON.stringify(normalizeInfobox(a)) === JSON.stringify(normalizeInfobox(b));

// Czy w karcie edytora jest cokolwiek wpisanego (wartosci, obraz, tytul, podpis)
export const hasTypedData = (form) =>
  !!form && (!!form.image || !!str(form.title).trim() || !!str(form.imageCaption).trim() || form.fields.some((f) => str(f.value).trim()));

// Ktory szablon odpowiada obecnej liscie pol (do podswietlenia wyboru)
export const matchPreset = (form) => {
  if (!form) return 'brak';
  const labels = form.fields.map((f) => fold(f.label)).join('|');
  const p = IB_PRESETS.find((x) => x.fields && x.fields.map(fold).join('|') === labels);
  return p ? p.key : null;
};

/**
 * Zmiana szablonu z zachowaniem wartosci: pola o tych samych nazwach dostaja stare wartosci,
 * wypelnione pola spoza szablonu sa dopisywane na koncu (nic nie ginie).
 */
export const applyPresetKeeping = (form, key) => {
  const next = fromPreset(key);
  if (!next || !form) return next;
  const pool = form.fields.filter((f) => str(f.value).trim());
  next.fields = next.fields.map((f) => {
    const i = pool.findIndex((o) => fold(o.label) === fold(f.label));
    if (i < 0) return f;
    const [o] = pool.splice(i, 1);
    return { ...f, value: o.value };
  });
  next.fields.push(...pool.map((o) => ({ ...o, id: nextId() })).slice(0, Math.max(0, IB_MAX_FIELDS - next.fields.length)));
  return { ...next, title: form.title, image: form.image, imageCaption: form.imageCaption };
};

// Wypelnione pola (do komunikatu przy zmianie szablonu)
export const filledFields = (form) => (form ? form.fields.filter((f) => str(f.value).trim()) : []);

/**
 * Roznice miedzy dwiema kartami (dowolna postac). Zwraca liste:
 * { kind: 'add'|'del'|'change'|'note', label, from?, to?, fromLabel?, image? }
 */
export const diffInfobox = (oldIb, newIb) => {
  const a = normalizeInfobox(oldIb);
  const b = normalizeInfobox(newIb);
  const out = [];
  if (!a && !b) return out;
  if (!a) out.push({ kind: 'note', label: 'Dodano kartę' });
  if (!b) out.push({ kind: 'note', label: 'Usunięto kartę' });
  const empty = { title: '', image: '', imageCaption: '', fields: [] };
  const A = a || empty;
  const B = b || empty;
  const kindOf = (x, y) => (!x ? 'add' : !y ? 'del' : 'change');
  if (A.title !== B.title) out.push({ kind: kindOf(A.title, B.title), label: 'Tytuł karty', from: A.title, to: B.title });
  if (A.image !== B.image) out.push({ kind: kindOf(A.image, B.image), label: 'Zdjęcie', from: A.image, to: B.image, image: true });
  if (A.imageCaption !== B.imageCaption) out.push({ kind: kindOf(A.imageCaption, B.imageCaption), label: 'Podpis zdjęcia', from: A.imageCaption, to: B.imageCaption });
  // pola dopasowane po nazwie (bez wielkosci liter/polskich znakow), duplikaty wg kolejnosci wystapienia
  const keyed = (fields) => {
    const seen = new Map();
    return fields.map((f) => {
      const k = fold(f.label) || '~';
      const n = seen.get(k) || 0;
      seen.set(k, n + 1);
      return { ...f, key: `${k}#${n}` };
    });
  };
  const ka = keyed(A.fields);
  const kb = keyed(B.fields);
  const mapA = new Map(ka.map((f) => [f.key, f]));
  const mapB = new Map(kb.map((f) => [f.key, f]));
  ka.forEach((f) => {
    if (!mapB.has(f.key)) out.push({ kind: 'del', label: f.label || '(bez nazwy)', from: f.value });
  });
  kb.forEach((f) => {
    const o = mapA.get(f.key);
    if (!o) out.push({ kind: 'add', label: f.label || '(bez nazwy)', to: f.value });
    else if (o.value !== f.value || o.label !== f.label) {
      out.push({ kind: 'change', label: f.label || '(bez nazwy)', from: o.value, to: f.value, fromLabel: o.label !== f.label ? o.label : undefined });
    }
  });
  const order = (list, other) => list.filter((f) => other.has(f.key)).map((f) => f.key).join('|');
  if (a && b && order(ka, mapB) !== order(kb, mapA)) out.push({ kind: 'note', label: 'Zmieniono kolejność pól' });
  return out;
};

// ---------- Podpowiedzi [[ ]] ----------
export const LINK_QUERY_RE = /\[\[([^[\]|#\n]{0,60})$/;

export const rankTitles = (titles, query, max = 8) => {
  if (!titles) return [];
  const q = fold(query);
  const scored = [];
  titles.forEach((t) => {
    const ft = fold(t.title);
    if (!q) scored.push([2, t]);
    else if (ft.startsWith(q)) scored.push([0, t]);
    else if (ft.includes(q) || t.slug.includes(slugify(query))) scored.push([1, t]);
  });
  scored.sort((a, b) => a[0] - b[0] || a[1].title.localeCompare(b[1].title, 'pl'));
  return scored.slice(0, max).map((x) => x[1]);
};

// Tekst wstawiany po [[ : gdy adres nie wynika z tytulu (np. start) -> slug|Tytuł (dzialaja backlinki)
export const linkTargetText = (t) => (slugify(t.title) === t.slug ? t.title : `${t.slug}|${t.title}`);
