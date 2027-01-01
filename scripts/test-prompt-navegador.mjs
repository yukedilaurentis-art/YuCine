// Prompt do navegador interno: popup/nova aba na mesma tela, voltar
// por página (SPA incluída), recarregar a página atual, direto em
// branco caindo para o proxy, sem mensagem proibida, favorito de
// fonte de fora grudando, HLS reescrito pelo proxy, sessionStorage
// da sessão, safe-area exata e favoritas só ícone+nome.
// Rodar: npx tsx scripts/test-prompt-navegador.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  browserProxyPath,
  browserShimScript,
  handleBrowserProxy,
  handleBrowserStorageGet,
  handleBrowserStorageSet,
  parseBrowserPath,
  rewriteHlsPlaylist,
  rewriteHtml,
  sendBrowserRetry,
} from '../server/browserProxy.ts';
import { OFFICIAL_FREE_SITE_SOURCES } from '../server/officialSources.ts';

const MT = 'token.teste';
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const browserProxy = read('server/browserProxy.ts');
const officialSources = read('server/officialSources.ts');
const officialScreen = read('src/components/OfficialSourceScreen.tsx');
const sourcesScreen = read('src/components/SourcesScreen.tsx');
const webSourceScreen = read('src/components/WebSourceScreen.tsx');
const css = read('src/index.css');

// 1. Nova aba/popup dentro do navegador interno.
{
  const html = '<html><head></head><body>'
    + '<a href="/filme" target="_blank">a</a>'
    + "<a href='/serie' target='_new'>b</a>"
    + '<form action="/login" target="_top"></form>'
    + '<script>var x = "target=\\"_blank\\"";</script>'
    + '</body></html>';
  const out = rewriteHtml(html, new URL('https://exemplo.com/'), MT, '/*shim*/', 'sessao1');
  assert.ok(!/target\s*=\s*"_blank"/.test(out.split('<script>')[0]), 'target _blank vira mesma tela');
  assert.ok(out.includes('target="_self"'), 'link/formulário na mesma tela');
  assert.ok(out.includes('__ycbs=sessao1'), 'sessão viaja nos links reescritos');
  const shim = browserShimScript(MT, new URL('https://exemplo.com/'), {}, 'sessao1');
  assert.ok(shim.includes('window.open=function'), 'shim intercepta window.open');
  assert.ok(shim.includes('location.assign(rw(r.toString()))'), 'window.open navega na mesma tela');
  assert.ok(!shim.includes('oopen'), 'window.open original não é chamado');
  assert.ok(shim.includes("ev.preventDefault()"), 'clique target interceptado');
  assert.ok(!officialScreen.includes('allow-popups-to-escape-sandbox'), 'sem popup escapando do sandbox');
  assert.ok(
    officialScreen.includes("sandbox={engine === 'proxy'\n            ? 'allow-scripts allow-forms allow-modals allow-downloads allow-presentation'"),
    'proxy sem allow-popups nem allow-same-origin',
  );
}

// 2. Voltar por página + recarregar a atual.
{
  const shim = browserShimScript(MT, new URL('https://exemplo.com/a'), {}, 's1');
  for (const needle of [
    'yucine-browser-nav', "'pushState','replaceState'", 'popstate',
    "tellNav(k==='pushState'?'push':'replace'", "tellNav('pop'",
    "tellNav('load'", 'yucine-browser-reload', 'location.reload()',
  ]) {
    assert.ok(shim.includes(needle), `shim avisa navegação: ${needle}`);
  }
  for (const needle of [
    'navStackRef', 'navIndexRef', 'pendingBackRef', 'historyDelta',
    'history.back()', 'history.go(0)', 'currentUrlRef',
  ]) {
    assert.ok(officialScreen.includes(needle), `tela usa histórico real: ${needle}`);
  }
  assert.ok(!officialScreen.includes('loadCountRef.current > 1'), 'voltar não depende só de cargas cheias');
  assert.ok(!officialScreen.includes('iframeRef.current.src = frameSrc'), 'recarregar não volta para a inicial');
}

