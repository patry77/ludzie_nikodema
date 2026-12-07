// Widok strony wiki: tresc, spis tresci, kategorie, linkujace strony, akcje (edycja, historia, nazwa, usuwanie)
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Alert, Box, Breadcrumbs, Chip, Dialog, DialogActions, DialogContent, DialogTitle, TextField, Typography } from '@mui/material';
import { Delete as DeleteIcon, DriveFileRenameOutline as RenameIcon, Edit as EditIcon, History as HistoryIcon } from '@mui/icons-material';
import { api, categoryPath, fmtDate, pagePath, slugify, userName } from './wikiApi';
import { useWikiData } from './wikiData';
import { useWikiAuth } from './WikiAuth';
import WikiMarkdown from './WikiMarkdown';
import Infobox from './Infobox';
import { normalizeInfobox } from './infoboxModel';
import { alertSx, Card, dangerButtonSx, dialogProps, fieldSx, GhostButton, GoldButton, linkSx, Loading } from './wikiUi';

export const setWikiTitle = (title) => {
  document.title = title ? `${title} – Wiki – Ludzie Nikodema` : 'Wiki – Ludzie Nikodema 📚';
};

// Spis tresci budowany z naglowkow wyrenderowanej tresci (id nadaje WikiMarkdown)
const Toc = ({ items }) => {
  const [open, setOpen] = useState(true);
  if (items.length < 3) return null;
  const minLevel = Math.min(...items.map((i) => i.level));
  return (
    <Box component="nav" aria-label="Spis treści" sx={{ border: '1px solid rgba(var(--accent-rgb),0.3)', borderRadius: '14px', p: 1.5, mb: 3, background: 'rgba(0,0,0,0.15)', display: 'inline-block', minWidth: { xs: '100%', sm: 260 }, maxWidth: '100%' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Typography sx={{ fontWeight: 700, color: 'var(--gold)' }}>Spis treści</Typography>
        <button type="button" className="wiki-textbtn" onClick={() => setOpen((o) => !o)} aria-expanded={open} style={{ fontSize: '0.85rem' }}>
          {open ? 'ukryj' : 'pokaż'}
        </button>
      </Box>
      {open && (
        <Box component="ol" className="wiki-toc" sx={{ listStyle: 'none', m: 0, mt: 1, p: 0, fontSize: '0.92rem' }}>
          {items.map((it) => (
            <li key={it.id} style={{ paddingLeft: `${(it.level - minLevel) * 14}px` }}>
              <a href={`#${it.id}`}>{it.text}</a>
            </li>
          ))}
        </Box>
      )}
    </Box>
  );
};

const RenameDialog = ({ page, onClose, onDone }) => {
  const [title, setTitle] = useState(page.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const newSlug = slugify(title);
  const submit = async (e) => {
    e.preventDefault();
    if (!title.trim() || !newSlug) return setError('Podaj nowy tytuł.');
    setBusy(true);
    setError('');
    try {
      const d = await api(`/pages/${encodeURIComponent(page.slug)}/rename`, { method: 'POST', body: { newTitle: title.trim(), newSlug } });
      onDone((d.page && d.page.slug) || newSlug);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth {...dialogProps}>
      <Box component="form" onSubmit={submit}>
        <DialogTitle sx={{ fontFamily: 'var(--font-display)' }}>Zmień nazwę strony</DialogTitle>
        <DialogContent>
          <TextField label="Nowy tytuł" value={title} onChange={(e) => setTitle(e.target.value)} fullWidth autoFocus sx={{ ...fieldSx, mt: 1 }} inputProps={{ maxLength: 120 }} helperText={`Adres: /wiki/strona/${newSlug || '…'} – stary adres będzie przekierowywał na nowy.`} />
          {error && <Alert severity="error" sx={{ ...alertSx, mt: 2 }}>{error}</Alert>}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <GhostButton onClick={onClose}>Anuluj</GhostButton>
          <GoldButton type="submit" disabled={busy || title.trim() === page.title}>Zmień nazwę</GoldButton>
        </DialogActions>
      </Box>
    </Dialog>
  );
};

const PageView = ({ slugOverride }) => {
  const params = useParams();
  const slug = slugOverride || params.slug;
  const [search] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { refreshTitles } = useWikiData();
  const { epoch } = useWikiAuth();
  const [state, setState] = useState({ status: 'loading' });
  const [toc, setToc] = useState([]);
  const [dialog, setDialog] = useState(null); // 'rename' | 'delete'
  const [actionError, setActionError] = useState('');
  const contentRef = useRef(null);

  const load = useCallback(async () => {
    setState({ status: 'loading' });
    try {
      const d = await api(`/pages/${encodeURIComponent(slug)}`);
      const page = d.page;
      if (page && page.slug && page.slug !== slug) {
        navigate(pagePath(page.slug) + location.hash, { replace: true, state: { redirectedFrom: d.redirectedFrom || slug } });
        return;
      }
      setState({ status: 'ok', page, backlinks: d.backlinks || [], redirectedFrom: d.redirectedFrom });
      setWikiTitle(page.title);
    } catch (e) {
      if (e.status === 404) {
        setState({ status: 'missing', suggestedTitle: search.get('tytul') || e.data.suggestedTitle || slug, deleted: e.data.code === 'deleted' || !!e.data.deleted });
        setWikiTitle('Strona nie istnieje');
      } else setState({ status: 'error', error: e.message });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, epoch]);

  useEffect(() => {
    load();
  }, [load]);

  // Spis tresci i przewiniecie do #kotwicy po wyrenderowaniu
  const content = state.page && state.page.content;
  useLayoutEffect(() => {
    if (!contentRef.current) return setToc([]);
    const hs = Array.from(contentRef.current.querySelectorAll('h1[id], h2[id], h3[id], h4[id]'));
    setToc(hs.map((h) => ({ id: h.id, text: h.textContent, level: Number(h.tagName[1]) })));
    if (location.hash) {
      let id = location.hash.slice(1);
      try {
        id = decodeURIComponent(id);
      } catch (e) {
        /* zostaje surowy */
      }
      const el = document.getElementById(id);
      if (el) el.scrollIntoView();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content]);

  const remove = async () => {
    setActionError('');
    try {
      await api(`/pages/${encodeURIComponent(slug)}`, { method: 'DELETE' });
      setDialog(null);
      refreshTitles();
      navigate('/wiki/kosz', { state: { deleted: state.page.title } });
    } catch (e) {
      setDialog(null);
      setActionError(e.message);
    }
  };

  if (state.status === 'loading') return <Loading />;
  if (state.status === 'error') {
    return (
      <Card>
        <Alert severity="error" sx={alertSx} action={<GhostButton size="small" onClick={load}>Spróbuj ponownie</GhostButton>}>
          {state.error}
        </Alert>
      </Card>
    );
  }
  if (state.status === 'missing') {
    const t = state.suggestedTitle;
    return (
      <Card>
        <Typography variant="h4" component="h1" className="gold-text" sx={{ mb: 1, wordBreak: 'break-word' }}>{t}</Typography>
        <Typography sx={{ color: 'var(--ink-dim)', mb: 3 }}>
          {state.deleted ? 'Ta strona została usunięta – możesz ją przywrócić z kosza albo napisać od nowa.' : 'Ta strona jeszcze nie istnieje. Możesz ją utworzyć!'}
        </Typography>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          <GoldButton component={Link} to={`/wiki/nowa?tytul=${encodeURIComponent(t)}`} startIcon={<EditIcon />}>Utwórz stronę „{t}”</GoldButton>
          <GhostButton component={Link} to={`/wiki/szukaj?q=${encodeURIComponent(t)}`}>Szukaj podobnych</GhostButton>
          {state.deleted && <GhostButton component={Link} to="/wiki/kosz">Kosz</GhostButton>}
        </Box>
      </Card>
    );
  }

  const { page, backlinks } = state;
  const redirectedFrom = (location.state && location.state.redirectedFrom) || state.redirectedFrom;
  const categories = page.categories || [];
  const isStart = page.slug === 'start';
  const hasCard = !!normalizeInfobox(page.infobox);

  return (
    <Box>
      <Card component="article" sx={{ p: { xs: 2.5, md: 4 } }}>
        <Breadcrumbs aria-label="Okruszki" sx={{ mb: 1, fontSize: '0.85rem', '& .MuiBreadcrumbs-separator': { color: 'var(--ink-dim)' } }}>
          <Box component={Link} to="/wiki" sx={linkSx}>Wiki</Box>
          {categories[0] && !isStart && <Box component={Link} to={categoryPath(categories[0])} sx={linkSx}>{categories[0]}</Box>}
          <Typography component="span" sx={{ color: 'var(--ink-dim)', fontSize: 'inherit' }}>{page.title}</Typography>
        </Breadcrumbs>
        <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 2, flexWrap: 'wrap', mb: 1 }}>
          <Typography variant="h3" component="h1" className="gold-text" sx={{ flex: '1 1 300px', fontSize: { xs: '1.9rem', md: '2.6rem' }, wordBreak: 'break-word' }}>
            {page.title}
          </Typography>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            <GoldButton size="small" component={Link} to={`/wiki/edytuj/${encodeURIComponent(page.slug)}`} startIcon={<EditIcon />}>Edytuj</GoldButton>
            <GhostButton size="small" component={Link} to={`/wiki/historia/${encodeURIComponent(page.slug)}`} startIcon={<HistoryIcon />}>Historia</GhostButton>
            <GhostButton size="small" onClick={() => setDialog('rename')} startIcon={<RenameIcon />}>Zmień nazwę</GhostButton>
            {!isStart && <GhostButton size="small" onClick={() => setDialog('delete')} startIcon={<DeleteIcon />} sx={dangerButtonSx}>Usuń</GhostButton>}
          </Box>
        </Box>
        {redirectedFrom && (
          <Typography sx={{ color: 'var(--ink-dim)', fontSize: '0.88rem', mb: 1 }}>(Przekierowano z „{redirectedFrom}”)</Typography>
        )}
        <Typography sx={{ color: 'var(--ink-dim)', fontSize: '0.88rem', mb: 3 }}>
          Ostatnio edytował(a) <strong style={{ color: 'var(--ink)' }}>{userName(page.updatedBy)}</strong>, {fmtDate(page.updatedAt)} · wersja {page.rev}
        </Typography>
        {actionError && <Alert severity="error" sx={{ ...alertSx, mb: 2 }} onClose={() => setActionError('')}>{actionError}</Alert>}
        <div className={hasCard ? 'wiki-has-infobox' : undefined}>
        <Infobox infobox={page.infobox} pageTitle={page.title} editTo={`/wiki/edytuj/${encodeURIComponent(page.slug)}?karta=1`} />
        <Toc items={toc} />
        <div ref={contentRef}>
          {page.content && page.content.trim() ? (
            <WikiMarkdown content={page.content} />
          ) : (
            <Typography sx={{ color: 'var(--ink-dim)', fontStyle: 'italic' }}>Ta strona jest pusta. Kliknij „Edytuj”, żeby coś dopisać.</Typography>
          )}
        </div>
        <div style={{ clear: 'both' }} />
        </div>
        {categories.length > 0 && (
          <Box sx={{ mt: 4, pt: 2, borderTop: '1px solid rgba(var(--accent-rgb),0.25)', display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
            <Typography sx={{ color: 'var(--ink-dim)', fontSize: '0.9rem', mr: 0.5 }}>Kategorie:</Typography>
            {categories.map((c) => (
              <Chip key={c} label={c} component={Link} to={categoryPath(c)} clickable size="small" sx={{ color: 'var(--ink)', background: 'rgba(var(--accent-rgb),0.18)', border: '1px solid rgba(var(--accent-rgb),0.45)', '&:hover': { background: 'rgba(var(--accent-rgb),0.3)' } }} />
            ))}
          </Box>
        )}
      </Card>

      {backlinks.length > 0 && (
        <Card sx={{ mt: 2 }}>
          <Typography sx={{ fontWeight: 700, color: 'var(--gold)', mb: 1 }}>Linkują tutaj ({backlinks.length})</Typography>
          <Box component="ul" sx={{ m: 0, pl: 2.5, listStyle: 'disc', columns: { sm: 2 }, '& li::marker': { color: 'var(--gold)' } }}>
            {backlinks.map((b) => (
              <li key={b.slug}>
                <Box component={Link} to={pagePath(b.slug)} sx={linkSx}>{b.title}</Box>
              </li>
            ))}
          </Box>
        </Card>
      )}

      {dialog === 'rename' && (
        <RenameDialog
          page={page}
          onClose={() => setDialog(null)}
          onDone={(newSlug) => {
            setDialog(null);
            refreshTitles();
            if (newSlug === page.slug) load();
            else navigate(pagePath(newSlug));
          }}
        />
      )}
      <Dialog open={dialog === 'delete'} onClose={() => setDialog(null)} maxWidth="xs" fullWidth {...dialogProps}>
        <DialogTitle sx={{ fontFamily: 'var(--font-display)' }}>Usunąć stronę?</DialogTitle>
        <DialogContent>
          <Typography sx={{ color: 'var(--ink-dim)' }}>
            Strona „{page.title}” trafi do kosza. Każdy zalogowany może ją stamtąd przywrócić razem z historią.
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <GhostButton onClick={() => setDialog(null)}>Anuluj</GhostButton>
          <GhostButton onClick={remove} sx={dangerButtonSx} startIcon={<DeleteIcon />}>Usuń</GhostButton>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default PageView;
