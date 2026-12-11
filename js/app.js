import { TUNINGS, NOTE_NAMES, getTuning, noteName, noteOctave, midiToLabel, midiToFreq, freqToMidi, matchTuning } from './tunings.js';
import { PitchDetector, listInputs } from './tuner.js';
import { buildSteps, makeMatcher, stepLabel, midiName } from './practice.js';
import { createHighway } from './highway.js';
import { GENRES, generateRiff } from './riff.js';
import { STYLES, parseStyleQuery, trainModel, generateRiff as aiRiff, varyRiff, collectSongs, MODEL_VERSION, tuningLabel, riffToTex } from './riffai.js';
import { trainLead, addLead, LEAD_VERSION } from './leadai.js';
import { bundleToTex } from './songsterr.js';
import { repairTex } from './texfix.js';
import { installAmpHook, setAmp, AMP, loadAmpPrefs, saveAmpPrefs } from './amp.js';
import { initScales } from './scales.js?v=2';
import { store, getApiBase, setApiBase, searchSongs, fetchTab, favorites, history } from './data.js';

installAmpHook(); window.__AMP = AMP; window.__setAmp = setAmp;

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtTime = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/* ---------- Telegram Mini App ---------- */
const tg = window.Telegram && window.Telegram.WebApp;
if (tg) {
  try {
    tg.ready();
    tg.expand();
    tg.setHeaderColor && tg.setHeaderColor('#111214');
    tg.setBackgroundColor && tg.setBackgroundColor('#111214');
    tg.disableVerticalSwipes && tg.disableVerticalSwipes();
  } catch {}
}

/* ---------- Toast и шторка ---------- */
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

function openSheet(title, build) {
  closeDrawers(true);
  $('#sheet-title').textContent = title;
  const body = $('#sheet-body');
  body.innerHTML = '';
  build(body);
  $('#sheet').classList.remove('hidden');
  $('#sheet-bg').classList.remove('hidden');
}
function closeSheet() {
  $('#sheet').classList.add('hidden');
  $('#sheet-bg').classList.add('hidden');
}
$('#sheet-bg').addEventListener('click', () => { closeSheet(); closeDrawers(); });

/* Шторки «Ещё» и «Практика»: статичные, внутри кнопки с обычными обработчиками */
function openDrawer(id) {
  closeDrawers(true);
  $(id).classList.remove('hidden');
  $('#sheet-bg').classList.remove('hidden');
}
function closeDrawers(keepBg) {
  $$('.drawer').forEach((d) => d.classList.add('hidden'));
  if (!keepBg && $('#sheet').classList.contains('hidden')) $('#sheet-bg').classList.add('hidden');
}

/* ---------- Навигация ---------- */
let currentView = 'tuner';
let scales = null; // тренажёр гамм, создаётся при первом открытии
function showView(name) {
  if (currentView === 'tuner' && name !== 'tuner') stopListening();
  if (currentView === 'scales' && name !== 'scales' && scales) scales.stop();
  currentView = name;
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
  const tab = name === 'scales' ? 'riff' : name; // тренажёр живёт внутри «Рифф»
  $$('#tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.view === tab));
  if (name === 'songs') renderSongs();
}
$$('#tabbar button').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));

/* ---------- Тренажёр гамм (Synyster mode) ---------- */
$('#btn-scales').onclick = () => {
  if (!scales) scales = initScales({ store, toast });
  showView('scales');
};
$('#sc-back').onclick = () => showView('riff');

/* ---------- Выбор строя (общий) ---------- */
function pickTuning({ title, current, includeAuto, includeCustom, onPick }) {
  openSheet(title, (body) => {
    const add = (id, name, sub) => {
      const b = document.createElement('button');
      b.className = 'opt' + (id === current ? ' on' : '');
      b.innerHTML = `<span>${esc(name)}</span><small>${esc(sub || '')}</small>`;
      b.onclick = () => {
        closeSheet();
        onPick(id);
      };
      body.append(b);
    };
    if (includeAuto) add('auto', 'Как в жанре', '');
    TUNINGS.forEach((t) => add(t.id, t.name, [...t.notes].map(noteName).join(' ')));
    if (includeCustom) add('custom', 'Свой строй…', '');
  });
}

/* ================= ТЮНЕР ================= */
const saved = store.get('tuner', {});
const tuner = {
  tuningId: saved.tuningId || 'std',
  custom: saved.custom || [40, 45, 50, 55, 59, 64],
  a4: saved.a4 || 440,
  gauge: saved.gauge === 'arc' ? 'arc' : 'line',
  mode: 'strings',
  locked: null,
  tuned: new Set(),
  listening: false,
  hist: [],
  okFrames: 0,
  lastSignal: 0,
  angle: 0,
  targetAngle: 0,
};
const saveTuner = () => store.set('tuner', { tuningId: tuner.tuningId, custom: tuner.custom, a4: tuner.a4, gauge: tuner.gauge });
const tunerNotes = () => (tuner.tuningId === 'custom' ? tuner.custom : getTuning(tuner.tuningId).notes);

// Шкала
(function buildGauge() {
  const pt = (deg, r) => [150 + r * Math.sin((deg * Math.PI) / 180), 150 - r * Math.cos((deg * Math.PI) / 180)];
  const [x1, y1] = pt(-60, 120);
  const [x2, y2] = pt(60, 120);
  $('#gauge-arc').setAttribute('d', `M ${x1} ${y1} A 120 120 0 0 1 ${x2} ${y2}`);
  const [zx1, zy1] = pt(-6, 120);
  const [zx2, zy2] = pt(6, 120);
  $('#gauge-zone').setAttribute('d', `M ${zx1} ${zy1} A 120 120 0 0 1 ${zx2} ${zy2}`);
  const g = $('#gauge-ticks');
  for (let c = -50; c <= 50; c += 10) {
    const mid = c === 0;
    const [ax, ay] = pt(c * 1.2, mid ? 126 : 128);
    const [bx, by] = pt(c * 1.2, mid ? 142 : 136);
    const l = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    l.setAttribute('x1', ax); l.setAttribute('y1', ay); l.setAttribute('x2', bx); l.setAttribute('y2', by);
    l.setAttribute('class', 'g-tick' + (mid ? ' mid' : ''));
    g.append(l);
  }
  const labels = $$('#gauge .g-label');
  labels[0].setAttribute('x', 38); labels[0].setAttribute('y', 118);
  labels[1].setAttribute('x', 262); labels[1].setAttribute('y', 118);
  const gl = $('#gl-ticks');
  for (let c = -50; c <= 50; c += 5) {
    const x = 160 + c * 2.6, mid = c === 0, big = c % 10 === 0;
    const l = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    l.setAttribute('x1', x); l.setAttribute('x2', x);
    l.setAttribute('y1', mid ? 10 : big ? 18 : 23); l.setAttribute('y2', mid ? 46 : big ? 38 : 33);
    l.setAttribute('class', 'gl-tick' + (mid ? ' mid' : ''));
    gl.append(l);
  }
})();
const GAUGE_ICONS = {
  arc: '<svg viewBox="0 0 24 24" class="ic"><path d="M4 16a8 8 0 0 1 16 0"/><path d="M12 16l3-4"/></svg>',
  line: '<svg viewBox="0 0 24 24" class="ic"><path d="M3 12h18"/><path d="M6 9v6M18 9v6M12 6v12"/></svg>',
};
function applyGaugeStyle() {
  const st = tuner.gauge;
  $('.gauge-wrap').dataset.style = st;
  // на кнопке показываем другой вариант — тот, на который переключит нажатие
  $('#btn-gauge').innerHTML = GAUGE_ICONS[st === 'arc' ? 'line' : 'arc'];
  $('#btn-gauge').title = st === 'arc' ? 'Показать линейку' : 'Показать дугу';
}
$('#btn-gauge').onclick = () => { tuner.gauge = tuner.gauge === 'arc' ? 'line' : 'arc'; saveTuner(); applyGaugeStyle(); };
function setNeedleLive(on) { $('#needle').classList.toggle('live', on); $('#gl-marker').classList.toggle('live', on); }
function drawNeedle() {
  $('#needle').setAttribute('transform', `rotate(${tuner.angle.toFixed(2)} 150 150)`);
  $('#gl-marker').setAttribute('transform', `translate(${((tuner.angle / 1.2) * 2.6).toFixed(2)} 0)`);
}

function renderStrings() {
  const notes = tunerNotes();
  const box = $('#strings');
  box.innerHTML = '';
  const hidden = tuner.mode === 'chromatic';
  box.style.display = hidden ? 'none' : '';
  $('#tuned-count').style.display = hidden ? 'none' : '';
  notes.forEach((m, i) => {
    const b = document.createElement('button');
    b.className = 'str' + (tuner.locked === i ? ' locked' : '') + (tuner.tuned.has(i) ? ' done' : '');
    b.dataset.i = i;
    b.style.setProperty('--w', (1.3 + (notes.length - 1 - i) * 0.55).toFixed(2) + 'px');
    b.setAttribute('aria-label', `${notes.length - i}-я струна, ${midiToLabel(m)}`);
    b.innerHTML = `<i class="wire"></i><b>${noteName(m)}</b><small>${notes.length - i}</small>`;
    b.onclick = () => {
      tuner.locked = tuner.locked === i ? null : i;
      renderStrings();
      if (tuner.locked != null) toast(`Ловлю только ${notes.length - i}-ю струну (${midiToLabel(m)}). Нажми ещё раз, чтобы снять`);
    };
    box.append(b);
  });
  $('#tuned-count').textContent = `Настроено ${tuner.tuned.size} из ${notes.length}`;
  $('#tuning-name').textContent = tuner.tuningId === 'custom' ? 'Свой строй' : getTuning(tuner.tuningId).name;
}

function setLiveActive(idx) {
  $$('#strings .str').forEach((el) => el.classList.toggle('active', Number(el.dataset.i) === idx));
}

function resetTuned() {
  tuner.tuned = new Set();
  tuner.locked = null;
  tuner.okFrames = 0;
  renderStrings();
}

$('#btn-tuning').onclick = () =>
  pickTuning({
    title: 'Строй',
    current: tuner.tuningId,
    includeCustom: true,
    onPick: (id) => {
      if (id === 'custom') return editCustomTuning();
      tuner.tuningId = id;
      saveTuner();
      resetTuned();
    },
  });

