// Тюнер: микрофон -> фильтр -> алгоритм YIN -> частота
// Порог тишины подстраивается под шум комнаты: тихая гитара в микрофон телефона тоже ловится.
export class PitchDetector {
  // onFrame(buf, sampleRate) — вместо onPitch, если нужен сам звук (режим «Жди меня»)
  constructor({ onPitch, onSilence, onFrame, interval, minHz }) {
    this.minHz = minHz || (() => 50); // самая низкая нота, которую ждём (бас и 8 струн — ниже 50 Гц)
    this.interval = interval || 50;
    this.onPitch = onPitch;
    this.onSilence = onSilence;
    this.onFrame = onFrame;
    this.running = false;
    this.ctx = null;
    this.stream = null;
    this.timer = null;
  }

  // deviceId — выбранный вход (микрофон, USB-процессор, звуковая карта); если его нет, берётся вход по умолчанию
  async start(deviceId) {
    if (this.running || this.starting) return;
    this.starting = true;
    try { await this.open(deviceId); } finally { this.starting = false; }
  }

  async open(deviceId) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('no-mic-api');
    }
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { ...audio, deviceId: { exact: deviceId } } : audio });
    } catch (e) {
      if (!deviceId || e.name === 'NotAllowedError') throw e;
      this.stream = await navigator.mediaDevices.getUserMedia({ audio }); // выбранный вход отключили
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC();
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    const src = this.ctx.createMediaStreamSource(this.stream);
    // срез гула ниже 45 Гц и шипения выше ~1,5 кГц: YIN меньше путается в гармониках и шуме
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass'; hp.frequency.value = Math.min(45, this.minHz() * 0.8); hp.Q.value = 0.7;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 1500; lp.Q.value = 0.7;
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 4096;
    this.analyser.smoothingTimeConstant = 0;
    src.connect(hp); hp.connect(lp); lp.connect(this.analyser);
    this.buf = new Float32Array(this.analyser.fftSize);
    this.detect = makeDetector(this.ctx.sampleRate, this.minHz);
    this.running = true;
    this.timer = setInterval(() => this.tick(), this.interval);
  }

  stop() {
    this.running = false;
    clearInterval(this.timer);
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    if (this.ctx) this.ctx.close().catch(() => {});
    this.ctx = this.stream = null;
  }

  tick() {
    if (!this.running) return;
    this.analyser.getFloatTimeDomainData(this.buf);
    if (this.onFrame) return this.onFrame(this.buf, this.ctx.sampleRate);
    const res = this.detect(this.buf);
    if (res) this.onPitch(res.freq, res.clarity, res.rms);
    else this.onSilence && this.onSilence();
  }

  get sampleRate() { return this.ctx ? this.ctx.sampleRate : 48000; }
}

// Список входов для выбора (подписи доступны только после разрешения на микрофон)
export async function listInputs() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications');
}

// Детектор с плавающим порогом тишины: следит за уровнем шума и ловит всё, что заметно громче него
export function makeDetector(sampleRate, minHz = () => 50) {
  const diff = new Float32Array(2048);
  let floor = 0.002; // оценка шума комнаты
  return (x) => {
    let sum = 0;
    for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
    const rms = Math.sqrt(sum / x.length);
    // шум: быстро вниз, медленно вверх (струна не успевает «стать шумом»)
    floor = rms < floor ? floor * 0.7 + rms * 0.3 : floor * 0.995 + rms * 0.005;
    const gate = Math.max(0.0003, floor * 1.5);
    if (rms < gate) return null;
    const res = yin(x, sampleRate, diff, minHz());
    if (!res || res.clarity < 0.72) return null;
    res.rms = rms;
    return res;
  };
}

// YIN (de Cheveigné & Kawahara), частоты minHz..1200 Гц
export function yin(x, sampleRate, diff, minHz = 50) {
  const W = 2048;
  const tauMax = Math.min(W - 1, Math.floor(sampleRate / minHz), x.length - W - 1);
  const tauMin = Math.max(2, Math.floor(sampleRate / 1200));
  const d = diff || new Float32Array(W);
  // функция разности
  for (let tau = 1; tau <= tauMax; tau++) {
    let s = 0;
    for (let j = 0; j < W; j++) {
      const v = x[j] - x[j + tau];
      s += v * v;
    }
    d[tau] = s;
  }
  // нормированная кумулятивная
  let running = 0;
  d[0] = 1;
  for (let tau = 1; tau <= tauMax; tau++) {
    running += d[tau];
    d[tau] = running === 0 ? 1 : (d[tau] * tau) / running;
  }
  const TH = 0.15;
  let tau = -1;
  for (let t = tauMin; t <= tauMax; t++) {
    if (d[t] < TH) {
      while (t + 1 <= tauMax && d[t + 1] < d[t]) t++;
      tau = t;
      break;
    }
  }
  if (tau < 0) {
    // чистого провала нет (шумный микрофон) — берём самый глубокий, если он достаточно уверенный
    let best = tauMin;
    for (let t = tauMin + 1; t <= tauMax; t++) if (d[t] < d[best]) best = t;
    if (d[best] > 0.28) return null;
    tau = best;
    // самый глубокий провал часто на удвоенном периоде: ищем такой же провал на половине (октава выше)
    const half = Math.round(tau / 2);
    for (let t = Math.max(tauMin, half - 2); t <= half + 2; t++) if (d[t] < d[tau] + 0.06) { tau = t; break; }
  }
  if (tau <= tauMin || tau >= tauMax) return null;
  // параболическая интерполяция
  const a = d[tau - 1];
  const b = d[tau];
  const c = d[tau + 1];
  const denom = 2 * (2 * b - c - a);
  const shift = denom !== 0 ? (c - a) / denom : 0;
  const better = tau + shift;
  return { freq: sampleRate / better, clarity: 1 - d[tau] };
}

export const centsOff = (freq, targetFreq) => 1200 * Math.log2(freq / targetFreq);
