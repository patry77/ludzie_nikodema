// Edytor karty wiki (infobox): szablony, tytul, zdjecie (plik / wklejenie / przeciagniecie), podpis,
// pola (dodawanie, usuwanie, kolejnosc strzalkami i przeciaganiem), podpowiedzi nazw i [[ ]] w wartosciach.
import React, { useMemo, useRef, useState } from 'react';
import { Autocomplete, Box, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, TextField, Tooltip, Typography } from '@mui/material';
import {
  Add as AddIcon,
  ArrowDownward as DownIcon,
  ArrowUpward as UpIcon,
  Close as CloseIcon,
  DragIndicator as DragIcon,
  ExpandLess as ExpandLessIcon,
  ExpandMore as ExpandMoreIcon,
} from '@mui/icons-material';
import { uploadImage } from './wikiApi';
import { useWikiData } from './wikiData';
import {
  applyPresetKeeping,
  filledFields,
  fromPreset,
  hasTypedData,
  IB_LABEL_SUGGESTIONS,
  IB_MAX_CAPTION,
  IB_MAX_FIELDS,
  IB_MAX_LABEL,
  IB_MAX_TITLE,
  IB_MAX_VALUE,
  IB_PRESETS,
  LINK_QUERY_RE,
  linkTargetText,
  matchPreset,
  newField,
  normalizeInfobox,
  rankTitles,
} from './infoboxModel';
import { dialogProps, fieldSx, GhostButton, GoldButton, listPaperSx } from './wikiUi';

const FIELD_MIME = 'application/x-wiki-ib-field';
const plural = (n) => (n === 1 ? 'pole' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'pola' : 'pól');
const smallFieldSx = { ...fieldSx, '& .MuiInputBase-root': { ...fieldSx['& .MuiInputBase-root'], fontSize: '0.92rem' } };

const IconBtn = ({ title, onClick, disabled, children }) => (
  <Tooltip title={title}>
    <span>
      <IconButton
        size="small"
        onClick={onClick}
        disabled={disabled}
        aria-label={title}
        sx={{ color: 'var(--ink)', borderRadius: '8px', '&:hover': { background: 'rgba(255,255,255,0.1)' }, '&.Mui-disabled': { color: 'rgba(246,239,224,0.3)' } }}
      >
        {children}
      </IconButton>
    </span>
  </Tooltip>
);

