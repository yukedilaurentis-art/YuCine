// Teste local do backend de fonte por URL (sem rede).
// Rodar: npx tsx scripts/test-web-source.mjs
import assert from 'node:assert/strict';
import {
  extractDeepResources,
  extractDriveContexts,
  extractInternalLinks,
  extractPlayerLinks,
  extractVideoCandidates,
  isPrivateIp,
  parsePublicUrl,
  rewriteHlsManifest,
  validatePublicUrl,
} from '../server/webSource.ts';

let passed = 0;
const ok = (name) => { passed += 1; console.log(`ok - ${name}`); };

// --- Parser: mp4, m3u8, JSON escapado, og:video, iframe, dedupe ---
const html = `<!doctype html><html><head>
<title>Filme Principal (2024) | MeuSite</title>
<meta property="og:site_name" content="MeuSite">
<meta property="og:title" content="Filme Principal (2024)">
<meta property="og:image" content="https://cdn.exemplo.com/capa.jpg">
<meta property="og:video" content="https://cdn.exemplo.com/filme-principal/master.m3u8">
</head><body>
<h1>Filme Principal</h1>
<video poster="/capas/principal.jpg" title="Filme Principal">
  <source src="/videos/filme-principal.mp4" type="video/mp4">
</video>
<a href="https://exemplo.com/videos/filme-principal.mp4?utm_source=x">Duplicado com rastreador</a>
<a href="/videos/outro-filme.webm"><img src="https://cdn.exemplo.com/outro.jpg" alt="">Outro Filme (2023)</a>
<iframe src="https://player.exemplo.com/embed/123"></iframe>
<iframe src="/player/interno"></iframe>
<script>
  window.__DATA__ = {"title":"Episódio Um","file":"https:\\/\\/cdn.exemplo.com\\/serie\\/ep1.m4v?token=abc\\u0026x=1","poster":"https://cdn.exemplo.com/ep1.jpg"};
  var backup = '/videos/reserva.mov';
</script>
<a href="/filme/terceiro">Terceiro Filme</a>
<a href="/login">Entrar</a>
<a href="https://outro-site.com/filme/x">Externo</a>
</body></html>`;

const candidates = extractVideoCandidates(html, 'https://exemplo.com/filme/principal');
const urls = candidates.map((c) => c.url);
assert.ok(urls.includes('https://cdn.exemplo.com/filme-principal/master.m3u8'), 'og:video m3u8');
assert.ok(urls.includes('https://exemplo.com/videos/filme-principal.mp4'), 'source mp4 relativo');
assert.ok(urls.includes('https://exemplo.com/videos/outro-filme.webm'), 'link webm');
assert.ok(urls.includes('https://cdn.exemplo.com/serie/ep1.m4v?token=abc&x=1'), 'JSON escapado');
assert.ok(urls.includes('https://exemplo.com/videos/reserva.mov'), 'relativo em script');
assert.equal(urls.filter((u) => u.includes('filme-principal.mp4')).length, 1, 'dedupe utm');
assert.ok(!urls.some((u) => u.includes('player.exemplo.com')), 'iframe sem video direto fora');
const outro = candidates.find((c) => c.url.endsWith('outro-filme.webm'));
assert.equal(outro.title, 'Outro Filme (2023)');
assert.equal(outro.posterUrl, 'https://cdn.exemplo.com/outro.jpg');
const ep1 = candidates.find((c) => c.url.includes('ep1.m4v'));
assert.equal(ep1.title, 'Episódio Um');
assert.equal(ep1.posterUrl, 'https://cdn.exemplo.com/ep1.jpg');
ok('extractVideoCandidates: mp4/m3u8/JSON/og/iframe/dedupe/titulo/poster');

// --- Pagina vazia ---
assert.deepEqual(
  extractVideoCandidates('<html><body><h1>Oi</h1><p>sem video</p></body></html>', 'https://exemplo.com/'),
  []
);
ok('pagina vazia nao gera candidato');

// --- Links internos ---
const links = extractInternalLinks(html, 'https://exemplo.com/filme/principal', 'https://exemplo.com/');
assert.ok(links.includes('https://exemplo.com/filme/terceiro'), 'link interno de filme');
assert.ok(links.includes('https://exemplo.com/player/interno'), 'iframe interno vira crawl');
assert.ok(!links.some((l) => l.includes('/login')), 'login fora do crawl');
assert.ok(!links.some((l) => l.includes('outro-site.com')), 'externo fora do crawl');
ok('extractInternalLinks: internos sim, login/externo nao');

