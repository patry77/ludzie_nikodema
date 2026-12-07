'use strict';
// Zaszyfrowana baza SQLite (SQLCipher, AES-256) dla wiki: jeden plik data/wiki.db.
// Klucz bazy = HMAC-SHA256(klucz danych wiki, 'wiki-db-v1'); klucz danych z env WIKI_DATA_KEY albo pliku data/.wiki-key
// (cryptoUtil.loadOrCreateKey). Bez klucza plik jest nieczytelny (brak naglowka "SQLite format 3").
// Wspolne polaczenie na katalog danych (singleton). Moduly tworza swoje tabele przez ensureSchema().

const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3-multiple-ciphers');
const cu = require('./cryptoUtil');

const open = new Map(); // dataDir -> db

function dbKeyHex(dataDir) {
  const key = cu.loadOrCreateKey(dataDir);
  return crypto.createHmac('sha256', key).update('wiki-db-v1').digest('hex');
}

// Zwraca polaczenie better-sqlite3 (synchroniczne API). Blad klucza/uszkodzony plik -> wyjatek (nic nie jest nadpisywane).
function openWikiDb(dataDir) {
  const dir = path.resolve(dataDir);
  if (open.has(dir)) return open.get(dir);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'wiki.db');
  const db = new Database(file);
  try {
    db.pragma("cipher='sqlcipher'");
    db.pragma(`key="x'${dbKeyHex(dir)}'"`);
    // test klucza: odczyt schematu zawodzi ("file is not a database"), gdy klucz jest zly
    db.prepare('SELECT count(*) FROM sqlite_master').get();
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    db.exec('CREATE TABLE IF NOT EXISTS schema_meta (module TEXT PRIMARY KEY, version INTEGER NOT NULL)');
  } catch (e) {
    try {
      db.close();
    } catch (e2) {
      /* ignorujemy */
    }
    throw new Error(`Nie można otworzyć zaszyfrowanej bazy wiki (${e.message}). Sprawdź klucz (WIKI_DATA_KEY / .wiki-key).`);
  }
  open.set(dir, db);
  return db;
}

// Migracje schematu modulu: steps[i] = SQL (string) albo funkcja(db) wykonywana raz, w transakcji, w kolejnosci.
function ensureSchema(db, moduleName, steps) {
  const row = db.prepare('SELECT version FROM schema_meta WHERE module = ?').get(moduleName);
  let v = row ? row.version : 0;
  for (; v < steps.length; v++) {
    db.transaction(() => {
      const s = steps[v];
      if (typeof s === 'function') s(db);
      else db.exec(s);
      db.prepare('INSERT INTO schema_meta(module, version) VALUES(?, ?) ON CONFLICT(module) DO UPDATE SET version = excluded.version').run(moduleName, v + 1);
    })();
  }
}

function closeWikiDb(dataDir) {
  const dir = path.resolve(dataDir);
  const db = open.get(dir);
  if (db) {
    open.delete(dir);
    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
    } catch (e) {
      /* ignorujemy */
    }
    db.close();
  }
}

module.exports = { openWikiDb, ensureSchema, closeWikiDb };
