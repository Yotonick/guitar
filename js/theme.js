// Темы оформления: меняют переменные CSS, цвета ленты и табов. Выбор хранится на устройстве.
const LIME = { '--bg': '#111214', '--bg-deep': '#0D0E10', '--s1': '#1C1D21', '--s2': '#2A2C31', '--line': '#24262B', '--fret': '#3A3C42', '--text': '#F2F3F5', '--muted': '#8E9199', '--dim': '#6B6E76', '--stage': '#17181B' };
export const THEMES = [
  { id: 'lime', name: 'Лайм', accent: '#C8F25A' },
  { id: 'orange', name: 'Апельсин', accent: '#FFA24A' },
  { id: 'blue', name: 'Лёд', accent: '#6CCBFF' },
  { id: 'violet', name: 'Фиолет', accent: '#B9A0FF' },
  { id: 'pink', name: 'Розовый', accent: '#FF9BC8' },
  // чёрный, красный и кость; попадания зелёные, чтобы не путались с красными промахами
  { id: 'syn', name: 'Synyster', accent: '#F0444A', hit: '#8EE08A',
    vars: { '--bg': '#0C0A0A', '--bg-deep': '#070606', '--s1': '#1A1515', '--s2': '#2C2323', '--line': '#241C1C', '--fret': '#453636', '--text': '#F1E8D6', '--muted': '#A3978A', '--dim': '#7C7066', '--stage': '#120E0E' } },
];
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',');

// цвета для рисования на холсте
export const C = { accent: '#C8F25A', rgb: '200,242,90', hit: '#C8F25A', bg: '#17181B', bar: '#1F2024', text: '#F2F3F5' };

export function applyTheme(id) {
  const t = THEMES.find((x) => x.id === id) || THEMES[0];
  const vars = { ...LIME, ...(t.vars || {}), '--amber': t.accent, '--amber-rgb': rgb(t.accent), '--amber-soft': `rgba(${rgb(t.accent)},.12)`, '--hit': t.hit || t.accent, '--hit-soft': `rgba(${rgb(t.hit || t.accent)},.12)` };
  for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty(k, v);
  Object.assign(C, { accent: t.accent, rgb: rgb(t.accent), hit: t.hit || t.accent, bg: vars['--stage'], bar: vars['--s1'], text: vars['--text'] });
  const m = document.querySelector('meta[name=theme-color]');
  if (m) m.content = vars['--bg'];
  return { ...t, bg: vars['--bg'] };
}
