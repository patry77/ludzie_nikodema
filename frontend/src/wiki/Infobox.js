// Karta wiki: wyswietlanie (plywajaca po prawej na komputerze, pelna szerokosc na telefonie),
// porownanie dwoch kart (historia, konflikt) i miniatura do list stron.
import React from 'react';
import { Link } from 'react-router-dom';
import { Box, Typography } from '@mui/material';
import WikiMarkdown from './WikiMarkdown';
import { diffInfobox, isMediaUrl, normalizeInfobox } from './infoboxModel';

/**
 * infobox: dowolna postac (z serwera lub stan edytora) - pokazywana jest postac znormalizowana.
 * editTo: adres edytora (przycisk "Edytuj"); variant: 'page' | 'preview'
 */
const Infobox = ({ infobox, pageTitle, editTo, variant = 'page' }) => {
  const ib = normalizeInfobox(infobox);
  if (!ib) return null;
  const title = ib.title || pageTitle || '';
  const rows = ib.fields.filter((f) => f.value);
  return (
    <aside className={`wiki-infobox${variant === 'preview' ? ' wiki-infobox-preview' : ''}`} aria-label={title ? `Karta: ${title}` : 'Karta'}>
      <div className="wiki-infobox-head">
        <span className="wiki-infobox-title">{title}</span>
        {editTo && (
          <Link to={editTo} className="wiki-infobox-edit" title="Edytuj kartę">
            Edytuj
          </Link>
        )}
      </div>
      {ib.image && (
        <figure className="wiki-infobox-figure">
          <a href={ib.image} target="_blank" rel="noopener noreferrer" aria-label="Otwórz zdjęcie w pełnym rozmiarze">
            <img src={ib.image} alt={ib.imageCaption || title} loading="lazy" />
          </a>
          {ib.imageCaption && (
            <figcaption>
              <WikiMarkdown content={ib.imageCaption} inline />
            </figcaption>
          )}
        </figure>
      )}
      {rows.length > 0 && (
        <table className="wiki-infobox-table">
          <tbody>
            {rows.map((f, i) => (
              <tr key={`${i}-${f.label}`}>
                <th scope="row">{f.label}</th>
                <td>
                  <WikiMarkdown content={f.value} inline />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </aside>
  );
};

export default Infobox;

const KIND_SIGN = { add: '+', del: '−', change: '±', note: '•' };

const DiffVal = ({ value, image }) => {
  if (!value) return <em style={{ color: 'var(--ink-dim)' }}>(puste)</em>;
  if (image && isMediaUrl(value)) return <img src={value} alt="" className="wiki-ibdiff-thumb" loading="lazy" />;
  return <span style={{ whiteSpace: 'pre-wrap' }}>{value}</span>;
};

/** Lista zmian w karcie. Nic nie pokazuje, gdy obie wersje nie maja karty. */
export const InfoboxDiff = ({ oldInfobox, newInfobox, title = 'Karta wiki' }) => {
  const changes = diffInfobox(oldInfobox, newInfobox);
  if (!normalizeInfobox(oldInfobox) && !normalizeInfobox(newInfobox)) return null;
  return (
    <Box sx={{ mb: 2 }}>
      <Typography sx={{ fontWeight: 700, color: 'var(--gold)', mb: 0.75 }}>
        {title}
        {!changes.length && <span style={{ color: 'var(--ink-dim)', fontWeight: 400 }}> – bez zmian</span>}
      </Typography>
      {changes.length > 0 && (
        <ul className="wiki-ibdiff" aria-label="Zmiany w karcie">
          {changes.map((c, i) => (
            <li key={i} className={`wiki-ibdiff-row ${c.kind}`}>
              <span className="sign" aria-hidden="true">{KIND_SIGN[c.kind]}</span>
              <span className="lbl">
                {c.fromLabel ? `${c.fromLabel} → ${c.label}` : c.label}
                {c.kind === 'add' && <span className="sr-kind"> (dodano)</span>}
                {c.kind === 'del' && <span className="sr-kind"> (usunięto)</span>}
                {c.kind === 'change' && <span className="sr-kind"> (zmieniono)</span>}
              </span>
              {c.kind !== 'note' && (
                <span className="vals">
                  {c.kind !== 'add' && (
                    <span className="old">
                      <DiffVal value={c.from} image={c.image} />
                    </span>
                  )}
                  {c.kind === 'change' && <span className="arrow" aria-label="na">→</span>}
                  {c.kind !== 'del' && (
                    <span className="new">
                      <DiffVal value={c.to} image={c.image} />
                    </span>
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Box>
  );
};

// Miniatura zdjecia karty w listach stron (wyszukiwanie, ostatnie zmiany, kategorie)
export const PageThumb = ({ src, size = 52 }) =>
  isMediaUrl(src) ? <img src={src} alt="" className="wiki-thumb" style={{ width: size, height: size }} loading="lazy" /> : null;
