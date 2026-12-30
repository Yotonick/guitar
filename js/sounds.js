// Звуки плеера: качаем только то, что нужно открытой песне, показываем прогресс и храним в кэше браузера.
// Каждый инструмент MuseScore General лежит отдельным файлом gm/<программа>.sf3 (tools/split_sf.py).
const DIR = 'vendor/alphatab/soundfont/';
const CACHE = 'guitar-sounds-1';
const LIVE = { EGuitar_Live: [26, 27, 28, 29, 30, 31], Bass_Live: [33, 34] };
const LIVE_PROGS = new Set(Object.values(LIVE).flat());
const PIANO = new Set([0, 1, 3]);

export const SOUND_SETS = {
  amp: { name: 'Гитара + усилитель', sub: 'живая гитара через усилитель, живой бас и барабаны', amp: true },
  muse: { name: 'MuseScore General', sub: 'общий набор инструментов' },
  gu: { name: 'GeneralUser GS', sub: 'запасной набор, 32 МБ' },
};

function programsOf(score) {
  const out = new Set();
  for (const t of score.tracks) {
    if (t.isPercussion || t.staves.some((s) => s.isPercussion)) continue;
    out.add(t.playbackInfo.program);
    // смена инструмента посреди песни (automation type 2 = Instrument)
    for (const s of t.staves) for (const b of s.bars) for (const v of b.voices) for (const beat of v.beats)
      for (const a of beat.automations || []) if (a.type === 2) out.add(a.value);
  }
  return out;
}
export function filesFor(set, score) {
  if (set === 'gu') return ['GeneralUser-GS.sf2'];
  const files = set === 'amp' ? ['EGuitar_Live.sf3', 'Bass_Live.sf3', 'Drums_Live.sf3?v=2'] : ['gm/drums.sf3'];
  for (const p of programsOf(score)) {
    if (set === 'amp' && LIVE_PROGS.has(p)) continue;
    if (p >= 0 && p < 128) files.push(`gm/${PIANO.has(p) ? 'piano' : p}.sf3`);
  }
  return [...new Set(files)];
}

async function fetchBytes(file, onBytes) {
  const url = new URL(DIR + file, location.href).href;
  let cache = null;
  try { cache = await caches.open(CACHE); } catch (e) {} // без кэша (частный режим) просто качаем
  const hit = cache && await cache.match(url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const total = Number(res.headers.get('Content-Length')) || 0;
  let data;
  if (res.body && res.body.getReader) {
    const parts = []; let got = 0;
    const r = res.body.getReader();
    for (;;) {
      const { done, value } = await r.read();
      if (done) break;
      parts.push(value); got += value.length;
      onBytes(file, got, Math.max(total, got));
    }
    data = new Uint8Array(got);
    let p = 0; for (const x of parts) { data.set(x, p); p += x.length; }
  } else data = new Uint8Array(await res.arrayBuffer());
  if (cache) cache.put(url, new Response(data.slice())).catch(() => {});
  return data;
}

// onState({ ready, progress: 0..1 | null, error })
export function createSounds(api, onState) {
  let loaded = new Set();     // файлы, уже отданные синтезатору
  let first = true, posted = 0, accepted = 0, busy = 0, job = 0, failed = false;
  let away = false;           // сейчас играет видео, синтезатора нет
  const settle = () => {
    if (away || busy || failed || accepted < posted || !api.isReadyForPlayback) return;
    onState({ ready: true });
  };
  api.soundFontLoaded.on(() => { accepted++; settle(); });
  api.playerReady.on(settle);

  async function need(set, score, reset) {
    const my = ++job;
    failed = false;
    if (reset) { loaded = new Set(); first = true; }
    const files = filesFor(set, score).filter((f) => !loaded.has(f));
    if (!files.length) return settle();
    onState({ ready: false, progress: 0 });
    busy++;
    const got = {};
    const onBytes = (f, n, t) => {
      if (my !== job) return;
      got[f] = [n, t];
      const v = Object.values(got);
      const known = v.reduce((a, x) => a + x[1], 0);
      const share = Object.keys(got).length / files.length;
      onState({ ready: false, progress: Math.min(0.99, (v.reduce((a, x) => a + x[0], 0) / known) * share) });
    };
    const res = await Promise.allSettled(files.map((f) => fetchBytes(f, onBytes)));
    busy--;
    if (my !== job) return; // уже открыта другая песня: файлы лежат в кэше, она возьмёт своё
    const ok = files.filter((f, i) => res[i].status === 'fulfilled');
    if (!ok.length && first) {
      failed = true;
      return onState({ ready: false, progress: null, error: res[0].reason });
    }
    files.forEach((f, i) => {
      if (res[i].status !== 'fulfilled') return console.warn('звук не загрузился', f, res[i].reason);
      posted++;
      loaded.add(f);
      api.loadSoundFont(res[i].value, !first);
      first = false;
    });
    settle();
  }
  // синтезатор пересоздан (вернулись с YouTube): он пустой, всё отдаём заново
  function reset() { job++; loaded = new Set(); first = true; posted = accepted = 0; failed = false; }
  return { need: (...a) => (away ? undefined : need(...a)), away(v) { away = v; reset(); } };
}
