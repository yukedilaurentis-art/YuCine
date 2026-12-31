import React, { useEffect, useRef, useState } from 'react';
import { isSafeMediaUrl, posterGradientFor } from '../lib/format';
import { getCachedMediaToken, refreshMediaToken, withFreshMediaToken } from '../lib/api';
import { cleanPosterSearchTitle, fetchWebPoster, getCachedWebPoster } from '../lib/webPoster';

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
  customPoster?: boolean;
  // Episodio: nada de capa automatica propria. Mostra a capa normal que
  // veio no item (a mesma capa da serie em todos os episodios).
  disableWebPoster?: boolean;
  // Home/busca/catálogo: só capa oficial do catálogo, capa manual ou
  // capa automática estrita. Miniatura da fonte não aparece; sem capa
  // confiável fica o degradê com o título.
  officialPosterOnly?: boolean;
  // O link direto que veio no item já é a capa oficial do catálogo.
  directPosterIsOfficial?: boolean;
}

// Capa NUNCA vazia: embaixo sempre existe fundo bonito com o titulo.
// Capa ja carregada fica guardada em memoria (blob) pela sessao inteira:
// sair da Home e voltar mostra a mesma capa na hora, sem baixar de novo,
// mesmo se a tela remontar ou o token da URL mudar.
const blobCache = new Map<string, string>();
const blobInFlight = new Map<string, Promise<string>>();
const BLOB_CACHE_MAX = 600;
const RETRY_DELAYS_MS = [600, 1400, 3000, 6000, 12000, 25000];

function normalizeKey(url?: string): string {
  if (!url) return '';
  // URL da nossa API: token muda, capa e a mesma. Externa: URL inteira.
  return url.startsWith('/api/') || url.includes('/api/telegram/') || url.includes('/api/drive/')
    ? url.split('?')[0]
    : url;
}

function isSameOrigin(url: string): boolean {
  return url.startsWith('/') || url.startsWith(window.location.origin);
}

function loadPosterBlob(url: string, key: string): Promise<string> {
  const cached = blobCache.get(key);
  if (cached) return Promise.resolve(cached);
  const existing = blobInFlight.get(key);
  if (existing) return existing;
  const promise = (async (): Promise<string> => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`poster ${res.status}`);
    const blob = await res.blob();
    if (!blob.size || (blob.type && !blob.type.startsWith('image/'))) throw new Error('poster invalido');
    const objectUrl = URL.createObjectURL(blob);
    if (blobCache.size >= BLOB_CACHE_MAX) {
      const oldest = blobCache.keys().next().value;
      if (oldest) blobCache.delete(oldest); // sem revogar: pode estar na tela
    }
    blobCache.set(key, objectUrl);
    return objectUrl;
  })().finally(() => blobInFlight.delete(key));
  blobInFlight.set(key, promise);
  return promise;
}

const nearBlackCache = new Map<string, boolean>();
function isNearBlack(img: HTMLImageElement): boolean {
  const key = img.currentSrc || img.src;
  const cached = nearBlackCache.get(key);
  if (cached !== undefined) return cached;
  let result = false;
  try {
    if (!img.naturalWidth) result = true;
    else {
      const canvas = document.createElement('canvas');
      canvas.width = 16; canvas.height = 16;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0, 16, 16);
        const px = ctx.getImageData(0, 0, 16, 16).data;
        let sum = 0; let max = 0;
        for (let i = 0; i < px.length; i += 4) {
          const lum = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
          sum += lum; if (lum > max) max = lum;
        }
        result = sum / (px.length / 4) < 7 && max < 24;
      }
    }
  } catch { result = false; }
  if (nearBlackCache.size > 800) nearBlackCache.clear();
  nearBlackCache.set(key, result);
  return result;
}

