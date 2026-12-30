// Гриф под лентой: куда ставить пальцы на текущей ноте и что будет следующим.
// Струна и лад берутся из таба. Палец — из файла, а если его там нет, считается по позиции руки.
import { eachBeat } from './timeline.js';

const COLORS = ['#FF8A7A', '#FFC35A', '#F2E36B', '#8EE08A', '#6EC3F2', '#B49BFF', '#E59BC8', '#A9B4C2'];
const MAXP = 22; // самая высокая позиция указательного пальца

// Насколько удобно взять ноты, когда указательный стоит на ладу p
function reach(frets, p) {
  let c = 0;
  for (const f of frets) {
    const k = f - p;
    if (k < 0) c += -k * 4;            // оттянуть указательный назад
    else if (k > 3) c += (k - 3) * 3;  // растяжка мизинца
    else c += k * 0.05;                // при равных — ближе к указательному
  }
  // в аккорде указательный почти всегда на нижнем ладу
  if (frets.length > 1) c += Math.abs(Math.min(...frets) - p) * 1.5;
  return c;
}

// Дорожка → [{ tick, sec, notes: [{ s, f, finger, dead }], pos }], s — струна сверху вниз, finger 0 = не подсказываем
export function planHand(track) {
  const staff = track && track.staves && track.staves[0];
  const tun = staff && staff.stringTuning ? staff.stringTuning.tunings : [];
  if (!tun.length || track.isPercussion) return null;
  const strings = tun.length, ev = [];
  eachBeat(track, (beat, tick) => {
    if (beat.isRest) return;
    const notes = beat.notes.filter((n) => !n.isTieDestination).map((n) => ({ s: strings - n.string, f: n.fret, dead: n.isDead, file: n.leftHandFinger, tap: beat.tap || n.isLeftHandTapped }));
    if (notes.length) ev.push({ tick, notes, tap: !!beat.tap });
  });
  ev.sort((a, b) => a.tick - b.tick);
  // лучшая цепочка позиций по всей партии: удобно взять ноты и поменьше двигать руку
  let cost = new Float64Array(MAXP + 1);
  const back = [];
  let last = -1e9;
  for (const e of ev) {
    const fr = e.tap ? [] : e.notes.filter((n) => n.f > 0 && !n.dead).map((n) => n.f);
    const slow = Math.min(4, Math.max(1, (e.tick - last) / 480)); // между медленными нотами сдвиг дешевле
    const next = new Float64Array(MAXP + 1), from = new Uint8Array(MAXP + 1);
    for (let p = 1; p <= MAXP; p++) {
      let best = Infinity;
      for (let q = 1; q <= MAXP; q++) {
        const c = cost[q] + (p === q ? 0 : (0.8 + Math.abs(p - q) * 0.35) / slow);
        if (c < best) { best = c; from[p] = q; }
      }
      next[p] = best + (fr.length ? reach(fr, p) : 0);
    }
    back.push(from); cost = next; last = e.tick;
  }
  let p = 1;
  for (let q = 2; q <= MAXP; q++) if (cost[q] < cost[p]) p = q;
  for (let i = ev.length - 1; i >= 0; i--) { ev[i].pos = p; p = back[i][p]; }
  for (const e of ev) setFingers(e);
  return { strings, tun, ev };
}

function setFingers(e) {
  const held = e.notes.filter((n) => n.f > 0 && !n.dead);
  for (const n of e.notes) n.finger = 0;
  const known = held.filter((n) => n.file >= 1 && n.file <= 4);
  if (known.length === held.length) { held.forEach((n) => { n.finger = n.file; }); return; }
  if (e.tap) return; // тэппинг: какой рукой играть, по табу не понять
  const frets = [...new Set(held.map((n) => n.f))].sort((a, b) => a - b);
  if (!frets.length || frets[0] < e.pos - 1 || frets[frets.length - 1] > e.pos + 4) return; // растяжка: не гадаем
  const want = (f) => Math.max(1, Math.min(4, f - e.pos + 1));
  if (held.length === 1) { held[0].finger = want(held[0].f); return; }
  // аккорд: от нижнего лада к верхнему, на одном ладу — от толстой струны; не хватило пальцев — баррэ
  let used = 0;
  for (const f of frets) {
    const row = held.filter((n) => n.f === f).sort((a, b) => b.s - a.s);
    const higher = frets.filter((x) => x > f).length;
    const start = Math.max(used + 1, want(f));
    if (start > 4) { held.forEach((n) => { n.finger = 0; }); return; }
    const barre = start + row.length - 1 > 4 - higher || (f === frets[0] && row.length > 1 && held.some((n) => n.f > f));
    row.forEach((n, i) => { n.finger = barre ? start : start + i; });
    used = barre ? start : start + row.length - 1;
  }
}

