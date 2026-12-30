// Тренажёр «Synyster»: гаммы на грифе, позиции по 3 ноты на струну,
// секвенции с табами, свой звук (щипок + клик) и лестница темпа.
import { NOTE_NAMES, midiToFreq, TUNINGS, getTuning } from './tunings.js';
import { TECH, getTech } from './technique.js';

let OPEN = getTuning('std').notes; // от 6-й струны к 1-й, меняется выбором строя
// аппликатуры «по 3 на струну» рассчитаны на обычные интервалы между струнами
const TUNES = TUNINGS.filter((t) => t.notes.length === 6 && !/dadgad|open/.test(t.id));

export const SCALES = [
  { id: 'harm', name: 'Гармонический минор', iv: [0, 2, 3, 5, 7, 8, 11], ch: [11],
    desc: 'Повышенная VII ступень даёт тот самый «восточный» скачок. Основа неоклассических пробежек.' },
  { id: 'phryg', name: 'Фригийский доминант', iv: [0, 1, 4, 5, 7, 8, 10], ch: [1, 4],
    desc: '5-й лад гармонического минора. Самое «злое», восточное звучание — b2 и большая терция.' },
  { id: 'hung', name: 'Венгерский минор', iv: [0, 2, 3, 6, 7, 8, 11], ch: [6, 11],
    desc: 'Две увеличенные секунды подряд — экзотика для эффектных быстрых фраз.' },
  { id: 'dim', name: 'Уменьшённое арпеджио', iv: [0, 3, 6, 9], ch: [],
    desc: 'Симметричное: та же форма повторяется каждые 3 лада. Классика для резких переходов в соло.' },
  { id: 'nat', name: 'Натуральный минор', iv: [0, 2, 3, 5, 7, 8, 10], ch: [],
    desc: 'Обычный минор. Сравни с гармоническим — разница всего в одной ноте.' },
  { id: 'pent', name: 'Минорная пентатоника', iv: [0, 3, 5, 7, 10], ch: [],
    desc: 'База для бендов и вибрато. С неё начинается почти любое рок-соло.' },
];

export const PATTERNS = [
  { id: 'by3', name: 'По 3', npb: 3, group: 3 },
  { id: 'by4', name: 'По 4', npb: 4, group: 4 },
  { id: 'thirds', name: 'Терции', npb: 4, group: 2 },
  { id: 'updown', name: 'Вверх-вниз', npb: 4, group: 4 },
];

const pc = (m) => ((m % 12) + 12) % 12;
const getScale = (id) => SCALES.find((s) => s.id === id) || SCALES[0];
const getPattern = (id) => PATTERNS.find((p) => p.id === id) || PATTERNS[0];

/* ---------- Музыкальная часть ---------- */
function inScale(m, root, sc) { return sc.iv.includes(pc(m - root)); }
function nextInScale(m, root, sc) { do { m++; } while (!inScale(m, root, sc)); return m; }

// Позиция: старт с p-й ноты гаммы на 6-й струне, дальше по 3 (или 2) ноты на струну вверх
export function positionNotes(root, sc, p) {
  const nps = sc.iv.length >= 7 ? 3 : 2;
  const low = OPEN[1] - 5; // в Drop-строях форма та же, а на 6-й струне лады сдвинуты на 2 вверх
  const starts = [];
  for (let f = 0; f < 12; f++) if (inScale(low + f, root, sc)) starts.push(f);
  let m = low + starts[p % starts.length];
  const notes = [];
  for (let s = 0; s < 6; s++) {
    for (let k = 0; k < nps; k++) {
      notes.push({ s, f: m - OPEN[s], m });
      m = nextInScale(m, root, sc);
    }
  }
  let min = Math.min(...notes.map((n) => n.f));
  if (min < 0) notes.forEach((n) => { n.f += 12; n.m += 12; });
  min = Math.min(...notes.map((n) => n.f));
  const max = Math.max(...notes.map((n) => n.f));
  if (max > 19 && min >= 12) notes.forEach((n) => { n.f -= 12; n.m -= 12; });
  return notes;
}
export const positionCount = (sc) => sc.iv.length;

