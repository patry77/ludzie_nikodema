require('dotenv').config();
const express = require('express');
const cors = require('cors');
const fs = require('fs').promises;
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { sendEmailsToAll } = require('./utils/emailService');

const app = express();
const PORT = process.env.PORT || 5000;
const DATA_FILE = path.join(__dirname, 'data', 'people.json');
const MENU_FILE = path.join(__dirname, 'data', 'menu.json');
const AIRBNB_FILE = path.join(__dirname, 'data', 'airbnb.json');
const VOTES_FILE = path.join(__dirname, 'data', 'votes.json');
const VOTERS_FILE = path.join(__dirname, 'data', 'voters.json');
const SETTINGS_FILE = path.join(__dirname, 'data', 'settings.json');
const UPLOADS_DIR = path.join(__dirname, 'uploads');

// za nginx (+ Cloudflare): req.ip i req.secure z naglowkow X-Forwarded-*
if (!app.get('trust proxy')) app.set('trust proxy', 1);

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=15552000');
  // wiki i panel admina nie mogą być osadzane w cudzych ramkach (clickjacking)
  if (/^\/(wiki|admin)(\/|$)/.test(req.path)) {
    res.set('X-Frame-Options', 'SAMEORIGIN');
    res.set('Content-Security-Policy', "frame-ancestors 'self'; base-uri 'self'; object-src 'none'");
  }
  next();
});

app.use(cors());
// Globalne parsery (do 50 MB) omijaja /api/wiki: tam kazda trasa ma wlasny limit, a niezalogowany nie moze
// zmusic serwera do parsowania wielkiego JSON-a (logowanie/rejestracja: 20 kB).
const globalJson = express.json({ limit: '50mb' });
const globalUrlencoded = express.urlencoded({ extended: true, limit: '50mb' });
const isWikiApi = (req) => req.path === '/api/wiki' || req.path.startsWith('/api/wiki/');
app.use((req, res, next) => (isWikiApi(req) ? next() : globalJson(req, res, next)));
app.use((req, res, next) => (isWikiApi(req) ? next() : globalUrlencoded(req, res, next)));
const smallWikiJson = express.json({ limit: '20kb' });
app.use(['/api/wiki/auth', '/api/wiki/admin'], (req, res, next) =>
  smallWikiJson(req, res, (err) => {
    if (!err) return next();
    res.status(err.status === 413 ? 413 : 400).json({ error: 'Nieprawidłowe dane żądania' });
  })
);
app.use(express.static(path.join(__dirname, '../frontend/build')));
app.use('/uploads', express.static(UPLOADS_DIR));

// Helper function to read data
async function readData() {
  try {
    const data = await fs.readFile(DATA_FILE, 'utf8');
    return JSON.parse(data);
  } catch (error) {
    return { people: [] };
  }
}

// Helper function to write data
async function writeData(data) {
  await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
  await fs.writeFile(DATA_FILE, JSON.stringify(data, null, 2));
}

// Helper function to read menu data
async function readMenuData() {
  try {
    const data = await fs.readFile(MENU_FILE, 'utf8');
    return JSON.parse(data);
  } catch (error) {
    return { items: [], message: 'Zobacz, co przygotowaliśmy na wigilijny stół!' };
  }
}

// Kategorie menu (edytowalne w panelu admina): data/menu-categories.json, kolejnosc = kolejnosc wyswietlania.
// Domyslne identyfikatory zostaja bez zmian (zgodnosc z zapisanymi pozycjami i archiwami).
const MENU_CATEGORIES_FILE = path.join(__dirname, 'data', 'menu-categories.json');
const DEFAULT_MENU_CATEGORIES = [
  { id: 'dania', label: '🍽️ Dania' },
  { id: 'przekąski', label: '🍿 Przekąski' },
  { id: 'napoje', label: '🥤 Napoje' },
  { id: 'alkohole', label: '🍷 Alkohole' },
];
const CATEGORY_ID_RE = /^[a-z0-9ąćęłńóśźż_-]{1,40}$/;
async function readMenuCategories() {
  try {
    const parsed = JSON.parse(await fs.readFile(MENU_CATEGORIES_FILE, 'utf8'));
    const list = Array.isArray(parsed.categories) ? parsed.categories.filter(c => c && CATEGORY_ID_RE.test(c.id) && typeof c.label === 'string' && c.label) : [];
    return list.length ? list : DEFAULT_MENU_CATEGORIES;
  } catch (error) {
    return DEFAULT_MENU_CATEGORIES;
  }
}

// Helper function to write menu data
async function writeMenuData(data) {
  await fs.mkdir(path.dirname(MENU_FILE), { recursive: true });
  await fs.writeFile(MENU_FILE, JSON.stringify(data, null, 2));
}


// Helper function to read airbnb data
async function readAirbnbData() {
  try {
    const data = await fs.readFile(AIRBNB_FILE, 'utf8');
    return JSON.parse(data);
  } catch (error) {
    return { objects: [] };
  }
}

// Helper function to write airbnb data
async function writeAirbnbData(data) {
  await fs.mkdir(path.dirname(AIRBNB_FILE), { recursive: true });
  await fs.writeFile(AIRBNB_FILE, JSON.stringify(data, null, 2));
}

// Helper function to read votes data
async function readVotesData() {
  try {
    const data = await fs.readFile(VOTES_FILE, 'utf8');
    return JSON.parse(data);
  } catch (error) {
    return { votes: [] };
  }
}

// Helper function to write votes data
async function writeVotesData(data) {
  await fs.mkdir(path.dirname(VOTES_FILE), { recursive: true });
  await fs.writeFile(VOTES_FILE, JSON.stringify(data, null, 2));
}

// Helper function to read voters (names) data
async function readVotersData() {
  try {
    const data = await fs.readFile(VOTERS_FILE, 'utf8');
    return JSON.parse(data);
  } catch (error) {
    return { names: [] };
  }
}

// Helper function to write voters (names) data
async function writeVotersData(data) {
  await fs.mkdir(path.dirname(VOTERS_FILE), { recursive: true });
  await fs.writeFile(VOTERS_FILE, JSON.stringify(data, null, 2));
}

// Helper function to get client identifier for voting protection
function getClientId(req) {
  const ip = req.ip || req.connection.remoteAddress || req.headers['x-forwarded-for'] || 'unknown';
  const userAgent = req.headers['user-agent'] || 'unknown';
  // Create a hash-like identifier (simplified)
  return `${ip}-${userAgent}`.substring(0, 100);
}


// ---------- Site settings (theme + countdown) ----------
const THEME_IDS = ['swiateczny', 'sylwestrowy', 'urodzinowy', 'impreza', 'domyslny'];
const DEFAULT_SETTINGS = {
  theme: 'swiateczny',
  showCountdown: true,
  countdownDate: '',   // ISO date; empty = theme default
  countdownLabel: '',  // empty = theme default
  siteTitle: ''        // browser tab title; empty = theme default
};

