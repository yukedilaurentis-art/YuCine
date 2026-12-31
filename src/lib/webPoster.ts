// Capa e nome automaticos de filme, serie e episodio: pesquisa pelo nome,
// copia o link da capa que aparecer e cola em todos, e de quebra arruma o
// nome exibido para o nome certinho da obra (so o nome, ano separado),
// tirando arroba, hashtag e excesso da legenda. A pesquisa sempre leva a
// palavra-chave do tipo (filme ou serie) e so aceita link de capa de
// filme/serie (iTunes filme/temporada, TVmaze serie, Wikipedia com a
// palavra filme/serie na busca): nada de imagem aleatoria. Fontes gratis e sem chave
// (iTunes, TVmaze, Wikipedia), todas ao mesmo tempo, sem limite de
// pesquisas. Capa e nome ficam guardados no aparelho pelo nome pesquisado,
// entao o mesmo filme/serie nasce igual em qualquer tela. Nome/capa que a
// pessoa editou na mao nunca passam por aqui (quem chama nao pede).

export interface WebArt {
  poster: string;
  name: string;
  year: string;
}

const EMPTY_ART: WebArt = { poster: '', name: '', year: '' };
const webArtCache = new Map<string, Promise<WebArt>>();
const FAIL_COOLDOWN_MS = 10 * 1000;
// Avisa a tela quando um nome novo chega, para o card trocar na hora.
export const WEB_ART_EVENT = 'yucine-nome-auto';

// Tira arroba de canal, hashtag, link, emoji e excesso da legenda.
function stripHandlesAndNoise(title: string): string {
  return (title || '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\b(?:t\.me|telegram\.me)\/\S+/gi, ' ')
    .replace(/@[a-zA-Z0-9_.]+/g, ' ')
    .replace(/#[^\s#]+/g, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, ' ');
}

export function cleanPosterSearchTitle(title: string): string {
  return stripHandlesAndNoise(title)
    .replace(/[._]+/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(dublado|legendado|dual|audio|dub|leg|nacional|pt-?br|hd|fullhd|1080p|720p|480p|4k|web-?dl|bluray|remux|x264|x265|hevc|completo|completa)\b/gi, ' ')
    .replace(/\b(temporada|temp|season|episodio|episódio|ep|capitulo|capítulo|cap|parte|part)\s*\d+\b/gi, ' ')
    .replace(/\bS\d{1,3}\s*(?:E|EP)\d{1,4}\b/gi, ' ')
    .replace(/\b\d{1,3}\s*x\s*\d{1,4}\b/gi, ' ')
    .replace(/\b(?:t|s)\d{1,3}\s*(?:ep|e)\d{1,4}\b/gi, ' ')
    .replace(/[|•★☆►▸]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Nome bonito sem depender da internet: so o nome, sem arroba, sem ano,
// sem qualidade/audio/temporada e sem separador sobrando nas pontas.
// "INTERESTELAR (2014) Dublado 1080p @canal" -> "Interestelar".
export function prettyMediaTitle(rawTitle: string): string {
  let text = stripHandlesAndNoise(rawTitle)
    .replace(/\.(mp4|mkv|avi|mov|webm|m4v)$/i, ' ')
    .replace(/[._]+/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:19|20)\d{2}\)/g, ' ')
    .replace(/\((?:dub|leg|dublado|legendado|dual|hd|full\s*hd|4k|1080p|720p|480p|web-?dl|bluray|bdrip|mp4|mkv)[^)]*\)/gi, ' ')
    .replace(/\b(2160p|1080p|720p|480p|360p|4k|uhd|fhd|hd|sd|hdr10?|dv)\b/gi, ' ')
    .replace(/\b(web-?dl|webrip|bluray|blu-ray|bdrip|hdrip|dvdrip|camrip|hdcam|hdtv|x264|x265|h\.?264|h\.?265|hevc|avc|aac|ac3|eac3|dts|5\.1|7\.1|10bit|8bit|remux)\b/gi, ' ')
    .replace(/\b(dublado|legendado|dual[\s-]*audio|dual|dub|leg|nacional|pt-?br|portugues|português|ingles|inglês|english|subbed|completo|completa|assistir|baixar|download)\b/gi, ' ')
    .replace(/\b(?:temporada|season|temp)\.?\s*:?\s*0*\d{1,3}\b/gi, ' ')
    .replace(/\bS\d{1,3}\s*(?:E|EP)\d{1,4}\b/gi, ' ')
    .replace(/\b\d{1,3}\s*x\s*\d{1,4}\b/gi, ' ')
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:gb|mb|kb)\b/gi, ' ')
    .replace(/[|•★☆►▸]+/g, ' ')
    .replace(/\s*[-–—:]\s*$/g, ' ')
    .replace(/^\s*[-–—:]\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Ano solto no fim sai do nome (ano fica separado, embaixo do nome).
  text = text.replace(/\s+\b(?:19|20)\d{2}\b\s*$/g, '').trim();
  if (text.length < 2) return (rawTitle || '').trim();
  // Tudo maiusculo ou tudo minusculo vira nome arrumadinho; nome ja com
  // maiuscula/minuscula misturadas fica como esta.
  const letters = text.replace(/[^a-zA-ZÀ-ÿ]/g, '');
  if (letters && (letters === letters.toUpperCase() || letters === letters.toLowerCase())) {
    const small = new Set(['a', 'o', 'e', 'de', 'da', 'do', 'das', 'dos', 'em', 'no', 'na', 'nos', 'nas', 'um', 'uma', 'the', 'of', 'and', 'in', 'on', 'to']);
    text = text.toLowerCase().split(' ').map((word, i) =>
      i > 0 && small.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)
    ).join(' ');
  }
  return text.slice(0, 90).trim();
}

