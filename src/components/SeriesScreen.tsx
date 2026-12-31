import React, { useRef, useState } from 'react';
import { Check, ChevronLeft, ImagePlus, Pencil, Play, Trash2 } from 'lucide-react';
import type { VideoItem, WatchProgress } from '../../shared/types';
import { episodeLabel } from '../lib/dedupe';
import { formatDuration } from '../lib/format';
import { VideoPoster } from './VideoPoster';

interface SeriesScreenProps {
  series: VideoItem;
  history: WatchProgress[];
  onBack: () => void;
  onPlayEpisode: (episode: VideoItem, episodes: VideoItem[]) => void;
  onSaveOverride?: (series: VideoItem, override: { title?: string; posterUrl?: string }) => Promise<void>;
}

export const SeriesScreen: React.FC<SeriesScreenProps> = ({ series, history, onBack, onPlayEpisode, onSaveOverride }) => {
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(series.title);
  const [editPoster, setEditPoster] = useState(series.posterIsCustom ? series.posterUrl : '');
  const [posterLink, setPosterLink] = useState('');
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState('');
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
    if (!file.type.startsWith('image/')) { setEditError('Escolha uma imagem da galeria.'); return; }
    try {
      const bitmap = await createImageBitmap(file);
      // Capa 3:4 cortada no centro e comprimida para salvar na conta.
      const targetRatio = 3 / 4;
      let sw = bitmap.width;
      let sh = Math.round(sw / targetRatio);
      if (sh > bitmap.height) { sh = bitmap.height; sw = Math.round(sh * targetRatio); }
      const sx = Math.floor((bitmap.width - sw) / 2);
      const sy = Math.floor((bitmap.height - sh) / 2);
      let dataUrl = '';
      for (const width of [360, 300, 240]) {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = Math.round(width / targetRatio);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('canvas');
        ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
        for (const quality of [0.84, 0.74, 0.64, 0.54]) {
          dataUrl = canvas.toDataURL('image/jpeg', quality);
          if (dataUrl.length <= 130000) break;
        }
        if (dataUrl.length <= 130000) break;
      }
      bitmap.close();
      if (!dataUrl || dataUrl.length > 180000) throw new Error('large');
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
  const seasons = new Set(episodes.map((e) => e.seasonNumber || 1));
  const nextToWatch = episodes.find((e) => !progressByKey.get(e.videoKey)?.completed) || episodes[0];
  let lastSeason = 0;

  return (
    <div className="fixed inset-0 z-[45] overflow-y-auto yc-bg yc-slide-in pb-36">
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

      <div className="mx-auto max-w-3xl px-5 sm:px-7 pt-5 space-y-5">
        <div className="flex items-end gap-4">
          <div className="w-[118px] shrink-0 overflow-hidden rounded-2xl border border-[var(--yc-border)]">
            <VideoPoster src={series.posterUrl} title={series.title} year={series.year} preferWebPoster={!series.posterIsCustom} webPosterTitle={series.seriesTitle || series.title} aspect="poster" priority className="w-full" />
          </div>
          <div className="min-w-0 space-y-2 pb-1">
            <h2 className="font-display text-[22px] font-bold leading-tight text-[var(--yc-text)]">{series.title}</h2>
            <p className="text-[12.5px] yc-muted font-mono-num">
              {[series.year, series.audioType, `${episodes.length} ${episodes.length === 1 ? 'episódio' : 'episódios'}`]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <div className="flex flex-wrap gap-2">
            {nextToWatch && (
              <button
                type="button"
                onClick={() => onPlayEpisode(nextToWatch, episodes)}
                className="inline-flex h-10 items-center gap-2 rounded-full bg-white px-5 text-[14px] font-semibold text-black shadow-lg shadow-black/40 transition active:scale-95"
              >
                <Play className="h-4 w-4 fill-current" />
                <span>Assistir</span>
              </button>
            )}
            {onSaveOverride && (
              <button type="button" onClick={openEdit} className="inline-flex h-10 items-center gap-2 rounded-full yc-surface px-4 text-[13.5px] font-semibold text-[var(--yc-text)] transition active:scale-95">
                <Pencil className="h-4 w-4" />
                <span>Editar nome e capa</span>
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

        <div className="yc-divide-y">
          {episodes.map((episode) => {
            const season = episode.seasonNumber || 1;
            const showSeason = seasons.size > 1 && season !== lastSeason;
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
                <button
                  type="button"
                  onClick={() => onPlayEpisode(episode, episodes)}
                  className="flex w-full items-center gap-3.5 py-3 text-left hover:opacity-85 transition"
                >
                  <span className="relative h-[72px] w-[54px] shrink-0 overflow-hidden rounded-xl border border-[var(--yc-border)]">
                    <VideoPoster src={episode.posterUrl || series.posterUrl} title={episode.title} aspect="video" className="h-full w-full" />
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
              </React.Fragment>
            );
          })}
        </div>
      </div>
    </div>
  );
};
