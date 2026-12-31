import crypto from 'crypto';
import type { VideoItem } from '../shared/types.js';
import {
  browseYouTubeWorks,
  isCompleteYouTubeWork,
  matchesWorkTitle,
  normalizeWorkQuery,
  officialWorkFields,
  type YouTubeBrowseResult,
} from './youtubeSource.js';

// Fontes oficiais gratuitas e legais, no mesmo molde do YouTube:
// reprodução só pelo embed oficial público, sem hospedar, baixar ou
// extrair stream. Sem Internet Archive/Wikimedia/NASA/Pexels/Pixabay e
// sem Vimeo (a busca dele exige token: não fingimos fonte navegável).
// Se não reproduz oficialmente (embed bloqueado/privado/NSFW), não entra.

export type OfficialSourceId = 'youtube' | 'dailymotion' | 'peertube';
export type OfficialBrowseResult = YouTubeBrowseResult;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_CURSOR_LENGTH = 8192;
const BANNED_HOSTS = [
  'archive.org', 'wikimedia.org', 'wikipedia.org', 'nasa.gov',
  'pexels.com', 'pixabay.com',
];
const BANNED_TITLE_RE = /\b(internet archive|archive\.org|wikimedia|nasa|pexels|pixabay)\b/;

function plain(text: string): string {
  return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function isBannedSource(rawTitle: string, urls: Array<string | undefined>): boolean {
  if (BANNED_TITLE_RE.test(plain(rawTitle))) return true;
  return urls.some((raw) => {
    if (!raw) return false;
    try {
      const host = new URL(raw).hostname.toLowerCase();
      return BANNED_HOSTS.some((banned) => host === banned || host.endsWith(`.${banned}`));
    } catch {
      return true;
    }
  });
}

function httpsUrl(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return '';
  try {
    const url = new URL(text);
    return url.protocol === 'https:' ? url.toString() : '';
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------------
// Cursor opaco limitado, igual ao do YouTube: índice da consulta
// variada + página/start da API + chaves já entregues (sem repetir).
// ---------------------------------------------------------------------

interface OfficialCursorState {
  f: number;
  p: number;
  seen: string[];
}

function cursorHash(source: OfficialSourceId, query: string): string {
  return crypto.createHash('sha256').update(`${source}:${plain(query)}`).digest('hex').slice(0, 16);
}

function encodeCursor(source: OfficialSourceId, query: string, state: OfficialCursorState): string {
  const seen = [...state.seen];
  for (;;) {
    const payload = JSON.stringify({
      v: 1, s: source, qh: cursorHash(source, query), f: state.f, p: state.p, seen,
    });
    const cursor = Buffer.from(payload, 'utf8').toString('base64url');
    if (cursor.length <= MAX_CURSOR_LENGTH || !seen.length) return cursor;
    seen.splice(0, Math.ceil(seen.length / 4));
  }
}

function decodeCursor(source: OfficialSourceId, query: string, raw?: string): OfficialCursorState {
  const fresh: OfficialCursorState = { f: 0, p: source === 'dailymotion' ? 1 : 0, seen: [] };
  const text = String(raw || '').trim();
  if (!text || text.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(text)) return fresh;
  try {
    const data = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (data.v !== 1 || data.s !== source || data.qh !== cursorHash(source, query)) return fresh;
    const f = Number(data.f);
    const p = Number(data.p);
    if (!Number.isInteger(f) || f < 0 || f > 100_000) return fresh;
    if (!Number.isInteger(p) || p < 0 || p > 100_000) return fresh;
    const seen = Array.isArray(data.seen)
      ? data.seen.filter((entry): entry is string =>
          typeof entry === 'string' && entry.length > 0 && entry.length <= 64).slice(-160)
      : [];
    return { f, p, seen };
  } catch {
    return fresh;
  }
}

// Coletor de página: intercala consultas, dedupe dentro da página e
// contra o cursor, só completo real e (com query) match forte.
function makeCollector(query: string, seen: string[], pageSize: number) {
  const seenKeys = new Set(seen);
  const pageKeys = new Set<string>();
  const out: VideoItem[] = [];
  const deliveredKeys: string[] = [];
  const workKeyOf = (item: VideoItem) => `w:${crypto.createHash('sha256')
    .update(`${plain(item.seriesTitle || item.title)}:${item.year || ''}:${item.seasonNumber || ''}:${item.episodeNumber || ''}`)
    .digest('hex').slice(0, 16)}`;
  const collect = (lists: VideoItem[][]) => {
    for (let index = 0; out.length < pageSize; index += 1) {
      let progressed = false;
      for (const list of lists) {
        const item = list[index];
        if (!item) continue;
        progressed = true;
        if (!isCompleteYouTubeWork(item.rawTitle || item.title, item.duration)) continue;
        if (query && !matchesWorkTitle(item, [query])) continue;
        const workKey = workKeyOf(item);
        if (seenKeys.has(item.videoKey) || seenKeys.has(workKey)
          || pageKeys.has(item.videoKey) || pageKeys.has(workKey)) continue;
        pageKeys.add(item.videoKey);
        pageKeys.add(workKey);
        deliveredKeys.push(item.videoKey, workKey);
        out.push(item);
        if (out.length >= pageSize) break;
      }
      if (!progressed) break;
    }
  };
  return { out, deliveredKeys, collect };
}

// Cache curto de página da API: abrir de novo não repete a rede toda.
const pageCache = new Map<string, { at: number; value: unknown }>();

async function fetchJsonPage<T>(cacheKey: string, url: string, fetchImpl: FetchLike): Promise<T | null> {
  const cached = pageCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.value as T;
  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null) as T | null;
    if (data) {
      pageCache.set(cacheKey, { at: Date.now(), value: data });
      if (pageCache.size > 200) {
        const oldest = pageCache.keys().next().value;
        if (oldest) pageCache.delete(oldest);
      }
    }
    return data;
  } catch {
    return null;
  }
}

function queryVariantAt(query: string, index: number): string {
  const templates = [
    `${query} filme completo`,
    `${query} episódio completo dublado`,
    `${query} filme completo dublado`,
    `${query} filme completo legendado`,
    `${query} temporada 1 episódio 1`,
    `${query} full movie`,
    `${query} série completa episódio`,
    `${query} full episode`,
    `${query} filme inteiro dublado`,
    `${query} temporada 1 episódio 2`,
  ];
  if (index < templates.length) return templates[index];
  const rest = index - templates.length;
  if (rest % 4 === 3) return `${query} filme completo ${2024 - (Math.floor(rest / 4) % 20)}`;
  return `${query} temporada ${1 + Math.floor(rest / 12)} episódio ${3 + (rest % 12)} dublado`;
}

function seedAt(seeds: string[], index: number): string {
  const base = seeds[index % seeds.length];
  const cycle = Math.floor(index / seeds.length);
  if (!cycle) return base;
  const modifiers = ['2024', '2023', 'legendado', 'dublado', '2022', 'clássico', '2021', 'nacional'];
  for (let offset = 0; offset < modifiers.length; offset++) {
    const modifier = modifiers[(cycle - 1 + offset) % modifiers.length];
    if (!plain(base).includes(plain(modifier))) return `${base} ${modifier}`;
  }
  return `${base} ${2024 - (cycle % 15)}`;
}

// ---------------------------------------------------------------------
// Dailymotion: API pública sem token. Só allow_embed, público, sem
// senha, fora de live, completo pela mesma regra do YouTube.
// ---------------------------------------------------------------------

const DAILYMOTION_SEEDS = [
  'filme completo dublado',
  'série episódio completo dublado',
  'filme completo legendado',
  'filme de ação completo dublado',
  'filme de drama completo dublado',
  'filme de comédia completo dublado',
  'filme de terror completo dublado',
  'filme completo dublado 2024',
  'filme de romance completo dublado',
  'filme de suspense completo dublado',
  'episódio completo de série',
  'filme brasileiro completo',
  'filme de animação completo dublado',
  'full movie',
  'filme clássico completo',
  'filme completo dublado 2023',
  'filme de aventura completo dublado',
  'filme nacional completo',
  'longa metragem completo',
  'filme de mistério completo legendado',
  'filme de ficção científica completo dublado',
  'filme completo legendado 2022',
  'novela capítulo completo',
  'filme de crime completo dublado',
];

interface DailymotionVideo {
  id?: unknown;
  title?: unknown;
  duration?: unknown;
  thumbnail_720_url?: unknown;
  url?: unknown;
  allow_embed?: unknown;
  language?: unknown;
  private?: unknown;
  password_protected?: unknown;
  mode?: unknown;
}

function dailymotionItem(video: DailymotionVideo, now = Date.now()): VideoItem | null {
  const id = typeof video.id === 'string' ? video.id.trim() : '';
  if (!/^[A-Za-z0-9]{4,32}$/.test(id)) return null;
  if (video.allow_embed !== true) return null;
  if (video.private === true || video.password_protected === true) return null;
  const mode = typeof video.mode === 'string' ? video.mode.toLowerCase() : '';
  if (mode && mode !== 'vod') return null;
  const rawTitle = typeof video.title === 'string' ? video.title.trim() : '';
  const duration = Math.round(Number(video.duration || 0));
  if (!isCompleteYouTubeWork(rawTitle, duration)) return null;
  const posterUrl = httpsUrl(video.thumbnail_720_url);
  const watchUrl = httpsUrl(video.url);
  if (isBannedSource(rawTitle, [watchUrl, posterUrl])) return null;
  const fields = officialWorkFields(rawTitle);
  if (!fields) return null;
  const embedUrl = `https://www.dailymotion.com/embed/video/${id}?autoplay=1&mute=0`;
  return {
    videoKey: `dailymotion_${id}`,
    source: 'website',
    title: fields.title,
    rawTitle,
    posterSearchTitle: fields.posterSearchTitle,
    description: 'Reprodução pelo Dailymotion · o YuCine não hospeda este vídeo',
    channelId: 'dailymotion',
    channelName: 'Dailymotion',
    posterUrl,
    streamUrl: embedUrl,
    officialEmbedUrl: embedUrl,
    officialSourceName: 'Dailymotion',
    duration,
    sizeBytes: 0,
    year: fields.year,
    date: Math.floor(now / 1000),
    audioType: fields.audioType,
    seriesTitle: fields.seriesTitle,
    seriesKey: fields.seriesKey,
    seasonNumber: fields.seasonNumber,
    episodeNumber: fields.episodeNumber,
    episodeTitle: fields.episodeTitle,
    provenVideo: true,
    documentLink: false,
  };
}

interface DailymotionPage {
  items: VideoItem[];
  hasMore: boolean;
}

async function fetchDailymotionPage(
  text: string,
  page: number,
  fetchImpl: FetchLike,
): Promise<DailymotionPage> {
  const params = new URLSearchParams({
    search: text,
    page: String(Math.max(1, page)),
    limit: '50',
    fields: 'id,title,duration,thumbnail_720_url,url,allow_embed,language,private,password_protected,mode',
    sort: 'relevance',
  });
  const data = await fetchJsonPage<{ list?: DailymotionVideo[]; has_more?: boolean }>(
    `dailymotion:${plain(text)}:${page}`,
    `https://api.dailymotion.com/videos?${params.toString()}`,
    fetchImpl,
  );
  const list = Array.isArray(data?.list) ? data.list : [];
  return {
    items: list.map((video) => dailymotionItem(video))
      .filter((item): item is VideoItem => Boolean(item)),
    hasMore: data?.has_more === true,
  };
}

export async function browseDailymotionWorks(
  query = '',
  cursor = '',
  fetchImpl: FetchLike = fetch,
): Promise<OfficialBrowseResult> {
  const q = normalizeWorkQuery(query);
  const state = decodeCursor('dailymotion', q, cursor);
  const pageSize = q ? 24 : 36;
  const collector = makeCollector(q, state.seen, pageSize);
  // Par de consultas por página da API: variedade + paginação real
  // (page/has_more); acabou o par, gira para as próximas consultas.
  for (let attempt = 0; attempt < 3 && collector.out.length < pageSize; attempt++) {
    const texts = [0, 1].map((offset) => (q
      ? queryVariantAt(q, state.f + offset)
      : seedAt(DAILYMOTION_SEEDS, state.f + offset)));
    const pages = await Promise.all(texts.map((text) =>
      fetchDailymotionPage(text, state.p, fetchImpl)));
    collector.collect(pages.map((page) => page.items));
    if (pages.some((page) => page.hasMore) && state.p < 10) {
      state.p += 1;
    } else {
      state.f += 2;
      state.p = 1;
    }
    if (collector.out.length >= Math.ceil(pageSize * 0.6)) break;
  }
  const seen = [...state.seen, ...collector.deliveredKeys].slice(-160);
  return {
    items: collector.out,
    nextCursor: encodeCursor('dailymotion', q, { f: state.f, p: state.p, seen }),
  };
}

// ---------------------------------------------------------------------
// PeerTube via SepiaSearch: índice público das instâncias. Só público
// (privacy id 1), NSFW fora, embedUrl https válido, completo igual.
// ---------------------------------------------------------------------

const PEERTUBE_SEEDS = [
  'filme completo',
  'full movie',
  'série episódio completo',
  'filme dublado completo',
  'longa metragem completo',
  'filme completo legendado',
  'classic film full movie',
  'episódio completo série',
  'filme brasileiro completo',
  'filme de ação completo',
  'filme de drama completo',
  'full episode series',
  'filme clássico completo',
  'filme de comédia completo',
  'filme de terror completo',
  'cinema filme completo',
  'filme nacional completo',
  'filme de romance completo',
  'filme completo 2024',
  'filme de suspense completo',
];

interface PeerTubeVideo {
  name?: unknown;
  duration?: unknown;
  embedUrl?: unknown;
  thumbnailUrl?: unknown;
  previewUrl?: unknown;
  url?: unknown;
  privacy?: unknown;
  nsfw?: unknown;
  licence?: unknown;
  language?: unknown;
}

function peerTubeIsPublic(privacy: unknown): boolean {
  if (privacy === 1 || privacy === 'public') return true;
  if (privacy && typeof privacy === 'object') {
    const value = privacy as Record<string, unknown>;
    return value.id === 1 || value.label === 'Public';
  }
  return false;
}

function peerTubeItem(video: PeerTubeVideo, now = Date.now()): VideoItem | null {
  if (!peerTubeIsPublic(video.privacy)) return null;
  if (video.nsfw !== false) return null;
  const rawTitle = typeof video.name === 'string' ? video.name.trim() : '';
  const duration = Math.round(Number(video.duration || 0));
  if (!isCompleteYouTubeWork(rawTitle, duration)) return null;
  const embedRaw = httpsUrl(video.embedUrl);
  if (!embedRaw) return null;
  let embedUrl = '';
  try {
    const parsed = new URL(embedRaw);
    if (!parsed.pathname.includes('embed')) return null;
    parsed.searchParams.set('autoplay', '1');
    embedUrl = parsed.toString();
  } catch {
    return null;
  }
  const watchUrl = httpsUrl(video.url);
  const posterUrl = httpsUrl(video.thumbnailUrl) || httpsUrl(video.previewUrl);
  if (isBannedSource(rawTitle, [embedUrl, watchUrl, posterUrl])) return null;
  const fields = officialWorkFields(rawTitle);
  if (!fields) return null;
  const id = crypto.createHash('sha256').update(embedRaw).digest('hex').slice(0, 16);
  return {
    videoKey: `peertube_${id}`,
    source: 'website',
    title: fields.title,
    rawTitle,
    posterSearchTitle: fields.posterSearchTitle,
    description: 'Reprodução pelo PeerTube · o YuCine não hospeda este vídeo',
    channelId: 'peertube',
    channelName: 'PeerTube',
    posterUrl,
    streamUrl: embedUrl,
    officialEmbedUrl: embedUrl,
    officialSourceName: 'PeerTube',
    duration,
    sizeBytes: 0,
    year: fields.year,
    date: Math.floor(now / 1000),
    audioType: fields.audioType,
    seriesTitle: fields.seriesTitle,
    seriesKey: fields.seriesKey,
    seasonNumber: fields.seasonNumber,
    episodeNumber: fields.episodeNumber,
    episodeTitle: fields.episodeTitle,
    provenVideo: true,
    documentLink: false,
  };
}

interface PeerTubePage {
  items: VideoItem[];
  total: number;
}

async function fetchPeerTubePage(
  text: string,
  start: number,
  fetchImpl: FetchLike,
): Promise<PeerTubePage> {
  const params = new URLSearchParams({
    search: text,
    start: String(Math.max(0, start)),
    count: '50',
    sort: '-match',
    nsfw: 'false',
    // Nada válido (episódio/filme completo) tem menos de 10min.
    durationMin: '600',
  });
  const data = await fetchJsonPage<{ total?: number; data?: PeerTubeVideo[] }>(
    `peertube:${plain(text)}:${start}`,
    `https://sepiasearch.org/api/v1/search/videos?${params.toString()}`,
    fetchImpl,
  );
  const list = Array.isArray(data?.data) ? data.data : [];
  return {
    items: list.map((video) => peerTubeItem(video))
      .filter((item): item is VideoItem => Boolean(item)),
    total: Number(data?.total || 0),
  };
}

export async function browsePeerTubeWorks(
  query = '',
  cursor = '',
  fetchImpl: FetchLike = fetch,
): Promise<OfficialBrowseResult> {
  const q = normalizeWorkQuery(query);
  const state = decodeCursor('peertube', q, cursor);
  const pageSize = q ? 24 : 36;
  const collector = makeCollector(q, state.seen, pageSize);
  // Par de consultas por start do SepiaSearch; acabou, gira a consulta.
  for (let attempt = 0; attempt < 3 && collector.out.length < pageSize; attempt++) {
    const texts = [0, 1].map((offset) => (q
      ? queryVariantAt(q, state.f + offset)
      : seedAt(PEERTUBE_SEEDS, state.f + offset)));
    const pages = await Promise.all(texts.map((text) =>
      fetchPeerTubePage(text, state.p, fetchImpl)));
    collector.collect(pages.map((page) => page.items));
    if (pages.some((page) => page.total > state.p + 50) && state.p < 500) {
      state.p += 50;
    } else {
      state.f += 2;
      state.p = 0;
    }
    if (collector.out.length >= Math.ceil(pageSize * 0.6)) break;
  }
  const seen = [...state.seen, ...collector.deliveredKeys].slice(-160);
  return {
    items: collector.out,
    nextCursor: encodeCursor('peertube', q, { f: state.f, p: state.p, seen }),
  };
}

/** Browse de uma fonte oficial; YouTube é o centro e delega direto. */
export async function browseOfficialSource(
  source: OfficialSourceId,
  query = '',
  cursor = '',
  fetchImpl: FetchLike = fetch,
): Promise<OfficialBrowseResult> {
  if (source === 'dailymotion') return browseDailymotionWorks(query, cursor, fetchImpl);
  if (source === 'peertube') return browsePeerTubeWorks(query, cursor, fetchImpl);
  return browseYouTubeWorks(query, cursor, fetchImpl);
}
