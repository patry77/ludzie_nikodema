import React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Box, Button, Divider, IconButton, ListItemIcon, Menu, MenuItem, Typography, Drawer, List, ListItemButton, ListItemText } from '@mui/material';
import { Menu as MenuIcon } from '@mui/icons-material';
import Logo from './Logo';
import UserAvatar from './UserAvatar';
import { useSiteTheme } from '../ThemeContext';
import { useWikiAuth } from '../wiki/WikiAuth';

// Pelne menu poziome miesci sie dopiero od tej szerokosci (jest dlugie, a po lewej sa przyciski konta)
const WIDE = '@media (min-width:1360px)';
const goldGrad = 'linear-gradient(120deg, var(--gold-light), var(--gold) 55%, var(--gold-deep))';

// Przyciski konta po lewej: logowanie i rejestracja albo awatar z menu (ustawienia konta, wylogowanie)
const AccountArea = ({ onNavigate }) => {
  const auth = useWikiAuth();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const [anchor, setAnchor] = React.useState(null);
  if (!auth || auth.status === 'loading') return <Box sx={{ width: 40, height: 40 }} aria-hidden="true" />;

  if (auth.status !== 'user') {
    const here = pathname.startsWith('/wiki/logowanie') || pathname.startsWith('/wiki/rejestracja') ? '/wiki' : `${pathname}${search}`;
    return (
      <Box sx={{ display: 'flex', gap: 0.75, alignItems: 'center' }}>
        <Button
          component={Link}
          to={`/wiki/logowanie?next=${encodeURIComponent(here)}`}
          size="small"
          sx={{ whiteSpace: 'nowrap', fontWeight: 700, color: '#1a1205', background: goldGrad, px: 1.75, '&:hover': { filter: 'brightness(1.08)', background: goldGrad } }}
        >
          Zaloguj
        </Button>
        <Button
          component={Link}
          to="/wiki/rejestracja"
          size="small"
          sx={{ display: { xs: 'none', sm: 'inline-flex' }, whiteSpace: 'nowrap', fontWeight: 700, color: 'var(--ink)', border: '1px solid rgba(var(--accent-rgb),0.55)', px: 1.75, '&:hover': { background: 'rgba(255,255,255,0.1)' } }}
        >
          Załóż konto
        </Button>
      </Box>
    );
  }

  const user = auth.user;
  const close = () => setAnchor(null);
  const go = (to) => {
    close();
    if (onNavigate) onNavigate();
    navigate(to);
  };
  const doLogout = async () => {
    close();
    if (onNavigate) onNavigate();
    await auth.logout(false).catch(() => {});
  };
  return (
    <>
      <Button
        onClick={(e) => setAnchor(e.currentTarget)}
        aria-label={`Konto: ${user.displayName}`}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        sx={{ display: 'flex', gap: 1, textTransform: 'none', color: 'var(--ink)', px: 0.75, borderRadius: 99, '&:hover': { background: 'rgba(255,255,255,0.1)' } }}
      >
        <UserAvatar user={user} size={34} />
        <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' }, maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 700 }}>
          {user.displayName}
        </Box>
      </Button>
      <Menu anchorEl={anchor} open={!!anchor} onClose={close} PaperProps={{ sx: { mt: 1, minWidth: 230, background: 'var(--night-2)', color: 'var(--ink)', border: '1px solid rgba(var(--accent-rgb),0.35)' } }}>
        <Box sx={{ px: 2, py: 1.25, display: 'flex', gap: 1.25, alignItems: 'center' }}>
          <UserAvatar user={user} size={42} />
          <Box sx={{ minWidth: 0 }}>
            <Typography sx={{ fontWeight: 800, lineHeight: 1.2, overflow: 'hidden', textOverflow: 'ellipsis' }}>{user.displayName}</Typography>
            <Typography variant="caption" sx={{ color: 'var(--ink-dim)' }}>
              {user.username}
              {user.role === 'admin' ? ' · administrator' : ''}
            </Typography>
          </Box>
        </Box>
        <Divider sx={{ borderColor: 'rgba(var(--accent-rgb),0.25)' }} />
        <MenuItem onClick={() => go('/konto')}>
          <ListItemIcon sx={{ minWidth: 30 }}>⚙️</ListItemIcon>Ustawienia konta
        </MenuItem>
        <MenuItem onClick={() => go('/teleturniej/moje')}>
          <ListItemIcon sx={{ minWidth: 30 }}>📝</ListItemIcon>Moje pytania
        </MenuItem>
        {user.role === 'admin' && (
          <MenuItem onClick={() => go('/admin')}>
            <ListItemIcon sx={{ minWidth: 30 }}>🔐</ListItemIcon>Panel administratora
          </MenuItem>
        )}
        <Divider sx={{ borderColor: 'rgba(var(--accent-rgb),0.25)' }} />
        <MenuItem onClick={doLogout}>
          <ListItemIcon sx={{ minWidth: 30 }}>🚪</ListItemIcon>Wyloguj się
        </MenuItem>
      </Menu>
    </>
  );
};

