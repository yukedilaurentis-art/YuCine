// Catálogo público do YuCine: filmes e séries do mundo com capa, nome,
// ano, gênero e sinopse, tipo Letterboxd/Stremio. Fontes grátis e sem
// chave: Wikidata/Wikipedia (lançamentos do mundo e busca de qualquer
// filme ou série, já com capa), Apple/iTunes (populares e trailer) e
// TVmaze (séries no ar, temporadas e episódio por episódio). Sem fonte
// da pessoa, o item só
// mostra trailer e informações: não assiste. Com fonte (Telegram/Drive
// que a pessoa segue), o mesmo item assiste normal, sem restrição.
import type { MediaKind, SeriesOverride, VideoItem } from '../../shared/types';
import { normalizeMediaKey } from './dedupe';
import { cleanWorkTitle } from '../../shared/titleParser';
import { cleanPtOverview, franchiseMembers, franchiseSearchTerms, looksPortuguese, normalizeTitleKey, officialPtTitle, originalTitleForPt, registerPtTitleAlias, sameOfficialTitle, titleAliases } from '../../shared/ptTitles';

export interface CatalogEpisode {
  season: number;
  episode: number;
  name: string;
  airdate?: string;
  runtime?: number;
  image?: string;
  summary?: string;
}

const HOME_CACHE_KEY = 'yucine-catalogo-home-v10-pt';
const OLD_HOME_CACHE_KEY = 'yucine-catalogo-home-v9';
const LEGACY_HOME_CACHE_KEY = 'yucine-catalogo-home-v8';
const HOME_CACHE_MS = 60 * 60 * 1000;

// Concorrência limitada sem perder cobertura: pedido espera na fila
// e o timeout só conta quando ele realmente entra.
let fetchActive = 0;
const fetchQueue: Array<() => void> = [];
async function acquireFetchSlot(signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  if (fetchActive < 12) { fetchActive++; return true; }
  return new Promise((resolve) => {
    const grant = () => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) { resolve(false); return; }
      fetchActive++;
      resolve(true);
    };
    const onAbort = () => {
      const index = fetchQueue.indexOf(grant);
      if (index >= 0) fetchQueue.splice(index, 1);
      resolve(false);
    };
    fetchQueue.push(grant);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
function releaseFetchSlot(): void {
  fetchActive = Math.max(0, fetchActive - 1);
  fetchQueue.shift()?.();
}

async function fetchJson(url: string, timeoutMs = 6000, outerSignal?: AbortSignal): Promise<unknown> {
  if (!await acquireFetchSlot(outerSignal)) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onOuterAbort = () => ctrl.abort();
  if (outerSignal?.aborted) ctrl.abort();
  else outerSignal?.addEventListener('abort', onOuterAbort, { once: true });
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
    releaseFetchSlot();
  }
}

