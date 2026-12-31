import React from 'react';
import { Cast, ChevronDown, Lock, Maximize, Pause, Play, RotateCcw, RotateCw, SkipForward, Unlock } from 'lucide-react';
import { formatDuration } from '../lib/format';

interface PlayerControlsProps {
  playing: boolean;
  currentTime: number;
  duration: number;
  visible: boolean;
  locked: boolean;
  lockVisible: boolean;
  hasNext?: boolean;
  onTogglePlay: () => void;
  onSeekBy: (seconds: number) => void;
  onScrub: (seconds: number) => void;
  onNext?: () => void;
  onMinimize: () => void;
  onCast: () => void;
  onToggleLock: () => void;
  onFullscreen: () => void;
  onToggleControls?: () => void;
  extraRight?: React.ReactNode;
  title?: string;
  subtitle?: string;
}

const glass = 'flex items-center justify-center text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)] transition active:scale-95';

export const PlayerControls: React.FC<PlayerControlsProps> = ({
  playing,
  currentTime,
  duration,
  visible,
  locked,
  lockVisible,
  hasNext,
  onTogglePlay,
  onSeekBy,
  onScrub,
  onNext,
  onMinimize,
  onCast,
  onToggleLock,
  onFullscreen,
  onToggleControls,
  extraRight,
  title,
  subtitle,
}) => {
  if (locked) {
    return lockVisible ? (
      <div className="absolute inset-0 z-30" onClick={(e) => { e.stopPropagation(); if (!(e.target as HTMLElement).closest('button,input')) onToggleControls?.(); }}>
        <button
          type="button"
          aria-label="Desbloquear player"
          onClick={onToggleLock}
          className={`${glass} absolute left-1/2 top-3 h-10 w-10 -translate-x-1/2`}
        >
          <Lock className="h-4.5 w-4.5" />
        </button>
      </div>
    ) : null;
  }

  return (
    <div
      className={`absolute inset-0 z-30 flex flex-col justify-between transition-opacity duration-200 ${visible || !playing ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
      style={{ background: 'linear-gradient(180deg, rgba(0,0,0,0.55) 0%, rgba(0,0,0,0.08) 45%, rgba(0,0,0,0.72) 100%)' }}
      onClick={(e) => { e.stopPropagation(); if (!(e.target as HTMLElement).closest('button,input')) onToggleControls?.(); }}
    >
      <div className="relative flex items-start justify-between px-3 pt-3">
        <button type="button" aria-label="Minimizar" onClick={onMinimize} className={`${glass} h-11 w-11`}>
          <ChevronDown className="h-5 w-5" />
        </button>
        <button
          type="button"
          aria-label="Bloquear player"
          onClick={onToggleLock}
          className={`${glass} absolute left-1/2 top-3 h-10 w-10 -translate-x-1/2`}
        >
          <Unlock className="h-4.5 w-4.5" />
        </button>
        <div className="pointer-events-none absolute left-16 right-16 top-4 min-w-0 text-center">
          {title && <p className="truncate text-[15px] font-bold text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">{title}</p>}
          {subtitle && <p className="truncate text-[11.5px] font-medium text-white/75 drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">{subtitle}</p>}
        </div>
        <button type="button" aria-label="Transmitir para TV" onClick={onCast} className={`${glass} h-11 w-11`}>
          <Cast className="h-5 w-5" />
        </button>
      </div>

      <div className="flex translate-y-3 items-center justify-center gap-6">
        <button type="button" aria-label="Voltar 10 segundos" onClick={() => onSeekBy(-10)} className={`${glass} relative h-12 w-12`}>
          <RotateCcw className="h-6 w-6" />
          <span className="absolute text-[9px] font-bold">10</span>
        </button>
        <button type="button" aria-label={playing ? 'Pausar' : 'Reproduzir'} onClick={onTogglePlay} className={`${glass} h-16 w-16`}>
          {playing ? <Pause className="h-7 w-7 fill-current" /> : <Play className="ml-1 h-7 w-7 fill-current" />}
        </button>
        <button type="button" aria-label="Avançar 10 segundos" onClick={() => onSeekBy(10)} className={`${glass} relative h-12 w-12`}>
          <RotateCw className="h-6 w-6" />
          <span className="absolute text-[9px] font-bold">10</span>
        </button>
      </div>

      <div className="px-3 pb-2.5">
        <div className="mb-1.5 flex items-end justify-between">
          <div className="flex flex-col items-start gap-1.5">
            {hasNext && onNext && (
              <button type="button" aria-label="Próximo" onClick={onNext} className={`${glass} h-10 w-10`}>
                <SkipForward className="h-5 w-5 fill-current" />
              </button>
            )}
            <span className="text-[12px] font-medium text-white/95 font-mono-num">
              {formatDuration(currentTime) || '0:00'} / {formatDuration(duration) || '0:00'}
            </span>
          </div>
          <div className="mb-1 flex translate-y-1 items-center gap-2">
            {extraRight}
            <button type="button" aria-label="Tela cheia" onClick={onFullscreen} className={`${glass} h-10 w-10`}>
              <Maximize className="h-4.5 w-4.5" />
            </button>
          </div>
        </div>
        <input
          type="range"
          min={0}
          max={Math.max(duration, 1)}
          step={0.5}
          value={Math.min(currentTime, Math.max(duration, 1))}
          onChange={(e) => onScrub(Number(e.target.value))}
          aria-label="Progresso do vídeo"
          className="h-1.5 w-full cursor-pointer accent-violet-500"
        />
      </div>
    </div>
  );
};
