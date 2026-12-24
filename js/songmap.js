// Разбор песни: части (по пометкам в табе или на слух алгоритма), сложность каждого такта
// и какая дорожка что играет — ритм, соло, бас.
const NAMES = [
  [/intro|вступ/i, 'Вступление'], [/pre.?chorus|предприпев/i, 'Предприпев'], [/chorus|refrain|припев/i, 'Припев'], [/verse|куплет/i, 'Куплет'],
  [/solo|соло/i, 'Соло'], [/bridge|бридж/i, 'Бридж'], [/interlude|break|проигрыш/i, 'Проигрыш'], [/outro|ending|coda|конец|концовка/i, 'Концовка'], [/riff|рифф/i, 'Рифф'],
];
const tunOf = (t) => (t.staves[0] && t.staves[0].stringTuning.tunings) || [];
const barNotes = (t, i) => {
  const out = [];
  for (const s of t.staves.slice(0, 1)) for (const v of (s.bars[i] ? s.bars[i].voices : [])) for (const b of v.beats) if (!b.isRest) {
    const ns = b.notes.filter((n) => !n.isTieDestination);
    if (ns.length) out.push({ beat: b, notes: ns });
  }
  return out;
};
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

function barInfo(t, i, sec) {
  const ev = barNotes(t, i);
  if (!ev.length) return { kind: 'rest', hard: 0, key: '' };
  const low = Math.min(...tunOf(t), 64);
  const live = ev.filter((e) => e.notes.some((n) => !n.isDead));
  const single = live.filter((e) => e.notes.length === 1).length;
  const tops = live.map((e) => Math.max(...e.notes.map((n) => n.realValue)));
  const pm = live.filter((e) => e.notes.some((n) => n.isPalmMute)).length;
  const solo = live.length >= 3 && single >= live.length * 0.7 && median(tops) >= low + 15 && pm < live.length * 0.4;
  // сложность: ноты в секунду плюс прыжки по грифу, смена струн и приёмы
  let extra = 0, prev = null;
  for (const e of ev) for (const n of e.notes.slice(0, 1)) {
    if (prev) { const jump = Math.abs(n.fret - prev.fret); if (jump > 4 && n.fret && prev.fret) extra += 0.5; if (Math.abs(n.string - prev.string) > 1) extra += 0.4; }
    if (n.hasBend) extra += 0.5;
    prev = n;
  }
  const perSec = (ev.length + extra) / Math.max(0.3, sec);
  return { kind: solo ? 'solo' : 'riff', hard: Math.min(1, perSec / 14), key: ev.map((e) => e.notes.map((n) => n.string + ':' + n.fret).join('+')).join(' ') };
}

// → { bars: [{kind, hard}], sections: [{ name, a, b, kind, hard }] }
export function analyse(score, track) {
  const mbs = score.masterBars;
  let bpm = score.tempo || 120;
  const bars = mbs.map((m, i) => {
    if (m.tempoAutomations && m.tempoAutomations[0]) bpm = m.tempoAutomations[0].value;
    return barInfo(track, i, (m.calculateDuration() / 960) * (60 / bpm));
  });
  const marks = mbs.map((m, i) => (m.section ? { i, text: (m.section.text || m.section.marker || '').trim() } : null)).filter((x) => x && x.text);
  let sections = [];
  if (marks.length >= 2) {
    if (marks[0].i > 0) marks.unshift({ i: 0, text: 'Intro' });
    sections = marks.map((m, k) => {
      const hit = NAMES.find(([re]) => re.test(m.text));
      const num = (m.text.match(/\d+/) || [''])[0];
      return { name: hit ? hit[1] + (num ? ' ' + num : '') : m.text.slice(0, 24), a: m.i, b: (marks[k + 1] ? marks[k + 1].i : mbs.length) - 1 };
    });
  } else {
    // пометок нет: режем там, где меняется характер партии, и каждые 8 тактов
    let a = 0;
    const kindAt = (i) => { // одиночный такт другого вида не считаем новой частью
      const w = bars.slice(Math.max(0, i - 1), i + 2).map((x) => x.kind);
      return w.filter((k) => k === bars[i].kind).length >= 2 ? bars[i].kind : w[0];
    };
    for (let i = 1; i <= mbs.length; i++) {
      if (i < mbs.length && kindAt(i) === kindAt(a) && i - a < 8) continue;
      sections.push({ a, b: i - 1, auto: kindAt(a) });
      a = i;
    }
    const sets = [];
    let solo = 0;
    for (const s of sections) {
      if (s.auto === 'rest') { s.name = 'Пауза'; continue; }
      if (s.auto === 'solo') { s.name = 'Соло ' + ++solo; continue; }
      const keys = new Set(bars.slice(s.a, s.b + 1).map((x) => x.key).filter(Boolean));
      let k = sets.findIndex((q) => { const same = [...keys].filter((x) => q.has(x)).length; return same / Math.max(1, Math.min(q.size, keys.size)) >= 0.5; });
      if (k < 0) k = sets.push(keys) - 1;
      s.name = 'Рифф ' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[k % 26];
    }
    if (solo === 1) sections.forEach((s) => { if (s.auto === 'solo') s.name = 'Соло'; });
  }
  for (const s of sections) {
    const own = bars.slice(s.a, s.b + 1);
    const played = own.filter((x) => x.kind !== 'rest');
    s.kind = !played.length ? 'rest' : /^Соло/.test(s.name) || played.filter((x) => x.kind === 'solo').length > played.length * 0.6 ? 'solo' : 'riff';
    s.hard = played.length ? played.reduce((q, x) => q + x.hard, 0) / played.length : 0;
  }
  return { bars, sections };
}

// Какие дорожки предложить: { rhythm, lead, bass } и главная
export function pickRoles(score) {
  const isBass = (t) => { const x = tunOf(t); return (x.length >= 4 && x.length <= 6 && Math.min(...x) < 34 && Math.max(...x) < 50) || (t.playbackInfo.program >= 32 && t.playbackInfo.program <= 39); };
  const strung = score.tracks.filter((t) => !t.isPercussion && tunOf(t).length >= 4);
  const vocal = (t) => /voc|voice|вокал|голос|sing/i.test(t.name) || (t.playbackInfo.program >= 52 && t.playbackInfo.program <= 54);
  let gtr = strung.filter((t) => !isBass(t) && !vocal(t) && t.playbackInfo.program >= 24 && t.playbackInfo.program <= 31);
  if (!gtr.length) gtr = strung.filter((t) => !isBass(t) && !vocal(t));
  const stat = gtr.map((t) => {
    const b = score.masterBars.map((m, i) => barInfo(t, i, 2).kind);
    return { t, riff: b.filter((k) => k === 'riff').length, solo: b.filter((k) => k === 'solo').length };
  });
  const named = (re) => stat.filter((s) => re.test(s.t.name));
  const rhythm = [...stat].sort((a, b) => b.riff - a.riff)[0];
  const lead = (named(/lead|solo|соло/i).sort((a, b) => b.solo - a.solo)[0]) || [...stat].sort((a, b) => b.solo - a.solo)[0];
  const bass = strung.filter(isBass)[0];
  const main = rhythm && rhythm.riff ? rhythm : lead;
  return {
    main: main ? main.t : strung[0] || null,
    rhythm: rhythm ? rhythm.t : null,
    lead: lead && lead.solo >= 2 && (!rhythm || lead.t !== rhythm.t) ? lead.t : null,
    bass: bass || null,
  };
}
