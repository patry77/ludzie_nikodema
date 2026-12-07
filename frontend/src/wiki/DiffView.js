// Widok roznic miedzy dwiema wersjami tekstu (wiersz po wierszu)
import React, { useMemo, useState } from 'react';
import { Box, Typography } from '@mui/material';
import { collapseContext, diffLines, diffStats } from './diff';

const DiffView = ({ oldText, newText, oldLabel = 'Starsza wersja', newLabel = 'Nowsza wersja' }) => {
  const [full, setFull] = useState(false);
  const ops = useMemo(() => diffLines(oldText, newText), [oldText, newText]);
  const stats = diffStats(ops);
  const rows = full ? ops : collapseContext(ops, 3);

  return (
    <Box>
      <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap', alignItems: 'center', mb: 1, fontSize: '0.9rem' }}>
        <span className="wiki-diff-legend del">− {oldLabel}</span>
        <span className="wiki-diff-legend add">+ {newLabel}</span>
        <Typography component="span" sx={{ color: 'var(--ink-dim)', fontSize: '0.9rem' }}>
          {stats.added || stats.removed ? `+${stats.added} / −${stats.removed} wierszy` : 'Brak różnic w treści'}
        </Typography>
        <Box component="button" type="button" className="wiki-textbtn" onClick={() => setFull((f) => !f)} sx={{ ml: 'auto' }}>
          {full ? 'Pokaż tylko zmiany' : 'Pokaż cały tekst'}
        </Box>
      </Box>
      <div className="wiki-diff" role="table" aria-label="Porównanie wersji">
        {rows.map((r, i) =>
          r.type === 'skip' ? (
            <div key={i} className="wiki-diff-row skip" role="row">
              <span className="no" />
              <span className="no" />
              <span className="txt">… {r.count} niezmienionych wierszy …</span>
            </div>
          ) : (
            <div key={i} className={`wiki-diff-row ${r.type}`} role="row">
              <span className="no" aria-hidden="true">{r.oldNo || ''}</span>
              <span className="no" aria-hidden="true">{r.newNo || ''}</span>
              <span className="txt">
                <span className="sign" aria-label={r.type === 'add' ? 'dodano' : r.type === 'del' ? 'usunięto' : undefined}>
                  {r.type === 'add' ? '+' : r.type === 'del' ? '−' : ' '}
                </span>
                {r.text || ' '}
              </span>
            </div>
          )
        )}
      </div>
    </Box>
  );
};

export default DiffView;
