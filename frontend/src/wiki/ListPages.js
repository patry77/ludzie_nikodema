// Listy wiki: wyszukiwanie, ostatnie zmiany, kategorie, strona kategorii, wszystkie strony, kosz.
import React, { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Alert, Box, InputAdornment, IconButton, TextField, Typography } from '@mui/material';
import { Search as SearchIcon } from '@mui/icons-material';
import { api, categoryPath, fmtDate, KIND_LABELS, pagePath, slugify, userName } from './wikiApi';
import { useWikiData } from './wikiData';
import { useWikiAuth } from './WikiAuth';
import { setWikiTitle } from './PageView';
import { PageThumb } from './Infobox';
import { isMediaUrl } from './infoboxModel';
import { alertSx, Card, fieldSx, GhostButton, GoldButton, linkSx, Loading, PageHeading } from './wikiUi';

// Prosty hook: pobierz i trzymaj stan ladowania/bledu
const useApi = (path) => {
  const { epoch } = useWikiAuth();
  const [state, setState] = useState({ loading: true, data: null, error: '' });
  const reload = useCallback(() => {
    if (!path) return;
    setState((s) => ({ ...s, loading: true, error: '' }));
    api(path)
      .then((data) => setState({ loading: false, data, error: '' }))
      .catch((e) => setState({ loading: false, data: null, error: e.message }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, epoch]);
  useEffect(() => {
    reload();
  }, [reload]);
  return { ...state, reload };
};

const ErrorBox = ({ error, onRetry }) => (
  <Alert severity="error" sx={alertSx} action={onRetry && <GhostButton size="small" onClick={onRetry}>Spróbuj ponownie</GhostButton>}>
    {error}
  </Alert>
);

// Wiersz listy; z miniatura zdjecia karty, gdy strona ja ma
const Row = ({ children, image, thumbSize = 52 }) => (
  <Box component="li" sx={{ p: 1.5, borderRadius: '12px', background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(var(--accent-rgb),0.15)', display: isMediaUrl(image) ? 'flex' : 'block', gap: 1.5, alignItems: 'flex-start' }}>
    {isMediaUrl(image) ? (
      <>
        <PageThumb src={image} size={thumbSize} />
        <Box sx={{ flex: 1, minWidth: 0 }}>{children}</Box>
      </>
    ) : (
      children
    )}
  </Box>
);
const RowList = ({ children }) => <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1 }}>{children}</Box>;

// Fragment z podswietlonymi trafieniami ([[start, len]])
const Snippet = ({ text, matches }) => {
  if (!text) return null;
  const parts = [];
  let last = 0;
  (matches || [])
    .slice()
    .sort((a, b) => a[0] - b[0])
    .forEach(([s, len], i) => {
      if (s < last || s >= text.length) return;
      if (s > last) parts.push(text.slice(last, s));
      parts.push(<mark key={i}>{text.slice(s, s + len)}</mark>);
      last = s + len;
    });
  parts.push(text.slice(last));
  return <Typography className="wiki-snippet" sx={{ color: 'var(--ink-dim)', fontSize: '0.9rem', mt: 0.5, wordBreak: 'break-word' }}>{parts}</Typography>;
};

export const SearchPage = () => {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const q = params.get('q') || '';
  const [input, setInput] = useState(q);
  const { loading, data, error, reload } = useApi(q.trim() ? `/search?q=${encodeURIComponent(q.trim())}&limit=50` : null);
  const { existing } = useWikiData();

  useEffect(() => {
    setInput(q);
    setWikiTitle(q ? `Szukaj: ${q}` : 'Szukaj');
  }, [q]);

  const results = (data && data.results) || [];
  // Proponuj utworzenie strony, gdy strona o takim adresie nie istnieje
  const exact = q.trim() && ((existing && existing.has(slugify(q))) || results.some((r) => r.slug === slugify(q)));

  return (
    <Card>
      <PageHeading>Szukaj</PageHeading>
      <Box component="form" role="search" onSubmit={(e) => { e.preventDefault(); if (input.trim()) navigate(`/wiki/szukaj?q=${encodeURIComponent(input.trim())}`); }} sx={{ mb: 3 }}>
        <TextField
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Czego szukasz?"
          fullWidth
          autoFocus={!q}
          sx={fieldSx}
          inputProps={{ 'aria-label': 'Szukana fraza', maxLength: 200 }}
          InputProps={{ endAdornment: <InputAdornment position="end"><IconButton type="submit" aria-label="Szukaj" edge="end"><SearchIcon /></IconButton></InputAdornment> }}
        />
      </Box>
      {!q.trim() ? (
        <Typography sx={{ color: 'var(--ink-dim)' }}>Wpisz słowo lub frazę. Wielkość liter i polskie znaki nie mają znaczenia.</Typography>
      ) : loading ? (
        <Loading label="Szukam..." />
      ) : error ? (
        <ErrorBox error={error} onRetry={reload} />
      ) : (
        <>
          <Typography sx={{ color: 'var(--ink-dim)', mb: 2 }}>
            {results.length ? `Znaleziono: ${results.length}` : 'Nic nie znaleziono.'}
            {!exact && slugify(q) && (
              <>
                {results.length ? ' · ' : ' '}
                <Box component={Link} to={`/wiki/nowa?tytul=${encodeURIComponent(q.trim())}`} sx={linkSx}>Utwórz stronę „{q.trim()}”</Box>
              </>
            )}
          </Typography>
          <RowList>
            {results.map((r) => (
              <Row key={r.slug} image={r.image}>
                <Box component={Link} to={pagePath(r.slug)} sx={{ ...linkSx, fontWeight: 700, fontSize: '1.05rem' }}>{r.title}</Box>
                {(r.categories || []).length > 0 && <Typography component="span" sx={{ color: 'var(--ink-dim)', fontSize: '0.8rem', ml: 1 }}>{r.categories.join(' · ')}</Typography>}
                <Snippet text={r.snippet} matches={r.matches} />
              </Row>
            ))}
          </RowList>
        </>
      )}
    </Card>
  );
};

const dayLabel = (iso) => {
  try {
    return new Date(iso).toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  } catch (e) {
    return '';
  }
};

export const RecentPage = () => {
  const { loading, data, error, reload } = useApi('/recent?limit=100');
  useEffect(() => setWikiTitle('Ostatnie zmiany'), []);
  if (loading) return <Loading />;
  const changes = (data && data.changes) || [];
  const groups = [];
  changes.forEach((c) => {
    const d = dayLabel(c.at);
    if (!groups.length || groups[groups.length - 1].day !== d) groups.push({ day: d, items: [] });
    groups[groups.length - 1].items.push(c);
  });
  return (
    <Card>
      <PageHeading sub="Wszystkie zmiany na wszystkich stronach, od najnowszych.">Ostatnie zmiany</PageHeading>
      {error && <ErrorBox error={error} onRetry={reload} />}
      {!error && !changes.length && <Typography sx={{ color: 'var(--ink-dim)' }}>Jeszcze nic się nie zmieniło.</Typography>}
      {groups.map((g) => (
        <Box key={g.day} sx={{ mb: 2.5 }}>
          <Typography sx={{ color: 'var(--gold)', fontWeight: 700, mb: 1, textTransform: 'capitalize' }}>{g.day}</Typography>
          <RowList>
            {g.items.map((c) => (
              <Row key={`${c.slug}-${c.rev}`} image={c.image} thumbSize={40}>
                <Typography sx={{ fontSize: '0.95rem' }}>
                  <span style={{ color: 'var(--ink-dim)' }}>{new Date(c.at).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}</span>{' '}
                  <Box component={Link} to={pagePath(c.slug)} sx={{ ...linkSx, fontWeight: 700 }}>{c.title}</Box>{' '}
                  · {KIND_LABELS[c.kind] || c.kind} · <strong>{userName(c.by)}</strong>
                  {c.rev > 1 && c.kind !== 'delete' && (
                    <>
                      {' '}
                      · <Box component={Link} to={`/wiki/historia/${encodeURIComponent(c.slug)}?od=${c.rev - 1}&do=${c.rev}`} sx={linkSx}>różnice</Box>
                    </>
                  )}
                </Typography>
                {c.summary && <Typography sx={{ color: 'var(--ink-dim)', fontSize: '0.88rem', fontStyle: 'italic' }}>„{c.summary}”</Typography>}
              </Row>
            ))}
          </RowList>
        </Box>
      ))}
    </Card>
  );
};

export const CategoriesPage = () => {
  const { loading, data, error, reload } = useApi('/categories');
  useEffect(() => setWikiTitle('Kategorie'), []);
  if (loading) return <Loading />;
  const cats = ((data && data.categories) || []).slice().sort((a, b) => a.name.localeCompare(b.name, 'pl'));
  return (
    <Card>
      <PageHeading sub="Kategorie dodajesz w edytorze strony, w polu „Kategorie”.">Kategorie</PageHeading>
      {error && <ErrorBox error={error} onRetry={reload} />}
      {!error && !cats.length && <Typography sx={{ color: 'var(--ink-dim)' }}>Nie ma jeszcze żadnych kategorii.</Typography>}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        {cats.map((c) => (
          <Box key={c.name} component={Link} to={categoryPath(c.name)} sx={{ color: 'var(--ink)', textDecoration: 'none', border: '1px solid rgba(var(--accent-rgb),0.45)', background: 'rgba(var(--accent-rgb),0.1)', borderRadius: '999px', px: 1.75, py: 0.6, '&:hover': { borderColor: 'var(--gold)', color: 'var(--gold-light)' } }}>
            {c.name} <span style={{ color: 'var(--ink-dim)' }}>({c.count})</span>
          </Box>
        ))}
      </Box>
    </Card>
  );
};

const PageList = ({ pages }) => (
  <RowList>
    {pages.map((p) => (
      <Row key={p.slug} image={p.image}>
        <Box component={Link} to={pagePath(p.slug)} sx={{ ...linkSx, fontWeight: 700 }}>{p.title}</Box>
        <Typography component="span" sx={{ color: 'var(--ink-dim)', fontSize: '0.82rem', ml: 1 }}>
          {fmtDate(p.updatedAt)}{p.updatedBy ? ` · ${userName(p.updatedBy)}` : ''}
        </Typography>
        {p.excerpt && <Typography sx={{ color: 'var(--ink-dim)', fontSize: '0.9rem', mt: 0.5, wordBreak: 'break-word' }}>{p.excerpt}</Typography>}
      </Row>
    ))}
  </RowList>
);

const PAGE_SIZE = 50;

const PagedList = ({ query, empty }) => {
  const [offset, setOffset] = useState(0);
  const { loading, data, error, reload } = useApi(`/pages?${query}&limit=${PAGE_SIZE}&offset=${offset}`);
  useEffect(() => setOffset(0), [query]);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  const pages = (data && data.pages) || [];
  const total = (data && data.total) || pages.length;
  return (
    <>
      <Typography sx={{ color: 'var(--ink-dim)', mb: 2 }}>{total ? `Stron: ${total}` : empty}</Typography>
      <PageList pages={pages} />
      {total > PAGE_SIZE && (
        <Box sx={{ display: 'flex', gap: 1, mt: 2, alignItems: 'center' }}>
          <GhostButton size="small" disabled={offset === 0} onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}>← Poprzednie</GhostButton>
          <Typography sx={{ color: 'var(--ink-dim)', fontSize: '0.9rem' }}>{offset + 1}–{Math.min(total, offset + PAGE_SIZE)} z {total}</Typography>
          <GhostButton size="small" disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset((o) => o + PAGE_SIZE)}>Następne →</GhostButton>
        </Box>
      )}
    </>
  );
};

