'use strict';
// Propozycje: kazdy moze wyslac pomysl (publiczny formularz /propozycje); lista, oznaczanie jako zrobione i usuwanie - admin.
// Plik: data/suggestions.json  { suggestions: [{ id, typ, tekst, autor, dodano, zrobione }] }

const fs = require('fs/promises');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const TYPES = ['gra', 'pytanie', 'strona', 'inne'];
const FILE_RE = /^[a-f0-9-]{36}\.(jpg|png|webp|gif|mp4|webm)$/;
const KIND = { jpg: 'zdjecie', png: 'zdjecie', webp: 'zdjecie', gif: 'zdjecie', mp4: 'wideo', webm: 'wideo' };
const MAX_FILES = 6;

module.exports = function registerSuggestionRoutes({ app, isAdminRequest, dataDir }) {
  const FILE = path.join(dataDir, 'suggestions.json');
  const MEDIA_DIR = path.join(dataDir, 'question-media');
  const attempts = new Map();

  const read = async () => {
    try {
      const parsed = JSON.parse(await fs.readFile(FILE, 'utf8'));
      return Array.isArray(parsed.suggestions) ? parsed : { suggestions: [] };
    } catch (e) {
      return { suggestions: [] };
    }
  };
  const write = async (data) => {
    await fs.mkdir(path.dirname(FILE), { recursive: true });
    await fs.writeFile(FILE, JSON.stringify(data, null, 2));
  };
  const limited = (ip, max) => {
    const now = Date.now();
    const recent = (attempts.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
    if (recent.length >= max) return true;
    recent.push(now);
    attempts.set(ip, recent);
    return false;
  };

  app.post('/api/suggestions', async (req, res) => {
    try {
      if (limited(req.ip || 'unknown', 10)) return res.status(429).json({ error: 'Zbyt wiele propozycji w krótkim czasie. Spróbuj za kilka minut.' });
      const b = req.body || {};
      const tekst = typeof b.tekst === 'string' ? b.tekst.trim() : '';
      const autor = typeof b.autor === 'string' ? b.autor.trim().slice(0, 40) : '';
      const typ = TYPES.includes(b.typ) ? b.typ : 'inne';
      // zalaczniki: pliki wgrane wczesniej przez /api/media/upload (zdjecia i filmy)
      const uploads = Array.isArray(b.zalaczniki) ? b.zalaczniki.slice(0, MAX_FILES) : [];
      const zalaczniki = [];
      for (const u of uploads) {
        const name = u && typeof u.upload === 'string' ? u.upload : '';
        const m = FILE_RE.exec(name);
        if (!m) continue;
        try {
          await fs.access(path.join(MEDIA_DIR, name));
        } catch (e) {
          return res.status(400).json({ error: 'Nie znaleziono wgranego pliku – wgraj go ponownie' });
        }
        zalaczniki.push({ url: `/api/media/${name}`, media: KIND[m[1]] });
      }
      if (tekst.length < 3 && !zalaczniki.length) return res.status(400).json({ error: 'Opisz swój pomysł albo dodaj zdjęcie lub film.' });
      const data = await read();
      data.suggestions.push({ id: uuidv4(), typ, tekst, autor, ...(zalaczniki.length ? { zalaczniki } : {}), dodano: new Date().toISOString(), zrobione: false });
      await write(data);
      res.json({ success: true });
    } catch (error) {
      console.error('Error adding suggestion:', error);
      res.status(500).json({ error: 'Błąd serwera. Spróbuj ponownie.' });
    }
  });

  app.get('/api/suggestions', async (req, res) => {
    if (!isAdminRequest(req)) return res.status(401).json({ error: 'Brak uprawnień' });
    const data = await read();
    res.json({ suggestions: [...data.suggestions].sort((a, b) => String(b.dodano).localeCompare(String(a.dodano))) });
  });

  app.patch('/api/suggestions/:id', async (req, res) => {
    if (!isAdminRequest(req)) return res.status(401).json({ error: 'Brak uprawnień' });
    const data = await read();
    const s = data.suggestions.find((x) => x.id === req.params.id);
    if (!s) return res.status(404).json({ error: 'Nie znaleziono propozycji' });
    if (typeof (req.body || {}).zrobione !== 'boolean') return res.status(400).json({ error: 'Pole zrobione musi być true lub false' });
    s.zrobione = req.body.zrobione;
    await write(data);
    res.json({ success: true });
  });

  app.delete('/api/suggestions/:id', async (req, res) => {
    if (!isAdminRequest(req)) return res.status(401).json({ error: 'Brak uprawnień' });
    const data = await read();
    const gone = data.suggestions.find((x) => x.id === req.params.id);
    if (!gone) return res.status(404).json({ error: 'Nie znaleziono propozycji' });
    data.suggestions = data.suggestions.filter((x) => x.id !== req.params.id);
    await write(data);
    for (const f of gone.zalaczniki || []) {
      const name = String(f.url || '').replace('/api/media/', '');
      if (FILE_RE.test(name)) await fs.unlink(path.join(MEDIA_DIR, name)).catch(() => {});
    }
    res.json({ success: true });
  });
};
