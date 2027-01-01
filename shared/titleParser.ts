import type { AudioType } from './types.js';
import { isCodeJunkTitle, isRandomCodeTitle } from './workFilter.js';

export interface ParsedTitleResult {
  cleanTitle: string;
  year: string;
  displayTitle: string;
  audioType?: AudioType;
  canonicalKey: string;
  seriesTitle?: string;
  seriesKey?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  episodeTitle?: string;
  seasonExplicit?: boolean;
}

export function detectAudioType(text: string): AudioType | undefined {
  if (!text) return undefined;
  const normalized = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const hasDub =
    /\b(dublado|dub|dual[\s._-]*audio|dual|audio[\s._-]*pt[\s._-]*br|nacional)\b/i.test(normalized);
  const hasLeg = /\b(legendado|leg|subbed|subtitled|pt[\s._-]*sub)\b/i.test(normalized);

  if (hasDub && !hasLeg) return 'Dublado';
  if (hasLeg && !hasDub) return 'Legendado';
  if (hasDub && hasLeg) return 'Dublado';
  return undefined;
}

// Ruído de nome de arquivo/pasta/link que nunca é nome da obra:
// "sereia dominio publico dublado.mkv" é só "Sereia". Vale para Drive,
// site, PDF e Telegram, na identificação e na exibição. O nome cru
// continua guardado à parte (rawTitle) só como alias interno.
const NOISE_PHRASES = [
  'dominio publico', 'public domain', 'licenca livre', 'creative commons',
  'filme completo', 'serie completa', 'episodio completo', 'video completo',
  'full movie', 'complete movie', 'filme inteiro', 'movie completo',
  'filme dublado completo', 'filme legendado completo', 'completo dublado',
  'completo legendado', 'episodio inteiro', 'full episode',
  'versao dublada', 'versao legendada', 'versao original', 'audio portugues',
  'audio original', 'dual audio', 'assistir online', 'assistir gratis',
  'ver online', 'alta definicao', 'full hd', 'google drive', 'tela cheia',
  'sem anuncios', 'link direto', 'download direto', 'copia de seguranca',
];
const NOISE_TOKENS = new Set([
  'dublado', 'dublada', 'dublados', 'dubladas', 'legendado', 'legendada',
  'legendados', 'legendadas', 'dual', 'dub', 'leg', 'nacional', 'subbed',
  'subtitled', 'sub', 'subs', 'ptbr', 'portugues', 'ingles', 'english',
  'espanhol', 'spanish', 'completo', 'completa', 'completos', 'completas',
  'assistir', 'assista', 'baixar', 'download', 'online', 'gratis', 'free',
  'hd', 'fhd', 'uhd', 'sd', '4k', '8k', 'hdr', 'hdr10', 'dv', '2160p',
  '1440p', '1080p', '720p', '576p', '480p', '360p', '240p', 'webdl',
  'webrip', 'bluray', 'bdrip', 'brrip', 'hdrip', 'dvdrip', 'dvdscr', 'camrip',
  'hdcam', 'hdtv', 'tvrip', 'x264', 'x265', 'h264', 'h265', 'hevc', 'avc',
  'aac', 'ac3', 'eac3', 'dts', 'remux', '10bit', '8bit', 'proper', 'repack',
  'extended', 'uncut', 'drive', 'arquivo', 'file', 'video', 'filme',
  'movie', 'media', 'stream', 'streaming', 'player', 'link', 'links',
  'backup', 'copia', 'final', 'oficial', 'official', 'qualidade', 'quality',
  'youtube', 'yt', 'inteiro', 'inteira', 'full',
  'tamanho', 'size', 'parteunica',
]);
// Palavra que também é título de verdade (Free Guy, Full Metal Jacket,
// Drive, The Final Destination): só é ruído quando está na cauda de
// release (fim depois de título, ou seguida de qualidade/ano/ruído forte).
const AMBIGUOUS_NOISE_TOKENS = new Set([
  'free', 'full', 'drive', 'final', 'extended', 'uncut', 'oficial',
  'official', 'completo', 'completa', 'completos', 'completas', 'online',
  'gratis', 'filme', 'movie', 'video', 'media', 'stream', 'streaming',
  'player', 'link', 'links', 'arquivo', 'file', 'backup', 'copia',
  'qualidade', 'quality', 'inteiro', 'inteira', 'nacional', 'portugues',
  'ingles', 'english', 'espanhol', 'spanish', 'assistir', 'assista',
  'baixar', 'download',
]);
const VIDEO_EXT_NOISE_RE = /\.(mp4|mkv|avi|mov|webm|m4v|ts|m2ts|mts|m2v|mpg|mpeg|mp4v|ogv|3gp|3gpp|3g2|flv|wmv|asf|divx|vob|rm|rmvb|f4v|qt|m3u8|mpd|srt|ass|vtt)$/i;