export const CategoryPage = () => {
  const { name } = useParams();
  useEffect(() => setWikiTitle(`Kategoria: ${name}`), [name]);
  return (
    <Card>
      <Typography sx={{ fontSize: '0.85rem', mb: 0.5 }}>
        <Box component={Link} to="/wiki/kategorie" sx={linkSx}>← Wszystkie kategorie</Box>
      </Typography>
      <PageHeading>Kategoria: {name}</PageHeading>
      <PagedList query={`category=${encodeURIComponent(name)}&sort=title`} empty="W tej kategorii nie ma stron." />
    </Card>
  );
};

export const AllPagesPage = () => {
  const [sort, setSort] = useState('title');
  useEffect(() => setWikiTitle('Wszystkie strony'), []);
  return (
    <Card>
      <PageHeading>Wszystkie strony</PageHeading>
      <Box sx={{ display: 'flex', gap: 1, mb: 2 }}>
        {[['title', 'Alfabetycznie'], ['updated', 'Ostatnio zmienione']].map(([v, l]) =>
          sort === v ? <GoldButton key={v} size="small">{l}</GoldButton> : <GhostButton key={v} size="small" onClick={() => setSort(v)}>{l}</GhostButton>
        )}
      </Box>
      <PagedList query={`sort=${sort}`} empty="Wiki jest jeszcze pusta." />
    </Card>
  );
};

