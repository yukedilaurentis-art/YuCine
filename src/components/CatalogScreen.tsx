import React, { useEffect, useMemo, useRef, useState } from 'react';
import { workDisplayTitle } from '../../shared/displayTitle';
import { Bookmark, Check, ChevronLeft, Heart, Play, Star } from 'lucide-react';
import type { UserWatchList, VideoItem, WatchProgress } from '../../shared/types';
import { enrichCatalogItem, fetchCatalogEpisodes, type CatalogEpisode } from '../lib/catalog';
import { sameWork } from '../lib/catalogLink';
import { formatDuration } from '../lib/format';
import { VideoPoster } from './VideoPoster';
import { PlayerControls } from './PlayerControls';
import { EpisodeEditButton } from './EpisodeEdit';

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
  recommendations?: VideoItem[];
  history?: WatchProgress[];
  onBack: () => void;
  onWatch: (video: VideoItem, queue?: VideoItem[], startAt?: number) => void;
  onSearchSource?: () => void;
  onOpenWork?: (video: VideoItem, queue?: VideoItem[]) => void;
  onEditEpisode?: (item: VideoItem) => void;
  onToggleFavorite?: (item: VideoItem) => void;
  onToggleListVideo?: (listId: string, item: VideoItem) => void;
  onCreateListWithVideo?: (name: string, item: VideoItem) => void;
  onRate?: (item: VideoItem, stars: number, comment?: string) => void;
}

