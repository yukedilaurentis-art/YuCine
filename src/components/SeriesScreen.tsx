import React, { useRef, useState } from 'react';
import { Check, ChevronLeft, Heart, ImagePlus, ListPlus, Pencil, Play, Trash2 } from 'lucide-react';
import type { UserWatchList, VideoItem, WatchProgress } from '../../shared/types';
import { episodeLabel } from '../lib/dedupe';
import { formatDuration } from '../lib/format';
import { VideoPoster } from './VideoPoster';
import { EpisodeEditButton } from './EpisodeEdit';

interface SeriesScreenProps {
  series: VideoItem;
  history: WatchProgress[];
  onBack: () => void;
  onPlayEpisode: (episode: VideoItem, episodes: VideoItem[]) => void;
  onSaveOverride?: (series: VideoItem, override: { title?: string; posterUrl?: string }) => Promise<void>;
  isFavorite?: boolean;
  onToggleFavorite?: (series: VideoItem) => void;
  lists?: UserWatchList[];
  onToggleListVideo?: (listId: string, series: VideoItem) => void;
  onCreateListWithVideo?: (name: string, series: VideoItem) => void;
  onEditEpisode?: (item: VideoItem) => void;
}

export const SeriesScreen: React.FC<SeriesScreenProps> = ({ series, history, onBack, onPlayEpisode, onSaveOverride, isFavorite, onToggleFavorite, lists, onToggleListVideo, onCreateListWithVideo, onEditEpisode }) => {
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(series.title);
  const [editPoster, setEditPoster] = useState(series.posterIsCustom ? series.posterUrl : '');
  const [posterLink, setPosterLink] = useState('');
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState('');
  const [seasonFilter, setSeasonFilter] = useState<number | 'all'>('all');
  const [listOpen, setListOpen] = useState(false);
  const [newListName, setNewListName] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const openEdit = () => {
    setEditTitle(series.title);
    setEditPoster(series.posterIsCustom ? series.posterUrl : '');
    setPosterLink(series.posterIsCustom && /^https?:\/\//i.test(series.posterUrl) ? series.posterUrl : '');
    setEditError('');
    setEditing(true);
  };

  const handleGallery = async (file?: File) => {
    if (!file) return;
    const looksImage = file.type.startsWith('image/') || !file.type || /\.(heic|heif|jpg|jpeg|png|webp|gif|bmp)$/i.test(file.name);
    if (!looksImage) { setEditError('Escolha uma imagem da galeria.'); return; }
    try {
      // iPhone (HEIC/foto grande): createImageBitmap pode falhar; cai para
      // <img> com objectURL, que o Safari decodifica da galeria.
      let source: ImageBitmap | HTMLImageElement;
      let width = 0;
      let height = 0;
      let objectUrl = '';
      try {
        const bitmap = await createImageBitmap(file);
        source = bitmap; width = bitmap.width; height = bitmap.height;
      } catch {
        objectUrl = URL.createObjectURL(file);
        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('img'));
          img.src = objectUrl;
        });
        source = img; width = img.naturalWidth; height = img.naturalHeight;
      }
      if (!width || !height) throw new Error('size');
      const targetRatio = 3 / 4;
      let sw = width;
      let sh = Math.round(sw / targetRatio);
      if (sh > height) { sh = height; sw = Math.round(sh * targetRatio); }
      const sx = Math.floor((width - sw) / 2);
      const sy = Math.floor((height - sh) / 2);
      let dataUrl = '';
      for (const w of [360, 300, 240, 180]) {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = Math.round(w / targetRatio);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('canvas');
        ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
        for (const quality of [0.82, 0.72, 0.62, 0.5, 0.42]) {
          dataUrl = canvas.toDataURL('image/jpeg', quality);
          if (dataUrl.length <= 120000) break;
        }
        if (dataUrl.length <= 120000) break;
      }
      if (source instanceof ImageBitmap) source.close();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      if (!dataUrl) throw new Error('empty');
      setEditPoster(dataUrl);
      setPosterLink('');
      setEditError('');
    } catch {
      setEditError('Não foi possível usar essa imagem. Tente outra.');
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleSave = async () => {
    if (!onSaveOverride || saving) return;
    const title = editTitle.trim().slice(0, 90);
    if (!title) { setEditError('Coloque um nome para a série.'); return; }
    const link = posterLink.trim();
    if (link && !/^https?:\/\/\S+$/i.test(link)) { setEditError('Esse link da capa não parece válido.'); return; }
    setSaving(true);
    try {
      await onSaveOverride(series, { title, posterUrl: link || editPoster || undefined });
      setEditing(false);
    } catch {
      setEditError('Não foi possível salvar agora.');
    } finally {
      setSaving(false);
    }
  };
  const episodes = series.episodes || [];
  const progressByKey = new Map(history.map((h) => [h.videoKey, h]));
  const seasons = [...new Set(episodes.map((e) => e.seasonNumber || 1))].sort((a, b) => a - b);
  const visibleEpisodes = seasonFilter === 'all' ? episodes : episodes.filter((e) => (e.seasonNumber || 1) === seasonFilter);
  const nextToWatch = episodes.find((e) => !progressByKey.get(e.videoKey)?.completed) || episodes[0];
  let lastSeason = 0;

  return (
    <div className="fixed inset-0 z-[45] overflow-y-auto yc-bg-fixed pb-36">
      <header className="sticky top-0 z-20 flex items-center gap-3 px-5 sm:px-7 py-3 pt-safe bg-[var(--yc-bg)]/90 backdrop-blur-xl border-b yc-divider">
        <button
          type="button"
          aria-label="Voltar"
          onClick={onBack}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <h1 className="font-display text-[19px] font-semibold truncate text-[var(--yc-text)] flex-1">{series.title}</h1>
        {onSaveOverride && (
          <button type="button" aria-label="Editar série" onClick={openEdit} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]">
            <Pencil className="h-4.5 w-4.5" />
          </button>
        )}
      </header>

      <div className="mx-auto max-w-3xl px-5 sm:px-7 pt-3 space-y-4">
        <div className="flex items-start gap-4">
          <div className="w-[104px] shrink-0 overflow-hidden rounded-2xl border border-[var(--yc-border)]">
            <VideoPoster src={series.posterUrl} title={series.title} year={series.year} customPoster={series.posterIsCustom} preferWebPoster={!series.posterIsCustom && Boolean(series.posterSearchTitle || (series.seriesTitle && series.seriesTitle !== series.channelName))} webPosterTitle={series.posterSearchTitle || series.seriesTitle || series.title} aspect="poster" priority className="w-full" />
          </div>
          <div className="min-w-0 space-y-2 pt-0.5">
            <h2 className="font-display text-[22px] font-bold leading-tight text-[var(--yc-text)]">{series.title}</h2>
            <p className="text-[12.5px] yc-muted font-mono-num">
              {[series.year, series.audioType, `${episodes.length} ${episodes.length === 1 ? 'episódio' : 'episódios'}`]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <div className="flex items-center gap-2">
            {nextToWatch && (
              <button
                type="button"
                onClick={() => onPlayEpisode(nextToWatch, episodes)}
                className="inline-flex h-10 shrink-0 items-center gap-2 rounded-full bg-white px-5 text-[14px] font-semibold text-black shadow-lg shadow-black/40 transition active:scale-95"
              >
                <Play className="h-4 w-4 fill-current" />
                <span>Assistir</span>
              </button>
            )}
            {(onToggleListVideo || onCreateListWithVideo) && (
              <button type="button" aria-label="Adicionar à lista" onClick={() => setListOpen((v) => !v)} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)] transition active:scale-95">
                <ListPlus className="h-4.5 w-4.5" />
              </button>
            )}
            {onToggleFavorite && (
              <button type="button" aria-label={isFavorite ? 'Favoritado' : 'Favoritar'} onClick={() => onToggleFavorite(series)} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)] transition active:scale-95">
                <Heart className={`h-4.5 w-4.5 ${isFavorite ? 'fill-red-500 text-red-500' : ''}`} />
              </button>
            )}
            </div>
          </div>
        </div>

        {editing && (
          <section className="yc-surface rounded-3xl p-4 space-y-3.5">
            <h3 className="font-display text-[16px] font-semibold text-[var(--yc-text)]">Editar série</h3>
            <label className="block space-y-1.5">
              <span className="text-[12px] yc-muted">Nome</span>
              <input
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                maxLength={90}
                className="w-full rounded-2xl bg-black/25 border border-[var(--yc-border)] px-3.5 py-2.5 text-[14.5px] text-[var(--yc-text)] outline-none focus:border-violet-400"
              />
            </label>
            <div className="flex items-center gap-3">
              <div className="w-[54px] shrink-0 overflow-hidden rounded-xl border border-[var(--yc-border)]">
                <VideoPoster src={posterLink.trim() || editPoster || series.posterUrl} title={editTitle || series.title} aspect="poster" className="w-full" />
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => fileRef.current?.click()} className="inline-flex h-9 items-center gap-1.5 rounded-full yc-surface px-3.5 text-[12.5px] font-medium text-[var(--yc-text)]">
                  <ImagePlus className="h-4 w-4" /> Galeria
                </button>
                {(editPoster || posterLink) && (
                  <button type="button" onClick={() => { setEditPoster(''); setPosterLink(''); }} className="inline-flex h-9 items-center gap-1.5 rounded-full yc-surface px-3.5 text-[12.5px] font-medium text-[var(--yc-text)]">
                    <Trash2 className="h-4 w-4" /> Remover capa
                  </button>
                )}
              </div>
              <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => void handleGallery(e.target.files?.[0])} />
            </div>
            <label className="block space-y-1.5">
              <span className="text-[12px] yc-muted">Link da capa</span>
              <input
                value={posterLink}
                onChange={(e) => setPosterLink(e.target.value)}
                inputMode="url"
                placeholder="https://"
                className="w-full rounded-2xl bg-black/25 border border-[var(--yc-border)] px-3.5 py-2.5 text-[14px] text-[var(--yc-text)] outline-none focus:border-violet-400"
              />
            </label>
            {editError && <p className="text-[12.5px] text-red-300">{editError}</p>}
            <div className="flex gap-2 pt-0.5">
              <button type="button" onClick={() => setEditing(false)} className="h-10 flex-1 rounded-full yc-surface text-[14px] font-medium text-[var(--yc-text)]">Cancelar</button>
              <button type="button" disabled={saving} onClick={() => void handleSave()} className="h-10 flex-1 rounded-full bg-white text-[14px] font-semibold text-black disabled:opacity-60">{saving ? 'Salvando' : 'Salvar'}</button>
            </div>
          </section>
        )}

        {listOpen && (
          <section className="yc-surface rounded-3xl p-4 space-y-2">
            {(lists || []).map((list) => {
              const inList = list.items.some((it) => it.videoKey === series.videoKey || it.seriesKey === series.seriesKey);
              return (
                <button key={list.listId} type="button" onClick={() => onToggleListVideo?.(list.listId, series)} className="flex w-full items-center justify-between rounded-2xl px-3 py-2.5 text-left text-[14px] text-[var(--yc-text)] hover:bg-white/5">
                  <span className="truncate">{list.name}</span>
                  {inList && <Check className="h-4 w-4 shrink-0" />}
                </button>
              );
            })}
            {onCreateListWithVideo && (
              <div className="flex gap-2 pt-1">
                <input value={newListName} onChange={(e) => setNewListName(e.target.value)} placeholder="Nova lista" className="min-w-0 flex-1 rounded-full bg-black/25 border border-[var(--yc-border)] px-3.5 py-2 text-[13.5px] text-[var(--yc-text)] outline-none" />
                <button type="button" disabled={!newListName.trim()} onClick={() => { onCreateListWithVideo(newListName.trim(), series); setNewListName(''); }} className="rounded-full bg-white px-4 text-[13px] font-semibold text-black disabled:opacity-50">Criar</button>
              </div>
            )}
          </section>
        )}

        {seasons.length > 1 && (
          <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
            <button type="button" onClick={() => setSeasonFilter('all')} className={`shrink-0 rounded-full px-4 py-2 text-[13px] font-semibold transition ${seasonFilter === 'all' ? 'bg-white text-black' : 'yc-surface text-[var(--yc-text)]'}`}>Todas</button>
            {seasons.map((season) => (
              <button key={season} type="button" onClick={() => setSeasonFilter(season)} className={`shrink-0 rounded-full px-4 py-2 text-[13px] font-semibold transition ${seasonFilter === season ? 'bg-white text-black' : 'yc-surface text-[var(--yc-text)]'}`}>Temporada {season}</button>
            ))}
          </div>
        )}

        <div className="yc-divide-y">
          {visibleEpisodes.map((episode) => {
            const season = episode.seasonNumber || 1;
            const showSeason = seasonFilter === 'all' && seasons.length > 1 && season !== lastSeason;
            lastSeason = season;
            const progress = progressByKey.get(episode.videoKey);
            const pct = progress && progress.durationSec > 0
              ? Math.min(100, Math.round((progress.positionSec / progress.durationSec) * 100))
              : 0;
            return (
              <React.Fragment key={episode.videoKey}>
                {showSeason && (
                  <h3 className="font-display text-[16px] font-semibold text-[var(--yc-text)] pt-5 pb-1">
                    Temporada {season}
                  </h3>
                )}
                <div className="relative flex w-full items-center">
                <button
                  type="button"
                  onClick={() => onPlayEpisode(episode, episodes)}
                  className="flex min-w-0 flex-1 items-center gap-3.5 py-3 pr-8 text-left hover:opacity-85 transition"
                >
                  <span className="relative h-[72px] w-[54px] shrink-0 overflow-hidden rounded-xl border border-[var(--yc-border)]">
                    <VideoPoster src={series.posterIsCustom ? series.posterUrl : episode.posterUrl || series.posterUrl} title={episode.title} aspect="video" className="h-full w-full" />
                    {progress?.completed && (
                      <span className="absolute inset-0 flex items-center justify-center bg-black/45 text-white">
                        <Check className="h-5 w-5" />
                      </span>
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14.5px] font-semibold text-[var(--yc-text)]">
                      {episodeLabel(episode)}
                    </span>
                    <span className="block truncate text-[12px] yc-muted font-mono-num">
                      {[episode.audioType, episode.duration > 0 ? formatDuration(episode.duration) : '']
                        .filter(Boolean)
                        .join(' · ') || '\u00a0'}
                    </span>
                    {pct > 0 && !progress?.completed && (
                      <span className="mt-1.5 block h-1 w-full overflow-hidden rounded-full bg-white/15">
                        <span className="block h-full rounded-full bg-gradient-to-r from-violet-500 to-blue-400" style={{ width: `${pct}%` }} />
                      </span>
                    )}
                  </span>
                  <Play className="h-4 w-4 shrink-0 text-[var(--yc-text-muted)]" />
                </button>
                <EpisodeEditButton item={episode} onEditEpisode={onEditEpisode} className="!right-0 !top-1/2 -translate-y-1/2 !text-[var(--yc-text-muted)] drop-shadow-none" />
                </div>
              </React.Fragment>
            );
          })}
        </div>
      </div>
    </div>
  );
};
