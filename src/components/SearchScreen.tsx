import React, { useMemo, useState } from 'react';
import { Check, ChevronDown, Search, SlidersHorizontal, X } from 'lucide-react';
import type { ChannelItem, VideoItem } from '../../shared/types';
import { formatDuration } from '../lib/format';
import { VideoPoster } from './VideoPoster';
import { EpisodeEditButton } from './EpisodeEdit';
import { YuCineLogo } from './YuCineLogo';

interface SearchScreenProps {
  channels: ChannelItem[];
  publicSources: ChannelItem[];
  results: VideoItem[];
  suggestions?: { movies: VideoItem[]; series: VideoItem[] };
  loading: boolean;
  hasSearched: boolean;
  query: string;
  selectedSource: string;
  onQueryChange: (q: string) => void;
  onSourceChange: (sourceId: string) => void;
  onSearchSubmit: (q: string, sourceId: string) => void;
  onPlay: (video: VideoItem, queue?: VideoItem[]) => void;
  onOpenChannel: (channel: ChannelItem) => void;
  onEditEpisode?: (item: VideoItem) => void;
}

export const SearchScreen: React.FC<SearchScreenProps> = ({
  channels,
  publicSources,
  results,
  suggestions,
  loading,
  hasSearched,
  query,
  selectedSource,
  onQueryChange,
  onSourceChange,
  onSearchSubmit,
  onPlay,
  onOpenChannel,
  onEditEpisode,
}) => {
  const [sourceModalOpen, setSourceModalOpen] = useState(false);

  const sourceLabel = useMemo(() => {
    if (selectedSource === 'all') return 'Todos';
    const tg = channels.find((c) => c.id === selectedSource);
    if (tg) return tg.title;
    const pub = publicSources.find((p) => p.id === selectedSource);
    return pub?.title || 'Todos';
  }, [selectedSource, channels, publicSources]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSearchSubmit(query, selectedSource);
  };

  const selectSource = (id: string) => {
    onSourceChange(id);
    setSourceModalOpen(false);
    onSearchSubmit(query, id);
  };

  return (
    <div className="min-h-screen pb-36 pt-safe">
      <header className="flex items-center justify-between px-5 sm:px-7 pt-4 pb-2">
        <YuCineLogo size="md" />
      </header>

      <div className="mx-auto max-w-6xl space-y-5 px-5 sm:px-7 pt-2">
        {/* Large Rounded Search Bar + Round Search Button */}
        <form onSubmit={handleSubmit} className="flex items-center gap-2.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 yc-muted" />
            <input
              type="search"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder="Filme, série ou canal"
              className="h-[52px] w-full rounded-full yc-surface pl-12 pr-10 text-[15px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:outline-none focus:border-violet-500"
            />
            {query && (
              <button
                type="button"
                aria-label="Limpar busca"
                onClick={() => {
                  onQueryChange('');
                  onSearchSubmit('', selectedSource);
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 flex h-8 w-8 items-center justify-center rounded-full yc-muted hover:text-[var(--yc-text)]"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          <button
            type="submit"
            aria-label="Pesquisar"
            className="flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-blue-500 to-violet-600 text-white shadow-lg shadow-black/40 active:scale-95 transition"
          >
            <Search className="h-5 w-5" />
          </button>
        </form>

        {/* Show "Resultados" ONLY after the user actually searched; Source filter always visible */}
        <div className="flex items-center justify-between gap-3">
          {hasSearched ? (
            <div className="flex items-baseline gap-2 min-w-0">
              <h1 className="font-display text-[19px] font-semibold text-[var(--yc-text)]">Resultados</h1>
              {results.length > 0 && (
                <span className="text-[13px] yc-muted font-mono-num">{results.length}</span>
              )}
            </div>
          ) : (
            <div />
          )}

          <button
            type="button"
            onClick={() => setSourceModalOpen(true)}
            className="inline-flex h-10 max-w-[190px] items-center gap-2 rounded-full yc-surface px-4 text-[13.5px] font-medium text-[var(--yc-text)] hover:border-white/20 transition shrink-0"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-violet-400 shrink-0" />
            <span className="truncate">{sourceLabel}</span>
            <ChevronDown className="h-3.5 w-3.5 yc-muted shrink-0" />
          </button>
        </div>

        {/* User Channels Row */}
        {channels.length > 0 && (
          <div className="no-scrollbar flex gap-3.5 overflow-x-auto pb-1">
            {channels.map((ch) => (
              <button
                key={ch.id}
                type="button"
                onClick={() => onOpenChannel(ch)}
                className="flex w-[68px] shrink-0 flex-col items-center gap-1.5 text-center"
              >
                <div className="flex h-[56px] w-[56px] items-center justify-center overflow-hidden rounded-full ring-1 ring-[var(--yc-border)] bg-[var(--yc-surface-solid)]">
                  {ch.photoUrl ? (
                    <img
                      src={ch.photoUrl}
                      alt={ch.title}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span className="font-display text-sm font-semibold text-violet-400">
                      {ch.title.slice(0, 2).toUpperCase()}
                    </span>
                  )}
                </div>
                <span className="w-full truncate text-[11.5px] yc-muted">{ch.title}</span>
              </button>
            ))}
          </div>
        )}

        {!hasSearched && !query.trim() && suggestions && (suggestions.movies.length > 0 || suggestions.series.length > 0) && (
          <div className="space-y-6">
            {([['Filmes', suggestions.movies], ['Séries', suggestions.series]] as const).map(([label, items]) => items.length > 0 && (
              <section key={label} className="space-y-3">
                <h2 className="font-display text-[19px] font-semibold text-[var(--yc-text)]">{label}</h2>
                <div className="no-scrollbar -mx-5 flex items-start gap-3.5 overflow-x-auto px-5 pb-1 sm:-mx-7 sm:px-7">
                  {items.map((item) => (
                    <div key={item.videoKey} className="relative w-[150px] shrink-0 snap-start">
                    <button type="button" onClick={() => onPlay(item, items)} className="yc-card group w-full">
                      <div className="relative overflow-hidden rounded-2xl border border-[var(--yc-border)]">
                        <VideoPoster src={item.posterUrl} title={item.title} channelName={item.channelName} year={item.year} customPoster={item.posterIsCustom} preferWebPoster={Boolean(!item.posterIsCustom && (item.posterSearchTitle || (item.episodeNumber && item.seriesTitle && item.seriesTitle !== item.channelName)))} webPosterTitle={item.posterSearchTitle || item.seriesTitle || item.title} aspect="poster" className="w-full transition-transform duration-300 group-hover:scale-[1.03]" />
                        {(item.catalogOnly || item.episodes?.length || item.duration > 0) && <span className="absolute bottom-2 right-2 rounded-lg bg-black/75 px-2 py-0.5 text-[11px] font-medium text-white font-mono-num">{item.hasSource ? 'Na sua fonte' : item.catalogOnly ? 'Trailer' : item.episodes?.length ? `${item.episodes.length} eps` : formatDuration(item.duration)}</span>}
                      </div>
                      <p className="yc-card-title text-[13.5px] font-semibold text-[var(--yc-text)]">{item.title}</p>
                      <div className="yc-card-sub flex items-center gap-1.5 text-[12px] yc-muted">
                        <span className="truncate">{item.catalogOnly ? [item.year, item.genre].filter(Boolean).join(' · ') : item.channelName}</span>
                      </div>
                    </button>
                    <EpisodeEditButton item={item} onEditEpisode={onEditEpisode} />
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}

        {/* Results Grid */}
        {loading ? (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 items-start">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="space-y-2">
                <div className="yc-skeleton aspect-[3/4] w-full rounded-2xl" />
                <div className="yc-skeleton h-4 w-4/5 rounded" />
                <div className="yc-skeleton h-3 w-1/2 rounded" />
              </div>
            ))}
          </div>
        ) : hasSearched && results.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <Search className="h-9 w-9 yc-muted opacity-50 mb-3" />
            <p className="font-display text-[17px] font-medium text-[var(--yc-text)]">
              Nenhum vídeo encontrado
            </p>
          </div>
        ) : !hasSearched && !query.trim() && suggestions && (suggestions.movies.length > 0 || suggestions.series.length > 0) ? null : (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 items-start">
            {results.map((item) => (
              <div key={item.videoKey} className="relative w-full">
              <button
                type="button"
                onClick={() => onPlay(item, results)}
                className="yc-card group w-full"
              >
                <div className="relative overflow-hidden rounded-2xl border border-[var(--yc-border)]">
                  <VideoPoster
                    src={item.posterUrl}
                    title={item.title}
                    channelName={item.channelName}
                    year={item.year}
                    customPoster={item.posterIsCustom} preferWebPoster={Boolean(!item.posterIsCustom && (item.posterSearchTitle || (item.episodeNumber && item.seriesTitle && item.seriesTitle !== item.channelName)))}
                    webPosterTitle={item.posterSearchTitle || item.seriesTitle || item.title}
                    aspect="poster"
                    className="w-full transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                  {(item.catalogOnly || item.episodes?.length || item.duration > 0) && (
                    <span className="absolute bottom-2 right-2 rounded-lg bg-black/75 px-2 py-0.5 text-[11px] font-medium text-white font-mono-num">
                      {item.hasSource ? 'Na sua fonte' : item.catalogOnly ? 'Trailer' : item.episodes?.length ? `${item.episodes.length} eps` : formatDuration(item.duration)}
                    </span>
                  )}
                </div>
                <p className="yc-card-title text-[13.5px] font-semibold text-[var(--yc-text)]">{item.title}</p>
                <div className="yc-card-sub flex items-center gap-1.5 text-[12px] yc-muted">
                  <span className="truncate">{item.catalogOnly ? [item.year, item.genre].filter(Boolean).join(' · ') : item.channelName}</span>
                </div>
              </button>
              <EpisodeEditButton item={item} onEditEpisode={onEditEpisode} />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Centered Frosted-Glass Source Picker */}
      {sourceModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center px-6 py-24"
          onClick={() => setSourceModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="yc-glass-panel w-full max-w-[320px] max-h-[60vh] overflow-y-auto rounded-[24px] p-3 yc-fade-up"
          >
            <div className="flex items-center justify-between px-3 py-2 border-b yc-divider">
              <span className="font-display text-[15px] font-semibold text-[var(--yc-text)]">Fonte</span>
              <button
                type="button"
                aria-label="Fechar"
                onClick={() => setSourceModalOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full yc-muted hover:text-[var(--yc-text)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-1 flex flex-col">
              <button
                type="button"
                onClick={() => selectSource('all')}
                className="flex h-12 items-center justify-between rounded-xl px-3 text-left text-[14px] font-medium text-[var(--yc-text)] hover:bg-white/10 transition"
              >
                <span>Todos</span>
                {selectedSource === 'all' && <Check className="h-4 w-4 text-violet-400" />}
              </button>

              {channels.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => selectSource(ch.id)}
                  className="flex h-12 items-center justify-between gap-2.5 rounded-xl px-3 text-left text-[14px] font-medium text-[var(--yc-text)] hover:bg-white/10 transition"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-violet-500/20">
                      {ch.photoUrl ? (
                        <img src={ch.photoUrl} alt={ch.title} referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                      ) : (
                        <span className="text-[11px] font-semibold text-violet-400">
                          {ch.title.slice(0, 1).toUpperCase()}
                        </span>
                      )}
                    </div>
                    <span className="truncate">{ch.title}</span>
                  </div>
                  {selectedSource === ch.id && <Check className="h-4 w-4 text-violet-400 shrink-0" />}
                </button>
              ))}

              <div className="my-1 border-t yc-divider" />

              {publicSources.map((src) => (
                <button
                  key={src.id}
                  type="button"
                  onClick={() => selectSource(src.id)}
                  className="flex h-12 items-center justify-between gap-2.5 rounded-xl px-3 text-left text-[14px] font-medium text-[var(--yc-text)] hover:bg-white/10 transition"
                >
                  <span className="truncate">{src.title}</span>
                  {selectedSource === src.id && <Check className="h-4 w-4 text-violet-400 shrink-0" />}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
