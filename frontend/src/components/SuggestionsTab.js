import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Box, Button, Card, CardContent, Checkbox, Chip, FormControlLabel, IconButton, Typography } from '@mui/material';
import { Delete as DeleteIcon, Refresh as RefreshIcon } from '@mui/icons-material';
import { SUGGESTION_TYPES } from './PropozycjePage';

const API_URL = process.env.REACT_APP_API_URL || '/api';
const authHeaders = () => ({ 'x-admin-password': sessionStorage.getItem('adminPass') || '' });
const typeLabel = (v) => (SUGGESTION_TYPES.find((t) => t.value === v) || {}).label || v;
const fmt = (iso) => {
  try {
    return new Date(iso).toLocaleString('pl-PL', { dateStyle: 'medium', timeStyle: 'short' });
  } catch (e) {
    return '';
  }
};

// Zakladka "Propozycje" w panelu admina: pomysly wyslane formularzem /propozycje
const SuggestionsTab = () => {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [hideDone, setHideDone] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`${API_URL}/suggestions`, { headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Nie udało się pobrać propozycji');
      setItems(data.suggestions || []);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const toggleDone = async (s) => {
    try {
      const res = await fetch(`${API_URL}/suggestions/${s.id}`, {
        method: 'PATCH',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ zrobione: !s.zrobione }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Błąd zapisu');
      setItems((l) => l.map((x) => (x.id === s.id ? { ...x, zrobione: !s.zrobione } : x)));
    } catch (e) {
      setError(e.message);
    }
  };

  const remove = async (s) => {
    if (!window.confirm('Usunąć tę propozycję? Tej operacji nie można cofnąć.')) return;
    try {
      const res = await fetch(`${API_URL}/suggestions/${s.id}`, { method: 'DELETE', headers: authHeaders() });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Nie udało się usunąć');
      setItems((l) => l.filter((x) => x.id !== s.id));
    } catch (e) {
      setError(e.message);
    }
  };

  const shown = hideDone ? items.filter((s) => !s.zrobione) : items;
  const open = items.filter((s) => !s.zrobione).length;

  return (
    <Box sx={{ mb: 4 }}>
      <Card>
        <CardContent sx={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
          <Typography variant="h6" sx={{ fontWeight: 800, flex: 1 }}>💡 Propozycje ({open} do przejrzenia, razem {items.length})</Typography>
          <FormControlLabel control={<Checkbox checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} />} label="Ukryj zrobione" />
          <Button startIcon={<RefreshIcon />} onClick={load} disabled={loading}>Odśwież</Button>
        </CardContent>
      </Card>
      {error && <Alert severity="error" sx={{ mt: 2 }} onClose={() => setError('')}>{error}</Alert>}
      {!loading && shown.length === 0 && <Typography sx={{ mt: 3, textAlign: 'center' }}>Brak propozycji.</Typography>}
      <Box sx={{ display: 'grid', gap: 1.5, mt: 2 }}>
        {shown.map((s) => (
          <Card key={s.id} sx={{ opacity: s.zrobione ? 0.6 : 1 }}>
            <CardContent>
              <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', mb: 1 }}>
                <Chip size="small" label={typeLabel(s.typ)} />
                <Typography variant="caption" sx={{ color: 'text.secondary', flex: 1 }}>
                  {s.autor ? `${s.autor} · ` : ''}{fmt(s.dodano)}
                </Typography>
                <FormControlLabel control={<Checkbox size="small" checked={!!s.zrobione} onChange={() => toggleDone(s)} />} label="Zrobione" />
                <IconButton aria-label="Usuń propozycję" onClick={() => remove(s)}><DeleteIcon /></IconButton>
              </Box>
              {s.tekst && <Typography sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{s.tekst}</Typography>}
              {(s.zalaczniki || []).length > 0 && (
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, mt: 1.5 }}>
                  {s.zalaczniki.map((f) =>
                    f.media === 'wideo' ? (
                      <video key={f.url} src={f.url} controls playsInline style={{ maxWidth: '100%', maxHeight: 260, borderRadius: 8 }} />
                    ) : (
                      <a key={f.url} href={f.url} target="_blank" rel="noreferrer">
                        <img src={f.url} alt="Załącznik propozycji" style={{ maxWidth: '100%', maxHeight: 200, borderRadius: 8 }} />
                      </a>
                    )
                  )}
                </Box>
              )}
            </CardContent>
          </Card>
        ))}
      </Box>
    </Box>
  );
};

export default SuggestionsTab;
