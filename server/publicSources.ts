import type { Request, Response } from 'express';
import { parseCleanMediaTitle } from '../shared/titleParser.js';
import type { ChannelItem, VideoItem } from '../shared/types.js';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const searchCache = new Map<string, CacheEntry<VideoItem[]>>();
const posterCache = new Map<string, { data: Buffer; contentType: string; expiresAt: number }>();
const CACHE_TTL_MS = 10 * 60 * 1000;
const PUBLIC_STREAM_WINDOW_BYTES = 1024 * 1024; // 1 MB chunked HTTP 206 window

const ALLOWED_MEDIA_HOSTS = new Set([
  'archive.org',
  'upload.wikimedia.org',
  'commons.wikimedia.org',
  'thumb.wikimedia.org',
  'images-assets.nasa.gov',
  'images-api.nasa.gov',
  'videos.pexels.com',
  'images.pexels.com',
  'cdn.pixabay.com',
  'pixabay.com',
]);

export function isAllowedPublicUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '169.254.169.254' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return null;
    }
    const allowed =
      ALLOWED_MEDIA_HOSTS.has(host) ||
      host.endsWith('.archive.org') ||
      host.endsWith('.us.archive.org') ||
      host.endsWith('.pexels.com');
    return allowed ? parsed : null;
  } catch {
    return null;
  }
}

export function getPublicSourceChannels(): ChannelItem[] {
  const sources: ChannelItem[] = [
    { id: 'archive', title: 'Internet Archive', source: 'archive', photoUrl: '' },
    { id: 'wikimedia', title: 'Wikimedia Commons', source: 'wikimedia', photoUrl: '' },
    { id: 'nasa', title: 'NASA Vídeo', source: 'nasa', photoUrl: '' },
  ];
  if (process.env.PEXELS_API_KEY?.trim()) {
    sources.push({ id: 'pexels', title: 'Pexels Vídeo', source: 'pexels', photoUrl: '' });
  }
  if (process.env.PIXABAY_API_KEY?.trim()) {
    sources.push({ id: 'pixabay', title: 'Pixabay Vídeo', source: 'pixabay', photoUrl: '' });
  }
  return sources;
}

function sanitizeKey(prefix: string, id: string): string {
  const clean = id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
  return `${prefix}_${clean}`;
}

function parseDurationString(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) return Math.round(val);
  if (typeof val !== 'string') return 0;
  const trimmed = val.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.round(Number.parseFloat(trimmed));
  const parts = trimmed.split(':').map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

async function fetchJsonWithTimeout(
  url: string,
  timeoutMs = 8000,
  extraHeaders: Record<string, string> = {}
): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'YuCine/1.0 (https://yucine.app)',
        Accept: 'application/json',
        ...extraHeaders,
      },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface ArchiveDoc {
  identifier?: string;
  title?: string;
  description?: string | string[];
  year?: string | number;
  downloads?: number;
}

interface ArchiveMetadataFile {
  name?: string;
  format?: string;
  size?: string | number;
  length?: string | number;
}

function scoreArchiveFile(f: ArchiveMetadataFile): number {
  const name = (f.name || '').toLowerCase();
  const fmt = (f.format || '').toLowerCase();
  if (!name.endsWith('.mp4') && !fmt.includes('h.264') && !fmt.includes('mpeg4')) return -1;
  if (name.includes('thumbs') || name.endsWith('.gif')) return -1;
  if (fmt.includes('h.264')) return 100;
  if (name.endsWith('.mp4') && fmt !== 'mpeg4' && fmt !== '512kb mpeg4') return 85;
  if (fmt.includes('512kb mpeg4')) return 60;
  if (name.endsWith('.mp4')) return 40;
  return 20;
}