// 3. Direto em branco/bloqueado cai para o proxy; frame-busting preso.
{
  for (const needle of [
    'KNOWN_PROXY_HOSTS', 'accounts.google.com', 'switchToProxy',
    'frameBlocked', 'about:blank', 'childElementCount',
  ]) {
    assert.ok(officialScreen.includes(needle), `fallback direto->proxy: ${needle}`);
  }
  assert.ok(officialScreen.includes('6000'), 'timer sem load útil cai para o proxy');
  assert.ok(!/sandbox=\{[^}]*allow-top-navigation/.test(officialScreen), 'frame-busting não navega a janela de cima');
  assert.ok(
    officialScreen.includes("'allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads allow-presentation'"),
    'direto mantém sessão/login em popup dentro do sandbox',
  );
}

// 4. Nenhuma mensagem proibida; estado discreto + tentativa sozinha.
{
  const all = [browserProxy, officialSources, officialScreen, sourcesScreen, webSourceScreen].join('\n');
  for (const banned of [
    'Não carregou como fonte interna',
    'Não consegui importar',
    'Nenhum vídeo carregou',
    'login só dentro do site',
    'Não consegui carregar',
    'Muitas páginas abertas',
    'Toque em recarregar ou em Abrir site',
    'não deixa abrir',
  ]) {
    assert.ok(!all.includes(banned), `sem mensagem proibida: ${banned}`);
  }
  assert.ok(browserProxy.includes("'<p role=\"status\">Procurando vídeos</p>'"), 'proxy mostra só Procurando vídeos');
  assert.ok(browserProxy.includes('location.reload()'), 'proxy tenta de novo sozinho');
  assert.ok(officialScreen.includes('Procurando vídeos'), 'navegador/catálogo em estado discreto');
  assert.ok(sourcesScreen.includes("setStatusMsg('Procurando vídeos')"), 'fontes em estado discreto');
  assert.ok(webSourceScreen.includes("'Procurando vídeos'"), 'fonte interna em estado discreto');
  for (const source of OFFICIAL_FREE_SITE_SOURCES) {
    assert.equal(source.subtitle, '', `${source.id} sem subtítulo oficial`);
    assert.ok(!String(source.note).includes('login só'), `${source.id} sem nota proibida`);
  }

  // Erro do proxy em navegação: página discreta que recarrega sozinha.
  const makeRes = () => {
    const result = { status: 0, body: '', headers: {} };
    return {
      result,
      headersSent: false,
      on() {},
      status(code) { result.status = code; return this; },
      set(name, value) { result.headers[name] = value; return this; },
      type() { return this; },
      send(body) { result.body = String(body); return this; },
      end(body) { if (body) result.body = String(body); return this; },
      json(data) { result.body = JSON.stringify(data); return this; },
    };
  };
  const docReq = {
    method: 'GET', originalUrl: '/api/browser/x/https/exemplo.com/',
    headers: { 'sec-fetch-dest': 'iframe', accept: 'text/html' },
  };
  const docRes = makeRes();
  sendBrowserRetry(docReq, docRes, 503);
  assert.equal(docRes.result.status, 200);
  assert.ok(docRes.result.body.includes('Procurando vídeos'));
  assert.ok(docRes.result.body.includes('location.reload()'));
  assert.ok(!/429|bloque|erro/i.test(docRes.result.body), 'sem erro/limite visível');
  const subReq = { method: 'GET', headers: { 'sec-fetch-dest': 'image', accept: 'image/*' } };
  const subRes = makeRes();
  sendBrowserRetry(subReq, subRes, 503);
  assert.equal(subRes.result.status, 503);
  assert.equal(subRes.result.body, '', 'subrecurso sem texto de erro');
  // Caminho inválido também não mostra erro.
  const badRes = makeRes();
  await handleBrowserProxy({ ...docReq, originalUrl: '/api/browser/so-token', url: '/api/browser/so-token', headers: docReq.headers }, badRes, 'u-teste');
  assert.ok(badRes.result.body.includes('Procurando vídeos'));
}

