// Поиск и загрузка табов GProTab.net (через свой прокси-воркер) и локальное хранилище
import { parseScore, scoreToParts } from './gpscore.js';

const LS = {
  get(key, def) {
    try {
      const v = localStorage.getItem(key);
      return v == null ? def : JSON.parse(v);
    } catch {
      return def;
    }
  },
  set(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {}
  },
};
export const store = LS;

export const getApiBase = () => (LS.get('apiBase', '') || window.DEFAULT_API_BASE || '').replace(/\/+$/, '');
export const setApiBase = (v) => LS.set('apiBase', (v || '').trim());

async function apiFetch(path) {
  const base = getApiBase();
  if (!base) throw new Error('NO_API');
  const res = await fetch(base + path);
  if (!res.ok) {
    let msg = '';
    try {
      msg = (await res.json()).error || '';
    } catch {}
    throw new Error(msg || 'HTTP ' + res.status);
  }
  return res;
}

export async function searchSongs(q, size = 300) {
  const res = await apiFetch(`/search?q=${encodeURIComponent(q)}&size=${size}`);
  return res.json();
}

// файл Guitar Pro; id = «исполнитель/песня»
export async function fetchFile(id) {
  // открытые песни остаются на устройстве и работают без интернета
  const key = 'https://songs.local/' + encodeURIComponent(id);
  let cache = null;
  try { cache = await caches.open('guitar-songs-1'); } catch (e) {}
  const hit = cache && await cache.match(key);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  if (isOwn(id)) throw new Error('Этого файла больше нет на устройстве. Добавь его ещё раз');
  const res = await apiFetch(`/file?id=${encodeURIComponent(id)}`);
  const data = new Uint8Array(await res.arrayBuffer());
  if (cache) cache.put(key, new Response(data.slice())).catch(() => {});
  return data;
}

// свои файлы и вставленные табы хранятся там же, где открытые песни
export const isOwn = (id) => String(id).startsWith('own:');
export async function saveOwn(title, artist, data, isTex) {
  const id = `own:${isTex ? 't' : 'g'}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  await (await caches.open('guitar-songs-1')).put('https://songs.local/' + encodeURIComponent(id), new Response(data));
  return { id, title, artist };
}

export async function forgetFile(id) {
  try { await (await caches.open('guitar-songs-1')).delete('https://songs.local/' + encodeURIComponent(id)); } catch (e) {}
}

// версии песни с рейтингом и числом скачиваний
export async function fetchVersions(id) {
  const list = await (await apiFetch(`/versions?id=${encodeURIComponent(id)}`)).json();
  return Array.isArray(list) ? list : [];
}

// оригинал на YouTube: { shared: {v,pts}|null, list: [{v,title,channel,ms,sure}] }
export async function findOriginal(song, more) {
  const q = new URLSearchParams({ id: song.id || '', artist: song.artist || '', title: song.title || '', ms: Math.round(song.ms || 0) });
  if (more) q.set('list', '1');
  const r = await (await apiFetch('/original?' + q)).json();
  if (!Array.isArray(r.list)) throw new Error('YT_NO_KEY'); // старый воркер: адреса /original у него нет
  return r;
}
// точки синхронизации для всех, кто откроет этот же таб; не вышло — остаются на устройстве
export function shareSync(id, v, pts) {
  const base = getApiBase();
  if (base) fetch(`${base}/sync?id=${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ v, pts }) }).catch(() => {});
}

// «Duality 2», «Duality 3» — версии «Duality». «Song 2» остаётся собой: песни «Song» у группы нет.
// «Кино» из русского архива и «Kino» с GProTab — одна группа
const RU = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
export const flat = (s) => String(s).toLowerCase().replace(/[а-яё]/g, (c) => RU[c]).replace(/^the /, '').replace(/[^a-z0-9]/g, '');
export function groupVersions(list) {
  const titles = new Set(list.map((s) => flat(s.artist) + '|' + flat(s.title)));
  const groups = new Map();
  for (const s of list) {
    const cut = s.title.replace(/\s+\d+$/, '');
    const base = titles.has(flat(s.artist) + '|' + flat(cut)) ? cut : s.title;
    const k = flat(s.artist) + '|' + flat(base);
    if (!groups.has(k)) groups.set(k, { key: k, title: base, artist: s.artist, versions: [] });
    groups.get(k).versions.push(s);
  }
  return [...groups.values()];
}

// понятное объяснение ошибки вместо «Failed to fetch»
export function errText(e) {
  const m = String((e && e.message) || e || '');
  if (m === 'NO_API') return 'Поиск табов не подключён: укажи адрес воркера в настройках «Песен»';
  if (navigator.onLine === false) return 'Нет интернета. Открываются только песни, которые ты уже открывал';
  if (/Failed to fetch|Load failed|NetworkError|network/i.test(m)) return 'Нет связи с сервером. Проверь интернет и попробуй ещё раз';
  if (/ответил 404/.test(m)) return 'Этой версии больше нет на сайте. Выбери другую';
  if (/ответил \d+|^HTTP 5/.test(m)) return 'Сайт с табами сейчас не отвечает. Попробуй через пару минут';
  if (/HTTP 429/.test(m)) return 'Слишком много запросов. Подожди минуту';
  if (m === 'YT_LIMIT') return 'Поиск YouTube на сегодня исчерпан. Вставь ссылку сам';
  if (m === 'YT_NO_KEY' || m === 'YT_KEY') return 'Поиск YouTube не подключён в воркере. Вставь ссылку сам';
  return m || 'Что-то пошло не так';
}

// ноты для обучения ИИ
export async function fetchTab(song) {
  const score = parseScore(await fetchFile(song.id));
  return { id: song.id, title: song.title, artist: song.artist, parts: scoreToParts(score) };
}

// Песни, сохранённые во времена Songsterr, имеют числовой id: ищем такую же на GProTab
export const isOldId = (id) => /^\d+$/.test(String(id));
export async function findSame(song) {
  const res = await searchSongs(`${song.artist || ''} ${song.title}`.trim());
  if (!res.length) throw new Error('этой песни нет на GProTab');
  return res[0];
}

// Избранное и история
export const favorites = {
  list: () => LS.get('favs', []),
  has: (id) => LS.get('favs', []).some((s) => s.id === id),
  toggle(song) {
    const list = LS.get('favs', []);
    const i = list.findIndex((s) => s.id === song.id);
    if (i >= 0) list.splice(i, 1);
    else list.unshift({ id: song.id, title: song.title, artist: song.artist });
    LS.set('favs', list);
    return i < 0;
  },
};

export const history = {
  list: () => LS.get('hist', []),
  add(song) {
    if (!song.id) return;
    const list = LS.get('hist', []).filter((s) => s.id !== song.id);
    list.unshift({ id: song.id, title: song.title, artist: song.artist });
    LS.set('hist', list.slice(0, 30));
  },
  clear: () => LS.set('hist', []),
};
