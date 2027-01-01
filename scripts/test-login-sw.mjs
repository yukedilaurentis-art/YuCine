import assert from 'node:assert';
import fs from 'node:fs';

// Safari: "Response served by service worker has redirections" no login
// Google. O handler do Firebase Auth (/__/auth/handler) e navegacao no
// mesmo dominio; o SW nao pode responder por ele nem pelo fallback de SPA.
const vite = fs.readFileSync('vite.config.ts', 'utf8');

// navigateFallback fora de /api, /__/auth e /__/firebase
assert.match(vite, /navigateFallbackDenylist: \[\/\^\\\/api\\\//);
assert.match(vite, /\/\^\\\/__\\\/auth\\\//);
assert.match(vite, /\/\^\\\/__\\\/firebase\\\//);

// precache sem _worker.js (Cloudflare) e sem __/**
assert.match(vite, /globIgnores: \[[^\]]*'_worker\.js'/);
assert.match(vite, /globIgnores: \[[^\]]*'__\/\*\*'/);

// prefixo novo de precache + limpeza de precache antigo na ativacao,
// sem apagar dados (runtime caches/localStorage/IndexedDB/login)
assert.match(vite, /cacheId: 'yucine-login-sw'/);
assert.match(vite, /skipWaiting: true/);
assert.match(vite, /clientsClaim: true/);
assert.match(vite, /cleanupOutdatedCaches: true/);

// fetch/XHR de /__/auth e /__/firebase sempre rede (NetworkOnly);
// navegacao fica sem rota para o navegador tratar o redirect nativamente
assert.match(vite, /request\.mode !== 'navigate'/);
assert.match(vite, /\^\\\/__\\\/\(auth\|firebase\)\\\//);
assert.match(vite, /handler: 'NetworkOnly'/);

// update do PWA: apaga so precache antigo, nunca todos os caches,
// nunca unregister/storage
const pwa = fs.readFileSync('src/lib/pwaUpdate.ts', 'utf8');
assert.match(pwa, /updateViaCache: 'none'/);
assert.match(pwa, /k\.includes\('-precache-'\)/);
assert.doesNotMatch(pwa, /keys\.map\(\(k\) => caches\.delete\(k\)\)/);
assert.doesNotMatch(pwa, /unregister\(\)/);
assert.doesNotMatch(pwa, /localStorage\.clear|indexedDB\.deleteDatabase/);

// SW gerado (quando dist existe): denylist, NetworkOnly e precache limpo
if (fs.existsSync('dist/sw.js')) {
  const sw = fs.readFileSync('dist/sw.js', 'utf8');
  assert.match(sw, /denylist:\[\/\^\\\/api\\\//);
  assert.match(sw, /\/\^\\\/__\\\/auth\\\//);
  assert.match(sw, /\/\^\\\/__\\\/firebase\\\//);
  assert.match(sw, /NetworkOnly/);
  assert.match(sw, /yucine-login-sw/);
  assert.doesNotMatch(sw, /url:"_worker\.js"/);
  assert.doesNotMatch(sw, /url:"__\//);
  console.log('test-login-sw ok (config + dist/sw.js)');
} else {
  console.log('test-login-sw ok (config; dist/sw.js ausente, rode apos build)');
}