// Girlanda: lampki w motywie swiatecznym, w pozostalych cienka kolorowa linia.
const Garland = ({ kind, colors }) => {
  if (kind !== 'bulbs') {
    return (
      <Box
        aria-hidden="true"
        sx={{ height: 3, background: `linear-gradient(90deg, ${colors.join(', ')}, ${colors[0]})`, opacity: 0.9 }}
      />
    );
  }
  return (
    <Box
      aria-hidden="true"
      sx={{
        display: 'flex',
        justifyContent: 'space-around',
        px: 2,
        height: 18,
        overflow: 'hidden',
        borderTop: '2px solid rgba(255,255,255,0.12)',
      }}
    >
      {Array.from({ length: 28 }, (_, i) => {
        const color = colors[i % colors.length];
        return (
          <span
            key={i}
            className="bulb"
            style={{
              background: color,
              boxShadow: `0 0 10px 2px ${color}88`,
              animationDelay: `${(i % 7) * 0.35}s`,
              marginTop: 6 + (i % 2) * 2,
            }}
          />
        );
      })}
    </Box>
  );
};

const Navbar = () => {
  const { pathname } = useLocation();
  const { preset, sitePreset } = useSiteTheme();
  const auth = useWikiAuth();
  const loggedIn = !!auth && auth.status === 'user';
  const [open, setOpen] = React.useState(false);

  // Karta "Mikolajki" jest widoczna tylko w motywie swiatecznym
  const links = [
    { to: '/', label: sitePreset.menuTitle },
    ...(sitePreset.mikolajki ? [{ to: '/mikolajki', label: 'Mikołajki 🎁' }] : []),
    { to: '/teleturniej', label: 'Teleturniej 🎤' },
    ...(loggedIn ? [{ to: '/teleturniej/moje', label: 'Moje pytania 📝' }] : []),
    { to: '/archiwum', label: 'Archiwum' },
    { to: '/wakacje', label: 'Wakacje' },
    { to: '/propozycje', label: 'Propozycje 💡' },
    { to: '/wiki', label: 'Wiki' },
  ];

  // "Teleturniej" nie swieci sie na /teleturniej/moje (ma wlasna pozycje)
  const isActive = (to) => (to === '/' ? pathname === '/' : to === '/teleturniej' ? pathname.startsWith(to) && !pathname.startsWith('/teleturniej/moje') : pathname.startsWith(to));

  return (
    <header
      style={{
        position: 'sticky',
        top: 0,
        zIndex: 40,
        background: 'color-mix(in srgb, var(--night) 72%, transparent)',
        backdropFilter: 'blur(14px)',
        WebkitBackdropFilter: 'blur(14px)',
        borderBottom: '1px solid rgba(var(--accent-rgb), 0.25)',
      }}
    >
      <Box sx={{ width: '100%', px: { xs: 2, md: 3 }, py: 1.25, display: 'flex', alignItems: 'center', gap: { xs: 1, md: 2 }, [WIDE]: { display: 'grid', gridTemplateColumns: '1fr auto 1fr' } }}>
        <Typography
          component={Link}
          to="/"
          aria-label="Ludzie Nikodema - strona główna"
          sx={{ textDecoration: 'none', display: 'flex', alignItems: 'center', flexShrink: 0 }}
        >
          <Logo size={42} />
        </Typography>

        {/* logo po lewej, menu posrodku, panel uzytkownika po prawej */}
        <Box sx={{ display: 'none', [WIDE]: { display: 'flex' }, gap: 0.5, flexWrap: 'nowrap' }}>
          {links.map((l) => (
            <Button
              key={l.to}
              component={Link}
              to={l.to}
              sx={{
                whiteSpace: 'nowrap',
                px: 1.25,
                color: isActive(l.to) ? '#1a1205' : 'var(--ink)',
                background: isActive(l.to) ? 'linear-gradient(120deg, var(--gold-light), var(--gold) 55%, var(--gold-deep))' : 'transparent',
                '&:hover': { background: isActive(l.to) ? undefined : 'rgba(255,255,255,0.1)' },
              }}
            >
              {l.label}
            </Button>
          ))}
        </Box>

        {/* panel uzytkownika po prawej */}
        <Box sx={{ ml: 'auto', justifySelf: 'end', display: 'flex', alignItems: 'center', gap: 0.5, flexShrink: 0 }}>
          <AccountArea />
          <IconButton
            aria-label="Menu nawigacji"
            onClick={() => setOpen(true)}
            sx={{ display: 'inline-flex', [WIDE]: { display: 'none' }, color: 'var(--ink)' }}
          >
            <MenuIcon />
          </IconButton>
        </Box>
      </Box>
      <Garland kind={preset.garland} colors={preset.colors.garland} />

      <Drawer
        anchor="right"
        open={open}
        onClose={() => setOpen(false)}
        PaperProps={{ sx: { background: 'var(--night-2)', color: 'var(--ink)', width: 250, borderLeft: '1px solid rgba(var(--accent-rgb),0.3)' } }}
      >
        {!loggedIn && auth && auth.status === 'anon' && (
          <Box sx={{ px: 2, pt: 3, display: 'flex', gap: 1 }}>
            <Button component={Link} to="/wiki/rejestracja" onClick={() => setOpen(false)} fullWidth size="small" sx={{ color: 'var(--ink)', border: '1px solid rgba(var(--accent-rgb),0.55)' }}>
              Załóż konto
            </Button>
          </Box>
        )}
        <List sx={{ pt: 2 }}>
          {links.map((l) => (
            <ListItemButton key={l.to} component={Link} to={l.to} onClick={() => setOpen(false)} selected={isActive(l.to)}>
              <ListItemText primary={l.label} />
            </ListItemButton>
          ))}
        </List>
      </Drawer>
    </header>
  );
};

export default Navbar;
