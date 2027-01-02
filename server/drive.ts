import type { Request, Response } from 'express';
import { Readable } from 'stream';
import { streamFfmpegWithRetry } from './ffmpegRetry.js';
import { cleanSeriesName, cleanWorkTitle, normalizeSeriesKey, parseCleanMediaTitle, parseExplicitEpisodeMetadata } from '../shared/titleParser.js';
import { mimeForExtension, needsTranscodeForIphone } from '../shared/playbackFormat.js';
import type { TelegramSourceKind, VideoItem } from '../shared/types.js';
import { hasNonVideoExtension, hasVideoExtension, isCodeJunkTitle, isRandomCodeTitle, isRealSourceWork, isWorkTitle } from '../shared/workFilter.js';

// Fonte Google Drive: links publicos (qualquer pessoa com o link) postados
// nos canais do Telegram que a pessoa segue. Sem login no Drive e sem chave:
// pasta publica lista pelo embeddedfolderview, arquivo publico toca pelo
// uc?export=download com Range repassado (streaming, nao baixa tudo).

export interface DriveLink {
  kind: 'file' | 'folder';
  id: string;
  // Título que estava junto deste link na mensagem (antes dele ou no
  // texto clicável). Cada link guarda o seu; nunca o do vizinho.
  title?: string;
}

const FILE_ID_RE = /^[A-Za-z0-9_-]{10,128}$/;
export function isDriveId(id: string): boolean { return FILE_ID_RE.test(id); }

export function extractDriveLinks(text: string): DriveLink[] {
  if (!text) return [];
  // PDF/site costuma trazer o link codificado, escapado ou dentro de um
  // redirecionador do Google. Desfaz só a codificação; o id continua sendo
  // validado antes de qualquer uso.
  let decoded = String(text)
    .replace(/&amp;/gi, '&').replace(/&#38;/g, '&')
    .replace(/\\u0026/gi, '&').replace(/\\\//g, '/');
  for (let i = 0; i < 2; i++) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch { break; }
  }
  const out: DriveLink[] = [];
  const seen = new Set<string>();
  const push = (kind: DriveLink['kind'], id?: string) => {
    if (!id || !isDriveId(id)) return;
    const key = `${kind}:${id}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind, id });
  };
  const patterns: Array<[RegExp, DriveLink['kind']]> = [
    [/(?:drive|docs)\.google\.com\/(?:file|document|presentation|spreadsheets|drawings)\/d\/([A-Za-z0-9_-]+)/gi, 'file'],
    [/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]+)/gi, 'folder'],
    [/drive\.google\.com\/embeddedfolderview\?[^ \n"'<>]*\bid=([A-Za-z0-9_-]+)/gi, 'folder'],
    [/(?:drive|docs)\.google\.com\/(?:open|uc|thumbnail|viewerng\/viewer)\?[^ \n"'<>]*\bid=([A-Za-z0-9_-]+)/gi, 'file'],
    [/drive\.usercontent\.google\.com\/download\?[^ \n"'<>]*\bid=([A-Za-z0-9_-]+)/gi, 'file'],
    [/drive\.google\.com\/drive\/(?:u\/\d+\/)?(?:my-drive|shared-with-me|recent|starred)\?[^ \n"'<>]*\bid=([A-Za-z0-9_-]+)/gi, 'folder'],
  ];
  for (const [re, kind] of patterns) {
    for (const m of decoded.matchAll(re)) push(kind, m[1]);
  }
  return out;
}

export function isGoogleDriveHost(hostname: string): boolean {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return host === 'drive.google.com' || host === 'docs.google.com'
    || host === 'drive.usercontent.google.com';
}

const VIDEO_EXT_RE = /\.(mp4|mkv|webm|mov|m4v|avi|flv|wmv|ts|m2ts|mts|m2v|mpg|mpeg|mp4v|ogv|3gp|3gpp|3g2|asf|divx|vob|rm|rmvb|f4v|qt)$/i;
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

interface DriveEntry { id: string; name: string; isFolder: boolean }
const folderCache = new Map<string, { entries: DriveEntry[]; at: number }>();
const fileNameCache = new Map<string, { name: string; at: number }>();
const CACHE_TTL_MS = 30 * 60 * 1000;
const FILE_NAME_TTL_MS = 24 * 60 * 60 * 1000; // nome de arquivo nao muda

function decodeHtml(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

async function fetchText(url: string, timeoutMs = 8000): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: ctrl.signal, redirect: 'follow' });
    if (!res.ok) return '';
    return await res.text();
  } catch { return ''; } finally { clearTimeout(timer); }
}

// Pasta publica: embeddedfolderview lista os itens sem login/chave.
const folderInFlight = new Map<string, Promise<DriveEntry[]>>();
export async function listDriveFolder(folderId: string, depth = 0): Promise<DriveEntry[]> {
  const cached = folderCache.get(folderId);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.entries;
  const existing = folderInFlight.get(folderId);
  if (existing) return cached ? cached.entries : existing;
  const promise = listDriveFolderFresh(folderId, depth);
  folderInFlight.set(folderId, promise);
  void promise.finally(() => folderInFlight.delete(folderId));
  // Velho mas presente: devolve ja e atualiza atras.
  return cached ? cached.entries : promise;
}

async function listDriveFolderFresh(folderId: string, depth = 0): Promise<DriveEntry[]> {
  const html = await fetchText(`https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}#list`);
  const entries: DriveEntry[] = [];
  const seen = new Set<string>();
  // Cada item: <div class="flip-entry" id="entry-ID"> ... flip-entry-title">Nome</div>
  for (const m of html.matchAll(/id="entry-([A-Za-z0-9_-]+)"[\s\S]{0,1200}?flip-entry-title">([^<]+)</g)) {
    const id = m[1];
    if (seen.has(id) || !isDriveId(id)) continue;
    seen.add(id);
    const block = m[0];
    entries.push({ id, name: decodeHtml(m[2].trim()), isFolder: /folder|pasta/i.test(block.slice(0, 400)) && !VIDEO_EXT_RE.test(m[2]) });
  }
  if (!entries.length) {
    // Markup alternativo da listagem: âncora para arquivo/pasta com o
    // nome perto. Sem isso pasta pública virava "sem vídeos".
    for (const m of html.matchAll(/href="https:\/\/(?:drive|docs)\.google\.com\/(?:file\/d\/|drive\/folders\/)([A-Za-z0-9_-]+)[^"]*"[^>]*>([\s\S]{0,300}?)<\//g)) {
      const id = m[1];
      if (seen.has(id) || !isDriveId(id)) continue;
      const name = decodeHtml(m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      if (!name) continue;
      seen.add(id);
      entries.push({ id, name, isFolder: m[0].includes('/drive/folders/') });
    }
  }
  // Lista vazia pode ser falha passageira/consentimento: não guarda por
  // 30 min como se a pasta estivesse vazia de verdade.
  folderCache.set(folderId, { entries, at: entries.length ? Date.now() : Date.now() - CACHE_TTL_MS + 20_000 });
  if (folderCache.size > 100000) folderCache.delete(folderCache.keys().next().value as string);
  void depth;
  return entries;
}

export async function getDriveFileName(fileId: string): Promise<string> {
  const cached = fileNameCache.get(fileId);
  if (cached && Date.now() - cached.at < FILE_NAME_TTL_MS) return cached.name;
  const html = await fetchText(`https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`);
  const og = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1]
    || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i)?.[1]
    || html.match(/"title"\s*:\s*"([^"]{2,300})"/)?.[1]
    || html.match(/<title>([^<]+)<\/title>/i)?.[1] || '';
  const name = decodeHtml(og).replace(/\s*-\s*Google Drive\s*$/i, '').trim();
  const generic = /^(google drive|drive|sign in|fazer login|entrar|request access|solicitar acesso|access denied|acesso negado|you need access|voce precisa de acesso|você precisa de acesso)$/i.test(name);
  // og:title código aleatório ("YYJÁÉ.mp4") nunca é nome: vale o título
  // antes do link; sem ele, o item some em vez de mostrar código.
  const codeName = Boolean(name) && (isCodeJunkTitle(name) || isRandomCodeTitle(name));
  // Nome vazio/genérico pode ser página de consentimento: tenta de novo
  // logo, não guarda por 24h como se o arquivo não tivesse nome. Código
  // é o nome real do arquivo e não muda: guarda vazio pelo TTL inteiro.
  fileNameCache.set(fileId, {
    name: generic || codeName ? '' : name,
    at: codeName || (name && !generic) ? Date.now() : Date.now() - FILE_NAME_TTL_MS + 20_000,
  });
  if (generic || codeName) return '';
  if (fileNameCache.size > 100000) fileNameCache.delete(fileNameCache.keys().next().value as string);
  return name;
}