async function readSettings() {
  try {
    const raw = await fs.readFile(SETTINGS_FILE, 'utf8');
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch (error) {
    return { ...DEFAULT_SETTINGS };
  }
}

// Same (client-side) admin password the panel uses; override with ADMIN_PASSWORD in .env
// Administrator panelu: (1) zalogowane konto wiki z rola admin (ciasteczko sesji) albo (2) haslo z naglowka -
// dopoki nie zostanie wylaczone (data/admin-config.json: { passwordLoginDisabled: true }, przycisk w panelu).
// Awaryjne przywrocenie hasla: usunac ten plik na serwerze i zrestartowac aplikacje.
const ADMIN_CONFIG_FILE = path.join(__dirname, 'data', 'admin-config.json');
let adminConfig = { passwordLoginDisabled: false };
try {
  adminConfig = { ...adminConfig, ...JSON.parse(require('fs').readFileSync(ADMIN_CONFIG_FILE, 'utf8')) };
} catch (e) {
  /* brak pliku = haslo wlaczone */
}
const passwordLoginDisabled = () => adminConfig.passwordLoginDisabled === true;
let wikiAuthRef = null;

function adminVia(req) {
  if (wikiAuthRef && wikiAuthRef.adminFromSession(req)) return 'account';
  if (!passwordLoginDisabled()) {
    const expected = process.env.ADMIN_PASSWORD || 'admin123';
    if (req.headers['x-admin-password'] === expected) return 'password';
  }
  return null;
}
function isAdminRequest(req) {
  return adminVia(req) !== null;
}

// Konto wiki zalogowane w tej przegladarce (null gdy brak sesji); przy zapisach sprawdza tez Origin (CSRF)
function wikiUserOf(req) {
  return wikiAuthRef ? wikiAuthRef.userFromSession(req) : null;
}

// Middleware: trasy panelu administratora (haslo w naglowku albo sesja konta administratora)
function adminOnly(req, res, next) {
  if (isAdminRequest(req)) return next();
  res.status(401).json({ error: 'Brak uprawnień. Zaloguj się ponownie do panelu.' });
}

app.get('/api/settings', async (req, res) => {
  try {
    res.json(await readSettings());
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.put('/api/settings', async (req, res) => {
  try {
    if (!isAdminRequest(req)) {
      return res.status(401).json({ error: 'Brak uprawnień. Zaloguj się ponownie do panelu.' });
    }
    const current = await readSettings();
    const { theme, showCountdown, countdownDate, countdownLabel, siteTitle } = req.body || {};
    const next = { ...current };

    if (theme !== undefined) {
      if (!THEME_IDS.includes(theme)) {
        return res.status(400).json({ error: 'Nieznany motyw' });
      }
      next.theme = theme;
    }
    if (showCountdown !== undefined) {
      next.showCountdown = !!showCountdown;
    }
    if (countdownDate !== undefined) {
      if (countdownDate !== '' && (typeof countdownDate !== 'string' || Number.isNaN(Date.parse(countdownDate)))) {
        return res.status(400).json({ error: 'Niepoprawna data odliczania' });
      }
      next.countdownDate = countdownDate;
    }
    if (countdownLabel !== undefined) {
      if (typeof countdownLabel !== 'string' || countdownLabel.length > 80) {
        return res.status(400).json({ error: 'Opis odliczania może mieć maks. 80 znaków' });
      }
      next.countdownLabel = countdownLabel.trim();
    }

    if (siteTitle !== undefined) {
      if (typeof siteTitle !== 'string' || siteTitle.length > 60) {
        return res.status(400).json({ error: 'Tytuł strony może mieć maks. 60 znaków' });
      }
      next.siteTitle = siteTitle.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    }

    await fs.mkdir(path.dirname(SETTINGS_FILE), { recursive: true });
    await fs.writeFile(SETTINGS_FILE, JSON.stringify(next, null, 2));
    res.json(next);
  } catch (error) {
    console.error('Error saving settings:', error);
    res.status(500).json({ error: error.message });
  }
});

// ---------- Admin login (server-side password check) ----------
const loginAttempts = new Map(); // ip -> [timestamps]

app.post('/api/admin/login', (req, res) => {
  const now = Date.now();
  const ip = req.ip || 'unknown';
  const recent = (loginAttempts.get(ip) || []).filter(t => now - t < 60 * 1000);
  if (recent.length >= 8) {
    return res.status(429).json({ error: 'Zbyt wiele prób logowania. Spróbuj ponownie za minutę.' });
  }
  recent.push(now);
  loginAttempts.set(ip, recent);

  if (passwordLoginDisabled()) {
    return res.status(403).json({ error: 'Logowanie hasłem jest wyłączone. Zaloguj się kontem administratora.', code: 'password_disabled' });
  }
  const expected = process.env.ADMIN_PASSWORD || 'admin123';
  const given = typeof req.body.password === 'string' ? req.body.password : '';
  if (given !== expected) {
    return res.status(401).json({ error: 'Nieprawidłowe hasło' });
  }
  res.json({ success: true });
});

// ---------- Menu archives ----------
const ARCHIVES_DIR = path.join(__dirname, 'data', 'archives');
const ARCHIVES_INDEX = path.join(ARCHIVES_DIR, 'index.json');
const ARCHIVE_ID_RE = /^[0-9a-f-]{36}$/;

async function readArchiveIndex() {
  try {
    return JSON.parse(await fs.readFile(ARCHIVES_INDEX, 'utf8'));
  } catch (error) {
    return [];
  }
}

async function writeArchiveIndex(list) {
  await fs.mkdir(ARCHIVES_DIR, { recursive: true });
  await fs.writeFile(ARCHIVES_INDEX, JSON.stringify(list, null, 2));
}

app.get('/api/archives', async (req, res) => {
  try {
    const list = await readArchiveIndex();
    res.json(list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/archives/:id', async (req, res) => {
  try {
    if (!ARCHIVE_ID_RE.test(req.params.id)) {
      return res.status(404).json({ error: 'Nie znaleziono archiwum' });
    }
    const raw = await fs.readFile(path.join(ARCHIVES_DIR, `${req.params.id}.json`), 'utf8');
    res.json(JSON.parse(raw));
  } catch (error) {
    res.status(404).json({ error: 'Nie znaleziono archiwum' });
  }
});

// Move the whole current menu into a named archive and empty the live menu.
// The archive file is written (and re-read) BEFORE the live menu is cleared, so a failure cannot lose data.
app.post('/api/archives', async (req, res) => {
  try {
    if (!isAdminRequest(req)) {
      return res.status(401).json({ error: 'Brak uprawnień. Zaloguj się ponownie do panelu.' });
    }
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    if (!name) {
      return res.status(400).json({ error: 'Podaj nazwę archiwum' });
    }
    if (name.length > 80) {
      return res.status(400).json({ error: 'Nazwa archiwum może mieć maks. 80 znaków' });
    }

    const index = await readArchiveIndex();
    if (index.some(a => a.name.toLowerCase() === name.toLowerCase())) {
      return res.status(400).json({ error: 'Archiwum o takiej nazwie już istnieje' });
    }

    const menu = await readMenuData();
    const items = menu.items || [];
    if (items.length === 0) {
      return res.status(400).json({ error: 'Menu jest puste - nie ma czego archiwizować' });
    }

    const settings = await readSettings();
    const id = uuidv4();
    const createdAt = new Date().toISOString();
    const archive = { id, name, createdAt, theme: settings.theme, message: menu.message || '', categories: await readMenuCategories(), items };

    await fs.mkdir(ARCHIVES_DIR, { recursive: true });
    const file = path.join(ARCHIVES_DIR, `${id}.json`);
    await fs.writeFile(file, JSON.stringify(archive, null, 2));
    const check = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!Array.isArray(check.items) || check.items.length !== items.length) {
      await fs.unlink(file).catch(() => {});
      throw new Error('Weryfikacja zapisu archiwum nie powiodła się - menu nie zostało zmienione');
    }

    const meta = { id, name, createdAt, theme: settings.theme, itemCount: items.length };
    await writeArchiveIndex([...index, meta]);
    await writeMenuData({ ...menu, items: [], message: '' });

    res.json({ success: true, archive: meta });
  } catch (error) {
    console.error('Error creating archive:', error);
    res.status(500).json({ error: error.message || 'Błąd podczas tworzenia archiwum' });
  }
});

app.delete('/api/archives/:id', async (req, res) => {
  try {
    if (!isAdminRequest(req)) {
      return res.status(401).json({ error: 'Brak uprawnień. Zaloguj się ponownie do panelu.' });
    }
    if (!ARCHIVE_ID_RE.test(req.params.id)) {
      return res.status(404).json({ error: 'Nie znaleziono archiwum' });
    }
    const index = await readArchiveIndex();
    if (!index.some(a => a.id === req.params.id)) {
      return res.status(404).json({ error: 'Nie znaleziono archiwum' });
    }
    await writeArchiveIndex(index.filter(a => a.id !== req.params.id));
    await fs.unlink(path.join(ARCHIVES_DIR, `${req.params.id}.json`)).catch(() => {});
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ---------- Quiz questions (teleturniej) ----------
// Trasy pytan, edycji i wgrywania zdjec/filmow: backend/questionRoutes.js
const { readQuestions } = require('./questionRoutes')({
  app,
  isAdminRequest,
  // konto wiki zalogowane w tej przegladarce (wikiAuth powstaje nizej) - wlasciciel pytan
  getUser: (req) => (wikiAuthRef ? wikiAuthRef.userFromSession(req) : null),
  dataDir: path.join(__dirname, 'data'),
});
require('./suggestionRoutes')({ app, isAdminRequest, dataDir: path.join(__dirname, 'data') });

// ---------- Wiki (tylko dla zatwierdzonych kont) ----------
// auth.js montuje najpierw ochrone CSRF + no-store na /api/wiki, potem trasy kont; wiki korzysta z requireUser
const wikiAuth = require('./wiki/auth')({ app, isAdminRequest, dataDir: path.join(__dirname, 'data'), isPasswordLoginDisabled: passwordLoginDisabled });
wikiAuthRef = wikiAuth;

// Stan uwierzytelnienia panelu (frontend sprawdza go przy wejsciu, zanim zapyta o haslo/konto)
app.get('/api/admin/me', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const via = adminVia(req);
  const user = wikiAuth.adminFromSession(req);
  res.json({ admin: via !== null, via, user, passwordLoginDisabled: passwordLoginDisabled(), adminAccounts: wikiAuth.countActiveAdmins() });
});

// Wylaczenie hasla do panelu: tylko z sesji konta administratora (dowod, ze logowanie kontem dziala) i tylko gdy istnieje
// co najmniej jedno aktywne konto admina. Nie ma trasy przywracajacej - awaryjnie usunac data/admin-config.json na serwerze.
app.post('/api/admin/disable-password', async (req, res) => {
  try {
    if (!wikiAuth.adminFromSession(req)) return res.status(401).json({ error: 'Zaloguj się kontem administratora (nie hasłem), aby wyłączyć hasło.' });
    if (!req.body || req.body.confirm !== true) return res.status(400).json({ error: 'Wymagane potwierdzenie' });
    if (wikiAuth.countActiveAdmins() < 1) return res.status(409).json({ error: 'Brak aktywnego konta administratora' });
    adminConfig = { ...adminConfig, passwordLoginDisabled: true, disabledAt: new Date().toISOString() };
    await fs.mkdir(path.dirname(ADMIN_CONFIG_FILE), { recursive: true });
    await fs.writeFile(ADMIN_CONFIG_FILE, JSON.stringify(adminConfig, null, 2));
    res.json({ success: true, passwordLoginDisabled: true });
  } catch (error) {
    res.status(500).json({ error: 'Nie udało się zapisać ustawienia' });
  }
});
let wikiRoutesApi = null;
if (require('fs').existsSync(path.join(__dirname, 'wiki', 'wikiRoutes.js'))) {
  wikiRoutesApi = require('./wiki/wikiRoutes')({ app, requireUser: wikiAuth.requireUser, dataDir: path.join(__dirname, 'data') });
}

// ---------- Quiz games (teleturniej formats) ----------
require('./games/gameRoutes')({
  app,
  isAdminRequest,
  getUser: wikiUserOf,
  readQuestions,
  dataDir: path.join(__dirname, 'data'),
});

// Get all people (admin only: the list contains the draw results, e-mail addresses and personal links)
app.get('/api/people', async (req, res) => {
  try {
    if (!isAdminRequest(req)) {
      return res.status(401).json({ error: 'Brak uprawnień' });
    }
    const data = await readData();
    res.json(data.people);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get person by unique link
app.get('/api/person/:linkId', async (req, res) => {
  try {
    const data = await readData();
    const person = data.people.find(p => p.linkId === req.params.linkId);
    if (!person) {
      return res.status(404).json({ error: 'Person not found' });
    }
    res.json({ ...person, drawDone: data.people.some(p => p.assignedTo) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// All emails a person must not draw: legacy single `excludeEmail` + list `excludeEmails` (lowercased, unique)
function getExcludedEmails(person) {
  const list = [];
  if (person.excludeEmail) list.push(person.excludeEmail);
  if (Array.isArray(person.excludeEmails)) list.push(...person.excludeEmails);
  return [...new Set(list.filter(Boolean).map(e => String(e).trim().toLowerCase()))];
}

// Function to generate draw preview (without saving)
function generateDrawPreview(people) {
  // Function to check if assignment is valid (respects exclusions)
  const isValidAssignment = (person, assignedPerson) => {
    // Person cannot be assigned to themselves
    if (person.id === assignedPerson.id) {
      return false;
    }
    // Check if the assigned person's email is on the person's exclusion list
    if (assignedPerson.email) {
      const assignedEmail = assignedPerson.email.trim().toLowerCase();
      if (getExcludedEmails(person).includes(assignedEmail)) {
        return false;
      }
    }
    return true;
  };

  // Try to find valid assignments (with retries)
  let maxAttempts = 100;
  let validAssignment = false;
  let shuffled = [];

  while (!validAssignment && maxAttempts > 0) {
    // Shuffle array
    shuffled = [...people];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }

    // Check if circular assignment is valid
    validAssignment = true;
    for (let i = 0; i < shuffled.length; i++) {
      const currentPerson = shuffled[i];
      const assignedPerson = shuffled[(i + 1) % shuffled.length];
      if (!isValidAssignment(currentPerson, assignedPerson)) {
        validAssignment = false;
        break;
      }
    }
    maxAttempts--;
  }

  if (!validAssignment) {
    return null;
  }

  // Create preview assignments
  const preview = [];
  for (let i = 0; i < shuffled.length; i++) {
    const currentPerson = shuffled[i];
    const assignedPerson = shuffled[(i + 1) % shuffled.length];
    preview.push({
      personId: currentPerson.id,
      personName: currentPerson.name,
      assignedId: assignedPerson.id,
      assignedName: assignedPerson.name,
      assignedWants: assignedPerson.wants || ''
    });
  }

  return preview;
}

// Draw assignments preview (without saving)
app.post('/api/draw-preview', adminOnly, async (req, res) => {
  try {
    const data = await readData();
    const people = [...data.people];
    
    if (people.length < 2) {
      return res.status(400).json({ error: 'Potrzeba co najmniej 2 osób do losowania' });
    }

    const preview = generateDrawPreview(people);
    
    if (!preview) {
      return res.status(400).json({ 
        error: 'Nie można utworzyć prawidłowego przypisania z uwzględnieniem wykluczeń. Spróbuj zmienić wykluczenia lub dodać więcej osób.' 
      });
    }
    
    res.json({ success: true, preview });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Confirm and save draw assignments
app.post('/api/draw-confirm', adminOnly, async (req, res) => {
  try {
    const { preview } = req.body;
    
    if (!preview || !Array.isArray(preview)) {
      return res.status(400).json({ error: 'Invalid preview data' });
    }

    const data = await readData();
    const people = [...data.people];
    
    if (people.length < 2) {
      return res.status(400).json({ error: 'Potrzeba co najmniej 2 osób do losowania' });
    }

    // Apply assignments from preview
    preview.forEach(previewItem => {
      const person = people.find(p => p.id === previewItem.personId);
      const assignedPerson = people.find(p => p.id === previewItem.assignedId);
      
      if (person && assignedPerson) {
        person.assignedTo = {
          id: assignedPerson.id,
          name: assignedPerson.name,
          wants: assignedPerson.wants || ''
        };
      }
    });

    await writeData({ people });
    
    // Send emails if SMTP is configured
    let emailResults = [];
    if (process.env.SMTP_HOST) {
      const baseUrl = process.env.BASE_URL || req.protocol + '://' + req.get('host');
      try {
        emailResults = await sendEmailsToAll(people, baseUrl);
        console.log('Email sending results:', emailResults);
      } catch (emailError) {
        console.error('Error sending emails:', emailError);
        // Don't fail the request if emails fail
      }
    }
    
    res.json({ success: true, people, emailResults });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Resend result emails to everyone who has an assignment and an email address
app.post('/api/resend-emails', adminOnly, async (req, res) => {
  try {
    if (!process.env.SMTP_HOST) {
      return res.status(400).json({ error: 'Poczta (SMTP) nie jest skonfigurowana na serwerze.' });
    }
    const data = await readData();
    const baseUrl = process.env.BASE_URL || req.protocol + '://' + req.get('host');
    const results = await require('./utils/emailService').sendEmailsToAll(data.people, baseUrl);
    const sent = results.filter(r => r.success).length;
    res.json({ success: true, sent, failed: results.length - sent, results });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Draw assignments (shuffle and assign with exclusions) - DEPRECATED, use draw-preview + draw-confirm
app.post('/api/draw', adminOnly, async (req, res) => {
  try {
    const data = await readData();
    const people = [...data.people];
    
    if (people.length < 2) {
      return res.status(400).json({ error: 'Potrzeba co najmniej 2 osób do losowania' });
    }

    const preview = generateDrawPreview(people);
    
    if (!preview) {
      return res.status(400).json({ 
        error: 'Nie można utworzyć prawidłowego przypisania z uwzględnieniem wykluczeń. Spróbuj zmienić wykluczenia lub dodać więcej osób.' 
      });
    }

    // Apply assignments from preview
    preview.forEach(previewItem => {
      const person = people.find(p => p.id === previewItem.personId);
      const assignedPerson = people.find(p => p.id === previewItem.assignedId);
      
      if (person && assignedPerson) {
        person.assignedTo = {
          id: assignedPerson.id,
          name: assignedPerson.name,
          wants: assignedPerson.wants || ''
        };
      }
    });

    await writeData({ people });
    
    // Send emails if SMTP is configured
    let emailResults = [];
    if (process.env.SMTP_HOST) {
      const baseUrl = process.env.BASE_URL || req.protocol + '://' + req.get('host');
      try {
        emailResults = await sendEmailsToAll(people, baseUrl);
        console.log('Email sending results:', emailResults);
      } catch (emailError) {
        console.error('Error sending emails:', emailError);
        // Don't fail the request if emails fail
      }
    }
    
    res.json({ success: true, people, emailResults });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Email validation helper
function isValidEmail(email) {
  if (!email) return true; // Email is optional
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email.trim());
}

// Add person
app.post('/api/people', adminOnly, async (req, res) => {
  try {
    const { name, wants, email, excludeEmail } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Name is required' });
    }

    if (email && !isValidEmail(email)) {
      return res.status(400).json({ error: 'Invalid email format' });
    }

    if (excludeEmail && !isValidEmail(excludeEmail)) {
      return res.status(400).json({ error: 'Invalid exclude email format' });
    }

    const data = await readData();
    
    // Check for duplicate names
    const duplicate = data.people.find(p => p.name.trim().toLowerCase() === name.trim().toLowerCase());
    if (duplicate) {
      return res.status(400).json({ error: 'Person with this name already exists' });
    }

    // Check if excludeEmail exists in people list
    if (excludeEmail) {
      const excludePerson = data.people.find(p => p.email && p.email.toLowerCase() === excludeEmail.trim().toLowerCase());
      if (!excludePerson) {
        return res.status(400).json({ error: 'Osoba o podanym emailu do wykluczenia nie istnieje na liście' });
      }
    }

    const newPerson = {
      id: uuidv4(),
      name: name.trim(),
      wants: wants ? wants.trim() : '',
      email: email ? email.trim() : '',
      excludeEmail: excludeEmail ? excludeEmail.trim() : '',
      linkId: uuidv4(),
      assignedTo: null
    };

    data.people.push(newPerson);
    await writeData(data);
    res.json(newPerson);
  } catch (error) {
    console.error('Error adding person:', error);
    res.status(500).json({ error: error.message || 'Internal server error' });
  }
});

// Public sign-up form (/mikolajki): name, optional email and wish list.
// Deliberately has NO excludeEmail field and never returns linkId/email - the admin manages exclusions.
const joinAttempts = new Map(); // ip -> [timestamps]
const JOIN_WINDOW_MS = 10 * 60 * 1000;
const JOIN_MAX_PER_WINDOW = 10;

app.post('/api/mikolajki/join', async (req, res) => {
  try {
    const now = Date.now();
    const ip = req.ip || 'unknown';
    const recent = (joinAttempts.get(ip) || []).filter(t => now - t < JOIN_WINDOW_MS);
    if (recent.length >= JOIN_MAX_PER_WINDOW) {
      return res.status(429).json({ error: 'Zbyt wiele prób. Spróbuj ponownie za kilka minut.' });
    }
    recent.push(now);
    joinAttempts.set(ip, recent);

    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body.email === 'string' ? req.body.email.trim() : '';
    const wants = typeof req.body.wants === 'string' ? req.body.wants.trim() : '';

    if (!name) {
      return res.status(400).json({ error: 'Podaj swoje imię.' });
    }
    if (name.length > 60) {
      return res.status(400).json({ error: 'Imię jest za długie (max 60 znaków).' });
    }
    // brak limitu dlugosci zyczen (tylko ogromny bezpiecznik, zeby nikt nie zapchal pliku danych)
    if (wants.length > 20000) {
      return res.status(400).json({ error: 'Opis prezentu jest absurdalnie długi.' });
    }
    if (!email) {
      return res.status(400).json({ error: 'Podaj adres email.' });
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Niepoprawny format adresu email.' });
    }

    const data = await readData();

    if (data.people.some(p => p.name.trim().toLowerCase() === name.toLowerCase())) {
      return res.status(400).json({ error: 'Osoba o takim imieniu jest już na liście.' });
    }

    const newPerson = {
      id: uuidv4(),
      name,
      wants,
      email,
      excludeEmail: '',
      linkId: uuidv4(),
      assignedTo: null
    };
    data.people.push(newPerson);
    await writeData(data);
    res.json({ success: true, name: newPerson.name, late: data.people.some(p => p.assignedTo) });
  } catch (error) {
    console.error('Error in public join:', error);
    res.status(500).json({ error: 'Błąd serwera. Spróbuj ponownie.' });
  }
});

// ---------- Anonimowe wiadomosci Mikolajkowe ----------
// Uczestnik wybiera z listy swoje imie i pisze wiadomosc: trafia mailem do osoby, ktora wylosowal ("to-drawn"),
// albo do osoby, ktora wylosowala jego ("to-drawer"). Odpowiedz NIGDY nie zdradza, kim jest odbiorca ani kto jest nadawca.
const msgByIp = new Map(); // ip -> [timestamps]
const msgBySender = new Map(); // id nadawcy -> [timestamps]
const MSG_MAX_LEN = 2000;

// Sama lista imion do wyboru (bez adresow, linkow i wynikow losowania)
app.get('/api/mikolajki/names', async (req, res) => {
  try {
    const data = await readData();
    res.json({
      drawDone: data.people.some(p => p.assignedTo),
      people: data.people.map(p => ({ id: p.id, name: p.name })).sort((a, b) => a.name.localeCompare(b.name, 'pl')),
    });
  } catch (error) {
    res.status(500).json({ error: 'Błąd serwera. Spróbuj ponownie.' });
  }
});

app.post('/api/mikolajki/message', async (req, res) => {
  try {
    const now = Date.now();
    const ip = req.ip || 'unknown';
    const recentIp = (msgByIp.get(ip) || []).filter(t => now - t < 10 * 60 * 1000);
    if (recentIp.length >= 20) {
      return res.status(429).json({ error: 'Zbyt wiele prób. Spróbuj ponownie za kilka minut.' });
    }
    recentIp.push(now);
    msgByIp.set(ip, recentIp);

    const fromId = typeof req.body.fromId === 'string' ? req.body.fromId : '';
    const direction = req.body.direction;
    const text = typeof req.body.message === 'string' ? req.body.message.trim() : '';
    if (!fromId) return res.status(400).json({ error: 'Wybierz z listy swoje imię.' });
    if (direction !== 'to-drawn' && direction !== 'to-drawer') return res.status(400).json({ error: 'Wybierz, do kogo ma trafić wiadomość.' });
    if (!text) return res.status(400).json({ error: 'Wpisz treść wiadomości.' });
    if (text.length > MSG_MAX_LEN) return res.status(400).json({ error: `Wiadomość jest za długa (maks. ${MSG_MAX_LEN} znaków).` });
    if (!process.env.SMTP_HOST) return res.status(503).json({ error: 'Wysyłka maili jest teraz wyłączona. Spróbuj później.' });

    const data = await readData();
    const sender = data.people.find(p => p.id === fromId);
    if (!sender) return res.status(400).json({ error: 'Nie ma takiej osoby na liście.' });
    if (!data.people.some(p => p.assignedTo)) {
      return res.status(400).json({ error: 'Losowanie jeszcze się nie odbyło – wiadomości można wysyłać po losowaniu.' });
    }

    // limit na nadawce (ochrona przed zasypywaniem kogos wiadomosciami)
    const recentSender = (msgBySender.get(sender.id) || []).filter(t => now - t < 60 * 60 * 1000);
    if (recentSender.length >= 6) {
      return res.status(429).json({ error: 'Wysłano już sporo wiadomości. Spróbuj za godzinę.' });
    }

    let recipient = null;
    if (direction === 'to-drawn') {
      recipient = sender.assignedTo ? data.people.find(p => p.id === sender.assignedTo.id) : null;
      if (!recipient) return res.status(400).json({ error: 'Nie wylosowano jeszcze dla Ciebie osoby.' });
    } else {
      recipient = data.people.find(p => p.assignedTo && p.assignedTo.id === sender.id) || null;
      if (!recipient) return res.status(400).json({ error: 'Nikt Cię jeszcze nie wylosował.' });
    }
    if (!recipient.email) return res.status(400).json({ error: 'Nie da się wysłać tej wiadomości (odbiorca nie ma adresu email).' });

    const baseUrl = process.env.BASE_URL || req.protocol + '://' + req.get('host');
    const result = await require('./utils/emailService').sendAnonymousMessage(recipient, text, direction, baseUrl);
    if (!result.success) return res.status(502).json({ error: 'Nie udało się wysłać maila. Spróbuj ponownie za chwilę.' });

    recentSender.push(now);
    msgBySender.set(sender.id, recentSender);
    // w logu tylko identyfikatory (bez tresci i imion)
    console.log(`Anonimowa wiadomość (${direction}): ${sender.id} -> ${recipient.id}`);
    res.json({ success: true });
  } catch (error) {
    console.error('Error sending anonymous message:', error);
    res.status(500).json({ error: 'Błąd serwera. Spróbuj ponownie.' });
  }
});

// Edit a person (admin): name, email, wishes and the list of people they must not draw
app.put('/api/people/:id', adminOnly, async (req, res) => {
  try {
    const { name, email, wants, excludeEmails, assignedToId, notify } = req.body;
    const data = await readData();
    const person = data.people.find(p => p.id === req.params.id);
    if (!person) {
      return res.status(404).json({ error: 'Person not found' });
    }

    const newName = typeof name === 'string' ? name.trim() : person.name;
    const newEmail = typeof email === 'string' ? email.trim() : (person.email || '');
    const newWants = typeof wants === 'string' ? wants.trim() : (person.wants || '');

    if (!newName) {
      return res.status(400).json({ error: 'Imię jest wymagane' });
    }
    if (newEmail && !isValidEmail(newEmail)) {
      return res.status(400).json({ error: 'Niepoprawny format adresu email' });
    }
    if (data.people.some(p => p.id !== person.id && p.name.trim().toLowerCase() === newName.toLowerCase())) {
      return res.status(400).json({ error: 'Osoba o takim imieniu już istnieje' });
    }
    if (newEmail && data.people.some(p => p.id !== person.id && p.email && p.email.trim().toLowerCase() === newEmail.toLowerCase())) {
      return res.status(400).json({ error: 'Ten adres email ma już inna osoba' });
    }

    let newExcludes = getExcludedEmails(person);
    if (Array.isArray(excludeEmails)) {
      newExcludes = [...new Set(excludeEmails.map(e => String(e).trim().toLowerCase()).filter(Boolean))];
      for (const ex of newExcludes) {
        if (!isValidEmail(ex)) {
          return res.status(400).json({ error: `Niepoprawny email do wykluczenia: ${ex}` });
        }
        if (ex === newEmail.toLowerCase()) {
          return res.status(400).json({ error: 'Osoba nie może wykluczyć samej siebie' });
        }
        if (!data.people.some(p => p.id !== person.id && p.email && p.email.trim().toLowerCase() === ex)) {
          return res.status(400).json({ error: `Na liście nie ma osoby z emailem ${ex}` });
        }
      }
    }

    person.name = newName;
    person.email = newEmail;
    person.wants = newWants;
    person.excludeEmails = newExcludes;
    person.excludeEmail = newExcludes[0] || ''; // keep legacy field in sync

    // Reczne przypisanie osoby (np. dla spoznialskich): '' = usun, id = ustaw, brak pola = bez zmian
    let assignmentChanged = false;
    if (typeof assignedToId === 'string') {
      if (assignedToId === '') {
        assignmentChanged = !!person.assignedTo;
        person.assignedTo = null;
      } else {
        const target = data.people.find(p => p.id === assignedToId);
        if (!target) {
          return res.status(400).json({ error: 'Wybrana osoba do obdarowania nie istnieje' });
        }
        if (target.id === person.id) {
          return res.status(400).json({ error: 'Osoba nie może obdarować samej siebie' });
        }
        assignmentChanged = !person.assignedTo || person.assignedTo.id !== target.id;
        person.assignedTo = { id: target.id, name: target.name, wants: target.wants || '' };
      }
    }

    await writeData(data);

    let emailResult = null;
    if (assignmentChanged && notify && person.assignedTo && person.email && process.env.SMTP_HOST) {
      const baseUrl = process.env.BASE_URL || req.protocol + '://' + req.get('host');
      try {
        emailResult = await require('./utils/emailService').sendEmail(person, person.assignedTo, baseUrl);
      } catch (e) {
        emailResult = { success: false, error: e.message };
      }
    }
    res.json({ ...person, emailResult });
  } catch (error) {
    console.error('Error editing person:', error);
    res.status(500).json({ error: error.message || 'Internal server error' });
  }
});

// Update person wants
app.put('/api/people/:id/wants', adminOnly, async (req, res) => {
  try {
    const { wants } = req.body;
    const data = await readData();
    const person = data.people.find(p => p.id === req.params.id);
    
    if (!person) {
      return res.status(404).json({ error: 'Person not found' });
    }

    person.wants = wants ? wants.trim() : '';
    await writeData(data);
    res.json(person);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Update person excludeEmail
app.put('/api/people/:id/exclude', adminOnly, async (req, res) => {
  try {
    const { excludeEmail } = req.body;
    const data = await readData();
    const person = data.people.find(p => p.id === req.params.id);
    
    if (!person) {
      return res.status(404).json({ error: 'Person not found' });
    }

    if (excludeEmail && !isValidEmail(excludeEmail)) {
      return res.status(400).json({ error: 'Invalid exclude email format' });
    }

    // Check if excludeEmail exists in people list
    if (excludeEmail) {
      const excludePerson = data.people.find(p => p.email && p.email.toLowerCase() === excludeEmail.trim().toLowerCase());
      if (!excludePerson) {
        return res.status(400).json({ error: 'Osoba o podanym emailu do wykluczenia nie istnieje na liście' });
      }
    }

    person.excludeEmail = excludeEmail ? excludeEmail.trim() : '';
    await writeData(data);
    res.json(person);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Delete person
app.delete('/api/people/:id', adminOnly, async (req, res) => {
  try {
    const data = await readData();
    data.people = data.people.filter(p => p.id !== req.params.id);
    await writeData(data);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Clear all people
app.delete('/api/people', adminOnly, async (req, res) => {
  try {
    await writeData({ people: [] });
    res.json({ success: true, message: 'Wszystkie osoby zostały usunięte' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Reset assignments
app.post('/api/reset', adminOnly, async (req, res) => {
  try {
    const data = await readData();
    data.people.forEach(person => {
      person.assignedTo = null;
    });
    await writeData(data);
    res.json({ success: true, people: data.people });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Send test email
app.post('/api/test-email', adminOnly, async (req, res) => {
  try {
    const { email } = req.body;
    
    if (!email || !isValidEmail(email)) {
      return res.status(400).json({ error: 'Valid email is required' });
    }

    if (!process.env.SMTP_HOST) {
      return res.status(400).json({ error: 'SMTP is not configured' });
    }

    const { sendEmail } = require('./utils/emailService');
    const baseUrl = process.env.BASE_URL || 'https://ludzienikodema.com.pl';
    
    // Create test person and assigned person
    const testPerson = {
      name: 'Test',
      email: email,
      linkId: 'test-link-id'
    };
    
    const testAssigned = {
      name: 'Testowa Osoba',
      wants: 'To jest testowy email. Jeśli go otrzymałeś/aś, oznacza to że system wysyłania maili działa poprawnie!'
    };

    const result = await sendEmail(testPerson, testAssigned, baseUrl);
    
    if (result.success) {
      res.json({ success: true, message: 'Test email sent successfully', messageId: result.messageId });
    } else {
      res.status(500).json({ error: result.error || 'Failed to send test email' });
    }
  } catch (error) {
    console.error('Error sending test email:', error);
    res.status(500).json({ error: error.message || 'Internal server error' });
  }
});

// ==================== MENU ENDPOINTS ====================

// Get all menu items
app.get('/api/menu', async (req, res) => {
  try {
    const data = await readMenuData();
    res.json({
      items: data.items || [],
      message: data.message || 'Zobacz, co przygotowaliśmy na wigilijny stół!',
      categories: await readMenuCategories()
    });
  } catch (error) {
    console.error('Error reading menu:', error);
    res.status(500).json({ error: error.message });
  }
});

// Lista kategorii (publiczna) i jej edycja przez administratora.
// Body: { categories: [{ id?, label }] } w docelowej kolejnosci; pozycje z usunietych kategorii trafiaja do pierwszej kategorii.
app.get('/api/menu/categories', async (req, res) => {
  res.json({ categories: await readMenuCategories() });
});

app.put('/api/menu/categories', adminOnly, async (req, res) => {
  try {
    const input = req.body && req.body.categories;
    if (!Array.isArray(input) || input.length < 1 || input.length > 12) {
      return res.status(400).json({ error: 'Podaj od 1 do 12 kategorii' });
    }
    const current = await readMenuCategories();
    const known = new Set(current.map(c => c.id));
    const seen = new Set();
    const next = [];
    for (const c of input) {
      const label = c && typeof c.label === 'string' ? c.label.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
      if (!label || label.length > 40) {
        return res.status(400).json({ error: 'Nazwa kategorii jest wymagana (maks. 40 znaków)' });
      }
      let id = c.id;
      if (id !== undefined && id !== null && id !== '') {
        if (typeof id !== 'string' || !known.has(id) || seen.has(id)) {
          return res.status(400).json({ error: 'Nieprawidłowa kategoria' });
        }
      } else {
        do { id = 'k-' + uuidv4().slice(0, 8); } while (seen.has(id) || known.has(id));
      }
      seen.add(id);
      next.push({ id, label });
    }
    if (new Set(next.map(c => c.label.toLowerCase())).size !== next.length) {
      return res.status(400).json({ error: 'Nazwy kategorii muszą się różnić' });
    }

    const data = await readMenuData();
    const ids = new Set(next.map(c => c.id));
    const fallback = next[0].id;
    let moved = 0;
    const items = (data.items || []).map(item => {
      if (ids.has(item.category)) return item;
      moved++;
      return { ...item, category: fallback };
    });
    await fs.mkdir(path.dirname(MENU_CATEGORIES_FILE), { recursive: true });
    await fs.writeFile(MENU_CATEGORIES_FILE, JSON.stringify({ categories: next }, null, 2));
    if (moved) await writeMenuData({ ...data, items });
    res.json({ categories: next, moved });
  } catch (error) {
    console.error('Error saving menu categories:', error);
    res.status(500).json({ error: error.message });
  }
});

// Kolejnosc pozycji menu (panel admina): body { ids: [id, ...] } - wymienione pozycje ida pierwsze w tej kolejnosci,
// reszta (np. dodana w miedzyczasie) zostaje na koncu w dotychczasowym porzadku.
app.put('/api/menu/order', adminOnly, async (req, res) => {
  try {
    const ids = req.body && req.body.ids;
    if (!Array.isArray(ids) || ids.length > 1000 || ids.some(id => typeof id !== 'string')) {
      return res.status(400).json({ error: 'Nieprawidłowa kolejność' });
    }
    const data = await readMenuData();
    const byId = new Map((data.items || []).map(i => [i.id, i]));
    const seen = new Set();
    const ordered = [];
    for (const id of ids) {
      if (byId.has(id) && !seen.has(id)) { seen.add(id); ordered.push(byId.get(id)); }
    }
    const items = [...ordered, ...(data.items || []).filter(i => !seen.has(i.id))];
    await writeMenuData({ ...data, items });
    res.json({ success: true, ids: items.map(i => i.id) });
  } catch (error) {
    console.error('Error saving menu order:', error);
    res.status(500).json({ error: error.message });
  }
});

// Add menu item
app.post('/api/menu', async (req, res) => {
  try {
    const { dishName, madeBy, description, image, category, imagePosition } = req.body;
    
    if (!dishName || !madeBy) {
      return res.status(400).json({ error: 'Nazwa dania i osoba są wymagane' });
    }

    const validCategories = (await readMenuCategories()).map(c => c.id);
    const itemCategory = category && validCategories.includes(category) ? category : validCategories[0];
    
    const validPositions = ['center', 'top', 'bottom', 'left', 'right', 'top left', 'top right', 'bottom left', 'bottom right'];
    const itemImagePosition = imagePosition && validPositions.includes(imagePosition) ? imagePosition : 'center';

    const data = await readMenuData();
    const items = data.items || [];
    
    const newItem = {
      id: uuidv4(),
      dishName: dishName.trim(),
      madeBy: madeBy.trim(),
      description: description ? description.trim() : '',
      image: image || null, // Base64 image or URL
      imagePosition: itemImagePosition,
      category: itemCategory,
      createdAt: new Date().toISOString()
    };
    
    items.push(newItem);
    await writeMenuData({ 
      items,
      message: data.message || 'Zobacz, co przygotowaliśmy na wigilijny stół!'
    });
    
    res.status(201).json(newItem);
  } catch (error) {
    console.error('Error adding menu item:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update menu item
app.put('/api/menu/:id', adminOnly, async (req, res) => {
  try {
    const { dishName, madeBy, description, image, category, imagePosition } = req.body;
    
    if (!dishName || !madeBy) {
      return res.status(400).json({ error: 'Nazwa dania i osoba są wymagane' });
    }

    const validCategories = (await readMenuCategories()).map(c => c.id);
    const itemCategory = category && validCategories.includes(category) ? category : validCategories[0];

    const data = await readMenuData();
    const items = data.items || [];
    const itemIndex = items.findIndex(item => item.id === req.params.id);
    
    const validPositions = ['center', 'top', 'bottom', 'left', 'right', 'top left', 'top right', 'bottom left', 'bottom right'];
    const itemImagePosition = imagePosition && validPositions.includes(imagePosition) ? imagePosition : (items[itemIndex]?.imagePosition || 'center');

    if (itemIndex === -1) {
      return res.status(404).json({ error: 'Pozycja menu nie została znaleziona' });
    }

    items[itemIndex] = {
      ...items[itemIndex],
      dishName: dishName.trim(),
      madeBy: madeBy.trim(),
      description: description ? description.trim() : '',
      image: image || null,
      imagePosition: itemImagePosition,
      category: itemCategory,
    };

    await writeMenuData({
      items,
      message: data.message || 'Zobacz, co przygotowaliśmy na wigilijny stół!'
    });

    res.json(items[itemIndex]);
  } catch (error) {
    console.error('Error updating menu item:', error);
    res.status(500).json({ error: error.message });
  }
});

// Delete menu item
app.delete('/api/menu/:id', adminOnly, async (req, res) => {
  try {
    const data = await readMenuData();
    const items = (data.items || []).filter(item => item.id !== req.params.id);
    await writeMenuData({ 
      items,
      message: data.message || 'Zobacz, co przygotowaliśmy na wigilijny stół!'
    });
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting menu item:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update existing menu items to have category "dania" if missing
app.post('/api/menu/migrate-categories', async (req, res) => {
  try {
    const data = await readMenuData();
    const items = (data.items || []).map(item => {
      if (!item.category) {
        return { ...item, category: 'dania' };
      }
      return item;
    });
    await writeMenuData({ 
      items,
      message: data.message || 'Zobacz, co przygotowaliśmy na wigilijny stół!'
    });
    res.json({ success: true, updated: items.length });
  } catch (error) {
    console.error('Error migrating categories:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update menu message
app.put('/api/menu/message', adminOnly, async (req, res) => {
  try {
    const { message } = req.body;
    
    if (!message || !message.trim()) {
      return res.status(400).json({ error: 'Wiadomość jest wymagana' });
    }

    const data = await readMenuData();
    await writeMenuData({ 
      items: data.items || [],
      message: message.trim()
    });
    
    res.json({ success: true, message: message.trim() });
  } catch (error) {
    console.error('Error updating menu message:', error);
    res.status(500).json({ error: error.message });
  }
});


// Get all Airbnb objects
// ---- Airbnb: oferta z samego linku (bez kopiowania kodu embed) ----
const AIRBNB_URL_RE = /^https:\/\/([a-z0-9-]+\.)*airbnb\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})(\/|$)/i;

// Z linku do oferty: numer pokoju i bezpieczny, kanoniczny adres (zachowuje tylko daty i liczbe gosci)
function parseAirbnbListingUrl(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text || text.length > 600 || !AIRBNB_URL_RE.test(text)) return null;
  let u;
  try {
    u = new URL(text);
  } catch (e) {
    return null;
  }
  const m = /\/rooms\/(?:plus\/)?(\d{4,20})(?:\/|$)/.exec(u.pathname);
  if (!m) return null;
  const keep = new URLSearchParams();
  for (const k of ['check_in', 'check_out', 'adults', 'children']) {
    const v = u.searchParams.get(k);
    if (v && /^[0-9-]{1,12}$/.test(v)) keep.set(k, v);
  }
  const qs = keep.toString();
  return { roomId: m[1], url: `https://www.airbnb.pl/rooms/${m[1]}${qs ? `?${qs}` : ''}` };
}

const decodeHtml = (t) =>
  String(t || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n) || 32))
    .trim();

// Tytul, opis i zdjecie z tagow OpenGraph publicznej strony oferty. Zwraca {} gdy Airbnb nic nie odda (blokada, zmiana strony).
function fetchAirbnbMeta(roomId) {
  return new Promise((resolve) => {
    const https = require('https');
    const req = https.request(
      {
        hostname: 'www.airbnb.pl', // staly host - zadnych adresow od uzytkownika
        path: `/rooms/${roomId}`,
        method: 'GET',
        timeout: 12000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'pl-PL,pl;q=0.9,en;q=0.5',
        },
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          return resolve({});
        }
        let data = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          data += chunk;
          if (data.length > 2 * 1024 * 1024) {
            response.destroy();
            resolve({});
          }
        });
        response.on('end', () => {
          const og = (prop) => {
            const m = new RegExp(`<meta[^>]*property=["']og:${prop}["'][^>]*content=["']([^"']*)["']`, 'i').exec(data);
            return m ? decodeHtml(m[1]) : '';
          };
          const image = og('image');
          resolve({
            name: og('description').slice(0, 200), // og:description to nazwa oferty
            subtitle: og('title').slice(0, 200), // "Domek - Miasto - ocena - sypialnie"
            imageUrl: /^https:\/\/[a-z0-9.-]+\//i.test(image) ? image.slice(0, 600) : '',
          });
        });
        response.on('error', () => resolve({}));
      }
    );
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve({}));
    req.end();
  });
}

const safeImageUrl = (v) => (typeof v === 'string' && /^https:\/\/[^\s"'<>]{4,600}$/i.test(v.trim()) ? v.trim() : '');
const shortText = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

app.get('/api/airbnb', async (req, res) => {
  try {
    const data = await readAirbnbData();
    const votesData = await readVotesData();
    
    // Get number of voters for price calculation
    const votersData = await readVotersData();
    const votersCount = (votersData.names || []).length;
    
    const objects = (data.objects || []).map(obj => {
      const votes = (votesData.votes || []).filter(v => v.objectId === obj.id);
      const pricePerPerson = obj.price && votersCount > 0 
        ? parseFloat((obj.price / votersCount).toFixed(2))
        : obj.pricePerPerson;
      
      // autor obiektu dodanego przez uzytkownika: aktualna nazwa i awatar z konta (bez loginu)
      const owner = obj.addedBy && wikiAuthRef ? wikiAuthRef.lookup(obj.addedBy.id) : null;
      return {
        ...obj,
        addedBy: obj.addedBy ? { id: obj.addedBy.id, name: owner ? owner.name : 'Użytkownik', avatar: owner ? owner.avatar : null } : undefined,
        votesCount: votes.length,
        pricePerPerson: pricePerPerson
      };
    });
    
    res.json({ objects });
  } catch (error) {
    console.error('Error reading Airbnb objects:', error);
    res.status(500).json({ error: error.message });
  }
});

// Obiekty Airbnb: administrator albo uzytkownik z uprawnieniem "wakacje" (nadawanym w panelu admina)
const MAX_AIRBNB_PER_USER = 20;
const MAX_AIRBNB_TOTAL = 150;
function airbnbActor(req, res, next) {
  if (isAdminRequest(req)) {
    req.airbnbActor = { admin: true };
    return next();
  }
  const user = wikiUserOf(req);
  if (user && Array.isArray(user.permissions) && user.permissions.includes('wakacje')) {
    req.airbnbActor = { admin: false, user };
    return next();
  }
  res.status(401).json({ error: 'Brak uprawnień do dodawania obiektów. Zaloguj się kontem z uprawnieniem do Wakacji.' });
}
const airbnbOwns = (actor, obj) => actor.admin || (obj.addedBy && obj.addedBy.id === actor.user.id);
// zdjecie podane recznie przez uzytkownika: tylko z CDN Airbnb
const airbnbCdnImage = (v) => (/^https:\/\/[a-z0-9-]+\.muscache\.com\//i.test(safeImageUrl(v)) ? safeImageUrl(v) : '');

// Add Airbnb object
app.post('/api/airbnb', airbnbActor, async (req, res) => {
  try {
    const { embedCode: embedRaw, link, pros, cons, price, pricePerPerson, country } = req.body;
    const actor = req.airbnbActor;
    // surowy kod embed (HTML) tylko od administratora - uzytkownicy dodaja obiekty samym linkiem
    if (!actor.admin && embedRaw) return res.status(403).json({ error: 'Dodaj obiekt samym linkiem do oferty Airbnb.' });
    const embedCode = typeof embedRaw === 'string' ? embedRaw : '';

    // Oferta z samego linku: pobieramy nazwe i zdjecie z publicznej strony (nic nie jest wstawiane jako HTML)
    let listing = null;
    if (link) {
      listing = parseAirbnbListingUrl(link);
      if (!listing) return res.status(400).json({ error: 'Podaj link do oferty Airbnb (np. https://www.airbnb.pl/rooms/123456)' });
    } else if (!embedCode) {
      return res.status(400).json({ error: 'Podaj link do oferty Airbnb (albo kod embed)' });
    }

    // Extract URL from embedCode if it's HTML with iframe
    let url = '';
    let name = '';
    let imageUrl = '';
    let subtitle = '';
    if (listing) {
      url = listing.url;
      const meta = await fetchAirbnbMeta(listing.roomId);
      name = meta.name || '';
      subtitle = meta.subtitle || '';
      imageUrl = meta.imageUrl || '';
    }
    // reczne nadpisanie (np. gdy Airbnb nie oddalo danych)
    name = shortText(req.body.name, 200) || name;
    imageUrl = (actor.admin ? safeImageUrl(req.body.imageUrl) : airbnbCdnImage(req.body.imageUrl)) || imageUrl;
    
    // Try to extract URL from iframe src
    const iframeMatch = listing ? null : embedCode.match(/<iframe[^>]*src=["']([^"']+)["']/i);
    if (listing) {
      /* adres juz ustalony z linku */
    } else if (iframeMatch) {
      url = iframeMatch[1];
    } else {
      // Try to extract URL from href (Airbnb embed uses href in links)
      const hrefMatches = embedCode.match(/href=["']([^"']*airbnb[^"']*)["']/gi);
      if (hrefMatches && hrefMatches.length > 0) {
        // Get the first href that contains airbnb
        url = hrefMatches[0].replace(/href=["']/i, '').replace(/["']$/, '').replace(/&amp;/g, '&');
      } else {
        // Try to extract from data-id and build URL
        const dataIdMatch = embedCode.match(/data-id=["'](\d+)["']/i);
        if (dataIdMatch) {
          const roomId = dataIdMatch[1];
          url = `https://www.airbnb.pl/rooms/${roomId}`;
        } else {
          // Try to extract from data-url
          const dataUrlMatch = embedCode.match(/data-url=["']([^"']+)["']/i);
          if (dataUrlMatch) {
            url = dataUrlMatch[1];
          } else {
            // Try to find any Airbnb URL in the embed code
            const urlMatch = embedCode.match(/(https?:\/\/[^\s"']*airbnb[^\s"']*)/i);
            if (urlMatch) {
              url = urlMatch[1].replace(/&amp;/g, '&');
            }
          }
        }
      }
    }

    // Remove duplicate script tag from embedCode (script is already in index.html)
    let cleanEmbedCode = embedCode.trim();
    // Remove the script tag that loads airbnb_jssdk from embed
    cleanEmbedCode = cleanEmbedCode.replace(/<script[^>]*airbnb_jssdk[^>]*><\/script>/gi, '');

    const data = await readAirbnbData();
    const objects = data.objects || [];
    if (objects.length >= MAX_AIRBNB_TOTAL) return res.status(409).json({ error: 'Osiągnięto limit obiektów na stronie.' });
    if (!actor.admin && objects.filter((o) => o.addedBy && o.addedBy.id === actor.user.id).length >= MAX_AIRBNB_PER_USER) {
      return res.status(409).json({ error: `Możesz dodać maksymalnie ${MAX_AIRBNB_PER_USER} obiektów.` });
    }
    
    const newObject = {
      id: uuidv4(),
      ...(actor.admin ? {} : { addedBy: { id: actor.user.id } }),
      name: name || '',
      subtitle: subtitle || '',
      url: url || '',
      embedCode: cleanEmbedCode,
      imageUrl: imageUrl || '',
      pros: pros ? (Array.isArray(pros) ? pros : [pros]).filter(p => p.trim()) : [],
      cons: cons ? (Array.isArray(cons) ? cons : [cons]).filter(c => c.trim()) : [],
      price: price ? parseFloat(price) : null,
      pricePerPerson: pricePerPerson ? parseFloat(pricePerPerson) : null,
      country: country ? country.trim() : '',
      createdAt: new Date().toISOString()
    };
    
    objects.push(newObject);
    await writeAirbnbData({ objects });
    
    res.status(201).json(newObject);
  } catch (error) {
    console.error('Error adding Airbnb object:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update Airbnb object
app.put('/api/airbnb/:id', airbnbActor, async (req, res) => {
  try {
    const { embedCode, link, pros, cons, price, pricePerPerson, country } = req.body;
    
    const data = await readAirbnbData();
    const objects = data.objects || [];
    const objectIndex = objects.findIndex(obj => obj.id === req.params.id);
    
    if (objectIndex === -1) {
      return res.status(404).json({ error: 'Obiekt nie znaleziony' });
    }
    const actor = req.airbnbActor;
    if (!airbnbOwns(actor, objects[objectIndex])) return res.status(403).json({ error: 'Możesz edytować tylko własne obiekty.' });
    if (!actor.admin && (embedCode || req.body.removeEmbed)) return res.status(403).json({ error: 'Kod embed może zmieniać tylko administrator.' });

    // Nowy link (albo `refresh: true`) = ponowne pobranie nazwy i zdjecia z Airbnb
    let linkPatch = {};
    const refreshUrl = req.body.refresh === true ? objects[objectIndex].url : '';
    if (link || refreshUrl) {
      const listing = parseAirbnbListingUrl(link || refreshUrl);
      if (!listing) return res.status(400).json({ error: 'Podaj link do oferty Airbnb (np. https://www.airbnb.pl/rooms/123456)' });
      const meta = await fetchAirbnbMeta(listing.roomId);
      linkPatch = { url: listing.url };
      // puste dane z Airbnb nie kasuja tego, co juz mamy
      if (meta.name) linkPatch.name = meta.name;
      if (meta.subtitle) linkPatch.subtitle = meta.subtitle;
      if (meta.imageUrl) linkPatch.imageUrl = meta.imageUrl;
    }
    if (req.body.name !== undefined) linkPatch.name = shortText(req.body.name, 200);
    if (req.body.imageUrl === '') linkPatch.imageUrl = '';
    else if ((actor.admin ? safeImageUrl : airbnbCdnImage)(req.body.imageUrl)) linkPatch.imageUrl = (actor.admin ? safeImageUrl : airbnbCdnImage)(req.body.imageUrl);

    // Extract URL from embedCode if provided
    let url = objects[objectIndex].url || '';
    if (embedCode) {
      const iframeMatch = embedCode.match(/<iframe[^>]*src=["']([^"']+)["']/i);
      if (iframeMatch) {
        url = iframeMatch[1];
      } else {
        const hrefMatches = embedCode.match(/href=["']([^"']*airbnb[^"']*)["']/gi);
        if (hrefMatches && hrefMatches.length > 0) {
          url = hrefMatches[0].replace(/href=["']/i, '').replace(/["']$/, '').replace(/&amp;/g, '&');
        } else {
          const dataIdMatch = embedCode.match(/data-id=["'](\d+)["']/i);
          if (dataIdMatch) {
            url = `https://www.airbnb.pl/rooms/${dataIdMatch[1]}`;
          }
        }
      }
    }

    // Remove duplicate script tag from embedCode if provided
    let cleanEmbedCode = embedCode ? embedCode.trim() : objects[objectIndex].embedCode;
    if (embedCode) {
      cleanEmbedCode = cleanEmbedCode.replace(/<script[^>]*airbnb_jssdk[^>]*><\/script>/gi, '');
    }

    objects[objectIndex] = {
      ...objects[objectIndex],
      ...linkPatch,
      embedCode: req.body.removeEmbed === true && !embedCode ? '' : embedCode ? cleanEmbedCode : objects[objectIndex].embedCode,
      url: linkPatch.url || url || objects[objectIndex].url,
      pros: pros !== undefined ? (Array.isArray(pros) ? pros : [pros]).filter(p => p.trim()) : objects[objectIndex].pros,
      cons: cons !== undefined ? (Array.isArray(cons) ? cons : [cons]).filter(c => c.trim()) : objects[objectIndex].cons,
      price: price !== undefined ? (price ? parseFloat(price) : null) : objects[objectIndex].price,
      pricePerPerson: pricePerPerson !== undefined ? (pricePerPerson ? parseFloat(pricePerPerson) : null) : objects[objectIndex].pricePerPerson,
      country: country !== undefined ? country.trim() : objects[objectIndex].country,
    };
    
    await writeAirbnbData({ objects });
    res.json(objects[objectIndex]);
  } catch (error) {
    console.error('Error updating Airbnb object:', error);
    res.status(500).json({ error: error.message });
  }
});

// Delete Airbnb object
app.delete('/api/airbnb/:id', airbnbActor, async (req, res) => {
  try {
    const data = await readAirbnbData();
    const target = (data.objects || []).find(obj => obj.id === req.params.id);
    if (target && !airbnbOwns(req.airbnbActor, target)) return res.status(403).json({ error: 'Możesz usuwać tylko własne obiekty.' });
    const objects = (data.objects || []).filter(obj => obj.id !== req.params.id);
    await writeAirbnbData({ objects });
    
    // Also remove votes for this object
    const votesData = await readVotesData();
    const votes = (votesData.votes || []).filter(v => v.objectId !== req.params.id);
    await writeVotesData({ votes });
    
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting Airbnb object:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get all voters (names)
app.get('/api/voters', async (req, res) => {
  try {
    const data = await readVotersData();
    res.json(data.names || []);
  } catch (error) {
    console.error('Error reading voters:', error);
    res.status(500).json({ error: error.message });
  }
});

// Add voter (name)
app.post('/api/voters', adminOnly, async (req, res) => {
  try {
    const { name } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Imię jest wymagane' });
    }

    const data = await readVotersData();
    const names = data.names || [];
    
    // Check if name already exists
    if (names.includes(name.trim())) {
      return res.status(400).json({ error: 'To imię już istnieje' });
    }

    names.push(name.trim());
    await writeVotersData({ names });
    res.json(names);
  } catch (error) {
    console.error('Error adding voter:', error);
    res.status(500).json({ error: error.message });
  }
});

// Delete voter (name)
app.delete('/api/voters/:name', adminOnly, async (req, res) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const data = await readVotersData();
    const names = (data.names || []).filter(n => n !== name);
    await writeVotersData({ names });
    
    // Also remove votes for this name
    const votesData = await readVotesData();
    const votes = (votesData.votes || []).filter(v => v.voterName !== name);
    await writeVotesData({ votes });
    
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting voter:', error);
    res.status(500).json({ error: error.message });
  }
});

// Vote for Airbnb object
app.post('/api/airbnb/:id/vote', async (req, res) => {
  try {
    const { id: objectId } = req.params;
    const { voterName } = req.body;
    
    if (!voterName || !voterName.trim()) {
      return res.status(400).json({ error: 'Imię jest wymagane' });
    }

    // Check if voter name exists
    const votersData = await readVotersData();
    if (!votersData.names || !votersData.names.includes(voterName.trim())) {
      return res.status(400).json({ error: 'Nieprawidłowe imię' });
    }
    
    const data = await readAirbnbData();
    const object = (data.objects || []).find(obj => obj.id === objectId);
    
    if (!object) {
      return res.status(404).json({ error: 'Obiekt nie został znaleziony' });
    }
    
    const votesData = await readVotesData();
    const votes = votesData.votes || [];
    
    // Check if this voter already voted for this object
    const existingVote = votes.find(v => v.objectId === objectId && v.voterName === voterName.trim());
    
    if (existingVote) {
      return res.status(400).json({ error: 'Już głosowałeś na ten obiekt' });
    }
    
    // Add vote
    const newVote = {
      id: uuidv4(),
      objectId: objectId,
      voterName: voterName.trim(),
      createdAt: new Date().toISOString()
    };
    
    votes.push(newVote);
    await writeVotesData({ votes });
    
    res.json({ success: true, vote: newVote });
  } catch (error) {
    console.error('Error voting:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get votes for user (to check what they voted for)
app.get('/api/airbnb/votes/me', async (req, res) => {
  try {
    const { voterName } = req.query;
    if (!voterName) {
      return res.json({ votes: [] });
    }
    
    const votesData = await readVotesData();
    const votes = (votesData.votes || []).filter(v => v.voterName === voterName);
    res.json({ votes: votes.map(v => v.objectId) });
  } catch (error) {
    console.error('Error getting votes:', error);
    res.status(500).json({ error: error.message });
  }
});

// Remove vote (unvote)
app.delete('/api/airbnb/:id/vote', async (req, res) => {
  try {
    const { id: objectId } = req.params;
    const { voterName } = req.query;
    
    if (!voterName) {
      return res.status(400).json({ error: 'Imię jest wymagane' });
    }
    
    const votesData = await readVotesData();
    const votes = (votesData.votes || []).filter(
      v => !(v.objectId === objectId && v.voterName === voterName)
    );
    await writeVotesData({ votes });
    
    res.json({ success: true });
  } catch (error) {
    console.error('Error removing vote:', error);
    res.status(500).json({ error: error.message });
  }
});



// Fetch metadata from Airbnb URL
app.post('/api/airbnb/fetch-metadata', adminOnly, async (req, res) => {
  try {
    const { url } = req.body;
    
    if (!url || !url.trim()) {
      return res.status(400).json({ error: 'URL jest wymagany' });
    }

    // Check if URL is Airbnb URL
    // tylko https i host airbnb.* (bez tego dalo sie wymusic zapytanie do adresow wewnetrznych: SSRF)
    if (typeof url !== 'string' || !/^https:\/\/([a-z0-9-]+\.)*airbnb\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})(\/|$)/i.test(url.trim())) {
      return res.status(400).json({ error: 'URL musi być z Airbnb' });
    }

    // Fetch the page with proper headers
    const https = require('https');
    const http = require('http');
    const { URL } = require('url');
    
    const urlObj = new URL(url);
    const client = urlObj.protocol === 'https:' ? https : http;
    
    const options = {
      hostname: urlObj.hostname,
      path: urlObj.pathname + (urlObj.search || ''),
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
      }
    };
    
    const html = await new Promise((resolve, reject) => {
      const req = client.request(options, (response) => {
        let data = '';
        response.on('data', (chunk) => {
          data += chunk;
          // Limit response size to 2MB
          if (data.length > 2 * 1024 * 1024) {
            response.destroy();
            reject(new Error('Response too large'));
          }
        });
        response.on('end', () => resolve(data));
        response.on('error', reject);
      });
      req.on('error', reject);
      req.end();
    });

    // Parse HTML to extract metadata
    // Try Open Graph tags first (most reliable)
    const ogTitleMatch = html.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i);
    const ogImageMatch = html.match(/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i);
    
    // Fallback to title tag
    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    
    let title = '';
    if (ogTitleMatch) {
      title = ogTitleMatch[1];
    } else if (titleMatch) {
      title = titleMatch[1];
    }
    
    // Clean title (remove - Airbnb suffix and decode HTML entities)
    title = title.replace(/\s*-\s*Airbnb.*$/i, '').trim();
    title = title.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "\'");
    
    const imageUrl = ogImageMatch ? ogImageMatch[1] : '';
    
    res.json({
      name: title || '',
      imageUrl: imageUrl || '',
    });
  } catch (error) {
    console.error('Error fetching metadata:', error);
    res.status(500).json({ error: 'Nie udało się pobrać danych z URL: ' + error.message });
  }
});



// Error handling middleware
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// 404 handler for API routes
app.use('/api/*', (req, res) => {
  res.status(404).json({ error: 'API endpoint not found' });
});

// Serve React app for all other routes (SPA routing)
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '../frontend/build/index.html'));
});

const httpServer = app.listen(PORT, process.env.BIND_HOST || '127.0.0.1', () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
  console.log(`SMTP configured: ${process.env.SMTP_HOST ? 'Yes' : 'No'}`);
});

// Zamykanie procesu (pm2 stop/restart, Ctrl+C): najpierw modul stron wiki (jesli ma close), potem jeden raz
// wspolna zaszyfrowana baza wiki (wikiAuth.shutdown). better-sqlite3 jest synchroniczne - gdy obsluga sygnalu
// dziala, zadna transakcja nie jest w toku.
let shuttingDown = false;
function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal}: zamykanie serwera`);
  try {
    httpServer.close();
  } catch (e) {
    /* ignorujemy */
  }
  try {
    if (wikiRoutesApi && typeof wikiRoutesApi.close === 'function') wikiRoutesApi.close();
  } catch (e) {
    console.error('Wiki: błąd zamykania modułu stron:', e.message);
  }
  try {
    wikiAuth.shutdown();
  } catch (e) {
    console.error('Wiki: błąd zamykania bazy:', e.message);
  }
  process.exit(0);
}
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

