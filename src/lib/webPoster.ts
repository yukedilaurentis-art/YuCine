// Capa real da serie na internet (TVmaze/iTunes, gratis e sem chave).
// Ao agrupar a serie o app ja pesquisa pelo nome e guarda o link da capa;
// se nao achar, fica em silencio: sem aviso, a miniatura/fundo continuam.

const webPosterCache = new Map<string, Promise<string>>();
const FAIL_COOLDOWN_MS = 30 * 1000;

export function cleanPosterSearchTitle(title: string): string {
  return title
    .replace(/[._]+/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(dublado|legendado|dual|audio|dub|leg|nacional|pt-?br|hd|fullhd|1080p|720p|480p|4k|web-?dl|bluray|remux|x264|x265|hevc|completo|completa)\b/gi, ' ')
    .replace(/\b(temporada|temp|season|episodio|episódio|ep|capitulo|capítulo|cap|parte|part)\s*\d+\b/gi, ' ')
    .replace(/\bS\d{1,2}E\d{1,3}\b/gi, ' ')
    .replace(/\b\d{1,2}\s*x\s*\d{1,4}\b/gi, ' ')
    .replace(/\b(?:t|s)\d{1,2}\s*(?:ep|e)\d{1,4}\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeForMatch(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

function titleMatchScore(candidate: string, wanted: string): number {
  const c = normalizeForMatch(candidate);
  const w = normalizeForMatch(wanted);
  if (!c || !w) return 0;
  if (c === w) return 100;
  if (c.startsWith(`${w} `) || w.startsWith(`${c} `)) return 80;
  if (c.includes(w) || w.includes(c)) return 60;
  const cWords = new Set(c.split(' '));
  const hits = w.split(' ').filter((word) => word.length > 2 && cWords.has(word)).length;
  return hits ? Math.round((hits / Math.max(1, w.split(' ').length)) * 50) : 0;
}

async function fetchJson(url: string, timeoutMs = 1300): Promise<unknown> {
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

// Capa real de serie: TVmaze (gratis, sem chave) tem o poster oficial.
async function searchTvMaze(term: string, year?: string): Promise<string> {
  const data = await fetchJson(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(term)}`) as
    Array<{ score?: number; show?: { name?: string; premiered?: string; image?: { original?: string; medium?: string } } }> | null;
  if (!Array.isArray(data)) return '';
  let best = '';
  let bestScore = 0;
  for (const entry of data) {
    const show = entry.show;
    // medium (~210px) basta para o card e baixa muito mais rapido que original.
    const image = show?.image?.medium || show?.image?.original || '';
    if (!show?.name || !image) continue;
    let score = titleMatchScore(show.name, term);
    if (year && show.premiered?.startsWith(year)) score += 15;
    if (score > bestScore) { bestScore = score; best = image; }
  }
  return bestScore >= 50 ? best : '';
}

async function searchItunes(term: string, year: string | undefined, series: boolean): Promise<string> {
  const params = series
    ? 'media=tvShow&entity=tvSeason&limit=8&country=BR'
    : 'media=movie&entity=movie,tvSeason&limit=6&country=BR';
  const data = await fetchJson(
    `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&${params}`
  ) as { results?: Array<{ artworkUrl100?: string; releaseDate?: string; collectionName?: string; trackName?: string }> } | null;
  const results = data?.results || [];
  let best = '';
  let bestScore = 0;
  for (const result of results) {
    if (!result.artworkUrl100) continue;
    let score = Math.max(
      titleMatchScore(result.collectionName || '', term),
      titleMatchScore(result.trackName || '', term)
    );
    if (year && result.releaseDate?.startsWith(year)) score += 15;
    if (score > bestScore) {
      bestScore = score;
      best = result.artworkUrl100.replace('100x100', '400x400');
    }
  }
  // So aceita capa com nome batendo (filme, serie e episodio), para nao
  // trocar por outra obra parecida.
  return bestScore >= 50 ? best : '';
}

export function fetchWebPoster(cleanTitle: string, year?: string, series = false): Promise<string> {
  const cacheKey = series
    ? `yucine-series-poster:v5:${cleanTitle.toLowerCase()}|${year || ''}`
    : `yucine-poster:v5:${cleanTitle.toLowerCase()}|${year || ''}`;
  const existing = webPosterCache.get(cacheKey);
  if (existing) return existing;
  const promise = (async (): Promise<string> => {
    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached && cached !== '-') return cached;
      if (cached === '-') localStorage.removeItem(cacheKey);
    } catch { /* sem cache */ }
    const terms = [
      cleanTitle,
      year ? `${cleanTitle} ${year}` : '',
      cleanTitle.split(/[:\-–—]/)[0].trim(),
    ].filter((t, i, arr) => t.length >= 2 && arr.indexOf(t) === i);
    // Ultra rapido: todos os termos e fontes ao mesmo tempo, primeira capa
    // certa que chegar vence; nada espera a fonte lenta terminar.
    const attempts: Array<Promise<string>> = [];
    for (const term of terms) {
      attempts.push(searchItunes(term, year, series));
      if (series) attempts.push(searchTvMaze(term, year));
    }
    const art = await Promise.any(
      attempts.map((attempt) => attempt.then((a) => a || Promise.reject(new Error('sem capa'))))
    ).catch(() => '');
    if (art) {
      try { localStorage.setItem(cacheKey, art); } catch { /* ignore */ }
    }
    return art;
  })();
  webPosterCache.set(cacheKey, promise);
  void promise.then((art) => {
    if (!art) setTimeout(() => webPosterCache.delete(cacheKey), FAIL_COOLDOWN_MS);
  });
  return promise;
}

function seriesPosterCacheKey(title: string, year?: string): string {
  return `yucine-series-poster:v5:${cleanPosterSearchTitle(title).toLowerCase()}|${year || ''}`;
}

// Link da capa ja achado antes (sincrono, para o card nascer com ela).
export function getCachedSeriesPoster(title: string, year?: string): string {
  try {
    const cached = localStorage.getItem(seriesPosterCacheKey(title, year));
    return cached && cached !== '-' ? cached : '';
  } catch {
    return '';
  }
}

// Pesquisa a capa pelo nome da serie e guarda o link. Nao achou: silencio.
export function prefetchSeriesPoster(title: string, year?: string): void {
  const clean = cleanPosterSearchTitle(title || '');
  if (clean.length < 2) return;
  void fetchWebPoster(clean, year, true).catch(() => '');
}

export function getCachedWebPoster(title: string, year?: string, series = false): string {
  const clean = cleanPosterSearchTitle(title || '');
  if (clean.length < 2) return '';
  try {
    const key = series
      ? seriesPosterCacheKey(clean, year)
      : `yucine-poster:v5:${clean.toLowerCase()}|${year || ''}`;
    const cached = localStorage.getItem(key);
    return cached && cached !== '-' ? cached : '';
  } catch {
    return '';
  }
}

export function prefetchWebPoster(title: string, year?: string, series = false): void {
  const clean = cleanPosterSearchTitle(title || '');
  if (clean.length < 2) return;
  void fetchWebPoster(clean, year, series).catch(() => '');
}
