import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronUp, ExternalLink, Loader2, Play, RotateCw, Search, X } from 'lucide-react';
import type { SeriesOverride, VideoItem } from '../../shared/types';
import { workDisplayTitle } from '../../shared/displayTitle';
import { isRealSourceWork } from '../../shared/workFilter';
import { groupDuplicateVideos, withoutTooShortVideos } from '../lib/dedupe';
import { linkSourceItems } from '../lib/catalogLink';
import { formatDuration } from '../lib/format';
import { fetchBrowserProxyUrl, fetchOfficialSourceBrowse, fetchSiteFrameProbe } from '../lib/api';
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

  // Falha de leitura não vira mensagem: estado discreto e nova
  // tentativa sozinha, espaçando até 30s.
  const retryAttemptRef = useRef(0);
  useEffect(() => {
    if (!failed) {
      retryAttemptRef.current = 0;
      return;
    }
    if (loading) return;
    const delay = Math.min(30000, 4000 * (retryAttemptRef.current + 1));
    const timer = window.setTimeout(() => {
      retryAttemptRef.current += 1;
      stateRef.current.done = false;
      stateRef.current.cursor = null;
      void loadPage(true, debouncedQuery, stateRef.current.seq);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [debouncedQuery, failed, loadPage, loading]);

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
                  {debouncedQuery && !failed
                    ? `Nada com esse nome no ${sourceName}`
                    : 'Procurando vídeos'}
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
// fora. Literalmente qualquer site público abre aqui dentro:
// - site que aceita iframe abre direto (sessão/cache do navegador),
//   em sandbox sem navegação da janela de cima (frame-busting não
//   joga a pessoa para fora) e sem popup escapando do sandbox;
// - site que bloqueia iframe, host de login que bloqueia frame ou
//   página direta em branco/sem carregar cai sozinho para o proxy do
//   servidor, em iframe sandbox de origem opaca, com cookies/storage
//   guardados no servidor por usuário. Sem tela nem mensagem disso.
// - vídeo do YouTube abre pelo embed oficial dentro da tela.
// "Abrir site" é só um botãozinho no cabeçalho, último recurso.
//
// Voltar usa o histórico real do site (página cheia e SPA avisadas
// pelo shim); sair só sem histórico. Recarregar recarrega a página
// atual do site, nunca a inicial. Nova aba/popup do site proxied
// navega na mesma tela (shim); direto, popup fica no sandbox.
//
// Cabeçalho: botãozinho lateral sempre visível oculta/mostra, deslizar
// a mão para cima esconde e para baixo traz de volta, play esconde
// sozinho. Safe-area exata: sem faixa preta extra com o cabeçalho
// oculto e insets laterais/inferior respeitados.
export type OfficialSiteMode = 'iframe' | 'external';

export interface OfficialSiteScreenProps {
  title: string;
  url: string;
  subtitle?: string;
  mode?: OfficialSiteMode;
  onBack: () => void;
}

function youtubeEmbedUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
    let videoId = '';
    if (host === 'youtu.be') videoId = parsed.pathname.split('/').filter(Boolean)[0] || '';
    else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      if (parsed.pathname === '/watch') videoId = parsed.searchParams.get('v') || '';
      else {
        const match = /^\/(?:shorts|live|embed|v)\/([A-Za-z0-9_-]{6,})/.exec(parsed.pathname);
        videoId = match?.[1] || '';
      }
    }
    if (!/^[A-Za-z0-9_-]{6,}$/.test(videoId)) return null;
    return `https://www.youtube-nocookie.com/embed/${videoId}?rel=0&playsinline=1`;
  } catch {
    return null;
  }
}

type BrowserEngine = 'direct' | 'proxy' | 'embed';

// Hosts conhecidos que aceitam iframe direto (sessão do navegador).
const KNOWN_IFRAME_HOSTS = [
  'pluto.tv', 'viki.com', 'iq.com', 'kocowa.com', 'libreflix.org',
  'bandplay.com.br', 'sesc.digital', 'culturaplay.com.br',
];

// Hosts conhecidos cujo login/frame bloqueia abrir direto: vão para o
// proxy sozinhos, sem esperar tela branca nem mostrar aviso.
const KNOWN_PROXY_HOSTS = [
  'accounts.google.com', 'youtube.com', 'netflix.com', 'primevideo.com',
  'disneyplus.com', 'max.com', 'hbomax.com', 'globoplay.globo.com',
  'open.spotify.com', 'facebook.com', 'instagram.com', 'x.com',
  'twitter.com', 'tv.apple.com', 'paramountplus.com', 'crunchyroll.com',
  'twitch.tv', 'mercadolivre.com.br', 'mercadolibre.com.br', 'wetv.vip',
  'tubitv.com', 'plex.tv', 'rakuten.tv',
];