async function fetchJsonPost(url: string, body: unknown, timeoutMs = 6000, outerSignal?: AbortSignal): Promise<unknown> {
  if (!await acquireFetchSlot(outerSignal)) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onOuterAbort = () => ctrl.abort();
  if (outerSignal?.aborted) ctrl.abort();
  else outerSignal?.addEventListener('abort', onOuterAbort, { once: true });
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
    releaseFetchSlot();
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

export function localizeCatalogItem(item: VideoItem): VideoItem {
  if (item.titleIsCustom) return { ...item, overview: cleanPtOverview(item.overview || '', item.title, item.rawTitle || item.posterSearchTitle || '') || undefined };
  // Metadado PT salvo com original no título e brasileiro em outro
  // campo: o brasileiro vira o título, o original fica interno.
  const ptField = [item.rawTitle, item.posterSearchTitle, item.seriesTitle]
    .find((value) => value && value !== item.title && looksPortuguese(value));
  const swapped = item.titleLanguage === 'pt' && !looksPortuguese(item.title) && ptField
    ? { ...item, title: ptField, rawTitle: item.title, posterSearchTitle: item.title }
    : item;
  const original = swapped.rawTitle || swapped.posterSearchTitle || originalTitleForPt(swapped.title) || swapped.title;
  const title = officialPtTitle(swapped.title);
  const titleLanguage = swapped.titleLanguage === 'pt' || title !== swapped.title
    ? 'pt' as const : 'original' as const;
  // Par PT/original de metadado existente ensina o resto do app:
  // cópia em inglês em outra fileira/tela mostra o título brasileiro
  // e a fonte com nome original vincula pelo alias.
  if (titleLanguage === 'pt' && original && original !== title) {
    registerPtTitleAlias(original, title);
  }
  return {
    ...swapped,
    title,
    titleLanguage,
    rawTitle: original && original !== title ? original : swapped.rawTitle,
    posterSearchTitle: original || title,
    overview: cleanPtOverview(swapped.overview || '', title, original) || undefined,
  };
}

function catalogItem(partial: Partial<VideoItem> & { title: string; catalogKind: MediaKind }): VideoItem {
  const id = partial.videoKey || `catalog_${partial.catalogKind}_${normalizeMediaKey(partial.title, partial.year || '')}`;
  return applyCatalogOverride(localizeCatalogItem({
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
    posterSearchTitle: partial.posterSearchTitle || partial.rawTitle || partial.title,
    ...partial,
  } as VideoItem));
}

const PERSON_OCCUPATION = '(?:ator|atriz|actor|actress|diretor|diretora|director|cantor|cantora|singer|rapper|apresentador|apresentadora|presenter|modelo|model|celebridade|celebrity|influenciador|influencer|youtuber|humorista|comediante|comedian|escritor|escritora|writer|author|jogador de futebol|footballer|futebolista|politico|politician)';

function plainSearchText(text: string): string {
  return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function looksLikePersonOverview(overview?: string): boolean {
  const text = plainSearchText(overview || '');
  if (!text) return false;
  // Descrição curta do Wikidata: "ator brasileiro", "American film
  // actor", "television actress". Filme de verdade não se descreve assim.
  if (text.length <= 180 && new RegExp(`^(?:[a-z-]+\\s+){0,4}(?:film|television|tv|cine|cinema)?\\s*${PERSON_OCCUPATION}\\b`).test(text)) {
    return true;
  }
  // Biografia da Wikipedia: "Fulano (nascido em...) é um ator...".
  if (new RegExp(`\\b(?:nascid[oa]|born)\\b[^.]{0,180}\\b(?:e|is)\\s+(?:um|uma|a|an)\\s+(?:[a-z-]+\\s+){0,3}${PERSON_OCCUPATION}\\b`).test(text)) {
    return true;
  }
  if (new RegExp(`^[^.]{0,120}\\b(?:e|is)\\s+(?:um|uma|a|an)\\s+(?:[a-z-]+\\s+){0,3}${PERSON_OCCUPATION}\\b`).test(text)
    && !/\b(?:filme|film|movie|serie|series|telenovela)\b/.test(text.slice(0, 80))) {
    return true;
  }
  return false;
}

/**
 * Busca é só de obra: filme ou série. Celebridade/pessoa nunca vira
 * card, mesmo vindo de cache antigo, Wikipedia ou Wikidata. Fonte real
 * com título de filme continua passando; só catálogo biográfico cai.
 */
export function isFilmOrSeriesSearchResult(item: VideoItem): boolean {
  if (!item?.title?.trim()) return false;
  if (item.catalogKind && item.catalogKind !== 'movie' && item.catalogKind !== 'series') return false;
  const genre = plainSearchText(item.genre || '');
  if (new RegExp(`^(?:${PERSON_OCCUPATION})$`).test(genre)) return false;
  if ((item.source === 'catalog' || item.catalogOnly) && looksLikePersonOverview(item.overview)) return false;
  return true;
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
async function fetchAppleChart(kind: MediaKind, country = 'br'): Promise<VideoItem[]> {
  const path = kind === 'movie' ? 'movies/most-played/50/movies' : 'tv-shows/most-played/50/tv-shows';
  const data = await fetchJson(`https://rss.applemarketingtools.com/api/v2/${country}/${path}.json`) as
    { feed?: { results?: AppleResult[] } } | null;
  return (data?.feed?.results || [])
    .filter((r) => r.name && r.artworkUrl100)
    .map((r, index) => catalogItem({
      popularity: Math.max(25, (country === 'br' ? 115 : 88) - index * 2),
      // Loja BR/PT é fonte PT existente: o nome dela é o de lançamento em português.
      titleLanguage: country === 'br' || country === 'pt' ? 'pt' : 'original',
      videoKey: `catalog_${kind}_apple_${r.id || normalizeMediaKey(r.name || '', yearOf(r.releaseDate))}`,
      title: r.name || '',
      catalogKind: kind,
      posterUrl: artwork(r.artworkUrl100),
      year: yearOf(r.releaseDate),
      date: r.releaseDate ? Math.floor(Date.parse(r.releaseDate) / 1000) : undefined,
      genre: (r.genres || []).map((g) => g.name).filter(Boolean).join(' · ') || undefined,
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
  weight?: number;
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
    genre: (show.genres || []).join(' · ') || undefined,
    overview: stripHtml(show.summary).slice(0, 600),
    duration: (show.averageRuntime || show.runtime || 0) * 60,
    popularity: Math.round((show.weight || 0) + (show.rating?.average || 0) * 8),
  });
}

// Séries do mundo pelo TVmaze: página do catálogo deles, só com capa.
async function fetchTvMazeShows(): Promise<VideoItem[]> {
  const start = Math.floor(Math.random() * 24);
  const pages = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 80, 110].map((offset) => start + offset);
  const settled = await Promise.all(pages.map((page) =>
    fetchJson(`https://api.tvmaze.com/shows?page=${page}`, 8000)));
  const shows: TvMazeShow[] = [];
  for (const data of settled) if (Array.isArray(data)) shows.push(...(data as TvMazeShow[]));
  return dedupeCatalog(shows
    .filter((show) => (show.rating?.average || 0) >= 6.4)
    .sort((a, b) => ((b.weight || 0) + (b.rating?.average || 0) * 10)
      - ((a.weight || 0) + (a.rating?.average || 0) * 10))
    .map(tvMazeItem)
    .filter((item): item is VideoItem => Boolean(item)))
    .slice(0, 240);
}

export interface CatalogGenreRow {
  id: string;
  title: string;
  items: VideoItem[];
}

export interface CatalogHome {
  releases: VideoItem[];
  news: VideoItem[];
  movies: VideoItem[];
  series: VideoItem[];
  genres: CatalogGenreRow[];
  highlights?: VideoItem[];
  nowPlaying?: VideoItem[];
  upcoming?: VideoItem[];
  trendingMovies?: VideoItem[];
  trendingSeries?: VideoItem[];
  popularMovies?: VideoItem[];
  popularSeries?: VideoItem[];
  newEpisodes?: VideoItem[];
}

// Fileiras de genero da Home, rolando para baixo: terror, suspense,
// romance, LGBT e bastante coisa. qids = genero no Wikidata (P136);
// terms = como o genero aparece nas outras fontes (Apple/TVmaze/fonte).
export const CATALOG_GENRE_DEFS: Array<{
  id: string; title: string; qids: string[]; terms: string[];
}> = [
  { id: 'terror', title: 'Terror', qids: ['Q200092'], terms: ['terror', 'horror'] },
  { id: 'suspense', title: 'Suspense', qids: ['Q2484376', 'Q11304653'], terms: ['suspense', 'thriller'] },
  { id: 'romance', title: 'Romance', qids: ['Q1054574'], terms: ['romance'] },
  { id: 'lgbt', title: 'LGBT', qids: ['Q20442589'], terms: ['lgbt', 'lgbtq', 'queer', 'gay', 'lesbian', 'lesbica', 'bisexual', 'transgender', 'homossexual'] },
  { id: 'acao', title: 'Ação', qids: ['Q188473'], terms: ['acao', 'action'] },
  { id: 'aventura', title: 'Aventura', qids: ['Q319221'], terms: ['aventura', 'adventure'] },
  { id: 'comedia', title: 'Comédia', qids: ['Q157443'], terms: ['comedia', 'comedy'] },
  { id: 'drama', title: 'Drama', qids: ['Q130232'], terms: ['drama'] },
  { id: 'ficcao', title: 'Ficção científica', qids: ['Q471839'], terms: ['ficcao cientifica', 'science fiction', 'sci-fi'] },
  { id: 'fantasia', title: 'Fantasia', qids: ['Q157394'], terms: ['fantasia', 'fantasy'] },
  { id: 'crime', title: 'Crime', qids: ['Q959790'], terms: ['crime'] },
  { id: 'misterio', title: 'Mistério', qids: ['Q1200678'], terms: ['misterio', 'mystery'] },
  { id: 'animacao', title: 'Animação', qids: ['Q202866'], terms: ['animacao', 'animation', 'animated', 'anime'] },
  { id: 'anime', title: 'Anime', qids: ['Q20650540', 'Q1107'], terms: ['anime'] },
  { id: 'documentario', title: 'Documentário', qids: ['Q93204'], terms: ['documentario', 'documentary'] },
  { id: 'musical', title: 'Musical', qids: ['Q842256'], terms: ['musical', 'music'] },
  { id: 'familia', title: 'Família', qids: ['Q1361932'], terms: ['familia', 'family'] },
  { id: 'guerra', title: 'Guerra', qids: ['Q369747'], terms: ['guerra', 'war'] },
  { id: 'faroeste', title: 'Faroeste', qids: ['Q172980'], terms: ['faroeste', 'western'] },
];

export function genreMatches(item: VideoItem, genreId: string): boolean {
  const def = CATALOG_GENRE_DEFS.find((g) => g.id === genreId);
  if (!def) return false;
  const genre = (item.genre || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return def.terms.some((term) => genre.includes(term));
}

// ID estável da fonte do catálogo (Apple/iTunes/TMDB/Wikidata/TVmaze/
// AniList): cópia PT da loja BR e cópia EN da loja US têm o mesmo ID e
// são a mesma obra, mesmo sem palavra em comum entre os títulos.
export function catalogExternalId(item: VideoItem): string {
  const match = (item.videoKey || '')
    .match(/^catalog_(movie|series)_(apple|itunes|tmdb|wikidata|tvmaze|anilist)_([A-Za-z0-9]+)$/);
  return match ? `${match[1]}:${match[2]}:${match[3]}` : '';
}

function dedupeCatalog(items: VideoItem[]): VideoItem[] {
  // Mesma obra de vários lugares/países vira um card só e o metadado
  // PT-BR vence: título brasileiro oficial, sinopse em português,
  // melhor capa. Original fica só interno para buscar na fonte.
  const aliasKeys = (item: VideoItem): string[] => [...new Set(
    [item.title, item.rawTitle, item.posterSearchTitle, item.seriesTitle]
      .filter(Boolean)
      .flatMap((title) => titleAliases(title as string))
      .map((title) => normalizeTitleKey(title))
      .filter(Boolean)
  )];
  const isPt = (item: VideoItem) => item.titleLanguage === 'pt' || officialPtTitle(item.title) !== item.title;
  const ordered = [...items].sort((a, b) =>
    Number(isPt(b)) - Number(isPt(a))
    || Number(Boolean(b.year)) - Number(Boolean(a.year))
    || Number(Boolean(b.posterUrl)) - Number(Boolean(a.posterUrl))
    || (b.popularity || 0) - (a.popularity || 0));
  const groups: Array<{ item: VideoItem; aliases: Set<string>; externalIds: Set<string> }> = [];
  for (const item of ordered) {
    if (!item.title) continue;
    const aliases = aliasKeys(item);
    const externalId = catalogExternalId(item);
    const group = groups.find((candidate) =>
      (externalId && candidate.externalIds.has(externalId))
      || candidate.item.catalogKind === item.catalogKind
      && aliases.some((alias) => candidate.aliases.has(alias))
      && (!candidate.item.year || !item.year || candidate.item.year === item.year
        // Par oficial PT/original conhecido é a mesma obra mesmo se uma
        // fonte traz ano do livro/estreia diferente.
        || officialPtTitle(candidate.item.title) === officialPtTitle(item.title)
          && (candidate.item.titleLanguage === 'pt' || item.titleLanguage === 'pt')));
    if (!group) {
      groups.push({
        item: localizeCatalogItem(item),
        aliases: new Set(aliases),
        externalIds: new Set(externalId ? [externalId] : []),
      });
      continue;
    }
    aliases.forEach((alias) => group.aliases.add(alias));
    if (externalId) group.externalIds.add(externalId);
    const current = group.item;
    const ptItem = isPt(current) ? current : isPt(item) ? item : null;
    const original = [current.rawTitle, item.rawTitle, current.posterSearchTitle, item.posterSearchTitle,
      isPt(current) ? item.title : current.title]
      .find((title) => title && normalizeTitleKey(title) !== normalizeTitleKey(ptItem?.title || current.title));
    group.item = localizeCatalogItem({
      ...current,
      title: ptItem ? officialPtTitle(ptItem.title) : officialPtTitle(current.title),
      titleLanguage: ptItem ? 'pt' : current.titleLanguage,
      rawTitle: original || current.rawTitle,
      posterSearchTitle: original || current.posterSearchTitle,
      posterUrl: current.posterIsCustom ? current.posterUrl : current.posterUrl || item.posterUrl,
      backdropUrl: current.backdropUrl || item.backdropUrl,
      logoUrl: current.logoUrl || item.logoUrl,
      overview: [current.overview, item.overview].find((text) => text && looksPortuguese(text))
        || current.overview || item.overview,
      genre: current.genre || item.genre,
      year: current.year || item.year,
      date: current.date || item.date,
      duration: current.duration || item.duration,
      rating: current.rating || item.rating,
      trailerUrl: current.trailerUrl || item.trailerUrl,
      popularity: Math.max(current.popularity || 0, item.popularity || 0),
    });
  }
  const rank = new Map(items.map((item, index) => [item.videoKey, index]));
  return groups.map((group) => group.item)
    .sort((a, b) => Math.min(...[...rank].filter(([key]) => key === a.videoKey).map(([, i]) => i), 9999)
      - Math.min(...[...rank].filter(([key]) => key === b.videoKey).map(([, i]) => i), 9999));
}

function commonsImage(url?: string): string {
  if (!url) return '';
  const https = url.replace(/^http:/, 'https:');
  return https.includes('Special:FilePath') && !https.includes('width=')
    ? `${https}${https.includes('?') ? '&' : '?'}width=400`
    : https;
}

interface WikidataRelease {
  item: VideoItem;
  sitelinks: number;
}

// Lancamentos do mundo pelo Wikidata: filme e serie com data recente ou
// estreia perto, capa e pagina em portugues. E daqui que vem, por
// exemplo, Duna: Parte Tres logo depois da estreia, sem esperar a loja.
async function fetchWikidataReleases(): Promise<WikidataRelease[]> {
  const now = Date.now();
  const from = new Date(now - 548 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const to = new Date(now + 180 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const query = `
    SELECT DISTINCT ?item ?ptBrLabel ?ptLabel ?enLabel ?kind ?date ?image ?sitelinks WHERE {
      VALUES (?type ?kind) { (wd:Q11424 "movie") (wd:Q5398426 "series") (wd:Q202866 "movie") (wd:Q21191270 "series") }
      ?item wdt:P31 ?type ;
            wdt:P577 ?date ;
            wdt:P18 ?image ;
            wikibase:sitelinks ?sitelinks .
      FILTER(?date >= "${from}T00:00:00Z"^^xsd:dateTime && ?date <= "${to}T00:00:00Z"^^xsd:dateTime)
      FILTER(?sitelinks >= 5)
      OPTIONAL { ?item rdfs:label ?ptBrLabel FILTER(LANG(?ptBrLabel) = "pt-br") }
      OPTIONAL { ?item rdfs:label ?ptLabel FILTER(LANG(?ptLabel) = "pt") }
      OPTIONAL { ?item rdfs:label ?enLabel FILTER(LANG(?enLabel) = "en") }
    }
    ORDER BY DESC(?date)
    LIMIT 600`;
  const data = await fetchJson(
    `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`,
    15000
  ) as { results?: { bindings?: Array<Record<string, { value?: string }>> } } | null;
  const out: WikidataRelease[] = [];
  for (const row of data?.results?.bindings || []) {
    const ptTitle = row.ptBrLabel?.value || row.ptLabel?.value || '';
    const enTitle = row.enLabel?.value || '';
    const title = ptTitle || enTitle;
    const qid = (row.item?.value || '').match(/(Q\d+)$/)?.[1];
    const dateText = row.date?.value || '';
    const kind: MediaKind = row.kind?.value === 'series' ? 'series' : 'movie';
    if (!title || !qid || /^Q\d+$/.test(title)) continue;
    out.push({
      sitelinks: Number(row.sitelinks?.value || 0),
      item: catalogItem({
        videoKey: `catalog_${kind}_wikidata_${qid}`,
        title,
        rawTitle: enTitle || title,
        posterSearchTitle: enTitle || title,
        titleLanguage: ptTitle ? 'pt' : 'original',
        catalogKind: kind,
        posterUrl: commonsImage(row.image?.value),
        year: yearOf(dateText),
        date: dateText ? Math.floor(Date.parse(dateText) / 1000) : undefined,
        popularity: Number(row.sitelinks?.value || 0),
      }),
    });
  }
  // Blockbuster/série famosa de verdade: página em muitos idiomas.
  // Título obscuro recente não vira lançamento só por ser recente.
  return dedupeCatalog(out.filter((entry) => entry.sitelinks >= (entry.item.catalogKind === 'series' ? 6 : 8)).map((entry) => entry.item))
    .map((item) => ({ item, sitelinks: item.popularity || 0 }));
}

// Series no ar agora (TVmaze schedule BR/US): estreia recente entra na
// fileira mesmo antes de aparecer em lista de populares.
async function fetchTvMazeOnAir(): Promise<VideoItem[]> {
  const dates = [0, -7, -30].map((offset) => {
    const d = new Date(Date.now() + offset * 24 * 60 * 60 * 1000);
    return d.toISOString().slice(0, 10);
  });
  const requests = dates.flatMap((date) => ['BR', 'US'].map((country) =>
    fetchJson(`https://api.tvmaze.com/schedule?country=${country}&date=${date}`, 5000)));
  const settled = await Promise.all(requests);
  const entries: Array<{ show: TvMazeShow; airdate?: string }> = [];
  for (const data of settled) {
    if (!Array.isArray(data)) continue;
    for (const entry of data as Array<{ show?: TvMazeShow; airdate?: string }>) {
      if (entry.show) entries.push({ show: entry.show, airdate: entry.airdate });
    }
  }
  return dedupeCatalog(entries
    .filter(({ show }) => (show.rating?.average || 0) >= 7.4 && (show.weight || 0) >= 55)
    .map(({ show, airdate }) => {
      const item = tvMazeItem(show);
      if (!item) return null;
      // Temporada nova de série famosa conta pela data do episódio no ar,
      // mantendo o ano original da série no card.
      return airdate ? { ...item, date: Math.floor(Date.parse(airdate) / 1000) } : item;
    })
    .filter((item): item is VideoItem => Boolean(item)));
}


// Generos do mundo pelo Wikidata: filme e serie de cada genero, com
// capa, pagina em portugues e popularidade (sitelinks). E daqui que as
// fileiras Terror, Suspense, Romance, LGBT etc. nascem cheias, sem
// depender do que a pessoa tem na fonte.
async function fetchWikidataGenres(): Promise<Map<string, VideoItem[]>> {
  const byGenre = new Map<string, VideoItem[]>();
  const halves = [
    CATALOG_GENRE_DEFS.slice(0, Math.ceil(CATALOG_GENRE_DEFS.length / 2)),
    CATALOG_GENRE_DEFS.slice(Math.ceil(CATALOG_GENRE_DEFS.length / 2)),
  ];
  await Promise.all(halves.map(async (defs) => {
    const values = defs.flatMap((def) =>
      def.qids.map((qid) => `(wd:${qid} "${def.id}")`)).join(' ');
    const query = `
      SELECT DISTINCT ?item ?ptBrLabel ?ptLabel ?enLabel ?rowId ?kind ?date ?image ?sitelinks WHERE {
        VALUES (?genre ?rowId) { ${values} }
        VALUES (?type ?kind) { (wd:Q11424 "movie") (wd:Q5398426 "series") (wd:Q202866 "movie") (wd:Q21191270 "series") }
        ?item wdt:P31 ?type ;
              wdt:P136/wdt:P279* ?genre ;
              wdt:P577 ?date ;
              wdt:P18 ?image ;
              wikibase:sitelinks ?sitelinks .
        FILTER(?sitelinks >= 5)
        OPTIONAL { ?item rdfs:label ?ptBrLabel FILTER(LANG(?ptBrLabel) = "pt-br") }
        OPTIONAL { ?item rdfs:label ?ptLabel FILTER(LANG(?ptLabel) = "pt") }
        OPTIONAL { ?item rdfs:label ?enLabel FILTER(LANG(?enLabel) = "en") }
      }
      ORDER BY DESC(?sitelinks)
      LIMIT 2800`;
    const data = await fetchJson(
      `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`,
      25000
    ) as { results?: { bindings?: Array<Record<string, { value?: string }>> } } | null;
    for (const row of data?.results?.bindings || []) {
      const ptTitle = row.ptBrLabel?.value || row.ptLabel?.value || '';
      const enTitle = row.enLabel?.value || '';
      const title = ptTitle || enTitle;
      const qid = (row.item?.value || '').match(/(Q\d+)$/)?.[1];
      const rowId = row.rowId?.value || '';
      const def = CATALOG_GENRE_DEFS.find((g) => g.id === rowId);
      const dateText = row.date?.value || '';
      const kind: MediaKind = row.kind?.value === 'series' ? 'series' : 'movie';
      if (!title || !qid || !def || /^Q\d+$/.test(title)) continue;
      const list = byGenre.get(rowId) || [];
      if (list.length >= 96) continue;
      list.push(catalogItem({
        videoKey: `catalog_${kind}_wikidata_${qid}`,
        title,
        rawTitle: enTitle || title,
        posterSearchTitle: enTitle || title,
        titleLanguage: ptTitle ? 'pt' : 'original',
        catalogKind: kind,
        posterUrl: commonsImage(row.image?.value),
        year: yearOf(dateText),
        date: dateText ? Math.floor(Date.parse(dateText) / 1000) : undefined,
        popularity: Number(row.sitelinks?.value || 0),
        genre: def.title,
      }));
      byGenre.set(rowId, list);
    }
  }));
  return byGenre;
}

// Series por genero pelo TVmaze: varias paginas do catalogo deles, so
// serie bem avaliada e com capa. O genero vem em ingles e casa com a
// fileira pelos termos de cada genero.
async function fetchTvMazeGenreShows(): Promise<VideoItem[]> {
  const pages = [0, 2, 4, 6, 8, 12, 16, 24, 32, 40, 56, 72, 96, 128];
  const settled = await Promise.all(pages.map((page) =>
    fetchJson(`https://api.tvmaze.com/shows?page=${page}`, 8000)));
  const shows: TvMazeShow[] = [];
  for (const data of settled) {
    if (Array.isArray(data)) shows.push(...(data as TvMazeShow[]));
  }
  return dedupeCatalog(shows
    .filter((show) => (show.rating?.average || 0) >= 6.9 && (show.genres || []).length > 0)
    .sort((a, b) => (b.rating?.average || 0) - (a.rating?.average || 0))
    .map(tvMazeItem)
    .filter((item): item is VideoItem => Boolean(item)));
}

interface TmdbEntry {
  id?: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  original_language?: string;
  overview?: string;
  poster_path?: string;
  backdrop_path?: string;
  release_date?: string;
  first_air_date?: string;
  genre_ids?: number[];
  popularity?: number;
  vote_average?: number;
  vote_count?: number;
}

const TMDB_GENRES: Record<number, string> = {
  28: 'Ação', 12: 'Aventura', 16: 'Animação', 35: 'Comédia', 80: 'Crime',
  99: 'Documentário', 18: 'Drama', 10751: 'Família', 14: 'Fantasia',
  36: 'História', 27: 'Terror', 10402: 'Musical', 9648: 'Mistério',
  10749: 'Romance', 878: 'Ficção científica', 10770: 'Cinema TV',
  53: 'Suspense', 10752: 'Guerra', 37: 'Faroeste', 10759: 'Ação e aventura',
  10762: 'Infantil', 10763: 'Notícias', 10764: 'Reality', 10765: 'Ficção e fantasia',
  10766: 'Novela', 10767: 'Talk show', 10768: 'Guerra e política',
};

function tmdbItem(entry: TmdbEntry, kind: MediaKind, listBonus = 0, requirePoster = true): VideoItem | null {
  const rawTitle = entry.original_title || entry.original_name || entry.title || entry.name || '';
  const displayTitle = entry.title || entry.name || rawTitle;
  if (!rawTitle || (requirePoster && !entry.poster_path)) return null;
  const dateText = entry.release_date || entry.first_air_date || '';
  const popularity = Math.round(Math.log10(1 + (entry.popularity || 0)) * 55 + Math.min(45, (entry.vote_count || 0) / 250) + listBonus);
  return catalogItem({
    videoKey: `catalog_${kind}_tmdb_${entry.id || normalizeMediaKey(rawTitle, yearOf(dateText))}`,
    title: officialPtTitle(displayTitle),
    // Cache TMDB é localizado: título exibido diferente do original é
    // o título brasileiro, e o par ensina o resto do app.
    titleLanguage: displayTitle !== rawTitle || looksPortuguese(displayTitle) ? 'pt' : 'original',
    rawTitle,
    posterSearchTitle: rawTitle,
    catalogKind: kind,
    posterUrl: entry.poster_path ? `https://image.tmdb.org/t/p/w342${entry.poster_path}` : '',
    backdropUrl: entry.backdrop_path ? `https://image.tmdb.org/t/p/w1280${entry.backdrop_path}` : undefined,
    year: yearOf(dateText),
    date: dateText ? Math.floor(Date.parse(dateText) / 1000) : undefined,
    genre: (entry.genre_ids || []).map((id) => TMDB_GENRES[id]).filter(Boolean).slice(0, 3).join(' · ') || undefined,
    overview: entry.overview?.slice(0, 600),
    rating: entry.vote_average || undefined,
    popularity,
  });
}

function qualityTmdb(entries: TmdbEntry[] | undefined, kind: MediaKind, bonus = 0): VideoItem[] {
  return (entries || [])
    .filter((entry) => {
      if (!entry.poster_path || !(entry.title || entry.name)) return false;
      const pop = entry.popularity || 0;
      const votes = entry.vote_count || 0;
      const lang = entry.original_language || '';
      // Série obscura de outro país não vira destaque só por estar no ar.
      if (kind === 'series' && !['en', 'pt', 'es', 'ko', 'ja'].includes(lang) && pop < 60) return false;
      return pop >= 6 || votes >= 40;
    })
    .map((entry, index) => tmdbItem(entry, kind, bonus + Math.max(0, 30 - index)))
    .filter((item): item is VideoItem => Boolean(item));
}

interface TmdbLists {
  highlights: VideoItem[];
  nowPlaying: VideoItem[];
  upcoming: VideoItem[];
  trendingMovies: VideoItem[];
  trendingSeries: VideoItem[];
  popularMovies: VideoItem[];
  popularSeries: VideoItem[];
  newEpisodes: VideoItem[];
  topMovies: VideoItem[];
  topSeries: VideoItem[];
}

// Listas atuais do momento, atualizadas diariamente, com capa oficial e
// arte larga. Se essa fonte cair, o catálogo antigo continua de reserva.
interface TmdbCacheData { movies?: Record<string, TmdbEntry[]>; tv?: Record<string, TmdbEntry[]> }
let tmdbCachePromise: Promise<TmdbCacheData | null> | null = null;
function fetchTmdbCacheData(): Promise<TmdbCacheData | null> {
  if (!tmdbCachePromise) {
    tmdbCachePromise = fetchJson(
      'https://raw.githubusercontent.com/thesubtleties/sbtlTV-tmdb-cache/main/data/tmdb-cache.json',
      12000
    ) as Promise<TmdbCacheData | null>;
  }
  return tmdbCachePromise;
}

async function searchTmdbCache(terms: string[]): Promise<VideoItem[]> {
  const data = await fetchTmdbCacheData();
  if (!data) return [];
  const wanted = terms.map(normalizeTitleKey).filter(Boolean);
  const wantedWords = wanted.map((term) => term.split(' ').filter((word) => word.length >= 2));
  const out: VideoItem[] = [];
  const seen = new Set<string>();
  const scan = (lists: Record<string, TmdbEntry[]> | undefined, kind: MediaKind) => {
    for (const entries of Object.values(lists || {})) {
      for (const entry of entries || []) {
        const titles = [entry.title, entry.name, entry.original_title, entry.original_name]
          .filter(Boolean).map((title) => normalizeTitleKey(title as string));
        const aliases = titles.flatMap((title) => [title, normalizeTitleKey(officialPtTitle(title))]);
        const matches = wanted.some((term, index) => aliases.some((alias) =>
          alias === term || alias.startsWith(`${term} `) || term.startsWith(`${alias} `)
          || wantedWords[index].every((word) => alias.split(' ').includes(word))));
        if (!matches) continue;
        const item = tmdbItem(entry, kind, 25, false);
        if (item && !seen.has(item.videoKey)) { seen.add(item.videoKey); out.push(item); }
      }
    }
  };
  scan(data.movies, 'movie');
  scan(data.tv, 'series');
  return out;
}

async function fetchTmdbLists(): Promise<TmdbLists | null> {
  const data = await fetchTmdbCacheData();
  if (!data?.movies || !data?.tv) return null;
  const trendingMovies = dedupeCatalog([
    ...qualityTmdb(data.movies.trending_day, 'movie', 45),
    ...qualityTmdb(data.movies.trending_week, 'movie', 35),
  ]);
  const trendingSeries = dedupeCatalog([
    ...qualityTmdb(data.tv.trending_day, 'series', 45),
    ...qualityTmdb(data.tv.trending_week, 'series', 35),
  ]);
  const nowPlaying = qualityTmdb(data.movies.now_playing, 'movie', 40);
  const upcoming = qualityTmdb(data.movies.upcoming, 'movie', 38)
    .sort((a, b) => (a.date || 0) - (b.date || 0));
  const popularMovies = qualityTmdb(data.movies.popular, 'movie', 30);
  const popularSeries = qualityTmdb(data.tv.popular, 'series', 30);
  const newEpisodes = dedupeCatalog([
    ...qualityTmdb(data.tv.on_the_air, 'series', 32),
    ...qualityTmdb(data.tv.airing_today, 'series', 28),
  ]);
  const highlights = dedupeCatalog([
    ...trendingMovies.slice(0, 8),
    ...trendingSeries.slice(0, 5),
    ...nowPlaying.slice(0, 8),
    ...upcoming.slice(0, 8),
  ]).filter((item) => item.backdropUrl).slice(0, 12);
  return {
    highlights,
    nowPlaying,
    upcoming,
    trendingMovies,
    trendingSeries,
    popularMovies,
    popularSeries,
    newEpisodes,
    topMovies: qualityTmdb(data.movies.top_rated, 'movie', 18),
    topSeries: qualityTmdb(data.tv.top_rated, 'series', 18),
  };
}

type CatalogPoolName = 'releases' | 'news' | 'movies' | 'series' | 'highlights' | 'nowPlaying' | 'upcoming' | 'trendingMovies' | 'trendingSeries' | 'popularMovies' | 'popularSeries' | 'newEpisodes';
const CATALOG_POOLS: CatalogPoolName[] = ['releases', 'news', 'movies', 'series', 'highlights', 'nowPlaying', 'upcoming', 'trendingMovies', 'trendingSeries', 'popularMovies', 'popularSeries', 'newEpisodes'];

function compactCatalogItem(item: VideoItem): VideoItem {
  const { overview, trailerUrl, linkedSource, episodes, alternatives, ...rest } = item;
  void overview; void trailerUrl; void linkedSource; void episodes; void alternatives;
  return rest;
}

function saveCatalogHomeCache(data: CatalogHome): void {
  try {
    const items: Record<string, VideoItem> = {};
    const pools: Record<string, string[]> = {};
    for (const pool of CATALOG_POOLS) {
      const list = (data[pool] || []).slice(0, pool === 'movies' || pool === 'series' ? 240 : 96);
      pools[pool] = list.map((item) => {
        if (!items[item.videoKey]) items[item.videoKey] = compactCatalogItem(item);
        return item.videoKey;
      });
    }
    const genres = data.genres.map((row) => ({
      id: row.id,
      title: row.title,
      keys: row.items.slice(0, 64).map((item) => {
        if (!items[item.videoKey]) items[item.videoKey] = compactCatalogItem(item);
        return item.videoKey;
      }),
    }));
    localStorage.setItem(HOME_CACHE_KEY, JSON.stringify({ at: Date.now(), items, pools, genres }));
    localStorage.removeItem(OLD_HOME_CACHE_KEY);
    localStorage.removeItem(LEGACY_HOME_CACHE_KEY);
  } catch { /* quota: tenta de novo na próxima atualização */ }
}

function readCatalogHomeCache(): { at: number; data: CatalogHome } | null {
  try {
    try { localStorage.removeItem(OLD_HOME_CACHE_KEY); localStorage.removeItem(LEGACY_HOME_CACHE_KEY); } catch { /* ignore */ }
    for (const cacheKey of [HOME_CACHE_KEY]) {
      const raw = JSON.parse(localStorage.getItem(cacheKey) || 'null') as {
        at?: number;
        items?: Record<string, VideoItem>;
        pools?: Record<string, string[]>;
        genres?: Array<{ id: string; title: string; keys: string[] }>;
      } | null;
      if (!raw?.at || !raw.items || !raw.pools) continue;
      const pool = (name: CatalogPoolName) => (raw.pools?.[name] || [])
        .map((key) => raw.items?.[key])
        .filter((item): item is VideoItem => Boolean(item))
        .map((item) => applyCatalogOverride(localizeCatalogItem(item)));
      return {
        at: raw.at,
        data: {
          releases: pool('releases'), news: pool('news'), movies: pool('movies'), series: pool('series'),
          highlights: pool('highlights'), nowPlaying: pool('nowPlaying'), upcoming: pool('upcoming'),
          trendingMovies: pool('trendingMovies'), trendingSeries: pool('trendingSeries'),
          popularMovies: pool('popularMovies'), popularSeries: pool('popularSeries'), newEpisodes: pool('newEpisodes'),
          genres: (raw.genres || []).map((row) => ({
            id: row.id,
            title: row.title,
            items: row.keys.map((key) => raw.items?.[key]).filter((item): item is VideoItem => Boolean(item)).map((item) => applyCatalogOverride(localizeCatalogItem(item))),
          })),
        },
      };
    }
  } catch { /* sem cache */ }
  return null;
}

export function getCachedCatalogHome(): CatalogHome | null {
  return readCatalogHomeCache()?.data || null;
}

const prefetchedCatalogImages = new Set<string>();
export function prefetchCatalogImages(data: CatalogHome): void {
  const urls: string[] = [];
  const add = (url?: string) => { if (url && !prefetchedCatalogImages.has(url) && !urls.includes(url)) urls.push(url); };
  for (const item of data.highlights || []) { add(item.backdropUrl); add(item.posterUrl); }
  for (const item of [...(data.news || []), ...(data.nowPlaying || []), ...(data.trendingMovies || []), ...(data.trendingSeries || [])]) add(item.posterUrl);
  for (const item of [...data.movies, ...data.series, ...data.genres.flatMap((row) => row.items)]) add(item.posterUrl);
  const runBatch = (batch: string[], concurrency: number) => {
    let index = 0;
    const worker = () => {
      const url = batch[index++];
      if (!url) return;
      prefetchedCatalogImages.add(url);
      const img = new Image();
      img.decoding = 'async';
      img.onload = img.onerror = () => worker();
      img.src = url;
    };
    for (let i = 0; i < Math.min(concurrency, batch.length); i++) worker();
  };
  // Capas da primeira tela já; o resto espera a abertura assentar e
  // entra devagar para a próxima vez abrir tudo guardado.
  runBatch(urls.slice(0, 42), 6);
  if (urls.length > 42) {
    window.setTimeout(() => runBatch(urls.slice(42), 3), 4000);
  }
}

interface CatalogExtras {
  wikidata: Awaited<ReturnType<typeof fetchWikidataReleases>>;
  appleMovies: VideoItem[];
  appleSeries: VideoItem[];
  tvMazeSeries: VideoItem[];
  onAir: VideoItem[];
  wikidataGenres: Awaited<ReturnType<typeof fetchWikidataGenres>>;
  tvMazeGenreSeries: VideoItem[];
}

const EMPTY_EXTRAS: CatalogExtras = {
  wikidata: [],
  appleMovies: [],
  appleSeries: [],
  tvMazeSeries: [],
  onAir: [],
  wikidataGenres: new Map(),
  tvMazeGenreSeries: [],
};

function buildCatalogHome(tmdb: TmdbLists | null, extras: CatalogExtras): CatalogHome {
  const { wikidata, appleMovies, appleSeries, tvMazeSeries, onAir, wikidataGenres, tvMazeGenreSeries } = extras;
  const wikiMovies = wikidata.filter((r) => r.item.catalogKind === 'movie').map((r) => r.item);
  const wikiSeries = wikidata.filter((r) => r.item.catalogKind === 'series').map((r) => r.item);
  const genreWikiItems = [...wikidataGenres.values()].flat();
  // Filmes e Series tambem bebem das fileiras de genero: a fileira
  // Filmes nao fica vazia depois que as de cima pegam os titulos.
  const movies = dedupeCatalog([
    ...(tmdb?.popularMovies || []), ...(tmdb?.trendingMovies || []),
    ...(tmdb?.nowPlaying || []), ...(tmdb?.upcoming || []), ...(tmdb?.topMovies || []),
    ...wikiMovies, ...appleMovies,
    ...genreWikiItems.filter((item) => item.catalogKind === 'movie'),
  ]);
  const series = dedupeCatalog([
    ...(tmdb?.popularSeries || []), ...(tmdb?.trendingSeries || []),
    ...(tmdb?.newEpisodes || []), ...(tmdb?.topSeries || []),
    ...wikiSeries, ...onAir, ...appleSeries, ...tvMazeSeries, ...tvMazeGenreSeries,
    ...genreWikiItems.filter((item) => item.catalogKind === 'series'),
  ]);
  // Uma fileira por genero, rolando para baixo na Home. Popular do
  // catalogo (Apple/lancamento) primeiro, depois o genero do Wikidata
  // com as series do TVmaze espalhadas no meio.
  const popularPool = dedupeCatalog([...(tmdb?.trendingMovies || []), ...(tmdb?.trendingSeries || []), ...(tmdb?.popularMovies || []), ...(tmdb?.popularSeries || []), ...appleMovies, ...appleSeries, ...onAir, ...wikiMovies, ...wikiSeries]);
  const genres: CatalogGenreRow[] = CATALOG_GENRE_DEFS.map((def) => {
    const popular = popularPool.filter((item) => genreMatches(item, def.id));
    const wiki = wikidataGenres.get(def.id) || [];
    const tvSeries = tvMazeGenreSeries.filter((item) => genreMatches(item, def.id));
    const mixed: VideoItem[] = [];
    let tvIndex = 0;
    wiki.forEach((item, index) => {
      mixed.push(item);
      if (index % 4 === 3 && tvIndex < tvSeries.length) mixed.push(tvSeries[tvIndex++]);
    });
    while (tvIndex < tvSeries.length) mixed.push(tvSeries[tvIndex++]);
    return {
      id: def.id,
      title: def.title,
      items: dedupeCatalog([...popular, ...mixed]).slice(0, 72),
    };
  }).filter((row) => row.items.length > 0);
  // Lancamentos de verdade: estreou nos ultimos 2 anos ou estreia nos
  // proximos 90 dias. Filme de 2010 em lista de populares nao entra aqui.
  const nowSec = Math.floor(Date.now() / 1000);
  const sitelinksByKey = new Map(wikidata.map((r) => [r.item.videoKey, r.sitelinks]));
  const releaseScore = (item: VideoItem): number => {
    const days = ((item.date || 0) - nowSec) / 86400;
    const popularity = Math.min(90, item.popularity || sitelinksByKey.get(item.videoKey) || 0);
    return days > 0
      ? 900 - days * 3 + popularity
      : 1000 + days * 1.6 + popularity * 2;
  };
  const releasePool = dedupeCatalog([...(tmdb?.highlights || []), ...(tmdb?.nowPlaying || []), ...(tmdb?.upcoming || []), ...(tmdb?.trendingMovies || []), ...(tmdb?.trendingSeries || []), ...movies, ...series])
    .filter((item) => item.posterUrl && item.date
      && item.date >= nowSec - 548 * 86400 && item.date <= nowSec + 365 * 86400
      // Popular de verdade: sitelinks/gráfico/nota. Sem popularidade
      // conhecida não entra disfarçado de lançamento.
      && (item.popularity || 0) >= 15);
  const releases = [...releasePool]
    .sort((a, b) => releaseScore(b) - releaseScore(a))
    .slice(0, 40);
  // Novidades: o que saiu há pouco (ou estreia já já) e está bombando,
  // nunca vídeo aleatório da fonte da pessoa.
  const news = releasePool
    .filter((item) => item.date && item.date >= nowSec - 365 * 86400 && item.date <= nowSec + 120 * 86400)
    .sort((a, b) => ((b.popularity || 0) * 3 - Math.abs(nowSec - (b.date || nowSec)) / 86400)
      - ((a.popularity || 0) * 3 - Math.abs(nowSec - (a.date || nowSec)) / 86400))
    .slice(0, 40);
  const data: CatalogHome = {
    releases: tmdb?.highlights?.length ? dedupeCatalog([...tmdb.highlights, ...releases]).slice(0, 60) : releases,
    news: news.length >= 12 ? news : dedupeCatalog([...news, ...(tmdb?.trendingMovies || []), ...(tmdb?.trendingSeries || []), ...releases]).slice(0, 60),
    movies,
    series,
    genres,
    highlights: tmdb?.highlights || releases.slice(0, 12),
    nowPlaying: tmdb?.nowPlaying || [],
    upcoming: tmdb?.upcoming || [],
    trendingMovies: tmdb?.trendingMovies || [],
    trendingSeries: tmdb?.trendingSeries || [],
    popularMovies: tmdb?.popularMovies || movies,
    popularSeries: tmdb?.popularSeries || series,
    newEpisodes: tmdb?.newEpisodes || onAir,
  };
  return data;
}

let catalogRefresh: Promise<CatalogHome> | null = null;

async function refreshCatalogHome(onUpdate?: (data: CatalogHome) => void): Promise<CatalogHome> {
  if (catalogRefresh) return catalogRefresh;
  catalogRefresh = (async () => {
    // Primeiro só o que está em alta: abre rápido. Gêneros e reservas
    // entram depois, sem segurar Destaques, Novidades e Cinema.
    const tmdb = await fetchTmdbLists();
    let data = buildCatalogHome(tmdb, EMPTY_EXTRAS);
    if (tmdb) {
      saveCatalogHomeCache(data);
      prefetchCatalogImages(data);
      onUpdate?.(data);
    }
    const appleCountries = ['br', 'us', 'pt', 'es', 'mx', 'gb', 'fr', 'de', 'jp', 'kr', 'in', 'it'];
    const [wikidata, appleMovies, appleSeries, tvMazeSeries, onAir, wikidataGenres, tvMazeGenreSeries] = await Promise.all([
      fetchWikidataReleases(),
      Promise.all(appleCountries.map((country) => fetchAppleChart('movie', country))).then((lists) => dedupeCatalog(lists.flat())),
      Promise.all(appleCountries.map((country) => fetchAppleChart('series', country))).then((lists) => dedupeCatalog(lists.flat())),
      fetchTvMazeShows(),
      fetchTvMazeOnAir(),
      fetchWikidataGenres(),
      fetchTvMazeGenreShows(),
    ]);
    data = buildCatalogHome(tmdb, { wikidata, appleMovies, appleSeries, tvMazeSeries, onAir, wikidataGenres, tvMazeGenreSeries });
    if (data.releases.length || data.genres.length) {
      saveCatalogHomeCache(data);
      prefetchCatalogImages(data);
      onUpdate?.(data);
    }
    return data;
  })().finally(() => { catalogRefresh = null; });
  return catalogRefresh;
}

// Cache primeiro: segunda abertura mostra capas e fileiras na hora,
// mesmo se o catálogo guardado já passou da hora de atualizar. A
// atualização acontece por trás e troca sem tela vazia.
export async function fetchCatalogHome(onUpdate?: (data: CatalogHome) => void): Promise<CatalogHome> {
  const cached = readCatalogHomeCache();
  if (cached) {
    prefetchCatalogImages(cached.data);
    if (Date.now() - cached.at >= HOME_CACHE_MS) {
      void refreshCatalogHome(onUpdate).catch(() => undefined);
    }
    return cached.data;
  }
  return refreshCatalogHome(onUpdate);
}

interface ItunesResult {
  wrapperType?: string;
  kind?: string;
  collectionType?: string;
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
  genres?: string[];
  trackTimeMillis?: number;
  artistName?: string;
}

function itunesItem(result: ItunesResult, kind: MediaKind, popularity = 0, country = 'BR'): VideoItem | null {
  // Pessoa/artista nunca entra: só faixa de filme ou temporada de TV.
  if (kind === 'movie' && result.kind && result.kind !== 'feature-movie') return null;
  if (kind === 'series' && result.collectionType && !/tv/i.test(result.collectionType)) return null;
  if (result.wrapperType === 'artist') return null;
  const rawName = kind === 'series'
    ? (result.collectionName || result.trackName || '')
    : (result.trackName || result.collectionName || '');
  const name = rawName.replace(/[,:]?\s*(?:season|temporada|series)\s*\d{1,3}\s*$/i, '').trim();
  if (!name) return null;
  return catalogItem({
    videoKey: `catalog_${kind}_itunes_${result.collectionId || result.trackId || normalizeMediaKey(name, yearOf(result.releaseDate))}`,
    title: name,
    titleLanguage: country === 'BR' || country === 'PT' ? 'pt' : 'original',
    catalogKind: kind,
    posterUrl: artwork(result.artworkUrl100 || ''),
    year: yearOf(result.releaseDate),
    date: result.releaseDate ? Math.floor(Date.parse(result.releaseDate) / 1000) : undefined,
    genre: (result.genres || []).join(' · ') || result.primaryGenreName,
    overview: (result.longDescription || result.shortDescription || result.description || '').slice(0, 600),
    trailerUrl: result.previewUrl || undefined,
    duration: result.trackTimeMillis ? Math.round(result.trackTimeMillis / 1000) : 0,
    popularity,
  });
}

async function searchItunesCatalog(
  query: string,
  kind: MediaKind,
  limit = 50,
  signal?: AbortSignal,
  country = 'BR'
): Promise<VideoItem[]> {
  const entity = kind === 'series' ? 'tvSeason' : 'movie';
  const media = kind === 'series' ? 'tvShow' : 'movie';
  const data = await fetchJson(
    `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=${media}&entity=${entity}&limit=${Math.min(200, limit)}&country=${country}&lang=${country === 'BR' ? 'pt_br' : country === 'PT' ? 'pt_pt' : 'en_us'}`,
    4500, signal
  ) as { results?: ItunesResult[] } | null;
  return (data?.results || [])
    .map((result, index) => itunesItem(result, kind, Math.max(20, 110 - index * 2), country))
    .filter((item): item is VideoItem => Boolean(item));
}

async function searchTvMazeCatalog(query: string, signal?: AbortSignal): Promise<VideoItem[]> {
  const data = await fetchJson(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(query)}`, 3500, signal) as
    Array<{ score?: number; show?: TvMazeShow }> | null;
  if (!Array.isArray(data)) return [];
  return data
    .map((entry): VideoItem | null => {
      const item = entry.show ? tvMazeItem(entry.show) : null;
      return item ? { ...item, popularity: Math.max(item.popularity || 0, Math.round((entry.score || 0) * 70)) } : null;
    })
    .filter((item): item is VideoItem => Boolean(item));
}


// Anime do mundo inteiro, sem chave: título inglês/romaji, capa, ano,
// gênero, nota e sinopse. O nome brasileiro conhecido continua vindo
// do mapa oficial/Wikidata quando a mesma obra casa na fusão.
async function searchAniListCatalog(query: string, signal?: AbortSignal): Promise<VideoItem[]> {
  const pages = await Promise.all([1, 2].map((page) => searchAniListPage(query, page, signal)));
  return pages.flat();
}

async function searchAniListPage(query: string, page: number, signal?: AbortSignal): Promise<VideoItem[]> {
  const graphql = `query ($search: String, $page: Int) {
    Page(page: $page, perPage: 50) {
      media(search: $search, type: ANIME, sort: SEARCH_MATCH) {
        id format seasonYear duration popularity averageScore
        title { romaji english native }
        coverImage { extraLarge large }
        startDate { year }
        genres description(asHtml: false)
      }
    }
  }`;
  const data = await fetchJsonPost('https://graphql.anilist.co', {
    query: graphql,
    variables: { search: query, page },
  }, 5000, signal) as { data?: { Page?: { media?: Array<{
    id?: number; format?: string; seasonYear?: number; duration?: number;
    popularity?: number; averageScore?: number;
    title?: { romaji?: string; english?: string; native?: string };
    coverImage?: { extraLarge?: string; large?: string };
    startDate?: { year?: number }; genres?: string[]; description?: string;
  }> } } } | null;
  return (data?.data?.Page?.media || []).flatMap((entry) => {
    const title = entry.title?.english || entry.title?.romaji || entry.title?.native || '';
    if (!title) return [];
    const kind: MediaKind = entry.format === 'MOVIE' ? 'movie' : 'series';
    const year = String(entry.seasonYear || entry.startDate?.year || '');
    return [catalogItem({
      videoKey: `catalog_${kind}_anilist_${entry.id || normalizeMediaKey(title, year)}`,
      title,
      rawTitle: entry.title?.romaji || entry.title?.english || title,
      posterSearchTitle: entry.title?.romaji || title,
      catalogKind: kind,
      posterUrl: entry.coverImage?.extraLarge || entry.coverImage?.large || '',
      year,
      genre: (entry.genres || []).join(' · ') || undefined,
      overview: stripHtml(entry.description).slice(0, 600) || undefined,
      duration: entry.duration ? entry.duration * 60 : 0,
      rating: entry.averageScore ? entry.averageScore / 10 : undefined,
      popularity: Math.min(120, Math.round(Math.log10(1 + (entry.popularity || 0)) * 24)),
    })];
  });
}


const MOVIE_INSTANCE_IDS = new Set(['Q11424', 'Q202866', 'Q24862', 'Q506240', 'Q29168811']);
const SERIES_INSTANCE_IDS = new Set(['Q5398426', 'Q21191270', 'Q15416', 'Q1259759', 'Q3464665']);

interface WikidataEntity {
  id?: string;
  labels?: Record<string, { value?: string }>;
  descriptions?: Record<string, { value?: string }>;
  sitelinks?: Record<string, unknown>;
  claims?: Record<string, Array<{
    mainsnak?: { datavalue?: { value?: unknown } };
  }>>;
}

function claimValues(entity: WikidataEntity, property: string): unknown[] {
  return (entity.claims?.[property] || [])
    .map((claim) => claim.mainsnak?.datavalue?.value)
    .filter((value) => value !== undefined && value !== null);
}

function claimEntityIds(entity: WikidataEntity, property: string): string[] {
  return claimValues(entity, property)
    .map((value) => (value as { id?: string })?.id || '')
    .filter(Boolean);
}

interface WikidataSearchResult {
  items: VideoItem[];
  seriesIds: string[];
  relatedIds: string[];
}

function wikidataEntityKind(entity: WikidataEntity, description = ''): MediaKind | null {
  const instances = claimEntityIds(entity, 'P31');
  // Q5 = ser humano. Ator/diretor/cantor nunca é obra, mesmo com
  // "filme" ou "television" na descrição da profissão.
  if (instances.includes('Q5')) return null;
  if (instances.some((instance) => SERIES_INSTANCE_IDS.has(instance))) return 'series';
  if (instances.some((instance) => MOVIE_INSTANCE_IDS.has(instance))) return 'movie';
  const text = plainSearchText(description);
  if (looksLikePersonOverview(description)) return null;
  if (/^(?:serie de televisao|television series|tv series|telenovela|anime series|serie de tv)\b/.test(text)
    || /\b(?:television series|tv series|anime series)$/.test(text)) return 'series';
  if (/^(?:filme|film|movie|anime film|animated film)\b/.test(text)
    || /^(?:\d{4}\s+)?(?:[a-z-]+\s+){0,3}(?:film|movie)$/.test(text)) return 'movie';
  return null;
}

function wikidataEntityItem(id: string, entity: WikidataEntity): VideoItem | null {
  const ptTitle = entity.labels?.['pt-br']?.value || entity.labels?.pt?.value || '';
  const enTitle = entity.labels?.en?.value || '';
  const title = ptTitle || enTitle;
  const description = entity.descriptions?.['pt-br']?.value || entity.descriptions?.pt?.value || entity.descriptions?.en?.value || '';
  const kind = wikidataEntityKind(entity, description);
  if (!title || !kind) return null;
  const dateValue = claimValues(entity, 'P577')
    .map((value) => (value as { time?: string })?.time || '')
    .filter(Boolean)
    .sort()[0] || '';
  const imageName = claimValues(entity, 'P18')
    .map((value) => String(value || ''))
    .find(Boolean) || '';
  const durationMin = Number((claimValues(entity, 'P2047')[0] as { amount?: string } | undefined)?.amount || 0);
  return catalogItem({
    videoKey: `catalog_${kind}_wikidata_${id}`,
    title,
    rawTitle: enTitle || originalTitleForPt(title) || title,
    posterSearchTitle: enTitle || title,
    titleLanguage: ptTitle ? 'pt' : 'original',
    catalogKind: kind,
    posterUrl: imageName
      ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(imageName)}?width=400`
      : '',
    year: yearOf(dateValue),
    date: dateValue ? Math.floor(Date.parse(dateValue.replace(/^\+/, '')) / 1000) : undefined,
    overview: description ? description.charAt(0).toUpperCase() + description.slice(1) : undefined,
    duration: durationMin > 0 ? Math.round(durationMin * 60) : 0,
    popularity: Object.keys(entity.sitelinks || {}).length,
  });
}

async function fetchWikidataEntities(ids: string[], signal?: AbortSignal): Promise<Record<string, WikidataEntity>> {
  const unique = [...new Set(ids.filter((id) => /^Q\d+$/.test(id)))];
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += 50) chunks.push(unique.slice(i, i + 50));
  const lists = await Promise.all(chunks.map(async (chunk) => {
    const params = new URLSearchParams({
      action: 'wbgetentities', ids: chunk.join('|'),
      props: 'labels|aliases|descriptions|claims|sitelinks', languages: 'pt-br|pt|en',
      format: 'json', origin: '*',
    });
    const data = await fetchJson(`https://www.wikidata.org/w/api.php?${params.toString()}`, 6000, signal) as
      { entities?: Record<string, WikidataEntity> } | null;
    return data?.entities || {};
  }));
  return Object.assign({}, ...lists);
}

const wikidataFranchiseCache = new Map<string, Promise<VideoItem[]>>();

// Coleção/franquia inteira pelo Wikidata: se a obra é parte de uma
// série de filmes (P179) ou de uma franquia (P361), todas as obras
// ligadas entram, mesmo quando o título brasileiro muda por completo.
function fetchWikidataFranchise(seriesIds: string[], signal?: AbortSignal): Promise<VideoItem[]> {
  const ids = [...new Set(seriesIds.filter((id) => /^Q\d+$/.test(id)))].sort();
  if (!ids.length) return Promise.resolve([]);
  const cacheKey = ids.join('|');
  const cached = wikidataFranchiseCache.get(cacheKey);
  if (cached) return cached;
  const promise = (async () => {
    const values = ids.map((id) => `wd:${id}`).join(' ');
    const query = `
      SELECT DISTINCT ?item ?ptBrLabel ?ptLabel ?enLabel ?date ?image ?sitelinks ?instance WHERE {
        VALUES ?series { ${values} }
        { ?item wdt:P179 ?series } UNION { ?item wdt:P361 ?series }
        OPTIONAL { ?item wdt:P577 ?date }
        OPTIONAL { ?item wdt:P18 ?image }
        OPTIONAL { ?item wikibase:sitelinks ?sitelinks }
        OPTIONAL { ?item wdt:P31 ?instance }
        OPTIONAL { ?item rdfs:label ?ptBrLabel FILTER(LANG(?ptBrLabel) = "pt-br") }
        OPTIONAL { ?item rdfs:label ?ptLabel FILTER(LANG(?ptLabel) = "pt") }
        OPTIONAL { ?item rdfs:label ?enLabel FILTER(LANG(?enLabel) = "en") }
      }
      ORDER BY ?date
      LIMIT 300`;
    const data = await fetchJson(
      `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`,
      12000, signal
    ) as { results?: { bindings?: Array<Record<string, { value?: string }>> } } | null;
    const byId = new Map<string, VideoItem>();
    for (const row of data?.results?.bindings || []) {
      const qid = (row.item?.value || '').match(/(Q\d+)$/)?.[1] || '';
      const ptTitle = row.ptBrLabel?.value || row.ptLabel?.value || '';
      const enTitle = row.enLabel?.value || '';
      const title = ptTitle || enTitle;
      const instance = (row.instance?.value || '').match(/(Q\d+)$/)?.[1] || '';
      if (!SERIES_INSTANCE_IDS.has(instance) && !MOVIE_INSTANCE_IDS.has(instance)) continue;
      const kind: MediaKind = SERIES_INSTANCE_IDS.has(instance) ? 'series' : 'movie';
      if (!qid || !title || /^Q\d+$/.test(title)) continue;
      const dateText = row.date?.value || '';
      const existing = byId.get(qid);
      const item = catalogItem({
        videoKey: `catalog_${kind}_wikidata_${qid}`,
        title,
        rawTitle: enTitle || originalTitleForPt(title) || title,
        posterSearchTitle: enTitle || title,
        titleLanguage: ptTitle ? 'pt' : 'original',
        catalogKind: kind,
        posterUrl: commonsImage(row.image?.value),
        year: yearOf(dateText),
        date: dateText ? Math.floor(Date.parse(dateText) / 1000) : undefined,
        popularity: Math.max(45, Number(row.sitelinks?.value || 0)),
      });
      if (!existing || (!existing.posterUrl && item.posterUrl) || (!existing.year && item.year)) {
        byId.set(qid, existing ? { ...existing, ...item, posterUrl: item.posterUrl || existing.posterUrl, year: item.year || existing.year } : item);
      }
    }
    return [...byId.values()];
  })().catch(() => [] as VideoItem[]);
  wikidataFranchiseCache.set(cacheKey, promise);
  return promise;
}

// Qualquer filme ou serie do mundo pelo Wikidata: busca em português e
// inglês, duas páginas de cada, nome brasileiro, capa, ano, sinopse
// curta e a franquia/coleção inteira ligada à obra.
async function searchWikidataCatalog(query: string, signal?: AbortSignal): Promise<VideoItem[]> {
  const searchPage = async (language: string, offset: number): Promise<string[]> => {
    const params = new URLSearchParams({
      action: 'wbsearchentities', search: query, language, uselang: 'pt-br',
      type: 'item', limit: '50', continue: String(offset), format: 'json', origin: '*',
    });
    const data = await fetchJson(`https://www.wikidata.org/w/api.php?${params.toString()}`, 5000, signal) as
      { search?: Array<{ id?: string }> } | null;
    return (data?.search || []).map((entry) => entry.id || '').filter(Boolean);
  };
  const languages = ['pt', 'en', 'es', 'ja', 'ko'];
  const firstPages = await Promise.all(languages.map((language) => searchPage(language, 0)));
  const secondPages = await Promise.all(firstPages.map((ids, index) =>
    ids.length >= 50 ? searchPage(languages[index], 50) : Promise.resolve([] as string[])));
  const ids = [...new Set([...firstPages.flat(), ...secondPages.flat()])];
  if (!ids.length) return [];
  const entities = await fetchWikidataEntities(ids, signal);
  const items: VideoItem[] = [];
  const seriesIds = new Set<string>();
  const relatedIds = new Set<string>();
  for (const id of ids) {
    const entity = entities[id];
    if (!entity) continue;
    const item = wikidataEntityItem(id, entity);
    if (!item) continue;
    items.push(item);
    claimEntityIds(entity, 'P179').forEach((seriesId) => seriesIds.add(seriesId));
    claimEntityIds(entity, 'P361').forEach((seriesId) => seriesIds.add(seriesId));
    claimEntityIds(entity, 'P155').forEach((relatedId) => relatedIds.add(relatedId));
    claimEntityIds(entity, 'P156').forEach((relatedId) => relatedIds.add(relatedId));
  }
  const [franchise, relatedEntities] = await Promise.all([
    fetchWikidataFranchise([...seriesIds], signal),
    relatedIds.size ? fetchWikidataEntities([...relatedIds], signal) : Promise.resolve({} as Record<string, WikidataEntity>),
  ]);
  const related = Object.entries(relatedEntities)
    .map(([id, entity]) => wikidataEntityItem(id, entity))
    .filter((item): item is VideoItem => Boolean(item));
  return [...items, ...franchise, ...related];
}

// Rótulos PT/original da entidade Wikidata da página Wikipedia: é o
// par que liga "Lucinda aos olhos do pai" a "Lucinda in the Eyes of
// the Father" sem inventar tradução. Só rótulos, em lote, com cache.
const wikidataLabelCache = new Map<string, { pt: string; en: string }>();
async function fetchWikidataLabels(ids: string[], signal?: AbortSignal): Promise<Map<string, { pt: string; en: string }>> {
  const missing = [...new Set(ids.filter((id) => /^Q\d+$/.test(id) && !wikidataLabelCache.has(id)))];
  for (let i = 0; i < missing.length; i += 50) {
    const chunk = missing.slice(i, i + 50);
    const params = new URLSearchParams({
      action: 'wbgetentities', ids: chunk.join('|'),
      props: 'labels', languages: 'pt-br|pt|en',
      format: 'json', origin: '*',
    });
    const data = await fetchJson(`https://www.wikidata.org/w/api.php?${params.toString()}`, 5000, signal) as
      { entities?: Record<string, WikidataEntity> } | null;
    for (const id of chunk) {
      const labels = data?.entities?.[id]?.labels || {};
      wikidataLabelCache.set(id, {
        pt: labels['pt-br']?.value || labels.pt?.value || '',
        en: labels.en?.value || '',
      });
    }
  }
  return wikidataLabelCache;
}

// Wikipedia pt/en com a palavra do tipo na busca: duas páginas de
// resultados, capa e sinopse. Sequência cujo título brasileiro não
// compartilha palavra com a busca entra quando a sinopse/categoria
// liga a obra à franquia procurada.
async function searchWikipediaCatalog(query: string, kind: MediaKind, lang: string, signal?: AbortSignal, maxPages = 2): Promise<VideoItem[]> {
  const keywords: Record<string, [string, string]> = {
    pt: ['filme', 'série de televisão'], en: ['film', 'television series'],
    es: ['película', 'serie de televisión'], fr: ['film', 'série télévisée'],
    de: ['Film', 'Fernsehserie'], it: ['film', 'serie televisiva'],
    ja: ['映画', 'テレビドラマ'], ko: ['영화', '텔레비전 드라마'],
  };
  const keyword = (keywords[lang] || keywords.en)[kind === 'series' ? 1 : 0];
  const fetchPage = async (offset: number) => {
    const params = new URLSearchParams({
      action: 'query', generator: 'search',
      gsrsearch: `${query} ${keyword}`, gsrlimit: '50', gsroffset: String(offset),
      gsrnamespace: '0', gsrsort: 'relevance',
      prop: 'pageimages|extracts|pageprops|categories',
      piprop: 'thumbnail', pithumbsize: '400',
      exintro: '1', explaintext: '1', exchars: '700', exlimit: 'max',
      cllimit: 'max', clshow: '!hidden',
      format: 'json', origin: '*',
    });
    const data = await fetchJson(`https://${lang}.wikipedia.org/w/api.php?${params.toString()}`, 6000, signal) as
      { query?: { pages?: Record<string, {
        index?: number; title?: string; extract?: string;
        thumbnail?: { source?: string };
        pageprops?: { wikibase_item?: string };
        categories?: Array<{ title?: string }>;
      }> } } | null;
    return Object.values(data?.query?.pages || {})
      .sort((a, b) => (a.index || 99) - (b.index || 99));
  };
  const first = await fetchPage(0);
  const second = maxPages > 1 && first.length >= 50 ? await fetchPage(50) : [];
  const pages = [...first, ...second];
  const queryKey = normalizeMediaKey(query, '');
  const franchiseKeys = franchiseSearchTerms(query).map((term) => normalizeMediaKey(term, ''));
  const keptPages = pages
    .filter((page) => {
      if (!page.title) return false;
      const rawPageTitle = page.title || '';
      // Página de pessoa: "(ator)", categoria de atores/nascidos ou
      // biografia. Só obra fica, mesmo se a sinopse cita filme/série.
      if (/\((?:ator|atriz|actor|actress|diretor|diretora|director|cantor|cantora|singer|apresentador|apresentadora|modelo|model)\)\s*$/i.test(rawPageTitle)) return false;
      const categoriesText = plainSearchText((page.categories || []).map((category) => category.title || '').join(' '));
      const hasWorkCategory = /\b(?:filmes|films|movies|series de televisao|television series|telenovelas|anime)\b/.test(categoriesText);
      const hasPersonCategory = /\b(?:atores|atrizes|actors|actresses|diretores|directors|cantores|cantoras|singers|apresentadores|modelos|nascidos|nascidas|births|pessoas vivas|living people)\b/.test(categoriesText);
      if (hasPersonCategory && !hasWorkCategory) return false;
      if (looksLikePersonOverview(page.extract)) return false;
      const titleKey = normalizeMediaKey((page.title || '').replace(/\s*\([^)]*\)\s*$/, ''), '');
      const extractKey = normalizeMediaKey(page.extract || '', '');
      const categoryKeys = (page.categories || []).map((category) =>
        normalizeMediaKey((category.title || '').replace(/^Categoria:/i, ''), ''));
      if (franchiseKeys.includes(titleKey)) return true;
      const qWords = queryKey.split('_').filter((w) => w.length >= 2);
      const tWords = new Set(titleKey.split('_'));
      const common = qWords.filter((w) => tWords.has(w)).length;
      // Busca em inglês achando a página PT (ou o contrário): título
      // brasileiro compartilha só o nome próprio ("Lucinda...") e o
      // resto muda de idioma. Com entidade Wikidata, o par PT/original
      // confirma depois; sem isso a página PT caía fora do filtro.
      const distinctiveCommon = qWords.filter((w) => w.length >= 4 && tWords.has(w)).length;
      return titleKey.includes(queryKey)
        || common >= Math.max(1, Math.ceil(qWords.length / 2))
        || (distinctiveCommon >= 1 && Boolean(page.pageprops?.wikibase_item))
        || extractKey.includes(queryKey)
        || categoryKeys.some((category) => category.includes(queryKey));
    });
  const labels = await fetchWikidataLabels(
    keptPages.map((page) => page.pageprops?.wikibase_item || ''), signal);
  return keptPages.map((page, index) => {
      const pageTitle = (page.title || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
      const year = yearOf(page.title) || yearOf((page.extract || '').slice(0, 300));
      const qid = page.pageprops?.wikibase_item;
      const pair = qid ? labels.get(qid) : undefined;
      // Título brasileiro da entidade manda em qualquer idioma da
      // Wikipedia; original fica guardado para vincular a fonte.
      const ptTitle = pair?.pt || (lang === 'pt' ? pageTitle : '');
      const originalTitle = pair?.en || originalTitleForPt(ptTitle || pageTitle) || pageTitle;
      return catalogItem({
        videoKey: qid
          ? `catalog_${kind}_wikidata_${qid}`
          : `catalog_${kind}_wikipedia_${lang}_${normalizeMediaKey(pageTitle, year)}`,
        title: ptTitle || pageTitle,
        rawTitle: originalTitle,
        posterSearchTitle: originalTitle,
        titleLanguage: ptTitle ? 'pt' : 'original',
        catalogKind: kind,
        posterUrl: page.thumbnail?.source || '',
        year,
        overview: (page.extract || '').slice(0, 700) || undefined,
        popularity: Math.max(25, 100 - index * 2),
      });
    });
}

// Busca no catálogo do mundo: qualquer filme ou série pesquisado
// aparece, com capa. Fonte da pessoa nao entra aqui: ela so serve para
// assistir dentro do mesmo card, sem duplicar o titulo.
//
// Rápida de verdade: cache no aparelho (abre na hora na segunda vez),
// fontes em paralelo com resultado progressivo (quem chega primeiro já
// aparece), cancelamento da busca antiga e nada de esperar fonte lenta
// para mostrar o que já chegou. Ordenação interna: mais popular
// primeiro, sem enterrar o título exato procurado.
const SEARCH_CACHE_KEY = 'yucine-catalogo-busca-v8-so-obras';
const SEARCH_CACHE_MS = 6 * 60 * 60 * 1000;
const searchMemoryCache = new Map<string, { at: number; items: VideoItem[] }>();

function searchCacheKey(query: string): string {
  return normalizeMediaKey(query.trim(), '');
}

export function getCachedCatalogSearch(query: string): VideoItem[] {
  const key = searchCacheKey(query);
  if (key.length < 2) return [];
  const memory = searchMemoryCache.get(key);
  if (memory && Date.now() - memory.at < SEARCH_CACHE_MS) return memory.items.filter(isFilmOrSeriesSearchResult);
  try {
    const raw = JSON.parse(localStorage.getItem(SEARCH_CACHE_KEY) || '{}') as
      Record<string, { at?: number; items?: VideoItem[] }>;
    const entry = raw[key];
    if (entry?.at && Array.isArray(entry.items) && Date.now() - entry.at < SEARCH_CACHE_MS) {
      const items = entry.items.map((item) => applyCatalogOverride(localizeCatalogItem(item))).filter(isFilmOrSeriesSearchResult);
      searchMemoryCache.set(key, { at: entry.at, items });
      return items;
    }
  } catch { /* sem cache */ }
  return [];
}

function saveCatalogSearchCache(query: string, items: VideoItem[]): void {
  items = items.filter(isFilmOrSeriesSearchResult);
  if (!items.length) return;
  const key = searchCacheKey(query);
  searchMemoryCache.set(key, { at: Date.now(), items });
  try {
    const raw = JSON.parse(localStorage.getItem(SEARCH_CACHE_KEY) || '{}') as
      Record<string, { at?: number; items?: VideoItem[] }>;
    raw[key] = { at: Date.now(), items: items.slice(0, 140) };
    const entries = Object.entries(raw)
      .filter(([, entry]) => entry?.at && Date.now() - entry.at < SEARCH_CACHE_MS)
      .sort((a, b) => (b[1].at || 0) - (a[1].at || 0))
      .slice(0, 50);
    localStorage.setItem(SEARCH_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* quota: fica só na memória */ }
}

// Mesma obra vinda de vários lugares vira um resultado só, ficando com a
// melhor capa/trailer/sinopse e a maior popularidade conhecida.
export function mergeCatalogSearchResults(items: VideoItem[]): VideoItem[] {
  items = items.filter(isFilmOrSeriesSearchResult);
  const groups: Array<{ items: VideoItem[]; aliases: Set<string> }> = [];
  for (const item of items) {
    if (!item.title) continue;
    const aliases = [...new Set([item.title, item.rawTitle, item.posterSearchTitle]
      .filter(Boolean)
      .flatMap((title) => titleAliases(title as string))
      .map((title) => normalizeTitleKey(title))
      .filter(Boolean))];
    const externalId = catalogExternalId(item);
    const group = groups.find((candidate) => {
      const first = candidate.items[0];
      if (externalId && candidate.items.some((entry) => catalogExternalId(entry) === externalId)) return true;
      return (first.catalogKind || 'movie') === (item.catalogKind || 'movie')
        && aliases.some((alias) => candidate.aliases.has(alias))
        && (!first.year || !item.year || first.year === item.year
          || officialPtTitle(first.title) === officialPtTitle(item.title)
            && (first.titleLanguage === 'pt' || item.titleLanguage === 'pt'));
    });
    if (group) {
      group.items.push(item);
      aliases.forEach((alias) => group.aliases.add(alias));
    } else {
      groups.push({ items: [item], aliases: new Set(aliases) });
    }
  }
  return groups.map(({ items: list }) => {
    const sorted = [...list].sort((a, b) =>
      Number(b.titleLanguage === 'pt' || officialPtTitle(b.title) !== b.title)
        - Number(a.titleLanguage === 'pt' || officialPtTitle(a.title) !== a.title)
      || (b.popularity || 0) - (a.popularity || 0)
      || Number(Boolean(b.posterUrl)) - Number(Boolean(a.posterUrl))
      || Number(Boolean(b.trailerUrl)) - Number(Boolean(a.trailerUrl)));
    const primary = sorted[0];
    const original = sorted.find((item) => item.rawTitle && normalizeTitleKey(item.rawTitle) !== normalizeTitleKey(primary.title))?.rawTitle
      || sorted.find((item) => item.posterSearchTitle && normalizeTitleKey(item.posterSearchTitle) !== normalizeTitleKey(primary.title))?.posterSearchTitle
      || sorted.find((item) => item.titleLanguage !== 'pt' && normalizeTitleKey(item.title) !== normalizeTitleKey(primary.title))?.title
      || originalTitleForPt(primary.title)
      || primary.rawTitle
      || primary.posterSearchTitle;
    return localizeCatalogItem({
      ...primary,
      catalogKind: list.some((item) => item.catalogKind === 'movie' && item.year) && !list.some((item) => item.catalogKind === 'series' && item.year) ? 'movie' : primary.catalogKind,
      title: officialPtTitle(sorted.find((item) => item.titleLanguage === 'pt')?.title || primary.title),
      titleLanguage: sorted.some((item) => item.titleLanguage === 'pt') || officialPtTitle(primary.title) !== primary.title ? 'pt' : 'original',
      rawTitle: original,
      posterSearchTitle: original || primary.title,
      backdropUrl: primary.backdropUrl || sorted.find((item) => item.backdropUrl)?.backdropUrl,
    logoUrl: primary.logoUrl || sorted.find((item) => item.logoUrl)?.logoUrl,
      rating: primary.rating || sorted.find((item) => item.rating)?.rating,
      posterUrl: primary.posterIsCustom
        ? primary.posterUrl
        : sorted.find((item) => item.posterUrl)?.posterUrl || '',
      trailerUrl: sorted.find((item) => item.trailerUrl)?.trailerUrl,
      overview: cleanPtOverview(
        sorted.find((item) => looksPortuguese(item.overview || '') && (item.overview || '').length > 40)?.overview
        || sorted.find((item) => (item.overview || '').length > 80)?.overview
        || sorted.find((item) => item.overview)?.overview || '',
        primary.title, primary.rawTitle || primary.posterSearchTitle || '') || undefined,
      genre: sorted.find((item) => item.genre)?.genre,
      year: (() => {
        const counts = new Map<string, number>();
        for (const entry of list) if (entry.year) counts.set(entry.year, (counts.get(entry.year) || 0) + 1 + (entry.posterUrl ? 0.5 : 0) + (entry.trailerUrl ? 0.5 : 0));
        return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
      })(),
      date: primary.date || sorted.find((item) => item.date)?.date,
      duration: primary.duration || sorted.find((item) => item.duration)?.duration || 0,
      popularity: Math.max(...list.map((item) => item.popularity || 0)),
    });
  });
}

export function rankCatalogSearchResults(items: VideoItem[], query: string): VideoItem[] {
  items = items.filter(isFilmOrSeriesSearchResult);
  const queryKey = normalizeMediaKey(query.trim(), '');
  const queryWords = new Set(queryKey.split('_').filter((word) => word.length >= 2));
  const members = franchiseMembers(query);
  const memberIndex = (item: VideoItem): number => members.findIndex((member) =>
    [item.title, item.rawTitle, item.posterSearchTitle].filter(Boolean).some((title) =>
      normalizeTitleKey(title as string) === normalizeTitleKey(member.pt)
      || normalizeTitleKey(title as string) === normalizeTitleKey(member.en)));
  const score = (item: VideoItem): number => {
    const titleKey = normalizeMediaKey(officialPtTitle(item.title), '');
    const rawKey = normalizeMediaKey(item.rawTitle || item.posterSearchTitle || '', '');
    let value = (item.popularity || 0) * 14;
    const franchiseIndex = memberIndex(item);
    if (titleKey === queryKey || rawKey === queryKey) value += 30000;
    else if (franchiseIndex >= 0) value += 24000 - franchiseIndex * 700;
    else if (titleKey.startsWith(`${queryKey}_`) || rawKey.startsWith(`${queryKey}_`) || queryKey.startsWith(`${titleKey}_`)) value += 9000;
    else if (titleKey.includes(queryKey) || rawKey.includes(queryKey)) value += 5000;
    else {
      const words = [...titleKey.split('_'), ...rawKey.split('_')].filter((word) => word.length >= 2);
      const common = [...new Set(words)].filter((word) => queryWords.has(word)).length;
      value += common * 900;
      if (!common) value -= 2500;
    }
    if (item.posterUrl) value += 220;
    if (item.trailerUrl) value += 40;
    if (item.year) value += Math.min(120, Math.max(0, Number(item.year) - 1970));
    return value;
  };
  return mergeCatalogSearchResults(items)
    .sort((a, b) => score(b) - score(a)
      || Number(a.year || 9999) - Number(b.year || 9999))
    .slice(0, 140);
}

export async function searchCatalog(
  query: string,
  options: { signal?: AbortSignal; onPartial?: (items: VideoItem[]) => void } = {}
): Promise<VideoItem[]> {
  const clean = query.trim();
  if (clean.length < 2) return [];
  const cached = getCachedCatalogSearch(clean);
  if (cached.length) options.onPartial?.(cached);
  const collected: VideoItem[] = [...cached];
  const emit = () => {
    if (options.signal?.aborted) return;
    options.onPartial?.(rankCatalogSearchResults(collected, clean));
  };
  const run = async (task: Promise<VideoItem[]>) => {
    try {
      const items = await task;
      if (items.length && !options.signal?.aborted) {
        collected.push(...items);
        emit();
      }
    } catch { /* fonte fora do ar não trava as outras */ }
  };
  const knownAliases = titleAliases(clean);
  const members = franchiseMembers(clean);
  // Título oficial/franquia conhecidos dispensam tradução literal:
  // menos pedidos, sem termo errado competindo com o nome real.
  const translated = knownAliases.length > 1 || members.length
    ? []
    : await Promise.all([
      fetchJson(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean)}&langpair=pt-BR|en`, 2500, options.signal),
      fetchJson(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean)}&langpair=en|pt-BR`, 2500, options.signal),
    ]).then((list) => [...new Set(list.map((d) => (d as { responseData?: { translatedText?: string } } | null)?.responseData?.translatedText?.trim() || '').filter((t) => t && t.toLowerCase() !== clean.toLowerCase()))]).catch(() => [] as string[]);
  const queries = [...new Set([...knownAliases, ...translated])].slice(0, 4);
  const memberPtTerms = [...new Set(members.map((member) => member.pt))];
  const memberEnTerms = [...new Set(members.map((member) => member.en))];
  const ptQuery = officialPtTitle(clean);
  const englishQuery = originalTitleForPt(clean)
    || queries.find((q) => normalizeTitleKey(q) !== normalizeTitleKey(clean))
    || clean;
  const tasks: Array<Promise<VideoItem[]>> = [];
  for (const q of queries) {
    tasks.push(
      searchItunesCatalog(q, 'movie', 50, options.signal, 'BR'),
      searchItunesCatalog(q, 'series', 50, options.signal, 'BR'),
    );
  }
  for (const q of [...new Set([clean, ptQuery, englishQuery])]) {
    tasks.push(
      searchTvMazeCatalog(q, options.signal),
      searchWikidataCatalog(q, options.signal),
    );
  }
  for (const q of [...new Set([clean, ptQuery])]) {
    tasks.push(
      searchWikipediaCatalog(q, 'movie', 'pt', options.signal),
      searchWikipediaCatalog(q, 'series', 'pt', options.signal),
    );
  }
  tasks.push(
    searchWikipediaCatalog(englishQuery, 'movie', 'en', options.signal),
    searchWikipediaCatalog(englishQuery, 'series', 'en', options.signal),
    // Loja americana completa o que a brasileira não tem; AniList cobre
    // anime; cache TMDB local cobre populares atuais sem nova chave.
    searchItunesCatalog(englishQuery, 'movie', 50, options.signal, 'US'),
    searchItunesCatalog(englishQuery, 'series', 50, options.signal, 'US'),
    ...['PT', 'ES', 'MX', 'GB', 'FR', 'DE', 'JP', 'KR', 'IN', 'IT'].flatMap((country) => [
      searchItunesCatalog(englishQuery, 'movie', 50, options.signal, country),
      searchItunesCatalog(englishQuery, 'series', 50, options.signal, country),
    ]),
    ...['es', 'fr', 'de', 'it', 'ja', 'ko'].flatMap((lang) => [
      searchWikipediaCatalog(englishQuery, 'movie', lang, options.signal, 1),
      searchWikipediaCatalog(englishQuery, 'series', lang, options.signal, 1),
    ]),
    searchAniListCatalog(englishQuery, options.signal),
    searchAniListCatalog(clean, options.signal),
    searchTmdbCache([...queries, ...memberPtTerms, ...memberEnTerms]),
  );
  // Franquia inteira: cada sequência é procurada pelo título brasileiro
  // oficial e pelo original, sem depender de compartilhar palavra com
  // a busca. Ex.: Uma Noite de Crime -> 12 Horas para Sobreviver.
  // Wikidata não repete por sequência: a coleção já vem da busca principal.
  for (const term of memberPtTerms) {
    if (queries.some((q) => normalizeTitleKey(q) === normalizeTitleKey(term))) continue;
    tasks.push(
      searchItunesCatalog(term, 'movie', 25, options.signal, 'BR'),
      searchItunesCatalog(term, 'series', 15, options.signal, 'BR'),
      searchWikipediaCatalog(term, 'movie', 'pt', options.signal, 1),
      searchWikipediaCatalog(term, 'series', 'pt', options.signal, 1),
    );
  }
  for (const term of memberEnTerms) {
    if (queries.some((q) => normalizeTitleKey(q) === normalizeTitleKey(term))) continue;
    tasks.push(
      searchItunesCatalog(term, 'movie', 25, options.signal, 'US'),
      searchWikipediaCatalog(term, 'movie', 'en', options.signal, 1),
    );
  }
  // Mundo todo sem derrubar as fontes: lotes em paralelo, resultado
  // progressivo conforme cada lote chega.
  await Promise.all(tasks.map(run));
  const ranked = rankCatalogSearchResults(collected, clean);
  if (!options.signal?.aborted) saveCatalogSearchCache(clean, ranked);
  return ranked;
}

// Fonte padrão de trailer para todo mundo, sem YouTube e sem chave:
// Dailymotion. Só aceita vídeo com trailer/teaser no título, duração de
// trailer e os termos principais da obra; análise, cena e reação ficam
// fora. O resultado fica guardado no aparelho.
interface DailymotionVideo {
  id?: string;
  title?: string;
  duration?: number;
  embed_url?: string;
  language?: string;
  views_total?: number;
  explicit?: boolean;
}

function trailerWords(text: string): string[] {
  return normalizeMediaKey(text, '').split('_').filter((word) => word.length > 1
    && !['de', 'da', 'do', 'das', 'dos', 'e', 'the', 'of', 'a', 'o'].includes(word));
}

async function fetchDefaultTrailer(item: VideoItem): Promise<string | undefined> {
  const kind = item.catalogKind || 'movie';
  const cacheKey = `yucine-trailer-v3:${kind}:${normalizeMediaKey(item.title, item.year || '')}`;
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey) || 'null') as { at?: number; url?: string } | null;
    if (cached?.at && Date.now() - cached.at < (cached.url ? 7 : 1) * 24 * 60 * 60 * 1000) {
      return cached.url || undefined;
    }
  } catch { /* busca de novo */ }

  const terms = [...new Set([item.title, item.rawTitle, item.posterSearchTitle].filter(Boolean) as string[])];
  const queries = terms.flatMap((term) => [`${term} trailer oficial dublado`, `${term} trailer oficial`]).slice(0, 4);
  const lists = await Promise.all(queries.map(async (query) => {
    const params = new URLSearchParams({
      search: query,
      fields: 'id,title,duration,embed_url,language,views_total,explicit',
      limit: '12',
      sort: 'relevance',
    });
    const data = await fetchJson(`https://api.dailymotion.com/videos?${params.toString()}`, 5000) as { list?: DailymotionVideo[] } | null;
    return data?.list || [];
  }));

  const wanted = terms.map(trailerWords).filter((words) => words.length);
  const banned = ['analise', 'review', 'reacao', 'reaction', 'explicado', 'explicacao', 'cena', 'scene', 'entrevista', 'interview', 'making', 'bastidores', 'fan', 'fandub', 'concept', 'style'];

  let best: { url: string; score: number } | null = null;
  for (const video of lists.flat()) {
    if (!video.id || !video.title || video.explicit) continue;
    const duration = video.duration || 0;
    if (duration < 20 || duration > 300) continue;
    const words = trailerWords(video.title);
    const wordSet = new Set(words);
    if (!wordSet.has('trailer') && !wordSet.has('teaser')) continue;
    if (banned.some((word) => wordSet.has(word))) continue;
    const overlap = Math.max(...wanted.map((termWords) => {
      const hits = termWords.filter((word) => wordSet.has(word)).length;
      return termWords.length ? hits / termWords.length : 0;
    }), 0);
    if (overlap < 0.6) continue;
    let score = overlap * 100;
    if (wordSet.has('oficial') || wordSet.has('official')) score += 25;
    if (wordSet.has('dublado')) score += 18;
    if (wordSet.has('legendado') || wordSet.has('subtitulado')) score += 10;
    if (video.language === 'pt') score += 14;
    if (duration >= 45 && duration <= 180) score += 10;
    score += Math.min(12, Math.log10((video.views_total || 0) + 1) * 2);
    const url = video.embed_url || `https://geo.dailymotion.com/player.html?video=${video.id}`;
    if (!best || score > best.score) best = { url, score };
  }
  try { localStorage.setItem(cacheKey, JSON.stringify({ at: Date.now(), url: best?.url || '' })); } catch { /* sem cache */ }
  return best?.url;
}

