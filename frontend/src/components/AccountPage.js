// Ustawienia konta (strona /konto): awatar, wyswietlana nazwa, zmiana hasla, wylogowanie (tu i ze wszystkich urzadzen)
import React, { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Alert, Box, Container, TextField, Typography } from '@mui/material';
import { api } from '../wiki/wikiApi';
import { PasswordField, useWikiAuth } from '../wiki/WikiAuth';
import UserAvatar from './UserAvatar';
import { PhotoPicker } from '../quiz/Avatar';
import { alertSx, Card, dangerButtonSx, fieldSx, GhostButton, GoldButton, linkSx, PageHeading } from '../wiki/wikiUi';

const Section = ({ title, children }) => (
  <Box sx={{ mt: 3, pt: 2.5, borderTop: '1px solid rgba(var(--accent-rgb),0.2)' }}>
    <Typography variant="h6" component="h2" sx={{ color: 'var(--gold-light)', fontFamily: 'var(--font-display)', mb: 1.5 }}>{title}</Typography>
    {children}
  </Box>
);

const AccountPage = () => {
  const { user, updateUser, logout } = useWikiAuth();
  const navigate = useNavigate();
  const [displayName, setDisplayName] = useState(user.displayName || '');
  const [nameMsg, setNameMsg] = useState(null);
  const [pw, setPw] = useState({ current: '', next: '', next2: '' });
  const [pwMsg, setPwMsg] = useState(null);
  const [busy, setBusy] = useState('');
  const [avatarMsg, setAvatarMsg] = useState(null);

  useEffect(() => {
    document.title = 'Ustawienia konta - Ludzie Nikodema ⚙️';
  }, []);

  const saveName = async (e) => {
    e.preventDefault();
    setBusy('name');
    setNameMsg(null);
    try {
      const d = await api('/auth/profile', { method: 'PATCH', body: { displayName: displayName.trim() } });
      updateUser(d.user || { ...user, displayName: displayName.trim() });
      setNameMsg({ ok: true, text: 'Zapisano.' });
    } catch (err) {
      setNameMsg({ ok: false, text: err.message });
    } finally {
      setBusy('');
    }
  };

  // Zdjecie jest zmniejszane do 256x256 JPEG w przegladarce (PhotoPicker), a tu wysylane jako surowe bajty
  const saveAvatar = async (dataUrl) => {
    setAvatarMsg(null);
    setBusy('avatar');
    try {
      const blob = await (await fetch(dataUrl)).blob();
      const d = await api('/auth/avatar', { method: 'PUT', raw: blob });
      updateUser(d.user);
      setAvatarMsg({ ok: true, text: 'Awatar zapisany.' });
    } catch (err) {
      setAvatarMsg({ ok: false, text: err.message });
    } finally {
      setBusy('');
    }
  };

  const removeAvatar = async () => {
    setAvatarMsg(null);
    setBusy('avatar');
    try {
      const d = await api('/auth/avatar', { method: 'DELETE' });
      updateUser(d.user);
      setAvatarMsg({ ok: true, text: 'Awatar usunięty.' });
    } catch (err) {
      setAvatarMsg({ ok: false, text: err.message });
    } finally {
      setBusy('');
    }
  };

  const changePassword = async (e) => {
    e.preventDefault();
    setPwMsg(null);
    if (pw.next.length < 10) return setPwMsg({ ok: false, text: 'Nowe hasło musi mieć co najmniej 10 znaków.' });
    if (pw.next !== pw.next2) return setPwMsg({ ok: false, text: 'Nowe hasła się różnią.' });
    setBusy('pw');
    try {
      await api('/auth/change-password', { method: 'POST', body: { currentPassword: pw.current, newPassword: pw.next }, auth: false });
      setPw({ current: '', next: '', next2: '' });
      setPwMsg({ ok: true, text: 'Hasło zmienione. Pozostałe urządzenia zostały wylogowane.' });
    } catch (err) {
      let text = err.message;
      if (err.status === 401) text = err.code === 'auth' ? 'Sesja wygasła – odśwież stronę i zaloguj się ponownie.' : 'Obecne hasło jest nieprawidłowe.';
      setPwMsg({ ok: false, text });
    } finally {
      setBusy('');
    }
  };

  const doLogout = async (all) => {
    if (all && !window.confirm('Wylogować ze wszystkich urządzeń, także z tego?')) return;
    setBusy(all ? 'all' : 'one');
    await logout(all).catch(() => {});
    navigate('/', { replace: true });
  };

  return (
    <Card>
      <PageHeading sub={`Login: ${user.username}${user.role === 'admin' ? ' · administrator' : ''}`}>Ustawienia konta</PageHeading>
      {user.role === 'admin' && (
        <Typography sx={{ fontSize: '0.9rem' }}>
          <Box component={Link} to="/admin" sx={linkSx}>🔐 Panel administratora</Box>
        </Typography>
      )}

      <Section title="Awatar">
        <Box sx={{ display: 'flex', gap: 3, alignItems: 'center', flexWrap: 'wrap' }}>
          <UserAvatar user={user} size={96} />
          <Box sx={{ flex: '1 1 240px' }}>
            <Typography sx={{ color: 'var(--ink-dim)', mb: 1.5 }}>
              Zdjęcie widoczne w menu konta i przy dodanych przez Ciebie obiektach. Zmniejszymy je automatycznie.
            </Typography>
            <Box sx={{ display: 'flex', justifyContent: 'flex-start' }}>
              <PhotoPicker onPick={saveAvatar} onRemove={removeAvatar} hasPhoto={!!user.avatar} busy={busy === 'avatar'} compact />
            </Box>
          </Box>
        </Box>
        {avatarMsg && <Alert severity={avatarMsg.ok ? 'success' : 'error'} sx={{ ...alertSx, mt: 1.5 }}>{avatarMsg.text}</Alert>}
      </Section>

      <Section title="Wyświetlana nazwa">
        <Box component="form" onSubmit={saveName} sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <TextField label="Nazwa widoczna w historii zmian" value={displayName} onChange={(e) => setDisplayName(e.target.value)} sx={{ ...fieldSx, flex: '1 1 260px' }} inputProps={{ maxLength: 40 }} />
          <GoldButton type="submit" disabled={busy === 'name'} sx={{ mt: 1 }}>Zapisz</GoldButton>
        </Box>
        {nameMsg && <Alert severity={nameMsg.ok ? 'success' : 'error'} sx={{ ...alertSx, mt: 1.5 }}>{nameMsg.text}</Alert>}
      </Section>

      <Section title="Zmiana hasła">
        <Box component="form" onSubmit={changePassword} sx={{ display: 'grid', gap: 2, maxWidth: 460 }}>
          {/* ukryte pole z loginem pomaga menedzerom hasel */}
          <input type="text" name="username" autoComplete="username" value={user.username} readOnly hidden />
          <PasswordField label="Obecne hasło" value={pw.current} onChange={(e) => setPw((s) => ({ ...s, current: e.target.value }))} autoComplete="current-password" inputProps={{ maxLength: 200 }} />
          <PasswordField label="Nowe hasło (min. 10 znaków)" value={pw.next} onChange={(e) => setPw((s) => ({ ...s, next: e.target.value }))} autoComplete="new-password" inputProps={{ maxLength: 200 }} />
          <PasswordField label="Powtórz nowe hasło" value={pw.next2} onChange={(e) => setPw((s) => ({ ...s, next2: e.target.value }))} autoComplete="new-password" inputProps={{ maxLength: 200 }} />
          {pwMsg && <Alert severity={pwMsg.ok ? 'success' : 'error'} sx={alertSx}>{pwMsg.text}</Alert>}
          <Box><GoldButton type="submit" disabled={busy === 'pw' || !pw.current || !pw.next}>Zmień hasło</GoldButton></Box>
        </Box>
      </Section>

      <Section title="Wylogowanie">
        <Typography sx={{ color: 'var(--ink-dim)', mb: 1.5 }}>
          Pozostajesz zalogowany(-a) na tym urządzeniu nawet po zamknięciu przeglądarki (do 30 dni bez aktywności).
        </Typography>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          <GhostButton onClick={() => doLogout(false)} disabled={!!busy}>Wyloguj</GhostButton>
          <GhostButton onClick={() => doLogout(true)} disabled={!!busy} sx={dangerButtonSx}>Wyloguj ze wszystkich urządzeń</GhostButton>
        </Box>
      </Section>
    </Card>
  );
};

// Strona /konto: tylko dla zalogowanych (gosc trafia na logowanie i wraca tutaj)
const AccountSettingsPage = () => {
  const auth = useWikiAuth();
  if (!auth || auth.status === 'loading') return <Typography sx={{ textAlign: 'center', color: 'var(--ink-dim)', py: 10, position: 'relative', zIndex: 20 }}>Ładowanie...</Typography>;
  if (auth.status !== 'user') return <Navigate to="/wiki/logowanie?next=%2Fkonto" replace />;
  return (
    <Container maxWidth="md" sx={{ py: { xs: 3, md: 5 }, position: 'relative', zIndex: 20 }}>
      <AccountPage />
    </Container>
  );
};

export default AccountSettingsPage;