export function createFretboard(el, getTick) {
  let track = null, plan = null, on = false, raf = 0, cur = -2, from = 1;
  const COLS = 7;
  function idx(t) { // последняя нота, которая уже началась (или первая впереди)
    const a = plan.ev; let lo = 0, hi = a.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].tick <= t + 5) lo = m + 1; else hi = m; }
    return Math.max(0, lo - 1);
  }
  function draw(i) {
    const e = plan.ev[i], n = plan.ev[i + 1];
    const fr = e.notes.filter((x) => x.f > 0).map((x) => x.f);
    const lo = fr.length ? Math.min(...fr) : from, hi = fr.length ? Math.max(...fr) : lo;
    // окно двигаем, только когда нота из него вышла — иначе гриф прыгал бы на каждой ноте
    if (lo < from || hi > from + COLS - 1) from = Math.max(1, Math.min(lo - 1, e.pos - 1));
    if (hi > from + COLS - 1) from = hi - COLS + 1;
    const W = 366, H = 128, L = 34, cw = (W - L - 6) / COLS, top = 9, rh = (H - 20 - top) / plan.strings;
    const x = (f) => L + (f - from + 0.5) * cw, y = (s) => top + (s + 0.5) * rh;
    let g = '';
    for (let k = 0; k <= COLS; k++) g += `<line x1="${L + k * cw}" x2="${L + k * cw}" y1="${y(0)}" y2="${y(plan.strings - 1)}" class="${k === 0 && from === 1 ? 'sb-nut' : 'sb-fret'}"/>`;
    for (let k = 0; k < COLS; k++) g += `<text x="${x(from + k)}" y="${H - 3}" class="sb-num">${from + k}</text>`;
    for (let s = 0; s < plan.strings; s++) g += `<line x1="${L}" x2="${W - 6}" y1="${y(s)}" y2="${y(s)}" class="sb-str" style="stroke-width:${1 + s * 0.3}"/>`;
    const r = Math.min(11, rh * 0.52);
    const dot = (m, ghost) => {
      if (m.f > 0 && (m.f < from || m.f > from + COLS - 1)) return '';
      const cx = m.f === 0 ? L - 16 : x(m.f), col = COLORS[m.s % COLORS.length];
      if (ghost) return `<circle cx="${cx}" cy="${y(m.s)}" r="${r - 2}" fill="none" stroke="${col}" stroke-width="1.5" stroke-dasharray="3 2" opacity=".7"/>`;
      if (m.dead) return `<text x="${cx}" y="${y(m.s) + 5}" class="fb-t" fill="${col}">×</text>`;
      const label = m.f === 0 ? '0' : m.finger || '';
      return `<circle cx="${cx}" cy="${y(m.s)}" r="${r}" fill="${m.f === 0 ? 'none' : col}" stroke="${col}" stroke-width="2"/><text x="${cx}" y="${y(m.s) + 4.5}" class="fb-t" fill="${m.f === 0 ? col : '#111214'}">${label}</text>`;
    };
    const has = (m) => e.notes.some((q) => q.s === m.s && q.f === m.f);
    if (n) g += n.notes.filter((m) => !has(m)).map((m) => dot(m, true)).join('');
    g += e.notes.map((m) => dot(m)).join('');
    el.querySelector('svg').innerHTML = g;
  }
  function frame() {
    raf = 0;
    if (!on || !plan) return;
    if (el.offsetParent && plan.ev.length) { const i = idx(getTick()); if (i !== cur) { cur = i; draw(i); } }
    raf = requestAnimationFrame(frame);
  }
  function sync() {
    const vis = on && !!plan && plan.ev.length > 0;
    el.classList.toggle('hidden', !vis);
    el.parentElement.classList.toggle('with-frets', vis);
    if (vis && !raf) raf = requestAnimationFrame(frame);
  }
  return {
    setTrack(t) { if (t === track) return; track = t; cur = -2; from = 1; plan = null; if (on) plan = planHand(t); sync(); },
    show(v) { on = v; if (on && track && !plan) plan = planHand(track); cur = -2; sync(); },
  };
}
