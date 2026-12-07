// Historia strony: lista wersji, podglad wersji, porownanie dwoch wersji (diff wierszowy) i przywracanie.
import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Alert, Box, Dialog, DialogActions, DialogContent, DialogTitle, Radio, TextField, Typography } from '@mui/material';
import { api, fmtDate, KIND_LABELS, pagePath, userName } from './wikiApi';
import { useWikiData } from './wikiData';
import WikiMarkdown from './WikiMarkdown';
import DiffView from './DiffView';
import Infobox, { InfoboxDiff } from './Infobox';
import { setWikiTitle } from './PageView';
import { alertSx, Card, dialogProps, fieldSx, GhostButton, GoldButton, linkSx, Loading, PageHeading } from './wikiUi';

const radioSx = { color: 'var(--ink-dim)', '&.Mui-checked': { color: 'var(--gold)' }, p: 0.5 };

const HistoryPage = () => {
  const { slug } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { refreshTitles } = useWikiData();
  const [revs, setRevs] = useState(null);
  const [pageTitle, setPageTitle] = useState(slug);
  const [error, setError] = useState('');
  const [from, setFrom] = useState(null);
  const [to, setTo] = useState(null);
  const [cache, setCache] = useState({});
  const [restoreRev, setRestoreRev] = useState(null);
  const [restoreSummary, setRestoreSummary] = useState('');
  const [busy, setBusy] = useState(false);

  const view = params.get('wersja') ? Number(params.get('wersja')) : null;
  const cmpFrom = params.get('od') ? Number(params.get('od')) : null;
  const cmpTo = params.get('do') ? Number(params.get('do')) : null;

  const base = `/pages/${encodeURIComponent(slug)}`;

  const load = useCallback(async () => {
    setError('');
    try {
      const d = await api(`${base}/history`);
      const list = (d.revisions || []).slice().sort((a, b) => b.rev - a.rev);
      setRevs(list);
      if (list.length > 1) {
        setTo(list[0].rev);
        setFrom(list[1].rev);
      } else if (list.length) {
        setTo(list[0].rev);
        setFrom(list[0].rev);
      }
      api(base)
        .then((p) => {
          setPageTitle(p.page.title);
          setWikiTitle(`Historia: ${p.page.title}`);
        })
        .catch(() => setWikiTitle('Historia strony'));
    } catch (e) {
      setError(e.message);
      setRevs([]);
    }
  }, [base]);

  useEffect(() => {
    load();
  }, [load]);

  const getRev = useCallback(
    async (rev) => {
      if (cache[rev]) return cache[rev];
      const d = await api(`${base}/history/${rev}`);
      const r = d.revision || d;
      setCache((c) => ({ ...c, [rev]: r }));
      return r;
    },
    [base, cache]
  );

  // Wczytaj potrzebne wersje dla podgladu / porownania / okna przywracania (karta: aktualna vs przywracana)
  useEffect(() => {
    const need = [view, cmpFrom, cmpTo, restoreRev, restoreRev && revs && revs[0] && revs[0].rev].filter((r) => r && !cache[r]);
    need.forEach((r) => getRev(r).catch((e) => setError(e.message)));
  }, [view, cmpFrom, cmpTo, restoreRev, revs, cache, getRev]);

  const restore = async () => {
    setBusy(true);
    try {
      await api(`${base}/restore`, { method: 'POST', body: { rev: restoreRev, summary: restoreSummary.trim() || undefined } });
      setRestoreRev(null);
      refreshTitles();
      navigate(pagePath(slug));
    } catch (e) {
      setError(e.message);
      setRestoreRev(null);
    } finally {
      setBusy(false);
    }
  };

  if (!revs) return <Loading />;

  const back = (
    <Box component="button" type="button" className="wiki-textbtn" onClick={() => setParams({})} sx={{ mb: 2 }}>
      ← wróć do listy wersji
    </Box>
  );

  let detail = null;
  if (view) {
    const r = cache[view];
    detail = (
      <Card sx={{ mt: 2 }}>
        {back}
        {!r ? (
          <Loading />
        ) : (
          <>
            <Typography sx={{ color: 'var(--ink-dim)', mb: 2 }}>
              Wersja {r.rev} · {userName(r.by)} · {fmtDate(r.at)} {r.summary ? `· „${r.summary}”` : ''}
            </Typography>
            <Typography variant="h5" component="h2" sx={{ color: 'var(--gold-light)', mb: 2 }}>{r.title}</Typography>
            <Infobox infobox={r.infobox} pageTitle={r.title} />
            <WikiMarkdown content={r.content || ''} />
            <div style={{ clear: 'both' }} />
            {(r.categories || []).length > 0 && <Typography sx={{ mt: 2, color: 'var(--ink-dim)' }}>Kategorie: {r.categories.join(', ')}</Typography>}
            {revs[0] && r.rev !== revs[0].rev && (
              <GoldButton sx={{ mt: 3 }} onClick={() => setRestoreRev(r.rev)}>Przywróć tę wersję</GoldButton>
            )}
          </>
        )}
      </Card>
    );
  } else if (cmpFrom && cmpTo) {
    const a = cache[cmpFrom];
    const b = cache[cmpTo];
    detail = (
      <Card sx={{ mt: 2 }}>
        {back}
        {!a || !b ? (
          <Loading />
        ) : (
          <>
            <Typography sx={{ color: 'var(--ink-dim)', mb: 1 }}>
              Porównanie wersji {a.rev} ({userName(a.by)}, {fmtDate(a.at)}) i {b.rev} ({userName(b.by)}, {fmtDate(b.at)})
            </Typography>
            {a.title !== b.title && <Typography sx={{ mb: 1 }}>Tytuł: „{a.title}” → „{b.title}”</Typography>}
            {(a.categories || []).join(', ') !== (b.categories || []).join(', ') && (
              <Typography sx={{ mb: 1 }}>Kategorie: {(a.categories || []).join(', ') || '—'} → {(b.categories || []).join(', ') || '—'}</Typography>
            )}
            <InfoboxDiff oldInfobox={a.infobox} newInfobox={b.infobox} title={`Karta (wersja ${a.rev} → ${b.rev})`} />
            <DiffView oldText={a.content} newText={b.content} oldLabel={`Wersja ${a.rev}`} newLabel={`Wersja ${b.rev}`} />
          </>
        )}
      </Card>
    );
  }

  return (
    <Box>
      <Card>
        <Typography sx={{ fontSize: '0.85rem', mb: 0.5 }}>
          <Box component={Link} to={pagePath(slug)} sx={linkSx}>← {pageTitle}</Box>
        </Typography>
        <PageHeading sub="Zaznacz dwie wersje w kolumnach „od” i „do”, żeby zobaczyć różnice.">Historia zmian</PageHeading>
        {error && <Alert severity="error" sx={{ ...alertSx, mb: 2 }} onClose={() => setError('')}>{error}</Alert>}
        {!view && !cmpFrom && (
          <>
            {revs.length === 0 && <Typography sx={{ color: 'var(--ink-dim)' }}>Brak zapisanych wersji.</Typography>}
            {revs.length > 1 && (
              <GoldButton size="small" sx={{ mb: 2 }} disabled={!from || !to || from === to} onClick={() => setParams({ od: String(Math.min(from, to)), do: String(Math.max(from, to)) })}>
                Porównaj wybrane wersje
              </GoldButton>
            )}
            <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 0.75 }}>
              {revs.map((r, i) => (
                <Box component="li" key={r.rev} sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', p: 1, borderRadius: '12px', background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(var(--accent-rgb),0.15)' }}>
                  {revs.length > 1 && (
                    <Box sx={{ display: 'flex', alignItems: 'center' }}>
                      <Radio size="small" checked={from === r.rev} onChange={() => setFrom(r.rev)} inputProps={{ 'aria-label': `Porównaj od wersji ${r.rev}` }} sx={radioSx} />
                      <Radio size="small" checked={to === r.rev} onChange={() => setTo(r.rev)} inputProps={{ 'aria-label': `Porównaj do wersji ${r.rev}` }} sx={radioSx} />
                    </Box>
                  )}
                  <Box sx={{ flex: '1 1 260px', minWidth: 0 }}>
                    <Typography sx={{ fontSize: '0.95rem' }}>
                      <Box component="button" type="button" className="wiki-textbtn" onClick={() => setParams({ wersja: String(r.rev) })} sx={{ fontWeight: 700 }}>
                        Wersja {r.rev}
                      </Box>{' '}
                      · {fmtDate(r.at)} · <strong>{userName(r.by)}</strong>
                      {i === 0 && <span style={{ color: 'var(--gold)' }}> (aktualna)</span>}
                    </Typography>
                    <Typography sx={{ fontSize: '0.85rem', color: 'var(--ink-dim)' }}>
                      {KIND_LABELS[r.kind] || r.kind}
                      {typeof r.size === 'number' ? ` · ${r.size.toLocaleString('pl-PL')} znaków` : ''}
                      {r.summary ? ` · „${r.summary}”` : ''}
                    </Typography>
                  </Box>
                  <Box sx={{ display: 'flex', gap: 1 }}>
                    {revs[i + 1] && (
                      <GhostButton size="small" onClick={() => setParams({ od: String(revs[i + 1].rev), do: String(r.rev) })}>Zmiany</GhostButton>
                    )}
                    {i > 0 && r.kind !== 'delete' && (
                      <GhostButton size="small" onClick={() => setRestoreRev(r.rev)}>Przywróć</GhostButton>
                    )}
                  </Box>
                </Box>
              ))}
            </Box>
          </>
        )}
      </Card>
      {detail}

      <Dialog open={!!restoreRev} onClose={() => setRestoreRev(null)} maxWidth="sm" fullWidth {...dialogProps}>
        <DialogTitle sx={{ fontFamily: 'var(--font-display)' }}>Przywrócić wersję {restoreRev}?</DialogTitle>
        <DialogContent>
          <Typography sx={{ color: 'var(--ink-dim)', mb: 2 }}>
            Powstanie nowa wersja strony z treścią wersji {restoreRev}. Obecna treść zostaje w historii – nic nie przepada.
          </Typography>
          {restoreRev && revs[0] && cache[restoreRev] && cache[revs[0].rev] && (
            <InfoboxDiff oldInfobox={cache[revs[0].rev].infobox} newInfobox={cache[restoreRev].infobox} title="Karta po przywróceniu (aktualna → przywracana)" />
          )}
          <TextField label="Opis zmiany (opcjonalnie)" value={restoreSummary} onChange={(e) => setRestoreSummary(e.target.value)} fullWidth sx={fieldSx} inputProps={{ maxLength: 200 }} />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <GhostButton onClick={() => setRestoreRev(null)}>Anuluj</GhostButton>
          <GoldButton onClick={restore} disabled={busy}>Przywróć</GoldButton>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default HistoryPage;
