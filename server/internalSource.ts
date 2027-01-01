import crypto from 'crypto';
import type { Request, Response } from 'express';
import type { VideoItem, VideoSourceOption } from '../shared/types.js';
import { cleanWorkTitle, parseCleanMediaTitle } from '../shared/titleParser.js';
import { needsTranscodeForIphone } from '../shared/playbackFormat.js';
import { isCodeJunkTitle, isRandomCodeTitle, isRealSourceWork, isWorkTitle } from '../shared/workFilter.js';
import { waitForPlaybackIdleServer } from './playbackPriority.js';
import {
  findInWebSource,
  orderServerAlternatives,
  parsePublicUrl,
  placeholderWebSource,
  probeWebStream,
  scanWebSource,
  sourceIdentity,
  startDriveIndex,
  startDriveMaterialize,
  driveIndexSnapshot,
  driveMaterializedSnapshot,
  type WebSource,
} from './webSource.js';
import {
  findInternalItemById,
  getInternalSource,
  listInternalSources,
  queryInternalSourceItems,
  searchInternalItemsByTerms,
  updateInternalSourceProgress,
  upsertInternalSource,
  type InternalSourceItem,
  type InternalSourceRecord,
  type InternalSourceServer,
  type InternalSourceServerKind,
} from './sourceStore.js';

// Orquestrador das rotas /api/internal-source/*:
// Reutiliza o scanner, probe, filtro de título, Drive/PDF, proxy HLS/DASH
// e transcode de server/webSource.ts, persistindo estado/progresso/itens
// no sourceStore para sobreviver a reinício e nunca perder resultado bom.

const activeScans = new Set<string>();
const retryTimers = new Map<string, NodeJS.Timeout>();

function serverKindForUrl(rawUrl: string): InternalSourceServerKind {
  try {
    const parsed = new URL(rawUrl);
    const path = parsed.pathname.toLowerCase();
    const host = parsed.hostname.toLowerCase();
    if (host.includes('drive.google.com') || parsed.pathname.includes('/api/drive/')) return 'drive';
    if (path.endsWith('.m3u8') || /format=m3u8|format=hls/i.test(parsed.search)) return 'hls';
    if (path.endsWith('.mpd') || /format=mpd|format=dash/i.test(parsed.search)) return 'dash';
    if (host.includes('youtube') || host.includes('youtu.be') || host.includes('dailymotion.com') || path.includes('/embed/')) {
      return 'embed';
    }
    if (/\.(mp4|webm|mov|m4v|mkv|avi|ts|m2ts|mts|mpg|mpeg|ogv|3gp|flv|wmv|asf|divx|vob|rm|rmvb|f4v)$/i.test(path)) {
      return 'direct';
    }
    return 'page';
  } catch {
    return 'page';
  }
}

function extractStreamParams(streamUrl: string): { rawUrl: string; referer?: string; origin?: string } {
  if (!streamUrl) return { rawUrl: '' };
  if (streamUrl.startsWith('/api/web-source/')) {
    try {
      const parsed = new URL(streamUrl, 'https://yucine.invalid');
      return {
        rawUrl: parsed.searchParams.get('url') || streamUrl,
        referer: parsed.searchParams.get('ref') || undefined,
        origin: parsed.searchParams.get('oref') || undefined,
      };
    } catch {
      return { rawUrl: streamUrl };
    }
  }
  return { rawUrl: streamUrl };
}

function buildPlayableProxyUrl(
  rawUrl: string,
  mediaToken: string,
  referer?: string,
  origin?: string,
  mimeType?: string,
): string {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('/api/')) return rawUrl;
  const kind = serverKindForUrl(rawUrl);
  if (kind === 'embed') return rawUrl;
  const transcode = needsTranscodeForIphone({ url: rawUrl, mimeType });
  const endpoint = transcode ? '/api/web-source/transcode' : '/api/web-source/stream';
  const params = new URLSearchParams({ url: rawUrl });
  if (mediaToken) params.set('mt', mediaToken);
  if (referer) {
    try { params.set('ref', parsePublicUrl(referer).toString()); } catch { /* ignora */ }
  }
  if (origin) {
    try { params.set('oref', parsePublicUrl(origin).toString()); } catch { /* ignora */ }
  }
  return `${endpoint}?${params.toString()}`;
}

