import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, Clapperboard, Heart, ListPlus, Pencil, Play, Star } from 'lucide-react';
import type { UserWatchList, VideoItem } from '../../shared/types';
import { enrichCatalogItem, fetchCatalogEpisodes, type CatalogEpisode } from '../lib/catalog';
import { sameWork } from '../lib/catalogLink';
import { formatDuration } from '../lib/format';
import { VideoPoster } from './VideoPoster';

// Tela do catálogo, tipo Stremio/Letterboxd: capa, nome, ano, gênero,
// sinopse, avaliar, favoritar, lista e editar. Filme: Assistir só com
// fonte da pessoa; sem fonte, só trailer. Série: temporada por
// temporada, episódio por episódio; episódio com fonte assiste,
// episódio sem fonte não assiste (só mostra que existe).
interface CatalogScreenProps {
  item: VideoItem;
  // Item da fonte da pessoa que casa com este título (filme ou série).
  sourceItem?: VideoItem | null;
  searchingSource?: boolean;
  isFavorite?: boolean;
  userRating?: number;
  userRatingComment?: string;
  lists?: UserWatchList[];
  onBack: () => void;
  onWatch: (video: VideoItem, queue?: VideoItem[]) => void;
  onToggleFavorite?: (item: VideoItem) => void;
  onToggleListVideo?: (listId: string, item: VideoItem) => void;
  onCreateListWithVideo?: (name: string, item: VideoItem) => void;
  onRate?: (item: VideoItem, stars: number, comment?: string) => void;
  onEdit?: (item: VideoItem) => void;
}

