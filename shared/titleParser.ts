import type { AudioType } from './types.js';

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
  text = text.replace(/\b(\d{1,3})\s*[ªº°a]\s+(temporada|season)\b/gi, 'temporada $1');
  text = text.replace(/\b(\d{1,5})\s*[º°o]\s+(epis[oó]dio|cap[ií]tulo)\b/gi, 'episodio $1');
  text = text.replace(
    /\b(primeira|segunda|terceira|quarta|quinta|sexta|s[eé]tima|oitava|nona|d[eé]cima|und[eé]cima|duod[eé]cima)\s+(temporada|season)\b/gi,
    (_m, word: string) => `temporada ${ORDINAL_WORDS[word.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')] || 1}`
  );
  text = text.replace(/\b(temporada|season)\s+(X{0,3}(?:IX|IV|V?I{1,3})|XL|L)\b/gi, (_m, label: string, roman: string) => `${label} ${romanToNumber(roman)}`);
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
export function cleanSeriesName(rawName: string): CleanSeriesName {
  const raw = normalizeSeasonText(rawName || '');
  const audioType = detectAudioType(raw);
  let text = raw
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\.(mp4|mkv|avi|mov|webm|m4v)$/i, ' ')
    .replace(/[._]+/g, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ');

  let seasonNumber: number | undefined;
  const seasonPatterns = [
    /\b(?:temporada|season|temp)\.?\s*:?\s*0*(\d{1,3})\b/i,
    /\b0*(\d{1,3})\s*[ªº°a]?\s*(?:temporada|season)\b/i,
    /(?:^|[\s[\]():|\-–—#])(?:s|t)\s*:?\s*0*(\d{1,3})(?=\s*(?:$|[\s[\]():|\-–—#]))/i,
  ];
  for (const re of seasonPatterns) {
    const m = text.match(re);
    if (m) {
      seasonNumber = Number.parseInt(m[1], 10);
      text = text.replace(m[0], ' ');
      break;
    }
  }

  let year = '';
  const yearMatch = text.match(/\(?\b((?:19|20)\d{2})\)?/);
  if (yearMatch) {
    const y = Number.parseInt(yearMatch[1], 10);
    if (y >= 1900 && y <= 2029) year = String(y);
  }

  text = text
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\(\s*(?:19|20)\d{2}\s*\)/g, ' ')
    .replace(/\((?:dub|leg|dublado|legendado|dual|hd|full\s*hd|4k|1080p|720p|480p|web-?dl|bluray|bdrip|mp4|mkv)[^)]*\)/gi, ' ')
    .replace(/\b(2160p|1080p|720p|480p|360p|4k|uhd|fhd|hd|sd|hdr10?|dv)\b/gi, ' ')
    .replace(/\b(web-?dl|webrip|bluray|blu-ray|bdrip|hdrip|dvdrip|camrip|hdcam|hdtv|x264|x265|h\.?264|h\.?265|hevc|avc|aac|ac3|eac3|dts|5\.1|7\.1|10bit|8bit|remux)\b/gi, ' ')
    .replace(/\b(dublado|legendado|dual[\s-]*audio|dual|dub|leg|nacional|pt-?br|portugues|português|ingles|inglês|english|subbed|completo|completa|assistir|baixar|download)\b/gi, ' ')
    .replace(/\b(?:temporada|season|temp)\.?\s*:?\s*0*\d{1,3}\b/gi, ' ')
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:gb|mb|kb)\b/gi, ' ')
    .replace(/\b(?:19|20)\d{2}\b/g, (m) => (m === year ? ' ' : m))
    .replace(/[|•★☆🎬🎥🍿📺🔥✨📥📲►▸]+/g, ' ')
    .replace(/[-–—:#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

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

export function parseEpisodeMetadata(rawText: string): {
  seriesTitle?: string;
  seriesKey?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  episodeTitle?: string;
} {
  if (!rawText) return {};
  const source = normalizeSeasonText(rawText)
    .replace(/\.(mp4|mkv|avi|mov|webm|m4v|srt|ass)$/i, ' ')
    .replace(/_/g, ' ')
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
  if (!episodeNumber) {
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
  if (!episodeNumber) {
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
  if (!episodeNumber) {
    const ordinalMatch = source.match(
      /\b0*(\d{1,3})\s*[ªº°a]?\s*(?:temporada|season)\b[\s._\-–—:|,[\](){}]*(?:episode|ep(?:is[oó]dio)?|cap(?:[ií]tulo)?|e)\.?\s*[-:#]?\s*0*(\d{1,5})\b/i
    );
    if (ordinalMatch) {
      seasonNumber = Number.parseInt(ordinalMatch[1], 10);
      episodeNumber = Number.parseInt(ordinalMatch[2], 10);
      matchedToken = ordinalMatch[0];
    }
  }

  // S01 - 02 / Season 1 - 02 (temporada com episodio solto depois)
  if (!episodeNumber) {
    const bareMatch = source.match(
      /\b(?:temporada|season|series|temp|[st])\.?\s*:?\s*0*(\d{1,3})\b[\s._\-–—:|,\[\](){}]+0*(\d{1,5})\b/i
    );
    if (bareMatch) {
      seasonNumber = Number.parseInt(bareMatch[1], 10);
      episodeNumber = Number.parseInt(bareMatch[2], 10);
      matchedToken = bareMatch[0];
    }
  }

  // Ep 01, EP.02, Episódio 03, Capítulo 04, Cap 5, Parte 6
  if (!episodeNumber) {
    const epMatch = source.match(
      /(?:^|[\s[\]():|\-–—#])(?:ep(?:is[oó]dio)?|cap(?:[ií]tulo)?|parte?|part)\.?\s*[-:#]?\s*0*(\d{1,5})\b/i
    );
    if (epMatch) {
      episodeNumber = Number.parseInt(epMatch[1], 10);
      matchedToken = epMatch[0];
    }
  }

  // Trailing " - 01" or "(1/20)" or "#01"
  if (!episodeNumber) {
    const slashMatch = source.match(/\(\s*0*(\d{1,3})\s*\/\s*\d{1,3}\s*\)/);
    if (slashMatch) {
      episodeNumber = Number.parseInt(slashMatch[1], 10);
      matchedToken = slashMatch[0];
    }
  }

  if (!episodeNumber) {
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

  if (!episodeNumber || !Number.isFinite(episodeNumber) || episodeNumber <= 0) {
    return {};
  }

  // Nome do episodio depois do marcador: "Serie S01E02 - O comeco dublado"
  let episodeTitle: string | undefined;
  if (matchedToken) {
    const at = source.toLowerCase().indexOf(matchedToken.trim().toLowerCase());
    const tail = at >= 0 ? source.slice(at + matchedToken.trim().length) : '';
    const cleanedTail = tail
      .replace(/^[\s._\-–—:|#]+/, ' ')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\b(2160p|1080p|720p|480p|360p|4k|uhd|fhd|hd|dublado|legendado|dual[\s-]*audio|dual|dub|leg|nacional|pt-?br|completo|completa|web-?dl|webrip|bluray|x264|x265|hevc|aac)\b/gi, ' ')
      .replace(/[-–—:|#•]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleanedTail.length >= 2 && !/^\d+$/.test(cleanedTail)) episodeTitle = cleanedTail.slice(0, 90);
  }

  // Strip the matched episode marker and trailing separators/year/quality noise to extract clean series name
  let seriesPart = matchedToken ? source.replace(matchedToken, ' ') : source;
  if (episodeTitle) seriesPart = seriesPart.replace(episodeTitle, ' ');
  seriesPart = seriesPart
    .replace(/\b(?:temp(?:orada)?|season|series)\.?\s*:?\s*0*\d{1,3}\b/gi, ' ')
    .replace(/(?:^|[\s[\]():|\-–—#])[st]\s*:?\s*0*\d{1,3}(?=$|[\s[\]():|\-–—#])/gi, ' ')
    .replace(/[\[\](){}]/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:19|20)\d{2}\)/g, ' ')
    .replace(/\b(2160p|1080p|720p|480p|360p|dublado|legendado|dual[\s-]*audio|dual|dub|leg|nacional|pt-?br|hd|full\s*hd|completo|novelinha|dorama|mini\s*serie)\b/gi, ' ')
    .replace(/[-–—:|#•]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Legenda so com o marcador ("13x1", "Temporada 13 Ep 1"): temporada e
  // episodio valem mesmo sem nome da serie na legenda. Quem chama vincula
  // ao canal (e a pessoa pode renomear a serie depois).
  if (seriesPart.length < 2) {
    return { seasonNumber: seasonNumber || 1, episodeNumber, episodeTitle };
  }
  const seriesKey = normalizeSeriesKey(seriesPart);
  if (!seriesKey) return { seasonNumber: seasonNumber || 1, episodeNumber, episodeTitle };

  return {
    seriesTitle: seriesPart.slice(0, 90),
    seriesKey,
    seasonNumber: seasonNumber || 1,
    episodeNumber,
    episodeTitle,
  };
}

export function parseCleanMediaTitle(rawTitle: string, rawContext = ''): ParsedTitleResult {
  const combined = `${rawTitle || ''} ${rawContext || ''}`.trim();
  const audioType = detectAudioType(combined);
  const fromTitle = parseEpisodeMetadata(rawTitle);
  const fromContext = parseEpisodeMetadata(rawContext);
  // Legenda "13x1" + nome do arquivo com a serie: junta os dois. Sem nome
  // em lugar nenhum, temporada/episodio continuam valendo (vinculo ao canal).
  const episodeInfo = fromTitle.seriesKey
    ? fromTitle
    : fromContext.seriesKey
      ? { ...fromContext, seasonNumber: fromTitle.seasonNumber || fromContext.seasonNumber, episodeNumber: fromTitle.episodeNumber || fromContext.episodeNumber }
      : (fromTitle.episodeNumber ? fromTitle : fromContext);

  let text = normalizeSeasonText(rawTitle || '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/t\.me\/\S+/gi, ' ')
    .replace(/@[a-zA-Z0-9_]+/g, ' ')
    .replace(/\.(mp4|mkv|avi|mov|webm|m4v|srt|ass)$/i, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
    .replace(/_/g, ' ');

  if (!text.includes(' ') && text.includes('.')) {
    text = text.replace(/\./g, ' ');
  }

  let year = '';
  const yearParenMatch = text.match(/\(?\b((?:19|20)\d{2})\b\)?/);
  if (yearParenMatch) {
    const y = Number.parseInt(yearParenMatch[1], 10);
    if (y >= 1900 && y <= 2029) {
      year = String(y);
    }
  }

  text = text
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\(\s*(?:19|20)\d{2}\s*\)/g, ' ')
    .replace(/\((?:dub|leg|dublado|legendado|dual|hd|full\s*hd|4k|1080p|720p|480p|web-?dl|bluray|bdrip|mp4|mkv)[^)]*\)/gi, ' ');

  text = text
    .replace(/\b(2160p|1080p|720p|480p|360p|4k|uhd|fhd|hd|sd|hdr10?|dv)\b/gi, ' ')
    .replace(/\b(web-?dl|webrip|bluray|blu-ray|bdrip|hdrip|dvdrip|camrip|hdcam|hdtv|x264|x265|h\.?264|h\.?265|hevc|avc|aac|ac3|eac3|dts|5\.1|7\.1|10bit|8bit)\b/gi, ' ')
    .replace(/\b(dublado|legendado|dual[\s-]*audio|dual|dub|leg|nacional|pt-?br|portugues|ingles|english|subbed|completo|assistir|baixar|download|canal|sinopse|filme|series?)\b/gi, ' ')
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:gb|mb|kb)\b/gi, ' ')
    .replace(/\b(?:19|20)\d{2}\b/g, (m) => (m === year ? ' ' : m))
    .replace(/[|•★☆🎬🎥🍿📺🔥✨📥📲►▸—–]+/g, ' ')
    .replace(/[-–—:]+\s*$/g, ' ')
    .replace(/^\s*[-–—:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (text.length < 2) {
    text = (rawTitle || 'Vídeo').replace(/[@#]\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Vídeo';
  }

  const cleanTitle = text.slice(0, 120).trim();
  const displayTitle = year ? `${cleanTitle} (${year})` : cleanTitle;

  // Primeira linha e o nome da serie e a temporada/episodio esta na
  // descricao (ou o contrario ja veio com nome): vincula pelo nome, para
  // nao separar da temporada em que o nome vem na mesma linha do ep.
  let namedEpisode = episodeInfo;
  if (episodeInfo.episodeNumber && !episodeInfo.seriesKey && !fromTitle.episodeNumber) {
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

  return {
    cleanTitle,
    year,
    displayTitle,
    audioType,
    canonicalKey,
    ...(namedEpisode.episodeNumber ? namedEpisode : {}),
  };
}
