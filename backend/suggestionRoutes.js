'use strict';
// Propozycje: kazdy moze wyslac pomysl (publiczny formularz /propozycje); lista, oznaczanie jako zrobione i usuwanie - admin.
// Plik: data/suggestions.json  { suggestions: [{ id, typ, tekst, autor, dodano, zrobione }] }

const fs = require('fs/promises');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const TYPES = ['gra', 'pytanie', 'strona', 'inne'];

module.exports = function registerSuggestionRoutes({ app, isAdminRequest, dataDir }) {
  const FILE = path.join(dataDir, 'suggestions.json');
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
      if (tekst.length < 3) return res.status(400).json({ error: 'Opisz swój pomysł (min. 3 znaki).' });
      if (tekst.length > 2000) return res.status(400).json({ error: 'Pomysł może mieć maks. 2000 znaków.' });
      const data = await read();
      if (data.suggestions.length >= 2000) return res.status(400).json({ error: 'Limit propozycji został osiągnięty.' });
      data.suggestions.push({ id: uuidv4(), typ, tekst, autor, dodano: new Date().toISOString(), zrobione: false });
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
    const before = data.suggestions.length;
    data.suggestions = data.suggestions.filter((x) => x.id !== req.params.id);
    if (data.suggestions.length === before) return res.status(404).json({ error: 'Nie znaleziono propozycji' });
    await write(data);
    res.json({ success: true });
  });
};
