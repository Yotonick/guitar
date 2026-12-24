// Джем: бас, ударные и подкладка в выбранном стиле и тональности + гриф с подходящими нотами.
import { NOTE_NAMES, noteName, noteOctave } from './tunings.js';

const pc = (m) => ((m % 12) + 12) % 12;
// аккорды: [ступень в полутонах, вид]
export const JAMS = {
  metal:  { name: 'Метал',      bpm: 120, prog: [[0, '5'], [0, '5'], [8, '5'], [10, '5']], scale: 'nat', drums: 'metal', gtr: 30, comp: 'chug' },
  synyster: { name: 'Неоклассика', bpm: 130, prog: [[0, 'm'], [8, ''], [5, 'm'], [7, '']], scale: 'harm', drums: 'rock', gtr: 30, comp: 'hold' },
  rock:   { name: 'Рок',        bpm: 112, prog: [[0, 'm'], [10, ''], [8, ''], [10, '']], scale: 'pent', drums: 'rock', gtr: 29, comp: 'eighth' },
  ballad: { name: 'Баллада',    bpm: 72,  prog: [[0, 'm'], [8, ''], [3, ''], [10, '']], scale: 'nat', drums: 'ballad', gtr: 27, comp: 'arp' },
  blues:  { name: 'Блюз',       bpm: 88,  prog: [[0, '7'], [5, '7'], [0, '7'], [0, '7'], [5, '7'], [5, '7'], [0, '7'], [0, '7'], [7, '7'], [5, '7'], [0, '7'], [7, '7']], scale: 'blues', drums: 'shuffle', gtr: 27, comp: 'stab' },
  funk:   { name: 'Фанк',       bpm: 100, prog: [[0, 'm'], [0, 'm'], [5, '7'], [5, '7']], scale: 'dor', drums: 'funk', gtr: 27, comp: 'funk' },
};
export const JAM_SCALES = {
  pent: { name: 'минорная пентатоника', iv: [0, 3, 5, 7, 10] },
  blues: { name: 'блюзовая гамма', iv: [0, 3, 5, 6, 7, 10] },
  nat: { name: 'натуральный минор', iv: [0, 2, 3, 5, 7, 8, 10] },
  harm: { name: 'гармонический минор', iv: [0, 2, 3, 5, 7, 8, 11] },
  dor: { name: 'дорийский лад', iv: [0, 2, 3, 5, 7, 9, 10] },
};
const TONES = { 5: [0, 7], m: [0, 3, 7], '': [0, 4, 7], 7: [0, 4, 7, 10] };

// аккорд на струнах 5-4-3-2 без привязки к строю: ищем ближайшие лады
function voicing(root, kind, open) {
  const tones = TONES[kind].map((x) => pc(root + x));
  const out = [];
  if (kind === '5') { // пауэр-аккорд от нижней струны, где удобнее
    const s = pc(root - open[5]) <= 7 ? 5 : 4;
    const f = pc(root - open[s]);
    return [[f, s], [pc(root + 7 - open[s - 1]) , s - 1]].filter(([x]) => x <= 14);
  }
  const base = pc(root - open[4]);
  out.push([base, 4]);
  for (const s of [3, 2, 1]) {
    let best = null;
    for (let f = Math.max(0, base - 1); f <= base + 4; f++) if (tones.includes(pc(open[s] + f)) && (best == null || Math.abs(f - base - 1) < Math.abs(best - base - 1))) best = f;
    if (best != null) out.push([best, s]);
  }
  return out;
}
const DR = {
  metal: ['(36 49) 36 38 36 (36 42) 36 38 36', '(36 42) 36 (38 42) 36 (36 42) 36 (38 42) 38'],
  rock: ['(36 42) 42 (38 42) 42 (36 42) (36 42) (38 42) 42', '(36 42) 42 (38 42) (36 42) (36 42) 42 (38 42) 46'],
  ballad: ['(36 51) 51 51 51 (38 51) 51 51 51', '(36 51) 51 51 (36 51) (38 51) 51 51 (38 51)'],
  funk: ['(36 42) 42 (38 42) 42 42 (36 42) (38 42) 46', '(36 42) (36 42) (38 42) 42 42 (36 42) (38 42) 42'],
};
const chordTex = (v, fx = '') => (v.length > 1 ? `(${v.map(([f, s]) => `${f}.${s + 1}${fx}`).join(' ')})` : `${v[0][0]}.${v[0][1] + 1}${fx}`);

