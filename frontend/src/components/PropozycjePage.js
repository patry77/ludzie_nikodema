import React, { useState } from 'react';
import { Alert, Box, Button, Container, MenuItem, Paper, TextField, Typography } from '@mui/material';

const API_URL = process.env.REACT_APP_API_URL || '/api';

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

  const submit = async (e) => {
    e.preventDefault();
    if (tekst.trim().length < 3) return setError('Opisz swój pomysł.');
    setSending(true);
    setError('');
    try {
      const res = await fetch(`${API_URL}/suggestions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ typ, tekst: tekst.trim(), autor: autor.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Nie udało się wysłać propozycji.');
      try {
        localStorage.setItem('propozycjeAutor', autor.trim());
      } catch (err) {
        /* ignorujemy */
      }
      setTekst('');
      setSent((n) => n + 1);
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  };

  return (
    <Container maxWidth="sm" className="relative z-20" sx={{ py: { xs: 4, md: 6 } }}>
      <Paper elevation={8} sx={{ p: { xs: 3, md: 4 } }}>
        <Typography variant="h4" sx={{ fontWeight: 800, mb: 1, fontFamily: 'var(--font-display)', color: 'var(--primary-dark)' }}>
          💡 Propozycje
        </Typography>
        <Typography sx={{ color: 'text.secondary', mb: 3 }}>
          Masz pomysł na grę, pytania, zmianę na stronie albo cokolwiek innego? Wpisz go tutaj – przeczytamy!
        </Typography>
        <Box component="form" onSubmit={submit} noValidate sx={{ display: 'grid', gap: 2 }}>
          <TextField select label="Czego dotyczy pomysł?" value={typ} onChange={(e) => setTyp(e.target.value)} fullWidth>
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
            inputProps={{ maxLength: 2000 }}
            helperText={`${tekst.length}/2000`}
          />
          <TextField label="Podpis (opcjonalnie)" value={autor} onChange={(e) => setAutor(e.target.value)} fullWidth inputProps={{ maxLength: 40 }} />
          {error && <Alert severity="error">{error}</Alert>}
          {sent > 0 && !error && <Alert severity="success">Dzięki! Propozycja wysłana. Możesz dodać kolejną.</Alert>}
          <Button type="submit" variant="contained" size="large" disabled={sending}>
            {sending ? 'Wysyłanie...' : 'Wyślij propozycję'}
          </Button>
        </Box>
      </Paper>
    </Container>
  );
};

export default PropozycjePage;
