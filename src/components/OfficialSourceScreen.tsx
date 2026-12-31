import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ExternalLink, Loader2, Play, RotateCw, Search, X } from 'lucide-react';
import type { SeriesOverride, VideoItem } from '../../shared/types';
import { workDisplayTitle } from '../../shared/displayTitle';
import { isRealSourceWork } from '../../shared/workFilter';
import { groupDuplicateVideos, withoutTooShortVideos } from '../lib/dedupe';
import { linkSourceItems } from '../lib/catalogLink';
import { formatDuration } from '../lib/format';
import { fetchOfficialSourceBrowse, fetchSiteFrameProbe } from '../lib/api';
import { VideoPoster } from './VideoPoster';
import { YuCineLogo } from './YuCineLogo';

export type OfficialSourceId = 'youtube' | 'dailymotion' | 'peertube';

// Só estas três entram como catálogo interno no YuCine. As demais
// fontes grátis são fontes de fora e abrem no navegador interno.
export const OFFICIAL_SOURCES: Array<{
  id: OfficialSourceId;
  name: string;
  host: string;
  aliases: string[];
}> = [
  { id: 'youtube', name: 'YouTube', host: 'youtube.com', aliases: ['yt', 'you tube', 'youtube.com'] },
  { id: 'dailymotion', name: 'Dailymotion', host: 'dailymotion.com', aliases: ['daily motion', 'dailymotion.com'] },
  { id: 'peertube', name: 'PeerTube', host: 'peertube', aliases: ['peer tube', 'sepiasearch'] },
];

interface OfficialSourceScreenProps {
  source: OfficialSourceId;
  catalogItems?: VideoItem[];
  seriesOverrides?: SeriesOverride[];
  onBack: () => void;
  onPlay: (video: VideoItem, queue?: VideoItem[]) => void;
}

const PAGE_BATCH = 60;

