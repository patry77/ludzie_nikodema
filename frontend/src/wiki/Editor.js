// Edytor strony wiki: markdown + podglad na zywo, pasek narzedzi, wgrywanie obrazow (plik/wklejenie/przeciagniecie),
// podpowiedzi [[ ]], kategorie, opis zmiany, autozapis szkicu w localStorage, Ctrl+S, obsluga konfliktu (409).
import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Alert,
  Autocomplete,
  Box,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
} from '@mui/material';
import {
  CheckBoxOutlined as TaskIcon,
  Code as CodeIcon,
  FormatBold as BoldIcon,
  FormatItalic as ItalicIcon,
  FormatListBulleted as ListIcon,
  FormatListNumbered as NumListIcon,
  FormatQuote as QuoteIcon,
  HorizontalRule as RuleIcon,
  Image as ImageIcon,
  Link as LinkIcon,
  StrikethroughS as StrikeIcon,
  TableChart as TableIcon,
  VideoLibrary as VideoIcon,
  YouTube as YouTubeIcon,
  AttachFile as AttachIcon,
} from '@mui/icons-material';
import { api, fmtDate, pagePath, slugify, ATTACH_EXTS, fileExt, uploadAttachment, uploadImage, uploadVideo, userName, youtubeId } from './wikiApi';
import { useWikiAuth } from './WikiAuth';
import { useWikiData } from './wikiData';
import WikiMarkdown from './WikiMarkdown';
import DiffView from './DiffView';
import Infobox, { InfoboxDiff } from './Infobox';
import InfoboxEditor from './InfoboxEditor';
import { fromPreset, IB_DEFAULT_PRESET, LINK_QUERY_RE, linkTargetText, normalizeInfobox, rankTitles, sameInfobox, toEditorForm } from './infoboxModel';
import { setWikiTitle } from './PageView';
import { alertSx, Card, dialogProps, fieldSx, GhostButton, GoldButton, linkSx, listPaperSx, Loading } from './wikiUi';

