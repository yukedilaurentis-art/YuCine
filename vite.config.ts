import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: false, // registro proprio em src/lib/pwaUpdate.ts: forca update + reload
        includeAssets: [
          'apple-touch-icon.png',
          'favicon-32x32.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: '/',
          name: 'YuCine',
          short_name: 'YuCine',
          description: 'Player de vídeos dos seus canais do Telegram e obras em domínio público.',
          theme_color: '#050a18',
          background_color: '#050a18',
          display: 'standalone',
          orientation: 'portrait-primary',
          start_url: '/',
          scope: '/',
          lang: 'pt-BR',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          // Prefixo novo do precache: na ativacao, cleanupOutdatedCaches
          // apaga o precache antigo (prefixo workbox-precache-...) sem tocar
          // nos caches de runtime (capas/catalogo/fontes) nem em dados do
          // aparelho (localStorage/IndexedDB/login do Firebase).
          cacheId: 'yucine-login-sw',
          skipWaiting: true,
          clientsClaim: true,
          cleanupOutdatedCaches: true,
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,webp,jpg,woff,woff2}'],
          // Imagens pesadas nao usadas na abertura e copias duplicadas nao
          // entram no precache: instalar/atualizar fica bem mais leve e elas
          // baixam sob demanda se algum dia forem pedidas.
          // _worker.js e do Cloudflare (proxy /api e /__/auth), nao e asset
          // do navegador: fora do precache. __/** nunca entra no precache.
          globIgnores: ['assets/aistudio/**', 'src/assets/**', 'assets/hls-*.js', '_worker.js', '__/**'], // hls.js só baixa se tocar HLS fora do Safari
          // Login Google (Firebase Auth no mesmo dominio): /__/auth/handler
          // e navegacao de verdade (popup/redirect/iframe). Se o fallback
          // de SPA responder por ela, o Safari mostra "Response served by
          // service worker has redirections" e o login nao completa.
          navigateFallbackDenylist: [/^\/api\//, /^\/__\/auth\//, /^\/__\/firebase\//],
          runtimeCaching: [
            {
              // Fetch/XHR do Firebase Auth (ex.: /__/firebase/init.json)
              // sempre rede, nunca cache. Navegacao (mode navigate) fica
              // fora de proposito: sem rota casando, o navegador trata o
              // handler/redirect nativamente; responder navegacao via SW
              // com fetch que seguiu redirect e o que gera o erro do Safari.
              urlPattern: ({ url, request, sameOrigin }) =>
                sameOrigin &&
                request.mode !== 'navigate' &&
                /^\/__\/(auth|firebase)\//.test(url.pathname),
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              // Capa real da serie (TVmaze/iTunes): guardada no aparelho,
              // reabrir o app nao baixa de novo.
              urlPattern: /^https:\/\/(image\.tmdb\.org|static\.tvmaze\.com|is\d+-ssl\.mzstatic\.com|upload\.wikimedia\.org|commons\.wikimedia\.org|thumb\.wikimedia\.org)\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'yucine-web-posters-cache',
                expiration: { maxEntries: 1500, maxAgeSeconds: 60 * 60 * 24 * 60 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
            {
              urlPattern: /^https:\/\/raw\.githubusercontent\.com\/thesubtleties\/sbtlTV-tmdb-cache\/.*/i,
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'yucine-catalogo-cache',
                expiration: { maxEntries: 4, maxAgeSeconds: 60 * 60 * 24 * 7 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
            {
              urlPattern: /\/api\/(public\/poster|telegram\/poster|telegram\/channel-photo|drive\/poster)\//i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'yucine-posters-cache-v2',
                expiration: {
                  maxEntries: 900,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
                // Token mt muda na URL, mas a capa e a mesma: casa sem query.
                matchOptions: { ignoreSearch: true },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      hmr: false,
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
