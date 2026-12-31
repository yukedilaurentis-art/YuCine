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

export interface CatalogEpisode {
  season: number;
  episode: number;
  name: string;
  airdate?: string;
  runtime?: number;
  image?: string;
  summary?: string;
}

const HOME_CACHE_KEY = 'yucine-catalogo-home-v7';
const OLD_HOME_CACHE_KEY = 'yucine-catalogo-home-v6';
const HOME_CACHE_MS = 60 * 60 * 1000;

async function fetchJson(url: string, timeoutMs = 6000, outerSignal?: AbortSignal): Promise<unknown> {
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
    .map((r, index) => catalogItem({
      popularity: Math.max(35, 110 - index * 2),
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
  const page = Math.floor(Math.random() * 12);
  const data = await fetchJson(`https://api.tvmaze.com/shows?page=${page}`) as TvMazeShow[] | null;
  if (!Array.isArray(data)) return [];
  return data
    .filter((show) => (show.rating?.average || 0) >= 7)
    .map(tvMazeItem)
    .filter((item): item is VideoItem => Boolean(item))
    .slice(0, 40);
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

function dedupeCatalog(items: VideoItem[]): VideoItem[] {
  const seen = new Set<string>();
  const seenTitleKind = new Set<string>();
  const out: VideoItem[] = [];
  // Com ano e capa primeiro: a copia sem ano do mesmo titulo nao entra.
  const ordered = [...items].sort((a, b) =>
    Number(Boolean(b.year)) - Number(Boolean(a.year))
    || Number(Boolean(b.posterUrl)) - Number(Boolean(a.posterUrl)));
  for (const item of ordered) {
    const titleKind = `${item.catalogKind}:${normalizeMediaKey(item.title, '')}`;
    const key = `${item.catalogKind}:${normalizeMediaKey(item.title, item.year)}`;
    if (seen.has(item.videoKey) || seen.has(key)) continue;
    if (!item.year && seenTitleKind.has(titleKind)) continue;
    seen.add(item.videoKey);
    seen.add(key);
    seenTitleKind.add(titleKind);
    out.push(item);
  }
  // Volta para a ordem em que vieram (relevancia de quem chamou).
  const rank = new Map(items.map((item, index) => [item.videoKey, index]));
  return out.sort((a, b) => (rank.get(a.videoKey) || 0) - (rank.get(b.videoKey) || 0));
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
    SELECT DISTINCT ?item ?itemLabel ?kind ?date ?image ?sitelinks WHERE {
      VALUES (?type ?kind) { (wd:Q11424 "movie") (wd:Q5398426 "series") (wd:Q202866 "movie") (wd:Q21191270 "series") }
      ?item wdt:P31 ?type ;
            wdt:P577 ?date ;
            wdt:P18 ?image ;
            wikibase:sitelinks ?sitelinks .
      FILTER(?date >= "${from}T00:00:00Z"^^xsd:dateTime && ?date <= "${to}T00:00:00Z"^^xsd:dateTime)
      FILTER(?sitelinks >= 15)
      ?article schema:about ?item ;
               schema:isPartOf <https://pt.wikipedia.org/> .
      SERVICE wikibase:label { bd:serviceParam wikibase:language "pt,en". }
    }
    ORDER BY DESC(?date)
    LIMIT 160`;
  const data = await fetchJson(
    `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`,
    15000
  ) as { results?: { bindings?: Array<Record<string, { value?: string }>> } } | null;
  const out: WikidataRelease[] = [];
  for (const row of data?.results?.bindings || []) {
    const title = row.itemLabel?.value || '';
    const qid = (row.item?.value || '').match(/(Q\d+)$/)?.[1];
    const dateText = row.date?.value || '';
    const kind: MediaKind = row.kind?.value === 'series' ? 'series' : 'movie';
    if (!title || !qid || /^Q\d+$/.test(title)) continue;
    out.push({
      sitelinks: Number(row.sitelinks?.value || 0),
      item: catalogItem({
        videoKey: `catalog_${kind}_wikidata_${qid}`,
        title,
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
  return out.filter((entry) => entry.sitelinks >= (entry.item.catalogKind === 'series' ? 15 : 18));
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
      SELECT DISTINCT ?item ?itemLabel ?rowId ?kind ?date ?image ?sitelinks WHERE {
        VALUES (?genre ?rowId) { ${values} }
        VALUES (?type ?kind) { (wd:Q11424 "movie") (wd:Q5398426 "series") (wd:Q202866 "movie") (wd:Q21191270 "series") }
        ?item wdt:P31 ?type ;
              wdt:P136/wdt:P279* ?genre ;
              wdt:P577 ?date ;
              wdt:P18 ?image ;
              wikibase:sitelinks ?sitelinks .
        FILTER(?sitelinks >= 10)
        ?article schema:about ?item ;
                 schema:isPartOf <https://pt.wikipedia.org/> .
        SERVICE wikibase:label { bd:serviceParam wikibase:language "pt,en". }
      }
      ORDER BY DESC(?sitelinks)
      LIMIT 900`;
    const data = await fetchJson(
      `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`,
      25000
    ) as { results?: { bindings?: Array<Record<string, { value?: string }>> } } | null;
    for (const row of data?.results?.bindings || []) {
      const title = row.itemLabel?.value || '';
      const qid = (row.item?.value || '').match(/(Q\d+)$/)?.[1];
      const rowId = row.rowId?.value || '';
      const def = CATALOG_GENRE_DEFS.find((g) => g.id === rowId);
      const dateText = row.date?.value || '';
      const kind: MediaKind = row.kind?.value === 'series' ? 'series' : 'movie';
      if (!title || !qid || !def || /^Q\d+$/.test(title)) continue;
      const list = byGenre.get(rowId) || [];
      if (list.length >= 40) continue;
      list.push(catalogItem({
        videoKey: `catalog_${kind}_wikidata_${qid}`,
        title,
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
  const pages = [0, 3, 8, 15, 24];
  const settled = await Promise.all(pages.map((page) =>
    fetchJson(`https://api.tvmaze.com/shows?page=${page}`, 8000)));
  const shows: TvMazeShow[] = [];
  for (const data of settled) {
    if (Array.isArray(data)) shows.push(...(data as TvMazeShow[]));
  }
  return dedupeCatalog(shows
    .filter((show) => (show.rating?.average || 0) >= 7.2 && (show.genres || []).length > 0)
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

const TITLE_PT: Array<[RegExp, string]> = [
  [/^Avengers:\s*/i, 'Vingadores: '],
  [/^Dune:\s*Part Three$/i, 'Duna: Parte Três'],
  [/^Dune:\s*Part Two$/i, 'Duna: Parte Dois'],
  [/^Spider-Man:\s*/i, 'Homem-Aranha: '],
  [/^The Hunger Games:\s*/i, 'Jogos Vorazes: '],
  [/^Inside Out\s*/i, 'Divertida Mente '],
  [/^Deadpool & Wolverine$/i, 'Deadpool & Wolverine'],
  [/^The Batman$/i, 'The Batman'],
  [/^Wednesday$/i, 'Wandinha'],
  [/^Stranger Things$/i, 'Stranger Things'],
  [/^The Last of Us$/i, 'The Last of Us'],
  [/^House of the Dragon$/i, 'A Casa do Dragão'],
  [/^The Lord of the Rings:\s*/i, 'O Senhor dos Anéis: '],
  [/^The Hobbit:\s*/i, 'O Hobbit: '],
  [/^Harry Potter and the /i, 'Harry Potter e '],
  [/^Fantastic Beasts:\s*/i, 'Animais Fantásticos: '],
  [/^Guardians of the Galaxy/i, 'Guardiões da Galáxia'],
  [/^Black Panther:\s*/i, 'Pantera Negra: '],
  [/^Doctor Strange/i, 'Doutor Estranho'],
  [/^Captain America:\s*/i, 'Capitão América: '],
  [/^Iron Man/i, 'Homem de Ferro'],
  [/^Thor:\s*/i, 'Thor: '],
  [/^The Flash$/i, 'The Flash'],
  [/^Aquaman/i, 'Aquaman'],
  [/^Wonder Woman/i, 'Mulher-Maravilha'],
  [/^Justice League/i, 'Liga da Justiça'],
  [/^The Super Mario Bros\. Movie$/i, 'Super Mario Bros. O Filme'],
  [/^The Wild Robot$/i, 'Robô Selvagem'],
  [/^How to Train Your Dragon/i, 'Como Treinar o Seu Dragão'],
  [/^Kung Fu Panda/i, 'Kung Fu Panda'],
  [/^Despicable Me/i, 'Meu Malvado Favorito'],
  [/^Minions/i, 'Minions'],
  [/^Sonic the Hedgehog/i, 'Sonic'],
  [/^Transformers:\s*/i, 'Transformers: '],
  [/^Fast & Furious/i, 'Velozes e Furiosos'],
  [/^Mission: Impossible/i, 'Missão: Impossível'],
  [/^John Wick/i, 'John Wick'],
  [/^The Conjuring/i, 'Invocação do Mal'],
  [/^A Quiet Place/i, 'Um Lugar Silencioso'],
  [/^It$/i, 'It: A Coisa'],
  [/^The Nun/i, 'A Freira'],
  [/^Annabelle/i, 'Annabelle'],
  [/^Five Nights at Freddy's/i, "Five Nights at Freddy's"],
  [/^Wonka$/i, 'Wonka'],
  [/^Barbie$/i, 'Barbie'],
  [/^Oppenheimer$/i, 'Oppenheimer'],
  [/^Avatar:\s*/i, 'Avatar: '],
  [/^The Way of Water$/i, 'O Caminho da Água'],
  [/^Fire and Ash$/i, 'Fogo e Cinzas'],
  [/^Gladiator II$/i, 'Gladiador II'],
  [/^Kingdom of the Planet of the Apes$/i, 'Planeta dos Macacos: O Reinado'],
  [/^Godzilla x Kong:\s*/i, 'Godzilla e Kong: '],
  [/^Civil War$/i, 'Guerra Civil'],
  [/^Furiosa:\s*A Mad Max Saga$/i, 'Furiosa: Uma Saga Mad Max'],
  [/^Alien:\s*Romulus$/i, 'Alien: Romulus'],
  [/^Beetlejuice Beetlejuice$/i, 'Os Fantasmas Ainda se Divertem'],
  [/^Joker:\s*/i, 'Coringa: '],
  [/^Venom:\s*/i, 'Venom: '],
  [/^Moana 2$/i, 'Moana 2'],
  [/^Mufasa:\s*The Lion King$/i, 'Mufasa: O Rei Leão'],
  [/^Wicked$/i, 'Wicked'],
  [/^Squid Game$/i, 'Round 6'],
  [/^Money Heist$/i, 'La Casa de Papel'],
  [/^The Witcher$/i, 'The Witcher'],
  [/^Lupin$/i, 'Lupin'],
  [/^Dark$/i, 'Dark'],
  [/^All of Us Are Dead$/i, 'All of Us Are Dead'],
];

function titlePt(title: string): string {
  let out = title.trim();
  for (const [pattern, replacement] of TITLE_PT) {
    if (pattern.test(out)) { out = out.replace(pattern, replacement); break; }
  }
  return out.replace(/\s+/g, ' ').trim();
}

function tmdbItem(entry: TmdbEntry, kind: MediaKind, listBonus = 0): VideoItem | null {
  const rawTitle = entry.title || entry.name || '';
  if (!rawTitle || !entry.poster_path) return null;
  const dateText = entry.release_date || entry.first_air_date || '';
  const popularity = Math.round(Math.log10(1 + (entry.popularity || 0)) * 55 + Math.min(45, (entry.vote_count || 0) / 250) + listBonus);
  return catalogItem({
    videoKey: `catalog_${kind}_tmdb_${entry.id || normalizeMediaKey(rawTitle, yearOf(dateText))}`,
    title: titlePt(rawTitle),
    rawTitle,
    posterSearchTitle: rawTitle,
    catalogKind: kind,
    posterUrl: `https://image.tmdb.org/t/p/w342${entry.poster_path}`,
    backdropUrl: entry.backdrop_path ? `https://image.tmdb.org/t/p/w780${entry.backdrop_path}` : undefined,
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
      if (kind === 'series' && !['en', 'pt', 'es', 'ko', 'ja'].includes(lang) && pop < 180) return false;
      return pop >= 18 || votes >= 120;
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
async function fetchTmdbLists(): Promise<TmdbLists | null> {
  const data = await fetchJson(
    'https://raw.githubusercontent.com/thesubtleties/sbtlTV-tmdb-cache/main/data/tmdb-cache.json',
    12000
  ) as { movies?: Record<string, TmdbEntry[]>; tv?: Record<string, TmdbEntry[]> } | null;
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
      const list = (data[pool] || []).slice(0, pool === 'movies' || pool === 'series' ? 90 : 60);
      pools[pool] = list.map((item) => {
        if (!items[item.videoKey]) items[item.videoKey] = compactCatalogItem(item);
        return item.videoKey;
      });
    }
    const genres = data.genres.map((row) => ({
      id: row.id,
      title: row.title,
      keys: row.items.slice(0, 24).map((item) => {
        if (!items[item.videoKey]) items[item.videoKey] = compactCatalogItem(item);
        return item.videoKey;
      }),
    }));
    localStorage.setItem(HOME_CACHE_KEY, JSON.stringify({ at: Date.now(), items, pools, genres }));
    localStorage.removeItem(OLD_HOME_CACHE_KEY);
  } catch { /* quota: tenta de novo na próxima atualização */ }
}

function readCatalogHomeCache(): { at: number; data: CatalogHome } | null {
  try {
    const raw = JSON.parse(localStorage.getItem(HOME_CACHE_KEY) || 'null') as {
      at?: number;
      items?: Record<string, VideoItem>;
      pools?: Record<string, string[]>;
      genres?: Array<{ id: string; title: string; keys: string[] }>;
    } | null;
    if (raw?.at && raw.items && raw.pools) {
      const pool = (name: CatalogPoolName) => (raw.pools?.[name] || [])
        .map((key) => raw.items?.[key])
        .filter((item): item is VideoItem => Boolean(item))
        .map(applyCatalogOverride);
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
            items: row.keys.map((key) => raw.items?.[key]).filter((item): item is VideoItem => Boolean(item)).map(applyCatalogOverride),
          })),
        },
      };
    }
    const old = JSON.parse(localStorage.getItem(OLD_HOME_CACHE_KEY) || 'null') as { at?: number; data?: CatalogHome } | null;
    if (old?.at && old.data) return { at: old.at, data: old.data };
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
      items: dedupeCatalog([...popular, ...mixed]).slice(0, 36),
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
    const [wikidata, appleMovies, appleSeries, tvMazeSeries, onAir, wikidataGenres, tvMazeGenreSeries] = await Promise.all([
      fetchWikidataReleases(),
      fetchAppleChart('movie'),
      fetchAppleChart('series'),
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

function itunesItem(result: ItunesResult, kind: MediaKind, popularity = 0): VideoItem | null {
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
    genre: (result.genres || []).join(' · ') || result.primaryGenreName,
    overview: (result.longDescription || result.shortDescription || result.description || '').slice(0, 600),
    trailerUrl: result.previewUrl || undefined,
    duration: result.trackTimeMillis ? Math.round(result.trackTimeMillis / 1000) : 0,
    popularity,
  });
}

async function searchItunesCatalog(query: string, kind: MediaKind, limit = 12, signal?: AbortSignal): Promise<VideoItem[]> {
  const entity = kind === 'series' ? 'tvSeason' : 'movie';
  const media = kind === 'series' ? 'tvShow' : 'movie';
  // Termo limpo, sem palavra a mais grudada: quem separa filme de serie
  // e a entidade da pesquisa, nao o texto digitado.
  const data = await fetchJson(
    `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=${media}&entity=${entity}&limit=${limit}&country=BR`,
    3500, signal
  ) as { results?: ItunesResult[] } | null;
  return (data?.results || [])
    .map((result, index) => itunesItem(result, kind, Math.max(20, 95 - index * 4)))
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

// Qualquer filme ou serie do mundo pelo Wikidata: nome em portugues,
// capa, ano e sinopse curta, mesmo o que ainda nao chegou em loja.
async function searchWikidataCatalog(query: string, signal?: AbortSignal): Promise<VideoItem[]> {
  const searchParams = new URLSearchParams({
    action: 'wbsearchentities', search: query, language: 'pt', uselang: 'pt',
    type: 'item', limit: '14', format: 'json', origin: '*',
  });
  const found = await fetchJson(`https://www.wikidata.org/w/api.php?${searchParams.toString()}`, 3500, signal) as
    { search?: Array<{ id?: string }> } | null;
  const ids = (found?.search || []).map((entry) => entry.id || '').filter(Boolean);
  if (!ids.length) return [];
  const entityParams = new URLSearchParams({
    action: 'wbgetentities', ids: ids.join('|'),
    props: 'labels|descriptions|claims|sitelinks', languages: 'pt|en',
    format: 'json', origin: '*',
  });
  const data = await fetchJson(`https://www.wikidata.org/w/api.php?${entityParams.toString()}`, 4500, signal) as
    { entities?: Record<string, WikidataEntity> } | null;
  const out: VideoItem[] = [];
  for (const id of ids) {
    const entity = data?.entities?.[id];
    if (!entity) continue;
    const title = entity.labels?.pt?.value || entity.labels?.en?.value || '';
    const description = entity.descriptions?.pt?.value || entity.descriptions?.en?.value || '';
    const instances = claimEntityIds(entity, 'P31');
    const kind: MediaKind | null = instances.some((instance) => SERIES_INSTANCE_IDS.has(instance))
      ? 'series'
      : instances.some((instance) => MOVIE_INSTANCE_IDS.has(instance))
        ? 'movie'
        : /s[ée]rie|telenovela|television|tv series/i.test(description)
          ? 'series'
          : /filme|film|movie|anime/i.test(description)
            ? 'movie'
            : null;
    if (!title || !kind) continue;
    const dateValue = claimValues(entity, 'P577')
      .map((value) => (value as { time?: string })?.time || '')
      .filter(Boolean)
      .sort()[0] || '';
    const imageName = claimValues(entity, 'P18')
      .map((value) => String(value || ''))
      .find(Boolean) || '';
    const durationMin = Number((claimValues(entity, 'P2047')[0] as { amount?: string } | undefined)?.amount || 0);
    out.push(catalogItem({
      videoKey: `catalog_${kind}_wikidata_${id}`,
      title,
      catalogKind: kind,
      posterUrl: imageName
        ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(imageName)}?width=400`
        : '',
      year: yearOf(dateValue),
      date: dateValue ? Math.floor(Date.parse(dateValue.replace(/^\+/, '')) / 1000) : undefined,
      overview: description ? description.charAt(0).toUpperCase() + description.slice(1) : undefined,
      duration: durationMin > 0 ? Math.round(durationMin * 60) : 0,
      popularity: Object.keys(entity.sitelinks || {}).length,
    }));
  }
  return out;
}

// Wikipedia pt/en com a palavra do tipo na busca: acha o titulo pelo nome
// em portugues e ja traz capa e sinopse da pagina.
async function searchWikipediaCatalog(query: string, kind: MediaKind, lang: 'pt' | 'en', signal?: AbortSignal): Promise<VideoItem[]> {
  const keyword = lang === 'pt'
    ? (kind === 'series' ? 'série de televisão' : 'filme')
    : (kind === 'series' ? 'television series' : 'film');
  const params = new URLSearchParams({
    action: 'query', generator: 'search',
    gsrsearch: `${query} ${keyword}`, gsrlimit: '12',
    prop: 'pageimages|extracts|pageprops',
    piprop: 'thumbnail', pithumbsize: '400',
    exintro: '1', explaintext: '1', exchars: '600', exlimit: 'max',
    format: 'json', origin: '*',
  });
  const data = await fetchJson(`https://${lang}.wikipedia.org/w/api.php?${params.toString()}`, 4000, signal) as
    { query?: { pages?: Record<string, {
      index?: number; title?: string; extract?: string;
      thumbnail?: { source?: string };
      pageprops?: { wikibase_item?: string };
    }> } } | null;
  const queryKey = normalizeMediaKey(query, '');
  return Object.values(data?.query?.pages || {})
    .sort((a, b) => (a.index || 99) - (b.index || 99))
    .filter((page) => {
      if (!page.title) return false;
      const titleKey = normalizeMediaKey((page.title || '').replace(/\s*\([^)]*\)\s*$/, ''), '');
      const qWords = queryKey.split('_').filter((w) => w.length >= 2);
      const tWords = new Set(titleKey.split('_'));
      const common = qWords.filter((w) => tWords.has(w)).length;
      return titleKey.includes(queryKey) || common >= Math.max(1, Math.ceil(qWords.length / 2));
    })
    .map((page, index) => {
      const rawTitle = (page.title || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
      const year = yearOf(page.title) || yearOf((page.extract || '').slice(0, 240));
      const qid = page.pageprops?.wikibase_item;
      return catalogItem({
        videoKey: qid
          ? `catalog_${kind}_wikidata_${qid}`
          : `catalog_${kind}_wikipedia_${lang}_${normalizeMediaKey(rawTitle, year)}`,
        title: rawTitle,
        catalogKind: kind,
        posterUrl: page.thumbnail?.source || '',
        year,
        overview: (page.extract || '').slice(0, 600) || undefined,
        popularity: Math.max(25, 80 - index * 6),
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
const SEARCH_CACHE_KEY = 'yucine-catalogo-busca-v4';
const SEARCH_CACHE_MS = 6 * 60 * 60 * 1000;
const searchMemoryCache = new Map<string, { at: number; items: VideoItem[] }>();

function searchCacheKey(query: string): string {
  return normalizeMediaKey(query.trim(), '');
}

export function getCachedCatalogSearch(query: string): VideoItem[] {
  const key = searchCacheKey(query);
  if (key.length < 2) return [];
  const memory = searchMemoryCache.get(key);
  if (memory && Date.now() - memory.at < SEARCH_CACHE_MS) return memory.items;
  try {
    const raw = JSON.parse(localStorage.getItem(SEARCH_CACHE_KEY) || '{}') as
      Record<string, { at?: number; items?: VideoItem[] }>;
    const entry = raw[key];
    if (entry?.at && Array.isArray(entry.items) && Date.now() - entry.at < SEARCH_CACHE_MS) {
      const items = entry.items.map(applyCatalogOverride);
      searchMemoryCache.set(key, { at: entry.at, items });
      return items;
    }
  } catch { /* sem cache */ }
  return [];
}

function saveCatalogSearchCache(query: string, items: VideoItem[]): void {
  if (!items.length) return;
  const key = searchCacheKey(query);
  searchMemoryCache.set(key, { at: Date.now(), items });
  try {
    const raw = JSON.parse(localStorage.getItem(SEARCH_CACHE_KEY) || '{}') as
      Record<string, { at?: number; items?: VideoItem[] }>;
    raw[key] = { at: Date.now(), items: items.slice(0, 40) };
    const entries = Object.entries(raw)
      .filter(([, entry]) => entry?.at && Date.now() - entry.at < SEARCH_CACHE_MS)
      .sort((a, b) => (b[1].at || 0) - (a[1].at || 0))
      .slice(0, 30);
    localStorage.setItem(SEARCH_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* quota: fica só na memória */ }
}

// Mesma obra vinda de vários lugares vira um resultado só, ficando com a
// melhor capa/trailer/sinopse e a maior popularidade conhecida.
export function mergeCatalogSearchResults(items: VideoItem[]): VideoItem[] {
  const groups = new Map<string, VideoItem[]>();
  for (const item of items) {
    if (!item.title) continue;
    const base = `${item.catalogKind || 'movie'}:${normalizeMediaKey(item.title, '')}`;
    const key = item.year ? `${base}:${item.year}` : base;
    const existingKey = [...groups.keys()].find((candidate) =>
      candidate === key || candidate === base || key === base && candidate.startsWith(`${base}:`));
    const groupKey = existingKey || key;
    const list = groups.get(groupKey) || [];
    list.push(item);
    groups.set(groupKey, list);
  }
  return [...groups.values()].map((list) => {
    const sorted = [...list].sort((a, b) =>
      (b.popularity || 0) - (a.popularity || 0)
      || Number(Boolean(b.posterUrl)) - Number(Boolean(a.posterUrl))
      || Number(Boolean(b.trailerUrl)) - Number(Boolean(a.trailerUrl)));
    const primary = sorted[0];
    return {
      ...primary,
      posterUrl: primary.posterIsCustom
        ? primary.posterUrl
        : sorted.find((item) => item.posterUrl)?.posterUrl || '',
      trailerUrl: sorted.find((item) => item.trailerUrl)?.trailerUrl,
      overview: sorted.find((item) => (item.overview || '').length > 80)?.overview
        || sorted.find((item) => item.overview)?.overview,
      genre: sorted.find((item) => item.genre)?.genre,
      year: primary.year || sorted.find((item) => item.year)?.year || '',
      date: primary.date || sorted.find((item) => item.date)?.date,
      duration: primary.duration || sorted.find((item) => item.duration)?.duration || 0,
      popularity: Math.max(...list.map((item) => item.popularity || 0)),
    };
  });
}

export function rankCatalogSearchResults(items: VideoItem[], query: string): VideoItem[] {
  const queryKey = normalizeMediaKey(query.trim(), '');
  const queryWords = new Set(queryKey.split('_').filter((word) => word.length >= 2));
  const score = (item: VideoItem): number => {
    const titleKey = normalizeMediaKey(item.title, '');
    const rawKey = normalizeMediaKey(item.rawTitle || '', '');
    let value = (item.popularity || 0) * 14;
    if (titleKey === queryKey || rawKey === queryKey) value += 10000;
    else if (titleKey.startsWith(`${queryKey}_`) || queryKey.startsWith(`${titleKey}_`)) value += 6000;
    else if (titleKey.includes(queryKey) || rawKey.includes(queryKey)) value += 3500;
    else {
      const words = titleKey.split('_').filter((word) => word.length >= 2);
      const common = words.filter((word) => queryWords.has(word)).length;
      value += common * 700;
      if (!common) value -= 2500;
    }
    if (item.posterUrl) value += 180;
    if (item.trailerUrl) value += 40;
    if (item.year) value += Math.min(120, Math.max(0, Number(item.year) - 1970));
    return value;
  };
  return mergeCatalogSearchResults(items)
    .sort((a, b) => score(b) - score(a))
    .slice(0, 40);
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
  const translated = await Promise.all([
    fetchJson(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean)}&langpair=pt-BR|en`, 2500, options.signal),
    fetchJson(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean)}&langpair=en|pt-BR`, 2500, options.signal),
  ]).then((list) => [...new Set(list.map((d) => (d as { responseData?: { translatedText?: string } } | null)?.responseData?.translatedText?.trim() || '').filter((t) => t && t.toLowerCase() !== clean.toLowerCase()))]).catch(() => [] as string[]);
  const queries = [clean, ...translated].slice(0, 3);
  await Promise.all(queries.flatMap((q) => [
    run(searchItunesCatalog(q, 'movie', 20, options.signal)),
    run(searchItunesCatalog(q, 'series', 20, options.signal)),
    run(searchTvMazeCatalog(q, options.signal)),
    run(searchWikidataCatalog(q, options.signal)),
    run(searchWikipediaCatalog(q, 'movie', 'pt', options.signal)),
    run(searchWikipediaCatalog(q, 'series', 'pt', options.signal)),
    run(searchWikipediaCatalog(q, 'movie', 'en', options.signal)),
    run(searchWikipediaCatalog(q, 'series', 'en', options.signal)),
  ]));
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
  const cacheKey = `yucine-trailer-v2:${kind}:${normalizeMediaKey(item.title, item.year || '')}`;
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

  // Fonte padrao de trailer sem YouTube e sem iframe: arquivo de video
  // direto, tocando no player do topo com os controles do YuCine.
  const archiveLists = await Promise.all(terms.slice(0, 3).map(async (term) => {
    const params = new URLSearchParams({
      q: `title:("${term}" trailer) AND mediatype:movies`,
      rows: '10',
      output: 'json',
    });
    params.append('fl[]', 'identifier');
    params.append('fl[]', 'title');
    params.append('fl[]', 'downloads');
    const data = await fetchJson(`https://archive.org/advancedsearch.php?${params.toString()}`, 6000) as {
      response?: { docs?: Array<{ identifier?: string; title?: string; downloads?: number }> };
    } | null;
    return data?.response?.docs || [];
  }));
  const archiveCandidates = archiveLists.flat()
    .filter((doc) => doc.identifier && doc.title)
    .map((doc) => {
      const words = trailerWords(doc.title || '');
      const wordSet = new Set(words);
      const overlap = Math.max(...wanted.map((termWords) => {
        const hits = termWords.filter((word) => wordSet.has(word)).length;
        return termWords.length ? hits / termWords.length : 0;
      }), 0);
      let score = overlap * 100 + Math.min(15, Math.log10((doc.downloads || 0) + 1) * 4);
      if (wordSet.has('oficial') || wordSet.has('official')) score += 25;
      if (wordSet.has('dublado')) score += 18;
      if (wordSet.has('legendado')) score += 10;
      return { ...doc, score, overlap, wordSet };
    })
    .filter((doc) => doc.overlap >= 0.6
      && (doc.wordSet.has('trailer') || doc.wordSet.has('teaser'))
      && !banned.some((word) => doc.wordSet.has(word)))
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
  for (const candidate of archiveCandidates) {
    const metadata = await fetchJson(
      `https://archive.org/metadata/${encodeURIComponent(candidate.identifier || '')}`,
      6000
    ) as { files?: Array<{ name?: string; format?: string; size?: string; length?: string }> } | null;
    const file = (metadata?.files || [])
      .filter((entry) => entry.name && /\.(mp4|m4v|webm)$/i.test(entry.name))
      .map((entry) => ({ ...entry, bytes: Number(entry.size || 0), seconds: Number(entry.length || 0) }))
      .filter((entry) => entry.bytes > 500_000 && entry.bytes < 120_000_000
        && (!entry.seconds || (entry.seconds >= 20 && entry.seconds <= 300)))
      .sort((a, b) => Math.abs(a.bytes - 18_000_000) - Math.abs(b.bytes - 18_000_000))[0];
    if (file?.name) {
      const url = `https://archive.org/download/${encodeURIComponent(candidate.identifier || '')}/${file.name.split('/').map(encodeURIComponent).join('/')}`;
      try { localStorage.setItem(cacheKey, JSON.stringify({ at: Date.now(), url })); } catch { /* sem cache */ }
      return url;
    }
  }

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
  const clean = text.trim();
  if (!clean || /[ãõçáéíóúâêô]/i.test(clean)) return clean;
  try {
    const data = await fetchJson(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean.slice(0, 450))}&langpair=en|pt-BR`, 6000) as { responseData?: { translatedText?: string } } | null;
    return data?.responseData?.translatedText || clean;
  } catch { return clean; }
}

// Trailer e sinopse do item do catálogo: iTunes traz trailer; sem
// sinopse ou capa, a Wikipedia completa. Só entra candidato do mesmo
// título (e ano compatível): capa de outra obra nunca é colada aqui.
// Capa manual nunca e trocada, capa boa já presente também não.
export async function enrichCatalogItem(item: VideoItem): Promise<VideoItem> {
  const usableTrailer = item.trailerUrl && !item.trailerUrl.includes('dailymotion.com') ? item.trailerUrl : undefined;
  
  const kind = item.catalogKind || 'movie';
  const terms = [...new Set([item.title, item.rawTitle, item.posterSearchTitle].filter(Boolean) as string[])];
  const [foundLists, wikiPt, wikiEn, defaultTrailer] = await Promise.all([
    Promise.all(terms.map((term) => searchItunesCatalog(term, kind, 8))),
    searchWikipediaCatalog(item.rawTitle || item.title, kind, 'pt'),
    searchWikipediaCatalog(item.title, kind, 'en'),
    usableTrailer ? Promise.resolve(undefined) : fetchDefaultTrailer(item),
  ]);
  const found = foundLists.flat();
  const termKeys = new Set(terms.map((term) => normalizeMediaKey(term, '')));
  const strictMatch = (candidate: VideoItem) =>
    candidate.catalogKind === kind
    && termKeys.has(normalizeMediaKey(candidate.title, ''))
    && (!item.year || !candidate.year || candidate.year === item.year);
  const match = found.find(strictMatch);
  const wiki = [...wikiPt, ...wikiEn].find(strictMatch);
  const wikiPtMatch = wikiPt.find(strictMatch) || wikiPt.find((c) => c.catalogKind === kind && (!item.year || !c.year || Math.abs(Number(c.year)-Number(item.year)) <= 1));
  const ptTitle = wikiPtMatch?.title || match?.title || await translatePt(item.title);
  const ptOverview = wikiPtMatch?.overview || match?.overview || await translatePt(wiki?.overview || item.overview || '');
  return {
    ...item,
    title: ptTitle,
    trailerUrl: usableTrailer || match?.trailerUrl || defaultTrailer,
    overview: ptOverview,
    genre: item.genre || match?.genre,
    duration: item.duration || match?.duration || 0,
    year: item.year || match?.year || wiki?.year || '',
    posterUrl: item.posterIsCustom ? item.posterUrl : item.posterUrl || match?.posterUrl || wiki?.posterUrl || '',
  };
}

// Temporadas e episódio por episódio da série (TVmaze), igual Stremio:
// cada episódio separado, com nome, data e capa do episódio.
export async function fetchCatalogEpisodes(item: VideoItem): Promise<CatalogEpisode[]> {
  let showId: number | null = null;
  const fromKey = item.videoKey.match(/catalog_series_tvmaze_(\d+)/);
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
