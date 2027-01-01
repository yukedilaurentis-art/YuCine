import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  Heart,
  ListPlus,
  Maximize,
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
import {
  dedupeByYouTubeVideoId,
  episodeLabel,
  withoutTooShortVideos,
  youtubeVideoIdOf,
} from '../lib/dedupe';
import { VideoPoster } from './VideoPoster';
import { EpisodeEditButton } from './EpisodeEdit';
import { cancelPrefetchVideoStart, notifyPlaybackActive, prefetchVideoStart, refreshMediaToken, withFreshMediaToken } from '../lib/api';
import { beginPlaybackActivity } from '../lib/playbackActivity';
import { PlayerControls } from './PlayerControls';
import { episodeDisplayTitle, workDisplayTitle } from '../../shared/displayTitle';
import { needsTranscodeForIphone } from '../../shared/playbackFormat';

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
  onFullscreenChange?: (fullscreen: boolean) => void;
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
  onFullscreenChange,
  onEditEpisode,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const youtubeFrameRef = useRef<HTMLIFrameElement>(null);
  const [youtubeError, setYoutubeError] = useState(false);
  const playerBoxRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(video.duration || 0);
  const [controlsVisible, setControlsVisible] = useState(true);
  // Cada interação que mostra os controles reinicia o auto-hide.
  const [controlsActivity, setControlsActivity] = useState(0);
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
  const [loadingMedia, setLoadingMedia] = useState(true);
  // Capa/backdrop ficam atrás do loading até o primeiro frame de
  // verdade (playing/timeupdate/rVFC), não até o loadedmetadata.
  const [firstFrameReady, setFirstFrameReady] = useState(false);
  // Rodada de recarga do embed oficial quando ele não responde:
  // muda só o parâmetro da URL, a chave do iframe continua estável.
  const [embedRetry, setEmbedRetry] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const pseudoFullscreenRef = useRef(false);
  const [srcOverride, setSrcOverride] = useState('');
  const recoveryAttemptsRef = useRef(0);
  const recoveryRoundRef = useRef(0);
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
  const youtubeReadyRef = useRef(false);
  const playPendingRef = useRef(false);
  const formatErrorRef = useRef(false);
  const stallRef = useRef<{ at: number; pos: number }>({ at: Date.now(), pos: 0 });
  // Autoplay com som e mudo recusados: marca para o watchdog trocar
  // de rota em vez de ficar pausado no timestamp para sempre. Pausa
  // intencional é userPausedRef, separada desta marca.
  const autoplayRefusedRef = useRef(0);
  const hasPlayedRef = useRef(false);
  // Watchdog do embed oficial: quando começou, quando o iframe
  // carregou (onLoad sozinho não confirma reprodução), desde quando
  // está bufferizando/pausado sem ser escolha da pessoa e se já foi
  // confirmado tocando/apresentado.
  const embedSinceRef = useRef(0);
  const embedFrameLoadedAtRef = useRef(0);
  const embedStuckSinceRef = useRef(0);
  const embedConfirmedRef = useRef(false);
  const embedPlayRetryAtRef = useRef(0);
  const embedRetryStartRef = useRef(0);
  const watchdogTickRef = useRef(0);
  const [miniSide, setMiniSide] = useState<'left' | 'right'>(() => {
    try { return localStorage.getItem('yucine-mini-side') === 'left' ? 'left' : 'right'; } catch { return 'right'; }
  });
  const [miniSavedY, setMiniSavedY] = useState<number | null>(() => {
    try { const v = Number(localStorage.getItem('yucine-mini-y')); return Number.isFinite(v) && v > 0 ? v : null; } catch { return null; }
  });
  const [miniPos, setMiniPos] = useState<{ x: number; y: number } | null>(null);
  const [miniDragging, setMiniDragging] = useState(false);
  const miniDragRef = useRef<{ pointerId: number; startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(null);

  const showControls = () => {
    setControlsVisible(true);
    setControlsActivity((value) => value + 1);
  };
  // Toque na área vazia alterna ocultar/mostrar só reproduzindo:
  // pausado, carregando ou com erro os controles nunca somem.
  const toggleControls = () => {
    if (!playing || loadingMedia || youtubeError) {
      showControls();
      return;
    }
    if (controlsVisible) setControlsVisible(false);
    else showControls();
  };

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
    || rawBaseSrc.includes('/api/drive/transcode/')
    || rawBaseSrc.includes('/api/google-drive/transcode/')
    || rawBaseSrc.includes('/api/web-source/transcode');
  // Drive/site/Telegram antigo salvo com MKV/AVI/etc. já abre convertido,
  // sem esperar o iPhone recusar o formato primeiro.
  const sourceNeedsTranscode = /\/api\/(?:telegram|drive|google-drive|web-source)\/stream\b/.test(rawBaseSrc)
    && needsTranscodeForIphone({ url: rawBaseSrc, mimeType: video.mimeType, fileName: video.rawTitle });
  const useTranscodeMode = !forceDirect && (isNativeTranscode || transcodeFallback || sourceNeedsTranscode);
  const activeSrc = React.useMemo(() => {
    if (!rawBaseSrc) return '';
    if (!useTranscodeMode) return rawBaseSrc
      .replace('/api/telegram/transcode/', '/api/telegram/stream/')
      .replace('/api/drive/transcode/', '/api/drive/stream/')
      .replace('/api/google-drive/transcode/', '/api/google-drive/stream/')
      .replace('/api/web-source/transcode', '/api/web-source/stream');
    const upgraded = rawBaseSrc
      .replace('/api/telegram/stream/', '/api/telegram/transcode/')
      .replace('/api/drive/stream/', '/api/drive/transcode/')
      .replace('/api/google-drive/stream/', '/api/google-drive/transcode/')
      .replace('/api/web-source/stream', '/api/web-source/transcode');
    if (transcodeOffsetSec <= 0) return upgraded;
    const sep = upgraded.includes('?') ? '&' : '?';
    return `${upgraded}${sep}start=${Math.floor(transcodeOffsetSec)}`;
  }, [rawBaseSrc, useTranscodeMode, transcodeOffsetSec]);
  const displayTitle = episodeDisplayTitle(video);
  // YouTube: só o embed oficial dentro da mesma área do player.
  // Nada de baixar/extrair stream; o YuCine não hospeda o vídeo.
  const youtubeVideoId = video.youtubeVideoId
    || resolvedSrc.match(/youtube-nocookie\.com\/embed\/([A-Za-z0-9_-]{11})/)?.[1]
    || '';
  // Vale também para obra/embed cuja fonte registrada não é
  // 'youtube', desde que a reprodução seja o embed oficial dele.
  const isYouTube = /^[A-Za-z0-9_-]{11}$/.test(youtubeVideoId)
    && (video.source === 'youtube' || /youtube(?:-nocookie)?\.com\/embed\//.test(resolvedSrc));
  // Recarga do embed por watchdog volta da posição em que travou,
  // não do começo nem do startAt antigo.
  const embedStartSec = embedRetry > 0 ? embedRetryStartRef.current : startAt;
  const youtubeEmbedSrc = isYouTube
    ? `https://www.youtube-nocookie.com/embed/${youtubeVideoId}?autoplay=1&playsinline=1&rel=0&enablejsapi=1&controls=0&hl=pt-BR${embedStartSec > 2 ? `&start=${Math.floor(embedStartSec)}` : ''}${embedRetry > 0 ? `&ycr=${embedRetry}` : ''}${typeof window !== 'undefined' ? `&origin=${encodeURIComponent(window.location.origin)}` : ''}`
    : '';
  // Fontes oficiais fixas (YouTube/Dailymotion/PeerTube): reprodução só
  // pelo embed oficial dentro da área do YuCine. Nada de baixar, extrair
  // stream ou hospedar. Sem Internet Archive/Wikimedia/NASA/Pexels/
  // Pixabay e sem Vimeo fingido.
  const officialVideo = video as VideoItem & {
    officialEmbedUrl?: string;
    officialSourceName?: string;
  };
  const officialEmbedCandidate = officialVideo.officialEmbedUrl
    || (['youtube', 'dailymotion', 'peertube'].includes(video.source) ? resolvedSrc : '')
    || (/youtube-nocookie\.com\/embed\/|dailymotion\.com\/(?:embed\/video\/|video\/)|geo\.dailymotion\.com\/player\.html|\/videos\/embed\//.test(resolvedSrc) ? resolvedSrc : '');
  const officialSourceName = officialVideo.officialSourceName
    || (isYouTube ? 'YouTube'
      : /dailymotion\.com/.test(officialEmbedCandidate) ? 'Dailymotion'
        : /\/videos\/embed\//.test(officialEmbedCandidate) ? 'PeerTube'
          : ['YouTube', 'Dailymotion', 'PeerTube'].includes(video.channelName) ? video.channelName : '');
  const isOfficialEmbed = Boolean(officialSourceName && officialEmbedCandidate);
  // Dailymotion/PeerTube não têm o protocolo de comandos do YouTube aqui:
  // iframe clicável com os controles oficiais + logo/minimizar/tela
  // cheia do YuCine por cima, sem fingir play/pausa que não existe.
  const isClickableOfficialEmbed = isOfficialEmbed && !isYouTube;
  const officialEmbedSrc = isYouTube
    ? youtubeEmbedSrc
    : isOfficialEmbed
      ? (() => {
          try {
            const url = new URL(officialEmbedCandidate);
            if (officialSourceName === 'Dailymotion') {
              const id = url.pathname.match(/\/(?:embed\/video|video)\/([a-z0-9]+)/i)?.[1]
                || url.searchParams.get('video') || '';
              if (id) return `https://www.dailymotion.com/embed/video/${id}?autoplay=1&mute=0${embedRetry > 0 ? `&ycr=${embedRetry}` : ''}`;
            }
            if (!url.searchParams.has('autoplay')) url.searchParams.set('autoplay', '1');
            if (embedRetry > 0) url.searchParams.set('ycr', String(embedRetry));
            return url.toString();
          } catch { return officialEmbedCandidate; }
        })()
      : '';
  const youtubeCommand = (func: string, args: unknown[] = []) => {
    try {
      youtubeFrameRef.current?.contentWindow?.postMessage(
        JSON.stringify({ event: 'command', func, args }),
        'https://www.youtube-nocookie.com',
      );
    } catch { /* player oficial decide */ }
  };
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
    }).catch(() => { if (!cancelled) scheduleRecovery(true); });
    return () => {
      cancelled = true;
      try { hls?.destroy(); } catch { /* ignore */ }
      if (hlsRef.current === hls) hlsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSrc, needsHlsJs]);


  // Fila recebida deduplica pelo youtubeVideoId mesmo com títulos
  // diferentes, mantendo o vídeo atual no lugar da cópia dele.
  const visibleQueue = dedupeByYouTubeVideoId(
    withoutTooShortVideos(queue.flatMap((v) => (v.episodes?.length ? v.episodes : [v]))),
    video.videoKey
  );
  // Próximo/auto-next é só o próximo episódio real da mesma série:
  // filme que acaba não pula para recomendação da fila, e episódio
  // fora de ordem na fila não vira "próximo" só por estar depois.
  const nextEpisode = video.seriesKey && video.episodeNumber
    ? visibleQueue
      .filter((candidate) => candidate.seriesKey === video.seriesKey
        && candidate.videoKey !== video.videoKey
        && Boolean(candidate.episodeNumber)
        && ((candidate.seasonNumber || 1) > (video.seasonNumber || 1)
          || ((candidate.seasonNumber || 1) === (video.seasonNumber || 1)
            && (candidate.episodeNumber || 0) > (video.episodeNumber || 0))))
      .sort((a, b) => (a.seasonNumber || 1) - (b.seasonNumber || 1)
        || (a.episodeNumber || 0) - (b.episodeNumber || 0))[0]
    : undefined;
  const alternatives = video.alternatives || [];
  const ownYoutubeId = youtubeVideoIdOf({ ...video, alternatives: undefined, linkedSource: undefined });
  const otherSources = dedupeByYouTubeVideoId(
    alternatives.filter((alt) => alt.videoKey !== video.videoKey
      && !(ownYoutubeId && youtubeVideoIdOf(alt) === ownYoutubeId))
  );
  const inAnyList = lists.some((l) => l.items.some((it) => it.videoKey === video.videoKey));

  useEffect(() => {
    appliedStartRef.current = false;
    setYoutubeError(false);
    setPlaying(false);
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
    if (!recoverySwitchRef.current) {
      triedAlternativeKeysRef.current = new Set([video.videoKey]);
      recoveryRoundRef.current = 0;
    }
    recoverySwitchRef.current = false;
    const initialStartsTranscode = resolvedSrc.includes('/transcode') || sourceNeedsTranscode;
    setTranscodeFallback(false);
    setForceDirect(false);
    setMutedAutoplay(false);
    userPausedRef.current = false;
    youtubeReadyRef.current = false;
    playPendingRef.current = false;
    formatErrorRef.current = false;
    autoplayRefusedRef.current = 0;
    hasPlayedRef.current = false;
    setFirstFrameReady(false);
    setEmbedRetry(0);
    embedRetryStartRef.current = 0;
    embedSinceRef.current = Date.now();
    embedFrameLoadedAtRef.current = 0;
    embedStuckSinceRef.current = 0;
    embedConfirmedRef.current = false;
    embedPlayRetryAtRef.current = 0;
    stallRef.current = { at: Date.now(), pos: startAt || 0 };
    setTranscodeOffsetSec(initialStartsTranscode && startAt > 2 ? Math.floor(startAt) : 0);
    setCurrentTime(startAt || 0);
    setDuration(video.duration || 0);
  }, [video.videoKey, resolvedSrc, startAt, video.duration]);

  // Fonte/qualidade/rodada nova: capa atrás do loading de novo até
  // o primeiro frame dessa fonte aparecer.
  useEffect(() => { setFirstFrameReady(false); }, [activeSrc]);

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
      .then(() => { autoplayRefusedRef.current = 0; })
      .catch(() => {
        // Gesto perdido na busca/token: toca mudo na hora, nunca
        // fica só no timestamp; toque no play/volume devolve o som.
        if (videoRef.current !== el || userPausedRef.current) return undefined;
        el.muted = true;
        setMutedAutoplay(true);
        return el.play()
          .then(() => { autoplayRefusedRef.current = 0; })
          .catch(() => {
            // Som e mudo recusados: não é pausa da pessoa. Marca
            // para o watchdog recuperar (outra rota/fonte) em vez
            // de deixar pausado travado com readyState alto.
            if (videoRef.current === el && !userPausedRef.current && el.paused) {
              autoplayRefusedRef.current = Date.now();
            }
          });
      })
      .finally(() => { playPendingRef.current = false; });
  };

  // Recuperacao automatica: redeploy do servidor, token vencido/invalido ou
  // falha passageira nao podem cair direto na tela de erro. Renova o token,
  // espera o servidor voltar, tenta transcode e so depois fonte alternativa.
  const scheduleRecovery = (immediate = false, embedReason: 'watchdog' | 'error' = 'watchdog') => {
    if (isOfficialEmbed) {
      // Embed oficial travado/sem resposta nunca fica em loading
      // infinito: watchdog recarrega o embed uma vez da posição,
      // erro do player troca para fonte alternativa, e só depois
      // das rodadas mostra a saída para o site oficial.
      const nextAlternative = otherSources.find((alt) => !triedAlternativeKeysRef.current.has(alt.videoKey));
      const reloadEmbed = () => {
        embedRetryStartRef.current = playbackPosition();
        embedSinceRef.current = Date.now();
        embedFrameLoadedAtRef.current = 0;
        embedStuckSinceRef.current = 0;
        embedConfirmedRef.current = false;
        embedPlayRetryAtRef.current = 0;
        youtubeReadyRef.current = false;
        hasPlayedRef.current = false;
        setYoutubeError(false);
        setLoadingMedia(true);
        setControlsVisible(true);
        setEmbedRetry((value) => value + 1);
      };
      if (embedReason === 'watchdog' && embedRetry < 1) {
        reloadEmbed();
      } else if (nextAlternative) {
        triedAlternativeKeysRef.current.add(nextAlternative.videoKey);
        recoverySwitchRef.current = true;
        onSwitchSource(nextAlternative, playbackPosition());
      } else if (embedRetry < 2) {
        reloadEmbed();
      } else {
        setLoadingMedia(false);
        setYoutubeError(true);
      }
      return;
    }
    autoplayRefusedRef.current = 0;
    if (recoveryInFlightRef.current || recoveryTimerRef.current) return;
    const attempt = recoveryAttemptsRef.current;
    const pos = playbackPosition();
    recoveryPositionRef.current = pos;
    stableSinceRef.current = 0;
    setLoadingMedia(true);

    // Recuperação invisível: mesmo modo com token novo, outro modo,
    // fonte alternativa e, se tudo falhar agora, nova rodada sozinho
    // com espera crescente. Nunca tela de erro nem pedir para tentar
    // de novo; só o carregando aparece até reproduzir.
    const baseForMode = selectedQualityUrl || resolvedSrc;
    const canTranscode = /\/api\/(?:telegram|drive|google-drive|web-source)\/(?:stream|transcode)\b/.test(baseForMode);
    const maxAttempts = canTranscode ? 2 : 1;
    if (attempt >= maxAttempts) {
      const nextAlternative = otherSources.find((alt) => !triedAlternativeKeysRef.current.has(alt.videoKey));
      if (nextAlternative) {
        triedAlternativeKeysRef.current.add(nextAlternative.videoKey);
        recoverySwitchRef.current = true;
        recoveryAttemptsRef.current = 0;
        onSwitchSource(nextAlternative, pos);
        return;
      }
      const round = recoveryRoundRef.current;
      recoveryRoundRef.current = round + 1;
      const waitMs = Math.min(20000, 1000 * 2 ** Math.min(round, 4));
      setLoadingMedia(true);
      recoveryTimerRef.current = window.setTimeout(() => {
        recoveryTimerRef.current = null;
        recoveryAttemptsRef.current = 0;
        triedAlternativeKeysRef.current = new Set([video.videoKey]);
        formatErrorRef.current = false;
        scheduleRecovery(true);
      }, waitMs);
      return;
    }

    recoveryAttemptsRef.current = attempt + 1;
    const delays = [0, 600];
    recoveryTimerRef.current = window.setTimeout(() => {
      recoveryTimerRef.current = null;
      recoveryInFlightRef.current = true;
      void (async () => {
        try {
          const base = selectedQualityUrl || resolvedSrc;
          const needsToken = base.startsWith('/api/telegram/') || base.startsWith('/api/drive/') || base.startsWith('/api/google-drive/') || base.startsWith('/api/web-source/');
          const freshToken = needsToken ? await refreshMediaToken(true, true) : null;
          const tokenized = freshToken ? withFreshMediaToken(base, freshToken) : base;
          const sep = tokenized.includes('?') ? '&' : '?';
          const retryUrl = `${tokenized}${sep}retry=${Date.now()}`;
          pendingSeekRef.current = pos;
          appliedStartRef.current = false;

          const switchMode = canTranscode && (attempt === 1 || formatErrorRef.current);
          if (switchMode && !useTranscodeMode) {
            setForceDirect(false);
            setTranscodeOffsetSec(Math.floor(pos));
            setTranscodeFallback(true);
          } else if (switchMode && useTranscodeMode) {
            setTranscodeFallback(false);
            setForceDirect(true);
            setTranscodeOffsetSec(0);
            pendingSeekRef.current = pos;
          } else if (useTranscodeMode) {
            setTranscodeOffsetSec(Math.floor(pos));
          }
          formatErrorRef.current = false;
          setSrcOverride(retryUrl);
          setLoadingMedia(true);
        } finally {
          recoveryInFlightRef.current = false;
        }
      })();
    }, immediate ? 0 : delays[attempt] || 600);
  };

  // Watchdog: nao comecou ou travou no mesmo segundo = recuperacao
  // automatica (token novo -> transcode -> direto), sem esperar e sem
  // mostrar erro de primeira. Pausa do usuario nao entra.
  useEffect(() => {
    if (!activeSrc || isOfficialEmbed) return;
    stallRef.current = { at: Date.now(), pos: currentTime };
    watchdogTickRef.current = Date.now();
    const timer = window.setInterval(() => {
      const el = videoRef.current;
      const now = Date.now();
      // Aba/app em segundo plano congela timers e o vídeo: o tempo
      // escondido não conta como travamento ao voltar.
      const tickGap = now - watchdogTickRef.current;
      watchdogTickRef.current = now;
      if (document.visibilityState === 'hidden') {
        stallRef.current = { at: stallRef.current.at + 1000, pos: stallRef.current.pos };
        return;
      }
      if (tickGap > 2500) stallRef.current.at += tickGap - 1000;
      if (!el || userPausedRef.current || el.ended) return;
      const pos = useTranscodeMode ? transcodeOffsetSec + (el.currentTime || 0) : el.currentTime || 0;
      if (pos > stallRef.current.pos + 0.25) {
        stallRef.current = { at: now, pos };
        return;
      }
      const stuckMs = now - stallRef.current.at;
      const notStarted = pos < 0.25 && el.readyState < 3;
      // Buraco antigo: pausado travado com readyState>=3 (inclusive
      // posição>=0,25) ou autoplay som+mudo recusados não entrava em
      // nenhuma condição e ficava no timestamp. Pausa intencional é
      // userPausedRef e já saiu acima; aqui é pausa sem escolha.
      const pausedReadyStuck = el.paused && el.readyState >= 3 && stuckMs > 5000;
      const autoplayRefusedStuck = el.paused && autoplayRefusedRef.current > 0
        && now - autoplayRefusedRef.current > 2000;
      // Início pelo Telegram leva segundos até o primeiro trecho:
      // interromper em 3,5s e trocar a fonte reiniciava o download
      // em ciclo e nada reproduzia. Graça de 15s no início, 10s
      // travado no meio; erro de verdade entra pelo onError.
      if ((notStarted && stuckMs > 15000) || (!el.paused && pos >= 0.25 && stuckMs > 8000)
        || pausedReadyStuck || autoplayRefusedStuck) {
        stallRef.current = { at: now, pos };
        if (el.paused && !autoplayRefusedRef.current && el.readyState >= 2) attemptPlay(el);
        else scheduleRecovery(true);
      }
    }, 1000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSrc, useTranscodeMode, transcodeOffsetSec]);

  // Watchdog do embed oficial (YouTube/Dailymotion/PeerTube):
  // bufferizando ou sem resposta por tempo demais dispara a mesma
  // recuperação (recarregar da posição -> alternativa -> saída),
  // nunca loading infinito. YouTube responde pela API oficial;
  // Dailymotion/PeerTube são cross-origin sem estado legível aqui,
  // então onLoad sozinho não marca carregado: só depois de uma
  // graça com o player oficial apresentado o loading sai, e iframe
  // que nem carrega cai na recuperação.
  useEffect(() => {
    if (!isOfficialEmbed) return;
    if (!embedSinceRef.current) embedSinceRef.current = Date.now();
    watchdogTickRef.current = Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now();
      const tickGap = now - watchdogTickRef.current;
      watchdogTickRef.current = now;
      if (document.visibilityState === 'hidden') {
        embedSinceRef.current += 1000;
        if (embedStuckSinceRef.current) embedStuckSinceRef.current += 1000;
        if (embedFrameLoadedAtRef.current) embedFrameLoadedAtRef.current += 1000;
        return;
      }
      if (tickGap > 2500) {
        const shift = tickGap - 1000;
        embedSinceRef.current += shift;
        if (embedStuckSinceRef.current) embedStuckSinceRef.current += shift;
        if (embedFrameLoadedAtRef.current) embedFrameLoadedAtRef.current += shift;
      }
      if (youtubeError || userPausedRef.current) return;
      if (isYouTube) {
        const stuckMs = embedStuckSinceRef.current ? now - embedStuckSinceRef.current : 0;
        // Pausado sem ser escolha (autoplay recusado/cued): tenta
        // play pela API uma vez antes de trocar de rota.
        if (stuckMs > 4000 && !hasPlayedRef.current && !embedPlayRetryAtRef.current) {
          embedPlayRetryAtRef.current = now;
          youtubeCommand('playVideo');
          return;
        }
        if (stuckMs > 12000) {
          embedStuckSinceRef.current = now;
          scheduleRecovery(true, 'watchdog');
          return;
        }
        if (!youtubeReadyRef.current && now - embedSinceRef.current > 15000) {
          embedSinceRef.current = now;
          scheduleRecovery(true, 'watchdog');
        }
        return;
      }
      if (!embedFrameLoadedAtRef.current) {
        if (now - embedSinceRef.current > 15000) {
          embedSinceRef.current = now;
          scheduleRecovery(true, 'watchdog');
        }
        return;
      }
      if (!embedConfirmedRef.current && now - embedFrameLoadedAtRef.current > 4000) {
        embedConfirmedRef.current = true;
        setFirstFrameReady(true);
        setLoadingMedia(false);
        showControls();
      }
    }, 1000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOfficialEmbed, isYouTube, officialEmbedSrc, youtubeError]);

  useEffect(() => {
    const onFs = () => {
      const native = Boolean(document.fullscreenElement);
      setNativeFullscreen(native);
      // Pseudo-fullscreen (iPhone/PWA) continua valendo mesmo se o
      // nativo entrar/sair por cima dele.
      setIsFullscreen(native || pseudoFullscreenRef.current);
    };
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Minimizar/fechar/trocar de vídeo sai da tela cheia sem remontar o
  // iframe: só a caixa muda de tamanho, a reprodução continua.
  useEffect(() => {
    if (!isExpanded && pseudoFullscreenRef.current) {
      pseudoFullscreenRef.current = false;
      setIsFullscreen(Boolean(document.fullscreenElement));
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    }
  }, [isExpanded]);
  useEffect(() => () => {
    pseudoFullscreenRef.current = false;
    document.body.style.overflow = '';
  }, []);
  useEffect(() => { onFullscreenChange?.(isFullscreen && isExpanded); }, [isFullscreen, isExpanded, onFullscreenChange]);
  useEffect(() => {
    const exit = () => handleFullscreenRef.current();
    window.addEventListener('yucine-exit-fullscreen', exit);
    return () => window.removeEventListener('yucine-exit-fullscreen', exit);
  }, []);
  // Voltar do aparelho/navegador sai primeiro da tela cheia.
  useEffect(() => {
    if (!isFullscreen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') handleFullscreenRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFullscreen]);

  // Ao abrir/trocar de video os controles aparecem sempre; nada de
  // tela preta sem interface.
  useEffect(() => { if (isExpanded) showControls(); }, [isExpanded, video.videoKey]);

  // Garante o play ao montar/trocar a fonte (autoplay sozinho falha
  // no iPhone quando o gesto se perde na busca do token).
  useEffect(() => {
    if (!activeSrc || needsHlsJs || isOfficialEmbed) return;
    cancelPrefetchVideoStart(activeSrc);
    const t = window.setTimeout(() => attemptPlay(), 60);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSrc]);

  // Apply playback speed
  useEffect(() => {
    if (isYouTube) youtubeCommand('setPlaybackRate', [speed]);
    else if (videoRef.current) videoRef.current.playbackRate = speed;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [speed, activeSrc, isYouTube]);

  // Controles somem em 2,5s reproduzindo. Sem currentTime nas
  // dependências: ele muda o tempo todo tocando e resetava o timer
  // para sempre. Pausado/carregando/erro/modal aberto não some.
  useEffect(() => {
    // Embed clicável não expõe playing: depois de confirmado e sem
    // loading/erro, os controles dele somem igual aos demais.
    if ((!playing && !isClickableOfficialEmbed) || loadingMedia || youtubeError || !controlsVisible || showOptions || showListsModal || showRatingModal || showChannelModal) return;
    const t = setTimeout(() => setControlsVisible(false), 2500);
    return () => clearTimeout(t);
  }, [playing, isClickableOfficialEmbed, loadingMedia, youtubeError, controlsVisible, controlsActivity, showOptions, showListsModal, showRatingModal, showChannelModal]);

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
      navigator.mediaSession.setActionHandler('play', () => {
        userPausedRef.current = false;
        if (isYouTube) youtubeCommand('playVideo'); else void videoRef.current?.play();
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        userPausedRef.current = true;
        if (isYouTube) youtubeCommand('pauseVideo'); else videoRef.current?.pause();
      });
      navigator.mediaSession.setActionHandler('seekbackward', () => seekBy(-10));
      navigator.mediaSession.setActionHandler('seekforward', () => seekBy(10));
    } catch {
      // ignore unsupported MediaSession handlers
    }
  }, [displayTitle, video.channelName, video.posterUrl, isYouTube]);

  useEffect(() => {
    if (!isYouTube) return;
    const onMessage = (event: MessageEvent) => {
      if (!/^https:\/\/www\.youtube-nocookie\.com$/.test(event.origin)) return;
      let data: Record<string, unknown> = {};
      try { data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data; } catch { return; }
      if (!data || typeof data !== 'object') return;
      // Mensagem de outro embed/vídeo antigo não manda neste player.
      if (data.id && data.id !== youtubeVideoId) return;
      if (data.event === 'onReady') {
        // Pronto ainda não é tocando: quem diz o estado real é o
        // onStateChange/infoDelivery da API oficial.
        youtubeReadyRef.current = true;
        youtubeCommand('setPlaybackRate', [speed]);
        if (!userPausedRef.current) youtubeCommand('playVideo');
        return;
      }
      if (data.event === 'onError') {
        setPlaying(false);
        setControlsVisible(true);
        scheduleRecovery(true, 'error');
        return;
      }
      const info = (data.info && typeof data.info === 'object')
        ? data.info as Record<string, unknown>
        : {};
      const state = Number(info.playerState ?? data.info);
      const ct = Number(info.currentTime || 0);
      const dur = Number(info.duration || 0) || duration || video.duration || 0;
      if (ct > 0) {
        setCurrentTime(ct);
        recoveryPositionRef.current = ct;
        const now = Date.now();
        if (now - lastReportRef.current > 4000 && dur > 0) {
          lastReportRef.current = now;
          onProgress(ct, dur);
        }
      }
      if (dur > 0) setDuration(dur);
      // Estado real da API oficial do YouTube, sem chute otimista:
      // 1 tocando, 2 pausado, 3 carregando, 0 acabou, 5 na fila,
      // -1 ainda não começou.
      if (state === 1) {
        userPausedRef.current = false;
        hasPlayedRef.current = true;
        embedConfirmedRef.current = true;
        embedStuckSinceRef.current = 0;
        setFirstFrameReady(true);
        setPlaying(true);
        setLoadingMedia(false);
        onPlayStateChange(true, dur > 0 ? (ct / dur) * 100 : 0);
      } else if (state === 2 || state === 5) {
        // Pausa antes de tocar (autoplay recusado/cued) não é
        // escolha da pessoa: só vira pausa intencional depois de
        // já ter tocado ou avançado; antes disso o watchdog tenta
        // play de novo e depois recupera, sem loading infinito.
        const intentionalPause = userPausedRef.current || hasPlayedRef.current || ct > 0.25;
        if (state === 2 && youtubeReadyRef.current && intentionalPause) userPausedRef.current = true;
        if (!intentionalPause && !embedStuckSinceRef.current) embedStuckSinceRef.current = Date.now();
        if (intentionalPause) embedStuckSinceRef.current = 0;
        setPlaying(false);
        setControlsVisible(true);
        setLoadingMedia(false);
        onPlayStateChange(false, dur > 0 ? (ct / dur) * 100 : 0);
        if (ct > 2 && dur > 0) onProgress(ct, dur);
      } else if (state === 3 || state === -1) {
        // Bufferizando/não começou: marca o início para o watchdog
        // recuperar se passar do prazo, em vez de spinner eterno.
        if (!userPausedRef.current && !embedStuckSinceRef.current) embedStuckSinceRef.current = Date.now();
        setLoadingMedia(true);
        setControlsVisible(true);
      } else if (state === 0) {
        embedStuckSinceRef.current = 0;
        setPlaying(false);
        setLoadingMedia(false);
        handleEnded();
      }
    };
    window.addEventListener('message', onMessage);
    const listen = window.setInterval(() => {
      try {
        youtubeFrameRef.current?.contentWindow?.postMessage(
          JSON.stringify({ event: 'listening', id: youtubeVideoId, channel: 'widget' }),
          'https://www.youtube-nocookie.com',
        );
      } catch { /* ignore */ }
    }, 1000);
    return () => {
      window.removeEventListener('message', onMessage);
      window.clearInterval(listen);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isYouTube, youtubeVideoId]);

  const togglePlay = () => {
    if (isYouTube) {
      // Comando pela API oficial; o ícone só muda quando o estado
      // real voltar pelo onStateChange/infoDelivery.
      if (playing) {
        userPausedRef.current = true;
        youtubeCommand('pauseVideo');
      } else {
        userPausedRef.current = false;
        youtubeCommand('playVideo');
      }
      showControls();
      return;
    }
    const el = videoRef.current;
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
    showControls();
  };

  const seekBy = (delta: number) => {
    if (isYouTube) {
      const totalDur = duration || video.duration || 0;
      const next = Math.max(0, totalDur > 0 ? Math.min(totalDur, currentTime + delta) : currentTime + delta);
      youtubeCommand('seekTo', [next, true]);
      setCurrentTime(next);
      showControls();
      return;
    }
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
    showControls();
  };

  const handleScrub = (val: number) => {
    showControls();
    if (isYouTube) {
      setCurrentTime(val);
      youtubeCommand('seekTo', [val, true]);
      return;
    }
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
    // Minimizar preserva o estado real: pausado continua pausado,
    // tocando continua tocando no mini player, sem remontar.
    exitPseudoFullscreen();
    onMinimize();
  };

  const handleCast = () => {
    if (isOfficialEmbed) {
      // Embed oficial já está tocando dentro do YuCine; sem abrir fora.
      showControls();
      return;
    }
    const el = videoRef.current as (HTMLVideoElement & {
      webkitShowPlaybackTargetPicker?: () => void;
      remote?: { prompt?: () => Promise<void> };
    }) | null;
    try {
      if (el?.webkitShowPlaybackTargetPicker) el.webkitShowPlaybackTargetPicker();
      else void el?.remote?.prompt?.().catch(() => undefined);
    } catch { /* sistema decide */ }
  };

  // Tela cheia que funciona no iPhone/PWA: requestFullscreen numa div
  // não existe no iOS, então a caixa vira pseudo-fullscreen CSS
  // (fixed inset-0, 100dvh, z alto) com controles e logo YuCine, sem
  // cadeado. Onde o nativo existe, tenta por cima sem quebrar: se
  // recusar, o pseudo continua. Sair é pelo mesmo botão, pelo
  // minimizar ou pelo voltar. O iframe/<video> nunca remonta: só a
  // caixa muda de tamanho, com a mesma chave estável.
  const exitPseudoFullscreen = () => {
    pseudoFullscreenRef.current = false;
    setIsFullscreen(Boolean(document.fullscreenElement));
    document.body.style.overflow = '';
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  };
  const handleFullscreen = () => {
    try {
      // Entrar/sair da tela cheia preserva a reprodução do YouTube
      // (e de qualquer fonte): mesmo iframe, mesma posição, mesmo
      // estado real — pausado não volta a tocar sozinho.
      if (pseudoFullscreenRef.current || document.fullscreenElement) {
        exitPseudoFullscreen();
        showControls();
        return;
      }
      pseudoFullscreenRef.current = true;
      setIsFullscreen(true);
      showControls();
      document.body.style.overflow = 'hidden';
      const box = playerBoxRef.current as (HTMLDivElement & {
        webkitRequestFullscreen?: () => Promise<void> | void;
      }) | null;
      const request = box?.requestFullscreen || box?.webkitRequestFullscreen;
      if (box && request && document.fullscreenEnabled !== false) {
        // Nativo é bônus (Android/desktop): nunca substitui o pseudo
        // nem quebra se o aparelho recusar.
        void Promise.resolve(request.call(box)).catch(() => undefined);
      }
    } catch {
      // Pseudo-fullscreen já aplicado acima continua valendo.
    }
  };
  const handleFullscreenRef = useRef(handleFullscreen);
  handleFullscreenRef.current = handleFullscreen;

  const handleEnded = () => {
    setPlaying(false);
    onProgress(duration || video.duration, duration || video.duration);
    // Auto-next só para o próximo episódio real da série; filme
    // terminado fica parado, nunca pula para recomendação.
    if (autoNext && nextEpisode) {
      onSelectVideo(nextEpisode);
    }
  };


  // Trocar qualidade preserva a posição e mostra loading (com capa
  // atrás) até o primeiro frame da nova qualidade: sem isso o
  // <video> remontava do zero e parecia que o filme reiniciou.
  const handleSelectQuality = (url: string) => {
    setShowOptions(false);
    if (!url || url === selectedQualityUrl || url === activeSrc) return;
    const pos = playbackPosition();
    recoveryPositionRef.current = pos;
    pendingSeekRef.current = pos;
    appliedStartRef.current = false;
    recoveryAttemptsRef.current = 0;
    autoplayRefusedRef.current = 0;
    setSrcOverride('');
    if (useTranscodeMode) setTranscodeOffsetSec(Math.floor(pos));
    setLoadingMedia(true);
    setFirstFrameReady(false);
    showControls();
    setSelectedQualityUrl(url);
  };

  const handleSelectChannelOption = (option: VideoSourceOption) => {
    const pos = useTranscodeMode
      ? transcodeOffsetSec + (videoRef.current?.currentTime || 0)
      : videoRef.current?.currentTime || currentTime || 0;
    setShowChannelModal(false);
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

  // Adianta o começo só do próximo episódio real, não de recomendação
  useEffect(() => {
    if (nextEpisode && nextEpisode.source !== 'youtube') {
      const timer = window.setTimeout(() => prefetchVideoStart(nextEpisode.streamUrl), 4000);
      return () => window.clearTimeout(timer);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video.videoKey]);

  return (
    <div
      data-yucine-player={isFullscreen && isExpanded ? (nativeFullscreen ? 'fullscreen-native' : 'fullscreen') : isExpanded ? 'inline' : 'mini'}
      className={
        isExpanded && isFullscreen
          ? 'fixed inset-0 z-[120] h-[100dvh] w-full overflow-hidden bg-black'
          : isExpanded
            ? 'fixed inset-x-0 yc-player-top z-[90] aspect-[16/10] max-h-[460px] w-full overflow-hidden bg-black shadow-2xl shadow-black/60 sm:aspect-[21/9]'
            : 'fixed inset-0 z-[100] pointer-events-none'
      }
      style={isExpanded && isFullscreen ? { height: '100dvh' } : undefined}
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
                left: currentMiniPos.x,
                top: currentMiniPos.y,
                width: MINI_W,
                height: MINI_H,
                touchAction: 'none',
                transition: miniDragging ? 'none' : 'left 220ms ease, top 220ms ease',
              }
        }
        onClick={() => { if (isExpanded && !isClickableOfficialEmbed) toggleControls(); }}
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
          {((loadingMedia && video.posterUrl) || (loadingMedia && video.backdropUrl)
            || (!firstFrameReady && (video.backdropUrl || video.posterUrl))) && (
            <img src={video.backdropUrl || video.posterUrl} alt="" referrerPolicy="no-referrer" className="absolute inset-0 h-full w-full object-cover" />
          )}
          {isOfficialEmbed ? (
            <iframe
              key={`official-embed-${video.videoKey}`}
              ref={youtubeFrameRef}
              src={officialEmbedSrc}
              title={`Reprodução pelo ${officialSourceName}`}
              loading="eager"
              className={`${isClickableOfficialEmbed ? 'pointer-events-auto' : 'pointer-events-none'} relative h-full w-full bg-black`}
              allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; fullscreen"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
              onLoad={() => {
                // onLoad de iframe não marca carregado sozinho:
                // YouTube confirma pelo estado real da API;
                // Dailymotion/PeerTube confirmam depois da graça do
                // watchdog com o player oficial apresentado. Aqui só
                // registra quando o iframe respondeu.
                embedFrameLoadedAtRef.current = Date.now();
                if (isYouTube) {
                  try {
                    youtubeFrameRef.current?.contentWindow?.postMessage(
                      JSON.stringify({ event: 'listening', id: youtubeVideoId, channel: 'widget' }),
                      'https://www.youtube-nocookie.com',
                    );
                  } catch { /* ignore */ }
                }
              }}
            />
          ) : activeSrc && (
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
                // loadedmetadata não é primeiro frame: capa e
                // loading continuam até canplay/playing.
                const seekTarget = pendingSeekRef.current ?? (!appliedStartRef.current ? startAt : 0);
                if (!useTranscodeMode && seekTarget > 2
                  && (effectiveDur <= 0 || effectiveDur > seekTarget + 2)) {
                  el.currentTime = seekTarget;
                }
                if (seekTarget > 0) appliedStartRef.current = true;
                pendingSeekRef.current = null;
                el.playbackRate = speed;
                attemptPlay(el);
              }}
              onLoadedData={(e) => {
                const el = e.currentTarget as HTMLVideoElement & {
                  requestVideoFrameCallback?: (cb: () => void) => number;
                };
                setLoadingMedia(false);
                // Frame apresentado de verdade tira a capa; sem
                // rVFC, quem tira é o onPlaying/onSeeked.
                try { el.requestVideoFrameCallback?.(() => setFirstFrameReady(true)); } catch { /* onPlaying cobre */ }
                attemptPlay(el);
              }}
              onCanPlay={(e) => { setLoadingMedia(false); attemptPlay(e.currentTarget); }}
              onCanPlayThrough={() => setLoadingMedia(false)}
              onSeeked={(e) => { if (e.currentTarget.readyState >= 2) setFirstFrameReady(true); }}
              onWaiting={() => { setLoadingMedia(true); setControlsVisible(true); }}
              onPlaying={() => {
                setLoadingMedia(false);
                setFirstFrameReady(true);
                hasPlayedRef.current = true;
                autoplayRefusedRef.current = 0;
                if (!stableSinceRef.current) stableSinceRef.current = Date.now();
              }}
              onPlay={() => {
                setLoadingMedia(false);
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
                setControlsVisible(true);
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
                  recoveryRoundRef.current = 0;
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

          {/* Subtle buffering spinner when active playback stalls */}
          {loadingMedia && (
            <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-black/35">
              <span className="h-10 w-10 animate-spin rounded-full border-[3px] border-white/25 border-t-white" />
              <span className="text-[13px] font-semibold text-white">Carregando…</span>
            </div>
          )}

          {isOfficialEmbed && youtubeError && (
            <div className="pointer-events-none absolute inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-black/60 px-6 text-center">
              <p className="text-[14px] font-semibold text-white">Este vídeo não permite reprodução fora do {officialSourceName}</p>
              <a
                href={video.youtubeUrl || (isYouTube ? `https://www.youtube.com/watch?v=${youtubeVideoId}` : officialEmbedSrc)}
                target="_blank"
                rel="noreferrer"
                className="pointer-events-auto rounded-full bg-white px-4 py-2 text-[13px] font-semibold text-black"
              >
                Abrir no {officialSourceName}
              </a>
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
                  aria-label={isClickableOfficialEmbed ? 'Abrir player' : playing ? 'Pausar' : 'Reproduzir'}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => { e.stopPropagation(); if (isClickableOfficialEmbed) onExpand(); else togglePlay(); }}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-black shadow active:scale-90 transition"
                >
                  {isClickableOfficialEmbed ? <Maximize className="h-4 w-4" /> : playing ? <Pause className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 fill-current ml-0.5" />}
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

          {/* Embed clicável com controles escondidos: faixa fina no
              topo traz logo/minimizar/tela cheia de volta, já que o
              toque dentro do iframe oficial não chega aqui. */}
          {isExpanded && isClickableOfficialEmbed && !controlsVisible && !loadingMedia && !youtubeError && (
            <button
              type="button"
              aria-label="Mostrar controles"
              onClick={(e) => { e.stopPropagation(); showControls(); }}
              className="absolute inset-x-0 top-0 z-40 h-12 w-full cursor-pointer bg-transparent"
            />
          )}

          {isExpanded && (
            <PlayerControls
              playing={playing}
              currentTime={currentTime}
              duration={duration}
              visible={controlsVisible}
              hasNext={Boolean(nextEpisode)}
              onTogglePlay={togglePlay}
              onSeekBy={seekBy}
              onScrub={handleScrub}
              onNext={() => nextEpisode && onSelectVideo(nextEpisode)}
              onMinimize={onMinimize}
              onCast={handleCast}
              onFullscreen={handleFullscreen}
              isFullscreen={isFullscreen}
              loading={loadingMedia}
              hasError={youtubeError}
              officialEmbed={isClickableOfficialEmbed}
              onToggleControls={toggleControls}
              extraRight={isClickableOfficialEmbed ? undefined : (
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
                      onClick={() => handleSelectQuality(q.url)}
                      className={`h-9 rounded-xl px-3 text-[13px] font-medium ${
                        activeSrc === q.url || selectedQualityUrl === q.url ? 'bg-violet-600 text-white' : 'yc-surface text-[var(--yc-text)]'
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