export function videoItemToInternalItem(sourceId: string, sourceUrl: string, item: VideoItem): InternalSourceItem | null {
  if (!item || !isRealSourceWork(item)) return null;
  const titleCandidate = cleanWorkTitle(item.seriesTitle || item.title || item.rawTitle || '');
  if (!titleCandidate || !isWorkTitle(titleCandidate) || isCodeJunkTitle(titleCandidate) || isRandomCodeTitle(titleCandidate)) {
    return null;
  }
  const parsed = parseCleanMediaTitle(item.rawTitle || item.title || titleCandidate, '', {
    explicitEpisodeOnly: true,
    ignoreContext: true,
  });
  const mainParams = extractStreamParams(item.streamUrl || item.officialEmbedUrl || '');
  const servers: InternalSourceServer[] = [];
  if (mainParams.rawUrl) {
    servers.push({
      url: mainParams.rawUrl,
      kind: serverKindForUrl(mainParams.rawUrl),
      referer: mainParams.referer || item.officialPageUrl,
      origin: mainParams.origin,
      proven: Boolean(item.provenVideo),
      lastCheckedAt: Date.now(),
    });
  }
  for (const alt of item.alternatives || []) {
    const altParams = extractStreamParams(alt.streamUrl || alt.officialEmbedUrl || '');
    if (!altParams.rawUrl || servers.some((s) => s.url === altParams.rawUrl)) continue;
    servers.push({
      url: altParams.rawUrl,
      kind: serverKindForUrl(altParams.rawUrl),
      referer: altParams.referer || item.officialPageUrl,
      origin: altParams.origin,
      proven: false,
    });
  }
  if (!servers.length && item.officialPageUrl) {
    servers.push({
      url: item.officialPageUrl,
      kind: 'page',
      referer: sourceUrl,
      proven: false,
    });
  }
  if (!servers.length) return null;
  const yearNum = Number.parseInt(String(item.year || parsed.year || ''), 10);
  const id = item.videoKey || `web_${crypto.createHash('sha256').update(`${sourceId}:${mainParams.rawUrl}`).digest('hex').slice(0, 20)}`;
  const kind: InternalSourceItem['kind'] = item.episodes?.length
    ? 'series'
    : (item.episodeNumber || parsed.episodeNumber ? 'episode' : 'movie');
  return {
    id,
    sourceId,
    rawUrl: mainParams.rawUrl,
    pageUrl: item.officialPageUrl || sourceUrl,
    cleanTitle: item.title || parsed.displayTitle || titleCandidate,
    originalTitle: item.rawTitle && !isCodeJunkTitle(item.rawTitle) && !isRandomCodeTitle(item.rawTitle)
      ? item.rawTitle
      : undefined,
    year: Number.isFinite(yearNum) && yearNum >= 1880 && yearNum <= 2100 ? yearNum : undefined,
    kind,
    season: item.seasonNumber ?? (kind === 'episode' ? parsed.seasonNumber : undefined),
    episode: item.episodeNumber ?? (kind === 'episode' ? parsed.episodeNumber : undefined),
    durationSeconds: item.duration > 0 ? item.duration : undefined,
    posterUrl: item.posterUrl && item.posterUrl.startsWith('https://') ? item.posterUrl : undefined,
    servers,
  };
}

