// Catálogo público do YuCine: filmes e séries do mundo com capa, nome,
// ano, gênero e sinopse, tipo Letterboxd/Stremio. Fontes grátis e sem
// chave: Apple/iTunes (lançamentos, busca, trailer) e TVmaze (séries,
// temporadas e episódio por episódio). Sem fonte da pessoa, o item só
// mostra trailer e informações: não assiste. Com fonte (Telegram/Drive
// que a pessoa segue), o mesmo item assiste normal, sem restrição.
import type { MediaKind, SeriesOverride, VideoItem } from '../../shared/types';
import { normalizeMediaKey } from './dedupe';

export interface CatalogEpisode {
  season: number;
  episode: number;
  name: string;
  airdate?: string;
  runtime?: number;
  image?: string;
  summary?: string;
}

const HOME_CACHE_KEY = 'yucine-catalogo-home-v1';
const HOME_CACHE_MS = 6 * 60 * 60 * 1000;

async function fetchJson(url: string, timeoutMs = 6000): Promise<unknown> {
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

function stripHtml(html?: string): string {
  return (html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function artwork(url?: string): string {
  return (url || '').replace('100x100', '400x400');
}

// Edição manual (pessoal ou global de outro usuário) vale também no
// catálogo: nome, capa e filme/série mudados ficam para todos.
function catalogOverride(videoKey: string): SeriesOverride | undefined {
  const lists: SeriesOverride[][] = [];
  for (const key of ['yucine-global-series-overrides', 'yucine-series-overrides']) {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || '[]');
      if (Array.isArray(parsed)) lists.push(parsed);
    } catch { /* sem edição */ }
  }
  return lists.flat()
    .filter((o) => o && o.channelId === 'catalogo' && o.id === `episode:${videoKey}`)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
}

function applyCatalogOverride(item: VideoItem): VideoItem {
  const override = catalogOverride(item.videoKey);
  if (!override) return item;
  return {
    ...item,
    ...(override.title ? { title: override.title, titleIsCustom: true } : {}),
    ...(override.posterUrl ? { posterUrl: override.posterUrl, posterIsCustom: true } : {}),
    ...(override.kind ? { catalogKind: override.kind, kindOverride: override.kind } : {}),
  };
}

function catalogItem(partial: Partial<VideoItem> & { title: string; catalogKind: MediaKind }): VideoItem {
  const id = partial.videoKey || `catalog_${partial.catalogKind}_${normalizeMediaKey(partial.title, partial.year || '')}`;
  return applyCatalogOverride({
    videoKey: id,
    source: 'catalog',
    channelId: 'catalogo',
    channelName: 'Catálogo',
    posterUrl: '',
    streamUrl: '',
    duration: 0,
    sizeBytes: 0,
    year: '',
    catalogOnly: true,
    posterSearchTitle: partial.title,
    ...partial,
  } as VideoItem);
}

interface AppleResult {
  id?: string;
  name?: string;
  artistName?: string;
  releaseDate?: string;
  artworkUrl100?: string;
  genres?: Array<{ name?: string }>;
  url?: string;
}

// Lançamentos e mais assistidos da Apple Brasil (filmes e séries).
async function fetchAppleChart(kind: MediaKind): Promise<VideoItem[]> {
  const path = kind === 'movie' ? 'movies/most-played/50/movies' : 'tv-shows/most-played/50/tv-shows';
  const data = await fetchJson(`https://rss.applemarketingtools.com/api/v2/br/${path}.json`) as
    { feed?: { results?: AppleResult[] } } | null;
  return (data?.feed?.results || [])
    .filter((r) => r.name && r.artworkUrl100)
    .map((r) => catalogItem({
      videoKey: `catalog_${kind}_apple_${r.id || normalizeMediaKey(r.name || '', yearOf(r.releaseDate))}`,
      title: r.name || '',
      catalogKind: kind,
      posterUrl: artwork(r.artworkUrl100),
      year: yearOf(r.releaseDate),
      date: r.releaseDate ? Math.floor(Date.parse(r.releaseDate) / 1000) : undefined,
      genre: r.genres?.[0]?.name,
    }));
}

interface TvMazeShow {
  id?: number;
  name?: string;
  premiered?: string;
  runtime?: number;
  averageRuntime?: number;
  genres?: string[];
  summary?: string;
  image?: { medium?: string; original?: string } | null;
  rating?: { average?: number | null };
}

function tvMazeItem(show: TvMazeShow): VideoItem | null {
  if (!show.name || !(show.image?.medium || show.image?.original)) return null;
  return catalogItem({
    videoKey: `catalog_series_tvmaze_${show.id || normalizeMediaKey(show.name, yearOf(show.premiered))}`,
    title: show.name,
    catalogKind: 'series',
    posterUrl: show.image?.original || show.image?.medium || '',
    year: yearOf(show.premiered),
    date: show.premiered ? Math.floor(Date.parse(show.premiered) / 1000) : undefined,
    genre: show.genres?.[0],
    overview: stripHtml(show.summary).slice(0, 600),
    duration: (show.averageRuntime || show.runtime || 0) * 60,
  });
}

// Séries do mundo pelo TVmaze: página do catálogo deles, só com capa.
async function fetchTvMazeShows(): Promise<VideoItem[]> {
  const page = Math.floor(Math.random() * 12);
  const data = await fetchJson(`https://api.tvmaze.com/shows?page=${page}`) as TvMazeShow[] | null;
  if (!Array.isArray(data)) return [];
  return data
    .filter((show) => (show.rating?.average || 0) >= 7)
    .map(tvMazeItem)
    .filter((item): item is VideoItem => Boolean(item))
    .slice(0, 40);
}

export interface CatalogHome {
  releases: VideoItem[];
  movies: VideoItem[];
  series: VideoItem[];
}

function dedupeCatalog(items: VideoItem[]): VideoItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.catalogKind}:${normalizeMediaKey(item.title, item.year)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Catálogo da Home: guardado no aparelho por 6 horas, abre na hora.
export async function fetchCatalogHome(): Promise<CatalogHome> {
  try {
    const raw = JSON.parse(localStorage.getItem(HOME_CACHE_KEY) || 'null') as
      { at?: number; data?: CatalogHome } | null;
    if (raw?.at && raw.data && Date.now() - raw.at < HOME_CACHE_MS) {
      return {
        releases: raw.data.releases.map(applyCatalogOverride),
        movies: raw.data.movies.map(applyCatalogOverride),
        series: raw.data.series.map(applyCatalogOverride),
      };
    }
  } catch { /* sem cache */ }
  const [appleMovies, appleSeries, tvMazeSeries] = await Promise.all([
    fetchAppleChart('movie'),
    fetchAppleChart('series'),
    fetchTvMazeShows(),
  ]);
  const movies = dedupeCatalog(appleMovies);
  const series = dedupeCatalog([...appleSeries, ...tvMazeSeries]);
  // Lançamentos: mais novos primeiro, filme e série misturados.
  const releases = dedupeCatalog([...movies, ...series])
    .sort((a, b) => (b.date || 0) - (a.date || 0))
    .slice(0, 30);
  const data: CatalogHome = { releases, movies, series };
  if (releases.length) {
    try { localStorage.setItem(HOME_CACHE_KEY, JSON.stringify({ at: Date.now(), data })); } catch { /* ignore */ }
  }
  return data;
}

interface ItunesResult {
  trackId?: number;
  collectionId?: number;
  trackName?: string;
  collectionName?: string;
  artworkUrl100?: string;
  releaseDate?: string;
  previewUrl?: string;
  longDescription?: string;
  shortDescription?: string;
  description?: string;
  primaryGenreName?: string;
  trackTimeMillis?: number;
  artistName?: string;
}

function itunesItem(result: ItunesResult, kind: MediaKind): VideoItem | null {
  const rawName = kind === 'series'
    ? (result.collectionName || result.trackName || '')
    : (result.trackName || result.collectionName || '');
  const name = rawName.replace(/[,:]?\s*(?:season|temporada|series)\s*\d{1,3}\s*$/i, '').trim();
  if (!name || !result.artworkUrl100) return null;
  return catalogItem({
    videoKey: `catalog_${kind}_itunes_${result.collectionId || result.trackId || normalizeMediaKey(name, yearOf(result.releaseDate))}`,
    title: name,
    catalogKind: kind,
    posterUrl: artwork(result.artworkUrl100),
    year: yearOf(result.releaseDate),
    date: result.releaseDate ? Math.floor(Date.parse(result.releaseDate) / 1000) : undefined,
    genre: result.primaryGenreName,
    overview: (result.longDescription || result.shortDescription || result.description || '').slice(0, 600),
    trailerUrl: result.previewUrl || undefined,
    duration: result.trackTimeMillis ? Math.round(result.trackTimeMillis / 1000) : 0,
  });
}

async function searchItunesCatalog(query: string, kind: MediaKind, limit = 20): Promise<VideoItem[]> {
  const entity = kind === 'series' ? 'tvSeason' : 'movie';
  const keyword = kind === 'series' ? 'série' : 'filme';
  const data = await fetchJson(
    `https://itunes.apple.com/search?term=${encodeURIComponent(`${query} ${keyword}`)}&media=movie&entity=${entity}&limit=${limit}&country=BR`
  ) as { results?: ItunesResult[] } | null;
  return (data?.results || [])
    .map((result) => itunesItem(result, kind))
    .filter((item): item is VideoItem => Boolean(item));
}

async function searchTvMazeCatalog(query: string): Promise<VideoItem[]> {
  const data = await fetchJson(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(query)}`) as
    Array<{ show?: TvMazeShow }> | null;
  if (!Array.isArray(data)) return [];
  return data
    .map((entry) => (entry.show ? tvMazeItem(entry.show) : null))
    .filter((item): item is VideoItem => Boolean(item));
}

// Busca no catálogo do mundo: filme e série, com capa certa de cada um.
export async function searchCatalog(query: string): Promise<VideoItem[]> {
  const clean = query.trim();
  if (clean.length < 2) return [];
  const [movies, series, tvMaze] = await Promise.all([
    searchItunesCatalog(clean, 'movie'),
    searchItunesCatalog(clean, 'series'),
    searchTvMazeCatalog(clean),
  ]);
  return dedupeCatalog([...movies, ...series, ...tvMaze]).slice(0, 40);
}

// Trailer e sinopse do item do catálogo (iTunes preview), quando a
// fileira de lançamentos ainda não trouxe.
export async function enrichCatalogItem(item: VideoItem): Promise<VideoItem> {
  if (item.trailerUrl && item.overview) return item;
  const kind = item.catalogKind || 'movie';
  const found = await searchItunesCatalog(item.title, kind, 5);
  const match = found.find((candidate) =>
    normalizeMediaKey(candidate.title, candidate.year) === normalizeMediaKey(item.title, item.year))
    || found[0];
  if (!match) return item;
  return {
    ...item,
    trailerUrl: item.trailerUrl || match.trailerUrl,
    overview: item.overview || match.overview,
    genre: item.genre || match.genre,
    duration: item.duration || match.duration,
    posterUrl: item.posterIsCustom ? item.posterUrl : item.posterUrl || match.posterUrl,
  };
}

// Temporadas e episódio por episódio da série (TVmaze), igual Stremio:
// cada episódio separado, com nome, data e capa do episódio.
export async function fetchCatalogEpisodes(item: VideoItem): Promise<CatalogEpisode[]> {
  let showId: number | null = null;
  const fromKey = item.videoKey.match(/catalog_series_tvmaze_(\d+)/);
  if (fromKey) showId = Number(fromKey[1]);
  if (!showId) {
    const data = await fetchJson(
      `https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(item.title)}`
    ) as TvMazeShow | null;
    showId = data?.id || null;
  }
  if (!showId) return [];
  const data = await fetchJson(`https://api.tvmaze.com/shows/${showId}/episodes`) as Array<{
    season?: number;
    number?: number | null;
    name?: string;
    airdate?: string;
    runtime?: number | null;
    image?: { medium?: string; original?: string } | null;
    summary?: string;
  }> | null;
  if (!Array.isArray(data)) return [];
  return data
    .filter((ep) => ep.season && ep.number)
    .map((ep) => ({
      season: ep.season || 1,
      episode: ep.number || 0,
      name: ep.name || `Episódio ${ep.number}`,
      airdate: ep.airdate,
      runtime: ep.runtime || undefined,
      image: ep.image?.medium || ep.image?.original || undefined,
      summary: stripHtml(ep.summary).slice(0, 400),
    }))
    .sort((a, b) => a.season - b.season || a.episode - b.episode);
}
