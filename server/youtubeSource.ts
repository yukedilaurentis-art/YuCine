import crypto from 'crypto';
import { cleanWorkTitle, parseCleanMediaTitle } from '../shared/titleParser.js';
import type { VideoItem, WebSource } from '../shared/types.js';
import { isRealSourceWork, isWorkTitle } from '../shared/workFilter.js';

// YouTube como fonte interna e nativa do YuCine: sem colar link. Ao
// abrir uma obra, o servidor procura filme/série completo pelo nome
// PT/EN/ano; a Home também recebe uma fileira de filmes completos. A
// reprodução é sempre pelo embed oficial (youtube-nocookie): o YuCine
// não hospeda, não baixa e não extrai stream nenhum do YouTube. A
// leitura usa só a página pública (ytInitialData), sem chave/login.

export type YouTubeSourceKind = 'video' | 'playlist' | 'channel' | 'search';

export interface YouTubeSourceRef {
  kind: YouTubeSourceKind;
  url: string;
  videoId?: string;
  playlistId?: string;
  channel?: string;
  query?: string;
}

const YOUTUBE_HOSTS = new Set([
  'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
  'youtu.be', 'www.youtu.be', 'youtube-nocookie.com', 'www.youtube-nocookie.com',
]);
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
// Desktop de propósito: com UA de iPhone o YouTube devolve a página
// móvel sem ytInitialData/videoRenderer e a fileira vinha vazia.
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function isYouTubeHost(hostname: string): boolean {
  return YOUTUBE_HOSTS.has(String(hostname || '').toLowerCase().replace(/\.$/, ''));
}

export function youtubeEmbedUrl(videoId: string): string {
  return `https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&playsinline=1&rel=0&enablejsapi=1&controls=0`;
}

export function youtubeWatchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

export function youtubeSearchUrl(query: string): string {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(query.trim())}`;
}

function withLocale(url: URL): string {
  url.searchParams.set('hl', 'pt-BR');
  url.searchParams.set('gl', 'BR');
  return url.toString();
}

/** Link colado é do YouTube? Vídeo, playlist, canal ou busca. */
export function parseYouTubeSourceUrl(raw: string): YouTubeSourceRef | null {
  let url: URL;
  try {
    const text = String(raw || '').trim();
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (!isYouTubeHost(url.hostname)) return null;
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean).map((part) => {
    try { return decodeURIComponent(part); } catch { return part; }
  });

  if (host.includes('youtu.be')) {
    const videoId = parts[0] || '';
    return VIDEO_ID_RE.test(videoId)
      ? { kind: 'video', videoId, url: youtubeWatchUrl(videoId) }
      : null;
  }
  if (parts[0] === 'watch') {
    const videoId = url.searchParams.get('v') || '';
    if (VIDEO_ID_RE.test(videoId)) return { kind: 'video', videoId, url: youtubeWatchUrl(videoId) };
    const playlistId = url.searchParams.get('list') || '';
    if (playlistId) return { kind: 'playlist', playlistId, url: `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}` };
    return null;
  }
  if (parts[0] === 'playlist') {
    const playlistId = url.searchParams.get('list') || '';
    return playlistId
      ? { kind: 'playlist', playlistId, url: `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}` }
      : null;
  }
  if (['embed', 'v', 'live'].includes(parts[0] || '')) {
    const videoId = parts[1] || '';
    return VIDEO_ID_RE.test(videoId)
      ? { kind: 'video', videoId, url: youtubeWatchUrl(videoId) }
      : null;
  }
  // Shorts/clip nunca é filme/série completo: não vira fonte.
  if (parts[0] === 'shorts' || parts[0] === 'clip') return null;
  if (parts[0] === 'results') {
    const query = (url.searchParams.get('search_query') || '').trim();
    return query ? { kind: 'search', query, url: youtubeSearchUrl(query) } : null;
  }
  if (parts[0] === 'channel' && parts[1]) {
    return { kind: 'channel', channel: parts[1], url: `https://www.youtube.com/channel/${encodeURIComponent(parts[1])}/videos` };
  }
  if (parts[0]?.startsWith('@') && parts[0].length > 1) {
    return { kind: 'channel', channel: parts[0], url: `https://www.youtube.com/${encodeURIComponent(parts[0])}/videos` };
  }
  if ((parts[0] === 'c' || parts[0] === 'user') && parts[1]) {
    return { kind: 'channel', channel: parts[1], url: `https://www.youtube.com/${parts[0]}/${encodeURIComponent(parts[1])}/videos` };
  }
  return null;
}

