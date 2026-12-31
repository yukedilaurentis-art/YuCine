import React, { useEffect, useMemo, useRef, useState } from 'react';
import { workDisplayTitle } from '../../shared/displayTitle';
import { ChevronLeft, EyeOff, Loader2, Tv } from 'lucide-react';
import type { ChannelItem, SeriesOverride, VideoItem } from '../../shared/types';
import { fetchPublicCatalog, fetchTelegramChannelVideos } from '../lib/api';
import { groupDuplicateVideos, withoutTooShortVideos } from '../lib/dedupe';
import { linkSourceItems } from '../lib/catalogLink';
import { channelDisplayVideos } from '../lib/channelDisplay';
import { formatDuration } from '../lib/format';
import { VideoPoster } from './VideoPoster';
import { EpisodeEditButton } from './EpisodeEdit';
import { YuCineLogo } from './YuCineLogo';
import { useIncremental } from '../lib/useIncremental';

interface ChannelsScreenProps {
  channels: ChannelItem[];
  publicSources: ChannelItem[];
  telegramConnected: boolean;
  sourcesRefreshing?: boolean;
  sourcesUpdatedAt?: number;
  seedVideos?: VideoItem[];
  onRefreshSources?: () => void;
  isGuest: boolean;
  selectedChannel: ChannelItem | null;
  onSelectChannel: (channel: ChannelItem | null) => void;
  onPlay: (video: VideoItem, queue?: VideoItem[]) => void;
  onOpenTelegramSettings: () => void;
  onHideChannel?: (channel: ChannelItem) => void;
  seriesOverrides?: SeriesOverride[];
  catalogItems?: VideoItem[];
  onEditEpisode?: (item: VideoItem) => void;
}


