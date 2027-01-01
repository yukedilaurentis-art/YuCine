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
  'documento', 'document', 'programa', 'pacote', 'trilha', 'generico', 'generica', 'generic', 'sem', 'nome', 'titulo', 'untitled', 'link', 'clique', 'aqui', 'abrir', 'ver', 'agora',
  'drive', 'google', 'pasta', 'folder', 'catalogo', 'catálogo', 'colecao',
  'coleção', 'downloads', 'arquivos', 'videos', 'vídeos', 'filmes', 'series',
  'séries', 'novela', 'anime', 'trailer', 'teaser', 'sample', 'preview',
  'canal', 'grupo', 'telegram', 'whatsapp', 'instagram', 'youtube', 'tiktok',
  'link', 'links', 'acesse', 'acessar', 'entre', 'entrar', 'grupo', 'vip',
  'gratis', 'grátis', 'novo', 'nova', 'atualizado', 'atualizada', 'aviso',
  'dominio', 'domínio', 'publico', 'público', 'public', 'domain', 'licenca', 'licença',
  'comunicado', 'promocao', 'promoção', 'sorteio', 'venda', 'vendas', 'loja',
]);

function titleWords(title: string): string[] {
  return String(title || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,8}$/i, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Trecho de JavaScript/CSS/JSON minificado que vazou do script da página
 * para o título/contexto do link. Não é nome específico de filme/série:
 * "a return a?a height/a rows:0 SUa=function..." nunca aparece. Título
 * normal com dois-pontos, interrogação, barra ou parênteses continua.
 */
export function isCodeJunkTitle(rawTitle?: string): boolean {
  const title = String(rawTitle || '').replace(/\s+/g, ' ').trim();
  if (!title) return false;
  if (/<\/?[a-z][^>]*>/i.test(title)) return true;
  if (/\b(?:function\s*\(|function\s+[A-Za-z_$]|[=:(,]\s*function\b|=>|\b(?:var|let|const)\s+[A-Za-z_$][\w$]*\s*=|\b(?:if|for|while|switch|catch)\s*\(|\bconsole\.\w+\s*\(|\b(?:document|window|Math)\.\w+)/.test(title)) return true;
  if (/\breturn\b/i.test(title) && /[?:;=(){}[\]*\\/]/.test(title)) return true;
  if (/\b(?:undefined|null|typeof|instanceof|prototype|constructor)\b/i.test(title)
    && /[=?:;(){}[\].]/.test(title)) return true;
  // CSS/JSON/config: propriedade: valor; outra: valor.
  if (/(?:^|[\s{;"'])(?:width|height|rows|cols|margin|padding|display|position|background|color|font-size|line-height|opacity|z-index|overflow|flex|grid|border|top|left|right|bottom)\s*:\s*(?:\d|#|"|')/i.test(title)) return true;
  if (/[{;]\s*"?[A-Za-z][\w-]*"?\s*:\s*[^\s}]+\s*[;}]/.test(title)) return true;
  if (/\b[A-Za-z_$][\w$]*\s*=\s*(?:[A-Za-z_$][\w$]*|\d|"|'|\(|\{|\[)/.test(title)
    && /[?:;{}()\[\]*\\/]/.test(title)) return true;
  const tokens = title.split(/\s+/).filter(Boolean);
  const symbols = (title.match(/[?:;=(){}[\]<>*\\/|+&^%$#@~`]/g) || []).length;
  const codeWords = tokens.filter((token) =>
    /^(?:return|function|var|let|const|if|else|for|while|switch|case|break|continue|new|typeof|instanceof|undefined|null|true|false|this|void|delete|in|of)$/i.test(token.replace(/[^A-Za-z]/g, ''))).length;
  if (codeWords >= 2 && symbols >= 2) return true;
  if (symbols >= 5 && symbols / Math.max(1, title.length) > 0.045) return true;
  // Minificado: muitos tokens curtíssimos/misturados, quase sem palavra
  // legível de título, grudados com operador.
  if (tokens.length >= 6 && symbols >= 3) {
    const tinyOrMixed = tokens.filter((token) => {
      const bare = token.replace(/[^A-Za-zÀ-ÿ0-9]/g, '');
      return bare.length <= 3
        || (/[a-z]/.test(bare) && /[A-Z]/.test(bare) && bare.length <= 6)
        || (/\d/.test(bare) && /[A-Za-z]/.test(bare));
    }).length;
    if (tinyOrMixed / tokens.length >= 0.55) return true;
  }
  return false;
}

function looksRandomToken(word: string): boolean {
  if (/^\d+$/.test(word)) return true; // número pelado não é título
  if (/^[0-9a-f]{8,}$/i.test(word)) return true; // hash/hex
  if (/^(?:qwerty|asdf|zxcv|abcdef|abc123|123abc|test|teste|sample|demo|unknown|desconhecido)/.test(word)) return true;
  if (word.length >= 7 && /(.)\1{3,}/.test(word)) return true;
  const letters = word.replace(/[^a-z]/g, '');
  const vowels = (letters.match(/[aeiouy]/g) || []).length;
  if (letters.length >= 6 && vowels / letters.length < 0.18) return true;
  if (letters.length >= 11 && vowels / letters.length < 0.28) return true;
  if (/[^aeiouy]{5,}/.test(letters)) return true;
  if (word.length >= 12 && !/[aeiou]/.test(word)) return true; // consoante pura
  if (word.length >= 10 && /\d/.test(word) && /[a-z]/.test(word)) return true;
  return false;
}

function gibberishToken(token: string): boolean {
  const plain = token.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const letters = plain.replace(/[^A-Za-z]/g, '');
  if (/[^aeiouAEIOU]{4,}/.test(letters)) return true;
  const accentedVowels = (token.match(/[áéíóúâêôãõà]/gi) || []).length;
  const plainVowels = (token.match(/[aeiou]/gi) || []).length;
  // "YYJÁÉ"/"XQZWé": vogal só acentuada grudada em código curto.
  if (accentedVowels >= 1 && plainVowels === 0 && token.length <= 8
    && /[^aeiouáéíóúâêôãõà]{2,}/i.test(token)) return true;
  return false;
}

/**
 * Nome-código aleatório ("YYJÁÉ.mp4", hash, "VID_20240101", "abc123"):
 * nunca é display, rawTitle nem busca de capa. Título normal com número
 * de continuação/ano ("Duna 2", "1917", "Se7en") não é código.
 */
export function isRandomCodeTitle(rawTitle?: string): boolean {
  const title = String(rawTitle || '').trim();
  if (!title) return false;
  if (isCodeJunkTitle(title)) return true;
  const bare = title.replace(VIDEO_EXT_RE, '').replace(NON_VIDEO_EXT_RE, '').trim();
  if (/^(?:vid|img|mov|dsc|pxl|wa|whatsapp|screen|gravacao|gravação|video|vídeo|file|arquivo|media|stream|master|index|playlist|manifest|output|download|baixar|generic|generico|genérico|sem[-_ ]?nome|untitled)[-_ ]?\d*$/i.test(bare)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(bare)) return true;
  const originalTokens = bare.split(/[^A-Za-zÀ-ÿ0-9]+/).filter(Boolean);
  const meaningful = originalTokens.filter((token) => {
    const plain = token.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    return !GENERIC_WORDS.has(plain) && !/^(19|20)\d{2}$/.test(plain)
      && !/^\d{3,4}p$/i.test(plain) && !/^s\d{1,3}e\d{1,5}$/i.test(plain)
      && !/^\d{1,3}x\d{1,5}$/i.test(plain)
      && !/^(?:ep|cap|temporada|season|episode|episodio|capitulo|parte|part|dublado|legendado|dual|audio|hd|fhd|uhd|bluray|webrip|web|dl|x264|x265|h264|h265|hevc|aac|ac3)$/i.test(plain);
  });
  if (!meaningful.length) return false; // só marcador/ano/genérico: não é código
  const codeLike = (token: string) => {
    const plain = token.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (/^\d+$/.test(plain)) return false; // número de continuação/ano
    if (gibberishToken(token)) return true;
    if (looksRandomToken(plain)) return true;
    // Token curto misturando letra e dígito sem vogal legível: "x9k2".
    if (plain.length >= 4 && /\d/.test(plain) && /[a-z]/.test(plain)
      && !/[aeiou]/.test(plain)) return true;
    return false;
  };
  return meaningful.every(codeLike);
}

/** Título de obra de verdade: nome de filme/série, não arquivo aleatório. */
export function isWorkTitle(rawTitle?: string): boolean {
  let title = String(rawTitle || '').trim();
  if (!title || isCodeJunkTitle(title) || isRandomCodeTitle(title)) return false;
  if (hasNonVideoExtension(title)) return false;
  title = title.replace(VIDEO_EXT_RE, '').trim();
  if (/^https?:\/\//i.test(title)) return false;
  if (/[@#]/.test(title) || /\b[a-z0-9-]+\.(?:com|net|org|br|io|tv|me|cc|xyz)\b/i.test(title)) return false;
  if (/^(?:img|vid|mov|dsc|pxl|wa|whatsapp|screen|gravacao|gravação)[-_ ]?\d/i.test(title)) return false;
  // Legenda/frase comprida do Telegram ou texto da página não é nome de
  // obra. Catálogo oficial não passa por este filtro de fonte.
  if (title.length > 110) return false;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(title)) return false; // UUID
  // Segmento/pedaço de stream nunca é obra.
  if (/^(seg|segment|chunk|fragment|part|init|index|master|playlist|variant|audio|video|subtitles?|thumb|poster)[-_ ]?\d*$/i.test(title)) return false;
  if (/^\d{3,4}p$/i.test(title)) return false;
  const plain = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  // Título legítimo de uma palavra que também é ruído genérico.
  if (/^drive(?:\s+(?:19|20)\d{2})?$/.test(plain.trim())) return true;
  // Anúncio/clipe/aula/live/etc. pode até ser vídeo, mas não é filme/série.
  if (/\b(trailer|teaser|preview|sample|clip|clipe|cena\s+excluida|bastidores|making\s+of|entrevista|live|ao\s+vivo|aula|curso|tutorial|podcast|noticia|noticias|review|analise|unboxing|gameplay|react|vlog|shorts?|reels?|stories|anuncio|comunicado|aviso|promocao|sorteio|venda|vendas|acesse|clique|entre\s+no\s+grupo|link\s+na\s+bio)\b/.test(plain)) return false;
  if (/^(video|vídeo|filme|serie|série|episodio|episódio|capitulo|capítulo|parte|temporada|season|episode)\s*[-#:]?\s*\d*$/i.test(title)) return false;
  if (/^(19|20)\d{2}[-/]\d{1,2}[-/]\d{1,2}/.test(title)) return false;
  if ((title.match(/#/g) || []).length >= 2) return false;
  const words = titleWords(title);
  if (!words.length) return false;
  if (words.length > 11) return false;
  const meaningful = words.filter((w) =>
    !GENERIC_WORDS.has(w) && !/^(19|20)\d{2}$/.test(w) && !/^\d{3,4}p$/.test(w)
    && !/^s\d{1,2}e\d{1,3}$/i.test(w) && !/^\d{1,2}x\d{1,3}$/i.test(w)
    && !/^(seg|segment|chunk|fragment|init|index|master|playlist|variant|audio|video|file|movie|film|media|stream|download|arquivo|thumb|poster|ep|e)\d+$/i.test(w));
  if (!meaningful.length) return false;
  // Só token aleatório/hash/número: não é nome de obra.
  if (meaningful.every(looksRandomToken)) return false;
  const letters = meaningful.join('').replace(/[^a-z]/g, '');
  if (letters.length < 2) return false;
  // Texto de interface/arquivo aleatório costuma ser token sem vogal,
  // código curto ou sequência de códigos. Título real tem palavra legível.
  const readable = meaningful.filter((w) => /[aeiou]/.test(w) && !looksRandomToken(w));
  if (!readable.length) return false;
  // Código aleatório com acento ("YYJÁÉ", "XQZWé") não é nome real:
  // vogal só acentuada grudada em consoante incomum, ou bloco de 4+
  // consoantes, não parece palavra de título em português/inglês.
  const originalTokens = title.split(/[^A-Za-zÀ-ÿ0-9]+/).filter(Boolean);
  const gibberish = originalTokens.filter((token) => {
    const plain = token.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (/[^aeiouAEIOU]{4,}/.test(plain.replace(/[^A-Za-z]/g, ''))) return true;
    const accentedVowels = (token.match(/[áéíóúâêôãõà]/gi) || []).length;
    const plainVowels = (token.match(/[aeiou]/gi) || []).length;
    return accentedVowels >= 2 && plainVowels === 0 && token.length <= 8;
  });
  if (gibberish.length && gibberish.length >= originalTokens.length) return false;
  if (meaningful.length >= 3 && readable.length / meaningful.length < 0.5) return false;
  if (meaningful.length >= 3 && meaningful.every((w) => w.length <= 3)) return false;
  // Token colado em camelCase/código (nome de arquivo aleatório) não vira
  // título só porque tem vogais por acaso.
  const originalWords = title.split(/[^A-Za-zÀ-ÿ0-9]+/).filter(Boolean);
  if (originalWords.some((w) => w.length >= 9 && (w.match(/[a-zà-ÿ][A-ZÀ-Þ]/g) || []).length >= 2)) return false;
  if (originalWords.some((w) => w.length >= 8 && /[A-ZÀ-Þ]/.test(w.slice(1)) && /[a-zà-ÿ]/.test(w) && !/[aeiouáéíóúâêôãõàAEIOU]/i.test(w))) return false;
  return true;
}

export interface SourceWorkLike {
  title?: string;
  rawTitle?: string;
  seriesTitle?: string;
  folderName?: string;
  episodeNumber?: number;
  seasonNumber?: number;
  mimeType?: string;
  streamUrl?: string;
  source?: string;
  titleIsCustom?: boolean;
  documentLink?: boolean;
  provenVideo?: boolean;
  officialPageUrl?: string;
  youtubeVideoId?: string;
  youtubeUrl?: string;
  channelId?: string;
  channelName?: string;
  telegramKind?: string;
  messageId?: number;
  posterSearchTitle?: string;
  description?: string;
  duration?: number;
  catalogOnly?: boolean;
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
export const TELEGRAM_CHANNEL_MIN_DURATION_SEC = 600;
export const PERSONAL_DRIVE_MIN_DURATION_SEC = 600;
export function isTelegramChannelItem(item?: SourceWorkLike | null): boolean {
  return Boolean(item && (item.source === 'telegram'
    || (item.source === 'drive' && item.telegramKind && Number(item.messageId || 0) > 0)));
}
// Drive conectado da própria pessoa (OAuth): não é canal do Telegram,
// não herda o liga/desliga de canais e só entra com 10 min ou mais
// (duração desconhecida continua, como no resto do app).
export function isPersonalDriveItem(item?: SourceWorkLike | null): boolean {
  return Boolean(item && (item.channelId === 'google-drive-oauth'
    || String(item.streamUrl || '').startsWith('/api/google-drive/')));
}
export function minSourceDurationSec(item?: SourceWorkLike | null): number {
  return isTelegramChannelItem(item) || isPersonalDriveItem(item)
    ? TELEGRAM_CHANNEL_MIN_DURATION_SEC : 120;
}
export function isKnownTooShortSource(item?: SourceWorkLike | null): boolean {
  const duration = Number(item?.duration || 0);
  return duration > 0 && duration < minSourceDurationSec(item);
}

export function isRealSourceWork(item: SourceWorkLike): boolean {
  if (!item || typeof item !== 'object') return false;
  if (item.episodes?.length) {
    const parentTitle = [item.title, item.seriesTitle, item.folderName, item.posterSearchTitle]
      .some((value) => isWorkTitle(value));
    return parentTitle && item.episodes.some(isRealSourceWork);
  }
  if (isNonVideoMime(item.mimeType)) return false;
  if (item.rawTitle && hasNonVideoExtension(item.rawTitle)) return false;
  const stream = String(item.streamUrl || '');
  const ext = streamTargetExt(stream);
  if (ext && NON_VIDEO_EXT_RE.test(`.${ext}`)) return false;
  // Prova de vídeo: endpoint interno de reprodução, extensão de vídeo,
  // manifesto ou mime de vídeo. Título bonito sozinho não transforma
  // arquivo/página aleatória em filme.
  const mime = String(item.mimeType || '').split(';')[0].trim().toLowerCase();
  let webInnerProof = false;
  if (stream.startsWith('/api/web-source/')) {
    try {
      const inner = new URL(stream, 'https://yucine.invalid').searchParams.get('url') || '';
      const innerUrl = new URL(inner);
      const named = /[?&](?:file|video|stream|source|manifest|hls|dash|playurl|video_?url)=([^&]+)/i.exec(innerUrl.search);
      let namedProof = false;
      if (named) {
        try { namedProof = VIDEO_EXT_RE.test(decodeURIComponent(named[1]).split(/[?#]/)[0]); } catch { namedProof = false; }
      }
      // Endpoint interno provável sem extensão (/watch/abc123, /v/id,
      // /player?id=, /get_video) não é barrado aqui: quem cria o item
      // só o cria depois da prova leve ou de contexto forte de player
      // (server/webSource), e título de obra continua obrigatório abaixo.
      webInnerProof = VIDEO_EXT_RE.test(innerUrl.pathname)
        || /\/(?:hls|dash|manifest|playlist|stream|watch|v|video|videos|play|playback|embed)\/[^/]+$/i.test(innerUrl.pathname)
        || /\/(?:get[_-]?video|videoplayback|player|watch|play|embed)\/?$/i.test(innerUrl.pathname)
        || /(?:^|[?&])(?:format|type|output|ext)=(?:m3u8|mpd|mp4|webm|mov|mkv|hls|dash)\b/i.test(innerUrl.search)
        || namedProof;
    } catch { webInnerProof = false; }
  }
  // Canal do Telegram: só aparece vídeo de 10 min ou mais (duração
  // desconhecida, ex. Drive, aparece). Outras fontes: mínimo de 2 min.
  if (isKnownTooShortSource(item)) return false;
  const youtubeId = String(item.youtubeVideoId || '').trim();
  const youtubeProof = item.source === 'youtube'
    && /^[A-Za-z0-9_-]{11}$/.test(youtubeId)
    && /^https:\/\/www\.youtube-nocookie\.com\/embed\/[A-Za-z0-9_-]{11}(?:[?#]|$)/.test(stream);
  // YouTube só vale pelo embed oficial; stream extraído/proxy fora.
  if (item.source === 'youtube' && !youtubeProof) return false;
  const playableProof = youtubeProof
    || (item.source !== 'youtube' && item.provenVideo === true && Boolean(stream))
    || /^\/api\/(telegram|drive|google-drive)\/(stream|transcode)\b/.test(stream)
    || webInnerProof
    || (!stream.startsWith('/api/web-source/') && (VIDEO_EXT_RE.test(`.${ext}`)
      || mime.startsWith('video/')
      || mime.includes('mpegurl')
      || mime.includes('dash+xml')));
  if (!playableProof) {
    // Página oficial titulada sem stream público (login/DRM/protegido):
    // entra só para abrir no site, nunca fingindo reprodução no YuCine.
    const official = String(item.officialPageUrl || '').trim();
    return Boolean(!stream && official && /^https:\/\//i.test(official)
      && !/\/(?:login|logout|sign-?in|sign-?up|register|auth|oauth|password|captcha)(\/|$|\?)/i.test(official)
      && item.provenVideo !== true
      && (isWorkTitle(item.title) || isWorkTitle(item.seriesTitle)
        || (item.titleIsCustom && isWorkTitle(item.title))));
  }
  if (item.titleIsCustom && isWorkTitle(item.title)) return true;
  // PDF/site/Drive sem nome específico não aparece, mesmo sendo vídeo
  // real: documentLink não transforma código lixo/genérico em obra.
  // Se outro campo guarda o nome real, ele salva o item abaixo.
  const channel = String(item.channelName || '').trim().toLowerCase();
  const series = String(item.seriesTitle || '').trim();
  const folder = String(item.folderName || '').trim();
  // Episódio identificado dentro de série/pasta real. Nome do canal como
  // série só vale com episódio numerado (canal de uma série só); sem isso
  // qualquer vídeo solto do canal passava como obra.
  if (item.episodeNumber && ((series && series.toLowerCase() !== channel && isWorkTitle(series))
    || (folder && isWorkTitle(folder))
    || (series && series.toLowerCase() === channel && isWorkTitle(series)))) return true;
  if (folder && isWorkTitle(folder) && item.episodeNumber) return true;
  if (isWorkTitle(item.title) || isWorkTitle(item.rawTitle)
    || isWorkTitle(item.posterSearchTitle) || isWorkTitle(series)
    || isWorkTitle(folder)) return true;
  // Título antes do link guardado na descrição (PDF/site): arquivo com
  // nome genérico continua sendo a obra titulada, não some da fonte.
  const contextTitle = String(item.description || '').split('\n')[0]?.trim() || '';
  return contextTitle.length <= 120 && isWorkTitle(contextTitle);
}

export function onlyRealSourceWorks<T extends SourceWorkLike>(items: T[] | undefined | null): T[] {
  return (items || []).filter(isRealSourceWork);
}
