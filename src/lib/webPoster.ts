// Capa automatica de filme, serie e episodio: pesquisa pelo nome, copia o
// link da capa que aparecer e cola em todos. Sem distinguir filme de serie
// e sem analisar resultado: a primeira capa que chegar vence. Fontes
// gratis e sem chave (iTunes, TVmaze, Wikipedia), todas ao mesmo tempo,
// sem limite de pesquisas. O link fica guardado no aparelho pelo nome,
// entao o mesmo filme/serie nasce com a mesma capa em qualquer tela.
// Capa manual da pessoa nunca passa por aqui (quem chama nao pede).

const webPosterCache = new Map<string, Promise<string>>();
const FAIL_COOLDOWN_MS = 10 * 1000;

export function cleanPosterSearchTitle(title: string): string {
  return title
    .replace(/[._]+/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(dublado|legendado|dual|audio|dub|leg|nacional|pt-?br|hd|fullhd|1080p|720p|480p|4k|web-?dl|bluray|remux|x264|x265|hevc|completo|completa)\b/gi, ' ')
    .replace(/\b(temporada|temp|season|episodio|episódio|ep|capitulo|capítulo|cap|parte|part)\s*\d+\b/gi, ' ')
    .replace(/\bS\d{1,3}\s*(?:E|EP)\d{1,4}\b/gi, ' ')
    .replace(/\b\d{1,3}\s*x\s*\d{1,4}\b/gi, ' ')
    .replace(/\b(?:t|s)\d{1,3}\s*(?:ep|e)\d{1,4}\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cacheKeyFor(cleanTitle: string, year?: string): string {
  // Uma capa so por nome (filme, serie e episodio usam o mesmo link).
  return `yucine-capa-auto:v6:${cleanTitle.toLowerCase()}|${year || ''}`;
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

// iTunes: filme e temporada de serie na mesma pesquisa, primeira capa.
async function searchItunes(term: string): Promise<string> {
  const data = await fetchJson(
    `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=movie&entity=movie,tvSeason&limit=5&country=BR`
  ) as { results?: Array<{ artworkUrl100?: string }> } | null;
  const first = (data?.results || []).find((r) => r.artworkUrl100);
  return first?.artworkUrl100 ? first.artworkUrl100.replace('100x100', '400x400') : '';
}

// TVmaze: primeira serie que aparecer com poster.
async function searchTvMaze(term: string): Promise<string> {
  const data = await fetchJson(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(term)}`) as
    Array<{ show?: { image?: { original?: string; medium?: string } } }> | null;
  if (!Array.isArray(data)) return '';
  const first = data.find((entry) => entry.show?.image?.medium || entry.show?.image?.original);
  return first?.show?.image?.medium || first?.show?.image?.original || '';
}

// Wikipedia (pt e en): primeira pagina com imagem. Ajuda nome em portugues
// que nao aparece nas outras fontes.
async function searchWikipedia(term: string, lang: 'pt' | 'en'): Promise<string> {
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: term,
    gsrlimit: '5',
    prop: 'pageimages',
    piprop: 'thumbnail',
    pithumbsize: '400',
    format: 'json',
    origin: '*',
  });
  const data = await fetchJson(`https://${lang}.wikipedia.org/w/api.php?${params.toString()}`) as
    { query?: { pages?: Record<string, { index?: number; thumbnail?: { source?: string } }> } } | null;
  const pages = Object.values(data?.query?.pages || {})
    .sort((a, b) => (a.index || 99) - (b.index || 99));
  const first = pages.find((page) => page.thumbnail?.source);
  return first?.thumbnail?.source || '';
}

export function fetchWebPoster(cleanTitle: string, year?: string, _series = false): Promise<string> {
  const cacheKey = cacheKeyFor(cleanTitle, year);
  const existing = webPosterCache.get(cacheKey);
  if (existing) return existing;
  const promise = (async (): Promise<string> => {
    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached && cached !== '-') return cached;
      if (cached === '-') localStorage.removeItem(cacheKey);
    } catch { /* sem cache */ }
    // Nome com ano ajuda a achar; sem ano, so o nome. Tudo ao mesmo tempo,
    // primeira capa que chegar e colada, sem conferir nada.
    const term = year ? `${cleanTitle} ${year}` : cleanTitle;
    // Wikipedia entra um instante depois: se a capa das outras fontes
    // chegar nesse tempo, ela vence; senao a Wikipedia preenche.
    const delayed = (ms: number, run: () => Promise<string>) =>
      new Promise<string>((resolve) => setTimeout(() => { void run().then(resolve, () => resolve('')); }, ms));
    const attempts = [
      searchItunes(term),
      searchTvMaze(cleanTitle),
      delayed(500, () => searchWikipedia(term, 'pt')),
      delayed(800, () => searchWikipedia(cleanTitle, 'en')),
      ...(year ? [searchItunes(cleanTitle)] : []),
    ];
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

// Link da capa ja achado antes (sincrono, para o card nascer com ela).
export function getCachedWebPoster(title: string, year?: string, _series = false): string {
  const clean = cleanPosterSearchTitle(title || '');
  if (clean.length < 2) return '';
  try {
    const cached = localStorage.getItem(cacheKeyFor(clean, year))
      // Capa achada nas versoes anteriores continua valendo.
      || localStorage.getItem(`yucine-series-poster:v5:${clean.toLowerCase()}|${year || ''}`)
      || localStorage.getItem(`yucine-poster:v5:${clean.toLowerCase()}|${year || ''}`);
    return cached && cached !== '-' ? cached : '';
  } catch {
    return '';
  }
}

export function getCachedSeriesPoster(title: string, year?: string): string {
  return getCachedWebPoster(title, year, true);
}

// Pesquisa a capa pelo nome e guarda o link. Nao achou: silencio.
export function prefetchWebPoster(title: string, year?: string, _series = false): void {
  const clean = cleanPosterSearchTitle(title || '');
  if (clean.length < 2) return;
  void fetchWebPoster(clean, year).catch(() => '');
}

export function prefetchSeriesPoster(title: string, year?: string): void {
  prefetchWebPoster(title, year, true);
}
