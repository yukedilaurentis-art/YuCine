// Navegador interno: proxy de qualquer site (inclusive bloqueado por
// X-Frame-Options/CSP), botão lateral, safe-area e sem tela de erro.
// Rodar: npx tsx scripts/test-browser-proxy.mjs
// Real (opcional): YUCINE_REAL_BROWSER=1 npx tsx scripts/test-browser-proxy.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  browserProxyPath,
  browserShimScript,
  cookieHeaderFor,
  handleBrowserCookie,
  handleBrowserProxy,
  handleBrowserStorageGet,
  handleBrowserStorageSet,
  parseBrowserPath,
  rewriteCss,
  rewriteHtml,
  storeSetCookies,
  visibleCookiesFor,
} from '../server/browserProxy.ts';
import { parsePublicUrl } from '../server/webSource.ts';

const MT = 'token.teste';
const base = new URL('https://play.mercadolivre.com.br/filmes/abc?x=1');

// Caminho espelhado ida e volta.
{
  const path = browserProxyPath(MT, base);
  assert.equal(path, `/api/browser/${MT}/https/play.mercadolivre.com.br/filmes/abc?x=1`);
  const parsed = parseBrowserPath(path);
  assert.equal(parsed.mediaToken, MT);
  assert.equal(parsed.target.toString(), base.toString());
  const withPort = parseBrowserPath(browserProxyPath(MT, new URL('http://exemplo.com:8080/a')));
  assert.equal(withPort.target.toString(), 'http://exemplo.com:8080/a');
  assert.equal(parseBrowserPath('/api/browser/so-token'), null);
  assert.equal(parseBrowserPath('/outra/coisa'), null);
}

// SSRF continua valendo no proxy: privado/localhost/credencial fora.
for (const bad of [
  'http://localhost/admin',
  'http://127.0.0.1/',
  'http://169.254.169.254/latest/meta-data/',
  'http://192.168.0.1/',
  'https://usuario:senha@exemplo.com/',
  'file:///etc/passwd',
]) {
  assert.throws(() => parsePublicUrl(bad), undefined, bad);
}

// HTML: absoluta, raiz, relativa, srcset, CSS, meta CSP fora, shim
// antes do script do site, integrity/crossorigin fora.
{
  const html = `<!doctype html><html><head>
    <meta http-equiv="Content-Security-Policy" content="frame-ancestors 'none'">
    <link rel="stylesheet" href="/css/app.css" integrity="sha384-abc" crossorigin="anonymous">
    <style>.a{background:url(/img/bg.png)}</style>
    <script src="https://cdn.exemplo.com/app.js"></script>
    </head><body>
    <a href="/filme/1">filme</a>
    <a href="https://www.youtube.com/watch?v=abc123456">yt</a>
    <img src="capa.jpg" srcset="/capa-1.jpg 1x, https://img.exemplo.com/capa-2.jpg 2x">
    <form action="/login" method="post"><input name="email"></form>
    <video poster="/poster.jpg" src="/video.mp4"></video>
    <a href="javascript:void(0)">x</a><a href="#topo">topo</a>
    </body></html>`;
  const out = rewriteHtml(html, base, MT, '/*shim*/');
  assert.ok(!out.includes('Content-Security-Policy'), 'meta CSP removida');
  assert.ok(out.includes(`/api/browser/${MT}/https/play.mercadolivre.com.br/css/app.css`));
  assert.ok(out.includes(`/api/browser/${MT}/https/cdn.exemplo.com/app.js`));
  assert.ok(out.includes(`/api/browser/${MT}/https/play.mercadolivre.com.br/filme/1`));
  assert.ok(out.includes(`/api/browser/${MT}/https/www.youtube.com/watch?v=abc123456`));
  assert.ok(out.includes(`/api/browser/${MT}/https/play.mercadolivre.com.br/filmes/capa.jpg`));
  assert.ok(out.includes(`/api/browser/${MT}/https/img.exemplo.com/capa-2.jpg 2x`));
  assert.ok(out.includes(`action="/api/browser/${MT}/https/play.mercadolivre.com.br/login"`));
  assert.ok(out.includes(`/api/browser/${MT}/https/play.mercadolivre.com.br/video.mp4`));
  assert.ok(out.includes('href="javascript:void(0)"'));
  assert.ok(out.includes('href="#topo"'));
  assert.ok(!out.includes('integrity='));
  assert.ok(!out.includes('crossorigin'));
  assert.ok(out.indexOf('data-yucine-browser-shim') < out.indexOf('cdn.exemplo.com/app.js'), 'shim antes do site');
  assert.ok(out.includes(`url(/api/browser/${MT}/https/play.mercadolivre.com.br/img/bg.png)`));
}

