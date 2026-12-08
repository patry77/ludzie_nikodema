// Uklad wiki: pasek boczny (szukajka, nawigacja, ostatnie zmiany, kategorie) + tresc.
// Na telefonie pasek boczny jest wysuwana szuflada.
import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Box, Button, Drawer, IconButton, InputAdornment, TextField, Typography } from '@mui/material';
import { Close as CloseIcon, Menu as MenuIcon, Search as SearchIcon } from '@mui/icons-material';
import { api, categoryPath, pagePath } from './wikiApi';
import { useWikiAuth } from './WikiAuth';
import { fieldSx, linkSx } from './wikiUi';

const NAV = [
  { to: '/wiki', label: '🏠 Strona główna', exact: true },
  { to: '/wiki/nowa', label: '✏️ Nowa strona' },
  { to: '/wiki/ostatnie', label: '🕒 Ostatnie zmiany' },
  { to: '/wiki/kategorie', label: '🏷️ Kategorie' },
  { to: '/wiki/wszystkie', label: '📄 Wszystkie strony' },
  { to: '/wiki/kosz', label: '🗑️ Kosz' },
  { to: '/konto', label: '👤 Ustawienia konta' },
];

const navSx = (active) => ({
  justifyContent: 'flex-start',
  color: active ? '#1a1205' : 'var(--ink)',
  background: active ? 'linear-gradient(120deg, var(--gold-light), var(--gold) 55%, var(--gold-deep))' : 'transparent',
  borderRadius: '12px',
  px: 1.5,
  py: 0.6,
  fontWeight: active ? 700 : 500,
  '&:hover': { background: active ? undefined : 'rgba(255,255,255,0.08)' },
});

