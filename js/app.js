import { TUNINGS, NOTE_NAMES, getTuning, noteName, noteOctave, midiToLabel, midiToFreq, freqToMidi, matchTuning } from './tunings.js';
import { PitchDetector, listInputs } from './tuner.js';
import { buildSteps, makeMatcher, stepLabel, midiName } from './practice.js';
import { createHighway } from './highway.js';
import { GENRES, generateRiff } from './riff.js';
import { STYLES, parseStyleQuery, trainModel, generateRiff as aiRiff, varyRiff, collectSongs, MODEL_VERSION, tuningLabel, riffToTex } from './riffai.js';
import { trainLead, addLead, LEAD_VERSION } from './leadai.js';
import { repairTex } from './texfix.js';
import { installAmpHook, setAmp, AMP, loadAmpPrefs, saveAmpPrefs } from './amp.js';
import { initScales } from './scales.js';
import { store, getApiBase, setApiBase, searchSongs, fetchTab, fetchFile, forgetFile, fetchVersions, findOriginal, shareSync, groupVersions, errText, findSame, isOldId, isOwn, saveOwn, flat, favorites, history } from './data.js';
import { analyse, pickRoles } from './songmap.js';
import { planLesson } from './lesson.js';
import { parseTextTab } from './texttab.js';
import { JAMS, buildJam, createJamBoard } from './jam.js';
import { TECH_ALL } from './technique.js';
import { createSounds, SOUND_SETS } from './sounds.js';
import { keepAwake } from './wake.js';
import { applyTheme, THEMES, C as COL } from './theme.js';
import { pickSong } from './songpick.js';
import { createFretboard } from './fretboard.js';
import { createVideo, parseVideoId, toTab, toVideo, addAnchor, barTimes } from './video.js';
import { playOrder, orderAt, rangeOf } from './timeline.js';
import { parseScore } from './gpscore.js';
import { addSeconds, addResult, results, week, streak } from './progress.js';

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

/* ---------- Тема и зум ---------- */
function setTheme(id) {
  const t = applyTheme(id);
  try { if (tg) { tg.setHeaderColor && tg.setHeaderColor(t.bg); tg.setBackgroundColor && tg.setBackgroundColor(t.bg); } } catch (e) {}
}
setTheme(store.get('theme', 'lime'));
// Safari на iPhone не слушает user-scalable=no: щипок отменяем сами
['gesturestart', 'gesturechange'].forEach((ev) => document.addEventListener(ev, (e) => e.preventDefault(), { passive: false }));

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
  $('#toast').classList.add('hidden'); // не закрывать кнопки шторки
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
// потянуть шторку вниз за шапку — закрыть
$$('.sheet').forEach((sh) => {
  let y0 = null;
  sh.addEventListener('pointerdown', (e) => { y0 = e.target.closest('.grab, h2') ? e.clientY : null; });
  sh.addEventListener('pointermove', (e) => { if (y0 != null) sh.style.transform = `translateY(${Math.max(0, e.clientY - y0)}px)`; });
  const end = (e) => {
    if (y0 == null) return;
    const far = e.clientY - y0 > 70;
    y0 = null; sh.style.transform = '';
    if (far) { closeSheet(); closeDrawers(); }
  };
  sh.addEventListener('pointerup', end);
  sh.addEventListener('pointercancel', () => { y0 = null; sh.style.transform = ''; });
});
// кнопка «Назад» в шапке Telegram закрывает шторку или тренажёр
if (tg && tg.BackButton) {
  const shown = () => !$('#sheet-bg').classList.contains('hidden') || currentView === 'scales' || currentView === 'riff';
  new MutationObserver(() => (shown() ? tg.BackButton.show() : tg.BackButton.hide()))
    .observe($('#app').parentElement, { subtree: true, attributes: true, attributeFilter: ['class'] });
  tg.BackButton.onClick(() => { if (!$('#sheet-bg').classList.contains('hidden')) { closeSheet(); closeDrawers(); } else showView('train'); });
}
$('#sheet-bg').addEventListener('click', () => { closeSheet(); closeDrawers(); });

/* Шторки «Ещё» и «Практика»: статичные, внутри кнопки с обычными обработчиками */
function openDrawer(id) {
  closeDrawers(true);
  $('#toast').classList.add('hidden');
  $(id).classList.remove('hidden');
  $('#sheet-bg').classList.remove('hidden');
}
function closeDrawers(keepBg) {
  $$('.drawer').forEach((d) => d.classList.add('hidden'));
  if (!keepBg && $('#sheet').classList.contains('hidden')) $('#sheet-bg').classList.add('hidden');
}

/* ---------- Навигация ---------- */
let currentView = 'tuner';
const orig = { on: false, v: null, pts: [], back: null, sync: false, busy: false }; // оригинал с YouTube, код ниже
let scales = null; // тренажёр гамм, создаётся при первом открытии
function showView(name) {
  if (currentView === 'tuner' && name !== 'tuner') stopListening();
  if (currentView === 'scales' && name !== 'scales' && scales) scales.stop();
  // режимы с микрофоном живут только в плеере, а песня не должна звучать поверх тюнера и тренажёра
  if (currentView === 'player' && name !== 'player') { stopPractice(); stopTogether(); }
  if (name !== 'player') stopLesson();
  if (name !== 'player' && orig.on) { stopSync(); api.pause(); orig.v.pause(); } // видео без картинки не играем
  if ((name === 'tuner' || name === 'scales') && api && api.playerState === 1) api.pause();
  currentView = name;
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
  const tab = name === 'scales' || name === 'riff' ? 'train' : name; // тренажёр и рифф живут в «Занятиях»
  $$('#tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.view === tab));
  if (name === 'songs') renderSongs();
  if (name === 'train') renderTrain();
}
$$('#tabbar button').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));

/* ---------- Тренажёр гамм (Synyster mode) ---------- */
$('#btn-scales').onclick = () => {
  if (!scales) scales = initScales({ store, toast, onPlay: (on) => keepAwake('scales', on) });
  showView('scales');
};
$('#sc-back').onclick = $('#riff-back').onclick = () => showView('train');
$('#btn-riff').onclick = () => showView('riff');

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
    TUNINGS.filter((t) => !(includeAuto && t.tunerOnly)).forEach((t) => add(t.id, t.name, [...t.notes].map(noteName).join(' ')));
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
    [4, 5, 6, 7, 8].forEach((n) => {
      const b = document.createElement('button');
      b.textContent = n;
      b.setAttribute('aria-label', n + ' струн');
      if (work.length === n) b.className = 'on';
      b.onclick = () => {
        while (work.length < n) work = [work[0] - 5, ...work]; // добавляем и убираем низкие струны
        work = work.slice(work.length - n);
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
      for (let o = -1; o <= 6; o++) oSel.add(new Option(o, o));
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
    $('#note-big').textContent = ''; $('#note-big').classList.add('idle');
    $('#note-hz').textContent = tuner.listening ? 'Сыграй открытую струну' : 'Нажми «Слушать» и сыграй струну';
    setLiveActive(-1);
  }
}

// ждём ноты чуть ниже самой толстой струны: у баса и 8 струн это 30–45 Гц
const detector = new PitchDetector({ onPitch, onSilence, minHz: () => Math.max(26, Math.min(50, midiToFreq(tuner.mode === 'chromatic' ? 23 : Math.min(...tunerNotes())) * 0.85)) });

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
  if (currentView !== 'tuner') return detector.stop(); // пока спрашивали микрофон, ушли с тюнера
  tuner.listening = true;
  keepAwake('tuner', true);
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
  keepAwake('tuner', false);
  const b = $('#btn-listen');
  b.textContent = 'Слушать';
  b.classList.remove('on');
  tuner.targetAngle = 0;
  tuner.hist = [];
  tuner.angle = 0; drawNeedle();
  setNeedleLive(false);
  gaugeWrap.classList.remove('in-tune');
  $('#note-big').textContent = ''; $('#note-big').classList.add('idle');
  $('#note-hz').textContent = tuner.listening ? 'Сыграй открытую струну' : 'Нажми «Слушать» и сыграй струну';
  $('#note-hint').textContent = ' ';
  setLiveActive(-1);
}
$('#btn-listen').onclick = () => (tuner.listening ? stopListening() : startListening());
document.addEventListener('visibilitychange', () => { if (document.hidden) stopListening(); });
renderStrings();

/* ================= ПЕСНИ ================= */
const verPref = () => store.get('verPref', {}); // какую версию песни выбрал пользователь
// song — одна песня или группа версий ({ key, title, artist, versions })
function songRow(song, extra) {
  const row = document.createElement('div');
  row.className = 'song-row';
  const letter = (song.artist || song.title || '?').trim().charAt(0).toUpperCase();
  const b = document.createElement('button');
  b.className = 'song';
  b.innerHTML = `<span class="mono">${esc(letter)}</span><div class="meta"><div class="t">${esc(song.title)}</div><div class="a">${esc(song.artist || '')}${extra ? ' · ' + esc(extra) : ''}</div></div>`;
  const list = song.versions || [];
  const best = () => list.find((v) => v.id === verPref()[song.key]) || list[0];
  b.onclick = () => openSong(song.versions ? { ...best(), title: song.title } : song);
  row.append(b);
  if (list.length > 1) {
    const v = document.createElement('button');
    v.className = 'ver';
    v.textContent = list.length + ' ' + plural(list.length, 'версия', 'версии', 'версий');
    v.onclick = () => openVersions(song.title, song.artist, list, best().id);
    row.append(v);
  } else b.insertAdjacentHTML('beforeend', '<span class="go">›</span>');
  return row;
}
const plural = (n, one, few, many) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many);

// Версии одной песни: рейтинг и скачивания подгружаются отдельно, самые популярные сверху
async function openVersions(title, artist, list, curId) {
  let box;
  openSheet(title, (body) => {
    body.innerHTML = '<div class="mixhint" id="ver-hint">Смотрю, какие версии лучше…</div>';
    box = document.createElement('div');
    body.append(box);
  });
  const draw = (items) => {
    box.innerHTML = '';
    const top = items.length > 1 && items[0].downloads ? items[0].id : null;
    items.forEach((s) => {
      const b = document.createElement('button');
      b.className = 'opt' + (s.id === curId ? ' on' : '');
      const facts = [s.id.startsWith('ru:') ? 'gtp-tabs.ru' : '', s.downloads ? `${s.downloads.toLocaleString('ru-RU')} ${plural(s.downloads, 'скачивание', 'скачивания', 'скачиваний')}` : '', s.size ? s.size.replace('~', '').replace('kb', 'КБ') : '', (s.type || '').toUpperCase()].filter(Boolean).join(' · ');
      b.innerHTML = `<span>${esc(s.title)}${s.id === top ? ' <em>популярная</em>' : ''}<br><small>${esc(facts || 'без статистики')}</small></span><small>${s.rating ? `★ ${s.rating}${s.votes ? ` (${s.votes})` : ''}` : ''}</small>`;
      b.onclick = () => {
        store.set('verPref', { ...verPref(), [flat(artist) + '|' + flat(title)]: s.id });
        closeSheet();
        openSong({ ...s, title, artist: s.artist || artist });
      };
      box.append(b);
    });
  };
  if (list) draw(list);
  try {
    if (!list) { // из плеера: сначала узнаём, есть ли песня во втором каталоге
      const g = groupVersions(await searchSongs(`${artist} ${title}`).catch(() => [])).find((x) => x.versions.some((v) => v.id === curId));
      list = g ? g.versions : [{ id: curId, title, artist }];
      if (box.isConnected) draw(list);
    }
    const ids = [curId, (list.find((s) => s.id.startsWith('ru:') !== curId.startsWith('ru:')) || {}).id].filter(Boolean);
    const got = await Promise.allSettled(ids.map(fetchVersions));
    if (got.every((r) => r.status === 'rejected')) throw got[0].reason;
    const full = got.flatMap((r) => r.value || []).sort((a, b) => (b.downloads || 0) - (a.downloads || 0));
    if (!box.isConnected) return;
    if (full.length) draw(full);
    $('#ver-hint').textContent = full.length > 1 ? 'Чем больше скачиваний и файл, тем полнее обычно таб.' : full.length ? 'Других версий нет.' : '';
  } catch (e) {
    if (box.isConnected) $('#ver-hint').textContent = 'Рейтинг не загрузился: ' + errText(e);
  }
}