export const CatalogScreen: React.FC<CatalogScreenProps> = ({
  item: initialItem,
  sourceItem,
  searchingSource,
  isFavorite,
  userRating = 0,
  userRatingComment = '',
  lists,
  recommendations = [],
  history = [],
  onBack,
  onWatch,
  onSearchSource,
  onOpenWork,
  onEditEpisode,
  onToggleFavorite,
  onToggleListVideo,
  onCreateListWithVideo,
  onRate,
}) => {
  const [item, setItem] = useState(initialItem);
  const [episodes, setEpisodes] = useState<CatalogEpisode[]>([]);
  const [episodesLoading, setEpisodesLoading] = useState(false);
  const [seasonFilter, setSeasonFilter] = useState<number | null>(null);
  const [trailerOpen, setTrailerOpen] = useState(false);
  const [enriching, setEnriching] = useState(true);
  const [listOpen, setListOpen] = useState(false);
  const [rateOpen, setRateOpen] = useState(false);
  const [draftStars, setDraftStars] = useState(0);
  const [draftComment, setDraftComment] = useState('');
  const [newListName, setNewListName] = useState('');
  const [selectedEpisode, setSelectedEpisode] = useState<number | null>(null);
  const [trailerPlaying, setTrailerPlaying] = useState(false);
  const [trailerTime, setTrailerTime] = useState(0);
  const [trailerDuration, setTrailerDuration] = useState(0);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [locked, setLocked] = useState(false);
  const [pendingCenterPlay, setPendingCenterPlay] = useState(false);
  const [centerPlaySawSearch, setCenterPlaySawSearch] = useState(false);
  const [lockVisible, setLockVisible] = useState(false);
  const trailerRef = useRef<HTMLVideoElement>(null);
  const trailerBoxRef = useRef<HTMLElement>(null);

  const isSeries = (item.catalogKind || item.kindOverride) === 'series';

  useEffect(() => { setItem(initialItem); }, [initialItem]);
  useEffect(() => {
    setDraftStars(userRating);
    setDraftComment(userRatingComment);
  }, [userRating, userRatingComment, initialItem.videoKey]);

  useEffect(() => {
    let alive = true;
    setEnriching(true);
    void enrichCatalogItem(initialItem).then((enriched) => {
      if (alive) setEnriching(false);
      if (alive) setItem((prev) => ({
        ...enriched,
        title: prev.titleIsCustom ? prev.title : enriched.title,
        titleIsCustom: prev.titleIsCustom,
        posterUrl: prev.posterIsCustom ? prev.posterUrl : enriched.posterUrl,
        posterIsCustom: prev.posterIsCustom,
        catalogKey: prev.catalogKey || enriched.catalogKey,
        hasSource: prev.hasSource,
        linkedSource: prev.linkedSource,
        episodes: prev.episodes,
        backdropUrl: prev.backdropUrl || enriched.backdropUrl,
        rating: prev.rating || enriched.rating,
        trailerUrl: prev.trailerUrl || enriched.trailerUrl,
      }));
    }).catch(() => { if (alive) setEnriching(false); });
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
  const resumeEntry = [...history]
    .filter((entry) => !entry.completed && entry.positionSec > 5)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .find((entry) => {
      if (isSeries) {
        return sourceQueue.some((episode) => episode.videoKey === entry.videoKey
          || ((episode.seasonNumber || 1) === (entry.seasonNumber || 1)
            && episode.episodeNumber === entry.episodeNumber
            && (entry.seriesTitle || entry.title).toLowerCase().includes(item.title.toLowerCase())));
      }
      return Boolean(movieSource && entry.videoKey === movieSource.videoKey);
    });
  const resumeEpisode = resumeEntry
    ? sourceQueue.find((episode) => episode.videoKey === resumeEntry.videoKey
      || ((episode.seasonNumber || 1) === (resumeEntry.seasonNumber || 1)
        && episode.episodeNumber === resumeEntry.episodeNumber))
    : undefined;
  // Play do meio: série com fonte carrega logo o primeiro episódio;
  // filme toca a fonte. Continuar fica no episódio/card próprio.
  const playTarget = isSeries ? firstSourceEpisode : movieSource;
  const playStartAt = !isSeries && resumeEntry && playTarget ? resumeEntry.positionSec : undefined;
  useEffect(() => {
    if (!pendingCenterPlay) return;
    const t = window.setTimeout(() => { setPendingCenterPlay(false); setCenterPlaySawSearch(false); }, 65000);
    return () => window.clearTimeout(t);
  }, [pendingCenterPlay]);
  useEffect(() => {
    if (pendingCenterPlay && searchingSource) setCenterPlaySawSearch(true);
    if (!pendingCenterPlay || searchingSource || !centerPlaySawSearch) return;
    setPendingCenterPlay(false);
    setCenterPlaySawSearch(false);
    if (playTarget) onWatch(playTarget, isSeries ? sourceQueue : undefined, playStartAt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingCenterPlay, searchingSource, playTarget, centerPlaySawSearch]);

  const trailerSrc = (() => {
    const raw = item.trailerUrl || '';
    const match = raw.match(/dailymotion\.com\/(?:embed\/video\/|video\/)?([a-z0-9]+)/i)
      || raw.match(/geo\.dailymotion\.com\/player\.html\?video=([a-z0-9]+)/i);
    return match ? `/api/trailer/dailymotion/${match[1]}` : raw;
  })();
  const openTrailer = () => {
    setTrailerOpen(true);
    setControlsVisible(true);
    window.setTimeout(() => { void trailerRef.current?.play().catch(() => undefined); }, 60);
  };
  useEffect(() => {
    if (!trailerOpen || !trailerSrc.startsWith('/api/trailer/')) return;
    const el = trailerRef.current;
    if (!el || el.canPlayType('application/vnd.apple.mpegurl')) return;
    let cancelled = false;
    let hls: { destroy: () => void } | null = null;
    void import('hls.js').then(({ default: Hls }) => {
      if (cancelled || !Hls.isSupported()) return;
      const instance = new Hls({ enableWorker: true });
      hls = instance;
      instance.loadSource(trailerSrc);
      instance.attachMedia(el);
      instance.on(Hls.Events.MANIFEST_PARSED, () => { if (!cancelled) void el.play().catch(() => undefined); });
    }).catch(() => undefined);
    return () => { cancelled = true; try { hls?.destroy(); } catch { /* ignore */ } };
  }, [trailerOpen, trailerSrc]);
  useEffect(() => {
    if (!trailerPlaying || !controlsVisible || locked) return;
    const timer = window.setTimeout(() => setControlsVisible(false), 3200);
    return () => window.clearTimeout(timer);
  }, [trailerPlaying, controlsVisible, locked]);
  const castTrailer = () => {
    const el = trailerRef.current as (HTMLVideoElement & {
      webkitShowPlaybackTargetPicker?: () => void;
      remote?: { prompt?: () => Promise<void> };
    }) | null;
    try {
      if (el?.webkitShowPlaybackTargetPicker) el.webkitShowPlaybackTargetPicker();
      else void el?.remote?.prompt?.().catch(() => undefined);
    } catch { /* sistema decide */ }
  };
  // Tela cheia só na caixa do player novo. Nunca o player nativo/antigo
  // do aparelho: sem requestFullscreen na caixa, fica expandido na tela.
  const fullscreenTrailer = () => {
    try {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
      else void trailerBoxRef.current?.requestFullscreen().catch(() => undefined);
    } catch { /* fica no player novo, expandido na tela */ }
  };

  const recommendationItems = recommendations
    .filter((candidate) => candidate.videoKey !== item.videoKey)
    .slice(0, 12);
  const selectedEpisodeData = visibleEpisodes.find((episode) => episode.episode === selectedEpisode) || visibleEpisodes[0];
  const selectedEpisodeSource = selectedEpisodeData
    ? sourceEpisodes.get(`${selectedEpisodeData.season}x${selectedEpisodeData.episode}`)
    : undefined;

  return (
    <div className="fixed inset-0 z-[45] overflow-y-auto yc-bg-fixed pb-36">
      <section
        ref={trailerBoxRef}
        className={`relative w-full overflow-hidden bg-black ${trailerOpen ? 'aspect-video' : 'aspect-[16/10] max-h-[460px] sm:aspect-[21/9]'}`}
        style={trailerOpen ? { marginTop: 'calc(env(safe-area-inset-top, 0px) + 10px)' } : undefined}
        onClick={() => {
          if (!trailerOpen) return;
          if (locked) setLockVisible((value) => !value);
          else setControlsVisible((value) => !value);
        }}
      >
        {trailerOpen && trailerSrc ? (
          <>
            <video
              ref={trailerRef}
              src={trailerSrc.startsWith('/api/trailer/') && !document.createElement('video').canPlayType('application/vnd.apple.mpegurl') ? undefined : trailerSrc}
              playsInline
              controls={false}
              disablePictureInPicture
              autoPlay
              className="absolute inset-0 h-full w-full bg-black object-contain"
              onLoadedMetadata={(e) => setTrailerDuration(e.currentTarget.duration || 0)}
              onTimeUpdate={(e) => setTrailerTime(e.currentTarget.currentTime || 0)}
              onPlay={() => setTrailerPlaying(true)}
              onPause={() => setTrailerPlaying(false)}
            />
            <PlayerControls
              playing={trailerPlaying}
              currentTime={trailerTime}
              duration={trailerDuration}
              visible={controlsVisible}
              locked={locked}
              lockVisible={lockVisible}
              hasNext={Boolean(recommendationItems[0])}
              onTogglePlay={() => {
                const el = trailerRef.current;
                if (!el) return;
                if (el.paused) void el.play().catch(() => undefined);
                else el.pause();
                setControlsVisible(true);
              }}
              onSeekBy={(seconds) => {
                const el = trailerRef.current;
                if (el) el.currentTime = Math.max(0, Math.min(trailerDuration || el.duration || 0, el.currentTime + seconds));
                setControlsVisible(true);
              }}
              onScrub={(seconds) => {
                const el = trailerRef.current;
                if (el) el.currentTime = seconds;
                setTrailerTime(seconds);
              }}
              onNext={() => recommendationItems[0] && (onOpenWork ? onOpenWork(recommendationItems[0], recommendationItems) : onWatch(recommendationItems[0], recommendationItems))}
              onMinimize={() => { trailerRef.current?.pause(); setTrailerOpen(false); setLocked(false); }}
              onCast={castTrailer}
              onToggleLock={() => { setLocked((value) => !value); setLockVisible(true); setControlsVisible(true); }}
              onFullscreen={fullscreenTrailer}
              onToggleControls={() => locked ? setLockVisible((value) => !value) : setControlsVisible((value) => !value)}
            />
          </>
        ) : (
          <>
            {item.backdropUrl ? (
              <img src={item.backdropUrl} alt="" className="absolute inset-0 h-full w-full object-cover object-[center_68%]" />
            ) : (
              <VideoPoster src={item.posterUrl} title={item.title} year={item.year} customPoster={item.posterIsCustom} officialPosterOnly directPosterIsOfficial={item.source === 'catalog'} aspect="hero" priority className="absolute inset-0 h-full w-full" />
            )}
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black via-black/20 to-black/35" />
            <div className="absolute inset-x-0 top-0 z-10 flex items-center justify-between px-5 sm:px-7 pt-safe">
              <button type="button" aria-label="Voltar" onClick={onBack} className="mt-3 flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/20 bg-black/35 text-white backdrop-blur-xl">
                <ChevronLeft className="h-5 w-5" />
              </button>
              <span className="relative mt-3 h-10 w-10 shrink-0">
                <EpisodeEditButton item={item} onEditEpisode={onEditEpisode} className="!right-0 !top-0 h-10 w-10" />
              </span>
            </div>
            <button
              type="button"
              aria-label={isSeries && playTarget ? 'Assistir ao primeiro episódio' : playStartAt ? 'Continuar assistindo' : 'Assistir'}
              onClick={() => {
                if (playTarget) onWatch(playTarget, isSeries ? sourceQueue : undefined, playStartAt);
                else { setPendingCenterPlay(true); if (onSearchSource) onSearchSource(); else onWatch(item); }
              }}
              className="absolute left-1/2 top-1/2 flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/30 bg-black/45 text-white backdrop-blur-xl transition active:scale-95"
            >
              {pendingCenterPlay || searchingSource
                ? <span className="h-6 w-6 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                : <Play className="ml-1 h-7 w-7 fill-current" />}
            </button>
          </>
        )}
      </section>

      <div className="mx-auto max-w-3xl px-5 sm:px-7 pt-4 space-y-4">
        <div className="flex items-center justify-center gap-5 sm:gap-8">
          {(item.trailerUrl || enriching) && (
            <button type="button" disabled={!item.trailerUrl} onClick={openTrailer} className={`flex w-16 flex-col items-center gap-1.5 text-[11.5px] font-medium text-[var(--yc-text)] ${item.trailerUrl ? '' : 'opacity-50'}`}>
              <span className="flex h-12 w-12 items-center justify-center rounded-full yc-surface"><Play className="h-5 w-5 fill-current" /></span>
              Trailer
            </button>
          )}
          {onToggleFavorite && (
            <button type="button" onClick={() => onToggleFavorite(item)} className="flex w-16 flex-col items-center gap-1.5 text-[11.5px] font-medium text-[var(--yc-text)]">
              <span className="flex h-12 w-12 items-center justify-center rounded-full yc-surface"><Heart className={`h-5 w-5 ${isFavorite ? 'fill-red-500 text-red-500' : ''}`} /></span>
              Favoritar
            </button>
          )}
          {onRate && (
            <button type="button" onClick={() => setRateOpen((value) => !value)} className="flex w-16 flex-col items-center gap-1.5 text-[11.5px] font-medium text-[var(--yc-text)]">
              <span className="flex h-12 w-12 items-center justify-center rounded-full yc-surface"><Star className={`h-5 w-5 ${userRating > 0 ? 'fill-amber-400 text-amber-400' : ''}`} /></span>
              {userRating > 0 ? `Nota ${userRating}` : 'Avaliar'}
            </button>
          )}
        </div>

        <div>
          <h2 className="font-display text-[30px] font-bold leading-tight text-[var(--yc-text)]">{workDisplayTitle(item)}</h2>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[12.5px] yc-muted font-mono-num">
            <span>{[item.year, isSeries ? 'Série' : 'Filme', item.genre, !isSeries && item.duration > 0 ? formatDuration(item.duration) : '', isSeries && displayEpisodes.length ? `${displayEpisodes.length} episódios` : ''].filter(Boolean).join(' · ')}</span>
            {item.rating ? <span className="inline-flex items-center gap-1 rounded-full border border-[var(--yc-border)] px-2 py-0.5 text-[var(--yc-text)]"><Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />{item.rating.toFixed(1).replace('.', ',')}</span> : null}
          </div>
        </div>

        {(onToggleListVideo || onCreateListWithVideo) && (
          <button type="button" onClick={() => setListOpen((value) => !value)} className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-white to-violet-200 text-[15px] font-bold text-black shadow-lg shadow-black/30 transition active:scale-[0.98]">
            <Bookmark className="h-5 w-5 fill-current" /><span>Lista</span>
          </button>
        )}
        {searchingSource && !effectiveSource
          ? <p className="text-[12px] yc-muted">Procurando nas suas fontes</p>
          : effectiveSource?.channelName
            ? <p className="text-[12px] yc-muted">{effectiveSource.channelName}</p>
            : null}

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
          <section className="space-y-3 pt-2">
            <h3 className="font-display text-[21px] font-semibold text-[var(--yc-text)]">Episódios</h3>
            {seasons.length > 1 && (
              <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
                {seasons.map((season) => (
                  <button key={season} type="button" onClick={() => { setSeasonFilter(season); setSelectedEpisode(null); }} className={`shrink-0 rounded-full px-4 py-2.5 text-[13px] font-semibold transition ${selectedSeason === season ? 'bg-violet-500/45 border border-violet-300/70 text-white' : 'yc-surface text-[var(--yc-text)]'}`}>
                    Temporada {season}
                  </button>
                ))}
              </div>
            )}
            {episodesLoading && displayEpisodes.length === 0 ? (
              <div className="flex gap-2">
                {Array.from({ length: 5 }).map((_, index) => <div key={index} className="yc-skeleton h-11 w-16 rounded-full" />)}
              </div>
            ) : (
              <>
                <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
                  {visibleEpisodes.map((episode) => (
                    <button
                      key={`${episode.season}x${episode.episode}`}
                      type="button"
                      onClick={() => setSelectedEpisode(episode.episode)}
                      aria-pressed={selectedEpisodeData?.episode === episode.episode}
                      className={`h-11 min-w-16 shrink-0 rounded-full px-4 text-[14px] font-semibold transition ${selectedEpisodeData?.episode === episode.episode ? 'bg-violet-500/55 border border-violet-300/70 text-white' : 'yc-surface text-[var(--yc-text)]'}`}
                    >
                      {episode.episode}
                    </button>
                  ))}
                </div>
                {selectedEpisodeData && (
                  <button
                    type="button"
                    onClick={() => { if (selectedEpisodeSource) onWatch(selectedEpisodeSource, sourceQueue, resumeEpisode?.videoKey === selectedEpisodeSource.videoKey ? playStartAt : undefined); }}
                    className="flex w-full items-center gap-3.5 rounded-3xl yc-surface p-3 text-left transition hover:opacity-90"
                  >
                    <span className="relative aspect-video w-[132px] shrink-0 overflow-hidden rounded-2xl border border-[var(--yc-border)]">
                      <VideoPoster src={item.backdropUrl || item.posterUrl} title={item.title} year={item.year} customPoster={item.posterIsCustom} officialPosterOnly directPosterIsOfficial={item.source === 'catalog'} aspect="video" className="h-full w-full" />
                      <span className="absolute inset-0 flex items-center justify-center bg-black/25 text-white"><Play className="h-6 w-6 fill-current" /></span>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px] font-semibold text-[var(--yc-text)]">Episódio {selectedEpisodeData.episode}{selectedEpisodeData.name && selectedEpisodeData.name !== `Episódio ${selectedEpisodeData.episode}` ? ` · ${selectedEpisodeData.name}` : ''}</span>
                      <span className="mt-1 block text-[12px] yc-muted font-mono-num">
                        {[selectedEpisodeData.airdate ? selectedEpisodeData.airdate.split('-').reverse().join('/') : '', selectedEpisodeData.runtime ? formatDuration(selectedEpisodeData.runtime * 60) : '', ''].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                  </button>
                )}
              </>
            )}
          </section>
        )}

        {recommendationItems.length > 0 && (
          <section className="space-y-3 pt-2">
            <h3 className="font-display text-[21px] font-semibold text-[var(--yc-text)]">Mais recomendações</h3>
            <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">
              {recommendationItems.map((candidate) => (
                <button key={candidate.videoKey} type="button" onClick={() => onOpenWork ? onOpenWork(candidate, recommendationItems) : onWatch(candidate, recommendationItems)} className="min-w-0 text-left">
                  <span className="block aspect-[3/4] overflow-hidden rounded-[16px] border border-[var(--yc-border)] bg-black/20">
                    <VideoPoster src={candidate.posterUrl} title={candidate.title} year={candidate.year} officialPosterOnly directPosterIsOfficial={candidate.source === 'catalog'} webPosterTitle={candidate.posterSearchTitle || candidate.title} aspect="poster" className="h-full w-full" />
                  </span>
                  <span className="yc-card-title text-[12.5px] font-semibold text-[var(--yc-text)]">{workDisplayTitle(candidate)}</span>
                  <span className="mt-0.5 block text-[11px] yc-muted">{candidate.year}</span>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
