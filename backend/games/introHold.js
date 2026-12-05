'use strict';
// "Czolowka": krotkie wstrzymanie gry na czas animacji + muzyki na TV (start, nowy etap/runda, final),
// zeby nikt nie widzial pytania i nie mial odliczania, zanim TV skonczy plansze.
// Czasy = dlugosc dzwieku (frontend/public/sounds) + ok. 0,4 s zapasu; ta sama tabela jest w frontend/src/quiz/introTimings.js.
const HOLD_MS = {
  start: 14200, // 1 z 10: czolowka.mp3 13,75 s
  stage2: 4900,
  final: 4900,
  famStart: 20000, // Familiada: intro.mp3 19,6 s
  famRound: 5800, // przerywnik_przed_i_po_rundzie 5,42 s
  famFinal: 8100, // przerywnik_przed_finalem 7,72 s
};

// Wstrzymuje gre bez wpisu "Prowadzacy wstrzymal" w dzienniku; pomijamy, gdy gra juz jest wstrzymana.
function beginHold(game, now, kind) {
  const ms = HOLD_MS[kind];
  if (!ms || game.status !== 'running' || game.paused) return;
  game.paused = true;
  game.pausedAt = now;
  game.hold = { kind, until: now + ms };
}

// Wywolywane na poczatku tick(): po uplywie czasu wznawia gre. Zwraca true, gdy cos zmieniono.
function releaseDue(game, now, resumeFn) {
  if (!game.hold || !game.paused || now < game.hold.until) return false;
  resumeFn(game, game.hold.until); // przesuniecie terminow liczone do konca czolowki, nie do chwili ticka
  return true;
}

const publicHold = (game) => (game.hold && game.paused ? { kind: game.hold.kind, until: game.hold.until } : null);

module.exports = { HOLD_MS, beginHold, releaseDue, publicHold };
