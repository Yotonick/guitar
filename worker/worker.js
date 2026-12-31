// Cloudflare Worker: поиск и загрузка табов с GProTab.net и русского архива Gtp-Tabs.ru (бесплатный тариф)
//   GET /search?q=metallica enter sandman&size=20 -> [{id,title,artist}]
//   GET /versions?id=metallica/enter-sandman      -> [{id,title,artist,downloads,rating,votes,type,size}]
//   GET /file?id=metallica/enter-sandman          -> файл Guitar Pro
//   id из русского архива: ru:53/yuta/devochka
//   GET /original?id=..&artist=..&title=..&ms=.. -> { shared: {v,pts}|null, list: [{v,title,channel,ms,sure}] }
//   POST /sync?id=metallica/enter-sandman {v,pts} -> общие точки синхронизации таба с видео
// Для оригинала с YouTube нужны (настройки воркера в Cloudflare):
//   секрет YT_KEY  — ключ YouTube Data API v3 (100 поисков в день бесплатно)
//   привязка KV    — хранилище с именем переменной GUITAR: найденные видео и точки. Без него поиск работает, точки не общие.
// Браузер не может обратиться к сайту напрямую (CORS), поэтому нужен этот посредник.

const SITE = 'https://gprotab.net';
const HEADERS = { 'User-Agent': 'guitar-app/1.0 (+https://github.com/Yotonick/guitar)' };
const DAY = 86400;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': '*',
};
const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', ...extra } });

