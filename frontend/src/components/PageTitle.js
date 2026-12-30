import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useSiteTheme } from '../ThemeContext';

const PageTitle = () => {
  const location = useLocation();
  const { preset, settings } = useSiteTheme();
  const customTitle = (settings && settings.siteTitle) || '';

  useEffect(() => {
    const p = location.pathname;
    let title = customTitle || preset.siteTitle;

    if (p === '/') {
      title = customTitle || preset.menuPageTitle;
    } else if (p.startsWith('/person/')) {
      title = `Twoje losowanie - ${preset.adminEyebrow} ${preset.emoji}`;
    } else if (p === '/mikolajki') {
      title = 'Mikołajki 2026 - dołącz do losowania 🎁';
    } else if (p === '/admin') {
      title = `Panel Administracyjny - ${preset.adminEyebrow} 🔐`;
    } else if (p === '/tvmenu') {
      title = `Menu TV - ${preset.adminEyebrow} 📺`;
    } else if (p.startsWith('/teleturniej/gra/')) {
      title = p.endsWith('/tv') ? 'Teleturniej - widok TV 📺' : p.endsWith('/prowadzacy') ? 'Teleturniej - panel prowadzącego 🎤' : p.endsWith('/test') ? 'Teleturniej - tryb testowy 🧪' : 'Teleturniej - gra 🎤';
    } else if (p === '/teleturniej/gry') {
      title = 'Teleturnieje - gry 🎮';
    } else if (p === '/teleturniej/dolacz') {
      title = 'Dołącz do teleturnieju 📱';
    } else if (p === '/teleturniej') {
      title = 'Teleturniej - dodaj pytanie ❓';
    } else if (p === '/archiwum') {
      title = 'Archiwum menu - Ludzie Nikodema 📦';
    } else if (p === '/wiki' || p.startsWith('/wiki/')) {
      // podstrony wiki ustawiaja wlasny tytul po wczytaniu strony
      title = 'Wiki - Ludzie Nikodema 📚';
    } else if (p === '/konto') {
      title = 'Ustawienia konta - Ludzie Nikodema ⚙️';
    } else if (p === '/propozycje') {
      title = 'Propozycje - Ludzie Nikodema 💡';
    } else if (p === '/wakacje') {
      title = 'Wakacje - Ludzie Nikodema 🏖️';
    }

    document.title = title;
  }, [location.pathname, preset, customTitle]);

  return null;
};

export default PageTitle;
