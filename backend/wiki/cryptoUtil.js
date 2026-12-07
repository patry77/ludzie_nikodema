'use strict';
// Kryptografia wiki: hasla (scrypt), tokeny sesji (sha256), szyfrowanie pol w spoczynku (AES-256-GCM),
// atomowe zapisy plikow i prosty mutex procesu. Tylko wbudowany modul crypto.

const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

// ---------- Hasla ----------
// Format zapisu: scrypt$N$r$p$saltB64$hashB64 (parametry w rekordzie -> mozna podniesc koszt i przehashowac przy logowaniu)
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, saltLen: 16, keyLen: 64 };
const maxmemFor = (N, r) => 128 * N * r * 2 + 1024 * 1024;

function scryptAsync(password, salt, keyLen, { N, r, p }) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keyLen, { N, r, p, maxmem: maxmemFor(N, r) }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(SCRYPT.saltLen);
  const key = await scryptAsync(String(password).normalize('NFC'), salt, SCRYPT.keyLen, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

function parseHash(stored) {
  const parts = typeof stored === 'string' ? stored.split('$') : [];
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  // bezpiecznik na wypadek uszkodzonego/podmienionego pliku (brak DoS przez ogromne N)
  if (!Number.isInteger(N) || N < 2 ** 10 || N > 2 ** 20 || (N & (N - 1)) !== 0) return null;
  if (!Number.isInteger(r) || r < 1 || r > 32 || !Number.isInteger(p) || p < 1 || p > 16) return null;
  const salt = Buffer.from(parts[4], 'base64');
  const hash = Buffer.from(parts[5], 'base64');
  if (salt.length < 8 || hash.length < 32) return null;
  return { N, r, p, salt, hash };
}

// true/false; zawsze liczy scrypt (takze przy zlym formacie), zeby czas odpowiedzi byl podobny
async function verifyPassword(password, stored) {
  const parsed = parseHash(stored);
  const params = parsed || SCRYPT;
  const salt = parsed ? parsed.salt : crypto.randomBytes(SCRYPT.saltLen);
  const keyLen = parsed ? parsed.hash.length : SCRYPT.keyLen;
  const key = await scryptAsync(String(password).normalize('NFC'), salt, keyLen, params);
  if (!parsed) return false;
  return crypto.timingSafeEqual(key, parsed.hash);
}

// czy hash ma inne parametry niz biezace (trzeba przehashowac po udanym logowaniu)
function needsRehash(stored) {
  const parsed = parseHash(stored);
  return !parsed || parsed.N !== SCRYPT.N || parsed.r !== SCRYPT.r || parsed.p !== SCRYPT.p || parsed.hash.length !== SCRYPT.keyLen;
}

// ---------- Tokeny ----------
const newToken = () => crypto.randomBytes(32).toString('base64url'); // 43 znaki
const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

// ---------- Szyfrowanie pol (AES-256-GCM) ----------
// Format: v1:ivB64:tagB64:ctB64
function parseKey(raw) {
  const s = String(raw || '').trim();
  if (/^[0-9a-fA-F]{64}$/.test(s)) return Buffer.from(s, 'hex');
  const b = Buffer.from(s, 'base64');
  return b.length === 32 ? b : null;
}

// Klucz z env WIKI_DATA_KEY (hex/base64), inaczej z pliku dataDir/.wiki-key (tworzony raz, 0600)
function loadOrCreateKey(dataDir) {
  if (process.env.WIKI_DATA_KEY) {
    const k = parseKey(process.env.WIKI_DATA_KEY);
    if (!k) throw new Error('WIKI_DATA_KEY musi mieć 32 bajty (64 znaki hex albo base64)');
    return k;
  }
  const file = path.join(dataDir, '.wiki-key');
  try {
    const k = parseKey(fs.readFileSync(file, 'utf8'));
    if (!k) throw new Error(`Uszkodzony plik klucza ${file}`);
    return k;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const key = crypto.randomBytes(32);
  try {
    // 'wx' = nie nadpisuj, gdyby plik powstal rownolegle
    fs.writeFileSync(file, key.toString('hex') + '\n', { mode: 0o600, flag: 'wx' });
    return key;
  } catch (e) {
    if (e.code === 'EEXIST') return loadOrCreateKey(dataDir);
    throw e;
  }
}

function encrypt(plaintext, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

// null przy zlym kluczu / uszkodzonych danych (GCM wykrywa podmiane)
function decrypt(blob, key) {
  try {
    const parts = String(blob).split(':');
    if (parts.length !== 4 || parts[0] !== 'v1') return null;
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    if (iv.length !== 12 || tag.length !== 16) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64')), decipher.final()]).toString('utf8');
  } catch (e) {
    return null;
  }
}

// ---------- Pliki ----------
// Zapis atomowy: plik tymczasowy w tym samym katalogu + rename (na Windows ponawiany przy EPERM/EBUSY)
async function writeFileAtomic(file, content, mode = 0o600) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const fh = await fsp.open(tmp, 'w', mode);
  try {
    await fh.writeFile(content);
    await fh.sync();
  } finally {
    await fh.close();
  }
  for (let i = 0; ; i++) {
    try {
      await fsp.rename(tmp, file);
      return;
    } catch (e) {
      if (i >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) {
        await fsp.unlink(tmp).catch(() => {});
        throw e;
      }
      await new Promise((r) => setTimeout(r, 20 * (i + 1)));
    }
  }
}

// Mutex procesu: zadania wykonywane po kolei
function createMutex() {
  let tail = Promise.resolve();
  return function withLock(fn) {
    const run = tail.then(() => fn());
    tail = run.catch(() => {});
    return run;
  };
}

module.exports = {
  SCRYPT,
  hashPassword,
  verifyPassword,
  needsRehash,
  newToken,
  hashToken,
  parseKey,
  loadOrCreateKey,
  encrypt,
  decrypt,
  writeFileAtomic,
  createMutex,
};