export function buildSequence(N, patId) {
  const L = N.length, out = [];
  if (patId === 'updown') return N.concat(N.slice(1, -1).reverse());
  if (patId === 'thirds') {
    for (let i = 0; i + 2 < L; i++) out.push(N[i], N[i + 2]);
    for (let i = L - 1; i - 2 >= 0; i--) out.push(N[i], N[i - 2]);
    return out;
  }
  const g = patId === 'by4' ? 4 : 3;
  for (let i = 0; i + g <= L; i++) for (let k = 0; k < g; k++) out.push(N[i + k]);
  for (let i = L - 1; i - g + 1 >= 0; i--) for (let k = 0; k < g; k++) out.push(N[i - k]);
  return out;
}

/* ---------- Звук ---------- */
let ctx = null;
const bufCache = new Map();
function audio() {
  if (!ctx) {
    // iOS: без этого Web Audio молчит при включённом беззвучном режиме
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
    ctx = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}
// Щипок струны (Карплус — Стронг) с лёгким перегрузом
function pluck(m) {
  if (bufCache.has(m)) return bufCache.get(m);
  const sr = ctx.sampleRate, len = Math.floor(sr * 1.2);
  const buf = ctx.createBuffer(1, len, sr), d = buf.getChannelData(0);
  const N = Math.max(2, Math.round(sr / midiToFreq(m)));
  const ring = new Float32Array(N);
  let prev = 0;
  for (let i = 0; i < N; i++) { const r = Math.random() * 2 - 1; prev = prev * 0.5 + r * 0.5; ring[i] = prev; }
  let idx = 0;
  const fade = Math.floor(sr * 0.15);
  for (let i = 0; i < len; i++) {
    const a = ring[idx], b = ring[(idx + 1) % N];
    ring[idx] = (a + b) * 0.5 * 0.997;
    idx = (idx + 1) % N;
    let v = Math.tanh(a * 2.2) * 0.45;
    if (i > len - fade) v *= (len - i) / fade;
    d[i] = v;
  }
  bufCache.set(m, buf);
  return buf;
}
function playNote(m, t, k) {
  const src = ctx.createBufferSource();
  src.buffer = pluck(m);
  // бенд: нота плавно поднимается на тон; вибрато качает высоту
  if (k === 'b') { src.playbackRate.setValueAtTime(1, t); src.playbackRate.setValueAtTime(1, t + 0.12); src.playbackRate.linearRampToValueAtTime(1.1225, t + 0.38); }
  if (k === '~') for (let i = 0; i < 24; i++) src.playbackRate.setValueAtTime(1 + 0.012 * Math.sin(i * 0.9), t + 0.1 + i * 0.03);
  const g = ctx.createGain();
  g.gain.value = k === 'h' || k === 'p' ? 0.55 : 0.8;
  src.connect(g).connect(ctx.destination);
  src.start(t);
}
function click(t, accent) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = 'square';
  o.frequency.value = accent ? 2000 : 1400;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(accent ? 0.35 : 0.22, t + 0.002);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
  o.connect(g).connect(ctx.destination);
  o.start(t); o.stop(t + 0.05);
}

/* ---------- Упражнение дня ---------- */
function dailyPick() {
  const d = new Date();
  let seed = d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  rnd(); rnd();
  const sc = ['harm', 'phryg', 'hung', 'dim', 'harm', 'phryg'][Math.floor(rnd() * 6)];
  const roots = [4, 9, 11, 2, 7, 6]; // E A B D G F#
  const root = roots[Math.floor(rnd() * roots.length)];
  const pos = 1 + Math.floor(rnd() * positionCount(getScale(sc)));
  const pattern = ['by3', 'by4', 'thirds'][Math.floor(rnd() * 3)];
  return { scale: sc, root, pos, pattern };
}

