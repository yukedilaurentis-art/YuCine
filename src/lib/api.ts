import { auth } from './firebase';
import type { ChannelItem, DriveIndexEntry, OfficialFreeSiteSource, SourceOpenMode, TelegramSourcePrefs, TelegramStatus, VideoItem, WebSource } from '../../shared/types';
import { DEFAULT_TELEGRAM_SOURCES } from '../../shared/types';
import { isRealSourceWork } from '../../shared/workFilter';
import { normalizeWebSources } from './firebase';
import { isPlaybackActive } from './playbackActivity';

function hasManualOverride(item: VideoItem): boolean {
  try {
    const lists = [
      JSON.parse(localStorage.getItem('yucine-series-overrides') || '[]'),
      JSON.parse(localStorage.getItem('yucine-global-series-overrides') || '[]'),
    ];
    return lists.some((list) => Array.isArray(list) && list.some((entry) => entry && (
      entry.id === `episode:${item.videoKey}`
      || (item.seriesKey && entry.id === item.seriesKey && (!entry.channelId || entry.channelId === item.channelId))
    ) && (entry.title || entry.posterUrl || entry.kind)));
  } catch { return false; }
}
const realOrManual = (item: VideoItem) => isRealSourceWork(item) || hasManualOverride(item);

export function telegramSourcesParam(sources?: TelegramSourcePrefs): string {
  const v = sources || DEFAULT_TELEGRAM_SOURCES;
  const parts: string[] = [];
  if (v.channels) parts.push('channels');
  if (v.groups) parts.push('groups');
  if (v.saved) parts.push('saved');
  return parts.join(',');
}

async function authHeaders(forceRefresh = false): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) return { 'Content-Type': 'application/json' };
  const token = await user.getIdToken(forceRefresh);
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchWithRetry(input: string, init: RequestInit, attempts = 3): Promise<Response> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const res = await fetch(input, init);
      if (res.ok || attempt === attempts - 1 || (res.status >= 400 && res.status < 500)) return res;
    } catch (err) {
      lastError = err;
      if (attempt === attempts - 1) throw err;
    }
    await sleep(700 * (attempt + 1));
  }
  throw lastError instanceof Error ? lastError : new Error('Falha de rede.');
}

let cachedMediaToken: string | null = null;
let cachedMediaTokenAt = 0;
try {
  const saved = JSON.parse(localStorage.getItem('yucine-media-token') || 'null');
  if (saved?.token && Date.now() - saved.at < 4 * 60 * 60 * 1000) { cachedMediaToken = saved.token; cachedMediaTokenAt = saved.at; }
} catch { /* ignore */ }
function persistMediaToken() { try { localStorage.setItem('yucine-media-token', JSON.stringify({ token: cachedMediaToken, at: cachedMediaTokenAt })); } catch { /* ignore */ } }
const MEDIA_TOKEN_CACHE_MS = 4 * 60 * 60 * 1000; // 4 hours (server validity is 6h)

export function getCachedMediaToken(): string | null {
  if (cachedMediaToken && Date.now() - cachedMediaTokenAt < MEDIA_TOKEN_CACHE_MS) {
    return cachedMediaToken;
  }
  return null;
}

function captureTokenFromUrl(url?: string) {
  if (!url || !(url.startsWith('/api/telegram/') || url.startsWith('/api/drive/') || url.startsWith('/api/google-drive/') || url.startsWith('/api/web-source/'))) return;
  const idx = url.indexOf('mt=');
  if (idx === -1) return;
  const raw = url.slice(idx + 3).split('&')[0];
  try {
    const decoded = decodeURIComponent(raw);
    if (decoded && decoded !== cachedMediaToken) {
      cachedMediaToken = decoded;
      cachedMediaTokenAt = Date.now(); persistMediaToken();
    }
  } catch {
    // ignore malformed token
  }
}

let mediaTokenInFlight: Promise<string | null> | null = null;
let lastForcedTokenAt = 0;

