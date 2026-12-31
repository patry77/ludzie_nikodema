import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, TextField, Typography } from '@mui/material';
import { api } from './quizApi';

// Reczny wybor konkretnych pytan z dowolnych baz (wbudowanych i wlasnych).
// mode: 'all' | 'abcd' (Kahoot) | 'plain' (Najslabsze ogniwo) - pokazujemy tylko pytania pasujace do gry.
const PAGE = 1000;
const fieldSx = {
  '& .MuiOutlinedInput-root': { color: 'var(--ink)', background: 'rgba(255,255,255,0.06)', borderRadius: '12px', '& fieldset': { borderColor: 'rgba(var(--accent-rgb),0.35)' } },
  '& .MuiInputLabel-root': { color: 'var(--ink-dim)' },
  '& .MuiSvgIcon-root': { color: 'var(--ink)' },
};

const sourceOf = (q) => (q.builtin === 'sample' ? 'sample' : q.builtin === 'music' ? 'music' : q.bank ? `bank:${q.bank}` : 'bank');
const sourceLabel = (v) => (v === 'sample' ? 'Wbudowana – wiedza ogólna' : v === 'music' ? 'Wbudowana – muzyczna' : v === 'bank' ? 'Moje pytania z formularza' : `Baza „${v.slice(5)}”`);
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l');

const QuestionPickerDialog = ({ open, onClose, mode = 'all', initial = [], onApply }) => {
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [chosen, setChosen] = useState(() => new Set(initial));
  const [search, setSearch] = useState('');
  const [source, setSource] = useState('all');
  const [shown, setShown] = useState(PAGE);

  useEffect(() => {
    if (!open) return;
    setChosen(new Set(initial));
    setSearch('');
    setSource('all');
    setShown(PAGE);
    if (list) return;
    (async () => {
      const res = await api('/games/question-pick', { admin: true });
      if (res.ok) setList(res.data.questions || []);
      else setError(res.data.error || 'Nie udało się pobrać pytań');
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const eligible = useMemo(() => (list || []).filter((q) => (mode === 'abcd' ? q.abcd : mode === 'plain' ? q.plain : true)), [list, mode]);
  const sources = useMemo(() => [...new Set(eligible.map(sourceOf))], [eligible]);
  const visible = useMemo(() => {
    const s = norm(search);
    return eligible.filter((q) => (source === 'all' || sourceOf(q) === source) && (!s || norm(q.pytanie).includes(s) || norm(q.kategoria).includes(s)));
  }, [eligible, search, source]);

  const toggle = (id) =>
    setChosen((c) => {
      const n = new Set(c);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const addVisible = () => setChosen((c) => new Set([...c, ...visible.slice(0, 1000).map((q) => q.id)]));

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth scroll="paper">
      <DialogTitle sx={{ fontWeight: 800 }}>Wybierz pytania do gry</DialogTitle>
      <DialogContent dividers>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        {!list && !error && <Typography>Ładowanie pytań…</Typography>}
        {list && (
          <>
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '2fr 1fr' }, gap: 1.5, mb: 1.5 }}>
              <TextField size="small" label="Szukaj w pytaniach" value={search} onChange={(e) => { setSearch(e.target.value); setShown(PAGE); }} />
              <TextField size="small" select label="Baza" value={source} onChange={(e) => { setSource(e.target.value); setShown(PAGE); }}>
                <MenuItem value="all">Wszystkie bazy</MenuItem>
                {sources.map((s) => <MenuItem key={s} value={s}>{sourceLabel(s)}</MenuItem>)}
              </TextField>
            </Box>
            <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', mb: 1 }}>
              <Button size="small" onClick={addVisible} disabled={!visible.length}>Zaznacz widoczne ({Math.min(visible.length, 1000)})</Button>
              <Button size="small" onClick={() => setChosen(new Set())} disabled={!chosen.size}>Odznacz wszystkie</Button>
              <Typography variant="body2" sx={{ ml: 'auto', fontWeight: 700 }}>Wybrano: {chosen.size} · pasujących pytań: {visible.length}</Typography>
            </Box>
            <Box sx={{ display: 'grid', gap: 0.5 }}>
              {visible.slice(0, shown).map((q) => (
                <Box key={q.id} component="label" sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5, p: 0.75, borderRadius: '10px', cursor: 'pointer', background: chosen.has(q.id) ? 'rgba(25,118,210,0.12)' : 'transparent', '&:hover': { background: 'rgba(128,128,128,0.12)' } }}>
                  <Checkbox size="small" checked={chosen.has(q.id)} onChange={() => toggle(q.id)} sx={{ p: 0.5 }} />
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="body2" sx={{ lineHeight: 1.4 }}>{q.pytanie}</Typography>
                    <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                      {sourceLabel(sourceOf(q))} · {q.typ === 'abcd' ? 'ABCD' : 'otwarte'}{q.media ? ` · ${q.media}` : ''}{q.inside ? ' · inside' : ''}{q.kategoria ? ` · ${q.kategoria}` : ''}
                    </Typography>
                  </Box>
                </Box>
              ))}
              {visible.length > shown && <Button onClick={() => setShown((n) => n + PAGE)}>Pokaż więcej ({visible.length - shown})</Button>}
              {!visible.length && <Typography sx={{ color: 'text.secondary', py: 2 }}>Brak pytań pasujących do filtrów.</Typography>}
            </Box>
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} color="inherit">Anuluj</Button>
        <Button variant="contained" onClick={() => onApply([...chosen])}>Użyj wybranych ({chosen.size})</Button>
      </DialogActions>
    </Dialog>
  );
};

export default QuestionPickerDialog;
