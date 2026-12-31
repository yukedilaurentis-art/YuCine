import React from 'react';
import { Check, ChevronLeft, Play } from 'lucide-react';
import type { VideoItem, WatchProgress } from '../../shared/types';
import { episodeLabel } from '../lib/dedupe';
import { formatDuration } from '../lib/format';
import { VideoPoster } from './VideoPoster';

interface SeriesScreenProps {
  series: VideoItem;
  history: WatchProgress[];
  onBack: () => void;
  onPlayEpisode: (episode: VideoItem, episodes: VideoItem[]) => void;
}

export const SeriesScreen: React.FC<SeriesScreenProps> = ({ series, history, onBack, onPlayEpisode }) => {
  const episodes = series.episodes || [];
  const progressByKey = new Map(history.map((h) => [h.videoKey, h]));
  const seasons = new Set(episodes.map((e) => e.seasonNumber || 1));
  const nextToWatch = episodes.find((e) => !progressByKey.get(e.videoKey)?.completed) || episodes[0];
  let lastSeason = 0;

  return (
    <div className="fixed inset-0 z-[45] overflow-y-auto yc-bg yc-slide-in pb-36">
      <header className="sticky top-0 z-20 flex items-center gap-3 px-5 sm:px-7 py-3 pt-safe bg-[var(--yc-bg)]/90 backdrop-blur-xl border-b yc-divider">
        <button
          type="button"
          aria-label="Voltar"
          onClick={onBack}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <h1 className="font-display text-[19px] font-semibold truncate text-[var(--yc-text)]">{series.title}</h1>
      </header>

      <div className="mx-auto max-w-3xl px-5 sm:px-7 pt-5 space-y-5">
        <div className="flex items-end gap-4">
          <div className="w-[118px] shrink-0 overflow-hidden rounded-2xl border border-[var(--yc-border)]">
            <VideoPoster src={series.posterUrl} title={series.title} year={series.year} preferWebPoster webPosterTitle={series.seriesTitle || series.title} aspect="poster" priority className="w-full" />
          </div>
          <div className="min-w-0 space-y-2 pb-1">
            <h2 className="font-display text-[22px] font-bold leading-tight text-[var(--yc-text)]">{series.title}</h2>
            <p className="text-[12.5px] yc-muted font-mono-num">
              {[series.year, series.audioType, `${episodes.length} ${episodes.length === 1 ? 'episódio' : 'episódios'}`]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {nextToWatch && (
              <button
                type="button"
                onClick={() => onPlayEpisode(nextToWatch, episodes)}
                className="inline-flex h-10 items-center gap-2 rounded-full bg-white px-5 text-[14px] font-semibold text-black shadow-lg shadow-black/40 transition active:scale-95"
              >
                <Play className="h-4 w-4 fill-current" />
                <span>Assistir</span>
              </button>
            )}
          </div>
        </div>

        <div className="yc-divide-y">
          {episodes.map((episode) => {
            const season = episode.seasonNumber || 1;
            const showSeason = seasons.size > 1 && season !== lastSeason;
            lastSeason = season;
            const progress = progressByKey.get(episode.videoKey);
            const pct = progress && progress.durationSec > 0
              ? Math.min(100, Math.round((progress.positionSec / progress.durationSec) * 100))
              : 0;
            return (
              <React.Fragment key={episode.videoKey}>
                {showSeason && (
                  <h3 className="font-display text-[16px] font-semibold text-[var(--yc-text)] pt-5 pb-1">
                    Temporada {season}
                  </h3>
                )}
                <button
                  type="button"
                  onClick={() => onPlayEpisode(episode, episodes)}
                  className="flex w-full items-center gap-3.5 py-3 text-left hover:opacity-85 transition"
                >
                  <span className="relative h-[72px] w-[54px] shrink-0 overflow-hidden rounded-xl border border-[var(--yc-border)]">
                    <VideoPoster src={episode.posterUrl || series.posterUrl} title={episode.title} aspect="video" className="h-full w-full" />
                    {progress?.completed && (
                      <span className="absolute inset-0 flex items-center justify-center bg-black/45 text-white">
                        <Check className="h-5 w-5" />
                      </span>
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14.5px] font-semibold text-[var(--yc-text)]">
                      {episodeLabel(episode)}
                    </span>
                    <span className="block truncate text-[12px] yc-muted font-mono-num">
                      {[episode.audioType, episode.duration > 0 ? formatDuration(episode.duration) : '']
                        .filter(Boolean)
                        .join(' · ') || '\u00a0'}
                    </span>
                    {pct > 0 && !progress?.completed && (
                      <span className="mt-1.5 block h-1 w-full overflow-hidden rounded-full bg-white/15">
                        <span className="block h-full rounded-full bg-gradient-to-r from-violet-500 to-blue-400" style={{ width: `${pct}%` }} />
                      </span>
                    )}
                  </span>
                  <Play className="h-4 w-4 shrink-0 text-[var(--yc-text-muted)]" />
                </button>
              </React.Fragment>
            );
          })}
        </div>
      </div>
    </div>
  );
};