export function isYouTubeSourceUrl(raw: string): boolean {
  return Boolean(parseYouTubeSourceUrl(raw));
}

export function parseYouTubeDurationText(raw?: string): number {
  const text = String(raw || '').trim();
  if (!text) return 0;
  const colon = text.match(/^(?:(\d+):)?([0-5]?\d):([0-5]\d)$/);
  if (colon) return Number(colon[1] || 0) * 3600 + Number(colon[2]) * 60 + Number(colon[3]);
  const words = text.toLowerCase().match(/(\d+)\s*(?:h|hora|horas)\s*(?:(\d+)\s*(?:min|minuto|minutos))?/);
  if (words) return Number(words[1]) * 3600 + Number(words[2] || 0) * 60;
  const minutes = text.toLowerCase().match(/(\d+)\s*(?:min|minuto|minutos)/);
  if (minutes) return Number(minutes[1]) * 60;
  const seconds = Number(text);
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0;
}

function plain(text: string): string {
  return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

const NOT_COMPLETE_RE = /\b(trailer|teaser|preview|clip|clipe|trecho|cena|bastidores|making of|entrevista|review|analise|react|gameplay|vlog|shorts?|reels?|melhores momentos|compilacao|resumo|recap|explicacao|final explicado|teoria|curiosidades|como assistir|onde assistir|anuncio|live|ao vivo|podcast|aula|tutorial|unboxing|amostra|sample|sneak peek|first look|abertura|opening|ending|ost|trilha sonora)\b/;

/**
 * Só filme/série completo: episódio identificado com 10min+, completo
 * declarado com 20min+, ou vídeo longo de 30min+. Trailer/clipe/curto e
 * nome aleatório ficam fora mesmo se a duração for grande.
 */
export function isCompleteYouTubeWork(rawTitle: string, duration: number): boolean {
  const title = String(rawTitle || '').trim();
  if (!title || duration < 120) return false;
  if (NOT_COMPLETE_RE.test(plain(title))) return false;
  const parsed = parseCleanMediaTitle(title);
  const clean = parsed.displayTitle || cleanWorkTitle(title);
  if (!isWorkTitle(clean) && !isWorkTitle(parsed.seriesTitle || '')) return false;
  if (parsed.episodeNumber) return duration >= 600;
  if (/\b(filme completo|serie completa|episodio completo|full movie|complete movie|filme inteiro|full episode)\b/.test(plain(title))) {
    return duration >= 1200;
  }
  return duration >= 1800;
}

export interface YouTubeCandidate {
  videoId: string;
  title: string;
  channelName: string;
  duration: number;
  posterUrl: string;
  live?: boolean;
  upcoming?: boolean;
}

function textOf(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const v = value as Record<string, unknown>;
  if (typeof v.simpleText === 'string') return v.simpleText;
  if (Array.isArray(v.runs)) {
    return v.runs.map((run) => (
      run && typeof run === 'object' && typeof (run as Record<string, unknown>).text === 'string'
        ? String((run as Record<string, unknown>).text)
        : ''
    )).join('');
  }
  if (typeof v.content === 'string') return v.content;
  return '';
}

function durationOf(node: Record<string, unknown>): number {
  const direct = Number(node.lengthSeconds || 0);
  if (Number.isFinite(direct) && direct > 0) return Math.round(direct);
  const lengthText = textOf(node.lengthText) || textOf(node.durationText);
  if (lengthText) return parseYouTubeDurationText(lengthText);
  // lockupViewModel: duração no selo sobre a capa.
  const badges = JSON.stringify(node.thumbnailOverlays || node.contentImage || '').match(/"text"\s*:\s*"(\d+(?::\d{2}){1,2})"/);
  return badges ? parseYouTubeDurationText(badges[1]) : 0;
}

function channelOf(node: Record<string, unknown>): string {
  return textOf(node.ownerText)
    || textOf(node.shortBylineText)
    || textOf(node.longBylineText)
    || textOf(node.author)
    || (typeof node.author === 'string' ? node.author : '')
    || '';
}

function candidateFromNode(node: Record<string, unknown>): YouTubeCandidate | null {
  const videoId = String(node.videoId || node.contentId || '');
  if (!VIDEO_ID_RE.test(videoId)) return null;
  // lockupViewModel guarda título/canal dentro de metadata.
  const metadata = (node.metadata && typeof node.metadata === 'object')
    ? node.metadata as Record<string, unknown>
    : {};
  const lockupMeta = (metadata.lockupMetadataViewModel && typeof metadata.lockupMetadataViewModel === 'object')
    ? metadata.lockupMetadataViewModel as Record<string, unknown>
    : {};
  const title = textOf(node.title)
    || textOf(lockupMeta.title)
    || (typeof node.title === 'string' ? node.title : '');
  if (!title.trim()) return null;
  const badgesText = plain(JSON.stringify(node.badges || node.thumbnailOverlays || ''));
  const channelName = channelOf(node)
    || textOf((lockupMeta.metadata as Record<string, unknown> | undefined)?.content)
    || '';
  return {
    videoId,
    title: title.trim(),
    channelName: channelName.trim(),
    duration: durationOf(node),
    posterUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    live: node.isLive === true || node.isLiveContent === true || badgesText.includes('ao vivo') || badgesText.includes('"live"'),
    upcoming: node.isUpcoming === true || badgesText.includes('estreia') || badgesText.includes('upcoming'),
  };
}

function collectCandidates(value: unknown, out: Map<string, YouTubeCandidate>, depth = 0): void {
  if (!value || typeof value !== 'object' || depth > 24) return;
  if (Array.isArray(value)) {
    for (const entry of value) collectCandidates(entry, out, depth + 1);
    return;
  }
  const node = value as Record<string, unknown>;
  for (const key of ['videoRenderer', 'gridVideoRenderer', 'playlistVideoRenderer', 'compactVideoRenderer', 'lockupViewModel']) {
    const inner = node[key];
    if (inner && typeof inner === 'object') {
      const candidate = candidateFromNode(inner as Record<string, unknown>);
      if (candidate && !out.has(candidate.videoId)) out.set(candidate.videoId, candidate);
    }
  }
  for (const entry of Object.values(node)) collectCandidates(entry, out, depth + 1);
}

/** JSON embutido na página pública (ytInitialData/ytInitialPlayerResponse). */
export function extractYouTubeJson(html: string, name: string): unknown {
  const text = String(html || '');
  const marker = new RegExp(`(?:var\\s+)?${name}\\s*=\\s*`);
  const match = marker.exec(text);
  if (!match) return null;
  let start = match.index + match[0].length;
  while (start < text.length && /\s/.test(text[start])) start += 1;
  if (text[start] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try { return JSON.parse(text.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

function htmlTitle(html: string): string {
  const match = /<title>([^<]+)<\/title>/i.exec(String(html || ''));
  const raw = (match?.[1] || '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/\s*-\s*YouTube\s*$/i, '')
    .trim();
  return raw;
}

function cleanCandidateTitle(candidate: YouTubeCandidate): string {
  let title = candidate.title.trim();
  // "Filme (2023) | Canal" / "Filme - Canal": o canal no fim não é obra.
  const channel = candidate.channelName.trim();
  if (channel) {
    const suffix = new RegExp(`\\s*[|\\-–—:]\\s*${channel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
    title = title.replace(suffix, '').trim();
  }
  title = title.replace(/\s*\|\s*[^|]{2,60}$/, (whole) =>
    /\b(filme|serie|completo|dublado|legendado|youtube)\b/i.test(whole) ? '' : whole).trim();
  return title;
}

function itemFromCandidate(
  candidate: YouTubeCandidate,
  sourceId: string,
  sourceTitle: string,
  now = Date.now(),
): VideoItem | null {
  if (candidate.live || candidate.upcoming) return null;
  const rawTitle = cleanCandidateTitle(candidate);
  if (!isCompleteYouTubeWork(rawTitle, candidate.duration)) return null;
  const parsed = parseCleanMediaTitle(rawTitle);
  const title = isWorkTitle(parsed.displayTitle) ? parsed.displayTitle : cleanWorkTitle(rawTitle);
  if (!isWorkTitle(title) && !isWorkTitle(parsed.seriesTitle || '')) return null;
  // Na tela a fonte é simplesmente YouTube, sem nome de canal.
  const channelName = 'YouTube';
  const item: VideoItem = {
    videoKey: `youtube_${candidate.videoId}`,
    source: 'youtube',
    title: title || parsed.seriesTitle || 'Filme',
    rawTitle,
    posterSearchTitle: parsed.seriesTitle || title || undefined,
    description: 'Reprodução pelo YouTube · o YuCine não hospeda este vídeo',
    channelId: sourceId,
    channelName,
    posterUrl: candidate.posterUrl,
    streamUrl: youtubeEmbedUrl(candidate.videoId),
    duration: candidate.duration,
    sizeBytes: 0,
    year: parsed.year || '',
    date: Math.floor(now / 1000),
    audioType: parsed.audioType,
    seriesTitle: parsed.seriesTitle,
    seriesKey: parsed.seriesKey,
    seasonNumber: parsed.seasonNumber,
    episodeNumber: parsed.episodeNumber,
    episodeTitle: parsed.episodeTitle,
    provenVideo: true,
    youtubeVideoId: candidate.videoId,
    youtubeUrl: youtubeWatchUrl(candidate.videoId),
  };
  void sourceTitle;
  return isRealSourceWork(item) ? item : null;
}

export interface ParsedYouTubePage {
  title: string;
  candidates: YouTubeCandidate[];
  items: VideoItem[];
}

/** Página pública do YouTube -> só filmes/séries completos da fonte. */
export function parseYouTubePage(
  html: string,
  ref: YouTubeSourceRef,
  sourceId = 'youtube',
  now = Date.now(),
): ParsedYouTubePage {
  const candidates = new Map<string, YouTubeCandidate>();
  let pageTitle = htmlTitle(html);

  if (ref.kind === 'video') {
    const player = extractYouTubeJson(html, 'ytInitialPlayerResponse') as Record<string, unknown> | null;
    const details = (player?.videoDetails && typeof player.videoDetails === 'object')
      ? player.videoDetails as Record<string, unknown>
      : null;
    const playability = (player?.playabilityStatus && typeof player.playabilityStatus === 'object')
      ? player.playabilityStatus as Record<string, unknown>
      : null;
    if (details && ref.videoId && String(details.videoId || ref.videoId) === ref.videoId
      && playability?.status !== 'LOGIN_REQUIRED' && playability?.status !== 'ERROR') {
      const candidate: YouTubeCandidate = {
        videoId: ref.videoId,
        title: String(details.title || pageTitle || ''),
        channelName: String(details.author || ''),
        duration: Number(details.lengthSeconds || 0),
        posterUrl: `https://i.ytimg.com/vi/${ref.videoId}/hqdefault.jpg`,
        live: details.isLiveContent === true,
      };
      candidates.set(candidate.videoId, candidate);
      if (candidate.channelName) pageTitle = candidate.channelName;
    }
  } else {
    const data = extractYouTubeJson(html, 'ytInitialData');
    if (data) collectCandidates(data, candidates);
    if (ref.kind === 'search') pageTitle = ref.query || pageTitle;
    if (ref.kind === 'channel' && (!pageTitle || pageTitle === 'YouTube')) {
      pageTitle = [...candidates.values()].find((c) => c.channelName)?.channelName || ref.channel || 'YouTube';
    }
    if (ref.kind === 'playlist' && (!pageTitle || pageTitle === 'YouTube')) pageTitle = 'Playlist do YouTube';
  }

  const title = pageTitle && pageTitle !== 'YouTube' ? pageTitle : 'YouTube';
  const items = [...candidates.values()]
    .map((candidate) => itemFromCandidate(candidate, sourceId, title, now))
    .filter((item): item is VideoItem => Boolean(item));
  return { title, candidates: [...candidates.values()], items };
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const scanCache = new Map<string, { at: number; source: WebSource }>();
const scanInFlight = new Map<string, Promise<WebSource>>();
const embeddableCache = new Map<string, boolean>();

async function checkEmbeddable(videoId: string, fetchImpl: FetchLike): Promise<boolean> {
  const cached = embeddableCache.get(videoId);
  if (cached !== undefined) return cached;
  let ok = true;
  try {
    const res = await fetchImpl(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(youtubeWatchUrl(videoId))}`,
      { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(6000) },
    );
    // 401/403 = dono não permite embed; não entra para não cair em erro.
    if (res.status === 401 || res.status === 403 || res.status === 404) ok = false;
  } catch {
    ok = true; // rede falhou: o player oficial decide, com alternativa
  }
  embeddableCache.set(videoId, ok);
  return ok;
}

async function onlyEmbeddable(items: VideoItem[], fetchImpl: FetchLike): Promise<VideoItem[]> {
  const out: VideoItem[] = [];
  for (let i = 0; i < items.length; i += 4) {
    const batch = items.slice(i, i + 4);
    const checks = await Promise.all(batch.map((item) =>
      item.youtubeVideoId ? checkEmbeddable(item.youtubeVideoId, fetchImpl) : Promise.resolve(false)));
    batch.forEach((item, index) => { if (checks[index]) out.push(item); });
  }
  return out;
}

function sourceIdFor(ref: YouTubeSourceRef): string {
  return `youtube_${crypto.createHash('sha256').update(ref.url).digest('hex').slice(0, 16)}`;
}

export async function scanYouTubeSource(
  rawUrl: string,
  fetchImpl: FetchLike = fetch,
  now = Date.now(),
): Promise<WebSource> {
  const ref = parseYouTubeSourceUrl(rawUrl);
  if (!ref) throw new Error('youtube-url');
  const cached = scanCache.get(ref.url);
  if (cached && now - cached.at < 10 * 60_000) return cached.source;
  const inFlight = scanInFlight.get(ref.url);
  if (inFlight) return inFlight;

  const run = (async (): Promise<WebSource> => {
    const sourceId = sourceIdFor(ref);
    let title = ref.kind === 'search' ? (ref.query || 'YouTube') : 'YouTube';
    let items: VideoItem[] = [];
    try {
      const pageUrl = withLocale(new URL(ref.url));
      const res = await fetchImpl(pageUrl, {
        headers: {
          'User-Agent': UA,
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.6',
          Cookie: 'CONSENT=YES+cb; SOCS=CAI',
        },
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok) {
        const html = await res.text();
        const parsed = parseYouTubePage(html, ref, sourceId, now);
        title = parsed.title || title;
        items = await onlyEmbeddable(parsed.items, fetchImpl);
      }
    } catch {
      // Fonte entra salva e procura de novo na atualização automática.
    }
    const source: WebSource = {
      id: sourceId,
      title,
      url: ref.url,
      host: 'youtube.com',
      sourceKind: 'youtube',
      items,
      driveIndex: [],
      driveLinkCount: 0,
      linkCount: 0,
      driveIndexUpdatedAt: now,
      driveIndexComplete: true,
      addedAt: now,
      updatedAt: now,
    };
    if (items.length) scanCache.set(ref.url, { at: now, source });
    return source;
  })();
  scanInFlight.set(ref.url, run);
  try {
    return await run;
  } finally {
    scanInFlight.delete(ref.url);
  }
}

function strongTitleMatch(item: VideoItem, terms: string[]): boolean {
  const words = (text: string) => new Set(plain(text).split(/[^a-z0-9]+/).filter((w) => w.length > 1));
  const hay = words(`${item.title} ${item.rawTitle || ''} ${item.seriesTitle || ''}`);
  return terms.some((term) => {
    const wanted = [...words(term)].filter((w) => !['filme', 'serie', 'completo', 'dublado', 'legendado'].includes(w));
    if (!wanted.length) return false;
    const matched = wanted.filter((w) => hay.has(w)).length;
    return matched === wanted.length || (wanted.length >= 4 && matched >= wanted.length - 1);
  });
}

/**
 * Abrir uma obra procura dentro da fonte YouTube já colocada. Fonte de
 * busca pode buscar o título da obra; canal/playlist/vídeo só devolvem
 * o que já está neles, sem arrastar o YouTube inteiro para o card.
 */
export async function findInYouTubeSource(
  rawUrl: string,
  terms: string[],
  fetchImpl: FetchLike = fetch,
): Promise<VideoItem[]> {
  const ref = parseYouTubeSourceUrl(rawUrl);
  if (!ref || !terms.length) return [];
  const source = await scanYouTubeSource(ref.url, fetchImpl);
  const matched = source.items.filter((item) => strongTitleMatch(item, terms));
  if (matched.length || ref.kind !== 'search') return matched;
  const seen = new Set<string>();
  const found: VideoItem[] = [];
  for (const term of terms.slice(0, 2)) {
    const searched = await scanYouTubeSource(youtubeSearchUrl(`${term} filme completo`), fetchImpl)
      .catch(() => null);
    for (const item of searched?.items || []) {
      if (seen.has(item.videoKey) || !strongTitleMatch(item, terms)) continue;
      seen.add(item.videoKey);
      found.push({ ...item, channelId: source.id });
    }
    if (found.length) break;
  }
  return found;
}


export interface NativeYouTubeQuery {
  terms: string[];
  year?: string;
  kind?: 'movie' | 'series';
}

function nativeItem(item: VideoItem): VideoItem {
  return { ...item, channelId: 'youtube', channelName: 'YouTube' };
}

function yearMatches(item: VideoItem, year?: string): boolean {
  const wanted = String(year || '').match(/(?:19|20)\d{2}/)?.[0] || '';
  const found = String(item.year || '').match(/(?:19|20)\d{2}/)?.[0] || '';
  return !wanted || !found || wanted === found;
}

function kindMatches(item: VideoItem, kind?: 'movie' | 'series'): boolean {
  if (kind === 'movie') return !item.episodeNumber;
  if (kind === 'series') return Boolean(item.episodeNumber || item.seriesTitle);
  return true;
}

async function searchNativeStage(
  queries: string[],
  terms: string[],
  query: NativeYouTubeQuery,
  fetchImpl: FetchLike,
): Promise<VideoItem[]> {
  const sources = await Promise.all([...new Set(queries)].map((text) =>
    scanYouTubeSource(youtubeSearchUrl(text), fetchImpl).catch(() => null)));
  const seen = new Set<string>();
  const out: VideoItem[] = [];
  for (const source of sources) {
    for (const item of source?.items || []) {
      if (seen.has(item.videoKey)) continue;
      if (!strongTitleMatch(item, terms)) continue;
      if (!yearMatches(item, query.year) || !kindMatches(item, query.kind)) continue;
      seen.add(item.videoKey);
      out.push(nativeItem(item));
    }
  }
  return out;
}

/**
 * Fonte interna: abrir o detalhe já procura no YouTube, sem a pessoa
 * colar link nem adicionar fonte. Nome PT/EN vem em terms; ano e tipo
 * evitam remake, trailer e episódio entrando como filme.
 */
export async function findNativeYouTubeItems(
  query: NativeYouTubeQuery,
  fetchImpl: FetchLike = fetch,
): Promise<VideoItem[]> {
  const terms = [...new Set((query.terms || [])
    .map((term) => String(term || '').trim())
    .filter((term) => term.length >= 2))].slice(0, 4);
  if (!terms.length) return [];
  const year = String(query.year || '').match(/(?:19|20)\d{2}/)?.[0] || '';
  const stages = query.kind === 'series'
    ? [
        terms.map((term) => `${term} episódio completo dublado`),
        terms.map((term) => `${term} temporada 1 episódio 1`),
        terms.map((term) => `${term} full episode`),
      ]
    : [
        terms.map((term) => `${term} ${year} filme completo`.trim()),
        terms.map((term) => `${term} filme completo dublado`),
        terms.map((term) => `${term} full movie`),
      ];
  for (const stage of stages) {
    const found = await searchNativeStage(stage, terms, query, fetchImpl);
    if (found.length) return found.slice(0, 24);
  }
  return [];
}

let homeCache: { at: number; items: VideoItem[] } | null = null;
let homeInFlight: Promise<VideoItem[]> | null = null;

/** Fileira nativa da Home: só filmes completos reais, sem link colado. */
export async function fetchYouTubeHomeMovies(
  fetchImpl: FetchLike = fetch,
  now = Date.now(),
): Promise<VideoItem[]> {
  if (homeCache && now - homeCache.at < 30 * 60_000) return homeCache.items;
  if (homeInFlight) return homeInFlight;
  const run = (async (): Promise<VideoItem[]> => {
    const queries = [
      'filme completo dublado',
      'filme completo legendado',
      'filmes completos dublado',
      'full movie',
    ];
    let sources = await Promise.all(queries.map((text) =>
      scanYouTubeSource(youtubeSearchUrl(text), fetchImpl, now).catch(() => null)));
    // Falha parcial não pode deixar a fileira vazia: se veio pouco,
    // tenta outras buscas de filme completo antes de responder.
    const firstCount = sources.reduce((sum, source) => sum + (source?.items.length || 0), 0);
    if (firstCount < 12) {
      const extraQueries = [
        'filme completo',
        'cinema filme completo dublado',
        'longa metragem completo dublado',
        'filme dublado completo 2024',
      ];
      const extra = await Promise.all(extraQueries.map((text) =>
        scanYouTubeSource(youtubeSearchUrl(text), fetchImpl, now).catch(() => null)));
      sources = [...sources, ...extra];
    }
    const seenVideo = new Set<string>();
    const seenWork = new Set<string>();
    const out: VideoItem[] = [];
    // Intercala as buscas para a fileira não ficar só de uma consulta.
    const lists = sources.map((source) => source?.items || []);
    for (let index = 0; out.length < 30; index += 1) {
      let progressed = false;
      for (const list of lists) {
        const item = list[index];
        if (!item) continue;
        progressed = true;
        if (item.episodeNumber || item.seriesTitle) continue;
        if (!isCompleteYouTubeWork(item.rawTitle || item.title, item.duration)) continue;
        const workKey = `${plain(item.title)}:${item.year || ''}`;
        if (seenVideo.has(item.videoKey) || seenWork.has(workKey)) continue;
        seenVideo.add(item.videoKey);
        seenWork.add(workKey);
        out.push(nativeItem(item));
        if (out.length >= 30) break;
      }
      if (!progressed) break;
    }
    if (out.length) homeCache = { at: now, items: out };
    return out;
  })();
  homeInFlight = run;
  try {
    return await run;
  } finally {
    homeInFlight = null;
  }
}