export type PosterKind = 'movie' | 'series';

function cacheKeyFor(cleanTitle: string, year?: string, kind: PosterKind = 'movie'): string {
  // Uma capa e um nome so por obra e tipo: filme e serie de mesmo nome
  // nao trocam capa entre si.
  return `yucine-capa-auto:v8:${kind}:${cleanTitle.toLowerCase()}|${year || ''}`;
}

function readCachedArt(cleanTitle: string, year?: string, kind: PosterKind = 'movie'): WebArt | null {
  try {
    const raw = localStorage.getItem(cacheKeyFor(cleanTitle, year, kind))
      || localStorage.getItem(`yucine-capa-auto:v7:${cleanTitle.toLowerCase()}|${year || ''}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WebArt>;
      if (parsed && (parsed.poster || parsed.name)) {
        return { poster: parsed.poster || '', name: parsed.name || '', year: parsed.year || '' };
      }
    }
  } catch { /* sem cache */ }
  return null;
}

async function fetchJson(url: string, timeoutMs = 2500): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function yearOf(dateText?: string): string {
  const match = (dateText || '').match(/\b((?:19|20)\d{2})\b/);
  return match ? match[1] : '';
}

// "Sereia, Season 2" / "Sereia: Temporada 2" -> "Sereia".
function stripSeasonSuffix(name: string): string {
  return (name || '')
    .replace(/[,:]?\s*(?:season|temporada|series)\s*\d{1,3}\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// iTunes: filme e temporada de serie na mesma pesquisa, primeira capa,
// com o nome certinho e o ano da mesma obra.
async function searchItunes(term: string, kind: PosterKind): Promise<WebArt> {
  // Palavra-chave do tipo na pesquisa e entidade so daquele tipo: o link
  // que volta e capa de filme (movie) ou de temporada de serie (tvSeason).
  const keyword = kind === 'series' ? 'série' : 'filme';
  const entity = kind === 'series' ? 'tvSeason' : 'movie';
  const data = await fetchJson(
    `https://itunes.apple.com/search?term=${encodeURIComponent(`${term} ${keyword}`)}&media=movie&entity=${entity}&limit=5&country=BR`
  ) as { results?: Array<{ artworkUrl100?: string; trackName?: string; collectionName?: string; releaseDate?: string }> } | null;
  const first = (data?.results || []).find((r) => r.artworkUrl100);
  if (!first?.artworkUrl100) return EMPTY_ART;
  return {
    poster: first.artworkUrl100.replace('100x100', '400x400'),
    name: stripSeasonSuffix(first.trackName || first.collectionName || ''),
    year: yearOf(first.releaseDate),
  };
}

// TVmaze: primeira serie que aparecer com poster, nome e ano de estreia.
async function searchTvMaze(term: string): Promise<WebArt> {
  const data = await fetchJson(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(term)}`) as
    Array<{ show?: { name?: string; premiered?: string; image?: { original?: string; medium?: string } } }> | null;
  if (!Array.isArray(data)) return EMPTY_ART;
  const first = data.find((entry) => entry.show?.image?.medium || entry.show?.image?.original);
  if (!first?.show) return EMPTY_ART;
  return {
    poster: first.show.image?.medium || first.show.image?.original || '',
    name: stripSeasonSuffix(first.show.name || ''),
    year: yearOf(first.show.premiered),
  };
}

// Wikipedia (pt e en): primeira pagina com imagem. Ajuda nome em portugues
// que nao aparece nas outras fontes. Titulo da pagina vira o nome bonito,
// sem a desambiguacao entre parenteses.
async function searchWikipedia(term: string, lang: 'pt' | 'en', kind: PosterKind): Promise<WebArt> {
  // Busca sempre com a palavra do tipo, para a imagem ser a capa do
  // filme/serie e nao uma foto aleatoria com o mesmo nome.
  const keyword = lang === 'pt'
    ? (kind === 'series' ? 'série de televisão' : 'filme')
    : (kind === 'series' ? 'television series' : 'film');
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: `${term} ${keyword}`,
    gsrlimit: '5',
    prop: 'pageimages',
    piprop: 'thumbnail',
    pithumbsize: '400',
    format: 'json',
    origin: '*',
  });
  const data = await fetchJson(`https://${lang}.wikipedia.org/w/api.php?${params.toString()}`) as
    { query?: { pages?: Record<string, { index?: number; title?: string; thumbnail?: { source?: string } }> } } | null;
  const pages = Object.values(data?.query?.pages || {})
    .sort((a, b) => (a.index || 99) - (b.index || 99));
  const first = pages.find((page) => page.thumbnail?.source);
  if (!first?.thumbnail?.source) return EMPTY_ART;
  return {
    poster: first.thumbnail.source,
    name: stripSeasonSuffix((first.title || '').replace(/\s*\([^)]*\)\s*$/, '')),
    year: '',
  };
}