const SectionTitle = ({ children }) => (
  <Typography sx={{ color: 'var(--gold)', fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', mt: 2.5, mb: 0.75 }}>
    {children}
  </Typography>
);

const SidebarContent = ({ onNavigate }) => {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { user, epoch } = useWikiAuth();
  const [q, setQ] = useState('');
  const [recent, setRecent] = useState([]);
  const [cats, setCats] = useState([]);
  const [randomBusy, setRandomBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    api('/recent?limit=30')
      .then((d) => {
        // jedna pozycja na strone
        const seen = new Set();
        const uniq = (d.changes || []).filter((c) => !seen.has(c.slug) && seen.add(c.slug) && c.kind !== 'delete');
        if (alive) setRecent(uniq.slice(0, 6));
      })
      .catch(() => {});
    api('/categories').then((d) => alive && setCats((d.categories || []).slice().sort((a, b) => b.count - a.count).slice(0, 8))).catch(() => {});
    return () => {
      alive = false;
    };
  }, [pathname, epoch]);

  const search = (e) => {
    e.preventDefault();
    if (!q.trim()) return;
    navigate(`/wiki/szukaj?q=${encodeURIComponent(q.trim())}`);
    if (onNavigate) onNavigate();
  };

  const random = async () => {
    setRandomBusy(true);
    try {
      const d = await api('/random');
      if (d.slug) navigate(pagePath(d.slug));
      if (onNavigate) onNavigate();
    } catch (e) {
      /* nic */
    } finally {
      setRandomBusy(false);
    }
  };

  const isActive = (item) => (item.exact ? pathname === item.to || pathname === '/wiki/' || pathname === pagePath('start') : pathname.startsWith(item.to));

  return (
    <Box component="nav" aria-label="Nawigacja wiki">
      <Box component="form" onSubmit={search} role="search">
        <TextField
          size="small"
          placeholder="Szukaj w wiki..."
          value={q}
          onChange={(e) => setQ(e.target.value)}
          fullWidth
          sx={fieldSx}
          inputProps={{ 'aria-label': 'Szukaj w wiki', maxLength: 200 }}
          InputProps={{
            endAdornment: (
              <InputAdornment position="end">
                <IconButton type="submit" size="small" aria-label="Szukaj" edge="end">
                  <SearchIcon />
                </IconButton>
              </InputAdornment>
            ),
          }}
        />
      </Box>
      <Box sx={{ display: 'grid', gap: 0.25, mt: 2 }}>
        {NAV.map((item) => (
          <Button key={item.to} component={Link} to={item.to} onClick={onNavigate} sx={navSx(isActive(item))}>
            {item.label}
          </Button>
        ))}
        <Button onClick={random} disabled={randomBusy} sx={navSx(false)}>🎲 Losowa strona</Button>
      </Box>

      {recent.length > 0 && (
        <>
          <SectionTitle>Ostatnio zmieniane</SectionTitle>
          <Box component="ul" sx={{ listStyle: 'none', p: 0, m: 0, display: 'grid', gap: 0.5 }}>
            {recent.map((c) => (
              <li key={`${c.slug}-${c.rev}`}>
                <Box component={Link} to={pagePath(c.slug)} onClick={onNavigate} sx={{ ...linkSx, fontSize: '0.9rem', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {c.title}
                </Box>
              </li>
            ))}
          </Box>
        </>
      )}

      {cats.length > 0 && (
        <>
          <SectionTitle>Kategorie</SectionTitle>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
            {cats.map((c) => (
              <Box
                key={c.name}
                component={Link}
                to={categoryPath(c.name)}
                onClick={onNavigate}
                sx={{ fontSize: '0.8rem', color: 'var(--ink)', textDecoration: 'none', border: '1px solid rgba(var(--accent-rgb),0.4)', borderRadius: '999px', px: 1.1, py: 0.2, '&:hover': { borderColor: 'var(--gold)', color: 'var(--gold-light)' } }}
              >
                {c.name} <span style={{ color: 'var(--ink-dim)' }}>{c.count}</span>
              </Box>
            ))}
          </Box>
        </>
      )}

      {user && (
        <Typography sx={{ mt: 3, fontSize: '0.8rem', color: 'var(--ink-dim)' }}>
          Zalogowano jako <strong style={{ color: 'var(--ink)' }}>{user.displayName || user.username}</strong>
        </Typography>
      )}
    </Box>
  );
};

const WikiLayout = ({ children }) => {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  return (
    <Box className="wiki-root" sx={{ maxWidth: 1280, mx: 'auto', px: { xs: 1.5, md: 3 }, py: { xs: 2, md: 4 }, position: 'relative', zIndex: 20 }}>
      {/* Pasek na telefonie */}
      <Box sx={{ display: { xs: 'flex', md: 'none' }, alignItems: 'center', gap: 1, mb: 1.5 }}>
        <Button onClick={() => setOpen(true)} startIcon={<MenuIcon />} variant="outlined" sx={{ color: 'var(--ink)', borderColor: 'rgba(var(--accent-rgb),0.5)' }}>
          Menu wiki
        </Button>
        <Typography component={Link} to="/wiki" className="gold-text" sx={{ fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: '1.3rem', textDecoration: 'none', ml: 'auto' }}>
          Wiki
        </Typography>
      </Box>
      <Drawer
        anchor="left"
        open={open}
        onClose={() => setOpen(false)}
        PaperProps={{ sx: { background: 'var(--night-2)', color: 'var(--ink)', width: 290, p: 2, borderRight: '1px solid rgba(var(--accent-rgb),0.3)' } }}
      >
        <Box sx={{ display: 'flex', justifyContent: 'flex-end', mb: 1 }}>
          <IconButton aria-label="Zamknij menu wiki" onClick={() => setOpen(false)} sx={{ color: 'var(--ink)' }}>
            <CloseIcon />
          </IconButton>
        </Box>
        <SidebarContent onNavigate={() => setOpen(false)} />
      </Drawer>

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '250px minmax(0, 1fr)' }, gap: 3, alignItems: 'start' }}>
        <Box className="glass" sx={{ display: { xs: 'none', md: 'block' }, p: 2.5, borderRadius: '20px', position: 'sticky', top: 96, maxHeight: 'calc(100vh - 110px)', overflowY: 'auto', scrollbarWidth: 'thin', scrollbarColor: 'rgba(var(--accent-rgb),0.4) transparent' }}>
          <Typography component={Link} to="/wiki" className="gold-text" sx={{ fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: '1.7rem', textDecoration: 'none', display: 'block', mb: 2 }}>
            Wiki 📚
          </Typography>
          <SidebarContent />
        </Box>
        <Box sx={{ minWidth: 0 }}>{children}</Box>
      </Box>
    </Box>
  );
};

export default WikiLayout;
