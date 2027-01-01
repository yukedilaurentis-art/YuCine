import React from 'react';
import { Cast, ChevronDown, Maximize, Minimize, Pause, Play, RotateCcw, RotateCw, SkipForward } from 'lucide-react';
import { YuCineLogo } from './YuCineLogo';
import { formatDuration } from '../lib/format';

interface PlayerControlsProps {
  playing: boolean;
  currentTime: number;
  duration: number;
  visible: boolean;
  hasNext?: boolean;
  isFullscreen?: boolean;
  // Carregando/erro: controles nunca somem, mesmo se o auto-hide já
  // tinha escondido antes de travar.
  loading?: boolean;
  hasError?: boolean;
  // Embed oficial sem protocolo de controle (Dailymotion/PeerTube):
  // só logo YuCine, minimizar e tela cheia por cima; o clique no
  // vídeo e a reprodução são do player oficial dentro da área.
  officialEmbed?: boolean;
  onTogglePlay: () => void;
  onSeekBy: (seconds: number) => void;
  onScrub: (seconds: number) => void;
  onNext?: () => void;
  onMinimize: () => void;
  onCast: () => void;
  onFullscreen: () => void;
  onToggleControls?: () => void;
  extraRight?: React.ReactNode;
}

const glass = 'flex items-center justify-center text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)] transition active:scale-95';

export const PlayerControls: React.FC<PlayerControlsProps> = ({
  playing,
  currentTime,
  duration,
  visible,
  hasNext,
  isFullscreen = false,
  loading = false,
  hasError = false,
  officialEmbed = false,
  onTogglePlay,
  onSeekBy,
  onScrub,
  onNext,
  onMinimize,
  onCast,
  onFullscreen,
  onToggleControls,
  extraRight,
}) => {
  const embedShown = visible || loading || hasError;
  const fullscreenButton = (
    <button
      type="button"
      aria-label={isFullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
      aria-pressed={isFullscreen}
      onClick={onFullscreen}
      className={`${glass} ${officialEmbed && !embedShown ? 'pointer-events-none' : 'pointer-events-auto'} h-10 w-10`}
    >
      {isFullscreen ? <Minimize className="h-4.5 w-4.5" /> : <Maximize className="h-4.5 w-4.5" />}
    </button>
  );
  const topPadding = isFullscreen ? 'calc(var(--yc-player-top) + 6px)' : 12;

  if (officialEmbed) {
    // Embed clicável obedece o mesmo visible dos demais controles:
    // some reproduzindo (auto-hide do overlay) e volta ao tocar na
    // faixa do topo; carregando/com erro nunca some. O estado de
    // play é do player oficial, então !playing não segura aqui.
    return (
      <div
        data-controls-visible={embedShown}
        aria-hidden={!embedShown}
        inert={!embedShown}
        className={`pointer-events-none absolute inset-0 z-30 transition-opacity duration-200 ${embedShown ? 'opacity-100' : 'opacity-0'}`}
      >
        <div className="relative flex items-start justify-between px-3" style={{ paddingTop: topPadding }}>
          <button type="button" aria-label="Minimizar" onClick={onMinimize} className={`${glass} ${embedShown ? 'pointer-events-auto' : 'pointer-events-none'} h-11 w-11`}>
            <ChevronDown className="h-5 w-5" />
          </button>
          <div className="pointer-events-none absolute left-1/2 -translate-x-1/2 drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]" style={{ top: topPadding }}>
            <YuCineLogo size="md" wordmarkTone="light" />
          </div>
          <span className={`flex items-center gap-1 ${embedShown ? '' : 'pointer-events-none'}`}>{extraRight}{fullscreenButton}</span>
        </div>
      </div>
    );
  }

  // Pausado, carregando ou com erro os controles ficam: só somem
  // reproduzindo (auto-hide do overlay) ou tocando na área vazia
  // enquanto reproduz. Escondidos, o toque atravessa para a caixa do
  // player, que mostra de novo.
  const shown = visible || !playing || loading || hasError;
  return (
    <div
      data-controls-visible={shown}
      aria-hidden={!shown}
      inert={!shown}
      className={`absolute inset-0 z-30 flex flex-col justify-between transition-opacity duration-200 ${shown ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
      style={{ background: 'linear-gradient(180deg, rgba(0,0,0,0.55) 0%, rgba(0,0,0,0.08) 45%, rgba(0,0,0,0.72) 100%)' }}
      onClick={(e) => {
        e.stopPropagation();
        if ((e.target as HTMLElement).closest('button,input')) return;
        if (playing && !loading && !hasError) onToggleControls?.();
      }}
    >
      <div className="relative flex items-start justify-between px-3" style={{ paddingTop: topPadding }}>
        <button type="button" aria-label="Minimizar" onClick={onMinimize} className={`${glass} h-11 w-11`}>
          <ChevronDown className="h-5 w-5" />
        </button>
        <div className="pointer-events-none absolute left-1/2 -translate-x-1/2 drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]" style={{ top: topPadding }}>
          <YuCineLogo size="md" wordmarkTone="light" />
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

      <div className="px-3" style={{ paddingBottom: isFullscreen ? 'calc(env(safe-area-inset-bottom, 0px) + 10px)' : 10 }}>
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
            {fullscreenButton}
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
