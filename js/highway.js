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
        const nx = events[k + 1] && events[k + 1].pm ? xOf(events[k + 1].tick) : x + r;
        ctx.strokeStyle = 'rgba(239,230,216,0.55)'; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.moveTo(x - r, y); ctx.lineTo(nx, y); ctx.stroke(); ctx.setLineDash([]);
        if (!(events[k - 1] && events[k - 1].pm)) {
          ctx.fillStyle = 'rgba(239,230,216,0.8)'; ctx.font = '600 10px Golos, system-ui, sans-serif';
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
          ctx.strokeStyle = 'rgba(239,230,216,0.8)'; ctx.lineWidth = 1.8;
          ctx.beginPath(); ctx.moveTo(x + r * 0.5, y - r * 0.8); ctx.quadraticCurveTo((x + x2) / 2, ymid - 8, x2 - r * 0.5, y - r * 0.8); ctx.stroke();
          ctx.fillStyle = '#efe6d8'; ctx.font = '700 11px Golos, system-ui, sans-serif';
          ctx.fillText(n.hp.fret > n.fret ? 'h' : 'p', (x + x2) / 2, ymid - 9);
        }
      }
      ctx.globalAlpha = 1;
    }
    ctx.lineCap = 'butt';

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
        ctx.beginPath();
        if (n.harm) { ctx.moveTo(x, y - r * 1.15); ctx.lineTo(x + r * 1.15, y); ctx.lineTo(x, y + r * 1.15); ctx.lineTo(x - r * 1.15, y); ctx.closePath(); }
        else ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        // вибрато: волна справа от ноты
        if (n.vib) {
          ctx.strokeStyle = fill; ctx.lineWidth = 2;
          ctx.beginPath();
          for (let w = 0; w <= 28; w += 2) { const xx = x + r + 3 + w, yy = y - r * 0.9 + Math.sin(w * 0.55) * 3; w ? ctx.lineTo(xx, yy) : ctx.moveTo(xx, yy); }
          ctx.stroke();
        }
        // бенд: стрелка вверх и на сколько тянуть
        if (n.bend > 0) {
          const top = y - r - 20;
          ctx.strokeStyle = '#efe6d8'; ctx.fillStyle = '#efe6d8'; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(x + r * 0.7, y - r * 0.7); ctx.quadraticCurveTo(x + r * 1.3, y - r - 6, x + r * 1.1, top + 4); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(x + r * 1.1, top); ctx.lineTo(x + r * 1.1 - 4, top + 7); ctx.lineTo(x + r * 1.1 + 4, top + 7); ctx.closePath(); ctx.fill();
          ctx.font = '700 11px Golos, system-ui, sans-serif';
          const b = Math.round(n.bend * 4) / 4;
          const lab = b === 0.25 ? '¼' : b === 0.5 ? '½' : b === 1 ? 'full' : b === 1.5 ? '1½' : String(b);
          ctx.fillText(lab, x + r * 1.1, top - 7);
        }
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

  return { tick: () => (!playing ? baseTick : baseTick + (performance.now() - baseAt) * rate), tickRate: () => rate, setTrack, position, wait, stopWait, mark, clearMarks, show, get on() { return on; } };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
