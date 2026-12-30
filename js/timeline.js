// Порядок тактов с развёрнутыми повторами. Плеер считает тики так, как песня звучит, а masterBar.start —
// как она записана: после первого повтора это разные места. Всё, что связано с временем, берёт такты отсюда.
const cache = new WeakMap();

const plain = (score) => score.masterBars.map((m) => ({ bar: m.index, start: m.start, end: m.start + m.calculateDuration() }));

// → [{ bar, start, end }] в порядке игры; bar — номер записанного такта
export function playOrder(score) {
  if (cache.has(score)) return cache.get(score);
  let out = null;
  const jumps = score.masterBars.some((m) => m.repeatCount > 0 || m.alternateEndings || (m.directions && m.directions.size));
  if (jumps && window.alphaTab) {
    try { // порядок считает сам alphaTab: вольты, D.S., Coda
      const M = window.alphaTab.midi;
      const gen = new M.MidiFileGenerator(score, new window.alphaTab.Settings(), new M.AlphaSynthMidiFileHandler(new M.MidiFile()));
      gen.generate();
      out = gen.tickLookup.masterBars.map((b) => ({ bar: b.masterBar.index, start: b.start, end: b.end }));
    } catch (e) { console.warn('timeline', e); }
  }
  if (!out || !out.length) out = plain(score);
  cache.set(score, out);
  return out;
}

// номер в порядке игры, который звучит на этом тике
export function orderAt(score, tick) {
  const o = playOrder(score);
  let lo = 0, hi = o.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (tick < o[m].end) hi = m; else lo = m + 1; }
  return lo;
}

// кусок от такта a до такта b: ближайшее к тику исполнение a, после которого звучит b
export function rangeOf(score, a, b, tick = 0) {
  const o = playOrder(score);
  let best = null;
  o.forEach((x, i) => {
    if (x.bar !== a) return;
    const e = o.slice(i).find((y) => y.bar === b);
    if (e && (!best || Math.abs(x.start - tick) < Math.abs(best.startTick - tick))) best = { startTick: x.start, endTick: e.end };
  });
  if (best) return best;
  const s = o.find((x) => x.bar === a) || o[0];
  return { startTick: s.start, endTick: s.end };
}

// все доли первого голоса в порядке игры: fn(доля, тик, сдвиг от записанного места)
export function eachBeat(track, fn) {
  const staff = track.staves[0];
  for (const x of playOrder(track.score)) {
    const bar = staff.bars[x.bar], voice = bar && bar.voices[0];
    if (!voice) continue;
    const shift = x.start - track.score.masterBars[x.bar].start;
    for (const beat of voice.beats) fn(beat, beat.absolutePlaybackStart + shift, shift, x.bar);
  }
}
