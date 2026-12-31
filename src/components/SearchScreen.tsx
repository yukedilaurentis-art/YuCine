import React, { useMemo, useState } from 'react';
import { workDisplayTitle } from '../../shared/displayTitle';
import { Loader2, Search, X } from 'lucide-react';
import type { VideoItem } from '../../shared/types';
import { isFilmOrSeriesSearchResult, type CatalogGenreRow } from '../lib/catalog';
import { VideoPoster } from './VideoPoster';
import { EpisodeEditButton } from './EpisodeEdit';
import { YuCineLogo } from './YuCineLogo';
import { useIncremental } from '../lib/useIncremental';
import { dedupeByYouTubeVideoId, withoutYouTubeSourceItems } from '../lib/dedupe';

interface SearchScreenProps {
  results: VideoItem[];
  suggestions?: { movies: VideoItem[]; series: VideoItem[]; genres: CatalogGenreRow[] };
  loading: boolean;
  hasSearched: boolean;
  query: string;
  onQueryChange: (q: string) => void;
  onSearchSubmit: (q: string) => void;
  onPlay: (video: VideoItem, queue?: VideoItem[]) => void;
  onEditEpisode?: (item: VideoItem) => void;
}

// Busca geral só de obras (filme/série, sem celebridade) e fontes
// diferentes: item cuja fonte é o YouTube não entra aqui, ele só
// aparece em Fontes > YouTube. Mesmo youtubeVideoId com títulos
// diferentes deduplica. Ao abrir o filme/série, se tiver na fonte
// libera Assistir; se não tiver, fica detalhes/trailer.
function cleanSearchList(items: VideoItem[]): VideoItem[] {
  return dedupeByYouTubeVideoId(
    withoutYouTubeSourceItems(items).filter(isFilmOrSeriesSearchResult)
  );
}
export const SearchScreen: React.FC<SearchScreenProps> = ({
  results,
  suggestions,
  loading,
  hasSearched,
  query,
  onQueryChange,
  onSearchSubmit,
  onPlay,
  onEditEpisode,
}) => {
  const [selectedGenre, setSelectedGenre] = useState('');
  const cleanSuggestions = useMemo(() => (suggestions ? {
    movies: cleanSearchList(suggestions.movies),
    series: cleanSearchList(suggestions.series),
    genres: suggestions.genres
      .map((row) => ({ ...row, items: cleanSearchList(row.items) }))
      .filter((row) => row.items.length > 0),
  } : undefined), [suggestions]);
  const genreRows = cleanSuggestions?.genres || [];
  const activeGenre = useMemo(
    () => genreRows.find((row) => row.id === selectedGenre) || genreRows[0],
    [genreRows, selectedGenre]
  );
  const showSuggestions = !hasSearched && !query.trim() && Boolean(cleanSuggestions);
  const workResults = useMemo(() => cleanSearchList(results), [results]);
  const incremental = useIncremental(workResults, query, 60);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSearchSubmit(query);
  };

  const renderCard = (item: VideoItem, queue: VideoItem[], widthClass = 'w-full') => (
    <div key={item.videoKey} className={`relative yc-virtual-card ${widthClass}`}>
      <button type="button" onClick={() => onPlay(item, queue)} className="yc-card group w-full">
        <div className="relative overflow-hidden rounded-2xl border border-[var(--yc-border)]">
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
            className="w-full transition-transform duration-300 group-hover:scale-[1.03]"
          />
        </div>
        <p className="yc-card-title text-[13.5px] font-semibold text-[var(--yc-text)]">{workDisplayTitle(item)}</p>
        <div className="yc-card-sub flex items-center gap-1.5 text-[12px] yc-muted">
          <span className="truncate">
            {[item.year, item.source !== 'catalog' ? item.channelName : item.catalogKind === 'series' ? 'Série' : 'Filme', item.genre]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
      </button>
      <EpisodeEditButton item={item} onEditEpisode={onEditEpisode} />
    </div>
  );

  const renderRow = (label: string, items: VideoItem[]) => items.length > 0 && (
    <section key={label} className="space-y-3">
      <h2 className="font-display text-[19px] font-semibold text-[var(--yc-text)]">{label}</h2>
      <div className="no-scrollbar -mx-5 flex items-start gap-3.5 overflow-x-auto px-5 pb-1 sm:-mx-7 sm:px-7">
        {items.map((item) => renderCard(item, items, 'w-[150px] shrink-0 snap-start'))}
      </div>
    </section>
  );

  return (
    <div className="min-h-screen pb-36 pt-safe">
      <header className="flex items-center justify-between px-5 sm:px-7 pt-4 pb-2">
        <YuCineLogo size="md" />
      </header>

      <div className="mx-auto max-w-6xl space-y-5 px-5 sm:px-7 pt-2">
        <form onSubmit={handleSubmit} className="flex items-center gap-2.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 yc-muted" />
            <input
              type="search"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder="Filme ou série"
              className="h-[52px] w-full rounded-full yc-surface pl-12 pr-10 text-[15px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:outline-none focus:border-violet-500"
            />
            {query && (
              <button
                type="button"
                aria-label="Limpar busca"
                onClick={() => {
                  onQueryChange('');
                  onSearchSubmit('');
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

        {hasSearched && (
          <div className="flex items-baseline gap-2 min-w-0">
            <h1 className="font-display text-[19px] font-semibold text-[var(--yc-text)]">Resultados</h1>
            {workResults.length > 0 && (
              <span className="text-[13px] yc-muted font-mono-num">{workResults.length}</span>
            )}
            {loading && <Loader2 className="h-4 w-4 animate-spin yc-muted" aria-label="Buscando" />}
          </div>
        )}

        {showSuggestions && cleanSuggestions && (
          <div className="space-y-7">
            {renderRow('Filmes', cleanSuggestions.movies)}
            {renderRow('Séries', cleanSuggestions.series)}
            {genreRows.length > 0 && (
              <section className="space-y-3">
                <h2 className="font-display text-[19px] font-semibold text-[var(--yc-text)]">Gêneros</h2>
                <div className="no-scrollbar -mx-5 flex items-center gap-2.5 overflow-x-auto px-5 pb-1 sm:-mx-7 sm:px-7">
                  {genreRows.map((row) => {
                    const active = activeGenre?.id === row.id;
                    return (
                      <button
                        key={row.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSelectedGenre(row.id)}
                        className={`yc-chip h-10 shrink-0 rounded-full px-5 text-[13.5px] font-semibold transition whitespace-nowrap active:scale-95 ${
                          active
                            ? 'bg-violet-500/30 border border-violet-400/70 text-white backdrop-blur-xl'
                            : 'yc-surface text-[var(--yc-text)] hover:border-white/20'
                        }`}
                      >
                        {row.title}
                      </button>
                    );
                  })}
                </div>
                {activeGenre && (
                  <div className="no-scrollbar -mx-5 flex items-start gap-3.5 overflow-x-auto px-5 pb-1 sm:-mx-7 sm:px-7">
                    {activeGenre.items.map((item) =>
                      renderCard(item, activeGenre.items, 'w-[150px] shrink-0 snap-start'))}
                  </div>
                )}
              </section>
            )}
          </div>
        )}

        {!showSuggestions && (
          loading && workResults.length === 0 ? (
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 items-start">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="space-y-2">
                  <div className="yc-skeleton aspect-[3/4] w-full rounded-2xl" />
                  <div className="yc-skeleton h-4 w-4/5 rounded" />
                  <div className="yc-skeleton h-3 w-1/2 rounded" />
                </div>
              ))}
            </div>
          ) : hasSearched && workResults.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <Search className="h-9 w-9 yc-muted opacity-50 mb-3" />
              <p className="font-display text-[17px] font-medium text-[var(--yc-text)]">
                Nenhum filme ou série encontrado
              </p>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 items-start">
                {incremental.visible.map((item) => renderCard(item, workResults))}
              </div>
              {incremental.hasMore && <div ref={incremental.sentinelRef} className="h-10" aria-hidden="true" />}
            </>
          )
        )}
      </div>
    </div>
  );
};