function editCustomTuning() {
  let work = [...tuner.custom];
  const draw = (body) => {
    body.innerHTML = '';
    const seg = document.createElement('div');
    seg.className = 'chipgroup';
    seg.style.marginBottom = '12px';
    [6, 7].forEach((n) => {
      const b = document.createElement('button');
      b.textContent = n + ' струн';
      if (work.length === n) b.className = 'on';
      b.onclick = () => {
        if (n === 7 && work.length === 6) work = [work[0] - 5, ...work];
        if (n === 6 && work.length === 7) work = work.slice(1);
        draw(body);
      };
      seg.append(b);
    });
    body.append(seg);
    work.forEach((m, i) => {
      const row = document.createElement('div');
      row.className = 'tun-row';
      const nSel = document.createElement('select');
      NOTE_NAMES.forEach((n, k) => nSel.add(new Option(n, k)));
      nSel.value = ((m % 12) + 12) % 12;
      const oSel = document.createElement('select');
      for (let o = 0; o <= 6; o++) oSel.add(new Option(o, o));
      oSel.value = noteOctave(m);
      const upd = () => (work[i] = (Number(oSel.value) + 1) * 12 + Number(nSel.value));
      nSel.onchange = upd;
      oSel.onchange = upd;
      row.innerHTML = `<span>${work.length - i}</span>`;
      row.append(nSel, oSel);
      body.append(row);
    });
    const ok = document.createElement('button');
    ok.className = 'primary';
    ok.textContent = 'Готово';
    ok.onclick = () => {
      tuner.custom = [...work].sort((a, b) => a - b);
      tuner.tuningId = 'custom';
      saveTuner();
      resetTuned();
      closeSheet();
    };
    body.append(ok);
  };
  openSheet('Свой строй (снизу вверх)', draw);
}

$$('#tuner-mode button').forEach((b) =>
  b.addEventListener('click', () => {
    tuner.mode = b.dataset.mode;
    $$('#tuner-mode button').forEach((x) => x.classList.toggle('on', x === b));
    renderStrings();
  })
);

// Камертон A4 — по долгому нажатию на частоту
let a4Press;
$('#note-hz').addEventListener('click', () =>
  openSheet('Камертон', (body) => {
    const draw = () => {
      body.innerHTML = `<div class="stepper"><div>A4 = <b>${tuner.a4} Гц</b></div><div class="ctrls"><button class="mini" id="a4m">−</button><button class="mini" id="a4p">+</button></div></div>`;
      $('#a4m', body).onclick = () => { tuner.a4 = Math.max(415, tuner.a4 - 1); saveTuner(); draw(); };
      $('#a4p', body).onclick = () => { tuner.a4 = Math.min(466, tuner.a4 + 1); saveTuner(); draw(); };
    };
    draw();
  })
);

const median = (arr) => [...arr].sort((a, b) => a - b)[Math.floor(arr.length / 2)];
const gaugeWrap = $('.gauge-wrap');
applyGaugeStyle();

function onPitch(freq, clarity) {
  if (clarity < 0.72) return onSilence();
  tuner.hist.push(freq);
  if (tuner.hist.length > 5) tuner.hist.shift();
  const f = median(tuner.hist);
  tuner.lastSignal = performance.now();
  const midi = freqToMidi(f, tuner.a4);
  let tMidi, idx = -1;
  if (tuner.mode === 'chromatic') {
    tMidi = Math.round(midi);
  } else {
    const notes = tunerNotes();
    if (tuner.locked != null) idx = tuner.locked;
    else {
      let best = 1e9;
      notes.forEach((n, i) => {
        const d = Math.abs(midi - n);
        if (d < best) { best = d; idx = i; }
      });
    }
    tMidi = notes[idx];
  }
  const cents = (midi - tMidi) * 100;
  const inTune = Math.abs(cents) <= 5;
  tuner.targetAngle = Math.max(-50, Math.min(50, cents)) * 1.2;
  setNeedleLive(true);
  gaugeWrap.classList.toggle('in-tune', inTune);
  $('#note-big').textContent = noteName(tMidi) + noteOctave(tMidi); $('#note-big').classList.remove('idle');
  $('#note-hz').textContent = `${f.toFixed(1)} Гц · ${cents >= 0 ? '+' : ''}${Math.round(cents)} цент`;
  const hint = $('#note-hint');
  hint.className = 'hint ' + (inTune ? '' : cents < 0 ? 'up' : 'down');
  hint.textContent = inTune ? 'В строю' : cents < 0 ? 'Подтяни ↑' : 'Ослабь ↓';
  setLiveActive(idx);
  if (inTune && idx >= 0) {
    if (++tuner.okFrames >= 8 && !tuner.tuned.has(idx)) {
      tuner.tuned.add(idx);
      renderStrings();
      setLiveActive(idx);
    }
  } else tuner.okFrames = 0;
}

function onSilence() {
  if (performance.now() - tuner.lastSignal > 1000) {
    tuner.targetAngle = 0;
    tuner.hist = [];
    setNeedleLive(false);
    gaugeWrap.classList.remove('in-tune');
    $('#note-hint').textContent = ' ';
    $('#note-hint').className = 'hint';
    $('#note-big').textContent = '—'; $('#note-big').classList.add('idle');
    $('#note-hz').textContent = 'Сыграй открытую струну';
    setLiveActive(-1);
  }
}

const detector = new PitchDetector({ onPitch, onSilence });

let rafOn = false;
function animateNeedle() {
  if (!tuner.listening) { rafOn = false; return; }
  tuner.angle += (tuner.targetAngle - tuner.angle) * 0.22;
  drawNeedle();
  requestAnimationFrame(animateNeedle);
}

async function startListening() {
  if (tuner.listening) return;
  if (!window.isSecureContext) {
    toast('Для микрофона нужен https (GitHub Pages подойдёт)', 4000);
    return;
  }
  try {
    await detector.start(store.get('micId', ''));
  } catch (e) {
    toast('Нет доступа к микрофону. Разрешите его в настройках браузера или Telegram', 4500);
    return;
  }
  tuner.listening = true;
  tuner.lastSignal = 0;
  const b = $('#btn-listen');
  b.textContent = 'Хватит слушать';
  b.classList.add('on');
  if (!rafOn) { rafOn = true; animateNeedle(); }
}
function stopListening() {
  if (!tuner.listening) return;
  detector.stop();
  tuner.listening = false;
  const b = $('#btn-listen');
  b.textContent = 'Слушать';
  b.classList.remove('on');
  tuner.targetAngle = 0;
  tuner.hist = [];
  tuner.angle = 0; drawNeedle();
  setNeedleLive(false);
  gaugeWrap.classList.remove('in-tune');
  $('#note-big').textContent = '—'; $('#note-big').classList.add('idle');
  $('#note-hz').textContent = 'Сыграй открытую струну';
  $('#note-hint').textContent = ' ';
  setLiveActive(-1);
}
$('#btn-listen').onclick = () => (tuner.listening ? stopListening() : startListening());
document.addEventListener('visibilitychange', () => { if (document.hidden) stopListening(); });
renderStrings();

/* ================= ПЕСНИ ================= */
function songRow(song, extra) {
  const b = document.createElement('button');
  b.className = 'song';
  const letter = (song.artist || song.title || '?').trim().charAt(0).toUpperCase();
  b.innerHTML = `<span class="mono">${esc(letter)}</span><div class="meta"><div class="t">${esc(song.title)}</div><div class="a">${esc(song.artist || '')}${extra ? ' · ' + esc(extra) : ''}</div></div><span class="go">›</span>`;
  b.onclick = () => openSong(song);
  return b;
}

function noApiBox() {
  const d = document.createElement('div');
  d.className = 'note-box';
  d.innerHTML = `<b>Поиск Songsterr не подключён.</b><br>Вставь адрес своего воркера Cloudflare — инструкция в README. А пока можно открыть свой файл Guitar Pro или сгенерировать рифф.`;
  const btn = document.createElement('button');
  btn.className = 'primary';
  btn.style.marginTop = '12px';
  btn.textContent = 'Указать адрес';
  btn.onclick = openSettings;
  d.append(btn);
  return d;
}

function section(title, list) {
  const frag = document.createDocumentFragment();
  if (!list.length) return frag;
  const l = document.createElement('div');
  l.className = 'label';
  l.textContent = title;
  frag.append(l);
  list.forEach((s) => frag.append(songRow(s)));
  return frag;
}

let songsTab = 'fav';
function renderSongs() {
  if ($('#search-input').value.trim()) return;
  $('#songs-seg').classList.remove('hidden');
  const box = $('#songs-content');
  box.innerHTML = '';
  if (!getApiBase()) box.append(noApiBox());
  const list = songsTab === 'fav' ? favorites.list() : history.list().slice(0, 30);
  if (!list.length) {
    const e = document.createElement('div');
    e.className = 'empty-list';
    e.textContent = songsTab === 'fav' ? 'Здесь будут песни с сердечком. Нажми ♥ в плеере, чтобы добавить.' : 'Здесь появятся песни, которые ты открывал.';
    box.append(e);
  }
  list.forEach((s) => box.append(songRow(s)));
}
$$('#songs-seg button').forEach((b) => b.addEventListener('click', () => {
  songsTab = b.dataset.tab;
  $$('#songs-seg button').forEach((x) => x.classList.toggle('on', x === b));
  renderSongs();
}));

$('#search-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('#search-input').value.trim();
  $('#search-input').blur();
  const box = $('#songs-content');
  if (!q) return renderSongs();
  if (!getApiBase()) { box.innerHTML = ''; box.append(noApiBox()); return; }
  $('#songs-seg').classList.add('hidden');
  box.innerHTML = '<div class="spinner-line">Ищу…</div>';
  try {
    const res = await searchSongs(q);
    box.innerHTML = '';
    if (!res.length) box.innerHTML = '<div class="spinner-line">Ничего не нашлось</div>';
    res.forEach((s) => box.append(songRow(s, (s.tracks || []).slice(0, 3).join(', '))));
  } catch (err) {
    box.innerHTML = `<div class="note-box"><b>Не получилось найти.</b><br>${esc(err.message)}<br>Проверьте адрес воркера в настройках.</div>`;
  }
});
$('#search-input').addEventListener('input', (e) => { if (!e.target.value) renderSongs(); });

function openSettings() {
  openSheet('Настройки', (body) => {
    body.innerHTML = `<div class="label" style="margin-top:0">Адрес воркера Cloudflare — через него идёт поиск Songsterr</div>
      <input id="api-input" class="field" type="url" inputmode="url" placeholder="https://guitar-proxy.xxx.workers.dev" value="${esc(getApiBase())}">
      <button class="primary" id="api-save">Сохранить</button>
      <button class="ghost" id="hist-clear">Очистить недавние</button>`;
    $('#api-save', body).onclick = () => { setApiBase($('#api-input', body).value); closeSheet(); toast('Сохранено'); renderSongs(); similarCache = {}; };
    $('#hist-clear', body).onclick = () => { history.clear(); closeSheet(); renderSongs(); };
  });
}
$('#btn-settings').onclick = openSettings;

