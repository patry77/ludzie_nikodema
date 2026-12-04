import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Box, Button, Card, CardContent, IconButton, Pagination, TextField, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { Delete as DeleteIcon, Refresh as RefreshIcon } from '@mui/icons-material';

const API_URL = process.env.REACT_APP_API_URL || '/api';
const PAGE_SIZE = 20;
const authHeaders = () => ({ 'x-admin-password': sessionStorage.getItem('adminPass') || '' });
const emptyRows = () => Array.from({ length: 5 }, () => ({ tekst: '', punkty: '' }));

const call = async (path, options = {}) => {
  try {
    const res = await fetch(`${API_URL}${path}`, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, data };
  } catch (e) {
    return { ok: false, data: { error: 'Brak połączenia z serwerem' } };
  }
};

// Zakladka "Familiada / Klamczuch" w panelu admina: wlasne pytania ankietowe
// (uzywane przez Familiade i Klamczucha) - wyszukiwanie, stronicowanie, dodawanie i usuwanie.
const FamQuestionsTab = () => {
  const [list, setList] = useState([]);
  const [sample, setSample] = useState([]);
  const [bank, setBank] = useState('custom'); // 'custom' = wlasne, 'sample' = wbudowane (tylko do podgladu)
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pytanie, setPytanie] = useState('');
  const [rows, setRows] = useState(emptyRows());
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await call('/familiada/questions');
    if (res.ok) {
      setList(res.data.custom || []);
      setSample(res.data.sample || []);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const source = bank === 'sample' ? sample : list;
  const filtered = useMemo(() => {
    const s = search.trim().toLowerCase();
    if (!s) return source;
    return source.filter((q) => q.pytanie.toLowerCase().includes(s) || q.odpowiedzi.some((a) => a.tekst.toLowerCase().includes(s)));
  }, [source, search]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const shown = filtered.slice((Math.min(page, pages) - 1) * PAGE_SIZE, Math.min(page, pages) * PAGE_SIZE);

  const setRow = (i, patch) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const sum = rows.reduce((s, r) => s + (Number(r.punkty) || 0), 0);

  const add = async (e) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const odpowiedzi = rows.filter((r) => r.tekst.trim()).map((r) => ({ tekst: r.tekst.trim(), punkty: Number(r.punkty) }));
    const res = await call('/familiada/questions', { method: 'POST', body: { pytanie: pytanie.trim(), odpowiedzi } });
    setBusy(false);
    if (!res.ok) {
      setMsg({ severity: 'error', text: res.data.error || 'Nie udało się dodać pytania' });
      return;
    }
    setMsg({ severity: 'success', text: 'Dodano pytanie.' });
    setPytanie('');
    setRows(emptyRows());
    load();
  };

  const remove = async (q) => {
    if (!window.confirm(`Usunąć pytanie „${q.pytanie}”?`)) return;
    await call(`/familiada/questions/${q.id}`, { method: 'DELETE' });
    load();
  };

  return (
    <Box sx={{ display: 'grid', gap: 3 }}>
      <Card className="glass-card">
        <CardContent>
          <Typography variant="h6" sx={{ fontWeight: 800, mb: 1 }}>➕ Dodaj pytanie ankietowe</Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary', mb: 2 }}>
            Pytania używane w Familiadzie i Kłamczuchu: 3–6 odpowiedzi, każda do 16 znaków, punkty 1–99 (zwykle sumują się do ok. 100). Wbudowanych pytań: {sample.length} (do podglądu w drugiej bazie poniżej).
          </Typography>
          <Box component="form" onSubmit={add} sx={{ display: 'grid', gap: 1.5 }}>
            <TextField label="Pytanie (np. „Wymień coś, co robimy w Wigilię”)" value={pytanie} onChange={(e) => setPytanie(e.target.value)} inputProps={{ maxLength: 200 }} fullWidth />
            {rows.map((r, i) => (
              <Box key={i} sx={{ display: 'grid', gridTemplateColumns: '1fr 110px', gap: 1.5 }}>
                <TextField size="small" label={`Odpowiedź ${i + 1}`} value={r.tekst} onChange={(e) => setRow(i, { tekst: e.target.value })} inputProps={{ maxLength: 16 }} helperText={r.tekst ? `${[...r.tekst].length}/16` : ' '} />
                <TextField size="small" type="number" label="Punkty" value={r.punkty} onChange={(e) => setRow(i, { punkty: e.target.value })} inputProps={{ min: 1, max: 99 }} />
              </Box>
            ))}
            <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
              <Button type="button" onClick={() => setRows((rs) => (rs.length < 6 ? [...rs, { tekst: '', punkty: '' }] : rs))} disabled={rows.length >= 6}>+ odpowiedź</Button>
              <Typography variant="body2" sx={{ color: 'text.secondary', flex: 1 }}>Suma punktów: {sum}</Typography>
              <Button type="submit" variant="contained" disabled={busy || !pytanie.trim()}>Dodaj pytanie</Button>
            </Box>
            {msg && <Alert severity={msg.severity}>{msg.text}</Alert>}
          </Box>
        </CardContent>
      </Card>

      <Card className="glass-card">
        <CardContent>
          <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'center', flexWrap: 'wrap', mb: 2 }}>
            <Typography variant="h6" sx={{ fontWeight: 800, flex: 1 }}>{bank === 'sample' ? '📚 Wbudowane' : '🎯 Własne'} pytania ({filtered.length}{filtered.length !== source.length ? ` z ${source.length}` : ''})</Typography>
            <ToggleButtonGroup size="small" exclusive value={bank} onChange={(e, v) => { if (v) { setBank(v); setPage(1); } }} aria-label="Baza pytań">
              <ToggleButton value="custom">Własne ({list.length})</ToggleButton>
              <ToggleButton value="sample">Wbudowane ({sample.length})</ToggleButton>
            </ToggleButtonGroup>
            <TextField size="small" label="Szukaj w pytaniach i odpowiedziach" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} sx={{ minWidth: 260 }} />
            <IconButton aria-label="Odśwież" onClick={load}><RefreshIcon /></IconButton>
          </Box>
          {shown.length === 0 && <Typography sx={{ color: 'text.secondary' }}>{source.length === 0 ? 'Brak pytań w tej bazie.' : 'Nic nie znaleziono.'}</Typography>}
          <Box sx={{ display: 'grid', gap: 1 }}>
            {shown.map((q) => (
              <Box key={q.id} sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', p: 1.5, borderRadius: '12px', background: 'rgba(0,0,0,0.05)' }}>
                <Box sx={{ flex: 1 }}>
                  <Typography sx={{ fontWeight: 700 }}>{q.pytanie}</Typography>
                  <Typography variant="body2" sx={{ color: 'text.secondary' }}>{q.odpowiedzi.map((a) => `${a.tekst} (${a.punkty})`).join(' · ')}</Typography>
                </Box>
                {bank === 'custom' && <IconButton aria-label="Usuń pytanie" onClick={() => remove(q)} color="error"><DeleteIcon /></IconButton>}
              </Box>
            ))}
          </Box>
          {pages > 1 && (
            <Box sx={{ display: 'flex', justifyContent: 'center', mt: 2 }}>
              <Pagination count={pages} page={Math.min(page, pages)} onChange={(e, p) => setPage(p)} color="primary" />
            </Box>
          )}
        </CardContent>
      </Card>
    </Box>
  );
};

export default FamQuestionsTab;
