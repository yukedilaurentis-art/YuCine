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

const NOT_COMPLETE_RE = /\b(trailer|teaser|preview|clip|clipe|trecho|cena|bastidores|making of|entrevista|review|analise|react|gameplay|vlog|shorts?|reels?|melhores momentos|compilacao|resumo|recap|explicacao|final explicado|teoria|curiosidades|como assistir|onde assistir|anuncio|live|ao vivo|podcast|aula|tutorial|unboxing|amostra|sample|sneak peek|first look|abertura|opening|ending|ost|trilha sonora|resenha|critica|spoiler|talk show|jornal|noticia|noticias|fofoca|polemica|depoimento|biografia|documentario sobre|homenagem|premio|tapete vermelho)\b/;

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
// Embed permitido muda pouco: cache com validade e teto, para a Home e
// o browse não repetirem dezenas de oEmbed a cada abertura.
const embeddableCache = new Map<string, { ok: boolean; at: number }>();
const embeddableInFlight = new Map<string, Promise<boolean>>();

async function checkEmbeddable(videoId: string, fetchImpl: FetchLike): Promise<boolean> {
  const cached = embeddableCache.get(videoId);
  if (cached && Date.now() - cached.at < (cached.ok ? 30 : 10) * 60_000) return cached.ok;
  const inFlight = embeddableInFlight.get(videoId);
  if (inFlight) return inFlight;
  const run = (async (): Promise<boolean> => {
    let ok = true;
    try {
      const res = await fetchImpl(
        `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(youtubeWatchUrl(videoId))}`,
        // Timeout curto de propósito: um oEmbed lento nunca segura a
        // página inteira; sem resposta, o player oficial decide.
        { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(2500) },
      );
      // 401/403 = dono não permite embed; não entra para não cair em erro.
      if (res.status === 401 || res.status === 403 || res.status === 404) ok = false;
    } catch {
      ok = true; // rede falhou: o player oficial decide, com alternativa
    }
    embeddableCache.set(videoId, { ok, at: Date.now() });
    if (embeddableCache.size > 3000) {
      const oldest = embeddableCache.keys().next().value;
      if (oldest) embeddableCache.delete(oldest);
    }
    return ok;
  })();
  embeddableInFlight.set(videoId, run);
  try {
    return await run;
  } finally {
    embeddableInFlight.delete(videoId);
  }
}

async function onlyEmbeddable(items: VideoItem[], fetchImpl: FetchLike): Promise<VideoItem[]> {
  // Paralelo largo (16): a checagem inteira custa no máximo ~o timeout
  // curto de um oEmbed, não a soma de todos.
  const checks = new Array<boolean>(items.length).fill(false);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      const item = items[index];
      checks[index] = item.youtubeVideoId
        ? await checkEmbeddable(item.youtubeVideoId, fetchImpl)
        : false;
    }
  };
  await Promise.all(Array.from({ length: Math.min(16, items.length) }, worker));
  return items.filter((_, index) => checks[index]);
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
        signal: AbortSignal.timeout(9000),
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

const TITLE_STOPWORDS = new Set([
  'filme', 'serie', 'completo', 'completa', 'dublado', 'legendado', 'episodio',
  'temporada', 'capitulo', 'full', 'movie', 'episode', 'de', 'da', 'do', 'das',
  'dos', 'the', 'assistir', 'online', 'gratis',
]);

/** Match forte de título: obra certa entra, celebridade/aleatório não. */
export function matchesWorkTitle(item: VideoItem, terms: string[]): boolean {
  const words = (text: string) => new Set(plain(text).split(/[^a-z0-9]+/).filter((w) => w.length > 1));
  const hay = words(`${item.title} ${item.rawTitle || ''} ${item.seriesTitle || ''} ${item.year || ''}`);
  return terms.some((term) => {
    const wanted = [...words(term)].filter((w) => !TITLE_STOPWORDS.has(w));
    if (!wanted.length) return false;
    const matched = wanted.filter((w) => hay.has(w)).length;
    return matched === wanted.length || (wanted.length >= 4 && matched >= wanted.length - 1);
  });
}