$('#file-input').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const name = f.name.replace(/\.[^.]+$/, '');
  if (/\.tex$/i.test(f.name)) return loadTex(await f.text(), { title: name, artist: 'Файл alphaTex' });
  loadScore(new Uint8Array(await f.arrayBuffer()), { id: null, title: name, artist: 'Свой файл' });
});

async function openSong(song) {
  showView('player');
  ensureApi();
  showLoader('Загружаю табулатуру…');
  try {
    const bundle = await fetchTab(song.id);
    bundle.title = bundle.title || song.title;
    bundle.artist = bundle.artist || song.artist;
    const tex = bundleToTex(bundle);
    history.add(song);
    loadTex(tex, song);
  } catch (err) {
    hideLoader();
    toast(err.message === 'NO_API' ? 'Сначала укажите адрес воркера в настройках' : 'Не удалось загрузить: ' + err.message, 4500);
  }
}

/* ================= ПЛЕЕР (alphaTab) ================= */
let api = null;
let playerReady = false;
let curSong = null;
let curScore = null;
let renderedTrack = null;
let totalMs = 0;
let seeking = false;
let viewMode = 'tab';
let muted = new Set();
let soloed = new Set();
let lastRiff = null;
let pick = { active: false, first: null };

const abs = (p) => new URL(p, location.href).href;
function paintRange(el) {
  const p = ((el.value - el.min) / (el.max - el.min)) * 100;
  el.style.setProperty('--p', p + '%');
}
document.addEventListener('input', (e) => { if (e.target.matches && e.target.matches('input.filled')) paintRange(e.target); });

/* --- звуки и микшер --- */
const SOUNDFONTS = {
  // живой Fender (сырой — в усилитель, чистый — запечённый), живой бас Yamaha и барабаны MuldjordKit поверх MuseScore
  amp: { name: 'Гитара + усилитель', file: 'vendor/alphatab/soundfont/MuseScore_General_Lite.sf3', overlay: ['vendor/alphatab/soundfont/EGuitar_Live.sf3', 'vendor/alphatab/soundfont/Bass_Live.sf3', 'vendor/alphatab/soundfont/Drums_Live.sf3?v=2'], amp: true },
  muse: { name: 'MuseScore General', file: 'vendor/alphatab/soundfont/MuseScore_General_Lite.sf3' },
  gu: { name: 'GeneralUser GS', file: 'vendor/alphatab/soundfont/GeneralUser-GS.sf2' },
};
let overlayApplied = 0; // сколько дополнительных наборов уже подгружено
let sfId = 'amp';
try { const v = localStorage.getItem('sfv3'); if (v && SOUNDFONTS[v]) sfId = v; } catch (e) {}
let mixMode = 'focus'; // focus | equal | minus
try { const v = localStorage.getItem('mixMode'); if (['focus', 'equal', 'minus'].includes(v)) mixMode = v; } catch (e) {}
let userVol = new Map(); // индекс дорожки -> 0..1 (ручная правка)

function autoVol(t, shownT) {
  if (mixMode === 'equal') return 1;
  if (t === shownT) return 1;
  if (t.isPercussion) return 0.7;
  const tun = t.staves[0] && t.staves[0].stringTuning.tunings.length;
  const bass = tun && tun <= 4 && t.staves[0].stringTuning.tunings.some((x) => x < 45);
  if (bass) return 0.75;
  return tun ? 0.3 : 0.3;
}
function applyMix() {
  if (!api || !curScore) return;
  const shownT = renderedTrack;
  curScore.tracks.forEach((t, i) => {
    const v = userVol.has(i) ? userVol.get(i) : autoVol(t, shownT);
    api.changeTrackVolume([t], v);
    const mute = muted.has(i) || (mixMode === 'minus' && t === shownT) || (typeof together !== 'undefined' && together.on && t === shownT);
    api.changeTrackMute([t], mute);
  });
}
function isAmpTrack(t) {
  const pr = t.playbackInfo ? t.playbackInfo.program : -1;
  return !t.isPercussion && pr >= 28 && pr <= 31;
}
// Гитары → левый канал (идут через усилитель), остальное → правый. Выполняется до генерации MIDI.
function routeScore(score) {
  score.tracks.forEach((t) => { t.playbackInfo.balance = AMP.installed ? (isAmpTrack(t) ? 0 : 16) : 8; });
}
function setSoundfont(id) {
  if (!SOUNDFONTS[id] || id === sfId || !api) return;
  sfId = id;
  try { localStorage.setItem('sfv3', id); } catch (e) {}
  playerReady = false;
  overlayApplied = 0;
  $('#btn-play').disabled = true;
  toast('Загружаю звук: ' + SOUNDFONTS[id].name + '…', 4000);
  api.loadSoundFont(abs(SOUNDFONTS[id].file), false);
}
const PLAY_SVG = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
const PAUSE_SVG = '<svg viewBox="0 0 24 24"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>';
$('#btn-play').innerHTML = PLAY_SVG;

function showLoader(text) {
  $('#loader-text').textContent = text || 'Загрузка…';
  $('#loader').classList.remove('hidden');
  $('#empty-player').classList.add('hidden');
}
function hideLoader() { $('#loader').classList.add('hidden'); }

function ensureApi() {
  if (api) return api;
  if (!window.alphaTab) { toast('Не загрузился плеер табов'); return null; }
  const A = window.alphaTab;
  api = window.__api = new A.AlphaTabApi($('#at'), {
    core: { fontDirectory: abs('vendor/alphatab/font/'), useWorkers: true },
    display: {
      layoutMode: A.LayoutMode.Page,
      staveProfile: A.StaveProfile.Tab,
      scale: 0.9,
      resources: {
        staffLineColor: 'rgba(242,243,245,0.28)',
        barSeparatorColor: 'rgba(242,243,245,0.45)',
        mainGlyphColor: '#F2F3F5',
        secondaryGlyphColor: 'rgba(242,243,245,0.45)',
        scoreInfoColor: '#8E9199',
        barNumberColor: 'rgba(200,242,90,0.85)',
      },
    },
    player: {
      enablePlayer: true,
      enableCursor: true,
      enableAnimatedBeatCursor: true,
      soundFont: abs(SOUNDFONTS[sfId].file),
      scrollElement: $('#viewport'),
      scrollOffsetY: -40,
    },
  });

  api.error.on((e) => {
    hideLoader();
    console.error('alphaTab', e, e && (e.inner || e.cause));
    const inner = e && (e.inner || e.cause);
    const why = inner && inner.semanticDiagnostics ? ['lexerDiagnostics', 'parserDiagnostics', 'semanticDiagnostics'].flatMap((k) => (inner[k] && inner[k].items) || []).map((d) => d.message)[0] : '';
    toast('Ошибка: ' + (e && e.message ? e.message : e) + (why ? ' — ' + why : ''), 6000);
  });
  api.scoreLoaded.on((score) => {
    curScore = score;
    muted = new Set();
    soloed = new Set();
    userVol = new Map();
    routeScore(score);
    let idx = score.tracks.findIndex((t) => !t.isPercussion && t.staves[0] && t.staves[0].stringTuning.tunings.length > 0);
    // у соло и мелодии сразу показываем их дорожку
    if (curSong && curSong.riff && curSong.riff.leadMode) {
      const li = score.tracks.findIndex((t) => t.name === 'Lead' || t.name === 'Melody');
      if (li >= 0) idx = li;
    }
    const want = idx >= 0 ? idx : 0;
    renderedTrack = score.tracks[want];
    updateHeader();
    setTimeout(() => {
      if (api.score !== score) return;
      if (api.tracks.length !== 1 || api.tracks[0] !== score.tracks[want]) api.renderTracks([score.tracks[want]]);
      updateRouting();
      applyMix();
      hw.setTrack(renderedTrack);
      hw.position(0, score.tempo || 120, false, true, score.tempo || 120);
    }, 0);
  });
  api.renderFinished.on(() => hideLoader());
  api.soundFontLoad.on((e) => {
    if (!playerReady && e.total && e.loaded === 0) toast('Загружаю звуки гитары…');
  });
  api.playerReady.on(() => {
    // дополнительные наборы (живая гитара, живые барабаны) — добавляем поверх основного, каждый один раз;
    // у них разные инструменты, поэтому порядок загрузки неважен
    const ov = [].concat(SOUNDFONTS[sfId].overlay || []);
    while (overlayApplied < ov.length) api.loadSoundFont(abs(ov[overlayApplied++]), true);
    playerReady = true;
    $('#btn-play').disabled = false;
    updateRouting();
    applyMix();
    toast('Звуки готовы — можно играть', 1800);
  });
  api.playerStateChanged.on((e) => {
    $('#btn-play').innerHTML = e.state === 1 ? PAUSE_SVG : PLAY_SVG;
    hw.position(api.tickPosition, hwTempo, e.state === 1, false);
  });
  api.playerPositionChanged.on((e) => {
    totalMs = e.endTime;
    $('#t-cur').textContent = fmtTime(e.currentTime);
    $('#t-end').textContent = fmtTime(e.endTime);
    if (!seeking && e.endTime) { $('#seek').value = Math.round((e.currentTime / e.endTime) * 1000); paintRange($('#seek')); }
    trainerOnPosition(e);
    hwTempo = e.modifiedTempo || hwTempo;
    if (renderedTrack) hw.setTrack(renderedTrack);
    hw.position(e.currentTick, hwTempo, api.playerState === 1, e.isSeek, e.originalTempo);
  });
  api.beatMouseUp.on((beat) => { if (beat && pick.active) onPickBar(beat); });
  if (api.playerFinished) api.playerFinished.on(() => {
    if (!together.on) return;
    if (together.open) { judge(together.open, false); together.open = null; }
    const had = together.hits + together.misses;
    stopTogether();
    if (had) showResults(false);
  });
  return api;
}

function loadScore(data, meta, alreadyInPlayer) {
  stopPractice();
  stopTogether();
  if (!alreadyInPlayer) showView('player');
  if (!ensureApi()) return;
  curSong = meta;
  lastRiff = meta.riff || null;
  $('#chip-dice').classList.toggle('hidden', !lastRiff);
  $('#chip-vary').classList.toggle('hidden', !(lastRiff && lastRiff.ai));
  syncLeadChips();
  clearLoop();
  showLoader('Рисую табы…');
  $('#seek').value = 0;
  const ok = api.load(data);
  if (ok === false) { hideLoader(); toast('Не удалось прочитать файл', 4000); }
  updateFav();
}

