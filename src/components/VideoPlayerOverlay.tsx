import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  Heart,
  ListPlus,
  Maximize,
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Star,
  Subtitles,
  Pencil,
  X,
} from 'lucide-react';
import type { UserWatchList, VideoItem, VideoSourceOption } from '../../shared/types';
import { formatDuration } from '../lib/format';
import { episodeLabel, isKnownTooShortDuration, withoutTooShortVideos } from '../lib/dedupe';
import { VideoPoster } from './VideoPoster';
import { EpisodeEditButton } from './EpisodeEdit';
import { prefetchVideoStart, refreshMediaToken, withFreshMediaToken } from '../lib/api';
import { YuCineLogo } from './YuCineLogo';
import { episodeDisplayTitle } from '../../shared/displayTitle';

interface VideoPlayerOverlayProps {
  video: VideoItem;
  resolvedSrc: string;
  queue: VideoItem[];
  isFavorite: boolean;
  lists: UserWatchList[];
  userRating?: number;
  userRatingComment?: string;
  autoNext: boolean;
  defaultSpeed: number;
  startAt?: number;
  isExpanded: boolean;
  onMinimize: () => void;
  onExpand: () => void;
  onClose: () => void;
  onToggleFavorite: () => void;
  onToggleListVideo: (listId: string, video: VideoItem) => Promise<void>;
  onCreateListWithVideo: (name: string, video: VideoItem) => Promise<void>;
  onRateVideo: (video: VideoItem, stars: number, comment?: string) => Promise<void>;
  onSwitchSource: (option: VideoSourceOption, currentPosSec: number) => void;
  onSelectVideo: (video: VideoItem) => void;
  onProgress: (posSec: number, durSec: number) => void;
  onPlayStateChange: (playing: boolean, progressPct: number) => void;
  onEditEpisode?: (item: VideoItem) => void;
}

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];

// Mini player quadradinho com o video passando (mesmo elemento <video>)
const MINI_W = 176;
const MINI_H = 110;
const MINI_MARGIN = 12;
const MINI_TOP_MIN = 52;
const MINI_BOTTOM_CLEAR = 96; // respiro acima da barra de navegacao

function clampMiniPos(x: number, y: number) {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 844;
  return {
    x: Math.min(Math.max(MINI_MARGIN, x), Math.max(MINI_MARGIN, vw - MINI_W - MINI_MARGIN)),
    y: Math.min(Math.max(MINI_TOP_MIN, y), Math.max(MINI_TOP_MIN, vh - MINI_H - MINI_BOTTOM_CLEAR)),
  };
}