async function get(path, site = SITE) {
  const res = await fetch(site + path, { headers: HEADERS, cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': DAY, '400-599': 0 } } });
  if (!res.ok) throw new Error(`Сайт с табами ответил ${res.status}`);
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
// апостроф на сайте — пробел: «Don't cry» -> «Don t cry»
const norm = (s) => s.toLowerCase().replace(/[а-яё]/g, (c) => RU[c])
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
// для сравнения: без пробелов и без The — «AC/DC» = «acdc», «Beatles» = «The Beatles»
const tight = (s) => norm(s).replace(/^the /, '').replace(/ /g, '');
// «dont cry» -> «don t cry»
const apos = (q) => q.replace(/\b(don|can|won|ain|isn|didn|doesn|wasn|couldn|shouldn|wouldn)t\b/g, '$1 t').replace(/\b(i)m\b/g, '$1 m');

const byTitle = (a, b) => a.title.localeCompare(b.title, 'en', { numeric: true });
const uniq = (list) => [...new Map(list.map((s) => [s.id, s])).values()];

function distance(a, b) { // расстояние Левенштейна
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]; row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return row[b.length];
}

async function songSearch(q) {
  const { artists, songs } = links(await page('/en/search?type=song&q=' + encodeURIComponent(q)));
  const list = [...songs].map(([id, s]) => ({ id, title: s.title, artist: artists.get(s.slug) || s.slug }));
  // у оригинального исполнителя обычно больше всего версий, поэтому он идёт выше каверов
  const n = {};
  for (const s of list) n[s.artist] = (n[s.artist] || 0) + 1;
  return list.sort((a, b) => n[b.artist] - n[a.artist] || a.artist.localeCompare(b.artist) || byTitle(a, b));
}
const artistList = async (q) => [...links(await page('/en/search?type=artist&q=' + encodeURIComponent(q))).artists];
async function songsOf(slug, name) {
  const html = await page('/en/tabs/' + slug);
  return [...links(html).songs].filter(([, s]) => s.slug === slug)
    .map(([id, s]) => ({ id, title: s.title, artist: h1(html) || name })).sort(byTitle);
}
async function artistSongs(name) {
  const want = tight(name);
  if (!want) return null;
  const queries = [...new Set([norm(name).replace(/^the /, ''), want])];
  for (const q of queries) {
    const hit = (await artistList(q)).find(([slug, t]) => tight(t) === want || tight(slug.replace(/-/g, ' ')) === want);
    if (hit) return songsOf(hit[0], hit[1]);
  }
  return null;
}
// опечатка в названии группы: «metalica» -> Metallica. Ищем по началу и концу слова.
async function artistFuzzy(name) {
  const want = tight(name);
  if (want.length < 5) return null;
  const half = Math.max(4, Math.floor(want.length / 2));
  const lists = await Promise.all([artistList(want.slice(0, half)), artistList(want.slice(-half))]);
  const best = lists.flat().map(([slug, t]) => ({ slug, t, d: distance(tight(t), want) })).sort((a, b) => a.d - b.d)[0];
  return best && best.d <= (want.length >= 8 ? 2 : 1) ? songsOf(best.slug, best.t) : null;
}
const pick = (list, rest) => {
  const words = rest.map((x) => tight(x)).filter(Boolean);
  const want = words.join('');
  // сначала точное название, потом его версии, потом похожие: «metallica one» — это One, а не Gone with you
  const rank = (s) => { const t = norm(s.title).replace(/ /g, ''); return t === want ? 0 : t.replace(/\d+$/, '') === want ? 1 : t.startsWith(want) ? 2 : ` ${norm(s.title)} `.includes(` ${rest.join(' ')} `) ? 3 : 4; };
  return (list || []).filter((s) => { const t = norm(s.title).replace(/ /g, ''); return words.every((x) => t.includes(x)); }).sort((a, b) => rank(a) - rank(b));
};
async function searchMain(raw) {
  const q = norm(raw);
  if (!q) return [];
  const [own, songs] = await Promise.all([artistSongs(q), songSearch(q)]);
  if (own || songs.length) return uniq([...(own || []), ...songs]);
  // сайт ищет только по исполнителю или только по песне, поэтому «исполнитель песня» делим сами
  const w = q.split(' ').slice(0, 5); // у бесплатного воркера 50 запросов на поиск
  const splits = [];
  for (let k = 1; k < w.length; k++) splits.push([w.slice(0, k), w.slice(k)], [w.slice(k), w.slice(0, k)]);
  for (const [name, rest] of splits) {
    const found = pick(await artistSongs(name.join(' ')), rest);
    if (found.length) return found;
  }
  if (apos(q) !== q) { const s = await songSearch(apos(q)); if (s.length) return s; }
  for (const [name, rest] of [[w, []], ...splits].slice(0, 5)) {
    const found = pick(await artistFuzzy(name.join(' ')), rest);
    if (found.length) return found;
  }
  return [];
}

/* ---------- русский архив Gtp-Tabs.ru ----------
   robots.txt закрывает там поиск, поэтому идём как читатель: буква -> группа -> песня. Платные табы не трогаем. */
const RU_SITE = 'https://www.gtp-tabs.ru';
const LETTER = {};
'abcdefghijklmnopqrstuvwxyz'.split('').forEach((c, i) => { LETTER[c] = i + 1; });
'0123456789'.split('').forEach((c) => { LETTER[c] = 27; });
'абвгдежзи'.split('').forEach((c, i) => { LETTER[c] = i + 28; });
'клмнопрстуфхцчшщ'.split('').forEach((c, i) => { LETTER[c] = i + 37; });
'ъыьэюяй'.split('').forEach((c) => { LETTER[c] = 53; });
const ALIAS = { киш: 'король и шут', гроб: 'гражданская оборона', би2: 'би-2' };
const ruPage = async (path) => (await get(path, RU_SITE)).text();

async function ruLetter(ch) { // [{ path: '53/yuta', name: 'Юта', n: 12 }]
  if (!LETTER[ch]) return [];
  const html = await ruPage(`/n/tabs/${LETTER[ch]}/`);
  return [...html.matchAll(/<a\b[^>]*?href=["']\/n\/tabs\/(\d+\/[^"'\/]+)\.html["'][^>]*>([\s\S]*?)<\/a>/g)].map((m) => ({ path: m[1], name: text(m[2]) })).filter((a) => a.name);
}
async function ruSongs(a) {
  const html = await ruPage(`/n/tabs/${a.path}.html`);
  const out = new Map();
  const re = new RegExp(`<h3[^>]*>\\s*<a\\b[^>]*?href=["']/n/tabs/${a.path}/([^"'/]+)\\.html["'][^>]*>([\\s\\S]*?)</a>(?=([\\s\\S]{0,400}))`, 'g');
  for (const m of html.matchAll(re)) {
    const size = (text(m[3]).match(/\(([\d.]+ ?[KM]b)\)/i) || [])[1] || '';
    out.set(m[1], { id: `ru:${a.path}/${m[1]}`, title: text(m[2]).replace(/\s*\((\d+)\)$/, ' $1'), artist: a.name, size: size.toLowerCase() });
  }
  return [...out.values()];
}
async function searchRu(raw) {
  const w = raw.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9-]+/g, ' ').trim().split(' ').slice(0, 7);
  const letters = new Map();
  const near = (list, name) => { // точное имя, иначе опечатка
    const want = tight(name);
    const exact = list.find((a) => tight(a.name) === want);
    if (exact || want.length < 5) return exact;
    const best = list.map((a) => [distance(tight(a.name), want), a]).sort((x, y) => x[0] - y[0])[0];
    return best && best[0] <= (want.length >= 8 ? 2 : 1) ? best[1] : null;
  };
  // «группа», «группа песня», потом «песня группа»; буква грузится один раз
  const tries = [];
  for (let k = w.length; k >= 1; k--) tries.push([w.slice(0, k), w.slice(k)]);
  for (let k = 1; k < w.length; k++) tries.push([w.slice(k), w.slice(0, k)]);
  for (const [name, rest] of tries) {
    const ch = name[0] && name[0][0];
    if (!ch) continue;
    if (!letters.has(ch)) letters.set(ch, await ruLetter(ch));
    const a = near(letters.get(ch), name.join(' '));
    if (!a) continue;
    const found = rest.length ? pick(await ruSongs(a), rest) : await ruSongs(a);
    if (found.length) return found;
  }
  return [];
}
// оба каталога сразу; для русского запроса русский архив первым
async function search(q) {
  const raw = q.trim().split(/\s+/).map((x) => ALIAS[x.toLowerCase()] || x).join(' '); // «киш лесник», «лесник киш»
  const rus = /[а-яё]/i.test(raw);
  let err = null;
  const quiet = (p) => p.catch((e) => { err = e; return []; }); // один сайт лежит — ищем на другом
  const [a, b] = await Promise.all([quiet(searchMain(raw)), quiet(searchRu(raw))]);
  if (!a.length && !b.length && err) throw err;
  return rus ? [...b, ...a] : [...a, ...b];
}

