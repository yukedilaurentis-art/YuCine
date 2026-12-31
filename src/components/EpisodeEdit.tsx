import React, { useEffect, useRef, useState } from 'react';
import { ImagePlus, Pencil, Trash2, X } from 'lucide-react';
import { VideoPoster } from './VideoPoster';
import type { MediaKind, VideoItem } from '../../shared/types';
import { getEpisodeOverrideTitle, parseManualEpisodeTitle } from '../lib/dedupe';

// Botaozinho ao lado do card solto (e de cada episodio na tela da serie)
// para editar e vincular manualmente a uma serie.
export const EpisodeEditButton: React.FC<{
  item: VideoItem;
  onEditEpisode?: (item: VideoItem) => void;
  className?: string;
}> = ({ item, onEditEpisode, className = '' }) => {
  const telegramItem = item.source === 'telegram' ? item
    : item.linkedSource?.source === 'telegram' ? item.linkedSource
    : item.episodes?.find((episode) => episode.source === 'telegram');
  if (!onEditEpisode || !telegramItem) return null;
  return (
    <button
      type="button"
      aria-label="Editar episódio"
      title="Editar episódio"
      onClick={(event) => {
        event.stopPropagation();
        onEditEpisode(telegramItem);
      }}
      className={`absolute right-1.5 top-1.5 z-10 flex h-7 w-7 items-center justify-center rounded-full text-white drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)] transition active:scale-95 ${className}`}
    >
      <Pencil className="h-3.5 w-3.5" strokeWidth={1.8} />
    </button>
  );
};

function suggestedTitle(item: VideoItem): string {
  const manual = getEpisodeOverrideTitle(item.videoKey);
  if (manual) return manual;
  const name = item.seriesTitle && item.seriesTitle !== item.channelName ? item.seriesTitle : '';
  if (name && item.episodeNumber) {
    return `${name} temporada ${item.seasonNumber || 1} episódio ${item.episodeNumber}`;
  }
  return item.rawTitle || item.title || '';
}

export const EpisodeEditModal: React.FC<{
  item: VideoItem | null;
  onClose: () => void;
  onSave: (item: VideoItem, title: string, posterUrl?: string, kind?: MediaKind) => Promise<void>;
}> = ({ item, onClose, onSave }) => {
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<MediaKind>('movie');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [poster, setPoster] = useState('');
  const [posterLink, setPosterLink] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (item) {
      setTitle(suggestedTitle(item));
      setKind(item.kindOverride || item.catalogKind
        || (item.episodes?.length || item.episodeNumber || item.seriesKey ? 'series' : 'movie'));
      setPoster(item.posterIsCustom ? item.posterUrl : '');
      setPosterLink(item.posterIsCustom && /^https?:\/\//i.test(item.posterUrl) ? item.posterUrl : '');
      setError('');
      setSaving(false);
    }
  }, [item]);

  if (!item) return null;

  const handleGallery = async (file?: File) => {
    if (!file) return;
    const looksImage = file.type.startsWith('image/') || !file.type || /\.(heic|heif|jpg|jpeg|png|webp|gif|bmp)$/i.test(file.name);
    if (!looksImage) { setError('Escolha uma imagem da galeria.'); return; }
    try {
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
      const ratio = 3 / 4;
      let sw = width;
      let sh = Math.round(sw / ratio);
      if (sh > height) { sh = height; sw = Math.round(sh * ratio); }
      const sx = Math.floor((width - sw) / 2);
      const sy = Math.floor((height - sh) / 2);
      let dataUrl = '';
      for (const w of [360, 300, 240, 180]) {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = Math.round(w / ratio);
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
      setPoster(dataUrl);
      setPosterLink('');
      setError('');
    } catch {
      setError('Não foi possível usar essa imagem. Tente outra.');
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleSave = async () => {
    const clean = title.trim().slice(0, 90);
    if (!clean) {
      setError('Coloque um nome.');
      return;
    }
    const link = posterLink.trim();
    if (link && !/^https?:\/\/\S+$/i.test(link)) {
      setError('Esse link da capa não parece válido.');
      return;
    }
    setSaving(true);
    try {
      await onSave(item, clean, link || poster || undefined, kind);
      onClose();
    } catch {
      setError('Não foi possível salvar agora.');
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center px-4 pb-24 pt-16 sm:items-center sm:pb-16" onClick={onClose}>
      <section
        onClick={(event) => event.stopPropagation()}
        className="yc-glass-panel w-full max-w-[420px] rounded-[28px] p-5 space-y-4 yc-fade-up"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-[18px] font-semibold text-[var(--yc-text)]">Editar</h2>
          <button type="button" aria-label="Fechar" onClick={onClose} className="flex h-9 w-9 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]">
            <X className="h-4 w-4" />
          </button>
        </div>
        <label className="block space-y-1.5">
          <span className="text-[12px] yc-muted">Nome</span>
          <input
            autoFocus
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') void handleSave(); }}
            maxLength={90}
            placeholder="Filme ou Sereia temporada 1 episódio 1"
            className="w-full rounded-2xl bg-black/25 border border-[var(--yc-border)] px-3.5 py-3 text-[15px] text-[var(--yc-text)] outline-none focus:border-violet-400"
          />
        </label>
        <div className="flex gap-2" role="group" aria-label="Filme ou série">
          {([['movie', 'Filme'], ['series', 'Série']] as Array<[MediaKind, string]>).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setKind(value)}
              className={`h-10 flex-1 rounded-full text-[13.5px] font-semibold transition ${kind === value ? 'bg-white text-black' : 'yc-surface text-[var(--yc-text)]'}`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <div className="w-[54px] shrink-0 overflow-hidden rounded-xl border border-[var(--yc-border)]">
            <VideoPoster src={posterLink.trim() || poster || item.posterUrl} title={title || item.title} aspect="poster" disableWebPoster customPoster={Boolean(posterLink.trim() || poster)} className="w-full" />
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => fileRef.current?.click()} className="inline-flex h-9 items-center gap-1.5 rounded-full yc-surface px-3.5 text-[12.5px] font-medium text-[var(--yc-text)]">
              <ImagePlus className="h-4 w-4" /> Galeria
            </button>
            {(poster || posterLink) && (
              <button type="button" onClick={() => { setPoster(''); setPosterLink(''); }} className="inline-flex h-9 items-center gap-1.5 rounded-full yc-surface px-3.5 text-[12.5px] font-medium text-[var(--yc-text)]">
                <Trash2 className="h-4 w-4" /> Remover capa
              </button>
            )}
          </div>
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(event) => void handleGallery(event.target.files?.[0])} />
        </div>
        <label className="block space-y-1.5">
          <span className="text-[12px] yc-muted">Link da capa</span>
          <input
            value={posterLink}
            onChange={(event) => setPosterLink(event.target.value)}
            inputMode="url"
            placeholder="https://"
            className="w-full rounded-2xl bg-black/25 border border-[var(--yc-border)] px-3.5 py-2.5 text-[14px] text-[var(--yc-text)] outline-none focus:border-violet-400"
          />
        </label>
        {error && <p className="text-[12.5px] text-red-300">{error}</p>}
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className="h-11 flex-1 rounded-full yc-surface text-[14px] font-medium text-[var(--yc-text)]">Cancelar</button>
          <button type="button" disabled={saving} onClick={() => void handleSave()} className="h-11 flex-1 rounded-full bg-white text-[14px] font-semibold text-black disabled:opacity-60">
            {saving ? 'Salvando' : 'Salvar'}
          </button>
        </div>
      </section>
    </div>
  );
};