// CSS: url() e @import reescritos, data: intacto.
{
  const css = `@import "/base.css"; .a{background:url(../img/a.png)} .b{background:url(data:image/png;base64,AAAA)}`;
  const out = rewriteCss(css, new URL('https://exemplo.com/css/app.css'), MT);
  assert.ok(out.includes(`/api/browser/${MT}/https/exemplo.com/base.css`));
  assert.ok(out.includes(`/api/browser/${MT}/https/exemplo.com/img/a.png`));
  assert.ok(out.includes('data:image/png;base64,AAAA'));
}

// Shim: fetch/XHR/WebSocket/storage/cookie/play/rolagem.
{
  const shim = browserShimScript(MT, base, { sessao: 'abc' });
  for (const needle of [
    'window.fetch', 'XMLHttpRequest.prototype.open', 'window.WebSocket',
    '/api/browser-ws/', 'localStorage', 'sessionStorage', 'document',
    '/api/browser-cookie/', '/api/browser-storage/', 'yucine-browser-play',
    'yucine-browser-scroll-down', 'yucine-browser-scroll-up', 'MutationObserver',
    'serviceWorker',
  ]) {
    assert.ok(shim.includes(needle), `shim tem ${needle}`);
  }
  assert.ok(!shim.includes('</script'), 'shim não fecha a tag');
}

// Jar de cookies: domínio, path, secure, HttpOnly invisível ao JS,
// expiração remove, domínio estranho não entra.
{
  const uid = 'usuario-teste';
  storeSetCookies(uid, new URL('https://play.mercadolivre.com.br/login'), [
    'sessao=abc; Path=/; Secure; HttpOnly',
    'tema=escuro; Path=/; Secure',
    'outro=xyz; Domain=exemplo.com; Path=/',
    'amplo=1; Domain=mercadolivre.com.br; Path=/',
    'mau=1; Domain=com; Path=/',
  ]);
  const header = cookieHeaderFor(uid, new URL('https://play.mercadolivre.com.br/filmes'));
  assert.ok(header.includes('sessao=abc'));
  assert.ok(header.includes('tema=escuro'));
  assert.ok(header.includes('amplo=1'));
  assert.ok(!header.includes('outro='));
  assert.ok(!header.includes('mau='));
  const visible = visibleCookiesFor(uid, new URL('https://play.mercadolivre.com.br/'));
  assert.equal(visible.tema, 'escuro');
  assert.equal(visible.sessao, undefined, 'HttpOnly não vai ao JS');
  assert.equal(cookieHeaderFor(uid, new URL('http://play.mercadolivre.com.br/')).includes('sessao='), false, 'Secure só https');
  storeSetCookies(uid, new URL('https://play.mercadolivre.com.br/'), ['tema=; Path=/; Max-Age=0']);
  assert.ok(!cookieHeaderFor(uid, base).includes('tema='));
  // document.cookie do site grava no jar.
  assert.equal(handleBrowserCookie(uid, { url: 'https://play.mercadolivre.com.br/', cookie: 'pref=pt; Path=/' }), true);
  assert.ok(cookieHeaderFor(uid, base).includes('pref=pt'));
  assert.equal(handleBrowserCookie(uid, { url: 'http://127.0.0.1/', cookie: 'x=1' }), false);
  // Outro usuário não vê o jar.
  assert.equal(cookieHeaderFor('outro-usuario', base), '');
}

// Storage por usuário+origem.
{
  assert.equal(handleBrowserStorageSet('u1', { origin: 'https://exemplo.com', data: '{"a":"1"}' }), true);
  assert.equal(handleBrowserStorageGet('u1', 'https://exemplo.com'), '{"a":"1"}');
  assert.equal(handleBrowserStorageGet('u2', 'https://exemplo.com'), '{}');
  assert.equal(handleBrowserStorageSet('u1', { origin: 'http://127.0.0.1', data: '{}' }), false);
  assert.equal(handleBrowserStorageSet('u1', { origin: 'https://exemplo.com', data: 'não-json' }), false);
}