function hostMatches(host: string, list: string[]): boolean {
  return list.some((known) => host === known || host.endsWith(`.${known}`));
}

function initialEngine(url: string, mode: OfficialSiteMode, embedUrl: string | null): BrowserEngine {
  if (embedUrl) return 'embed';
  if (mode === 'external') return 'proxy';
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    if (hostMatches(host, KNOWN_PROXY_HOSTS)) return 'proxy';
  } catch { /* direto tenta e cai para o proxy sozinho */ }
  return 'direct';
}

export const OfficialSiteScreen: React.FC<OfficialSiteScreenProps> = ({ title, url, mode = 'iframe', onBack }) => {
  const embedUrl = useMemo(() => youtubeEmbedUrl(url), [url]);
  const [engine, setEngine] = useState<BrowserEngine>(() => initialEngine(url, mode, embedUrl));
  const [proxyUrl, setProxyUrl] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [headerVisible, setHeaderVisible] = useState(true);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const hideTimerRef = useRef(0);
  const ignoreNextLoadRef = useRef(false);
  const touchYRef = useRef<number | null>(null);
  const lastScrollYRef = useRef(0);
  const currentSrcRef = useRef('');
  const currentUrlRef = useRef(url);
  const navStackRef = useRef<string[]>([]);
  const navIndexRef = useRef(0);
  const pendingBackRef = useRef(false);
  const backsRef = useRef(0);
  const initialHistoryLengthRef = useRef(0);
  const proxyAttemptsRef = useRef(0);
  const loadedRef = useRef(false);
  loadedRef.current = loaded;
  // Sessão de navegação desta abertura: o sessionStorage do site
  // persiste entre as páginas dela e nasce de novo na próxima abertura.
  const sessionId = useMemo(
    () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [url],
  );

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

  const toggleHeader = useCallback(() => {
    if (headerVisible) hideHeader();
    else showHeader();
  }, [headerVisible, hideHeader, showHeader]);

  const switchToProxy = useCallback(() => {
    initialHistoryLengthRef.current = 0;
    setLoaded(false);
    setEngine((current) => (current === 'embed' ? current : 'proxy'));
  }, []);

  // Sem a barra de navegação do app enquanto o navegador está aberto.
  useEffect(() => {
    document.body.classList.add('yc-internal-browser-open');
    return () => document.body.classList.remove('yc-internal-browser-open');
  }, []);

  useEffect(() => {
    setLoaded(false);
    setEngine(initialEngine(url, mode, embedUrl));
    setProxyUrl('');
    backsRef.current = 0;
    pendingBackRef.current = false;
    initialHistoryLengthRef.current = 0;
    proxyAttemptsRef.current = 0;
    navStackRef.current = [];
    navIndexRef.current = 0;
    currentUrlRef.current = url;
    lastScrollYRef.current = 0;
    showHeader();
    return () => window.clearTimeout(hideTimerRef.current);
  }, [embedUrl, mode, showHeader, url]);

  // Motor proxy: monta a URL do servidor com media token + sessão de
  // navegação. Token falhando tenta de novo sozinho antes de desistir
  // para o direto.
  useEffect(() => {
    if (engine !== 'proxy' || proxyUrl) return;
    let cancelled = false;
    let timer = 0;
    const attempt = () => {
      void fetchBrowserProxyUrl(url).then((built) => {
        if (cancelled) return;
        if (built) {
          const hashAt = built.indexOf('#');
          const withSession = hashAt >= 0
            ? `${built.slice(0, hashAt)}${built.slice(0, hashAt).includes('?') ? '&' : '?'}__ycbs=${encodeURIComponent(sessionId)}${built.slice(hashAt)}`
            : `${built}${built.includes('?') ? '&' : '?'}__ycbs=${encodeURIComponent(sessionId)}`;
          currentSrcRef.current = withSession;
          setProxyUrl(withSession);
          return;
        }
        proxyAttemptsRef.current += 1;
        if (proxyAttemptsRef.current < 5) {
          timer = window.setTimeout(attempt, 3000);
        } else {
          setEngine('direct');
        }
      });
    };
    attempt();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [engine, proxyUrl, sessionId, url]);

  // Site desconhecido abrindo direto: probe confirmando bloqueio de
  // frame troca para o proxy na hora, sem mensagem nenhuma.
  useEffect(() => {
    if (engine !== 'direct' || mode === 'external') return;
    if (hostMatches(host, KNOWN_IFRAME_HOSTS)) return;
    const controller = new AbortController();
    void fetchSiteFrameProbe(url, controller.signal).then((probe) => {
      if (probe?.frameBlocked) switchToProxy();
    });
    return () => controller.abort();
  }, [engine, host, mode, switchToProxy, url]);

  // Direto em branco/sem load útil cai para o proxy sozinho.
  useEffect(() => {
    if (engine !== 'direct' || loaded) return;
    const timer = window.setTimeout(() => {
      if (!loadedRef.current) switchToProxy();
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [engine, loaded, switchToProxy, url]);

  // Proxy/embed sem carregar tenta de novo sozinho, espaçado, sem
  // botão nem texto de erro.
  useEffect(() => {
    if (engine === 'direct' || loaded) return;
    const timer = window.setTimeout(() => {
      if (loadedRef.current) return;
      try {
        iframeRef.current?.contentWindow?.history.go(0);
      } catch { /* próxima tentativa espaçada */ }
    }, 12000);
    return () => window.clearTimeout(timer);
  }, [engine, loaded, proxyUrl, url]);

  // Tocar no site (inclusive no play) tira o foco para o iframe: o
  // cabeçalho some sozinho e a tela fica limpa para assistir.
  useEffect(() => {
    const onWindowBlur = () => {
      if (document.activeElement === iframeRef.current) scheduleHide(700);
    };
    window.addEventListener('blur', onWindowBlur);
    return () => window.removeEventListener('blur', onWindowBlur);
  }, [scheduleHide]);

  // Página proxied avisa play, rolagem e navegação real pelo shim.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as {
        type?: unknown; action?: unknown; url?: unknown; navType?: unknown;
      } | null;
      const type = data?.type;
      if (type === 'yucine-browser-play' || type === 'yucine-browser-scroll-down') hideHeader();
      else if (type === 'yucine-browser-scroll-up') showHeader();
      else if (type === 'yucine-browser-nav' && typeof data?.url === 'string') {
        const navUrl = data.url;
        const action = String(data.action || 'load');
        const stack = navStackRef.current;
        const index = navIndexRef.current;
        currentUrlRef.current = navUrl;
        if (action === 'push') {
          navStackRef.current = [...stack.slice(0, index + 1), navUrl];
          navIndexRef.current = index + 1;
        } else if (action === 'replace') {
          navStackRef.current = stack.length ? stack.map((entry, i) => (i === index ? navUrl : entry)) : [navUrl];
        } else if (action === 'pop') {
          if (pendingBackRef.current) {
            pendingBackRef.current = false;
            navIndexRef.current = Math.max(0, index - 1);
          } else if (navUrl === stack[index - 1]) {
            navIndexRef.current = index - 1;
          } else if (navUrl === stack[index + 1]) {
            navIndexRef.current = index + 1;
          } else if (stack.length) {
            navStackRef.current = stack.map((entry, i) => (i === index ? navUrl : entry));
          }
        } else {
          // load de página cheia (o shim avisa no DOMContentLoaded e
          // de novo no load: a segunda vez é a mesma página).
          if (pendingBackRef.current) {
            pendingBackRef.current = false;
            navIndexRef.current = Math.max(0, index - 1);
          } else if (!stack.length) {
            navStackRef.current = [navUrl];
            navIndexRef.current = 0;
          } else if (navUrl === stack[index]) {
            // mesma página (aviso duplicado ou recarregar)
          } else if (data.navType === 'reload') {
            navStackRef.current = stack.map((entry, i) => (i === index ? navUrl : entry));
          } else if (navUrl === stack[index - 1]) {
            navIndexRef.current = index - 1;
          } else {
            navStackRef.current = [...stack.slice(0, index + 1), navUrl];
            navIndexRef.current = index + 1;
          }
        }
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [hideHeader, showHeader]);

  const openOutside = () => {
    window.open(currentUrlRef.current || url, '_blank', 'noopener,noreferrer');
  };

  const frameSrc = engine === 'embed' ? (embedUrl || url) : engine === 'proxy' ? proxyUrl : url;

  // Recarrega a página atual do site, nunca a inicial: history.go(0)
  // do iframe recarrega a entrada atual do histórico dele (proxy,
  // direto e embed), sem remontar nem voltar para a URL de abertura.
  const reloadSite = () => {
    setLoaded(false);
    try {
      iframeRef.current?.contentWindow?.history.go(0);
    } catch {
      try {
        if (iframeRef.current && currentSrcRef.current) {
          iframeRef.current.src = currentSrcRef.current;
        }
      } catch { /* tenta de novo sozinho */ }
    }
    showHeader();
  };

  const handleBack = () => {
    // Volta uma página do site quando houver histórico real dele
    // (pilha avisada pelo shim, cargas cheias ou crescimento do
    // history do iframe); sair só sem histórico.
    let historyDelta = 0;
    try {
      const length = iframeRef.current?.contentWindow?.history.length || 0;
      if (initialHistoryLengthRef.current && length) {
        historyDelta = length - initialHistoryLengthRef.current;
      }
    } catch { /* vale a pilha do shim */ }
    const depth = Math.max(
      navIndexRef.current,
      historyDelta - backsRef.current,
    );
    if (depth > 0) {
      try {
        pendingBackRef.current = true;
        ignoreNextLoadRef.current = true;
        backsRef.current += 1;
        iframeRef.current?.contentWindow?.history.back();
        showHeader();
        // Se o site não sair do lugar, o próximo voltar não fica preso.
        window.setTimeout(() => {
          pendingBackRef.current = false;
          ignoreNextLoadRef.current = false;
        }, 2500);
        return;
      } catch { /* sai da tela abaixo */ }
    }
    onBack();
  };

  const handleLoad = () => {
    ignoreNextLoadRef.current = false;
    try {
      const length = iframeRef.current?.contentWindow?.history.length || 0;
      if (length && !initialHistoryLengthRef.current) {
        initialHistoryLengthRef.current = length;
      }
    } catch { /* outra origem sem leitura */ }
    setLoaded(true);
    // Direto que carregou em branco (documento acessível vazio ou
    // about:blank no lugar do site) cai para o proxy sozinho.
    if (engine === 'direct') {
      window.setTimeout(() => {
        if (loadedRef.current === false) return;
        try {
          const frameDocument = iframeRef.current?.contentDocument;
          if (!frameDocument) return;
          const blank = frameDocument.URL === 'about:blank'
            || (!frameDocument.title && (frameDocument.body?.childElementCount || 0) === 0);
          if (blank) switchToProxy();
        } catch { /* outra origem de verdade: página carregou */ }
      }, 900);
    }
    // Site da mesma origem: rolagem e play escondem/trazem o cabeçalho.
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
    } catch { /* outra origem: valem gestos, botão lateral e shim */ }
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

  // Safe-area exata do navegador: topo sem os +18px das outras telas
  // (sem faixa preta extra com cabeçalho oculto), laterais e inferior
  // respeitados no conteúdo, no cabeçalho e no botão lateral.
  const frameStyle: React.CSSProperties = {
    top: headerVisible
      ? 'calc(var(--yc-safe-top) + 65px)'
      : 'var(--yc-safe-top)',
    left: 'var(--yc-safe-left)',
    right: 'var(--yc-safe-right)',
    bottom: 'var(--yc-safe-bottom)',
    width: 'calc(100% - var(--yc-safe-left) - var(--yc-safe-right))',
    height: headerVisible
      ? 'calc(100dvh - var(--yc-safe-top) - 65px - var(--yc-safe-bottom))'
      : 'calc(100dvh - var(--yc-safe-top) - var(--yc-safe-bottom))',
  };

  return (
    <div
      className="yc-internal-browser fixed inset-0 z-50 bg-black yc-slide-in"
      onWheel={(event) => {
        if (event.deltaY > 8) hideHeader();
        else if (event.deltaY < -8) showHeader();
      }}
      onMouseMove={(event) => {
        if (event.clientY <= 18) showHeader();
      }}
    >
      {origin && engine === 'direct' && (
        <>
          <link rel="preconnect" href={origin} crossOrigin="anonymous" />
          <link rel="dns-prefetch" href={origin} />
        </>
      )}

      {frameSrc ? (
        <iframe
          key={`${engine}:${url}`}
          ref={iframeRef}
          src={frameSrc}
          title={title}
          name="yucine-internal-browser"
          loading="eager"
          data-yc-browser-frame="1"
          className="absolute border-0 bg-black transition-[top,height] duration-300"
          style={frameStyle}
          // Vídeo de verdade dentro do site: autoplay, tela cheia,
          // DRM (encrypted-media), PiP e sensores liberados. Sandbox
          // sem allow-top-navigation: frame-busting não navega a
          // janela de cima. No proxy, sem allow-same-origin (origem
          // opaca, cookies/storage no servidor) e sem allow-popups:
          // popup/nova aba navega na mesma tela pelo shim. Direto,
          // allow-same-origin + allow-popups (sem escapar do sandbox)
          // preservam sessão e login em popup quando o site aceita.
          sandbox={engine === 'proxy'
            ? 'allow-scripts allow-forms allow-modals allow-downloads allow-presentation'
            : engine === 'embed'
              ? 'allow-scripts allow-same-origin allow-presentation'
              : 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads allow-presentation'}
          allow="autoplay; fullscreen; encrypted-media; picture-in-picture; accelerometer; gyroscope; clipboard-write; web-share; payment; storage-access; identity-credentials-get; publickey-credentials-get; publickey-credentials-create; local-network-access"
          allowFullScreen
          // @ts-expect-error atributos antigos de tela cheia do Safari
          webkitallowfullscreen="true"
          mozallowfullscreen="true"
          referrerPolicy="strict-origin-when-cross-origin"
          onLoad={handleLoad}
          onFocus={() => scheduleHide(700)}
        />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black px-6 text-center">
          <Loader2 className="h-7 w-7 animate-spin text-white/70" />
          <p className="text-[14px] font-semibold text-white" role="status">Procurando vídeos</p>
        </div>
      )}

      {frameSrc && !loaded && (
        <div
          className="pointer-events-none absolute z-10 flex flex-col items-center justify-center gap-3 bg-black/40 px-6 text-center transition-[top,height] duration-300"
          style={frameStyle}
        >
          <Loader2 className="h-7 w-7 animate-spin text-white/70" />
          <p className="text-[14px] font-semibold text-white" role="status">Procurando vídeos</p>
        </div>
      )}

      {/* Laterais de gesto: deslizar a mão para baixo em qualquer
          altura traz o cabeçalho de volta, para cima esconde. */}
      <div
        aria-hidden="true"
        data-yc-browser-gesture="left"
        className="absolute bottom-0 top-0 z-30 w-3.5 touch-none"
        style={{ left: 'var(--yc-safe-left)' }}
        {...gestureHandlers}
      />
      <div
        aria-hidden="true"
        data-yc-browser-gesture="right"
        className="absolute bottom-0 top-0 z-30 w-3.5 touch-none"
        style={{ right: 'var(--yc-safe-right)' }}
        {...gestureHandlers}
      />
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

      {/* Botãozinho lateral sempre visível: oculta/mostra o cabeçalho
          para assistir em tela cheia limpa e voltar quando quiser. */}
      <button
        type="button"
        aria-label={headerVisible ? 'Ocultar cabeçalho' : 'Mostrar cabeçalho'}
        data-yc-browser-header-toggle="1"
        onClick={toggleHeader}
        className="absolute top-1/2 z-40 flex h-14 w-9 -translate-y-1/2 touch-none items-center justify-center rounded-full border border-white/15 bg-black/45 text-white/85 shadow-[0_2px_14px_rgba(0,0,0,0.7)] backdrop-blur-md active:scale-95 transition"
        style={{ right: 'calc(var(--yc-safe-right) + 6px)' }}
        {...gestureHandlers}
      >
        {headerVisible ? <ChevronUp className="h-5 w-5" /> : <ChevronDown className="h-5 w-5" />}
      </button>

      <header
        className={`absolute inset-x-0 top-0 z-40 border-b border-white/10 bg-black/75 pb-2.5 backdrop-blur-xl transition-all duration-300 ${
          headerVisible ? 'translate-y-0 opacity-100' : 'pointer-events-none -translate-y-full opacity-0'
        }`}
        style={{
          paddingTop: 'calc(var(--yc-safe-top) + 10px)',
          paddingLeft: 'calc(var(--yc-safe-left) + 12px)',
          paddingRight: 'calc(var(--yc-safe-right) + 12px)',
        }}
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
          <YuCineLogo size="md" wordmarkTone="light" />
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-display text-[15px] font-semibold leading-tight text-white">{title}</h1>
            <p className="truncate text-[11.5px] leading-tight text-white/55">{host}</p>
          </div>
          <button
            type="button"
            aria-label="Recarregar"
            onClick={reloadSite}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-white active:scale-95 transition"
          >
            <RotateCw className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="Abrir site"
            onClick={openOutside}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-white active:scale-95 transition"
          >
            <ExternalLink className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="Ocultar cabeçalho"
            onClick={hideHeader}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-white active:scale-95 transition"
          >
            <ChevronUp className="h-5 w-5" />
          </button>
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
