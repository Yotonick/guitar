// Режим «Жди меня»: плеер стоит на ноте, пока она не прозвучит в микрофон.
// Здесь только логика (без интерфейса): список нот дорожки и проверка «звучит ли нужная нота».
import { yin } from './tuner.js';

const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

/* ---------- Ноты дорожки ----------
   Шаг = одна доля с нотами (паузы, лиги-продолжения и глушёные «x» пропускаются).
   range: { startTick, endTick } — только выбранный фрагмент (цикл). */
export function buildSteps(track, range) {
  const steps = [];
  const staff = track && track.staves && track.staves[0];
  if (!staff) return steps;
  for (const bar of staff.bars) {
    const voice = bar.voices[0];
    if (!voice) continue;
    for (const beat of voice.beats) {
      if (beat.isRest || !beat.notes || !beat.notes.length) continue;
      const tick = beat.absolutePlaybackStart;
      if (range && (tick < range.startTick || tick >= range.endTick)) continue;
      const notes = beat.notes
        .filter((n) => !n.isTieDestination && !n.isDead)
        .map((n) => ({ midi: n.realValue, string: n.string, fret: n.fret, strings: staff.stringTuning.tunings.length || 6 }));
      if (!notes.length) continue;
      notes.sort((a, b) => a.midi - b.midi);
      steps.push({ beat, tick, bar: bar.index, notes });
    }
  }
  return steps;
}

/* ---------- Периодичность сигнала на заданном периоде ----------
   0 — сигнал точно повторяется через tau отсчётов, ~1 — не связан. Работает и на тихой струне без усиления:
   нам не надо угадывать ноту, только проверить нужную. */
function aperiodicity(x, tau) {
  const W = Math.min(2048, x.length - tau - 1);
  if (W < 256) return 1;
  let num = 0, den = 0;
  for (let j = 0; j < W; j++) {
    const a = x[j], b = x[j + tau];
    num += (a - b) * (a - b);
    den += a * a + b * b;
  }
  return den > 0 ? num / den : 1;
}
function aperiodicityAt(x, period) {
  const t0 = Math.round(period);
  let best = 1;
  for (let t = t0 - 1; t <= t0 + 1; t++) if (t > 1) best = Math.min(best, aperiodicity(x, t));
  return best;
}

/* Период, на котором повторяется вся доля: одиночная нота — её период; квинта, кварта, октава, пауэр-аккорд —
   общий период (у квинты это 2 периода нижней ноты). Если общего нет в пределах окна — null. */
export function chordPeriod(midis, sampleRate, maxTau = 2000) {
  const fs = midis.map(midiHz);
  const low = fs[0];
  for (let m = 1; m <= 4; m++) {
    const f0 = low / m;
    const ok = fs.every((f) => { const r = f / f0; return Math.abs(r - Math.round(r)) < 0.03 * Math.round(r); });
    if (ok && sampleRate / f0 <= maxTau) return sampleRate / f0;
  }
  return null;
}

/* ---------- Проверка ----------
   frame(buf, nowMs) возвращает { hit, miss, heard } для текущей цели.
   Засчитывается, когда после начала шага был щипок (рост громкости) и нужная нота держится 2 кадра подряд. */
// opts: refractory — мин. пауза между щипками (мс), needFrames — сколько кадров подряд держится нота
export function makeMatcher(sampleRate, opts = {}) {
  const REFR = opts.refractory ?? 200, NEED = opts.needFrames ?? 2;
  const diff = new Float32Array(2048);
  let floor = 0.002;
  const env = [];
  let onsetAt = -1e9;
  let target = null; // { midis, period, stepAt, streak, missed }
  let prevRms = 0;
  let usedOnset = -1e9; // щипок, который уже засчитан (один щипок — один шаг)

  function setTarget(midis, nowMs) {
    const period = chordPeriod(midis, sampleRate);
    const pcs = new Set(midis.map((m) => ((m % 12) + 12) % 12));
    target = { midis, period, pcs, dense: !period && pcs.size >= 3, stepAt: nowMs, streak: 0, wrong: 0, missed: false };
  }

  function frame(x, nowMs) {
    let sum = 0;
    for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
    const rms = Math.sqrt(sum / x.length);
    floor = rms < floor ? floor * 0.7 + rms * 0.3 : floor * 0.995 + rms * 0.005;
    const gate = Math.max(0.0002, floor * 1.5);
    env.push(rms);
    if (env.length > 6) env.shift();
    const recentMin = Math.min(...env.slice(0, -1), Infinity);
    // щипок: резкий рост громкости над недавним минимумом
    if (rms > gate && (prevRms < gate || (rms > recentMin * 1.6 && rms > prevRms * 1.25))) {
      if (nowMs - onsetAt > REFR) {
        onsetAt = nowMs;
        if (target) { target.streak = 0; target.wrong = 0; target.missed = false; }
      }
    }
    prevRms = rms;
    const out = { hit: false, miss: false, heard: null, level: Math.min(1, rms / Math.max(gate * 8, 0.004)) };
    if (rms < gate) return out;
    const p = yin(x, sampleRate, diff);
    if (p && p.clarity > 0.8) out.heard = 69 + 12 * Math.log2(p.freq / 440);
    if (!target || onsetAt < target.stepAt - 150 || onsetAt === usedOnset) return out;
    // сразу после щипка в окне анализа ещё старый звук (звенящая прошлая нота) — ждём, пока окно заполнится новым
    if (nowMs - onsetAt < 40) return out;

    let ok = false;
    if (target.period) ok = aperiodicityAt(x, target.period) < 0.3;
    if (!ok && target.midis.length > 1 && !target.period) {
      // аккорд: слышна одна из его нот (по периоду или по высоте)
      const pc = out.heard != null ? ((Math.round(out.heard) % 12) + 12) % 12 : -1;
      ok = target.midis.some((m) => aperiodicityAt(x, sampleRate / midiHz(m)) < 0.25) || target.pcs.has(pc);
      // плотный аккорд (3+ разных ноты) нот не разобрать: засчитываем удар, если не слышно чужой одиночной ноты
      if (!ok && target.dense && pc < 0) ok = true;
    }
    if (!ok && out.heard != null && target.midis.length === 1) {
      // запас: YIN услышал ту же ноту (допускаем октаву выше — низкие струны в микрофон телефона;
      // октаву ниже — нет: так звучит бас, играющий тот же рифф)
      const d = out.heard - target.midis[0];
      ok = Math.abs(d) < 0.45 || Math.abs(d - 12) < 0.45;
    }
    if (ok) {
      target.streak++;
      if (target.streak >= NEED) { out.hit = true; usedOnset = onsetAt; }
    } else {
      target.streak = 0;
      if (out.heard != null && ++target.wrong >= 3 && !target.missed) { target.missed = true; out.miss = true; }
    }
    return out;
  }
  return { setTarget, frame };
}

/* ---------- Подписи ---------- */
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const midiName = (m) => NAMES[((Math.round(m) % 12) + 12) % 12] + (Math.floor(Math.round(m) / 12) - 1);
export function stepLabel(step) {
  const n = step.notes;
  if (n.length === 1) return { big: midiName(n[0].midi), small: `${n[0].fret} лад · ${n[0].strings - n[0].string + 1} струна` };
  const frets = [...n].sort((a, b) => a.string - b.string).map((x) => x.fret).join('-');
  return { big: n.map((x) => midiName(x.midi).replace(/\d+$/, '')).filter((v, i, a) => a.indexOf(v) === i).join(' '), small: `аккорд ${frets}` };
}