function isWorkTitleSafe(text: string): boolean {
  const clean = String(text || '').trim();
  return clean.length >= 2 && /[a-zA-ZÀ-ÿ]{2,}/.test(clean)
    && !isCodeJunkTitle(clean) && !isRandomCodeTitle(clean);
}

function plainKey(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

function titleCasePretty(text: string): string {
  const letters = text.replace(/[^a-zA-ZÀ-ÿ]/g, '');
  if (!letters || (letters !== letters.toUpperCase() && letters !== letters.toLowerCase())) return text;
  const small = new Set(['a', 'o', 'e', 'de', 'da', 'do', 'das', 'dos', 'em', 'no', 'na', 'nos', 'nas', 'um', 'uma', 'the', 'of', 'and', 'in', 'on', 'to']);
  return text.toLowerCase().split(' ').map((word, i) =>
    i > 0 && small.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)
  ).join(' ');
}

/**
 * Nome limpo e bonito da obra a partir de nome cru de arquivo/pasta/link:
 * sem extensão, ano, dublado/legendado, qualidade, domínio público,
 * grupo de release nem separadores de arquivo. Ano é extraído à parte
 * por parseCleanMediaTitle/cleanSeriesName; aqui ele só sai do nome.
 */
function cleanWorkTitleUncached(rawTitle: string): string {
  if (isCodeJunkTitle(rawTitle) || isRandomCodeTitle(rawTitle)) return '';
  let text = String(rawTitle || '').normalize('NFKC')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/t\.me\/\S+/gi, ' ')
    .replace(/@[a-zA-Z0-9_]+/g, ' ')
    .replace(/#\S+/g, ' ')
    .replace(VIDEO_EXT_NOISE_RE, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ');
  // Colchete/parêntese só com ruído, ano ou qualidade sai inteiro;
  // parêntese com palavra de verdade (subtítulo) fica.
  text = text.replace(/[[({]([^\])}]{1,60})[\])}]/g, (whole, inner: string) => {
    const key = plainKey(inner);
    const words = key.split(' ').filter(Boolean);
    const noiseOnly = words.length > 0 && words.every((w) =>
      NOISE_TOKENS.has(w) || /^(19|20)\d{2}$/.test(w) || /^\d{3,4}p$/.test(w)
      || NOISE_PHRASES.some((phrase) => key === phrase));
    return noiseOnly ? ' ' : whole;
  });
  text = text.replace(/[._+]+/g, ' ').replace(/[\[\](){}]+/g, ' ').replace(/\s+/g, ' ').trim();
  // Marcador de episódio/temporada nunca faz parte do nome exibido nem
  // da busca de capa: "Serie Boa S01E02" é só "Serie Boa".
  text = text
    .replace(/\b[st]\d{1,3}\s*(?:ep|e|x)\s*\d{1,5}(?:\s*(?:ep|e|x)\s*\d{1,5})?\b/gi, ' ')
    .replace(/\b\d{1,3}\s*x\s*\d{1,5}\b/gi, ' ')
    .replace(/\b(?:temporada|season|temp)\.?\s*:?\s*\d{1,3}\b/gi, ' ')
    .replace(/\b(?:epis[oó]dio|episode|cap[ií]tulo|ep|cap)\.?\s*[-:#]?\s*\d{1,5}\b/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  // Frases de ruído em qualquer posição.
  const accentClass: Record<string, string> = {
    a: '[aáàâã]', e: '[eéê]', i: '[ií]', o: '[oóôõ]', u: '[uú]', c: '[cç]',
  };
  for (const phrase of NOISE_PHRASES) {
    if (!(` ${plainKey(text)} `).includes(` ${phrase} `)) continue;
    const pattern = phrase.split('').map((ch) =>
      ch === ' ' ? '[\\s\\-–—:|,]+' : accentClass[ch] || ch).join('');
    text = text.replace(new RegExp(`(^|\\s)${pattern}(?=\\s|$|[-–—:|,])`, 'gi'), ' ');
  }
  // Token a token: ruído no começo/meio sai; do primeiro ruído forte
  // depois do título em diante é cauda de release ("... 1080p WEB-DL
  // DUAL-GRUPO") e corta tudo, inclusive o grupo aleatório no fim.
  const rawTokens = text.split(/[\s|•★☆►▸]+/).filter(Boolean);
  const kept: string[] = [];
  const tokenInfo = rawTokens.map((token) => {
    const bare = token.replace(/^[-–—:;,]+|[-–—:;,]+$/g, '');
    const key = plainKey(bare).replace(/ /g, '');
    return {
      bare, key,
      isYear: /^(19|20)\d{2}$/.test(bare),
      isNoise: NOISE_TOKENS.has(key) || /^\d{3,4}p$/i.test(bare)
        || /^\d+(?:[.,]\d+)?(?:gb|mb|kb)$/i.test(bare)
        || /^(?:5|7)[.,]1$/.test(bare),
      ambiguous: AMBIGUOUS_NOISE_TOKENS.has(key),
    };
  }).filter((info) => info.bare);
  for (let i = 0; i < tokenInfo.length; i++) {
    const { bare, isYear, isNoise, ambiguous } = tokenInfo[i];
    if (isNoise && ambiguous) {
      // Título legítimo: palavra ambígua seguida de palavra de verdade
      // (Free Guy, Full Metal, The Final Girls) ou sozinha (Drive) fica.
      // Cauda de release ("Sereia Free", "Sereia Drive 1080p",
      // "Sereia Completo Dublado") continua saindo e corta o resto.
      const next = tokenInfo[i + 1];
      const nextIsTitleWord = Boolean(next && !next.isNoise && !next.isYear
        && /[a-zA-ZÀ-ÿ]{2,}/.test(next.bare));
      const onlyArticleBefore = kept.every((word) =>
        /^(o|a|os|as|um|uma|the)$/i.test(plainKey(word)));
      const hasLaterTitleWord = tokenInfo.slice(i + 1).some((info) =>
        !info.isNoise && !info.isYear && /[a-zA-ZÀ-ÿ]{2,}/.test(info.bare));
      if ((!next || !hasLaterTitleWord) && (!kept.length || onlyArticleBefore)) {
        // Palavra ambígua sozinha antes de ano/ruído é o título: "Drive
        // (2011) Dublado" é Drive, não ano solto.
        kept.push(bare);
        continue;
      }
      if (nextIsTitleWord) {
        kept.push(bare);
        continue;
      }
      if (kept.length) break;
      continue;
    }
    if (isNoise) {
      if (kept.length) break;
      continue;
    }
    if (isYear) {
      // Ano no fim/meio sai do nome; ano sozinho ou abrindo o título
      // ("1917", "2001: Uma Odisseia") é o próprio nome e fica.
      if (kept.length) break;
      kept.push(bare);
      continue;
    }
    kept.push(bare);
  }
  // Ano que abriu mas era só ano de arquivo ("2023 Sereia dublado"):
  // com título de verdade depois e ruído cortado, o ano sai também.
  const yearCount = rawTokens.filter((t) => /^(19|20)\d{2}$/.test(t.replace(/[^0-9]/g, ''))).length;
  if (kept.length > 1 && /^(19|20)\d{2}$/.test(kept[0]) && yearCount <= 1
    && kept.slice(1).some((w) => /[a-zA-ZÀ-ÿ]{3,}/.test(w))
    && Number(kept[0]) >= 1990) {
    // "2001 Uma Odisseia" continua: ano antigo abrindo é título.
    kept.shift();
  }
  text = kept.join(' ')
    .replace(/\s+[-–—:]\s*$/g, '')
    .replace(/^\s*[-–—:]\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return titleCasePretty(text).slice(0, 120).trim();
}

const ORDINAL_WORDS: Record<string, number> = {
  primeira: 1, primeiro: 1, segunda: 2, segundo: 2, terceira: 3, terceiro: 3,
  quarta: 4, quarto: 4, quinta: 5, quinto: 5, sexta: 6, sexto: 6,
  setima: 7, setimo: 7, oitava: 8, oitavo: 8, nona: 9, nono: 9,
  decima: 10, decimo: 10, undecima: 11, duodecima: 12,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6,
  seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12,
  thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16,
  seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20,
};

const CARDINAL_WORDS: Record<string, number> = {
  um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5,
  seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, onze: 11, doze: 12,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20,
};

function wordNumber(word: string): number | undefined {
  const key = word.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return ORDINAL_WORDS[key] || CARDINAL_WORDS[key];
}

function romanToNumber(roman: string): number {
  const values: Record<string, number> = { I: 1, V: 5, X: 10, L: 50 };
  let total = 0;
  const up = roman.toUpperCase();
  for (let i = 0; i < up.length; i++) {
    const cur = values[up[i]] || 0;
    const next = values[up[i + 1]] || 0;
    total += cur < next ? -cur : cur;
  }
  return total;
}

// Legenda de canal vem de todo jeito: digito decorado (𝟏, １), "1ª temporada",
// "1º episódio", "primeira temporada", "temporada II", "Season1Episode1".
// Normaliza tudo para "temporada N episodio M" antes de reconhecer, para
// canal de uma serie so agrupar inteiro, sem limite de temporadas.
export function normalizeSeasonText(raw: string): string {
  let text = (raw || '').normalize('NFKC');
  text = text.replace(/(season|temporada|temp)(\d{1,3})(episode|episodio|ep)(\d{1,5})/gi, '$1 $2 $3 $4');
  // Ingles: "1st season", "season 1st", "2nd episode", "episode 2nd".
  text = text.replace(/\b(\d{1,3})(?:st|nd|rd|th)\s+(season|temporada|episode|epis[oó]dio)\b/gi, '$2 $1');
  text = text.replace(/\b(season|temporada|episode|epis[oó]dio)\s+(\d{1,5})(?:st|nd|rd|th)\b/gi, '$1 $2');
  // Palavra antes ou depois: "first season", "season one", "temporada um",
  // "second episode", "episode two", "episodio um" (edicao manual tambem).
  const cardinalWords = Object.keys(CARDINAL_WORDS).join('|');
  const ordinalWords = Object.keys(ORDINAL_WORDS).join('|');
  text = text.replace(
    new RegExp(`\\b(season|temporada|episode|epis[oó]dio)\\s+(${cardinalWords})\\b`, 'gi'),
    (_m, label: string, word: string) => `${label} ${wordNumber(word) || 1}`
  );
  text = text.replace(
    new RegExp(`\\b(${ordinalWords})\\s+(season|temporada|episode|epis[oó]dio)\\b`, 'gi'),
    (_m, word: string, label: string) => `${label} ${wordNumber(word) || 1}`
  );
  // "2 temporada 3 episodio" (sem ª/º): numero antes do rotulo manda.
  // Sem isto, "temporada 3" era lido como temporada 3 (a errada). Mas
  // numero que ja e de outro rotulo nao troca: em "Temporada 1 Episodio
  // 1" o primeiro 1 e da temporada, em "Episodio 3 Temporada 2" o 3 e
  // do episodio.
  const labelBefore = String.raw`(?<!\b(?:temporada|season|series|temp|epis[oó]dio|episode|cap[ií]tulo|ep|cap)\.?\s*)`;
  text = text.replace(new RegExp(`${labelBefore}\\b(\\d{1,3})\\s+(temporada|season)\\b`, 'gi'), 'temporada $1');
  text = text.replace(new RegExp(`${labelBefore}\\b(\\d{1,5})\\s+(epis[oó]dio|episode|cap[ií]tulo)\\b`, 'gi'), 'episodio $1');
  text = text.replace(/\b(\d{1,3})\s*[ªº°a]\s+(temporada|season)\b/gi, 'temporada $1');
  text = text.replace(/\b(\d{1,5})\s*[º°o]\s+(epis[oó]dio|cap[ií]tulo)\b/gi, 'episodio $1');
  text = text.replace(
    /\b(primeira|segunda|terceira|quarta|quinta|sexta|s[eé]tima|oitava|nona|d[eé]cima|und[eé]cima|duod[eé]cima)\s+(temporada|season)\b/gi,
    (_m, word: string) => `temporada ${ORDINAL_WORDS[word.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')] || 1}`
  );
  text = text.replace(/\b(temporada|season)\s+(X{0,3}(?:IX|IV|V?I{1,3})|XL|L)\b/gi, (_m, label: string, roman: string) => `${label} ${romanToNumber(roman)}`);
  // "Episodio III", "EP II", "Capitulo IV": romano depois do rotulo.
  text = text.replace(/\b(epis[oó]dio|episode|ep|cap[ií]tulo|cap)\.?\s+(X{0,3}(?:IX|IV|V?I{1,3})|XL|L)\b/gi, (_m, label: string, roman: string) => `${label} ${romanToNumber(roman)}`);
  return text;
}

export interface CleanSeriesName {
  title: string;
  seasonNumber?: number;
  year: string;
  audioType?: AudioType;
}

// Nome de pasta de serie do Drive: "Show (2020) Dublado 1080p Temporada 2"
// vira titulo "Show", temporada 2, ano 2020. Dublado/qualidade/temporada
// nunca fazem parte do nome exibido nem da identidade da serie, para as
// pastas de temporadas diferentes agruparem numa serie so.
function cleanSeriesNameUncached(rawName: string): CleanSeriesName {
  const raw = normalizeSeasonText(rawName || '');
  const audioType = detectAudioType(raw);
  let text = raw
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\.(mp4|mkv|avi|mov|webm|m4v)$/i, ' ')
    .replace(/[._]+/g, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ');

  let seasonNumber: number | undefined;
  // Pasta/arquivo "Show S02E03" ou "Show T2 EP3": a temporada e a do
  // marcador (S2/T2 = temporada 2) e o marcador inteiro sai do nome.
  const markerMatch = text.match(/\b[st]\s*:?\s*0*(\d{1,3})\s*(?:ep|e|x)\s*:?\s*0*\d{1,5}(?:\s*(?:ep|e|x)\s*0*\d{1,5})?\b/i);
  if (markerMatch) {
    seasonNumber = Number.parseInt(markerMatch[1], 10);
    text = text.replace(markerMatch[0], ' ');
  }
  const seasonPatterns = [
    /\b(?:temporada|season|temp)\.?\s*:?\s*0*(\d{1,3})\b/i,
    /\b0*(\d{1,3})\s*[ªº°a]?\s*(?:temporada|season)\b/i,
    /(?:^|[\s[\]():|\-–—#])(?:s|t)\s*:?\s*0*(\d{1,3})(?=\s*(?:$|[\s[\]():|\-–—#]))/i,
  ];
  for (const re of seasonNumber === undefined ? seasonPatterns : []) {
    const m = text.match(re);
    if (m) {
      seasonNumber = Number.parseInt(m[1], 10);
      text = text.replace(m[0], ' ');
      break;
    }
  }

  let year = '';
  const parenYears = [...text.matchAll(/\(\s*((?:19|20)\d{2})\s*\)/g)].map((m) => m[1]);
  const allYears = [...text.matchAll(/\b((?:19|20)\d{2})\b/g)].map((m) => m[1]);
  const yearCandidate = parenYears[parenYears.length - 1]
    || (allYears.length > 1 ? allYears[allYears.length - 1] : allYears[0] || '');
  if (yearCandidate) {
    const y = Number.parseInt(yearCandidate, 10);
    if (y >= 1900 && y <= 2035) year = String(y);
  }

  text = cleanWorkTitle(
    text.replace(/\b(?:temporada|season|temp)\.?\s*:?\s*0*\d{1,3}\b/gi, ' ').replace(/\b[st]0*\d{1,3}[ex]0*\d{1,5}\b/gi, ' ')
      .replace(/\b(?:19|20)\d{2}\b/g, (m) => (m === year ? ' ' : m))
  );

  // "Episodio 1 da Temporada 2": sem o "da" solto grudado no nome.
  if (seasonNumber !== undefined) text = text.replace(/\s+(?:da|de|do)$/i, '');
  return { title: text.slice(0, 90).trim(), seasonNumber, year, audioType };
}

export function normalizeSeriesKey(rawSeries: string): string {
  return (
    cleanSeriesName(rawSeries).title
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80) || ''
  );
}

function parseEpisodeMetadataUncached(rawText: string, explicitOnly = false): {
  seriesTitle?: string;
  seriesKey?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  episodeTitle?: string;
  // Temporada veio escrita no nome (S2/T2/Temporada 2), nao e o padrao
  // T1 de episodio solto ("EP3"): quem junta titulo+contexto/pasta usa
  // isto para nao trocar a temporada certa pelo padrao.
  seasonExplicit?: boolean;
} {
  if (!rawText) return {};
  const source = normalizeSeasonText(rawText)
    .replace(/\.(mp4|mkv|avi|mov|webm|m4v|srt|ass)$/i, ' ')
    // Nome de arquivo do Drive/Telegram vem pontuado: "Show.S02E03.1080p"
    // e "Show_S02_E03" sao S02E03 do mesmo jeito que com espacos.
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let seasonNumber: number | undefined;
  let episodeNumber: number | undefined;
  let matchedToken = '';

  // Patterns ordered from most explicit to general:
  // S01E02, T01E02, S1 E2, 1x02
  const seMatch = source.match(/(?:^|[\s[\]():|\-–—#])(?:[st]\s*:?\s*(\d{1,3})[\s._\-–—:|[\](){}]*(?:ep|xe|ex|e|x)\s*:?\s*(\d{1,5})(?:\s*(?:ep|e|x)\s*\d{1,5})?|(\d{1,3})\s*x\s*(\d{1,5}))\b/i);
  if (seMatch) {
    seasonNumber = Number.parseInt(seMatch[1] || seMatch[3] || '1', 10);
    episodeNumber = Number.parseInt(seMatch[2] || seMatch[4], 10);
    matchedToken = seMatch[0];
  }

  // Temporada 13 Episodio 1, T13 EP01, Season 2 Episode 3
  if (episodeNumber === undefined) {
    const longMatch = source.match(
      /\b(?:temporada|season|series|temp|[st])\.?\s*:?\s*0*(\d{1,3})\b[\s._\-–—:|,[\](){}]*(?:episode|ep(?:is[oó]dio)?|cap(?:[ií]tulo)?|e)\.?\s*[-:#]?\s*0*(\d{1,5})\b/i
    );
    if (longMatch) {
      seasonNumber = Number.parseInt(longMatch[1], 10);
      episodeNumber = Number.parseInt(longMatch[2], 10);
      matchedToken = longMatch[0];
    }
  }

  // Episodio 1 da Temporada 13 / EP01 T13 (ordem invertida na legenda)
  if (episodeNumber === undefined) {
    const reverseMatch = source.match(
      /\b(?:episode|ep(?:is[oó]dio)?|cap(?:[ií]tulo)?|e)\.?\s*[-:#]?\s*0*(\d{1,5})\b[\s._\-–—:|,[\](){}]*(?:da\s+|de\s+|of\s+)?(?:temporada|season|series|temp|[st])\.?\s*:?\s*0*(\d{1,3})\b/i
    );
    if (reverseMatch) {
      episodeNumber = Number.parseInt(reverseMatch[1], 10);
      seasonNumber = Number.parseInt(reverseMatch[2], 10);
      matchedToken = reverseMatch[0];
    }
  }

  // 13a temporada, episodio 1
  if (episodeNumber === undefined) {
    const ordinalMatch = source.match(
      /\b0*(\d{1,3})\s*[ªº°a]?\s*(?:temporada|season)\b[\s._\-–—:|,[\](){}]*(?:episode|ep(?:is[oó]dio)?|cap(?:[ií]tulo)?|e)\.?\s*[-:#]?\s*0*(\d{1,5})\b/i
    );
    if (ordinalMatch) {
      seasonNumber = Number.parseInt(ordinalMatch[1], 10);
      episodeNumber = Number.parseInt(ordinalMatch[2], 10);
      matchedToken = ordinalMatch[0];
    }
  }

  // S01 - 02 / Season 1 - 02 / Temporada 2 - 03: temporada escrita com
  // episodio solto depois ja e marcador explicito de serie, inclusive em
  // arquivo individual. Numero solto SEM temporada ("Filme - 2") continua
  // continuacao, e ano depois da temporada ("Temporada 2 2024") nao e EP.
  if (episodeNumber === undefined) {
    const bareMatch = source.match(
      /\b(?:temporada|season|series|temp|[st])\.?\s*:?\s*0*(\d{1,3})\b[\s._\-–—:|,\[\](){}]+0*(\d{1,5})\b/i
    );
    const bareEpisode = bareMatch ? Number.parseInt(bareMatch[2], 10) : NaN;
    if (bareMatch && !(bareEpisode >= 1900 && bareEpisode <= 2099)) {
      seasonNumber = Number.parseInt(bareMatch[1], 10);
      episodeNumber = bareEpisode;
      matchedToken = bareMatch[0];
    }
  }

  // Ep 01, EP.02, Episódio 03, Capítulo 04, Cap 5, E01 solto. "Parte 2"
  // nunca é episódio: é continuação de filme ("Filme Parte 2" é outra
  // obra). "E 2024" e ano, nao episodio.
  if (episodeNumber === undefined) {
    const epMatch = source.match(
      /(?:^|[\s[\]():|\-–—#])(ep(?:is[oó]dio)?|cap(?:[ií]tulo)?|e)\.?\s*[-:#]?\s*0*(\d{1,5})\b/i);
    const epCandidate = epMatch ? Number.parseInt(epMatch[2], 10) : NaN;
    if (epMatch && !(epMatch[1].toLowerCase() === 'e' && epCandidate >= 1900 && epCandidate <= 2099)) {
      episodeNumber = epCandidate;
      matchedToken = epMatch[0];
    }
  }

  // Trailing " - 01" or "(1/20)" or "#01" (só legenda/canal; arquivo
  // individual com número no fim continua filme).
  if (episodeNumber === undefined && !explicitOnly) {
    const slashMatch = source.match(/\(\s*0*(\d{1,3})\s*\/\s*\d{1,3}\s*\)/);
    if (slashMatch) {
      episodeNumber = Number.parseInt(slashMatch[1], 10);
      matchedToken = slashMatch[0];
    }
  }

  if (episodeNumber === undefined && !explicitOnly) {
    const trailMatch = source.match(/(?:[-–—|:]\s*|#)0*(\d{1,3})(?:\s*fim|\s*final)?$/i);
    if (trailMatch) {
      const candidate = Number.parseInt(trailMatch[1], 10);
      // Avoid confusing years (1900..2099) with episode numbers
      if (candidate > 0 && candidate <= 400) {
        episodeNumber = candidate;
        matchedToken = trailMatch[0];
      }
    }
  }

  // S00 (especiais) e EP0 (piloto) sao posicoes proprias: nao viram
  // T1 EP1 nem somem, senao tocam a temporada/episodio de outro.
  if (episodeNumber === undefined || !Number.isFinite(episodeNumber) || episodeNumber < 0) {
    return {};
  }
  const seasonExplicit = seasonNumber !== undefined;

  // Nome do episodio depois do marcador: "Serie S01E02 - O comeco dublado"
  let episodeTitle: string | undefined;
  if (matchedToken) {
    const at = source.toLowerCase().indexOf(matchedToken.trim().toLowerCase());
    const tail = at >= 0 ? source.slice(at + matchedToken.trim().length) : '';
    const cleanedTail = cleanWorkTitle(tail.replace(/^[\s._\-–—:|#]+/, ' '));
    if (cleanedTail.length >= 2 && !/^\d+$/.test(cleanedTail)) episodeTitle = cleanedTail.slice(0, 90);
  }

  // Strip the matched episode marker and trailing separators/year/quality noise to extract clean series name
  let seriesPart = matchedToken ? source.replace(matchedToken, ' ') : source;
  if (episodeTitle) seriesPart = seriesPart.replace(episodeTitle, ' ');
  seriesPart = cleanWorkTitle(seriesPart
    .replace(/\b(?:temp(?:orada)?|season|series)\.?\s*:?\s*0*\d{1,3}\b/gi, ' ')
    .replace(/(?:^|[\s[\]():|\-–—#])[st]\s*:?\s*0*\d{1,3}(?=$|[\s[\]():|\-–—#])/gi, ' ')
    .replace(/\b(novelinha|dorama|mini\s*serie)\b/gi, ' '));

  // Legenda so com o marcador ("13x1", "Temporada 13 Ep 1"): temporada e
  // episodio valem mesmo sem nome da serie na legenda. Quem chama vincula
  // ao canal (e a pessoa pode renomear a serie depois).
  if (seriesPart.length < 2) {
    return { seasonNumber: seasonNumber ?? 1, episodeNumber, episodeTitle, seasonExplicit };
  }
  const seriesKey = normalizeSeriesKey(seriesPart);
  if (!seriesKey) return { seasonNumber: seasonNumber ?? 1, episodeNumber, episodeTitle, seasonExplicit };

  return {
    seriesTitle: seriesPart.slice(0, 90),
    seriesKey,
    seasonNumber: seasonNumber ?? 1,
    episodeNumber,
    episodeTitle,
    seasonExplicit,
  };
}

export interface ParseCleanMediaTitleOptions {
  // Arquivo/link individual: episódio só com marcador explícito
  // (SxxExx, episódio, capítulo) no próprio nome/título daquele link.
  explicitEpisodeOnly?: boolean;
  // Contexto é de outros itens (caption com vários links, página com
  // vários títulos): não herda episódio, ano, áudio nem nome dele.
  ignoreContext?: boolean;
}

function parseCleanMediaTitleUncached(
  rawTitle: string,
  rawContext = '',
  options: ParseCleanMediaTitleOptions = {},
): ParsedTitleResult {
  const context = options.ignoreContext ? '' : rawContext;
  const combined = `${rawTitle || ''} ${context || ''}`.trim();
  const audioType = detectAudioType(combined);
  const fromTitle = parseEpisodeMetadata(rawTitle, options.explicitEpisodeOnly);
  const fromContext = parseEpisodeMetadata(context, options.explicitEpisodeOnly);
  // Junta titulo + contexto sem perder a temporada escrita num dos dois:
  // "Show EP3" + contexto "Temporada 2" e T2 EP3 (nao T1 EP3), e
  // "Show Temporada 2" + contexto "EP3" tambem. Temporada escrita no
  // titulo manda sobre a do contexto; o T1 padrao de episodio solto
  // nunca apaga temporada escrita. Sem nome em lugar nenhum,
  // temporada/episodio continuam valendo (vinculo ao canal).
  const titleSeasonOnly = cleanSeriesName(rawTitle || '');
  const contextSeasonOnly = context ? cleanSeriesName(context) : undefined;
  const explicitSeason = (fromTitle.seasonExplicit ? fromTitle.seasonNumber : undefined)
    ?? titleSeasonOnly.seasonNumber
    ?? (fromContext.seasonExplicit ? fromContext.seasonNumber : undefined)
    ?? contextSeasonOnly?.seasonNumber;
  const baseEpisode = fromTitle.episodeNumber !== undefined
    ? fromTitle
    : fromContext;
  const namedBase = baseEpisode.seriesKey
    ? baseEpisode
    : fromTitle.seriesKey ? fromTitle
      : fromContext.seriesKey ? fromContext : baseEpisode;
  const episodeInfo = baseEpisode.episodeNumber !== undefined
    ? {
        ...namedBase,
        episodeNumber: baseEpisode.episodeNumber,
        episodeTitle: baseEpisode.episodeTitle || namedBase.episodeTitle,
        seasonNumber: explicitSeason ?? baseEpisode.seasonNumber ?? 1,
        seasonExplicit: explicitSeason !== undefined,
      }
    : namedBase;

  const rawText = normalizeSeasonText(rawTitle || '');
  let year = '';
  const pickYear = (value: string) => {
    const paren = [...value.matchAll(/\(\s*((?:19|20)\d{2})\s*\)/g)].map((m) => m[1]);
    const all = [...value.matchAll(/\b((?:19|20)\d{2})\b/g)].map((m) => m[1]);
    const candidate = paren[paren.length - 1]
      || (all.length > 1 ? all[all.length - 1] : all[0] || '');
    const y = Number.parseInt(candidate, 10);
    return y >= 1900 && y <= 2035 ? String(y) : '';
  };
  year = pickYear(rawText) || pickYear(String(context || ''));
  // Episódio: nome da obra é o da série limpo, nunca o marcador nem a
  // cauda do arquivo. Filme: nome limpo sem ano/ruído (ano fica à parte
  // para vincular, não aparece grudado no card).
  const seasonOnly = titleSeasonOnly;
  let text = episodeInfo.seriesTitle
    ? cleanWorkTitle(episodeInfo.seriesTitle)
    : seasonOnly.seasonNumber !== undefined && seasonOnly.title
      ? seasonOnly.title
      : cleanWorkTitle(rawText.replace(/\b(?:canal|sinopse)\b/gi, ' '));
  if (text.length < 2) {
    text = cleanWorkTitle(context || '');
  }
  const cleanTitle = text.slice(0, 120).trim();
  const displayTitle = cleanTitle;

  // Primeira linha e o nome da serie e a temporada/episodio esta na
  // descricao (ou o contrario ja veio com nome): vincula pelo nome, para
  // nao separar da temporada em que o nome vem na mesma linha do ep.
  let namedEpisode = episodeInfo;
  if (episodeInfo.episodeNumber !== undefined && !episodeInfo.seriesKey && fromTitle.episodeNumber === undefined) {
    const candidate = cleanSeriesName(cleanTitle).title;
    if (
      candidate.length >= 2 &&
      candidate.split(/\s+/).length <= 7 &&
      !/^(video|filme|assistir|download|episodio|ep|temporada|season|capitulo|cap|parte|sinopse)\b/i.test(candidate)
    ) {
      namedEpisode = { ...episodeInfo, seriesTitle: candidate, seriesKey: normalizeSeriesKey(candidate) };
    }
  }

  const canonicalKey = `${cleanTitle
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()}_${year}`;

  // "Sereia Temporada 2" sem episódio é série na temporada 2, não filme:
  // temporada explícita no nome identifica a série mesmo sem episódio.
  const seasonOnlySeries = namedEpisode.episodeNumber === undefined
    && seasonOnly.seasonNumber !== undefined && seasonOnly.title
    && isWorkTitleSafe(seasonOnly.title)
    ? {
        seriesTitle: seasonOnly.title,
        seriesKey: normalizeSeriesKey(seasonOnly.title),
        seasonNumber: seasonOnly.seasonNumber,
        seasonExplicit: true,
      }
    : {};
  return {
    cleanTitle,
    year,
    displayTitle,
    audioType,
    canonicalKey,
    ...(namedEpisode.episodeNumber !== undefined ? namedEpisode : seasonOnlySeries),
  };
}


// Cache limitado: agrupar/vincular repete o mesmo título muitas vezes e
// reparsear tudo a cada atualização de fonte travava o toque.
const cleanWorkTitleCache = new Map<string, string>();
export function cleanWorkTitle(rawTitle: string): string {
  const key = String(rawTitle || '');
  const cached = cleanWorkTitleCache.get(key);
  if (cached !== undefined) return cached;
  const result = cleanWorkTitleUncached(key);
  if (cleanWorkTitleCache.size > 6000) cleanWorkTitleCache.clear();
  cleanWorkTitleCache.set(key, result);
  return result;
}

const cleanSeriesNameCache = new Map<string, CleanSeriesName>();
export function cleanSeriesName(rawName: string): CleanSeriesName {
  const key = String(rawName || '');
  const cached = cleanSeriesNameCache.get(key);
  if (cached) return { ...cached };
  const result = cleanSeriesNameUncached(key);
  if (cleanSeriesNameCache.size > 4000) cleanSeriesNameCache.clear();
  cleanSeriesNameCache.set(key, result);
  return { ...result };
}

const episodeMetadataCache = new Map<string, ReturnType<typeof parseEpisodeMetadataUncached>>();
export function parseEpisodeMetadata(
  rawText: string,
  explicitOnly = false,
): ReturnType<typeof parseEpisodeMetadataUncached> {
  const text = String(rawText || '');
  const key = `${explicitOnly ? 'explicit' : 'legenda'}\0${text}`;
  if (text.length > 2000) return parseEpisodeMetadataUncached(text, explicitOnly);
  const cached = episodeMetadataCache.get(key);
  if (cached) return { ...cached };
  const result = parseEpisodeMetadataUncached(text, explicitOnly);
  if (episodeMetadataCache.size > 4000) episodeMetadataCache.clear();
  episodeMetadataCache.set(key, result);
  return { ...result };
}

const cleanMediaTitleCache = new Map<string, ParsedTitleResult>();
/** Episódio só com marcador explícito no próprio texto (SxxExx/episódio/capítulo). */
export function parseExplicitEpisodeMetadata(rawText: string): ReturnType<typeof parseEpisodeMetadataUncached> {
  return parseEpisodeMetadata(rawText, true);
}

export function parseCleanMediaTitle(
  rawTitle: string,
  rawContext = '',
  options: ParseCleanMediaTitleOptions = {},
): ParsedTitleResult {
  const title = String(rawTitle || '');
  const context = String(rawContext || '');
  if (title.length + context.length > 2500) return parseCleanMediaTitleUncached(title, context, options);
  const key = `${title}\0${context}\0${options.explicitEpisodeOnly ? 'e' : ''}${options.ignoreContext ? 'i' : ''}`;
  const cached = cleanMediaTitleCache.get(key);
  if (cached) return { ...cached };
  const result = parseCleanMediaTitleUncached(title, context, options);
  if (cleanMediaTitleCache.size > 6000) cleanMediaTitleCache.clear();
  cleanMediaTitleCache.set(key, result);
  return { ...result };
}
