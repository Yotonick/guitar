// Оригинал с YouTube под табом. alphaTab работает в режиме внешнего плеера: время даёт видео,
// а курсор, лента, цикл и скорость остаются те же.
// Точки привязки [время по табу, время в видео] ставит пользователь: живая запись не совпадает с темпом таба.

export function parseVideoId(s) {
  const t = String(s || '').trim();
  if (/^[\w-]{11}$/.test(t)) return t;
  const m = t.match(/(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:[^#\s]*&)?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/)([\w-]{11})(?![\w-])/i);
  return m ? m[1] : null;
}

/* ---------- Перевод времени ---------- */
// из времени a во время b по точкам; за крайними точками — с темпом соседнего куска, если он достаточно длинный
function mapBy(pts, a, b, t) {
  if (!pts.length) return t;
  let i = 0;
  while (i < pts.length - 2 && t >= pts[i + 1][a]) i++;
  const p = pts[i], q = pts[i + 1];
  if (!q) return p[b] + t - p[a];
  const outside = t < pts[0][a] || t > pts[pts.length - 1][a];
  const near = t < p[a] ? p : t > q[a] ? q : p;
  const k = outside && q[0] - p[0] < 6000 ? 1 : (q[b] - p[b]) / (q[a] - p[a]);
  return near[b] + (t - near[a]) * k;
}
export const toVideo = (pts, tab) => mapBy(pts, 0, 1, tab);
export const toTab = (pts, vid) => mapBy(pts, 1, 0, vid);

// добавить точку; false — она не похожа на начало этого такта (темп вышел бы вдвое не тот)
export function addAnchor(pts, tab, vid) {
  const out = pts.filter((p) => Math.abs(p[0] - tab) > 400);
  out.push([Math.round(tab), Math.round(vid)]);
  out.sort((x, y) => x[0] - y[0]);
  for (let i = 1; i < out.length; i++) {
    const k = (out[i][1] - out[i - 1][1]) / (out[i][0] - out[i - 1][0]);
    if (!(k > 0.6 && k < 1.6)) return false;
  }
  return out;
}

// Начала тактов в порядке игры (повторы развёрнуты): [{ bar, tick, ms }]
export function barTimes(lookup) {
  const out = [];
  let ms = 0;
  for (const m of lookup.masterBars) {
    out.push({ bar: m.masterBar.index, tick: m.start, ms });
    let tick = m.start, bpm = m.tempoChanges.length ? m.tempoChanges[0].tempo : 120;
    for (const c of m.tempoChanges) { ms += ((c.tick - tick) * 60000) / (960 * bpm); tick = c.tick; bpm = c.tempo; }
    ms += ((m.end - tick) * 60000) / (960 * bpm);
  }
  return out;
}

/* ---------- Сам плеер ---------- */
let ytReady = null;
function loadYT() {
  if (window.YT && window.YT.Player) return Promise.resolve();
  if (!ytReady) ytReady = new Promise((ok, no) => {
    const old = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { if (old) old(); ok(); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => no(new Error('YouTube не открывается. Проверь интернет или VPN'));
    document.head.append(s);
    setTimeout(() => no(new Error('YouTube не отвечает. Проверь интернет или VPN')), 15000);
  }).catch((e) => { ytReady = null; throw e; });
  return ytReady;
}
const YT_ERR = { 2: 'Ссылка на видео неправильная', 5: 'Это видео здесь не играет', 100: 'Видео удалено или закрыто', 101: 'Автор запретил показ на других сайтах. Попробуй другое видео', 150: 'Автор запретил показ на других сайтах. Попробуй другое видео', 153: 'YouTube не разрешил показ в этом окне. Открой сайт в обычном браузере' };

// on: { state(name), time(ms), rate(v), error(text) }
export async function createVideo(box, id, on) {
  await loadYT();
  const el = document.createElement('div');
  box.innerHTML = '';
  box.append(el);
  let yt = null, dead = false, timer = 0, state = 'idle', rate = 1;
  let seen = -1, seenAt = 0;  // последнее время от YouTube: оно приходит рывками, между ними досчитываем сами
  let jump = null;            // ждём, пока видео дойдёт до места перемотки
  let startAt = null;         // видео ещё не запускали: перемотка сама включила бы его, поэтому запоминаем место
  const now = () => performance.now();
  function time() {
    const t = yt.getCurrentTime() * 1000;
    if (jump) {
      if (Math.abs(t - jump.ms) < 700 || now() - jump.at > 3000) jump = null;
      else return null;
    }
    if (t !== seen) {
      const guess = seen + (now() - seenAt) * rate;
      // небольшое расхождение сглаживаем, чтобы курсор не дёргался
      const smooth = state === 'play' && seen >= 0 && Math.abs(t - guess) < 80 ? guess + (t - guess) * 0.3 : t;
      seen = t; seenAt = now() - (state === 'play' ? (smooth - t) / rate : 0);
    }
    return state === 'play' ? seen + Math.min(600, now() - seenAt) * rate : seen;
  }
  function seek(ms) {
    ms = Math.max(0, ms);
    if (state === 'idle') { startAt = ms; return; }
    jump = { ms, at: now() }; seen = -1;
    yt.seekTo(ms / 1000, true);
  }
  await new Promise((ok, no) => {
    const late = setTimeout(() => no(new Error('Видео не загрузилось. Попробуй ещё раз')), 15000);
    yt = new window.YT.Player(el, {
      videoId: id, width: '100%', height: '100%',
      playerVars: { playsinline: 1, rel: 0, origin: location.origin },
      events: {
        onReady: () => { clearTimeout(late); ok(); },
        onError: (e) => { const t = YT_ERR[e.data] || 'Видео не играет'; clearTimeout(late); no(Object.assign(new Error(t), { code: e.data })); if (!dead) on.error(t, e.data); },
        onPlaybackRateChange: (e) => { rate = e.data; on.rate(rate); },
        onStateChange: (e) => {
          state = { 0: 'end', 1: 'play', 2: 'pause', 3: 'load', 5: 'idle' }[e.data] || 'load';
          seen = -1;
          if (state === 'play' && startAt != null) { const t = startAt; startAt = null; seek(t); }
          if (!dead) on.state(state);
        },
      },
    });
  }).catch((e) => { try { yt.destroy(); } catch (x) {} box.innerHTML = ''; throw e; });
  timer = setInterval(() => { if (state !== 'play') return; const t = time(); if (t != null) on.time(t); }, 50);
  return {
    play: () => yt.playVideo(), pause: () => yt.pauseVideo(),
    seek,
    now: () => { if (startAt != null) return startAt; const t = time(); return t == null ? jump.ms : t; },
    setRate: (v) => yt.setPlaybackRate(v), setVolume: (v) => yt.setVolume(Math.round(v * 100)),
    get duration() { return yt.getDuration() * 1000; }, get state() { return state; },
    get rate() { return (rate = yt.getPlaybackRate() || rate); }, // не всякую скорость YouTube умеет: тут настоящая
    destroy() { dead = true; clearInterval(timer); try { yt.destroy(); } catch (e) {} box.innerHTML = ''; },
  };
}
