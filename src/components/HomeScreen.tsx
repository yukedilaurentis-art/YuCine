import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Info, Plus, Search } from 'lucide-react';
import type { ChannelItem, UserRatingRecord, VideoItem, WatchProgress } from '../../shared/types';
import { canonicalSeriesKey, normalizeMediaKey } from '../lib/dedupe';
import { formatDuration, formatRemaining } from '../lib/format';
import { VideoPoster } from './VideoPoster';
import { CATALOG_GENRE_DEFS, genreMatches, type CatalogGenreRow } from '../lib/catalog';
import { linkSourceItems, sameWork } from '../lib/catalogLink';
import { EpisodeEditButton } from './EpisodeEdit';
import { YuCineLogo } from './YuCineLogo';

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
  featured: VideoItem | null;
  continueItems: Array<WatchProgress & { video: VideoItem }>;
  novelinhaGroups: NovelinhaGroup[];
  favorites: VideoItem[];
  ratings: Record<string, UserRatingRecord>;
  channels: ChannelItem[];
  recentItems: VideoItem[];
  forYouItems: VideoItem[];
  catalogItems: VideoItem[];
  // Catálogo público: lançamentos, filmes e séries do mundo.
  catalogReleases?: VideoItem[];
  catalogMovies?: VideoItem[];
  catalogSeries?: VideoItem[];
  // Fileiras de genero do catalogo: terror, suspense, romance, LGBT...
  catalogGenres?: CatalogGenreRow[];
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

const HOME_FILTERS: Array<{ id: HomeFilter; label: string }> = [
  { id: 'all', label: 'Todos' },
  { id: 'movies', label: 'Filmes' },
  { id: 'series', label: 'Séries' },
  ...CATALOG_GENRE_DEFS.map((def) => ({ id: def.id, label: def.title })),
];

