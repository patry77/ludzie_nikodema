import React, { useCallback, useEffect, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Alert, Box, Button, Chip, Container, MenuItem, Stack, TextField, Typography } from '@mui/material';
import StageBackdrop from '../quiz/StageBackdrop';
import MarqueeSign from '../quiz/MarqueeSign';

const API_URL = process.env.REACT_APP_API_URL || '/api';
const LETTERS = ['a', 'b', 'c', 'd'];
const chipSx = { background: 'var(--gold)', color: '#1a1205', fontWeight: 700 };
const MEDIA_LABEL = { muzyka: '🎵 muzyka', wideo: '🎬 wideo', zdjecie: '📷 zdjęcie' };

// "1:23" / "83" -> sekundy; puste = 0; blad = NaN
const parseTime = (v) => {
  const s = String(v ?? '').trim();
  if (!s) return 0;
  if (!/^\d+(:\d{1,2}){0,2}$/.test(s)) return NaN;
  return s.split(':').reduce((acc, p) => acc * 60 + Number(p), 0);
};

const fmtDate = (iso) => {
  try {
    return iso ? new Date(iso).toLocaleString('pl-PL', { dateStyle: 'medium', timeStyle: 'short' }) : '';
  } catch (e) {
    return '';
  }
};

// Formularz edycji jednego pytania (typ i rodzaj multimediow sie nie zmieniaja)
const EditForm = ({ q, categories, onSaved, onCancel }) => {
  const ownFile = typeof q.link === 'string' && q.link.startsWith('/api/media/');
  const [f, setF] = useState({
    pytanie: q.pytanie || '',
    odp_a: q.odp_a || '',
    odp_b: q.odp_b || '',
    odp_c: q.odp_c || '',
    odp_d: q.odp_d || '',
    poprawna_odpowiedz: q.poprawna_odpowiedz || '',
    kategoria: q.kategoria || '',
    link: ownFile ? '' : q.link || '',
    start: q.start ? String(q.start) : '',
    end: q.end ? String(q.end) : '',
    inside: !!q.inside,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  const save = async (e) => {
    e.preventDefault();
    const body = { pytanie: f.pytanie.trim(), kategoria: f.kategoria.trim(), inside: f.inside };
    if (q.typ === 'abcd') {
      LETTERS.forEach((l) => {
        body[`odp_${l}`] = f[`odp_${l}`].trim();
      });
    }
    body.poprawna_odpowiedz = f.poprawna_odpowiedz.trim();
    if (q.media) {
      body.media = q.media;
      if (!ownFile) body.link = f.link.trim();
      if (q.media !== 'zdjecie') {
        const st = parseTime(f.start);
        const en = parseTime(f.end);
        if (Number.isNaN(st) || Number.isNaN(en)) return setError('Czas początku i końca wpisz jako m:ss (np. 1:25) lub w sekundach.');
        body.start = st;
        body.end = en;
      }
    }
    setSaving(true);
    setError('');
    try {
      const res = await fetch(`${API_URL}/questions/mine/${encodeURIComponent(q.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Nie udało się zapisać zmian.');
      onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Box
      component="form"
      onSubmit={save}
      noValidate
      sx={{
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        mt: 2,
        // ciemna karta: jasny tekst, etykiety i ramki pol (inaczej tekst zlewa sie z tlem)
        '& .MuiInputBase-root, & .MuiSelect-icon': { color: '#fff' },
        '& .MuiInputLabel-root': { color: 'rgba(255,255,255,0.75)' },
        '& .MuiInputLabel-root.Mui-focused': { color: 'var(--gold-light)' },
        '& .MuiOutlinedInput-notchedOutline': { borderColor: 'rgba(255,255,255,0.45)' },
        '& .MuiOutlinedInput-root:hover .MuiOutlinedInput-notchedOutline': { borderColor: '#fff' },
        '& .MuiOutlinedInput-root.Mui-focused .MuiOutlinedInput-notchedOutline': { borderColor: 'var(--gold-light)' },
        '& .MuiButton-root.MuiButton-text': { color: '#fff' },
        '& .MuiButton-contained': { background: 'linear-gradient(180deg, var(--gold-light), var(--gold-deep))', color: '#1a1205', fontWeight: 800 },
      }}
    >
      <TextField label="Treść pytania" value={f.pytanie} onChange={set('pytanie')} multiline minRows={2} inputProps={{ maxLength: 500 }} fullWidth />
      {q.typ === 'abcd' ? (
        <>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 1.5 }}>
            {LETTERS.map((l) => (
              <TextField key={l} label={`Odpowiedź ${l.toUpperCase()}`} value={f[`odp_${l}`]} onChange={set(`odp_${l}`)} inputProps={{ maxLength: 200 }} />
            ))}
          </Box>
          <TextField select label="Poprawna odpowiedź" value={f.poprawna_odpowiedz} onChange={set('poprawna_odpowiedz')}>
            {LETTERS.map((l) => (
              <MenuItem key={l} value={l}>
                {l.toUpperCase()}
              </MenuItem>
            ))}
          </TextField>
        </>
      ) : (
        <TextField label="Poprawna odpowiedź" value={f.poprawna_odpowiedz} onChange={set('poprawna_odpowiedz')} inputProps={{ maxLength: 200 }} />
      )}
      <TextField
        label="Kategoria (opcjonalnie)"
        value={f.kategoria}
        onChange={set('kategoria')}
        inputProps={{ maxLength: 40, list: 'moje-kategorie' }}
      />
      <datalist id="moje-kategorie">
        {categories.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      {q.media && !ownFile && <TextField label="Link do multimediów" value={f.link} onChange={set('link')} inputProps={{ maxLength: 300 }} />}
      {q.media && ownFile && <Typography variant="body2" sx={{ color: 'rgba(255,255,255,0.8)' }}>Multimedia: wgrany plik (aby go zmienić, dodaj nowe pytanie).</Typography>}
      {q.media && q.media !== 'zdjecie' && (
        <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1.5 }}>
          <TextField label="Fragment od" value={f.start} onChange={set('start')} placeholder="np. 1:25" inputProps={{ maxLength: 9 }} />
          <TextField label="Fragment do" value={f.end} onChange={set('end')} placeholder="np. 1:45" inputProps={{ maxLength: 9 }} />
        </Box>
      )}
      <Box component="label" sx={{ display: 'flex', alignItems: 'center', gap: 1, cursor: 'pointer' }}>
        <input type="checkbox" checked={f.inside} onChange={(e) => setF((x) => ({ ...x, inside: e.target.checked }))} />
        <Typography variant="body2" sx={{ color: '#fff' }}>Tylko dla paczki znajomych (inside)</Typography>
      </Box>
      {error && <Alert severity="error">{error}</Alert>}
      <Stack direction="row" spacing={1.5}>
        <Button type="submit" variant="contained" disabled={saving}>
          {saving ? 'Zapisywanie…' : 'Zapisz zmiany'}
        </Button>
        <Button type="button" onClick={onCancel} disabled={saving} sx={{ color: '#fff' }}>
          Anuluj
        </Button>
      </Stack>
    </Box>
  );
};

// /teleturniej/moje - pytania dodane z zalogowanego konta wiki: podglad i edycja
const MyQuestionsPage = () => {
  const [state, setState] = useState({ loading: true, questions: [], error: '', needLogin: false });
  const [editing, setEditing] = useState('');
  const [saved, setSaved] = useState(false);
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API_URL}/questions/mine`, { credentials: 'same-origin', cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) return setState({ loading: false, questions: [], error: '', needLogin: true });
      if (!res.ok) throw new Error(data.error || 'Nie udało się wczytać pytań.');
      setState({ loading: false, questions: data.questions || [], error: '', needLogin: false });
    } catch (e) {
      setState({ loading: false, questions: [], error: e.message, needLogin: false });
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const remove = async (q) => {
    if (!window.confirm(`Usunąć to pytanie na stałe?

${q.pytanie}`)) return;
    setSaved(false);
    try {
      const res = await fetch(`${API_URL}/questions/mine/${encodeURIComponent(q.id)}`, { method: 'DELETE', credentials: 'same-origin' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Nie udało się usunąć pytania.');
      setNotice('Pytanie usunięte.');
      load();
    } catch (e) {
      setState((s) => ({ ...s, error: e.message }));
    }
  };

  const categories = [...new Set(state.questions.map((q) => q.kategoria).filter(Boolean))];

  return (
    <Box sx={{ position: 'relative', minHeight: 'calc(100vh - 60px)' }}>
      <StageBackdrop variant="soft" />
      <Container maxWidth="md" sx={{ position: 'relative', zIndex: 20, py: { xs: 4, md: 6 } }}>
        <MarqueeSign kicker="📝 Twoje pytania 📝" title="MOJE PYTANIA" sx={{ mb: { xs: 3, md: 4 } }} />
        <Box sx={{ display: 'flex', gap: 1.5, mb: 3, flexWrap: 'wrap' }}>
          <Button component={RouterLink} to="/teleturniej" variant="outlined" sx={{ color: '#fff', borderColor: 'rgba(255,255,255,0.6)', background: 'rgba(5,15,70,0.7)' }}>
            ← Dodaj nowe pytanie
          </Button>
        </Box>

        {state.loading && <Typography sx={{ color: '#fff' }}>Wczytywanie…</Typography>}
        {state.error && <Alert severity="error">{state.error}</Alert>}
        {state.needLogin && (
          <Alert severity="info">
            Aby zobaczyć i edytować swoje pytania, zaloguj się na swoje konto w{' '}
            <RouterLink to="/wiki" style={{ color: 'inherit', fontWeight: 700 }}>
              wiki
            </RouterLink>
            , a potem wróć tutaj. Pytania dodane po zalogowaniu zapisują się na Twoim koncie (starsze, dodane anonimowo, nie są do niego przypisane).
          </Alert>
        )}
        {saved && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setSaved(false)}>Zmiany zapisane.</Alert>}
        {notice && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice('')}>{notice}</Alert>}
        {!state.loading && !state.needLogin && !state.error && state.questions.length === 0 && (
          <Alert severity="info">Nie masz jeszcze pytań przypisanych do konta. Dodaj pytanie, będąc zalogowanym w wiki, a pojawi się tutaj.</Alert>
        )}

        <Stack spacing={2}>
          {state.questions.map((q) => (
            <Box key={q.id} sx={{ background: 'rgba(5,15,70,0.92)', border: '2px solid var(--gold)', borderRadius: 2, p: { xs: 2, sm: 3 }, color: '#fff' }}>
              <Stack direction="row" spacing={1} sx={{ mb: 1, flexWrap: 'wrap', rowGap: 1 }}>
                <Chip size="small" sx={chipSx} label={q.typ === 'abcd' ? 'ABCD' : 'otwarte'} />
                {q.media && <Chip size="small" sx={chipSx} label={MEDIA_LABEL[q.media] || q.media} />}
                {q.kategoria && <Chip size="small" sx={chipSx} label={q.kategoria} />}
                {q.inside && <Chip size="small" sx={chipSx} label="inside" />}
              </Stack>
              <Typography sx={{ fontWeight: 700, fontSize: '1.1rem', whiteSpace: 'pre-wrap' }}>{q.pytanie}</Typography>
              {editing === q.id ? (
                <EditForm
                  q={q}
                  categories={categories}
                  onCancel={() => setEditing('')}
                  onSaved={() => {
                    setEditing('');
                    setSaved(true);
                    load();
                  }}
                />
              ) : (
                <>
                  {q.typ === 'abcd' ? (
                    <Box sx={{ mt: 1 }}>
                      {LETTERS.map((l) => (
                        <Typography key={l} sx={{ fontWeight: q.poprawna_odpowiedz === l ? 800 : 400, color: q.poprawna_odpowiedz === l ? '#9dffb8' : 'inherit' }}>
                          {l.toUpperCase()}: {q[`odp_${l}`]}
                          {q.poprawna_odpowiedz === l ? ' ✔' : ''}
                        </Typography>
                      ))}
                    </Box>
                  ) : (
                    <Typography sx={{ mt: 1, color: '#9dffb8', fontWeight: 700 }}>Odpowiedź: {q.poprawna_odpowiedz}</Typography>
                  )}
                  <Stack direction="row" spacing={2} sx={{ mt: 2, alignItems: 'center' }}>
                    <Button
                      size="small"
                      variant="outlined"
                      onClick={() => {
                        setSaved(false);
                        setNotice('');
                        setEditing(q.id);
                      }}
                      sx={{ color: '#fff', borderColor: 'rgba(255,255,255,0.6)' }}
                    >
                      ✏️ Edytuj
                    </Button>
                    <Button size="small" variant="outlined" color="error" onClick={() => remove(q)} sx={{ color: '#ff9c9c', borderColor: '#ff9c9c' }}>
                      🗑️ Usuń
                    </Button>
                    <Typography variant="caption" sx={{ color: 'rgba(255,255,255,0.8)' }}>
                      Dodano: {fmtDate(q.dodano)}
                      {q.edytowano ? ` · edytowano: ${fmtDate(q.edytowano)}` : ''}
                    </Typography>
                  </Stack>
                </>
              )}
            </Box>
          ))}
        </Stack>
      </Container>
    </Box>
  );
};

export default MyQuestionsPage;