function loadTex(tex, meta) {
  stopPractice();
  stopTogether();
  showView('player');
  if (!ensureApi()) return;
  curSong = meta;
  lastRiff = meta.riff || null;
  $('#chip-dice').classList.toggle('hidden', !lastRiff);
  $('#chip-vary').classList.toggle('hidden', !(lastRiff && lastRiff.ai));
  syncLeadChips();
  clearLoop();
  showLoader('Рисую табы…');
  $('#seek').value = 0;
  // битые места в табе не должны ломать всю песню: чиним заранее
  let fix = { tex };
  try { fix = repairTex(tex, window.alphaTab); } catch (e) { console.warn('texfix', e); }
  if (fix.notes && fix.notes.length) console.warn('alphaTex: починил', fix.fixedBars, 'тактов', fix.notes, { original: tex });
  if (fix.failed) window.__badTex = tex;
  else if (fix.fixedBars) setTimeout(() => toast(`В табе ${fix.fixedBars} ${fix.fixedBars === 1 ? 'битый такт' : 'битых такта(ов)'} — заменил паузами`, 3500), 600);
  api.tex(fix.tex);
  updateFav();
}

function updateHeader() {
  if (!curSong) return;
  const s = curScore;
  $('#song-title').textContent = (s && s.title) || curSong.title || 'Без названия';
  const parts = [];
  const artist = (s && s.artist) || curSong.artist;
  if (artist) parts.push(artist);
  if (s && s.tempo) parts.push(Math.round(s.tempo) + ' BPM');
  const st = renderedTrack && renderedTrack.staves[0] && renderedTrack.staves[0].stringTuning.tunings;
  if (st && st.length) parts.push(matchTuning([...st].reverse()) || 'свой строй');
  $('#song-sub').textContent = parts.join(' · ');
}

function updateFav() {
  const on = curSong && curSong.id && favorites.has(curSong.id);
  $('#btn-fav').classList.toggle('on', !!on);
  $('#btn-fav').style.visibility = curSong && curSong.id ? 'visible' : 'hidden';
}
$('#btn-fav').onclick = () => {
  if (!curSong || !curSong.id) return;
  const added = favorites.toggle(curSong);
  updateFav();
  toast(added ? 'Добавлено в избранное' : 'Убрано из избранного');
};

$('#btn-play').onclick = () => { if (practice.on) stopPractice(); if (api) api.playPause(); };
$('#btn-stop').addEventListener('click', () => { if (together.on) stopTogether(true); });
$('#btn-stop').onclick = () => api && api.stop();
const seekEl = $('#seek');
['pointerdown', 'touchstart'].forEach((ev) => seekEl.addEventListener(ev, () => (seeking = true), { passive: true }));
['pointerup', 'touchend', 'change'].forEach((ev) => seekEl.addEventListener(ev, () => (seeking = false)));
seekEl.addEventListener('input', () => {
  paintRange(seekEl);
  if (!api || !totalMs) return;
  api.timePosition = (seekEl.value / 1000) * totalMs;
  $('#t-cur').textContent = fmtTime((seekEl.value / 1000) * totalMs);
});

$$('#speed-chips button').forEach((b) =>
  b.addEventListener('click', () => {
    stopTrainer('Тренер выключен — скорость вручную');
    $$('#speed-chips button').forEach((x) => x.classList.toggle('on', x === b));
    if (api) api.playbackSpeed = Number(b.dataset.v);
  })
);
$('#chip-metro').onclick = (e) => {
  const on = !e.currentTarget.classList.contains('on');
  e.currentTarget.classList.toggle('on', on);
  if (api) api.metronomeVolume = on ? 1 : 0;
};
$('#chip-count').onclick = (e) => {
  const on = !e.currentTarget.classList.contains('on');
  e.currentTarget.classList.toggle('on', on);
  if (api) api.countInVolume = on ? 1 : 0;
};
$('#chip-view').onclick = (e) => {
  if (!api) return;
  viewMode = viewMode === 'tab' ? 'scoretab' : 'tab';
  $('span', e.currentTarget).textContent = viewMode === 'tab' ? 'Табы' : 'Ноты + табы';
  api.settings.display.staveProfile = viewMode === 'tab' ? window.alphaTab.StaveProfile.Tab : window.alphaTab.StaveProfile.ScoreTab;
  api.updateSettings();
  api.render();
};

/* Цикл по тактам: нажать цикл, затем первый и последний такт */
function barRange(mb) { return { startTick: mb.start, endTick: mb.start + mb.calculateDuration() }; }
function onPickBar(beat) {
  const mb = beat.voice.bar.masterBar;
  if (!pick.first) {
    pick.first = mb;
    api.playbackRange = barRange(mb);
    api.isLooping = true;
    toast('Теперь нажмите последний такт фрагмента (или начните играть)', 3500);
  } else {
    const a = pick.first.index <= mb.index ? pick.first : mb;
    const b = pick.first.index <= mb.index ? mb : pick.first;
    api.playbackRange = { startTick: a.start, endTick: b.start + b.calculateDuration() };
    api.isLooping = true;
    pick = { active: false, first: null };
    $('#btn-loop').classList.add('on');
    toast('Фрагмент зациклен');
  }
}
function clearLoop() {
  stopTrainer();
  pick = { active: false, first: null };
  if (api) { api.playbackRange = null; api.isLooping = false; }
  $('#btn-loop').classList.remove('on');
}
$('#btn-loop').onclick = () => {
  if (!api || !curScore) return;
  if (pick.active || $('#btn-loop').classList.contains('on')) {
    clearLoop();
    toast('Цикл выключен');
  } else {
    pick = { active: true, first: null };
    $('#btn-loop').classList.add('on');
    toast('Нажмите на первый такт фрагмента', 3500);
  }
};

/* ---------- Тренер скорости ----------
   Фрагмент (или вся песня) крутится по кругу, темп сам растёт: старт → +шаг каждые N кругов → цель. */
const trainer = { on: false, start: 60, step: 5, target: 100, every: 1, laps: 0, speed: 1, lastT: 0 };
Object.assign(trainer, store.get('trainer', {}), { on: false });
function setSpeedUi(v) { $$('#speed-chips button').forEach((x) => x.classList.toggle('on', Math.abs(Number(x.dataset.v) - v) < 0.001)); }
function trainerLabel() {
  const c = $('#chip-trainer');
  c.textContent = trainer.on ? `Тренер · ${Math.round(trainer.speed * 100)}%` : 'Тренер';
  c.classList.toggle('on', trainer.on);
}
function stopTrainer(msg) {
  if (!trainer.on) return;
  trainer.on = false;
  trainerLabel();
  if (msg) toast(msg);
}
function startTrainer() {
  if (!api || !curScore) return toast('Сначала открой песню');
  trainer.on = true; trainer.laps = 0; trainer.lastT = 0;
  trainer.speed = trainer.start / 100;
  store.set('trainer', { start: trainer.start, step: trainer.step, target: trainer.target, every: trainer.every });
  api.playbackSpeed = trainer.speed;
  setSpeedUi(trainer.speed);
  api.isLooping = true; // фрагмент не выбран — по кругу вся песня
  trainerLabel();
  api.stop();
  setTimeout(() => api.play(), 150);
  toast(`Старт ${trainer.start}%, +${trainer.step}% каждые ${trainer.every} ${trainer.every === 1 ? 'круг' : trainer.every < 5 ? 'круга' : 'кругов'}`, 2600);
}
function trainerOnPosition(e) {
  if (!trainer.on) return;
  const t = e.currentTime;
  // время прыгнуло назад во время игры — значит, начался новый круг
  if (!seeking && api.playerState === 1 && t < trainer.lastT - 300) {
    trainer.laps++;
    const goal = trainer.target / 100;
    if (trainer.laps % trainer.every === 0 && trainer.speed < goal - 1e-6) {
      trainer.speed = Math.min(goal, Math.round((trainer.speed + trainer.step / 100) * 100) / 100);
      api.playbackSpeed = trainer.speed;
      setSpeedUi(trainer.speed);
      trainerLabel();
      toast(trainer.speed >= goal - 1e-6 ? `Цель ${trainer.target}% — держим темп` : `Темп ${Math.round(trainer.speed * 100)}%`, 1400);
    }
  }
  trainer.lastT = t;
}
$('#btn-stop').addEventListener('click', () => { trainer.lastT = 0; });
$('#chip-trainer').onclick = () => {
  if (!api || !curScore) return toast('Сначала открой песню');
  openSheet('Тренер скорости', (body) => {
    const hint = document.createElement('div');
    hint.className = 'mixhint';
    const looped = $('#btn-loop').classList.contains('on') && api.playbackRange;
    hint.textContent = looped
      ? 'Крутится выбранный фрагмент. Темп растёт сам после каждого круга.'
      : 'Фрагмент не выбран — по кругу пойдёт вся песня. Чтобы тренировать кусок, сначала поставь цикл (кнопка со стрелками → первый и последний такт).';
    body.append(hint);
    const knob = (label, key, min, max, step, fmt) => {
      const r = document.createElement('div'); r.className = 'knob';
      r.innerHTML = `<span>${label}</span><input class="filled" type="range" min="${min}" max="${max}" step="${step}" value="${trainer[key]}" aria-label="${label}"><output></output>`;
      const inp = $('input', r), out = $('output', r);
      const show = () => { out.textContent = fmt(Number(inp.value)); paintRange(inp); };
      show();
      inp.oninput = () => { trainer[key] = Number(inp.value); show(); };
      body.append(r);
    };
    knob('Старт', 'start', 30, 100, 5, (v) => v + '%');
    knob('Шаг', 'step', 1, 15, 1, (v) => '+' + v + '%');
    knob('Цель', 'target', 50, 150, 5, (v) => v + '%');
    knob('Каждые', 'every', 1, 8, 1, (v) => v + ' кр.');
    const go = document.createElement('button');
    go.className = 'primary big';
    go.style.marginTop = '16px';
    go.textContent = trainer.on ? 'Остановить тренер' : 'Запустить';
    go.onclick = () => {
      closeSheet();
      if (trainer.on) { stopTrainer('Тренер остановлен'); api.pause(); return; }
      if (trainer.target < trainer.start) trainer.target = trainer.start;
      startTrainer();
    };
    body.append(go);
  });
};

/* ---------- Лента-гриф ---------- */
const hw = createHighway($('#highway canvas'), { speed: store.get('hwSpeed', 1), onSpeed: (i, name) => { store.set('hwSpeed', i); toast('Скорость ленты: ' + name, 1200); } });
let hwTempo = 120;
function setHighway(on) {
  store.set('hw', on);
  $('#highway').classList.toggle('hidden', !on);
  $('#chip-hw').classList.toggle('on', on);
  $$('#view-seg button').forEach((b) => b.classList.toggle('on', (b.dataset.v === 'lane') === on));
  $('#stage').classList.toggle('lane', on);
  if (on && renderedTrack) hw.setTrack(renderedTrack);
  hw.show(on);
}
$('#chip-hw').onclick = () => setHighway(!hw.on);
$$('#view-seg button').forEach((b) => b.addEventListener('click', () => setHighway(b.dataset.v === 'lane')));
setHighway(store.get('hw', true));

