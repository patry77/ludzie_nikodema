// Import polskich pytan Familiady: node import_familiada.js <plik.json> <familiada-questions.json>
// Idempotentny (po id). Przed zapisem robi kopie .bak.
const fs = require('fs');
const [src, dst] = process.argv.slice(2);
if (!src || !dst) { console.error('uzycie: node import_familiada.js <plik.json> <familiada-questions.json>'); process.exit(1); }
const incoming = JSON.parse(fs.readFileSync(src, 'utf8'));
const store = fs.existsSync(dst) ? JSON.parse(fs.readFileSync(dst, 'utf8')) : { questions: [] };
if (!Array.isArray(store.questions)) store.questions = [];
const have = new Set(store.questions.map((q) => q.id));
const add = incoming.filter((q) => !have.has(q.id));
if (fs.existsSync(dst)) fs.copyFileSync(dst, `${dst}.bak-${Date.now()}`);
store.questions.push(...add);
fs.writeFileSync(dst, JSON.stringify(store, null, 2));
console.log(`dodano ${add.length}, pominieto ${incoming.length - add.length}, razem ${store.questions.length}`);
