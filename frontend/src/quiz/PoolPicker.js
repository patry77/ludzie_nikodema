import React from 'react';
import { Box, Checkbox, FormControlLabel, Typography } from '@mui/material';

// Lista baz pytan z polami wyboru: gra losuje pytania ze WSZYSTKICH zaznaczonych baz.
// mode: 'all' (wszystkie rodzaje) | 'abcd' (Kahoot - tylko zamkniete) | 'plain' (Najslabsze ogniwo - bez filmow i muzyki)

const pick = (s, mode) => (s ? (mode === 'abcd' ? s.abcd : mode === 'plain' ? s.plain : s.total) : 0);
const pickInside = (s, mode) => (s ? (mode === 'abcd' ? s.insideAbcd : mode === 'plain' ? s.insidePlain : s.inside) : 0);

export const poolEntries = (stats) => [
  { value: 'sample', label: 'Wbudowana – wiedza ogólna', s: stats.sample, bank: false },
  { value: 'music', label: 'Wbudowana – muzyczna z YouTube', s: stats.music, bank: false },
  { value: 'bank', label: 'Moje pytania z formularza', s: stats.main || stats, bank: true },
  ...(stats.banks || []).map((b) => ({ value: `bank:${b.name}`, label: `Baza „${b.name}”`, s: b, bank: true })),
];

// Ile pytan bedzie w puli (z uwzglednieniem wylaczenia pytan "inside")
export const estimatePool = (stats, selected, mode, inside) =>
  poolEntries(stats)
    .filter((e) => selected.includes(e.value))
    .reduce((sum, e) => sum + pick(e.s, mode) - (e.bank && !inside ? pickInside(e.s, mode) : 0), 0);

const PoolPicker = ({ stats, selected, onChange, mode = 'all', inside = true, minQuestions = 5 }) => {
  const entries = poolEntries(stats);
  const toggle = (value) => onChange(selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value]);
  const total = estimatePool(stats, selected, mode, inside);
  return (
    <Box role="group" aria-label="Bazy pytań">
      <Typography sx={{ color: 'var(--gold)', fontWeight: 800, letterSpacing: 2, textTransform: 'uppercase', fontSize: '0.75rem', mb: 0.5 }}>Bazy pytań</Typography>
      <Typography variant="body2" sx={{ color: 'var(--ink-dim)', mb: 1 }}>Zaznacz, z których baz gra ma losować pytania (można kilka naraz).</Typography>
      <Box sx={{ display: 'grid', gap: 0.25 }}>
        {entries.map((e) => {
          const n = pick(e.s, mode);
          return (
            <FormControlLabel
              key={e.value}
              sx={{ color: 'var(--ink)', m: 0, alignItems: 'center', opacity: n === 0 ? 0.55 : 1 }}
              control={<Checkbox size="small" checked={selected.includes(e.value)} onChange={() => toggle(e.value)} sx={{ color: 'var(--ink-dim)', '&.Mui-checked': { color: 'var(--gold)' } }} />}
              label={
                <span>
                  {e.label} <span style={{ color: 'var(--ink-dim)' }}>({n}{mode === 'abcd' ? ' ABCD' : ''})</span>
                </span>
              }
            />
          );
        })}
      </Box>
      <Typography variant="body2" sx={{ mt: 1, color: total >= minQuestions ? 'var(--ink-dim)' : '#ff9b9b', fontWeight: 700 }}>
        {selected.length === 0 ? 'Zaznacz co najmniej jedną bazę.' : `Razem w puli: ${total} ${total === 1 ? 'pytanie' : 'pytań'}${total < minQuestions ? ` – za mało (potrzeba co najmniej ${minQuestions})` : ''}`}
      </Typography>
    </Box>
  );
};

export default PoolPicker;
