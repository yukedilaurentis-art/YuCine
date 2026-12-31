import React, { useEffect, useRef, useState } from 'react';
import { isSafeMediaUrl, posterGradientFor } from '../lib/format';
import { getCachedMediaToken, refreshMediaToken, withFreshMediaToken } from '../lib/api';

interface VideoPosterProps {
  src?: string;
  title: string;
  channelName?: string;
  year?: string;
  aspect?: 'video' | 'poster' | 'hero' | 'square';
  className?: string;
  priority?: boolean;
}

// Cache da sessao: capa que ja carregou aparece na hora, sem piscar, mesmo
// se o token mt da URL mudar ou o card remontar em outra fileira.
const loadedKeys = new Set<string>();
const failedAt = new Map<string, number>();
const webPosterCache = new Map<string, Promise<string>>();
const FAIL_COOLDOWN_MS = 30 * 1000;

function normalizeKey(url?: string): string {
  if (!url) return '';
  return url.split('?')[0];
}

function fetchWebPoster(cleanTitle: string, year?: string): Promise<string> {
  const cacheKey = `yucine-poster:${cleanTitle.toLowerCase()}|${year || ''}`;
  const existing = webPosterCache.get(cacheKey);
  if (existing) return existing;
  const promise = (async (): Promise<string> => {
    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached && cached !== '-') return cached;
      if (cached === '-') localStorage.removeItem(cacheKey);
    } catch { /* sem cache */ }
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 2500);
    try {
      const term = encodeURIComponent(year ? `${cleanTitle} ${year}` : cleanTitle);
      const res = await fetch(
        `https://itunes.apple.com/search?term=${term}&media=movie&entity=movie,tvSeason&limit=5&country=BR`,
        { signal: ctrl.signal }
      );
      if (!res.ok) return '';
      const data = (await res.json()) as { results?: Array<{ artworkUrl100?: string; releaseDate?: string }> };
      const results = data.results || [];
      const match = (year && results.find((x) => x.releaseDate?.startsWith(year))) || results[0];
      const art = match?.artworkUrl100?.replace('100x100', '600x600') || '';
      if (art) {
        try { localStorage.setItem(cacheKey, art); } catch { /* ignore */ }
      }
      return art;
    } catch {
      return '';
    } finally {
      window.clearTimeout(timer);
    }
  })();
  webPosterCache.set(cacheKey, promise);
  // Falha nao fica guardada: depois do cooldown pode tentar de novo.
  void promise.then((art) => {
    if (!art) window.setTimeout(() => webPosterCache.delete(cacheKey), FAIL_COOLDOWN_MS);
  });
  return promise;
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
  const srcKey = normalizeKey(src);
  const [displaySrc, setDisplaySrc] = useState<string>(() =>
    src && isSafeMediaUrl(src) ? withFreshMediaToken(src, getCachedMediaToken()) : ''
  );
  const [loaded, setLoaded] = useState<boolean>(() => loadedKeys.has(srcKey));
  const [webPoster, setWebPoster] = useState('');
  const retriedRef = useRef(false);
  const attemptsRef = useRef(0);
  const lastKeyRef = useRef(srcKey);

  // So troca a imagem quando a capa muda de verdade (token novo nao conta).
  // A capa anterior fica visivel ate a nova carregar: nada de piscar.
  useEffect(() => {
    if (lastKeyRef.current === srcKey) return;
    lastKeyRef.current = srcKey;
    retriedRef.current = false;
    attemptsRef.current = 0;
    setExhausted(false);
    setWebPoster('');
    if (src && isSafeMediaUrl(src)) {
      setDisplaySrc(withFreshMediaToken(src, getCachedMediaToken()));
      setLoaded(loadedKeys.has(srcKey));
    } else {
      setDisplaySrc('');
      setLoaded(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [srcKey]);

  const [exhausted, setExhausted] = useState(false);
  const showSrc = displaySrc && !exhausted ? displaySrc : '';
  const effectiveSrc = showSrc || webPoster;

  // Sem capa do Telegram (ou ela falhou): busca rapida por titulo+ano,
  // uma vez por titulo, com cache. Se nada vier, gradiente com titulo.
  useEffect(() => {
    if (showSrc || webPoster || !title.trim()) return;
    const cleanTitle = title.replace(/\(\d{4}\)/g, '').replace(/\b(dublado|legendado)\b/gi, '').trim();
    if (cleanTitle.length < 2) return;
    let active = true;
    void fetchWebPoster(cleanTitle, year).then((art) => {
      if (active && art) setWebPoster(art);
    });
    return () => { active = false; };
  }, [showSrc, webPoster, title, year]);

  const handleError = () => {
    if (effectiveSrc === webPoster && webPoster) { setWebPoster(''); return; }
    // Capas da home falhavam em tempestade e ficavam bloqueadas 5 min.
    // Agora tenta de novo com espera crescente, token novo e cache-bust,
    // igual a busca (que carrega depois, com o servidor ja aquecido).
    if (src && attemptsRef.current < 4) {
      attemptsRef.current += 1;
      const attempt = attemptsRef.current;
      window.setTimeout(() => {
        void refreshMediaToken(attempt > 1).then((token) => {
          const base = withFreshMediaToken(src, token || getCachedMediaToken());
          setDisplaySrc(`${base}${base.includes('?') ? '&' : '?'}r=${attempt}`);
        });
      }, 700 * attempt * attempt);
      return;
    }
    if (srcKey) failedAt.delete(srcKey);
    setExhausted(true);
  };

  const aspectClass = aspect === 'hero' ? 'aspect-[16/10]' : 'aspect-[3/4]';
  const showFallback = aspect !== 'hero' && (!effectiveSrc || !loaded); // destaque: nunca titulo pequeno repetido

  return (
    <div
      className={`relative overflow-hidden ${aspectClass} ${className}`}
      style={{ background: posterGradientFor(title || channelName || 'yucine') }}
    >
      {showFallback && (
        <div className="absolute inset-0 flex flex-col justify-end p-3 select-none">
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

      {effectiveSrc && (
        <img
          src={effectiveSrc}
          alt={title}
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : 'auto'}
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={(e) => {
            // Miniatura preta do Telegram nao conta como capa.
            if (!loadedKeys.has(srcKey) && effectiveSrc !== webPoster) {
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
                  if (sum / (px.length / 4) < 7 && max < 24) {
                    handleError();
                    return;
                  }
                }
              } catch { /* imagem externa sem leitura: mantem */ }
            }
            if (srcKey && effectiveSrc !== webPoster) { loadedKeys.add(srcKey); failedAt.delete(srcKey); }
            setLoaded(true);
          }}
          onError={handleError}
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-200 ${
            loaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
    </div>
  );
};
