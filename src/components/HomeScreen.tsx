import React, { useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Play, Plus, Search, Star } from 'lucide-react';
import type { ChannelItem, UserRatingRecord, VideoItem, WatchProgress } from '../../shared/types';
import { normalizeMediaKey } from '../lib/dedupe';
import { formatDuration, formatRemaining } from '../lib/format';
import { VideoPoster } from './VideoPoster';
import { YuCineLogo } from './YuCineLogo';

export interface NovelinhaGroup {
  seriesKey: string;
  title: string;
  posterUrl: string;
  posterIsCustom?: boolean;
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
  loading: boolean;
  onPlay: (video: VideoItem, queue?: VideoItem[], startAt?: number) => void;
  onToggleFavorite: (video: VideoItem) => void;
  onOpenSearch: () => void;
  onOpenChannel: (channel: ChannelItem) => void;
  onOpenProfile: () => void;
  onOpenLibrary: (section: 'favorites' | 'continue') => void;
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

export const HomeScreen: React.FC<HomeScreenProps> = ({
  userName,
  userPhoto,
  featured,
  continueItems,
  novelinhaGroups,
  favorites,
  ratings,
  channels,
  recentItems,
  forYouItems,
  catalogItems,
  loading,
  onPlay,
  onToggleFavorite,
  onOpenSearch,
  onOpenChannel,
  onOpenProfile,
  onOpenLibrary,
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
      if (activeFilter === 'telegram') return items.filter((i) => i.source === 'telegram');
      if (activeFilter === 'public') return items.filter((i) => i.source !== 'telegram');
      if (activeFilter === 'favorites') {
        const favKeys = new Set(favorites.map((f) => f.videoKey));
        return items.filter((i) => favKeys.has(i.videoKey));
      }
      return items;
    };
  }, [activeFilter, favorites]);

  const filteredRecent = useMemo(() => filterList(recentItems), [filterList, recentItems]);
  const filteredForYou = useMemo(() => filterList(forYouItems), [filterList, forYouItems]);
  const filteredCatalog = useMemo(() => {
    const all = filterList(catalogItems);
    return all.length > 14 ? all.slice(14) : all;
  }, [filterList, catalogItems]);
  const activeFeatured = useMemo(() => {
    if (activeFilter === 'all') return featured;
    const pool = filterList(recentItems);
    return pool[0] || featured;
  }, [activeFilter, featured, filterList, recentItems]);

  const featuredIsFav = activeFeatured ? favorites.some((f) => f.videoKey === activeFeatured.videoKey) : false;
  const featuredRating = activeFeatured
    ? ratings[normalizeMediaKey(activeFeatured.rawTitle || activeFeatured.title, activeFeatured.year)]?.stars || 0
    : 0;

  return (
    <div className="min-h-screen pb-36 pt-safe">
      {/* Top Header matching Reference Image 1 */}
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
        {/* Top Interactive Liquid Glass Filter Chips + Quick Followed Channels */}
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

        {/* Featured Hero Card matching Reference Image 1 */}
        <div className="px-4 sm:px-7">
          {loading && !activeFeatured ? (
            <div className="yc-skeleton aspect-[16/10] sm:aspect-[21/9] w-full rounded-[26px]" />
          ) : activeFeatured ? (
            <div className="group relative overflow-hidden rounded-[26px] border border-[var(--yc-border)] shadow-2xl shadow-black/55">
              <button
                type="button"
                onClick={() => onPlay(activeFeatured, recentItems)}
                className="block w-full text-left"
              >
                <VideoPoster
                  src={activeFeatured.posterUrl}
                  title={activeFeatured.title}
                  preferWebPoster={Boolean(!activeFeatured.posterIsCustom && (activeFeatured.episodes?.length || (activeFeatured.episodeNumber && activeFeatured.seriesTitle)))}
                  webPosterTitle={activeFeatured.seriesTitle || activeFeatured.title}
                  year={activeFeatured.year}
                  aspect="hero"
                  priority
                  className="sm:aspect-[21/9] w-full"
                />
                <div
                  className="absolute inset-0"
                  style={{
                    background:
                      'linear-gradient(180deg, rgba(0,0,0,0.06) 0%, rgba(0,0,0,0.34) 46%, rgba(0,0,0,0.92) 100%)',
                  }}
                />
              </button>

              <div className="pointer-events-none absolute inset-x-0 bottom-0 p-5 sm:p-7 space-y-3">
                <div>
                  <p className="text-[10.5px] font-semibold tracking-[0.16em] text-violet-300 uppercase">
                    Destaque
                  </p>
                  <h1 className="mt-1 font-display text-[24px] sm:text-[34px] font-bold leading-tight text-white line-clamp-2 text-balance">
                    {activeFeatured.title}
                  </h1>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[12.5px] text-white/75">
                    {activeFeatured.year && <span className="font-mono-num">{activeFeatured.year}</span>}
                    {activeFeatured.year && activeFeatured.audioType && <span aria-hidden="true">·</span>}
                    {activeFeatured.audioType && (
                      <span className="font-medium text-white/90">{activeFeatured.audioType}</span>
                    )}
                    {(activeFeatured.episodes?.length || activeFeatured.duration > 0) && (
                      <>
                        {(activeFeatured.year || activeFeatured.audioType) && <span aria-hidden="true">·</span>}
                        <span className="font-mono-num">{activeFeatured.episodes?.length ? `${activeFeatured.episodes.length} episódios` : formatDuration(activeFeatured.duration)}</span>
                      </>
                    )}
                    {featuredRating > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 text-amber-300 font-mono-num font-medium">
                          <Star className="h-3.5 w-3.5 fill-current" />
                          {featuredRating}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="pointer-events-auto flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => onPlay(activeFeatured, recentItems)}
                    className="inline-flex h-10 items-center gap-2 rounded-full bg-white px-5 text-[14px] font-semibold text-black shadow-lg shadow-black/40 transition active:scale-95"
                  >
                    <Play className="h-4 w-4 fill-current" />
                    <span>Assistir</span>
                  </button>
                  <button
                    type="button"
                    aria-label={featuredIsFav ? 'Remover dos favoritos' : 'Favoritar'}
                    onClick={() => onToggleFavorite(activeFeatured)}
                    className={`flex h-10 w-10 items-center justify-center rounded-full yc-surface text-white transition active:scale-95 ${
                      featuredIsFav ? 'border-violet-400/70 bg-violet-500/35' : ''
                    }`}
                  >
                    {featuredIsFav ? <Check className="h-4.5 w-4.5" /> : <Plus className="h-5 w-5" />}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="relative flex aspect-[16/10] sm:aspect-[21/9] w-full items-end overflow-hidden rounded-[26px] border border-[var(--yc-border)] p-5 sm:p-7"
              style={{ background: 'linear-gradient(135deg, #2a1454 0%, #12082e 55%, #000000 100%)' }}>
              <div>
                <p className="text-[10.5px] font-semibold tracking-[0.16em] text-violet-300 uppercase">Destaque</p>
                <h1 className="mt-1 font-display text-[24px] sm:text-[34px] font-bold leading-tight text-white">YuCine</h1>
              </div>
            </div>
          )}
        </div>

        {/* Continuar Assistindo */}
        {continueItems.length > 0 && (
          <HorizontalRow
            title="Continuar Assistindo"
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
                  onClick={() => onPlay(entry.video, recentItems, entry.positionSec)}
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

        {/* Novelinhas (grouped per work in episode sequence from user's followed Telegram channels) */}
        {novelinhaGroups.length > 0 && activeFilter !== 'public' && (
          <HorizontalRow title="Novelinhas">
            {novelinhaGroups.map((group, idx) => (
              <button
                key={`nov_${group.seriesKey}`}
                type="button"
                onClick={() => onPlay({ ...group.episodes[0], title: group.title, seriesTitle: group.title, seriesKey: group.seriesKey, posterUrl: group.posterUrl || group.episodes[0].posterUrl, posterIsCustom: group.posterIsCustom, duration: 0, episodeNumber: undefined, episodes: group.episodes }, group.episodes)}
                className="w-[150px] sm:w-[164px] shrink-0 snap-start yc-card group"
              >
                <div className="relative overflow-hidden rounded-2xl border border-[var(--yc-border)]">
                  <VideoPoster
                    src={group.posterUrl}
                    title={group.title}
                    preferWebPoster={!group.posterIsCustom}
                    webPosterTitle={group.title}
                    aspect="poster"
                    priority={idx < 2}
                    className="w-full transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                  <span className="absolute bottom-2 right-2 rounded-lg bg-black/70 backdrop-blur-md px-1.5 py-0.5 text-[10.5px] text-white font-mono-num">
                    {group.episodes.length} {group.episodes.length === 1 ? 'ep' : 'eps'}
                  </span>
                </div>
                <p className="yc-card-title text-[13.5px] font-semibold text-[var(--yc-text)]">{group.title}</p>
                <p className="yc-card-sub text-[11.5px] yc-muted">{group.audioType || '\u00a0'}</p>
              </button>
            ))}
          </HorizontalRow>
        )}

        {/* Novidades (2:3 Posters with generous spacing, audio badge quietly below) */}
        <HorizontalRow title="Novidades">
          {loading && filteredRecent.length === 0
            ? Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="w-[150px] sm:w-[164px] shrink-0 space-y-2">
                  <div className="yc-skeleton aspect-[3/4] w-full rounded-2xl" />
                  <div className="yc-skeleton h-9 w-full rounded" />
                  <div className="yc-skeleton h-4 w-2/3 rounded" />
                </div>
              ))
            : filteredRecent.map((item, idx) => (
                <button
                  key={item.videoKey}
                  type="button"
                  onClick={() => onPlay(item, filteredRecent)}
                  className="w-[150px] sm:w-[164px] shrink-0 snap-start yc-card group"
                >
                  <div className="relative overflow-hidden rounded-2xl border border-[var(--yc-border)]">
                    <VideoPoster
                      src={item.posterUrl}
                      title={item.title}
                      year={item.year}
                      preferWebPoster={Boolean(!item.posterIsCustom && (item.episodes?.length || (item.episodeNumber && item.seriesTitle)))}
                      webPosterTitle={item.seriesTitle || item.title}
                      aspect="poster"
                      priority={idx < 4}
                      className="w-full transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                    {(item.episodes?.length || item.duration > 0) && (
                      <span className="absolute bottom-2 right-2 rounded-lg bg-black/70 backdrop-blur-md px-1.5 py-0.5 text-[10.5px] text-white font-mono-num">
                        {item.episodes?.length ? `${item.episodes.length} eps` : formatDuration(item.duration)}
                      </span>
                    )}
                  </div>
                  <p className="yc-card-title text-[13.5px] font-semibold text-[var(--yc-text)]">{item.title}</p>
                  <p className="yc-card-sub text-[11.5px] yc-muted">
                    {[item.year, item.audioType].filter(Boolean).join(' · ') || '\u00a0'}
                  </p>
                </button>
              ))}
        </HorizontalRow>

        {/* Para você */}
        {filteredForYou.length > 0 && (
          <HorizontalRow title="Para você">
            {filteredForYou.map((item, idx) => (
              <button
                key={`fy_${item.videoKey}`}
                type="button"
                onClick={() => onPlay(item, filteredForYou)}
                className="w-[150px] sm:w-[164px] shrink-0 snap-start yc-card group"
              >
                <div className="relative overflow-hidden rounded-2xl border border-[var(--yc-border)]">
                  <VideoPoster
                    src={item.posterUrl}
                    title={item.title}
                    year={item.year}
                    preferWebPoster={Boolean(!item.posterIsCustom && (item.episodes?.length || (item.episodeNumber && item.seriesTitle)))}
                    webPosterTitle={item.seriesTitle || item.title}
                    aspect="poster"
                    priority={false}
                    className="w-full transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                  {(item.episodes?.length || item.duration > 0) && (
                    <span className="absolute bottom-2 right-2 rounded-lg bg-black/70 backdrop-blur-md px-1.5 py-0.5 text-[10.5px] text-white font-mono-num">
                      {item.episodes?.length ? `${item.episodes.length} eps` : formatDuration(item.duration)}
                    </span>
                  )}
                </div>
                <p className="yc-card-title text-[13.5px] font-semibold text-[var(--yc-text)]">{item.title}</p>
                {(item.year || item.audioType) && (
                  <p className="truncate text-[11.5px] yc-muted">
                    {[item.year, item.audioType].filter(Boolean).join(' · ')}
                  </p>
                )}
              </button>
            ))}
          </HorizontalRow>
        )}

        {/* Filmes e séries */}
        {filteredCatalog.length > 0 && (
          <HorizontalRow title="Filmes e séries">
            {filteredCatalog.map((item, idx) => (
              <button
                key={`cat_${item.videoKey}`}
                type="button"
                onClick={() => onPlay(item, filteredCatalog)}
                className="w-[150px] sm:w-[164px] shrink-0 snap-start yc-card group"
              >
                <div className="relative overflow-hidden rounded-2xl border border-[var(--yc-border)]">
                  <VideoPoster
                    src={item.posterUrl}
                    title={item.title}
                    year={item.year}
                    preferWebPoster={Boolean(!item.posterIsCustom && (item.episodes?.length || (item.episodeNumber && item.seriesTitle)))}
                    webPosterTitle={item.seriesTitle || item.title}
                    aspect="poster"
                    priority={false}
                    className="w-full transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                  {(item.episodes?.length || item.duration > 0) && (
                    <span className="absolute bottom-2 right-2 rounded-lg bg-black/70 backdrop-blur-md px-1.5 py-0.5 text-[10.5px] text-white font-mono-num">
                      {item.episodes?.length ? `${item.episodes.length} eps` : formatDuration(item.duration)}
                    </span>
                  )}
                </div>
                <p className="yc-card-title text-[13.5px] font-semibold text-[var(--yc-text)]">{item.title}</p>
                {(item.year || item.audioType) && (
                  <p className="truncate text-[11.5px] yc-muted">
                    {[item.year, item.audioType].filter(Boolean).join(' · ')}
                  </p>
                )}
              </button>
            ))}
          </HorizontalRow>
        )}
      </div>
    </div>
  );
};
