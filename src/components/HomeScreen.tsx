import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Info, Plus, Search } from 'lucide-react';
import type { ChannelItem, UserRatingRecord, VideoItem, WatchProgress } from '../../shared/types';
import {
  canonicalSeriesKey,
  dedupeByYouTubeVideoId,
  isYouTubeSourceItem,
  normalizeMediaKey,
  withoutYouTubeSourceItems,
  youtubeVideoIdsOf,
} from '../lib/dedupe';
import { YuCineLogo } from './YuCineLogo';
import { formatDuration, formatRemaining } from '../lib/format';
import { VideoPoster } from './VideoPoster';
import { genreMatches, type CatalogGenreRow } from '../lib/catalog';
import { sameWork } from '../lib/catalogLink';
import { progressDisplayTitle, workDisplayTitle } from '../../shared/displayTitle';
import { EpisodeEditButton } from './EpisodeEdit';

export interface NovelinhaGroup {
  seriesKey: string;
  title: string;
  posterUrl: string;
  posterIsCustom?: boolean;
  posterSearchTitle?: string;
  audioType?: VideoItem['audioType'];
  episodes: VideoItem[];
}

interface HomeScreenProps {
  userName: string;
  userPhoto?: string;
  continueItems: Array<WatchProgress & { video: VideoItem }>;
  favorites: VideoItem[];
  ratings: Record<string, UserRatingRecord>;
  channels: ChannelItem[];
  sourceItems?: VideoItem[];
  sourcesRefreshing?: boolean;
  sourcesUpdatedAt?: number;
  sourcesRefreshError?: boolean;
  // Catálogo público: lançamentos, novidades, filmes e séries do mundo.
  // Home não foca em item bruto da fonte; fonte só libera Assistir.
  catalogReleases?: VideoItem[];
  catalogHighlights?: VideoItem[];
  catalogNews?: VideoItem[];
  catalogMovies?: VideoItem[];
  catalogSeries?: VideoItem[];
  // Fileiras de genero do catalogo: terror, suspense, romance, LGBT...
  catalogGenres?: CatalogGenreRow[];
  // Layout do Cinema dentro do Início: nos cinemas, em breve, em alta
  // e o top ranqueado (top 1, top 2...) de Mais populares.
  catalogNowPlaying?: VideoItem[];
  catalogUpcoming?: VideoItem[];
  catalogTrendingMovies?: VideoItem[];
  catalogTrendingSeries?: VideoItem[];
  catalogPopularMovies?: VideoItem[];
  catalogPopularSeries?: VideoItem[];
  catalogNewEpisodes?: VideoItem[];
  // Aceitos só por compatibilidade com quem monta a Home: YouTube não
  // entra no catálogo normal da Home (nem fileira, nem fonte normal);
  // ele só aparece em Fontes > YouTube, na busca de lá.
  youtubeMovies?: VideoItem[];
  youtubeLoading?: boolean;
  loading: boolean;
  onPlay: (video: VideoItem, queue?: VideoItem[], startAt?: number) => void;
  onToggleFavorite: (video: VideoItem) => void;
  onOpenSearch: () => void;
  onOpenChannel: (channel: ChannelItem) => void;
  onOpenProfile: () => void;
  onOpenLibrary: (section: 'favorites' | 'continue') => void;
  onEditEpisode?: (item: VideoItem) => void;
}

const ROW_LIMIT = 14;

function isSeriesItem(item: VideoItem): boolean {
  if (item.kindOverride) return item.kindOverride === 'series';
  if (item.catalogKind) return item.catalogKind === 'series';
  return Boolean(
    item.episodes?.length ||
    item.seriesKey ||
    item.seriesTitle ||
    item.episodeNumber ||
    item.isNovelinha
  );
}

type HomeFilter = string;

// Início igual ao Cinema: Descobrir, Filmes, Séries e Em breve.
// Gêneros continuam como fileiras rolando para baixo.
const HOME_FILTERS: Array<{ id: HomeFilter; label: string }> = [
  { id: 'all', label: 'Descobrir' },
  { id: 'movies', label: 'Filmes' },
  { id: 'series', label: 'Séries' },
  { id: 'soon', label: 'Em breve' },
];

function matchesHomeFilter(item: VideoItem, filter: HomeFilter): boolean {
  if (filter === 'all' || filter === 'soon') return true;
  if (filter === 'movies') return !isSeriesItem(item);
  if (filter === 'series') return isSeriesItem(item);
  return genreMatches(item, filter);
}