export async function refreshMediaToken(force = false, bypassThrottle = false): Promise<string | null> {
  // Dezenas de capas falhando juntas nao podem virar dezenas de renovacoes.
  if (force && !bypassThrottle && Date.now() - lastForcedTokenAt < 60_000) {
    const cached = getCachedMediaToken();
    if (cached) return cached;
  }
  if (force) lastForcedTokenAt = Date.now();
  if (!force) {
    const cached = getCachedMediaToken();
    if (cached) return cached;
  }
  if (mediaTokenInFlight) return mediaTokenInFlight;
  mediaTokenInFlight = (async (): Promise<string | null> => {
  const user = auth.currentUser;
  if (!user) return null;
  try {
    const res = await fetch('/api/media-token', {
      method: 'POST',
      headers: await authHeaders(force),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { token?: string };
    if (data.token) {
      cachedMediaToken = data.token;
      cachedMediaTokenAt = Date.now(); persistMediaToken();
    }
    return data.token || null;
  } catch {
    return null;
  }
  })().finally(() => { mediaTokenInFlight = null; });
  return mediaTokenInFlight;
}

export function withFreshMediaToken(url: string, token: string | null): string {
  if (!url || !token || !(url.startsWith('/api/telegram/') || url.startsWith('/api/drive/') || url.startsWith('/api/google-drive/') || url.startsWith('/api/web-source/'))) return url;
  const [base, query = ''] = url.split('?', 2);
  const params = new URLSearchParams(query);
  params.set('mt', token);
  return `${base}?${params.toString()}`;
}

export async function fetchTelegramStatus(envelope?: {
  encryptedSession?: string;
  phoneMasked?: string;
  accountName?: string;
  username?: string;
  connectedAt?: string;
}): Promise<TelegramStatus> {
  let res: Response;
  try {
    res = await fetchWithRetry('/api/telegram/status', {
      method: 'POST',
      headers: await authHeaders(),
      body: JSON.stringify(envelope || {}),
    });
  } catch {
    return { configured: false, connected: false };
  }
  if (!res.ok) return { configured: false, connected: false };
  return (await res.json()) as TelegramStatus;
}

export async function requestTelegramCode(phone: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch('/api/telegram/send-code', {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify({ phone }),
  });
  return (await res.json()) as { ok: boolean; error?: string };
}

export async function submitTelegramSignIn(
  code: string,
  password?: string
): Promise<{
  ok: boolean;
  needsPassword?: boolean;
  error?: string;
  encryptedSession?: string;
  phoneMasked?: string;
  accountName?: string;
  username?: string;
  connectedAt?: string;
}> {
  const res = await fetch('/api/telegram/sign-in', {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify({ code, password }),
  });
  return (await res.json()) as {
    ok: boolean;
    needsPassword?: boolean;
    error?: string;
    encryptedSession?: string;
    phoneMasked?: string;
    accountName?: string;
    username?: string;
    connectedAt?: string;
  };
}

export async function requestTelegramDisconnect(): Promise<void> {
  await fetch('/api/telegram/disconnect', {
    method: 'POST',
    headers: await authHeaders(),
  });
}

// null = falhou agora (rede/servidor atualizando): quem chama mantem o
// que ja tinha na tela em vez de apagar canais/midias. [] = vazio real.
export async function fetchTelegramChannels(sources?: TelegramSourcePrefs, force = false): Promise<ChannelItem[] | null> {
  let res: Response;
  try {
    const qs = telegramSourcesParam(sources);
    res = await fetchWithRetry(
      `/api/telegram/channels?sources=${encodeURIComponent(qs || 'none')}${force ? '&refresh=1' : ''}`,
      { headers: await authHeaders(force) }
    );
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const data = (await res.json()) as { channels?: ChannelItem[] };
  const channels = data.channels || [];
  const withPhoto = channels.find((c) => c.photoUrl);
  if (withPhoto) captureTokenFromUrl(withPhoto.photoUrl);
  return channels;
}

export async function fetchTelegramChannelVideos(
  channelId: string,
  offsetId = 0,
  limit = 24,
  fast = false,
  retryEmpty = false,
  force = false,
  background = false
): Promise<{ items: VideoItem[]; nextOffsetId: number; channel?: ChannelItem; error?: boolean }> {
  const params = new URLSearchParams({
    offsetId: String(offsetId),
    limit: String(limit),
  });
  if (force) params.set('refresh', '1');
  // fast=1 (home): servidor devolve Telegram + Drive ja em cache na hora e
  // varre o Drive em segundo plano, sem travar a abertura.
  if (fast) params.set('fast', '1');
  if (background) params.set('bg', '1');
  const url = `/api/telegram/channels/${encodeURIComponent(channelId)}/videos?${params.toString()}`;
  // Pagina do canal: servidor reiniciando/atualizando ou token vencido nao
  // pode virar "sem videos". Tenta de novo com login renovado; vazio de
  // verdade (sem error) so repete quando quem chamou pediu retryEmpty.
  const attempts = retryEmpty ? 3 : 2;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const res = await fetch(url, { headers: await authHeaders(attempt > 0) });
      if (res.ok) {
        const data = (await res.json()) as { items: VideoItem[]; nextOffsetId: number; channel?: ChannelItem; error?: boolean };
        data.items = (data.items || []).filter(realOrManual);
        if (data.items[0]?.streamUrl) captureTokenFromUrl(data.items[0].streamUrl);
        if (!data.error && (data.items.length > 0 || !retryEmpty || attempt === attempts - 1)) return data;
      } else if (res.status !== 401 && res.status < 500) {
        return { items: [], nextOffsetId: 0, error: true };
      }
    } catch {
      // rede/servidor no meio da atualizacao: espera e tenta de novo
    }
    if (attempt < attempts - 1) await sleep(900 * (attempt + 1));
  }
  return { items: [], nextOffsetId: 0, error: true };
}

export async function searchTelegramApi(
  query: string,
  channelId?: string,
  sources?: TelegramSourcePrefs,
  force = false,
  background = false
): Promise<VideoItem[]> {
  const params = new URLSearchParams({ q: query });
  if (force) params.set('refresh', '1');
  if (background) params.set('bg', '1');
  if (channelId) params.set('channelId', channelId);
  else params.set('sources', telegramSourcesParam(sources) || 'none');
  let res: Response;
  try {
    res = await fetchWithRetry(`/api/telegram/search?${params.toString()}`, { headers: await authHeaders() }, 2);
  } catch {
    return [];
  }
  if (!res.ok) return [];
  const data = (await res.json()) as { items?: VideoItem[] };
  const items = (data.items || []).filter(realOrManual);
  if (items[0]?.streamUrl) captureTokenFromUrl(items[0].streamUrl);
  return items;
}

export async function fetchPublicSources(): Promise<ChannelItem[]> {
  const res = await fetch('/api/public/sources');
  if (!res.ok) return [];
  const data = (await res.json()) as { sources?: ChannelItem[] };
  return (data.sources || []).filter((s) => !['wikimedia','archive','nasa','pexels','pixabay'].includes(s.id));
}

export async function fetchPublicCatalog(
  query = '',
  source = 'all',
  limit = 16
): Promise<VideoItem[]> {
  const params = new URLSearchParams({
    q: query,
    source,
    limit: String(limit),
  });
  const res = await fetch(`/api/public/catalog?${params.toString()}`);
  if (!res.ok) return [];
  const data = (await res.json()) as { items?: VideoItem[] };
  return (data.items || []).filter((i) => !['wikimedia','archive','nasa','pexels','pixabay'].includes(i.source) && !['wikimedia','archive','nasa','pexels','pixabay'].includes(i.channelId) && isRealSourceWork(i));
}


// Adianta o comeco do video: busca o primeiro trecho (aquece o cache do
// servidor e a conexao) para tocar quase na hora ao abrir o card.
const prefetchedStarts = new Set<string>();
const prefetchControllers = new Map<string, AbortController>();
let prefetchInFlight = 0;

// Play começou: pré-aquecimento do mesmo vídeo para na hora, senão ele
// disputa banda com o próprio player e o primeiro frame demora mais.
export function cancelPrefetchVideoStart(streamUrl?: string) {
  if (!streamUrl) {
    for (const controller of prefetchControllers.values()) controller.abort();
    prefetchControllers.clear();
    return;
  }
  const directUrl = streamUrl
    .replace('/api/telegram/transcode/', '/api/telegram/stream/')
    .replace('/api/drive/transcode/', '/api/drive/stream/')
    .replace('/api/google-drive/transcode/', '/api/google-drive/stream/')
    .replace('/api/web-source/transcode', '/api/web-source/stream');
  let wanted = directUrl.split('?')[0];
  try {
    const inner = new URL(directUrl, 'https://yucine.invalid').searchParams.get('url');
    if (inner) wanted = inner;
  } catch { /* caminho já identifica */ }
  for (const [key, controller] of prefetchControllers) {
    if (key === wanted) {
      controller.abort();
      prefetchControllers.delete(key);
    }
  }
}
export function prefetchVideoStart(streamUrl?: string) {
  if (!streamUrl) return;
  // MKV/transcode também pré-aquece: busca o começo pelo stream direto
  // (cache de cabeça do servidor), sem subir ffmpeg à toa.
  const directUrl = streamUrl
    .replace('/api/telegram/transcode/', '/api/telegram/stream/')
    .replace('/api/drive/transcode/', '/api/drive/stream/')
    .replace('/api/google-drive/transcode/', '/api/google-drive/stream/')
    .replace('/api/web-source/transcode', '/api/web-source/stream');
  if (!(directUrl.includes('/api/telegram/stream/') || directUrl.includes('/api/drive/stream/') || directUrl.includes('/api/google-drive/stream/') || directUrl.includes('/api/web-source/stream'))) return;
  streamUrl = directUrl;
  const token = getCachedMediaToken();
  const url = withFreshMediaToken(streamUrl, token);
  // Endpoint de site é o mesmo caminho para todo vídeo: a identidade é
  // a URL interna, senão só o primeiro vídeo da sessão pré-aquecia.
  let dedupeKey = url.split('?')[0];
  try {
    const inner = new URL(url, 'https://yucine.invalid').searchParams.get('url');
    if (inner) dedupeKey = inner;
  } catch { /* caminho já identifica */ }
  if (prefetchedStarts.has(dedupeKey) || prefetchInFlight >= 2) return;
  prefetchedStarts.add(dedupeKey);
  if (prefetchedStarts.size > 60) {
    const oldest = prefetchedStarts.values().next().value;
    if (oldest) prefetchedStarts.delete(oldest);
  }
  prefetchInFlight += 1;
  const controller = new AbortController();
  prefetchControllers.set(dedupeKey, controller);
  // 768 KB enche o cache de cabeça do servidor sem baixar 2 MB que o
  // navegador descarta e que competia com o play logo em seguida.
  fetch(url, { headers: { Range: 'bytes=0-786431' }, signal: controller.signal })
    .then(async (res) => {
      try { await res.arrayBuffer(); } catch { /* so aquecimento */ }
    })
    .catch(() => undefined)
    .finally(() => {
      prefetchInFlight -= 1;
      if (prefetchControllers.get(dedupeKey) === controller) prefetchControllers.delete(dedupeKey);
    });
}

// Avisa o servidor que o player está ativo: indexação/materialização de
// fundo pausa lá também, para o stream ter a banda/sessão só para ele.
export function notifyPlaybackActive(active: boolean) {
  void authHeaders().then((headers) => fetch('/api/playback/active', {
    method: 'POST',
    headers,
    body: JSON.stringify({ active }),
    keepalive: true,
  })).catch(() => undefined);
}

const prefetchedPosters = new Set<string>();
export function prefetchPosters(urls: Array<string | undefined>, limit = 8) {
  if (isPlaybackActive()) return; // capa nunca disputa com o player
  const token = getCachedMediaToken();
  const queue = [...new Set(urls.filter(Boolean).map((u) => withFreshMediaToken(u as string, token)))]
    .filter((u) => !prefetchedPosters.has(u.split('?')[0]))
    .slice(0, limit);
  let i = 0;
  const worker = () => {
    if (i >= queue.length) return;
    const url = queue[i++];
    prefetchedPosters.add(url.split('?')[0]);
    const img = new Image();
    img.decoding = 'async';
    img.onload = img.onerror = () => worker();
    img.src = url;
  };
  // So 3 por vez: aquecimento nunca disputa com as capas visiveis.
  for (let k = 0; k < Math.min(3, queue.length); k++) worker();
}


// Adicionar fonte por URL na intenção escolhida. Internal: servidor
// lê o site e devolve os vídeos reais; se não carregar, a fonte fica
// interna procurando de novo, nunca vira navegador. External (Fonte
// de fora): servidor não varre nada, só devolve a casca salva para
// abrir sempre no navegador.
export async function scanWebSource(
  url: string,
  intent: SourceOpenMode = 'internal',
): Promise<
  { ok: true; source: WebSource } | { ok: false; error: string }
> {
  try {
    const res = await fetch('/api/web-source/scan', {
      method: 'POST',
      headers: await authHeaders(),
      body: JSON.stringify({ url, intent }),
    });
    const data = await res.json().catch(() => null) as
      { ok?: boolean; source?: WebSource; error?: string } | null;
    if (res.ok && data?.ok && data.source) {
      const normalized = normalizeWebSources([data.source])[0]
        || { ...data.source, items: [] };
      // normalizeWebSources não guarda openMode: recoloca a intenção
      // (o id web_ext_ também a carrega para sobreviver à sincronização).
      return { ok: true, source: { ...normalized, openMode: data.source.openMode || intent } };
    }
    return {
      ok: false,
      error: 'procurando',
    };
  } catch {
    return { ok: false, error: 'procurando' };
  }
}

// Rotas dedicadas da Fonte Interna: salva imediatamente antes da varredura,
// varre em segundo plano por partes, busca por título, lista paginada e resolve.
export async function addInternalSourceApi(
  url: string,
  title?: string,
): Promise<{ ok: true; source: WebSource; scanning: boolean } | { ok: false }> {
  try {
    const res = await fetch('/api/internal-source/add', {
      method: 'POST',
      headers: await authHeaders(),
      body: JSON.stringify({ url, title }),
    });
    const data = await res.json().catch(() => null) as {
      ok?: boolean;
      source?: WebSource;
      scanning?: boolean;
    } | null;
    if (res.ok && data?.ok && data.source) {
      const normalized = normalizeWebSources([data.source])[0] || { ...data.source, items: [] };
      return { ok: true, source: { ...normalized, openMode: 'internal' }, scanning: Boolean(data.scanning) };
    }
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

export async function scanInternalSourceApi(
  input: { sourceId?: string; url?: string; force?: boolean; waitMs?: number },
): Promise<{ ok: boolean; scanning: boolean; source?: WebSource }> {
  try {
    const res = await fetch('/api/internal-source/scan', {
      method: 'POST',
      headers: await authHeaders(),
      body: JSON.stringify(input),
    });
    const data = await res.json().catch(() => null) as {
      ok?: boolean;
      scanning?: boolean;
      source?: WebSource;
    } | null;
    if (res.ok && data?.ok) {
      const source = data.source
        ? { ...(normalizeWebSources([data.source])[0] || { ...data.source, items: [] }), openMode: 'internal' as const }
        : undefined;
      return { ok: true, scanning: Boolean(data.scanning), source };
    }
    return { ok: false, scanning: true };
  } catch {
    return { ok: false, scanning: true };
  }
}

export async function searchInternalSourceTitleApi(
  terms: string[],
  sources: Array<{ url: string; openMode?: SourceOpenMode }> = [],
  signal?: AbortSignal,
): Promise<VideoItem[]> {
  try {
    const res = await fetch('/api/internal-source/search-title', {
      method: 'POST',
      headers: await authHeaders(),
      body: JSON.stringify({ terms, sources }),
      signal,
    });
    const data = await res.json().catch(() => null) as { ok?: boolean; items?: VideoItem[] } | null;
    return res.ok && data?.ok && Array.isArray(data.items) ? data.items.filter(isRealSourceWork) : [];
  } catch {
    return [];
  }
}

export async function fetchInternalSourceItemsApi(
  params: { sourceId?: string; q?: string; page?: number; pageSize?: number },
): Promise<{ videoItems: VideoItem[]; total: number; hasMore: boolean }> {
  try {
    const qs = new URLSearchParams();
    if (params.sourceId) qs.set('sourceId', params.sourceId);
    if (params.q) qs.set('q', params.q);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    const res = await fetch(`/api/internal-source/items?${qs.toString()}`, {
      headers: await authHeaders(),
    });
    const data = await res.json().catch(() => null) as {
      ok?: boolean;
      videoItems?: VideoItem[];
      total?: number;
      hasMore?: boolean;
    } | null;
    return {
      videoItems: res.ok && data?.ok && Array.isArray(data.videoItems) ? data.videoItems.filter(isRealSourceWork) : [],
      total: Number(data?.total || 0),
      hasMore: Boolean(data?.hasMore),
    };
  } catch {
    return { videoItems: [], total: 0, hasMore: false };
  }
}

export async function resolveInternalSourceApi(
  input: { itemId?: string; url?: string; referer?: string; origin?: string },
): Promise<{ resolved: boolean; streamUrl: string; proven: boolean; alternatives: Array<{ streamUrl: string; proven: boolean }> }> {
  try {
    const res = await fetch('/api/internal-source/resolve', {
      method: 'POST',
      headers: await authHeaders(),
      body: JSON.stringify(input),
    });
    const data = await res.json().catch(() => null) as {
      ok?: boolean;
      resolved?: boolean;
      streamUrl?: string;
      proven?: boolean;
      alternatives?: Array<{ streamUrl: string; proven: boolean }>;
    } | null;
    if (res.ok && data?.ok) {
      return {
        resolved: Boolean(data.resolved),
        streamUrl: String(data.streamUrl || ''),
        proven: Boolean(data.proven),
        alternatives: Array.isArray(data.alternatives) ? data.alternatives : [],
      };
    }
    return { resolved: false, streamUrl: '', proven: false, alternatives: [] };
  } catch {
    return { resolved: false, streamUrl: '', proven: false, alternatives: [] };
  }
}


export interface WebSourceIndexUpdate {
  url: string;
  entries: DriveIndexEntry[];
  complete: boolean;
  updatedAt?: number;
  items: VideoItem[];
  hasVideos: boolean;
  linkCount: number;
  materializedComplete: boolean;
  indexing: boolean;
  driveLinkCount: number;
}

// Busca individual da obra aberta nas fontes de site ja adicionadas.
export async function findWebSourceItems(
  sources: Array<string | { url: string; driveIndex?: DriveIndexEntry[] }>,
  terms: string[],
  signal?: AbortSignal
): Promise<{ items: VideoItem[]; driveIndexes: WebSourceIndexUpdate[] }> {
  try {
    const res = await fetch('/api/web-source/find', {
      method: 'POST',
      headers: await authHeaders(),
      body: JSON.stringify({ sources, terms }),
      signal,
    });
    const data = await res.json().catch(() => null) as {
      ok?: boolean; items?: VideoItem[];
      driveIndexes?: WebSourceIndexUpdate[];
    } | null;
    return {
      items: res.ok && data?.ok && Array.isArray(data.items) ? data.items.filter(isRealSourceWork) : [],
      driveIndexes: res.ok && data?.ok && Array.isArray(data.driveIndexes)
        ? data.driveIndexes.map((entry) => ({ ...entry, items: (entry.items || []).filter(isRealSourceWork) }))
        : [],
    };
  } catch {
    return { items: [], driveIndexes: [] };
  }
}

// YouTube SÓ em Fontes: busca e browse da fonte oficial. Home,
// busca geral e detalhe do catálogo não chamam YouTube.
// Browse infinito da fonte YouTube: sem query, muitos filmes/séries
// completos variados; com query, busca interna pelo título. O cursor
// é opaco: devolve o nextCursor na próxima chamada para continuar.
export async function fetchYouTubeBrowse(input: {
  query?: string;
  cursor?: string;
  signal?: AbortSignal;
}): Promise<{ items: VideoItem[]; nextCursor: string }> {
  try {
    const res = await fetch('/api/youtube/browse', {
      method: 'POST',
      headers: await authHeaders(),
      body: JSON.stringify({
        query: String(input.query || '').slice(0, 160),
        cursor: input.cursor && input.cursor.length <= 8192 ? input.cursor : '',
      }),
      signal: input.signal,
    });
    const data = await res.json().catch(() => null) as {
      ok?: boolean; items?: VideoItem[]; nextCursor?: string;
    } | null;
    if (!res.ok || !data?.ok || !Array.isArray(data.items)) {
      return { items: [], nextCursor: '' };
    }
    // Mesmo vídeo com título diferente deduplica pelo ID/embed
    // oficial, nunca pelo nome.
    const seen = new Set<string>();
    const items = data.items.filter((item) => {
      const identity = item.youtubeVideoId
        || (item.officialEmbedUrl ? item.officialEmbedUrl.split('?')[0] : '')
        || item.videoKey;
      if (!isRealSourceWork(item) || seen.has(identity)) return false;
      seen.add(identity);
      return true;
    });
    return { items, nextCursor: typeof data.nextCursor === 'string' ? data.nextCursor : '' };
  } catch {
    return { items: [], nextCursor: '' };
  }
}

// Busca por título DENTRO da fonte YouTube (tela Fontes): só
// filme/série completo com match forte, sem celebridade/trailer/clipe.
// Nunca é a busca geral do YuCine.
export async function searchYouTubeWorks(
  query: string,
  signal?: AbortSignal,
): Promise<VideoItem[]> {
  const text = String(query || '').trim();
  if (text.length < 2) return [];
  const first = await fetchYouTubeBrowse({ query: text, signal });
  if (first.items.length >= 6 || !first.nextCursor) return first.items;
  const second = await fetchYouTubeBrowse({ query: text, cursor: first.nextCursor, signal });
  const seen = new Set(first.items.map((item) => item.youtubeVideoId || item.videoKey));
  return [...first.items, ...second.items.filter((item) =>
    !seen.has(item.youtubeVideoId || item.videoKey))];
}

// Fontes oficiais gratuitas com catálogo interno: YouTube,
// Dailymotion e PeerTube, só embed oficial público. Sem Archive/
// Wikimedia/NASA/Pexels/Pixabay e sem Vimeo (busca exige token).
export type OfficialSourceId = 'youtube' | 'dailymotion' | 'peertube';

export async function fetchOfficialSourceBrowse(input: {
  source: OfficialSourceId;
  query?: string;
  cursor?: string;
  signal?: AbortSignal;
}): Promise<{ items: VideoItem[]; nextCursor: string }> {
  try {
    const res = await fetch('/api/sources/browse', {
      method: 'POST',
      headers: await authHeaders(),
      body: JSON.stringify({
        source: input.source,
        query: String(input.query || '').slice(0, 160),
        cursor: input.cursor && input.cursor.length <= 8192 ? input.cursor : '',
      }),
      signal: input.signal,
    });
    const data = await res.json().catch(() => null) as {
      ok?: boolean; items?: VideoItem[]; nextCursor?: string;
    } | null;
    if (!res.ok || !data?.ok || !Array.isArray(data.items)) {
      return { items: [], nextCursor: '' };
    }
    // Mesmo vídeo com título diferente deduplica pelo ID/embed
    // oficial, nunca pelo nome.
    const seen = new Set<string>();
    const items = data.items.filter((item) => {
      const identity = item.youtubeVideoId
        || (item.officialEmbedUrl ? item.officialEmbedUrl.split('?')[0] : '')
        || item.videoKey;
      if (!isRealSourceWork(item) || seen.has(identity)) return false;
      seen.add(identity);
      return true;
    });
    return { items, nextCursor: typeof data.nextCursor === 'string' ? data.nextCursor : '' };
  } catch {
    return { items: [], nextCursor: '' };
  }
}

export async function indexWebSources(
  sources: Array<{ url: string; driveIndex?: DriveIndexEntry[] }>,
  waitMs = 8000,
  force = false
): Promise<WebSourceIndexUpdate[]> {
  try {
    const res = await fetch('/api/web-source/index', {
      method: 'POST',
      headers: await authHeaders(),
      body: JSON.stringify({ sources, waitMs, force }),
    });
    const data = await res.json().catch(() => null) as
      { ok?: boolean; driveIndexes?: WebSourceIndexUpdate[] } | null;
    return res.ok && data?.ok && Array.isArray(data.driveIndexes) ? data.driveIndexes.map((entry) => ({ ...entry, items: (entry.items || []).filter(isRealSourceWork) })) : [];
  } catch { return []; }
}

export interface PdfImportStats {
  pdfLinkCount: number;
  mediaLinkCount: number;
  videoCount: number;
  indexing: boolean;
}

// Importar PDF: um PDF = uma fonte só, com todos os links/vídeos dentro
// dela. Arquivo do aparelho ou link do PDF; progresso real do envio e
// contagem real de links/vídeos achados.
export async function importPdfSource(
  input: { file?: File; url?: string },
  onProgress?: (text: string) => void,
): Promise<{ ok: true; source: WebSource; stats: PdfImportStats } | { ok: false; error: string }> {
  const parse = (data: unknown, status: number) => {
    const d = data as {
      ok?: boolean; source?: WebSource; error?: string;
      pdfLinkCount?: number; mediaLinkCount?: number; videoCount?: number; indexing?: boolean;
    } | null;
    if (status >= 200 && status < 300 && d?.ok && d.source) {
      const source = normalizeWebSources([d.source])[0] || { ...d.source, items: [] };
      return {
        ok: true as const,
        source,
        stats: {
          pdfLinkCount: Number(d.pdfLinkCount || source.pdfLinkCount || 0),
          mediaLinkCount: Number(source.driveLinkCount ?? source.driveIndex?.length ?? 0),
          videoCount: Number(d.videoCount || source.items.length || 0),
          indexing: Boolean(d.indexing),
        },
      };
    }
    return { ok: false as const, error: 'procurando' };
  };
  try {
    if (input.file) {
      onProgress?.('Enviando o PDF…');
      const headers = await authHeaders();
      return await new Promise((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/web-source/import-pdf');
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.setRequestHeader('X-File-Name', encodeURIComponent(input.file!.name || 'PDF'));
        if (headers.Authorization) xhr.setRequestHeader('Authorization', headers.Authorization);
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable && event.total > 0) {
            const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
            onProgress?.(pct >= 100 ? 'Lendo os links do PDF…' : `Enviando o PDF… ${pct}%`);
          }
        };
        xhr.onload = () => {
          let data: unknown = null;
          try { data = JSON.parse(xhr.responseText || 'null'); } catch { /* erro abaixo */ }
          resolve(parse(data, xhr.status));
        };
        xhr.onerror = () => resolve({ ok: false, error: 'procurando' });
        xhr.send(input.file);
      });
    }
    onProgress?.('Lendo os links do PDF…');
    const res = await fetch('/api/web-source/import-pdf', {
      method: 'POST',
      headers: await authHeaders(),
      body: JSON.stringify({ url: input.url || '' }),
    });
    return parse(await res.json().catch(() => null), res.status);
  } catch {
    return { ok: false, error: 'procurando' };
  }
}

// Sites oficiais gratuitos sem catálogo interno (Fonte de fora):
// registro testado no servidor, modo iframe/external por bloqueio de
// frame. Abrir é sempre navegador; nada é varrido nem extraído.
export async function fetchOfficialFreeSites(
  signal?: AbortSignal,
): Promise<OfficialFreeSiteSource[]> {
  try {
    const res = await fetch('/api/sources/official-sites', {
      headers: await authHeaders(),
      signal,
    });
    const data = await res.json().catch(() => null) as
      { ok?: boolean; sources?: OfficialFreeSiteSource[] } | null;
    return res.ok && data?.ok && Array.isArray(data.sources) ? data.sources : [];
  } catch {
    return [];
  }
}

export interface SiteFrameProbe {
  ok: boolean;
  status: number;
  finalUrl: string;
  frameBlocked: boolean;
  mode: 'iframe' | 'external';
}

// Navegador interno: site que bloqueia iframe abre pelo proxy do
// servidor (mesmo media token das streams). Sem mensagem de bloqueio;
// "Abrir site" fica só como botão no cabeçalho, último recurso.
export async function fetchBrowserProxyUrl(url: string): Promise<string | null> {
  try {
    const target = new URL(url);
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return null;
    const token = await refreshMediaToken();
    if (!token) return null;
    const host = target.port ? `${target.hostname}:${target.port}` : target.hostname;
    return `/api/browser/${encodeURIComponent(token)}/${target.protocol.replace(':', '')}/${encodeURIComponent(host)}${target.pathname || '/'}${target.search}${target.hash}`;
  } catch {
    return null;
  }
}

// Bloqueio real de frame (X-Frame-Options/CSP) troca o iframe direto
// pelo proxy interno, sem tela de erro. Erro de rede/anti-bot devolve
// frameBlocked false e o site continua tentando abrir direto.
export async function fetchSiteFrameProbe(
  url: string,
  signal?: AbortSignal,
): Promise<SiteFrameProbe | null> {
  try {
    const res = await fetch('/api/sources/probe-site', {
      method: 'POST',
      headers: await authHeaders(),
      body: JSON.stringify({ url }),
      signal,
    });
    const data = await res.json().catch(() => null) as
      { ok?: boolean; probe?: SiteFrameProbe } | null;
    return res.ok && data?.ok && data.probe ? data.probe : null;
  } catch {
    return null;
  }
}
