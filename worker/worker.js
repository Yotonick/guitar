// Cloudflare Worker: поиск и загрузка табов с GProTab.net (бесплатный тариф)
//   GET /search?q=metallica enter sandman&size=20 -> [{id,title,artist}]
//   GET /file?id=metallica/enter-sandman          -> файл Guitar Pro
// Браузер не может обратиться к сайту напрямую (CORS), поэтому нужен этот посредник.

const SITE = 'https://gprotab.net';
const HEADERS = { 'User-Agent': 'guitar-app/1.0 (+https://github.com/Yotonick/guitar)' };
const DAY = 86400;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': '*',
};
const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', ...extra } });

async function get(path) {
  const res = await fetch(SITE + path, { headers: HEADERS, cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': DAY, '400-599': 0 } } });
  if (!res.ok) throw new Error(`GProTab ответил ${res.status}`);
  return res;
}
const page = async (path) => (await get(path)).text();

/* ---------- разбор страниц ---------- */
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const text = (html) => html.replace(/<[^>]*>/g, '')
  .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Number(n)))
  .replace(/&([a-z]+);/g, (m, n) => ENT[n] || m)
  .replace(/\s+/g, ' ').trim();

// ссылки вида /en/tabs/исполнитель и /en/tabs/исполнитель/песня
function links(html) {
  const artists = new Map();
  const songs = new Map();
  for (const m of html.matchAll(/<a\b[^>]*?href=["'](?:https?:\/\/gprotab\.net)?\/en\/tabs\/([^"'/?#]+)(?:\/([^"'/?#]+))?\/?["'][^>]*>([\s\S]*?)<\/a>/g)) {
    const t = text(m[3]);
    if (!t) continue;
    if (m[2]) songs.set(`${m[1]}/${m[2]}`, { slug: m[1], title: t });
    else if (!artists.has(m[1])) artists.set(m[1], t);
  }
  return { artists, songs };
}
const h1 = (html) => text((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || ['', ''])[1]);

/* ---------- поиск ---------- */
// названия на сайте записаны латиницей: «Кино» -> «kino»
const RU = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
const norm = (s) => s.toLowerCase().replace(/[а-яё]/g, (c) => RU[c])
  .normalize('NFD').replace(/[\u0300-\u036f'’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

const byTitle = (a, b) => a.title.localeCompare(b.title, 'en', { numeric: true });

async function songSearch(q) {
  const { artists, songs } = links(await page('/en/search?type=song&q=' + encodeURIComponent(q)));
  const list = [...songs].map(([id, s]) => ({ id, title: s.title, artist: artists.get(s.slug) || s.slug }));
  // у оригинального исполнителя обычно больше всего версий, поэтому он идёт выше каверов
  const n = {};
  for (const s of list) n[s.artist] = (n[s.artist] || 0) + 1;
  return list.sort((a, b) => n[b.artist] - n[a.artist] || a.artist.localeCompare(b.artist) || byTitle(a, b));
}
async function artistSongs(name) {
  const { artists } = links(await page('/en/search?type=artist&q=' + encodeURIComponent(name)));
  const hit = [...artists].find(([slug, t]) => norm(t) === name || norm(slug) === name);
  if (!hit) return null;
  const html = await page('/en/tabs/' + hit[0]);
  return [...links(html).songs].filter(([, s]) => s.slug === hit[0])
    .map(([id, s]) => ({ id, title: s.title, artist: h1(html) || hit[1] })).sort(byTitle);
}
async function search(raw) {
  const q = norm(raw);
  if (!q) return [];
  const [own, songs] = await Promise.all([artistSongs(q), songSearch(q)]);
  if (own || songs.length) return [...new Map([...(own || []), ...songs].map((s) => [s.id, s])).values()];
  // сайт ищет только по исполнителю или только по песне, поэтому «исполнитель песня» делим сами
  const w = q.split(' ').slice(0, 7);
  for (let k = 1; k < w.length; k++) {
    for (const [name, rest] of [[w.slice(0, k), w.slice(k)], [w.slice(k), w.slice(0, k)]]) {
      const list = await artistSongs(name.join(' '));
      const found = (list || []).filter((s) => { const t = norm(s.title); return rest.every((x) => t.includes(x)); });
      if (found.length) return found;
    }
  }
  return [];
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(request.url);
    try {
      if (url.pathname === '/search') {
        const size = Math.min(parseInt(url.searchParams.get('size') || '20', 10) || 20, 500);
        return json((await search(url.searchParams.get('q') || '')).slice(0, size), 200, { 'Cache-Control': 'public, max-age=3600' });
      }
      if (url.pathname === '/file') {
        const id = url.searchParams.get('id') || '';
        if (!/^[\w.%-]+\/[\w.%-]+$/.test(id) || id.includes('..')) return json({ error: 'Нужен id вида исполнитель/песня' }, 400);
        const res = await get(`/en/tabs/${id}?download`);
        if (/text\/html/.test(res.headers.get('Content-Type') || '')) throw new Error('GProTab не отдал файл этой песни');
        return new Response(res.body, { headers: { ...CORS, 'Content-Type': 'application/octet-stream', 'Cache-Control': 'public, max-age=86400' } });
      }
      return json({ ok: true, usage: ['/search?q=...', '/file?id=...'] });
    } catch (e) {
      return json({ error: String(e.message || e) }, 502);
    }
  },
};
