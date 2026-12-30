import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Typography } from '@mui/material';

// Zdjecie z zawartosci schowka / przeciagniecia: najpierw plik, potem adres obrazu (przeciagniety z innej strony).
const isImageFile = (f) => f && /^image\/(png|jpe?g|webp|gif)$/.test(f.type);

const urlFromDataTransfer = (dt) => {
  const list = (dt.getData('text/uri-list') || '').split(/\r?\n/).find((l) => l && !l.startsWith('#'));
  if (list) return list.trim();
  const html = dt.getData('text/html');
  if (html) {
    const m = /<img[^>]+src=["']([^"']+)["']/i.exec(html);
    if (m) return m[1];
  }
  return '';
};

async function fetchImageFile(url) {
  if (!/^(https?:|data:image\/)/i.test(url)) throw new Error('bad-url');
  const res = await fetch(url, { mode: 'cors', credentials: 'omit' });
  if (!res.ok) throw new Error('fetch');
  const blob = await res.blob();
  if (!/^image\/(png|jpe?g|webp|gif)$/.test(blob.type)) throw new Error('type');
  return new File([blob], 'zdjecie', { type: blob.type });
}

// Zwraca plik obrazu z DataTransfer albo null; wyjatek, gdy jest adres, ale nie dalo sie go pobrac (CORS)
export async function imageFromDataTransfer(dt) {
  const file = Array.from(dt.files || []).find(isImageFile);
  if (file) return file;
  const url = urlFromDataTransfer(dt);
  if (!url) return null;
  return fetchImageFile(url);
}

const FAIL_MSG = 'Nie udało się pobrać zdjęcia z tej strony. Zapisz je na dysku i przeciągnij plik albo skopiuj zdjęcie i wklej (Ctrl+V).';

/**
 * Pole na zdjecie: przeciagnij plik/zdjecie z innej strony albo wklej ze schowka (Ctrl+V, gdy `active`).
 * onFile(File) dostaje plik obrazu; onError(tekst) - komunikat o bledzie.
 */
const ImageDropZone = ({ active = true, onFile, onError, children }) => {
  const [over, setOver] = useState(false);
  const fileRef = useRef(onFile);
  const errRef = useRef(onError);
  fileRef.current = onFile;
  errRef.current = onError;

  const handle = useCallback(async (dt) => {
    try {
      const f = await imageFromDataTransfer(dt);
      if (f) fileRef.current(f);
      else if (errRef.current) errRef.current('To nie wygląda na zdjęcie (JPG, PNG, WebP lub GIF).');
    } catch (e) {
      if (errRef.current) errRef.current(FAIL_MSG);
    }
  }, []);

  useEffect(() => {
    if (!active) return undefined;
    const onPaste = (e) => {
      const files = Array.from((e.clipboardData && e.clipboardData.files) || []);
      if (!files.some(isImageFile)) return; // zwykly tekst wkleja sie jak zawsze
      e.preventDefault();
      handle(e.clipboardData);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [active, handle]);

  return (
    <Box
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        handle(e.dataTransfer);
      }}
      sx={{
        border: '2px dashed',
        borderColor: over ? 'primary.main' : 'rgba(128,128,128,0.45)',
        background: over ? 'rgba(25,118,210,0.08)' : 'transparent',
        borderRadius: 2,
        p: 1.5,
        transition: 'background .15s, border-color .15s',
      }}
    >
      {children}
      <Typography variant="caption" sx={{ display: 'block', mt: 1, color: 'text.secondary' }}>
        Możesz też przeciągnąć tu zdjęcie (także z innej strony) albo wkleić je ze schowka (Ctrl+V).
      </Typography>
    </Box>
  );
};

export default ImageDropZone;