// Wartosc pola: wielowierszowe pole z podpowiedziami [[ ]] (lista pod polem)
const LinkValueField = ({ value, onChange, label, titles }) => {
  const ref = useRef(null);
  const [ac, setAc] = useState(null); // { query, start, index }

  const update = () => {
    const ta = ref.current;
    if (!ta || ta.selectionStart !== ta.selectionEnd) return setAc(null);
    const pos = ta.selectionStart;
    const m = LINK_QUERY_RE.exec(ta.value.slice(Math.max(0, pos - 64), pos));
    if (!m) return setAc(null);
    setAc((prev) => ({ query: m[1], start: pos - m[1].length, index: prev && prev.query === m[1] ? prev.index : 0 }));
    return undefined;
  };

  const suggestions = useMemo(() => (ac ? rankTitles(titles, ac.query) : []), [ac, titles]);

  const pick = (t) => {
    const ta = ref.current;
    if (!ta || !ac) return;
    const pos = ta.selectionStart;
    const closing = ta.value.slice(pos, pos + 2) === ']]' ? '' : ']]';
    const text = linkTargetText(t) + closing;
    const next = (ta.value.slice(0, ac.start) + text + ta.value.slice(pos)).slice(0, IB_MAX_VALUE);
    const caret = ac.start + text.length + (closing ? 0 : 2);
    onChange(next);
    setAc(null);
    requestAnimationFrame(() => {
      if (!ref.current) return;
      ref.current.focus();
      ref.current.setSelectionRange(caret, caret);
    });
  };

  const onKeyDown = (e) => {
    if (!ac || !suggestions.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const d = e.key === 'ArrowDown' ? 1 : -1;
      setAc((a) => ({ ...a, index: (a.index + d + suggestions.length) % suggestions.length }));
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      pick(suggestions[ac.index] || suggestions[0]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setAc(null);
    }
  };

  return (
    <Box sx={{ position: 'relative', minWidth: 0 }}>
      <TextField
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          update();
        }}
        inputRef={ref}
        multiline
        minRows={1}
        maxRows={6}
        size="small"
        fullWidth
        placeholder="Wartość – np. [[Babcia Zosia]], **pogrubienie**"
        inputProps={{ maxLength: IB_MAX_VALUE, 'aria-label': `Wartość pola ${label || 'bez nazwy'}`, onKeyDown, onClick: update, onKeyUp: (e) => ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) && update() }}
        onBlur={() => setTimeout(() => setAc(null), 150)}
        sx={smallFieldSx}
      />
      {ac && suggestions.length > 0 && (
        <Box role="listbox" aria-label="Podpowiedzi stron" sx={{ ...listPaperSx, position: 'absolute', top: '100%', left: 0, mt: 0.5, zIndex: 6, minWidth: 220, maxWidth: 320, borderRadius: '10px', py: 0.5 }}>
          {suggestions.map((t, i) => (
            <Box
              key={t.slug}
              role="option"
              aria-selected={i === ac.index}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(t);
              }}
              sx={{ px: 1.5, py: 0.6, cursor: 'pointer', fontSize: '0.9rem', background: i === ac.index ? 'rgba(var(--accent-rgb),0.22)' : 'transparent', '&:hover': { background: 'rgba(var(--accent-rgb),0.15)' } }}
            >
              {t.title}
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
};

const PresetChip = ({ active, children, onClick }) => (
  <Box
    component="button"
    type="button"
    onClick={onClick}
    aria-pressed={active}
    sx={{
      font: 'inherit',
      fontSize: '0.85rem',
      cursor: 'pointer',
      borderRadius: '999px',
      px: 1.4,
      py: 0.45,
      border: '1px solid',
      borderColor: active ? 'var(--gold)' : 'rgba(var(--accent-rgb),0.45)',
      color: active ? '#1a1205' : 'var(--ink)',
      fontWeight: active ? 700 : 500,
      background: active ? 'linear-gradient(120deg, var(--gold-light), var(--gold) 55%, var(--gold-deep))' : 'rgba(255,255,255,0.05)',
      '&:hover': { borderColor: 'var(--gold)', background: active ? undefined : 'rgba(255,255,255,0.1)' },
    }}
  >
    {children}
  </Box>
);

/**
 * value: stan karty edytora ({ title, image, imageCaption, fields: [{id,label,value}] }) albo null (bez karty)
 * onChange: setter stanu (przyjmuje tez funkcje); onUploading(+1/-1); onError(tekst)
 */
const InfoboxEditor = ({ value, onChange, pageTitle, open, onToggle, onUploading, onError }) => {
  const { titles } = useWikiData();
  const [pending, setPending] = useState(null); // klucz szablonu czekajacy na potwierdzenie
  const [imgDrag, setImgDrag] = useState(false);
  const [dragId, setDragId] = useState(null);
  const [overId, setOverId] = useState(null);
  const [busyImg, setBusyImg] = useState(false);
  const fileRef = useRef(null);
  const rowRefs = useRef({});

  const form = value;
  const active = matchPreset(form);
  const update = (fn) => onChange((prev) => (prev ? fn(prev) : prev));
  const setField = (id, patch) => update((f) => ({ ...f, fields: f.fields.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));
  const move = (from, to) =>
    update((f) => {
      if (to < 0 || to >= f.fields.length || from === to) return f;
      const fields = f.fields.slice();
      const [x] = fields.splice(from, 1);
      fields.splice(to, 0, x);
      return { ...f, fields };
    });

  const choosePreset = (key) => {
    if (key === active && key !== 'pusta') return;
    if (!hasTypedData(form)) {
      onChange(fromPreset(key));
      if (key !== 'brak' && !open) onToggle(true);
      return;
    }
    setPending(key);
  };

  const setImageFromFiles = async (files) => {
    const img = Array.from(files || []).find((f) => f.type.startsWith('image/'));
    if (!img) return;
    onError('');
    setBusyImg(true);
    onUploading(1);
    try {
      const url = await uploadImage(img);
      update((f) => ({ ...f, image: url }));
    } catch (e) {
      onError(`${img.name || 'Zdjęcie karty'}: ${e.message}`);
    } finally {
      setBusyImg(false);
      onUploading(-1);
    }
  };

  // Wklejenie obrazu w dowolnym miejscu panelu karty = zdjecie karty
  const onPanelPaste = (e) => {
    if (!form) return;
    const files = Array.from(e.clipboardData.files || []).filter((f) => f.type.startsWith('image/'));
    if (files.length) {
      e.preventDefault();
      setImageFromFiles(files);
    }
  };

  const isFileDrag = (e) => Array.from(e.dataTransfer.types || []).includes('Files');
  const isFieldDrag = (e) => Array.from(e.dataTransfer.types || []).includes(FIELD_MIME);

  const saved = normalizeInfobox(form);
  const filledCount = form ? form.fields.filter((f) => f.value.trim()).length : 0;
  const summaryText = !form
    ? 'bez karty'
    : `${form.fields.length} ${plural(form.fields.length)}, wypełnione:${filledCount}${form.image ? ', ze zdjęciem' : ''}${saved ? '' : ' · pusta karta nie zostanie zapisana'}`;
  const usedLabels = new Set(form ? form.fields.map((f) => f.label.trim().toLowerCase()) : []);
  const pendingPreset = pending && IB_PRESETS.find((p) => p.key === pending);
  const filled = filledFields(form);

  return (
    <Box
      component="section"
      aria-label="Karta wiki"
      onPaste={onPanelPaste}
      sx={{ mb: 2, borderRadius: '14px', border: '1px solid rgba(var(--accent-rgb),0.35)', background: 'rgba(0,0,0,0.16)' }}
    >
      <Box
        component="button"
        type="button"
        onClick={() => onToggle(!open)}
        aria-expanded={open}
        sx={{ all: 'unset', boxSizing: 'border-box', width: '100%', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', px: 1.5, py: 1, borderRadius: '14px', '&:hover': { background: 'rgba(255,255,255,0.04)' }, '&:focus-visible': { outline: '2px solid var(--gold)', outlineOffset: 2 } }}
      >
        {open ? <ExpandLessIcon sx={{ color: 'var(--gold)' }} /> : <ExpandMoreIcon sx={{ color: 'var(--gold)' }} />}
        <Typography component="span" sx={{ fontWeight: 700, color: 'var(--gold)' }}>Karta</Typography>
        <Typography component="span" sx={{ color: 'var(--ink-dim)', fontSize: '0.85rem' }}>{summaryText}</Typography>
      </Box>

      {open && (
        <Box sx={{ px: { xs: 1.25, sm: 2 }, pb: 2 }}>
          <Typography sx={{ color: 'var(--ink-dim)', fontSize: '0.85rem', mb: 1 }}>
            Karta to ramka z najważniejszymi informacjami po prawej stronie artykułu. Puste pola nie są pokazywane.
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, alignItems: 'center', mb: 2 }} role="group" aria-label="Szablon karty">
            <Typography component="span" sx={{ fontSize: '0.85rem', color: 'var(--ink-dim)', mr: 0.5 }}>Szablon:</Typography>
            {IB_PRESETS.map((p) => (
              <PresetChip key={p.key} active={active === p.key} onClick={() => choosePreset(p.key)}>
                {p.label}
              </PresetChip>
            ))}
          </Box>

          {!form ? (
            <Typography sx={{ color: 'var(--ink-dim)', fontStyle: 'italic' }}>Ta strona nie ma karty. Wybierz szablon powyżej, żeby ją dodać.</Typography>
          ) : (
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '250px minmax(0,1fr)' }, gap: 2, alignItems: 'start' }}>
              {/* Lewa kolumna: tytul, zdjecie, podpis */}
              <Box sx={{ display: 'grid', gap: 1.5, minWidth: 0 }}>
                <TextField
                  label="Tytuł karty (opcjonalnie)"
                  value={form.title}
                  onChange={(e) => update((f) => ({ ...f, title: e.target.value }))}
                  placeholder={pageTitle || 'jak tytuł strony'}
                  InputLabelProps={{ shrink: true }}
                  size="small"
                  fullWidth
                  inputProps={{ maxLength: IB_MAX_TITLE }}
                  sx={smallFieldSx}
                />
                <Box
                  tabIndex={0}
                  role="button"
                  aria-label={form.image ? 'Zdjęcie karty – kliknij, żeby zmienić, albo wklej nowe' : 'Dodaj zdjęcie karty – kliknij, wklej (Ctrl+V) albo przeciągnij plik'}
                  className={`wiki-ib-drop${imgDrag ? ' dragging' : ''}`}
                  onClick={() => fileRef.current && fileRef.current.click()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      if (fileRef.current) fileRef.current.click();
                    }
                  }}
                  onDragOver={(e) => {
                    if (isFileDrag(e)) {
                      e.preventDefault();
                      setImgDrag(true);
                    }
                  }}
                  onDragLeave={() => setImgDrag(false)}
                  onDrop={(e) => {
                    setImgDrag(false);
                    if (e.dataTransfer.files && e.dataTransfer.files.length) {
                      e.preventDefault();
                      setImageFromFiles(e.dataTransfer.files);
                    }
                  }}
                >
                  {form.image ? (
                    <img src={form.image} alt="Podgląd zdjęcia karty" />
                  ) : (
                    <span>{busyImg ? 'Wgrywanie…' : <>🖼️ Przeciągnij zdjęcie, wklej je (Ctrl+V)<br />albo kliknij, żeby wybrać z dysku</>}</span>
                  )}
                </Box>
                <input
                  ref={fileRef}
                  type="file"
                  hidden
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  aria-label="Wybierz zdjęcie karty z dysku"
                  onChange={(e) => {
                    setImageFromFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
                {form.image && (
                  <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                    <GhostButton size="small" onClick={() => fileRef.current && fileRef.current.click()} disabled={busyImg}>{busyImg ? 'Wgrywanie…' : 'Zmień zdjęcie'}</GhostButton>
                    <GhostButton size="small" onClick={() => update((f) => ({ ...f, image: '' }))}>Usuń zdjęcie</GhostButton>
                  </Box>
                )}
                <TextField
                  label="Podpis zdjęcia (opcjonalnie)"
                  value={form.imageCaption}
                  onChange={(e) => update((f) => ({ ...f, imageCaption: e.target.value }))}
                  size="small"
                  fullWidth
                  multiline
                  maxRows={3}
                  inputProps={{ maxLength: IB_MAX_CAPTION }}
                  sx={smallFieldSx}
                />
              </Box>

              {/* Prawa kolumna: pola */}
              <Box sx={{ minWidth: 0 }}>
                {form.fields.length === 0 && (
                  <Typography sx={{ color: 'var(--ink-dim)', fontStyle: 'italic', mb: 1 }}>Brak pól – dodaj pierwsze przyciskiem poniżej.</Typography>
                )}
                <Box component="ol" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1 }} aria-label="Pola karty">
                  {form.fields.map((f, i) => (
                    <Box
                      component="li"
                      key={f.id}
                      ref={(el) => {
                        rowRefs.current[f.id] = el;
                      }}
                      onDragOver={(e) => {
                        if (dragId && isFieldDrag(e)) {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                          if (overId !== f.id) setOverId(f.id);
                        }
                      }}
                      onDrop={(e) => {
                        if (!dragId || !isFieldDrag(e)) return;
                        e.preventDefault();
                        const from = form.fields.findIndex((x) => x.id === dragId);
                        move(from, i);
                        setDragId(null);
                        setOverId(null);
                      }}
                      className={`wiki-ib-row${dragId === f.id ? ' dragging' : ''}${overId === f.id && dragId && dragId !== f.id ? ' over' : ''}`}
                      sx={{
                        display: 'grid',
                        gridTemplateColumns: { xs: 'auto minmax(0,1fr) auto', sm: 'auto minmax(110px,190px) minmax(0,1fr) auto' },
                        gridTemplateAreas: { xs: '"h l b" ". v v"', sm: '"h l v b"' },
                        gap: { xs: 0.75, sm: 1 },
                        alignItems: 'start',
                      }}
                    >
                      <Box
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData(FIELD_MIME, f.id);
                          e.dataTransfer.effectAllowed = 'move';
                          const row = rowRefs.current[f.id];
                          if (row && e.dataTransfer.setDragImage) e.dataTransfer.setDragImage(row, 16, 16);
                          setDragId(f.id);
                        }}
                        onDragEnd={() => {
                          setDragId(null);
                          setOverId(null);
                        }}
                        title="Przeciągnij, żeby zmienić kolejność"
                        aria-hidden="true"
                        sx={{ gridArea: 'h', cursor: 'grab', color: 'var(--ink-dim)', display: 'flex', alignItems: 'center', pt: 0.9, '&:hover': { color: 'var(--gold)' } }}
                      >
                        <DragIcon fontSize="small" />
                      </Box>
                      <Box sx={{ gridArea: 'l', minWidth: 0 }}>
                        <Autocomplete
                          freeSolo
                          size="small"
                          options={IB_LABEL_SUGGESTIONS.filter((l) => !usedLabels.has(l.toLowerCase()) || l.toLowerCase() === f.label.trim().toLowerCase())}
                          value={f.label || null}
                          inputValue={f.label}
                          onChange={(e, v) => setField(f.id, { label: String(v || '').slice(0, IB_MAX_LABEL) })}
                          onInputChange={(e, v, reason) => reason !== 'reset' && setField(f.id, { label: v.slice(0, IB_MAX_LABEL) })}
                          componentsProps={{ paper: { sx: listPaperSx } }}
                          renderInput={(p) => (
                            <TextField
                              {...p}
                              placeholder="Nazwa pola"
                              inputProps={{ ...p.inputProps, maxLength: IB_MAX_LABEL, 'aria-label': `Nazwa pola ${i + 1}` }}
                              sx={{ ...smallFieldSx, '& .MuiInputBase-root': { ...smallFieldSx['& .MuiInputBase-root'], fontWeight: 600 } }}
                            />
                          )}
                        />
                      </Box>
                      <Box sx={{ gridArea: 'v', minWidth: 0 }}>
                        <LinkValueField value={f.value} label={f.label} titles={titles} onChange={(v) => setField(f.id, { value: v })} />
                      </Box>
                      <Box sx={{ gridArea: 'b', display: 'flex', alignItems: 'center', pt: 0.25 }}>
                        <IconBtn title="Przesuń w górę" onClick={() => move(i, i - 1)} disabled={i === 0}><UpIcon fontSize="small" /></IconBtn>
                        <IconBtn title="Przesuń w dół" onClick={() => move(i, i + 1)} disabled={i === form.fields.length - 1}><DownIcon fontSize="small" /></IconBtn>
                        <IconBtn title={`Usuń pole ${f.label || ''}`.trim()} onClick={() => update((x) => ({ ...x, fields: x.fields.filter((y) => y.id !== f.id) }))}><CloseIcon fontSize="small" /></IconBtn>
                      </Box>
                    </Box>
                  ))}
                </Box>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mt: 1.5, flexWrap: 'wrap' }}>
                  <GhostButton size="small" startIcon={<AddIcon />} disabled={form.fields.length >= IB_MAX_FIELDS} onClick={() => update((x) => ({ ...x, fields: [...x.fields, newField()] }))}>
                    Dodaj pole
                  </GhostButton>
                  <Typography sx={{ color: 'var(--ink-dim)', fontSize: '0.8rem' }}>
                    {form.fields.length}/{IB_MAX_FIELDS} · w wartościach działa [[link]] i **pogrubienie**
                  </Typography>
                </Box>
              </Box>
            </Box>
          )}
        </Box>
      )}

      <Dialog open={!!pending} onClose={() => setPending(null)} maxWidth="sm" fullWidth {...dialogProps}>
        <DialogTitle sx={{ fontFamily: 'var(--font-display)' }}>
          {pending === 'brak' ? 'Usunąć kartę?' : `Zmienić szablon na „${pendingPreset ? pendingPreset.label : ''}”?`}
        </DialogTitle>
        <DialogContent>
          {pending === 'brak' ? (
            <Typography sx={{ color: 'var(--ink-dim)' }}>
              Karta ma wpisane dane{filled.length ? ` (${filled.map((f) => f.label || 'bez nazwy').join(', ')})` : ''}{form && form.image ? ' i zdjęcie' : ''}. Po zapisaniu strony zostaną tylko w historii.
            </Typography>
          ) : (
            <Typography sx={{ color: 'var(--ink-dim)' }}>
              {filled.length ? <>Masz wypełnione pola: <strong style={{ color: 'var(--ink)' }}>{filled.map((f) => f.label || 'bez nazwy').join(', ')}</strong>. </> : 'Karta ma wpisany tytuł, podpis lub zdjęcie. '}
              Zachować wpisane wartości? Pola o tych samych nazwach zachowają wartości, a pozostałe wypełnione pola zostaną dopisane na końcu karty.
            </Typography>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, flexWrap: 'wrap', gap: 1 }}>
          <GhostButton onClick={() => setPending(null)}>Anuluj</GhostButton>
          {pending === 'brak' ? (
            <GoldButton
              onClick={() => {
                onChange(null);
                setPending(null);
              }}
            >
              Usuń kartę
            </GoldButton>
          ) : (
            <>
              <GhostButton
                onClick={() => {
                  onChange(fromPreset(pending));
                  setPending(null);
                }}
              >
                Nie, wyczyść kartę
              </GhostButton>
              <GoldButton
                autoFocus
                onClick={() => {
                  onChange(applyPresetKeeping(form, pending));
                  setPending(null);
                }}
              >
                Zachowaj wartości
              </GoldButton>
            </>
          )}
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default InfoboxEditor;
