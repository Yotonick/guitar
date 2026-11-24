// Лента-гриф (как в Yousician): дорожки-струны, ноты с номером лада едут справа налево к линии удара.
// Мячик прыгает дугой от ноты к ноте, пунктирные дуги заранее показывают следующие ноты.
// Позиция берётся из плеера (тики) и сглаживается между событиями; в «Жди меня» лента плавно подъезжает к ноте.

const COLORS = ['#e8876f', '#f0a33a', '#e6d36a', '#93cf86', '#6fb7d8', '#b18be0', '#d48bb3', '#9aa8b8'];
const PX_PER_QUARTER = 150;
const TPQ = 960; // тиков на четверть в alphaTab
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function createHighway(canvas) {
  const ctx = canvas.getContext('2d');
  let track = null, events = [], lanes = 6, laneNames = [];
  let on = false, raf = 0;
  // позиция
  let baseTick = 0, baseAt = 0, rate = 0, playing = false; // rate — тиков в мс
  let shownTick = 0;
  let waitTick = null; // режим «Жди меня»: куда подъехать
  const hits = new Set(), misses = new Set();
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
        const notes = beat.notes.filter((n) => !n.isTieDestination).map((n) => ({ lane: lanes - n.string, fret: n.fret, dead: n.isDead }));
        if (!notes.length) continue;
        events.push({ tick: beat.absolutePlaybackStart, dur: beat.playbackDuration, notes, top: Math.min(...notes.map((n) => n.lane)) });
      }
    }
    events.sort((a, b) => a.tick - b.tick);
  }

  // событие плеера
  function position(tick, tempo, isPlaying, seek) {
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
    shownTick = playing && waitTick == null && jump < TPQ ? target : shownTick + (target - shownTick) * 0.18;
    if (Math.abs(target - shownTick) < 1) shownTick = target;
    const cur = shownTick;

    const padT = 14, padB = 14, labelW = 26, hitX = labelW + 34;
    const laneH = (H - padT - padB) / lanes;
    const laneY = (i) => padT + laneH * (i + 0.5);
    const ppt = PX_PER_QUARTER / TPQ;
    const xOf = (tick) => hitX + (tick - cur) * ppt;
    const r = Math.max(9, Math.min(15, laneH * 0.42));

    // струны и подписи
    ctx.font = `600 12px Golos, system-ui, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < lanes; i++) {
      const y = laneY(i);
      ctx.strokeStyle = 'rgba(239,230,216,0.16)';
      ctx.lineWidth = 1 + (i / lanes) * 1.5; // нижние струны толще
      ctx.beginPath(); ctx.moveTo(labelW, y); ctx.lineTo(W, y); ctx.stroke();
      ctx.fillStyle = COLORS[i % COLORS.length];
      ctx.fillText(laneNames[i] || '', labelW / 2 + 2, y);
    }
    // такты (тонкие вертикальные линии)
    if (track && track.score) {
      ctx.strokeStyle = 'rgba(239,230,216,0.08)'; ctx.lineWidth = 1;
      for (const mb of track.score.masterBars) {
        const x = xOf(mb.start);
        if (x < hitX - 40 || x > W) continue;
        ctx.beginPath(); ctx.moveTo(x, padT - 6); ctx.lineTo(x, H - padB + 6); ctx.stroke();
      }
    }
    // линия удара
    ctx.fillStyle = 'rgba(240,163,58,0.10)';
    ctx.fillRect(hitX - r - 2, 4, (r + 2) * 2, H - 8);
    ctx.strokeStyle = 'rgba(240,163,58,0.85)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(hitX, 4); ctx.lineTo(hitX, H - 4); ctx.stroke();

    if (!events.length) { raf = requestAnimationFrame(draw); return; }

    const tStart = cur - (hitX + 2 * r) / ppt;
    const tEnd = cur + (W - hitX + 2 * r) / ppt;
    let i0 = Math.max(0, lowerBound(tStart) - 1);
    const iNext = lowerBound(cur - 2); // ближайшая нота впереди (или под линией)

    // всё движущееся — правее подписей струн
    ctx.save();
    ctx.beginPath(); ctx.rect(labelW + 4, 0, W, H); ctx.clip();
    // пунктирные дуги между следующими нотами — «куда дальше»
    ctx.setLineDash([3, 5]); ctx.lineWidth = 1.5;
    for (let k = Math.max(iNext, 0); k < events.length - 1 && k < iNext + 6; k++) {
      const a = events[k], b = events[k + 1];
      const x1 = xOf(a.tick), x2 = xOf(b.tick);
      if (x1 > W) break;
      const y1 = laneY(a.top) - r, y2 = laneY(b.top) - r;
      const lift = Math.min(60, 18 + (x2 - x1) * 0.25);
      ctx.strokeStyle = `rgba(239,230,216,${0.32 - (k - iNext) * 0.045})`;
      ctx.beginPath(); ctx.moveTo(x1, y1);
      ctx.quadraticCurveTo((x1 + x2) / 2, Math.min(y1, y2) - lift, x2, y2); ctx.stroke();
    }
    ctx.setLineDash([]);

    // ноты
    const now = performance.now();
    for (let k = i0; k < events.length; k++) {
      const e = events[k];
      const x = xOf(e.tick);
      if (x - r > W) break;
      const past = e.tick < cur - 2;
      const tailW = Math.max(0, e.dur * ppt - r * 2.2);
      for (const n of e.notes) {
        const y = laneY(n.lane);
        const col = COLORS[n.lane % COLORS.length];
        let fill = col, alpha = past ? 0.35 : 1;
        if (hits.has(e.tick)) { fill = '#93cf86'; alpha = past ? 0.55 : 1; }
        else if (misses.has(e.tick)) fill = '#d8705c';
        ctx.globalAlpha = alpha;
        // хвост длинной ноты
        if (tailW > 6 && !n.dead) {
          ctx.fillStyle = fill; ctx.globalAlpha = alpha * 0.35;
          roundRect(ctx, x, y - r * 0.32, tailW + r, r * 0.64, r * 0.32); ctx.fill();
          ctx.globalAlpha = alpha;
        }
        // вспышка попадания
        if (e.tick === flashTick && now - flashAt < 350) {
          const f = (now - flashAt) / 350;
          ctx.globalAlpha = (1 - f) * 0.6; ctx.strokeStyle = flashKind === 'hit' ? '#93cf86' : '#d8705c'; ctx.lineWidth = 3;
          ctx.beginPath(); ctx.arc(x, y, r + 4 + f * 14, 0, Math.PI * 2); ctx.stroke();
          ctx.globalAlpha = alpha;
        }
        ctx.fillStyle = fill;
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#1b1613';
        ctx.font = `700 ${Math.round(r * 1.05)}px "Fira Cond", "Arial Narrow", sans-serif`;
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
      ctx.fillStyle = '#efe6d8';
      ctx.shadowColor = 'rgba(240,163,58,0.8)'; ctx.shadowBlur = 10;
      ctx.beginPath(); ctx.arc(hitX, Math.max(5, by), 5, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
    }
    ctx.restore();

    raf = requestAnimationFrame(draw);
  }

  function show(v) {
    on = v;
    if (on && !raf) { shownTick = currentTick(); raf = requestAnimationFrame(draw); }
  }

  return { setTrack, position, wait, stopWait, mark, clearMarks, show, get on() { return on; } };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