async function resolveArchiveVideo(doc: ArchiveDoc): Promise<VideoItem | null> {
  const identifier = doc.identifier?.trim();
  if (!identifier || !/^[a-zA-Z0-9._-]+$/.test(identifier)) return null;

  const meta = (await fetchJsonWithTimeout(`https://archive.org/metadata/${encodeURIComponent(identifier)}`, 6500)) as {
    files?: ArchiveMetadataFile[];
    metadata?: { title?: string; description?: string | string[]; year?: string | number };
  } | null;

  const files = meta?.files;
  if (!Array.isArray(files)) return null;

  const ranked = files
    .map((f) => ({ file: f, score: scoreArchiveFile(f) }))
    .filter((x) => x.score > 0 && x.file.name)
    .sort((a, b) => b.score - a.score);

  const chosen = ranked[0]?.file;
  if (!chosen?.name) return null;

  const directUrl = `https://archive.org/download/${encodeURIComponent(identifier)}/${chosen.name
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;
  const posterRaw = `https://archive.org/services/img/${encodeURIComponent(identifier)}`;

  const rawTitle = String(
    (Array.isArray(meta?.metadata?.title) ? meta?.metadata?.title[0] : meta?.metadata?.title) || doc.title || identifier
  ).trim();
  const docYear = String(meta?.metadata?.year || doc.year || '').match(/\b(19|20)\d{2}\b/)?.[0] || '';
  const parsedTitle = parseCleanMediaTitle(docYear && !rawTitle.includes(docYear) ? `${rawTitle} (${docYear})` : rawTitle);

  const descRaw = meta?.metadata?.description || doc.description;
  const desc = (Array.isArray(descRaw) ? descRaw.join(' ') : typeof descRaw === 'string' ? descRaw : '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 480);
  const sizeBytes = Number(chosen.size || 0) || 0;
  const duration = parseDurationString(chosen.length);

  return {
    videoKey: sanitizeKey('ia', identifier),
    source: 'archive',
    title: parsedTitle.displayTitle,
    rawTitle,
    description: desc,
    channelId: 'archive',
    channelName: 'Internet Archive',
    posterUrl: `/api/public/poster?url=${encodeURIComponent(posterRaw)}`,
    streamUrl: `/api/public/stream?url=${encodeURIComponent(directUrl)}`,
    duration,
    sizeBytes,
    year: parsedTitle.year || docYear,
    mimeType: 'video/mp4',
    audioType: parsedTitle.audioType,
  };
}

export async function searchInternetArchive(query: string, limit = 12): Promise<VideoItem[]> {
  const safeQuery = query.trim().replace(/["'()]/g, ' ').slice(0, 80);
  const cacheKey = `ia:${safeQuery.toLowerCase()}:${limit}`;
  const hit = searchCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) return hit.value;

  const collectionFilter =
    '(collection:feature_films OR collection:Film_Noir OR collection:Comedy_Films OR collection:SciFi_Horror OR collection:classic_cartoons OR collection:silent_films OR collection:prelinger) AND NOT title:(sex OR porn OR xxx OR madness)';
  const qExpr = safeQuery
    ? `${collectionFilter} AND mediatype:movies AND (title:(${safeQuery}) OR description:(${safeQuery}))`
    : `${collectionFilter} AND mediatype:movies`;

  const params = new URLSearchParams({
    q: qExpr,
    'fl[]': 'identifier',
    sort: 'downloads desc',
    rows: String(Math.min(Math.max(limit * 2, 12), 30)),
    page: '1',
    output: 'json',
  });
  params.append('fl[]', 'title');
  params.append('fl[]', 'description');
  params.append('fl[]', 'year');
  params.append('fl[]', 'downloads');

  const data = (await fetchJsonWithTimeout(`https://archive.org/advancedsearch.php?${params.toString()}`, 8500)) as {
    response?: { docs?: ArchiveDoc[] };
  } | null;

  const docs = data?.response?.docs || [];
  if (!docs.length) return [];

  const resolved = await Promise.all(docs.slice(0, Math.min(limit + 4, 18)).map((d) => resolveArchiveVideo(d)));
  const items = resolved.filter((x): x is VideoItem => Boolean(x)).slice(0, limit);

  if (items.length > 0) {
    searchCache.set(cacheKey, { value: items, expiresAt: Date.now() + CACHE_TTL_MS });
  }
  return items;
}

interface CommonsPage {
  pageid?: number;
  title?: string;
  imageinfo?: Array<{
    url?: string;
    thumburl?: string;
    mime?: string;
    size?: number;
    duration?: number;
    extmetadata?: {
      ImageDescription?: { value?: string };
      DateTimeOriginal?: { value?: string };
    };
  }>;
}

export async function searchWikimediaCommons(query: string, limit = 10): Promise<VideoItem[]> {
  const safeQuery = query.trim().slice(0, 80) || 'cinema';
  const cacheKey = `wm:${safeQuery.toLowerCase()}:${limit}`;
  const hit = searchCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) return hit.value;

  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    generator: 'search',
    gsrnamespace: '6',
    gsrlimit: String(Math.min(limit * 2, 24)),
    gsrsearch: `${safeQuery} webm`,
    prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata|dimensions',
    iiurlwidth: '640',
  });

  let data = (await fetchJsonWithTimeout(`https://commons.wikimedia.org/w/api.php?${params.toString()}`, 8500)) as {
    query?: { pages?: Record<string, CommonsPage> };
  } | null;

  if (!data?.query?.pages) {
    const catParams = new URLSearchParams({
      action: 'query',
      format: 'json',
      generator: 'categorymembers',
      gcmtitle: 'Category:WebM_videos',
      gcmtype: 'file',
      gcmnamespace: '6',
      gcmlimit: String(Math.min(limit * 2, 24)),
      prop: 'imageinfo',
      iiprop: 'url|size|mime|extmetadata|dimensions',
      iiurlwidth: '640',
    });
    data = (await fetchJsonWithTimeout(`https://commons.wikimedia.org/w/api.php?${catParams.toString()}`, 8500)) as {
      query?: { pages?: Record<string, CommonsPage> };
    } | null;
  }

  const pages = Object.values(data?.query?.pages || {});
  const items: VideoItem[] = [];

  for (const page of pages) {
    const info = page.imageinfo?.[0];
    if (!info?.url || !info.mime) continue;
    if (!/(video\/mp4|video\/webm)/i.test(info.mime)) continue;
    if (!isAllowedPublicUrl(info.url)) continue;

    const rawTitle = (page.title || 'Vídeo')
      .replace(/^File:/i, '')
      .replace(/\.(mp4|webm|ogv|mov)$/i, '')
      .replace(/_/g, ' ')
      .trim();

    const yearMatch = (info.extmetadata?.DateTimeOriginal?.value || '').match(/\b(18|19|20)\d{2}\b/);
    const year = yearMatch ? yearMatch[0] : '';
    const parsedTitle = parseCleanMediaTitle(year && !rawTitle.includes(year) ? `${rawTitle} (${year})` : rawTitle);

    const desc = (info.extmetadata?.ImageDescription?.value || '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 400);

    const posterRaw = info.thumburl && isAllowedPublicUrl(info.thumburl) ? info.thumburl : '';

    items.push({
      videoKey: sanitizeKey('wm', String(page.pageid || rawTitle)),
      source: 'wikimedia',
      title: parsedTitle.displayTitle,
      rawTitle,
      description: desc,
      channelId: 'wikimedia',
      channelName: 'Wikimedia Commons',
      posterUrl: posterRaw ? `/api/public/poster?url=${encodeURIComponent(posterRaw)}` : '',
      streamUrl: `/api/public/stream?url=${encodeURIComponent(info.url)}`,
      duration: Math.round(info.duration || 0),
      sizeBytes: Number(info.size || 0) || 0,
      year: parsedTitle.year || year,
      mimeType: info.mime,
      audioType: parsedTitle.audioType,
    });

    if (items.length >= limit) break;
  }

  if (items.length > 0) {
    searchCache.set(cacheKey, { value: items, expiresAt: Date.now() + CACHE_TTL_MS });
  }
  return items;
}

