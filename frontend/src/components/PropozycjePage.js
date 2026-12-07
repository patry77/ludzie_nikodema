import React, { useRef, useState } from 'react';
import { Alert, Box, Button, Container, MenuItem, TextField, Typography } from '@mui/material';

import { uploadMediaFile } from '../quiz/quizApi';

const API_URL = process.env.REACT_APP_API_URL || '/api';
const MAX_FILES = 6;

// Pola na ciemnym, szklanym tle: jasny tekst i obramowanie w kolorze akcentu motywu
const fieldSx = {
  '& .MuiInputBase-root': { color: 'var(--ink)', background: 'rgba(255,255,255,0.08)', borderRadius: '12px' },
  '& .MuiInputLabel-root': { color: 'var(--ink-dim)' },
  '& .MuiInputLabel-root.Mui-focused': { color: 'var(--gold)' },
  '& .MuiOutlinedInput-notchedOutline': { borderColor: 'rgba(var(--accent-rgb), 0.55)' },
  '& .MuiOutlinedInput-root:hover .MuiOutlinedInput-notchedOutline': { borderColor: 'var(--gold)' },
  '& .MuiOutlinedInput-root.Mui-focused .MuiOutlinedInput-notchedOutline': { borderColor: 'var(--gold)', borderWidth: 2 },
  '& .MuiSelect-icon': { color: 'var(--ink)' },
  '& .MuiFormHelperText-root': { color: 'var(--ink-dim)' },
  '& input::placeholder, & textarea::placeholder': { color: 'var(--ink-dim)', opacity: 1 },
};

export const SUGGESTION_TYPES = [
  { value: 'gra', label: '🎮 Pomysł na grę / teleturniej' },
  { value: 'pytanie', label: '❓ Pomysł na pytania / kategorię' },
  { value: 'strona', label: '🛠️ Zmiana lub funkcja na stronie' },
  { value: 'inne', label: '💡 Coś innego' },
];