// Identidade usada para uma recomendacao nao aparecer em duas fileiras.
// Serie conta pela serie inteira (nao pelo episodio) e filme pelo titulo/ano;
// as chaves dos episodios e das fontes alternativas tambem entram, para o
// episodio em "Continuar assistindo" nao voltar como card da serie.
function itemKeys(item: VideoItem): string[] {
  const keys = new Set<string>();
  if (item.videoKey) keys.add(`video:${item.videoKey}`);
  // Mesmo youtubeVideoId com títulos diferentes é um vídeo só: não
  // volta em outra fileira da Home.
  for (const id of youtubeVideoIdsOf(item)) keys.add(`youtube:${id}`);
  if (item.catalogKey) keys.add(`catalog:${item.catalogKey}`);
  if (isSeriesItem(item)) {
    const seriesKey = item.seriesKey || canonicalSeriesKey(item);
    if (seriesKey) keys.add(`series:${seriesKey}`);
  }
  // Mesmo titulo/ano nunca aparece em duas fileiras, nem catalogo de um
  // lado e fonte do outro: e um card so para a obra. Nome original, nome
  // editado e nome da biblioteca contam como a mesma identidade.
  for (const title of [item.title, item.seriesTitle, item.posterSearchTitle, item.rawTitle]) {
    if (!title) continue;
    keys.add(`media:${normalizeMediaKey(title, item.year)}`);
    keys.add(`media:${normalizeMediaKey(title, '')}`);
  }
  for (const episode of item.episodes || []) {
    if (episode.videoKey) keys.add(`video:${episode.videoKey}`);
  }
  for (const alternative of item.alternatives || []) {
    if (alternative.videoKey) keys.add(`video:${alternative.videoKey}`);
  }
  if (item.linkedSource) {
    keys.add(`video:${item.linkedSource.videoKey}`);
    if (item.linkedSource.seriesKey) keys.add(`series:${item.linkedSource.seriesKey}`);
    for (const episode of item.linkedSource.episodes || []) {
      if (episode.videoKey) keys.add(`video:${episode.videoKey}`);
    }
    for (const alternative of item.linkedSource.alternatives || []) {
      if (alternative.videoKey) keys.add(`video:${alternative.videoKey}`);
    }
  }
  return [...keys];
}

const HorizontalRow: React.FC<{
  title: string;
  actionLabel?: string;
  onAction?: () => void;
  children: React.ReactNode;
}> = ({ title, actionLabel, onAction, children }) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollBy = (dir: -1 | 1) => {
    scrollRef.current?.scrollBy({ left: dir * 320, behavior: 'smooth' });
  };

  return (
    <section className="space-y-3 yc-virtual-row">
      <div className="flex items-center justify-between px-4 sm:px-7">
        <h2 className="font-display text-[20px] font-semibold tracking-tight text-[var(--yc-text)]">
          {title}
        </h2>
        <div className="flex items-center gap-2">
          <div className="hidden sm:flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Anterior"
              onClick={() => scrollBy(-1)}
              className="flex h-8 w-8 items-center justify-center rounded-full yc-surface text-[var(--yc-text-muted)] hover:text-[var(--yc-text)] transition"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              aria-label="Próximo"
              onClick={() => scrollBy(1)}
              className="flex h-8 w-8 items-center justify-center rounded-full yc-surface text-[var(--yc-text-muted)] hover:text-[var(--yc-text)] transition"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
          {actionLabel && onAction && (
            <button
              type="button"
              onClick={onAction}
              className="text-[13px] font-medium text-violet-400 hover:text-violet-300 transition whitespace-nowrap"
            >
              {actionLabel}
            </button>
          )}
        </div>
      </div>

      <div
        ref={scrollRef}
        className="no-scrollbar flex items-start gap-3 overflow-x-auto px-4 sm:px-7 scroll-px-4 sm:scroll-px-7 pb-1 snap-x snap-mandatory"
      >
        {children}
      </div>
    </section>
  );
};

const VideoCard: React.FC<{
  item: VideoItem;
  queue: VideoItem[];
  priority?: boolean;
  onPlay: HomeScreenProps['onPlay'];
  onEditEpisode?: HomeScreenProps['onEditEpisode']; compact?: boolean;
}> = ({ item, queue, priority = false, onPlay, onEditEpisode, compact = false }) => {
  const label = item.audioType || item.genre;
  return (
    <div className={`relative shrink-0 snap-start yc-virtual-card ${compact ? "w-[104px] sm:w-[120px]" : "w-[132px] sm:w-[156px]"}`}>
      <button
        type="button"
        onClick={() => onPlay(item, queue)}
        className="w-full yc-card group"
      >
        <div className="relative aspect-[3/4] overflow-hidden rounded-[18px] border border-[var(--yc-border)] bg-black/20">
          <VideoPoster
            src={item.posterUrl}
            title={workDisplayTitle(item)}
            year={item.year}
            customPoster={item.posterIsCustom}
            preferWebPoster={!item.posterIsCustom}
            officialPosterOnly={item.source === 'catalog'}
            directPosterIsOfficial={item.source === 'catalog'}
            webPosterTitle={item.posterSearchTitle || item.seriesTitle || item.title}
            aspect="poster"
            priority={priority}
            className="h-full w-full transition-transform duration-300 group-hover:scale-[1.03]"
          />
          {(item.hasSource || item.catalogOnly || item.episodes?.length || item.duration > 0) && (
            <span className={`absolute bottom-2 right-2 rounded-lg backdrop-blur-md px-1.5 py-0.5 text-[10.5px] text-white ${item.hasSource ? 'bg-[var(--yc-accent)] font-semibold' : 'bg-black/70 font-mono-num'}`}>
              {item.episodes?.length ? `${item.episodes.length} eps` : item.duration > 0 ? formatDuration(item.duration) : item.year || ''}
            </span>
          )}
        </div>
        <p className="yc-card-title text-[13.5px] font-semibold text-[var(--yc-text)]">{workDisplayTitle(item)}</p>
        <div className="mt-1 flex h-6 items-center gap-2 text-[11.5px] yc-muted">
          <span className="shrink-0 font-mono-num">{item.year || '\u00a0'}</span>
          {label && (
            <span className="inline-flex h-5 max-w-full items-center truncate rounded-full border border-[var(--yc-border)] bg-white/[0.04] px-2 text-[10.5px] font-medium text-[var(--yc-text-muted)]">
              {label}
            </span>
          )}
        </div>
      </button>
      <EpisodeEditButton item={item} onEditEpisode={onEditEpisode} />
    </div>
  );
};