interface NasaCollectionItem {
  href?: string;
  data?: Array<{
    nasa_id?: string;
    title?: string;
    description?: string;
    date_created?: string;
  }>;
  links?: Array<{
    href?: string;
    rel?: string;
    render?: string;
  }>;
}

export async function searchNasaVideos(query: string, limit = 8): Promise<VideoItem[]> {
  const safeQuery = query.trim().slice(0, 80) || 'earth orbit';
  const cacheKey = `nasa:${safeQuery.toLowerCase()}:${limit}`;
  const hit = searchCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) return hit.value;

  const params = new URLSearchParams({
    q: safeQuery,
    media_type: 'video',
    page_size: String(Math.min(limit * 2, 16)),
  });

  const data = (await fetchJsonWithTimeout(`https://images-api.nasa.gov/search?${params.toString()}`, 8000)) as {
    collection?: { items?: NasaCollectionItem[] };
  } | null;

  const entries = data?.collection?.items || [];
  if (!entries.length) return [];

  const resolved = await Promise.all(
    entries.slice(0, Math.min(limit + 3, 12)).map(async (item): Promise<VideoItem | null> => {
      const meta = item.data?.[0];
      if (!meta?.nasa_id || !item.href || !isAllowedPublicUrl(item.href)) return null;
      const assets = (await fetchJsonWithTimeout(item.href, 6000)) as string[] | null;
      if (!Array.isArray(assets)) return null;

      const mp4Choices = assets
        .map((u) => (typeof u === 'string' ? u.replace(/^http:\/\//i, 'https://') : ''))
        .filter((u) => u.endsWith('.mp4') && isAllowedPublicUrl(u));

      const preferred =
        mp4Choices.find((u) => u.includes('~medium.mp4')) ||
        mp4Choices.find((u) => u.includes('~mobile.mp4')) ||
        mp4Choices.find((u) => u.includes('~small.mp4')) ||
        mp4Choices[0];
      if (!preferred) return null;

      const posterRaw =
        item.links
          ?.find((l) => l.render === 'image' && l.href)
          ?.href?.replace(/^http:\/\//i, 'https://') || '';
      const safePoster = posterRaw && isAllowedPublicUrl(posterRaw) ? posterRaw : '';

      const rawTitle = (meta.title || meta.nasa_id).trim();
      const year = (meta.date_created || '').match(/\b(19|20)\d{2}\b/)?.[0] || '';
      const parsed = parseCleanMediaTitle(year && !rawTitle.includes(year) ? `${rawTitle} (${year})` : rawTitle);

      return {
        videoKey: sanitizeKey('nasa', meta.nasa_id),
        source: 'nasa',
        title: parsed.displayTitle,
        rawTitle,
        description: (meta.description || '').replace(/\s+/g, ' ').trim().slice(0, 420),
        channelId: 'nasa',
        channelName: 'NASA Vídeo',
        posterUrl: safePoster ? `/api/public/poster?url=${encodeURIComponent(safePoster)}` : '',
        streamUrl: `/api/public/stream?url=${encodeURIComponent(preferred)}`,
        duration: 0,
        sizeBytes: 0,
        year: parsed.year || year,
        mimeType: 'video/mp4',
      };
    })
  );

  const items = resolved.filter((x): x is VideoItem => Boolean(x)).slice(0, limit);
  if (items.length > 0) {
    searchCache.set(cacheKey, { value: items, expiresAt: Date.now() + CACHE_TTL_MS });
  }
  return items;
}

export async function searchPexelsVideos(query: string, limit = 8): Promise<VideoItem[]> {
  const apiKey = process.env.PEXELS_API_KEY?.trim();
  if (!apiKey) return [];

  const safeQuery = query.trim().slice(0, 80) || 'cinema';
  const cacheKey = `pexels:${safeQuery.toLowerCase()}:${limit}`;
  const hit = searchCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) return hit.value;

  const params = new URLSearchParams({
    query: safeQuery,
    per_page: String(Math.min(limit, 15)),
  });

  const data = (await fetchJsonWithTimeout(`https://api.pexels.com/videos/search?${params.toString()}`, 8000, {
    Authorization: apiKey,
  })) as {
    videos?: Array<{
      id: number;
      duration?: number;
      image?: string;
      url?: string;
      user?: { name?: string };
      video_files?: Array<{ link?: string; file_type?: string; width?: number }>;
    }>;
  } | null;

  const list = data?.videos || [];
  const items: VideoItem[] = [];
  for (const v of list) {
    const mp4 = (v.video_files || [])
      .filter((f) => (f.file_type || '').includes('mp4') && f.link && isAllowedPublicUrl(f.link))
      .sort((a, b) => Math.abs((a.width || 720) - 720) - Math.abs((b.width || 720) - 720))[0];
    if (!mp4?.link) continue;

    const rawTitle = (v.user?.name ? `${safeQuery} — ${v.user.name}` : `Vídeo ${v.id}`).slice(0, 120);
    const posterRaw = v.image && isAllowedPublicUrl(v.image) ? v.image : '';

    items.push({
      videoKey: sanitizeKey('px', String(v.id)),
      source: 'pexels',
      title: rawTitle,
      rawTitle,
      channelId: 'pexels',
      channelName: 'Pexels Vídeo',
      posterUrl: posterRaw ? `/api/public/poster?url=${encodeURIComponent(posterRaw)}` : '',
      streamUrl: `/api/public/stream?url=${encodeURIComponent(mp4.link)}`,
      duration: Math.round(v.duration || 0),
      sizeBytes: 0,
      year: '',
      mimeType: 'video/mp4',
    });
    if (items.length >= limit) break;
  }

  if (items.length > 0) {
    searchCache.set(cacheKey, { value: items, expiresAt: Date.now() + CACHE_TTL_MS });
  }
  return items;
}

export async function searchPixabayVideos(query: string, limit = 8): Promise<VideoItem[]> {
  const apiKey = process.env.PIXABAY_API_KEY?.trim();
  if (!apiKey) return [];

  const safeQuery = query.trim().slice(0, 80) || 'nature cinema';
  const cacheKey = `pixabay:${safeQuery.toLowerCase()}:${limit}`;
  const hit = searchCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) return hit.value;

  const params = new URLSearchParams({
    key: apiKey,
    q: safeQuery,
    per_page: String(Math.min(limit, 15)),
    safesearch: 'true',
  });

  const data = (await fetchJsonWithTimeout(`https://pixabay.com/api/videos/?${params.toString()}`, 8000)) as {
    hits?: Array<{
      id: number;
      tags?: string;
      duration?: number;
      videos?: {
        medium?: { url?: string; thumbnail?: string; size?: number };
        small?: { url?: string; thumbnail?: string; size?: number };
      };
    }>;
  } | null;

  const hits = data?.hits || [];
  const items: VideoItem[] = [];
  for (const h of hits) {
    const chosen = h.videos?.medium?.url ? h.videos.medium : h.videos?.small;
    if (!chosen?.url || !isAllowedPublicUrl(chosen.url)) continue;

    const rawTitle = (h.tags || `Vídeo ${h.id}`).split(',').slice(0, 3).join(' · ').trim() || `Vídeo ${h.id}`;
    const posterRaw = chosen.thumbnail && isAllowedPublicUrl(chosen.thumbnail) ? chosen.thumbnail : '';

    items.push({
      videoKey: sanitizeKey('pb', String(h.id)),
      source: 'pixabay',
      title: rawTitle,
      rawTitle,
      channelId: 'pixabay',
      channelName: 'Pixabay Vídeo',
      posterUrl: posterRaw ? `/api/public/poster?url=${encodeURIComponent(posterRaw)}` : '',
      streamUrl: `/api/public/stream?url=${encodeURIComponent(chosen.url)}`,
      duration: Math.round(h.duration || 0),
      sizeBytes: Number(chosen.size || 0) || 0,
      year: '',
      mimeType: 'video/mp4',
    });
    if (items.length >= limit) break;
  }

  if (items.length > 0) {
    searchCache.set(cacheKey, { value: items, expiresAt: Date.now() + CACHE_TTL_MS });
  }
  return items;
}

export async function proxyPublicPoster(req: Request, res: Response): Promise<void> {
  const rawUrl = String(req.query.url || '');
  const parsed = isAllowedPublicUrl(rawUrl);
  if (!parsed) {
    res.status(400).end();
    return;
  }

  const cacheKey = parsed.toString();
  const cached = posterCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(cached.data);
    return;
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const upstream = await fetch(parsed.toString(), {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: { 'User-Agent': 'YuCine/1.0 (https://yucine.app)' },
    });
    if (!upstream.ok) {
      res.status(404).end();
      return;
    }
    const contentType = upstream.headers.get('content-type') || 'image/jpeg';
    if (!contentType.startsWith('image/')) {
      res.status(415).end();
      return;
    }
    const arrayBuf = await upstream.arrayBuffer();
    const data = Buffer.from(arrayBuf);
    if (posterCache.size > 300) {
      const oldest = posterCache.keys().next().value;
      if (oldest) posterCache.delete(oldest);
    }
    posterCache.set(cacheKey, { data, contentType, expiresAt: Date.now() + 24 * 60 * 60 * 1000 });
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(data);
  } catch {
    res.status(404).end();
  } finally {
    clearTimeout(timer);
  }
}