function strongTitleMatch(item: VideoItem, terms: string[]): boolean {
  return matchesWorkTitle(item, terms);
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
  // Fileira cheia vale 30min; resultado parcial/falha vale só 5min,
  // para a próxima abertura tentar completar de novo.
  const homeTtl = homeCache && homeCache.items.length >= 60 ? 30 * 60_000 : 5 * 60_000;
  if (homeCache && now - homeCache.at < homeTtl) return homeCache.items;
  if (homeInFlight) return homeInFlight;
  const run = (async (): Promise<VideoItem[]> => {
    // Home é só filme: gêneros, anos, dublado/legendado, nacional e
    // clássico intercalados, para passar de 60 obras variadas.
    const queries = [
      'filme completo dublado',
      'filme completo legendado',
      'filme de ação completo dublado',
      'filme de drama completo dublado',
      'filme de comédia completo dublado',
      'filme de terror completo dublado',
      'filme de romance completo dublado',
      'filme completo dublado 2024',
      'filme de suspense completo dublado',
      'filme de ficção científica completo dublado',
      'filme de animação completo dublado',
      'filme de aventura completo dublado',
      'filme brasileiro completo',
      'filme completo dublado 2023',
      'filme de crime completo dublado',
      'filme de mistério completo legendado',
      'full movie',
      'filme clássico completo dublado',
      'filme completo legendado 2022',
      'filme de guerra completo dublado',
      'filme de faroeste completo dublado',
      'filme nacional completo',
      'longa metragem completo dublado',
      'filme completo dublado 2020',
      'filme de família completo dublado',
      'cinema filme completo dublado',
      'filme completo legendado 2019',
      'filmes completos dublado',
    ];
    // Ondas paralelas de 8: para assim que já dá para montar 60+
    // filmes únicos, sem esperar consulta à toa.
    const sources: Array<WebSource | null> = [];
    const uniqueFilms = () => {
      const seen = new Set<string>();
      for (const source of sources) {
        for (const item of source?.items || []) {
          if (item.episodeNumber || item.seriesTitle) continue;
          seen.add(`${plain(item.title)}:${item.year || ''}`);
        }
      }
      return seen.size;
    };
    for (let start = 0; start < queries.length; start += 8) {
      const wave = await Promise.all(queries.slice(start, start + 8).map((text) =>
        scanYouTubeSource(youtubeSearchUrl(text), fetchImpl, now).catch(() => null)));
      sources.push(...wave);
      if (uniqueFilms() >= 72) break;
    }
    const seenVideo = new Set<string>();
    const seenWork = new Set<string>();
    const out: VideoItem[] = [];
    // Intercala as buscas para a fileira não ficar só de uma consulta.
    const lists = sources.map((source) => source?.items || []);
    for (let index = 0; out.length < 84; index += 1) {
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
        if (out.length >= 84) break;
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

// ---------------------------------------------------------------------
// Browse infinito da fonte YouTube (sem login, sem link colado).
// Sem query: filmes/séries completos variados. Com query: busca interna
// pelo título (filme e episódio/série), match forte. Paginação real
// pelo continuation token público do YouTube (youtubei/v1/search com a
// chave/contexto da própria página pública, só em memória, nunca no
// cursor nem em log); quando o token falta/falha, consultas variadas
// por cursor continuam a lista sem repetir o que já foi entregue.
// ---------------------------------------------------------------------

export interface OfficialWorkFields {
  title: string;
  year: string;
  audioType?: VideoItem['audioType'];
  seriesTitle?: string;
  seriesKey?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  episodeTitle?: string;
  posterSearchTitle?: string;
}

/** Nome limpo/ano/episódio de um título bruto de fonte oficial. */
export function officialWorkFields(rawTitle: string): OfficialWorkFields | null {
  const parsed = parseCleanMediaTitle(String(rawTitle || '').trim());
  const title = isWorkTitle(parsed.displayTitle) ? parsed.displayTitle : cleanWorkTitle(rawTitle);
  if (!isWorkTitle(title) && !isWorkTitle(parsed.seriesTitle || '')) return null;
  return {
    title: title || parsed.seriesTitle || 'Filme',
    year: parsed.year || '',
    audioType: parsed.audioType,
    seriesTitle: parsed.seriesTitle,
    seriesKey: parsed.seriesKey,
    seasonNumber: parsed.seasonNumber,
    episodeNumber: parsed.episodeNumber,
    episodeTitle: parsed.episodeTitle,
    posterSearchTitle: parsed.seriesTitle || title || undefined,
  };
}

/** Query limitada e limpa; só palavra genérica ("filme completo") vira browse. */
export function normalizeWorkQuery(raw?: string): string {
  const query = String(raw || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
    .trim();
  if (query.length < 2) return '';
  const meaningful = plain(query).split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !TITLE_STOPWORDS.has(word));
  return meaningful.length ? query : '';
}

/** Token de continuação embutido no ytInitialData/resposta youtubei. */
export function extractYouTubeContinuationToken(value: unknown, depth = 0): string {
  if (!value || typeof value !== 'object' || depth > 24) return '';
  if (Array.isArray(value)) {
    for (const entry of value) {
      const token = extractYouTubeContinuationToken(entry, depth + 1);
      if (token) return token;
    }
    return '';
  }
  const node = value as Record<string, unknown>;
  const command = node.continuationCommand as Record<string, unknown> | undefined;
  if (command && typeof command.token === 'string' && command.token.length <= 4096) {
    return command.token;
  }
  if (typeof node.continuation === 'string' && node.continuation.length > 20
    && node.continuation.length <= 4096 && node.clickTrackingParams) {
    return node.continuation;
  }
  for (const entry of Object.values(node)) {
    const token = extractYouTubeContinuationToken(entry, depth + 1);
    if (token) return token;
  }
  return '';
}

interface InnertubeConfig {
  apiKey: string;
  context: Record<string, unknown>;
}

// Chave/contexto públicos da página, só em memória do servidor: nunca
// vão para o cliente, para o cursor ou para log.
let innertubeCache: InnertubeConfig | null = null;

function extractJsonAfter(html: string, marker: RegExp): unknown {
  const match = marker.exec(html);
  if (!match) return null;
  let start = match.index + match[0].length;
  while (start < html.length && /\s/.test(html[start])) start += 1;
  if (html[start] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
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
        try { return JSON.parse(html.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

function rememberInnertube(html: string): void {
  const keyMatch = /"INNERTUBE_API_KEY"\s*:\s*"([^"]{8,128})"/.exec(html);
  if (!keyMatch) return;
  const rawContext = extractJsonAfter(html, /"INNERTUBE_CONTEXT"\s*:\s*/) as
    Record<string, unknown> | null;
  const rawClient = (rawContext?.client && typeof rawContext.client === 'object')
    ? rawContext.client as Record<string, unknown>
    : {};
  const versionMatch = /"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]{3,64})"/.exec(html);
  // Contexto mínimo: só o cliente web público, sem visitorData/sessão.
  const client: Record<string, unknown> = {
    clientName: typeof rawClient.clientName === 'string' ? rawClient.clientName : 'WEB',
    clientVersion: typeof rawClient.clientVersion === 'string'
      ? rawClient.clientVersion
      : (versionMatch?.[1] || '2.20241202.01.00'),
    hl: 'pt-BR',
    gl: 'BR',
  };
  for (const field of ['osName', 'osVersion', 'platform', 'clientFormFactor', 'browserName', 'browserVersion']) {
    if (typeof rawClient[field] === 'string') client[field] = rawClient[field];
  }
  innertubeCache = { apiKey: keyMatch[1], context: { client } };
}

interface SearchPage {
  items: VideoItem[];
  token: string;
}

const PAGE_HEADERS = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml',
  'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.6',
  Cookie: 'CONSENT=YES+cb; SOCS=CAI',
};

async function fetchSearchPage(text: string, fetchImpl: FetchLike): Promise<SearchPage> {
  try {
    const res = await fetchImpl(withLocale(new URL(youtubeSearchUrl(text))), {
      headers: PAGE_HEADERS,
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return { items: [], token: '' };
    const html = await res.text();
    rememberInnertube(html);
    const token = extractYouTubeContinuationToken(extractYouTubeJson(html, 'ytInitialData'));
    const parsed = parseYouTubePage(
      html,
      { kind: 'search', query: text, url: youtubeSearchUrl(text) },
      'youtube',
    );
    const items = (await onlyEmbeddable(parsed.items, fetchImpl)).map(nativeItem);
    return { items, token };
  } catch {
    return { items: [], token: '' };
  }
}

async function fetchContinuationPage(
  token: string,
  warmQuery: string,
  fetchImpl: FetchLike,
): Promise<SearchPage | null> {
  let warmItems: VideoItem[] = [];
  let warmToken = '';
  if (!innertubeCache) {
    // Servidor reiniciou: uma página pública repõe chave/contexto.
    const warm = await fetchSearchPage(warmQuery, fetchImpl);
    warmItems = warm.items;
    warmToken = warm.token;
    if (!innertubeCache) return warmItems.length ? { items: warmItems, token: warmToken } : null;
  }
  try {
    const client = (innertubeCache.context.client || {}) as Record<string, unknown>;
    const res = await fetchImpl(
      `https://www.youtube.com/youtubei/v1/search?key=${encodeURIComponent(innertubeCache.apiKey)}&prettyPrint=false`,
      {
        method: 'POST',
        headers: {
          'User-Agent': UA,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.6',
          Origin: 'https://www.youtube.com',
          Referer: 'https://www.youtube.com/',
          'X-YouTube-Client-Name': '1',
          'X-YouTube-Client-Version': String(client.clientVersion || ''),
          Cookie: 'CONSENT=YES+cb; SOCS=CAI',
        },
        body: JSON.stringify({ context: innertubeCache.context, continuation: token }),
        signal: AbortSignal.timeout(8000),
      },
    );
    if (!res.ok) return warmItems.length ? { items: warmItems, token: warmToken } : null;
    const data: unknown = await res.json().catch(() => null);
    if (!data) return warmItems.length ? { items: warmItems, token: warmToken } : null;
    const candidates = new Map<string, YouTubeCandidate>();
    collectCandidates(data, candidates);
    const parsedItems = [...candidates.values()]
      .map((candidate) => itemFromCandidate(candidate, 'youtube', 'YouTube'))
      .filter((item): item is VideoItem => Boolean(item));
    const items = (await onlyEmbeddable(parsedItems, fetchImpl)).map(nativeItem);
    return {
      items: [...warmItems, ...items],
      token: extractYouTubeContinuationToken(data) || warmToken,
    };
  } catch {
    return warmItems.length ? { items: warmItems, token: warmToken } : null;
  }
}

// Consultas semente do browse sem query: filme e série completos,
// gêneros/anos/dublado/legendado/nacional/clássico bem variados.
const BROWSE_SEEDS = [
  'filme completo dublado',
  'série episódio completo dublado',
  'filme completo legendado',
  'filme de ação completo dublado',
  'filme de drama completo dublado',
  'série completa episódio dublado',
  'filme de comédia completo dublado',
  'filme de terror completo dublado',
  'filme completo dublado 2024',
  'filme de romance completo dublado',
  'episódio completo de série dublado',
  'filme de suspense completo dublado',
  'filme de ficção científica completo dublado',
  'filme de animação completo dublado',
  'filme brasileiro completo',
  'filme completo dublado 2023',
  'filme de aventura completo dublado',
  'série episódio completo legendado',
  'filme de crime completo dublado',
  'filme de mistério completo legendado',
  'full movie',
  'filme clássico completo dublado',
  'filme completo legendado 2022',
  'filme de guerra completo dublado',
  'novela capítulo completo',
  'filme de faroeste completo dublado',
  'filme nacional completo',
  'longa metragem completo dublado',
  'filme completo dublado 2020',
  'filme de família completo dublado',
  'full episode series',
  'filme completo legendado 2019',
  'filme musical completo dublado',
  'filme de fantasia completo dublado',
  'cinema filme completo dublado',
  'filme completo dublado 2018',
  'filme biográfico completo dublado',
  'filme de esporte completo dublado',
  'filmes completos dublado',
  'filme completo legendado 2015',
];

function browseSeedAt(index: number): string {
  const base = BROWSE_SEEDS[index % BROWSE_SEEDS.length];
  const cycle = Math.floor(index / BROWSE_SEEDS.length);
  if (!cycle) return base;
  const modifiers = ['2024', '2023', 'legendado', 'dublado', '2022', 'clássico', '2021', 'nacional', '2019', '2016'];
  for (let offset = 0; offset < modifiers.length; offset++) {
    const modifier = modifiers[(cycle - 1 + offset) % modifiers.length];
    if (!plain(base).includes(plain(modifier))) return `${base} ${modifier}`;
  }
  return `${base} ${2024 - (cycle % 15)}`;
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
  const season = 1 + Math.floor(rest / 12);
  const episode = 3 + (rest % 12);
  return `${query} temporada ${season} episódio ${episode} dublado`;
}

interface BrowseCursorState {
  f: number;
  t?: string;
  seen: string[];
}

const MAX_CURSOR_LENGTH = 8192;

function queryHash(query: string): string {
  return crypto.createHash('sha256').update(plain(query)).digest('hex').slice(0, 16);
}

function encodeBrowseCursor(query: string, state: BrowseCursorState): string {
  const seen = [...state.seen];
  for (;;) {
    const payload = JSON.stringify({ v: 1, qh: queryHash(query), f: state.f, t: state.t || '', seen });
    const cursor = Buffer.from(payload, 'utf8').toString('base64url');
    if (cursor.length <= MAX_CURSOR_LENGTH || !seen.length) return cursor;
    seen.splice(0, Math.ceil(seen.length / 4));
  }
}

function decodeBrowseCursor(query: string, raw?: string): BrowseCursorState {
  const fresh: BrowseCursorState = { f: 0, seen: [] };
  const text = String(raw || '').trim();
  if (!text || text.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(text)) return fresh;
  try {
    const data = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (data.v !== 1 || data.qh !== queryHash(query)) return fresh;
    const f = Number(data.f);
    if (!Number.isInteger(f) || f < 0 || f > 100_000) return fresh;
    const t = typeof data.t === 'string' && data.t.length <= 4096 ? data.t : '';
    const seen = Array.isArray(data.seen)
      ? data.seen.filter((entry): entry is string =>
          typeof entry === 'string' && entry.length > 0 && entry.length <= 64).slice(-160)
      : [];
    return { f, t: t || undefined, seen };
  } catch {
    return fresh;
  }
}

export interface YouTubeBrowseResult {
  items: VideoItem[];
  nextCursor: string;
}

/**
 * Browse paginado da fonte YouTube. Sem query, muitos filmes/séries
 * completos variados; com query, busca interna pelo título (filme e
 * episódio). nextCursor sempre volta: token real quando há, senão a
 * próxima consulta variada do fallback.
 */
export async function browseYouTubeWorks(
  query = '',
  cursor = '',
  fetchImpl: FetchLike = fetch,
): Promise<YouTubeBrowseResult> {
  const q = normalizeWorkQuery(query);
  const state = decodeBrowseCursor(q, cursor);
  const pageSize = q ? 24 : 36;
  const seenKeys = new Set(state.seen);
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
        if (q && !matchesWorkTitle(item, [q])) continue;
        const idKey = item.youtubeVideoId || item.videoKey;
        const workKey = workKeyOf(item);
        if (seenKeys.has(idKey) || seenKeys.has(workKey)
          || pageKeys.has(idKey) || pageKeys.has(workKey)) continue;
        pageKeys.add(idKey);
        pageKeys.add(workKey);
        deliveredKeys.push(idKey, workKey);
        out.push(nativeItem(item));
        if (out.length >= pageSize) break;
      }
      if (!progressed) break;
    }
  };
  const nextQueries = (count: number): string[] => {
    const queries: string[] = [];
    for (let i = 0; i < count; i++) {
      queries.push(q ? queryVariantAt(q, state.f) : browseSeedAt(state.f));
      state.f += 1;
    }
    return queries;
  };

  let token = state.t || '';
  if (token) {
    const warmQuery = q ? queryVariantAt(q, state.f) : browseSeedAt(state.f);
    const continued = await fetchContinuationPage(token, warmQuery, fetchImpl);
    if (continued) {
      collect([continued.items]);
      token = continued.token;
    } else {
      token = '';
    }
    // Página fina (ou token morto): completa com consultas variadas.
    if (out.length < Math.ceil(pageSize * 0.6)) {
      const pages = await Promise.all(nextQueries(2).map((text) => fetchSearchPage(text, fetchImpl)));
      collect(pages.map((page) => page.items));
      if (!token) token = pages.find((page) => page.token)?.token || '';
    }
  } else {
    const pages = await Promise.all(
      nextQueries(q ? 3 : 4).map((text) => fetchSearchPage(text, fetchImpl)),
    );
    collect(pages.map((page) => page.items));
    token = pages.find((page) => page.token)?.token || '';
  }

  const seen = [...state.seen, ...deliveredKeys].slice(-160);
  return {
    items: out,
    nextCursor: encodeBrowseCursor(q, { f: state.f, t: token || undefined, seen }),
  };
}

/**
 * Busca por título na fonte YouTube, mesmo sem catálogo: filme/série
 * completo com match forte; celebridade, trailer e clipe ficam fora.
 */
export async function searchYouTubeWorks(
  query: string,
  fetchImpl: FetchLike = fetch,
): Promise<VideoItem[]> {
  const q = normalizeWorkQuery(query);
  if (!q) return [];
  const first = await browseYouTubeWorks(q, '', fetchImpl);
  if (first.items.length >= 6) return first.items;
  const second = await browseYouTubeWorks(q, first.nextCursor, fetchImpl).catch(() => null);
  if (!second) return first.items;
  const seen = new Set(first.items.map((item) => item.videoKey));
  return [...first.items, ...second.items.filter((item) => !seen.has(item.videoKey))];
}
