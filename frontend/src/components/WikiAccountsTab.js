import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  Typography,
} from '@mui/material';
import { Refresh as RefreshIcon } from '@mui/icons-material';

const API_URL = process.env.REACT_APP_API_URL || '/api';
// Trasy pod /api/wiki wymagaja X-Wiki-Client przy zapisach (ochrona CSRF)
const authHeaders = () => ({ 'x-admin-password': sessionStorage.getItem('adminPass') || '', 'X-Wiki-Client': '1' });
const fmt = (iso) => {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('pl-PL', { dateStyle: 'medium', timeStyle: 'short' });
  } catch (e) {
    return '';
  }
};

const STATUS = {
  pending: { label: 'Oczekuje', color: 'warning' },
  active: { label: 'Aktywne', color: 'success' },
  rejected: { label: 'Odrzucone', color: 'default' },
  disabled: { label: 'Zablokowane', color: 'error' },
};
const ORDER = { pending: 0, active: 1, disabled: 2, rejected: 3 };

// Losowe haslo do resetu (admin przekazuje je uzytkownikowi)
const randomPassword = () => {
  const chars = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(14);
  window.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
};

// Zakladka "Konta wiki" w panelu admina: akceptacja rejestracji, blokowanie, reset hasla, usuwanie
const WikiAccountsTab = ({ onAuthChange }) => {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [reset, setReset] = useState(null); // { user, password }
  const [busyId, setBusyId] = useState(null);
  const [me, setMe] = useState(null); // stan logowania panelu z /api/admin/me
  const [disableOpen, setDisableOpen] = useState(false);
  const [disableConfirm, setDisableConfirm] = useState('');
  const [disabling, setDisabling] = useState(false);

  const loadMe = useCallback(async () => {
    try {
      const res = await fetch(`${API_URL}/admin/me`, { credentials: 'same-origin', headers: { 'x-admin-password': sessionStorage.getItem('adminPass') || '' } });
      setMe(await res.json());
    } catch (e) {
      /* karta bezpieczenstwa pokaze brak danych */
    }
  }, []);

  useEffect(() => {
    loadMe();
  }, [loadMe]);

  const disablePassword = async () => {
    setDisabling(true);
    setError('');
    try {
      const res = await fetch(`${API_URL}/admin/disable-password`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Nie udało się wyłączyć hasła');
      sessionStorage.removeItem('adminPass');
      setDisableOpen(false);
      setDisableConfirm('');
      setInfo('Hasło administratora zostało wyłączone. Do panelu logujesz się teraz tylko kontem administratora.');
      await loadMe();
      if (onAuthChange) onAuthChange();
    } catch (e) {
      setError(e.message);
      setDisableOpen(false);
    } finally {
      setDisabling(false);
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`${API_URL}/wiki/admin/users`, { headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Nie udało się pobrać kont wiki');
      setUsers(data.users || []);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const call = async (u, path, opts = {}, okText) => {
    setBusyId(u.id);
    setError('');
    setInfo('');
    try {
      const res = await fetch(`${API_URL}/wiki/admin/users/${encodeURIComponent(u.id)}${path}`, {
        method: opts.method || 'POST',
        headers: { ...authHeaders(), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Operacja nie powiodła się');
      if (okText) setInfo(okText);
      await load();
      if (path.endsWith('admin')) loadMe();
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const act = (u, action, confirmText, okText) => {
    if (confirmText && !window.confirm(confirmText)) return;
    call(u, `/${action}`, {}, okText);
  };

  const remove = (u) => {
    if (!window.confirm(`Usunąć konto „${u.username}”? Konto i jego sesje zostaną skasowane (strony wiki zostają). Tej operacji nie można cofnąć.`)) return;
    call(u, '', { method: 'DELETE' }, `Usunięto konto ${u.username}.`);
  };

  const submitReset = async () => {
    if (!reset || reset.password.length < 10) return;
    const ok = await call(reset.user, '/reset-password', { body: { password: reset.password } }, `Nowe hasło dla ${reset.user.username} ustawione. Przekaż je tej osobie – wszystkie jej sesje zostały wylogowane.`);
    if (ok) setReset(null);
  };

  const sorted = users.slice().sort((a, b) => (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9) || String(b.createdAt).localeCompare(String(a.createdAt)));
  const pending = users.filter((u) => u.status === 'pending').length;

  return (
    <Box sx={{ mb: 4 }}>
      <Card>
        <CardContent sx={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
          <Typography variant="h6" sx={{ fontWeight: 800, flex: 1 }}>👥 Konta wiki ({pending} oczekuje, razem {users.length})</Typography>
          <Button startIcon={<RefreshIcon />} onClick={load} disabled={loading}>Odśwież</Button>
        </CardContent>
      </Card>
      {/* Bezpieczenstwo logowania do panelu */}
      <Card sx={{ mt: 2, border: '2px solid', borderColor: 'warning.main' }}>
        <CardContent>
          <Typography variant="h6" sx={{ fontWeight: 800, mb: 1 }}>🔐 Bezpieczeństwo panelu</Typography>
          {!me ? (
            <Typography sx={{ color: 'text.secondary' }}>Wczytywanie...</Typography>
          ) : (
            <>
              <Typography>
                Jesteś zalogowany(-a) przez: <strong>{me.via === 'account' ? `konto administratora (${me.user ? me.user.username : ''})` : me.via === 'password' ? 'hasło administratora' : '—'}</strong>
              </Typography>
              <Typography>Aktywne konta administratora: <strong>{me.adminAccounts ?? 0}</strong></Typography>
              <Typography sx={{ mb: 1.5 }}>
                Logowanie hasłem administratora: <strong>{me.passwordLoginDisabled ? 'wyłączone' : 'włączone'}</strong>
              </Typography>
              {!me.passwordLoginDisabled && (
                <>
                  <Button
                    variant="contained"
                    color="error"
                    disabled={me.via !== 'account' || !(me.adminAccounts >= 1)}
                    onClick={() => setDisableOpen(true)}
                  >
                    Wyłącz hasło administratora
                  </Button>
                  <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>
                    {me.via === 'password'
                      ? 'Zaloguj się kontem administratora, aby wyłączyć hasło.'
                      : me.adminAccounts >= 1
                      ? 'Po wyłączeniu do panelu da się wejść tylko kontem z rolą administratora.'
                      : 'Najpierw nadaj komuś rolę administratora.'}
                  </Typography>
                </>
              )}
            </>
          )}
        </CardContent>
      </Card>
      {error && <Alert severity="error" sx={{ mt: 2 }} onClose={() => setError('')}>{error}</Alert>}
      {info && <Alert severity="success" sx={{ mt: 2 }} onClose={() => setInfo('')}>{info}</Alert>}
      {!loading && users.length === 0 && !error && <Typography sx={{ mt: 3, textAlign: 'center' }}>Nikt jeszcze nie założył konta w wiki.</Typography>}
      <Box sx={{ display: 'grid', gap: 1.5, mt: 2 }}>
        {sorted.map((u) => {
          const st = STATUS[u.status] || { label: u.status, color: 'default' };
          const busy = busyId === u.id;
          return (
            <Card key={u.id} sx={{ opacity: u.status === 'rejected' ? 0.7 : 1 }}>
              <CardContent>
                <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', mb: 1 }}>
                  <Typography sx={{ fontWeight: 800 }}>{u.username}</Typography>
                  {u.displayName && u.displayName !== u.username && <Typography sx={{ color: 'text.secondary' }}>({u.displayName})</Typography>}
                  <Chip size="small" label={st.label} color={st.color} />
                  {u.role === 'admin' && <Chip size="small" label="ADMIN" color="secondary" sx={{ fontWeight: 800 }} />}
                </Box>
                <Typography variant="caption" component="div" sx={{ color: 'text.secondary' }}>
                  Rejestracja: {fmt(u.createdAt)} · Zatwierdzone: {fmt(u.approvedAt)} · Ostatnie logowanie: {fmt(u.lastLoginAt)}
                  {u.emailMasked ? ` · E-mail: ${u.emailMasked}` : ''}
                </Typography>
                {u.note && (
                  <Typography sx={{ mt: 1, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontStyle: 'italic' }}>„{u.note}”</Typography>
                )}
                {u.status === 'active' && (
                  <Box sx={{ mt: 1.25, display: 'flex', gap: 1.5, alignItems: 'center', flexWrap: 'wrap' }}>
                    <Typography variant="body2" sx={{ fontWeight: 700 }}>Uprawnienia:</Typography>
                    {u.role === 'admin' ? (
                      <Typography variant="body2" sx={{ color: 'text.secondary' }}>administrator ma wszystkie</Typography>
                    ) : (
                      <Box component="label" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, cursor: busy ? 'wait' : 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={(u.permissions || []).includes('wakacje')}
                          disabled={busy}
                          onChange={(e) =>
                            call(
                              u,
                              '/permissions',
                              { body: { permissions: e.target.checked ? [...new Set([...(u.permissions || []), 'wakacje'])] : (u.permissions || []).filter((p) => p !== 'wakacje') } },
                              e.target.checked ? `${u.username} może teraz dodawać obiekty na stronie Wakacje.` : `${u.username} nie może już dodawać obiektów na stronie Wakacje.`
                            )
                          }
                        />
                        <Typography variant="body2">🏖️ Wakacje – dodawanie obiektów</Typography>
                      </Box>
                    )}
                  </Box>
                )}
                <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mt: 1.5 }}>
                  {(u.status === 'pending' || u.status === 'rejected') && (
                    <Button size="small" variant="contained" disabled={busy} onClick={() => act(u, 'approve', null, `Zaakceptowano konto ${u.username}.`)}>Akceptuj</Button>
                  )}
                  {u.status === 'pending' && (
                    <Button size="small" variant="outlined" disabled={busy} onClick={() => act(u, 'reject', `Odrzucić konto „${u.username}”?`)}>Odrzuć</Button>
                  )}
                  {u.status === 'active' && (
                    <Button size="small" variant="outlined" disabled={busy} onClick={() => act(u, 'disable', `Zablokować konto „${u.username}”? Zostanie od razu wylogowane.`)}>Zablokuj</Button>
                  )}
                  {u.status === 'disabled' && (
                    <Button size="small" variant="outlined" disabled={busy} onClick={() => act(u, 'enable', null, `Odblokowano konto ${u.username}.`)}>Odblokuj</Button>
                  )}
                  {u.status === 'active' && u.role !== 'admin' && (
                    <Button size="small" variant="outlined" disabled={busy} onClick={() => act(u, 'make-admin', `Nadać kontu „${u.username}” uprawnienia administratora? Będzie mogło zarządzać całym panelem i kontami.`, `${u.username} jest teraz administratorem.`)}>Nadaj administratora</Button>
                  )}
                  {u.status === 'active' && u.role === 'admin' && (
                    <Button size="small" variant="outlined" disabled={busy} onClick={() => act(u, 'revoke-admin', `Odebrać kontu „${u.username}” uprawnienia administratora?`, `Odebrano uprawnienia administratora: ${u.username}.`)}>Odbierz administratora</Button>
                  )}
                  <Button size="small" variant="outlined" disabled={busy} onClick={() => setReset({ user: u, password: randomPassword() })}>Resetuj hasło</Button>
                  <Button size="small" variant="outlined" color="error" disabled={busy} onClick={() => remove(u)}>Usuń</Button>
                </Box>
              </CardContent>
            </Card>
          );
        })}
      </Box>

      <Dialog open={disableOpen} onClose={() => !disabling && setDisableOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ bgcolor: '#fbf3e2' }}>Wyłączyć hasło administratora na stałe?</DialogTitle>
        <DialogContent>
          <Alert severity="warning" sx={{ mt: 2, mb: 2 }}>
            Tej operacji <strong>nie da się cofnąć z poziomu strony</strong>. Po wyłączeniu do panelu wejdzie tylko zalogowane konto z rolą administratora.
            Jedyny sposób przywrócenia hasła to usunięcie pliku <code>data/admin-config.json</code> na serwerze i restart aplikacji.
          </Alert>
          <Typography sx={{ mb: 1 }}>
            Aktywne konta administratora: <strong>{me ? me.adminAccounts : 0}</strong>. Upewnij się, że znasz hasło do swojego konta.
          </Typography>
          <TextField
            label="Wpisz WYŁĄCZ, aby potwierdzić"
            value={disableConfirm}
            onChange={(e) => setDisableConfirm(e.target.value)}
            fullWidth
            autoComplete="off"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDisableOpen(false)} disabled={disabling}>Anuluj</Button>
          <Button variant="contained" color="error" disabled={disabling || disableConfirm.trim().toUpperCase() !== 'WYŁĄCZ'} onClick={disablePassword}>
            {disabling ? 'Wyłączanie...' : 'Wyłącz hasło na stałe'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={!!reset} onClose={() => setReset(null)} maxWidth="xs" fullWidth>
        <DialogTitle sx={{ bgcolor: '#fbf3e2' }}>Nowe hasło dla {reset && reset.user.username}</DialogTitle>
        <DialogContent>
          <Typography sx={{ mt: 2, mb: 2 }}>
            Wpisz nowe hasło (min. 10 znaków) albo zostaw wygenerowane. Przekaż je tej osobie – zmieni je potem na stronie „Moje konto”.
          </Typography>
          <TextField
            label="Nowe hasło"
            value={reset ? reset.password : ''}
            onChange={(e) => setReset((r) => ({ ...r, password: e.target.value }))}
            fullWidth
            autoComplete="off"
            error={!!reset && reset.password.length < 10}
            helperText={reset && reset.password.length < 10 ? 'Co najmniej 10 znaków' : ' '}
            inputProps={{ maxLength: 200, spellCheck: false }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setReset((r) => ({ ...r, password: randomPassword() }))}>Wygeneruj inne</Button>
          <Button onClick={() => setReset(null)}>Anuluj</Button>
          <Button variant="contained" disabled={!reset || reset.password.length < 10 || busyId === (reset && reset.user.id)} onClick={submitReset}>Ustaw hasło</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default WikiAccountsTab;