function noApiBox() {
  const d = document.createElement('div');
  d.className = 'note-box';
  d.innerHTML = `<b>Поиск табов не подключён.</b><br>Вставь адрес своего воркера Cloudflare — инструкция в README. А пока можно открыть свой файл Guitar Pro или сгенерировать рифф.`;
  const btn = document.createElement('button');
  btn.className = 'primary';
  btn.style.marginTop = '12px';
  btn.textContent = 'Указать адрес';
  btn.onclick = openSettings;
  d.append(btn);
  return d;
}

/* --- статусы и плейлисты --- */
const STATUS = { learn: 'Учу', want: 'Хочу', play: 'Играю' };
const lib = () => ({ status: {}, lists: [], ...store.get('lib', {}) });
const slim = (x) => ({ id: x.id, title: x.title, artist: x.artist });
function isSaved(id) { const l = lib(); return favorites.has(id) || !!l.status[id] || l.lists.some((p) => p.songs.some((x) => x.id === id)); }
function openSave(song) {
  openSheet(song.title, (body) => {
    const draw = () => {
      const l = lib(), st = (l.status[song.id] || {}).st;
      body.innerHTML = `<div class="mixhint">Где сейчас эта песня?</div><div class="seg">${Object.entries(STATUS).map(([k, v]) => `<button data-st="${k}"${k === st ? ' class="on"' : ''}>${v}</button>`).join('')}</div>
        <button class="opt" id="sv-fav"><span>Избранное</span><b>${favorites.has(song.id) ? '♥' : '♡'}</b></button><h3>Плейлисты</h3>
        ${l.lists.map((p, i) => `<button class="opt" data-l="${i}"><span>${esc(p.name)}<br><small>${p.songs.length} ${plural(p.songs.length, 'песня', 'песни', 'песен')}</small></span><b>${p.songs.some((x) => x.id === song.id) ? '✓' : '+'}</b></button>`).join('')}
        <form class="search new-list"><input placeholder="Новый плейлист" maxlength="40" enterkeyhint="done"><button class="chip">Создать</button></form>`;
      const save = (n) => { store.set('lib', n); updateFav(); draw(); };
      $$('[data-st]', body).forEach((b) => (b.onclick = () => { const n = lib(); if (st === b.dataset.st) delete n.status[song.id]; else n.status[song.id] = { ...slim(song), st: b.dataset.st, at: Date.now() }; save(n); }));
      $('#sv-fav', body).onclick = () => { favorites.toggle(song); updateFav(); draw(); };
      $$('[data-l]', body).forEach((b) => (b.onclick = () => { const n = lib(), p = n.lists[+b.dataset.l], k = p.songs.findIndex((x) => x.id === song.id); if (k >= 0) p.songs.splice(k, 1); else p.songs.unshift(slim(song)); save(n); }));
      $('.new-list', body).onsubmit = (e) => { e.preventDefault(); const name = $('.new-list input', body).value.trim(); if (!name) return; const n = lib(); n.lists.push({ name, songs: [slim(song)] }); save(n); };
    };
    draw();
  });
}

let songsTab = 'fav';
let songsReq = 0; // ответ на старый поиск не должен затирать новый
function renderSongs() {
  if ($('#search-input').value.trim()) return;
  songsReq++;
  const l = lib();
  const tabs = [['fav', 'Избранное'], ...Object.entries(STATUS), ['recent', 'Недавние'], ...l.lists.map((p, i) => ['l' + i, p.name])];
  if (!tabs.some(([k]) => k === songsTab)) songsTab = 'fav';
  const seg = $('#songs-seg');
  seg.classList.remove('hidden');
  seg.innerHTML = tabs.map(([k, v]) => `<button class="chip${k === songsTab ? ' on' : ''}" data-tab="${k}">${esc(v)}</button>`).join('');
  $$('button', seg).forEach((b) => (b.onclick = () => { songsTab = b.dataset.tab; renderSongs(); }));
  const on = $('.on', seg); seg.scrollLeft = on.offsetLeft - seg.offsetLeft - 80;
  const box = $('#songs-content');
  box.innerHTML = '';
  if (!getApiBase()) box.append(noApiBox());
  const own = songsTab[0] === 'l' && /^l\d+$/.test(songsTab) ? l.lists[+songsTab.slice(1)] : null;
  const list = own ? own.songs : songsTab === 'fav' ? favorites.list() : songsTab === 'recent' ? history.list()
    : Object.values(l.status).filter((x) => x.st === songsTab).sort((a, b) => b.at - a.at);
  if (!list.length) {
    const e = document.createElement('div');
    e.className = 'empty-list';
    e.textContent = songsTab === 'recent' ? 'Здесь появятся песни, которые ты открывал.' : 'Пока пусто. Нажми ♥ в плеере и выбери, куда сохранить песню.';
    box.append(e);
  }
  list.forEach((x) => box.append(songRow(x)));
  if (own) {
    const del = document.createElement('button');
    del.className = 'ghost';
    del.textContent = 'Удалить плейлист';
    del.onclick = () => { if (!confirm(`Удалить плейлист «${own.name}»? Песни останутся в остальных списках.`)) return; const n = lib(); n.lists.splice(+songsTab.slice(1), 1); store.set('lib', n); songsTab = 'fav'; renderSongs(); };
    box.append(del);
  }
}

/* --- песни нет в каталогах --- */
function missingBox(q) {
  const d = document.createElement('div');
  d.className = 'note-box';
  const u = encodeURIComponent(q);
  d.innerHTML = `<b>Если песни нет в каталогах</b><br>Русские песни ищутся вместе с группой: «группа песня». Проверь и одну группу: песня бывает записана иначе.
    <h4>Есть на другом сайте</h4>Скачай там файл Guitar Pro и открой его здесь: будет весь плеер, практика и разбор. На Songsterr скачивание входит в Plus, на Ultimate Guitar бесплатно на сайте.
    <div class="links"><a class="chip" target="_blank" rel="noopener" href="https://www.songsterr.com/?pattern=${u}">Songsterr ↗</a><a class="chip" target="_blank" rel="noopener" href="https://www.ultimate-guitar.com/search.php?search_type=title&value=${u}">Ultimate Guitar ↗</a><a class="chip" target="_blank" rel="noopener" href="https://www.google.com/search?q=${encodeURIComponent(q + ' табы guitar pro')}">Google ↗</a></div>
    <button class="primary" data-a="file">Открыть файл Guitar Pro</button>
    <h4>Есть только текстом</h4>Скопируй таб вида <code>e|--0--3--|</code> с любого сайта. Ноты будут точные, ритм приблизительный.
    <button class="chip" data-a="text">Вставить текстовый таб</button>`;
  $$('a', d).forEach((a) => a.addEventListener('click', (e) => { if (tg && tg.initData && tg.openLink) { e.preventDefault(); tg.openLink(a.href); } }));
  $('[data-a=file]', d).onclick = () => { closeSheet(); $('#file-input').click(); };
  $('[data-a=text]', d).onclick = () => openTextTab(q);
  return d;
}
function openTextTab(q) {
  openSheet('Текстовый таб', (body) => {
    body.innerHTML = `<input class="field" id="tt-title" placeholder="Название песни" value="${esc(q || '')}"><input class="field" id="tt-artist" placeholder="Группа">
      <textarea class="field" id="tt-text" rows="8" spellcheck="false" placeholder="e|-----0-----|&#10;B|---1---1---|&#10;G|-0-------0-|&#10;D|-----------|&#10;A|-3---------|&#10;E|-----------|"></textarea>
      <div class="stepper"><div>Темп <b id="tt-bpm">100</b> BPM</div><div class="ctrls"><button class="mini" id="tt-m">−</button><button class="mini" id="tt-p">+</button></div></div>
      <button class="primary">Открыть</button>`;
    let bpm = 100;
    const step = (d) => { bpm = Math.max(40, Math.min(240, bpm + d)); $('#tt-bpm', body).textContent = bpm; };
    $('#tt-m', body).onclick = () => step(-5);
    $('#tt-p', body).onclick = () => step(5);
    $('.primary', body).onclick = async () => {
      let r;
      try { r = parseTextTab($('#tt-text', body).value); } catch (e) { return toast(e.message, 4000); }
      const title = $('#tt-title', body).value.trim() || 'Мой таб', artist = $('#tt-artist', body).value.trim() || 'Свой таб';
      try { openSong(await saveOwn(title, artist, r.tex(title, artist, bpm), true)); closeSheet(); toast(`Разобрал ${r.bars} ${plural(r.bars, 'такт', 'такта', 'тактов')}. Ритм приблизительный`, 3000); } catch (e) { toast('Не удалось сохранить на устройстве'); }
    };
  });
}

$('#search-form').addEventListener('submit', (e) => { e.preventDefault(); runSearch(); });
async function runSearch() {
  const q = $('#search-input').value.trim();
  $('#search-input').blur();
  const box = $('#songs-content');
  if (!q) return renderSongs();
  if (!getApiBase()) { box.innerHTML = ''; box.append(noApiBox()); return; }
  $('#songs-seg').classList.add('hidden');
  const req = ++songsReq;
  box.innerHTML = '<div class="spinner-line">Ищу…</div>';
  try {
    const res = await searchSongs(q);
    if (req !== songsReq) return;
    box.innerHTML = '';
    if (!res.length) { box.innerHTML = `<div class="empty-list">«${esc(q)}» не нашлась ни в одном каталоге</div>`; box.append(missingBox(q)); return; }
    store.set('searches', [q, ...store.get('searches', []).filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 6));
    const groups = groupVersions(res);
    // искали группу — сначала известные песни (у них больше версий), иначе порядок поиска
    if (groups.length > 12 && !q.toLowerCase().includes(groups[0].title.toLowerCase()) && groups.every((g) => flat(g.artist) === flat(groups[0].artist))) groups.sort((a, b) => b.versions.length - a.versions.length);
    groups.forEach((g) => box.append(songRow(g)));
    const more = document.createElement('button');
    more.className = 'ghost';
    more.textContent = 'Нет нужной песни?';
    more.onclick = () => openSheet('Нет нужной песни?', (body) => body.append(missingBox(q)));
    box.append(more);
  } catch (err) {
    if (req !== songsReq) return;
    box.innerHTML = `<div class="note-box"><b>Не получилось найти.</b><br>${esc(errText(err))}<button class="primary">Повторить</button></div>`;
    $('button', box).onclick = runSearch;
  }
}
// недавние запросы — подсказка к пустому полю, а не часть экрана
function drawRecent() {
  const box = $('#recent-q'), inp = $('#search-input'), list = store.get('searches', []);
  box.innerHTML = '';
  list.forEach((q) => {
    const b = document.createElement('button');
    b.className = 'chip'; b.textContent = q;
    b.addEventListener('pointerdown', (e) => e.preventDefault()); // иначе поле потеряет фокус раньше нажатия
    b.onclick = () => { inp.value = q; runSearch(); drawRecent(); };
    box.append(b);
  });
  box.classList.toggle('hidden', !list.length || !!inp.value || document.activeElement !== inp);
}
['focus', 'blur', 'input'].forEach((ev) => $('#search-input').addEventListener(ev, drawRecent));
$('#search-input').addEventListener('input', (e) => { if (!e.target.value) renderSongs(); });
$('#btn-dice').onclick = $('#btn-pick').onclick = () => openPick();

function openSettings() {
  openSheet('Настройки', (body) => {
    body.innerHTML = `<div class="label" style="margin-top:0">Оформление</div><div class="themes">${THEMES.map((t) => `<button data-t="${t.id}" style="--ta:${t.accent};--tb:${(t.vars || {})['--bg'] || '#111214'}"><i></i>${t.name}</button>`).join('')}</div>
      <div class="label">Адрес воркера Cloudflare — через него идёт поиск табов</div>
      <input id="api-input" class="field" type="url" inputmode="url" placeholder="https://guitar-proxy.xxx.workers.dev" value="${esc(getApiBase())}">
      <button class="primary" id="api-save">Сохранить</button>
      <button class="ghost" id="hist-clear">Очистить недавние</button>`;
    const mark = () => $$('[data-t]', body).forEach((b) => b.classList.toggle('on', b.dataset.t === store.get('theme', 'lime')));
    $$('[data-t]', body).forEach((b) => (b.onclick = () => {
      store.set('theme', b.dataset.t); setTheme(b.dataset.t); mark();
      if (api) { api.settings.display.resources.barNumberColor = window.alphaTab.model.Color.fromJson(`rgba(${COL.rgb},0.85)`); api.updateSettings(); if (curScore) api.render(); }
    }));
    mark();
    $('#api-save', body).onclick = () => { setApiBase($('#api-input', body).value); closeSheet(); toast('Сохранено'); renderSongs(); similarCache = {}; };
    $('#hist-clear', body).onclick = () => { history.clear(); closeSheet(); renderSongs(); };
  });
}
$('#btn-settings').onclick = openSettings;

