import React, { useMemo, useState } from 'react';
import { workDisplayTitle } from '../../shared/displayTitle';
import { isRealSourceWork } from '../../shared/workFilter';
import { ChevronLeft, ExternalLink, FileText, Globe, Loader2, Play, Search } from 'lucide-react';
import type { SeriesOverride, VideoItem, WebSource } from '../../shared/types';
import { groupDuplicateVideos, withoutTooShortVideos } from '../lib/dedupe';
import { linkSourceItems } from '../lib/catalogLink';
import { formatDuration } from '../lib/format';
import { VideoPoster } from './VideoPoster';
import { useIncremental } from '../lib/useIncremental';

interface WebSourceScreenProps {
  source: WebSource;
  indexing?: boolean;
  catalogItems?: VideoItem[];
  seriesOverrides?: SeriesOverride[];
  onBack: () => void;
  onPlay: (video: VideoItem, queue?: VideoItem[]) => void;
  // Assistir no site: tela interna com o site/player oficial da fonte.
  onOpenSite?: (target: { title: string; url: string; subtitle: string }) => void;
}

function normalized(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

// Abrir a fonte mostra as mídias dela dentro do YuCine: tocar numa
// obra abre o mesmo detalhe atual, com a fonte dentro. O catálogo só empresta nome
// brasileiro/capa quando casa; sem catálogo, a mídia da fonte aparece
// e toca do mesmo jeito. Sem lapisinho aqui: edição é só do Telegram.
export const WebSourceScreen: React.FC<WebSourceScreenProps> = ({
  source,
  indexing = false,
  catalogItems = [],
  seriesOverrides,
  onBack,
  onPlay,
  onOpenSite,
}) => {
  const [query, setQuery] = useState('');
  const displayItems = useMemo(() => {
    const grouped = groupDuplicateVideos((source.items || []).filter(isRealSourceWork), true);
    const linked = linkSourceItems(grouped, catalogItems, seriesOverrides);
    return withoutTooShortVideos(linked, {
      requireVisibleSource: true,
      hideShortCatalog: true,
    });
  }, [source.items, catalogItems, seriesOverrides]);

  const visibleItems = useMemo(() => {
    const clean = normalized(query.trim());
    if (!clean) return displayItems;
    const words = clean.split(/\s+/).filter(Boolean);
    return displayItems.filter((item) => {
      const hay = normalized([
        item.title,
        item.rawTitle,
        item.seriesTitle,
        item.posterSearchTitle,
        item.linkedSource?.title,
        item.linkedSource?.rawTitle,
        item.year,
      ].filter(Boolean).join(' '));
      return words.every((word) => hay.includes(word));
    });
  }, [displayItems, query]);

  // "N links" é só Drive; vídeo de servidor externo não entra na conta.
  const incremental = useIncremental(visibleItems, `${source.id}:${query}`, 60);
  const linkCount = Math.max(source.driveIndex?.length || 0, source.driveLinkCount || 0);
  const hasVideos = displayItems.length > 0;

  const openItem = (item: VideoItem) => {
    if (item.episodes?.length) {
      onPlay(item, displayItems);
      return;
    }
    // Mesmo layout atual do detalhe para qualquer fonte; o play do
    // meio lá dentro toca a fonte/primeiro episódio.
    onPlay(item, displayItems);
  };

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
            {source.sourceKind?.startsWith('pdf') ? <FileText className="h-5 w-5" /> : <Globe className="h-5 w-5" />}
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-display text-[19px] font-semibold text-[var(--yc-text)]">
              {source.title}
            </h1>
            <p className="truncate text-[12.5px] yc-muted" role="status">
              {hasVideos ? (
                <span className="font-semibold text-emerald-400">Tem vídeos</span>
              ) : (
                <span className="font-semibold text-emerald-400">Procurando vídeos</span>
              )}
              {' · '}
              {`${linkCount} ${linkCount === 1 ? 'link' : 'links'}`}
              {indexing && hasVideos ? ' · procurando mais…' : ''}
            </p>
          </div>
          {indexing && <Loader2 className="h-5 w-5 shrink-0 animate-spin yc-muted" />}
          {onOpenSite && source.url && (
            <button
              type="button"
              onClick={() => onOpenSite({
                title: source.title,
                url: source.url,
                subtitle: 'Site oficial da fonte · login só na página dele',
              })}
              className="flex h-10 shrink-0 items-center gap-1.5 rounded-full yc-surface px-3.5 text-[13px] font-semibold text-[var(--yc-text)] active:scale-95 transition"
            >
              <ExternalLink className="h-4 w-4" />
              Assistir no site
            </button>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-5 pt-5 sm:px-7">
        <label className="relative block">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-4.5 w-4.5 -translate-y-1/2 yc-muted" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Buscar nesta fonte"
            className="h-12 w-full rounded-full yc-surface pl-11 pr-4 text-[15px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:border-violet-500 focus:outline-none"
          />
        </label>

        {visibleItems.length > 0 ? (
          <>
          <div className="mt-6 grid grid-cols-3 gap-x-3 gap-y-6 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
            {incremental.visible.map((item) => {
              const episodeCount = item.episodes?.length || 0;
              const officialPageUrl = (item as VideoItem & { officialPageUrl?: string }).officialPageUrl
                || (item.linkedSource as (VideoItem & { officialPageUrl?: string }) | undefined)?.officialPageUrl;
              const detail = episodeCount
                ? `${episodeCount} ${episodeCount === 1 ? 'episódio' : 'episódios'}`
                : [item.year, item.duration ? formatDuration(item.duration) : '']
                  .filter(Boolean)
                  .join(' · ');
              return (
                <div key={item.videoKey} className="relative min-w-0 yc-virtual-card">
                <button
                  type="button"
                  onClick={() => openItem(item)}
                  className="group block w-full min-w-0 text-left"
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
                {officialPageUrl && onOpenSite && (
                  <button
                    type="button"
                    aria-label={`Assistir no site oficial: ${workDisplayTitle(item)}`}
                    title="Assistir no site oficial"
                    onClick={() => onOpenSite({
                      title: workDisplayTitle(item),
                      url: officialPageUrl,
                      subtitle: 'Página oficial da obra · login só na página oficial',
                    })}
                    className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full bg-black/65 text-white backdrop-blur-md active:scale-90 transition"
                  >
                    <ExternalLink className="h-4 w-4" />
                  </button>
                )}
                </div>
              );
            })}
          </div>
          {incremental.hasMore && <div ref={incremental.sentinelRef} className="h-10" aria-hidden="true" />}
          </>
        ) : (
          <div className="mt-10 rounded-[26px] yc-glass-panel px-5 py-10 text-center">
            {indexing ? (
              <>
                <Loader2 className="mx-auto h-7 w-7 animate-spin yc-muted" />
                <p className="mt-4 text-[15px] font-semibold text-[var(--yc-text)]">
                  Procurando vídeos nesta fonte
                </p>
                <p className="mt-1 text-[13px] yc-muted">
                  Eles aparecem aqui sozinhos conforme forem achados.
                </p>
              </>
            ) : (
              <>
                <p className="text-[15px] font-semibold text-[var(--yc-text)]">
                  {query.trim() ? 'Nada com esse nome nesta fonte' : 'Procurando vídeos nesta fonte'}
                </p>
                <p className="mt-1 text-[13px] yc-muted">
                  {linkCount > 0
                    ? `${linkCount} ${linkCount === 1 ? 'link achado' : 'links achados'} · eles aparecem aqui sozinhos conforme forem achados.`
                    : 'Eles aparecem aqui sozinhos conforme forem achados.'}
                </p>
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );
};
