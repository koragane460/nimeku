import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import kura from './scrape-kuramanime.js';
import * as ain from './scrape-animein.js';
import page from './page.js';

const app = express();
const dir = path.dirname(fileURLToPath(import.meta.url));
const KURA = 'https://v20.kuramanime.ing/';
const cache = new Map();

const memo = async (key, ttl, fn) => {
  const c = cache.get(key);
  if (c && c.t > Date.now()) return c.v;
  const v = await fn();
  cache.set(key, { t: Date.now() + ttl * 1000, v });
  return v;
};
const pick = (o, ks) => { for (const k of ks) { const v = o?.[k]; if (v !== undefined && v !== null && v !== '') return v; } return null; };
const must = (r) => {
  if (r[0].status !== 200) throw Object.assign(new Error(r[0].error || 'Gagal memuat data'), { status: r[0].status });
  return r;
};
const data = (r) => must(r)[1].data;
const names = (v) => Array.isArray(v)
  ? v.map((x) => (typeof x === 'string' ? x : pick(x, ['name', 'title']))).filter(Boolean)
  : typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : [];
const h = (fn) => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
};

const card = (s, x) => s === 'kura'
  ? { src: s, id: x.id && x.slug ? `${x.id}/${x.slug}` : null, title: x.title, image: x.image,
      sub: [x.type, x.episode || x.schedule_time].filter(Boolean).join(' · '), score: x.score }
  : { src: s, id: String(pick(x, ['id', 'id_movie']) ?? ''), title: pick(x, ['title', 'name', 'judul']),
      image: pick(x, ['image_poster', 'poster', 'image', 'cover', 'thumbnail', 'image_cover']),
      sub: [x.type, x.status].filter(Boolean).join(' · '), score: pick(x, ['score', 'rating']) };
const cards = (s, arr) => (arr || []).map((i) => card(s, i)).filter((i) => i.id && i.title);

app.get('/api/:s/home', h(({ params: { s } }) => memo(`home${s}`, 300, async () => {
  if (s === 'kura') {
    const d = data(await kura.home());
    const hero = (d.find((x) => x.section === 'Rekomendasi')?.items || [])
      .map((i) => ({ ...card('kura', i), synopsis: i.synopsis })).filter((i) => i.id);
    const sections = d.filter((x) => x.section !== 'Rekomendasi' && !/Komentar/i.test(x.section))
      .map((x) => ({ title: x.section, items: cards('kura', x.items) })).filter((x) => x.items.length);
    return { hero, sections };
  }
  const d = data(await ain.homepage())[0] || {};
  const sections = Object.entries(d)
    .filter(([, v]) => Array.isArray(v) && v.length && typeof v[0] === 'object')
    .map(([k, v]) => ({ title: k.replace(/_/g, ' '), items: cards('ain', v) })).filter((x) => x.items.length);
  return { hero: [], sections };
})));

app.get('/api/:s/list', h(({ params: { s }, query: { type = 'ongoing', q, genre, page = 1 } }) =>
  memo(`list${s}${type}${q}${genre}${page}`, 120, async () => {
    if (s === 'kura') {
      const r = q ? await kura.search(q, { page }) : genre ? await kura.genre(genre, { page }) : await kura.quick(type, { page });
      const d = data(r)[0] || {};
      return { items: cards('kura', d.items), hasNext: (d.pagination?.current || 1) < (d.pagination?.total_pages || 1) };
    }
    const r = q ? await ain.search(q, page) : type === 'finished' ? await ain.complete(page) : type === 'latest' ? await ain.latest(page) : await ain.ongoing(page);
    return { items: cards('ain', data(r)), hasNext: !!r[0].has_next };
  })));

app.get('/api/kura/genres', h(() => memo('genres', 3600, async () =>
  ({ items: data(await kura.properties('genre'))[0].items.map(({ name, slug }) => ({ name, slug })) }))));

app.get('/api/:s/schedule', h(({ params: { s }, query: { day } }) => memo(`sch${s}${day}`, 600, async () => {
  if (s === 'kura') return { items: cards('kura', data(await kura.schedule(day))[0]?.items) };
  return { items: cards('ain', data(await ain.schedule(day))[0]?.movie) };
})));

