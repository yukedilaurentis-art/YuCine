import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ExternalLink, Loader2, Play, Search } from 'lucide-react';
import type { SeriesOverride, VideoItem } from '../../shared/types';
import { workDisplayTitle } from '../../shared/displayTitle';
import { isRealSourceWork } from '../../shared/workFilter';
import { groupDuplicateVideos, withoutTooShortVideos } from '../lib/dedupe';
import { linkSourceItems } from '../lib/catalogLink';
import { formatDuration } from '../lib/format';
import { fetchOfficialSourceBrowse } from '../lib/api';
import { VideoPoster } from './VideoPoster';
import { YuCineLogo } from './YuCineLogo';

export type OfficialSourceId = 'youtube' | 'dailymotion' | 'peertube';

// Só estas três têm embed oficial público de verdade: entram como
// catálogo no YuCine. As demais oficiais grátis são site oficial
// (iframe quando permitido ou fora), sem catálogo interno fingido.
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

// Fonte oficial fixa (YouTube/Dailymotion/PeerTube): sem login, sem
// remover, sem reler. Busca interna com respiro, grade de filmes e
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
    <div className="fixed inset-0 z-40 overflow-y-auto yc-bg-fixed pb-36 yc-slide-in">
      <header className="sticky top-0 z-20 border-b yc-divider bg-[var(--yc-bg)]/90 px-5 pb-3 yc-safe-header backdrop-blur-xl sm:px-7">
        <div className="mx-auto flex max-w-5xl items-center gap-3">
          <button
            type="button"
            aria-label="Voltar"
            onClick={onBack}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl yc-icon-ring text-[var(--yc-text)]">
            <Play className="h-5 w-5 fill-current" />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-display text-[19px] font-semibold text-[var(--yc-text)]">
              {sourceName}
            </h1>
            <p className="truncate text-[12.5px] yc-muted" role="status">
              <span className="font-semibold text-emerald-400">Catálogo no YuCine</span>
              {' · Filmes e séries completos'}
              {loadingMore ? ' · carregando mais…' : ''}
            </p>
          </div>
          {(loading || loadingMore) && <Loader2 className="h-5 w-5 shrink-0 animate-spin yc-muted" />}
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-5 pt-5 sm:px-7">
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

// Site oficial sem embed/API pública de catálogo para fingir fonte
// interna. Modo iframe (só onde a checagem não mostrou bloqueio de
// frame): a tela interna mostra o site oficial num iframe e o
// fallback é Abrir fora, sem contornar X-Frame-Options, CSP, captcha
// ou DRM. Modo external (frame bloqueado): nenhum iframe é tentado;
// o site oficial abre fora e esta tela fica só como retorno honesto
// com voltar e botão para abrir de novo. Qualquer login acontece só
// dentro da página oficial (o YuCine nunca pede, lê ou guarda
// senha/cookie; a sessão é do navegador e a persistência no PWA/iOS
// não é prometida). Nada de extrair catálogo/stream nem busca
// interna fingida.
export type OfficialSiteMode = 'iframe' | 'external';

export interface OfficialSiteScreenProps {
  title: string;
  url: string;
  subtitle?: string;
  mode?: OfficialSiteMode;
  onBack: () => void;
}

