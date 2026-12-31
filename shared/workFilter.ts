// Só filme/série de verdade entra de fonte: vídeo real (Drive ou vídeo
// hospedado/servidor/link) com título de obra. Imagem, PDF, documento,
// áudio, zip, executável e arquivo genérico/aleatório sem prova de vídeo
// e sem título de obra ficam fora. Vale no servidor (materialização) e no
// cliente (itens antigos salvos no aparelho/conta somem da exibição).

export const VIDEO_EXT_PATTERN =
  'mp4|webm|mov|m4v|m3u8|mpd|mkv|avi|ts|m2ts|mts|m2v|mpg|mpeg|mp4v|ogv|3gp|3gpp|3g2|flv|wmv|asf|divx|vob|rm|rmvb|f4v|qt';
export const VIDEO_EXT_RE = new RegExp(`\\.(${VIDEO_EXT_PATTERN})$`, 'i');

export const NON_VIDEO_EXT_RE =
  /\.(jpg|jpeg|png|gif|webp|svg|ico|bmp|tiff?|avif|heic|heif|css|js|mjs|json|xml|html?|php|asp|aspx|jsp|pdf|zip|rar|7z|tar|gz|bz2|xz|iso|img|bin|exe|msi|dmg|pkg|deb|rpm|apk|ipa|mp3|ogg|oga|wav|flac|aac|m4a|opus|wma|amr|aiff?|srt|vtt|ass|ssa|sub|txt|md|doc|docx|xls|xlsx|ppt|pptx|odt|ods|odp|epub|mobi|azw3?|woff2?|ttf|otf|eot|swf|torrent|nfo|sfv|par2?|cue|log|bak|tmp|part|crdownload|m3u|pls)$/i;

const NON_VIDEO_MIME_RE =
  /^(image\/|audio\/|font\/|text\/(html|css|plain|csv)|application\/(pdf|zip|x-rar|x-7z|gzip|x-tar|msword|vnd\.openxmlformats|vnd\.ms-|epub|javascript|json|x-msdownload|x-executable|octet-stream$))/i;

export function isNonVideoMime(mime?: string): boolean {
  const bare = String(mime || '').split(';')[0].trim().toLowerCase();
  if (!bare) return false;
  if (bare.startsWith('video/') || bare.includes('mpegurl') || bare.includes('dash+xml')) return false;
  // octet-stream sozinho não prova nada: quem decide é a extensão/título.
  if (bare === 'application/octet-stream' || bare === 'binary/octet-stream') return false;
  return NON_VIDEO_MIME_RE.test(bare);
}