// Publiczny formularz /propozycje: kazdy moze zostawic pomysl (czyta je admin w panelu, zakladka "Propozycje").
const PropozycjePage = () => {
  const [typ, setTyp] = useState('gra');
  const [tekst, setTekst] = useState('');
  const [autor, setAutor] = useState(() => {
    try {
      return localStorage.getItem('propozycjeAutor') || '';
    } catch (e) {
      return '';
    }
  });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(0);
  const [files, setFiles] = useState([]);
  const [status, setStatus] = useState('');
  const fileInput = useRef(null);

  const onFiles = (e) => {
    const picked = Array.from(e.target.files || []);
    e.target.value = '';
    const ok = picked.filter((f) => f.type.startsWith('image/') || f.type.startsWith('video/'));
    if (ok.length < picked.length) setError('Można dodać tylko zdjęcia i filmy (MP4 lub WebM).');
    else setError('');
    setFiles((cur) => [...cur, ...ok].slice(0, MAX_FILES));
  };

  const submit = async (e) => {
    e.preventDefault();
    if (tekst.trim().length < 3 && !files.length) return setError('Opisz swój pomysł albo dodaj zdjęcie lub film.');
    setSending(true);
    setError('');
    try {
      const zalaczniki = [];
      for (let i = 0; i < files.length; i += 1) {
        const up = await uploadMediaFile(files[i], (t) => setStatus(t ? `Plik ${i + 1}/${files.length}: ${t}` : ''));
        if (!up.ok) throw new Error(`${files[i].name}: ${up.data.error || 'nie udało się wgrać pliku'}`);
        zalaczniki.push({ upload: up.data.upload });
      }
      const res = await fetch(`${API_URL}/suggestions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ typ, tekst: tekst.trim(), autor: autor.trim(), zalaczniki }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Nie udało się wysłać propozycji.');
      try {
        localStorage.setItem('propozycjeAutor', autor.trim());
      } catch (err) {
        /* ignorujemy */
      }
      setTekst('');
      setFiles([]);
      setSent((n) => n + 1);
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(false);
      setStatus('');
    }
  };

  return (
    <Container maxWidth="sm" className="relative z-20" sx={{ py: { xs: 4, md: 6 } }}>
      <Box className="glass rise-in" sx={{ p: { xs: 3, md: 5 } }}>
        <Typography variant="h3" className="gold-text" sx={{ mb: 1, textAlign: 'center' }}>
          Propozycje 💡
        </Typography>
        <Typography sx={{ color: 'var(--ink-dim)', mb: 3, textAlign: 'center' }}>
          Masz pomysł na grę, pytania, zmianę na stronie albo cokolwiek innego? Wpisz go tutaj – przeczytamy!
        </Typography>
        <Box component="form" onSubmit={submit} noValidate sx={{ display: 'grid', gap: 2 }}>
          <TextField select label="Czego dotyczy pomysł?" value={typ} onChange={(e) => setTyp(e.target.value)} fullWidth sx={fieldSx}>
            {SUGGESTION_TYPES.map((t) => (
              <MenuItem key={t.value} value={t.value}>{t.label}</MenuItem>
            ))}
          </TextField>
          <TextField
            label="Twój pomysł"
            value={tekst}
            onChange={(e) => setTekst(e.target.value)}
            multiline
            minRows={5}
            fullWidth
            sx={fieldSx}
          />
          <Box>
            <input ref={fileInput} type="file" hidden multiple accept="image/*,video/mp4,video/webm" onChange={onFiles} aria-label="Dodaj zdjęcie lub film" />
            <Button variant="outlined" onClick={() => fileInput.current && fileInput.current.click()} disabled={sending || files.length >= MAX_FILES} sx={{ color: 'var(--ink)', borderColor: 'rgba(var(--accent-rgb),0.5)' }}>
              📎 Dodaj zdjęcie lub film z dysku
            </Button>
            <Typography variant="caption" sx={{ display: 'block', mt: 0.75, color: 'var(--ink-dim)' }}>
              Do {MAX_FILES} plików (zdjęcia JPG/PNG/WebP/GIF, filmy MP4/WebM). Filmy są automatycznie kompresowane.
            </Typography>
            {files.length > 0 && (
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1.5 }}>
                {files.map((f, i) => (
                  <Box key={`${f.name}-${i}`} sx={{ border: '1px solid rgba(var(--accent-rgb),0.4)', borderRadius: 2, px: 1.5, py: 0.5, display: 'flex', alignItems: 'center', gap: 1, fontSize: '0.85rem' }}>
                    {f.type.startsWith('video/') ? '🎬' : '📷'} {f.name} ({(f.size / 1048576).toFixed(1)} MB)
                    <Box component="button" type="button" aria-label={`Usuń ${f.name}`} disabled={sending} onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))} sx={{ border: 0, background: 'none', color: 'inherit', cursor: 'pointer', fontSize: '1rem' }}>✕</Box>
                  </Box>
                ))}
              </Box>
            )}
          </Box>
          <TextField label="Podpis (opcjonalnie)" value={autor} onChange={(e) => setAutor(e.target.value)} fullWidth sx={fieldSx} inputProps={{ maxLength: 40 }} />
          {error && <Alert severity="error">{error}</Alert>}
          {sent > 0 && !error && <Alert severity="success">Dzięki! Propozycja wysłana. Możesz dodać kolejną.</Alert>}
          <Button
            type="submit"
            variant="contained"
            size="large"
            disabled={sending}
            sx={{ color: '#1a1205', fontWeight: 700, background: 'linear-gradient(120deg, var(--gold-light), var(--gold) 55%, var(--gold-deep))', '&:hover': { filter: 'brightness(1.06)' }, '&.Mui-disabled': { opacity: 0.5, color: '#1a1205' } }}
          >
            {sending ? status || 'Wysyłanie...' : 'Wyślij propozycję'}
          </Button>
        </Box>
      </Box>
    </Container>
  );
};

export default PropozycjePage;