export const OfficialSiteScreen: React.FC<OfficialSiteScreenProps> = ({ title, url, subtitle, mode = 'iframe', onBack }) => {
  const [loaded, setLoaded] = useState(false);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 8000);
    return () => window.clearTimeout(timer);
  }, []);

  const openOutside = () => {
    window.open(url, '_blank', 'noopener,noreferrer');
  };
  const mayNeedLogin = /login|assinatura/i.test(subtitle || '');

  if (mode === 'external') {
    return (
      <div className="fixed inset-0 z-40 flex flex-col bg-black yc-slide-in">
        <header className="relative z-20 border-b border-white/10 bg-black/90 px-4 pb-3 yc-safe-header backdrop-blur-xl sm:px-7">
          <div className="mx-auto flex max-w-5xl items-center gap-3">
            <button
              type="button"
              aria-label="Voltar"
              onClick={onBack}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/10 text-white"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <YuCineLogo size="sm" wordmarkTone="light" />
                <h1 className="truncate font-display text-[17px] font-semibold text-white">{title}</h1>
              </div>
              <p className="text-[12px] leading-snug text-white/65">
                {subtitle || 'Abre no site oficial'}
              </p>
            </div>
          </div>
        </header>
        <main
          className="flex min-h-0 flex-1 items-center justify-center px-6"
          style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 24px)' }}
        >
          <div className="w-full max-w-md rounded-[26px] bg-white/[0.06] px-6 py-8 text-center">
            <ExternalLink className="mx-auto h-8 w-8 text-white/80" />
            <p className="mt-4 text-[16px] font-semibold text-white">Abre no site oficial</p>
            <p className="mt-2 text-[13.5px] leading-relaxed text-white/65">
              Esta fonte não abre dentro do YuCine. O catálogo e a reprodução ficam no site
              oficial{mayNeedLogin ? ', e o login é só lá' : ''}. O YuCine não pede nem guarda sua senha.
            </p>
            <button
              type="button"
              onClick={openOutside}
              className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-white px-5 text-[15px] font-bold text-black active:scale-95 transition"
            >
              <ExternalLink className="h-4 w-4" />
              Abrir {title} no site oficial
            </button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-black yc-slide-in">
      <header className="relative z-20 border-b border-white/10 bg-black/90 px-4 pb-3 yc-safe-header backdrop-blur-xl sm:px-7">
        <div className="mx-auto flex max-w-5xl items-center gap-3">
          <button
            type="button"
            aria-label="Voltar"
            onClick={onBack}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/10 text-white"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <YuCineLogo size="sm" wordmarkTone="light" />
              <h1 className="truncate font-display text-[17px] font-semibold text-white">{title}</h1>
            </div>
            <p className="truncate text-[12px] text-white/65">
              {subtitle || 'Site oficial · login só na página oficial'}
            </p>
          </div>
          <button
            type="button"
            onClick={openOutside}
            className="flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-white px-3.5 text-[13px] font-semibold text-black active:scale-95 transition"
          >
            <ExternalLink className="h-4 w-4" />
            Abrir fora
          </button>
        </div>
        <div className="mx-auto mt-2.5 flex max-w-5xl flex-wrap items-center gap-2">
          {mayNeedLogin && (
            <button
              type="button"
              onClick={openOutside}
              className="flex h-9 items-center rounded-full bg-white/10 px-3.5 text-[12.5px] font-semibold text-white active:scale-95 transition"
            >
              Conectar conta
            </button>
          )}
          <p className="min-w-0 flex-1 text-[12px] leading-snug text-white/60">
            Site oficial dentro do YuCine. Se ficar branco ou bloqueado, use Abrir fora.
            {mayNeedLogin ? ' Login só dentro da página oficial; o YuCine não pede nem guarda sua senha, e a sessão pode não ficar salva no aplicativo.' : ''}
          </p>
        </div>
      </header>

      <div className="relative min-h-0 flex-1">
        {!loaded && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-black px-6 text-center">
            <Loader2 className="h-7 w-7 animate-spin text-white/70" />
            <p className="text-[14px] font-semibold text-white">Abrindo o site oficial: {title}</p>
            {slow && (
              <>
                <p className="text-[13px] text-white/65">
                  Se ficar branco ou bloqueado, abra direto no site oficial.
                </p>
                <button
                  type="button"
                  onClick={openOutside}
                  className="flex h-11 items-center gap-2 rounded-full bg-white px-5 text-[14px] font-bold text-black active:scale-95 transition"
                >
                  <ExternalLink className="h-4 w-4" />
                  Abrir {title}
                </button>
              </>
            )}
          </div>
        )}
        <iframe
          key={url}
          src={url}
          title={`${title} — site oficial`}
          loading="eager"
          className="relative h-full w-full bg-black"
          allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          onLoad={() => setLoaded(true)}
        />
        {loaded && (
          <button
            type="button"
            onClick={openOutside}
            className="absolute bottom-4 right-4 z-20 flex h-10 items-center gap-1.5 rounded-full bg-black/70 px-3.5 text-[12.5px] font-semibold text-white backdrop-blur-xl active:scale-95 transition"
            style={{ bottom: 'calc(env(safe-area-inset-bottom, 0px) + 16px)' }}
          >
            <ExternalLink className="h-4 w-4" />
            Ficou branco? Abrir {title}
          </button>
        )}
      </div>
    </div>
  );
};

export const PlutoTVScreen: React.FC<{ onBack: () => void }> = ({ onBack }) => (
  <OfficialSiteScreen
    title="Pluto TV"
    url="https://pluto.tv/br/"
    subtitle="Site oficial dentro do YuCine · sem conta"
    onBack={onBack}
  />
);

export const MercadoPlayScreen: React.FC<{ onBack: () => void }> = ({ onBack }) => (
  <OfficialSiteScreen
    title="Mercado Play"
    url="https://play.mercadolivre.com.br/"
    subtitle="Site oficial dentro do YuCine · Pode exigir login/assinatura · login só na página oficial"
    onBack={onBack}
  />
);
