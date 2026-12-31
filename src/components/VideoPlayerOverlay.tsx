import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  Heart,
  ListPlus,
  Pause,
  PictureInPicture2,
  Play,
  Plus,
  SlidersHorizontal,
  Star,
  Subtitles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { UserWatchList, VideoItem, VideoSourceOption } from '../../shared/types';
import { formatDuration } from '../lib/format';
import { episodeLabel, withoutTooShortVideos } from '../lib/dedupe';
import { VideoPoster } from './VideoPoster';
import { EpisodeEditButton } from './EpisodeEdit';
import { cancelPrefetchVideoStart, notifyPlaybackActive, prefetchVideoStart, refreshMediaToken, withFreshMediaToken } from '../lib/api';
import { beginPlaybackActivity } from '../lib/playbackActivity';
import { PlayerControls } from './PlayerControls';
import { episodeDisplayTitle, workDisplayTitle } from '../../shared/displayTitle';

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
  const [forceDirect, setForceDirect] = useState(false);
  const [mutedAutoplay, setMutedAutoplay] = useState(false);
  const [transcodeOffsetSec, setTranscodeOffsetSec] = useState(0);
  const [mediaError, setMediaError] = useState(false);
  const [loadingMedia, setLoadingMedia] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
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
  const userPausedRef = useRef(false);
  const playPendingRef = useRef(false);
  const formatErrorRef = useRef(false);
  const stallRef = useRef<{ at: number; pos: number }>({ at: Date.now(), pos: 0 });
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
  useEffect(() => { if (!isExpanded) setMiniPos(null); }, [isExpanded]);
  // Player ativo = prioridade total: fundo pausa no cliente e servidor.
  useEffect(() => {
    const end = beginPlaybackActivity();
    notifyPlaybackActive(true);
    const heartbeat = window.setInterval(() => notifyPlaybackActive(true), 20000);
    return () => {
      window.clearInterval(heartbeat);
      notifyPlaybackActive(false);
      end();
    };
  }, [video.videoKey]);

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
  const isNativeTranscode = rawBaseSrc.includes('/api/telegram/transcode/')
    || rawBaseSrc.includes('/api/web-source/transcode');
  const decodedSrc = (() => {
    try { return decodeURIComponent(rawBaseSrc).toLowerCase(); }
    catch { return rawBaseSrc.toLowerCase(); }
  })();
  const webNeedsTranscode = rawBaseSrc.includes('/api/web-source/stream')
    && (video.mimeType?.includes('dash+xml')
      || /\.(?:mpd|mkv|avi|ts|m2ts|flv|wmv|mpg|mpeg|3gp)(?:[?&#]|$)/.test(decodedSrc));
  const useTranscodeMode = !forceDirect && (isNativeTranscode || transcodeFallback || webNeedsTranscode);
  const activeSrc = React.useMemo(() => {
    if (!rawBaseSrc) return '';
    if (!useTranscodeMode) return rawBaseSrc.replace('/api/telegram/transcode/', '/api/telegram/stream/');
    const upgraded = rawBaseSrc
      .replace('/api/telegram/stream/', '/api/telegram/transcode/')
      .replace('/api/web-source/stream', '/api/web-source/transcode');
    if (transcodeOffsetSec <= 0) return upgraded;
    const sep = upgraded.includes('?') ? '&' : '?';
    return `${upgraded}${sep}start=${Math.floor(transcodeOffsetSec)}`;
  }, [rawBaseSrc, useTranscodeMode, transcodeOffsetSec]);
  const displayTitle = episodeDisplayTitle(video);
  const isHlsSrc = Boolean(
    video.mimeType?.includes('mpegurl') || activeSrc.startsWith('/api/trailer/') ||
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
        else scheduleRecovery(true);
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
  const alternatives = video.alternatives || [];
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
    const initialStartsTranscode = resolvedSrc.includes('/api/telegram/transcode/') || resolvedSrc.includes('/api/web-source/transcode') || webNeedsTranscode;
    setTranscodeFallback(false);
    setForceDirect(false);
    setMutedAutoplay(false);
    userPausedRef.current = false;
    playPendingRef.current = false;
    formatErrorRef.current = false;
    stallRef.current = { at: Date.now(), pos: startAt || 0 };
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

  // Autoplay iPhone: gesto pode se perder na busca/token; se o play com
  // som for recusado, toca mudo na hora (nunca fica so no timestamp) e
  // o toque no play/volume devolve o som.
  const attemptPlay = (el: HTMLVideoElement | null = videoRef.current) => {
    if (!el || userPausedRef.current || !el.paused || playPendingRef.current) return;
    el.playsInline = true;
    el.controls = false;
    playPendingRef.current = true;
    void el.play()
      .catch(() => {
        // Gesto perdido na busca/token: toca mudo na hora, nunca
        // fica só no timestamp; toque no play/volume devolve o som.
        el.muted = true;
        setMutedAutoplay(true);
        return el.play().catch(() => undefined);
      })
      .finally(() => { playPendingRef.current = false; });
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
          const needsToken = base.startsWith('/api/telegram/') || base.startsWith('/api/drive/') || base.startsWith('/api/web-source/');
          const freshToken = needsToken ? await refreshMediaToken(true, true) : null;
          const tokenized = freshToken ? withFreshMediaToken(base, freshToken) : base;
          const sep = tokenized.includes('?') ? '&' : '?';
          const retryUrl = `${tokenized}${sep}retry=${Date.now()}`;
          pendingSeekRef.current = pos;
          appliedStartRef.current = false;

          const isStreamBase = base.includes('/api/telegram/stream/') || base.includes('/api/web-source/stream');
          if (attempt === 0 && isStreamBase && !useTranscodeMode && !formatErrorRef.current) {
            // Primeira recuperação: mesmo stream, token novo. Antes
            // caía direto no transcode com o stream ainda carregando
            // e nenhum dos dois começava a reproduzir.
            setForceDirect(true);
            setTranscodeFallback(false);
            setTranscodeOffsetSec(0);
            pendingSeekRef.current = pos;
          } else if ((attempt === 1 || formatErrorRef.current) && isStreamBase && !useTranscodeMode) {
            setForceDirect(false);
            setTranscodeOffsetSec(Math.floor(pos));
            setTranscodeFallback(true);
          } else if (attempt === 2 && (base.includes('/api/telegram/') || base.includes('/api/web-source/'))) {
            // Transcode tambem travou: volta ao stream direto com token novo.
            setTranscodeFallback(false);
            setForceDirect(true);
            setTranscodeOffsetSec(0);
            pendingSeekRef.current = pos;
          } else if (attempt >= 3 && base.includes('/api/telegram/')) {
            setForceDirect(false);
            setTranscodeOffsetSec(Math.floor(pos));
            setTranscodeFallback(true);
          } else if (useTranscodeMode) {
            setTranscodeOffsetSec(Math.floor(pos));
          }
          formatErrorRef.current = false;
          setSrcOverride(retryUrl);
          setMediaError(false);
          setLoadingMedia(true);
        } finally {
          recoveryInFlightRef.current = false;
        }
      })();
    }, immediate ? 0 : delays[attempt]);
  };

  // Watchdog: nao comecou ou travou no mesmo segundo = recuperacao
  // automatica (token novo -> transcode -> direto), sem esperar e sem
  // mostrar erro de primeira. Pausa do usuario nao entra.
  useEffect(() => {
    if (mediaError || !activeSrc) return;
    stallRef.current = { at: Date.now(), pos: currentTime };
    const timer = window.setInterval(() => {
      const el = videoRef.current;
      if (!el || userPausedRef.current || mediaError) return;
      const pos = useTranscodeMode ? transcodeOffsetSec + (el.currentTime || 0) : el.currentTime || 0;
      if (pos > stallRef.current.pos + 0.25) {
        stallRef.current = { at: Date.now(), pos };
        return;
      }
      const stuckMs = Date.now() - stallRef.current.at;
      const notStarted = pos < 0.25 && el.readyState < 3;
      // Início pelo Telegram leva segundos até o primeiro trecho:
      // interromper em 3,5s e trocar a fonte reiniciava o download
      // em ciclo e nada reproduzia. Graça de 15s no início, 10s
      // travado no meio; erro de verdade entra pelo onError.
      if ((notStarted && stuckMs > 15000) || (!el.paused && pos >= 0.25 && stuckMs > 10000)) {
        stallRef.current = { at: Date.now(), pos };
        if (el.paused && el.readyState >= 2) attemptPlay(el);
        else scheduleRecovery(true);
      }
    }, 1000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSrc, mediaError, useTranscodeMode, transcodeOffsetSec]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Ao abrir/trocar de video os controles aparecem sempre; nada de
  // tela preta sem interface.
  useEffect(() => { if (isExpanded) setControlsVisible(true); }, [isExpanded, video.videoKey]);

  // Garante o play ao montar/trocar a fonte (autoplay sozinho falha
  // no iPhone quando o gesto se perde na busca do token).
  useEffect(() => {
    if (!activeSrc || needsHlsJs) return;
    cancelPrefetchVideoStart(activeSrc);
    const t = window.setTimeout(() => attemptPlay(), 60);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSrc]);

  // Apply playback speed
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
  }, [speed, activeSrc]);

  // Auto-hide controls while playing
  useEffect(() => {
    if (!playing || loadingMedia || mediaError || currentTime < 1 || !controlsVisible || showOptions || showListsModal || showRatingModal || showChannelModal) return;
    const t = setTimeout(() => setControlsVisible(false), 3200);
    return () => clearTimeout(t);
  }, [playing, loadingMedia, mediaError, currentTime, controlsVisible, showOptions, showListsModal, showRatingModal, showChannelModal]);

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

  const togglePlay = () => {
    const el = videoRef.current;
    if (mediaError) {
      recoveryAttemptsRef.current = 0;
      scheduleRecovery(true);
      setControlsVisible(true);
      return;
    }
    if (!el) return;
    if (el.paused || mutedAutoplay) {
      userPausedRef.current = false;
      el.muted = false;
      setMutedAutoplay(false);
      void el.play().catch(() => attemptPlay(el));
    } else {
      userPausedRef.current = true;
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

  // Sem player antigo/nativo de forma alguma: o botão de PiP só
  // minimiza para o mini player do próprio YuCine, mesmo elemento.
  const handlePiP = () => {
    const el = videoRef.current;
    userPausedRef.current = false;
    attemptPlay(el);
    onMinimize();
  };

  const handleCast = () => {
    const el = videoRef.current as (HTMLVideoElement & {
      webkitShowPlaybackTargetPicker?: () => void;
      remote?: { prompt?: () => Promise<void> };
    }) | null;
    try {
      if (el?.webkitShowPlaybackTargetPicker) el.webkitShowPlaybackTargetPicker();
      else void el?.remote?.prompt?.().catch(() => undefined);
    } catch { /* sistema decide */ }
  };

  // Tela cheia só na caixa do player novo, nunca no player nativo
  const handleFullscreen = () => {
    const el = videoRef.current;
    const box = playerBoxRef.current;
    try {
      userPausedRef.current = false;
      attemptPlay(el);
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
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
          ? 'fixed inset-x-0 top-0 z-[90] aspect-[16/10] max-h-[460px] w-full overflow-hidden bg-black shadow-2xl shadow-black/60 sm:aspect-[21/9]'
          : 'fixed inset-0 z-[100] pointer-events-none'
      }
    >
      {/* Player: o mesmo elemento <video> vira o quadradinho ao minimizar,
          sem remontar nem reiniciar a reproducao */}
      <div
        ref={playerBoxRef}
        className={
          isExpanded
            ? 'relative z-20 h-full w-full bg-black'
            : 'pointer-events-auto absolute select-none'
        }
        style={
          isExpanded
            ? undefined
            : {
                right: 12,
                bottom: 96,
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
              ? 'relative h-full w-full bg-black overflow-hidden'
              : 'relative h-full w-full overflow-hidden rounded-2xl border border-white/20 bg-black shadow-2xl shadow-black/60'
          }
        >
          {loadingMedia && video.posterUrl && (
            <img src={video.posterUrl} alt="" referrerPolicy="no-referrer" className="absolute inset-0 h-full w-full object-cover" />
          )}
          {activeSrc && (
            <video
              key={activeSrc}
              ref={videoRef}
              src={needsHlsJs ? undefined : activeSrc}
              playsInline
              webkit-playsinline="true"
              controls={false}
              disablePictureInPicture
              disableRemotePlayback={false}
              autoPlay
              muted={mutedAutoplay}
              preload="auto"
              className={`relative h-full w-full bg-transparent ${isFullscreen ? 'object-contain' : 'object-cover'}`}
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
                attemptPlay(el);
              }}
              onLoadedData={(e) => { setLoadingMedia(false); attemptPlay(e.currentTarget); }}
              onCanPlay={(e) => { setLoadingMedia(false); attemptPlay(e.currentTarget); }}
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
                const code = e.currentTarget.error?.code;
                if (!code) return;
                if (code === 4) formatErrorRef.current = true; // formato: transcode
                if (code !== 1) scheduleRecovery(true); // 1 = abortado pela troca de fonte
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
          {loadingMedia && !mediaError && (
            <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-black/35">
              <span className="h-10 w-10 animate-spin rounded-full border-[3px] border-white/25 border-t-white" />
              <span className="text-[13px] font-semibold text-white">Carregando…</span>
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

          {isExpanded && (
            <PlayerControls
              playing={playing}
              currentTime={currentTime}
              duration={duration}
              visible={controlsVisible}
              hasNext={Boolean(related[0])}
              onTogglePlay={togglePlay}
              onSeekBy={seekBy}
              onScrub={handleScrub}
              onNext={() => related[0] && onSelectVideo(related[0])}
              onMinimize={onMinimize}
              onCast={handleCast}
              onFullscreen={handleFullscreen}
              onToggleControls={() => setControlsVisible((value) => !value)}
              extraRight={(
                <span className="no-scrollbar flex max-w-[52vw] items-center overflow-x-auto">
                  {video.subtitleUrl && (
                    <button type="button" aria-label="Legendas" onClick={() => setSubtitlesOn((v) => !v)} className={`flex h-10 w-10 items-center justify-center drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)] ${subtitlesOn ? 'text-violet-300' : 'text-white'}`}>
                      <Subtitles className="h-4.5 w-4.5" />
                    </button>
                  )}
                  {mutedAutoplay && (
                    <button type="button" aria-label="Ativar som" onClick={() => { const el = videoRef.current; if (el) { el.muted = false; setMutedAutoplay(false); void el.play().catch(() => undefined); } }} className="flex h-10 w-10 items-center justify-center text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
                      <VolumeX className="h-4.5 w-4.5" />
                    </button>
                  )}
                  <button type="button" aria-label="Favoritar" onClick={onToggleFavorite} className="flex h-10 w-10 items-center justify-center text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
                    <Heart className={`h-4.5 w-4.5 ${isFavorite ? 'fill-current text-red-400' : ''}`} />
                  </button>
                  <button type="button" aria-label="Adicionar à lista" onClick={() => setShowListsModal(true)} className="flex h-10 w-10 items-center justify-center text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
                    <ListPlus className="h-4.5 w-4.5" />
                  </button>
                  {alternatives.length > 1 && (
                    <button type="button" aria-label="Trocar canal" onClick={() => setShowChannelModal(true)} className="flex h-10 w-10 items-center justify-center text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
                      <ArrowLeftRight className="h-4.5 w-4.5" />
                    </button>
                  )}
                  <button type="button" aria-label="Picture-in-Picture" onClick={handlePiP} className="flex h-10 w-10 items-center justify-center text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
                    <PictureInPicture2 className="h-4.5 w-4.5" />
                  </button>
                  <button type="button" aria-label="Opções de reprodução" onClick={() => setShowOptions(true)} className="flex h-10 w-10 items-center justify-center text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
                    <SlidersHorizontal className="h-4.5 w-4.5" />
                  </button>
                </span>
              )}
            />
          )}
        </div>
      </div>

      {isExpanded && (<>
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