function extOf(nameOrUrl: string): string {
  const clean = String(nameOrUrl || '').split(/[?#]/)[0];
  const last = clean.split('/').filter(Boolean).pop() || '';
  const dot = last.lastIndexOf('.');
  return dot > 0 ? last.slice(dot + 1).toLowerCase() : '';
}

export function hasVideoExtension(nameOrUrl: string): boolean {
  return VIDEO_EXT_RE.test(String(nameOrUrl || '').split(/[?#]/)[0]);
}

export function hasNonVideoExtension(nameOrUrl: string): boolean {
  return NON_VIDEO_EXT_RE.test(String(nameOrUrl || '').split(/[?#]/)[0]);
}

const GENERIC_WORDS = new Set([
  'video', 'vídeo', 'filme', 'serie', 'série', 'episodio', 'episódio', 'episode',
  'temporada', 'season', 'parte', 'part', 'capitulo', 'capítulo', 'assistir',
  'assista', 'watch', 'play', 'player', 'stream', 'download', 'baixar', 'arquivo',
  'file', 'media', 'midia', 'mídia', 'online', 'completo', 'dublado', 'legendado',
  'hd', 'fullhd', '4k', '720p', '1080p', '2160p', 'bluray', 'webrip', 'web', 'dl',
  'x264', 'x265', 'h264', 'h265', 'hevc', 'aac', 'mp4', 'mkv', 'avi', 'index',
  'master', 'playlist', 'manifest', 'output', 'chunklist', 'segment', 'seg',
  'chunk', 'fragment', 'init', 'variant', 'audio', 'áudio', 'subtitle', 'legenda',
  'thumb', 'thumbnail', 'poster', 'capa', 'cover', 'image', 'imagem', 'foto',
  'documento', 'document', 'programa', 'pacote', 'trilha', 'link', 'clique', 'aqui', 'abrir', 'ver', 'agora',
  'drive', 'google', 'pasta', 'folder', 'catalogo', 'catálogo', 'colecao',
  'coleção', 'downloads', 'arquivos', 'videos', 'vídeos', 'filmes', 'series',
  'séries', 'novela', 'anime', 'trailer', 'teaser', 'sample', 'preview',
]);

function titleWords(title: string): string[] {
  return String(title || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,8}$/i, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function looksRandomToken(word: string): boolean {
  if (/^\d+$/.test(word)) return true; // número pelado não é título
  if (/^[0-9a-f]{8,}$/i.test(word)) return true; // hash/hex
  if (word.length >= 12 && !/[aeiou]/.test(word)) return true; // consoante pura
  if (word.length >= 16 && /\d/.test(word) && /[a-z]/.test(word)) return true;
  return false;
}

/** Título de obra de verdade: nome de filme/série, não arquivo aleatório. */
export function isWorkTitle(rawTitle?: string): boolean {
  let title = String(rawTitle || '').trim();
  if (!title) return false;
  if (hasNonVideoExtension(title)) return false;
  title = title.replace(VIDEO_EXT_RE, '').trim();
  if (/^https?:\/\//i.test(title)) return false;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(title)) return false; // UUID
  // Segmento/pedaço de stream nunca é obra.
  if (/^(seg|segment|chunk|fragment|part|init|index|master|playlist|variant|audio|video|subtitles?|thumb|poster)[-_ ]?\d*$/i.test(title)) return false;
  if (/^\d{3,4}p$/i.test(title)) return false;
  const words = titleWords(title);
  if (!words.length) return false;
  const meaningful = words.filter((w) =>
    !GENERIC_WORDS.has(w) && !/^(19|20)\d{2}$/.test(w) && !/^\d{3,4}p$/.test(w)
    && !/^s\d{1,2}e\d{1,3}$/i.test(w) && !/^\d{1,2}x\d{1,3}$/i.test(w)
    && !/^(seg|segment|chunk|fragment|init|index|master|playlist|variant|audio|video|file|movie|film|media|stream|download|arquivo|thumb|poster|ep|e)\d+$/i.test(w));
  if (!meaningful.length) return false;
  // Só token aleatório/hash/número: não é nome de obra.
  if (meaningful.every(looksRandomToken)) return false;
  const letters = meaningful.join('').replace(/[^a-z]/g, '');
  if (letters.length < 2) return false;
  return true;
}

export interface SourceWorkLike {
  title?: string;
  rawTitle?: string;
  seriesTitle?: string;
  folderName?: string;
  episodeNumber?: number;
  mimeType?: string;
  streamUrl?: string;
  source?: string;
  titleIsCustom?: boolean;
  episodes?: SourceWorkLike[];
}

function streamTargetExt(streamUrl?: string): string {
  const raw = String(streamUrl || '');
  if (!raw) return '';
  try {
    const url = new URL(raw, 'https://yucine.invalid');
    const inner = url.searchParams.get('url');
    if (inner) return extOf(inner);
    return extOf(url.pathname);
  } catch {
    return extOf(raw);
  }
}

/**
 * Item de fonte (site/Drive) só aparece se for vídeo real de filme/série:
 * mime/extensão de não-vídeo fora; título de obra (ou série/pasta da série
 * com episódio) obrigatório. Nome editado pela pessoa sempre vale.
 */
export function isRealSourceWork(item: SourceWorkLike): boolean {
  if (item.episodes?.length) return item.episodes.some(isRealSourceWork);
  if (item.titleIsCustom && String(item.title || '').trim()) return true;
  if (isNonVideoMime(item.mimeType)) return false;
  const ext = streamTargetExt(item.streamUrl);
  if (ext && NON_VIDEO_EXT_RE.test(`.${ext}`)) return false;
  if (isWorkTitle(item.seriesTitle) || isWorkTitle(item.folderName)) return true;
  if (isWorkTitle(item.title) || isWorkTitle(item.rawTitle)) return true;
  return false;
}
