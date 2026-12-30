// «Что выучить»: случайная песня по жанру или твоим группам. Без интерфейса: группа → её известные песни → одна из них.
import { flat, groupVersions } from './data.js';

const cache = new Map(); // группа -> её песни (на время сеанса)
async function songsOf(artist, search) {
  const k = flat(artist);
  if (!cache.has(k)) {
    const res = await search(artist, 500);
    // поиск находит и чужие песни с таким словом в названии — берём только саму группу
    const own = groupVersions(res.filter((s) => flat(s.artist) === k));
    cache.set(k, own.sort((a, b) => b.versions.length - a.versions.length));
  }
  return cache.get(k);
}

// skip(song) — уже играешь или только что показывали. Чем больше у песни версий, тем она известнее и тем чаще выпадает.
export async function pickSong(artists, { search, skip, rnd = Math.random }) {
  const pool = [...artists];
  let failed = null;
  while (pool.length) {
    const artist = pool.splice(Math.floor(rnd() * pool.length), 1)[0];
    let list;
    try { list = await songsOf(artist, search); } catch (e) { failed = e; if (e.message === 'NO_API') throw e; continue; }
    const fresh = list.slice(0, 40).filter((g) => !skip(g));
    if (!fresh.length) continue;
    const sum = fresh.reduce((a, g) => a + g.versions.length, 0);
    let r = rnd() * sum;
    return fresh.find((g) => (r -= g.versions.length) < 0) || fresh[fresh.length - 1];
  }
  if (failed) throw failed;
  return null;
}