export function fetchWebArt(cleanTitle: string, year?: string, kind: PosterKind = 'movie'): Promise<WebArt> {
  const cacheKey = cacheKeyFor(cleanTitle, year, kind);
  const existing = webArtCache.get(cacheKey);
  if (existing) return existing;
  const promise = (async (): Promise<WebArt> => {
    const cached = readCachedArt(cleanTitle, year, kind);
    if (cached) return cached;
    // Nome com ano ajuda a achar; sem ano, so o nome. Tudo ao mesmo tempo,
    // primeira capa que chegar e colada, e o nome/ano vem junto dela.
    const term = year ? `${cleanTitle} ${year}` : cleanTitle;
    // Wikipedia entra um instante depois: se a capa das outras fontes
    // chegar nesse tempo, ela vence; senao a Wikipedia preenche.
    const delayed = (ms: number, run: () => Promise<WebArt>) =>
      new Promise<WebArt>((resolve) => setTimeout(() => { void run().then(resolve, () => resolve(EMPTY_ART)); }, ms));
    const attempts = [
      searchItunes(term, kind),
      // TVmaze e so serie: filme nao pesquisa la.
      ...(kind === 'series' ? [searchTvMaze(cleanTitle)] : []),
      delayed(500, () => searchWikipedia(term, 'pt', kind)),
      delayed(800, () => searchWikipedia(cleanTitle, 'en', kind)),
      ...(year ? [searchItunes(cleanTitle, kind)] : []),
    ];
    const art = await Promise.any(
      attempts.map((attempt) => attempt.then((a) => (a.poster ? a : Promise.reject(new Error('sem capa')))))
    ).catch(() => EMPTY_ART);
    if (art.poster) {
      try { localStorage.setItem(cacheKey, JSON.stringify(art)); } catch { /* ignore */ }
      if (art.name) {
        try { window.dispatchEvent(new CustomEvent(WEB_ART_EVENT)); } catch { /* ignore */ }
      }
    }
    return art;
  })();
  webArtCache.set(cacheKey, promise);
  void promise.then((art) => {
    if (!art.poster) setTimeout(() => webArtCache.delete(cacheKey), FAIL_COOLDOWN_MS);
  });
  return promise;
}

export function fetchWebPoster(cleanTitle: string, year?: string, series = false): Promise<string> {
  return fetchWebArt(cleanTitle, year, series ? 'series' : 'movie').then((art) => art.poster);
}

// Link da capa ja achado antes (sincrono, para o card nascer com ela).
export function getCachedWebPoster(title: string, year?: string, series = false): string {
  const clean = cleanPosterSearchTitle(title || '');
  if (clean.length < 2) return '';
  const art = readCachedArt(clean, year, series ? 'series' : 'movie');
  if (art?.poster) return art.poster;
  try {
    // Capa achada nas versoes anteriores continua valendo.
    const cached = localStorage.getItem(`yucine-capa-auto:v6:${clean.toLowerCase()}|${year || ''}`)
      || localStorage.getItem(`yucine-series-poster:v5:${clean.toLowerCase()}|${year || ''}`)
      || localStorage.getItem(`yucine-poster:v5:${clean.toLowerCase()}|${year || ''}`);
    return cached && cached !== '-' ? cached : '';
  } catch {
    return '';
  }
}

// Nome certinho e ano ja achados na pesquisa da capa (sincrono).
export function getCachedWebName(title: string, year?: string, series = false): { name: string; year: string } {
  const clean = cleanPosterSearchTitle(title || '');
  if (clean.length < 2) return { name: '', year: '' };
  const art = readCachedArt(clean, year, series ? 'series' : 'movie');
  return { name: art?.name || '', year: art?.year || '' };
}

export function getCachedSeriesPoster(title: string, year?: string): string {
  return getCachedWebPoster(title, year, true);
}

// Pesquisa a capa e o nome pelo nome e guarda os dois. Nao achou: silencio.
export function prefetchWebPoster(title: string, year?: string, series = false): void {
  const clean = cleanPosterSearchTitle(title || '');
  if (clean.length < 2) return;
  void fetchWebArt(clean, year, series ? 'series' : 'movie').catch(() => EMPTY_ART);
}

export function prefetchSeriesPoster(title: string, year?: string): void {
  prefetchWebPoster(title, year, true);
}