export const ChannelsScreen: React.FC<ChannelsScreenProps> = ({
  channels,
  publicSources,
  telegramConnected,
  sourcesRefreshing = false,
  sourcesUpdatedAt = 0,
  seedVideos = [],
  onRefreshSources,
  isGuest,
  selectedChannel,
  onSelectChannel,
  onPlay,
  onOpenTelegramSettings,
  onHideChannel,
  seriesOverrides,
  catalogItems,
  onEditEpisode,
}) => {
  // Vídeos guardados com o canal dono: ao trocar de canal, o conteúdo
  // do canal anterior nunca aparece em cima enquanto o novo carrega.
  const [channelVideos, setChannelVideos] = useState<{ channelId: string; items: VideoItem[] }>({
    channelId: '',
    items: [],
  });
  const videos = selectedChannel && channelVideos.channelId === selectedChannel.id
    ? channelVideos.items
    : [];
  const setVideos = (items: VideoItem[] | ((prev: VideoItem[]) => VideoItem[])) => {
    if (!selectedChannel) return;
    setChannelVideos((prev) => ({
      channelId: selectedChannel.id,
      items: typeof items === 'function'
        ? (items as (prev: VideoItem[]) => VideoItem[])(
            prev.channelId === selectedChannel.id ? prev.items : [])
        : items,
    }));
  };
  const [nextOffsetId, setNextOffsetId] = useState(0);
  const [channelError, setChannelError] = useState(false);
  const [loadingChannelId, setLoadingChannelId] = useState('');
  const loading = Boolean(selectedChannel && loadingChannelId === selectedChannel.id);
  const [loadingMore, setLoadingMore] = useState(false);
  const autoPagesRef = useRef(0);
  const lastChannelIdRef = useRef('');

  useEffect(() => {
    if (!selectedChannel) return;
    let active = true;
    const channelChanged = lastChannelIdRef.current !== selectedChannel.id;
    lastChannelIdRef.current = selectedChannel.id;
    if (channelChanged) autoPagesRef.current = 0;
    setLoadingChannelId(selectedChannel.id);
    setChannelError(false);
    // Midia ja carregada na Home aparece na hora, sem esperar a rede.
    setChannelVideos({ channelId: selectedChannel.id, items: seedVideos.filter((v) => v.channelId === selectedChannel.id) });
    setNextOffsetId(0);
    if (channelChanged) window.scrollTo({ top: 0 });

    const load = async () => {
      if (selectedChannel.source === 'telegram') {
        const res = await fetchTelegramChannelVideos(selectedChannel.id, 0, 200, false, true, true);
        if (!active) return;
        setChannelError(Boolean(res.error));
        if (res.items.length) {
          setVideos((prev) => {
            const seen = new Set(res.items.map((v) => v.videoKey));
            return [...res.items, ...prev.filter((v) => !seen.has(v.videoKey))];
          });
        }
        setNextOffsetId(res.nextOffsetId);
      } else {
        const items = await fetchPublicCatalog('', selectedChannel.id, 24);
        if (!active) return;
        setVideos(items);
        setNextOffsetId(0);
      }
      if (active) setLoadingChannelId('');
    };
    void load().catch(() => { if (active) setLoadingChannelId(''); });

    return () => {
      active = false;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedChannel?.id, sourcesUpdatedAt]);

  // Nome/capa automaticos chegando: reagrupa para trocar na hora.
  const [autoArtNonce, setAutoArtNonce] = useState(0);
  useEffect(() => {
    let timer = 0;
    const onArt = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setAutoArtNonce((n) => n + 1), 700);
    };
    window.addEventListener('yucine-nome-auto', onArt);
    return () => { window.clearTimeout(timer); window.removeEventListener('yucine-nome-auto', onArt); };
  }, []);

  // Serie do canal vira um card so, com os episodios dentro.
  const groupedVideos = useMemo(
    () => groupDuplicateVideos(videos, true),
    [videos, seriesOverrides, autoArtNonce]
  );
  // Cada coisa do canal entra vinculada ao filme/serie da biblioteca;
  // o canal so aparece como fonte dentro do card, para assistir.
  const linkedVideos = useMemo(
    () => linkSourceItems(groupedVideos, catalogItems || [], seriesOverrides),
    [groupedVideos, catalogItems, seriesOverrides]
  );

  const displayVideos = useMemo(
    () => withoutTooShortVideos(
      channelDisplayVideos(linkedVideos, videos, selectedChannel?.title),
      { requireVisibleSource: true, hideShortCatalog: true }
    ),
    [linkedVideos, videos, selectedChannel?.title]
  );

  const incremental = useIncremental(displayVideos, selectedChannel?.id || '', 60);

  // Canal de serie com muita temporada: a primeira pagina pode comecar na
  // temporada 6. Carrega as paginas anteriores sozinho, em segundo plano,
  // ate a serie comecar da temporada 1 (ou acabar o canal).
  useEffect(() => {
    if (!selectedChannel || selectedChannel.source !== 'telegram') return;
    if (loading || loadingMore || !nextOffsetId || autoPagesRef.current >= 12) return;
    const missingStart = groupedVideos.some((card) => {
      if (!card.episodes?.length) return false;
      const earliest = [...card.episodes].sort((a, b) =>
        (a.seasonNumber || 1) - (b.seasonNumber || 1) || (a.episodeNumber || 0) - (b.episodeNumber || 0))[0];
      return (earliest.seasonNumber || 1) > 1 || (earliest.episodeNumber || 1) > 1;
    });
    const allFilteredOut = displayVideos.length === 0 && videos.length > 0;
    if (!missingStart && !allFilteredOut) return;
    autoPagesRef.current += 1;
    void handleLoadMore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupedVideos, displayVideos.length, videos.length, nextOffsetId, loading, loadingMore, selectedChannel]);

  const handleLoadMore = async () => {
    if (!selectedChannel || selectedChannel.source !== 'telegram' || !nextOffsetId || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await fetchTelegramChannelVideos(selectedChannel.id, nextOffsetId, 200, true, true);
      setVideos((prev) => {
        const seen = new Set(prev.map((v) => v.videoKey));
        return [...prev, ...res.items.filter((v) => !seen.has(v.videoKey))];
      });
      // Falha passageira nao encerra a paginacao: mantem o cursor.
      if (!res.error) setNextOffsetId(res.nextOffsetId);
    } finally {
      setLoadingMore(false);
    }
  };

  // Dedicated Channel Detail View
  if (selectedChannel) {
    return (
      <div className="min-h-screen pb-32 yc-slide-in">
        <header className="sticky top-0 z-20 flex items-center gap-2.5 px-4 sm:px-7 pb-2.5 yc-safe-header bg-[var(--yc-bg)]/90 backdrop-blur-xl border-b yc-divider">
          <button
            type="button"
            aria-label="Voltar"
            onClick={() => onSelectChannel(null)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <YuCineLogo size="md" />
          <div className="flex min-w-0 items-center gap-2.5 flex-1">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--yc-accent-soft)]">
              {selectedChannel.photoUrl ? (
                <img
                  src={selectedChannel.photoUrl}
                  alt={selectedChannel.title}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              ) : (
                <span className="font-display text-xs font-bold text-violet-400">
                  {selectedChannel.title.slice(0, 2).toUpperCase()}
                </span>
              )}
            </div>
            <h1 className="font-display text-[16px] font-semibold truncate text-[var(--yc-text)]">
              {selectedChannel.title}
            </h1>
          </div>
          {onHideChannel && selectedChannel.kind !== 'saved' && (
            <button type="button" onClick={() => onHideChannel(selectedChannel)} className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full yc-surface px-3.5 text-[12.5px] font-medium text-[var(--yc-text)]">
              <EyeOff className="h-4 w-4" /> <span className="hidden sm:inline">Ocultar canal</span>
            </button>
          )}
        </header>

        <div className="mx-auto max-w-6xl px-5 sm:px-7 pt-4 space-y-5">
          {loading && displayVideos.length === 0 ? (
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 items-start">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="yc-skeleton aspect-[3/4] rounded-2xl" />
              ))}
            </div>
          ) : displayVideos.length === 0 && !nextOffsetId ? (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <Tv className="h-9 w-9 yc-muted opacity-50 mb-3" />
              <p className="font-display text-[16px] font-medium text-[var(--yc-text)]">
                {sourcesRefreshing || channelError ? 'Procurando vídeos deste canal…' : 'Sem vídeos disponíveis'}
              </p>
              {(sourcesRefreshing || channelError) && onRefreshSources && (
                <button type="button" onClick={onRefreshSources} className="mt-4 h-10 rounded-full yc-surface px-5 text-[13.5px] font-medium text-[var(--yc-text)]">
                  Procurar de novo
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 items-start">
                {incremental.visible.map((item) => (
                  <div key={item.videoKey} className="relative w-full yc-virtual-card">
                  <button
                    type="button"
                    onClick={() => onPlay(item, displayVideos)}
                    className="yc-card group w-full"
                  >
                    <div className="relative overflow-hidden rounded-2xl border border-[var(--yc-border)]">
                      <VideoPoster
                        src={item.posterUrl}
                        title={workDisplayTitle(item)}
                        year={item.year}
                        customPoster={item.posterIsCustom}
                        preferWebPoster={Boolean(!item.posterIsCustom && item.source === 'catalog' && !(item.videoKey || '').includes('_fonte_'))}
                        officialPosterOnly={item.source === 'catalog' && !(item.videoKey || '').includes('_fonte_')}
                        directPosterIsOfficial={item.source === 'catalog' && !(item.videoKey || '').includes('_fonte_')}
                        webPosterTitle={item.posterSearchTitle || item.seriesTitle || item.title}
                        aspect="poster"
                        className="w-full transition-transform duration-300 group-hover:scale-[1.03]"
                      />
                      {(item.episodes?.length || item.duration > 0) && (
                        <span className="absolute bottom-2 right-2 rounded-lg bg-black/75 px-2 py-0.5 text-[11px] font-medium text-white font-mono-num">
                          {item.episodes?.length ? `${item.episodes.length} eps` : formatDuration(item.duration)}
                        </span>
                      )}
                    </div>
                    <p className="yc-card-title text-[13.5px] font-semibold text-[var(--yc-text)]">{workDisplayTitle(item)}</p>
                    <p className="yc-card-sub text-[11.5px] yc-muted">{[item.year, item.audioType].filter(Boolean).join(' · ') || '\u00a0'}</p>
                  </button>
                  <EpisodeEditButton item={item} onEditEpisode={onEditEpisode} />
                  </div>
                ))}
              </div>
              {incremental.hasMore && <div ref={incremental.sentinelRef} className="h-10" aria-hidden="true" />}

              {nextOffsetId > 0 && (
                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    onClick={handleLoadMore}
                    disabled={loadingMore}
                    className="inline-flex h-11 items-center gap-2 rounded-full yc-surface px-6 text-[14px] font-medium text-[var(--yc-text)] hover:border-white/25 transition disabled:opacity-60"
                  >
                    {loadingMore && <Loader2 className="h-4 w-4 animate-spin" />}
                    <span>Carregar mais</span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen pb-32 pt-safe">
      <header className="flex items-center justify-between px-4 sm:px-7 pt-3 pb-1">
        <YuCineLogo size="md" />
      </header>

      <div className="mx-auto max-w-6xl space-y-5 px-4 sm:px-7 pt-3">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="font-display text-[20px] font-bold tracking-tight text-[var(--yc-text)]">Canais</h1>
            {(sourcesRefreshing || sourcesUpdatedAt > 0) && (
              <p className="text-[12.5px] yc-muted" role="status">
                {sourcesRefreshing ? 'Procurando atualizações…' : `Atualizado às ${new Date(sourcesUpdatedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`}
              </p>
            )}
          </div>
          {!isGuest && !telegramConnected && (
            <button
              type="button"
              onClick={onOpenTelegramSettings}
              className="h-9 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 px-4 text-[13px] font-semibold text-white transition whitespace-nowrap"
            >
              Conectar Telegram
            </button>
          )}
        </div>

        {/* User's Followed Telegram Channels */}
        {channels.length > 0 && (
          <div className="grid grid-cols-4 gap-2.5 sm:grid-cols-5 lg:grid-cols-6">
            {channels.map((ch) => (
              <div key={ch.id} className="relative">
              {onHideChannel && ch.kind !== 'saved' && <button type="button" aria-label={`Ocultar ${ch.title}`} title="Ocultar canal" onClick={() => onHideChannel(ch)} className="absolute right-2 top-2 z-10 flex h-8 w-8 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]"><EyeOff className="h-4 w-4" /></button>}
              <button
                type="button"
                onClick={() => onSelectChannel(ch)}
                className="flex w-full flex-col items-center gap-2 rounded-[20px] yc-surface px-2 py-3.5 text-center hover:border-white/20 transition group"
              >
                <div className="flex h-14 w-14 items-center justify-center overflow-hidden rounded-full ring-1 ring-white/20 bg-[var(--yc-surface-solid)] transition-transform duration-200 group-hover:scale-105">
                  {ch.photoUrl ? (
                    <img
                      src={ch.photoUrl}
                      alt={ch.title}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span className="font-display text-xl font-bold text-violet-400">
                      {ch.title.slice(0, 2).toUpperCase()}
                    </span>
                  )}
                </div>
                <div className="min-w-0 w-full">
                  <p className="truncate font-display text-[12.5px] font-semibold text-[var(--yc-text)]">{ch.title}</p>
                  {ch.videoCount ? (
                    <p className="mt-0.5 text-[12px] yc-muted font-mono-num">{ch.videoCount} vídeos</p>
                  ) : ch.username ? (
                    <p className="mt-0.5 truncate text-[12px] yc-muted">@{ch.username}</p>
                  ) : null}
                </div>
              </button>
              </div>
            ))}
          </div>
        )}

        {/* Public Domain Collections */}
        {publicSources.length > 0 && (
          <div className="space-y-3">
            <h2 className="font-display text-[16px] font-semibold text-[var(--yc-text)]">Acervos públicos</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              {publicSources.map((src) => (
                <div key={src.id} className="relative">
                {onHideChannel && <button type="button" aria-label={`Ocultar ${src.title}`} title="Ocultar fonte" onClick={() => onHideChannel(src)} className="absolute right-2 top-1/2 z-10 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]"><EyeOff className="h-4 w-4" /></button>}
                <button
                  type="button"
                  onClick={() => onSelectChannel(src)}
                  className="flex w-full items-center gap-3.5 rounded-[20px] yc-surface p-4 pr-12 text-left hover:border-white/20 transition"
                >
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[var(--yc-accent-soft)] text-violet-400">
                    <Tv className="h-5 w-5" />
                  </div>
                  <p className="truncate font-display text-[15px] font-semibold text-[var(--yc-text)]">{src.title}</p>
                </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
