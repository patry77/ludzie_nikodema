// Wspolne dane wiki dla zalogowanego uzytkownika: lista tytulow (czerwone linki, podpowiedzi [[ ]])
// oraz straznik niezapisanych zmian (edytor zglasza "brudny" stan).
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, fold } from './wikiApi';
import { useWikiAuth } from './WikiAuth';

const WikiDataContext = createContext(null);
export const useWikiData = () => useContext(WikiDataContext);

export const WikiDataProvider = ({ children }) => {
  const [titles, setTitles] = useState(null);
  const dirtyRef = useRef(false);

  const refreshTitles = useCallback(async () => {
    try {
      const d = await api('/titles');
      setTitles(d.titles || []);
    } catch (e) {
      /* brak listy = brak czerwonych linkow, nic wiecej */
    }
  }, []);

  const { epoch } = useWikiAuth();
  useEffect(() => {
    refreshTitles();
  }, [refreshTitles, epoch]);

  const existing = useMemo(() => (titles ? new Set(titles.map((t) => t.slug)) : null), [titles]);
  // [[Tytuł]] strony, ktorej slug nie wynika z tytulu (np. "Strona główna" -> start)
  const titleToSlug = useMemo(() => new Map((titles || []).map((t) => [fold(t.title), t.slug])), [titles]);

  const setDirty = useCallback((v) => {
    dirtyRef.current = !!v;
  }, []);

  // Klikniecie w link wewnatrz aplikacji przy niezapisanych zmianach -> potwierdzenie
  useEffect(() => {
    const onClick = (e) => {
      if (!dirtyRef.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target.closest && e.target.closest('a[href]');
      if (!a || a.target === '_blank' || a.getAttribute('href').startsWith('#')) return;
      if (!window.confirm('Masz niezapisane zmiany. Opuścić stronę? (Szkic zostanie zachowany w tej przeglądarce.)')) {
        e.preventDefault();
        e.stopPropagation();
      } else {
        dirtyRef.current = false;
      }
    };
    const onBeforeUnload = (e) => {
      if (!dirtyRef.current) return undefined;
      e.preventDefault();
      e.returnValue = '';
      return '';
    };
    document.addEventListener('click', onClick, true);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, []);

  // Potwierdzenie przed programowa nawigacja (np. przycisk "Anuluj" w edytorze)
  const confirmLeave = useCallback(() => {
    if (!dirtyRef.current) return true;
    const ok = window.confirm('Masz niezapisane zmiany. Opuścić edytor? (Szkic zostanie zachowany w tej przeglądarce.)');
    if (ok) dirtyRef.current = false;
    return ok;
  }, []);

  const value = useMemo(() => ({ titles, existing, titleToSlug, refreshTitles, setDirty, confirmLeave }), [titles, existing, titleToSlug, refreshTitles, setDirty, confirmLeave]);
  return <WikiDataContext.Provider value={value}>{children}</WikiDataContext.Provider>;
};