export const VideoPlayerOverlay: React.FC<VideoPlayerOverlayProps> = ({
  video,
  resolvedSrc,
  queue,
  isFavorite,
  lists,
  userRating = 0,
  userRatingComment = '',
  autoNext,
  defaultSpeed,
  startAt = 0,
  isExpanded,
  onMinimize,
  onExpand,
  onClose,
  onToggleFavorite,
  onToggleListVideo,
  onCreateListWithVideo,
  onRateVideo,
  onSwitchSource,
  onSelectVideo,
  onProgress,
  onPlayStateChange,
  onEditEpisode,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerBoxRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(video.duration || 0);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [speed, setSpeed] = useState(defaultSpeed);
  const [showOptions, setShowOptions] = useState(false);
  const [showListsModal, setShowListsModal] = useState(false);
  const [showRatingModal, setShowRatingModal] = useState(false);
  const [draftStars, setDraftStars] = useState(0);
  const [draftComment, setDraftComment] = useState('');
  const [showChannelModal, setShowChannelModal] = useState(false);
  const [newListName, setNewListName] = useState('');
  const [creatingList, setCreatingList] = useState(false);
  const [subtitlesOn, setSubtitlesOn] = useState(false);
  const [selectedQualityUrl, setSelectedQualityUrl] = useState<string>('');
  const [transcodeFallback, setTranscodeFallback] = useState(false);
  const [transcodeOffsetSec, setTranscodeOffsetSec] = useState(0);
  const [mediaError, setMediaError] = useState(false);
  const [loadingMedia, setLoadingMedia] = useState(true);
  const [srcOverride, setSrcOverride] = useState('');
  const recoveryAttemptsRef = useRef(0);
  const hlsRef = useRef<{ destroy: () => void } | null>(null);
  const recoveryTimerRef = useRef<number | null>(null);
  const recoveryInFlightRef = useRef(false);
  const recoveryPositionRef = useRef(0);
  const pendingSeekRef = useRef<number | null>(null);
  const triedAlternativeKeysRef = useRef<Set<string>>(new Set());
  const recoverySwitchRef = useRef(false);
  const stableSinceRef = useRef(0);
  const lastReportRef = useRef(0);
  const appliedStartRef = useRef(false);
  const scrubTimerRef = useRef<number | null>(null);
  const [miniSide, setMiniSide] = useState<'left' | 'right'>(() => {
    try { return localStorage.getItem('yucine-mini-side') === 'left' ? 'left' : 'right'; } catch { return 'right'; }
  });
  const [miniSavedY, setMiniSavedY] = useState<number | null>(() => {
    try { const v = Number(localStorage.getItem('yucine-mini-y')); return Number.isFinite(v) && v > 0 ? v : null; } catch { return null; }
  });
  const [miniPos, setMiniPos] = useState<{ x: number; y: number } | null>(null);
  const [miniDragging, setMiniDragging] = useState(false);
  const miniDragRef = useRef<{ pointerId: number; startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(null);

  const miniDefaultPos = () => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 844;
    return clampMiniPos(
      miniSide === 'left' ? MINI_MARGIN : vw - MINI_W - MINI_MARGIN,
      miniSavedY ?? vh - MINI_H - MINI_BOTTOM_CLEAR,
    );
  };
  const currentMiniPos = miniPos ? clampMiniPos(miniPos.x, miniPos.y) : miniDefaultPos();

  const handleMiniPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isExpanded) return;
    if ((e.target as HTMLElement).closest('button')) return;
    const pos = currentMiniPos;
    miniDragRef.current = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, origX: pos.x, origY: pos.y, moved: false };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  };
  const handleMiniPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = miniDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 7) return;
    drag.moved = true;
    setMiniDragging(true);
    setMiniPos(clampMiniPos(drag.origX + dx, drag.origY + dy));
  };
  const handleMiniPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = miniDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    miniDragRef.current = null;
    setMiniDragging(false);
    if (!drag.moved) {
      onExpand();
      return;
    }
    const pos = clampMiniPos(drag.origX + (e.clientX - drag.startX), drag.origY + (e.clientY - drag.startY));
    const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
    const side: 'left' | 'right' = pos.x + MINI_W / 2 < vw / 2 ? 'left' : 'right';
    const snapped = clampMiniPos(side === 'left' ? MINI_MARGIN : vw - MINI_W - MINI_MARGIN, pos.y);
    setMiniSide(side);
    setMiniSavedY(snapped.y);
    setMiniPos(snapped);
    try {
      localStorage.setItem('yucine-mini-side', side);
      localStorage.setItem('yucine-mini-y', String(Math.round(snapped.y)));
    } catch { /* ignore */ }
  };

  const rawBaseSrc = srcOverride || selectedQualityUrl || resolvedSrc;
  const isNativeTranscode = rawBaseSrc.includes('/api/telegram/transcode/');
  const useTranscodeMode = isNativeTranscode || transcodeFallback;
  const activeSrc = React.useMemo(() => {
    if (!rawBaseSrc) return '';
    if (!useTranscodeMode) return rawBaseSrc;
    const upgraded = rawBaseSrc.replace('/api/telegram/stream/', '/api/telegram/transcode/');
    if (transcodeOffsetSec <= 0) return upgraded;
    const sep = upgraded.includes('?') ? '&' : '?';
    return `${upgraded}${sep}start=${Math.floor(transcodeOffsetSec)}`;
  }, [rawBaseSrc, useTranscodeMode, transcodeOffsetSec]);
  const displayTitle = episodeDisplayTitle(video);
  const isHlsSrc = Boolean(
    video.mimeType?.includes('mpegurl') ||
    (() => { try { return decodeURIComponent(activeSrc).toLowerCase().includes('.m3u8'); } catch { return activeSrc.toLowerCase().includes('.m3u8'); } })()
  );
  const nativeHls = typeof document !== 'undefined' &&
    Boolean(document.createElement('video').canPlayType('application/vnd.apple.mpegurl'));
  const needsHlsJs = isHlsSrc && !nativeHls;

  // HLS de fonte por site: Safari/iPhone toca nativo; Chrome/Android
  // usa hls.js carregado só quando precisa.
  useEffect(() => {
    if (!needsHlsJs || !activeSrc) return;
    let cancelled = false;
    let hls: { destroy: () => void } | null = null;
    void import('hls.js').then(({ default: Hls }) => {
      const el = videoRef.current;
      if (cancelled || !el || !Hls.isSupported()) return;
      const instance = new Hls({ enableWorker: true });
      hls = instance;
      hlsRef.current = instance;
      instance.loadSource(activeSrc);
      instance.attachMedia(el);
      instance.on(Hls.Events.MANIFEST_PARSED, () => {
        if (!cancelled) void el.play().catch(() => undefined);
      });
      instance.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal || cancelled) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) instance.startLoad();
        else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) instance.recoverMediaError();
        else setMediaError(true);
      });
    }).catch(() => { if (!cancelled) setMediaError(true); });
    return () => {
      cancelled = true;
      try { hls?.destroy(); } catch { /* ignore */ }
      if (hlsRef.current === hls) hlsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSrc, needsHlsJs]);


  const visibleQueue = withoutTooShortVideos(queue.flatMap((v) => (v.episodes?.length ? v.episodes : [v])));
  const currentQueueIdx = visibleQueue.findIndex((v) => v.videoKey === video.videoKey);
  const isSeriesQueue = Boolean(video.seriesKey && video.episodeNumber)
    && visibleQueue.some((v) => v.seriesKey === video.seriesKey && v.videoKey !== video.videoKey);
  const related = isSeriesQueue
    ? visibleQueue.slice(currentQueueIdx + 1).filter((v) => v.seriesKey === video.seriesKey)
    : currentQueueIdx >= 0
      ? [...visibleQueue.slice(currentQueueIdx + 1), ...visibleQueue.slice(0, currentQueueIdx)].slice(0, 20)
      : visibleQueue.filter((v) => v.videoKey !== video.videoKey).slice(0, 20);
  const alternatives = (video.alternatives || []).filter((alt) => !isKnownTooShortDuration(alt.duration));
  const otherSources = alternatives.filter((alt) => alt.videoKey !== video.videoKey);
  const inAnyList = lists.some((l) => l.items.some((it) => it.videoKey === video.videoKey));

  useEffect(() => {
    appliedStartRef.current = false;
    setMediaError(false);
    setLoadingMedia(true);
    setSelectedQualityUrl('');
    setSrcOverride('');
    if (recoveryTimerRef.current) window.clearTimeout(recoveryTimerRef.current);
    recoveryTimerRef.current = null;
    recoveryInFlightRef.current = false;
    recoveryAttemptsRef.current = 0;
    recoveryPositionRef.current = startAt || 0;
    pendingSeekRef.current = null;
    stableSinceRef.current = 0;
    if (!recoverySwitchRef.current) triedAlternativeKeysRef.current = new Set([video.videoKey]);
    recoverySwitchRef.current = false;
    const initialStartsTranscode = resolvedSrc.includes('/api/telegram/transcode/');
    setTranscodeFallback(false);
    setTranscodeOffsetSec(initialStartsTranscode && startAt > 2 ? Math.floor(startAt) : 0);
    setCurrentTime(startAt || 0);
    setDuration(video.duration || 0);
  }, [video.videoKey, resolvedSrc, startAt, video.duration]);

  const playbackPosition = () => {
    const el = videoRef.current;
    const live = el
      ? (useTranscodeMode ? transcodeOffsetSec + (el.currentTime || 0) : el.currentTime || 0)
      : 0;
    return Math.max(live, currentTime || 0, recoveryPositionRef.current || 0);
  };

  // Recuperacao automatica: redeploy do servidor, token vencido/invalido ou
  // falha passageira nao podem cair direto na tela de erro. Renova o token,
  // espera o servidor voltar, tenta transcode e so depois fonte alternativa.
  const scheduleRecovery = (immediate = false) => {
    if (recoveryInFlightRef.current || recoveryTimerRef.current) return;
    const attempt = recoveryAttemptsRef.current;
    const pos = playbackPosition();
    recoveryPositionRef.current = pos;
    stableSinceRef.current = 0;
    setMediaError(false);
    setLoadingMedia(true);

    const delays = [700, 1800, 4000, 8000, 12000];
    if (attempt >= delays.length) {
      const nextAlternative = otherSources.find((alt) => !triedAlternativeKeysRef.current.has(alt.videoKey));
      if (nextAlternative) {
        triedAlternativeKeysRef.current.add(nextAlternative.videoKey);
        recoverySwitchRef.current = true;
        recoveryAttemptsRef.current = 0;
        onSwitchSource(nextAlternative, pos);
        return;
      }
      setLoadingMedia(false);
      setMediaError(true);
      return;
    }

    recoveryAttemptsRef.current = attempt + 1;
    recoveryTimerRef.current = window.setTimeout(() => {
      recoveryTimerRef.current = null;
      recoveryInFlightRef.current = true;
      void (async () => {
        try {
          const base = selectedQualityUrl || resolvedSrc;
          const needsToken = base.startsWith('/api/telegram/') || base.startsWith('/api/drive/');
          const freshToken = needsToken ? await refreshMediaToken(true, true) : null;
          const tokenized = freshToken ? withFreshMediaToken(base, freshToken) : base;
          const sep = tokenized.includes('?') ? '&' : '?';
          const retryUrl = `${tokenized}${sep}retry=${Date.now()}`;
          pendingSeekRef.current = pos;
          appliedStartRef.current = false;

          // Segunda tentativa em stream Telegram: formato pode ser
          // incompativel, entao entra o transcode ja com token novo.
          if (attempt === 1 && base.includes('/api/telegram/stream/') && !useTranscodeMode) {
            setTranscodeOffsetSec(Math.floor(pos));
            setTranscodeFallback(true);
          } else if (useTranscodeMode) {
            setTranscodeOffsetSec(Math.floor(pos));
          }
          setSrcOverride(retryUrl);
          setMediaError(false);
          setLoadingMedia(true);
        } finally {
          recoveryInFlightRef.current = false;
        }
      })();
    }, immediate ? 0 : delays[attempt]);
  };

  // Watchdog: stream travado entra na mesma recuperacao automatica do erro,
  // sem esperar minutos e sem mostrar a tela de erro de primeira.
  useEffect(() => {
    if (!loadingMedia || mediaError || !activeSrc) return;
    const timer = window.setTimeout(() => scheduleRecovery(), 18000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingMedia, mediaError, activeSrc]);

  // Apply playback speed
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
  }, [speed, activeSrc]);

  // Auto-hide controls while playing
  useEffect(() => {
    if (!playing || !controlsVisible || showOptions || showListsModal || showRatingModal || showChannelModal) return;
    const t = setTimeout(() => setControlsVisible(false), 3200);
    return () => clearTimeout(t);
  }, [playing, controlsVisible, showOptions, showListsModal, showRatingModal, showChannelModal]);

  // Media Session API for background playback & lock-screen controls
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: displayTitle,
        artist: video.channelName || 'YuCine',
        album: 'YuCine',
        artwork: video.posterUrl
          ? [{ src: video.posterUrl, sizes: '512x512', type: 'image/jpeg' }]
          : [{ src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png' }],
      });
      navigator.mediaSession.setActionHandler('play', () => void videoRef.current?.play());
      navigator.mediaSession.setActionHandler('pause', () => videoRef.current?.pause());
      navigator.mediaSession.setActionHandler('seekbackward', () => seekBy(-10));
      navigator.mediaSession.setActionHandler('seekforward', () => seekBy(10));
    } catch {
      // ignore unsupported MediaSession handlers
    }
  }, [displayTitle, video.channelName, video.posterUrl]);

  // Picture-in-Picture ao sair do app tocando (iPhone web app usa webkit)
  useEffect(() => {
    const enterPiP = () => {
      const el = videoRef.current as (HTMLVideoElement & { webkitSetPresentationMode?: (m: string) => void; webkitPresentationMode?: string }) | null;
      if (!el || el.paused || el.ended) return;
      try {
        if (el.webkitSetPresentationMode && el.webkitPresentationMode !== 'picture-in-picture') {
          el.webkitSetPresentationMode('picture-in-picture');
        } else if (document.pictureInPictureEnabled && !document.pictureInPictureElement && el.requestPictureInPicture) {
          void el.requestPictureInPicture().catch(() => undefined);
        }
      } catch { /* sistema decide */ }
    };
    const onVisibility = () => { if (document.hidden) enterPiP(); };
    const onPageHide = () => enterPiP();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('blur', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('blur', onPageHide);
    };
  }, []);

  const togglePlay = () => {
    const el = videoRef.current;
    if (mediaError) {
      recoveryAttemptsRef.current = 0;
      scheduleRecovery(true);
      setControlsVisible(true);
      return;
    }
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => {
        setPlaying(false);
        setLoadingMedia(false);
      });
    } else {
      el.pause();
    }
    setControlsVisible(true);
  };

  const seekBy = (delta: number) => {
    const el = videoRef.current;
    if (!el) return;
    const totalDur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : duration || video.duration || 0;
    const cur = useTranscodeMode ? transcodeOffsetSec + (el.currentTime || 0) : el.currentTime || 0;
    const next = Math.max(0, totalDur > 0 ? Math.min(totalDur, cur + delta) : cur + delta);
    if (useTranscodeMode) {
      setLoadingMedia(true);
      setTranscodeOffsetSec(Math.floor(next));
    } else {
      el.currentTime = next;
    }
    setCurrentTime(next);
    setControlsVisible(true);
  };

  const handleScrub = (val: number) => {
    const el = videoRef.current;
    if (!el) return;
    setCurrentTime(val);
    if (useTranscodeMode) {
      if (scrubTimerRef.current) {
        window.clearTimeout(scrubTimerRef.current);
      }
      scrubTimerRef.current = window.setTimeout(() => {
        setLoadingMedia(true);
        setTranscodeOffsetSec(Math.floor(Math.max(0, val)));
      }, 220);
    } else {
      el.currentTime = val;
    }
  };

  // PiP sincrono no toque: no web app do iPhone qualquer await antes
  // faz o sistema descartar o gesto e recusar o PiP
  const handlePiP = () => {
    const el = videoRef.current as (HTMLVideoElement & { webkitSetPresentationMode?: (m: string) => void; webkitPresentationMode?: string; webkitEnterFullscreen?: () => void }) | null;
    if (!el) return;
    try {
      if (el.paused) void el.play().catch(() => undefined);
      if (document.pictureInPictureElement) {
        void document.exitPictureInPicture().catch(() => undefined);
        return;
      }
      if (el.webkitSetPresentationMode) {
        el.webkitSetPresentationMode('picture-in-picture');
        // Se o web app recusar direto, tenta de novo no mesmo toque
        // depois de um instante curtinho com o video ja tocando
        window.setTimeout(() => {
          try {
            if (el.webkitPresentationMode !== 'picture-in-picture' && !el.paused) {
              el.webkitSetPresentationMode?.('picture-in-picture');
            }
          } catch { /* sistema decide */ }
        }, 120);
        return;
      }
      if (document.pictureInPictureEnabled && el.requestPictureInPicture) {
        void el.requestPictureInPicture().catch(() => undefined);
      }
    } catch {
      // ignore PiP errors on restricted devices
    }
  };

  // Tela cheia sincrona no toque: no iPhone abre o player do iOS,
  // que e onde o PiP ao sair do app acontece
  const handleFullscreen = () => {
    const el = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    const box = playerBoxRef.current;
    try {
      if (el?.paused) void el.play().catch(() => undefined);
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
      } else if (el?.webkitEnterFullscreen) {
        el.webkitEnterFullscreen();
      } else if (box?.requestFullscreen) {
        void box.requestFullscreen().catch(() => undefined);
      }
    } catch {
      // ignore
    }
  };

  const handleEnded = () => {
    setPlaying(false);
    onProgress(duration || video.duration, duration || video.duration);
    if (autoNext && related.length > 0) {
      onSelectVideo(related[0]);
    }
  };

  const handleRetry = () => {
    // Manual tambem renova token e muda a URL; recarregar a mesma URL
    // repetia o mesmo 401/502 do redeploy.
    recoveryAttemptsRef.current = 0;
    triedAlternativeKeysRef.current = new Set([video.videoKey]);
    scheduleRecovery(true);
  };

  const handleSelectChannelOption = (option: VideoSourceOption) => {
    const pos = useTranscodeMode
      ? transcodeOffsetSec + (videoRef.current?.currentTime || 0)
      : videoRef.current?.currentTime || currentTime || 0;
    setShowChannelModal(false);
    setMediaError(false);
    onSwitchSource(option, pos);
  };

  const handleCreateListSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newListName.trim() || creatingList) return;
    setCreatingList(true);
    await onCreateListWithVideo(newListName.trim(), video);
    setNewListName('');
    setCreatingList(false);
  };

  const pct = duration > 0 ? (currentTime / duration) * 100 : 0;

  // Adianta o comeco do proximo video da fila
  useEffect(() => {
    if (related[0]) {
      const timer = window.setTimeout(() => prefetchVideoStart(related[0].streamUrl), 4000);
      return () => window.clearTimeout(timer);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video.videoKey]);

  return (
    <div
      className={
        isExpanded
          ? 'fixed inset-0 z-50 yc-bg-fixed flex flex-col overflow-hidden'
          : 'fixed inset-0 z-[70] pointer-events-none'
      }
    >
      {/* Player: o mesmo elemento <video> vira o quadradinho ao minimizar,
          sem remontar nem reiniciar a reproducao */}
      <div
        ref={playerBoxRef}
        className={
          isExpanded
            ? 'relative z-20 w-full shrink-0 bg-black pt-safe'
            : 'pointer-events-auto absolute select-none'
        }
        style={
          isExpanded
            ? undefined
            : {
                left: currentMiniPos.x,
                top: currentMiniPos.y,
                width: MINI_W,
                height: MINI_H,
                touchAction: 'none',
                transition: miniDragging ? 'none' : 'left 220ms ease, top 220ms ease',
              }
        }
        onClick={() => { if (isExpanded) setControlsVisible((v) => !v); }}
        onPointerDown={handleMiniPointerDown}
        onPointerMove={handleMiniPointerMove}
        onPointerUp={handleMiniPointerEnd}
        onPointerCancel={handleMiniPointerEnd}
      >
        <div
          className={
            isExpanded
              ? 'relative mx-auto aspect-video w-full max-w-5xl bg-black overflow-hidden'
              : 'relative h-full w-full overflow-hidden rounded-2xl border border-white/20 bg-black shadow-2xl shadow-black/60'
          }
        >
          {activeSrc && (
            <video
              key={activeSrc}
              ref={videoRef}
              src={needsHlsJs ? undefined : activeSrc}
              playsInline
              autoPlay
              // @ts-expect-error autoPictureInPicture ainda nao esta nos tipos
              autoPictureInPicture
              preload="auto"
              className={`h-full w-full bg-black ${isExpanded ? 'object-contain' : 'object-cover'}`}
              onLoadedMetadata={(e) => {
                const el = e.currentTarget;
                const metaDur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
                const effectiveDur = video.duration > 0 ? Math.max(video.duration, metaDur) : metaDur;
                setDuration(effectiveDur);
                setLoadingMedia(false);
                const seekTarget = pendingSeekRef.current ?? (!appliedStartRef.current ? startAt : 0);
                if (!useTranscodeMode && seekTarget > 2 && effectiveDur > seekTarget + 2) {
                  el.currentTime = seekTarget;
                }
                if (seekTarget > 0) appliedStartRef.current = true;
                pendingSeekRef.current = null;
                el.playbackRate = speed;
                if (el.paused) {
                  void el.play().catch(() => undefined);
                }
              }}
              onLoadedData={() => setLoadingMedia(false)}
              onCanPlay={() => setLoadingMedia(false)}
              onCanPlayThrough={() => setLoadingMedia(false)}
              onWaiting={() => setLoadingMedia(true)}
              onPlaying={() => {
                setLoadingMedia(false);
                setMediaError(false);
                if (!stableSinceRef.current) stableSinceRef.current = Date.now();
              }}
              onPlay={() => {
                setLoadingMedia(false);
                setMediaError(false);
                setPlaying(true);
                onPlayStateChange(true, pct);
              }}
              onPause={(e) => {
                const el = e.currentTarget;
                const ct = useTranscodeMode ? transcodeOffsetSec + (el.currentTime || 0) : el.currentTime || 0;
                const elDur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
                const dur = video.duration > 0 ? Math.max(video.duration, elDur) : duration || elDur;
                setLoadingMedia(false);
                setPlaying(false);
                onPlayStateChange(false, dur > 0 ? (ct / dur) * 100 : 0);
                if (ct > 2 && dur > 0) {
                  onProgress(ct, dur);
                }
              }}
              onTimeUpdate={(e) => {
                const el = e.currentTarget;
                const ct = useTranscodeMode ? transcodeOffsetSec + (el.currentTime || 0) : el.currentTime || 0;
                const elDur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
                const dur = video.duration > 0 ? Math.max(video.duration, elDur) : duration || elDur;
                setLoadingMedia(false);
                setCurrentTime(ct);
                recoveryPositionRef.current = ct;
                if (stableSinceRef.current && Date.now() - stableSinceRef.current > 8000) {
                  recoveryAttemptsRef.current = 0;
                }
                if (dur > 0) setDuration(dur);
                onPlayStateChange(!el.paused, dur > 0 ? (ct / dur) * 100 : 0);
                const now = Date.now();
                if (now - lastReportRef.current > 4000) {
                  lastReportRef.current = now;
                  onProgress(ct, dur);
                }
              }}
              onEnded={handleEnded}
              onError={(e) => {
                if (e.currentTarget.error) scheduleRecovery();
              }}
            >
              {video.subtitleUrl && subtitlesOn && (
                <track kind="subtitles" src={video.subtitleUrl} srcLang="pt" label="Português" default />
              )}
            </video>
          )}

          {/* Error state with Retry + Alternative Channel Fallback */}
          {isExpanded && mediaError && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-black/85 px-6 text-center"
            >
              <p className="font-display text-[17px] font-medium text-white">
                Não foi possível reproduzir este vídeo
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={handleRetry}
                  className="h-10 rounded-full bg-violet-600 px-5 text-[14px] font-semibold text-white hover:bg-violet-500 transition"
                >
                  Tentar de novo
                </button>
                {otherSources.length > 0 && (
                  <button
                    type="button"
                    onClick={() => handleSelectChannelOption(otherSources[0])}
                    className="h-10 rounded-full yc-surface px-5 text-[14px] font-semibold text-white hover:bg-white/15 transition"
                  >
                    Reproduzir por {otherSources[0].channelName}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Subtle buffering spinner when active playback stalls */}
          {loadingMedia && playing && !mediaError && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
              <span className="h-10 w-10 animate-spin rounded-full border-[3px] border-white/25 border-t-white" />
            </div>
          )}

          {/* Mini player: quadradinho com o video passando, arrastar
              para esquerda/direita e para cima/baixo, gruda no lado,
              tocar volta para o player grande */}
          {!isExpanded && (
            <div className="absolute inset-0 z-20">
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-black/75 to-transparent" />
              {!playing && !loadingMedia && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <span className="flex h-11 w-11 items-center justify-center rounded-full bg-black/55 text-white">
                    <Play className="h-5 w-5 fill-current ml-0.5" />
                  </span>
                </div>
              )}
              <button
                type="button"
                aria-label="Fechar mini player"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => { e.stopPropagation(); onClose(); }}
                className="absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white active:scale-90 transition"
              >
                <X className="h-4 w-4" />
              </button>
              <div className="absolute inset-x-2 bottom-2 flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label={playing ? 'Pausar' : 'Reproduzir'}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => { e.stopPropagation(); togglePlay(); }}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-black shadow active:scale-90 transition"
                >
                  {playing ? <Pause className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 fill-current ml-0.5" />}
                </button>
                <p className="min-w-0 flex-1 truncate text-[11px] font-semibold leading-tight text-white">{displayTitle}</p>
              </div>
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-white/20">
                <div
                  className="h-full bg-gradient-to-r from-blue-400 to-violet-400 transition-[width] duration-200"
                  style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                />
              </div>
            </div>
          )}

          {/* Controls Overlay */}
          {isExpanded && (
          <div
            className={`absolute inset-0 z-20 flex flex-col justify-between transition-opacity duration-200 ${
              controlsVisible || !playing ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`}
            style={{
              background:
                'linear-gradient(180deg, rgba(0,0,0,0.62) 0%, rgba(0,0,0,0.12) 45%, rgba(0,0,0,0.78) 100%)',
            }}
          >
            {/* Top Bar */}
            <div className="flex items-center justify-between px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label="Minimizar"
                  onClick={onMinimize}
                  className="flex h-10 w-10 items-center justify-center rounded-full bg-black/45 text-white hover:bg-black/70"
                >
                  <ChevronDown className="h-5 w-5" />
                </button>
              </div>
              <YuCineLogo size="sm" wordmarkTone="light" />
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label="Opções de reprodução"
                  onClick={() => setShowOptions(true)}
                  className="flex h-10 w-10 items-center justify-center rounded-full bg-black/45 text-white hover:bg-black/70"
                >
                  <SlidersHorizontal className="h-4.5 w-4.5" />
                </button>
                <button
                  type="button"
                  aria-label="Fechar player"
                  onClick={onClose}
                  className="flex h-10 w-10 items-center justify-center rounded-full bg-black/45 text-white hover:bg-black/70"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            {/* Center Transport Controls */}
            <div className="flex items-center justify-center gap-7" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                aria-label="Voltar 10 segundos"
                onClick={() => seekBy(-10)}
                className="flex h-12 w-12 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/65 transition"
              >
                <RotateCcw className="h-6 w-6" />
              </button>
              <button
                type="button"
                aria-label={playing ? 'Pausar' : 'Reproduzir'}
                onClick={togglePlay}
                className="flex h-16 w-16 items-center justify-center rounded-full bg-white/95 text-black shadow-xl active:scale-95 transition"
              >
                {loadingMedia && !playing ? (
                  <span className="h-6 w-6 animate-spin rounded-full border-2 border-black/30 border-t-black" />
                ) : playing ? (
                  <Pause className="h-7 w-7 fill-current" />
                ) : (
                  <Play className="h-7 w-7 fill-current ml-1" />
                )}
              </button>
              <button
                type="button"
                aria-label="Avançar 10 segundos"
                onClick={() => seekBy(10)}
                className="flex h-12 w-12 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/65 transition"
              >
                <RotateCw className="h-6 w-6" />
              </button>
            </div>

            {/* Bottom Scrub Bar + PiP / Fullscreen */}
            <div className="px-3 pb-2.5 space-y-1.5" onClick={(e) => e.stopPropagation()}>
              <input
                type="range"
                min={0}
                max={Math.max(duration, 1)}
                step={0.5}
                value={Math.min(currentTime, Math.max(duration, 1))}
                onChange={(e) => handleScrub(Number(e.target.value))}
                aria-label="Progresso do vídeo"
                className="w-full h-1.5 accent-violet-500 cursor-pointer"
              />
              <div className="flex items-center justify-between text-[12px] text-white/90 font-mono-num">
                <span>
                  {formatDuration(currentTime) || '0:00'} / {formatDuration(duration) || '0:00'}
                </span>
                <div className="flex items-center gap-1">
                  {video.subtitleUrl && (
                    <button
                      type="button"
                      aria-label="Legendas"
                      onClick={() => setSubtitlesOn((v) => !v)}
                      className={`flex h-9 w-9 items-center justify-center rounded-full ${
                        subtitlesOn ? 'text-violet-400 bg-white/15' : 'text-white/80 hover:bg-white/10'
                      }`}
                    >
                      <Subtitles className="h-4.5 w-4.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label="Picture-in-Picture"
                    onClick={handlePiP}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-white/90 hover:bg-white/10"
                  >
                    <PictureInPicture2 className="h-4.5 w-4.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Minimizar player"
                    onClick={onMinimize}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-white/90 hover:bg-white/10"
                  >
                    <Minimize2 className="h-4.5 w-4.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Tela cheia"
                    onClick={handleFullscreen}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-white/90 hover:bg-white/10"
                  >
                    <Maximize className="h-4.5 w-4.5" />
                  </button>
                </div>
              </div>
            </div>
          </div>
          )}
        </div>
      </div>

      {isExpanded && (<>
      {/* Details & Related Episodes */}
      <div className="mx-auto w-full max-w-4xl flex-1 overflow-y-auto px-5 sm:px-7 py-5 pb-24 space-y-5">
        <div>
          <div className="flex items-start gap-2">
            <h1 className="min-w-0 font-display text-[24px] sm:text-[28px] font-bold leading-tight text-[var(--yc-text)] text-balance">
              {displayTitle}
            </h1>
            {onEditEpisode && (
              <button type="button" aria-label="Editar" title="Editar" onClick={() => onEditEpisode(video)} className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--yc-text-muted)] transition hover:text-[var(--yc-text)] active:scale-95">
                <Pencil className="h-4 w-4" strokeWidth={1.8} />
              </button>
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] yc-muted">
            {video.audioType && (
              <span className="font-semibold text-[var(--yc-text)]/80">{video.audioType}</span>
            )}
            {video.audioType && (video.duration > 0 || userRating > 0) && <span>·</span>}
            {video.duration > 0 && <span className="font-mono-num">{formatDuration(video.duration)}</span>}
            {userRating > 0 && (
              <>
                {video.duration > 0 && <span>·</span>}
                <span className="inline-flex items-center gap-1 text-amber-400 font-medium font-mono-num">
                  <Star className="h-3.5 w-3.5 fill-current" />
                  {userRating}/5
                </span>
              </>
            )}
          </div>
        </div>

        {/* Channel Row + Switch Channel Action (when same movie is available in multiple channels) */}
        <div className="flex items-center gap-3 py-3 border-y yc-divider">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full yc-icon-ring">
            {video.channelPhotoUrl ? (
              <img
                src={video.channelPhotoUrl}
                alt={video.channelName}
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
            ) : (
              <span className="font-display text-sm font-bold text-violet-400">
                {(video.channelName || 'YC').slice(0, 2).toUpperCase()}
              </span>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate font-display text-[16px] font-semibold text-[var(--yc-text)]">
              {video.channelName}
            </p>
            {video.audioType && <p className="text-[12px] yc-muted">{video.audioType}</p>}
          </div>

          {alternatives.length > 1 && (
            <button
              type="button"
              onClick={() => setShowChannelModal(true)}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full yc-surface px-3.5 text-[12.5px] font-medium text-[var(--yc-text)] hover:border-white/25 transition whitespace-nowrap"
            >
              <ArrowLeftRight className="h-3.5 w-3.5 text-violet-400" />
              <span>Trocar canal</span>
            </button>
          )}
        </div>

        {/* Action Buttons: Favoritar · Adicionar à lista · Avaliar */}
        <div className="grid grid-cols-3 gap-2.5">
          <button
            type="button"
            onClick={onToggleFavorite}
            className={`flex h-11 items-center justify-center gap-2 rounded-full text-[13px] font-medium transition whitespace-nowrap ${
              isFavorite
                ? 'bg-gradient-to-r from-blue-600 to-violet-600 text-white'
                : 'yc-surface text-[var(--yc-text)] hover:border-white/20'
            }`}
          >
            <Heart className={`h-4 w-4 ${isFavorite ? 'fill-current' : ''}`} />
            <span>Favoritar</span>
          </button>

          <button
            type="button"
            onClick={() => setShowListsModal(true)}
            className={`flex h-11 items-center justify-center gap-1.5 rounded-full text-[13px] font-medium transition whitespace-nowrap ${
              inAnyList
                ? 'bg-gradient-to-r from-blue-600 to-violet-600 text-white'
                : 'yc-surface text-[var(--yc-text)] hover:border-white/20'
            }`}
          >
            <ListPlus className="h-4 w-4 shrink-0" />
            <span>Lista</span>
          </button>

          <button
            type="button"
            onClick={() => { setDraftStars(userRating); setDraftComment(userRatingComment); setShowRatingModal(true); }}
            className={`flex h-11 items-center justify-center gap-1.5 rounded-full text-[13px] font-medium transition whitespace-nowrap ${
              userRating > 0
                ? 'bg-amber-500/20 border border-amber-400/40 text-amber-300'
                : 'yc-surface text-[var(--yc-text)] hover:border-white/20'
            }`}
          >
            <Star className={`h-4 w-4 ${userRating > 0 ? 'fill-current' : ''}`} />
            <span>{userRating > 0 ? `Nota ${userRating}` : 'Avaliar'}</span>
          </button>
        </div>

        {/* Related / Episodes */}
        {related.length > 0 && (
          <div className="space-y-3 pt-2">
            <h2 className="font-display text-[18px] font-semibold text-[var(--yc-text)]">{isSeriesQueue ? 'Próximos episódios' : 'Episódios e relacionados'}</h2>
            <div className="yc-divide-y">
              {related.map((item) => (
                <div key={item.videoKey} className="relative flex w-full items-center">
                <button
                  type="button"
                  onClick={() => onSelectVideo(item)}
                  className="flex min-w-0 flex-1 items-center gap-3 py-3 pr-8 text-left hover:opacity-85 transition"
                >
                  <div className="h-[72px] w-[54px] shrink-0 overflow-hidden rounded-xl border border-[var(--yc-border)]">
                    <VideoPoster src={item.posterUrl} title={item.seriesTitle || item.title} year={item.year} customPoster={item.posterIsCustom} officialPosterOnly directPosterIsOfficial={item.source === 'catalog'} webPosterTitle={item.posterSearchTitle || item.seriesTitle || item.title} aspect="video" className="h-full w-full" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[14px] font-semibold text-[var(--yc-text)]">{isSeriesQueue ? episodeLabel(item) : item.title}</p>
                    <p className="truncate text-[12px] yc-muted font-mono-num">
                      {[item.audioType, item.channelName, item.duration > 0 ? formatDuration(item.duration) : '']
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                </button>
                <EpisodeEditButton item={item} onEditEpisode={onEditEpisode} className="!right-0 !top-1/2 -translate-y-1/2 !text-[var(--yc-text-muted)] drop-shadow-none" />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Centered Frosted-Glass Speed / Quality Options Panel */}
      {showOptions && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center px-6"
          onClick={() => setShowOptions(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="yc-glass-panel w-full max-w-[300px] rounded-[24px] p-4 space-y-4 yc-fade-up"
          >
            <div className="flex items-center justify-between border-b yc-divider pb-2">
              <span className="font-display text-[15px] font-semibold text-[var(--yc-text)]">Velocidade</span>
              <button
                type="button"
                aria-label="Fechar"
                onClick={() => setShowOptions(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full yc-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {SPEEDS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => {
                    setSpeed(s);
                    setShowOptions(false);
                  }}
                  className={`h-10 rounded-xl text-[13.5px] font-medium font-mono-num transition ${
                    speed === s ? 'bg-violet-600 text-white' : 'yc-surface text-[var(--yc-text)]'
                  }`}
                >
                  {s}x
                </button>
              ))}
            </div>

            {video.qualities && video.qualities.length > 1 && (
              <div className="space-y-2 border-t yc-divider pt-3">
                <span className="block font-display text-[14px] font-semibold text-[var(--yc-text)]">Qualidade</span>
                <div className="flex flex-wrap gap-2">
                  {video.qualities.map((q) => (
                    <button
                      key={q.label}
                      type="button"
                      onClick={() => {
                        setSelectedQualityUrl(q.url);
                        setShowOptions(false);
                      }}
                      className={`h-9 rounded-xl px-3 text-[13px] font-medium ${
                        activeSrc === q.url ? 'bg-violet-600 text-white' : 'yc-surface text-[var(--yc-text)]'
                      }`}
                    >
                      {q.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Centered Frosted-Glass Add to List Modal */}
      {showListsModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center px-6"
          onClick={() => setShowListsModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="yc-glass-panel w-full max-w-[330px] max-h-[65vh] overflow-y-auto rounded-[24px] p-4 space-y-3 yc-fade-up"
          >
            <div className="flex items-center justify-between border-b yc-divider pb-2">
              <span className="font-display text-[15px] font-semibold text-[var(--yc-text)]">Adicionar à lista</span>
              <button
                type="button"
                aria-label="Fechar"
                onClick={() => setShowListsModal(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full yc-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {lists.length > 0 && (
              <div className="space-y-1.5">
                {lists.map((l) => {
                  const hasItem = l.items.some((it) => it.videoKey === video.videoKey);
                  return (
                    <button
                      key={l.listId}
                      type="button"
                      onClick={() => void onToggleListVideo(l.listId, video)}
                      className="flex h-11 w-full items-center justify-between rounded-xl px-3 text-left text-[14px] font-medium text-[var(--yc-text)] hover:bg-white/10 transition"
                    >
                      <span className="truncate">{l.name}</span>
                      {hasItem && <Check className="h-4 w-4 text-violet-400 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}

            <form onSubmit={handleCreateListSubmit} className="flex gap-2 pt-1 border-t yc-divider">
              <input
                type="text"
                value={newListName}
                onChange={(e) => setNewListName(e.target.value)}
                placeholder="Nova lista"
                className="h-10 flex-1 rounded-full yc-surface px-3.5 text-[13.5px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:outline-none focus:border-violet-500"
              />
              <button
                type="submit"
                disabled={!newListName.trim() || creatingList}
                aria-label="Criar lista"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-r from-blue-600 to-violet-600 text-white disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Centered Frosted-Glass Star Rating Modal */}
      {showRatingModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center px-6"
          onClick={() => setShowRatingModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="yc-glass-panel w-full max-w-[300px] rounded-[24px] p-5 space-y-4 yc-fade-up text-center"
          >
            <div className="flex items-center justify-between border-b yc-divider pb-2">
              <span className="font-display text-[15px] font-semibold text-[var(--yc-text)]">Avaliar</span>
              <button
                type="button"
                aria-label="Fechar"
                onClick={() => setShowRatingModal(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full yc-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center justify-center gap-2 py-2">
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  key={star}
                  type="button"
                  aria-label={`${star} estrelas`}
                  onClick={() => setDraftStars(draftStars === star ? 0 : star)}
                  className="p-1.5 transition-transform active:scale-90"
                >
                  <Star
                    className={`h-8 w-8 ${
                      star <= draftStars ? 'fill-amber-400 text-amber-400' : 'text-[var(--yc-text-muted)]'
                    }`}
                  />
                </button>
              ))}
            </div>

            <textarea
              value={draftComment}
              onChange={(e) => setDraftComment(e.target.value.slice(0, 1000))}
              placeholder="Comentário"
              rows={3}
              className="w-full resize-none rounded-2xl bg-black/25 border border-[var(--yc-border)] px-3.5 py-2.5 text-left text-[14px] text-[var(--yc-text)] outline-none focus:border-violet-400"
            />
            <button
              type="button"
              disabled={draftStars <= 0}
              onClick={() => {
                void onRateVideo(video, draftStars, draftComment);
                setShowRatingModal(false);
              }}
              className="h-10 w-full rounded-full bg-white text-[13.5px] font-semibold text-black disabled:opacity-50"
            >
              Salvar
            </button>
            {userRating > 0 && (
              <button
                type="button"
                onClick={() => {
                  void onRateVideo(video, 0, '');
                  setShowRatingModal(false);
                }}
                className="text-[13px] yc-muted hover:text-[var(--yc-text)]"
              >
                Remover avaliação
              </button>
            )}
          </div>
        </div>
      )}

      {/* Centered Frosted-Glass Channel Switcher Modal */}
      {showChannelModal && alternatives.length > 1 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center px-6"
          onClick={() => setShowChannelModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="yc-glass-panel w-full max-w-[330px] max-h-[60vh] overflow-y-auto rounded-[24px] p-3 space-y-1 yc-fade-up"
          >
            <div className="flex items-center justify-between px-3 py-2 border-b yc-divider">
              <span className="font-display text-[15px] font-semibold text-[var(--yc-text)]">Escolher canal</span>
              <button
                type="button"
                aria-label="Fechar"
                onClick={() => setShowChannelModal(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full yc-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-1 pt-1">
              {alternatives.map((opt) => {
                const isActive = opt.videoKey === video.videoKey;
                return (
                  <button
                    key={opt.videoKey}
                    type="button"
                    onClick={() => handleSelectChannelOption(opt)}
                    className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-white/10 transition"
                  >
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--yc-accent-soft)]">
                      {opt.channelPhotoUrl ? (
                        <img
                          src={opt.channelPhotoUrl}
                          alt={opt.channelName}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span className="text-xs font-bold text-violet-400">
                          {opt.channelName.slice(0, 2).toUpperCase()}
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[14px] font-medium text-[var(--yc-text)]">{opt.channelName}</p>
                      {opt.audioType && <p className="text-[11.5px] yc-muted">{opt.audioType}</p>}
                    </div>
                    {isActive && <Check className="h-4 w-4 text-violet-400 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
      </>)}
    </div>
  );
};