const MAX_CONTENT = 500000;
const sameCats = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// ---------- Szkic w localStorage (tylko tresc strony, nigdy dane logowania) ----------
const draftKey = (userId, key) => `wikiDraft:${userId || 'anon'}:${key}`;
const readDraft = (k) => {
  try {
    const raw = localStorage.getItem(k);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
};
const writeDraft = (k, d) => {
  try {
    localStorage.setItem(k, JSON.stringify(d));
    return true;
  } catch (e) {
    return false;
  }
};
const removeDraft = (k) => {
  try {
    localStorage.removeItem(k);
  } catch (e) {
    /* nic */
  }
};

// ---------- Pozycja kursora w textarea (lustrzany div) - do umieszczenia podpowiedzi [[ ]] ----------
const MIRROR_PROPS = ['boxSizing', 'width', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'tabSize', 'whiteSpace', 'wordWrap', 'overflowWrap'];
const caretCoords = (ta, pos) => {
  const div = document.createElement('div');
  const cs = window.getComputedStyle(ta);
  MIRROR_PROPS.forEach((p) => {
    div.style[p] = cs[p];
  });
  div.style.position = 'absolute';
  div.style.visibility = 'hidden';
  div.style.whiteSpace = 'pre-wrap';
  div.style.overflowWrap = 'break-word';
  div.textContent = ta.value.slice(0, pos);
  const span = document.createElement('span');
  span.textContent = '​';
  div.appendChild(span);
  document.body.appendChild(div);
  const top = span.offsetTop - ta.scrollTop + parseFloat(cs.lineHeight || '20');
  const left = Math.min(span.offsetLeft - ta.scrollLeft, ta.clientWidth - 220);
  document.body.removeChild(div);
  return { top, left: Math.max(0, left) };
};

// ---------- Okno konfliktu edycji ----------
const ConflictDialog = ({ conflict, mine, onOverwrite, onTakeTheirs, onClose, busy }) => {
  const cur = conflict.current || {};
  return (
    <Dialog open onClose={onClose} maxWidth="lg" fullWidth {...dialogProps}>
      <DialogTitle sx={{ fontFamily: 'var(--font-display)' }}>Ktoś zapisał tę stronę w międzyczasie</DialogTitle>
      <DialogContent>
        <Typography sx={{ color: 'var(--ink-dim)', mb: 2 }}>
          {cur.rev ? (
            <>
              <strong style={{ color: 'var(--ink)' }}>{userName(cur.updatedBy)}</strong> zapisał(a) wersję {cur.rev} ({fmtDate(cur.updatedAt)}).{' '}
            </>
          ) : (
            'Strona o tym adresie już istnieje. '
          )}
          Poniżej różnice między tamtą wersją (−) a Twoją (+). Twoje zmiany są bezpieczne w szkicu.
        </Typography>
        {'infobox' in cur && <InfoboxDiff oldInfobox={cur.infobox} newInfobox={mine.infobox} title="Karta (zapisana → Twoja)" />}
        <DiffView oldText={cur.content || ''} newText={mine.content} oldLabel="Zapisana wersja" newLabel="Twoja wersja" />
        {cur.title && cur.title !== mine.title && (
          <Typography sx={{ mt: 1.5, color: 'var(--ink-dim)' }}>
            Tytuł zapisanej wersji: „{cur.title}”, Twój: „{mine.title}”.
          </Typography>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, flexWrap: 'wrap', gap: 1 }}>
        <GhostButton onClick={onClose}>Wróć do edycji</GhostButton>
        <GhostButton onClick={onTakeTheirs}>Porzuć moje, wczytaj zapisaną</GhostButton>
        <GoldButton onClick={onOverwrite} disabled={busy}>Zapisz moją wersję mimo to</GoldButton>
      </DialogActions>
    </Dialog>
  );
};

const ToolBtn = ({ title, onClick, children, disabled }) => (
  <Tooltip title={title}>
    <span>
      <IconButton size="small" onClick={onClick} disabled={disabled} aria-label={title} sx={{ color: 'var(--ink)', borderRadius: '8px', '&:hover': { background: 'rgba(255,255,255,0.1)' }, '&.Mui-disabled': { color: 'var(--ink-dim)' } }}>
        {children}
      </IconButton>
    </span>
  </Tooltip>
);

const Editor = ({ isNew: isNewRoute }) => {
  const params = useParams();
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const { user } = useWikiAuth();
  const { titles, existing, refreshTitles, setDirty, confirmLeave } = useWikiData();
  const isMobile = useMediaQuery('(max-width:899.95px)');

  const initialTitle = search.get('tytul') || '';
  const routeSlug = isNewRoute ? null : params.slug;
  const key = routeSlug || `nowa:${slugify(initialTitle)}`;
  const dKey = draftKey(user && user.id, key);

  const [loadState, setLoadState] = useState({ status: 'loading' });
  const [isNew, setIsNew] = useState(!!isNewRoute);
  const [baseline, setBaseline] = useState({ title: '', content: '', categories: [], infobox: null });
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [categories, setCategories] = useState([]);
  const [infobox, setInfobox] = useState(null); // stan edytora karty (null = bez karty)
  const [cardOpen, setCardOpen] = useState(false);
  const [summary, setSummary] = useState('');
  const [baseRev, setBaseRev] = useState(0);
  const [draftInfo, setDraftInfo] = useState(null);
  const [draftSavedAt, setDraftSavedAt] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(null);
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [mobileTab, setMobileTab] = useState('edit');
  const [showPreview, setShowPreview] = useState(true);
  const [allCats, setAllCats] = useState([]);
  const [ac, setAc] = useState(null); // { query, start, top, left, index }
  const taRef = useRef(null);
  const fileRef = useRef(null);
  const videoRef = useRef(null);
  const attachRef = useRef(null);
  const [uploadMsg, setUploadMsg] = useState('');
  const deferredContent = useDeferredValue(content);
  const deferredInfobox = useDeferredValue(infobox);

  // Wczytanie strony + ewentualnego szkicu
  useEffect(() => {
    let alive = true;
    setLoadState({ status: 'loading' });
    setError('');
    const apply = (rawBase, rev, newPage) => {
      const draft = readDraft(dKey);
      const base = { ...rawBase, infobox: normalizeInfobox(rawBase.infobox) };
      // nowa strona zaczyna od gotowej do wypelnienia karty (pusta nie jest zapisywana)
      const baseForm = newPage && !base.infobox ? fromPreset(IB_DEFAULT_PRESET) : toEditorForm(base.infobox);
      setIsNew(newPage);
      setBaseline(base);
      let cur = { ...base, infoboxForm: baseForm };
      let curRev = rev;
      const draftHasIb = draft && Object.prototype.hasOwnProperty.call(draft, 'infobox');
      if (draft && (draft.content !== base.content || draft.title !== base.title || !sameCats(draft.categories || [], base.categories) || (draftHasIb && !sameInfobox(draft.infobox, base.infobox)))) {
        cur = { title: draft.title, content: draft.content, categories: draft.categories || [], infoboxForm: draftHasIb ? toEditorForm(draft.infobox) : baseForm };
        if (!newPage && draft.baseRev) curRev = draft.baseRev;
        setSummary(draft.summary || '');
        setDraftInfo({ savedAt: draft.savedAt, stale: !newPage && draft.baseRev && draft.baseRev !== rev });
      } else {
        setSummary('');
        setDraftInfo(null);
        if (draft) removeDraft(dKey);
      }
      setTitle(cur.title);
      setContent(cur.content);
      setCategories(cur.categories);
      setInfobox(cur.infoboxForm);
      setCardOpen(newPage || !!cur.infoboxForm || search.get('karta') === '1');
      setBaseRev(curRev);
      setLoadState({ status: 'ok' });
    };
    if (!routeSlug) {
      apply({ title: initialTitle, content: '', categories: [] }, 0, true);
      setWikiTitle('Nowa strona');
      return undefined;
    }
    api(`/pages/${encodeURIComponent(routeSlug)}`)
      .then((d) => {
        if (!alive) return;
        const p = d.page;
        if (p.slug && p.slug !== routeSlug) {
          navigate(`/wiki/edytuj/${encodeURIComponent(p.slug)}`, { replace: true });
          return;
        }
        apply({ title: p.title, content: p.content || '', categories: p.categories || [], infobox: p.infobox || null }, p.rev, false);
        setWikiTitle(`Edycja: ${p.title}`);
      })
      .catch((e) => {
        if (!alive) return;
        if (e.status === 404) {
          apply({ title: initialTitle || e.data.suggestedTitle || routeSlug, content: '', categories: [] }, 0, true);
          setWikiTitle('Nowa strona');
        } else setLoadState({ status: 'error', error: e.message });
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dKey]);

  useEffect(() => {
    api('/categories')
      .then((d) => setAllCats((d.categories || []).map((c) => c.name)))
      .catch(() => {});
  }, []);

  const dirty =
    loadState.status === 'ok' &&
    (title !== baseline.title || content !== baseline.content || !sameCats(categories, baseline.categories) || !sameInfobox(infobox, baseline.infobox));

  useEffect(() => {
    setDirty(dirty);
  }, [dirty, setDirty]);
  useEffect(() => () => setDirty(false), [setDirty]);

  // Autozapis szkicu (z opoznieniem)
  useEffect(() => {
    if (!dirty) return undefined;
    const t = setTimeout(() => {
      const savedAt = new Date().toISOString();
      // karta w szkicu w postaci edytora (z pustymi polami szablonu), bez wewnetrznych id
      const ib = infobox && { title: infobox.title, image: infobox.image, imageCaption: infobox.imageCaption, fields: infobox.fields.map((f) => ({ label: f.label, value: f.value })) };
      if (writeDraft(dKey, { title, content, categories, infobox: ib, summary, baseRev: isNew ? 0 : baseRev, savedAt })) setDraftSavedAt(savedAt);
    }, 700);
    return () => clearTimeout(t);
  }, [dirty, dKey, title, content, categories, infobox, summary, baseRev, isNew]);

  const slug = isNew ? routeSlug || slugify(title) : routeSlug;
  const slugTaken = isNew && !routeSlug && slug && existing && existing.has(slug);

  const save = useCallback(
    async (overrideRev) => {
      if (saving) return;
      setError('');
      if (!title.trim()) return setError('Podaj tytuł strony.');
      if (!slug) return setError('Tytuł musi zawierać choć jedną literę lub cyfrę.');
      if (content.length > MAX_CONTENT) return setError(`Treść jest za długa (${content.length} / ${MAX_CONTENT} znaków).`);
      if (infobox && infobox.fields.some((f) => f.value.trim() && !f.label.trim())) {
        setCardOpen(true);
        return setError('Każde wypełnione pole karty musi mieć nazwę.');
      }
      setSaving(true);
      try {
        const d = await api(`/pages/${encodeURIComponent(slug)}`, {
          method: 'PUT',
          body: {
            title: title.trim(),
            content,
            categories,
            infobox: normalizeInfobox(infobox),
            summary: summary.trim(),
            baseRev: overrideRev !== undefined ? overrideRev : isNew ? 0 : baseRev,
          },
        });
        removeDraft(dKey);
        setDirty(false);
        setConflict(null);
        refreshTitles();
        const newSlug = (d.page && d.page.slug) || slug;
        navigate(pagePath(newSlug));
      } catch (e) {
        if (e.status === 409 && e.code === 'conflict') setConflict({ current: e.data.current || {} });
        else if (e.status === 401) setError('Sesja wygasła – zaloguj się ponownie w okienku i kliknij „Zapisz” jeszcze raz. Twoje zmiany są zachowane.');
        else setError(e.message);
      } finally {
        setSaving(false);
      }
    },
    [saving, title, slug, content, categories, infobox, summary, isNew, baseRev, dKey, setDirty, refreshTitles, navigate]
  );

  // Ctrl+S / Cmd+S
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        saveRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ---------- Operacje na zaznaczeniu (z zachowaniem historii cofania, gdy przegladarka pozwala) ----------
  const replaceRange = (start, end, text, selStart, selEnd) => {
    const ta = taRef.current;
    if (!ta) return;
    ta.focus();
    ta.setSelectionRange(start, end);
    let ok = false;
    try {
      ok = document.execCommand('insertText', false, text);
    } catch (e) {
      ok = false;
    }
    if (!ok || ta.value.slice(start, start + text.length) !== text) {
      const v = ta.value.slice(0, start) + text + ta.value.slice(end);
      setContent(v);
      requestAnimationFrame(() => {
        ta.focus();
        ta.setSelectionRange(selStart !== undefined ? selStart : start + text.length, selEnd !== undefined ? selEnd : start + text.length);
      });
      return;
    }
    if (selStart !== undefined) ta.setSelectionRange(selStart, selEnd);
  };

  const wrap = (before, after, placeholder) => {
    const ta = taRef.current;
    const { selectionStart: s, selectionEnd: e, value } = ta;
    const sel = value.slice(s, e) || placeholder;
    replaceRange(s, e, before + sel + after, s + before.length, s + before.length + sel.length);
  };

  const prefixLines = (prefixFn) => {
    const ta = taRef.current;
    const { selectionStart: s, selectionEnd: e, value } = ta;
    const lineStart = value.lastIndexOf('\n', s - 1) + 1;
    let lineEnd = value.indexOf('\n', e);
    if (lineEnd === -1) lineEnd = value.length;
    const lines = value.slice(lineStart, lineEnd).split('\n');
    const text = lines.map((l, i) => prefixFn(i) + l.replace(/^(#{1,6} |[-*] \[[ x]\] |[-*] |\d+\. |> )/, '')).join('\n');
    replaceRange(lineStart, lineEnd, text, lineStart, lineStart + text.length);
  };

  const insertBlock = (text) => {
    const ta = taRef.current;
    const { selectionStart: s, selectionEnd: e, value } = ta;
    const pre = s > 0 && value[s - 1] !== '\n' ? '\n\n' : s > 1 && value[s - 2] !== '\n' ? '\n' : '';
    replaceRange(s, e, pre + text + '\n');
  };

  const insertLink = () => {
    const ta = taRef.current;
    const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    const url = window.prompt('Adres linku (https://...):', 'https://');
    if (!url || url === 'https://') return ta.focus();
    if (!/^(https?:\/\/|mailto:|\/)/i.test(url)) return setError('Link musi zaczynać się od https://, http://, mailto: lub /');
    const label = sel || 'tekst linku';
    const s = ta.selectionStart;
    replaceRange(s, ta.selectionEnd, `[${label}](${url})`, s + 1, s + 1 + label.length);
  };

  const insertWikiLink = () => {
    const ta = taRef.current;
    const { selectionStart: s, selectionEnd: e, value } = ta;
    const sel = value.slice(s, e);
    if (sel) return replaceRange(s, e, `[[${sel}]]`);
    replaceRange(s, e, '[[');
    setTimeout(() => updateAutocomplete(), 0);
    return undefined;
  };

  // ---------- Obrazy ----------
  const insertYoutube = () => {
    const url = window.prompt('Adres filmu z YouTube (https://www.youtube.com/watch?v=… lub https://youtu.be/…):', 'https://');
    if (url === null) return;
    const id = youtubeId(url);
    if (!id) {
      setError('To nie wygląda na link do filmu z YouTube.');
      return;
    }
    setError('');
    insertBlock(`![Film z YouTube](https://www.youtube.com/watch?v=${id})`);
  };

  const uploadFiles = async (files) => {
    const imgs = Array.from(files || []).filter((f) => f.type.startsWith('image/') || f.type.startsWith('video/') || ATTACH_EXTS.includes(fileExt(f.name)));
    if (!imgs.length) return;
    setError('');
    setUploading((n) => n + imgs.length);
    for (const f of imgs) {
      try {
        const isImg = f.type.startsWith('image/');
        const isVid = f.type.startsWith('video/');
        if (!isImg && !isVid) {
          const url = await uploadAttachment(f);
          const label = (f.name || 'plik').replace(/[[\]()]/g, '');
          const kb = f.size >= 1024 * 1024 ? `${(f.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(f.size / 1024))} KB`;
          insertBlock(`[📎 ${label} (${kb})](${url})`);
          continue;
        }
        const url = isVid ? await uploadVideo(f, setUploadMsg) : await uploadImage(f);
        const alt = (f.name || 'plik').replace(/\.[a-z0-9]+$/i, '').replace(/[[\]]/g, '');
        insertBlock(`![${alt}](${url})`);
      } catch (e) {
        setError(`${f.name || 'Obraz'}: ${e.message}`);
      } finally {
        setUploading((n) => n - 1);
        setUploadMsg('');
      }
    }
  };

  const onPaste = (e) => {
    const files = Array.from(e.clipboardData.files || []).filter((f) => f.type.startsWith('image/'));
    if (files.length) {
      e.preventDefault();
      uploadFiles(files);
    }
  };
  const onDrop = (e) => {
    setDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length) {
      e.preventDefault();
      const ta = taRef.current;
      ta.focus();
      uploadFiles(e.dataTransfer.files);
    }
  };

  // ---------- Podpowiedzi [[ ]] ----------
  const updateAutocomplete = () => {
    const ta = taRef.current;
    if (!ta || ta.selectionStart !== ta.selectionEnd) return setAc(null);
    const pos = ta.selectionStart;
    const m = LINK_QUERY_RE.exec(ta.value.slice(Math.max(0, pos - 64), pos));
    if (!m) return setAc(null);
    const { top, left } = caretCoords(ta, pos);
    setAc((prev) => ({ query: m[1], start: pos - m[1].length, top, left, index: prev && prev.query === m[1] ? prev.index : 0 }));
    return undefined;
  };

  const suggestions = useMemo(() => (ac ? rankTitles(titles, ac.query) : []), [ac, titles]);

  const pickSuggestion = (t) => {
    const ta = taRef.current;
    const pos = ta.selectionStart;
    const closing = ta.value.slice(pos, pos + 2) === ']]' ? '' : ']]';
    // gdy adres strony nie wynika z tytulu (np. start), wstawiamy [[slug|Tytuł]] - wtedy dzialaja tez backlinki
    const text = linkTargetText(t) + closing;
    replaceRange(ac.start, pos, text, ac.start + text.length + (closing ? 0 : 2), ac.start + text.length + (closing ? 0 : 2));
    setAc(null);
  };

  const onKeyDown = (e) => {
    if (ac && suggestions.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const d = e.key === 'ArrowDown' ? 1 : -1;
        setAc((a) => ({ ...a, index: (a.index + d + suggestions.length) % suggestions.length }));
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        pickSuggestion(suggestions[ac.index] || suggestions[0]);
        return;
      }
    }
    if (e.key === 'Escape' && ac) {
      e.preventDefault();
      setAc(null);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      if (e.key === 'b' || e.key === 'B') {
        e.preventDefault();
        wrap('**', '**', 'pogrubienie');
      } else if (e.key === 'i' || e.key === 'I') {
        e.preventDefault();
        wrap('*', '*', 'kursywa');
      } else if (e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        insertWikiLink();
      }
    }
  };

  const discardDraft = () => {
    removeDraft(dKey);
    setDraftInfo(null);
    setTitle(baseline.title);
    setContent(baseline.content);
    setCategories(baseline.categories);
    setInfobox(isNew && !baseline.infobox ? fromPreset(IB_DEFAULT_PRESET) : toEditorForm(baseline.infobox));
    setSummary('');
    if (!isNew) {
      // wracamy do aktualnej wersji z serwera
      api(`/pages/${encodeURIComponent(routeSlug)}`)
        .then((d) => setBaseRev(d.page.rev))
        .catch(() => {});
    }
  };

  const cancel = () => {
    if (!confirmLeave()) return;
    navigate(isNew ? '/wiki' : pagePath(routeSlug));
  };

  if (loadState.status === 'loading') return <Loading />;
  if (loadState.status === 'error') return <Card><Alert severity="error" sx={alertSx}>{loadState.error}</Alert></Card>;

  const toolbar = (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.25, alignItems: 'center', mb: 1, p: 0.5, borderRadius: '12px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(var(--accent-rgb),0.25)' }} role="toolbar" aria-label="Formatowanie">
      <ToolBtn title="Pogrubienie (Ctrl+B)" onClick={() => wrap('**', '**', 'pogrubienie')}><BoldIcon fontSize="small" /></ToolBtn>
      <ToolBtn title="Kursywa (Ctrl+I)" onClick={() => wrap('*', '*', 'kursywa')}><ItalicIcon fontSize="small" /></ToolBtn>
      <ToolBtn title="Przekreślenie" onClick={() => wrap('~~', '~~', 'tekst')}><StrikeIcon fontSize="small" /></ToolBtn>
      <ToolBtn title="Nagłówek H2" onClick={() => prefixLines(() => '## ')}><Typography sx={{ fontWeight: 800, fontSize: '0.85rem' }}>H2</Typography></ToolBtn>
      <ToolBtn title="Nagłówek H3" onClick={() => prefixLines(() => '### ')}><Typography sx={{ fontWeight: 800, fontSize: '0.85rem' }}>H3</Typography></ToolBtn>
      <ToolBtn title="Lista punktowana" onClick={() => prefixLines(() => '- ')}><ListIcon fontSize="small" /></ToolBtn>
      <ToolBtn title="Lista numerowana" onClick={() => prefixLines((i) => `${i + 1}. `)}><NumListIcon fontSize="small" /></ToolBtn>
      <ToolBtn title="Lista zadań" onClick={() => prefixLines(() => '- [ ] ')}><TaskIcon fontSize="small" /></ToolBtn>
      <ToolBtn title="Cytat" onClick={() => prefixLines(() => '> ')}><QuoteIcon fontSize="small" /></ToolBtn>
      <ToolBtn title="Link zewnętrzny" onClick={insertLink}><LinkIcon fontSize="small" /></ToolBtn>
      <ToolBtn title="Link do strony wiki [[ ]] (Ctrl+K)" onClick={insertWikiLink}><Typography sx={{ fontWeight: 800, fontSize: '0.85rem', fontFamily: 'monospace' }}>[[ ]]</Typography></ToolBtn>
      <ToolBtn
        title="Kod"
        onClick={() => {
          const ta = taRef.current;
          const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
          if (sel.includes('\n')) wrap('```\n', '\n```', '');
          else wrap('`', '`', 'kod');
        }}
      >
        <CodeIcon fontSize="small" />
      </ToolBtn>
      <ToolBtn title="Tabela" onClick={() => insertBlock('| Kolumna 1 | Kolumna 2 |\n| --- | --- |\n| tekst | tekst |')}><TableIcon fontSize="small" /></ToolBtn>
      <ToolBtn title="Linia pozioma" onClick={() => insertBlock('---')}><RuleIcon fontSize="small" /></ToolBtn>
      <ToolBtn title="Obraz z dysku" onClick={() => fileRef.current && fileRef.current.click()}><ImageIcon fontSize="small" /></ToolBtn>
      <input ref={fileRef} type="file" hidden multiple accept="image/png,image/jpeg,image/webp,image/gif" onChange={(e) => { uploadFiles(e.target.files); e.target.value = ''; }} aria-label="Wybierz obraz z dysku" />
      <ToolBtn title="Wideo z dysku (MP4/MOV/WebM, do 100 MB – duże zostanie skompresowane)" onClick={() => videoRef.current && videoRef.current.click()}><VideoIcon fontSize="small" /></ToolBtn>
      <input ref={videoRef} type="file" hidden accept="video/mp4,video/webm,video/quicktime" onChange={(e) => { uploadFiles(e.target.files); e.target.value = ''; }} aria-label="Wybierz wideo z dysku" />
      <ToolBtn title="Załącznik (PDF, DOCX, XLSX, PPTX, ODT, ODS, TXT, ZIP; do 20 MB)" onClick={() => attachRef.current && attachRef.current.click()}><AttachIcon fontSize="small" /></ToolBtn>
      <input ref={attachRef} type="file" hidden multiple accept={ATTACH_EXTS.map((x) => `.${x}`).join(',')} onChange={(e) => { uploadFiles(e.target.files); e.target.value = ''; }} aria-label="Wybierz załącznik z dysku" />
      <ToolBtn title="Film z YouTube" onClick={insertYoutube}><YouTubeIcon fontSize="small" /></ToolBtn>
      {uploading > 0 && <Typography sx={{ ml: 1, fontSize: '0.85rem', color: 'var(--gold)' }} role="status">{uploadMsg || 'Wgrywanie pliku…'}</Typography>}
      {!isMobile && (
        <Box component="button" type="button" className="wiki-textbtn" onClick={() => setShowPreview((v) => !v)} sx={{ ml: 'auto', fontSize: '0.85rem' }}>
          {showPreview ? 'Ukryj podgląd' : 'Pokaż podgląd'}
        </Box>
      )}
    </Box>
  );

  const editorBox = (
    <Box sx={{ position: 'relative' }}>
      <textarea
        ref={taRef}
        className={`wiki-editor-area${dragging ? ' dragging' : ''}`}
        value={content}
        onChange={(e) => {
          setContent(e.target.value);
          updateAutocomplete();
        }}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) && updateAutocomplete()}
        onClick={updateAutocomplete}
        onBlur={() => setTimeout(() => setAc(null), 150)}
        onScroll={() => ac && updateAutocomplete()}
        onPaste={onPaste}
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.types || []).includes('Files')) {
            e.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        placeholder={'Pisz w markdownie. **pogrubienie**, *kursywa*, ## Nagłówek, - lista, [[Inna strona]].\nObraz lub wideo: wklej ze schowka albo przeciągnij plik. YouTube: przycisk na pasku.'}
        aria-label="Treść strony (markdown)"
        spellCheck
      />
      {ac && suggestions.length > 0 && (
        <Box
          role="listbox"
          aria-label="Podpowiedzi stron"
          sx={{ ...listPaperSx, position: 'absolute', top: ac.top + 4, left: ac.left + 8, zIndex: 5, minWidth: 220, maxWidth: 320, borderRadius: '10px', py: 0.5 }}
        >
          {suggestions.map((t, i) => (
            <Box
              key={t.slug}
              role="option"
              aria-selected={i === ac.index}
              onMouseDown={(e) => {
                e.preventDefault();
                pickSuggestion(t);
              }}
              sx={{ px: 1.5, py: 0.6, cursor: 'pointer', fontSize: '0.9rem', background: i === ac.index ? 'rgba(var(--accent-rgb),0.22)' : 'transparent', '&:hover': { background: 'rgba(var(--accent-rgb),0.15)' } }}
            >
              {t.title}
            </Box>
          ))}
        </Box>
      )}
      <Typography sx={{ fontSize: '0.78rem', color: content.length > MAX_CONTENT ? 'var(--primary-light)' : 'var(--ink-dim)', mt: 0.5, textAlign: 'right' }}>
        {content.length.toLocaleString('pl-PL')} znaków
      </Typography>
    </Box>
  );

  const preview = (
    <Box sx={{ border: '1px solid rgba(var(--accent-rgb),0.3)', borderRadius: '12px', p: 2, minHeight: '55vh', maxHeight: { md: '75vh' }, overflowY: 'auto', background: 'rgba(0,0,0,0.12)' }} aria-label="Podgląd">
      <Infobox infobox={deferredInfobox} pageTitle={title.trim()} variant="preview" />
      {deferredContent.trim() ? <WikiMarkdown content={deferredContent} /> : !normalizeInfobox(deferredInfobox) && <Typography sx={{ color: 'var(--ink-dim)', fontStyle: 'italic' }}>Podgląd pojawi się tutaj.</Typography>}
      <div style={{ clear: 'both' }} />
    </Box>
  );

  return (
    <Card sx={{ p: { xs: 2, md: 3 } }}>
      <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 2, flexWrap: 'wrap', mb: 2 }}>
        <Typography variant="h4" component="h1" className="gold-text" sx={{ fontSize: { xs: '1.6rem', md: '2rem' } }}>
          {isNew ? 'Nowa strona' : 'Edycja strony'}
        </Typography>
        {!isNew && (
          <Box component={Link} to={pagePath(routeSlug)} sx={linkSx}>
            ← wróć do strony
          </Box>
        )}
      </Box>

      {draftInfo && (
        <Alert severity="info" sx={{ ...alertSx, mb: 2 }} action={<GhostButton size="small" onClick={discardDraft}>Odrzuć szkic</GhostButton>}>
          Przywrócono niezapisany szkic z {fmtDate(draftInfo.savedAt)}.
          {draftInfo.stale && ' Strona została w międzyczasie zmieniona przez kogoś innego – przy zapisie zobaczysz porównanie.'}
        </Alert>
      )}

      <TextField
        label="Tytuł"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        fullWidth
        sx={{ ...fieldSx, mb: 2 }}
        inputProps={{ maxLength: 120 }}
        autoFocus={isNew && !title}
        error={!!slugTaken}
        helperText={
          slugTaken ? (
            <>
              Strona o adresie „{slug}” już istnieje –{' '}
              <Box component={Link} to={`/wiki/edytuj/${encodeURIComponent(slug)}`} sx={linkSx}>edytuj ją</Box> albo zmień tytuł.
            </>
          ) : isNew ? (
            `Adres: /wiki/strona/${slug || '…'}`
          ) : (
            'Zmiana tytułu nie zmienia adresu strony (do tego służy „Zmień nazwę”).'
          )
        }
      />

      <InfoboxEditor
        value={infobox}
        onChange={setInfobox}
        pageTitle={title.trim()}
        open={cardOpen}
        onToggle={setCardOpen}
        onUploading={(d) => setUploading((n) => n + d)}
        onError={setError}
      />

      {toolbar}

      {isMobile ? (
        <>
          <Tabs value={mobileTab} onChange={(e, v) => setMobileTab(v)} sx={{ mb: 1, minHeight: 36, '& .MuiTab-root': { color: 'var(--ink-dim)', minHeight: 36 }, '& .Mui-selected': { color: 'var(--gold) !important' } }} TabIndicatorProps={{ style: { background: 'var(--gold)' } }}>
            <Tab value="edit" label="Edycja" />
            <Tab value="preview" label="Podgląd" />
          </Tabs>
          <Box sx={{ display: mobileTab === 'edit' ? 'block' : 'none' }}>{editorBox}</Box>
          {mobileTab === 'preview' && preview}
        </>
      ) : (
        <Box sx={{ display: 'grid', gridTemplateColumns: showPreview ? 'minmax(0,1fr) minmax(0,1fr)' : '1fr', gap: 2 }}>
          {editorBox}
          {showPreview && preview}
        </Box>
      )}

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 2, mt: 2 }}>
        <Autocomplete
          multiple
          freeSolo
          options={allCats}
          value={categories}
          onChange={(e, v) => {
            const seen = new Set();
            const clean = [];
            v.forEach((c) => {
              const t = String(c).trim().slice(0, 40);
              if (t && !seen.has(t.toLowerCase())) {
                seen.add(t.toLowerCase());
                clean.push(t);
              }
            });
            setCategories(clean.slice(0, 12));
          }}
          filterSelectedOptions
          componentsProps={{ paper: { sx: listPaperSx } }}
          renderInput={(p) => <TextField {...p} label="Kategorie" placeholder={categories.length < 12 ? 'Wpisz i naciśnij Enter' : ''} helperText="Do 12 kategorii" sx={fieldSx} />}
        />
        <TextField label="Opis zmiany (opcjonalnie)" value={summary} onChange={(e) => setSummary(e.target.value)} fullWidth sx={fieldSx} inputProps={{ maxLength: 200 }} helperText="Np. „poprawiłem literówki”, „dodałem zdjęcia z 2025”" />
      </Box>

      {error && <Alert severity="error" sx={{ ...alertSx, mt: 2 }} onClose={() => setError('')} role="alert">{error}</Alert>}

      <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'center', flexWrap: 'wrap', mt: 2.5 }}>
        <GoldButton onClick={() => save()} disabled={saving || !!slugTaken || uploading > 0}>{saving ? 'Zapisywanie…' : 'Zapisz (Ctrl+S)'}</GoldButton>
        <GhostButton onClick={cancel}>Anuluj</GhostButton>
        <Typography sx={{ fontSize: '0.82rem', color: 'var(--ink-dim)', ml: { sm: 'auto' } }} role="status">
          {dirty ? (draftSavedAt ? `Szkic zapisany w przeglądarce o ${new Date(draftSavedAt).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}` : 'Niezapisane zmiany') : 'Brak zmian'}
        </Typography>
      </Box>

      {conflict && (
        <ConflictDialog
          conflict={conflict}
          mine={{ title, content, infobox }}
          busy={saving}
          onClose={() => setConflict(null)}
          onOverwrite={() => save(conflict.current.rev || 0)}
          onTakeTheirs={() => {
            if (!window.confirm('Na pewno porzucić Twoje zmiany? Tej operacji nie można cofnąć.')) return;
            const c = conflict.current;
            const base = { title: c.title || title, content: c.content || '', categories: c.categories || [], infobox: normalizeInfobox(c.infobox) };
            removeDraft(dKey);
            setDraftInfo(null);
            setBaseline(base);
            setTitle(base.title);
            setContent(base.content);
            setCategories(base.categories);
            setInfobox(toEditorForm(base.infobox));
            setBaseRev(c.rev || 0);
            if (isNew && c.rev) setIsNew(false);
            setConflict(null);
          }}
        />
      )}
    </Card>
  );
};

export default Editor;