function matchesHomeFilter(item: VideoItem, filter: HomeFilter): boolean {
  if (filter === 'all') return true;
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
    <section className="space-y-3">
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
  onEditEpisode?: HomeScreenProps['onEditEpisode'];
}> = ({ item, queue, priority = false, onPlay, onEditEpisode }) => {
  const label = item.audioType || item.genre;
  return (
    <div className="relative w-[132px] sm:w-[156px] shrink-0 snap-start">
      <button
        type="button"
        onClick={() => onPlay(item, queue)}
        className="w-full yc-card group"
      >
        <div className="relative aspect-[3/4] overflow-hidden rounded-[18px] border border-[var(--yc-border)] bg-black/20">
          <VideoPoster
            src={item.posterUrl}
            title={item.title}
            year={item.year}
            customPoster={item.posterIsCustom}
            preferWebPoster={Boolean(!item.posterIsCustom && (item.posterSearchTitle || (item.episodeNumber && item.seriesTitle && item.seriesTitle !== item.channelName)))}
            webPosterTitle={item.posterSearchTitle || item.seriesTitle || item.title}
            aspect="poster"
            priority={priority}
            className="h-full w-full transition-transform duration-300 group-hover:scale-[1.03]"
          />
          {(item.hasSource || item.catalogOnly || item.episodes?.length || item.duration > 0) && (
            <span className={`absolute bottom-2 right-2 rounded-lg backdrop-blur-md px-1.5 py-0.5 text-[10.5px] text-white ${item.hasSource ? 'bg-[var(--yc-accent)] font-semibold' : 'bg-black/70 font-mono-num'}`}>
              {item.hasSource ? 'Na sua fonte' : item.catalogOnly ? 'Trailer' : item.episodes?.length ? `${item.episodes.length} eps` : formatDuration(item.duration)}
            </span>
          )}
        </div>
        <p className="yc-card-title text-[13.5px] font-semibold text-[var(--yc-text)]">{item.title}</p>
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
  featured,
  continueItems,
  novelinhaGroups,
  favorites,
  channels,
  recentItems,
  forYouItems,
  catalogItems,
  catalogReleases = [],
  catalogMovies = [],
  catalogSeries = [],
  catalogGenres = [],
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
  const firstName = userName.split(' ')[0] || 'você';

  useEffect(() => {
    setHeroIndex(0);
  }, [activeFilter]);

  // Destaque passa sozinho e tambem com o dedo (arrastar para o lado).
  const heroTouchX = useRef<number | null>(null);
  const heroSwipedAt = useRef(0);

  const filterList = useMemo(() => {
    return (items: VideoItem[]) => items.filter((item) => matchesHomeFilter(item, activeFilter));
  }, [activeFilter]);

  const filteredRecent = useMemo(() => filterList(recentItems), [filterList, recentItems]);
  const filteredForYou = useMemo(() => filterList(forYouItems), [filterList, forYouItems]);
  const filteredCatalog = useMemo(() => filterList(catalogItems), [filterList, catalogItems]);

  const filteredContinue = useMemo(
    () => continueItems.filter((entry) => matchesHomeFilter(entry.video, activeFilter)),
    [activeFilter, continueItems]
  );

  // Destaque de lançamentos: catálogo primeiro; se ele ainda não chegou,
  // usa o melhor item já carregado para a Home nunca abrir com um buraco.
  const heroItems = useMemo(() => {
    const pool = [
      ...filterList(catalogReleases),
      ...filterList(catalogMovies),
      ...filterList(catalogSeries),
      ...(featured ? filterList([featured]) : []),
      ...filteredRecent,
      ...filteredForYou,
      ...filteredCatalog,
    ];
    const seen = new Set<string>();
    const items: VideoItem[] = [];
    for (const item of pool) {
      const keys = itemKeys(item);
      if (keys.some((key) => seen.has(key))) continue;
      keys.forEach((key) => seen.add(key));
      items.push(item);
      if (items.length >= 5) break;
    }
    return items;
  }, [catalogMovies, catalogReleases, catalogSeries, featured, filterList, filteredCatalog, filteredForYou, filteredRecent]);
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

    // Novelinhas sao series: entram na fileira Series (e podem aparecer em
    // Para voce), sem fileira separada repetindo os mesmos titulos.
    const novelinhaSourceCards: VideoItem[] = novelinhaGroups
      .filter((group) => group.episodes.length > 0)
      .map((group) => ({
            ...group.episodes[0],
            title: group.title,
            seriesTitle: group.title,
            seriesKey: group.seriesKey,
            posterUrl: group.posterUrl || group.episodes[0].posterUrl,
            posterIsCustom: group.posterIsCustom,
            posterSearchTitle: group.posterSearchTitle,
            audioType: group.audioType || group.episodes[0].audioType,
            videoKey: `serie_${group.seriesKey.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
            duration: 0,
            episodeNumber: undefined,
            seasonNumber: undefined,
            episodes: group.episodes,
          }));
    const novelinhaCards = linkSourceItems(novelinhaSourceCards, [
      ...catalogReleases,
      ...catalogMovies,
      ...catalogSeries,
      ...catalogGenres.flatMap((row) => row.items),
    ]);

    // Novidades reserva os mais recentes primeiro; Para voce e exibida antes,
    // mas pega recomendacoes diferentes, sem repetir as novidades.
    const novidades = take([...filteredRecent, ...filteredCatalog]);
    const paraVoce = take([...filteredForYou, ...filteredCatalog, ...filterList(novelinhaCards)]);
    // Lançamentos do catálogo público ja vem vinculados: titulo que a
    // pessoa tem na fonte entra aqui com "Na sua fonte", sem duplicar.
    const lancamentos = take(filterList(catalogReleases));
    const series = take([
      ...filteredCatalog.filter(isSeriesItem),
      ...filterList(novelinhaCards),
      ...filterList(catalogSeries),
    ]);
    const filmes = take([
      ...filteredCatalog.filter((item) => !isSeriesItem(item)),
      ...filterList(catalogMovies),
    ]);
    // Generos rolando para baixo: terror, suspense, romance, LGBT e
    // bastante coisa. Titulo da fonte que casa com o genero entra na
    // fileira dele; o catalogo completa. Sem repetir titulo ja usado.
    const genreRows = catalogGenres
      .filter((row) => activeFilter === 'all' || activeFilter === 'movies'
        || activeFilter === 'series' || row.id === activeFilter)
      .map((row) => ({
        id: row.id,
        title: row.title,
        items: take([
          ...catalogItems.filter((item) => genreMatches(item, row.id) && matchesHomeFilter(item, activeFilter)),
          ...filterList(row.items),
        ]),
      }))
      .filter((row) => row.items.length > 0);

    return { paraVoce, novidades, lancamentos, series, filmes, genreRows };
  }, [activeFilter, catalogGenres, catalogItems, catalogMovies, catalogReleases, catalogSeries, filterList, filteredCatalog, filteredContinue, filteredForYou, filteredRecent, heroItems, novelinhaGroups]);

  const renderRow = (title: string, items: VideoItem[], priorityCount = 0) => (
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
          />
        ))}
      </HorizontalRow>
    )
  );

  return (
    <div className="min-h-screen pb-36 pt-safe">
      <header className="flex items-center justify-between px-4 sm:px-7 pt-4 pb-2.5">
        <YuCineLogo size="md" />
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenSearch}
            aria-label="Pesquisar"
            className="flex h-10 w-10 items-center justify-center rounded-full yc-surface text-[var(--yc-text)] hover:border-white/25 transition shrink-0"
          >
            <Search className="h-[18px] w-[18px]" />
          </button>
          <button
            type="button"
            onClick={onOpenProfile}
            aria-label="Perfil"
            className="flex h-11 w-11 items-center justify-center overflow-hidden rounded-full yc-surface text-[14px] font-semibold text-[var(--yc-text)] shrink-0 ring-2 ring-violet-500/70 ring-offset-2 ring-offset-black"
          >
            {userPhoto ? (
              <img
                src={userPhoto}
                alt={firstName}
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
            ) : (
              <span>{firstName.slice(0, 1).toUpperCase()}</span>
            )}
          </button>
        </div>
      </header>

      <div className="mx-auto max-w-6xl space-y-5 pt-1">
        <div className="no-scrollbar flex items-center gap-2.5 overflow-x-auto px-4 sm:px-7 py-0.5">
          {HOME_FILTERS.map((chip) => {
            const active = activeFilter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => setActiveFilter(chip.id)}
                aria-pressed={active}
                className={`h-10 shrink-0 rounded-full px-5 text-[13.5px] font-semibold transition whitespace-nowrap active:scale-95 ${
                  active
                    ? 'bg-violet-500/30 border border-violet-400/70 text-white shadow-[0_0_24px_rgba(124,58,237,0.35)] backdrop-blur-xl'
                    : 'yc-surface text-[var(--yc-text)] hover:border-white/20'
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>

        {/* Destaque de lançamentos */}
        {heroItem ? (
          <section className="px-4 sm:px-7" aria-label="Destaque de lançamentos">
            <div
              className="relative aspect-[16/10] touch-pan-y overflow-hidden rounded-[28px] border border-[var(--yc-border)] bg-black shadow-[0_24px_70px_rgba(0,0,0,0.45)] sm:aspect-[21/9]"
              onTouchStart={(event) => { heroTouchX.current = event.touches[0]?.clientX ?? null; }}
              onTouchEnd={(event) => {
                const startX = heroTouchX.current;
                heroTouchX.current = null;
                if (startX === null || heroItems.length <= 1) return;
                const delta = (event.changedTouches[0]?.clientX ?? startX) - startX;
                if (Math.abs(delta) < 42) return;
                heroSwipedAt.current = Date.now();
                setHeroIndex((index) =>
                  (index + (delta < 0 ? 1 : -1) + heroItems.length) % heroItems.length);
              }}
              onClickCapture={(event) => {
                // Arrastou com o dedo: o toque que sobra nao abre nada.
                if (Date.now() - heroSwipedAt.current < 350) {
                  event.preventDefault();
                  event.stopPropagation();
                }
              }}
            >
              <VideoPoster
                src={heroItem.posterUrl}
                title={heroItem.title}
                year={heroItem.year}
                customPoster={heroItem.posterIsCustom}
                preferWebPoster={Boolean(!heroItem.posterIsCustom && (heroItem.posterSearchTitle || isSeriesItem(heroItem)))}
                webPosterTitle={heroItem.posterSearchTitle || heroItem.seriesTitle || heroItem.title}
                aspect="hero"
                priority
                className="absolute inset-0 h-full w-full"
              />
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/90 via-black/25 to-black/5" />
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-black/55 via-transparent to-transparent" />
              <div className="absolute inset-x-0 bottom-0 p-5 pr-16 sm:p-7 sm:pr-20">
                <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-violet-300">
                  Lançamentos
                </p>
                <h2 className="mt-1.5 line-clamp-2 max-w-[88%] font-display text-[32px] font-bold leading-[0.98] tracking-tight text-white drop-shadow sm:text-[44px]">
                  {heroItem.title}
                </h2>
                <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] font-medium text-white/85">
                  {[heroItem.year, isSeriesItem(heroItem) ? 'Série' : 'Filme', heroItem.genre || heroItem.audioType]
                    .filter(Boolean)
                    .map((part, index) => (
                      <React.Fragment key={`${part}-${index}`}>
                        {index > 0 && <span aria-hidden="true" className="text-white/45">·</span>}
                        <span>{part}</span>
                      </React.Fragment>
                    ))}
                </p>
                <div className="mt-4 flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => onPlay(heroItem, heroItems)}
                    className="inline-flex h-11 items-center gap-2 rounded-full bg-gradient-to-r from-white to-violet-200 px-5 text-[14px] font-bold text-black shadow-lg shadow-black/40 transition active:scale-95"
                  >
                    <Info className="h-4 w-4" />
                    <span>Detalhes</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleFavorite(heroItem)}
                    aria-label={heroIsFavorite ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}
                    className="flex h-11 w-11 items-center justify-center rounded-full border border-white/25 bg-black/35 text-white backdrop-blur-xl transition active:scale-95"
                  >
                    {heroIsFavorite ? <Check className="h-5 w-5" /> : <Plus className="h-5 w-5" />}
                  </button>
                </div>
              </div>
              {heroItems.length > 1 && (
                <div className="absolute bottom-5 right-5 flex items-center gap-1.5 sm:bottom-7 sm:right-7">
                  {heroItems.map((item, index) => (
                    <button
                      key={item.videoKey}
                      type="button"
                      aria-label={`Destaque ${index + 1}`}
                      aria-pressed={index === Math.min(heroIndex, heroItems.length - 1)}
                      onClick={() => setHeroIndex(index)}
                      className={`h-1.5 rounded-full transition-all ${
                        index === Math.min(heroIndex, heroItems.length - 1)
                          ? 'w-6 bg-violet-400'
                          : 'w-1.5 bg-white/45'
                      }`}
                    />
                  ))}
                </div>
              )}
            </div>
          </section>
        ) : loading ? (
          <section className="px-4 sm:px-7" aria-label="Carregando lançamentos">
            <div className="yc-skeleton aspect-[16/10] w-full rounded-[28px] sm:aspect-[21/9]" />
          </section>
        ) : null}

        {/* 1. Continuar assistindo */}
        {filteredContinue.length > 0 && (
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
                  onClick={() => onPlay(entry.video, catalogItems, entry.positionSec)}
                  className="w-[248px] sm:w-[300px] shrink-0 snap-start yc-card group"
                >
                  <div className="relative aspect-video overflow-hidden rounded-[20px] border border-[var(--yc-border)] bg-black/20">
                    <VideoPoster
                      src={entry.posterUrl}
                      title={entry.title}
                      year={entry.year}
                      customPoster={entry.video.posterIsCustom}
                      disableWebPoster
                      webPosterTitle={entry.video.posterSearchTitle || entry.video.seriesTitle || entry.title}
                      aspect="video"
                      priority={idx < 2}
                      className="h-full w-full transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  </div>
                  <p className="yc-card-title text-[13.5px] font-semibold text-[var(--yc-text)]">{entry.title}</p>
                  <div className="yc-card-sub flex items-center justify-between text-[11.5px] yc-muted font-mono-num">
                    <span>{[entry.year, entry.video.audioType].filter(Boolean).join(' · ')}</span>
                    {entry.durationSec > 0 && <span>{formatRemaining(entry.positionSec, entry.durationSec)}</span>}
                  </div>
                  <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-white/15">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-violet-500 to-blue-400"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </button>
              );
            })}
          </HorizontalRow>
        )}

        {/* 2. Para voce */}
        {renderRow('Para você', homeRows.paraVoce, 4)}

        {/* 3. Novidades */}
        {loading && homeRows.novidades.length === 0 ? (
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

        {/* 4. Lançamentos do catálogo */}
        {renderRow('Lançamentos', homeRows.lancamentos)}

        {/* 5. Series (inclui novelinhas e catálogo) */}
        {renderRow('Séries', homeRows.series)}

        {/* 6. Filmes (fonte e catálogo) */}
        {renderRow('Filmes', homeRows.filmes)}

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