// Cliente: sem tela/mensagem de bloqueio, botão lateral, sandbox no
// proxy, safe-area no conteúdo, logo tamanho Buscar, Abrir site só
// botão no cabeçalho.
{
  const screen = readFileSync(new URL('../src/components/OfficialSourceScreen.tsx', import.meta.url), 'utf8');
  assert.ok(!screen.includes('não deixa abrir'), 'sem mensagem de bloqueio');
  assert.ok(screen.includes('data-yc-browser-header-toggle'), 'botãozinho lateral');
  assert.ok(screen.includes("aria-label={headerVisible ? 'Ocultar cabeçalho' : 'Mostrar cabeçalho'}"));
  assert.ok(screen.includes("sandbox={engine === 'proxy'"), 'sandbox por motor');
  assert.ok(screen.includes("'allow-scripts allow-forms allow-modals allow-downloads allow-presentation'"), 'proxy origem opaca sem allow-same-origin/popups');
  assert.ok(!screen.includes('allow-popups-to-escape-sandbox'), 'popup não escapa do sandbox');
  assert.ok(!/sandbox[^>]*allow-top-navigation/.test(screen), 'frame-busting não navega janela de cima');
  assert.ok(screen.includes("engine === 'proxy'"), 'motor proxy');
  assert.ok(screen.includes('fetchBrowserProxyUrl'));
  assert.ok(screen.includes('youtube-nocookie.com/embed'), 'YouTube pelo embed oficial');
  assert.ok(screen.includes("calc(var(--yc-safe-top) + 65px)"), 'conteúdo abaixo notificação+cabeçalho');
  assert.ok(screen.includes("top: headerVisible"), 'safe-area acompanha cabeçalho');
  assert.ok(screen.includes('<YuCineLogo size="md"'), 'logo tamanho Buscar');
  assert.ok(screen.includes('aria-label="Abrir site"'), 'Abrir site só botão');
  const sources = readFileSync(new URL('../src/components/SourcesScreen.tsx', import.meta.url), 'utf8');
  assert.ok(!sources.includes('Abrir site'), 'lista de fontes sem Abrir site');
  const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  assert.ok(server.includes("app.all('/api/browser/*'"), 'rota do proxy');
  assert.ok(server.includes("'/api/browser-ws/'"), 'upgrade WebSocket');
  assert.ok(server.includes('verifyMediaToken'), 'proxy exige token');
}

// Real opcional: site bloqueado e qualquer URL pelo handler.
if (process.env.YUCINE_REAL_BROWSER === '1') {
  const callProxy = async (targetUrl) => {
    const path = browserProxyPath(MT, new URL(targetUrl));
    const req = {
      method: 'GET',
      originalUrl: path,
      url: path,
      headers: { host: 'yucine-yuapps.pages.dev', 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15' },
      body: undefined,
    };
    const result = { status: 0, headers: {}, body: Buffer.alloc(0) };
    const res = {
      headersSent: false,
      on() {},
      writeHead(status, headers) { result.status = status; result.headers = headers; this.headersSent = true; },
      end(chunk) { if (chunk) result.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)); },
      status(code) { result.status = code; return this; },
      type() { return this; },
      send(chunk) { result.body = Buffer.from(String(chunk)); return this; },
      json(data) { result.body = Buffer.from(JSON.stringify(data)); return this; },
      destroy() {},
    };
    await handleBrowserProxy(req, res, 'usuario-real');
    return result;
  };
  for (const target of [
    'https://play.mercadolivre.com.br/',
    'https://wetv.vip/',
    'https://tubitv.com/',
    'https://www.youtube.com/',
    'https://example.com/',
  ]) {
    const result = await callProxy(target);
    const text = result.body.toString('utf8');
    console.log(`real ${target} -> ${result.status} ${result.body.length} bytes shim=${text.includes('data-yucine-browser-shim')}`);
    assert.ok(result.status >= 200 && result.status < 500, `${target} status ${result.status}`);
    assert.ok(!text.includes('não deixa abrir'));
    if (String(result.headers['content-type'] || '').includes('text/html')) {
      assert.ok(text.includes('data-yucine-browser-shim'), `${target} com shim`);
      assert.ok(!result.headers['x-frame-options'], `${target} sem X-Frame-Options`);
    }
  }
}

console.log('test-browser-proxy ok');