$('#file-input').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const [, artist, title] = f.name.replace(/\.[^.]+$/, '').replace(/_/g, ' ').match(/^(?:(.+?)\s+[-–—]\s+)?(.+)$/);
  const data = await f.arrayBuffer();
  let song;
  try { song = await saveOwn(title, artist || 'Свой файл', data, /\.(tex|txt)$/i.test(f.name)); } catch (err) { return loadScore(new Uint8Array(data), { id: null, title, artist }); }
  openSong(song);
});

let openReq = 0; // нажали две песни подряд — откроется последняя
async function openSong(song) {
  if (song.riffId) return openSavedRiff(song.riffId);
  const req = ++openReq;
  const from = currentView;
  showView('player');
  ensureApi();
  if (api && api.playerState === 1) api.pause();
  showLoader(`Загружаю «${song.title}»…`);
  try {
    const src = isOldId(song.id) ? await findSame(song) : song;
    const data = await fetchFile(src.id);
    if (req !== openReq) return;
    if (String(src.id).startsWith('own:t')) { loadTex(new TextDecoder().decode(data), { ...song }); history.add(song); return; }
    if (loadScore(data, isOwn(src.id) ? { ...song } : { ...song, srcId: src.id })) history.add(song);
    else forgetFile(src.id);
  } catch (err) {
    if (req !== openReq) return;
    hideLoader();
    if (currentView === 'player' && from !== 'player') showView(from);
    toast(errText(err), 4500);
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

const abs = (p) => new URL(p, location.href).href;
function paintRange(el) {
  const p = ((el.value - el.min) / (el.max - el.min)) * 100;
  el.style.setProperty('--p', p + '%');
}
document.addEventListener('input', (e) => { if (e.target.matches && e.target.matches('input.filled')) paintRange(e.target); });

/* --- звуки и микшер --- */
let sfId = 'amp';
try { const v = localStorage.getItem('sfv3'); if (v && SOUND_SETS[v]) sfId = v; } catch (e) {}
let sounds = null;
function onSounds({ ready, progress, error }) {
  playerReady = !!ready;
  const b = $('#btn-play');
  b.disabled = !ready && !error;
  b.classList.toggle('loading', !ready && !error);
  b.classList.toggle('failed', !!error);
  if (!ready && !error) {
    b.style.setProperty('--load', Math.round((progress || 0) * 100) + '%');
    b.innerHTML = `<span>${Math.round((progress || 0) * 100)}%</span>`;
    b.setAttribute('aria-label', 'Загружаю звуки');
  } else {
    b.innerHTML = error ? RETRY_SVG : api.playerState === 1 ? PAUSE_SVG : PLAY_SVG;
    b.setAttribute('aria-label', error ? 'Повторить загрузку звуков' : 'Играть');
  }
  if (error) toast('Звуки не загрузились. ' + errText(error), 4500);
  if (ready) {
    updateRouting(); applyMix();
    if (orig.back) { const b = orig.back; orig.back = null; restorePlayer(b.tick); if (b.play) api.play(); if (b.then) b.then(); }
    if (lesson.on && api.playerState !== 1) api.play();
  }
}
let mixMode = 'focus'; // focus | equal | minus
try { const v = localStorage.getItem('mixMode'); if (['focus', 'equal', 'minus'].includes(v)) mixMode = v; } catch (e) {}
let userVol = new Map(); // индекс дорожки -> 0..1 (ручная правка)

function autoVol(t, shownT) {
  if (curSong && curSong.jam) return t.isPercussion ? 0.9 : t.name === 'Бас' ? 1 : 0.4; // ты играешь поверх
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
  if (!SOUND_SETS[id] || id === sfId || !api) return;
  if (orig.on) return toast('Сейчас играет оригинал. Сначала вернись на синтезатор');
  sfId = id;
  try { localStorage.setItem('sfv3', id); } catch (e) {}
  api.pause();
  if (curScore) sounds.need(sfId, curScore, true);
}
const PLAY_SVG = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
const PAUSE_SVG = '<svg viewBox="0 0 24 24"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>';
const RETRY_SVG = '<svg viewBox="0 0 24 24"><path d="M12 5V2L7 6.5 12 11V8a5 5 0 1 1-5 5H4a8 8 0 1 0 8-8z"/></svg>';
$('#btn-play').innerHTML = PLAY_SVG;

function showLoader(text) {
  $('#loader-text').textContent = text || 'Загрузка…';
  $('#loader').classList.remove('hidden');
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
        barNumberColor: `rgba(${COL.rgb},0.85)`,
      },
    },
    player: {
      enablePlayer: true,
      enableCursor: true,
      enableAnimatedBeatCursor: true,
      scrollElement: $('#viewport'),
      scrollOffsetY: -40,
    },
  });

  api.error.on((e) => {
    hideLoader();
    console.error('alphaTab', e, e && (e.inner || e.cause));
    const inner = e && (e.inner || e.cause);
    const why = inner && inner.semanticDiagnostics ? ['lexerDiagnostics', 'parserDiagnostics', 'semanticDiagnostics'].flatMap((k) => (inner[k] && inner[k].items) || []).map((d) => d.message)[0] : '';
    toast(curSong && curSong.srcId ? 'Этот таб не открылся: файл повреждён. Попробуй другую версию' : 'Не удалось прочитать файл' + (why ? ' — ' + why : ''), 5000);
  });
  api.scoreLoaded.on((score) => {
    curScore = score;
    $('#view-player').classList.remove('no-song');
    sounds.need(sfId, score);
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
    roles = pickRoles(score);
    const pref = store.get('trackPref', {})[songKey()];
    if (!(curSong && (curSong.riff || curSong.jam))) {
      if (pref != null && score.tracks[pref] && !score.tracks[pref].isPercussion) idx = pref;
      else if (roles.main) idx = score.tracks.indexOf(roles.main);
    }
    const want = idx >= 0 ? idx : 0;
    renderedTrack = score.tracks[want];
    refreshMap();
    jamBoard.set(curSong && curSong.jam);
    $('#view-player').classList.toggle('jamming', !!(curSong && curSong.jam));
    $('#chip-jam').classList.toggle('hidden', !(curSong && curSong.jam));
    if (curSong && curSong.jam) api.isLooping = true;
    updateHeader();
    setTimeout(() => {
      if (api.score !== score) return;
      if (api.tracks.length !== 1 || api.tracks[0] !== score.tracks[want]) api.renderTracks([score.tracks[want]]);
      updateRouting();
      applyMix();
      hw.setTrack(renderedTrack); fretboard.setTrack(renderedTrack);
      hw.position(0, score.tempo || 120, false, true, score.tempo || 120);
      if (afterLoad) { const f = afterLoad; afterLoad = null; f(); }
    }, 0);
  });
  api.renderFinished.on(() => hideLoader());
  sounds = createSounds(api, onSounds);
  api.playerStateChanged.on((e) => {
    if (playerReady) $('#btn-play').innerHTML = e.state === 1 ? PAUSE_SVG : PLAY_SVG;
    keepAwake('play', e.state === 1);
    hw.position(api.tickPosition, hwTempo, e.state === 1, false);
  });
  api.playerPositionChanged.on((e) => {
    totalMs = e.endTime;
    $('#t-cur').textContent = fmtTime(e.currentTime);
    $('#t-end').textContent = fmtTime(e.endTime);
    if (!seeking && e.endTime) { $('#seek').value = Math.round((e.currentTime / e.endTime) * 1000); paintRange($('#seek')); }
    trainerOnPosition(e);
    onMapPosition(e.currentTick);
    hwTempo = (orig.on ? e.originalTempo * orig.v.rate : e.modifiedTempo) || hwTempo;
    if (renderedTrack) { hw.setTrack(renderedTrack); fretboard.setTrack(renderedTrack); }
    hw.position(e.currentTick, hwTempo, api.playerState === 1, e.isSeek, e.originalTempo);
  });
  // после нажатия alphaTab сам сбрасывает выделение, поэтому цикл ставим следом
  api.beatMouseUp.on((beat) => { if (beat && loop.on) setTimeout(() => (loop.edit ? pickLoopBar(beat.voice.bar.masterBar.index) : applyLoop()), 0); });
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
  stopOriginal({ silent: true });
  stopPractice();
  stopTogether();
  stopLesson();
  if (!alreadyInPlayer) openReq++;
  showView('player');
  if (!ensureApi()) return false;
  const prevSong = curSong;
  curSong = meta;
  lastRiff = meta.riff || null;
  $('#chip-dice').classList.toggle('hidden', !lastRiff);
  $('#chip-vary').classList.toggle('hidden', !(lastRiff && lastRiff.ai));
  syncLeadChips();
  clearLoop();
  showLoader('Рисую табы…');
  $('#seek').value = 0;
  const before = curScore;
  // старые русские файлы записаны в кодировке Windows
  api.settings.importer.encoding = /^ru:/.test(meta.srcId || '') || /[а-яё]/i.test(meta.title + meta.artist) ? 'windows-1251' : 'utf-8';
  const ok = api.load(data);
  if (ok === false) { hideLoader(); toast(curSong.srcId ? 'Этот таб не открылся. Попробуй другую версию' : 'Не удалось прочитать файл. Нужен Guitar Pro или MusicXML', 4500); }
  const read = ok !== false && curScore !== before; // alphaTab разбирает файл сразу: новый curScore = файл читается
  if (!read && prevSong) curSong = prevSong; // на экране осталась прежняя песня
  updateFav();
  return read;
}