export const TrashPage = () => {
  const { loading, data, error, reload } = useApi('/deleted');
  const { refreshTitles } = useWikiData();
  const location = useLocation();
  const navigate = useNavigate();
  const [msg, setMsg] = useState(location.state && location.state.deleted ? `Strona „${location.state.deleted}” trafiła do kosza.` : '');
  const [err, setErr] = useState('');
  useEffect(() => setWikiTitle('Kosz'), []);

  const restore = async (p) => {
    setErr('');
    try {
      await api(`/pages/${encodeURIComponent(p.slug)}/restore-deleted`, { method: 'POST' });
      refreshTitles();
      navigate(pagePath(p.slug));
    } catch (e) {
      setErr(e.message);
    }
  };

  if (loading) return <Loading />;
  const pages = (data && (data.pages || data.deleted)) || [];
  return (
    <Card>
      <PageHeading sub="Usunięte strony można przywrócić razem z całą historią.">Kosz</PageHeading>
      {msg && <Alert severity="success" sx={{ ...alertSx, mb: 2 }} onClose={() => setMsg('')}>{msg}</Alert>}
      {(error || err) && <Box sx={{ mb: 2 }}><ErrorBox error={error || err} onRetry={error ? reload : undefined} /></Box>}
      {!error && !pages.length && <Typography sx={{ color: 'var(--ink-dim)' }}>Kosz jest pusty.</Typography>}
      <RowList>
        {pages.map((p) => (
          <Row key={p.slug}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
              <Box sx={{ flex: 1, minWidth: 200 }}>
                <Typography sx={{ fontWeight: 700 }}>{p.title}</Typography>
                <Typography sx={{ color: 'var(--ink-dim)', fontSize: '0.85rem' }}>
                  Usunięto {fmtDate(p.deletedAt || p.updatedAt)}{(p.deletedBy || p.updatedBy) ? ` · ${userName(p.deletedBy || p.updatedBy)}` : ''}
                </Typography>
              </Box>
              <GhostButton size="small" component={Link} to={`/wiki/historia/${encodeURIComponent(p.slug)}`}>Historia</GhostButton>
              <GoldButton size="small" onClick={() => restore(p)}>Przywróć</GoldButton>
            </Box>
          </Row>
        ))}
      </RowList>
    </Card>
  );
};
