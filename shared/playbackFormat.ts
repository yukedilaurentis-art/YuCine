// Formato que o iPhone não toca direto: precisa converter no servidor
// para MP4 H.264/AAC fragmentado antes do primeiro frame. Vale igual
// para Drive, site/PDF e Telegram; MP4/MOV/M4V/HLS tocam direto.

export const INCOMPATIBLE_EXT_RE =
  /\.(mkv|avi|divx|flv|f4v|wmv|asf|ts|m2ts|mts|m2v|mpg|mpeg|mp4v|ogv|3gp|3gpp|3g2|vob|rm|rmvb|qt|mpd)$/i;

const INCOMPATIBLE_MIME_RE =
  /(matroska|msvideo|x-msvideo|x-flv|x-ms-wmv|x-ms-asf|mp2t|video\/mpeg|video\/ogg|3gpp|dash\+xml|realmedia|quicktime)/i;

// Codec dentro do parâmetro codecs= do mime: o container pode ser
// MP4/WebM/MOV "tocável" e mesmo assim o iPhone recusar o codec
// (AV1, HEVC, VP9, Dolby AC-3/E-AC-3). Descartar o parâmetro fazia o
// player tentar direto, falhar no primeiro frame e só então recuperar;
// a decisão de converter tem que sair daqui, antes de tocar.
const INCOMPATIBLE_CODEC_RE =
  /(^|[^a-z0-9])(av01|av1|hvc1|hev1|hevc|h265|x265|vp9|vp09|ac-3|ac3|ec-3|eac3)([^a-z0-9]|$)/i;

export function mimeCodecs(mimeType?: string): string {
  const mime = String(mimeType || '');
  const match = mime.match(/codecs\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;]+))/i);
  return (match?.[1] || match?.[2] || match?.[3] || '').trim().toLowerCase();
}

export function hasIncompatibleCodec(mimeType?: string): boolean {
  const codecs = mimeCodecs(mimeType);
  if (codecs) return INCOMPATIBLE_CODEC_RE.test(codecs);
  // Mime sem parâmetro, mas com o codec escrito no próprio tipo
  // (ex.: "video/mp4; av01" ou tipo solto "hvc1"): não ignorar.
  const rest = String(mimeType || '').split(';').slice(1).join(';').toLowerCase();
  return Boolean(rest) && INCOMPATIBLE_CODEC_RE.test(rest);
}

export function playbackExtension(nameOrUrl?: string): string {
  const raw = String(nameOrUrl || '');
  let path = raw;
  try {
    const url = new URL(raw, 'https://yucine.invalid');
    path = url.searchParams.get('url') || url.pathname;
    try { path = decodeURIComponent(path); } catch { /* caminho cru */ }
  } catch { /* nome cru */ }
  return path.split(/[?#]/)[0].match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase() || '';
}

export function needsTranscodeForIphone(args: {
  url?: string;
  mimeType?: string;
  fileName?: string;
}): boolean {
  const fullMime = String(args.mimeType || '').trim().toLowerCase();
  const mime = fullMime.split(';')[0].trim();
  if (mime.includes('dash+xml')) return true;
  // Codec incompatível vence o container: MP4/WebM/MOV com av01,
  // hvc1/hevc, vp9 ou ac-3 converte antes do primeiro frame.
  if (hasIncompatibleCodec(fullMime)) return true;
  // MOV/QuickTime o iPhone toca; o resto da lista, não.
  if (mime && mime !== 'video/quicktime' && INCOMPATIBLE_MIME_RE.test(mime)) return true;
  const ext = playbackExtension(args.fileName) || playbackExtension(args.url);
  return Boolean(ext && INCOMPATIBLE_EXT_RE.test(`.${ext}`));
}

export function mimeForExtension(ext: string): string {
  switch (ext.toLowerCase()) {
    case 'm3u8': return 'application/vnd.apple.mpegurl';
    case 'mpd': return 'application/dash+xml';
    case 'webm': return 'video/webm';
    case 'mov': case 'qt': return 'video/quicktime';
    case 'm4v': return 'video/x-m4v';
    case 'mkv': return 'video/x-matroska';
    case 'avi': case 'divx': return 'video/x-msvideo';
    case 'ts': case 'm2ts': case 'mts': return 'video/mp2t';
    case 'mpg': case 'mpeg': case 'm2v': case 'mp4v': return 'video/mpeg';
    case 'ogv': return 'video/ogg';
    case '3gp': case '3gpp': case '3g2': return 'video/3gpp';
    case 'flv': case 'f4v': return 'video/x-flv';
    case 'wmv': case 'asf': return 'video/x-ms-wmv';
    case 'rm': case 'rmvb': return 'application/vnd.rn-realmedia';
    case 'vob': return 'video/x-ms-vob';
    default: return 'video/mp4';
  }
}
