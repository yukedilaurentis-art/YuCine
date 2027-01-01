// Performance/navegação/safe-area local.
// Rodar: npx tsx scripts/test-performance-navegacao.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { navHistoryDelta, navLayers, topNavLayer } from '../src/lib/navigationStack.ts';
import { linkCatalogItems } from '../src/lib/catalogLink.ts';
import { groupDuplicateVideos } from '../src/lib/dedupe.ts';
import { isWorkTitle } from '../shared/workFilter.ts';

let passed = 0;
const ok = (name) => { passed += 1; console.log(`ok - ${name}`); };

const base = {
  activeTab: 'home', profileSubpage: 'root', channel: false,
  settingsPage: null, webSource: false, catalog: false,
  playerExpanded: false, editing: false,
};
assert.deepEqual(navLayers(base), []);
const full = {
  activeTab: 'profile', profileSubpage: 'library', channel: true,
  settingsPage: 'sources', webSource: true,
  catalog: true, playerExpanded: true, editing: true,
};
assert.deepEqual(navLayers(full), [
  'tab:profile', 'profile-subpage:library', 'channel', 'settings',
  'settings-subpage:sources', 'websource', 'catalog', 'player', 'editing',
]);
assert.equal(topNavLayer(full), 'editing', 'topo edição');
assert.equal(navHistoryDelta([], ['tab:search']), 1, 'abrir empilha');
assert.equal(navHistoryDelta(['tab:search', 'catalog'], ['tab:search']), -1, 'voltar interno sincroniza');
assert.equal(navHistoryDelta(['catalog'], ['catalog']), 0, 'sem mudança sem history');
// Simula voltar do sistema: sempre fecha só o topo.
let layers = navLayers(full);
const closed = [];
while (layers.length) closed.push(layers.pop().split(':')[0]);
assert.deepEqual(closed, [
  'editing', 'player', 'catalog', 'websource', 'settings-subpage',
  'settings', 'channel', 'profile-subpage', 'tab',
]);
ok('voltar: uma camada por vez, topo primeiro');

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
assert.ok(css.includes('@media (display-mode: standalone)'), 'standalone media');
assert.ok(css.includes('html.yc-standalone'), 'standalone iOS class');
assert.ok(css.includes('--yc-safe-top: calc(env(safe-area-inset-top, 0px) + 18px)'), 'baixa só web app');
assert.ok(css.includes('.yc-player-top'), 'player safe top');
assert.ok(css.includes('content-visibility: auto'), 'cards fora da tela baratos');
const webSource = readFileSync(new URL('../src/components/WebSourceScreen.tsx', import.meta.url), 'utf8');
assert.ok(webSource.includes('yc-safe-header'), 'fonte abaixo da barra no web app');
assert.ok(webSource.includes('useIncremental'), 'fonte lista incremental');
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
assert.ok(app.includes("activeTab === 'search' &&"), 'busca só monta ativa');
assert.ok(app.includes("activeTab === 'channels' &&"), 'canais só monta ativa');
assert.ok(app.includes('startTransition'), 'background em transição');
assert.ok(app.includes("window.addEventListener('popstate'"), 'voltar sistema');
ok('safe-area web app + render só aba ativa/incremental');

const catalogs = Array.from({ length: 300 }, (_, i) => ({
  videoKey: `catalogo_${i}`, source: 'catalog', title: `Filme Numero ${i}`,
  rawTitle: `Filme Numero ${i}`, posterSearchTitle: `Filme Numero ${i}`,
  channelId: 'catalogo', channelName: 'Catálogo', posterUrl: '',
  streamUrl: '', duration: 0, sizeBytes: 0, year: '2024', date: Date.now(),
  catalogKind: 'movie',
}));
const sources = Array.from({ length: 300 }, (_, i) => ({
  videoKey: `web_${i}`, source: 'website', title: `Filme Numero ${i}`,
  rawTitle: `Filme Numero ${i}`, posterSearchTitle: `Filme Numero ${i}`,
  channelId: 'fonte', channelName: 'Fonte', posterUrl: '',
  streamUrl: `/api/web-source/stream?url=https://cdn.exemplo.com/${i}.m3u8`,
  duration: 5400, sizeBytes: 0, year: '2024', date: Date.now(),
  provenVideo: true,
}));
let started = performance.now();
const linked = linkCatalogItems(catalogs, sources, []);
const linkMs = performance.now() - started;
assert.equal(linked.filter((item) => item.hasSource).length, 300, '300 vínculos');
assert.ok(linkMs < 3000, `vínculo rápido ${linkMs.toFixed(1)}ms`);
started = performance.now();
const grouped = groupDuplicateVideos(sources);
const groupMs = performance.now() - started;
assert.equal(grouped.length, 300, '300 grupos');
assert.ok(groupMs < 3000, `agrupar rápido ${groupMs.toFixed(1)}ms`);
started = performance.now();
let real = 0;
for (let i = 0; i < 5000; i++) if (isWorkTitle(i % 2 ? `Filme Numero ${i}` : 'x9k2p8q7z')) real++;
const filterMs = performance.now() - started;
assert.equal(real, 2500, 'filtro títulos');
assert.ok(filterMs < 3000, `filtro rápido ${filterMs.toFixed(1)}ms`);
console.log(`tempos: vínculo ${linkMs.toFixed(1)}ms, agrupar ${groupMs.toFixed(1)}ms, filtro ${filterMs.toFixed(1)}ms`);
ok('performance vínculo/agrupar/filtro');

console.log(`\n${passed} grupos performance passaram.`);

process.exit(0);