/* ---------- Режим «Жди меня» ----------
   Курсор стоит на ноте, пока она не прозвучит в микрофон (или во вход USB-процессора), потом идёт дальше.
   Если стоит цикл — проходится только выбранный фрагмент, по кругу. */
const practice = { on: false, steps: [], i: 0, miss: 0, lapMiss: 0, laps: 0, det: null, matcher: null, muteUntil: 0, flashT: 0, track: null };

async function startPractice() {
  if (!api || !curScore || !renderedTrack) return toast('Сначала открой песню');
  stopTogether();
  if (renderedTrack.isPercussion) return toast('Выбери гитарную или басовую дорожку (кнопка «Дорожки»)');
  const steps = buildSteps(renderedTrack, api.playbackRange);
  if (!steps.length) return toast('На этой дорожке нет нот');
  stopTrainer();
  api.pause();
  if (tuner.listening) stopListening();
  const det = new PitchDetector({ onFrame: onPracticeFrame });
  try {
    await det.start(store.get('micId', ''));
  } catch (e) {
    toast(window.isSecureContext ? 'Нет доступа к микрофону. Разрешите его в настройках браузера или Telegram' : 'Для микрофона нужен https', 4500);
    return;
  }
  Object.assign(practice, { on: true, steps, det, matcher: makeMatcher(det.sampleRate), miss: 0, lapMiss: 0, laps: 0, track: renderedTrack, muteUntil: performance.now() + 400 });
  // начинаем с ноты под курсором (или с начала фрагмента)
  const t = api.tickPosition || 0;
  let i = steps.findIndex((s) => s.tick >= t - 5);
  if (i < 0) i = 0;
  $('#practice').classList.remove('hidden');
  $('#chip-wait').classList.add('on');
  hw.clearMarks();
  goStep(i);
  toast(api.playbackRange ? 'Играй ноты фрагмента — жду каждую' : 'Играй ноты по порядку — жду каждую. Для куска поставь цикл', 3000);
}

function stopPractice() {
  if (!practice.on) return;
  practice.on = false;
  if (practice.det) practice.det.stop();
  practice.det = null;
  $('#practice').classList.add('hidden');
  $('#chip-wait').classList.remove('on');
  hw.stopWait();
}

function goStep(i) {
  const n = practice.steps.length;
  if (i >= n) {
    practice.laps++;
    toast(practice.lapMiss ? `Круг пройден! Ошибок: ${practice.lapMiss}` : 'Круг пройден без ошибок 🔥', 2600);
    practice.lapMiss = 0;
    i = 0;
    hw.clearMarks();
  }
  if (i < 0) i = 0;
  practice.i = i;
  const st = practice.steps[i];
  api.tickPosition = st.tick; // курсор встаёт на ноту
  hw.wait(st.tick);
  if (api.scrollToCursor) try { api.scrollToCursor(); } catch (e) {}
  practice.matcher.setTarget(st.notes.map((x) => x.midi), performance.now());
  const lab = stepLabel(st);
  $('#pr-note').textContent = lab.big;
  $('#pr-pos').textContent = lab.small;
  $('#pr-count').textContent = `${i + 1} / ${n} · такт ${st.bar + 1}` + (practice.miss ? ` · ошибок ${practice.miss}` : '');
}

function flash(kind) {
  const el = $('#practice');
  el.classList.remove('hit', 'miss');
  void el.offsetWidth;
  el.classList.add(kind);
  clearTimeout(practice.flashT);
  practice.flashT = setTimeout(() => el.classList.remove(kind), kind === 'hit' ? 260 : 700);
}

let prUiT = 0;
function onPracticeFrame(buf) {
  if (!practice.on) return;
  // сменили дорожку — пересобираем ноты
  if (practice.track !== renderedTrack) {
    practice.track = renderedTrack;
    practice.steps = buildSteps(renderedTrack, api.playbackRange);
    if (!practice.steps.length) { stopPractice(); return toast('На этой дорожке нет нот'); }
    goStep(0);
  }
  const now = performance.now();
  if (now < practice.muteUntil) return; // звучит «Послушать» — не принимаем его за игру
  const r = practice.matcher.frame(buf, now);
  if (now - prUiT > 90) {
    prUiT = now;
    $('#pr-level').style.width = Math.round(r.level * 100) + '%';
    $('#pr-heard').textContent = r.heard != null ? midiName(r.heard) : '—';
  }
  if (r.miss) { practice.miss++; practice.lapMiss++; flash('miss'); $('#pr-count').textContent = $('#pr-count').textContent.replace(/ · ошибок \d+$/, '') + ` · ошибок ${practice.miss}`; }
  if (r.miss) hw.mark(practice.steps[practice.i].tick, 'miss');
  if (r.hit) { flash('hit'); hw.mark(practice.steps[practice.i].tick, 'hit'); goStep(practice.i + 1); }
}

$('#chip-wait').onclick = () => (practice.on ? stopPractice() : startPractice());
$('#pr-close').onclick = () => stopPractice();
$('#pr-skip').onclick = () => { if (practice.on) { hw.mark(practice.steps[practice.i].tick, 'miss'); goStep(practice.i + 1); } };
$('#pr-prev').onclick = () => practice.on && goStep(Math.max(0, practice.i - 1));
$('#pr-hear').onclick = () => {
  if (!practice.on || !api) return;
  const st = practice.steps[practice.i];
  practice.muteUntil = performance.now() + 1600;
  try { api.playBeat(st.beat); } catch (e) {}
  setTimeout(() => practice.on && practice.matcher.setTarget(st.notes.map((x) => x.midi), performance.now()), 1600);
};
$('#pr-input').onclick = () => openInputs();
document.addEventListener('visibilitychange', () => { if (document.hidden) stopPractice(); });

// Выбор входа: микрофон телефона, USB-процессор, звуковая карта. Запоминается и для тюнера.
async function openInputs() {
  let list = [];
  try { list = await listInputs(); } catch (e) {}
  const cur = store.get('micId', '');
  openSheet('Вход звука', (body) => {
    const hint = document.createElement('div');
    hint.className = 'mixhint';
    hint.textContent = 'Если у процессора есть USB, подключи его к телефону (через OTG) или к компьютеру — он появится здесь как вход, и ноты будут ловиться идеально. Без него слушает микрофон: играй ближе к телефону.';
    body.append(hint);
    const box = document.createElement('div');
    box.className = 'input-list';
    const add = (id, name) => {
      const b = document.createElement('button');
      b.textContent = name;
      b.classList.toggle('on', id === cur);
      b.onclick = async () => {
        store.set('micId', id);
        closeSheet();
        if (practice.on && practice.det) {
          practice.det.stop();
          try { await practice.det.start(id); practice.matcher = makeMatcher(practice.det.sampleRate); goStep(practice.i); } catch (e) { toast('Не удалось открыть этот вход'); stopPractice(); }
        }
        toast('Вход: ' + name);
      };
      box.append(b);
    };
    add('', 'По умолчанию');
    list.forEach((d, k) => d.deviceId && d.deviceId !== 'default' && add(d.deviceId, d.label || `Вход ${k + 1}`));
    body.append(box);
    const lat = document.createElement('div');
    lat.className = 'knob';
    lat.style.marginTop = '14px';
    lat.innerHTML = `<span>Задержка</span><input class="filled" type="range" min="0" max="400" step="10" value="${store.get('latency', 100)}" aria-label="Задержка звука"><output></output>`;
    const li = $('input', lat), lo = $('output', lat);
    const showLat = () => { lo.textContent = li.value; paintRange(li); };
    showLat();
    li.oninput = () => { store.set('latency', Number(li.value)); showLat(); };
    const lh = document.createElement('div');
    lh.className = 'mixhint';
    lh.textContent = 'Для «Играй вместе»: на сколько миллисекунд звук доходит до микрофона позже. Если точные ноты засчитываются как промах «рано» — уменьши, «поздно» — увеличь. Bluetooth-наушники — 200–300.';
    body.append(lat, lh);
  });
}

/* ---------- Режим «Играй вместе» ----------
   Песня идёт в своём темпе, показанная дорожка заглушена (её играешь ты), каждая нота проверяется в своём окне
   времени с поправкой на задержку. Итог: точность, лучшая серия и самые трудные такты. */
const together = { on: false, steps: [], next: 0, open: null, hits: 0, misses: 0, streak: 0, best: 0, barMiss: new Map(), det: null, matcher: null, lastTick: 0 };
const WIN_BEFORE = 160, WIN_AFTER = 380; // мс до и после ноты, когда удар засчитывается

async function startTogether() {
  if (!api || !curScore || !renderedTrack) return toast('Сначала открой песню');
  if (!playerReady) return toast('Звуки ещё грузятся — секунду');
  if (renderedTrack.isPercussion) return toast('Выбери гитарную или басовую дорожку (кнопка «Дорожки»)');
  const steps = buildSteps(renderedTrack, api.playbackRange);
  if (!steps.length) return toast('На этой дорожке нет нот');
  stopPractice();
  stopTrainer();
  if (tuner.listening) stopListening();
  const det = new PitchDetector({ onFrame: onTogetherFrame, interval: 25 });
  try { await det.start(store.get('micId', '')); }
  catch (e) { return toast('Нет доступа к микрофону. Разрешите его в настройках браузера или Telegram', 4500); }
  Object.assign(together, { on: true, steps, det, matcher: makeMatcher(det.sampleRate, { refractory: 90, needFrames: 1 }) });
  resetRound();
  const el = $('#practice');
  el.classList.remove('hidden'); el.classList.add('together');
  $('#pr-label').textContent = 'Точность';
  $('#chip-together').classList.add('on');
  hw.clearMarks();
  applyMix(); // заглушить свою дорожку
  api.stop();
  if (api.playbackRange) api.tickPosition = api.playbackRange.startTick;
  setTimeout(() => together.on && api.play(), 250);
  toast('Играй вместе с песней. Твоя дорожка заглушена — играешь её ты', 3000);
}

function resetRound() {
  Object.assign(together, { next: 0, open: null, hits: 0, misses: 0, streak: 0, best: 0, barMiss: new Map(), lastTick: 0 });
  renderTogether();
}

function stopTogether(silent) {
  if (!together.on) return;
  together.on = false;
  if (together.det) together.det.stop();
  together.det = null;
  const el = $('#practice');
  el.classList.add('hidden'); el.classList.remove('together');
  $('#pr-label').textContent = 'Сыграй';
  $('#chip-together').classList.remove('on');
  if (api) { api.pause(); applyMix(); }
}

