import React, { useEffect, useState } from 'react';
import { Bookmark, ChevronLeft, Clock, ListVideo, Play, Plus, Trash2 } from 'lucide-react';
import type { UserWatchList, VideoItem, WatchProgress } from '../../shared/types';
import { formatDuration, formatRemaining } from '../lib/format';
import { VideoPoster } from './VideoPoster';
import { progressDisplayTitle } from '../../shared/displayTitle';
import { EpisodeEditButton } from './EpisodeEdit';
import { YuCineLogo } from './YuCineLogo';

export type LibraryTab = 'favorites' | 'lists' | 'continue' | 'history';

interface LibraryScreenProps {
  initialTab?: LibraryTab;
  tabNonce?: number;
  favorites: VideoItem[];
  lists: UserWatchList[];
  history: WatchProgress[];
  onPlay: (video: VideoItem, queue?: VideoItem[], startAt?: number) => void;
  onRemoveFavorite: (videoKey: string) => void;
  onCreateList: (name: string) => Promise<void>;
  onDeleteList: (listId: string) => Promise<void>;
  onRemoveFromList: (listId: string, videoKey: string) => Promise<void>;
  onRemoveHistory: (videoKey: string) => void;
  onClearHistory: () => void;
  onEditEpisode?: (item: VideoItem) => void;
}

const TABS: Array<{ id: LibraryTab; label: string }> = [
  { id: 'favorites', label: 'Favoritos' },
  { id: 'lists', label: 'Listas' },
  { id: 'continue', label: 'Continuar' },
  { id: 'history', label: 'Histórico' },
];

