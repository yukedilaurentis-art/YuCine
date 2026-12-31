import React from 'react';
import { Pause, Play, X } from 'lucide-react';
import type { VideoItem } from '../../shared/types';
import { VideoPoster } from './VideoPoster';

interface MiniPlayerProps {
  video: VideoItem;
  isPlaying: boolean;
  progressPct: number;
  onExpand: () => void;
  onTogglePlay: () => void;
  onClose: () => void;
}

export const MiniPlayer: React.FC<MiniPlayerProps> = ({
  video,
  isPlaying,
  progressPct,
  onExpand,
  onTogglePlay,
  onClose,
}) => {
  const subtitle = [video.audioType, video.channelName].filter(Boolean).join(' · ');

  return (
    <div
      className="fixed inset-x-0 z-40 flex justify-center px-5 pointer-events-none"
      style={{ bottom: 'calc(max(12px, env(safe-area-inset-bottom, 12px)) + 58px)' }}
    >
      <div className="yc-glass-nav pointer-events-auto relative flex h-[50px] w-full max-w-[332px] items-center gap-2 overflow-hidden rounded-full px-2">
        <button
          type="button"
          onClick={onExpand}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
        >
          <div className="h-8 w-6 shrink-0 overflow-hidden rounded-xl border border-white/15">
            <VideoPoster src={video.posterUrl} title={video.title} aspect="video" className="h-full w-full" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12px] font-semibold text-white leading-tight">{video.title}</p>
            <p className="truncate text-[10px] text-white/65 leading-tight">{subtitle}</p>
          </div>
        </button>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            aria-label={isPlaying ? 'Pausar' : 'Reproduzir'}
            onClick={onTogglePlay}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-white text-black shadow-sm transition active:scale-90"
          >
            {isPlaying ? <Pause className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current ml-0.5" />}
          </button>
          <button
            type="button"
            aria-label="Fechar mini player"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-full text-white/65 hover:text-white hover:bg-white/10 transition"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="pointer-events-none absolute inset-x-4 bottom-[2px] h-[1.5px] rounded-full bg-white/14 overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-blue-400 to-violet-400 transition-[width] duration-200"
            style={{ width: `${Math.min(100, Math.max(0, progressPct))}%` }}
          />
        </div>
      </div>
    </div>
  );
};