function renderTogether() {
  const done = together.hits + together.misses;
  $('#pr-note').textContent = done ? Math.round((100 * together.hits) / done) + '%' : '—';
  $('#pr-pos').innerHTML = `серия <span class="pr-streak">${together.streak}</span> · лучшая ${together.best}`;
  $('#pr-count').textContent = `попал ${together.hits} из ${done} · всего нот ${together.steps.length}`;
}

function judge(step, ok) {
  if (window.__tgLog) window.__tgLog.push(['JUDGE', step.tick, step.notes.map((x) => x.midi).join('+'), ok ? 'HIT' : 'miss']);
  if (ok) {
    together.hits++; together.streak++; together.best = Math.max(together.best, together.streak);
    hw.mark(step.tick, 'hit'); flash('hit');
  } else {
    together.misses++; together.streak = 0;
    together.barMiss.set(step.bar, (together.barMiss.get(step.bar) || 0) + 1);
    hw.mark(step.tick, 'miss');
  }
  renderTogether();
}

let tgUiT = 0;
function onTogetherFrame(buf) {
  if (!together.on || !api) return;
  const now = performance.now();
  const playing = api.playerState === 1;
  const rate = hw.tickRate(); // тиков в мс
  const tickNow = hw.tick();
  // круг цикла закончился (время прыгнуло назад) — итог круга
  if (playing && tickNow < together.lastTick - 960) {
    if (together.open) { judge(together.open, false); together.open = null; }
    showResults(true);
    resetRound();
    hw.clearMarks();
  }
  together.lastTick = tickNow;
  const r = together.matcher.frame(buf, now);
  if (window.__tgLog) window.__tgLog.push([Math.round(tickNow), playing ? 1 : 0, r.heard != null ? Math.round(r.heard) : null, r.hit ? 1 : 0, Math.round(r.level * 100)]);
  if (now - tgUiT > 90) { tgUiT = now; $('#pr-level').style.width = Math.round(r.level * 100) + '%'; $('#pr-heard').textContent = r.heard != null ? midiName(r.heard) : '—'; }
  if (!playing || !rate) return;
  // что сейчас должно звучать у тебя, с поправкой на задержку
  const t = tickNow - store.get('latency', 100) * rate;
  const before = WIN_BEFORE * rate, after = WIN_AFTER * rate;
  const S = together.steps;
  // при перемотке вперёд пропущенные ноты не считаем
  while (together.next < S.length && S[together.next].tick < t - after * 2 && !together.open) together.next++;
  if (together.open && t > together.open.tick + after) { judge(together.open, false); together.open = null; }
  while (together.next < S.length && t >= S[together.next].tick - before) {
    if (together.open) judge(together.open, false);
    together.open = S[together.next++];
    together.matcher.setTarget(together.open.notes.map((x) => x.midi), now);
  }
  if (r.hit && together.open) { judge(together.open, true); together.open = null; }
}

function showResults(lap) {
  const done = together.hits + together.misses;
  if (!done) return;
  const acc = Math.round((100 * together.hits) / done);
  const hard = [...together.barMiss.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const best = together.best;
  openSheet(lap ? 'Круг пройден' : 'Итог', (body) => {
    const g = document.createElement('div');
    g.className = 'results';
    g.innerHTML = `<div><b>${acc}%</b><span>точность</span></div><div><b>${together.hits}</b><span>из ${done} нот</span></div><div><b>${best}</b><span>лучшая серия</span></div>`;
    body.append(g);
    if (hard.length) {
      const h = document.createElement('h3'); h.textContent = 'Где чаще мимо — погонять медленно:'; body.append(h);
      const box = document.createElement('div'); box.className = 'hard-bars';
      hard.forEach(([bar, n]) => {
        const b = document.createElement('button');
        b.innerHTML = `Такт ${bar + 1}<small>${n} ${n === 1 ? 'промах' : n < 5 ? 'промаха' : 'промахов'} → «Жди меня» на этом такте</small>`;
        b.onclick = () => {
          closeSheet();
          stopTogether(true);
          const mb = curScore.masterBars[bar];
          api.playbackRange = barRange(mb); api.isLooping = true;
          $('#btn-loop').classList.add('on');
          api.tickPosition = mb.start;
          setTimeout(startPractice, 200);
        };
        box.append(b);
      });
      body.append(box);
    } else {
      const p = document.createElement('div'); p.className = 'mixhint'; p.textContent = 'Ни одного промаха — можно поднять темп 🔥'; body.append(p);
    }
  });
}

$('#chip-together').onclick = () => (together.on ? stopTogether() : startTogether());
$('#pr-close').addEventListener('click', () => { if (together.on) { const had = together.hits + together.misses; stopTogether(); if (had) showResults(false); } });
document.addEventListener('visibilitychange', () => { if (document.hidden) stopTogether(); });

/* ---------- Шторка «Дорожки» ---------- */
const EYE = '<svg viewBox="0 0 24 24" class="ic"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.6"/></svg>';
function trackKind(t) {
  if (t.isPercussion) return 'ударные';
  const tun = t.staves[0] && t.staves[0].stringTuning.tunings;
  if (!tun || !tun.length) return 'другой инструмент';
  if (tun.length <= 5 && Math.min(...tun) < 40) return 'бас';
  const pr = t.playbackInfo.program;
  if (pr === 30 || pr === 31) return 'гитара, дисторшн';
  if (pr === 29) return 'гитара, овердрайв';
  if (pr === 28) return 'гитара, глушёная';
  if (pr === 24 || pr === 25) return 'акустика';
  return 'гитара, чистый';
}
$('#btn-tracks').onclick = () => {
  if (!api || !curScore) return toast('Сначала открой песню');
  openSheet('Дорожки', (body) => {
    const seg = document.createElement('div');
    seg.className = 'seg';
    const MODES = [['focus', 'Фокус'], ['equal', 'Поровну'], ['minus', 'Минус-один']];
    const HINTS = {
      focus: 'Дорожка на экране громче остальных, чтобы было слышно, что ты разбираешь.',
      equal: 'Все дорожки на одной громкости.',
      minus: 'Дорожка на экране молчит — играй её сам под остальных.',
    };
    const hint = document.createElement('div');
    hint.className = 'mixhint';
    hint.textContent = HINTS[mixMode];
    MODES.forEach(([id, label]) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.className = mixMode === id ? 'on' : '';
      b.onclick = () => {
        mixMode = id;
        try { localStorage.setItem('mixMode', id); } catch (e) {}
        userVol = new Map();
        $$('button', seg).forEach((x) => x.classList.toggle('on', x === b));
        hint.textContent = HINTS[id];
        applyMix();
        drawRows();
      };
      seg.append(b);
    });
    const list = document.createElement('div');
    const master = document.createElement('div');
    master.className = 'knob';
    master.style.marginTop = '10px';
    master.innerHTML = `<span>Общая</span><input class="filled" type="range" min="0" max="100" value="${Math.round(api.masterVolume * 100)}" aria-label="Общая громкость"><output>${Math.round(api.masterVolume * 100)}</output>`;
    const mIn = $('input', master);
    paintRange(mIn);
    mIn.oninput = () => { api.masterVolume = mIn.value / 100; $('output', master).textContent = mIn.value; };
    body.append(seg, hint, list, master);

    function drawRows() {
      list.innerHTML = '';
      curScore.tracks.forEach((t, i) => {
        const row = document.createElement('div');
        const shown = api.tracks.includes(t);
        row.className = 'trk' + (shown ? ' shown' : '');
        const silent = mixMode === 'minus' && shown;
        row.innerHTML = `<div class="n"><div>${esc(t.name || 'Дорожка ' + (i + 1))}</div><small>${trackKind(t)}${shown ? ' · на экране' : ''}${silent ? ' · молчит' : ''}</small></div>`;
        if (!t.isPercussion) {
          const show = document.createElement('button');
          show.className = 'mini' + (shown ? ' on' : '');
          show.innerHTML = EYE;
          show.setAttribute('aria-label', 'Показать табы этой дорожки');
          show.onclick = () => { renderedTrack = t; hw.setTrack(t); userVol = new Map(); api.renderTracks([t]); updateHeader(); applyMix(); drawRows(); };
          row.append(show);
        }
        const m = document.createElement('button');
        m.className = 'mini' + (muted.has(i) ? ' on' : '');
        m.textContent = 'M'; m.setAttribute('aria-label', 'Заглушить');
        m.onclick = () => { const on = !muted.has(i); on ? muted.add(i) : muted.delete(i); applyMix(); m.classList.toggle('on', on); };
        const so = document.createElement('button');
        so.className = 'mini' + (soloed.has(i) ? ' on' : '');
        so.textContent = 'S'; so.setAttribute('aria-label', 'Только эта дорожка');
        so.onclick = () => { const on = !soloed.has(i); on ? soloed.add(i) : soloed.delete(i); api.changeTrackSolo([t], on); so.classList.toggle('on', on); };
        row.append(m, so);
        const sl = document.createElement('input');
        sl.type = 'range'; sl.min = 0; sl.max = 100; sl.className = 'filled';
        sl.value = Math.round((userVol.has(i) ? userVol.get(i) : autoVol(t, renderedTrack)) * 100);
        sl.setAttribute('aria-label', 'Громкость дорожки');
        paintRange(sl);
        sl.oninput = () => { userVol.set(i, sl.value / 100); api.changeTrackVolume([t], sl.value / 100); };
        row.append(sl);
        list.append(row);
      });
    }
    drawRows();
  });
};

/* ---------- Усилитель: автоподбор под песню и память ---------- */
const AMP_NAMES = { dist: 'Дисторшн', od: 'Овердрайв', clean: 'Чистый' };
let ampAuto = null;      // что подобрал автомат для текущей песни
function songKey() { return curSong ? (curSong.id ? 's' + curSong.id : 't' + (curSong.title || '')) : null; }
function savedAmp() { const k = songKey(); const all = store.get('ampSongs', {}); return k ? all[k] : null; }
function saveSongAmp() {
  const k = songKey(); if (!k) return;
  const all = store.get('ampSongs', {});
  all[k] = { preset: AMP.preset, drive: AMP.drive, low: AMP.low, mid: AMP.mid, high: AMP.high };
  store.set('ampSongs', all);
}
function forgetSongAmp() { const k = songKey(); const all = store.get('ampSongs', {}); delete all[k]; store.set('ampSongs', all); }
function detectAmp(score) {
  const gtr = score.tracks.filter((t) => !t.isPercussion && t.staves[0] && t.staves[0].stringTuning.tunings.length >= 6);
  const progs = new Set(gtr.map((t) => t.playbackInfo.program));
  const low = Math.min(...gtr.map((t) => Math.min(...t.staves[0].stringTuning.tunings)), 40);
  const why = [];
  let preset = 'clean';
  if (progs.has(30) || progs.has(31)) { preset = 'dist'; why.push('в табе гитара с перегрузом'); }
  else if (progs.has(29)) { preset = 'od'; why.push('в табе гитара с овердрайвом'); }
  else if (progs.has(28)) { preset = 'dist'; why.push('в табе глушёная гитара'); }
  else why.push('в табе чистая гитара');
  let drive = preset === 'clean' ? 0.45 : 0.5;
  if (low <= 35) { drive = 0.72; why.push('7 струн / очень низкий строй'); if (preset === 'clean') preset = 'dist'; }
  else if (low <= 38) { drive = Math.max(drive, 0.64); why.push('пониженный строй'); }
  return { preset, drive, low: 0, mid: 0, high: 0, why: why.join(', ') };
}
function updateRouting() {
  const useAmp = !!(SOUNDFONTS[sfId].amp && AMP.installed);
  if (!curScore) { setAmp({ active: useAmp }); return; }
  ampAuto = detectAmp(curScore);
  const st = savedAmp() || ampAuto;
  setAmp({ active: useAmp, preset: st.preset, drive: st.drive, low: st.low || 0, mid: st.mid || 0, high: st.high || 0 });
}

