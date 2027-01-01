// Atualizacao forcada do PWA: o iPhone segurava o bundle antigo (com o
// player antigo) porque o registro padrao so atualizava na proxima
// abertura e nunca recarregava. Aqui: registra com updateViaCache none,
// confere o index.html da rede, e se o bundle mudou limpa caches,
// atualiza o service worker e recarrega uma vez para o bundle novo.
let started = false;

function currentBundle(): string {
  return document.querySelector('script[src*="/assets/index-"]')?.getAttribute('src') || '';
}

function internalBrowserOpen(): boolean {
  return document.body.classList.contains('yc-internal-browser-open');
}

function videoPlaying(): boolean {
  return [...document.querySelectorAll('video')].some((v) => !v.paused && !v.ended && v.readyState > 2);
}

function reloadOnce(target: string) {
  try {
    const key = 'yucine-pwa-reloaded-for';
    if (sessionStorage.getItem(key) === target) return;
    sessionStorage.setItem(key, target);
  } catch { /* segue sem guarda */ }
  const go = () => window.location.reload();
  // Nunca recarrega com vídeo tocando nem com o navegador interno
  // aberto: recarregar no meio do login derruba a sessão do site.
  if (!videoPlaying() && !internalBrowserOpen()) { go(); return; }
  const timer = window.setInterval(() => {
    if (!videoPlaying() && !internalBrowserOpen()) { window.clearInterval(timer); go(); }
  }, 3000);
}

export function startPwaAutoUpdate() {
  if (started || !('serviceWorker' in navigator)) return;
  started = true;
  let registration: ServiceWorkerRegistration | null = null;
  let checking = false;
  let lastCheckAt = 0;

  const checkLatest = async (force = false) => {
    if (checking || document.visibilityState !== 'visible' || internalBrowserOpen()) return;
    if (!force && Date.now() - lastCheckAt < 5 * 60_000) return;
    lastCheckAt = Date.now();
    checking = true;
    try {
      await registration?.update().catch(() => undefined);
      const res = await fetch(`/index.html?yucine-check=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const html = await res.text();
      const latest = html.match(/\/assets\/index-[^"']+\.js/)?.[0] || '';
      const current = currentBundle();
      if (!latest || !current || latest === current) return;
      // Bundle novo publicado e esta tela ainda roda o antigo: limpa so
      // o precache antigo, atualiza o SW e recarrega para o novo. Caches
      // de runtime (capas/catalogo/fontes) e dados do aparelho
      // (localStorage/IndexedDB/login) ficam intactos: nada de
      // unregister nem de limpar storage.
      try {
        const keys = await caches.keys();
        await Promise.all(
          keys.filter((k) => k.includes('-precache-')).map((k) => caches.delete(k)),
        );
      } catch { /* ignore */ }
      await registration?.update().catch(() => undefined);
      reloadOnce(latest);
    } catch { /* offline: tenta de novo depois */ } finally {
      checking = false;
    }
  };

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    void checkLatest(true);
  });

  void navigator.serviceWorker
    .register('/sw.js', { scope: '/', updateViaCache: 'none' })
    .then((reg) => {
      registration = reg;
      void checkLatest();
    })
    .catch(() => undefined);

  const onVisible = () => { if (document.visibilityState === 'visible') void checkLatest(); };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', onVisible);
  window.addEventListener('pageshow', onVisible);
  window.addEventListener('online', onVisible);
  window.setInterval(() => void checkLatest(), 5 * 60_000);
}