export const CatalogScreen: React.FC<CatalogScreenProps> = ({
  item: initialItem,
  sourceItem,
  searchingSource,
  isFavorite,
  userRating = 0,
  userRatingComment = '',
  lists,
  onBack,
  onWatch,
  onToggleFavorite,
  onToggleListVideo,
  onCreateListWithVideo,
  onRate,
  onEdit,
}) => {
  const [item, setItem] = useState(initialItem);
  const [episodes, setEpisodes] = useState<CatalogEpisode[]>([]);
  const [episodesLoading, setEpisodesLoading] = useState(false);
  const [seasonFilter, setSeasonFilter] = useState<number | null>(null);
  const [trailerOpen, setTrailerOpen] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [rateOpen, setRateOpen] = useState(false);
  const [draftStars, setDraftStars] = useState(0);
  const [draftComment, setDraftComment] = useState('');
  const [newListName, setNewListName] = useState('');
  const trailerRef = useRef<HTMLVideoElement>(null);

  const isSeries = (item.catalogKind || item.kindOverride) === 'series';

  useEffect(() => { setItem(initialItem); }, [initialItem]);
  useEffect(() => {
    setDraftStars(userRating);
    setDraftComment(userRatingComment);
  }, [userRating, userRatingComment, initialItem.videoKey]);

  useEffect(() => {
    let alive = true;
    void enrichCatalogItem(initialItem).then((enriched) => {
      if (alive) setItem((prev) => ({
        ...enriched,
        title: prev.title,
        titleIsCustom: prev.titleIsCustom,
        posterUrl: prev.posterIsCustom ? prev.posterUrl : enriched.posterUrl,
        posterIsCustom: prev.posterIsCustom,
        catalogKey: prev.catalogKey || enriched.catalogKey,
        hasSource: prev.hasSource,
        linkedSource: prev.linkedSource,
        episodes: prev.episodes,
      }));
    });
    if ((initialItem.catalogKind || initialItem.kindOverride) === 'series') {
      setEpisodesLoading(true);
      void fetchCatalogEpisodes(initialItem).then((list) => {
        if (alive) { setEpisodes(list); setEpisodesLoading(false); }
      });
    }
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialItem.videoKey]);

  // Fonte vinculada dentro do card da biblioteca, ou fonte achada ao abrir.
  const effectiveSource = sourceItem || item.linkedSource || null;
  // Episódios que a fonte da pessoa tem, por temporada x episódio.
  const sourceEpisodes = useMemo(() => {
    const map = new Map<string, VideoItem>();
    for (const episode of [...(effectiveSource?.episodes || []), ...(item.episodes || [])]) {
      map.set(`${episode.seasonNumber || 1}x${episode.episodeNumber || 0}`, episode);
    }
    if (effectiveSource && !effectiveSource.episodes?.length && effectiveSource.episodeNumber) {
      map.set(`${effectiveSource.seasonNumber || 1}x${effectiveSource.episodeNumber}`, effectiveSource);
    }
    return map;
  }, [effectiveSource, item.episodes]);
  // Episodios oficiais + episodios que so existem na fonte: se o catalogo
  // nao conhece a serie (ou conhece pela metade), a fonte vinculada nao
  // some da tela.
  const displayEpisodes = useMemo<CatalogEpisode[]>(() => {
    const byKey = new Map<string, CatalogEpisode>();
    for (const episode of episodes) byKey.set(`${episode.season}x${episode.episode}`, episode);
    for (const [key, source] of sourceEpisodes) {
      if (!byKey.has(key)) {
        byKey.set(key, {
          season: source.seasonNumber || 1,
          episode: source.episodeNumber || 0,
          name: `Episódio ${source.episodeNumber || ''}`.trim(),
          airdate: '',
          runtime: source.duration ? Math.round(source.duration / 60) : 0,
        });
      }
    }
    return [...byKey.values()].sort((a, b) => a.season - b.season || a.episode - b.episode);
  }, [episodes, sourceEpisodes]);
  const seasons = useMemo(
    () => [...new Set(displayEpisodes.map((ep) => ep.season))].sort((a, b) => a - b),
    [displayEpisodes]
  );
  const selectedSeason = seasonFilter !== null && seasons.includes(seasonFilter) ? seasonFilter : seasons[0];
  const visibleEpisodes = displayEpisodes.filter((ep) => ep.season === selectedSeason);
  const sourceQueue = useMemo(
    () => [...sourceEpisodes.values()].sort((a, b) =>
      (a.seasonNumber || 1) - (b.seasonNumber || 1) || (a.episodeNumber || 0) - (b.episodeNumber || 0)),
    [sourceEpisodes]
  );
  const movieSource = !isSeries ? (effectiveSource?.episodes?.[0] || effectiveSource) : null;
  const canWatchMovie = Boolean(movieSource);
  const firstSourceEpisode = sourceQueue[0];

  const openTrailer = () => {
    setTrailerOpen(true);
    window.setTimeout(() => { void trailerRef.current?.play().catch(() => undefined); }, 60);
  };

  return (
    <div className="fixed inset-0 z-[45] overflow-y-auto yc-bg-fixed pb-36">
      <header className="sticky top-0 z-20 flex items-center gap-3 px-5 sm:px-7 py-3 pt-safe bg-[var(--yc-bg)]/90 backdrop-blur-xl border-b yc-divider">
        <button type="button" aria-label="Voltar" onClick={onBack} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]">
          <ChevronLeft className="h-5 w-5" />
        </button>
        <h1 className="font-display text-[19px] font-semibold truncate text-[var(--yc-text)] flex-1">{item.title}</h1>
        {onEdit && (
          <button type="button" aria-label="Editar" onClick={() => onEdit(item)} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]">
            <Pencil className="h-4 w-4" />
          </button>
        )}
      </header>

      <div className="mx-auto max-w-3xl px-5 sm:px-7 pt-3 space-y-4">
        <div className="flex items-start gap-4">
          <div className="w-[118px] shrink-0 overflow-hidden rounded-2xl border border-[var(--yc-border)]">
            <VideoPoster src={item.posterUrl} title={item.title} year={item.year} customPoster={item.posterIsCustom} officialPosterOnly directPosterIsOfficial={item.source === 'catalog'} aspect="poster" priority className="w-full" />
          </div>
          <div className="min-w-0 space-y-2 pt-0.5">
            <h2 className="font-display text-[22px] font-bold leading-tight text-[var(--yc-text)]">{item.title}</h2>
            <p className="text-[12.5px] yc-muted font-mono-num">
              {[isSeries ? 'Série' : 'Filme', item.year, item.genre,
                !isSeries && item.duration > 0 ? formatDuration(item.duration) : '',
                isSeries && displayEpisodes.length ? `${displayEpisodes.length} episódios` : '']
                .filter(Boolean).join(' · ')}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {canWatchMovie && movieSource && (
                <button type="button" onClick={() => onWatch(movieSource)} className="inline-flex h-10 shrink-0 items-center gap-2 rounded-full bg-white px-5 text-[14px] font-semibold text-black shadow-lg shadow-black/40 transition active:scale-95">
                  <Play className="h-4 w-4 fill-current" /><span>Assistir</span>
                </button>
              )}
              {isSeries && firstSourceEpisode && (
                <button type="button" onClick={() => onWatch(firstSourceEpisode, sourceQueue)} className="inline-flex h-10 shrink-0 items-center gap-2 rounded-full bg-white px-5 text-[14px] font-semibold text-black shadow-lg shadow-black/40 transition active:scale-95">
                  <Play className="h-4 w-4 fill-current" /><span>Assistir</span>
                </button>
              )}
              {item.trailerUrl && (
                <button type="button" onClick={openTrailer} className="inline-flex h-10 shrink-0 items-center gap-2 rounded-full yc-surface px-4 text-[13.5px] font-semibold text-[var(--yc-text)] transition active:scale-95">
                  <Clapperboard className="h-4 w-4" /><span>Trailer</span>
                </button>
              )}
              {(onToggleListVideo || onCreateListWithVideo) && (
                <button type="button" aria-label="Adicionar à lista" onClick={() => setListOpen((v) => !v)} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)] transition active:scale-95">
                  <ListPlus className="h-4 w-4" />
                </button>
              )}
              {onToggleFavorite && (
                <button type="button" aria-label={isFavorite ? 'Favoritado' : 'Favoritar'} onClick={() => onToggleFavorite(item)} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)] transition active:scale-95">
                  <Heart className={`h-4 w-4 ${isFavorite ? 'fill-red-500 text-red-500' : ''}`} />
                </button>
              )}
              {onRate && (
                <button type="button" onClick={() => setRateOpen((v) => !v)} className={`inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full px-4 text-[13.5px] font-semibold transition active:scale-95 ${userRating > 0 ? 'bg-amber-500/20 border border-amber-400/40 text-amber-300' : 'yc-surface text-[var(--yc-text)]'}`}>
                  <Star className={`h-4 w-4 ${userRating > 0 ? 'fill-current' : ''}`} />
                  <span>{userRating > 0 ? `Nota ${userRating}` : 'Avaliar'}</span>
                </button>
              )}
            </div>
            {searchingSource && !effectiveSource && (
              <p className="text-[12px] yc-muted">Procurando na sua fonte</p>
            )}
            {!searchingSource && !canWatchMovie && !firstSourceEpisode && (
              <p className="text-[12px] yc-muted">
                {isSeries ? 'Sem fonte para assistir' : 'Sem fonte para assistir, só trailer'}
              </p>
            )}
          </div>
        </div>

        {trailerOpen && item.trailerUrl && (
          <div className="overflow-hidden rounded-3xl border border-[var(--yc-border)] bg-black">
            <video ref={trailerRef} src={item.trailerUrl} controls playsInline className="aspect-video w-full" />
          </div>
        )}

        {item.overview && (
          <p className="text-[14px] leading-relaxed text-[var(--yc-text)]">{item.overview}</p>
        )}

        {onRate && rateOpen && (
          <section className="yc-surface rounded-3xl p-4 space-y-3">
            <div className="flex items-center gap-1.5">
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  key={star}
                  type="button"
                  aria-label={`${star} ${star === 1 ? 'estrela' : 'estrelas'}`}
                  onClick={() => setDraftStars(draftStars === star ? 0 : star)}
                  className="flex h-10 w-10 items-center justify-center rounded-full bg-black/25 transition active:scale-95"
                >
                  <Star className={`h-5 w-5 ${star <= draftStars ? 'fill-amber-400 text-amber-400' : 'text-[var(--yc-text-muted)]'}`} />
                </button>
              ))}
              {draftStars > 0 && <span className="ml-1 text-[12.5px] yc-muted">Sua avaliação</span>}
            </div>
            <textarea
              value={draftComment}
              onChange={(e) => setDraftComment(e.target.value.slice(0, 1000))}
              placeholder="Comentário"
              rows={3}
              className="w-full resize-none rounded-2xl bg-black/25 border border-[var(--yc-border)] px-3.5 py-2.5 text-[14px] text-[var(--yc-text)] outline-none focus:border-violet-400"
            />
            <div className="flex gap-2">
              {userRating > 0 && (
                <button type="button" onClick={() => { onRate(item, 0, ''); setDraftStars(0); setDraftComment(''); setRateOpen(false); }} className="h-10 rounded-full yc-surface px-4 text-[13px] font-medium text-[var(--yc-text)]">
                  Remover
                </button>
              )}
              <button type="button" onClick={() => setRateOpen(false)} className="h-10 flex-1 rounded-full yc-surface text-[13.5px] font-medium text-[var(--yc-text)]">
                Cancelar
              </button>
              <button
                type="button"
                disabled={draftStars <= 0}
                onClick={() => { onRate(item, draftStars, draftComment); setRateOpen(false); }}
                className="h-10 flex-1 rounded-full bg-white text-[13.5px] font-semibold text-black disabled:opacity-50"
              >
                Salvar
              </button>
            </div>
          </section>
        )}

        {listOpen && (
          <section className="yc-surface rounded-3xl p-4 space-y-2">
            {(lists || []).map((list) => {
              const inList = list.items.some((it) => sameWork(it, item));
              return (
                <button key={list.listId} type="button" onClick={() => onToggleListVideo?.(list.listId, item)} className="flex w-full items-center justify-between rounded-2xl px-3 py-2.5 text-left text-[14px] text-[var(--yc-text)] hover:bg-white/5">
                  <span className="truncate">{list.name}</span>
                  {inList && <Check className="h-4 w-4 shrink-0" />}
                </button>
              );
            })}
            {onCreateListWithVideo && (
              <div className="flex gap-2 pt-1">
                <input value={newListName} onChange={(e) => setNewListName(e.target.value)} placeholder="Nova lista" className="min-w-0 flex-1 rounded-full bg-black/25 border border-[var(--yc-border)] px-3.5 py-2 text-[13.5px] text-[var(--yc-text)] outline-none" />
                <button type="button" disabled={!newListName.trim()} onClick={() => { onCreateListWithVideo(newListName.trim(), item); setNewListName(''); }} className="rounded-full bg-white px-4 text-[13px] font-semibold text-black disabled:opacity-50">Criar</button>
              </div>
            )}
          </section>
        )}

        {isSeries && (
          <>
            {seasons.length > 1 && (
              <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
                {seasons.map((season) => (
                  <button key={season} type="button" onClick={() => setSeasonFilter(season)} className={`shrink-0 rounded-full px-4 py-2 text-[13px] font-semibold transition ${selectedSeason === season ? 'bg-white text-black' : 'yc-surface text-[var(--yc-text)]'}`}>
                    Temporada {season}
                  </button>
                ))}
              </div>
            )}
            {episodesLoading && displayEpisodes.length === 0 ? (
              <div className="space-y-3">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="flex items-center gap-3.5">
                    <div className="yc-skeleton h-[72px] w-[54px] shrink-0 rounded-xl" />
                    <div className="flex-1 space-y-2">
                      <div className="yc-skeleton h-4 w-2/3 rounded" />
                      <div className="yc-skeleton h-3 w-1/3 rounded" />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="yc-divide-y">
                {visibleEpisodes.map((episode) => {
                  const source = sourceEpisodes.get(`${episode.season}x${episode.episode}`);
                  const row = (
                    <>
                      <span className="relative h-[72px] w-[54px] shrink-0 overflow-hidden rounded-xl border border-[var(--yc-border)]">
                        <VideoPoster src={item.posterUrl} title={item.title} year={item.year} customPoster={item.posterIsCustom} officialPosterOnly directPosterIsOfficial={item.source === 'catalog'} aspect="video" className="h-full w-full" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14.5px] font-semibold text-[var(--yc-text)]">
                          {episode.name}
                        </span>
                        <span className="block truncate text-[12px] yc-muted font-mono-num">
                          {[episode.airdate ? episode.airdate.split('-').reverse().join('/') : '',
                            episode.runtime ? formatDuration(episode.runtime * 60) : '',
                            source ? 'Na sua fonte' : 'Sem fonte']
                            .filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      {source
                        ? <Play className="h-4 w-4 shrink-0 text-[var(--yc-text)]" />
                        : <span className="shrink-0 text-[11px] yc-muted">Trailer</span>}
                    </>
                  );
                  // Episódio sem fonte não assiste: tocar abre o trailer.
                  return source ? (
                    <button key={`${episode.season}x${episode.episode}`} type="button" onClick={() => onWatch(source, sourceQueue)} className="flex w-full items-center gap-3.5 py-3 text-left hover:opacity-85 transition">
                      {row}
                    </button>
                  ) : (
                    <button key={`${episode.season}x${episode.episode}`} type="button" onClick={item.trailerUrl ? openTrailer : undefined} className="flex w-full items-center gap-3.5 py-3 text-left opacity-70 transition">
                      {row}
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
