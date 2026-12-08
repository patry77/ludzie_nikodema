// Aplikacja wiki pod /wiki/*. Bez zalogowania widac wylacznie ekrany logowania/rejestracji -
// zadna tresc nie jest pobierana, dopoki GET /api/wiki/auth/me nie potwierdzi sesji.
import React from 'react';
import { Link, Navigate, Route, Routes, useSearchParams } from 'react-router-dom';
import { useWikiAuth } from './WikiAuth';
import { WikiDataProvider } from './wikiData';
import WikiLayout from './WikiLayout';
import { LoginPage, RegisterPage } from './AuthPages';
import PageView from './PageView';
import Editor from './Editor';
import HistoryPage from './HistoryPage';
import { AllPagesPage, CategoriesPage, CategoryPage, RecentPage, SearchPage, TrashPage } from './ListPages';
import AccountPage from './AccountPage';
import { Card, GhostButton, Loading, PageHeading } from './wikiUi';
import './wiki.css';

const NotFound = () => (
  <Card>
    <PageHeading sub="Nie ma takiej podstrony wiki.">Nie znaleziono</PageHeading>
    <GhostButton component={Link} to="/wiki">Strona główna wiki</GhostButton>
  </Card>
);

// Zalogowany na /wiki/logowanie?next=... -> wracamy tam, skad przyszedl (tylko sciezki wewnatrz strony)
const AfterLogin = () => {
  const [params] = useSearchParams();
  const next = params.get('next') || '';
  return <Navigate to={/^\/(?!\/)[A-Za-z0-9_\-./?=&%#]{0,300}$/.test(next) ? next : '/wiki'} replace />;
};

const WikiRoutes = () => {
  const { status } = useWikiAuth();

  if (status === 'loading') return <Loading label="Sprawdzanie sesji..." />;

  if (status !== 'user') {
    return (
      <Routes>
        <Route path="rejestracja" element={<RegisterPage />} />
        <Route path="logowanie" element={<LoginPage />} />
        {/* Kazda inna trasa: logowanie w miejscu; po zalogowaniu ta sama trasa pokaze tresc */}
        <Route path="*" element={<LoginPage />} />
      </Routes>
    );
  }

  return (
    <WikiDataProvider>
      <WikiLayout>
        <Routes>
          <Route index element={<PageView slugOverride="start" />} />
          <Route path="logowanie" element={<AfterLogin />} />
          <Route path="rejestracja" element={<Navigate to="/wiki" replace />} />
          <Route path="strona/:slug" element={<PageView />} />
          <Route path="nowa" element={<Editor isNew />} />
          <Route path="edytuj/:slug" element={<Editor />} />
          <Route path="historia/:slug" element={<HistoryPage />} />
          <Route path="szukaj" element={<SearchPage />} />
          <Route path="ostatnie" element={<RecentPage />} />
          <Route path="kategorie" element={<CategoriesPage />} />
          <Route path="kategoria/:name" element={<CategoryPage />} />
          <Route path="wszystkie" element={<AllPagesPage />} />
          <Route path="kosz" element={<TrashPage />} />
          <Route path="konto" element={<AccountPage />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </WikiLayout>
    </WikiDataProvider>
  );
};

// Stan logowania zapewnia WikiAuthProvider z App.js (wspolny z navbarem)
const WikiApp = () => <WikiRoutes />;

export default WikiApp;
