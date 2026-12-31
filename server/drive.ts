import type { Request, Response } from 'express';
import { Readable } from 'stream';
import { cleanSeriesName, normalizeSeriesKey, parseCleanMediaTitle } from '../shared/titleParser.js';
import type { TelegramSourceKind, VideoItem } from '../shared/types.js';
import { hasNonVideoExtension, hasVideoExtension, isRealSourceWork, isWorkTitle } from '../shared/workFilter.js';

// Fonte Google Drive: links publicos (qualquer pessoa com o link) postados
// nos canais do Telegram que a pessoa segue. Sem login no Drive e sem chave:
// pasta publica lista pelo embeddedfolderview, arquivo publico toca pelo
// uc?export=download com Range repassado (streaming, nao baixa tudo).

export interface DriveLink {
  kind: 'file' | 'folder';
  id: string;
}

const FILE_ID_RE = /^[A-Za-z0-9_-]{10,128}$/;
export function isDriveId(id: string): boolean { return FILE_ID_RE.test(id); }

export function extractDriveLinks(text: string): DriveLink[] {
  if (!text) return [];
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
    [/(?:drive|docs)\.google\.com\/file\/d\/([A-Za-z0-9_-]+)/gi, 'file'],
    [/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]+)/gi, 'folder'],
    [/drive\.google\.com\/(?:open|uc|embeddedfolderview|thumbnail)\?[^ \n"'<>]*\bid=([A-Za-z0-9_-]+)/gi, 'file'],
    [/drive\.google\.com\/drive\/(?:u\/\d+\/)?(?:my-drive|shared-with-me|recent|starred)\?[^ \n"'<>]*\bid=([A-Za-z0-9_-]+)/gi, 'folder'],
  ];
  for (const [re, kind] of patterns) {
    for (const m of text.matchAll(re)) push(kind, m[1]);
  }
  return out;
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
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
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
  folderCache.set(folderId, { entries, at: Date.now() });
  if (folderCache.size > 100000) folderCache.delete(folderCache.keys().next().value as string);
  void depth;
  return entries;
}

export async function getDriveFileName(fileId: string): Promise<string> {
  const cached = fileNameCache.get(fileId);
  if (cached && Date.now() - cached.at < FILE_NAME_TTL_MS) return cached.name;
  const html = await fetchText(`https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`);
  const og = html.match(/<meta property="og:title" content="([^"]+)"/)?.[1]
    || html.match(/<title>([^<]+)<\/title>/)?.[1] || '';
  const name = decodeHtml(og).replace(/\s*-\s*Google Drive\s*$/i, '').trim();
  fileNameCache.set(fileId, { name, at: Date.now() });
  if (fileNameCache.size > 100000) fileNameCache.delete(fileNameCache.keys().next().value as string);
  return name;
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
  folderId?: string; folderName?: string; folderSeason?: number; folderIndex?: number;
}): VideoItem {
  const rawBase = (VIDEO_EXT_RE.test(args.fileName) ? args.fileName : (args.captionTitle && args.captionTitle.length >= 2 ? args.captionTitle : args.fileName)) || 'Vídeo do Drive';
  const parsed = parseCleanMediaTitle(rawBase, `${args.caption} ${args.fileName}`);
  // Pasta do Drive: nome da pasta e o nome da serie, arquivos sao episodios.
  const folder = args.folderName ? cleanFolderSeriesName(args.folderName) : null;
  const folderTitle = folder && folder.title.length >= 2 ? folder.title : '';
  const bareNumber = args.fileName.replace(VIDEO_EXT_RE, '').match(/(?:^|[\s._\-–—#])0*(\d{1,4})\s*$/);
  const episodeNumber = parsed.episodeNumber
    || (folderTitle && bareNumber ? Number.parseInt(bareNumber[1], 10) : undefined)
    || (folderTitle ? (args.folderIndex || 0) + 1 : undefined);
  const token = encodeURIComponent(args.mediaToken);
  const ext = args.fileName.match(VIDEO_EXT_RE)?.[1]?.toLowerCase() || 'mp4';
  return {
    videoKey: `drive_${args.fileId}`,
    source: 'drive',
    title: parsed.displayTitle,
    rawTitle: rawBase,
    description: '',
    channelId: args.channelId, // mesmo canal: ocultar o canal oculta o Drive dele
    channelName: args.channelName,
    channelPhotoUrl: `/api/telegram/channel-photo/${encodeURIComponent(args.channelId)}?mt=${token}`,
    posterUrl: `/api/drive/poster/${encodeURIComponent(args.fileId)}?mt=${token}`,
    streamUrl: `/api/drive/stream/${encodeURIComponent(args.fileId)}?mt=${token}`,
    duration: 0,
    sizeBytes: 0,
    year: parsed.year || folder?.year || '',
    date: args.date,
    mimeType: ext === 'webm' ? 'video/webm' : ext === 'mkv' ? 'video/x-matroska' : 'video/mp4',
    messageId: args.messageId,
    telegramKind: args.telegramKind || 'channel',
    audioType: parsed.audioType || folder?.audioType,
    seriesTitle: folderTitle || parsed.seriesTitle || (episodeNumber ? args.channelName : undefined),
    // Identidade pelo nome limpo: pastas de temporadas diferentes (e
    // copias em canais diferentes) sao a mesma serie, um card so.
    seriesKey: folderTitle ? normalizeSeriesKey(folderTitle) : parsed.seriesKey || (episodeNumber ? `canal_${args.channelId.replace(/[^a-zA-Z0-9_-]/g, '_')}` : undefined),
    seasonNumber: args.folderSeason || folder?.season || parsed.seasonNumber,
    episodeNumber,
    episodeTitle: parsed.episodeTitle,
    folderName: folderTitle || undefined,
    isNovelinha: false,
  };
}

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// Resolve os links de uma mensagem em videos (arquivo = 1, pasta = videos de dentro).
export async function driveItemsFromLinks(args: {
  links: DriveLink[]; caption: string; channelId: string; channelName: string;
  mediaToken: string; date: number; messageId: number; query?: string; maxItems?: number;
  telegramKind?: TelegramSourceKind;
}): Promise<VideoItem[]> {
  const max = args.maxItems ?? Number.POSITIVE_INFINITY;
  const captionTitle = (args.caption || '').split(/\r?\n/)[0]?.trim()
    .replace(/https?:\/\/\S+/g, '').trim() || '';
  const items: VideoItem[] = [];
  const seenFiles = new Set<string>();
  const q = args.query ? norm(args.query) : '';
  const accept = (name: string) => !q || norm(`${name} ${captionTitle}`).includes(q);

  const addFile = (fileId: string, fileName: string, useCaption: boolean,
    folder?: { id: string; name: string; season?: number; index: number }) => {
    if (seenFiles.has(fileId) || items.length >= max) return;
    seenFiles.add(fileId);
    items.push(driveVideoItem({
      fileId, fileName, captionTitle: useCaption ? captionTitle : '',
      caption: args.caption, channelId: args.channelId, channelName: args.channelName,
      mediaToken: args.mediaToken, date: args.date, messageId: args.messageId,
      telegramKind: args.telegramKind,
      folderId: folder?.id, folderName: folder?.name,
      folderSeason: folder?.season, folderIndex: folder?.index,
    }));
  };

  // Todos os links da mensagem, sem corte. Arquivos resolvem em paralelo.
  const fileLinks = args.links.filter((l) => l.kind === 'file');
  for (let i = 0; i < fileLinks.length && items.length < max; i += 16) {
    const batch = fileLinks.slice(i, i + 16);
    const names = await Promise.all(batch.map((l) => getDriveFileName(l.id).catch(() => '')));
    batch.forEach((link, j) => {
      const name = names[j];
      // Arquivo do Drive só entra com prova de vídeo: extensão de vídeo.
      // PDF/imagem/áudio/zip/genérico sem extensão fica fora, mesmo com
      // título bonito antes do link.
      if (!name || !hasVideoExtension(name)) return;
      if (accept(name)) addFile(link.id, name, true);
    });
  }
  for (const link of args.links.filter((l) => l.kind === 'folder')) {
    if (items.length >= max) break;
    try {
      // Pasta e subpastas (BFS): todos os videos, sem corte de subpastas.
      // Nome limpo da pasta = nome da serie ("Show Dublado Temporada 2"
      // vira "Show", temporada 2); subpastas de temporada, com ou sem o
      // nome da serie, entram na mesma serie.
      const rootName = await getDriveFileName(link.id).catch(() => '');
      const rootClean = cleanFolderSeriesName(rootName);
      const genericRoot = !rootClean.title
        || /^(videos?|filmes?|series?|séries?|drive|pasta|temporadas?|cat[aá]logo|cole[cç][aã]o|downloads?|arquivos?)$/i.test(rootClean.title);
      const rootSeries = genericRoot ? captionTitle : rootName;
      const indexBySeason = new Map<string, number>();
      interface QueueItem { entry: DriveEntry; depth: number; season?: number; seriesName: string }
      const queue: QueueItem[] = (await listDriveFolder(link.id))
        .map((entry) => ({ entry, depth: 0, season: rootClean.season, seriesName: rootSeries }));
      const seenFolders = new Set<string>([link.id]);
      let folders = 0;
      while (queue.length && items.length < max) {
        const { entry, depth, season, seriesName } = queue.shift()!;
        const entryIsVideo = hasVideoExtension(entry.name)
          || (!hasNonVideoExtension(entry.name) && !/\.[a-z0-9]{2,8}$/i.test(entry.name)
            && Boolean(seriesName) && (isWorkTitle(entry.name) || /^\d{1,4}$/.test(entry.name.trim())
              || /(?:episodio|episódio|episode|capitulo|capítulo)\s*\d+/i.test(entry.name)));
        if (entryIsVideo) {
          if (accept(entry.name) || (seriesName && accept(seriesName))) {
            const indexKey = `${normalizeSeriesKey(seriesName)}:${season || 1}`;
            const index = indexBySeason.get(indexKey) || 0;
            indexBySeason.set(indexKey, index + 1);
            addFile(entry.id, entry.name, false,
              seriesName ? { id: link.id, name: seriesName, season, index } : undefined);
          }
        } else if (!seenFolders.has(entry.id) && !hasNonVideoExtension(entry.name)
          && !/\.[a-z0-9]{2,5}$/i.test(entry.name)) {
          seenFolders.add(entry.id);
          folders += 1;
          const sub = cleanFolderSeriesName(entry.name);
          const subGeneric = !sub.title
            || /^(videos?|filmes?|series?|séries?|drive|pasta|temporadas?|cat[aá]logo|cole[cç][aã]o|downloads?|arquivos?)$/i.test(sub.title);
          // Subpasta "Show Temporada 2" dentro de pasta generica nomeia a
          // serie; dentro da pasta da serie, so a temporada muda.
          const nextSeries = subGeneric ? seriesName
            : (!seriesName || genericRoot && depth === 0 ? entry.name : seriesName);
          const inner = await listDriveFolder(entry.id).catch(() => []);
          queue.push(...inner.map((e) => ({
            entry: e, depth: depth + 1, season: sub.season || season, seriesName: nextSeries,
          })));
        }
      }
    } catch { /* link privado/quebrado: ignora */ }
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
export async function streamDriveVideo(req: Request, res: Response, fileId: string): Promise<void> {
  const range = req.headers.range;
  const headers: Record<string, string> = { 'User-Agent': UA };
  if (range) headers.Range = range;
  const downloadUrl = (confirm: string) =>
    `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}&confirm=${confirm}`;
  try {
    let upstream = await fetch(downloadUrl('t'), { headers, redirect: 'follow' });
    let type = upstream.headers.get('content-type') || '';
    // Arquivo grande pode devolver a pagina de confirmacao (virus scan).
    if (type.includes('text/html')) {
      const html = await upstream.text();
      const confirm = html.match(/confirm=([A-Za-z0-9_-]+)/)?.[1]
        || html.match(/name="confirm" value="([^"]+)"/)?.[1];
      const uuid = html.match(/name="uuid" value="([^"]+)"/)?.[1];
      if (!confirm) { res.status(502).json({ error: 'Vídeo do Drive indisponível.' }); return; }
      const url = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=${encodeURIComponent(confirm)}${uuid ? `&uuid=${encodeURIComponent(uuid)}` : ''}`;
      upstream = await fetch(url, { headers, redirect: 'follow' });
      type = upstream.headers.get('content-type') || '';
      if (type.includes('text/html')) { res.status(502).json({ error: 'Vídeo do Drive indisponível.' }); return; }
    }
    if (!upstream.ok && upstream.status !== 206) {
      res.status(upstream.status === 404 ? 404 : 502).json({ error: 'Vídeo do Drive indisponível.' });
      return;
    }
    res.status(upstream.status === 206 ? 206 : 200);
    res.setHeader('Content-Type', type.startsWith('video/') ? type : 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    for (const h of ['content-range', 'content-length']) {
      const v = upstream.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    res.setHeader('Cache-Control', 'private, max-age=1800');
    res.setHeader('X-Accel-Buffering', 'no');
    if (req.method === 'HEAD' || !upstream.body) { res.end(); return; }
    const body = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
    res.on('close', () => { if (!res.writableFinished) body.destroy(); });
    body.on('error', () => { if (!res.writableEnded) res.end(); });
    body.pipe(res);
  } catch {
    if (!res.headersSent) res.status(502).json({ error: 'Vídeo do Drive indisponível.' });
    else if (!res.writableEnded) res.end();
  }
}
