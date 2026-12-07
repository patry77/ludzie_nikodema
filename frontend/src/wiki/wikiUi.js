// Wspolne style wiki: wszystko z CSS-owych zmiennych motywu (ciemne, szklane powierzchnie).
import React from 'react';
import { Box, Button, CircularProgress, Typography } from '@mui/material';

// Pola na ciemnym, szklanym tle (jak fieldSx w PropozycjePage)
export const fieldSx = {
  '& .MuiInputBase-root': { color: 'var(--ink)', background: 'rgba(255,255,255,0.08)', borderRadius: '12px' },
  '& .MuiInputLabel-root': { color: 'var(--ink-dim)' },
  '& .MuiInputLabel-root.Mui-focused': { color: 'var(--gold)' },
  '& .MuiOutlinedInput-notchedOutline': { borderColor: 'rgba(var(--accent-rgb), 0.55)' },
  '& .MuiOutlinedInput-root:hover .MuiOutlinedInput-notchedOutline': { borderColor: 'var(--gold)' },
  '& .MuiOutlinedInput-root.Mui-focused .MuiOutlinedInput-notchedOutline': { borderColor: 'var(--gold)', borderWidth: 2 },
  '& .MuiSelect-icon, & .MuiAutocomplete-popupIndicator, & .MuiAutocomplete-clearIndicator, & .MuiInputAdornment-root .MuiIconButton-root': { color: 'var(--ink)' },
  '& .MuiFormHelperText-root': { color: 'var(--ink-dim)' },
  '& .MuiFormHelperText-root.Mui-error, & .MuiInputLabel-root.Mui-error': { color: 'color-mix(in srgb, var(--primary-light) 55%, white)' },
  '& .MuiOutlinedInput-root.Mui-error .MuiOutlinedInput-notchedOutline': { borderColor: 'color-mix(in srgb, var(--primary-light) 70%, white)' },
  '& input::placeholder, & textarea::placeholder': { color: 'var(--ink-dim)', opacity: 1 },
  '& .MuiChip-root': { color: 'var(--ink)', background: 'rgba(var(--accent-rgb),0.18)' },
  '& .MuiChip-deleteIcon': { color: 'var(--ink-dim)' },
};

// Ciemna powierzchnia dla okien dialogowych i rozwijanych list (renderowane poza <main>)
export const darkPaperSx = {
  background: 'var(--night-2)',
  backgroundImage: 'linear-gradient(160deg, rgba(255,255,255,0.06), rgba(255,255,255,0.02))',
  color: 'var(--ink)',
  border: '1px solid var(--glass-border)',
  boxShadow: '0 18px 50px rgba(0,0,0,0.5)',
};

export const dialogProps = {
  PaperProps: { sx: { ...darkPaperSx, '& .MuiDialogContentText-root': { color: 'var(--ink-dim)' } } },
};

// Lista podpowiedzi Autocomplete na ciemnym tle
export const listPaperSx = {
  ...darkPaperSx,
  '& .MuiAutocomplete-option.Mui-focused, & .MuiAutocomplete-option[aria-selected="true"]': { background: 'rgba(var(--accent-rgb),0.2) !important' },
  '& .MuiAutocomplete-noOptions': { color: 'var(--ink-dim)' },
};

export const goldButtonSx = {
  color: '#1a1205',
  fontWeight: 700,
  background: 'linear-gradient(120deg, var(--gold-light), var(--gold) 55%, var(--gold-deep))',
  '&:hover': { filter: 'brightness(1.06)', background: 'linear-gradient(120deg, var(--gold-light), var(--gold) 55%, var(--gold-deep))' },
  '&.Mui-disabled': { opacity: 0.5, color: '#1a1205' },
};

export const ghostButtonSx = {
  color: 'var(--ink)',
  borderColor: 'rgba(var(--accent-rgb),0.5)',
  '&:hover': { borderColor: 'var(--gold)', background: 'rgba(255,255,255,0.08)' },
};

export const dangerButtonSx = {
  color: 'color-mix(in srgb, var(--primary-light) 45%, white)',
  borderColor: 'color-mix(in srgb, var(--primary-light) 60%, transparent)',
  '&:hover': { background: 'rgba(255,255,255,0.06)', borderColor: 'var(--primary-light)' },
};

// Alerty MUI na ciemnym tle: polprzezroczyste, jasny tekst
export const alertSx = {
  color: 'var(--ink)',
  background: 'rgba(255,255,255,0.08)',
  border: '1px solid rgba(var(--accent-rgb),0.35)',
  '& .MuiAlert-icon': { color: 'var(--gold)' },
  '&.MuiAlert-standardError': { borderColor: 'color-mix(in srgb, var(--primary-light) 70%, transparent)', background: 'color-mix(in srgb, var(--primary) 22%, transparent)' },
  '&.MuiAlert-standardError .MuiAlert-icon': { color: 'color-mix(in srgb, var(--primary-light) 45%, white)' },
  '&.MuiAlert-standardSuccess .MuiAlert-icon': { color: 'var(--gold-light)' },
  '& .MuiAlert-action .MuiIconButton-root': { color: 'var(--ink)' },
};

export const linkSx = {
  color: 'var(--gold)',
  textDecoration: 'none',
  '&:hover': { textDecoration: 'underline', color: 'var(--gold-light)' },
};

export const Card = ({ children, sx, ...rest }) => (
  <Box className="glass" sx={{ p: { xs: 2, md: 3 }, borderRadius: '20px', ...sx }} {...rest}>
    {children}
  </Box>
);

export const Loading = ({ label = 'Wczytywanie...' }) => (
  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, py: 4, justifyContent: 'center', color: 'var(--ink-dim)' }} role="status">
    <CircularProgress size={22} sx={{ color: 'var(--gold)' }} />
    <Typography>{label}</Typography>
  </Box>
);

export const PageHeading = ({ children, sub }) => (
  <Box sx={{ mb: 2 }}>
    <Typography variant="h4" component="h1" className="gold-text" sx={{ fontSize: { xs: '1.7rem', md: '2.2rem' }, wordBreak: 'break-word' }}>
      {children}
    </Typography>
    {sub && <Typography sx={{ color: 'var(--ink-dim)', mt: 0.5 }}>{sub}</Typography>}
  </Box>
);

export const GoldButton = (props) => <Button variant="contained" {...props} sx={{ ...goldButtonSx, ...props.sx }} />;
export const GhostButton = (props) => <Button variant="outlined" {...props} sx={{ ...ghostButtonSx, ...props.sx }} />;