export function internalItemToVideoItem(
  source: InternalSourceRecord,
  item: InternalSourceItem,
  mediaToken: string,
): VideoItem {
  const ordered = [...(item.servers || [])].sort((a, b) => Number(b.proven) - Number(a.proven));
  const primary = ordered[0];
  const primaryStreamUrl = primary && primary.kind !== 'page'
    ? buildPlayableProxyUrl(primary.url, mediaToken, primary.referer, primary.origin)
    : '';
  const alternatives: VideoSourceOption[] = ordered.slice(1)
    .filter((srv) => srv.kind !== 'page')
    .map((srv, idx) => ({
      videoKey: `${item.id}_alt_${idx + 1}`,
      source: 'website',
      channelId: source.id,
      channelName: source.title || source.host,
      posterUrl: item.posterUrl || '',
      streamUrl: buildPlayableProxyUrl(srv.url, mediaToken, srv.referer, srv.origin),
      duration: item.durationSeconds || 0,
      sizeBytes: 0,
    }));

  return {
    videoKey: item.id,
    source: 'website',
    title: item.cleanTitle,
    rawTitle: item.originalTitle || item.cleanTitle,
    posterSearchTitle: item.cleanTitle,
    channelId: source.id,
    channelName: source.title || source.host,
    posterUrl: item.posterUrl || '',
    streamUrl: primaryStreamUrl,
    duration: item.durationSeconds || 0,
    sizeBytes: 0,
    year: item.year ? String(item.year) : '',
    date: source.updatedAt || Date.now(),
    seriesTitle: item.kind === 'episode' || item.kind === 'series' ? item.cleanTitle : undefined,
    seasonNumber: item.season,
    episodeNumber: item.episode,
    provenVideo: Boolean(primary && primary.kind !== 'page' && primary.proven),
    officialPageUrl: item.pageUrl,
    alternatives: alternatives.length ? alternatives : undefined,
  };
}

function recordToWebSource(record: InternalSourceRecord, mediaToken: string): WebSource {
  const driveSnap = driveIndexSnapshot(record.url);
  return {
    id: record.id,
    title: record.title || record.host,
    url: record.url,
    host: record.host,
    sourceKind: record.sourceKind,
    openMode: record.openMode,
    items: record.items
      .filter((item) => !(item.durationSeconds && item.durationSeconds > 0 && item.durationSeconds < 120))
      .map((item) => internalItemToVideoItem(record, item, mediaToken)),
    driveIndex: driveSnap.entries,
    driveLinkCount: driveSnap.entries.length,
    linkCount: Math.max(driveSnap.entries.length, record.items.length),
    driveIndexUpdatedAt: record.lastScannedAt || record.updatedAt,
    driveIndexComplete: record.status === 'done',
    addedAt: record.addedAt,
    updatedAt: record.updatedAt,
  };
}

function scheduleRetry(uid: string, sourceId: string, mediaToken: string, delayMs: number): void {
  const key = `${uid}:${sourceId}`;
  if (retryTimers.has(key)) return;
  const timer = setTimeout(() => {
    retryTimers.delete(key);
    void runBackgroundScan(uid, sourceId, mediaToken, false);
  }, delayMs);
  timer.unref?.();
  retryTimers.set(key, timer);
}

export async function runBackgroundScan(
  uid: string,
  sourceId: string,
  mediaToken: string,
  force = false,
): Promise<InternalSourceRecord | null> {
  const record = getInternalSource(uid, sourceId);
  if (!record || record.openMode === 'external') return record;
  const lockKey = `${uid}:${sourceId}`;
  if (activeScans.has(lockKey)) return record;
  activeScans.add(lockKey);

  try {
    updateInternalSourceProgress(uid, sourceId, { status: 'scanning' });
    // Respeita prioridade do player: se um vídeo está tocando, espera folga curta.
    await waitForPlaybackIdleServer(uid, 4000);

    // Dispara indexação/materialização de Drive/páginas em paralelo sem bloquear a tela.
    void startDriveIndex(record.url, null, force);
    if (mediaToken) void startDriveMaterialize(record.url, mediaToken, force);

    const scanned = await scanWebSource(record.url, !force, mediaToken);
    const converted = (scanned.items || [])
      .map((item) => videoItemToInternalItem(record.id, record.url, item))
      .filter((entry): entry is InternalSourceItem => Boolean(entry));

    const mat = driveMaterializedSnapshot(record.url);
    const extraConverted = (mat.items || [])
      .map((item) => videoItemToInternalItem(record.id, record.url, item))
      .filter((entry): entry is InternalSourceItem => Boolean(entry));

    const done = Boolean(scanned.driveIndexComplete && mat.materializedComplete);
    const updated = updateInternalSourceProgress(
      uid,
      sourceId,
      {
        title: scanned.title && scanned.title !== record.host ? scanned.title : record.title,
        status: done ? 'done' : 'scanning',
        pagesVisited: record.pagesVisited + 1,
        cursor: record.cursor + converted.length + extraConverted.length,
        lastScannedAt: Date.now(),
        errorCount: 0,
        retryAfter: 0,
      },
      [...converted, ...extraConverted],
    );
    if (!done && mediaToken) {
      scheduleRetry(uid, sourceId, mediaToken, 12000);
    }
    return updated;
  } catch {
    // Nunca apaga itens bons nem mostra falha definitiva: reagenda tentativa suave.
    const errCount = (record.errorCount || 0) + 1;
    const waitMs = Math.min(120_000, 8_000 * Math.pow(2, Math.min(errCount - 1, 4)));
    updateInternalSourceProgress(uid, sourceId, {
      status: 'scanning',
      errorCount: errCount,
      retryAfter: Date.now() + waitMs,
    });
    if (mediaToken) scheduleRetry(uid, sourceId, mediaToken, waitMs);
    return getInternalSource(uid, sourceId);
  } finally {
    activeScans.delete(lockKey);
  }
}