export async function proxyPublicStream(req: Request, res: Response): Promise<void> {
  const rawUrl = String(req.query.url || '');
  const parsed = isAllowedPublicUrl(rawUrl);
  if (!parsed) {
    res.status(400).json({ error: 'Fonte inválida.' });
    return;
  }

  const forwardHeaders: Record<string, string> = {
    'User-Agent': 'YuCine/1.0 (https://yucine.app)',
  };

  if (req.headers.range) {
    const boundedMatch = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range.trim());
    if (boundedMatch) {
      const start = Number.parseInt(boundedMatch[1], 10);
      const requestedEnd = boundedMatch[2] ? Number.parseInt(boundedMatch[2], 10) : NaN;
      if (Number.isFinite(start)) {
        const cappedEnd = Number.isFinite(requestedEnd)
          ? Math.min(requestedEnd, start + PUBLIC_STREAM_WINDOW_BYTES - 1)
          : start + PUBLIC_STREAM_WINDOW_BYTES - 1;
        forwardHeaders.Range = `bytes=${start}-${cappedEnd}`;
      } else {
        forwardHeaders.Range = `bytes=0-${PUBLIC_STREAM_WINDOW_BYTES - 1}`;
      }
    } else {
      forwardHeaders.Range = req.headers.range;
    }
  } else {
    forwardHeaders.Range = `bytes=0-${PUBLIC_STREAM_WINDOW_BYTES - 1}`;
  }

  const ctrl = new AbortController();
  const fetchTimeout = setTimeout(() => ctrl.abort(), 15000);
  let closed = false;
  const markClosed = () => {
    if (!res.writableFinished) {
      closed = true;
      ctrl.abort();
    }
  };
  res.on('close', markClosed);

  try {
    const upstream = await fetch(parsed.toString(), {
      headers: forwardHeaders,
      redirect: 'follow',
      signal: ctrl.signal,
    });
    clearTimeout(fetchTimeout);

    if (!upstream.ok && upstream.status !== 206) {
      res.status(upstream.status === 404 ? 404 : 502).json({ error: 'Vídeo indisponível.' });
      return;
    }

    const rawCt = (upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const fallbackMime = parsed.pathname.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4';
    const contentType = rawCt.startsWith('video/') ? rawCt : fallbackMime;

    res.status(upstream.status);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('X-Accel-Buffering', 'no');

    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);

    if (!upstream.body) {
      res.end();
      return;
    }

    const reader = upstream.body.getReader();
    while (!closed) {
      const readTimer = setTimeout(() => ctrl.abort(), 15000);
      let step: ReadableStreamReadResult<Uint8Array>;
      try {
        step = await reader.read();
      } finally {
        clearTimeout(readTimer);
      }
      if (step.done) break;
      if (step.value && !res.write(Buffer.from(step.value))) {
        await new Promise<void>((resolve) => {
          const onDone = () => {
            res.removeListener('drain', onDone);
            res.removeListener('close', onDone);
            resolve();
          };
          res.once('drain', onDone);
          res.once('close', onDone);
        });
      }
    }
    if (!res.writableEnded) {
      res.end();
    }
  } catch {
    if (!closed && !res.headersSent) {
      res.status(502).json({ error: 'Não foi possível reproduzir este vídeo.' });
    } else if (!res.writableEnded) {
      res.end();
    }
  } finally {
    clearTimeout(fetchTimeout);
  }
}
