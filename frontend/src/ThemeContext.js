import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ThemeProvider } from '@mui/material/styles';
import { buildMuiTheme } from './theme';
import { DEFAULT_SETTINGS, QUIZ_THEME, getCountdown, getTheme } from './themes';

const API_URL = process.env.REACT_APP_API_URL || '/api';
const CACHE_KEY = 'siteSettings';

const SiteThemeContext = createContext(null);

const readCache = () => {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? { ...DEFAULT_SETTINGS, ...JSON.parse(raw) } : null;
  } catch (e) {
    return null;
  }
};

const writeCache = (settings) => {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(settings));
  } catch (e) {
    /* localStorage moze byc niedostepny - nie ma znaczenia */
  }
};

// Zmienne CSS aktywnego motywu (uzywane w index.css i komponentach)
const applyCssVars = (preset) => {
  const c = preset.colors;
  const root = document.documentElement;
  const vars = {
    '--night': c.night,
    '--night-2': c.night2,
    '--primary': c.primary,
    '--primary-dark': c.primaryDark,
    '--primary-light': c.primaryLight,
    '--secondary': c.secondary,
    '--secondary-dark': c.secondaryDark,
    '--gold': c.gold,
    '--gold-light': c.goldLight,
    '--gold-deep': c.goldDeep,
    '--accent-rgb': c.accentRgb,
    '--glow-1': c.glow1,
    '--glow-2': c.glow2,
    '--glow-3': c.glow3,
  };
  Object.entries(vars).forEach(([k, v]) => root.style.setProperty(k, v));
  root.setAttribute('data-theme', preset.id);
};

// Favicon i kolor paska przegladarki zgodne z motywem: swiateczny = choinka z pliku, pozostale = emoji motywu w kolorach motywu
const faviconFor = (preset) => {
  if (preset.id === 'swiateczny') return '/favicon.svg';
  const c = preset.colors;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><radialGradient id="b" cx="50%" cy="35%" r="75%"><stop offset="0%" stop-color="${c.primary}"/><stop offset="100%" stop-color="${c.night}"/></radialGradient></defs><circle cx="32" cy="32" r="30" fill="url(#b)" stroke="${c.gold}" stroke-width="2.5"/><text x="32" y="33" font-size="34" text-anchor="middle" dominant-baseline="central">${preset.emoji}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
};

const applyFavicon = (preset) => {
  let link = document.querySelector('link[rel="icon"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  link.type = 'image/svg+xml';
  link.href = faviconFor(preset);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', preset.colors.night);
};

export const SiteThemeProvider = ({ children }) => {
  const [settings, setSettings] = useState(() => readCache() || DEFAULT_SETTINGS);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch(`${API_URL}/settings`);
      if (!response.ok) throw new Error('settings');
      const data = { ...DEFAULT_SETTINGS, ...(await response.json()) };
      setSettings(data);
      writeCache(data);
    } catch (e) {
      /* zostajemy przy wartosciach z cache / domyslnych */
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Podstrona /teleturniej ma wlasny, teleturniejowy motyw niezaleznie od motywu strony
  const { pathname } = useLocation();
  const sitePreset = getTheme(settings.theme);
  const preset = pathname.startsWith('/teleturniej') ? QUIZ_THEME : sitePreset;

  useEffect(() => {
    applyCssVars(preset);
    applyFavicon(preset);
  }, [preset]);

  const muiTheme = useMemo(() => buildMuiTheme(preset.colors), [preset]);

  const value = useMemo(
    () => ({
      settings,
      preset,
      sitePreset,
      loaded,
      countdown: getCountdown(settings),
      refresh,
      applySettings: (next) => {
        const merged = { ...DEFAULT_SETTINGS, ...next };
        setSettings(merged);
        writeCache(merged);
      },
    }),
    [settings, preset, sitePreset, loaded, refresh]
  );

  return (
    <SiteThemeContext.Provider value={value}>
      <ThemeProvider theme={muiTheme}>{children}</ThemeProvider>
    </SiteThemeContext.Provider>
  );
};

export const useSiteTheme = () => {
  const ctx = useContext(SiteThemeContext);
  if (!ctx) throw new Error('useSiteTheme musi byc uzyty wewnatrz SiteThemeProvider');
  return ctx;
};
