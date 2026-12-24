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
  const res = await apiFetch(`/file?id=${encodeURIComponent(id)}`);
  const data = new Uint8Array(await res.arrayBuffer());
  if (cache) cache.put(key, new Response(data.slice())).catch(() => {});
  return data;
}

export async function forgetFile(id) {
  try { await (await caches.open('guitar-songs-1')).delete('https://songs.local/' + encodeURIComponent(id)); } catch (e) {}
}

// версии песни с рейтингом и числом скачиваний
export async function fetchVersions(id) {
  const list = await (await apiFetch(`/versions?id=${encodeURIComponent(id)}`)).json();
  return Array.isArray(list) ? list : [];
}

// «Duality 2», «Duality 3» — версии «Duality». «Song 2» остаётся собой: песни «Song» у группы нет.
export function groupVersions(list) {
  const titles = new Set(list.map((s) => s.artist + '|' + s.title.toLowerCase()));
  const groups = new Map();
  for (const s of list) {
    const cut = s.title.replace(/\s+\d+$/, '');
    const base = titles.has(s.artist + '|' + cut.toLowerCase()) ? cut : s.title;
    const k = s.artist + '|' + base.toLowerCase();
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
