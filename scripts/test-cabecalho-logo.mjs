// Cabeçalho ícone + YuCine com o mesmo tamanho da aba Buscar em
// Início, Fontes e nas demais telas que exibem esse cabeçalho.
// Login (ícone grande sem wordmark) e tela inicial de autenticação
// não são cabeçalhos e ficam fora desta comparação.
// Rodar: node scripts/test-cabecalho-logo.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const componentsDir = new URL('../src/components/', import.meta.url);
const readComponent = (name) => readFileSync(new URL(name, componentsDir), 'utf8');

const search = readComponent('SearchScreen.tsx');
const searchSize = search.match(/<YuCineLogo size="([^"]+)"/)?.[1];
assert.equal(searchSize, 'md', 'Buscar é a referência de tamanho do cabeçalho');

const logo = readComponent('YuCineLogo.tsx');
assert.ok(logo.includes("size === 'md' ? 30"), 'ícone md tem 30px');
assert.ok(logo.includes("size === 'md'\n          ? 'text-[21px]"), 'nome md tem 21px');

const headerFiles = [
  'HomeScreen.tsx',
  'SearchScreen.tsx',
  'SourcesScreen.tsx',
  'ChannelsScreen.tsx',
  'ProfileScreen.tsx',
  'LibraryScreen.tsx',
  'SettingsScreen.tsx',
  'WebSourceScreen.tsx',
  'OfficialSourceScreen.tsx',
  'PlayerControls.tsx',
];

for (const name of headerFiles) {
  const text = readComponent(name);
  const sizes = [...text.matchAll(/<YuCineLogo size="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(sizes.length > 0, `${name} sem cabeçalho YuCine`);
  assert.deepEqual(
    [...new Set(sizes)],
    [searchSize],
    `${name} deve usar exatamente o tamanho de Buscar (${searchSize}), achou ${sizes.join(', ')}`,
  );
}

// Nenhum outro componente pode voltar ao cabeçalho pequeno. Login é a
// única exceção intencional e não usa o wordmark do cabeçalho.
for (const name of readdirSync(componentsDir).filter((file) => file.endsWith('.tsx'))) {
  if (name === 'LoginScreen.tsx' || name === 'YuCineLogo.tsx') continue;
  const text = readComponent(name);
  assert.equal(
    text.includes('<YuCineLogo size="sm"'),
    false,
    `${name} voltou ao cabeçalho pequeno`,
  );
}

console.log('cabecalho-logo: ok (Buscar = md, ícone 30px, nome 21px, todas as telas iguais)');

// Safe-area do web app: cabeçalho um pouco mais baixo no standalone,
// fácil de tocar, sem mudar o navegador comum.
{
  const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
  assert.ok(css.includes('--yc-safe-top: calc(env(safe-area-inset-top, 0px) + 12px)'));
  assert.ok(css.includes('--yc-player-top: calc(env(safe-area-inset-top, 0px) + 12px)'));
  assert.ok(css.includes('.yc-safe-header'));
}

// Navegador interno: gesto para baixo volta, para cima esconde,
// play/toque no site esconde, botão lateral oculta/mostra, site
// bloqueado abre pelo proxy sem tela de erro e Abrir site é só botão.
{
  const browser = readComponent('OfficialSourceScreen.tsx');
  for (const token of [
    'data-yc-browser-gesture="left"',
    'data-yc-browser-gesture="right"',
    'data-yc-browser-gesture="top"',
    'Mostrar cabeçalho',
    "addEventListener('blur'",
    "addEventListener('play', hideHeader, true)",
    'storage-access',
    'encrypted-media',
    'KNOWN_IFRAME_HOSTS',
    'KNOWN_PROXY_HOSTS',
    'fetchSiteFrameProbe',
    'fetchBrowserProxyUrl',
    'data-yc-browser-header-toggle',
    'key={`${engine}:${url}`}',
    'calc(var(--yc-safe-top) + 65px)',
    'calc(var(--yc-safe-top) + 10px)',
    'h-11 w-11',
  ]) assert.ok(browser.includes(token), `navegador interno sem ${token}`);
  assert.equal(browser.includes('key={`${url}:${reloadKey}`}'), false, 'iframe não remonta e derruba sessão');

  const pwa = readFileSync(new URL('../src/lib/pwaUpdate.ts', import.meta.url), 'utf8');
  assert.ok(pwa.includes('internalBrowserOpen()'), 'PWA não recarrega com navegador interno aberto');

  const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  assert.ok(server.includes("app.post('/api/sources/probe-site'"), 'probe de bloqueio real no servidor');
}
console.log('navegador-interno: ok (gestos, botão lateral, vídeo, proxy, safe-area)');