// Download público do Drive com a página de confirmação resolvida.
// Usado para ler o PDF da fonte e para provar que um arquivo sem
// extensão é vídeo de verdade antes de ele aparecer no app.
const driveDownloadUrlCache = new Map<string, { url: string; at: number }>();

// Timeout só até os cabeçalhos. AbortSignal.timeout no fetch inteiro
// aborta o corpo no meio: vídeo do Drive morria aos 30s de stream e
// PDF grande aos 60s, mesmo com a rede perfeita.
async function fetchDriveHeaders(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<Awaited<ReturnType<typeof fetch>>> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      headers: { 'User-Agent': UA, ...headers },
      redirect: 'follow',
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}
async function fetchDriveDownload(fileId: string, headers: Record<string, string>, timeoutMs = 20000): Promise<Awaited<ReturnType<typeof fetch>> | null> {
  // URL confirmada fica em cache: cada Range do player não renegocia a
  // página de confirmação do Drive antes de começar a tocar.
  const cachedUrl = driveDownloadUrlCache.get(fileId);
  if (cachedUrl && Date.now() - cachedUrl.at < 30 * 60 * 1000) {
    try {
      const upstream = await fetchDriveHeaders(cachedUrl.url, headers, timeoutMs);
      if (!(upstream.headers.get('content-type') || '').includes('text/html')) return upstream;
      await upstream.body?.cancel().catch(() => undefined);
    } catch { /* renegocia abaixo */ }
    driveDownloadUrlCache.delete(fileId);
  }
  const first = `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}&confirm=t`;
  try {
    let upstream = await fetchDriveHeaders(first, headers, timeoutMs);
    const type = upstream.headers.get('content-type') || '';
    if (!type.includes('text/html')) {
      if (upstream.url.includes('drive.usercontent.google.com')) {
        driveDownloadUrlCache.set(fileId, { url: upstream.url, at: Date.now() });
      }
      return upstream;
    }
    const html = await Promise.race([
      upstream.text(),
      new Promise<string>((resolve) => setTimeout(() => resolve(''), timeoutMs)),
    ]);
    if (!html) {
      await upstream.body?.cancel().catch(() => undefined);
      return null;
    }
    const confirm = html.match(/confirm=([A-Za-z0-9_-]+)/)?.[1]
      || html.match(/name="confirm" value="([^"]+)"/)?.[1];
    const uuid = html.match(/name="uuid" value="([^"]+)"/)?.[1];
    if (!confirm) return null;
    const url = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=${encodeURIComponent(confirm)}${uuid ? `&uuid=${encodeURIComponent(uuid)}` : ''}`;
    upstream = await fetchDriveHeaders(url, headers, timeoutMs);
    if ((upstream.headers.get('content-type') || '').includes('text/html')) {
      await upstream.body?.cancel().catch(() => undefined);
      return null;
    }
    driveDownloadUrlCache.set(fileId, { url, at: Date.now() });
    return upstream;
  } catch {
    return null;
  }
}

export async function downloadDriveFileBuffer(fileId: string, maxBytes = 128 * 1024 * 1024): Promise<Buffer | null> {
  if (!isDriveId(fileId)) return null;
  const upstream = await fetchDriveDownload(fileId, {}, 60000);
  if (!upstream?.ok || !upstream.body) return null;
  const reader = upstream.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      chunks.push(chunk);
      total += chunk.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return Buffer.concat(chunks).subarray(0, maxBytes);
      }
    }
  } catch {
    return null;
  }
  return Buffer.concat(chunks);
}

function looksLikeVideoBytes(buf: Buffer): boolean {
  if (buf.length < 12) return false;
  if (buf.toString('ascii', 4, 8) === 'ftyp') return true; // mp4/mov/m4v
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return true; // mkv/webm
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'AVI ') return true;
  if (buf.toString('ascii', 0, 4) === 'OggS' || buf.toString('ascii', 0, 3) === 'FLV') return true;
  if (buf.toString('hex', 0, 16) === '3026b2758e66cf11a6d900aa0062ce6c') return true; // asf/wmv
  if (buf[0] === 0x47 && buf[188] === 0x47 && buf[376] === 0x47) return true; // mpeg-ts
  if (buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && (buf[3] === 0xba || buf[3] === 0xb3)) return true; // mpg
  return false;
}

const driveProbeCache = new Map<string, { video: boolean; at: number }>();
const driveProbeInFlight = new Map<string, Promise<boolean>>();
export async function probeDriveFileIsVideo(fileId: string): Promise<boolean> {
  if (!isDriveId(fileId)) return false;
  const cached = driveProbeCache.get(fileId);
  if (cached && Date.now() - cached.at < FILE_NAME_TTL_MS) return cached.video;
  const existing = driveProbeInFlight.get(fileId);
  if (existing) return existing;
  const promise = (async () => {
    const upstream = await fetchDriveDownload(fileId, { Range: 'bytes=0-65535' }, 12000);
    if (!upstream || (!upstream.ok && upstream.status !== 206) || !upstream.body) return false;
    const type = (upstream.headers.get('content-type') || '').toLowerCase();
    const reader = upstream.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      while (total < 65536) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(Buffer.from(value));
        total += value.length;
      }
    } catch { /* prova parcial ainda vale */ }
    await reader.cancel().catch(() => undefined);
    const head = Buffer.concat(chunks);
    return type.startsWith('video/') || looksLikeVideoBytes(head);
  })().then((video) => {
    driveProbeCache.set(fileId, { video, at: video ? Date.now() : Date.now() - FILE_NAME_TTL_MS + 30_000 });
    if (driveProbeCache.size > 100000) driveProbeCache.delete(driveProbeCache.keys().next().value as string);
    return video;
  }).finally(() => driveProbeInFlight.delete(fileId));
  driveProbeInFlight.set(fileId, promise);
  return promise;
}

// Pasta "Show (2020) Dublado Temporada 2": serie "Show", temporada 2.
// Dublado/qualidade nunca entram no nome nem na identidade da serie.
function cleanFolderSeriesName(name: string): { title: string; season?: number; year: string; audioType?: VideoItem['audioType'] } {
  const clean = cleanSeriesName(name);
  return { title: clean.title, season: clean.seasonNumber, year: clean.year, audioType: clean.audioType };
}

function driveVideoItem(args: {
  fileId: string; fileName: string; captionTitle: string; caption: string;
  channelId: string; channelName: string; mediaToken: string; date: number; messageId: number;
  telegramKind?: TelegramSourceKind;
  documentLink?: boolean;
  folderId?: string; folderName?: string; folderSeason?: number; folderIndex?: number;
  // Pasta já decidida por quem listou: 'series' = pasta de episódios;
  // 'film' = pasta com um vídeo só (filme, nunca série de um episódio),
  // com o nome da pasta só como título de reserva daquele filme.
  folderMode?: 'series' | 'film';
  folderFallbackTitle?: string;
}): VideoItem {
  // Isolamento por link: só entram o nome deste arquivo e o título
  // deste link (captionTitle/own caption de link único). Caption com
  // vários links, contexto da página e nome do canal nunca emprestam
  // série/episódio para este arquivo.
  const captionClean = cleanWorkTitle(args.captionTitle);
  const fileClean = cleanWorkTitle(args.fileName);
  const captionIsWork = isWorkTitle(captionClean);
  const fileIsWork = isWorkTitle(fileClean);
  const folder = args.folderName ? cleanFolderSeriesName(args.folderName) : null;
  const folderTitle = folder && isWorkTitle(folder.title) ? folder.title : '';
  const fallbackClean = cleanWorkTitle(args.folderFallbackTitle || '');
  const fallbackIsWork = isWorkTitle(fallbackClean);
  const folderSeries = args.folderMode === 'series' && Boolean(folderTitle);

  // Episódio de arquivo individual só com marcador explícito no próprio
  // nome ou no título daquele link. Número/ano/Parte no nome é filme.
  const explicitFile = parseExplicitEpisodeMetadata(args.fileName);
  const explicitCaption = parseExplicitEpisodeMetadata(
    `${args.captionTitle}\n${args.caption === args.captionTitle ? '' : args.caption}`,
  );
  const explicitFolder = parseExplicitEpisodeMetadata(args.folderFallbackTitle || args.folderName || '');
  const explicit = explicitFile.episodeNumber !== undefined ? explicitFile
    : explicitCaption.episodeNumber !== undefined ? explicitCaption
    : explicitFolder.episodeNumber !== undefined ? explicitFolder : {};
  const bareMatch = args.fileName.replace(VIDEO_EXT_RE, '')
    .match(/(?:^|[\s._\-–—#])0*(\d{1,4})\s*$/);
  const bareNumber = bareMatch ? Number.parseInt(bareMatch[1], 10) : undefined;
  const bareEpisode = bareNumber && bareNumber <= 400
    && !(bareNumber >= 1900 && bareNumber <= 2099) ? bareNumber : undefined;
  const episodeNumber = folderSeries
    ? explicit.episodeNumber ?? bareEpisode ?? (args.folderIndex || 0) + 1
    : explicit.episodeNumber;
  // Temporada exata: marcador do arquivo (S02E01/T2 EP1) manda sobre a
  // pasta; arquivo so com EP1 herda a temporada da pasta; legenda do
  // link so entra se arquivo e pasta nao dizem a temporada.
  const seasonNumber = episodeNumber !== undefined
    ? (explicitFile.seasonExplicit ? explicitFile.seasonNumber : undefined)
      ?? (folderSeries ? args.folderSeason ?? folder?.season : undefined)
      ?? (explicit.seasonExplicit ? explicit.seasonNumber : undefined)
      ?? 1
    : undefined;

  const rawBase = (fileIsWork ? args.fileName
    : captionIsWork ? args.captionTitle
    : fallbackIsWork ? args.folderFallbackTitle || ''
    : '') || 'Filme';
  const parsed = parseCleanMediaTitle(rawBase, '', {
    explicitEpisodeOnly: true, ignoreContext: true,
  });
  const captionParsed = captionIsWork
    ? parseCleanMediaTitle(args.captionTitle, '', { explicitEpisodeOnly: true, ignoreContext: true })
    : null;
  // "Sereia Temporada 2" sem episódio: série temporada 2 mesmo assim.
  const seasonOnlySeries = episodeNumber === undefined && parsed.seriesTitle && parsed.seasonNumber !== undefined
    ? cleanWorkTitle(parsed.seriesTitle) : '';
  const seriesTitle = episodeNumber !== undefined
    ? (folderSeries ? folderTitle
      : cleanWorkTitle(explicit.seriesTitle || '')
        || (captionIsWork && captionClean !== cleanWorkTitle(`Episódio ${episodeNumber}`) ? captionClean : '')
        || (fileIsWork && !explicitFile.seriesTitle ? '' : fileClean))
    : seasonOnlySeries;
  const cleanSeriesTitle = seriesTitle && isWorkTitle(seriesTitle) ? seriesTitle : '';
  const title = cleanSeriesTitle && episodeNumber !== undefined ? cleanSeriesTitle
    : isWorkTitle(parsed.displayTitle) ? parsed.displayTitle
    : captionIsWork ? captionClean
    : fileIsWork ? fileClean
    : fallbackIsWork ? fallbackClean
    : episodeNumber !== undefined ? 'Série' : 'Filme';
  const fileNameIsCode = isCodeJunkTitle(args.fileName) || isRandomCodeTitle(args.fileName);
  const rawTitle = !fileNameIsCode && (fileIsWork || explicitFile.episodeNumber !== undefined)
    ? args.fileName
    : captionIsWork ? args.captionTitle
    : fallbackIsWork ? args.folderFallbackTitle || ''
    : '';
  const posterSearchTitle = cleanSeriesTitle
    || (isWorkTitle(title) ? title : '')
    || (captionIsWork ? captionClean : '')
    || (fileIsWork ? fileClean : '')
    || (fallbackIsWork ? fallbackClean : '')
    || undefined;
  const token = encodeURIComponent(args.mediaToken);
  const ext = args.fileName.match(VIDEO_EXT_RE)?.[1]?.toLowerCase() || 'mp4';
  return {
    videoKey: `drive_${args.fileId}`,
    source: 'drive',
    title,
    rawTitle,
    posterSearchTitle,
    description: captionIsWork ? args.captionTitle : '',
    channelId: args.channelId, // mesmo canal: ocultar o canal oculta o Drive dele
    channelName: args.channelName,
    channelPhotoUrl: `/api/telegram/channel-photo/${encodeURIComponent(args.channelId)}?mt=${token}`,
    posterUrl: `/api/drive/poster/${encodeURIComponent(args.fileId)}?mt=${token}`,
    // MKV/AVI/etc. do Drive o iPhone não toca direto: já nasce pela
    // rota de conversão, sem esperar erro nem ciclo de tentativas.
    streamUrl: `/api/drive/${needsTranscodeForIphone({ fileName: args.fileName }) ? 'transcode' : 'stream'}/${encodeURIComponent(args.fileId)}?mt=${token}`,
    duration: 0,
    sizeBytes: 0,
    year: parsed.year || captionParsed?.year || folder?.year || '',
    date: args.date,
    mimeType: mimeForExtension(ext),
    messageId: args.messageId,
    telegramKind: args.telegramKind,
    audioType: parsed.audioType || captionParsed?.audioType || folder?.audioType,
    // Sem episódio explícito (ou pasta de episódios) não há série:
    // nada de seriesTitle/Key/temporada herdados de pasta/canal/contexto.
    seriesTitle: cleanSeriesTitle && (episodeNumber !== undefined || seasonOnlySeries) ? cleanSeriesTitle : undefined,
    seriesKey: cleanSeriesTitle && (episodeNumber !== undefined || seasonOnlySeries) ? normalizeSeriesKey(cleanSeriesTitle) : undefined,
    seasonNumber: episodeNumber !== undefined
      ? seasonNumber
      : seasonOnlySeries ? parsed.seasonNumber : undefined,
    episodeNumber,
    episodeTitle: episodeNumber !== undefined ? explicit.episodeTitle || parsed.episodeTitle : undefined,
    // Pasta guardada com a temporada no nome ("Show Temporada 2") para
    // serie antiga reler a posicao certa sem buscar a fonte de novo.
    folderName: folderSeries ? (args.folderName || folderTitle) : undefined,
    isNovelinha: false,
    documentLink: args.documentLink || undefined,
  };
}

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

const GENERIC_FOLDER_RE =
  /^(videos?|filmes?|series?|séries?|drive|pasta|temporadas?|cat[aá]logo( de (filmes?|series?|séries?|videos?))?|cole[cç][aã]o( de (filmes?|series?|séries?|videos?))?|downloads?|arquivos?|para assistir|assistir)$/i;

// Resolve os links de uma mensagem em videos (arquivo = 1, pasta = videos de dentro).
// Cada link é lido individualmente: caption/contexto compartilhado com
// vários links nunca titula nem vira episódio de nenhum deles; só link
// único usa a caption inteira como título/contexto dele.
export async function driveItemsFromLinks(args: {
  links: DriveLink[]; caption: string; channelId: string; channelName: string;
  mediaToken: string; date: number; messageId: number; query?: string; maxItems?: number;
  telegramKind?: TelegramSourceKind;
  documentLink?: boolean;
}): Promise<VideoItem[]> {
  const max = args.maxItems ?? Number.POSITIVE_INFINITY;
  const singleLink = args.links.length === 1;
  const rawCaptionTitle = singleLink
    ? (args.caption || '').split(/\r?\n/)[0]?.trim()
      .replace(/https?:\/\/\S+/g, '').trim() || ''
    : '';
  const singleCaptionTitle = isCodeJunkTitle(rawCaptionTitle) || isRandomCodeTitle(rawCaptionTitle)
    ? '' : rawCaptionTitle;
  // Título próprio de cada link (mensagem com vários links, cada um com
  // o nome do filme antes dele); link único sem título próprio usa a
  // primeira linha da caption, como antes.
  const titleFor = (link: DriveLink): string => {
    const own = (link.title || '').trim();
    if (own && !isCodeJunkTitle(own) && !isRandomCodeTitle(own)) return own;
    return singleLink ? singleCaptionTitle : '';
  };
  const items: VideoItem[] = [];
  const seenFiles = new Set<string>();
  const q = args.query ? norm(args.query) : '';
  const accept = (name: string, title = '') => !q || norm(name).includes(q)
    || (title ? norm(title).includes(q) : false);

  interface FolderArg {
    id: string; name: string; season?: number; index: number;
    mode: 'series' | 'film'; fallbackTitle?: string;
  }
  const addFile = (fileId: string, fileName: string, useCaption: boolean, folder?: FolderArg, linkTitle = '') => {
    if (seenFiles.has(fileId) || items.length >= max) return;
    seenFiles.add(fileId);
    items.push(driveVideoItem({
      fileId, fileName,
      captionTitle: useCaption ? linkTitle : '',
      caption: useCaption ? (singleLink ? args.caption : linkTitle) : '',
      channelId: args.channelId, channelName: args.channelName,
      mediaToken: args.mediaToken, date: args.date, messageId: args.messageId,
      telegramKind: args.telegramKind,
      documentLink: args.documentLink,
      folderId: folder?.id, folderName: folder?.name,
      folderSeason: folder?.season, folderIndex: folder?.index,
      folderMode: folder?.mode, folderFallbackTitle: folder?.fallbackTitle,
    }));
  };

  const resolveFolder = async (link: DriveLink) => {
    const captionTitle = titleFor(link);
    // Pasta e subpastas: coleta todos os vídeos primeiro (subpastas em
    // paralelo, sem extensão só com prova) e só então decide se é pasta
    // de episódios ou filme(s) solto(s). Um vídeo só nunca vira série.
    const [rootName, rootEntries] = await Promise.all([
      getDriveFileName(link.id).catch(() => ''),
      listDriveFolder(link.id).catch(() => [] as DriveEntry[]),
    ]);
    const rootClean = cleanFolderSeriesName(rootName);
    const genericRoot = !rootClean.title || GENERIC_FOLDER_RE.test(rootClean.title);
    const rootSeries = genericRoot ? captionTitle : rootName;
    interface QueueItem { entry: DriveEntry; depth: number; season?: number; seriesName: string }
    interface Collected { fileId: string; fileName: string; season?: number; seriesName: string }
    const collected: Collected[] = [];
    let queue: QueueItem[] = rootEntries
      .map((entry) => ({ entry, depth: 0, season: rootClean.season, seriesName: rootSeries }));
    const seenFolders = new Set<string>([link.id]);
    while (queue.length) {
      const level = queue;
      queue = [];
      const unknown: QueueItem[] = [];
      const subfolders: QueueItem[] = [];
      for (const job of level) {
        const { entry, season, seriesName } = job;
        if (hasVideoExtension(entry.name)) {
          if (accept(entry.name, captionTitle) || (seriesName && accept(seriesName, captionTitle))) {
            collected.push({ fileId: entry.id, fileName: entry.name, season, seriesName });
          }
        } else if (hasNonVideoExtension(entry.name)) {
          continue; // PDF/foto/áudio/zip dentro da pasta nunca vira obra
        } else if (entry.isFolder || !/\.[a-z0-9]{2,8}$/i.test(entry.name)) {
          // Sem extensão pode ser subpasta OU episódio sem extensão.
          // A listagem decide: se listar, é pasta; se não listar, prova
          // o começo do arquivo antes de mostrar.
          if (!seenFolders.has(entry.id)) subfolders.push(job);
          unknown.push(job);
        } else {
          unknown.push(job); // extensão desconhecida: só com prova
        }
      }
      const listed = await Promise.all(subfolders.map(async (job) => {
        if (seenFolders.has(job.entry.id)) return { job, inner: [] as DriveEntry[] };
        seenFolders.add(job.entry.id);
        return { job, inner: await listDriveFolder(job.entry.id).catch(() => [] as DriveEntry[]) };
      }));
      const listedIds = new Set<string>();
      for (const { job, inner } of listed) {
        if (!inner.length) continue;
        listedIds.add(job.entry.id);
        const sub = cleanFolderSeriesName(job.entry.name);
        const subGeneric = !sub.title || GENERIC_FOLDER_RE.test(sub.title);
        const nextSeries = subGeneric ? job.seriesName
          : (!job.seriesName || (genericRoot && job.depth === 0) ? job.entry.name : job.seriesName);
        queue.push(...inner.map((e) => ({
          entry: e, depth: job.depth + 1, season: sub.season ?? job.season, seriesName: nextSeries,
        })));
      }
      const toProbe = unknown.filter((job) => !listedIds.has(job.entry.id));
      for (let i = 0; i < toProbe.length; i += 8) {
        const batch = toProbe.slice(i, i + 8);
        const proofs = await Promise.all(batch.map((job) => probeDriveFileIsVideo(job.entry.id).catch(() => false)));
        batch.forEach((job, j) => {
          if (!proofs[j]) return;
          const { entry, season, seriesName } = job;
          if (!(accept(entry.name, captionTitle) || (seriesName && accept(seriesName, captionTitle)))) return;
          collected.push({
            fileId: entry.id,
            fileName: /\.[a-z0-9]{2,8}$/i.test(entry.name) ? entry.name : `${entry.name}.mp4`,
            season, seriesName,
          });
        });
      }
    }
    if (!collected.length) return;
    // Pasta coleção com filmes nomeados diferentes não vira série de
    // episódios: série só com evidência (marcador de episódio, nome
    // genérico/numerado, mesmo título-base da pasta ou temporada no
    // nome da pasta/caption). Decisão por grupo série+temporada, para
    // subpasta de temporada não arrastar a coleção inteira.
    const episodeNumberOf = (fileName: string): number | undefined => {
      const explicit = parseExplicitEpisodeMetadata(fileName).episodeNumber;
      if (explicit !== undefined) return explicit;
      const bare = fileName.replace(VIDEO_EXT_RE, '')
        .match(/(?:^|[\s._\-–—#])0*(\d{1,4})\s*$/);
      const n = bare ? Number.parseInt(bare[1], 10) : NaN;
      return Number.isFinite(n) && n > 0 && n <= 400 && !(n >= 1900 && n <= 2099)
        ? n : undefined;
    };
    const natural = (a: string, b: string) =>
      a.localeCompare(b, 'pt-BR', { numeric: true, sensitivity: 'base' });
    // Episódios ordenados por temporada, número e nome natural
    // ("Episódio 2" antes de "Episódio 10"), nunca na ordem da listagem.
    const seasonOf = (entry: Collected): number => {
      const explicit = parseExplicitEpisodeMetadata(entry.fileName);
      return (explicit.seasonExplicit ? explicit.seasonNumber : undefined) ?? entry.season ?? 1;
    };
    collected.sort((a, b) =>
      natural(cleanFolderSeriesName(a.seriesName).title, cleanFolderSeriesName(b.seriesName).title)
      || seasonOf(a) - seasonOf(b)
      || (episodeNumberOf(a.fileName) ?? Number.MAX_SAFE_INTEGER)
        - (episodeNumberOf(b.fileName) ?? Number.MAX_SAFE_INTEGER)
      || natural(a.fileName, b.fileName));
    const groupKeyOf = (entry: Collected) =>
      `${normalizeSeriesKey(entry.seriesName)}:${seasonOf(entry)}`;
    const groups = new Map<string, Collected[]>();
    for (const entry of collected) {
      const key = groupKeyOf(entry);
      const list = groups.get(key) || [];
      list.push(entry);
      groups.set(key, list);
    }
    const seriesGroups = new Set<string>();
    for (const [key, list] of groups) {
      const seriesClean = cleanFolderSeriesName(list[0].seriesName);
      if (!isWorkTitle(seriesClean.title)) continue;
      const seasonMarked = seriesClean.season !== undefined || list[0].season !== undefined
        || /\b(?:temporada|season)\b/i.test(`${list[0].seriesName} ${captionTitle}`);
      const seriesKey = normalizeSeriesKey(seriesClean.title);
      let evidence = 0;
      for (const entry of list) {
        const explicit = parseExplicitEpisodeMetadata(entry.fileName);
        const fileClean = cleanWorkTitle(entry.fileName);
        const genericName = !isWorkTitle(fileClean)
          || /^(?:episodio|episode|capitulo|parte|part|ep|cap)\s*\d*$/i.test(
            fileClean.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
        const sameBase = Boolean(seriesKey)
          && (normalizeSeriesKey(fileClean) === seriesKey
            || normalizeSeriesKey(explicit.seriesTitle || '') === seriesKey
            || normalizeSeriesKey(fileClean).startsWith(`${seriesKey}_`));
        if (explicit.episodeNumber !== undefined || genericName || sameBase) evidence += 1;
      }
      const explicitAny = list.some((entry) =>
        parseExplicitEpisodeMetadata(entry.fileName).episodeNumber !== undefined)
        || parseExplicitEpisodeMetadata(rootName).episodeNumber !== undefined
        || parseExplicitEpisodeMetadata(captionTitle).episodeNumber !== undefined;
      // Um vídeo só nunca é série de um episódio, salvo episódio explícito
      // ou temporada marcada no nome ("Sereia Temporada 2").
      if (list.length === 1) {
        if (explicitAny || seasonMarked) seriesGroups.add(key);
      } else if (seasonMarked || evidence >= Math.ceil(list.length / 2)) {
        seriesGroups.add(key);
      }
    }
    const indexBySeason = new Map<string, number>();
    for (const entry of collected) {
      if (items.length >= max) break;
      const key = groupKeyOf(entry);
      if (seriesGroups.has(key)) {
        const index = indexBySeason.get(key) || 0;
        indexBySeason.set(key, index + 1);
        addFile(entry.fileId, entry.fileName, false, {
          id: link.id, name: entry.seriesName, season: entry.season, index, mode: 'series',
        }, captionTitle);
      } else {
        // Filme solto/coleção: nome do arquivo manda; nome da pasta ou
        // título do link só resgata arquivo código/genérico quando a
        // pasta tem um vídeo só (aí o título é daquele filme).
        const fallbackTitle = collected.length === 1
          ? (rootName && !genericRoot ? rootName : captionTitle)
          : '';
        addFile(entry.fileId, entry.fileName, collected.length === 1, {
          id: link.id, name: '', season: entry.season, index: 0, mode: 'film', fallbackTitle,
        }, captionTitle);
      }
    }
  };

  // Todos os links, sem corte. Arquivo só entra com prova de vídeo
  // (extensão ou começo do arquivo); link open?id que na verdade é
  // pasta resolve como pasta. Arquivos em paralelo, um por um isolados.
  const fileLinks = args.links.filter((l) => l.kind === 'file');
  const folderLinks = [...args.links.filter((l) => l.kind === 'folder')];
  for (let i = 0; i < fileLinks.length && items.length < max; i += 24) {
    const batch = fileLinks.slice(i, i + 24);
    const resolved = await Promise.all(batch.map(async (link) => {
      // Nome, prova de vídeo e listagem ao mesmo tempo: em série, cada
      // link do PDF/site esperava três idas ao Drive uma atrás da outra.
      const [name, video, inner] = await Promise.all([
        getDriveFileName(link.id).catch(() => ''),
        probeDriveFileIsVideo(link.id).catch(() => false),
        listDriveFolder(link.id).catch(() => [] as DriveEntry[]),
      ]);
      if (name && hasNonVideoExtension(name) && !video) return { link, name, video: false, folder: false };
      if (name && hasVideoExtension(name)) return { link, name, video: true, folder: false };
      return { link, name, video, folder: !video && inner.length > 0 };
    }));
    for (const { link, name, video, folder } of resolved) {
      if (folder) { folderLinks.push({ kind: 'folder', id: link.id, title: link.title }); continue; }
      if (!video) continue;
      const linkTitle = titleFor(link);
      const fileName = name && hasVideoExtension(name) ? name
        : `${linkTitle || name || 'Filme'}.mp4`;
      if (accept(fileName, linkTitle)) addFile(link.id, fileName, true, undefined, linkTitle);
    }
  }
  for (let i = 0; i < folderLinks.length && items.length < max; i += 4) {
    await Promise.all(folderLinks.slice(i, i + 16).map((link) => resolveFolder(link).catch(() => undefined)));
  }
  return items.filter(isRealSourceWork);
}

// Capa: miniatura publica do Drive, com cache no servidor e deduplicacao.
// w320 basta para o card (150px, retina) e baixa bem mais rapido.
const drivePosterCache = new Map<string, { data: Buffer; type: string }>();
const drivePosterInFlight = new Map<string, Promise<{ data: Buffer; type: string } | null>>();
async function fetchDrivePoster(fileId: string): Promise<{ data: Buffer; type: string } | null> {
  const hit = drivePosterCache.get(fileId);
  if (hit) { drivePosterCache.delete(fileId); drivePosterCache.set(fileId, hit); return hit; }
  const existing = drivePosterInFlight.get(fileId);
  if (existing) return existing;
  const promise = (async () => {
    // Retry no servidor em tamanhos diferentes: falha passageira do Drive
    // nao vira capa vazia no app.
    for (const [size, waitMs] of [['w320', 0], ['w400', 300], ['w200', 800]] as Array<[string, number]>) {
      if (waitMs) await new Promise((r) => setTimeout(r, waitMs));
      try {
        const upstream = await fetch(`https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=${size}`, {
          headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(4000),
        });
        const type = upstream.headers.get('content-type') || '';
        if (!upstream.ok || !type.startsWith('image/')) continue;
        const data = Buffer.from(await upstream.arrayBuffer());
        const looksImage = data.length > 200 &&
          ((data[0] === 0xff && data[1] === 0xd8) || (data[0] === 0x89 && data[1] === 0x50) ||
            (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP'));
        if (!looksImage) continue;
        const entry = { data, type };
        while (drivePosterCache.size >= 600) {
          const oldest = drivePosterCache.keys().next().value;
          if (!oldest) break;
          drivePosterCache.delete(oldest);
        }
        drivePosterCache.set(fileId, entry);
        return entry;
      } catch { /* tenta o proximo tamanho */ }
    }
    return null;
  })().finally(() => drivePosterInFlight.delete(fileId));
  drivePosterInFlight.set(fileId, promise);
  return promise;
}

export async function proxyDrivePoster(req: Request, res: Response, fileId: string): Promise<void> {
  const poster = await fetchDrivePoster(fileId);
  if (!poster) { res.status(404).end(); return; }
  res.setHeader('Content-Type', poster.type);
  res.setHeader('Cache-Control', 'private, max-age=2592000, immutable');
  res.send(poster.data);
  void req;
}

// Streaming: repassa Range pro download publico do Drive, sem baixar tudo.
// Começo do vídeo fica em cache no servidor: o pré-aquecimento ao abrir
// o detalhe enche esse cache e o play começa do cache, sem renegociar
// confirmação nem esperar o Drive de novo.
const driveHeadCache = new Map<string, { data: Buffer; total: number; type: string; at: number }>();
const DRIVE_HEAD_BYTES = 2 * 1024 * 1024;

export interface DriveRange { start: number; end: number; suffix?: number }
/** Range HTTP, inclusive sufixo "bytes=-500" (últimos 500 bytes). */
export function parseDriveRange(range: string, total = 0): DriveRange | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(range || '').trim());
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    return total > 0
      ? { start: Math.max(0, total - suffix), end: total - 1, suffix }
      : { start: 0, end: Number.POSITIVE_INFINITY, suffix };
  }
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : Number.POSITIVE_INFINITY;
  if (!Number.isFinite(start) || start < 0 || end < start) return null;
  return { start, end: total > 0 ? Math.min(end, total - 1) : end };
}

export async function streamDriveVideo(req: Request, res: Response, fileId: string): Promise<void> {
  const range = typeof req.headers.range === 'string' ? req.headers.range : '';
  const parsedRange = parseDriveRange(range);
  const rangeStart = parsedRange && !parsedRange.suffix ? parsedRange.start : 0;
  const rangeEnd = parsedRange && !parsedRange.suffix
    ? parsedRange.end : Number.POSITIVE_INFINITY;
  const head = driveHeadCache.get(fileId);
  if (head && Date.now() - head.at < 30 * 60 * 1000 && !parsedRange?.suffix
    && rangeStart < head.data.length && req.method !== 'HEAD') {
    const end = Math.min(rangeEnd, head.data.length - 1, head.total - 1);
    if (end >= rangeStart) {
      res.status(206);
      res.setHeader('Content-Type', head.type);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Range', `bytes ${rangeStart}-${end}/${head.total}`);
      res.setHeader('Content-Length', String(end - rangeStart + 1));
      res.setHeader('Cache-Control', 'private, max-age=1800');
      res.setHeader('X-Accel-Buffering', 'no');
      res.end(head.data.subarray(rangeStart, end + 1));
      return;
    }
  }
  const headers: Record<string, string> = {};
  if (range) headers.Range = range;
  try {
    const upstream = await fetchDriveDownload(fileId, headers, 30000);
    if (!upstream || (!upstream.ok && upstream.status !== 206)) {
      res.status(upstream?.status === 404 ? 404 : 502).json({ error: 'Vídeo do Drive indisponível.' });
      return;
    }
    const type = upstream.headers.get('content-type') || '';
    if (type.includes('text/html') || type.includes('application/json')) {
      await upstream.body?.cancel().catch(() => undefined);
      res.status(502).json({ error: 'Vídeo do Drive indisponível.' });
      return;
    }
    const contentType = type.startsWith('video/') ? type : 'video/mp4';
    // Sufixo bytes=-N: se o Drive ignorou o Range e mandou 200 com o
    // arquivo inteiro, entrega só os últimos N bytes com 206 correto,
    // em vez de servir o começo como se fosse o fim.
    if (parsedRange?.suffix && upstream.status === 200 && upstream.body
      && req.method !== 'HEAD') {
      const total = Number(upstream.headers.get('content-length')) || 0;
      if (total > 0) {
        const start = Math.max(0, total - parsedRange.suffix);
        res.status(206);
        res.setHeader('Content-Type', contentType);
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Content-Range', `bytes ${start}-${total - 1}/${total}`);
        res.setHeader('Content-Length', String(total - start));
        res.setHeader('Cache-Control', 'private, max-age=1800');
        res.setHeader('X-Accel-Buffering', 'no');
        let skipped = 0;
        const body = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
        res.on('close', () => { if (!res.writableFinished) body.destroy(); });
        body.on('error', () => { if (!res.writableEnded) res.end(); });
        body.on('data', (chunk: Buffer) => {
          if (skipped + chunk.length <= start) { skipped += chunk.length; return; }
          const piece = skipped < start ? chunk.subarray(start - skipped) : chunk;
          skipped += chunk.length;
          if (!res.write(piece)) {
            body.pause();
            res.once('drain', () => body.resume());
          }
        });
        body.on('end', () => { if (!res.writableEnded) res.end(); });
        return;
      }
    }
    if (parsedRange && !parsedRange.suffix && upstream.status === 200 && upstream.body && req.method !== 'HEAD') {
      const total = Number(upstream.headers.get('content-length')) || 0;
      if (total > rangeStart) {
        const end = Math.min(rangeEnd, total - 1);
        res.status(206);
        res.setHeader('Content-Type', contentType);
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Content-Range', `bytes ${rangeStart}-${end}/${total}`);
        res.setHeader('Content-Length', String(end - rangeStart + 1));
        res.setHeader('Cache-Control', 'private, max-age=1800');
        res.setHeader('X-Accel-Buffering', 'no');
        let skipped = 0; let sent = 0;
        const body = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
        res.on('close', () => { if (!res.writableFinished) body.destroy(); });
        body.on('error', () => { if (!res.writableEnded) res.end(); });
        body.on('data', (chunk: Buffer) => {
          let piece = chunk;
          if (skipped + piece.length <= rangeStart) { skipped += piece.length; return; }
          if (skipped < rangeStart) piece = piece.subarray(rangeStart - skipped);
          skipped += chunk.length;
          const room = end - rangeStart + 1 - sent;
          if (room <= 0) { body.destroy(); if (!res.writableEnded) res.end(); return; }
          if (piece.length > room) piece = piece.subarray(0, room);
          sent += piece.length;
          if (!res.write(piece)) { body.pause(); res.once('drain', () => body.resume()); }
          if (sent >= end - rangeStart + 1) { body.destroy(); if (!res.writableEnded) res.end(); }
        });
        body.on('end', () => { if (!res.writableEnded) res.end(); });
        return;
      }
    }
    res.status(upstream.status === 206 ? 206 : 200);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    for (const h of ['content-range', 'content-length']) {
      const v = upstream.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    res.setHeader('Cache-Control', 'private, max-age=1800');
    res.setHeader('X-Accel-Buffering', 'no');
    if (req.method === 'HEAD' || !upstream.body) {
      await upstream.body?.cancel().catch(() => undefined);
      res.end();
      return;
    }
    const contentRange = upstream.headers.get('content-range') || '';
    const total = Number(contentRange.split('/')[1])
      || Number(upstream.headers.get('content-length')) || 0;
    const capture = !parsedRange?.suffix && rangeStart === 0 && total > 0;
    const captured: Buffer[] = [];
    let capturedBytes = 0;
    const body = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
    res.on('close', () => { if (!res.writableFinished) body.destroy(); });
    body.on('error', () => { if (!res.writableEnded) res.end(); });
    body.on('data', (chunk: Buffer) => {
      if (capture && capturedBytes < DRIVE_HEAD_BYTES) {
        const piece = chunk.subarray(0, DRIVE_HEAD_BYTES - capturedBytes);
        captured.push(Buffer.from(piece));
        capturedBytes += piece.length;
        if (capturedBytes >= DRIVE_HEAD_BYTES) {
          while (driveHeadCache.size >= 24) {
            const oldest = driveHeadCache.keys().next().value;
            if (!oldest) break;
            driveHeadCache.delete(oldest);
          }
          driveHeadCache.set(fileId, {
            data: Buffer.concat(captured), total, type: contentType, at: Date.now(),
          });
        }
      }
    });
    body.pipe(res);
  } catch {
    if (!res.headersSent) res.status(502).json({ error: 'Vídeo do Drive indisponível.' });
    else if (!res.writableEnded) res.end();
  }
}

// Conversão do Drive para o iPhone: MKV/AVI/TS/etc. viram MP4
// H.264/AAC fragmentado, primeiro fragmento assim que o ffmpeg lê.
// A URL confirmada do download é resolvida no servidor; o cliente só
// vê a rota autenticada do YuCine.
async function resolveDriveDownloadUrl(fileId: string): Promise<string> {
  const upstream = await fetchDriveDownload(fileId, { Range: 'bytes=0-0' }, 20000);
  if (!upstream) return '';
  let url = upstream.url || '';
  if (url.includes('drive.google.com/uc') && !url.includes('confirm=')) url += `${url.includes('?')?'&':'?'}confirm=t`;
  await upstream.body?.cancel().catch(() => undefined);
  return url;
}

export async function transcodeDriveVideo(req: Request, res: Response, fileId: string): Promise<void> {
  const input = await resolveDriveDownloadUrl(fileId).catch(() => '');
  if (!input) {
    res.status(502).json({ error: 'Vídeo do Drive indisponível.' });
    return;
  }
  const startSec = Math.max(0, Number.parseFloat(String(req.query.start || '0')) || 0);
  const args = [
    '-hide_banner', '-loglevel', 'error',
    '-user_agent', UA,
    '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5',
    '-analyzeduration', '500000', '-probesize', '500000',
    '-seekable', '1',
    ...(startSec > 0 ? ['-ss', startSec.toFixed(2)] : []),
    '-i', input,
    '-sn', '-map', '0:v:0', '-map', '0:a:0?',
    '-vf', "scale=w='min(1920,iw)':h=-2",
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency',
    '-crf', '20', '-pix_fmt', 'yuv420p', '-profile:v', 'main', '-level', '4.1',
    '-c:a', 'aac', '-ac', '2', '-b:a', '160k',
    '-avoid_negative_ts', 'make_zero',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '500000',
    '-f', 'mp4', 'pipe:1',
  ];
  streamFfmpegWithRetry(res, args);
}
