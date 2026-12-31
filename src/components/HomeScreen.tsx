import React, { useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import type { ChannelItem, UserRatingRecord, VideoItem, WatchProgress } from '../../shared/types';
import { canonicalSeriesKey, normalizeMediaKey } from '../lib/dedupe';
import { formatDuration, formatRemaining } from '../lib/format';
import { VideoPoster } from './VideoPoster';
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

// Identidade usada para uma recomendacao nao aparecer em duas fileiras.
// Serie conta pela serie inteira (nao pelo episodio) e filme pelo titulo/ano;
// as chaves dos episodios e das fontes alternativas tambem entram, para o
// episodio em "Continuar assistindo" nao voltar como card da serie.
function itemKeys(item: VideoItem): string[] {
  const keys = new Set<string>();
  if (item.videoKey) keys.add(`video:${item.videoKey}`);
  if (isSeriesItem(item)) {
    const seriesKey = item.seriesKey || canonicalSeriesKey(item);
    if (seriesKey) keys.add(`series:${seriesKey}`);
  } else {
    keys.add(`media:${normalizeMediaKey(item.rawTitle || item.title, item.year)}`);
  }
  for (const episode of item.episodes || []) {
    if (episode.videoKey) keys.add(`video:${episode.videoKey}`);
  }
  for (const alternative of item.alternatives || []) {
    if (alternative.videoKey) keys.add(`video:${alternative.videoKey}`);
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
        <h2 className="font-display text-[19px] font-semibold tracking-tight text-[var(--yc-text)]">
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
        className="no-scrollbar flex items-start gap-3.5 overflow-x-auto px-4 sm:px-7 scroll-px-4 pb-1 snap-x snap-mandatory"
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
}> = ({ item, queue, priority = false, onPlay, onEditEpisode }) => (
  <div className="relative w-[150px] sm:w-[164px] shrink-0 snap-start">
  <button
    type="button"
    onClick={() => onPlay(item, queue)}
    className="w-full yc-card group"
  >
    <div className="relative overflow-hidden rounded-2xl border border-[var(--yc-border)]">
      <VideoPoster
        src={item.posterUrl}
        title={item.title}
        year={item.year}
        customPoster={item.posterIsCustom} preferWebPoster={Boolean(!item.posterIsCustom && (item.posterSearchTitle || (item.episodeNumber && item.seriesTitle && item.seriesTitle !== item.channelName)))}
        webPosterTitle={item.posterSearchTitle || item.seriesTitle || item.title}
        aspect="poster"
        priority={priority}
        className="w-full transition-transform duration-300 group-hover:scale-[1.03]"
      />
      {(item.catalogOnly || item.episodes?.length || item.duration > 0) && (
        <span className="absolute bottom-2 right-2 rounded-lg bg-black/70 backdrop-blur-md px-1.5 py-0.5 text-[10.5px] text-white font-mono-num">
          {item.catalogOnly ? 'Trailer' : item.episodes?.length ? `${item.episodes.length} eps` : formatDuration(item.duration)}
        </span>
      )}
    </div>
    <p className="yc-card-title text-[13.5px] font-semibold text-[var(--yc-text)]">{item.title}</p>
    <p className="yc-card-sub text-[11.5px] yc-muted">
      {[item.year, item.catalogOnly ? item.genre : item.audioType].filter(Boolean).join(' · ') || '\u00a0'}
    </p>
  </button>
  <EpisodeEditButton item={item} onEditEpisode={onEditEpisode} />
  </div>
);

export const HomeScreen: React.FC<HomeScreenProps> = ({
  userName,
  userPhoto,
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
  loading,
  onPlay,
  onOpenSearch,
  onOpenChannel,
  onOpenProfile,
  onOpenLibrary,
  onEditEpisode,
}) => {
  const [activeFilter, setActiveFilter] = useState<string>('all');
  const firstName = userName.split(' ')[0] || 'você';

  const filterChips = useMemo(() => {
    const chips: Array<{ id: string; label: string }> = [{ id: 'all', label: 'Todos' }];
    if (channels.length > 0) {
      chips.push({ id: 'telegram', label: 'Canais' });
    }
    if (catalogItems.length > 0) {
      chips.push({ id: 'public', label: 'Filmes' });
    }
    if (favorites.length > 0) {
      chips.push({ id: 'favorites', label: 'Favoritos' });
    }
    return chips;
  }, [channels.length, catalogItems.length, favorites.length]);

  const filterList = useMemo(() => {
    return (items: VideoItem[]) => {
      if (activeFilter === 'telegram') return items.filter((i) => i.source === 'telegram' || i.source === 'drive');
      if (activeFilter === 'public') return items.filter((i) => i.source !== 'telegram' && i.source !== 'drive');
      if (activeFilter === 'favorites') {
        const favKeys = new Set(favorites.flatMap((f) => [f.videoKey, ...(f.episodes || []).map((e) => e.videoKey)]));
        const favSeries = new Set(favorites.map((f) => f.seriesKey).filter(Boolean));
        return items.filter((i) => favKeys.has(i.videoKey)
          || (i.seriesKey && favSeries.has(i.seriesKey))
          || i.episodes?.some((episode) => favKeys.has(episode.videoKey)));
      }
      return items;
    };
  }, [activeFilter, favorites]);

  const filteredRecent = useMemo(() => filterList(recentItems), [filterList, recentItems]);
  const filteredForYou = useMemo(() => filterList(forYouItems), [filterList, forYouItems]);
  const filteredCatalog = useMemo(() => filterList(catalogItems), [filterList, catalogItems]);

  // Ordem da Home: Continuar assistindo, Para voce, Novidades, Series, Filmes.
  // Cada titulo entra em uma fileira so: o que ja apareceu (inclusive em
  // Continuar assistindo) nao volta nas recomendacoes seguintes.
  const homeRows = useMemo(() => {
    const used = new Set<string>();
    for (const entry of continueItems) {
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
    const favoriteKeys = new Set(favorites.flatMap((favorite) => [favorite.videoKey, ...(favorite.episodes || []).map((e) => e.videoKey)]));
    const favoriteSeries = new Set(favorites.map((favorite) => favorite.seriesKey).filter(Boolean));
    const novelinhaCards: VideoItem[] = activeFilter === 'public'
      ? []
      : novelinhaGroups
          .filter((group) => group.episodes.length > 0)
          .filter((group) => activeFilter !== 'favorites' || favoriteSeries.has(group.seriesKey) || group.episodes.some((episode) => favoriteKeys.has(episode.videoKey)))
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

    // Novidades reserva os mais recentes primeiro; Para voce e exibida antes,
    // mas pega recomendacoes diferentes, sem repetir as novidades.
    const novidades = take([...filteredRecent, ...filteredCatalog]);
    const paraVoce = take([...filteredForYou, ...filteredCatalog, ...novelinhaCards]);
    // Lançamentos do catálogo público (filme e série do mundo, com capa).
    // Título que a pessoa já tem na fonte não repete: vale o da fonte.
    const sourceTitles = new Set(filteredCatalog.map((item) =>
      `media:${normalizeMediaKey(item.title, item.year)}`));
    const catalogOnly = (items: VideoItem[]) => activeFilter === 'telegram' || activeFilter === 'favorites'
      ? []
      : items.filter((item) => !sourceTitles.has(`media:${normalizeMediaKey(item.title, item.year)}`));
    const lancamentos = take(catalogOnly(catalogReleases));
    const series = take([
      ...filteredCatalog.filter(isSeriesItem),
      ...novelinhaCards,
      ...catalogOnly(catalogSeries),
    ]);
    const filmes = take([
      ...filteredCatalog.filter((item) => !isSeriesItem(item)),
      ...catalogOnly(catalogMovies),
    ]);

    return { paraVoce, novidades, lancamentos, series, filmes };
  }, [activeFilter, catalogMovies, catalogReleases, catalogSeries, continueItems, favorites, filteredCatalog, filteredForYou, filteredRecent, novelinhaGroups]);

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
            className="flex h-10 w-10 items-center justify-center overflow-hidden rounded-full yc-surface text-[14px] font-semibold text-[var(--yc-text)] shrink-0"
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
        <div className="no-scrollbar flex items-center gap-2 overflow-x-auto px-4 sm:px-7 py-0.5">
          {filterChips.map((chip) => {
            const active = activeFilter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => setActiveFilter(chip.id)}
                className={`h-9 shrink-0 rounded-full px-4 text-[13px] font-medium transition whitespace-nowrap ${
                  active
                    ? 'bg-violet-500/25 border border-violet-400/55 text-white shadow-[0_0_20px_rgba(124,58,237,0.22)] backdrop-blur-xl'
                    : 'yc-surface text-[var(--yc-text)] hover:border-white/20'
                }`}
              >
                {chip.label}
              </button>
            );
          })}

          {channels.slice(0, 10).map((ch) => (
            <button
              key={ch.id}
              type="button"
              onClick={() => onOpenChannel(ch)}
              className="inline-flex h-9 max-w-[160px] shrink-0 items-center gap-2 rounded-full yc-surface pl-1.5 pr-3.5 text-[12.5px] font-medium text-[var(--yc-text)] hover:border-white/20 transition whitespace-nowrap"
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full bg-white/10">
                {ch.photoUrl ? (
                  <img
                    src={ch.photoUrl}
                    alt={ch.title}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="text-[10px] font-semibold text-violet-300">
                    {ch.title.slice(0, 1).toUpperCase()}
                  </span>
                )}
              </span>
              <span className="truncate">{ch.title}</span>
            </button>
          ))}
        </div>

        {/* 1. Continuar assistindo */}
        {continueItems.length > 0 && (
          <HorizontalRow
            title="Continuar assistindo"
            actionLabel="Ver tudo"
            onAction={() => onOpenLibrary('continue')}
          >
            {continueItems.map((entry, idx) => {
              const pct =
                entry.durationSec > 0 ? Math.min(100, Math.round((entry.positionSec / entry.durationSec) * 100)) : 0;
              return (
                <button
                  key={entry.videoKey}
                  type="button"
                  onClick={() => onPlay(entry.video, catalogItems, entry.positionSec)}
                  className="w-[150px] sm:w-[164px] shrink-0 snap-start yc-card group"
                >
                  <div className="relative overflow-hidden rounded-2xl border border-[var(--yc-border)]">
                    <VideoPoster
                      src={entry.posterUrl}
                      title={entry.title}
                      year={entry.year}
                      aspect="poster"
                      priority={idx < 2}
                      className="w-full transition-transform duration-300 group-hover:scale-[1.03]"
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
              <div key={i} className="w-[150px] sm:w-[164px] shrink-0 space-y-2">
                <div className="yc-skeleton aspect-[3/4] w-full rounded-2xl" />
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

        {/* Seus canais do Telegram */}
        {channels.length > 0 && (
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
