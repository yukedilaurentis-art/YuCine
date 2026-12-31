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
const webArtMemory = new Map<string, WebArt>();
// Fila curta: capa nunca disputa com toque, navegação ou player.
// Antes cada card disparava 2-5 pesquisas ao mesmo tempo.
let posterActive = 0;
const posterQueue: Array<{ priority: number; run: () => void }> = [];
function schedulePoster<T>(priority: number, task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      posterActive += 1;
      task().then(resolve, reject).finally(() => {
        posterActive = Math.max(0, posterActive - 1);
        posterQueue.sort((a, b) => b.priority - a.priority);
        while (posterActive < 3 && posterQueue.length) posterQueue.shift()!.run();
      });
    };
    if (posterActive < 3) run();
    else posterQueue.push({ priority, run });
  });
}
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
  return `yucine-capa-auto:v9:${kind}:${cleanTitle.toLowerCase()}|${year || ''}`;
}

function readCachedArt(cleanTitle: string, year?: string, kind: PosterKind = 'movie'): WebArt | null {
  const memory = webArtMemory.get(cacheKeyFor(cleanTitle, year, kind));
  if (memory) return memory;
  try {
    // v9: capas antigas podiam ser de outra obra (primeira que chegava).
    // Não reaproveita cache anterior; só capa estrita entra aqui.
    const raw = localStorage.getItem(cacheKeyFor(cleanTitle, year, kind));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WebArt>;
      if (parsed && (parsed.poster || parsed.name)) {
        const art = { poster: parsed.poster || '', name: parsed.name || '', year: parsed.year || '' };
        webArtMemory.set(cacheKeyFor(cleanTitle, year, kind), art);
        return art;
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

function normalizedTitleWords(title: string): string[] {
  return cleanPosterSearchTitle(stripSeasonSuffix(title || ''))
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

// Correspondência estrita da capa oficial: título igual (ou quase, com
// subtítulo curto), ano compatível e tipo certo. Nome parecido de outra
// obra não passa: melhor fundo degradê com o título do que capa errada.
export function posterTitleMatchScore(
  searchedTitle: string,
  candidateTitle: string,
  searchedYear = '',
  candidateYear = '',
  kind: PosterKind = 'movie'
): number {
  const searched = normalizedTitleWords(searchedTitle);
  const candidate = normalizedTitleWords(candidateTitle);
  if (!searched.length || !candidate.length) return 0;
  if (searchedYear && candidateYear) {
    const diff = Number(candidateYear) - Number(searchedYear);
    // Filme: ano tem que bater (±1 de estreia). Série: temporada nova
    // pode ser de ano depois, mas nunca de antes da estreia conhecida.
    if (kind === 'movie' && Math.abs(diff) > 1) return 0;
    if (kind === 'series' && diff < -1) return 0;
  }
  const searchedKey = searched.join(' ');
  const candidateKey = candidate.join(' ');
  if (searchedKey === candidateKey) return 100;
  const [shorter, longer] = searched.length <= candidate.length
    ? [searched, candidate]
    : [candidate, searched];
  const isPrefix = shorter.every((word, index) => longer[index] === word);
  if (isPrefix && shorter.length >= 2 && longer.length - shorter.length <= 2) return 92;
  const searchedSet = new Set(searched);
  const candidateSet = new Set(candidate);
  const common = [...searchedSet].filter((word) => candidateSet.has(word)).length;
  const jaccard = common / new Set([...searchedSet, ...candidateSet]).size;
  if (searched.length >= 3 && jaccard >= 0.8) return Math.round(80 + jaccard * 10);
  return 0;
}

interface PosterCandidate extends WebArt { score: number }

function bestStrictCandidate(candidates: PosterCandidate[]): WebArt {
  const best = candidates
    .filter((candidate) => candidate.poster && candidate.score >= 80)
    .sort((a, b) => b.score - a.score)[0];
  return best ? { poster: best.poster, name: best.name, year: best.year } : EMPTY_ART;
}

// iTunes: só entidade do tipo certo e só candidato com título/ano
// batendo de verdade. Primeira capa qualquer não entra mais.
async function searchItunes(term: string, searchedTitle: string, year: string, kind: PosterKind): Promise<PosterCandidate[]> {
  const keyword = kind === 'series' ? 'série' : 'filme';
  const entity = kind === 'series' ? 'tvSeason' : 'movie';
  const media = kind === 'series' ? 'tvShow' : 'movie';
  const data = await fetchJson(
    `https://itunes.apple.com/search?term=${encodeURIComponent(`${term} ${keyword}`)}&media=${media}&entity=${entity}&limit=10&country=BR`
  ) as { results?: Array<{ artworkUrl100?: string; trackName?: string; collectionName?: string; releaseDate?: string }> } | null;
  return (data?.results || [])
    .filter((r) => r.artworkUrl100)
    .map((r) => {
      const name = stripSeasonSuffix(kind === 'series'
        ? (r.collectionName || r.trackName || '')
        : (r.trackName || r.collectionName || ''));
      const candidateYear = yearOf(r.releaseDate);
      return {
        poster: (r.artworkUrl100 || '').replace('100x100', '400x400'),
        name,
        year: candidateYear,
        score: posterTitleMatchScore(searchedTitle, name, year, candidateYear, kind),
      };
    });
}

// TVmaze: série com título/ano batendo, nunca a primeira qualquer.
async function searchTvMaze(term: string, year: string): Promise<PosterCandidate[]> {
  const data = await fetchJson(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(term)}`) as
    Array<{ show?: { name?: string; premiered?: string; image?: { original?: string; medium?: string } } }> | null;
  if (!Array.isArray(data)) return [];
  return data
    .filter((entry) => entry.show?.image?.medium || entry.show?.image?.original)
    .map((entry) => {
      const name = stripSeasonSuffix(entry.show?.name || '');
      const candidateYear = yearOf(entry.show?.premiered);
      return {
        poster: entry.show?.image?.medium || entry.show?.image?.original || '',
        name,
        year: candidateYear,
        score: posterTitleMatchScore(term, name, year, candidateYear, 'series'),
      };
    });
}

// Wikipedia (pt e en): página do filme/série com título batendo e ano
// compatível no título/resumo. Foto de pessoa/lugar não vira capa.
async function searchWikipedia(term: string, searchedTitle: string, year: string, lang: 'pt' | 'en', kind: PosterKind): Promise<PosterCandidate[]> {
  const keyword = lang === 'pt'
    ? (kind === 'series' ? 'série de televisão' : 'filme')
    : (kind === 'series' ? 'television series' : 'film');
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: `${term} ${keyword}`,
    gsrlimit: '6',
    prop: 'pageimages|extracts',
    piprop: 'thumbnail',
    pithumbsize: '400',
    exintro: '1', explaintext: '1', exchars: '300', exlimit: 'max',
    format: 'json',
    origin: '*',
  });
  const data = await fetchJson(`https://${lang}.wikipedia.org/w/api.php?${params.toString()}`) as
    { query?: { pages?: Record<string, { index?: number; title?: string; extract?: string; thumbnail?: { source?: string } }> } } | null;
  return Object.values(data?.query?.pages || {})
    .sort((a, b) => (a.index || 99) - (b.index || 99))
    .filter((page) => page.title && page.thumbnail?.source)
    .map((page) => {
      const name = stripSeasonSuffix((page.title || '').replace(/\s*\([^)]*\)\s*$/, ''));
      const candidateYear = yearOf(page.title) || yearOf((page.extract || '').slice(0, 240));
      const kindWords = kind === 'series'
        ? /s[ée]rie|telenovela|television|tv series/i
        : /filme|film|movie|anime/i;
      const kindOk = kindWords.test(`${page.title || ''} ${(page.extract || '').slice(0, 300)}`);
      return {
        poster: page.thumbnail?.source || '',
        name,
        year: candidateYear,
        score: kindOk ? posterTitleMatchScore(searchedTitle, name, year, candidateYear, kind) : 0,
      };
    });
}

export function fetchWebArt(cleanTitle: string, year?: string, kind: PosterKind = 'movie', priority = 0): Promise<WebArt> {
  const cacheKey = cacheKeyFor(cleanTitle, year, kind);
  const existing = webArtCache.get(cacheKey);
  if (existing) return existing;
  const cachedNow = readCachedArt(cleanTitle, year, kind);
  if (cachedNow) return Promise.resolve(cachedNow);
  const promise = schedulePoster(priority, async (): Promise<WebArt> => {
    const cached = readCachedArt(cleanTitle, year, kind);
    if (cached) return cached;
    const searchedYear = year || '';
    const term = searchedYear ? `${cleanTitle} ${searchedYear}` : cleanTitle;
    // Fontes rápidas primeiro; capa exata delas já resolve sem esperar
    // Wikipedia. Sem correspondência estrita, Wikipedia tenta; sem
    // confiança em nenhuma, volta vazio e a tela usa degradê/título.
    const primary = (await Promise.allSettled([
      searchItunes(term, cleanTitle, searchedYear, kind),
      ...(searchedYear ? [searchItunes(cleanTitle, cleanTitle, searchedYear, kind)] : []),
      ...(kind === 'series' ? [searchTvMaze(cleanTitle, searchedYear)] : []),
    ])).flatMap((result) => result.status === 'fulfilled' ? result.value : []);
    let art = bestStrictCandidate(primary);
    if (!art.poster || Math.max(...primary.map((c) => c.score), 0) < 100) {
      const wiki = (await Promise.allSettled([
        searchWikipedia(term, cleanTitle, searchedYear, 'pt', kind),
        searchWikipedia(cleanTitle, cleanTitle, searchedYear, 'en', kind),
      ])).flatMap((result) => result.status === 'fulfilled' ? result.value : []);
      const wikiArt = bestStrictCandidate([...primary, ...wiki]);
      if (wikiArt.poster) art = wikiArt;
    }
    if (art.poster) {
      webArtMemory.set(cacheKey, art);
      try { localStorage.setItem(cacheKey, JSON.stringify(art)); } catch { /* ignore */ }
      if (art.name) {
        try { window.dispatchEvent(new CustomEvent(WEB_ART_EVENT)); } catch { /* ignore */ }
      }
    }
    return art;
  });
  webArtCache.set(cacheKey, promise);
  void promise.then((art) => {
    if (!art.poster) setTimeout(() => webArtCache.delete(cacheKey), FAIL_COOLDOWN_MS);
  });
  return promise;
}

export function fetchWebPoster(cleanTitle: string, year?: string, series = false, priority = 0): Promise<string> {
  return fetchWebArt(cleanTitle, year, series ? 'series' : 'movie', priority).then((art) => art.poster);
}

// Link da capa ja achado antes (sincrono, para o card nascer com ela).
export function getCachedWebPoster(title: string, year?: string, series = false): string {
  const clean = cleanPosterSearchTitle(title || '');
  if (clean.length < 2) return '';
  const art = readCachedArt(clean, year, series ? 'series' : 'movie');
  return art?.poster || '';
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
