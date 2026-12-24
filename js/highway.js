// Лента-гриф (как в Yousician): дорожки-струны, ноты с номером лада едут справа налево к линии удара.
// Мячик прыгает дугой от ноты к ноте, пунктирные дуги заранее показывают следующие ноты.
// Позиция берётся из плеера (тики) и сглаживается между событиями; в «Жди меня» лента плавно подъезжает к ноте.

const COLORS = ['#FF8A7A', '#FFC35A', '#F2E36B', '#8EE08A', '#6EC3F2', '#B49BFF', '#E59BC8', '#A9B4C2'];
// скорость ленты — пикселей за секунду песни (на медленной скорости плеера лента тоже медленнее)
export const HW_SPEEDS = [{ name: 'медленно', pxs: 120 }, { name: 'средне', pxs: 180 }, { name: 'быстро', pxs: 260 }];
const TPQ = 960; // тиков на четверть в alphaTab
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function createHighway(canvas, opts = {}) {
  let speed = Math.max(0, Math.min(HW_SPEEDS.length - 1, opts.speed ?? 0));
  let origTempo = 120;
  const ctx = canvas.getContext('2d');
  let track = null, events = [], lanes = 6, laneNames = [];
  let on = false, raf = 0;
  // позиция
  let baseTick = 0, baseAt = 0, rate = 0, playing = false; // rate — тиков в мс
  let shownTick = 0;
  let waitTick = null; // режим «Жди меня»: куда подъехать
  const hits = new Set(), misses = new Set();
  let loop = null;      // { startTick, endTick } — подсветка цикла
  let scrub = null;     // палец ведёт ленту: текущий тик
  let ppt = 0.1, hitAt = 60;
  let flashTick = -1, flashAt = 0, flashKind = 'hit';

  function setTrack(t) {
    if (t === track) return;
    track = t; events = []; hits.clear(); misses.clear();
    const staff = t && t.staves && t.staves[0];
    if (!staff) return;
    const tun = staff.stringTuning && staff.stringTuning.tunings ? staff.stringTuning.tunings : [];
    lanes = Math.max(4, tun.length || 6);
    // tunings[0] — верхняя (тонкая) струна
    laneNames = tun.map((m) => NAMES[((m % 12) + 12) % 12]);
    for (const bar of staff.bars) {
      const voice = bar.voices[0];
      if (!voice) continue;
      for (const beat of voice.beats) {
        if (beat.isRest || !beat.notes || !beat.notes.length) continue;
        const notes = beat.notes.filter((n) => !n.isTieDestination).map((n) => {
          const lane = lanes - n.string;
          const to = (m) => (m && m.beat ? { tick: m.beat.absolutePlaybackStart, lane: lanes - m.string, fret: m.fret } : null);
          return {
            lane, fret: n.fret, dead: n.isDead,
            pm: n.isPalmMute, vib: n.vibrato > 0, harm: n.harmonicType > 0,
            bend: n.hasBend && n.maxBendPoint ? n.maxBendPoint.value / 4 : 0, // в тонах: 1 = целый тон
            slideOut: n.slideOutType || 0, slideIn: n.slideInType || 0, slideTo: to(n.slideTarget),
            hp: n.isHammerPullOrigin ? to(n.hammerPullDestination) : null,
          };
        });
        if (!notes.length) continue;
        events.push({ tick: beat.absolutePlaybackStart, dur: beat.playbackDuration, notes, top: Math.min(...notes.map((n) => n.lane)), pm: notes.every((n) => n.pm) });
      }
    }
    events.sort((a, b) => a.tick - b.tick);
    let prevKey = '', prevTick = -1e9;
    for (const e of events) {
      const key = e.notes.map((n) => n.lane + ':' + n.fret + (n.dead ? 'x' : '')).sort().join(',');
      e.rep = key === prevKey && e.tick - prevTick <= TPQ && !e.notes.some((n) => n.bend || n.hp || n.slideIn || n.harm);
      prevKey = key; prevTick = e.tick;
    }
    // открытая струна в чаге: ноль на той же струне был меньше доли назад — точка без цифры
    const lastZero = {};
    for (const e of events) {
      for (const n of e.notes) {
        n.dot = e.rep || (e.notes.length === 1 && n.fret === 0 && !n.dead && lastZero[n.lane] != null && e.tick - lastZero[n.lane] <= TPQ);
        if (n.fret === 0) lastZero[n.lane] = e.tick;
      }
    }
    // P.M.: кусок продолжается, если следующая заглушённая нота не дальше доли
    let lastPm = -1e9;
    for (const e of events) { if (e.pm) { e.pmStart = e.tick - lastPm > TPQ; lastPm = e.tick; } }
    events.forEach((e, k) => { if (e.pm) { let j = k + 1; while (j < events.length && !events[j].pm && events[j].tick - e.tick <= TPQ) j++; e.pmNext = j < events.length && events[j].pm && events[j].tick - e.tick <= TPQ ? events[j] : null; } });
  }

  // событие плеера
  function position(tick, tempo, isPlaying, seek, original) {
    if (original > 0) origTempo = original;
    baseTick = tick; baseAt = performance.now();
    rate = tempo > 0 ? (tempo / 60) * TPQ / 1000 : 0;
    playing = isPlaying;
    if (seek || !on) shownTick = tick;
  }
  function wait(tick) { waitTick = tick; }
  function stopWait() { waitTick = null; }
  function mark(tick, kind) {
    (kind === 'hit' ? hits : misses).add(tick);
    if (kind === 'hit') misses.delete(tick);
    flashTick = tick; flashAt = performance.now(); flashKind = kind;
  }
  function clearMarks() { hits.clear(); misses.clear(); }

  function currentTick() {
    if (scrub != null) return scrub;
    if (waitTick != null) return waitTick;
    if (!playing) return baseTick;
    return baseTick + (performance.now() - baseAt) * rate;
  }

  // первая нота с tick >= t
  function lowerBound(t) {
    let lo = 0, hi = events.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (events[m].tick < t) lo = m + 1; else hi = m; }
    return lo;
  }

  function draw() {
    raf = 0;
    if (!on) return;
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (!W || !H) { raf = requestAnimationFrame(draw); return; }
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // плавное движение: при игре — сразу за плеером, при перемотке и в «Жди меня» — подъезд
    const target = currentTick();
    const jump = Math.abs(target - shownTick);
    shownTick = scrub != null || (playing && waitTick == null && jump < TPQ) ? target : shownTick + (target - shownTick) * 0.18;
    if (Math.abs(target - shownTick) < 1) shownTick = target;
    const cur = shownTick;

    const NEXT_H = 52, showNext = H >= 230 && events.length > 0;
    const padT = 22, padB = showNext ? NEXT_H + 22 : 14, labelW = 26, hitX = labelW + 34;
    hitAt = hitX;
    const laneH = (H - padT - padB) / lanes;
    const laneY = (i) => padT + laneH * (i + 0.5);
    ppt = HW_SPEEDS[speed].pxs / ((origTempo / 60) * TPQ);
    const xOf = (tick) => hitX + (tick - cur) * ppt;
    const r = Math.max(8, Math.min(19, laneH * 0.48));

    // струны и подписи
    ctx.font = `600 12px Inter, system-ui, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < lanes; i++) {
      const y = laneY(i);
      ctx.strokeStyle = 'rgba(242,243,245,0.16)';
      ctx.lineWidth = 1 + (i / lanes) * 1.5; // нижние струны толще
      ctx.beginPath(); ctx.moveTo(labelW, y); ctx.lineTo(W, y); ctx.stroke();
      ctx.fillStyle = COLORS[i % COLORS.length];
      ctx.fillText(laneNames[i] || '', labelW / 2 + 2, y);
    }
    // такты (тонкие вертикальные линии)
    if (track && track.score) {
      ctx.strokeStyle = 'rgba(242,243,245,0.08)'; ctx.lineWidth = 1;
      for (const mb of track.score.masterBars) {
        const x = xOf(mb.start);
        if (x < hitX - 40 || x > W) continue;
        ctx.beginPath(); ctx.moveTo(x, padT - 6); ctx.lineTo(x, H - padB + 6); ctx.stroke();
      }
    }
    if (loop) {
      const x1 = Math.max(labelW + 4, xOf(loop.startTick)), x2 = Math.min(W, xOf(loop.endTick));
      if (x2 > x1) { ctx.fillStyle = 'rgba(200,242,90,0.07)'; ctx.fillRect(x1, 0, x2 - x1, H - padB + 10); }
      ctx.strokeStyle = 'rgba(200,242,90,0.55)'; ctx.lineWidth = 2;
      for (const t of [loop.startTick, loop.endTick]) { const x = xOf(t); if (x > labelW + 4 && x < W) { ctx.beginPath(); ctx.moveTo(x, 4); ctx.lineTo(x, H - padB + 10); ctx.stroke(); } }
    }
    // линия удара
    const hitBottom = H - padB + 10;
    ctx.fillStyle = 'rgba(200,242,90,0.10)';
    ctx.fillRect(hitX - r - 2, 4, (r + 2) * 2, hitBottom - 4);
    ctx.strokeStyle = 'rgba(200,242,90,0.85)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(hitX, 4); ctx.lineTo(hitX, hitBottom); ctx.stroke();

    if (!events.length) { raf = requestAnimationFrame(draw); return; }

    const tStart = cur - (hitX + 2 * r) / ppt;
    const tEnd = cur + (W - hitX + 2 * r) / ppt;
    let i0 = Math.max(0, lowerBound(tStart) - 1);
    const iNext = lowerBound(cur - 2); // ближайшая нота впереди (или под линией)

    // всё движущееся — правее подписей струн
    ctx.save();
    ctx.beginPath(); ctx.rect(labelW + 4, 0, W, H); ctx.clip();
    // пунктирные дуги между следующими нотами с цифрами — «куда дальше» (точки-повторы пропускаем)
    ctx.setLineDash([3, 5]); ctx.lineWidth = 1.5;
    {
      const lab = [];
      for (let k = Math.max(iNext, 0); k < events.length && lab.length < 7; k++) {
        if (xOf(events[k].tick) > W + 60) break;
        if (events[k].notes.some((n) => !n.dot)) lab.push(events[k]);
      }
      for (let k = 0; k < lab.length - 1; k++) {
        const a = lab[k], b = lab[k + 1];
        const x1 = xOf(a.tick), x2 = xOf(b.tick);
        if (x2 - x1 < r * 2.5) continue;
        const y1 = laneY(a.top) - r, y2 = laneY(b.top) - r;
        const lift = Math.min(60, 18 + (x2 - x1) * 0.25);
        ctx.strokeStyle = `rgba(242,243,245,${0.32 - k * 0.04})`;
        ctx.beginPath(); ctx.moveTo(x1, y1);
        ctx.quadraticCurveTo((x1 + x2) / 2, Math.min(y1, y2) - lift, x2, y2); ctx.stroke();
      }
    }
    ctx.setLineDash([]);

    // связи между нотами: глушение, слайды, хаммеры и пуллы
    for (let k = i0; k < events.length; k++) {
      const e = events[k];
      const x = xOf(e.tick);
      if (x - r > W) break;
      const past = e.tick < cur - 2;
      ctx.globalAlpha = past ? 0.35 : 1;
      // P.M.: пунктир над нотой, тянется к следующей заглушённой
      if (e.pm) {
        const y = laneY(e.top) - r - 7;
        const nx = e.pmNext ? xOf(e.pmNext.tick) : x + r;
        const yy = laneY(lanes - 1) - r - 10 < y ? y : y; // над верхней нотой куска
        ctx.strokeStyle = 'rgba(242,243,245,0.5)'; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.moveTo(x - (e.pmStart ? r : 0), yy); ctx.lineTo(nx, yy); ctx.stroke(); ctx.setLineDash([]);
        if (e.pmStart) {
          ctx.fillStyle = 'rgba(242,243,245,0.8)'; ctx.font = '600 10px Inter, system-ui, sans-serif';
          ctx.fillText('PM', x - r + 8, y - 7);
        }
      }
      for (const n of e.notes) {
        const y = laneY(n.lane);
        const col = COLORS[n.lane % COLORS.length];
        // слайд к следующей ноте: наклонная линия в сторону нового лада
        if (n.slideTo && (n.slideOut === 1 || n.slideOut === 2)) {
          const x2 = xOf(n.slideTo.tick), up = n.slideTo.fret > n.fret ? -1 : 1;
          ctx.strokeStyle = col; ctx.lineWidth = 3; ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(x + r * 0.9, y - up * r * 0.55); ctx.lineTo(x2 - r * 0.9, y + up * r * 0.55); ctx.stroke();
        } else if (n.slideOut >= 3) {
          // слайд «в никуда» вверх или вниз
          const up = n.slideOut === 3 || n.slideOut === 6 ? -1 : 1;
          ctx.strokeStyle = col; ctx.lineWidth = 3; ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(x + r * 0.9, y); ctx.lineTo(x + r * 0.9 + 22, y + up * r * 0.9); ctx.stroke();
        }
        if (n.slideIn) {
          const from = n.slideIn === 1 ? 1 : -1; // снизу — линия поднимается к ноте
          ctx.strokeStyle = col; ctx.lineWidth = 3; ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(x - r * 0.9 - 20, y + from * r * 0.9); ctx.lineTo(x - r * 0.9, y); ctx.stroke();
        }
        // хаммер / пулл: дуга к следующей ноте на той же струне, буква h или p
        if (n.hp) {
          const x2 = xOf(n.hp.tick);
          const ymid = y - r - 10;
          ctx.strokeStyle = 'rgba(242,243,245,0.8)'; ctx.lineWidth = 1.8;
          ctx.beginPath(); ctx.moveTo(x + r * 0.5, y - r * 0.8); ctx.quadraticCurveTo((x + x2) / 2, ymid - 8, x2 - r * 0.5, y - r * 0.8); ctx.stroke();
          ctx.fillStyle = '#F2F3F5'; ctx.font = '700 11px Inter, system-ui, sans-serif';
          ctx.fillText(n.hp.fret > n.fret ? 'h' : 'p', (x + x2) / 2, ymid - 9);
        }
      }
      ctx.globalAlpha = 1;
    }
    ctx.lineCap = 'butt';

    // ноты: сначала точки (повторы, нули в чагах), потом ноты с цифрами — от дальних к ближним, ближняя сверху
    const now = performance.now();
    let kEnd = i0;
    while (kEnd < events.length && xOf(events[kEnd].tick) - r <= W) kEnd++;
    const colorOf = (e, n) => (hits.has(e.tick) ? '#C8F25A' : misses.has(e.tick) ? '#FF6B5B' : COLORS[n.lane % COLORS.length]);
    // расстояние до соседей с цифрами на той же струне — чтобы кружки не наезжали
    const roomOf = (k, n) => {
      let room = 1e9;
      for (const d of [-1, 1]) {
        for (let j = k + d; j >= 0 && j < events.length && Math.abs(j - k) < 8; j += d) {
          const m = events[j].notes.find((q) => q.lane === n.lane && !q.dot);
          if (m) { room = Math.min(room, Math.abs(events[j].tick - events[k].tick) * ppt); break; }
        }
      }
      return room;
    };
    for (let k = i0; k < kEnd; k++) {
      const e = events[k], x = xOf(e.tick), past = e.tick < cur - 2;
      for (const n of e.notes) {
        if (!n.dot) continue;
        ctx.globalAlpha = past ? 0.35 : 0.9;
        ctx.fillStyle = colorOf(e, n);
        ctx.beginPath(); ctx.arc(x, laneY(n.lane), Math.max(3.5, r * 0.32), 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    for (let k = kEnd - 1; k >= i0; k--) {
      const e = events[k], x = xOf(e.tick), past = e.tick < cur - 2;
      const tailW = Math.max(0, e.dur * ppt - r * 2.2);
      for (const n of e.notes) {
        if (n.dot) continue;
        const y = laneY(n.lane);
        const nr = Math.max(Math.min(10, r), Math.min(r, roomOf(k, n) / 2 - 1));
        const fill = colorOf(e, n);
        const alpha = past ? (hits.has(e.tick) ? 0.55 : 0.35) : 1;
        ctx.globalAlpha = alpha;
        if (tailW > 6 && !n.dead) {
          ctx.fillStyle = fill; ctx.globalAlpha = alpha * 0.3;
          roundRect(ctx, x, y - nr * 0.3, tailW + nr, nr * 0.6, nr * 0.3); ctx.fill();
          ctx.globalAlpha = alpha;
        }
        if (e.tick === flashTick && now - flashAt < 350) {
          const f = (now - flashAt) / 350;
          ctx.globalAlpha = (1 - f) * 0.6; ctx.strokeStyle = flashKind === 'hit' ? '#C8F25A' : '#FF6B5B'; ctx.lineWidth = 3;
          ctx.beginPath(); ctx.arc(x, y, nr + 4 + f * 14, 0, Math.PI * 2); ctx.stroke();
          ctx.globalAlpha = alpha;
        }
        // тёмная обводка отделяет наехавшие кружки
        ctx.fillStyle = '#17181B';
        ctx.beginPath();
        if (n.harm) { ctx.moveTo(x, y - nr * 1.15 - 2); ctx.lineTo(x + nr * 1.15 + 2, y); ctx.lineTo(x, y + nr * 1.15 + 2); ctx.lineTo(x - nr * 1.15 - 2, y); ctx.closePath(); }
        else ctx.arc(x, y, nr + 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = fill;
        ctx.beginPath();
        if (n.harm) { ctx.moveTo(x, y - nr * 1.15); ctx.lineTo(x + nr * 1.15, y); ctx.lineTo(x, y + nr * 1.15); ctx.lineTo(x - nr * 1.15, y); ctx.closePath(); }
        else ctx.arc(x, y, nr, 0, Math.PI * 2);
        ctx.fill();
        if (n.vib) {
          ctx.strokeStyle = fill; ctx.lineWidth = 2;
          ctx.beginPath();
          for (let w = 0; w <= 28; w += 2) { const xx = x + nr + 3 + w, yy = y - nr * 0.9 + Math.sin(w * 0.55) * 3; w ? ctx.lineTo(xx, yy) : ctx.moveTo(xx, yy); }
          ctx.stroke();
        }
        if (n.bend > 0) {
          const top = y - nr - 20;
          ctx.strokeStyle = '#F2F3F5'; ctx.fillStyle = '#F2F3F5'; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(x + nr * 0.7, y - nr * 0.7); ctx.quadraticCurveTo(x + nr * 1.3, y - nr - 6, x + nr * 1.1, top + 4); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(x + nr * 1.1, top); ctx.lineTo(x + nr * 1.1 - 4, top + 7); ctx.lineTo(x + nr * 1.1 + 4, top + 7); ctx.closePath(); ctx.fill();
          ctx.font = '700 11px Inter, system-ui, sans-serif';
          const bb = Math.round(n.bend * 4) / 4;
          ctx.fillText(bb === 0.25 ? '¼' : bb === 0.5 ? '½' : bb === 1 ? 'full' : bb === 1.5 ? '1½' : String(bb), x + nr * 1.1, top - 7);
        }
        ctx.fillStyle = '#111214';
        ctx.font = `700 ${Math.round(nr * (n.fret >= 10 ? 1.05 : 1.3))}px Inter, system-ui, sans-serif`;
        ctx.fillText(n.dead ? '×' : String(n.fret), x, y + 0.5);
      }
      ctx.globalAlpha = 1;
    }

    // мячик: прыгает дугой от прошлой ноты к следующей, приземляется на линию удара
    const prev = events[Math.min(events.length - 1, Math.max(0, lowerBound(cur + 1) - 1))];
    const next = events[Math.min(events.length - 1, lowerBound(cur + 1))];
    if (prev && next) {
      const span = Math.max(1, next.tick - prev.tick);
      const u = next === prev ? 1 : Math.max(0, Math.min(1, (cur - prev.tick) / span));
      const y1 = laneY(prev.top) - r - 6, y2 = laneY(next.top) - r - 6;
      const lift = Math.min(70, 16 + span * ppt * 0.25);
      const by = y1 + (y2 - y1) * u - lift * 4 * u * (1 - u);
      ctx.fillStyle = '#F2F3F5';
      ctx.shadowColor = 'rgba(200,242,90,0.8)'; ctx.shadowBlur = 10;
      ctx.beginPath(); ctx.arc(hitX, Math.max(5, by), 5, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
    }
    ctx.restore();

    // строка «Дальше»: ближайшие лады крупно — читается, даже когда на ленте тесно
    if (showNext) {
      const y0 = H - NEXT_H - 10, x0 = 10, w0 = W - 20;
      ctx.fillStyle = '#1F2024';
      roundRect(ctx, x0, y0, w0, NEXT_H, 14); ctx.fill();
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillStyle = '#8E9199'; ctx.font = '500 12px Inter, system-ui, sans-serif';
      ctx.fillText('Дальше', x0 + 14, y0 + NEXT_H / 2);
      const parts = [];
      for (let k = Math.max(0, lowerBound(cur - 2)); k < events.length && parts.length < 10; k++) {
        const e = events[k];
        if (e.notes.every((n) => n.dot)) continue;
        const ns = [...e.notes].sort((a, b) => b.lane - a.lane);
        parts.push(ns.length > 1 ? ns.map((n) => (n.dead ? 'x' : n.fret)).join('-') : ns[0].dead ? 'x' : String(ns[0].fret));
      }
      ctx.font = '800 21px Inter, system-ui, sans-serif';
      const room = w0 - 90;
      let line = '';
      for (const p of parts) {
        const t = line ? line + ' · ' + p : p;
        if (ctx.measureText(t).width > room) break;
        line = t;
      }
      ctx.fillStyle = '#F2F3F5';
      ctx.fillText(line || '—', x0 + 72, y0 + NEXT_H / 2 + 1);
      ctx.textBaseline = 'middle';
    }
    ctx.font = '500 11px Inter, system-ui, sans-serif'; ctx.textAlign = 'right'; ctx.fillStyle = 'rgba(242,243,245,0.45)';
    ctx.textAlign = 'center';
    raf = requestAnimationFrame(draw);
  }

  // палец по ленте — перемотка, короткое нажатие — onTap(тик под пальцем)
  let down = null;
  canvas.addEventListener('pointerdown', (e) => {
    down = { x: e.clientX, tick: shownTick, moved: false };
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!down || !events.length) return;
    const dx = e.clientX - down.x;
    if (!down.moved) {
      if (Math.abs(dx) < 8) return;
      if (opts.canScrub && !opts.canScrub()) { down = null; return; }
      down.moved = true;
      if (opts.onScrub) opts.onScrub('start', shownTick);
    }
    const last = track.score.masterBars[track.score.masterBars.length - 1];
    scrub = Math.max(0, Math.min(last.start + last.calculateDuration() - 1, down.tick - dx / ppt));
    if (opts.onScrub) opts.onScrub('move', scrub);
  });
  const up = (e) => {
    if (!down) return;
    const d = down; down = null;
    if (d.moved) { const t = scrub; scrub = null; baseTick = t; baseAt = performance.now(); if (opts.onScrub) opts.onScrub('end', t); }
    else if (e.type === 'pointerup' && opts.onTap) opts.onTap(shownTick + (e.clientX - canvas.getBoundingClientRect().left - hitAt) / ppt);
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  function cycleSpeed() {
    speed = (speed + 1) % HW_SPEEDS.length;
    if (opts.onSpeed) opts.onSpeed(speed, HW_SPEEDS[speed].name);
  }

  function show(v) {
    on = v;
    if (on && !raf) { shownTick = currentTick(); raf = requestAnimationFrame(draw); }
  }

  return { tick: () => (!playing ? baseTick : baseTick + (performance.now() - baseAt) * rate), tickRate: () => rate, setTrack, position, wait, stopWait, mark, clearMarks, show, cycleSpeed, setLoop: (r) => { loop = r; }, get speedName() { return HW_SPEEDS[speed].name; }, get on() { return on; } };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