// 5. Favoritar fonte de fora recém-adicionada gruda na fonte salva.
{
  assert.ok(sourcesScreen.includes('export function externalSourceSlug'), 'slug compartilhado');
  assert.ok(sourcesScreen.includes('favoriteAliases'), 'entrada salva carrega alias do atalho');
  assert.ok(
    sourcesScreen.includes('`external-${externalSourceSlug(source.url)}`'),
    'alias casa com a chave favoritada ao adicionar',
  );
  assert.ok(sourcesScreen.includes('const isFavorite ='), 'favorita por chave ou alias');
  assert.ok(sourcesScreen.includes('sameSiteUrl(saved.url, source.url)'), 'atalho duplicado da salva some');
}

// 6. HLS pelo proxy reescrito por inteiro.
{
  const playlist = [
    '#EXTM3U',
    '#EXT-X-VERSION:6',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="pt",URI="audio/pt.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,AUDIO="a"',
    'variante/720.m3u8?token=abc',
    '#EXT-X-KEY:METHOD=AES-128,URI="https://chaves.exemplo.com/k.bin?x=1",IV=0x1234',
    '#EXT-X-MAP:URI="init.mp4"',
    '#EXTINF:6.0,',
    'segmento1.ts',
    '#EXTINF:6.0,',
    'https://cdn.exemplo.com/segmento2.ts?sig=zzz',
    '#EXT-X-ENDLIST',
  ].join('\n');
  const out = rewriteHlsPlaylist(playlist, new URL('https://video.exemplo.com/hls/master.m3u8'), MT, 'sessao9');
  for (const needle of [
    `/api/browser/${MT}/https/video.exemplo.com/hls/audio/pt.m3u8?__ycbs=sessao9`,
    `/api/browser/${MT}/https/video.exemplo.com/hls/variante/720.m3u8?token=abc&__ycbs=sessao9`,
    `/api/browser/${MT}/https/chaves.exemplo.com/k.bin?x=1&__ycbs=sessao9`,
    `/api/browser/${MT}/https/video.exemplo.com/hls/init.mp4?__ycbs=sessao9`,
    `/api/browser/${MT}/https/video.exemplo.com/hls/segmento1.ts?__ycbs=sessao9`,
    `/api/browser/${MT}/https/cdn.exemplo.com/segmento2.ts?sig=zzz&__ycbs=sessao9`,
  ]) {
    assert.ok(out.includes(needle), `HLS volta pelo proxy: ${needle}`);
  }
  assert.ok(!out.includes('\nsegmento1.ts'), 'segmento relativo não escapa');
  assert.ok(browserProxy.includes('rewriteHlsPlaylist(text, target, mediaToken, sessionId)'), 'handler reescreve manifesto');
  assert.ok(browserProxy.includes("'application/vnd.apple.mpegurl"), 'content-type HLS preservado');
}

