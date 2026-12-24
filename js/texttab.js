// Текстовый таб («e|--0--3--|») -> alphaTex. Длительностей в таких табах нет: берём их из расстояний
// между цифрами, такт считаем 4/4. Ноты верные, ритм приблизительный.
const LINE = /^\s*([A-Ga-gHh][#b♯♭]?)?\s*[|:\]]*\s*([-—–\d|hpbrvtxXsS/\\~()<>=*.^ ]{6,})\s*(?:\|?\s*x?\d*)?$/;
const PC = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11, h: 11 };
const STD = { 6: [64, 59, 55, 50, 45, 40], 7: [64, 59, 55, 50, 45, 40, 35], 4: [43, 38, 33, 28], 5: [43, 38, 33, 28, 23] };
const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function tuningOf(names, n) {
  const std = STD[n];
  if (!std) return null;
  return std.map((m, i) => {
    const x = names[i];
    if (!x) return m;
    const pc = (PC[x[0].toLowerCase()] + (/[#♯]/.test(x) ? 1 : /.[b♭]/.test(x) ? -1 : 0) + 12) % 12;
    let d = pc - (m % 12); // ближайшая высота к стандартной
    if (d > 6) d -= 12; if (d < -6) d += 12;
    return m + d;
  });
}

export function parseTextTab(src) {
  const rows = src.replace(/\r/g, '').replace(/[—–]/g, '-').split('\n').map((l) => { const m = (l.match(/-/g) || []).length >= 4 && l.match(LINE); return m ? { name: m[1] || '', body: l.slice(l.search(/[|\-]/)) } : null; });
  const blocks = [];
  let cur = [];
  for (const r of [...rows, null]) {
    if (r) { cur.push(r); continue; }
    if (cur.length >= 4) {
      // несколько блоков подряд без пустой строки
      const n = cur.length % 6 === 0 ? 6 : cur.length % 7 === 0 ? 7 : cur.length % 4 === 0 ? 4 : cur.length;
      for (let i = 0; i + n <= cur.length; i += n) blocks.push(cur.slice(i, i + n));
    }
    cur = [];
  }
  const n = blocks[0] && blocks[0].length;
  const tuning = blocks.length && tuningOf(blocks[0].map((r) => r.name), n);
  if (!tuning) throw new Error('Не нашёл здесь табулатуры. Нужны строки вида e|--0--3--|');
  const bars = [];
  for (const bl of blocks.filter((x) => x.length === n)) {
    const len = Math.max(...bl.map((r) => r.body.length));
    const g = bl.map((r) => r.body.padEnd(len, '-'));
    // такты: столбцы, где у большинства строк стоит «|»
    const cuts = [];
    for (let c = 0; c < len; c++) if (g.filter((r) => r[c] === '|').length >= n - 1) cuts.push(c);
    if (!cuts.length || cuts[0] > 2) cuts.unshift(-1);
    if (cuts[cuts.length - 1] < len - 3) cuts.push(len);
    for (let k = 0; k + 1 < cuts.length; k++) {
      const a = cuts[k] + 1, b = cuts[k + 1];
      if (b - a < 3) continue;
      const ev = new Map();
      g.forEach((r, s) => {
        for (let c = a; c < b; c++) {
          const m = r.slice(c, b).match(/^(\d{1,2}|[xX])/);
          if (!m) continue;
          const f = m[1], next = r[c + f.length] || '';
          const fx = [/[hp]/.test(next) ? 'h' : '', /[/\\s]/.test(next) ? 'sl' : '', /[~v]/.test(next) ? 'v' : '', next === 'b' ? 'b (0 4)' : ''].filter(Boolean);
          if (!ev.has(c)) ev.set(c, []);
          ev.get(c).push(`${/x/i.test(f) ? 'x' : Number(f) > 27 ? f[0] : Number(f)}.${s + 1}${fx.length ? `{${fx.join(' ')}}` : ''}`);
          c += f.length - 1;
        }
      });
      const cols = [...ev.keys()].sort((x, y) => x - y);
      if (!cols.length) { bars.push(':1 r'); continue; }
      // двузначный лад сдвигает соседнюю струну на столбец — такие ноты играются вместе
      const groups = [];
      for (const c of cols) { const last = groups[groups.length - 1]; if (last && c - last.c <= 1 && !ev.get(c).some((q) => last.notes.some((p) => p.split('.')[1][0] === q.split('.')[1][0]))) last.notes.push(...ev.get(c)); else groups.push({ c, notes: [...ev.get(c)] }); }
      const grid = groups.length > 16 ? 32 : 16;
      const first = groups[0].c, span = b - first;
      let pos = groups.map((q) => Math.round(((q.c - first) / span) * grid));
      for (let i = 1; i < pos.length; i++) if (pos[i] <= pos[i - 1]) pos[i] = pos[i - 1] + 1;
      if (pos[pos.length - 1] >= grid) pos = groups.map((_, i) => Math.floor((i * grid) / groups.length));
      const out = [];
      groups.slice(0, grid).forEach((q, i) => {
        let L = (i + 1 < pos.length ? pos[i + 1] : grid) - pos[i];
        const body = q.notes.length > 1 ? `(${q.notes.join(' ')})` : q.notes[0];
        let head = true;
        for (let p = grid; p >= 1 && L > 0; p /= 2) while (L >= p) { out.push(`:${grid / p} ${head ? body : 'r'}`); head = false; L -= p; }
      });
      bars.push(out.join(' '));
    }
  }
  if (!bars.length) throw new Error('В табулатуре нет нот');
  const tex = (title, artist, bpm) => `\\title "${title.replace(/["\\]/g, ' ')}"\n\\artist "${artist.replace(/["\\]/g, ' ')}"\n\\tempo ${bpm}\n\\track "Гитара"\n\\instrument ${n <= 5 ? 33 : 29}\n\\tuning (${tuning.map((m) => NOTE[m % 12] + (Math.floor(m / 12) - 1)).join(' ')})\n${bars.join(' |\n')}`;
  return { bars: bars.length, tex };
}
