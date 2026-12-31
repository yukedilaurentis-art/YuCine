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
  // Card de serie: capa real da serie na internet tem preferencia sobre a
  // miniatura do episodio; a miniatura fica como reserva embaixo.
  preferWebPoster?: boolean;
  webPosterTitle?: string;
}

// Capa NUNCA vazia: embaixo de tudo sempre existe um fundo bonito com o
// titulo. A imagem (Telegram/Drive ou internet) so aparece por cima quando
// carrega de verdade; se falhar, o fundo continua visivel e tenta de novo
// com esperas cada vez maiores, passando do tempo em que o servidor lembra
// a falha, ate a capa entrar.
const loadedKeys = new Set<string>();
const webPosterCache = new Map<string, Promise<string>>();
const FAIL_COOLDOWN_MS = 30 * 1000;
const RETRY_DELAYS_MS = [600, 1400, 3000, 6000, 12000, 25000];

function normalizeKey(url?: string): string {
  if (!url) return '';
  return url.split('?')[0];
}

function cleanForSearch(title: string): string {
  return title
    .replace(/[._]+/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(dublado|legendado|dual|audio|dub|leg|nacional|pt-?br|hd|fullhd|1080p|720p|480p|4k|web-?dl|bluray|remux|x264|x265|hevc|completo|completa)\b/gi, ' ')
    .replace(/\b(temporada|temp|season|episodio|episódio|ep|capitulo|capítulo|cap|parte|part)\s*\d+\b/gi, ' ')
    .replace(/\bS\d{1,2}E\d{1,3}\b/gi, ' ')
    .replace(/\b\d{1,2}\s*x\s*\d{1,4}\b/gi, ' ')
    .replace(/\b(?:t|s)\d{1,2}\s*(?:ep|e)\d{1,4}\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeForMatch(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

function titleMatchScore(candidate: string, wanted: string): number {
  const c = normalizeForMatch(candidate);
  const w = normalizeForMatch(wanted);
  if (!c || !w) return 0;
  if (c === w) return 100;
  if (c.startsWith(`${w} `) || w.startsWith(`${c} `)) return 80;
  if (c.includes(w) || w.includes(c)) return 60;
  const cWords = new Set(c.split(' '));
  const hits = w.split(' ').filter((word) => word.length > 2 && cWords.has(word)).length;
  return hits ? Math.round((hits / Math.max(1, w.split(' ').length)) * 50) : 0;
}

async function fetchJson(url: string, timeoutMs = 3500): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

// Capa real de serie: TVmaze (gratis, sem chave) tem o poster oficial.
async function searchTvMaze(term: string, year?: string): Promise<string> {
  const data = await fetchJson(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(term)}`) as
    Array<{ score?: number; show?: { name?: string; premiered?: string; image?: { original?: string; medium?: string } } }> | null;
  if (!Array.isArray(data)) return '';
  let best = '';
  let bestScore = 0;
  for (const entry of data) {
    const show = entry.show;
    const image = show?.image?.original || show?.image?.medium || '';
    if (!show?.name || !image) continue;
    let score = titleMatchScore(show.name, term);
    if (year && show.premiered?.startsWith(year)) score += 15;
    if (score > bestScore) { bestScore = score; best = image; }
  }
  return bestScore >= 50 ? best : '';
}

async function searchItunes(term: string, year: string | undefined, series: boolean): Promise<string> {
  const params = series
    ? 'media=tvShow&entity=tvSeason&limit=8&country=BR'
    : 'media=movie&entity=movie,tvSeason&limit=6&country=BR';
  const data = await fetchJson(
    `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&${params}`
  ) as { results?: Array<{ artworkUrl100?: string; releaseDate?: string; collectionName?: string; trackName?: string }> } | null;
  const results = data?.results || [];
  let best = '';
  let bestScore = 0;
  for (const result of results) {
    if (!result.artworkUrl100) continue;
    let score = Math.max(
      titleMatchScore(result.collectionName || '', term),
      titleMatchScore(result.trackName || '', term)
    );
    if (year && result.releaseDate?.startsWith(year)) score += 15;
    if (score > bestScore) {
      bestScore = score;
      best = result.artworkUrl100.replace('100x100', '600x600');
    }
  }
  // Serie: so aceita capa com nome batendo, para nao trocar a capa por
  // outra serie parecida. Filme mantem o comportamento anterior.
  if (series && bestScore < 50) return '';
  return best || results[0]?.artworkUrl100?.replace('100x100', '600x600') || '';
}

function fetchWebPoster(cleanTitle: string, year?: string, series = false): Promise<string> {
  const cacheKey = series
    ? `yucine-series-poster:v3:${cleanTitle.toLowerCase()}|${year || ''}`
    : `yucine-poster:${cleanTitle.toLowerCase()}|${year || ''}`;
  const existing = webPosterCache.get(cacheKey);
  if (existing) return existing;
  const promise = (async (): Promise<string> => {
    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached && cached !== '-') return cached;
      if (cached === '-') localStorage.removeItem(cacheKey);
    } catch { /* sem cache */ }
    // Tenta titulo+ano, depois so titulo, depois a parte antes de ':'/'-'.
    const terms = [
      year ? `${cleanTitle} ${year}` : cleanTitle,
      cleanTitle,
      cleanTitle.split(/[:\-–—]/)[0].trim(),
    ].filter((t, i, arr) => t.length >= 2 && arr.indexOf(t) === i);
    for (const term of terms) {
      const art = series
        ? (await searchTvMaze(term, year)) || (await searchItunes(term, year, true))
        : await searchItunes(term, year, false);
      if (art) {
        try { localStorage.setItem(cacheKey, art); } catch { /* ignore */ }
        return art;
      }
    }
    return '';
  })();
  webPosterCache.set(cacheKey, promise);
  // Falha nao fica guardada para sempre: depois do cooldown tenta de novo.
  void promise.then((art) => {
    if (!art) window.setTimeout(() => webPosterCache.delete(cacheKey), FAIL_COOLDOWN_MS);
  });
  return promise;
}

function isNearBlack(img: HTMLImageElement): boolean {
  try {
    if (!img.naturalWidth) return true;
    const canvas = document.createElement('canvas');
    canvas.width = 16; canvas.height = 16;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    ctx.drawImage(img, 0, 0, 16, 16);
    const px = ctx.getImageData(0, 0, 16, 16).data;
    let sum = 0; let max = 0;
    for (let i = 0; i < px.length; i += 4) {
      const lum = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      sum += lum; if (lum > max) max = lum;
    }
    return sum / (px.length / 4) < 7 && max < 24;
  } catch {
    return false; // imagem externa sem leitura: mantem
  }
}

export const VideoPoster: React.FC<VideoPosterProps> = ({
  src,
  title,
  channelName,
  year,
  aspect = 'video',
  className = '',
  priority = false,
  preferWebPoster = false,
  webPosterTitle,
}) => {
  const srcKey = normalizeKey(src);
  const [displaySrc, setDisplaySrc] = useState<string>(() =>
    src && isSafeMediaUrl(src) ? withFreshMediaToken(src, getCachedMediaToken()) : ''
  );
  // Qual URL carregou de verdade (token novo nao conta como carregada).
  const [loadedSrc, setLoadedSrc] = useState<string>(() =>
    srcKey && loadedKeys.has(srcKey) && src && isSafeMediaUrl(src)
      ? withFreshMediaToken(src, getCachedMediaToken())
      : ''
  );
  const [webPoster, setWebPoster] = useState('');
  const [webLoaded, setWebLoaded] = useState(false);
  const [webWanted, setWebWanted] = useState(false);
  const [exhausted, setExhausted] = useState(false);
  const attemptsRef = useRef(0);
  const timersRef = useRef<number[]>([]);
  const lastKeyRef = useRef(srcKey);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      timersRef.current.forEach((t) => window.clearTimeout(t));
      timersRef.current = [];
    };
  }, []);

  // So troca quando a capa muda de verdade. O fundo bonito fica sempre
  // embaixo, entao trocar/falhar nunca deixa o card vazio.
  useEffect(() => {
    if (lastKeyRef.current === srcKey) return;
    lastKeyRef.current = srcKey;
    attemptsRef.current = 0;
    timersRef.current.forEach((t) => window.clearTimeout(t));
    timersRef.current = [];
    setExhausted(false);
    setWebPoster('');
    setWebLoaded(false);
    setWebWanted(false);
    if (src && isSafeMediaUrl(src)) {
      const fresh = withFreshMediaToken(src, getCachedMediaToken());
      setDisplaySrc(fresh);
      setLoadedSrc(loadedKeys.has(srcKey) ? fresh : '');
    } else {
      setDisplaySrc('');
      setLoadedSrc('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [srcKey]);

  const tgLoaded = Boolean(displaySrc) && loadedSrc === displaySrc;
  const webTitleKey = `${preferWebPoster ? 'series' : 'movie'}:${webPosterTitle || title}:${year || ''}`;
  const lastWebTitleRef = useRef(webTitleKey);
  useEffect(() => {
    if (lastWebTitleRef.current === webTitleKey) return;
    lastWebTitleRef.current = webTitleKey;
    setWebPoster('');
    setWebLoaded(false);
  }, [webTitleKey]);

  // Capa da internet: entra quando nao ha capa da fonte, ou depois de
  // 2 falhas dela (sem esperar esgotar todas as tentativas).
  useEffect(() => {
    // Serie: busca a capa real ja na abertura, sem esperar a miniatura falhar.
    if (webPoster || (tgLoaded && !preferWebPoster)) return;
    if (!preferWebPoster && !webWanted && displaySrc) return;
    const searchTitle = webPosterTitle || title;
    if (!searchTitle.trim()) return;
    const cleanTitle = cleanForSearch(searchTitle);
    if (cleanTitle.length < 2) return;
    let active = true;
    void fetchWebPoster(cleanTitle, year, preferWebPoster).then((art) => {
      if (active && art) setWebPoster(art);
    });
    return () => { active = false; };
  }, [webWanted, displaySrc, webPoster, tgLoaded, title, webPosterTitle, preferWebPoster, year]);

  const scheduleRetry = () => {
    if (!src) { setExhausted(true); return; }
    if (attemptsRef.current >= 1) setWebWanted(true);
    if (attemptsRef.current >= RETRY_DELAYS_MS.length) {
      // Esgotou a rodada: fundo/internet ficam, e bem depois tenta outra
      // rodada (com variacao por capa para nao sincronizar todo mundo).
      setExhausted(true);
      let hash = 0;
      for (let i = 0; i < srcKey.length; i++) hash = (hash * 31 + srcKey.charCodeAt(i)) | 0;
      const timer = window.setTimeout(() => {
        if (!mountedRef.current) return;
        attemptsRef.current = 0;
        setExhausted(false);
        void refreshMediaToken(true).then((token) => {
          if (!mountedRef.current) return;
          const base = withFreshMediaToken(src, token || getCachedMediaToken());
          setDisplaySrc(`${base}${base.includes('?') ? '&' : '?'}r=${Date.now()}`);
        });
      }, 45000 + (Math.abs(hash) % 30000));
      timersRef.current.push(timer);
      return;
    }
    const delay = RETRY_DELAYS_MS[attemptsRef.current];
    attemptsRef.current += 1;
    const attempt = attemptsRef.current;
    const timer = window.setTimeout(() => {
      if (!mountedRef.current) return;
      void refreshMediaToken(attempt > 1).then((token) => {
        if (!mountedRef.current) return;
        const base = withFreshMediaToken(src, token || getCachedMediaToken());
        setDisplaySrc(`${base}${base.includes('?') ? '&' : '?'}r=${attempt}`);
      });
    }, delay);
    timersRef.current.push(timer);
  };

  const handleTgError = () => {
    setLoadedSrc('');
    if (srcKey) loadedKeys.delete(srcKey);
    scheduleRetry();
  };

  const aspectClass = aspect === 'hero' ? 'aspect-[16/10]' : 'aspect-[3/4]';
  const fallbackTitle = (title || channelName || 'YuCine').trim();
  const initial = fallbackTitle.replace(/^[^A-Za-zÀ-ÿ0-9]+/, '').charAt(0).toUpperCase() || 'Y';

  return (
    <div
      className={`relative overflow-hidden ${aspectClass} ${className}`}
      style={{ background: posterGradientFor(fallbackTitle) }}
    >
      {/* Fundo sempre presente: gradiente bonito + inicial + titulo.
          Destaque (hero) nao repete o titulo pequeno, so o desenho. */}
      <div className="absolute inset-0 select-none" aria-hidden="true">
        <div
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(circle at 85% 8%, rgba(255,255,255,0.28), transparent 42%), radial-gradient(circle at 8% 92%, rgba(0,0,0,0.35), transparent 55%)',
          }}
        />
        <span className="absolute -right-1 -top-3 font-display text-[64px] font-bold leading-none text-white/15">
          {initial}
        </span>
        {aspect !== 'hero' && (
          <div className="absolute inset-x-0 bottom-0 p-2.5">
            <p className="font-display text-[13px] font-semibold leading-tight text-white line-clamp-3 drop-shadow sm:text-sm">
              {fallbackTitle}
            </p>
            {(channelName || year) && (
              <p className="mt-1 truncate text-[11px] text-white/75">
                {[channelName, year].filter(Boolean).join(' · ')}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Capa da internet por baixo da capa da fonte: a que carregar
          primeiro aparece; a da fonte, se entrar depois, cobre. */}
      {webPoster && (!tgLoaded || preferWebPoster) && (
        <img
          src={webPoster}
          alt={title}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={(e) => {
            if (isNearBlack(e.currentTarget)) { setWebPoster(''); setWebLoaded(false); return; }
            setWebLoaded(true);
          }}
          onError={() => { setWebPoster(''); setWebLoaded(false); }}
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-200 ${preferWebPoster ? 'z-10' : ''} ${
            webLoaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}

      {displaySrc && !exhausted && (
        <img
          src={displaySrc}
          alt={title}
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : 'auto'}
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={(e) => {
            if (isNearBlack(e.currentTarget)) { handleTgError(); return; }
            if (srcKey) loadedKeys.add(srcKey);
            setLoadedSrc(displaySrc);
          }}
          onError={handleTgError}
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-200 ${
            tgLoaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
    </div>
  );
};