// 7. sessionStorage da sessão persiste; localStorage não perde escrita.
{
  assert.equal(handleBrowserStorageSet('u-sessao', {
    origin: 'https://exemplo.com', data: '{"passo":"2"}',
    kind: 'session', sessionId: 'nav1', seq: 1, instance: 'p1',
  }), true);
  assert.equal(
    handleBrowserStorageGet('u-sessao', 'https://exemplo.com#ycs=nav1'),
    '{"passo":"2"}',
    'sessionStorage continua na próxima página da sessão',
  );
  assert.equal(handleBrowserStorageGet('u-sessao', 'https://exemplo.com#ycs=outra'), '{}', 'sessão nova nasce limpa');
  assert.equal(handleBrowserStorageGet('outro', 'https://exemplo.com#ycs=nav1'), '{}', 'sessão não mistura pessoa');
  // localStorage: escrita nova vence beacon atrasado da mesma página.
  handleBrowserStorageSet('u-local', {
    origin: 'https://exemplo.com', data: '{"a":"novo"}', kind: 'local', seq: 5, instance: 'p1',
  });
  handleBrowserStorageSet('u-local', {
    origin: 'https://exemplo.com', data: '{"a":"velho"}', kind: 'local', seq: 3, instance: 'p1',
  });
  assert.equal(handleBrowserStorageGet('u-local', 'https://exemplo.com'), '{"a":"novo"}');
  const shim = browserShimScript(MT, new URL('https://exemplo.com/'), {}, 'nav1');
  assert.ok(shim.includes("seedFor('session')"), 'sessionStorage semeado da sessão');
  assert.ok(shim.includes("makeStorage(seedFor('session'),'session')"), 'sessionStorage persiste na sessão');
  assert.ok(!shim.includes('makeStorage({},false)'), 'sessionStorage não nasce vazio a cada página');
  assert.ok(shim.includes('setTimeout(flush,0)'), 'localStorage grava na hora, sem debounce longo');
  assert.ok(shim.includes("window.addEventListener('pagehide',flushStorages)"), 'despeja storage ao navegar');
  assert.ok(shim.includes('api\\/browser(?:-'), 'rotas do shim não são reescritas para o site');
  // Sessão viaja no caminho e sai antes de chegar ao site.
  const path = browserProxyPath(MT, new URL('https://exemplo.com/pagina?x=1'), 'nav1');
  assert.equal(path, `/api/browser/${MT}/https/exemplo.com/pagina?x=1&__ycbs=nav1`);
  const parsed = parseBrowserPath(path);
  assert.equal(parsed.sessionId, 'nav1');
  assert.equal(parsed.target.toString(), 'https://exemplo.com/pagina?x=1', 'site não recebe a sessão do YuCine');
}

// 8. Safe-area exata, sem faixa preta extra.
{
  assert.ok(css.includes('.yc-internal-browser {'), 'variáveis próprias do navegador');
  assert.ok(css.includes('--yc-safe-left: env(safe-area-inset-left, 0px);'));
  assert.ok(css.includes('--yc-safe-right: env(safe-area-inset-right, 0px);'));
  assert.ok(css.includes('--yc-safe-bottom: env(safe-area-inset-bottom, 0px);'));
  const browserCss = css.slice(css.indexOf('.yc-internal-browser {'));
  assert.ok(browserCss.includes('--yc-safe-top: env(safe-area-inset-top, 0px);'), 'topo exato, sem +18px');
  for (const needle of [
    "left: 'var(--yc-safe-left)'",
    "right: 'var(--yc-safe-right)'",
    "bottom: 'var(--yc-safe-bottom)'",
    'calc(100% - var(--yc-safe-left) - var(--yc-safe-right))',
    "right: 'calc(var(--yc-safe-right) + 6px)'",
    "paddingLeft: 'calc(var(--yc-safe-left) + 12px)'",
    "paddingRight: 'calc(var(--yc-safe-right) + 12px)'",
  ]) {
    assert.ok(officialScreen.includes(needle), `safe-area no navegador: ${needle}`);
  }
}

// 9. Favoritas só ícone + nome embaixo, desfavoritar continua possível.
{
  const favorites = sourcesScreen.slice(
    sourcesScreen.indexOf('aria-label="Favoritas"'),
    sourcesScreen.indexOf('aria-label="Adicionar fonte"'),
  );
  assert.ok(favorites.includes('<SourceIcon entry={entry} />'), 'ícone da favorita');
  assert.ok(favorites.includes('{entry.name}'), 'nome embaixo');
  assert.ok(!favorites.includes('<Star'), 'sem estrela sobreposta');
  assert.ok(!favorites.includes('absolute'), 'sem elemento sobreposto na favorita');
  assert.ok(favorites.includes('onContextMenu'), 'desfavoritar no clique direito');
  assert.ok(favorites.includes('onPointerDown'), 'desfavoritar segurando');
  assert.ok(favorites.includes('Segure para desfavoritar'), 'desfavoritar descoberto pelo toque longo');
}

console.log('test-prompt-navegador ok');