// --- HLS rewrite ---
const manifest = [
  '#EXTM3U',
  '#EXT-X-KEY:METHOD=AES-128,URI="chave.key"',
  '#EXT-X-MAP:URI="init.mp4"',
  '#EXT-X-STREAM-INF:BANDWIDTH=800000',
  '720p/index.m3u8',
  '#EXTINF:6.0,',
  'https://cdn2.exemplo.com/seg1.ts?sig=1',
  '#EXTINF:6.0,',
  '/abs/seg2.ts',
].join('\n');
const rewritten = rewriteHlsManifest(manifest, 'https://cdn.exemplo.com/filme/master.m3u8', 'TOKEN');
assert.ok(rewritten.includes('URI="/api/web-source/stream?url=https%3A%2F%2Fcdn.exemplo.com%2Ffilme%2Fchave.key&mt=TOKEN"'), 'chave pelo proxy');
assert.ok(rewritten.includes('url=https%3A%2F%2Fcdn.exemplo.com%2Ffilme%2F720p%2Findex.m3u8&mt=TOKEN'), 'variante relativa');
assert.ok(rewritten.includes('url=https%3A%2F%2Fcdn2.exemplo.com%2Fseg1.ts%3Fsig%3D1&mt=TOKEN'), 'segmento absoluto');
assert.ok(rewritten.includes('url=https%3A%2F%2Fcdn.exemplo.com%2Fabs%2Fseg2.ts&mt=TOKEN'), 'segmento /abs');
ok('rewriteHlsManifest: chave/mapa/variante/segmentos com mt');

// --- SSRF: IPs ---
for (const ip of [
  '127.0.0.1', '10.0.0.5', '172.16.1.1', '172.31.255.1', '192.168.0.1', '169.254.169.254',
  '100.64.0.1', '0.0.0.0', '224.0.0.1', '240.0.0.1', '255.255.255.255', '198.18.0.1',
  '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', 'ff02::1', '::ffff:127.0.0.1',
  '::ffff:192.168.1.1', '64:ff9b::a9fe:a9fe', '2001:db8::1', '2002:7f00:1::1', 'lixo',
]) {
  assert.equal(isPrivateIp(ip), true, `${ip} bloqueado`);
}
for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '192.169.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
  assert.equal(isPrivateIp(ip), false, `${ip} publico`);
}
ok('isPrivateIp: privado/reservado/loopback/v6-mapeado bloqueados, publico passa');

// --- SSRF: URL (sem rede: tudo cai antes do DNS) ---
for (const bad of [
  'http://localhost/admin',
  'http://sub.localhost/',
  'http://127.0.0.1/',
  'http://2130706433/', // 127.0.0.1 disfarcado
  'http://0x7f.1/',
  'http://[::1]/',
  'http://[::ffff:127.0.0.1]/',
  'http://192.168.1.1/router',
  'http://169.254.169.254/latest/meta-data/',
  'http://servidor.local/',
  'http://metadata.google.internal/',
  'http://intranet/',
  'https://usuario:senha@exemplo.com/',
  'ftp://exemplo.com/arquivo.mp4',
  'file:///etc/passwd',
  'https://exemplo.com:22/',
  'https://exemplo.com:2375/version',
]) {
  assert.throws(() => parsePublicUrl(bad), /./, `${bad} bloqueado`);
  await assert.rejects(() => validatePublicUrl(bad), /./, `${bad} bloqueado (validate)`);
}
assert.equal(parsePublicUrl('exemplo.com/videos').toString(), 'https://exemplo.com/videos');
assert.equal(parsePublicUrl('https://exemplo.com:8443/x').port, '8443');
ok('parsePublicUrl/validatePublicUrl: localhost/IP privado/credencial/porta bloqueados');

const deepHtml = `<iframe src="https://streamtape.com/e/abc"></iframe>
<script src="/assets/player.js"></script>
<link rel="alternate" type="application/rss+xml" href="/feed">
<script>var a=atob("${Buffer.from('https://cdn.exemplo.com/escondido.mp4').toString('base64')}");</script>`;
assert.ok(extractPlayerLinks(deepHtml, 'https://exemplo.com/filme/x').some((url) => url.includes('streamtape.com')), 'player externo para busca funda');
assert.ok(extractDeepResources(deepHtml, 'https://exemplo.com/').scripts.some((url) => url.endsWith('/assets/player.js')), 'script para busca funda');
assert.ok(extractDeepResources(deepHtml, 'https://exemplo.com/').feeds.some((url) => url.endsWith('/feed')), 'feed para busca funda');
assert.ok(extractVideoCandidates(deepHtml, 'https://exemplo.com/').some((item) => item.url.endsWith('/escondido.mp4')), 'video escondido em base64');
ok('busca funda: player externo, script, feed e base64');

const driveHtml = Array.from({ length: 250 }, (_, i) =>
  `<h2>Filme Numero ${i}</h2><a href="https://drive.google.com/file/d/FILE${String(i).padStart(10, '0')}ABC/view">Assistir</a>`).join('')
  + '<h2>Serie Exemplo Temporada 2</h2><a href="https://drive.google.com/drive/folders/FOLDER1234567890ABC">Drive</a>';
const driveIndex = extractDriveContexts(driveHtml, 'Catalogo', 'https://exemplo.com/catalogo');
assert.equal(driveIndex.length, 251, 'todos os links Drive, sem teto');
assert.equal(driveIndex[0].title, 'Filme Numero 0', 'titulo antes do link');
assert.equal(driveIndex[250].kind, 'folder');
assert.ok(driveIndex[250].context.includes('Serie Exemplo Temporada 2'));
ok('indice Drive: todos os links, titulo antes, arquivo e pasta');

console.log(`\n${passed} grupos de teste passaram.`);
