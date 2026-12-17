// Renderowanie markdownu wiki: GFM (tabele, listy zadan, przekreslenia), bez surowego HTML.
// [[Tytuł]], [[Tytuł|tekst]], [[slug]] i [[Tytuł#Sekcja]] -> linki routera; brakujace strony jako czerwone linki.
import React, { useMemo } from 'react';
import { Link } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { fold, isAttachmentUrl, isVideoUrl, pagePath, slugify, youtubeId } from './wikiApi';
import { useWikiData } from './wikiData';

const WIKILINK_RE = /\[\[([^[\]\n]+?)\]\]/g;

// Tekst wezla mdast (do identyfikatorow naglowkow)
const nodeText = (node) => {
  if (!node) return '';
  if (typeof node.value === 'string') return node.value;
  return (node.children || []).map(nodeText).join('');
};

// Rozbija [[...]] na cel, sekcje i tekst
export const parseWikiTarget = (inner) => {
  const [rawTarget, ...labelParts] = inner.split('|');
  const label = labelParts.join('|').trim();
  const [page, section] = rawTarget.split('#');
  const title = page.trim();
  return { title, slug: slugify(title), section: section ? slugify(section) : '', label: label || rawTarget.trim() };
};

const splitText = (value) => {
  const out = [];
  let last = 0;
  value.replace(WIKILINK_RE, (match, inner, offset) => {
    const t = parseWikiTarget(inner);
    if (!t.slug) return match;
    if (offset > last) out.push({ type: 'text', value: value.slice(last, offset) });
    out.push({
      type: 'link',
      url: pagePath(t.slug) + (t.section ? `#${t.section}` : ''),
      title: null,
      data: { hProperties: { 'data-wiki-title': t.title } },
      children: [{ type: 'text', value: t.label }],
    });
    last = offset + match.length;
    return match;
  });
  if (!out.length) return null;
  if (last < value.length) out.push({ type: 'text', value: value.slice(last) });
  return out;
};

// Wtyczka remark: wikilinki w wezlach tekstowych (poza linkami i kodem) + id naglowkow
function remarkWiki() {
  return (tree) => {
    const used = new Map();
    const walk = (node) => {
      if (node.type === 'heading') {
        const base = slugify(nodeText(node)) || 'sekcja';
        const n = used.get(base) || 0;
        used.set(base, n + 1);
        node.data = { ...(node.data || {}), hProperties: { ...((node.data || {}).hProperties || {}), id: n ? `${base}-${n}` : base } };
      }
      if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
      const next = [];
      node.children.forEach((child) => {
        if (child.type === 'text') {
          const parts = splitText(child.value);
          if (parts) next.push(...parts);
          else next.push(child);
        } else {
          walk(child);
          next.push(child);
        }
      });
      node.children = next;
    };
    walk(tree);
  };
}

const slugFromHref = (href) => {
  const m = /^\/wiki\/strona\/([^/?#]+)/.exec(href || '');
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch (e) {
    return m[1];
  }
};

/**
 * Istniejace strony bierze z WikiDataContext (/titles); bez listy nie ma czerwonych linkow.
 */
// Tryb inline (wartosci karty): tylko podstawowe formatowanie i linki; pojedyncze Entery = nowe wiersze
const INLINE_ALLOWED = ['p', 'strong', 'em', 'del', 'a', 'code', 'br', 'ul', 'ol', 'li'];

const WikiMarkdown = ({ content, inline = false }) => {
  const data = useWikiData();
  const existing = data ? data.existing : null;
  const titleToSlug = data ? data.titleToSlug : null;
  const components = useMemo(
    () => ({
      a: ({ node, href, children, ...props }) => {
        const wikiTitle = props['data-wiki-title'];
        let slug = slugFromHref(href);
        if (href && href.startsWith('/wiki/')) {
          let to = href;
          // [[Tytuł]] istniejacej strony o innym adresie niz slugify(tytul)
          if (slug && wikiTitle && existing && !existing.has(slug) && titleToSlug && titleToSlug.has(fold(wikiTitle))) {
            slug = titleToSlug.get(fold(wikiTitle));
            to = pagePath(slug) + (href.includes('#') ? href.slice(href.indexOf('#')) : '');
          }
          const missing = slug && existing && !existing.has(slug);
          if (missing) to = `${pagePath(slug)}?tytul=${encodeURIComponent(wikiTitle || slug)}`;
          return (
            <Link
              to={to}
              className={missing ? 'wiki-redlink' : 'wiki-link'}
              title={missing ? `Strona „${wikiTitle || slug}” jeszcze nie istnieje – kliknij, żeby ją utworzyć` : undefined}
            >
              {children}
            </Link>
          );
        }
        if (isAttachmentUrl(href)) return <a href={href} download className="wiki-attachment">{children}</a>;
        if (href && href.startsWith('#')) return <a href={href}>{children}</a>;
        return (
          <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="wiki-external">
            {children}
          </a>
        );
      },
      img: ({ node, src, alt, title }) => {
        // Wideo: ![opis](/api/wiki/media/....mp4) albo ![opis](link do YouTube)
        if (isVideoUrl(src)) {
          return (
            <video className="wiki-video" src={src} controls preload="metadata" playsInline aria-label={alt || 'Wideo'} />
          );
        }
        const yt = youtubeId(src);
        if (yt) {
          return (
            <span className="wiki-video-embed">
              <iframe
                src={`https://www.youtube-nocookie.com/embed/${yt}`}
                title={alt || 'Film z YouTube'}
                loading="lazy"
                allow="encrypted-media; picture-in-picture; fullscreen"
                allowFullScreen
                referrerPolicy="strict-origin-when-cross-origin"
              />
            </span>
          );
        }
        return <img src={src} alt={alt || ''} title={title} loading="lazy" />;
      },
      table: ({ node, children }) => (
        <div className="wiki-table-wrap">
          <table>{children}</table>
        </div>
      ),
    }),
    [existing, titleToSlug]
  );

  return (
    <div className={inline ? 'wiki-md wiki-md-inline' : 'wiki-md'}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkWiki]}
        components={components}
        skipHtml
        allowedElements={inline ? INLINE_ALLOWED : undefined}
        unwrapDisallowed={inline}
      >
        {inline ? String(content || '').replace(/\r?\n/g, '  \n') : content || ''}
      </ReactMarkdown>
    </div>
  );
};

export default React.memo(WikiMarkdown);
