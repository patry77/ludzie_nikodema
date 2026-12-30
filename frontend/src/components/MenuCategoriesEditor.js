import React, { useEffect, useState } from 'react';
import { Alert, Box, Button, IconButton, TextField, Typography } from '@mui/material';
import { ArrowDownward, ArrowUpward, Delete as DeleteIcon, Add as AddIcon } from '@mui/icons-material';

const API_URL = process.env.REACT_APP_API_URL || '/api';

// Edytor kategorii menu: zmiana nazw (z emoji), kolejnosci, dodawanie i usuwanie. Pozycje z usunietej kategorii
// trafiaja do pierwszej kategorii na liscie.
const MenuCategoriesEditor = ({ categories, adminFetch, onSaved, onItemsMoved }) => {
  const [rows, setRows] = useState(categories.map((c) => ({ ...c })));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  useEffect(() => {
    setRows(categories.map((c) => ({ ...c })));
  }, [categories]);

  const dirty = JSON.stringify(rows) !== JSON.stringify(categories);
  const setLabel = (i, label) => setRows((r) => r.map((x, k) => (k === i ? { ...x, label } : x)));
  const move = (i, d) =>
    setRows((r) => {
      const j = i + d;
      if (j < 0 || j >= r.length) return r;
      const next = r.slice();
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const res = await adminFetch(`${API_URL}/menu/categories`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categories: rows.map((r) => ({ ...(r.id ? { id: r.id } : {}), label: r.label })) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Nie udało się zapisać kategorii');
      onSaved(data.categories);
      if (data.moved && onItemsMoved) onItemsMoved();
      setMessage({ severity: 'success', text: data.moved ? `Zapisano. ${data.moved} poz. przeniesiono do kategorii „${data.categories[0].label}”.` : 'Zapisano kategorie.' });
    } catch (e) {
      setMessage({ severity: 'error', text: e.message });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Box sx={{ mb: 3, p: 2, border: '1px solid rgba(0,0,0,0.12)', borderRadius: 2 }}>
      <Typography variant="subtitle1" sx={{ fontWeight: 700, mb: 0.5 }}>🗂️ Kategorie menu</Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 2 }}>
        Zmień nazwy (możesz dodać emoji na początku), kolejność lub dodaj nowe kategorie. Po usunięciu kategorii jej pozycje trafią do pierwszej na liście.
      </Typography>
      <Box sx={{ display: 'grid', gap: 1 }}>
        {rows.map((r, i) => (
          <Box key={r.id || `new-${i}`} sx={{ display: 'flex', gap: 0.5, alignItems: 'center' }}>
            <TextField size="small" fullWidth value={r.label} onChange={(e) => setLabel(i, e.target.value)} inputProps={{ maxLength: 40, 'aria-label': `Nazwa kategorii ${i + 1}` }} />
            <IconButton size="small" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Przesuń w górę"><ArrowUpward fontSize="small" /></IconButton>
            <IconButton size="small" onClick={() => move(i, 1)} disabled={i === rows.length - 1} aria-label="Przesuń w dół"><ArrowDownward fontSize="small" /></IconButton>
            <IconButton size="small" color="error" onClick={() => setRows((x) => x.filter((_, k) => k !== i))} disabled={rows.length <= 1} aria-label="Usuń kategorię"><DeleteIcon fontSize="small" /></IconButton>
          </Box>
        ))}
      </Box>
      <Box sx={{ display: 'flex', gap: 1, mt: 1.5, flexWrap: 'wrap' }}>
        <Button size="small" startIcon={<AddIcon />} onClick={() => setRows((r) => [...r, { label: '' }])} disabled={rows.length >= 12}>Dodaj kategorię</Button>
        <Button size="small" variant="contained" onClick={save} disabled={saving || !dirty || rows.some((r) => !r.label.trim())}>
          {saving ? 'Zapisywanie...' : 'Zapisz kategorie'}
        </Button>
      </Box>
      {message && <Alert severity={message.severity} sx={{ mt: 1.5 }}>{message.text}</Alert>}
    </Box>
  );
};

export default MenuCategoriesEditor;