// POST /api/internal-source/add
// Salva imediatamente e retorna a fonte criada antes de concluir a varredura.
export async function handleInternalSourceAdd(
  req: Request,
  res: Response,
  uid: string,
  mediaToken: string,
): Promise<void> {
  const body = (req.body || {}) as { url?: unknown; title?: unknown };
  const rawInput = typeof body.url === 'string' ? body.url.trim() : '';
  const customTitle = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : '';
  if (!rawInput) {
    res.status(400).json({ ok: false, error: 'Cole um endereço válido.' });
    return;
  }

  // Aceita link com ou sem https:// e nunca rejeita fonte ao adicionar.
  const withProto = /^https?:\/\//i.test(rawInput) ? rawInput : `https://${rawInput}`;
  let shell: WebSource;
  try {
    const parsed = parsePublicUrl(withProto);
    const { host, sourceId } = sourceIdentity(parsed.toString());
    shell = {
      id: sourceId,
      title: customTitle || host,
      url: parsed.toString(),
      host,
      sourceKind: /\.pdf(?:[?#]|$)/i.test(parsed.pathname) ? 'pdf' : 'website',
      openMode: 'internal',
      items: [],
      driveIndex: [],
      driveLinkCount: 0,
      linkCount: 0,
      addedAt: Date.now(),
      updatedAt: Date.now(),
    };
  } catch {
    shell = placeholderWebSource(withProto, customTitle, 'website', 'internal');
  }

  const record = upsertInternalSource(uid, {
    id: shell.id,
    url: shell.url,
    host: shell.host,
    title: shell.title,
    openMode: 'internal',
    sourceKind: shell.sourceKind || 'website',
    status: 'scanning',
  });

  // Dispara varredura em segundo plano sem travar a resposta de adição.
  setImmediate(() => {
    void runBackgroundScan(uid, record.id, mediaToken, false);
  });

  res.json({
    ok: true,
    scanning: true,
    source: recordToWebSource(record, mediaToken),
    progress: {
      status: record.status,
      pagesVisited: record.pagesVisited,
      itemCount: record.items.length,
    },
  });
}

// POST /api/internal-source/scan
// Varre/continua em segundo plano, salvando progresso e resultados parciais.
export async function handleInternalSourceScan(
  req: Request,
  res: Response,
  uid: string,
  mediaToken: string,
): Promise<void> {
  const body = (req.body || {}) as {
    sourceId?: unknown;
    url?: unknown;
    force?: unknown;
    waitMs?: unknown;
  };
  let sourceId = typeof body.sourceId === 'string' ? body.sourceId.trim() : '';
  const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
  if (!sourceId && rawUrl) {
    try {
      const parsed = parsePublicUrl(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
      sourceId = sourceIdentity(parsed.toString()).sourceId;
      if (!getInternalSource(uid, sourceId)) {
        const host = parsed.hostname.replace(/^www\./, '');
        upsertInternalSource(uid, {
          id: sourceId,
          url: parsed.toString(),
          host,
          title: host,
          openMode: 'internal',
          status: 'scanning',
        });
      }
    } catch {
      const shell = placeholderWebSource(rawUrl, '', 'website', 'internal');
      sourceId = shell.id;
      upsertInternalSource(uid, {
        id: shell.id,
        url: shell.url,
        host: shell.host,
        title: shell.title,
        openMode: 'internal',
        status: 'scanning',
      });
    }
  }
  const record = sourceId ? getInternalSource(uid, sourceId) : null;
  if (!record) {
    res.json({ ok: true, scanning: false, items: [], progress: { status: 'idle', pagesVisited: 0, itemCount: 0 } });
    return;
  }

  const waitMs = Math.min(12000, Math.max(0, Number(body.waitMs ?? 3000)));
  const scanPromise = runBackgroundScan(uid, record.id, mediaToken, body.force === true);
  if (waitMs > 0) {
    await Promise.race([
      scanPromise,
      new Promise<void>((resolve) => setTimeout(resolve, waitMs)),
    ]);
  }
  const latest = getInternalSource(uid, record.id) || record;
  res.json({
    ok: true,
    scanning: latest.status === 'scanning' || activeScans.has(`${uid}:${record.id}`),
    source: recordToWebSource(latest, mediaToken),
    progress: {
      status: latest.status,
      pagesVisited: latest.pagesVisited,
      itemCount: latest.items.length,
      cursor: latest.cursor,
      lastScannedAt: latest.lastScannedAt,
    },
  });
}

// POST /api/internal-source/search-title
// Busca um título específico em todas as fontes internas do usuário.
export async function handleInternalSourceSearchTitle(
  req: Request,
  res: Response,
  uid: string,
  mediaToken: string,
): Promise<void> {
  const body = (req.body || {}) as {
    title?: unknown;
    terms?: unknown;
    sources?: unknown;
  };
  const terms: string[] = [];
  if (typeof body.title === 'string' && body.title.trim()) terms.push(body.title.trim());
  if (Array.isArray(body.terms)) {
    for (const entry of body.terms) {
      if (typeof entry === 'string' && entry.trim()) terms.push(entry.trim());
    }
  }
  if (!terms.length) {
    res.json({ ok: true, items: [], internalItems: [] });
    return;
  }

  // 1) Busca imediata nos itens já persistidos no sourceStore.
  const storedMatches = searchInternalItemsByTerms(uid, terms);
  const storedVideoItems = storedMatches.map((item) => {
    const src = getInternalSource(uid, item.sourceId);
    return src ? internalItemToVideoItem(src, item, mediaToken) : null;
  }).filter((v): v is VideoItem => Boolean(v));

  // 2) Complementa com busca viva nas fontes internas conhecidas.
  const candidateUrls = new Set<string>();
  for (const src of listInternalSources(uid)) {
    if (src.openMode === 'internal') candidateUrls.add(src.url);
  }
  if (Array.isArray(body.sources)) {
    for (const entry of body.sources) {
      if (typeof entry === 'string' && entry.trim()) candidateUrls.add(entry.trim());
      else if (entry && typeof entry === 'object') {
        const obj = entry as { url?: unknown; openMode?: unknown; intent?: unknown };
        if (obj.openMode === 'external' || obj.intent === 'external') continue;
        if (typeof obj.url === 'string' && obj.url.trim()) candidateUrls.add(obj.url.trim());
      }
    }
  }

  const liveLists = await Promise.all(
    [...candidateUrls].map((url) => findInWebSource(url, terms, mediaToken).catch(() => [] as VideoItem[])),
  );
  const liveItems = liveLists.flat().filter(isRealSourceWork);

  // Salva descobertas novas no sourceStore sem apagar nada.
  for (const item of liveItems) {
    const src = getInternalSource(uid, item.channelId);
    if (!src) continue;
    const converted = videoItemToInternalItem(src.id, src.url, item);
    if (converted) updateInternalSourceProgress(uid, src.id, {}, [converted]);
  }

  const seen = new Set<string>();
  const merged = [...storedVideoItems, ...liveItems].filter((item) => {
    if (seen.has(item.videoKey)) return false;
    seen.add(item.videoKey);
    return true;
  });

  res.json({
    ok: true,
    items: merged,
    internalItems: storedMatches,
  });
}

// GET /api/internal-source/items
// Lista paginada dos itens encontrados, com busca interna.
export function handleInternalSourceItems(
  req: Request,
  res: Response,
  uid: string,
  mediaToken: string,
): void {
  const sourceId = typeof req.query.sourceId === 'string' ? req.query.sourceId.trim() : undefined;
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const page = Number.parseInt(String(req.query.page || '1'), 10) || 1;
  const pageSize = Number.parseInt(String(req.query.pageSize || '60'), 10) || 60;
  const result = queryInternalSourceItems(uid, { sourceId, q, page, pageSize });
  const videoItems = result.items.map((item) => {
    const src = getInternalSource(uid, item.sourceId);
    return src ? internalItemToVideoItem(src, item, mediaToken) : null;
  }).filter((v): v is VideoItem => Boolean(v));
  res.json({
    ok: true,
    items: result.items,
    videoItems,
    total: result.total,
    page: result.page,
    pageSize: result.pageSize,
    hasMore: result.hasMore,
  });
}

// GET ou POST /api/internal-source/resolve
// Resolve o item escolhido até virar vídeo tocável, provando servidores
// alternativos em paralelo e elegendo automaticamente o primeiro válido.
export async function handleInternalSourceResolve(
  req: Request,
  res: Response,
  uid: string,
  mediaToken: string,
): Promise<void> {
  const input = (req.method === 'GET' ? req.query : req.body || {}) as {
    itemId?: unknown;
    sourceId?: unknown;
    url?: unknown;
    referer?: unknown;
    origin?: unknown;
  };
  const itemId = typeof input.itemId === 'string' ? input.itemId.trim() : '';
  const rawUrl = typeof input.url === 'string' ? input.url.trim() : '';
  const referer = typeof input.referer === 'string' ? input.referer.trim() : '';
  const origin = typeof input.origin === 'string' ? input.origin.trim() : '';

  const found = itemId ? findInternalItemById(uid, itemId) : null;
  const candidates: InternalSourceServer[] = found
    ? [...found.item.servers]
    : rawUrl
      ? [{ url: rawUrl, kind: serverKindForUrl(rawUrl), referer: referer || undefined, origin: origin || undefined, proven: false }]
      : [];

  if (!candidates.length) {
    res.json({ ok: true, resolved: false, streamUrl: '', servers: [] });
    return;
  }

  // Testa alternativas em paralelo via HEAD/Range/manifesto curto.
  const ordered = await orderServerAlternatives(
    candidates.map((srv, idx) => ({
      url: srv.url,
      refererUrl: srv.referer,
      originUrl: srv.origin,
      serverIndex: idx + 1,
      server: srv,
    })),
    async (opt) => {
      if (opt.server.kind === 'embed') return { valid: true, reason: 'ok' as const };
      if (opt.server.kind === 'page') return { valid: false, reason: 'html' as const };
      return probeWebStream(opt.url, opt.refererUrl || '', opt.originUrl || '');
    },
  );

  const now = Date.now();
  const updatedServers: InternalSourceServer[] = ordered.map((entry) => ({
    ...entry.server,
    proven: Boolean(entry.probe.valid),
    lastCheckedAt: now,
  }));

  if (found) {
    updateInternalSourceProgress(uid, found.source.id, {}, [{
      ...found.item,
      servers: updatedServers,
    }]);
  }

  const chosen = updatedServers.find((srv) => srv.proven && srv.kind !== 'page')
    || updatedServers.find((srv) => srv.kind !== 'page')
    || updatedServers[0];
  const streamUrl = chosen && chosen.kind !== 'page'
    ? buildPlayableProxyUrl(chosen.url, mediaToken, chosen.referer, chosen.origin)
    : '';
  const alternatives = updatedServers
    .filter((srv) => srv !== chosen && srv.kind !== 'page')
    .map((srv, idx) => ({
      url: srv.url,
      kind: srv.kind,
      proven: srv.proven,
      streamUrl: buildPlayableProxyUrl(srv.url, mediaToken, srv.referer, srv.origin),
      index: idx + 1,
    }));

  res.json({
    ok: true,
    resolved: Boolean(streamUrl),
    streamUrl,
    kind: chosen?.kind || 'page',
    proven: Boolean(chosen?.proven),
    servers: updatedServers,
    alternatives,
  });
}