// Fonte interna fixa (YouTube/Dailymotion/PeerTube): sem remover e
// sem reler. Busca interna com respiro, grade de filmes e
// séries completos e rolagem infinita por cursor. O catálogo só
// empresta nome limpo/capa quando casa; tocar abre o detalhe atual.
export const OfficialSourceScreen: React.FC<OfficialSourceScreenProps> = ({
  source,
  catalogItems = [],
  seriesOverrides,
  onBack,
  onPlay,
}) => {
  const sourceName = OFFICIAL_SOURCES.find((entry) => entry.id === source)?.name || source;
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [rawItems, setRawItems] = useState<VideoItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_BATCH);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef({ cursor: null as string | null, busy: false, done: false, seq: 0 });
  const catalogRef = useRef(catalogItems);
  catalogRef.current = catalogItems;
  const overridesRef = useRef(seriesOverrides);
  overridesRef.current = seriesOverrides;

  // Mesmo respiro da busca geral: digitar não dispara a cada letra.
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 350);
    return () => window.clearTimeout(timer);
  }, [query]);

  const loadPage = useCallback(async (reset: boolean, search: string, seq: number) => {
    const state = stateRef.current;
    if (state.busy || (!reset && state.done)) return;
    state.busy = true;
    if (reset) setLoading(true); else setLoadingMore(true);
    const controller = new AbortController();
    try {
      const page = await fetchOfficialSourceBrowse({
        source,
        query: search || undefined,
        cursor: reset ? undefined : state.cursor || undefined,
        signal: controller.signal,
      });
      if (stateRef.current.seq !== seq) return;
      const fresh = (page.items || []).filter(isRealSourceWork);
      setRawItems((previous) => {
        const base = reset ? [] : previous;
        const seen = new Set(base.map((item) => item.videoKey));
        const merged = [...base];
        for (const item of fresh) {
          if (seen.has(item.videoKey)) continue;
          seen.add(item.videoKey);
          merged.push(item);
        }
        return merged;
      });
      state.cursor = page.nextCursor || null;
      state.done = !page.nextCursor;
      setNextCursor(page.nextCursor || null);
      setFailed(false);
    } catch {
      if (stateRef.current.seq === seq) {
        setFailed(true);
        state.done = true;
        setNextCursor(null);
      }
    } finally {
      state.busy = false;
      if (stateRef.current.seq === seq) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [source]);

  useEffect(() => {
    const seq = stateRef.current.seq + 1;
    stateRef.current = { cursor: null, busy: false, done: false, seq };
    setRawItems([]);
    setNextCursor(null);
    setVisibleCount(PAGE_BATCH);
    setFailed(false);
    void loadPage(true, debouncedQuery, seq);
  }, [debouncedQuery, loadPage]);

  const displayItems = useMemo(() => {
    const grouped = groupDuplicateVideos(rawItems, true);
    const linked = linkSourceItems(grouped, catalogItems, seriesOverrides);
    return withoutTooShortVideos(linked, {
      requireVisibleSource: true,
      hideShortCatalog: true,
    });
  }, [rawItems, catalogItems, seriesOverrides]);

  const visibleItems = displayItems.slice(0, visibleCount);
  const hasMoreLocal = visibleCount < displayItems.length;
  const hasMoreRemote = Boolean(nextCursor);

  // Descer carrega infinitamente: primeiro revela o lote já recebido,
  // depois pede a próxima página pelo cursor, sem duplicar.
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    if (!hasMoreLocal && !hasMoreRemote) return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      if (hasMoreLocal) {
        setVisibleCount((count) => count + PAGE_BATCH);
      } else if (hasMoreRemote && !stateRef.current.busy) {
        setVisibleCount((count) => count + PAGE_BATCH);
        void loadPage(false, debouncedQuery, stateRef.current.seq);
      }
    }, { rootMargin: '900px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [debouncedQuery, displayItems.length, hasMoreLocal, hasMoreRemote, loadPage, visibleCount]);

  return (
    <div className="fixed inset-0 z-40 overflow-y-auto yc-bg-fixed pb-32 yc-slide-in">
      <header className="sticky top-0 z-20 border-b yc-divider bg-[var(--yc-bg)]/90 px-4 pb-2.5 yc-safe-header backdrop-blur-xl sm:px-7">
        <div className="mx-auto flex max-w-5xl items-center gap-2.5">
          <button
            type="button"
            aria-label="Voltar"
            onClick={onBack}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <YuCineLogo size="md" />
          <h1 className="min-w-0 flex-1 truncate font-display text-[16px] font-semibold text-[var(--yc-text)]">
            {sourceName}
          </h1>
          {(loading || loadingMore) && <Loader2 className="h-5 w-5 shrink-0 animate-spin yc-muted" />}
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 pt-4 sm:px-7">
        <label className="relative block">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-4.5 w-4.5 -translate-y-1/2 yc-muted" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={`Buscar no ${sourceName}`}
            className="h-12 w-full rounded-full yc-surface pl-11 pr-4 text-[15px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:border-violet-500 focus:outline-none"
          />
        </label>

        {visibleItems.length > 0 ? (
          <>
            <div className="mt-6 grid grid-cols-3 gap-x-3 gap-y-6 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
              {visibleItems.map((item) => {
                const episodeCount = item.episodes?.length || 0;
                const detail = episodeCount
                  ? `${episodeCount} ${episodeCount === 1 ? 'episódio' : 'episódios'}`
                  : [item.year, item.duration ? formatDuration(item.duration) : '']
                    .filter(Boolean)
                    .join(' · ');
                return (
                  <button
                    key={item.videoKey}
                    type="button"
                    onClick={() => onPlay(item, displayItems)}
                    className="group min-w-0 text-left yc-virtual-card"
                  >
                    <span className="relative block overflow-hidden rounded-[18px] yc-surface">
                      <VideoPoster
                        src={item.posterUrl}
                        title={workDisplayTitle(item)}
                        year={item.year}
                        aspect="poster"
                        preferWebPoster={episodeCount > 0}
                        webPosterTitle={workDisplayTitle(item)}
                        customPoster={item.posterIsCustom}
                        directPosterIsOfficial={item.source === 'catalog' || Boolean(item.linkedSource)}
                      />
                      <span className="absolute inset-0 flex items-center justify-center bg-black/0 opacity-0 transition group-active:bg-black/25 group-active:opacity-100">
                        <Play className="h-9 w-9 fill-white text-white" />
                      </span>
                    </span>
                    <span className="mt-2 block truncate text-[13.5px] font-semibold leading-tight text-[var(--yc-text)]">
                      {workDisplayTitle(item)}
                    </span>
                    {detail && (
                      <span className="mt-0.5 block truncate text-[12px] yc-muted">{detail}</span>
                    )}
                  </button>
                );
              })}
            </div>
            {(hasMoreLocal || hasMoreRemote) && (
              <div ref={sentinelRef} className="flex h-16 items-center justify-center" aria-hidden="true">
                {loadingMore && <Loader2 className="h-6 w-6 animate-spin yc-muted" />}
              </div>
            )}
          </>
        ) : (
          <div className="mt-10 rounded-[26px] yc-glass-panel px-5 py-10 text-center">
            {loading ? (
              <>
                <Loader2 className="mx-auto h-7 w-7 animate-spin yc-muted" />
                <p className="mt-4 text-[15px] font-semibold text-[var(--yc-text)]">
                  Procurando filmes e séries no {sourceName}
                </p>
              </>
            ) : (
              <>
                <p className="text-[15px] font-semibold text-[var(--yc-text)]">
                  {debouncedQuery
                    ? `Nada com esse nome no ${sourceName}`
                    : failed
                      ? `Não consegui carregar o ${sourceName} agora`
                      : `Nenhum filme ou série completo no ${sourceName}`}
                </p>
                <p className="mt-1 text-[13px] yc-muted">
                  Só entram filmes e séries completos, sem vídeo curto.
                </p>
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );
};

// Navegador interno: só entra quando a pessoa escolhe uma fonte de
// fora. O site roda inteiro aqui dentro (vídeo e conta no próprio
// site), sem a navegação do app e sem sandbox, para a sessão e o
// cache ficarem guardados pelo navegador o quanto ele permitir.
//
// Cabeçalho: deslizar a mão para cima esconde, deslizar para baixo
// traz de volta. Site de outra origem não entrega o toque de dentro
// do iframe para o app, então o gesto vale nas laterais da tela, no
// centro do topo (puxar para baixo) e no próprio cabeçalho (empurrar
// para cima), sem precisar tocar no topo para voltar. Tocar no site
// (play do vídeo) também esconde o cabeçalho: tela limpa para
// assistir. Sair é fácil: botão de voltar grande no cabeçalho e
// puxar/deslizar para baixo sempre traz o cabeçalho de volta.
//
// "Abrir site" só aparece com bloqueio real de frame confirmado
// (modo external testado ou probe do servidor com X-Frame-Options/
// CSP restritivo). Site que abre aqui dentro nunca mostra esse botão.
export type OfficialSiteMode = 'iframe' | 'external';

export interface OfficialSiteScreenProps {
  title: string;
  url: string;
  subtitle?: string;
  mode?: OfficialSiteMode;
  onBack: () => void;
}

export const OfficialSiteScreen: React.FC<OfficialSiteScreenProps> = ({ title, url, mode = 'iframe', onBack }) => {
  const [loaded, setLoaded] = useState(false);
  const [slow, setSlow] = useState(false);
  const [headerVisible, setHeaderVisible] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  // Bloqueio real já conhecido (Mercado Play e afins): nem tenta
  // iframe branco. Desconhecido começa tentando dentro e só vira
  // bloqueado se o probe confirmar.
  const [frameBlocked, setFrameBlocked] = useState(mode === 'external');
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const hideTimerRef = useRef(0);
  const loadCountRef = useRef(0);
  const ignoreNextLoadRef = useRef(false);
  const touchYRef = useRef<number | null>(null);
  const lastScrollYRef = useRef(0);

  const host = useMemo(() => {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
  }, [url]);
  const origin = useMemo(() => {
    try { return new URL(url).origin; } catch { return ''; }
  }, [url]);

  const hideHeader = useCallback(() => {
    window.clearTimeout(hideTimerRef.current);
    setHeaderVisible(false);
  }, []);

  const scheduleHide = useCallback((delay = 2800) => {
    window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => setHeaderVisible(false), delay);
  }, []);

  const showHeader = useCallback(() => {
    setHeaderVisible(true);
    scheduleHide();
  }, [scheduleHide]);

  // Sem a barra de navegação do app enquanto o navegador está aberto.
  useEffect(() => {
    document.body.classList.add('yc-internal-browser-open');
    return () => document.body.classList.remove('yc-internal-browser-open');
  }, []);

  useEffect(() => {
    setLoaded(false);
    setSlow(false);
    setFrameBlocked(mode === 'external');
    loadCountRef.current = 0;
    lastScrollYRef.current = 0;
    showHeader();
    const timer = window.setTimeout(() => setSlow(true), 8000);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(hideTimerRef.current);
    };
  }, [mode, reloadKey, showHeader, url]);

  // Probe de bloqueio real para site ainda não testado. Roda em
  // paralelo com o iframe: se confirmar bloqueio, troca a tela
  // branca pelo botão Abrir site; se não confirmar, nada muda.
  useEffect(() => {
    if (mode === 'external') return;
    // Site já testado como iframe (Pluto, iQIYI, Viki...):
    // não sonda de novo. Sondar/remontar no meio do login derruba a
    // sessão que o site acabou de criar dentro do iframe.
    const knownIframeHosts = [
      'pluto.tv', 'viki.com', 'iq.com', 'kocowa.com', 'libreflix.org',
      'bandplay.com.br', 'sesc.digital', 'culturaplay.com.br',
    ];
    if (knownIframeHosts.some((known) => host === known || host.endsWith(`.${known}`))) return;
    const controller = new AbortController();
    void fetchSiteFrameProbe(url, controller.signal).then((probe) => {
      if (probe?.frameBlocked) {
        setFrameBlocked(true);
        setLoaded(false);
        showHeader();
      }
    });
    return () => controller.abort();
  }, [host, mode, showHeader, url]);

  // Tocar no site (inclusive no play do vídeo) tira o foco da janela
  // para o iframe: é o sinal de que a pessoa começou a assistir, e o
  // cabeçalho some sozinho para a tela ficar limpa.
  useEffect(() => {
    if (frameBlocked) return;
    const onWindowBlur = () => {
      if (document.activeElement === iframeRef.current) scheduleHide(700);
    };
    window.addEventListener('blur', onWindowBlur);
    return () => window.removeEventListener('blur', onWindowBlur);
  }, [frameBlocked, scheduleHide]);

  const openOutside = () => {
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  // Recarrega sem remontar o iframe: remontar troca o contexto de
  // armazenamento e pode derrubar login/sessão do site (loop de
  // entrar, cair na home e sair, como no iQIYI).
  const reloadSite = () => {
    setLoaded(false);
    setSlow(false);
    loadCountRef.current = 0;
    try {
      if (iframeRef.current) iframeRef.current.src = url;
      else setReloadKey((key) => key + 1);
    } catch {
      setReloadKey((key) => key + 1);
    }
    showHeader();
  };

  const handleBack = () => {
    // Volta dentro do site quando ele já navegou; senão sai da tela.
    if (!frameBlocked && loadCountRef.current > 1) {
      try {
        ignoreNextLoadRef.current = true;
        iframeRef.current?.contentWindow?.history.back();
        loadCountRef.current -= 1;
        showHeader();
        return;
      } catch { /* sai da tela abaixo */ }
    }
    onBack();
  };

  const handleLoad = () => {
    if (ignoreNextLoadRef.current) {
      ignoreNextLoadRef.current = false;
    } else {
      loadCountRef.current += 1;
    }
    setLoaded(true);
    setSlow(false);
    // Site da mesma origem deixa ouvir rolagem e play: deslizar para
    // cima (rolar para baixo) esconde, deslizar para baixo (rolar
    // para cima) traz de volta, e vídeo tocando esconde na hora.
    try {
      const frameWindow = iframeRef.current?.contentWindow;
      const frameDocument = iframeRef.current?.contentDocument;
      if (!frameWindow || !frameDocument) return;
      lastScrollYRef.current = frameWindow.scrollY;
      frameWindow.addEventListener('scroll', () => {
        const y = frameWindow.scrollY;
        if (y > lastScrollYRef.current + 8 && y > 40) hideHeader();
        else if (y < lastScrollYRef.current - 8 || y <= 40) showHeader();
        lastScrollYRef.current = y;
      }, { passive: true });
      frameDocument.addEventListener('play', hideHeader, true);
    } catch { /* outra origem: valem os gestos das laterais/topo */ }
  };

  // Gesto vertical: mão para cima esconde, mão para baixo volta.
  const gestureHandlers = {
    onTouchStart: (event: React.TouchEvent) => {
      touchYRef.current = event.touches[0]?.clientY ?? null;
    },
    onTouchMove: (event: React.TouchEvent) => {
      const y = event.touches[0]?.clientY;
      if (y === undefined || touchYRef.current === null) return;
      const delta = touchYRef.current - y;
      if (delta > 24) {
        hideHeader();
        touchYRef.current = y;
      } else if (delta < -24) {
        showHeader();
        touchYRef.current = y;
      }
    },
    onTouchEnd: () => { touchYRef.current = null; },
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black yc-slide-in"
      onWheel={(event) => {
        if (event.deltaY > 8) hideHeader();
        else if (event.deltaY < -8) showHeader();
      }}
      onMouseMove={(event) => {
        if (event.clientY <= 18) showHeader();
      }}
    >
      {origin && (
        <>
          <link rel="preconnect" href={origin} crossOrigin="anonymous" />
          <link rel="dns-prefetch" href={origin} />
        </>
      )}

      {!frameBlocked && (
        <iframe
          key={url}
          ref={iframeRef}
          src={url}
          title={title}
          name="yucine-internal-browser"
          loading="eager"
          className="absolute inset-0 h-full w-full border-0 bg-black"
          // Vídeo de verdade dentro do site: autoplay, tela cheia,
          // DRM (encrypted-media), PiP, sensores de orientação,
          // área de transferência e compartilhamento liberados, sem
          // sandbox segurando script, cookie ou sessão do site.
          allow="autoplay; fullscreen; encrypted-media; picture-in-picture; accelerometer; gyroscope; clipboard-write; web-share; payment; storage-access; identity-credentials-get; publickey-credentials-get; publickey-credentials-create; local-network-access"
          allowFullScreen
          // @ts-expect-error atributos antigos de tela cheia do Safari
          webkitallowfullscreen="true"
          mozallowfullscreen="true"
          referrerPolicy="strict-origin-when-cross-origin"
          onLoad={handleLoad}
          onFocus={() => scheduleHide(700)}
        />
      )}

      {frameBlocked ? (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-black px-6 text-center">
          <p className="font-display text-[22px] font-bold text-white">{title}</p>
          <p className="max-w-[320px] text-[14px] leading-relaxed text-white/65">
            Este site não deixa abrir dentro do YuCine.
          </p>
          <button
            type="button"
            onClick={openOutside}
            className="flex h-12 items-center gap-2 rounded-full bg-white px-6 text-[15px] font-bold text-black active:scale-95 transition"
          >
            <ExternalLink className="h-4 w-4" />
            Abrir site
          </button>
          <button
            type="button"
            onClick={onBack}
            className="flex h-11 items-center gap-2 rounded-full bg-white/10 px-5 text-[14px] font-semibold text-white active:scale-95 transition"
          >
            <X className="h-4 w-4" />
            Sair
          </button>
        </div>
      ) : !loaded && (
        <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-black/40 px-6 text-center">
          <Loader2 className="h-7 w-7 animate-spin text-white/70" />
          <p className="text-[14px] font-semibold text-white">{title}</p>
          {slow && (
            <div className="pointer-events-auto flex items-center gap-2">
              <button
                type="button"
                onClick={reloadSite}
                className="flex h-11 items-center gap-2 rounded-full bg-white px-5 text-[14px] font-bold text-black active:scale-95 transition"
              >
                <RotateCw className="h-4 w-4" />
                Recarregar
              </button>
              <button
                type="button"
                onClick={onBack}
                className="flex h-11 items-center gap-2 rounded-full bg-white/10 px-5 text-[14px] font-semibold text-white active:scale-95 transition"
              >
                <X className="h-4 w-4" />
                Sair
              </button>
            </div>
          )}
        </div>
      )}

      {!frameBlocked && (
        <>
          {/* Laterais de gesto: deslizar a mão para baixo em qualquer
              altura traz o cabeçalho de volta, para cima esconde, sem
              precisar tocar no topo. Ficam fora do centro do vídeo. */}
          <div
            aria-hidden="true"
            data-yc-browser-gesture="left"
            className="absolute bottom-0 left-0 top-0 z-30 w-3.5 touch-none"
            {...gestureHandlers}
          />
          <div
            aria-hidden="true"
            data-yc-browser-gesture="right"
            className="absolute bottom-0 right-0 top-0 z-30 w-3.5 touch-none"
            {...gestureHandlers}
          />
          {/* Centro do topo: puxar para baixo volta o cabeçalho. */}
          {!headerVisible && (
            <div
              aria-hidden="true"
              data-yc-browser-gesture="top"
              className="absolute left-1/2 top-0 z-30 w-44 -translate-x-1/2 touch-none"
              style={{ height: 'calc(var(--yc-safe-top) + 36px)' }}
              onClick={showHeader}
              {...gestureHandlers}
            />
          )}
          {/* Alcinha discreta na lateral: toque ou deslize para baixo
              e o cabeçalho volta, para sair fácil a qualquer hora. */}
          {!headerVisible && (
            <button
              type="button"
              aria-label="Mostrar cabeçalho"
              onClick={showHeader}
              className="absolute right-1 top-1/2 z-30 flex h-16 w-6 -translate-y-1/2 touch-none items-center justify-center"
              {...gestureHandlers}
            >
              <span className="block h-12 w-1.5 rounded-full bg-white/35 shadow-[0_2px_10px_rgba(0,0,0,0.8)]" />
            </button>
          )}
        </>
      )}

      <header
        className={`absolute inset-x-0 top-0 z-40 border-b border-white/10 bg-black/75 px-3 pb-2.5 backdrop-blur-xl transition-all duration-300 sm:px-5 ${
          headerVisible ? 'translate-y-0 opacity-100' : 'pointer-events-none -translate-y-full opacity-0'
        }`}
        style={{ paddingTop: 'calc(var(--yc-safe-top) + 10px)' }}
        onMouseEnter={showHeader}
        {...gestureHandlers}
      >
        <div className="mx-auto flex max-w-5xl items-center gap-2">
          <button
            type="button"
            aria-label="Voltar"
            onClick={handleBack}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-white active:scale-95 transition"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-display text-[15px] font-semibold leading-tight text-white">{title}</h1>
            <p className="truncate text-[11.5px] leading-tight text-white/55">{host}</p>
          </div>
          {!frameBlocked && (
            <button
              type="button"
              aria-label="Recarregar"
              onClick={reloadSite}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-white active:scale-95 transition"
            >
              <RotateCw className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            aria-label="Sair"
            onClick={onBack}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-white active:scale-95 transition"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </header>
    </div>
  );
};

export const PlutoTVScreen: React.FC<{ onBack: () => void }> = ({ onBack }) => (
  <OfficialSiteScreen title="Pluto TV" url="https://pluto.tv/br/" mode="iframe" onBack={onBack} />
);

export const MercadoPlayScreen: React.FC<{ onBack: () => void }> = ({ onBack }) => (
  <OfficialSiteScreen title="Mercado Play" url="https://play.mercadolivre.com.br/" mode="external" onBack={onBack} />
);
