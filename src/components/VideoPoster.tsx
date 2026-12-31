import React, { useEffect, useState } from 'react';
import cinemaBackdrop from '../assets/images/yucine_cinema_backdrop_1798662223314.jpg';
import { isSafeMediaUrl, posterGradientFor } from '../lib/format';

interface VideoPosterProps {
  src?: string;
  title: string;
  channelName?: string;
  year?: string;
  aspect?: 'video' | 'poster' | 'hero' | 'square';
  className?: string;
  priority?: boolean;
}

export const VideoPoster: React.FC<VideoPosterProps> = ({
  src,
  title,
  channelName,
  year,
  aspect = 'video',
  className = '',
  priority = false,
}) => {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [webPoster, setWebPoster] = useState('');
  const [webFailed, setWebFailed] = useState(false);

  useEffect(() => {
    setLoaded(false);
    setFailed(false);
    setWebFailed(false);
  }, [src]);

  // Capa: foto/thumbnail do Telegram primeiro (src). Sem capa ou se falhar,
  // busca rapida por titulo+ano no iTunes (sem chave), com cache e timeout
  // curto. Se nada vier, fica o titulo bonito com gradiente, nunca preto.
  useEffect(() => {
    setWebPoster('');
    if ((src && isSafeMediaUrl(src) && !failed) || !title.trim()) return;
    const cleanTitle = title.replace(/\(\d{4}\)/g, '').replace(/\b(dublado|legendado)\b/gi, '').trim();
    if (cleanTitle.length < 2) return;
    const cacheKey = `yucine-poster:${cleanTitle.toLowerCase()}|${year || ''}`;
    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached) { if (cached !== '-') setWebPoster(cached); return; }
    } catch { /* sem cache */ }
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 2500);
    const term = encodeURIComponent(year ? `${cleanTitle} ${year}` : cleanTitle);
    fetch(`https://itunes.apple.com/search?term=${term}&media=movie&entity=movie,tvSeason&limit=5&country=BR`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const results: Array<{ artworkUrl100?: string; releaseDate?: string }> = data?.results || [];
        const match = (year && results.find((x) => x.releaseDate?.startsWith(year))) || results[0];
        const art = match?.artworkUrl100?.replace('100x100', '600x600') || '';
        try { localStorage.setItem(cacheKey, art || '-'); } catch { /* ignore */ }
        if (art) setWebPoster(art);
      })
      .catch(() => undefined)
      .finally(() => window.clearTimeout(timer));
    return () => { window.clearTimeout(timer); ctrl.abort(); };
  }, [src, failed, title, year]);

  const effectiveSrc = src && isSafeMediaUrl(src) && !failed ? src : webPoster && !webFailed ? webPoster : '';
  const usable = Boolean(effectiveSrc);
  // Todas as capas de fileiras/grades quadradas e do mesmo tamanho.
  const aspectClass = aspect === 'hero' ? 'aspect-[16/10]' : 'aspect-square';

  return (
    <div
      className={`relative overflow-hidden ${aspectClass} ${className}`}
      style={{ background: posterGradientFor(title || channelName || 'yucine') }}
    >
      {/* Always display crisp title backdrop while loading or when no external poster exists */}
      {(!usable || !loaded) && aspect !== 'hero' && (
        <div className="absolute inset-0 flex flex-col justify-end p-3 select-none">
          <img
            src={cinemaBackdrop}
            alt=""
            aria-hidden="true"
            className="absolute inset-0 h-full w-full object-cover opacity-35 mix-blend-screen"
          />
          <div className="relative z-10">
            <p className="font-display text-white font-semibold leading-tight line-clamp-2 text-[13px] sm:text-sm drop-shadow">
              {title}
            </p>
            {(channelName || year) && (
              <p className="mt-1 text-[11px] text-white/70 truncate">
                {[channelName, year].filter(Boolean).join(' · ')}
              </p>
            )}
          </div>
        </div>
      )}

      {usable && (
        <img
          src={effectiveSrc}
          alt={title}
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={(e) => {
            // Miniatura preta do Telegram nao conta como capa: troca pelo fallback.
            try {
              const img = e.currentTarget;
              const canvas = document.createElement('canvas');
              canvas.width = 16; canvas.height = 16;
              const ctx = canvas.getContext('2d');
              if (ctx && img.naturalWidth > 0) {
                ctx.drawImage(img, 0, 0, 16, 16);
                const px = ctx.getImageData(0, 0, 16, 16).data;
                let sum = 0; let max = 0;
                for (let i = 0; i < px.length; i += 4) {
                  const lum = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
                  sum += lum; if (lum > max) max = lum;
                }
                if (sum / (px.length / 4) < 14 && max < 42) {
                  if (effectiveSrc === src) setFailed(true); else setWebFailed(true);
                  return;
                }
              }
            } catch { /* imagem externa sem leitura: mantem */ }
            setLoaded(true);
          }}
          onError={() => { if (effectiveSrc === src) setFailed(true); else setWebFailed(true); }}
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${
            loaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
    </div>
  );
};