export function buildJam({ style, key, bpm, tuning }) {
  const J = JAMS[style], open = [...tuning].reverse().slice(0, 6); // от верхней струны к нижней
  const loops = J.prog.length > 8 ? 2 : 4;
  const chords = Array.from({ length: J.prog.length * loops }, (_, i) => J.prog[i % J.prog.length]);
  const gtr = [], bass = [], drums = [];
  chords.forEach(([deg, kind], i) => {
    const root = pc(key + deg), v = voicing(root, kind, open);
    const c = chordTex(v), mute = chordTex(v, '{pm}'), dead = chordTex(v.map(([, s]) => ['x', s]));
    gtr.push({
      chug: `:8 ${c} ${mute} ${mute} ${mute} ${c} ${mute} ${mute} ${mute}`,
      hold: `:1 ${c}`, eighth: `:4 ${c} :8 ${c} ${c} ${c} ${c} ${c} ${c}`,
      arp: `:8 ${[0, 1, 2, 3, 2, 1, 2, 1].map((k) => { const [f, s] = v[Math.min(k, v.length - 1)]; return `${f}.${s + 1}{lr}`; }).join(' ')}`,
      stab: `:4 r ${c} r ${c}`, funk: `:16 ${c} r ${dead} ${c} r r ${c} ${dead} r ${c} ${dead} r ${c} r ${dead} ${dead}`,
    }[J.comp]);
    // бас: корень и квинта, перед сменой аккорда — подход
    const bo = [43, 38, 33, 28];
    const br = pc(root - bo[3]) <= 7 ? [pc(root - bo[3]), 4] : [pc(root - bo[2]), 3];
    const b = `${br[0]}.${br[1]}`, q5 = br[1] > 1 ? `${br[0] + 2}.${br[1] - 1}` : b;
    const next = chords[(i + 1) % chords.length][0];
    bass.push(J.drums === 'ballad' ? `:2 ${b} :4 ${q5} ${b}` : J.drums === 'shuffle' ? `:4 ${b} ${br[0] + 4}.${br[1]} ${q5} ${next === deg ? `${br[0] + 4}.${br[1]}` : q5}` : J.drums === 'funk' ? `:8 ${b} r :16 ${b} ${b} :8 r ${b} ${q5} r ${b}` : `:8 ${Array(6).fill(b).join(' ')} ${q5} ${next === deg ? b : q5}`);
    const last = i % 4 === 3;
    drums.push(J.drums === 'shuffle'
      ? [0, 1, 2, 3].map((k) => `:8 ${k % 2 ? '(38 42)' : '(36 42)'}{tu 3} r{tu 3} 42{tu 3}`).join(' ')
      : last && i % 8 === 7 ? ':8 (36 42) 42 (38 42) 42 :16 38 38 48 48 45 45 41 41' : ':8 ' + DR[J.drums][last ? 1 : 0]);
  });
  const names = [...tuning].reverse().map((m) => noteName(m) + noteOctave(m)).join(' ');
  const tex = `\\title "Джем: ${J.name}"\n\\artist "${NOTE_NAMES[key]}"\n\\tempo ${bpm}\n\\track "Подкладка"\n\\instrument ${J.gtr}\n\\tuning (${names})\n${gtr.join(' |\n')}\n\\track "Бас"\n\\instrument 33\n\\tuning (G2 D2 A1 E1)\n${bass.join(' |\n')}\n\\track "Ударные"\n\\instrument percussion\n\\staff{score}\n${drums.join(' |\n')}`;
  return {
    tex, bpm, key, style, open: [...tuning], scale: JAM_SCALES[J.scale],
    title: 'Джем: ' + J.name,
    chords: chords.map(([deg, kind]) => { const r = pc(key + deg); return { name: NOTE_NAMES[r] + kind, tones: TONES[kind].map((x) => pc(r + x)), root: r }; }),
  };
}

// Гриф джема: ноты гаммы, поверх ярко — ноты звучащего аккорда
export function createJamBoard(el) {
  let jam = null, cur = -1;
  function draw(i) {
    if (!jam || i === cur) return;
    cur = i;
    const c = jam.chords[i % jam.chords.length], n = jam.chords[(i + 1) % jam.chords.length];
    const rows = jam.open.length, cw = 52, rh = 40, L = 34, frets = 17, W = L + (frets + 1) * cw, H = rows * rh + 30;
    const y = (s) => (rows - 1 - s) * rh + rh / 2 + 4;
    let g = '';
    for (let f = 0; f <= frets; f++) {
      g += `<line x1="${L + (f + 1) * cw}" x2="${L + (f + 1) * cw}" y1="${y(rows - 1)}" y2="${y(0)}" class="${f === 0 ? 'sb-nut' : 'sb-fret'}"/>`;
      if ([3, 5, 7, 9, 12, 15, 17].includes(f)) g += `<text x="${L + f * cw + cw / 2}" y="${H - 6}" class="sb-num">${f}</text>`;
    }
    for (let s = 0; s < rows; s++) {
      g += `<line x1="${L}" x2="${W}" y1="${y(s)}" y2="${y(s)}" class="sb-str" style="stroke-width:${1 + (rows - 1 - s) * 0.35}"/><text x="14" y="${y(s) + 4}" class="sb-sname">${NOTE_NAMES[pc(jam.open[s])]}</text>`;
      for (let f = 0; f <= frets; f++) {
        const p = pc(jam.open[s] + f);
        const inScale = jam.scale.iv.includes(pc(p - jam.key)), tone = c.tones.includes(p);
        if (!inScale && !tone) continue;
        g += `<g class="sb-note ${tone ? (p === c.root ? 'root' : 'tone') : ''}" transform="translate(${L + f * cw + cw / 2},${y(s)})"><circle r="${tone ? 16 : 13}"/><text y="4">${NOTE_NAMES[p]}</text></g>`;
      }
    }
    const x = el.querySelector('.jam-scroll');
    const keep = x ? x.scrollLeft : 0;
    el.innerHTML = `<div class="jam-now"><b>${c.name}</b><span>дальше ${n.name}</span><small>${NOTE_NAMES[jam.key]} · ${jam.scale.name}</small></div><div class="jam-scroll"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMinYMid meet" style="height:100%;max-height:${H * 1.15}px">${g}</svg></div>`;
    el.querySelector('.jam-scroll').scrollLeft = keep;
  }
  return { set(j) { jam = j; cur = -1; draw(0); }, bar: draw };
}