app.get('/api/:s/anime', h(({ params: { s }, query: { id = '' } }) => memo(`an${s}${id}`, 600, async () => {
  if (s === 'kura') {
    if (!/^\d+(\/[\w.-]+)?$/.test(id)) throw Object.assign(new Error('ID tidak valid'), { status: 400 });
    const d = data(await kura.anime(id))[0];
    return {
      src: s, id, title: d.title, alt: d.alternative_title, image: d.image, synopsis: d.synopsis, genres: d.genres,
      meta: { Tipe: d.type, Status: d.status, Skor: d.score, Studio: d.studio, Tayang: d.aired, Durasi: d.duration },
      episodes: d.episodes.map((e) => ({ label: `Episode ${e.number}`, id: e.url })),
    };
  }
  const d = data(await ain.detail(id))[0] || {};
  const episodes = [];
  for (let p = 1; p <= 20; p++) {
    const r = must(await ain.episodes(id, p));
    for (const e of r[1].data) {
      const l = pick(e, ['title', 'name', 'episode', 'index', 'number']) ?? episodes.length + 1;
      episodes.push({ label: /^\d+(\.\d+)?$/.test(String(l)) ? `Episode ${l}` : String(l), id: String(e.id) });
    }
    if (!r[0].has_next) break;
  }
  return {
    src: s, id, title: pick(d, ['title', 'name', 'judul']), alt: pick(d, ['title_alt', 'alternative_title', 'title_jp']),
    image: pick(d, ['image_poster', 'poster', 'image', 'cover', 'thumbnail']),
    synopsis: pick(d, ['synopsis', 'sinopsis', 'description', 'desc']), genres: names(pick(d, ['genre', 'genres'])),
    meta: { Tipe: d.type, Status: d.status, Skor: pick(d, ['score', 'rating']), Studio: d.studio, Tahun: pick(d, ['year', 'release_year']) },
    episodes,
  };
})));

app.get('/api/:s/watch', h(({ params: { s }, query: { id = '', server } }) => memo(`w${s}${id}${server}`, 60, async () => {
  if (s === 'kura') {
    if (!id.startsWith(KURA)) throw Object.assign(new Error('URL episode tidak valid'), { status: 400 });
    const d = data(await kura.episode(id, { server }))[0];
    const st = d.stream, players = [];
    if (st.hls) players.push({ label: 'HLS', kind: 'hls', url: st.hls });
    st.sources.forEach((x) => players.push({ label: x.quality || 'MP4', kind: 'mp4', url: x.url }));
    if (st.embed) players.push({ label: 'Embed', kind: 'embed', url: st.embed });
    const nav = (n) => (n && !n.disabled && /\/episode\//.test(n.url || '') ? n.url : null);
    return {
      title: d.title, players, servers: d.servers, server: d.server, prev: nav(d.navigation?.previous), next: nav(d.navigation?.next),
      downloads: d.downloads.map((g) => ({ label: g.quality + (g.size ? ` (${g.size})` : ''), links: g.links.map((l) => ({ name: l.mirror, url: l.url })) })),
    };
  }
  const x = data(await ain.stream(id))[0];
  const dl = await ain.download(id).then((r) => r[1].data[0]?.downloads || []).catch(() => []);
  return {
    title: pick(x.episode, ['title', 'name']) || `Episode ${id}`, official: x.embed, servers: [], next: pick(x.next_episode, ['id']) && String(x.next_episode.id),
    players: x.servers.filter((v) => v.embed).map((v) => ({ label: `${v.name || 'Server'} ${v.quality || ''}`.trim(), kind: 'embed', url: v.embed })),
    downloads: dl.length ? [{ label: 'Unduh MP4', links: dl.map((l) => ({ name: `${l.name || 'Server'} ${l.quality || ''}`.trim(), url: l.url })) }] : [],
  };
})));

// Debug: lihat output mentah scraper, mis. /api/debug/ain/detail/6484
app.get('/api/debug/:s/:fn/:arg?', h(async ({ params: { s, fn, arg } }) => {
  const mod = s === 'kura' ? kura : ain;
  if (typeof mod[fn] !== 'function') throw Object.assign(new Error('Fungsi tidak ada'), { status: 404 });
  return mod[fn](arg);
}));

app.get('/', (req, res) => res.type('html').send(page));
if (!process.env.VERCEL) app.listen(process.env.PORT || 3000, () => console.log('NimeKu jalan di http://localhost:' + (process.env.PORT || 3000)));
export default app;