export const HomeScreen: React.FC<HomeScreenProps> = ({
  userName,
  userPhoto,
  continueItems: rawContinueItems,
  favorites,
  channels: rawChannels,
  sourceItems: rawSourceItems = [],
  sourcesRefreshing = false,
  sourcesUpdatedAt = 0,
  sourcesRefreshError = false,
  catalogReleases: rawCatalogReleases = [],
  catalogHighlights: rawCatalogHighlights = [],
  catalogNews: rawCatalogNews = [],
  catalogMovies: rawCatalogMovies = [],
  catalogSeries: rawCatalogSeries = [],
  catalogGenres: rawCatalogGenres = [],
  catalogNowPlaying: rawCatalogNowPlaying = [],
  catalogUpcoming: rawCatalogUpcoming = [],
  catalogTrendingMovies: rawCatalogTrendingMovies = [],
  catalogTrendingSeries: rawCatalogTrendingSeries = [],
  catalogPopularMovies: rawCatalogPopularMovies = [],
  catalogPopularSeries: rawCatalogPopularSeries = [],
  catalogNewEpisodes: rawCatalogNewEpisodes = [],
  loading,
  onPlay,
  onToggleFavorite,
  onOpenSearch,
  onOpenChannel,
  onOpenProfile,
  onOpenLibrary,
  onEditEpisode,
}) => {
  const [activeFilter, setActiveFilter] = useState<HomeFilter>('all');
  const [heroIndex, setHeroIndex] = useState(0);
  const [popularKind, setPopularKind] = useState<'movie' | 'series'>('movie');
  const [releaseMonth, setReleaseMonth] = useState('');
  const firstName = userName.split(' ')[0] || 'você';

  // Home é catálogo normal: nenhum item cuja fonte é o YouTube entra
  // (destaque, continuar, suas fontes, fileiras, gêneros, canais),
  // venha ele em qual lista vier. YouTube só em Fontes > YouTube.
  // Mesmo youtubeVideoId com títulos diferentes também deduplica em
  // cada lista recebida; entre fileiras quem segura é itemKeys.
  const {
    continueItems,
    channels,
    sourceItems,
    catalogReleases,
    catalogHighlights,
    catalogNews,
    catalogMovies,
    catalogSeries,
    catalogGenres,
    catalogNowPlaying,
    catalogUpcoming,
    catalogTrendingMovies,
    catalogTrendingSeries,
    catalogPopularMovies,
    catalogPopularSeries,
    catalogNewEpisodes,
  } = useMemo(() => {
    const clean = (items: VideoItem[]) =>
      dedupeByYouTubeVideoId(withoutYouTubeSourceItems(items));
    const seenContinue = new Set<string>();
    const cleanContinue = rawContinueItems.filter((entry) => {
      if (isYouTubeSourceItem(entry.video)) return false;
      const keys = [
        entry.videoKey,
        ...youtubeVideoIdsOf(entry.video).map((id) => `youtube:${id}`),
      ].filter(Boolean);
      if (keys.some((key) => seenContinue.has(key))) return false;
      keys.forEach((key) => seenContinue.add(key));
      return true;
    });
    return {
      continueItems: cleanContinue,
      channels: rawChannels.filter((channel) => channel.source !== 'youtube'),
      sourceItems: clean(rawSourceItems),
      catalogReleases: clean(rawCatalogReleases),
      catalogHighlights: clean(rawCatalogHighlights),
      catalogNews: clean(rawCatalogNews),
      catalogMovies: clean(rawCatalogMovies),
      catalogSeries: clean(rawCatalogSeries),
      catalogGenres: rawCatalogGenres
        .map((row) => ({ ...row, items: clean(row.items) }))
        .filter((row) => row.items.length > 0),
      catalogNowPlaying: clean(rawCatalogNowPlaying),
      catalogUpcoming: clean(rawCatalogUpcoming),
      catalogTrendingMovies: clean(rawCatalogTrendingMovies),
      catalogTrendingSeries: clean(rawCatalogTrendingSeries),
      catalogPopularMovies: clean(rawCatalogPopularMovies),
      catalogPopularSeries: clean(rawCatalogPopularSeries),
      catalogNewEpisodes: clean(rawCatalogNewEpisodes),
    };
  }, [
    rawCatalogGenres, rawCatalogHighlights, rawCatalogMovies,
    rawCatalogNewEpisodes, rawCatalogNews, rawCatalogNowPlaying,
    rawCatalogPopularMovies, rawCatalogPopularSeries, rawCatalogReleases,
    rawCatalogSeries, rawCatalogTrendingMovies, rawCatalogTrendingSeries,
    rawCatalogUpcoming, rawChannels, rawContinueItems, rawSourceItems,
  ]);

  useEffect(() => {
    setHeroIndex(0);
  }, [activeFilter]);

  // Destaque passa sozinho e tambem com o dedo (arrastar para o lado).
  const heroTouchX = useRef<number | null>(null);
  const heroSwipedAt = useRef(0);

  const filterList = useMemo(() => {
    return (items: VideoItem[]) => items.filter((item) => matchesHomeFilter(item, activeFilter));
  }, [activeFilter]);


  const filteredContinue = useMemo(
    () => continueItems.filter((entry) => matchesHomeFilter(entry.video, activeFilter)),
    [activeFilter, continueItems]
  );

  // Destaque de lançamentos: catálogo primeiro; se ele ainda não chegou,
  // usa o melhor item já carregado para a Home nunca abrir com um buraco.
  const heroItems = useMemo(() => {
    // Destaque só lançamento real/popular do catálogo. Sem catálogo
    // ainda, fica o esqueleto: item bruto da fonte não vira destaque.
    const pool = activeFilter === 'movies'
      ? [...catalogNowPlaying, ...catalogTrendingMovies, ...catalogHighlights.filter((item) => !isSeriesItem(item))]
      : activeFilter === 'series'
        ? [...catalogTrendingSeries, ...catalogNewEpisodes, ...catalogHighlights.filter(isSeriesItem)]
        : activeFilter === 'soon'
          ? [...catalogUpcoming, ...catalogHighlights]
          : [
              ...filterList(catalogHighlights),
              ...filterList(catalogReleases),
              ...filterList(catalogNews),
            ];
    const seen = new Set<string>();
    const items: VideoItem[] = [];
    for (const item of pool) {
      const keys = itemKeys(item);
      if (keys.some((key) => seen.has(key))) continue;
      keys.forEach((key) => seen.add(key));
      items.push(item);
      if (items.length >= 8) break;
    }
    return items;
  }, [activeFilter, catalogHighlights, catalogNewEpisodes, catalogNews, catalogNowPlaying, catalogReleases, catalogTrendingMovies, catalogTrendingSeries, catalogUpcoming, filterList]);
  const heroItem = heroItems[Math.min(heroIndex, Math.max(0, heroItems.length - 1))] || null;
  const heroIsFavorite = heroItem
    ? favorites.some((favorite) => sameWork(favorite, heroItem))
    : false;

  useEffect(() => {
    if (heroItems.length <= 1) return;
    const timer = window.setTimeout(() => {
      setHeroIndex((index) => (index + 1) % heroItems.length);
    }, 5500);
    return () => window.clearTimeout(timer);
  }, [heroIndex, heroItems.length]);

  // Ordem da Home: Continuar assistindo, Para voce, Novidades,
  // Lancamentos, Series, Filmes e os generos rolando para baixo.
  // Cada titulo entra em uma fileira so: o que ja apareceu (inclusive em
  // Continuar assistindo) nao volta nas recomendacoes seguintes.
  const homeRows = useMemo(() => {
    const used = new Set<string>();
    for (const item of heroItems) itemKeys(item).forEach((key) => used.add(key));
    for (const entry of filteredContinue) {
      itemKeys(entry.video).forEach((key) => used.add(key));
      if (entry.videoKey) used.add(`video:${entry.videoKey}`);
      used.add(`media:${normalizeMediaKey(entry.title, entry.year)}`);
    }

    const take = (pool: VideoItem[], limit = ROW_LIMIT): VideoItem[] => {
      const row: VideoItem[] = [];
      for (const item of pool) {
        if (row.length >= limit) break;
        const keys = itemKeys(item);
        if (keys.some((key) => used.has(key))) continue;
        keys.forEach((key) => used.add(key));
        row.push(item);
      }
      return row;
    };

    // Fileiras só do catálogo oficial. Item da fonte feio/antigo não
    // foca a Home; ele só aparece vinculado dentro do card certo, com
    // capa oficial e selo "Na sua fonte". Continuar assistindo e Seus
    // canais continuam sendo da pessoa.
    const catalogPool = [
      ...catalogNews,
      ...catalogReleases,
      ...catalogMovies,
      ...catalogSeries,
      ...catalogGenres.flatMap((row) => row.items),
    ];
    // Novidades reserva o recente/popular primeiro; Para você mostra
    // catálogo popular diferente, sem repetir novidade/destaque.
    const novidades = take(filterList(catalogNews.length ? catalogNews : catalogReleases), 18);
    const paraVoce = take(filterList([...catalogPool].sort((a, b) =>
      (b.popularity || 0) - (a.popularity || 0))));
    const lancamentos = take(filterList(catalogReleases));
    const series = take(filterList(catalogSeries));
    const filmes = take(filterList(catalogMovies));
    const genreRows = catalogGenres
      .filter((row) => activeFilter === 'all' || activeFilter === 'movies'
        || activeFilter === 'series')
      .map((row) => ({
        id: row.id,
        title: row.title,
        items: take(filterList(row.items)),
      }))
      .filter((row) => row.items.length > 0);

    return { paraVoce, novidades, lancamentos, series, filmes, genreRows };
  }, [activeFilter, catalogGenres, catalogMovies, catalogNews, catalogReleases, catalogSeries, filterList, filteredContinue, heroItems]);

  const renderRow = (title: string, items: VideoItem[], priorityCount = 0, compact = false) => (
    items.length > 0 && (
      <HorizontalRow title={title}>
        {items.map((item, idx) => (
          <VideoCard
            key={`${title}_${item.videoKey}`}
            item={item}
            queue={items}
            priority={idx < priorityCount}
            onPlay={onPlay}
            onEditEpisode={onEditEpisode}
            compact={compact}
          />
        ))}
      </HorizontalRow>
    )
  );

  // Fileiras do Cinema (mesmos cards, sem consumir a dedupe das
  // fileiras atuais do Início).
  const cinemaDedupe = (items: VideoItem[]) => {
    const seen = new Set<string>();
    return dedupeByYouTubeVideoId(withoutYouTubeSourceItems(items)).filter((item) => {
      const key = `${item.catalogKind || ''}:${(item.title || '').toLowerCase()}:${item.year}`;
      if (seen.has(item.videoKey) || seen.has(key)) return false;
      seen.add(item.videoKey); seen.add(key);
      return true;
    });
  };
  const popularItems = cinemaDedupe(popularKind === 'movie'
    ? [...catalogTrendingMovies, ...catalogPopularMovies, ...catalogMovies]
    : [...catalogTrendingSeries, ...catalogPopularSeries, ...catalogSeries]).slice(0, 12);
  const monthGroups = (() => {
    const all = cinemaDedupe([...catalogUpcoming, ...catalogNowPlaying, ...catalogReleases])
      .filter((item) => item.date)
      .sort((a, b) => (a.date || 0) - (b.date || 0));
    const groups = new Map<string, { label: string; items: VideoItem[] }>();
    for (const item of all) {
      const date = new Date((item.date || 0) * 1000);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      const label = date.toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' }).replace('.', '');
      const group = groups.get(key) || { label, items: [] };
      group.items.push(item);
      groups.set(key, group);
    }
    return [...groups.entries()].filter(([, group]) => group.items.length >= 2).sort(([a], [b]) => a.localeCompare(b)).slice(-8);
  })();
  const selectedMonth = monthGroups.some(([key]) => key === releaseMonth)
    ? releaseMonth : monthGroups[monthGroups.length - 1]?.[0] || '';
  const monthItems = monthGroups.find(([key]) => key === selectedMonth)?.[1].items || [];

  const renderRankedRow = () => popularItems.length > 0 && (
    <section className="space-y-3 yc-virtual-row" aria-label="Mais populares">
      <div className="flex items-center justify-between px-4 sm:px-7">
        <h2 className="font-display text-[20px] font-semibold tracking-tight text-[var(--yc-text)]">Mais populares</h2>
        <ChevronRight className="h-5 w-5 text-[var(--yc-text-muted)]" />
      </div>
      <div className="px-4 sm:px-7">
        <div className="inline-flex rounded-full border border-[var(--yc-border)] bg-white/[0.04] p-1">
          {([['movie', 'Filmes'], ['series', 'Séries']] as const).map(([id, label]) => (
            <button key={id} type="button" onClick={() => setPopularKind(id)} aria-pressed={popularKind === id} className={`h-8 rounded-full px-4 text-[13px] font-semibold transition ${popularKind === id ? 'bg-violet-500/40 text-white' : 'text-[var(--yc-text-muted)]'}`}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="no-scrollbar flex items-start gap-3 overflow-x-auto px-4 sm:px-7 pb-1 snap-x snap-mandatory">
        {popularItems.map((item, index) => (
          <button
            key={`${item.videoKey}-${index}`}
            type="button"
            onClick={() => onPlay(item, popularItems)}
            className="w-[176px] sm:w-[204px] shrink-0 snap-start text-left yc-virtual-card"
            aria-label={`Top ${index + 1}: ${workDisplayTitle(item)}`}
          >
            <div className="flex items-end gap-1">
              <span className="font-display text-[74px] font-black leading-[0.78] tracking-[-0.08em] text-transparent" style={{ WebkitTextStroke: '2px rgb(167 139 250)' }}>
                {index + 1}
              </span>
              <div className="relative aspect-[3/4] min-w-0 flex-1 overflow-hidden rounded-[18px] border border-[var(--yc-border)] bg-black/20">
                <VideoPoster
                  src={item.posterUrl}
                  title={workDisplayTitle(item)}
                  year={item.year}
                  customPoster={item.posterIsCustom}
                  preferWebPoster={!item.posterIsCustom}
                  officialPosterOnly={item.source === 'catalog'}
                  directPosterIsOfficial={item.source === 'catalog'}
                  webPosterTitle={item.posterSearchTitle || item.seriesTitle || item.title}
                  aspect="poster"
                  className="h-full w-full"
                />
              </div>
            </div>
            <p className="yc-card-title text-[13.5px] font-semibold text-[var(--yc-text)]">{workDisplayTitle(item)}</p>
            <p className="mt-1 h-5 truncate text-[11.5px] yc-muted">
              {[item.year, item.rating ? `★ ${item.rating.toFixed(1).replace('.', ',')}` : '', item.genre].filter(Boolean).join(' · ')}
            </p>
          </button>
        ))}
      </div>
    </section>
  );

  const renderMonthRow = () => monthGroups.length > 0 && (
    <section className="space-y-3 yc-virtual-row" aria-label="Lançamentos">
      <div className="flex items-center justify-between px-4 sm:px-7">
        <h2 className="font-display text-[20px] font-semibold tracking-tight text-[var(--yc-text)]">Lançamentos</h2>
        <ChevronRight className="h-5 w-5 text-[var(--yc-text-muted)]" />
      </div>
      <div className="no-scrollbar flex gap-2 overflow-x-auto px-4 sm:px-7">
        {monthGroups.map(([key, group]) => (
          <button key={key} type="button" onClick={() => setReleaseMonth(key)} aria-pressed={selectedMonth === key} className={`h-10 shrink-0 rounded-full px-4 text-[13px] font-semibold capitalize transition active:scale-95 ${selectedMonth === key ? 'bg-violet-500/35 border border-violet-400/70 text-white' : 'yc-surface text-[var(--yc-text)]'}`}>
            {group.label}
          </button>
        ))}
      </div>
      <div className="no-scrollbar flex items-start gap-3 overflow-x-auto px-4 sm:px-7 pb-1 snap-x snap-mandatory">
        {monthItems.slice(0, 24).map((item) => (
          <VideoCard key={`mes_${item.videoKey}`} item={item} queue={monthItems} onPlay={onPlay} onEditEpisode={onEditEpisode} />
        ))}
      </div>
    </section>
  );

  return (
    <div className="min-h-screen pb-36">
      {/* Destaques ocupando todo o topo, arte atrás do logo e filtros */}
      <section className="relative min-h-[650px] overflow-hidden bg-black sm:min-h-[710px]" aria-label="Início">
        {heroItem ? (
          <div
            className="absolute inset-0 touch-pan-y"
            onTouchStart={(event) => { heroTouchX.current = event.touches[0]?.clientX ?? null; }}
            onTouchEnd={(event) => {
              const startX = heroTouchX.current;
              heroTouchX.current = null;
              if (startX === null || heroItems.length <= 1) return;
              const delta = (event.changedTouches[0]?.clientX ?? startX) - startX;
              if (Math.abs(delta) < 42) return;
              heroSwipedAt.current = Date.now();
              setHeroIndex((index) => (index + (delta < 0 ? 1 : -1) + heroItems.length) % heroItems.length);
            }}
            onClickCapture={(event) => {
              if (Date.now() - heroSwipedAt.current < 350) {
                event.preventDefault();
                event.stopPropagation();
              }
            }}
          >
            {heroItem.backdropUrl ? (
              <img src={heroItem.backdropUrl} alt="" className="absolute inset-0 h-full w-full object-cover object-center" />
            ) : (
              <VideoPoster
                src={heroItem.posterUrl}
                title={workDisplayTitle(heroItem)}
                year={heroItem.year}
                customPoster={heroItem.posterIsCustom}
                preferWebPoster={!heroItem.posterIsCustom}
                officialPosterOnly
                directPosterIsOfficial={heroItem.source === 'catalog'}
                webPosterTitle={heroItem.posterSearchTitle || heroItem.seriesTitle || heroItem.title}
                aspect="hero"
                priority
                className="absolute inset-0 h-full w-full"
              />
            )}
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black via-black/35 to-black/25" />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-black/60 via-transparent to-transparent" />
          </div>
        ) : (
          <div className="yc-skeleton absolute inset-0" />
        )}

        <header className="relative z-10 flex items-center justify-between px-4 sm:px-7 pt-safe">
          <h1 className="pt-5 drop-shadow" aria-label="YuCine">
            <YuCineLogo size="sm" wordmarkTone="light" />
          </h1>
          <div className="flex items-center gap-2.5 pt-5">
            <button type="button" onClick={onOpenSearch} aria-label="Pesquisar" className="flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-black/35 text-white backdrop-blur-xl transition shrink-0">
              <Search className="h-[18px] w-[18px]" />
            </button>
            <button type="button" onClick={onOpenProfile} aria-label="Perfil" className="flex h-11 w-11 items-center justify-center overflow-hidden rounded-full border border-white/20 bg-black/35 text-[14px] font-semibold text-white shrink-0 ring-2 ring-violet-500/80 ring-offset-2 ring-offset-black">
              {userPhoto ? <img src={userPhoto} alt={firstName} referrerPolicy="no-referrer" className="h-full w-full object-cover" /> : <span>{firstName.slice(0, 1).toUpperCase()}</span>}
            </button>
          </div>
        </header>

        <div className="no-scrollbar relative z-10 flex items-center gap-2.5 overflow-x-auto px-4 sm:px-7 py-3">
          {HOME_FILTERS.map((chip) => {
            const active = activeFilter === chip.id;
            return (
              <button key={chip.id} type="button" onClick={() => setActiveFilter(chip.id)} aria-pressed={active} className={`h-10 shrink-0 rounded-full px-5 text-[13.5px] font-semibold transition whitespace-nowrap active:scale-95 backdrop-blur-xl ${active ? 'bg-violet-500/45 border border-violet-300/70 text-white' : 'border border-white/20 bg-black/30 text-white hover:border-white/35'}`}>
                {chip.label}
              </button>
            );
          })}
        </div>

        {heroItem && (
          <div className="absolute inset-x-0 bottom-0 z-10 px-4 pb-7 pr-16 sm:px-7 sm:pr-20">
            <p className="text-[11px] font-bold uppercase tracking-[0.24em] text-violet-300">
              {activeFilter === 'soon' ? 'Em breve' : isSeriesItem(heroItem) ? 'Séries em alta' : 'Lançamentos'}
            </p>
            <h2 className="mt-1.5 line-clamp-2 max-w-[94%] font-display text-[40px] font-bold leading-[0.98] tracking-tight text-white drop-shadow sm:text-[56px]">{workDisplayTitle(heroItem)}</h2>
            <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] font-medium text-white/90">
              {[heroItem.year, isSeriesItem(heroItem) ? 'Série' : 'Filme', heroItem.genre || heroItem.audioType].filter(Boolean).map((part, index) => (
                <React.Fragment key={`${part}-${index}`}>
                  {index > 0 && <span aria-hidden="true" className="text-white/45">·</span>}
                  <span>{part}</span>
                </React.Fragment>
              ))}
            </p>
            <div className="mt-4 flex items-center gap-2.5">
              <button type="button" onClick={() => onPlay(heroItem, heroItems, 0)} className="inline-flex h-11 items-center gap-2 rounded-full bg-gradient-to-r from-white to-violet-200 px-5 text-[14px] font-bold text-black shadow-lg shadow-black/40 transition active:scale-95">
                <Info className="h-4 w-4" /><span>Detalhes</span>
              </button>
              <button type="button" onClick={() => onToggleFavorite(heroItem)} aria-label={heroIsFavorite ? 'Remover dos favoritos' : 'Adicionar aos favoritos'} className="flex h-11 w-11 items-center justify-center rounded-full border border-white/25 bg-black/35 text-white backdrop-blur-xl transition active:scale-95">
                {heroIsFavorite ? <Check className="h-5 w-5" /> : <Plus className="h-5 w-5" />}
              </button>
            </div>
            {heroItems.length > 1 && (
              <div className="absolute bottom-8 right-5 flex items-center gap-1.5 sm:right-7">
                {heroItems.map((item, index) => (
                  <button key={item.videoKey} type="button" aria-label={`Destaque ${index + 1}`} aria-pressed={index === Math.min(heroIndex, heroItems.length - 1)} onClick={() => setHeroIndex(index)} className={`h-1.5 rounded-full transition-all ${index === Math.min(heroIndex, heroItems.length - 1) ? 'w-6 bg-violet-400' : 'w-1.5 bg-white/45'}`} />
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <div className="mx-auto max-w-6xl space-y-7 pt-6">
        {/* 1. Continuar assistindo */}
        {activeFilter !== 'soon' && filteredContinue.length > 0 && (
          <HorizontalRow
            title="Continuar assistindo"
            actionLabel="Ver tudo"
            onAction={() => onOpenLibrary('continue')}
          >
            {filteredContinue.map((entry, idx) => {
              const pct =
                entry.durationSec > 0 ? Math.min(100, Math.round((entry.positionSec / entry.durationSec) * 100)) : 0;
              return (
                <button
                  key={entry.videoKey}
                  type="button"
                  onClick={() => onPlay(entry.video, [entry.video], entry.positionSec)}
                  className="w-[248px] sm:w-[300px] shrink-0 snap-start yc-card group text-left"
                >
                  <div className="relative aspect-video overflow-hidden rounded-[20px] border border-[var(--yc-border)] bg-black/20">
                    <VideoPoster
                      src={entry.posterUrl}
                      title={progressDisplayTitle(entry)}
                      year={entry.year}
                      customPoster={entry.video.posterIsCustom}
                      preferWebPoster={!entry.video.posterIsCustom}
                      officialPosterOnly
                      directPosterIsOfficial={entry.video.source === 'catalog'}
                      webPosterTitle={entry.video.posterSearchTitle || entry.seriesTitle || entry.video.seriesTitle || entry.title}
                      aspect="video"
                      priority={idx < 2}
                      className="h-full w-full transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/90 via-black/15 to-transparent" />
                    <div className="absolute inset-x-0 bottom-0 p-3">
                      <p className="line-clamp-1 text-[13.5px] font-semibold text-white">{progressDisplayTitle(entry)}</p>
                      <div className="mt-0.5 flex items-center justify-between text-[11.5px] text-white/75 font-mono-num">
                        <span>{[entry.year, entry.video.audioType].filter(Boolean).join(' · ')}</span>
                        {entry.durationSec > 0 && <span>{formatRemaining(entry.positionSec, entry.durationSec)}</span>}
                      </div>
                      <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-white/25">
                        <div className="h-full rounded-full bg-gradient-to-r from-violet-500 to-blue-400" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  </div>
                </button>
              );
            })}
          </HorizontalRow>
        )}

        {(sourcesRefreshing || sourcesUpdatedAt > 0 || sourcesRefreshError) && (
          <p className="px-5 sm:px-7 text-[12.5px] yc-muted" role="status">
            {sourcesRefreshing
              ? 'Procurando atualizações nas suas fontes…'
              : sourcesRefreshError
                ? 'Não consegui atualizar as fontes agora, vou tentar de novo sozinho'
                : `Fontes atualizadas às ${new Date(sourcesUpdatedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`}
          </p>
        )}

        {/* Cinema dentro do Início, na mesma ordem */}
        {(activeFilter === 'all' || activeFilter === 'movies') &&
          renderRow('Nos cinemas', cinemaDedupe(catalogNowPlaying).slice(0, 18))}
        {(activeFilter === 'all' || activeFilter === 'soon') && renderMonthRow()}
        {renderRankedRow()}

        {/* 2. Para voce */}
        {activeFilter !== 'soon' && renderRow('Para você', homeRows.paraVoce, 4)}

        {/* 3. Novidades */}
        {activeFilter === 'soon' ? null : loading && homeRows.novidades.length === 0 ? (
          <HorizontalRow title="Novidades">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="w-[132px] sm:w-[156px] shrink-0 space-y-2">
                <div className="yc-skeleton aspect-[3/4] w-full rounded-[18px]" />
                <div className="yc-skeleton h-9 w-full rounded" />
                <div className="yc-skeleton h-4 w-2/3 rounded" />
              </div>
            ))}
          </HorizontalRow>
        ) : (
          renderRow('Novidades', homeRows.novidades, 4)
        )}

        {activeFilter === 'all' && renderRow('Suas fontes', sourceItems.slice(0, 24), 4, true)}

        {/* 5. Series (inclui novelinhas e catálogo) */}
        {renderRow('Séries', homeRows.series)}

        {/* 6. Filmes (fonte e catálogo) */}
        {renderRow('Filmes', homeRows.filmes)}

        {(activeFilter === 'all' || activeFilter === 'series') &&
          renderRow('Novos episódios', cinemaDedupe(catalogNewEpisodes).slice(0, 18))}
        {(activeFilter === 'all' || activeFilter === 'movies') &&
          renderRow('Filmes em alta', cinemaDedupe(catalogTrendingMovies).slice(0, 18))}
        {(activeFilter === 'all' || activeFilter === 'series') &&
          renderRow('Séries em alta', cinemaDedupe(catalogTrendingSeries).slice(0, 18))}
        {(activeFilter === 'all' || activeFilter === 'soon') &&
          renderRow('Em breve', cinemaDedupe(catalogUpcoming).slice(0, 18))}

        {/* 7. Generos rolando para baixo: terror, suspense, romance,
            LGBT, acao, drama e bastante coisa */}
        {homeRows.genreRows.map((row) => (
          <React.Fragment key={row.id}>
            {renderRow(row.title, row.items)}
          </React.Fragment>
        ))}

        {/* Seus canais do Telegram */}
        {activeFilter === 'all' && channels.length > 0 && (
          <HorizontalRow title="Seus canais">
            {channels.map((ch, chIndex) => (
              <button
                key={`home_ch_${ch.id}`}
                type="button"
                onClick={() => onOpenChannel(ch)}
                className="flex w-[84px] shrink-0 snap-start flex-col items-center gap-2 text-center"
              >
                <span className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-full yc-surface">
                  {ch.photoUrl ? (
                    <img src={ch.photoUrl} alt={ch.title} loading={chIndex < 4 ? "eager" : "lazy"} fetchPriority={chIndex < 4 ? "high" : "auto"} referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                  ) : (
                    <span className="font-display text-[18px] font-semibold text-violet-300">{ch.title.slice(0, 1).toUpperCase()}</span>
                  )}
                </span>
                <span className="line-clamp-2 text-[12px] font-medium leading-tight text-[var(--yc-text)]">{ch.title}</span>
              </button>
            ))}
          </HorizontalRow>
        )}
      </div>
    </div>
  );
};