$('#btn-sound').onclick = () => {
  if (!api) return toast('Сначала открой песню');
  openSheet('Звук', (body) => {
    const ampOn = SOUNDFONTS[sfId].amp && AMP.installed;
    if (ampOn) {
      const note = document.createElement('div');
      note.className = 'auto-note';
      const drawNote = () => {
        const mine = !!savedAmp();
        note.innerHTML = mine
          ? `<span><b>Твои настройки</b> для этой песни</span><button>Вернуть авто</button>`
          : `<span><b>Подобрано: ${AMP_NAMES[AMP.preset]}</b>${ampAuto ? ' — ' + esc(ampAuto.why) : ''}</span>`;
        const b = $('button', note);
        if (b) b.onclick = () => { forgetSongAmp(); updateRouting(); closeSheet(); $('#btn-sound').click(); };
      };
      drawNote();
      const h = document.createElement('h3'); h.textContent = 'Усилитель';
      const seg = document.createElement('div'); seg.className = 'seg';
      Object.entries(AMP_NAMES).forEach(([id, label]) => {
        const b = document.createElement('button');
        b.textContent = label; b.className = AMP.preset === id ? 'on' : '';
        b.onclick = () => { setAmp({ preset: id }); saveSongAmp(); drawNote(); $$('button', seg).forEach((x) => x.classList.toggle('on', x === b)); };
        seg.append(b);
      });
      body.append(note, h, seg);
      const knob = (label, key, min, max, step, toVal, fromVal, fmt) => {
        const r = document.createElement('div'); r.className = 'knob';
        r.innerHTML = `<span>${label}</span><input class="filled" type="range" min="${min}" max="${max}" step="${step}" value="${fromVal(AMP[key])}" aria-label="${label}"><output></output>`;
        const inp = $('input', r), out = $('output', r);
        const show = () => { out.textContent = fmt(Number(inp.value)); paintRange(inp); };
        show();
        inp.oninput = () => { setAmp({ [key]: toVal(Number(inp.value)) }); show(); };
        inp.onchange = () => { saveSongAmp(); drawNote(); };
        body.append(r);
      };
      const db = (v) => (v > 0 ? '+' : '') + v;
      knob('Драйв', 'drive', 0, 100, 1, (v) => v / 100, (v) => Math.round(v * 100), (v) => v);
      knob('Низ', 'low', -6, 6, 0.5, (v) => v, (v) => v, db);
      knob('Середина', 'mid', -6, 6, 0.5, (v) => v, (v) => v, db);
      knob('Верх', 'high', -6, 6, 0.5, (v) => v, (v) => v, db);
    }
    const h2 = document.createElement('h3'); h2.textContent = 'Набор звуков';
    body.append(h2);
    const SUBS = { amp: 'живая гитара через усилитель, остальное MuseScore', muse: 'общий набор инструментов', gu: 'запасной набор' };
    Object.entries(SOUNDFONTS).forEach(([id, f]) => {
      const b = document.createElement('button');
      b.className = 'opt' + (sfId === id ? ' on' : '');
      b.innerHTML = `<span>${esc(f.name)}<br><small>${SUBS[id] || ''}</small></span>${sfId === id ? '✓' : ''}`;
      b.onclick = () => { closeSheet(); setSoundfont(id); };
      body.append(b);
    });
  });
};

/* ================= РИФФ ================= */
// Два режима: «ИИ» учится на табах песен выбранного стиля, «Простой» — старый генератор (запасной, без интернета)
const riffState = {
  mode: store.get('riffMode', 'ai'),
  genre: 'numetal',
  style: { key: 'numetal', name: STYLES.numetal.name, artists: STYLES.numetal.artists, builtin: true },
  tempoAuto: true, tempo: 100, bars: 4, tuning: 'auto', drums: true,
  what: store.get('riffWhat', 'riff'), // рифф / рифф + соло / мелодия поверх риффа
};
const GEN_LABEL = { riff: 'Сочинить рифф', solo: 'Сочинить соло', melody: 'Сочинить мелодию' };
const genLabel = () => GEN_LABEL[riffState.mode === 'ai' ? riffState.what : 'riff'];
function setWhat(w) {
  riffState.what = w;
  store.set('riffWhat', w);
  $$('#riff-what button').forEach((x) => x.classList.toggle('on', x.dataset.v === w));
  if (!$('#btn-generate').disabled) $('#btn-generate').textContent = genLabel();
  updateAiStatus();
}
$$('#riff-what button').forEach((b) => (b.onclick = () => setWhat(b.dataset.v)));
const genresBox = $('#genres');
Object.entries(GENRES).forEach(([id, g]) => {
  const b = document.createElement('button');
  b.textContent = g.name;
  b.dataset.id = id;
  if (id === riffState.genre) b.className = 'on';
  b.onclick = () => {
    riffState.genre = id;
    const st = STYLES[id];
    riffState.style = { key: id, name: st ? st.name : g.name, artists: st ? st.artists : [], builtin: true };
    $('#style-input').value = '';
    $$('#genres button').forEach((x) => x.classList.toggle('on', x === b));
    updateAiStatus();
    loadSimilar();
  };
  genresBox.append(b);
});

// Свой стиль: жанр словами («грув», «пост-хардкор») или группы через запятую
$('#style-form').onsubmit = (e) => {
  e.preventDefault();
  const st = parseStyleQuery($('#style-input').value);
  if (!st) return;
  $('#style-input').blur();
  riffState.style = st;
  if (GENRES[st.key]) riffState.genre = st.key;
  $$('#genres button').forEach((x) => x.classList.toggle('on', x.dataset.id === st.key));
  if (riffState.mode !== 'ai') setRiffMode('ai');
  updateAiStatus();
  loadSimilar();
  toast(st.builtin ? `Стиль: ${st.name}` : `Учусь на: ${st.name}`);
};

function setRiffMode(m) {
  riffState.mode = m;
  store.set('riffMode', m);
  $$('#riff-mode button').forEach((x) => x.classList.toggle('on', x.dataset.v === m));
  $('#style-form').classList.toggle('hidden', m !== 'ai');
  $('#riff-what').classList.toggle('hidden', m !== 'ai');
  if (!$('#btn-generate').disabled) $('#btn-generate').textContent = genLabel();
  updateAiStatus();
}
$$('#riff-mode button').forEach((b) => (b.onclick = () => setRiffMode(b.dataset.v)));

const tempoEl = $('#tempo');
function syncTempoUi() {
  $('#tempo-auto').classList.toggle('on', riffState.tempoAuto);
  $('#tempo-val').textContent = riffState.tempoAuto ? 'авто' : riffState.tempo + ' BPM';
}
tempoEl.oninput = () => { riffState.tempo = Number(tempoEl.value); riffState.tempoAuto = false; syncTempoUi(); };
$('#tempo-auto').onclick = () => { riffState.tempoAuto = true; syncTempoUi(); };
$$('#bars-chips button').forEach((b) =>
  b.addEventListener('click', () => {
    riffState.bars = Number(b.dataset.v);
    $$('#bars-chips button').forEach((x) => x.classList.toggle('on', x === b));
  })
);
$('#riff-tuning').onclick = () =>
  pickTuning({
    title: 'Строй рифа',
    current: riffState.tuning,
    includeAuto: true,
    onPick: (id) => {
      riffState.tuning = id;
      $('#riff-tuning').textContent = id === 'auto' ? 'Как в жанре' : getTuning(id).name;
    },
  });
$('#riff-drums').onclick = (e) => {
  riffState.drums = !riffState.drums;
  e.currentTarget.classList.toggle('on', riffState.drums);
  e.currentTarget.textContent = riffState.drums ? 'Вкл' : 'Выкл';
};

/* --- модели: хранятся в телефоне, по одной на стиль --- */
const models = new Map();
const modelKey = (st) => 'riffai:' + st.key;
function getModel(st) {
  if (models.has(st.key)) return models.get(st.key);
  const m = store.get(modelKey(st), null);
  if (m && m.v === MODEL_VERSION) { models.set(st.key, m); return m; }
  return null;
}
function saveModel(st, m) {
  models.set(st.key, m);
  store.set(modelKey(st), m);
  // список обученных стилей, чтобы старые можно было чистить
  const list = store.get('riffaiList', []).filter((k) => k !== st.key);
  list.unshift(st.key);
  for (const old of list.slice(12)) try { localStorage.removeItem('riffai:' + old); } catch (e) {}
  store.set('riffaiList', list.slice(0, 12));
}

let training = null; // идёт обучение: { key, promise }
function setProgress(frac, text) {
  const bar = $('#train-progress');
  bar.classList.toggle('hidden', frac == null);
  if (frac != null) $('i', bar).style.width = Math.round(frac * 100) + '%';
  const btn = $('#btn-generate');
  btn.disabled = frac != null;
  btn.textContent = frac != null ? text : genLabel();
}

const hasLead = (m) => !!(m && m.lead && m.lead.v === LEAD_VERSION);
async function ensureModel(st, force, needLead) {
  if (!force) {
    const m = getModel(st);
    if (m && (!needLead || hasLead(m))) return m;
    if (m) return upgradeLead(st, m);
  }
  if (training && training.key === st.key) return training.promise;
  const promise = (async () => {
    try {
      setProgress(0.02, 'Ищу песни…');
      const songs = await collectSongs(st, { searchSongs, fetchTab }, (done, total, txt) => {
        setProgress(0.05 + 0.85 * (done / total), `Учусь: ${done}/${total}`);
        $('#ai-status').textContent = txt;
      });
      setProgress(0.95, 'Учусь…');
      const m = trainModel(songs, { key: st.key, name: st.name });
      m.lead = trainLead(songs);
      if (m.songs.length < 2 || !Object.keys(m.rhythms).length) throw new Error('Нашлось слишком мало подходящих табов. Попробуй другие группы.');
      saveModel(st, m);
      return m;
    } finally {
      training = null;
      setProgress(null);
      updateAiStatus();
      loadSimilar(); // показать, на чём учился ИИ
    }
  })();
  training = { key: st.key, promise };
  return promise;
}

