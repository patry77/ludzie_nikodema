// Stan zalogowanego uzytkownika wiki. Sesja jest wylacznie w ciasteczku HttpOnly;
// przy starcie pytamy GET /auth/me. 401 w trakcie pracy -> modal "Sesja wygasla" (nic nie odmontowujemy,
// wiec otwarty edytor i szkic zostaja na miejscu).
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Dialog, DialogContent, DialogTitle, IconButton, InputAdornment, TextField, Typography } from '@mui/material';
import { Visibility, VisibilityOff } from '@mui/icons-material';
import { api, setUnauthorizedHandler } from './wikiApi';
import { alertSx, dialogProps, fieldSx, GhostButton, GoldButton } from './wikiUi';

const WikiAuthContext = createContext(null);
export const useWikiAuth = () => useContext(WikiAuthContext);

export const WikiAuthProvider = ({ children }) => {
  // status: 'loading' | 'anon' | 'user'
  const [state, setState] = useState({ status: 'loading', user: null });
  const [expired, setExpired] = useState(false);
  // Zwiekszane po ponownym zalogowaniu z modala - listy/strony pobieraja dane jeszcze raz
  const [epoch, setEpoch] = useState(0);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    let alive = true;
    api('/auth/me', { auth: false })
      .then((d) => alive && setState({ status: 'user', user: d.user }))
      .catch(() => alive && setState({ status: 'anon', user: null }));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (stateRef.current.status === 'user') setExpired(true);
      else setState({ status: 'anon', user: null });
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const login = useCallback(async (username, password) => {
    const d = await api('/auth/login', { method: 'POST', body: { username, password }, auth: false });
    setState({ status: 'user', user: d.user });
    setExpired(false);
    setEpoch((n) => n + 1);
    return d.user;
  }, []);

  const logout = useCallback(async (all = false) => {
    try {
      await api(all ? '/auth/logout-all' : '/auth/logout', { method: 'POST', auth: false });
    } finally {
      setExpired(false);
      setState({ status: 'anon', user: null });
    }
  }, []);

  const updateUser = useCallback((user) => setState({ status: 'user', user }), []);

  // Po zamknieciu modala bez logowania przechodzimy w tryb goscia (ekran logowania w tym samym miejscu)
  const dropSession = useCallback(() => {
    setExpired(false);
    setState({ status: 'anon', user: null });
  }, []);

  const value = useMemo(
    () => ({ ...state, user: state.user, login, logout, updateUser, expired, epoch }),
    [state, login, logout, updateUser, expired, epoch]
  );

  return (
    <WikiAuthContext.Provider value={value}>
      {children}
      <Dialog open={expired} maxWidth="xs" fullWidth {...dialogProps} aria-labelledby="wiki-expired-title">
        <DialogTitle id="wiki-expired-title" sx={{ fontFamily: 'var(--font-display)' }}>Sesja wygasła</DialogTitle>
        <DialogContent>
          <Typography sx={{ color: 'var(--ink-dim)', mb: 2 }}>
            Zaloguj się ponownie, żeby kontynuować. Twoje niezapisane zmiany zostały zachowane.
          </Typography>
          <LoginForm defaultUsername={state.user ? state.user.username : ''} onCancel={dropSession} cancelLabel="Nie teraz" />
        </DialogContent>
      </Dialog>
    </WikiAuthContext.Provider>
  );
};

export const PasswordField = ({ label, value, onChange, autoComplete, ...rest }) => {
  const [show, setShow] = useState(false);
  return (
    <TextField
      label={label}
      type={show ? 'text' : 'password'}
      value={value}
      onChange={onChange}
      autoComplete={autoComplete}
      fullWidth
      sx={fieldSx}
      InputProps={{
        endAdornment: (
          <InputAdornment position="end">
            <IconButton aria-label={show ? 'Ukryj hasło' : 'Pokaż hasło'} onClick={() => setShow((s) => !s)} edge="end">
              {show ? <VisibilityOff /> : <Visibility />}
            </IconButton>
          </InputAdornment>
        ),
      }}
      {...rest}
    />
  );
};

// Formularz logowania (strona /wiki/logowanie i modal wygasniecia sesji)
export const LoginForm = ({ defaultUsername = '', onDone, onCancel, cancelLabel }) => {
  const { login } = useWikiAuth();
  const [username, setUsername] = useState(defaultUsername);
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (!username.trim() || !password) return setError({ text: 'Podaj nazwę użytkownika i hasło.' });
    setBusy(true);
    setError(null);
    try {
      const user = await login(username.trim(), password);
      setPassword('');
      if (onDone) onDone(user);
    } catch (err) {
      setError({ text: err.message, info: err.code === 'pending' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box component="form" onSubmit={submit} noValidate sx={{ display: 'grid', gap: 2 }}>
      <TextField label="Nazwa użytkownika" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" fullWidth sx={fieldSx} autoFocus={!defaultUsername} inputProps={{ maxLength: 24 }} />
      <PasswordField label="Hasło" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus={!!defaultUsername} inputProps={{ maxLength: 200 }} />
      {error && (
        <Alert severity={error.info ? 'info' : 'error'} sx={alertSx} role="alert">
          {error.text}
        </Alert>
      )}
      <Box sx={{ display: 'flex', gap: 1, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        {onCancel && <GhostButton onClick={onCancel}>{cancelLabel || 'Anuluj'}</GhostButton>}
        <GoldButton type="submit" disabled={busy}>{busy ? 'Logowanie...' : 'Zaloguj się'}</GoldButton>
      </Box>
    </Box>
  );
};
