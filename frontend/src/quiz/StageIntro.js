import React, { useEffect, useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import confetti from 'canvas-confetti';

// Pelnoekranowa plansza "czolowki": promienie, tytul literka po literce, podtytul, lista graczy/druzyn wjezdzajaca po kolei
// i pasek postepu rowny dlugosci muzyki. intro = { key, title, kicker, sub, columns:[{title, items:[...]}], duration(ms), accent, burst }.
const StageIntro = ({ intro }) => {
  const d = intro ? intro.duration / 1000 : 0;
  const accent = (intro && intro.accent) || '#ffd23f';

  useEffect(() => {
    if (!intro || !intro.burst) return undefined;
    const colors = [accent, '#ffffff', '#ff4d6d', '#4dd2ff'];
    const t1 = setTimeout(() => confetti({ particleCount: 140, spread: 100, origin: { y: 0.45 }, colors }), 900);
    const t2 = d > 8 ? setTimeout(() => confetti({ particleCount: 120, spread: 120, origin: { x: 0.15, y: 0.6 }, colors }), d * 500) : null;
    const t3 = d > 8 ? setTimeout(() => confetti({ particleCount: 120, spread: 120, origin: { x: 0.85, y: 0.6 }, colors }), d * 500 + 500) : null;
    return () => [t1, t2, t3].forEach((t) => t && clearTimeout(t));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intro && intro.key]);

  const letters = useMemo(() => (intro ? [...intro.title] : []), [intro]);
  if (!intro) return null;

  const cols = intro.columns || [];
  const total = cols.reduce((n, c) => n + c.items.length, 0);
  // lista wjezdza w srodkowej czesci animacji; krok skalowany do dlugosci
  const itemsStart = Math.min(2.6, d * 0.28);
  const itemsSpan = Math.max(0.6, d * 0.5);
  const step = total > 1 ? Math.min(0.55, itemsSpan / total) : 0;
  let idx = 0;

  return (
    <Box
      key={intro.key}
      className="si-root"
      sx={{ position: 'fixed', inset: 0, zIndex: 90, pointerEvents: 'none', overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', '--si-d': `${d}s`, '--si-accent': accent }}
    >
      <Box className="si-rays" />
      <Box className="si-vignette" />
      {intro.kicker && (
        <Typography className="si-kicker" sx={{ color: 'var(--si-accent)', fontWeight: 800, letterSpacing: 'clamp(6px, 1.2vw, 22px)', textTransform: 'uppercase', fontSize: 'clamp(1rem, 2.2vw, 2.8rem)', zIndex: 2 }}>
          {intro.kicker}
        </Typography>
      )}
      <Typography
        component="div"
        aria-label={intro.title}
        sx={{ zIndex: 2, fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: 'clamp(3.5rem, 13vw, 16rem)', lineHeight: 1.05, display: 'flex', justifyContent: 'center', flexWrap: 'wrap', textAlign: 'center', px: 2 }}
      >
        {letters.map((ch, i) => (
          <span key={i} className="si-letter gold-text neon-title" style={{ animationDelay: `${0.25 + i * 0.07}s, ${0.8 + letters.length * 0.07}s` }} aria-hidden="true">
            {ch === ' ' ? ' ' : ch}
          </span>
        ))}
      </Typography>
      {intro.sub && (
        <Typography className="si-sub" sx={{ color: 'var(--ink)', fontSize: 'clamp(1.1rem, 2.4vw, 3rem)', mt: 1.5, textAlign: 'center', px: 3, zIndex: 2, animationDelay: `${0.9 + letters.length * 0.07}s` }}>
          {intro.sub}
        </Typography>
      )}
      {cols.length > 0 && (
        <Box sx={{ display: 'flex', gap: 'clamp(24px, 6vw, 120px)', mt: 'clamp(16px, 3vh, 48px)', zIndex: 2, justifyContent: 'center', flexWrap: 'wrap', px: 3 }}>
          {cols.map((col, ci) => (
            <Box key={ci} sx={{ textAlign: 'center', minWidth: 0 }}>
              {col.title && (
                <Typography className="si-chip" sx={{ color: 'var(--si-accent)', fontWeight: 800, letterSpacing: 4, textTransform: 'uppercase', fontSize: 'clamp(0.9rem, 1.7vw, 2.2rem)', mb: 1, animationDelay: `${itemsStart}s` }}>
                  {col.title}
                </Typography>
              )}
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75, alignItems: 'center' }}>
                {col.items.map((it) => {
                  const delay = itemsStart + 0.3 + idx * step;
                  idx += 1;
                  return (
                    <Typography key={`${ci}-${it}-${idx}`} className="si-chip" sx={{ color: '#fff', fontWeight: 700, fontSize: 'clamp(1rem, 2vw, 2.6rem)', textShadow: '0 0 18px rgba(255,255,255,0.35)', animationDelay: `${delay}s` }}>
                      {it}
                    </Typography>
                  );
                })}
              </Box>
            </Box>
          ))}
        </Box>
      )}
      <Box className="si-progress" />
    </Box>
  );
};

export default StageIntro;