// Модель, выученная до появления соло: дослушиваем те же песни и учим только соло и мелодии
async function upgradeLead(st, m) {
  if (training && training.key === st.key) return training.promise;
  const promise = (async () => {
    try {
      const list = m.songs.filter((s) => s.id);
      if (!list.length) throw new Error('Не нашёл песни модели — нажми «переобучить»');
      let done = 0;
      const songs = [];
      const queue = list.slice();
      setProgress(0.02, 'Учу соло…');
      const work = async () => {
        while (queue.length) {
          const s = queue.shift();
          try { songs.push(await fetchTab(s.id)); } catch (e) { /* пропускаем */ }
          done++;
          setProgress(0.05 + 0.9 * (done / list.length), `Учу соло: ${done}/${list.length}`);
          $('#ai-status').textContent = `${s.artist} — ${s.title}`;
        }
      };
      await Promise.all([work(), work(), work(), work()]);
      m.lead = trainLead(songs);
      saveModel(st, m);
      return m;
    } finally {
      training = null;
      setProgress(null);
      updateAiStatus();
    }
  })();
  training = { key: st.key, promise };
  return promise;
}

function updateAiStatus() {
  const box = $('#ai-status');
  if (riffState.mode !== 'ai') { box.textContent = 'Простой генератор: правила жанра, работает без интернета.'; return; }
  if (!getApiBase()) { box.innerHTML = 'Для ИИ нужен воркер Songsterr: подключи его на вкладке «Песни». Пока работает простой генератор.'; return; }
  if (training) return;
  const st = riffState.style;
  const m = getModel(st);
  if (m) {
    const d = new Date(m.at);
    const leadNote = riffState.what === 'riff' ? ''
      : hasLead(m) ? ` · соло-тактов: ${Math.round(m.lead.barsS)}, мелодий: ${Math.round(m.lead.barsM)}`
      : ' · для соло доучусь на тех же песнях (~минута)';
    box.innerHTML = `<b>${esc(st.name)}</b>: обучен на ${m.songs.length} песнях · ${d.toLocaleDateString('ru-RU')}${leadNote} · <button id="ai-retrain">переобучить</button>`;
    $('#ai-retrain').onclick = async () => {
      try { await ensureModel(st, true); toast('Модель обновлена'); } catch (e) { toast(e.message || 'Не получилось', 4000); }
    };
  } else {
    box.innerHTML = `<b>${esc(st.name)}</b>: при первом запуске скачаю ~20 песен этого стиля и выучу их риффы, соло и мелодии (около минуты, потом мгновенно).`;
  }
}

function riffOpts() {
  return {
    bars: riffState.bars,
    tempo: riffState.tempoAuto ? undefined : riffState.tempo,
    tuningNotes: riffState.tuning === 'auto' ? undefined : getTuning(riffState.tuning).notes,
    drums: riffState.drums,
    bass: riffState.drums,
  };
}

// простой (запасной) генератор
function makeRiff(seed) {
  return generateRiff({
    genre: riffState.genre,
    bars: riffState.bars,
    tempo: riffState.tempoAuto ? undefined : riffState.tempo,
    tuningId: riffState.tuning === 'auto' ? undefined : riffState.tuning,
    withDrums: riffState.drums,
    seed,
  });
}
function openRiff(r) {
  loadTex(r.tex, { id: null, title: r.title, artist: `${r.genre} · ${r.tempo} BPM · ${r.tuning}`, riff: r });
}
function openAiRiff(r, st) {
  const meta = { ...r, ai: true, styleKey: st.key, styleName: st.name, style: st };
  const what = r.leadMode === 'solo' ? ' · соло' : r.leadMode === 'melody' ? ' · мелодия' : '';
  loadTex(r.tex, { id: null, title: r.title, artist: `${st.name}${what} · ${r.tempo} BPM · ${tuningLabel(r.tuning)}`, riff: meta });
}
const withLead = (m, r, mode, opts) => (mode && mode !== 'riff' ? addLead(m, r, mode, opts, riffToTex) : r);
const modelOf = (r) => models.get(r.styleKey) || getModel(r.style);
function syncLeadChips() {
  const lead = lastRiff && lastRiff.ai && lastRiff.leadMode;
  $('#chip-lead').classList.toggle('hidden', !lead);
  if (lead) $('#chip-lead').textContent = lead === 'melody' ? 'Другая мелодия' : 'Другое соло';
  $('#chip-dice').textContent = lead ? 'Новый рифф' : 'Ещё рифф';
}

async function composeRiff() {
  const useAi = riffState.mode === 'ai' && getApiBase();
  if (!useAi) return openRiff(makeRiff());
  const st = riffState.style;
  try {
    const mode = riffState.what;
    const m = await ensureModel(st, false, mode !== 'riff');
    openAiRiff(withLead(m, aiRiff(m, riffOpts()), mode), st);
  } catch (e) {
    toast((e && e.message) || 'Не получилось обучиться', 4500);
  }
}
$('#btn-generate').onclick = composeRiff;

// «Ещё рифф» в плеере: тем же способом, каким сделан текущий
$('#chip-dice').onclick = () => {
  if (lastRiff && lastRiff.ai) {
    const m = modelOf(lastRiff);
    if (m) return openAiRiff(withLead(m, aiRiff(m, { ...lastRiff.opts, tempo: riffState.tempoAuto ? undefined : lastRiff.opts.tempo }), lastRiff.leadMode), lastRiff.style);
  }
  openRiff(makeRiff());
};
// «Вариация»: тот же рифф, но развитый
$('#chip-vary').onclick = () => {
  if (!lastRiff || !lastRiff.ai) return;
  const m = modelOf(lastRiff);
  if (!m) return toast('Модель стиля не найдена — сочини рифф заново');
  if (lastRiff.leadMode) {
    // вариация соло: тот же рифф и тот же ритм соло, другие ноты и приёмы
    const gen = (lastRiff.leadGen || 0) + 1;
    openAiRiff(withLead(m, lastRiff, lastRiff.leadMode, { rseed: lastRiff.leadSeeds.r, gen }), lastRiff.style);
    return toast('Вариация ' + gen, 1400);
  }
  openAiRiff(varyRiff(m, lastRiff), lastRiff.style);
  toast('Вариация ' + ((lastRiff.gen || 0)), 1400);
};
// «Другое соло»: тот же рифф, новое соло (или мелодия)
$('#chip-lead').onclick = () => {
  if (!lastRiff || !lastRiff.leadMode) return;
  const m = modelOf(lastRiff);
  if (!m) return toast('Модель стиля не найдена — сочини заново');
  openAiRiff(withLead(m, lastRiff, lastRiff.leadMode), lastRiff.style);
};

/* --- песни стиля: на чём учился ИИ, или образцы жанра --- */
let similarCache = {};
async function loadSimilar() {
  const box = $('#similar');
  const st = riffState.style;
  const m = riffState.mode === 'ai' ? getModel(st) : null;
  if (m && m.songs.length) {
    $('#similar-h').textContent = 'На чём учился ИИ';
    return renderSimilar(m.songs.filter((s) => s.id));
  }
  $('#similar-h').textContent = 'Похожие песни на Songsterr';
  if (!getApiBase()) { box.innerHTML = '<div class="note-box">Подключи воркер Cloudflare в настройках на вкладке «Песни» — здесь появятся песни этого стиля с табами.</div>'; return; }
  const id = st.key;
  if (similarCache[id]) return renderSimilar(similarCache[id]);
  box.innerHTML = '<div class="spinner-line">Ищу песни…</div>';
  const queries = GENRES[id] && st.builtin ? GENRES[id].queries : st.artists.slice(0, 5);
  const results = await Promise.all(queries.map((q) => searchSongs(q, 1).then((r) => r[0]).catch(() => null)));
  similarCache[id] = results.filter(Boolean);
  if (riffState.style.key === id) renderSimilar(similarCache[id]);
}
function renderSimilar(list) {
  const box = $('#similar');
  box.innerHTML = '';
  if (!list.length) { box.innerHTML = '<div class="spinner-line">Не удалось получить песни</div>'; return; }
  list.forEach((s) => box.append(songRow(s)));
}
setRiffMode(riffState.mode);
setWhat(riffState.what);
loadSimilar();
syncTempoUi();
renderSongs();


/* ---------- Новые кнопки плеера ---------- */
// скорость: по кругу 100 → 80 → 60 → 40, подпись следует за кнопками в «Ещё» (их меняет и тренер)
const SPEED_ORDER = ['1', '0.8', '0.6', '0.4'];
function syncSpeedBtn() {
  const on = $('#speed-chips button.on');
  const v = on ? Number(on.dataset.v) : 1;
  $('#btn-speed').textContent = Math.round(v * 100) + '%';
  $('#btn-speed').classList.toggle('on', v < 1);
}
$('#btn-speed').addEventListener('click', () => {
  const cur = ($('#speed-chips button.on') || {}).dataset?.v || '1';
  const next = SPEED_ORDER[(SPEED_ORDER.indexOf(cur) + 1) % SPEED_ORDER.length];
  const b = $(`#speed-chips button[data-v="${next}"]`);
  if (b) b.click();
});
new MutationObserver(syncSpeedBtn).observe($('#speed-chips'), { subtree: true, attributes: true, attributeFilter: ['class'] });
syncSpeedBtn();

$('#btn-more').addEventListener('click', () => openDrawer('#more-sheet'));
$('#btn-practice').addEventListener('click', () => openDrawer('#practice-sheet'));
$('#btn-inputs').addEventListener('click', () => { closeDrawers(); openInputs(); });
// после выбора в шторке — закрыть её (скорость и «Табы» оставляют открытой, чтобы видеть результат)
['#btn-stop', '#chip-count', '#chip-wait', '#chip-together', '#chip-trainer'].forEach((id) =>
  $(id).addEventListener('click', () => { if (!$('#more-sheet').classList.contains('hidden') || !$('#practice-sheet').classList.contains('hidden')) closeDrawers(); }));
// кнопка «Практика» подсвечивается, пока идёт какой-то режим
new MutationObserver(() => {
  const on = ['#chip-wait', '#chip-together', '#chip-trainer'].some((id) => $(id).classList.contains('on'));
  $('#btn-practice').classList.toggle('on', on);
}).observe($('#practice-sheet'), { subtree: true, attributes: true, attributeFilter: ['class'] });