export const VideoPoster: React.FC<VideoPosterProps> = React.memo(({
  src,
  title,
  channelName,
  year,
  aspect = 'video',
  className = '',
  priority = false,
  preferWebPoster = false,
  webPosterTitle,
  customPoster = false,
  disableWebPoster = false,
  officialPosterOnly = false,
  directPosterIsOfficial = false,
}) => {
  const srcKey = normalizeKey(src);
  const searchTitle = webPosterTitle || title;
  // Capa que ja veio pronta por link (catalogo/manual): nao pesquisa
  // outra por cima. Era isso que trocava a capa do Merlin ao entrar.
  const hasDirectCover = /^https?:\/\//i.test(src || '')
    && (!officialPosterOnly || directPosterIsOfficial || customPoster);
  const cachedWeb = disableWebPoster || hasDirectCover || customPoster || src?.startsWith('data:image/') || src?.startsWith('blob:') ? '' : getCachedWebPoster(searchTitle, year, preferWebPoster);

  const directSrc = src && (src.startsWith('data:image/') || src.startsWith('blob:')) ? src : '';
  const [tgSrc, setTgSrc] = useState<string>(() => directSrc || blobCache.get(srcKey) || (hasDirectCover ? src || '' : ''));
  const [tgLoaded, setTgLoaded] = useState<boolean>(() => Boolean(directSrc || blobCache.get(srcKey)));
  const [webPoster, setWebPoster] = useState<string>(cachedWeb);
  const [webSrc, setWebSrc] = useState<string>(() => (cachedWeb ? blobCache.get(cachedWeb) || cachedWeb : ''));
  const [webLoaded, setWebLoaded] = useState<boolean>(false);
  const [webResolved, setWebResolved] = useState<boolean>(Boolean(cachedWeb));
  const [webWanted, setWebWanted] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [nearViewport, setNearViewport] = useState(priority);
  const [exhausted, setExhausted] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const attemptsRef = useRef(0);
  const timersRef = useRef<number[]>([]);
  const mountedRef = useRef(true);
  const lastKeyRef = useRef(srcKey);
  const webTitleKey = `${preferWebPoster ? 'series' : 'movie'}:${searchTitle}:${year || ''}:${officialPosterOnly ? 'oficial' : 'normal'}:${directPosterIsOfficial ? 'catalogo' : ''}`;
  const lastWebTitleRef = useRef(webTitleKey);

  useEffect(() => {
    if (priority || nearViewport) return;
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') { setNearViewport(true); return; }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setNearViewport(true);
        observer.disconnect();
      }
    }, { rootMargin: '700px 400px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [priority, nearViewport]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      timersRef.current.forEach((t) => window.clearTimeout(t));
      timersRef.current = [];
    };
  }, []);

  useEffect(() => {
    if (lastKeyRef.current === srcKey) return;
    lastKeyRef.current = srcKey;
    attemptsRef.current = 0;
    timersRef.current.forEach((t) => window.clearTimeout(t));
    timersRef.current = [];
    setExhausted(false);
    setAttempt(0);
    const cached = directSrc || blobCache.get(srcKey) || (hasDirectCover ? src || '' : '');
    setTgSrc(cached);
    setTgLoaded(Boolean(directSrc || blobCache.get(srcKey)));
  }, [srcKey]);

  useEffect(() => {
    if (lastWebTitleRef.current === webTitleKey) return;
    lastWebTitleRef.current = webTitleKey;
    const cached = disableWebPoster || hasDirectCover || customPoster || src?.startsWith('data:image/') || src?.startsWith('blob:') ? '' : getCachedWebPoster(searchTitle, year, preferWebPoster);
    setWebPoster(cached);
    setWebSrc(cached ? blobCache.get(cached) || cached : '');
    setWebLoaded(false);
    setWebResolved(Boolean(cached));
    setWebWanted(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [webTitleKey]);

  const scheduleRetry = () => {
    if (!src) { setExhausted(true); return; }
    if (attemptsRef.current >= 1) setWebWanted(true);
    if (attemptsRef.current >= RETRY_DELAYS_MS.length) {
      setExhausted(true);
      let hash = 0;
      for (let i = 0; i < srcKey.length; i++) hash = (hash * 31 + srcKey.charCodeAt(i)) | 0;
      const timer = window.setTimeout(() => {
        if (!mountedRef.current) return;
        attemptsRef.current = 0;
        setExhausted(false);
        void refreshMediaToken(true).then(() => {
          if (mountedRef.current) setAttempt((a) => a + 1);
        });
      }, 45000 + (Math.abs(hash) % 30000));
      timersRef.current.push(timer);
      return;
    }
    const delay = RETRY_DELAYS_MS[attemptsRef.current];
    attemptsRef.current += 1;
    const currentAttempt = attemptsRef.current;
    const timer = window.setTimeout(() => {
      if (!mountedRef.current) return;
      void refreshMediaToken(currentAttempt > 1).then(() => {
        if (mountedRef.current) setAttempt((a) => a + 1);
      });
    }, delay);
    timersRef.current.push(timer);
  };
  const scheduleRetryRef = useRef(scheduleRetry);
  scheduleRetryRef.current = scheduleRetry;

  // Capa da internet: serie busca ja na abertura; filme so sem capa da
  // fonte ou depois de falha dela.
  useEffect(() => {
    if (!nearViewport) return;
    if (disableWebPoster || hasDirectCover) { setWebPoster(''); setWebSrc(''); setWebLoaded(false); setWebResolved(true); return; }
    if (webPoster) { setWebResolved(true); return; }
    if (directSrc || customPoster) { setWebResolved(true); return; }
    const cleanTitle = cleanPosterSearchTitle(searchTitle || '');
    if (cleanTitle.length < 2) { setWebResolved(true); return; }
    let active = true;
    void fetchWebPoster(cleanTitle, year, preferWebPoster, priority ? 10 : 0).then((art) => {
      if (!active) return;
      if (art) setWebPoster(art);
      setWebResolved(true);
    });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nearViewport, webWanted, webPoster, tgLoaded, preferWebPoster, webTitleKey]);

  // Baixa a capa da internet uma vez e guarda o blob: voltar a tela nao
  // baixa de novo. Externa sem CORS cai para a URL direta (img exibe igual).
  useEffect(() => {
    if (!webPoster) return;
    // URL direta na img: o navegador só baixa perto da tela (lazy) e o
    // cache do aparelho guarda para a próxima abertura. Baixar blob de
    // todas as capas fora da tela era o que travava a abertura.
    setWebSrc(blobCache.get(webPoster) || webPoster);
  }, [webPoster]);

  // Miniatura da fonte. Serie com capa da internet nao baixa a miniatura
  // junto (disputava banda e atrasava as duas): so busca se a capa da
  // internet nao vier, ou demorar mais de 1,2s.
  const [tgDelayPassed, setTgDelayPassed] = useState(false);
  useEffect(() => {
    setTgDelayPassed(false);
    if (webPoster || directSrc || customPoster) { setTgDelayPassed(true); return; }
    const timer = window.setTimeout(() => setTgDelayPassed(true), 700);
    return () => window.clearTimeout(timer);
  }, [preferWebPoster, webPoster, srcKey]);

  const tgWanted = webResolved && !webPoster || tgDelayPassed;
  useEffect(() => {
    if (!nearViewport || !src || directSrc || hasDirectCover || !isSafeMediaUrl(src) || exhausted || !tgWanted) return;
    if (officialPosterOnly && !directPosterIsOfficial && !customPoster) return;
    const cached = blobCache.get(srcKey);
    if (cached) { setTgSrc(cached); setTgLoaded(true); return; }
    let active = true;
    const base = withFreshMediaToken(src, getCachedMediaToken());
    const url = attempt ? `${base}${base.includes('?') ? '&' : '?'}r=${attempt}` : base;
    loadPosterBlob(url, srcKey)
      .then((objectUrl) => { if (active) { setTgSrc(objectUrl); setTgLoaded(true); } })
      .catch(() => {
        if (!active) return;
        if (!isSameOrigin(url)) { setTgSrc(url); return; } // img direta decide
        scheduleRetryRef.current();
      });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nearViewport, srcKey, attempt, exhausted, tgWanted]);

  const aspectClass = aspect === 'hero'
    ? 'aspect-[16/10]'
    : aspect === 'video'
      ? 'aspect-video'
      : aspect === 'square'
        ? 'aspect-square'
        : 'aspect-[3/4]';
  const fallbackTitle = (title || channelName || 'YuCine').trim();
  const initial = fallbackTitle.replace(/^[^A-Za-zÀ-ÿ0-9]+/, '').charAt(0).toUpperCase() || 'Y';
  const showWeb = Boolean(webSrc);
  const showTg = Boolean(tgSrc) && !webLoaded && (!officialPosterOnly || directPosterIsOfficial || customPoster);

  return (
    <div
      ref={rootRef}
      className={`relative overflow-hidden ${aspectClass} ${className}`}
      style={{ background: posterGradientFor(fallbackTitle) }}
    >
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

      {showWeb && (
        <img
          src={webSrc}
          alt={title}
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : 'auto'}
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={(e) => {
            if (isNearBlack(e.currentTarget)) {
              blobCache.delete(webPoster);
              setWebPoster(''); setWebSrc(''); setWebLoaded(false); setWebResolved(true);
              return;
            }
            setWebLoaded(true);
          }}
          onError={() => {
            blobCache.delete(webPoster);
            setWebPoster(''); setWebSrc(''); setWebLoaded(false); setWebResolved(true);
          }}
          className={`absolute inset-0 h-full w-full object-cover 'z-10' ${
            webLoaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}

      {showTg && (
        <img
          src={tgSrc}
          alt={title}
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : 'auto'}
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={(e) => {
            if (isNearBlack(e.currentTarget)) {
              blobCache.delete(srcKey);
              setTgSrc(''); setTgLoaded(false);
              scheduleRetryRef.current();
              return;
            }
            setTgLoaded(true);
          }}
          onError={() => {
            blobCache.delete(srcKey);
            setTgSrc(''); setTgLoaded(false);
            if (!hasDirectCover) scheduleRetryRef.current();
          }}
          className={`absolute inset-0 h-full w-full object-cover ${tgLoaded ? 'opacity-100' : 'opacity-0'}`}
        />
      )}
    </div>
  );
});