/* ---------- Интерфейс ---------- */
export function initScales({ store, toast, onPlay }) {
  const $ = (s) => document.querySelector(s);
  const el = {
    daily: $('#sc-daily'), roots: $('#sc-roots'), scales: $('#sc-scales'), desc: $('#sc-desc'),
    pos: $('#sc-pos'), board: $('#sc-board'), pats: $('#sc-pats'), tab: $('#sc-tab'),
    bpm: $('#sc-bpm'), best: $('#sc-best'), sound: $('#sc-sound'), play: $('#sc-play'), tune: $('#sc-tune'), mode: $('#sc-mode'), tech: $('#sc-tech'), tip: $('#sc-tip'),
  };
  const st = Object.assign({ root: 4, scale: 'harm', pos: 1, pattern: 'by3', sound: 'notes', tuning: 'std', mode: 'scale', tech: 'chrom' }, store.get('scalesState', {}));
  const tempos = store.get('scalesTempo', {});
  const save = () => store.set('scalesState', { root: st.root, scale: st.scale, pos: st.pos, pattern: st.pattern, sound: st.sound, tuning: st.tuning, mode: st.mode, tech: st.tech });
  const isTech = () => st.mode === 'tech';
  const npbNow = () => (isTech() ? getTech(st.tech).npb : getPattern(st.pattern).npb);
  const tKey = () => (isTech() ? 'tech:' + st.tech : st.scale + ':' + st.pattern);
  const tempo = () => (tempos[tKey()] ||= { bpm: 60, best: 0 });
  const saveTempo = () => store.set('scalesTempo', tempos);

  const setup = $('#sc-setup');
  setup.addEventListener('toggle', () => { if (setup.open) renderControls(); }); // прокрутить ряды к выбранному
  let notes = [], seq = [], cur = -1;

  function chipRow(box, items, isOn, onPick) {
    box.innerHTML = items.map((it, i) => `<button class="chip${isOn(it) ? ' on' : ''}" data-i="${i}">${it.label}</button>`).join('');
    box.querySelectorAll('button').forEach((b) => (b.onclick = () => onPick(items[+b.dataset.i])));
    const on = box.querySelector('.on');
    if (on) box.scrollLeft = on.offsetLeft - box.offsetLeft - 60;
  }

  function renderControls() {
    const sc = getScale(st.scale);
    document.querySelectorAll('.sc-only').forEach((x) => x.classList.toggle('hidden', isTech()));
    document.querySelectorAll('.tech-only').forEach((x) => x.classList.toggle('hidden', !isTech()));
    el.mode.querySelectorAll('button').forEach((b) => { b.classList.toggle('on', b.dataset.v === st.mode); b.onclick = () => { stop(); st.mode = b.dataset.v; update(); }; });
    el.tech.innerHTML = TECH.map((g) => `<div class="label">${g.group}</div><div class="genres">${g.list.map((t) => `<button data-v="${t.id}"${t.id === st.tech ? ' class="on"' : ''}>${t.name}</button>`).join('')}</div>`).join('');
    el.tech.querySelectorAll('button').forEach((b) => (b.onclick = () => { stop(); st.tech = b.dataset.v; setup.open = false; update(); }));
    el.tip.textContent = getTech(st.tech).tip;
    chipRow(el.roots, NOTE_NAMES.map((n, i) => ({ label: n, v: i })), (it) => it.v === st.root, (it) => { st.root = it.v; update(); });
    chipRow(el.tune, TUNES.map((t) => ({ label: t.name, v: t.id })), (it) => it.v === st.tuning, (it) => { st.tuning = it.v; update(); });
    chipRow(el.scales, SCALES.map((s) => ({ label: s.name, v: s.id })), (it) => it.v === st.scale, (it) => {
      st.scale = it.v;
      if (st.pos > positionCount(getScale(it.v))) st.pos = 1;
      update();
    });
    el.desc.textContent = sc.desc;
    const n = positionCount(sc);
    el.pos.innerHTML = `<button data-v="0"${st.pos === 0 ? ' class="on"' : ''}>Весь гриф</button>` +
      Array.from({ length: n }, (_, i) => `<button data-v="${i + 1}"${st.pos === i + 1 ? ' class="on"' : ''}>${i + 1}</button>`).join('');
    el.pos.querySelectorAll('button').forEach((b) => (b.onclick = () => { st.pos = +b.dataset.v; update(); }));
    el.pats.innerHTML = PATTERNS.map((p) => `<button data-v="${p.id}"${p.id === st.pattern ? ' class="on"' : ''}>${p.name}</button>`).join('');
    el.pats.querySelectorAll('button').forEach((b) => (b.onclick = () => { st.pattern = b.dataset.v; update(); }));
    el.sound.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === st.sound));
    // настройки свёрнуты: что выбрано, видно одной строкой
    $('#sc-sum').textContent = isTech() ? getTech(st.tech).name : `${NOTE_NAMES[st.root]} ${sc.name.toLowerCase()}`;
    $('#sc-sum2').textContent = isTech() ? getTuning(st.tuning).name : `${st.pos ? 'Позиция ' + st.pos : 'Весь гриф'}, ${getPattern(st.pattern).name.toLowerCase()}, ${getTuning(st.tuning).name}`;
    const d = dailyPick(), ds = getScale(d.scale);
    el.daily.querySelector('.sc-daily-what').textContent =
      `${NOTE_NAMES[d.root]} ${ds.name.toLowerCase()} · позиция ${d.pos} · ${getPattern(d.pattern).name.toLowerCase()}`;
  }

  function renderBoard() {
    const sc = getScale(st.scale);
    const whole = !isTech() && st.pos === 0;
    let list;
    if (whole) {
      list = [];
      for (let s = 0; s < 6; s++) for (let f = 0; f <= 15; f++) if (inScale(OPEN[s] + f, st.root, sc)) list.push({ s, f, m: OPEN[s] + f });
    } else list = notes;
    const fs = list.map((n) => n.f);
    const fa = whole ? 0 : Math.max(0, Math.min(...fs) - 1);
    const fb = whole ? 15 : Math.max(Math.max(...fs) + 1, fa + 5);
    const cw = 46, rh = 34, padL = 26, padT = 18;
    const cols = fb - fa + 1;
    const W = padL + cols * cw + 8, H = padT + 6 * rh + 26;
    const x = (f) => padL + (f - fa) * cw + cw / 2;
    const y = (s) => padT + (5 - s) * rh + rh / 2;
    let svg = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`;
    // лады
    for (let f = fa; f <= fb + 1; f++) {
      const xx = padL + (f - fa) * cw;
      const nut = f === 1 && fa === 0;
      if (f === fa && fa === 0) continue;
      svg += `<line x1="${xx}" y1="${padT + rh / 2}" x2="${xx}" y2="${padT + 5.5 * rh}" class="${nut ? 'sb-nut' : 'sb-fret'}"/>`;
    }
    // метки ладов
    for (let f = Math.max(fa, 1); f <= fb; f++) {
      if ([3, 5, 7, 9, 15, 17].includes(f)) svg += `<circle cx="${x(f)}" cy="${padT + 3 * rh}" r="4" class="sb-mark"/>`;
      if (f === 12) svg += `<circle cx="${x(f)}" cy="${padT + 2 * rh}" r="4" class="sb-mark"/><circle cx="${x(f)}" cy="${padT + 4 * rh}" r="4" class="sb-mark"/>`;
      svg += `<text x="${x(f)}" y="${H - 6}" class="sb-num">${f}</text>`;
    }
    if (fa === 0) svg += `<text x="${x(0)}" y="${H - 6}" class="sb-num">0</text>`;
    // струны
    for (let s = 0; s < 6; s++) {
      svg += `<line x1="${padL}" y1="${y(s)}" x2="${W - 8}" y2="${y(s)}" class="sb-str" style="stroke-width:${1 + (5 - s) * 0.3}"/>`;
      svg += `<text x="10" y="${y(s) + 4}" class="sb-sname">${NOTE_NAMES[pc(OPEN[s])]}</text>`;
    }
    // ноты
    const curN = cur >= 0 ? seq[cur] : null;
    for (const n of list) {
      const i = pc(n.m - st.root);
      const cls = isTech() ? '' : i === 0 ? 'root' : sc.ch.includes(i) ? 'char' : '';
      const on = curN && curN.s === n.s && curN.f === n.f ? ' now' : '';
      svg += `<g class="sb-note ${cls}${on}" data-m="${n.m}" transform="translate(${x(n.f)},${y(n.s)})"><circle r="14"/><text y="4">${NOTE_NAMES[pc(n.m)]}</text></g>`;
    }
    svg += '</svg>';
    el.board.innerHTML = svg;
    el.board.querySelectorAll('.sb-note').forEach((g) => (g.onclick = () => { audio(); playNote(+g.dataset.m, ctx.currentTime + 0.01); }));
  }

  function renderTab() {
    const g = isTech() ? npbNow() : getPattern(st.pattern).group;
    el.tab.innerHTML = seq.map((n, i) => {
      const cells = [5, 4, 3, 2, 1, 0].map((s) => `<i>${s === n.s ? '<b>' + n.f + '</b>' : ''}</i>`).join('');
      const gap = (i + 1) % g === 0 ? ' gap' : '';
      const top = isTech() ? `<u>${n.k || '&nbsp;'}</u>` : '', bottom = isTech() ? `<u>${n.d || '&nbsp;'}</u>` : '';
      return `<div class="tc${gap}${i === cur ? ' now' : ''}" data-i="${i}">${top}${cells}${bottom}</div>`;
    }).join('');
  }
  function markTab() {
    const prev = el.tab.querySelector('.tc.now');
    if (prev) prev.classList.remove('now');
    const c = el.tab.querySelector(`.tc[data-i="${cur}"]`);
    if (c) {
      c.classList.add('now');
      const l = c.offsetLeft, w = el.tab.clientWidth;
      if (l < el.tab.scrollLeft + 20 || l > el.tab.scrollLeft + w - 60) el.tab.scrollLeft = l - w / 3;
    }
  }

  function renderTempo() {
    const t = tempo();
    el.bpm.textContent = t.bpm;
    el.best.textContent = t.best ? `Рекорд чисто: ${t.best} bpm` : 'Сыграй чисто — и жми «Чисто +5»';
  }

  function update() {
    OPEN = getTuning(st.tuning).notes;
    const sc = getScale(st.scale);
    if (isTech()) {
      seq = getTech(st.tech).seq.map((x) => ({ ...x, m: OPEN[x.s] + x.f }));
      notes = [...new Map(seq.map((x) => [x.s + ':' + x.f, x])).values()];
    } else {
      notes = positionNotes(st.root, sc, Math.max(1, st.pos) - 1);
      seq = buildSequence(notes, st.pattern);
    }
    cur = -1;
    save();
    renderControls(); renderBoard(); renderTab(); renderTempo();
    if (play.on) { play.idx = 0; }
  }

  /* ---- Плеер ---- */
  const play = { on: false, idx: 0, beat: 0, next: 0, timer: 0, vis: [], raf: 0 };
  function schedule() {
    // вкладка была свёрнута: не выпаливаем накопившиеся ноты разом
    if (play.next < ctx.currentTime - 0.2) play.next = ctx.currentTime + 0.05;
    const npb = npbNow();
    while (play.next < ctx.currentTime + 0.12) {
      const step = 60 / tempo().bpm / npb;
      const i = play.idx % seq.length;
      const len = seq[i].len || 1; // длинная нота занимает несколько долей сетки
      if (st.sound === 'notes') playNote(seq[i].m, play.next, seq[i].k);
      for (let q = 0; q < len; q++) if ((play.beat + q) % npb === 0) click(play.next + q * step, ((play.beat + q) / npb) % 4 === 0);
      play.vis.push({ t: play.next, i });
      play.idx++; play.beat += len;
      play.next += step * len;
    }
  }
  function frame() {
    if (!play.on) return;
    let changed = false;
    while (play.vis.length && play.vis[0].t <= ctx.currentTime) { cur = play.vis.shift().i; changed = true; }
    if (changed) { markTab(); renderBoard(); }
    play.raf = requestAnimationFrame(frame);
  }
  function start() {
    audio();
    play.on = true; play.idx = 0; play.beat = 0; play.vis = [];
    play.next = ctx.currentTime + 0.08;
    play.timer = setInterval(schedule, 25);
    schedule();
    play.raf = requestAnimationFrame(frame);
    onPlay(true);
    el.play.textContent = 'Стоп';
    el.play.classList.add('stop');
  }
  function stop() {
    if (!play.on) return;
    play.on = false;
    clearInterval(play.timer); cancelAnimationFrame(play.raf);
    cur = -1; markTab(); renderBoard();
    onPlay(false);
    el.play.textContent = 'Играть';
    el.play.classList.remove('stop');
  }

  el.play.onclick = () => (play.on ? stop() : start());
  el.sound.querySelectorAll('button').forEach((b) => (b.onclick = () => { st.sound = b.dataset.v; save(); renderControls(); }));
  const setBpm = (v) => { tempo().bpm = Math.max(30, Math.min(260, v)); saveTempo(); renderTempo(); };
  $('#sc-minus').onclick = () => setBpm(tempo().bpm - 1);
  $('#sc-plus').onclick = () => setBpm(tempo().bpm + 1);
  $('#sc-clean').onclick = () => {
    const t = tempo();
    t.best = Math.max(t.best, t.bpm);
    setBpm(t.bpm + 5);
    toast(`Чисто на ${t.best}! Теперь ${t.bpm} bpm`, 1600);
  };
  $('#sc-dirty').onclick = () => { setBpm(tempo().bpm - 5); toast(`Сбавили до ${tempo().bpm} bpm — сначала чистота`, 1600); };
  el.daily.querySelector('button').onclick = () => {
    Object.assign(st, dailyPick(), { mode: 'scale' });
    setup.open = false;
    update();
    toast('Упражнение дня выбрано', 1200);
  };

  update();
  return { stop, start: () => { if (!play.on) start(); }, set: (o) => { stop(); Object.assign(st, o === 'daily' ? { ...dailyPick(), mode: 'scale' } : o); update(); }, get playing() { return play.on; } };
}