function loadTex(tex, meta) {
  stopOriginal({ silent: true });
  stopPractice();
  stopTogether();
  stopLesson();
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

// В файлах из каталога в названии бывает «untitled» или реклама. Верим файлу, только если это та же песня
// (тогда там красивее: «A.D.I.D.A.S.» вместо «A d i d a s»).
function songTitle(inFile) {
  const own = curSong.title;
  if (!curSong.srcId) return /^(untitled|no title)?$/i.test((inFile || '').trim()) ? own : inFile;
  return inFile && flat(inFile) === flat(own) && !/[а-яё]/i.test(own) ? inFile : own;
}
function updateHeader() {
  if (!curSong) return;
  const s = curScore;
  $('#song-title').textContent = songTitle(s && s.title) || 'Без названия';
  const parts = [];
  const artist = curSong.srcId ? curSong.artist : (s && s.artist) || curSong.artist;
  if (artist) parts.push(artist);
  if (s && s.tempo) parts.push(Math.round(s.tempo) + ' BPM');
  const st = renderedTrack && renderedTrack.staves[0] && renderedTrack.staves[0].stringTuning.tunings;
  if (st && st.length) parts.push(matchTuning([...st].reverse()) || 'свой строй');
  $('#song-sub').textContent = parts.join(' · ');
}

function updateOrigBtn() {
  const can = curSong && curSong.id && !curSong.riff && !curSong.jam;
  $('#orig-bar').classList.toggle('hidden', !can);
  const video = orig.on || !!orig.finding;
  $('#src-synth').classList.toggle('on', !video);
  $('#src-orig').classList.toggle('on', video);
  ['#orig-sync', '#orig-other', '#tile-sync', '#tile-other'].forEach((id) => $(id).classList.toggle('hidden', !orig.on));
}
const curRiffId = () => curSong && curSong.riffSaved;
function updateFav() {
  updateOrigBtn();
  const on = curSong && (curRiffId() ? riffs().some((r) => r.id === curRiffId() && r.fav) : curSong.id && isSaved(curSong.id));
  $('#btn-fav').classList.toggle('on', !!on);
  $('#btn-fav').style.visibility = curSong && (curSong.id || curRiffId()) ? 'visible' : 'hidden';
  $('#btn-versions').classList.toggle('hidden', !(curSong && curSong.srcId));
}
$('#btn-fav').onclick = () => {
  if (!curSong) return;
  if (curRiffId()) {
    const list = riffs();
    const r = list.find((x) => x.id === curRiffId());
    if (!r) return;
    r.fav = !r.fav;
    store.set('riffs', list);
    renderRiffs();
    toast(r.fav ? 'Рифф сохранён: вкладка «Рифф»' : 'Рифф больше не сохранён');
  } else if (curSong.id) {
    if (!isSaved(curSong.id)) favorites.toggle(curSong); // первое нажатие сразу сохраняет
    openSave(curSong);
  }
  updateFav();
};
$('#btn-versions').onclick = () => { closeDrawers(); openVersions(curSong.title, curSong.artist, null, curSong.srcId); };

function playPause() {
  if (!api || !curScore) return;
  if ($('#btn-play').classList.contains('failed')) return sounds.need(sfId, curScore);
  if (!playerReady) return;
  if (practice.on) stopPractice();
  loop.edit = false;
  api.playPause();
}
$('#btn-play').onclick = playPause;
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

/* --- скорость --- */
let speed = 1;
function setSpeed(v, byTrainer) {
  if (!byTrainer) stopTrainer('Тренер выключен — скорость вручную', true);
  speed = Math.max(0.25, Math.min(1.5, Math.round(v * 100) / 100));
  if (api) api.playbackSpeed = speed;
  $('#btn-speed').textContent = Math.round(speed * 100) + '%';
  $('#btn-speed').classList.toggle('on', speed !== 1);
}
$('#btn-speed').onclick = () => openSheet('Скорость', (body) => {
  body.innerHTML = `<div class="sp-head"><button class="icon-btn" aria-label="Медленнее на 5%">−</button><div><b></b><span></span></div><button class="icon-btn" aria-label="Быстрее на 5%">+</button></div>
    <input class="filled sp-range" type="range" min="25" max="150" step="1" aria-label="Скорость">
    <div class="sp-presets">${[50, 60, 70, 75, 80, 90, 100, 110, 125, 150].map((v) => `<button data-v="${v}">${v}</button>`).join('')}</div>
    <button class="mode"><b>Тренер скорости</b><small>Повторяет кусок и сам прибавляет темп</small></button>`;
  const range = $('.sp-range', body);
  const draw = () => {
    const p = Math.round(speed * 100);
    $('.sp-head b', body).textContent = p + '%';
    $('.sp-head span', body).textContent = curScore ? Math.round(curScore.tempo * speed) + ' BPM' : '';
    range.value = p; paintRange(range);
    $$('.sp-presets button', body).forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === p));
  };
  const set = (p) => { setSpeed(p / 100); draw(); };
  const [minus, plus] = $$('.sp-head button', body);
  minus.onclick = () => set(Math.ceil(speed * 20 - 1.001) * 5);
  plus.onclick = () => set(Math.floor(speed * 20 + 1.001) * 5);
  range.oninput = () => set(Number(range.value));
  $$('.sp-presets button', body).forEach((b) => (b.onclick = () => set(Number(b.dataset.v))));
  $('.mode', body).onclick = () => { closeSheet(); $('#chip-trainer').click(); };
  draw();
});
$('#chip-metro').onclick = (e) => {
  if (orig.on) return toast('Метроном есть только с синтезатором');
  const on = !e.currentTarget.classList.contains('on');
  e.currentTarget.classList.toggle('on', on);
  if (api) api.metronomeVolume = on ? 1 : 0;
};
$('#chip-count').onclick = (e) => {
  if (orig.on) return toast('Отсчёт есть только с синтезатором');
  const on = !e.currentTarget.classList.contains('on');
  e.currentTarget.classList.toggle('on', on);
  if (api) api.countInVolume = on ? 1 : 0;
};
function setNotes(on) { // под табами показать ещё и ноты
  const mode = on ? 'scoretab' : 'tab';
  if (viewMode === mode) return;
  viewMode = mode;
  if (!api) return;
  api.settings.display.staveProfile = on ? window.alphaTab.StaveProfile.ScoreTab : window.alphaTab.StaveProfile.Tab;
  api.updateSettings();
  if (curScore) api.render();
}

/* Цикл: сразу берёт текущий такт, границы двигаются кнопками или нажатием на такт (на ленте и в табах) */
const loop = { on: false, a: 0, b: 0, tick: 0, edit: false, taps: 0, part: false }; // edit — ждём нажатий на первый и последний такт, tick — какое из повторений такта взять, part — выбран частью на карте
const barAt = (tick) => playOrder(curScore)[orderAt(curScore, tick)].bar;
function applyLoop() {
  if (!api || !curScore) return;
  const r = loop.on ? rangeOf(curScore, loop.a, loop.b, loop.tick) : null;
  api.playbackRange = r;
  api.isLooping = loop.on || trainer.on || !!(curSong && curSong.jam);
  hw.setLoop(r);
  $('#btn-loop').classList.toggle('on', loop.on);
  const bar = loop.on && !loop.part; // часть песни подсвечена на самой карте, строка с тактами не нужна
  $('#loop-bar').classList.toggle('hidden', !bar);
  $('#view-player').classList.toggle('looping', bar);
  markLooped();
  $('#loop-a').textContent = loop.a + 1;
  $('#loop-b').textContent = loop.b + 1;
}
function setLoop(a, b, part = false) {
  loop.part = part;
  const last = curScore.masterBars.length - 1;
  if (!loop.on) loop.tick = api.tickPosition;
  loop.on = true;
  loop.a = Math.max(0, Math.min(last, Math.min(a, b)));
  loop.b = Math.max(0, Math.min(last, Math.max(a, b)));
  applyLoop();
  resyncModes();
}
function pickLoopBar(i, tick) {
  if (loop.taps++ === 0) { if (tick != null) loop.tick = tick; return setLoop(i, i); }
  loop.edit = false;
  setLoop(loop.a, i);
  toast(`Цикл: ${barsText(loop.a, loop.b)}`, 1600);
}
function clearLoop() {
  stopTrainer();
  loop.on = loop.edit = false;
  applyLoop();
}
$('#btn-loop').onclick = () => {
  if (!api || !curScore) return toast('Сначала открой песню');
  if (lesson.on) return stopLesson();
  if (loop.on && loop.part) { loop.part = false; return applyLoop(); } // подправить границы
  if (loop.on) { clearLoop(); resyncModes(); return; }
  const i = barAt(api.tickPosition);
  loop.edit = true; loop.taps = 0;
  setLoop(i, i);
  toast('Нажми на первый и последний такт куска', 2600);
};
const nudge = (id, da, db) => ($(id).onclick = () => {
  loop.edit = false;
  const a = loop.a + da, b = loop.b + db;
  setLoop(da > 0 ? Math.min(a, loop.b) : a, db < 0 ? Math.max(b, loop.a) : b);
});
nudge('#loop-am', -1, 0); nudge('#loop-ap', 1, 0); nudge('#loop-bm', 0, -1); nudge('#loop-bp', 0, 1);
$('#loop-x').onclick = () => { if (lesson.on) return stopLesson(); clearLoop(); resyncModes(); };

// сменили дорожку или цикл: «Жди меня» и «Играй вместе» пересобирают ноты
function resyncModes() {
  if (practice.on) {
    practice.track = renderedTrack;
    practice.steps = buildSteps(renderedTrack, api.playbackRange);
    if (!practice.steps.length) { stopPractice(); return toast('На этой дорожке нет нот'); }
    hw.clearMarks();
    goStep(Math.max(0, practice.steps.findIndex((s) => s.tick >= (api.tickPosition || 0) - 5)));
  }
  if (together.on) {
    together.steps = buildSteps(renderedTrack, api.playbackRange);
    if (!together.steps.length) { stopTogether(); return toast('На этой дорожке нет нот'); }
    resetRound();
    together.lastTick = hw.tick();
    while (together.next < together.steps.length && together.steps[together.next].tick < together.lastTick) together.next++;
    hw.clearMarks();
  }
}

/* ---------- Тренер скорости ----------
   Фрагмент (или вся песня) крутится по кругу, темп сам растёт: старт → +шаг каждые N кругов → цель. */
