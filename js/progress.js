// История занятий: минуты по дням и результаты по песням. Хранится на устройстве.
import { store } from './data.js';

const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d; };

export function addSeconds(sec) {
  const days = store.get('days', {});
  days[dayKey()] = (days[dayKey()] || 0) + sec;
  const keep = Object.keys(days).sort().slice(-120);
  store.set('days', Object.fromEntries(keep.map((k) => [k, days[k]])));
}
export function week() {
  const days = store.get('days', {});
  return [6, 5, 4, 3, 2, 1, 0].map((n) => { const d = daysAgo(n); return { label: ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'][d.getDay()], min: Math.round((days[dayKey(d)] || 0) / 60) }; });
}
export function streak() {
  const days = store.get('days', {});
  const active = (n) => (days[dayKey(daysAgo(n))] || 0) >= 60;
  let n = active(0) ? 0 : 1, c = 0; // сегодня ещё не занимался — серия не прерывается
  while (active(n)) { c++; n++; }
  return c;
}

// r: { acc: 0..100, speed: 0.25..1.5 }
export function addResult(song, r) {
  if (!song || !song.id) return;
  const all = store.get('practiceLog', []).filter((x) => x.id !== song.id);
  const old = store.get('practiceLog', []).find((x) => x.id === song.id) || { best: 0, runs: 0 };
  const speed = Math.round(r.speed * 100);
  const better = r.acc > old.best || (r.acc === old.best && speed > (old.bestSpeed || 0));
  all.unshift({
    id: song.id, title: song.title, artist: song.artist, at: Date.now(), runs: old.runs + 1,
    acc: r.acc, speed, best: better ? r.acc : old.best, bestSpeed: better ? speed : old.bestSpeed,
  });
  store.set('practiceLog', all.slice(0, 60));
}
export const results = () => store.get('practiceLog', []);