async function translatePt(text: string): Promise<string> {
  const clean = text.trim().slice(0, 1400);
  if (!clean || looksPortuguese(clean)) return clean;
  const chunks: string[] = [];
  let rest = clean;
  while (rest.length > 450) {
    const cut = Math.max(rest.lastIndexOf('. ', 450), rest.lastIndexOf(' ', 450));
    const at = cut > 180 ? cut + 1 : 450;
    chunks.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) chunks.push(rest);
  const translated = await Promise.all(chunks.map(async (chunk) => {
    const data = await fetchJson(
      `https://api.mymemory.translated.net/get?q=${encodeURIComponent(chunk)}&langpair=en|pt-BR`,
      6000
    ) as { responseData?: { translatedText?: string } } | null;
    const first = data?.responseData?.translatedText || '';
    if (first && looksPortuguese(first)) return first;
    // MyMemory sem cota devolve o texto em ingles: segunda via gratuita.
    const gtx = await fetchJson(
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=pt-BR&dt=t&q=${encodeURIComponent(chunk)}`,
      6000
    ) as unknown[][] | null;
    const parts = Array.isArray(gtx?.[0])
      ? (gtx[0] as unknown[][]).map((part) => String(part?.[0] || '')).join('')
      : '';
    return parts || first || chunk;
  }));
  return translated.join(' ').replace(/\s+/g, ' ').trim();
}

// Trailer e sinopse do item do catálogo: iTunes traz trailer; sem
// sinopse ou capa, a Wikipedia completa. Só entra candidato do mesmo
// título (e ano compatível): capa de outra obra nunca é colada aqui.
// Capa manual nunca e trocada, capa boa já presente também não.
export async function enrichCatalogItem(item: VideoItem): Promise<VideoItem> {
  const usableTrailer = item.trailerUrl && !item.trailerUrl.includes('dailymotion.com') ? item.trailerUrl : undefined;
  const kind = item.catalogKind || 'movie';
  const baseTerms = [item.title, item.rawTitle, item.posterSearchTitle, item.folderName]
    .map((term) => cleanWorkTitle(term || '')).filter(Boolean) as string[];
  const terms = [...new Set(baseTerms.flatMap((term) => titleAliases(term)))];
  const [foundLists, wikiPtLists, wikiEnLists, wikidataLists, defaultTrailer] = await Promise.all([
    Promise.all(terms.map((term) => searchItunesCatalog(term, kind, 25))),
    Promise.all(terms.map((term) => searchWikipediaCatalog(term, kind, 'pt', undefined, 1))),
    Promise.all(terms.map((term) => searchWikipediaCatalog(term, kind, 'en', undefined, 1))),
    Promise.all(terms.slice(0, 3).map((term) => searchWikidataCatalog(term))),
    usableTrailer ? Promise.resolve(undefined) : fetchDefaultTrailer(item),
  ]);
  const found = foundLists.flat();
  const wikiPt = [...wikiPtLists.flat(), ...wikidataLists.flat().filter((candidate) => candidate.titleLanguage === 'pt')];
  const wikiEn = wikiEnLists.flat();
  const strictMatch = (candidate: VideoItem) =>
    candidate.catalogKind === kind
    && terms.some((term) => sameOfficialTitle(term, candidate.title)
      || sameOfficialTitle(term, candidate.rawTitle || candidate.posterSearchTitle || ''))
    && (!item.year || !candidate.year || candidate.year === item.year);
  const match = found.find(strictMatch);
  const wiki = [...wikiPt, ...wikiEn].find(strictMatch);
  const wikiPtMatch = wikiPt.find(strictMatch)
    || wikiPt.find((c) => c.catalogKind === kind && (!item.year || !c.year || Math.abs(Number(c.year) - Number(item.year)) <= 1)
      && terms.some((term) => sameOfficialTitle(term, c.title)));
  // iTunes BR procurado pelo nome original devolve o título brasileiro
  // ("Lucinda in the Eyes of the Father" -> "Lucinda aos olhos do
  // pai"): nome próprio em comum + ano compatível adota só o título PT
  // (capa/trailer continuam exigindo casamento estrito acima).
  const distinctiveWords = (text: string) => new Set(normalizeTitleKey(text).split(' ')
    .filter((word) => word.length >= 4 && !['the', 'and', 'with', 'from', 'filme', 'serie'].includes(word)));
  const termWords = new Set(terms.flatMap((term) => [...distinctiveWords(term)]));
  const itunesPtMatch = !wikiPtMatch && !match ? found.find((candidate) =>
    candidate.catalogKind === kind
    && candidate.titleLanguage === 'pt'
    && looksPortuguese(candidate.title)
    && (!item.year || !candidate.year || Math.abs(Number(candidate.year) - Number(item.year)) <= 1)
    && [...distinctiveWords(candidate.title)].some((word) => termWords.has(word))) : undefined;
  // Título: metadado brasileiro oficial (Wikipedia PT/iTunes BR/mapa
  // conhecido). Nunca tradução literal do nome. Sem metadado PT, o
  // título fica original e marcado como original, sem fingir PT.
  const ptCandidateTitle = wikiPtMatch?.title
    || itunesPtMatch?.title
    || (match?.titleLanguage === 'pt' ? match.title : '');
  const ptTitle = item.titleIsCustom
    ? item.title
    : officialPtTitle(cleanWorkTitle(ptCandidateTitle || item.title) || item.title);
  const hasPtTitle = Boolean(ptCandidateTitle) || ptTitle !== item.title
    || (item.titleLanguage === 'pt' && looksPortuguese(ptTitle));
  const original = item.rawTitle || item.posterSearchTitle || originalTitleForPt(ptTitle) || item.title;
  const overviewCandidates = [wikiPtMatch?.overview, match?.overview, item.overview, wiki?.overview]
    .filter(Boolean) as string[];
  const ptOverviewRaw = overviewCandidates.find((text) => looksPortuguese(text) && text.length > 40)
    || await translatePt([...overviewCandidates].sort((a, b) => b.length - a.length)[0] || '');
  return localizeCatalogItem({
    ...item,
    title: ptTitle,
    titleLanguage: item.titleIsCustom ? item.titleLanguage : hasPtTitle ? 'pt' : 'original',
    rawTitle: original,
    posterSearchTitle: original,
    trailerUrl: usableTrailer || match?.trailerUrl || defaultTrailer,
    overview: cleanPtOverview(ptOverviewRaw, ptTitle, original) || undefined,
    genre: item.genre || match?.genre,
    duration: item.duration || match?.duration || 0,
    year: item.year || match?.year || wiki?.year || '',
    // Capa oficial do catálogo vence miniatura do Drive/Telegram;
    // capa manual continua mandando.
    posterUrl: item.posterIsCustom ? item.posterUrl
      : match?.posterUrl || wiki?.posterUrl
      || (item.posterUrl && !item.posterUrl.startsWith('/api/') ? item.posterUrl : '')
      || item.posterUrl || '',
  });
}

// Temporadas e episódio por episódio da série (TVmaze), igual Stremio:
// cada episódio separado, com nome, data e capa do episódio.
export async function fetchCatalogEpisodes(item: VideoItem): Promise<CatalogEpisode[]> {
  let showId: number | null = null;
  const fromKey = (item.videoKey || '').match(/catalog_series_tvmaze_(\d+)/);
  if (fromKey) showId = Number(fromKey[1]);
  if (!showId) {
    for (const term of [item.posterSearchTitle, item.rawTitle, item.title]) {
      if (!term) continue;
      const data = await fetchJson(
        `https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(term)}`
      ) as TvMazeShow | null;
      if (data?.id) { showId = data.id; break; }
    }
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
      name: ep.name?.trim() || `Episódio ${ep.number}`,
      airdate: ep.airdate,
      runtime: ep.runtime || undefined,
      // Sem capa propria por episodio: a tela usa a capa da serie.
      image: undefined,
      summary: stripHtml(ep.summary).slice(0, 400),
    }))
    .sort((a, b) => a.season - b.season || a.episode - b.episode);
}
