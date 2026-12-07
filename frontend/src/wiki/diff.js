// Diff wierszowy oparty na LCS (najdluzszy wspolny podciag), bez zewnetrznych bibliotek.
// Wspolny poczatek i koniec sa obcinane przed liczeniem tablicy, a tablica jest typowana (Uint32Array).

const MAX_CELLS = 6000000; // ~24 MB; powyzej tego robimy uproszczony diff (blok usuniety + blok dodany)

/**
 * diffLines(a, b) -> [{ type: 'same'|'del'|'add', text, oldNo?, newNo? }]
 */
export function diffLines(oldText, newText) {
  const a = String(oldText || '').split('\n');
  const b = String(newText || '').split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }

  const ops = [];
  for (let i = 0; i < start; i += 1) ops.push({ type: 'same', text: a[i] });

  const n = endA - start;
  const m = endB - start;
  if (n * m > MAX_CELLS) {
    for (let i = start; i < endA; i += 1) ops.push({ type: 'del', text: a[i] });
    for (let j = start; j < endB; j += 1) ops.push({ type: 'add', text: b[j] });
  } else {
    // L[i][j] = dlugosc LCS sufiksow a[start+i..] i b[start+j..]
    const w = m + 1;
    const L = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i -= 1) {
      const ai = a[start + i];
      for (let j = m - 1; j >= 0; j -= 1) {
        L[i * w + j] = ai === b[start + j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) {
        ops.push({ type: 'same', text: a[start + i] });
        i += 1;
        j += 1;
      } else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) {
        ops.push({ type: 'del', text: a[start + i] });
        i += 1;
      } else {
        ops.push({ type: 'add', text: b[start + j] });
        j += 1;
      }
    }
    for (; i < n; i += 1) ops.push({ type: 'del', text: a[start + i] });
    for (; j < m; j += 1) ops.push({ type: 'add', text: b[start + j] });
  }

  for (let k = endA; k < a.length; k += 1) ops.push({ type: 'same', text: a[k] });

  // Numery wierszy
  let o = 1;
  let nn = 1;
  ops.forEach((op) => {
    if (op.type !== 'add') op.oldNo = o++;
    if (op.type !== 'del') op.newNo = nn++;
  });
  return ops;
}

export const diffStats = (ops) => ({
  added: ops.filter((o) => o.type === 'add').length,
  removed: ops.filter((o) => o.type === 'del').length,
});

/**
 * Zwija niezmienione fragmenty: zostawia `context` wierszy wokol zmian.
 * -> [{ type: 'skip', count } | op]
 */
export function collapseContext(ops, context = 3) {
  const keep = new Array(ops.length).fill(false);
  ops.forEach((op, idx) => {
    if (op.type === 'same') return;
    for (let k = Math.max(0, idx - context); k <= Math.min(ops.length - 1, idx + context); k += 1) keep[k] = true;
  });
  const out = [];
  let skipped = 0;
  ops.forEach((op, idx) => {
    if (keep[idx]) {
      if (skipped) out.push({ type: 'skip', count: skipped });
      skipped = 0;
      out.push(op);
    } else skipped += 1;
  });
  if (skipped) out.push({ type: 'skip', count: skipped });
  return out;
}