const trainer = { on: false, start: 60, step: 5, target: 100, every: 1, laps: 0, speed: 1, lastT: 0 };
Object.assign(trainer, store.get('trainer', {}), { on: false });
function trainerLabel() {
  const c = $('#chip-trainer');
  $('b', c).textContent = trainer.on ? `Тренер скорости · ${Math.round(trainer.speed * 100)}%` : 'Тренер скорости';
  c.classList.toggle('on', trainer.on);
}
function stopTrainer(msg, keepSpeed) {
  if (!trainer.on) return;
  trainer.on = false;
  trainerLabel();
  if (trainer.speed > trainer.start / 100) addResult(curSong, { acc: 0, speed: trainer.speed });
  if (!keepSpeed) setSpeed(trainer.before, true); // темп и повтор — как до тренера
  if (api) api.isLooping = loop.on;
  if (msg) toast(msg);
}
function startTrainer() {
  if (!api || !curScore) return toast('Сначала открой песню');
  trainer.on = true; trainer.laps = 0; trainer.lastT = 0;
  trainer.speed = trainer.start / 100;
  trainer.before = speed;
  loop.edit = false;
  store.set('trainer', { start: trainer.start, step: trainer.step, target: trainer.target, every: trainer.every });
  setSpeed(trainer.speed, true);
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
      setSpeed(trainer.speed, true);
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
    const looped = loop.on;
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
let scrubPlay = false; // играла ли песня до перемотки пальцем
const hw = createHighway($('#highway canvas'), {
  speed: store.get('hwSpeed', 1),
  onSpeed: (i, name) => { store.set('hwSpeed', i); $('#lane-speed span').textContent = 'Лента: ' + name; },
  canScrub: () => !together.on,
  showNext: () => !fretsShown(), // гриф и так показывает следующую ноту
  onTap: (tick) => {
    if (!api || !curScore) return;
    if (loop.on && loop.edit) return pickLoopBar(barAt(tick), tick);
    if (!practice.on && !together.on) playPause();
  },
  onScrub: (phase, tick) => {
    if (!api || !curScore) return;
    if (phase === 'start') { scrubPlay = api.playerState === 1; if (scrubPlay) api.pause(); return; }
    if (phase === 'move') return;
    if (practice.on) { const i = practice.steps.findIndex((s) => s.tick >= tick - 5); return goStep(i < 0 ? practice.steps.length - 1 : i); }
    api.tickPosition = Math.round(tick);
    if (scrubPlay) api.play();
  },
});
const fretsShown = () => { const c = $('#stage').classList; return c.contains('with-frets') && !c.contains('low') && !orig.on; };
$('#lane-speed span').textContent = 'Лента: ' + hw.speedName;
$('#lane-speed').onclick = () => hw.cycleSpeed();
let hwTempo = 120;
const fretboard = createFretboard($('#fretboard'), () => hw.shown());
function setFrets(on) { store.set('frets', on); $('#chip-frets').classList.toggle('on', on); fretboard.show(on); }
$('#chip-frets').onclick = () => setFrets(!store.get('frets', true));
setFrets(store.get('frets', true));
if (window.ResizeObserver) new ResizeObserver(([e]) => $('#stage').classList.toggle('low', e.contentRect.height < 290)).observe($('#stage'));
function setHighway(on) {
  store.set('hw', on);
  $('#highway').classList.toggle('hidden', !on);
  const cur = on ? 'lane' : viewMode === 'tab' ? 'tabs' : 'notes';
  $$('#view-seg button').forEach((b) => b.classList.toggle('on', b.dataset.v === cur));
  $('#stage').classList.toggle('lane', on);
  if (on && renderedTrack) hw.setTrack(renderedTrack);
  hw.show(on);
}
$$('#view-seg button').forEach((b) => b.addEventListener('click', () => { if (b.dataset.v !== 'lane') setNotes(b.dataset.v === 'notes'); setHighway(b.dataset.v === 'lane'); }));
setHighway(store.get('hw', true));

/* ---------- Режим «Жди меня» ----------
   Курсор стоит на ноте, пока она не прозвучит в микрофон (или во вход USB-процессора), потом идёт дальше.
   Если стоит цикл — проходится только выбранный фрагмент, по кругу. */
const practice = { on: false, steps: [], i: 0, miss: 0, lapMiss: 0, laps: 0, det: null, matcher: null, muteUntil: 0, flashT: 0, track: null };

async function startPractice() {
  if (!api || !curScore || !renderedTrack) return toast('Сначала открой песню');
  if (orig.on) return stopOriginal({ then: startPractice });
  stopTogether();
  if (renderedTrack.isPercussion) return toast('Выбери гитарную или басовую дорожку: «Ещё» → «Дорожки»');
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
  if (currentView !== 'player') return det.stop();
  Object.assign(practice, { on: true, steps, det, matcher: makeMatcher(det.sampleRate), miss: 0, lapMiss: 0, laps: 0, track: renderedTrack, muteUntil: performance.now() + 400 });
  // начинаем с ноты под курсором (или с начала фрагмента)
  const t = api.tickPosition || 0;
  let i = steps.findIndex((s) => s.tick >= t - 5);
  if (i < 0) i = 0;
  $('#view-player').classList.add('practicing', 'waiting');
  keepAwake('practice', true);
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
  if (practice.laps) addResult(curSong, { acc: practice.lastAcc, speed: 1 });
  $('#practice').classList.add('hidden');
  $('#view-player').classList.remove('practicing', 'waiting');
  keepAwake('practice', false);
  $('#chip-wait').classList.remove('on');
  hw.stopWait();
}

function goStep(i) {
  const n = practice.steps.length;
  if (i >= n) {
    practice.laps++;
    practice.lastAcc = Math.round((100 * n) / (n + practice.lapMiss));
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
  if (practice.track !== renderedTrack) return resyncModes();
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
  if (orig.on) return stopOriginal({ then: startTogether });
  if (!playerReady) return toast('Звуки ещё грузятся — секунду');
  if (renderedTrack.isPercussion) return toast('Выбери гитарную или басовую дорожку: «Ещё» → «Дорожки»');
  const steps = buildSteps(renderedTrack, api.playbackRange);
  if (!steps.length) return toast('На этой дорожке нет нот');
  stopPractice();
  stopTrainer();
  if (tuner.listening) stopListening();
  const det = new PitchDetector({ onFrame: onTogetherFrame, interval: 25 });
  try { await det.start(store.get('micId', '')); }
  catch (e) { return toast('Нет доступа к микрофону. Разрешите его в настройках браузера или Telegram', 4500); }
  if (currentView !== 'player') return det.stop();
  Object.assign(together, { on: true, steps, det, matcher: makeMatcher(det.sampleRate, { refractory: 90, needFrames: 1 }) });
  resetRound();
  const el = $('#practice');
  el.classList.remove('hidden'); el.classList.add('together');
  $('#view-player').classList.add('practicing');
  keepAwake('practice', true);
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
  $('#view-player').classList.remove('practicing');
  keepAwake('practice', false);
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
  addResult(curSong, { acc, speed });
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
          setLoop(bar, bar);
          api.tickPosition = api.playbackRange.startTick;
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
          show.onclick = () => { switchTrack(t); drawRows(); };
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
  const useAmp = !!(SOUND_SETS[sfId].amp && AMP.installed);
  if (!curScore) { setAmp({ active: useAmp }); return; }
  ampAuto = detectAmp(curScore);
  const st = savedAmp() || ampAuto;
  setAmp({ active: useAmp, preset: st.preset, drive: st.drive, low: st.low || 0, mid: st.mid || 0, high: st.high || 0 });
}

$('#btn-sound').onclick = () => {
  if (!api) return toast('Сначала открой песню');
  openSheet('Звук', (body) => {
    const ampOn = SOUND_SETS[sfId].amp && AMP.installed;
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
    Object.entries(SOUND_SETS).forEach(([id, f]) => {
      const b = document.createElement('button');
      b.className = 'opt' + (sfId === id ? ' on' : '');
      b.innerHTML = `<span>${esc(f.name)}<br><small>${f.sub}</small></span>${sfId === id ? '✓' : ''}`;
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
    // модель со старыми id Songsterr доучить не на чем: учим заново
    if (m && m.songs.some((s) => s.id && !isOldId(s.id))) return upgradeLead(st, m);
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
          try { songs.push(await fetchTab(s)); } catch (e) { /* пропускаем */ }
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
  if (!getApiBase()) { box.innerHTML = 'Для ИИ нужен воркер: подключи его на вкладке «Песни». Пока работает простой генератор.'; return; }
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
/* --- мои риффы: последние хранятся сами, с сердечком — навсегда --- */
const riffs = () => store.get('riffs', []);
function keepRiff(title, artist, tex, riff) {
  const id = 'r' + Date.now().toString(36) + Math.floor(Math.random() * 1e3).toString(36);
  const { tex: _, ...meta } = riff;
  const list = [{ id, title, artist, tex, riff: meta, at: Date.now() }, ...riffs()];
  let loose = 0;
  store.set('riffs', list.filter((r) => r.fav || ++loose <= 8).slice(0, 60));
  renderRiffs();
  return id;
}
function openSavedRiff(id) {
  const r = riffs().find((x) => x.id === id);
  if (r) loadTex(r.tex, { id: null, title: r.title, artist: r.artist, riff: { ...r.riff, tex: r.tex }, riffSaved: r.id });
}
function renderRiffs() {
  const list = [...riffs()].sort((a, b) => !!b.fav - !!a.fav || b.at - a.at);
  $('#my-riffs-h').classList.toggle('hidden', !list.length);
  const box = $('#my-riffs');
  box.innerHTML = '';
  list.forEach((r) => {
    const row = songRow({ title: r.title, artist: r.artist, riffId: r.id });
    const x = document.createElement('button');
    x.className = 'ver' + (r.fav ? ' fav' : '');
    x.textContent = r.fav ? '♥' : '♡';
    x.setAttribute('aria-label', r.fav ? 'Убрать из сохранённых' : 'Сохранить рифф');
    x.onclick = () => { const all = riffs(); const it = all.find((q) => q.id === r.id); it.fav = !it.fav; store.set('riffs', all); renderRiffs(); updateFav(); };
    $('.go', row).remove();
    row.append(x);
    box.append(row);
  });
}

function openRiff(r) {
  loadTex(r.tex, { riffSaved: keepRiff(r.title, `${r.genre} · ${r.tempo} BPM · ${r.tuning}`, r.tex, r), id: null, title: r.title, artist: `${r.genre} · ${r.tempo} BPM · ${r.tuning}`, riff: r });
}
function openAiRiff(r, st) {
  const meta = { ...r, ai: true, styleKey: st.key, styleName: st.name, style: st };
  const what = r.leadMode === 'solo' ? ' · соло' : r.leadMode === 'melody' ? ' · мелодия' : '';
  const sub = `${st.name}${what} · ${r.tempo} BPM · ${tuningLabel(r.tuning)}`;
  loadTex(r.tex, { riffSaved: keepRiff(r.title, sub, r.tex, meta), id: null, title: r.title, artist: sub, riff: meta });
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
  $('#similar-h').textContent = 'Похожие песни';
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
renderRiffs();


// настройки риффа свёрнуты: главное видно строкой
{
  const sum = () => { $('#riff-sum').textContent = [riffState.mode === 'ai' ? 'ИИ' : 'простой', 'темп ' + $('#tempo-val').textContent.trim(), $('#bars-chips .on').textContent === '8' ? '8 тактов' : '4 такта', $('#riff-tuning').textContent.trim() === 'Как в жанре' ? 'строй жанра' : $('#riff-tuning').textContent.trim()].join(', '); };
  sum();
  new MutationObserver(sum).observe($('#riff-setup .fields'), { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });
  $('#riff-mode').addEventListener('click', sum);
}

/* ---------- Новые кнопки плеера ---------- */
$('#btn-more').addEventListener('click', () => { $('#more-src').classList.toggle('hidden', !$('#more-src .tile:not(.hidden)')); openDrawer('#more-sheet'); });
$('#btn-practice').addEventListener('click', () => openDrawer('#practice-sheet'));
$('#btn-inputs').addEventListener('click', () => { closeDrawers(); openInputs(); });
// после выбора в шторке — закрыть её («Табы» и скорость ленты оставляют открытой, чтобы видеть результат)
['#btn-stop', '#chip-count', '#chip-wait', '#chip-together', '#chip-trainer'].forEach((id) =>
  $(id).addEventListener('click', () => { if (!$('#more-sheet').classList.contains('hidden') || !$('#practice-sheet').classList.contains('hidden')) closeDrawers(); }));
// кнопка «Практика» подсвечивается, пока идёт какой-то режим
new MutationObserver(() => {
  const on = ['#chip-wait', '#chip-together', '#chip-trainer'].some((id) => $(id).classList.contains('on'));
  $('#btn-practice').classList.toggle('on', on);
}).observe($('#practice-sheet'), { subtree: true, attributes: true, attributeFilter: ['class'] });

/* ---------- Дорожка: ритм, соло, бас ---------- */
let roles = {};
const ROLE_NAMES = { rhythm: 'Ритм', lead: 'Соло', bass: 'Бас' };
const roleOf = (t) => Object.keys(ROLE_NAMES).find((k) => roles[k] === t);
function switchTrack(t) {
  if (t === renderedTrack) return;
  renderedTrack = t;
  store.set('trackPref', { ...store.get('trackPref', {}), [songKey()]: curScore.tracks.indexOf(t) });
  hw.setTrack(t); fretboard.setTrack(t); userVol = new Map(); api.renderTracks([t]);
  stopLesson();
  updateHeader(); applyMix(); refreshMap(); resyncModes();
}
$('#role-btn').onclick = () => {
  if (!curScore) return;
  openSheet('Что играешь?', (body) => {
    Object.keys(ROLE_NAMES).filter((k) => roles[k]).forEach((k) => {
      const t = roles[k], b = document.createElement('button');
      b.className = 'opt' + (t === renderedTrack ? ' on' : '');
      b.innerHTML = `<span>${ROLE_NAMES[k]}-${k === 'bass' ? 'партия' : 'гитара'}<br><small>${esc(t.name || '')} · ${trackKind(t)}</small></span>${t === renderedTrack ? '✓' : ''}`;
      b.onclick = () => { closeSheet(); switchTrack(t); };
      body.append(b);
    });
    const all = document.createElement('button');
    all.className = 'ghost';
    all.textContent = 'Все дорожки и громкость';
    all.onclick = () => $('#btn-tracks').click();
    body.append(all);
  });
};

/* ---------- Карта песни ---------- */
let map = { bars: [], sections: [] };
function refreshMap() {
  map = curScore && renderedTrack ? analyse(curScore, renderedTrack) : { bars: [], sections: [] };
  const r = roleOf(renderedTrack);
  $('#role-btn span').textContent = r ? ROLE_NAMES[r] : (renderedTrack && renderedTrack.name) || 'Дорожка';
  const box = $('#songmap');
  box.classList.toggle('hidden', map.sections.length < 2);
  $('#view-player').classList.toggle('has-map', map.sections.length >= 2);
  box.innerHTML = map.sections.map((s, i) => `<button data-i="${i}" class="${s.kind}" style="flex-grow:${s.b - s.a + 1};--h:${(0.22 + 0.78 * s.hard).toFixed(2)}" aria-label="${esc(s.name)}, такты ${s.a + 1}–${s.b + 1}"><span>${esc(s.name)}</span></button>`).join('') + '<i></i>';
  $$('button', box).forEach((b) => (b.onclick = () => {
    const s = map.sections[+b.dataset.i];
    if (loop.on && loop.a === s.a && loop.b === s.b) { clearLoop(); resyncModes(); return toast('Цикл выключен', 1000); }
    stopLesson();
    loop.edit = false;
    setLoop(s.a, s.b, true);
    if (!practice.on) api.tickPosition = api.playbackRange.startTick;
    toast(`${s.name} по кругу: ${barsText(s.a, s.b)}`, 1800);
  }));
  markLooped();
  onMapPosition(api ? api.tickPosition : 0);
}
function markLooped() { $$('#songmap button').forEach((b, i) => { const s = map.sections[i]; b.classList.toggle('looped', !!s && loop.on && loop.a <= s.a && loop.b >= s.b); }); }
// карта заменяет ползунок: ведёшь пальцем — перематываешь, нажимаешь — часть идёт по кругу
{
  const box = $('#songmap');
  let x0 = null, moved = false;
  const seekTo = (x) => {
    const r = box.getBoundingClientRect(), n = curScore.masterBars.length;
    const p = Math.max(0, Math.min(n - 0.001, ((x - r.left) / r.width) * n)), i = Math.floor(p);
    const t = rangeOf(curScore, i, i, api.tickPosition);
    api.tickPosition = Math.round(t.startTick + (p - i) * (t.endTick - t.startTick));
  };
  box.addEventListener('pointerdown', (e) => { x0 = e.clientX; moved = false; });
  box.addEventListener('pointermove', (e) => {
    if (x0 == null || !curScore) return;
    if (!moved && Math.abs(e.clientX - x0) < 8) return;
    if (!moved) { moved = true; box.setPointerCapture(e.pointerId); if (loop.on) { clearLoop(); resyncModes(); } }
    seekTo(e.clientX);
  });
  ['pointerup', 'pointercancel'].forEach((ev) => box.addEventListener(ev, () => { x0 = null; }));
  box.addEventListener('click', (e) => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } }, true);
}
let mapSec = -1;
function onMapPosition(tick) {
  if (!curScore) return;
  const x = playOrder(curScore)[orderAt(curScore, tick)], i = x.bar, n = curScore.masterBars.length;
  const mark = $('#songmap > i');
  if (mark) mark.style.left = (100 * (i + Math.min(1, Math.max(0, (tick - x.start) / (x.end - x.start))))) / n + '%';
  const k = map.sections.findIndex((s) => i >= s.a && i <= s.b);
  if (k !== mapSec) { mapSec = k; $$('#songmap button').forEach((b, x) => b.classList.toggle('now', x === k)); }
  if (curSong && curSong.jam) jamBoard.bar(i);
}

/* ---------- Разбор по фразам ---------- */
const barsText = (a, b) => (a === b ? `такт ${a + 1}` : `такты ${a + 1}–${b + 1}`);
const lesson = { on: false, steps: [], phrases: [], i: 0, key: '', before: 1 };
const lessonKey = (a, b) => `${songKey()}|${curScore.tracks.indexOf(renderedTrack)}|${a}-${b}`;
function chooseLesson() {
  if (!api || !curScore) return toast('Сначала открой песню');
  openSheet('Что разбираем?', (body) => {
    body.innerHTML = '<div class="mixhint">Кусок делится на короткие фразы. Каждая играется медленно, потом быстрее, потом склеивается с прошлыми.</div>';
    const saved = store.get('lessons', {});
    const add = (name, a, b, hard) => {
      const done = saved[lessonKey(a, b)];
      const el = document.createElement('button');
      el.className = 'opt';
      el.innerHTML = `<span>${esc(name)}<br><small>${barsText(a, b)}${done ? ` · пройдено ${Math.round((100 * done.i) / done.n)}%` : ''}</small></span><span class="hardness" style="--h:${Math.round(hard * 100)}%" title="Сложность"><i></i></span>`;
      el.onclick = () => { closeSheet(); startLesson(a, b, name); };
      body.append(el);
    };
    if (loop.on) add('Выбранный цикл', loop.a, loop.b, Math.max(...map.bars.slice(loop.a, loop.b + 1).map((x) => x.hard)));
    const secs = map.sections.filter((s) => s.kind !== 'rest');
    [...secs.filter((s) => s.kind === 'solo'), ...secs.filter((s) => s.kind !== 'solo').sort((a, b) => b.hard - a.hard)].forEach((s) => add(s.name, s.a, s.b, s.hard));
    if (!secs.length) body.insertAdjacentHTML('beforeend', '<div class="empty-list">На этой дорожке нет нот. Выбери другую.</div>');
  });
}
function startLesson(a, b, name) {
  const plan = planLesson(map.bars, a, b);
  if (!plan.steps.length) return toast('В этом куске нет нот');
  stopPractice(); stopTogether(); stopTrainer();
  if (!lesson.on) lesson.before = speed;
  const key = lessonKey(a, b), old = store.get('lessons', {})[key];
  Object.assign(lesson, { on: true, ...plan, key, name, a, b, i: old && old.i < plan.steps.length ? old.i : 0 });
  $('#view-player').classList.add('practicing', 'lessoning');
  $('#lesson').classList.remove('hidden');
  goLesson(lesson.i);
}
function goLesson(i) {
  if (i >= lesson.steps.length) {
    addResult(curSong, { acc: 0, speed: 1 });
    toast(`«${lesson.name}» в полном темпе. Готово! 🔥`, 3500);
    saveLesson(0);
    return stopLesson();
  }
  lesson.i = i;
  const s = lesson.steps[i];
  loop.edit = false;
  setLoop(s.a, s.b);
  setSpeed(s.speed, true);
  $('#ls-title').textContent = s.kind === 'phrase' ? `Фраза ${s.k + 1} из ${lesson.phrases.length}` : s.kind === 'join' ? `Склеиваем: фразы до ${s.k + 1}-й` : 'Весь кусок целиком';
  $('#ls-sub').textContent = `${lesson.name} · ${barsText(s.a, s.b)}`;
  $('#ls-speed').textContent = Math.round(s.speed * 100) + '%';
  $('#ls-prog i').style.width = (100 * i) / lesson.steps.length + '%';
  $('#ls-back').disabled = i === 0;
  api.tickPosition = api.playbackRange.startTick;
  if (playerReady && api.playerState !== 1) setTimeout(() => lesson.on && api.play(), 200);
  saveLesson(i);
}
function saveLesson(i) {
  const all = store.get('lessons', {});
  if (i) all[lesson.key] = { i, n: lesson.steps.length, a: lesson.a, b: lesson.b, name: lesson.name, song: curSong && curSong.id ? slim(curSong) : null, track: curScore.tracks.indexOf(renderedTrack), at: Date.now() };
  else if (lesson.i) delete all[lesson.key];
  store.set('lessons', Object.fromEntries(Object.entries(all).sort((x, y) => y[1].at - x[1].at).slice(0, 80)));
}
function stopLesson() {
  if (!lesson.on) return;
  lesson.on = false;
  $('#lesson').classList.add('hidden');
  $('#view-player').classList.remove('practicing', 'lessoning');
  api.pause();
  clearLoop();
  setSpeed(lesson.before, true);
}
$('#btn-lesson').onclick = () => { closeDrawers(); chooseLesson(); };
$('#ls-ok').onclick = () => goLesson(lesson.i + 1);
$('#ls-back').onclick = () => goLesson(Math.max(0, lesson.i - 1));
$('#ls-hard').onclick = () => { setSpeed(speed - 0.1, true); $('#ls-speed').textContent = Math.round(speed * 100) + '%'; toast('Медленнее. Сначала чисто, потом быстро', 1400); };
$('#ls-close').onclick = () => stopLesson();

/* ---------- Джем ---------- */
const jamBoard = createJamBoard($('#jam-board'));
const jamSt = Object.assign({ style: 'rock', key: 4, bpm: 112, tuning: 'std' }, store.get('jam', {}));
function openJam() {
  openSheet('Джем', (body) => {
    const draw = () => {
      const chips = (list, cur, attr) => list.map(([k, v]) => `<button class="chip${k === cur ? ' on' : ''}" data-${attr}="${k}">${v}</button>`).join('');
      body.innerHTML = `<div class="mixhint">Бас и барабаны играют по кругу, а на грифе видно, какие ноты подходят прямо сейчас.</div>
        <h3>Стиль</h3><div class="wrap">${chips(Object.entries(JAMS).map(([k, v]) => [k, v.name]), jamSt.style, 's')}</div>
        <h3>Тональность</h3><div class="wrap">${chips(NOTE_NAMES.map((n, i) => [i, n]), jamSt.key, 'k')}</div>
        <h3>Строй</h3><div class="wrap">${chips(TUNINGS.filter((t) => t.notes.length === 6 && !/dadgad|open/.test(t.id)).map((t) => [t.id, t.name]), jamSt.tuning, 't')}</div>
        <div class="stepper"><div>Темп <b>${jamSt.bpm}</b> BPM</div><div class="ctrls"><button class="mini" data-b="-4">−</button><button class="mini" data-b="4">+</button></div></div><button class="primary">Играть</button>`;
      $$('[data-s]', body).forEach((b) => (b.onclick = () => { jamSt.style = b.dataset.s; jamSt.bpm = JAMS[jamSt.style].bpm; draw(); }));
      $$('[data-k]', body).forEach((b) => (b.onclick = () => { jamSt.key = +b.dataset.k; draw(); }));
      $$('[data-t]', body).forEach((b) => (b.onclick = () => { jamSt.tuning = b.dataset.t; draw(); }));
      $$('[data-b]', body).forEach((b) => (b.onclick = () => { jamSt.bpm = Math.max(50, Math.min(220, jamSt.bpm + +b.dataset.b)); draw(); }));
      $('.primary', body).onclick = () => { closeSheet(); playJam(); };
    };
    draw();
  });
}
function playJam() {
  store.set('jam', jamSt);
  const j = buildJam({ ...jamSt, tuning: getTuning(jamSt.tuning).notes });
  loadTex(j.tex, { id: null, title: j.title, artist: NOTE_NAMES[j.key], jam: j });
}
$('#btn-jam').onclick = openJam;
$('#chip-jam').onclick = openJam;

/* ---------- Тренировка ---------- */
const WO_STAGES = { warm: ['Разминка', 3], tech: ['Техника', 4], scale: ['Гамма', 3], song: ['Песня', 5], jam: ['Джем', 3] }; // название и доля времени
function woCfg() { const c = { min: 15, on: ['warm', 'tech', 'scale', 'song'], ...store.get('workoutCfg', {}) }; return c; }
// целые минуты по долям: у каждого этапа хотя бы одна, в сумме ровно total
function splitMinutes(weights, total) {
  const sum = weights.reduce((a, b) => a + b, 0);
  const raw = weights.map((w) => (w / sum) * total), out = raw.map((x) => Math.max(1, Math.floor(x)));
  while (out.reduce((a, b) => a + b, 0) > total) out[out.indexOf(Math.max(...out))]--;
  while (out.reduce((a, b) => a + b, 0) < total) { let k = 0; raw.forEach((x, i) => { if (x - out[i] > raw[k] - out[k]) k = i; }); out[k]++; }
  return out;
}
const workout = { on: false, i: 0, left: 0, steps: [], timer: 0 };
let afterLoad = null; // что сделать, когда песня откроется
function workoutSteps() {
  const day = Math.floor(Date.now() / 864e5);
  const techs = TECH_ALL.filter((t) => t.id !== 'chrom');
  const go = (o) => () => { $('#btn-scales').click(); scales.set(o); $('.sc-scroll').scrollTop = 0; };
  const saved = Object.values(store.get('lessons', {})).filter((x) => x.song).sort((a, b) => b.at - a.at)[0];
  const l = lib();
  const song = saved ? saved.song : Object.values(l.status).filter((x) => x.st === 'learn').sort((a, b) => b.at - a.at)[0] || favorites.list()[0] || history.list()[0];
  const cfg = woCfg(), min = cfg.min;
  // песни ещё нет — вместо неё джем (но не два джема подряд)
  const on = song || !cfg.on.includes('song') ? cfg.on : [...cfg.on.filter((k) => k !== 'song' && k !== 'jam'), 'jam'];
  const mins = splitMinutes(on.map((k) => WO_STAGES[k][1]), min);
  const steps = [];
  on.forEach((k, i) => {
    const m = mins[i];
    if (k === 'warm') steps.push({ name: 'Разминка: 1-2-3-4', min: m, run: go({ mode: 'tech', tech: 'chrom' }) });
    if (k === 'tech') { // в длинной тренировке — несколько упражнений подряд
      const n = Math.max(1, Math.min(4, Math.round(m / 5)));
      splitMinutes(Array(n).fill(1), m).forEach((x, q) => { const t = techs[(day + q) % techs.length]; steps.push({ name: 'Техника: ' + t.name, min: x, run: go({ mode: 'tech', tech: t.id }) }); });
    }
    if (k === 'scale') steps.push({ name: 'Гамма дня', min: m, run: go('daily') });
    if (k === 'jam') steps.push({ name: 'Джем', min: m, run: playJam });
    if (k === 'song') steps.push({
      name: (saved ? saved.name : 'Трудный кусок') + ': ' + song.title, min: m,
      run: () => {
        afterLoad = () => {
          if (saved && curScore.tracks[saved.track]) { switchTrack(curScore.tracks[saved.track]); return startLesson(saved.a, saved.b, saved.name); }
          const hard = map.sections.filter((s) => s.kind !== 'rest').sort((a, b) => b.hard - a.hard)[0];
          if (hard) startLesson(hard.a, Math.min(hard.b, hard.a + 15), hard.name);
        };
        openSong(song);
      },
    });
  });
  return steps;
}
function renderTrain() {
  const c = woCfg();
  $('#wo-plan').textContent = `${c.min} минут: ${c.on.map((k) => WO_STAGES[k][0].toLowerCase()).join(', ')}`;
  drawToday();
}
$('#wo-start').onclick = () => startWorkout();
$('#wo-cfg').onclick = () => openWorkoutCfg();
function openWorkoutCfg() {
  openSheet('Тренировка', (body) => {
    const draw = () => {
      const c = woCfg();
      body.innerHTML = `<h3>Сколько минут</h3><div class="seg">${[5, 15, 30, 60].map((m) => `<button data-m="${m}"${m === c.min ? ' class="on"' : ''}>${m}</button>`).join('')}</div>
        <h3>Что в неё входит</h3><div class="wrap">${Object.entries(WO_STAGES).map(([k, v]) => `<button class="chip${c.on.includes(k) ? ' on' : ''}" data-k="${k}">${v[0]}</button>`).join('')}</div>
        <div class="plan">${workoutSteps().map((s) => `<span>${esc(s.name)}</span><span>${s.min} мин</span>`).join('')}</div><button class="primary">Начать</button>`;
      $$('[data-m]', body).forEach((b) => (b.onclick = () => { store.set('workoutCfg', { ...c, min: +b.dataset.m }); draw(); renderTrain(); }));
      $$('[data-k]', body).forEach((b) => (b.onclick = () => {
        const has = c.on.includes(b.dataset.k);
        if (has && c.on.length === 1) return toast('Оставь хотя бы один этап', 1500);
        store.set('workoutCfg', { ...c, on: Object.keys(WO_STAGES).filter((k) => (k === b.dataset.k ? !has : c.on.includes(k))) });
        draw(); renderTrain();
      }));
      $('.primary', body).onclick = () => { closeSheet(); startWorkout(); };
    };
    draw();
  });
}
function startWorkout() {
  Object.assign(workout, { on: true, steps: workoutSteps(), i: -1 });
  $('#workout').classList.remove('hidden');
  clearInterval(workout.timer);
  workout.timer = setInterval(() => {
    if (document.hidden) return;
    workout.left--;
    if (workout.left <= 0) { if (navigator.vibrate) navigator.vibrate(200); nextWorkout(); } else drawWorkout();
  }, 1000);
  keepAwake('workout', true);
  nextWorkout();
}
function nextWorkout() {
  workout.i++;
  const s = workout.steps[workout.i];
  if (!s) return stopWorkout(true);
  workout.left = s.min * 60;
  drawWorkout();
  closeSheet(); closeDrawers();
  afterLoad = null;
  s.run();
}
function drawWorkout() {
  const s = workout.steps[workout.i];
  $('#wo-name').textContent = s.name;
  $('#wo-sub').textContent = `${workout.i + 1} из ${workout.steps.length} · ${Math.floor(workout.left / 60)}:${String(workout.left % 60).padStart(2, '0')}`;
}
function stopWorkout(done) {
  workout.on = false;
  clearInterval(workout.timer);
  keepAwake('workout', false);
  afterLoad = null;
  $('#workout').classList.add('hidden');
  if (scales) scales.stop();
  if (done) { stopLesson(); if (api) api.pause(); toast(`Тренировка готова! ${streak() > 1 ? streak() + ' ' + plural(streak(), 'день', 'дня', 'дней') + ' подряд' : 'Возвращайся завтра'} 🔥`, 4000); }
  if (currentView === 'train') renderTrain();
}
$('#wo-next').onclick = nextWorkout;
$('#wo-close').onclick = () => stopWorkout(false);

/* ---------- История занятий ---------- */
setInterval(() => { if (!document.hidden && ((api && api.playerState === 1) || practice.on || (scales && scales.playing))) addSeconds(5); }, 5000);
function drawToday() {
  const min = week()[6].min, d = streak();
  $('#btn-history small').textContent = min || d ? `Сегодня ${min} мин${d > 1 ? ` · ${d} ${plural(d, 'день', 'дня', 'дней')} подряд` : ''}` : 'Минуты по дням и точность по песням';
}
$('#btn-history').onclick = () => {
  openSheet('История занятий', (body) => {
    const w = week(), max = Math.max(10, ...w.map((x) => x.min));
    const total = w.reduce((a, x) => a + x.min, 0);
    body.innerHTML = `<div class="week">${w.map((x) => `<div><small>${x.min || ''}</small><i style="height:${Math.round((x.min / max) * 72) + 3}px"></i><span>${x.label}</span></div>`).join('')}</div>
      <div class="mixhint">За неделю ${total} мин${streak() > 1 ? ` · ${streak()} ${plural(streak(), 'день', 'дня', 'дней')} подряд` : ''}. Считается время, когда играет песня, практика или тренажёр.</div><h3>Песни</h3>`;
    const list = results();
    if (!list.length) body.insertAdjacentHTML('beforeend', '<div class="empty-list">Сыграй песню в «Играй вместе» или «Жди меня», и здесь появится точность.</div>');
    list.forEach((r) => {
      const b = document.createElement('button');
      b.className = 'opt';
      const when = new Date(r.at).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
      b.innerHTML = `<span>${esc(r.title)}<br><small>${esc(r.artist || '')} · ${when} · ${r.runs} ${plural(r.runs, 'раз', 'раза', 'раз')}</small></span><span class="res">${r.best ? `<b>${r.best}%</b><small>темп ${r.bestSpeed}%</small>` : `<b>${r.speed}%</b><small>темп</small>`}</span>`;
      b.onclick = () => { closeSheet(); openSong({ id: r.id, title: r.title, artist: r.artist }); };
      body.append(b);
    });
  });
};

/* ---------- Что выучить: случайная песня ---------- */
// группы пользователя: что вписал сам, а сначала — из избранного, списков и недавних
function myBands() {
  const own = store.get('pickBands', null);
  if (own) return own;
  const seen = new Map();
  [...favorites.list(), ...Object.values(lib().status), ...lib().lists.flatMap((p) => p.songs), ...history.list()]
    .forEach((s) => { if (s.artist && !isOwn(s.id) && s.artist !== 'Свой файл' && !seen.has(flat(s.artist))) seen.set(flat(s.artist), s.artist); });
  return [...seen.values()].slice(0, 20);
}
const HARD_NAMES = [[0.25, 'лёгкая'], [0.5, 'средняя'], [9, 'сложная']];
async function songFacts(song) { // строй, темп и сложность — из самого файла
  const score = parseScore(await fetchFile(song.id));
  const main = pickRoles(score).main || score.tracks.find((t) => !t.isPercussion);
  const tun = main && main.staves[0].stringTuning.tunings;
  const played = main ? analyse(score, main).sections.filter((s) => s.kind !== 'rest') : [];
  const top = Math.max(0, ...played.map((s) => s.hard));
  return [tun && tun.length ? matchTuning([...tun].reverse()) || 'свой строй' : '', Math.round(score.tempo) + ' BPM', played.length ? HARD_NAMES.find(([x]) => top < x)[1] : ''].filter(Boolean).join(' · ');
}
function openPick() {
  let src = store.get('pickSrc', 'mine'), job = 0, song = null, drop = null;
  const forget = () => { if (drop) forgetFile(drop); drop = null; }; // показанные, но не открытые песни память не занимают
  openSheet('Что выучить?', (body) => {
    body.innerHTML = '<div class="chips" id="pk-src"></div><div id="pk-bands"></div><div class="pick-res" id="pk-res"></div><div id="pk-btns"></div>';
    const res = $('#pk-res', body), btns = $('#pk-btns', body);
    const drawSrc = () => {
      const box = $('#pk-src', body);
      box.innerHTML = [['mine', 'Мои группы'], ['any', 'Любой жанр'], ...Object.entries(STYLES).map(([k, v]) => [k, v.name])].map(([k, v]) => `<button class="chip${k === src ? ' on' : ''}" data-s="${k}">${v}</button>`).join('');
      $$('button', box).forEach((b) => (b.onclick = () => { src = b.dataset.s; store.set('pickSrc', src); drawSrc(); drawBands(); roll(); }));
      const on = $('.on', box); if (on) box.scrollLeft = on.offsetLeft - box.offsetLeft - 60;
    };
    const drawBands = () => {
      const box = $('#pk-bands', body);
      box.innerHTML = '';
      if (src !== 'mine') return;
      const list = myBands();
      box.innerHTML = `<form class="search new-list"><input placeholder="Добавить группу" maxlength="60" enterkeyhint="done" autocomplete="off"><button class="chip">Добавить</button></form><div class="wrap">${list.map((x, i) => `<button class="chip" data-i="${i}" aria-label="Убрать ${esc(x)}">${esc(x)} ✕</button>`).join('')}</div>`;
      $$('[data-i]', box).forEach((b) => (b.onclick = () => { store.set('pickBands', list.filter((x, i) => i !== +b.dataset.i)); drawBands(); }));
      $('form', box).onsubmit = (e) => {
        e.preventDefault();
        const add = $('input', box).value.split(',').map((x) => x.trim()).filter((x) => x && !list.some((y) => flat(y) === flat(x)));
        if (!add.length) return;
        store.set('pickBands', [...list, ...add]);
        drawBands();
        if (!song) roll();
      };
    };
    const buttons = () => {
      btns.innerHTML = `<div class="two">${song ? '<button class="chip" data-a="want">В «Хочу»</button>' : ''}<button class="chip" data-a="next">${song ? 'Другая' : 'Выбрать песню'}</button>${song ? '<button class="primary" data-a="open">Играть</button>' : ''}</div>`;
      $$('button', btns).forEach((b) => (b.onclick = {
        next: roll,
        open: () => { drop = null; closeSheet(); openSong(song); },
        want: () => { const n = lib(); n.status[song.id] = { ...slim(song), st: 'want', at: Date.now() }; store.set('lib', n); drop = null; b.textContent = 'В списке ✓'; b.disabled = true; if (currentView === 'songs') renderSongs(); },
      }[b.dataset.a]));
    };
    async function roll() {
      const my = ++job;
      const alive = () => my === job && res.isConnected;
      forget(); song = null; btns.innerHTML = '';
      const bands = src === 'mine' ? myBands() : src === 'any' ? [...new Set(Object.values(STYLES).flatMap((s) => s.artists))] : STYLES[src].artists;
      if (!bands.length) { res.innerHTML = '<span>Впиши группы, которые слушаешь, и я выберу из них песню.</span>'; return; }
      res.innerHTML = '<span>Выбираю…</span>';
      const seen = store.get('pickSeen', []);
      const known = new Set([...Object.values(lib().status).filter((x) => x.st !== 'want').map((x) => flat(x.artist) + '|' + flat(x.title)), ...seen]);
      try {
        const g = await pickSong(bands, { search: searchSongs, skip: (x) => known.has(x.key) });
        if (!alive()) return;
        if (!g) { store.set('pickSeen', []); res.innerHTML = '<span>Новых песен не нашлось. Добавь ещё групп или нажми ещё раз: начну по второму кругу.</span>'; return buttons(); }
        store.set('pickSeen', [g.key, ...seen].slice(0, 150));
        const v = g.versions.find((x) => x.id === verPref()[g.key]) || g.versions[0];
        song = { ...v, title: g.title };
        res.innerHTML = `<b>${esc(g.title)}</b><span>${esc(g.artist)}</span><small>Смотрю строй и сложность…</small>`;
        buttons();
        if (!history.list().some((x) => x.id === v.id) && !isSaved(v.id)) drop = v.id;
        const facts = await songFacts(song).catch(() => 'Строй и сложность узнать не вышло');
        if (alive()) $('small', res).textContent = facts;
      } catch (e) {
        if (alive()) { res.innerHTML = `<span>${esc(errText(e))}</span>`; buttons(); }
      }
    }
    drawSrc(); drawBands(); roll();
  });
}

/* ---------- Оригинал с YouTube ----------
   alphaTab переключается на внешний плеер (режим 4): время идёт от видео, курсор, лента, цикл и скорость те же. */
const origRec = () => store.get('yt', {})[songKey()];
function saveOrig(rec) {
  const all = store.get('yt', {});
  delete all[orig.key];
  if (rec) all[orig.key] = rec;
  store.set('yt', Object.fromEntries(Object.entries(all).slice(-300)));
}
function restorePlayer(tick) { // новый плеер ничего не помнит: скорость, цикл, метроном, место
  api.playbackSpeed = speed;
  api.metronomeVolume = !orig.on && $('#chip-metro').classList.contains('on') ? 1 : 0;
  api.countInVolume = !orig.on && $('#chip-count').classList.contains('on') ? 1 : 0;
  applyLoop();
  if (trainer.on) api.isLooping = true;
  api.tickPosition = tick;
}
function setPlayerMode(mode) {
  api.settings.player.playerMode = mode;
  api.updateSettings();
  api.loadMidiForScore();
}
// «Enter Sandman 2» в каталоге — вторая версия таба, а не название песни
function origQuery() {
  const cut = curSong.title.replace(/\s+\d+$/, '');
  const title = cut !== curSong.title && curScore && flat(curScore.title || '') === flat(cut) ? cut : curSong.title;
  const bars = api.tickCache ? barTimes(api.tickCache) : [];
  return { id: curSong.srcId || '', artist: curSong.artist || (curScore && curScore.artist) || '', title, ms: bars.length ? bars[bars.length - 1].ms : 0 };
}
const mmss = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
// список найденных видео; ссылка — запасной вариант
function askVideo(found) {
  openSheet('Оригинал с YouTube', (body) => {
    const query = origQuery(), song = curSong;
    const q = encodeURIComponent(`${query.artist} ${query.title}`.trim());
    body.innerHTML = `<div class="yt-list"><div class="spinner-line">Ищу на YouTube…</div></div>
      <h3>Или своя ссылка</h3>
      <a class="chip yt-find" target="_blank" rel="noopener" href="https://www.youtube.com/results?search_query=${q}">Открыть YouTube ↗</a>
      <input class="field" id="yt-link" type="url" inputmode="url" placeholder="https://youtu.be/…" autocomplete="off"><button class="primary">Включить</button>`;
    $('.yt-find', body).addEventListener('click', (e) => { if (tg && tg.initData && tg.openLink) { e.preventDefault(); tg.openLink(e.currentTarget.href); } });
    $('.primary', body).onclick = () => {
      const id = parseVideoId($('#yt-link', body).value);
      if (!id) return toast('Это не похоже на ссылку YouTube');
      closeSheet();
      startOriginal({ v: id, pts: [] });
    };
    const box = $('.yt-list', body);
    const show = ({ shared, list, why }) => {
      if (!box.isConnected || curSong !== song) return;
      const now = (origRec() || {}).v;
      box.innerHTML = list.length ? '' : `<div class="mixhint">${esc(why || 'Похожих видео не нашлось.')}</div>`;
      for (const x of list) {
        const b = document.createElement('button');
        b.className = 'yt-item' + (x.v === now ? ' on' : '');
        b.innerHTML = `<img src="https://i.ytimg.com/vi/${esc(x.v)}/default.jpg" alt="" loading="lazy"><span><b>${esc(x.title)}</b><small>${esc(x.channel)} · ${mmss(x.ms)}</small></span>`;
        b.onclick = () => {
          closeSheet();
          const old = origRec();
          startOriginal(old && old.v === x.v ? old : shared && shared.v === x.v ? shared : { v: x.v, pts: [] });
        };
        box.append(b);
      }
    };
    if (found) show(found);
    else findOriginal(query, true).then(show).catch((e) => { box.innerHTML = `<div class="mixhint">${esc(errText(e))}</div>`; });
  });
}
// нажали «Оригинал»: своё видео, потом общее с точками, потом лучшее из поиска
async function openOriginal() {
  if (orig.finding) return;
  if (!playerReady) return toast('Звуки ещё грузятся — секунду');
  const mine = origRec();
  if (mine) return startOriginal(mine);
  if (!getApiBase()) return askVideo({ list: [], why: 'Поиск не подключён. Вставь ссылку сам' });
  const song = curSong;
  orig.finding = true;
  updateOrigBtn();
  $('#video').classList.remove('hidden');
  $('#video').innerHTML = '<div class="spinner-line">Ищу оригинал на YouTube…</div>';
  let r = null, err = null;
  try { r = await findOriginal(origQuery()); } catch (e) { err = e; }
  orig.finding = false;
  if (!orig.on && !orig.busy) $('#video').classList.add('hidden');
  updateOrigBtn();
  if (curSong !== song || currentView !== 'player' || orig.on || orig.busy) return;
  if (err) return askVideo({ list: [], why: errText(err) });
  if (r.shared) { await startOriginal(r.shared); if (orig.on && orig.pts.length) toast('Таб уже подстроен под это видео', 3000); return; }
  const sure = r.list.filter((x) => x.sure);
  if (!sure.length) return askVideo(r); // уверенного варианта нет: пусть выберет сам
  startOriginal({ v: sure[0].v, pts: [] }, sure.slice(1));
}
// spare — запасные видео: если автор запретил показ, берём следующее
async function startOriginal(rec, spare = []) {
  if (!api || !curScore || orig.busy) return;
  stopPractice(); stopTogether(); stopLesson();
  const score = curScore, tick = orig.on ? 0 : api.tickPosition, back = api.settings.player.playerMode;
  if (api.playerState === 1) api.pause();
  if (orig.v) { orig.v.destroy(); orig.v = null; }
  orig.busy = true;
  $('#video').classList.remove('hidden');
  $('#video').innerHTML = '<div class="spinner-line">Открываю YouTube…</div>';
  const next = () => startOriginal({ v: spare[0].v, pts: [] }, spare.slice(1));
  let v = null;
  try { v = await createVideo($('#video'), rec.v, { state: onVideoState, time: onVideoTime, rate: showRate, error: (t, code) => (code && spare.length && orig.v === v && !orig.pts.length ? next() : toast(t, 5000)) }); }
  catch (e) {
    orig.busy = false;
    if (e.code && spare.length && score === curScore && currentView === 'player') return next();
    if (orig.on) { orig.on = false; leaveOriginal({}); } else $('#video').classList.add('hidden');
    return toast(e.message, 5000);
  }
  orig.busy = false;
  if (score !== curScore || currentView !== 'player') { // пока грузилось, открыли другое
    v.destroy(); $('#video').classList.add('hidden');
    if (orig.on) { orig.on = false; leaveOriginal({}); }
    return;
  }
  if (!orig.on) orig.mode = back;
  Object.assign(orig, { on: true, v, key: songKey(), pts: rec.pts || [], back: null, fresh: false });
  if (!origRec() || origRec().v !== rec.v) saveOrig({ v: rec.v, pts: orig.pts });
  sounds.away(true);
  setPlayerMode(window.alphaTab.PlayerMode.EnabledExternalMedia);
  api.player.output.handler = {
    get backingTrackDuration() { return v.duration; },
    get playbackRate() { return v.rate; },
    set playbackRate(x) { v.setRate(x); clearTimeout(orig.rateT); orig.rateT = setTimeout(() => orig.on && showRate(), 700); },
    get masterVolume() { return 1; },
    set masterVolume(x) { v.setVolume(x); },
    seekTo(ms) { if (orig.pts.length) v.seek(toVideo(orig.pts, ms * api.playbackSpeed)); },
    play() {
      v.play();
      clearTimeout(orig.playT);
      orig.playT = setTimeout(() => { if (orig.v === v && v.state !== 'play' && v.state !== 'load') { api.pause(); toast('Нажми ▶ на самом видео: в первый раз браузер просит это сделать', 4500); } }, 2500);
    },
    pause() { clearTimeout(orig.playT); v.pause(); },
  };
  $('#view-player').classList.add('original');
  restorePlayer(tick);
  onSounds({ ready: true });
  updateOrigBtn();
  if (!orig.pts.length) startSync();
}
function showRate() {
  const r = orig.v ? orig.v.rate : speed;
  $('#btn-speed').textContent = Math.round(r * 100) + '%';
  if (Math.abs(r - speed) > 0.01 && !orig.rateTold) { orig.rateTold = true; toast(`YouTube не умеет ${Math.round(speed * 100)}%, взял ближайшую: ${Math.round(r * 100)}%`, 3500); }
}
function onVideoState(s) {
  if (!orig.on || !orig.pts.length) return;
  if (s === 'play' && api.playerState !== 1) api.play();
  if ((s === 'pause' || s === 'end') && api.playerState === 1) api.pause();
}
function onVideoTime(ms) {
  if (!orig.on || !orig.pts.length) return;
  if (api.playerState === 1) api.player.output.updatePosition(Math.max(0, toTab(orig.pts, ms)) / api.playbackSpeed);
  if (orig.sync) drawSync();
}
// then — что сделать, когда синтезатор снова готов
function stopOriginal(o = {}) {
  stopSync();
  if (!orig.on) return;
  orig.on = false;
  const tick = o.silent ? 0 : api.tickPosition, play = api.playerState === 1 && !o.silent && !o.then;
  api.pause();
  leaveOriginal({ tick, play, then: o.then });
}
function leaveOriginal(back) {
  clearTimeout(orig.rateT); clearTimeout(orig.playT);
  if (orig.v) orig.v.destroy();
  orig.v = null;
  orig.back = { tick: 0, ...back };
  $('#video').classList.add('hidden');
  $('#view-player').classList.remove('original');
  sounds.away(false);
  setPlayerMode(orig.mode);
  sounds.need(sfId, curScore);
  $('#btn-speed').textContent = Math.round(speed * 100) + '%';
  updateOrigBtn();
}
$('#src-synth').onclick = () => { if (orig.on) stopOriginal(); };
$('#src-orig').onclick = () => { if (!orig.on && !orig.busy) openOriginal(); };
$('#orig-other').onclick = () => askVideo();
$('#orig-sync').onclick = () => startSync();
$('#tile-sync').onclick = () => { closeDrawers(); startSync(); };
$('#tile-other').onclick = () => askVideo();

/* Подстройка: нажимаешь в начале такта, таб прилипает к видео. Одной точки хватает, чтобы пошло;
   чем больше точек по песне, тем точнее (живая запись плавает по темпу). */
function startSync() {
  if (!orig.on) return;
  orig.sync = true;
  orig.bars = barTimes(api.tickCache);
  // первый такт, где хоть кто-то играет
  const n = curScore.masterBars.findIndex((m, i) => curScore.tracks.some((t) => t.staves[0].bars[i] && t.staves[0].bars[i].voices.some((v) => v.beats.some((b) => !b.isRest))));
  orig.first = Math.max(0, n);
  $('#view-player').classList.add('syncing');
  $('#sync').classList.remove('hidden');
  drawSync();
}
function stopSync() {
  orig.sync = false;
  $('#sync').classList.add('hidden');
  $('#view-player').classList.remove('syncing');
}
const nearBar = (ms) => orig.bars.reduce((a, b) => (Math.abs(b.ms - ms) < Math.abs(a.ms - ms) ? b : a));
function drawSync() {
  const n = orig.pts.length;
  $('#sync-bar').classList.toggle('hidden', n > 0);
  $('#sync-fine').classList.toggle('hidden', !n);
  $('#sync-bar b').textContent = orig.first + 1;
  $('#sync-text').textContent = !n ? 'Включи видео. Как только услышишь первую ноту этого такта, нажми кнопку.'
    : n === 1 ? 'Таб поехал. Если уплывает, нажми ещё раз ровно в начале любого такта, лучше ближе к концу песни.' : `Точек: ${n}. Где таб уплывает, нажми в начале такта ещё раз.`;
  $('#sync-hit').textContent = !n ? `Такт ${orig.first + 1} — сейчас!` : `Начало такта ${nearBar(toTab(orig.pts, orig.v.now())).bar + 1}`;
}
$$('#sync-bar button').forEach((b) => (b.onclick = () => { orig.first = Math.max(0, Math.min(curScore.masterBars.length - 1, orig.first + +b.dataset.d)); drawSync(); }));
$('#sync-hit').onclick = () => {
  if (orig.v.state !== 'play') return toast('Сначала включи видео');
  const vid = orig.v.now(), was = orig.pts.length;
  const bar = was ? nearBar(toTab(orig.pts, vid)) : orig.bars.find((b) => b.bar === orig.first) || orig.bars[0];
  const pts = addAnchor(orig.pts, bar.ms, vid);
  if (!pts) return toast('Не похоже на начало такта. Попробуй ещё раз');
  orig.pts = pts;
  orig.fresh = true;
  saveOrig({ v: origRec().v, pts });
  if (!was) onVideoState('play');
  drawSync();
};
$$('#sync-fine button').forEach((b) => (b.onclick = () => {
  orig.pts = orig.pts.map(([t, v]) => [t, v + +b.dataset.ms]);
  orig.fresh = true;
  saveOrig({ v: origRec().v, pts: orig.pts });
}));
$('#sync-reset').onclick = () => { api.pause(); orig.pts = []; saveOrig({ v: origRec().v, pts: [] }); drawSync(); };
$('#sync-done').onclick = () => {
  if (!orig.pts.length) { stopOriginal(); return; }
  if (orig.fresh && curSong.srcId) shareSync(curSong.srcId, origRec().v, orig.pts); // пригодится всем, кто откроет этот таб
  orig.fresh = false;
  stopSync();
};

/* ---------- Пустой плеер, клавиатура, офлайн ---------- */
$('#empty-find').onclick = () => { showView('songs'); $('#search-input').focus(); };
$('#empty-riff').onclick = () => showView('riff');
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closeSheet(); closeDrawers(); return; }
  if (currentView !== 'player' || e.target.closest('input, select, textarea') || !curScore || !api) return;
  if (e.key === ' ') { e.preventDefault(); if (!e.repeat) playPause(); }
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    const o = playOrder(curScore), i = orderAt(curScore, api.tickPosition) + (e.key === 'ArrowRight' ? 1 : -1);
    api.tickPosition = o[Math.max(0, Math.min(o.length - 1, i))].start;
  }
});
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