export const LibraryScreen: React.FC<LibraryScreenProps> = ({
  initialTab = 'favorites',
  tabNonce = 0,
  favorites,
  lists,
  history,
  onPlay,
  onRemoveFavorite,
  onCreateList,
  onDeleteList,
  onRemoveFromList,
  onRemoveHistory,
  onClearHistory,
  onEditEpisode,
}) => {
  const [tab, setTab] = useState<LibraryTab>(initialTab);
  // Tela fica montada escondida: pedido novo de secao troca a aba interna.
  useEffect(() => { if (tabNonce) setTab(initialTab); }, [tabNonce, initialTab]);
  const [activeListId, setActiveListId] = useState<string | null>(null);
  const [newListName, setNewListName] = useState('');
  const [creating, setCreating] = useState(false);

  const continueItems = history.filter((h) => !h.completed && h.positionSec > 5);
  const activeList = lists.find((l) => l.listId === activeListId) || null;

  const progressToVideo = (h: WatchProgress): VideoItem => ({
    videoKey: h.videoKey,
    source: h.source,
    title: progressDisplayTitle(h),
    seriesTitle: h.seriesTitle,
    seasonNumber: h.seasonNumber,
    episodeNumber: h.episodeNumber,
    channelId: h.channelId,
    channelName: h.channelName,
    posterUrl: h.posterUrl,
    streamUrl: h.streamUrl,
    duration: h.durationSec,
    sizeBytes: 0,
    year: h.year,
  });

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newListName.trim() || creating) return;
    setCreating(true);
    await onCreateList(newListName.trim());
    setNewListName('');
    setCreating(false);
  };

  return (
    <div className="min-h-screen pb-36 pt-safe">
      <header className="flex items-center justify-between px-5 sm:px-7 pt-4 pb-2">
        <YuCineLogo size="md" />
      </header>

      <div className="mx-auto max-w-6xl space-y-5 px-5 sm:px-7 pt-2">
        <div className="flex items-center justify-between gap-3">
          <h1 className="font-display text-[26px] font-bold tracking-tight text-[var(--yc-text)]">Biblioteca</h1>
          {tab === 'history' && history.length > 0 && (
            <button
              type="button"
              onClick={onClearHistory}
              className="inline-flex h-9 items-center gap-1.5 rounded-full yc-surface px-3.5 text-[12.5px] font-medium text-rose-400 hover:bg-rose-500/10 transition whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Limpar</span>
            </button>
          )}
        </div>

        {/* Segmented Control */}
        <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTab(t.id);
                setActiveListId(null);
              }}
              className={`h-10 shrink-0 rounded-full px-4 text-[13.5px] font-medium transition whitespace-nowrap ${
                tab === t.id
                  ? 'bg-gradient-to-r from-blue-600 to-violet-600 text-white shadow-md shadow-black/30'
                  : 'yc-surface text-[var(--yc-text-muted)] hover:text-[var(--yc-text)]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Favorites */}
        {tab === 'favorites' &&
          (favorites.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <Bookmark className="h-9 w-9 yc-muted opacity-45 mb-3" />
              <p className="font-display text-[16px] font-medium text-[var(--yc-text)]">Nenhum favorito</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {favorites.map((item) => (
                <div key={item.videoKey} className="relative flex items-center gap-3 rounded-2xl yc-surface p-2.5 pr-12">
                  <button
                    type="button"
                    onClick={() => onPlay(item, favorites)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <div className="h-[72px] w-[54px] shrink-0 overflow-hidden rounded-xl">
                      <VideoPoster src={item.posterUrl} title={item.title} year={item.year} customPoster={item.posterIsCustom} officialPosterOnly directPosterIsOfficial={item.source === 'catalog'} preferWebPoster={Boolean(item.episodes?.length || item.posterSearchTitle)} webPosterTitle={item.posterSearchTitle || item.seriesTitle || item.title} aspect="video" className="h-full w-full" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[14px] font-semibold text-[var(--yc-text)]">{item.title}</p>
                      <p className="truncate text-[12px] yc-muted">
                        {[item.episodes?.length ? `${item.episodes.length} ${item.episodes.length === 1 ? 'episódio' : 'episódios'}` : item.duration > 0 ? formatDuration(item.duration) : '', item.year, item.genre, item.hasSource ? 'Na sua fonte' : item.catalogOnly ? 'Sem fonte' : '', item.audioType].filter(Boolean).join(' · ')}
                      </p>
                    </div>
                  </button>
                  <EpisodeEditButton item={item} onEditEpisode={onEditEpisode} className="!right-12 !top-1/2 -translate-y-1/2 !text-[var(--yc-text-muted)] drop-shadow-none" />
                  <button
                    type="button"
                    aria-label="Remover dos favoritos"
                    onClick={() => onRemoveFavorite(item.videoKey)}
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full yc-muted hover:text-rose-400 hover:bg-rose-500/10 transition"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          ))}

        {/* Custom Lists */}
        {tab === 'lists' &&
          (activeList ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setActiveListId(null)}
                  className="inline-flex items-center gap-2 text-[14px] font-medium text-violet-400 hover:text-violet-300"
                >
                  <ChevronLeft className="h-4 w-4" />
                  <span>{activeList.name}</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const id = activeList.listId;
                    setActiveListId(null);
                    await onDeleteList(id);
                  }}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full yc-surface px-3.5 text-[12.5px] font-medium text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Apagar lista</span>
                </button>
              </div>

              {activeList.items.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-center">
                  <ListVideo className="h-9 w-9 yc-muted opacity-45 mb-3" />
                  <p className="font-display text-[16px] font-medium text-[var(--yc-text)]">Lista vazia</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {activeList.items.map((item) => (
                    <div key={item.videoKey} className="relative flex items-center gap-3 rounded-2xl yc-surface p-2.5 pr-12">
                      <button
                        type="button"
                        onClick={() => onPlay(item, activeList.items)}
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                      >
                        <div className="h-[72px] w-[54px] shrink-0 overflow-hidden rounded-xl">
                          <VideoPoster src={item.posterUrl} title={item.title} year={item.year} customPoster={item.posterIsCustom} officialPosterOnly directPosterIsOfficial={item.source === 'catalog'} preferWebPoster={Boolean(item.episodes?.length || item.posterSearchTitle)} webPosterTitle={item.posterSearchTitle || item.seriesTitle || item.title} aspect="video" className="h-full w-full" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[14px] font-semibold text-[var(--yc-text)]">{item.title}</p>
                          <p className="truncate text-[12px] yc-muted">{[item.episodes?.length ? `${item.episodes.length} ${item.episodes.length === 1 ? 'episódio' : 'episódios'}` : '', item.year, item.genre, item.hasSource ? 'Na sua fonte' : item.catalogOnly ? 'Sem fonte' : '', item.audioType].filter(Boolean).join(' · ')}</p>
                        </div>
                      </button>
                      <EpisodeEditButton item={item} onEditEpisode={onEditEpisode} className="!right-12 !top-1/2 -translate-y-1/2 !text-[var(--yc-text-muted)] drop-shadow-none" />
                      <button
                        type="button"
                        aria-label="Remover da lista"
                        onClick={() => void onRemoveFromList(activeList.listId, item.videoKey)}
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full yc-muted hover:text-rose-400"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <form onSubmit={handleCreate} className="flex gap-2.5">
                <input
                  type="text"
                  value={newListName}
                  onChange={(e) => setNewListName(e.target.value)}
                  placeholder="Nova lista"
                  className="h-11 flex-1 rounded-full yc-surface px-4 text-[14px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:outline-none focus:border-violet-500"
                />
                <button
                  type="submit"
                  disabled={!newListName.trim() || creating}
                  className="flex h-11 items-center gap-1.5 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 px-4 text-[13.5px] font-semibold text-white disabled:opacity-50"
                >
                  <Plus className="h-4 w-4" />
                  <span>Criar</span>
                </button>
              </form>

              {lists.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-center">
                  <ListVideo className="h-9 w-9 yc-muted opacity-45 mb-3" />
                  <p className="font-display text-[16px] font-medium text-[var(--yc-text)]">Nenhuma lista</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {lists.map((l) => (
                    <button
                      key={l.listId}
                      type="button"
                      onClick={() => setActiveListId(l.listId)}
                      className="flex items-center justify-between gap-3 rounded-2xl yc-surface p-4 text-left hover:border-white/20 transition"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--yc-accent-soft)] text-violet-400">
                          <ListVideo className="h-5 w-5" />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate font-display text-[15px] font-semibold text-[var(--yc-text)]">{l.name}</p>
                          <p className="text-[12px] yc-muted font-mono-num">{l.items.length} vídeos</p>
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}

        {/* Continue / History */}
        {(tab === 'continue' || tab === 'history') &&
          (() => {
            const list = tab === 'continue' ? continueItems : history;
            if (list.length === 0) {
              return (
                <div className="flex flex-col items-center justify-center py-20 text-center">
                  <Clock className="h-9 w-9 yc-muted opacity-45 mb-3" />
                  <p className="font-display text-[16px] font-medium text-[var(--yc-text)]">
                    {tab === 'continue' ? 'Nada em andamento' : 'Histórico vazio'}
                  </p>
                </div>
              );
            }
            return (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {list.map((h) => {
                  const pct = h.durationSec > 0 ? Math.min(100, Math.round((h.positionSec / h.durationSec) * 100)) : 0;
                  return (
                    <div key={h.videoKey} className="flex items-center gap-3 rounded-2xl yc-surface p-2.5">
                      <button
                        type="button"
                        onClick={() => onPlay(progressToVideo(h), undefined, h.completed ? 0 : h.positionSec)}
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                      >
                        <div className="relative h-[72px] w-[54px] shrink-0 overflow-hidden rounded-xl">
                          <VideoPoster src={h.posterUrl} title={h.seriesTitle || progressDisplayTitle(h)} year={h.year} officialPosterOnly webPosterTitle={h.seriesTitle || progressDisplayTitle(h)} aspect="video" className="h-full w-full" />
                          <div className="absolute inset-x-0 bottom-0 h-1 bg-white/25">
                            <div
                              className="h-full bg-gradient-to-r from-blue-400 to-violet-500"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[14px] font-semibold text-[var(--yc-text)]">{progressDisplayTitle(h)}</p>
                          <p className="truncate text-[12px] yc-muted font-mono-num">
                            {h.completed ? 'Assistido' : formatRemaining(h.positionSec, h.durationSec) || h.channelName}
                          </p>
                        </div>
                        <Play className="h-4 w-4 shrink-0 text-violet-400" />
                      </button>
                      <button
                        type="button"
                        aria-label="Remover"
                        onClick={() => onRemoveHistory(h.videoKey)}
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full yc-muted hover:text-rose-400 hover:bg-rose-500/10 transition"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  );
                })}
              </div>
            );
          })()}
      </div>
    </div>
  );
};