/* ---------- версии одной песни ---------- */
const baseSlug = (s) => s.replace(/-\d+$/, '');
async function info(id) {
  const ru = id.startsWith('ru:');
  const html = await (ru ? ruPage(`/n/tabs/${id.slice(3)}.html`) : page('/en/tabs/' + id));
  const t = text(html.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' | ')).replace(/(\| )+/g, '| ');
  const val = (label) => ((t.match(new RegExp(label + '[\\s|:·]*([^|]+)', 'i')) || [])[1] || '').trim();
  const num = (s) => Number(s.replace(/\D/g, '')) || 0;
  if (ru) return { downloads: num(val('Скачиваний:')), type: val('Формат:').split(' ')[0] };
  const rating = t.match(/Rating[\s|:]*([\d.]+)\s*\/\s*5[\s|\-–]*(\d+)?/i) || [];
  return { downloads: num(val('Times downloaded')), type: val('Tab file type').split(' ')[0], size: (val('File size').match(/^~?[\d.]+ ?[km]b/i) || [''])[0], rating: Number(rating[1]) || 0, votes: Number(rating[2]) || 0 };
}
async function versions(id) {
  const parts = id.replace(/^ru:/, '').split('/');
  const song = parts.pop();
  const slug = parts.join('/');
  const all = id.startsWith('ru:') ? await ruSongs({ path: slug, name: '' }) : await songsOf(slug, slug);
  const last = (s) => s.id.split('/').pop();
  const has = new Set(all.map(last));
  const base = has.has(baseSlug(song)) ? baseSlug(song) : song; // «Song 2» — не вторая версия «Song»
  const queue = all.filter((s) => last(s) === base || baseSlug(last(s)) === base).slice(0, 24);
  const out = [];
  await Promise.all(Array.from({ length: 5 }, async () => {
    while (queue.length) { const s = queue.shift(); out.push({ ...s, ...(await info(s.id).catch(() => ({}))) }); }
  }));
  return out.sort((a, b) => (b.downloads || 0) - (a.downloads || 0) || byTitle(a, b));
}
async function file(id) {
  if (!id.startsWith('ru:')) return get(`/en/tabs/${id}?download`);
  const link = (await ruPage(`/n/tabs/${id.slice(3)}.html`)).match(/href=["'](\/n\/tabs\/download\/\d+\.html)["']/);
  if (!link) throw new Error('Сайт с табами ответил 404');
  return get(link[1], RU_SITE);
}
const okId = (id) => (/^[\w.%-]+\/[\w.%-]+$/.test(id) || /^ru:\d+\/[\w.%-]+\/[\w.%-]+$/.test(id)) && !id.includes('..');

/* ---------- оригинал с YouTube ---------- */
const YT = 'https://www.googleapis.com/youtube/v3/';
const MONTH = 30 * DAY; // дольше месяца данные YouTube хранить нельзя по его правилам
async function ytGet(path, params, key) {
  const res = await fetch(YT + path + '?' + new URLSearchParams({ ...params, key }));
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  const err = data.error || {};
  const why = [...(err.details || []), ...(err.errors || [])].map((x) => x.reason).filter(Boolean).join(' ') || String(res.status);
  throw Object.assign(new Error(res.status === 429 || /quota|rateLimit/i.test(why) ? 'YT_LIMIT' : 'YT_KEY'), { why }); // why — код причины от Google, видно в ответе воркера
}
const isoMs = (s) => { const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(s || '') || []; return (((+m[1] || 0) * 24 + (+m[2] || 0)) * 60 + (+m[3] || 0)) * 60000 + (+m[4] || 0) * 1000; };

async function ytFind(q, env) { // все подходящие видео, без оценки: длина таба у версий разная
  const key = 'yt:' + norm(q).slice(0, 200);
  const old = env.GUITAR && await env.GUITAR.get(key, 'json');
  if (old) return old;
  const found = await ytGet('search', { part: 'id', type: 'video', videoEmbeddable: 'true', videoSyndicated: 'true', maxResults: '20', q }, env.YT_KEY);
  const ids = (found.items || []).map((x) => x.id.videoId).filter(Boolean);
  if (!ids.length) return [];
  const full = await ytGet('videos', { part: 'snippet,contentDetails,statistics,status', id: ids.join(',') }, env.YT_KEY);
  const list = (full.items || [])
    .filter((x) => x.status.embeddable && (x.contentDetails.contentRating || {}).ytRating !== 'ytAgeRestricted' && isoMs(x.contentDetails.duration))
    .map((x) => {
      const r = x.contentDetails.regionRestriction || {};
      return { v: x.id, title: x.snippet.title, channel: x.snippet.channelTitle, ms: isoMs(x.contentDetails.duration), views: Number((x.statistics || {}).viewCount) || 0, no: r.blocked, only: r.allowed };
    });
  if (env.GUITAR && list.length) await env.GUITAR.put(key, JSON.stringify(list), { expirationTtl: MONTH }).catch(() => {});
  return list;
}
// не студийная запись. Если слово есть в названии самой песни, оно не мешает
const NOT_ORIGINAL = ['cover', 'live', 'lesson', 'tutorial', 'how to play', 'tab', 'tabs', 'karaoke', 'backing', 'reaction', 'remix', 'guitar', 'drum', 'drums', 'bass', 'piano', 'acoustic', 'slowed', 'reverb', 'nightcore', 'sped up', '8 bit', 'instrumental', 'demo', 'mashup', 'full album', 'isolated', 'rocksmith', 'guitar hero', 'concert',
  'кавер', 'концерт', 'концерте', 'урок', 'разбор', 'минус', 'минусовка', 'караоке', 'на гитаре', 'табы', 'аккорды', 'ремикс', 'акустика', 'реакция', 'как играть', 'живое', 'живой звук'].map(norm);
const hasWords = (hay, words) => { // все слова на месте, в длинных прощаем одну букву (транслит)
  const h = hay.split(' ');
  return words.length > 0 && words.every((w) => h.some((x) => x === w || (w.length > 4 && Math.abs(x.length - w.length) < 2 && distance(x, w) < 2)));
};
function ytScore(x, artist, title, ms) {
  const t = norm(x.title), ch = norm(x.channel), a = norm(artist).replace(/^the /, ''), n = norm(title);
  const named = !!n && (hasWords(t, n.split(' ')) || tight(t).includes(tight(n)));
  const by = !a || tight(ch).includes(tight(a)) || tight(t).includes(tight(a)) || hasWords(`${t} ${ch}`, a.split(' '));
  const bad = NOT_ORIGINAL.filter((w) => ` ${t} `.includes(` ${w} `) && !` ${n} ${a} `.includes(` ${w} `)).length;
  let s = (named ? 40 : -40) + (by ? 25 : -25) - bad * 40;
  if (/ topic$/.test(ch)) s += 30; // студийная запись от самого лейбла
  else if (a && tight(ch).replace(/(official|vevo|tv|band|music)+$/, '') === tight(a)) s += 20;
  if (/ official (audio|lyric|visuali[sz]er)/.test(t)) s += 15;
  if (ms > 30000) { const d = Math.abs(x.ms - ms) / ms; s += d < 0.03 ? 25 : d < 0.08 ? 12 : d > 0.3 ? -40 : d > 0.15 ? -15 : 0; }
  s += Math.min(18, Math.log10(x.views + 1) * 2);
  return { s, sure: named && by && !bad };
}
const okVideo = (v) => /^[\w-]{11}$/.test(v);
async function original(p, env, country) {
  const id = p.get('id') || '', title = (p.get('title') || '').slice(0, 120).trim(), artist = (p.get('artist') || '').slice(0, 120).trim();
  const shared = (env.GUITAR && okId(id) && await env.GUITAR.get('sync:' + id, 'json')) || null;
  if (shared && !p.get('list')) return { shared, list: [] }; // видео уже известно: поиск не тратим
  if (!title) return { shared, list: [] };
  if (!env.YT_KEY) throw new Error('YT_NO_KEY');
  const ms = Number(p.get('ms')) || 0;
  const list = (await ytFind(`${artist} ${title}`.trim(), env))
    .filter((x) => !country || (!(x.no || []).includes(country) && (!x.only || x.only.includes(country))))
    .map((x) => ({ x, ...ytScore(x, artist, title, ms) })).sort((a, b) => b.s - a.s).slice(0, 5)
    .map(({ x, sure }) => ({ v: x.v, title: x.title, channel: x.channel, ms: x.ms, sure }));
  return { shared, list };
}
// точки пришли из браузера, проверяем всё: их увидят остальные
function cleanSync(d) {
  if (!d || !okVideo(d.v) || !Array.isArray(d.pts) || !d.pts.length || d.pts.length > 200) return null;
  const pts = d.pts.map((p) => (Array.isArray(p) ? [Math.round(p[0]), Math.round(p[1])] : [NaN, NaN]));
  for (let i = 0; i < pts.length; i++) {
    if (!pts[i].every((x) => Number.isFinite(x) && Math.abs(x) < DAY * 1000)) return null;
    if (i) { const k = (pts[i][1] - pts[i - 1][1]) / (pts[i][0] - pts[i - 1][0]); if (!(k > 0.6 && k < 1.6)) return null; }
  }
  return { v: d.v, pts };
}

export default {
  async fetch(request, env = {}) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(request.url);
    try {
      if (url.pathname === '/search') {
        const size = Math.min(parseInt(url.searchParams.get('size') || '20', 10) || 20, 500);
        return json((await search(url.searchParams.get('q') || '')).slice(0, size), 200, { 'Cache-Control': 'public, max-age=3600' });
      }
      if (url.pathname === '/file') {
        const id = url.searchParams.get('id') || '';
        if (!okId(id)) return json({ error: 'Нужен id вида исполнитель/песня' }, 400);
        const res = await file(id);
        if (/text\/html/.test(res.headers.get('Content-Type') || '')) throw new Error('Сайт с табами ответил 404');
        return new Response(res.body, { headers: { ...CORS, 'Content-Type': 'application/octet-stream', 'Cache-Control': 'public, max-age=86400' } });
      }
      if (url.pathname === '/original') return json(await original(url.searchParams, env, (request.cf || {}).country));
      if (url.pathname === '/sync' && request.method === 'POST') {
        const id = url.searchParams.get('id') || '';
        const body = await request.text();
        let d = null;
        try { d = body.length < 10000 ? cleanSync(JSON.parse(body)) : null; } catch (e) {}
        if (!okId(id) || !d) return json({ error: 'Точки не похожи на правду' }, 400);
        if (!env.GUITAR) return json({ ok: false });
        await env.GUITAR.put('sync:' + id, JSON.stringify(d));
        return json({ ok: true });
      }
      if (url.pathname === '/versions') {
        const id = url.searchParams.get('id') || '';
        if (!okId(id)) return json({ error: 'Нужен id вида исполнитель/песня' }, 400);
        return json(await versions(id), 200, { 'Cache-Control': 'public, max-age=86400' });
      }
      return json({ ok: true, usage: ['/search?q=...', '/versions?id=...', '/file?id=...', '/original?artist=...&title=...'] });
    } catch (e) {
      return json({ error: String(e.message || e), why: e.why }, 502);
    }
  },
};
