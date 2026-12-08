// Ekrany dla niezalogowanych: logowanie i rejestracja (konto czeka na akceptacje admina).
// Nic z tresci wiki nie jest tu pobierane.
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Box, Container, TextField, Typography } from '@mui/material';
import { api } from './wikiApi';
import { LoginForm, PasswordField } from './WikiAuth';
import { alertSx, fieldSx, GhostButton, GoldButton, linkSx } from './wikiUi';

const AuthShell = ({ title, sub, children }) => (
  <Container maxWidth="sm" className="relative z-20" sx={{ py: { xs: 4, md: 6 } }}>
    <Box className="glass rise-in" sx={{ p: { xs: 3, md: 5 } }}>
      <Typography variant="h3" component="h1" className="gold-text" sx={{ mb: 1, textAlign: 'center', fontSize: { xs: '2.1rem', md: '2.6rem' } }}>
        {title}
      </Typography>
      {sub && <Typography sx={{ color: 'var(--ink-dim)', mb: 3, textAlign: 'center' }}>{sub}</Typography>}
      {children}
    </Box>
  </Container>
);

// Logowanie. Po zalogowaniu WikiApp sam pokazuje tresc tej samej trasy (albo wraca do ?next=).
export const LoginPage = () => {
  return (
    <AuthShell title="Logowanie" sub="Zaloguj się kontem, żeby korzystać z wiki, tworzyć teleturnieje, dodawać swoje pytania i obiekty wakacyjne.">
      <LoginForm />
      <Typography sx={{ mt: 3, textAlign: 'center', color: 'var(--ink-dim)' }}>
        Nie masz konta?{' '}
        <Box component={Link} to="/wiki/rejestracja" sx={linkSx}>
          Załóż je
        </Box>{' '}
        – administrator zatwierdzi je ręcznie.
      </Typography>
    </AuthShell>
  );
};

const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,24}$/;

const validate = (f) => {
  const e = {};
  if (!USERNAME_RE.test(f.username)) e.username = '3–24 znaki: litery bez polskich znaków, cyfry, _ . -';
  if (f.password.length < 10) e.password = 'Hasło musi mieć co najmniej 10 znaków.';
  else if (f.password.length > 200) e.password = 'Hasło może mieć najwyżej 200 znaków.';
  else if (f.password.toLowerCase() === f.username.toLowerCase()) e.password = 'Hasło nie może być takie samo jak nazwa użytkownika.';
  else if (/^\d+$/.test(f.password) || /^(.)\1*$/.test(f.password)) e.password = 'Hasło jest zbyt proste.';
  if (f.password2 !== f.password) e.password2 = 'Hasła się różnią.';
  if (f.displayName.length > 40) e.displayName = 'Najwyżej 40 znaków.';
  if (f.note.length > 300) e.note = 'Najwyżej 300 znaków.';
  return e;
};

export const RegisterPage = () => {
  const [f, setF] = useState({ username: '', displayName: '', password: '', password2: '', note: '' });
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    const v = validate(f);
    setErrors(v);
    if (Object.keys(v).length) return;
    setBusy(true);
    setError('');
    try {
      await api('/auth/register', {
        method: 'POST',
        auth: false,
        body: { username: f.username.trim(), password: f.password, displayName: f.displayName.trim() || undefined, note: f.note.trim() || undefined },
      });
      setDone(true);
      setF((s) => ({ ...s, password: '', password2: '' }));
    } catch (err) {
      if (err.status === 409) setErrors({ username: err.message || 'Ta nazwa użytkownika jest już zajęta.' });
      else setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <AuthShell title="Prawie gotowe ✉️">
        <Alert severity="success" sx={{ ...alertSx, mb: 3 }} role="status">
          Konto czeka na akceptację administratora. Gdy zostanie zatwierdzone, zalogujesz się nazwą <strong>{f.username}</strong> i swoim hasłem.
        </Alert>
        <Box sx={{ textAlign: 'center' }}>
          <GhostButton component={Link} to="/wiki/logowanie">Przejdź do logowania</GhostButton>
        </Box>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Załóż konto" sub="Po rejestracji administrator musi zatwierdzić konto. Dopiero wtedy się zalogujesz.">
      <Box component="form" onSubmit={submit} noValidate sx={{ display: 'grid', gap: 2 }}>
        <TextField label="Nazwa użytkownika (login)" value={f.username} onChange={set('username')} autoComplete="username" required fullWidth sx={fieldSx} error={!!errors.username} helperText={errors.username || 'Litery, cyfry, _ . - (3–24 znaki)'} inputProps={{ maxLength: 24 }} />
        <TextField label="Wyświetlana nazwa (opcjonalnie)" value={f.displayName} onChange={set('displayName')} autoComplete="nickname" fullWidth sx={fieldSx} error={!!errors.displayName} helperText={errors.displayName || 'Np. imię – widoczne w historii zmian'} inputProps={{ maxLength: 40 }} />
        <PasswordField label="Hasło" value={f.password} onChange={set('password')} autoComplete="new-password" required error={!!errors.password} helperText={errors.password || 'Co najmniej 10 znaków'} inputProps={{ maxLength: 200 }} />
        <PasswordField label="Powtórz hasło" value={f.password2} onChange={set('password2')} autoComplete="new-password" required error={!!errors.password2} helperText={errors.password2} inputProps={{ maxLength: 200 }} />
        <TextField label="Kim jesteś? (dla administratora)" value={f.note} onChange={set('note')} multiline minRows={2} fullWidth sx={fieldSx} error={!!errors.note} helperText={errors.note || `Pomoże zatwierdzić konto. ${f.note.length}/300`} inputProps={{ maxLength: 300 }} />
        {error && <Alert severity="error" sx={alertSx} role="alert">{error}</Alert>}
        <GoldButton type="submit" size="large" disabled={busy}>{busy ? 'Wysyłanie...' : 'Zarejestruj się'}</GoldButton>
        <Typography sx={{ textAlign: 'center', color: 'var(--ink-dim)' }}>
          Masz już konto?{' '}
          <Box component={Link} to="/wiki/logowanie" sx={linkSx}>
            Zaloguj się
          </Box>
        </Typography>
      </Box>
    </AuthShell>
  );
};
