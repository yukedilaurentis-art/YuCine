// Teste local do backend de fonte por URL (sem rede).
// Rodar: npx tsx scripts/test-web-source.mjs
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  collectWebCandidates,
  driveMaterializedSnapshot,
  extractDeepResources,
  extractDriveContexts,
  extractInternalLinks,
  extractPlayerLinks,
  extractVideoCandidates,
  isDocumentSourceUrl,
  importPdfSource,
  isPrivateIp,
  pdfPageResult,
  genericDocumentPageResult,
  mergeDriveIndexEntries,
  parsePublicUrl,
  rewriteDashManifest,
  rewriteHlsManifest,
  validatePublicUrl,
} from '../server/webSource.ts';
import { cleanPtOverview, franchiseSearchTerms, officialPtTitle, titleAliases } from '../shared/ptTitles.ts';
import { parsePdf } from '../server/pdfSource.ts';
import { extractDriveLinks } from '../server/drive.ts';
import { isRealSourceWork, isWorkTitle } from '../shared/workFilter.ts';
import { linkCatalogItems, linkSourceItems, mediaKindOf } from '../src/lib/catalogLink.ts';
import { cleanSeriesName, cleanWorkTitle, parseCleanMediaTitle } from '../shared/titleParser.ts';
import { workDisplayTitle } from '../shared/displayTitle.ts';
import { needsTranscodeForIphone } from '../shared/playbackFormat.ts';
import { groupDuplicateVideos } from '../src/lib/dedupe.ts';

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
assert.ok(rewritten.includes('URI="/api/web-source/stream?url=https%3A%2F%2Fcdn.exemplo.com%2Ffilme%2Fchave.key&mt=TOKEN&ref=https%3A%2F%2Fcdn.exemplo.com%2Ffilme%2Fmaster.m3u8"'), 'chave pelo proxy com referer');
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
]) {
  assert.throws(() => parsePublicUrl(bad), /./, `${bad} bloqueado`);
  await assert.rejects(() => validatePublicUrl(bad), /./, `${bad} bloqueado (validate)`);
}
assert.equal(parsePublicUrl('exemplo.com/videos').toString(), 'https://exemplo.com/videos');
assert.equal(parsePublicUrl('https://exemplo.com:8443/x').port, '8443');
assert.equal(parsePublicUrl('https://exemplo.com:22/x').port, '22', 'qualquer porta publica passa');
assert.equal(parsePublicUrl('https://exemplo.com:2375/version').port, '2375');
ok('parsePublicUrl/validatePublicUrl: localhost/IP privado/credencial bloqueados, porta publica livre');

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


// --- Vídeo independente: título antes do link, DASH, endpoint sem
// extensão, JSON de player e video sitemap ---
const independentHtml = `
  <h2>Uma Noite de Crime (2013)</h2>
  <a href="https://cdn.exemplo.com/purge/manifest.mpd">Assistir</a>
  <h2>Esqueceram de Mim (1990)</h2>
  <div data-video-src="/player/stream?id=42&format=hls"></div>
  <script>
    window.player = {"title":"Interestelar","manifestUri":"https://cdn.exemplo.com/player/filme.mpd?sig=abc"};
    window.backup = {"title":"A Origem","file":"https://cdn.exemplo.com/hls/filme.m3u8"};
  </script>`;
const independent = extractVideoCandidates(independentHtml, 'https://fonte.exemplo/catalogo');
assert.ok(independent.some((c) => c.url.endsWith('/purge/manifest.mpd') && c.title.includes('Uma Noite de Crime')), 'DASH com título antes do link');
assert.ok(independent.some((c) => c.url.includes('/player/stream?id=42') && c.title.includes('Esqueceram de Mim')), 'endpoint HLS sem extensão com título antes');
assert.ok(independent.some((c) => c.url.includes('/player/filme.mpd') && c.title === 'Interestelar'), 'manifestUri JSON');
assert.ok(independent.some((c) => c.url.endsWith('/hls/filme.m3u8') && c.title === 'A Origem'), 'file JSON HLS');
const sitemap = `<?xml version="1.0"?><urlset xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">
  <url><loc>https://fonte.exemplo/filme/x</loc><video:video>
  <video:title>Filme do Sitemap</video:title>
  <video:content_loc>https://cdn.exemplo.com/sitemap/filme.mp4</video:content_loc>
  <video:player_loc>https://fonte.exemplo/embed/x</video:player_loc>
  </video:video></url></urlset>`;
assert.ok(extractVideoCandidates(sitemap, 'https://fonte.exemplo/sitemap.xml')
  .some((c) => c.url.endsWith('/sitemap/filme.mp4') && c.title === 'Filme do Sitemap'), 'video sitemap content_loc');
ok('independentes: DASH/HLS sem extensão/JSON/sitemap com título e contexto');

// --- Materialização: Tem vídeos só com mídia real; link Drive sozinho
// conta link, mas não finge que já tem vídeo ---
const sourceUrl = 'https://fonte-materializada.exemplo/catalogo';
mergeDriveIndexEntries(sourceUrl, [{
  url: 'https://drive.google.com/file/d/ABCDEFGHIJKLMNOP/view',
  id: 'ABCDEFGHIJKLMNOP', kind: 'file', title: 'Filme Drive',
  context: 'Filme Drive', pageUrl: sourceUrl, foundAt: Date.now(),
}]);
let snapshot = driveMaterializedSnapshot(sourceUrl);
assert.equal(snapshot.hasVideos, false, 'Drive não resolvido não é Tem vídeos');
assert.equal(snapshot.linkCount, 1, 'link Drive conta');
collectWebCandidates(sourceUrl, independent);
snapshot = driveMaterializedSnapshot(sourceUrl);
assert.equal(snapshot.hasVideos, true, 'vídeo independente materializado');
assert.ok(snapshot.items.some((item) => item.title.includes('Uma Noite de Crime')), 'mídia na fonte');
assert.equal(snapshot.linkCount, 1, 'contagem só Drive, independente fora');
ok('materialização: snapshot, hasVideos real e contagem só Drive');

// --- DASH rewrite preserva template e manda segmento pelo proxy ---
const dash = `<?xml version="1.0"?><MPD><Period><AdaptationSet>
  <SegmentTemplate initialization="init-$RepresentationID$.m4s" media="seg-$Number%04d$.m4s"/>
  <Representation id="v1"><BaseURL>https://cdn.exemplo.com/dash/</BaseURL></Representation>
  </AdaptationSet></Period></MPD>`;
const rewrittenDash = rewriteDashManifest(dash, 'https://cdn.exemplo.com/filme/manifest.mpd', 'TOKEN');
assert.ok(rewrittenDash.includes('$RepresentationID$'), 'template RepresentationID preservado');
assert.ok(rewrittenDash.includes('$Number%04d$'), 'template Number preservado');
assert.ok(rewrittenDash.includes('/api/web-source/stream?url='), 'segmento pelo proxy');
assert.ok(rewrittenDash.includes('mt=TOKEN'), 'token no segmento DASH');
ok('rewriteDashManifest: BaseURL/template/proxy');

// --- Título oficial PT-BR e franquia ---
assert.equal(officialPtTitle('Home Alone'), 'Esqueceram de Mim');
assert.equal(officialPtTitle('The Purge'), 'Uma Noite de Crime');
assert.equal(officialPtTitle('The Purge: Election Year'), '12 Horas para Sobreviver: O Ano da Eleição');
assert.ok(titleAliases('Uma Noite de Crime').includes('The Purge'), 'busca fonte PT+EN');
assert.ok(titleAliases('Esqueceram de Mim').includes('Home Alone'), 'busca fonte Esqueceram/Home Alone');
const purgeTerms = franchiseSearchTerms('Uma Noite de Crime');
for (const title of [
  'Uma Noite de Crime', 'Uma Noite de Crime: Anarquia',
  '12 Horas para Sobreviver: O Ano da Eleição',
  'A Primeira Noite de Crime', 'Uma Noite de Crime: A Fronteira',
  'The Purge', 'The First Purge', 'The Forever Purge',
]) assert.ok(purgeTerms.includes(title), `franquia inclui ${title}`);
assert.equal(
  cleanPtOverview('Esqueceram de Mim (Home Alone) é um filme de comédia.', 'Esqueceram de Mim', 'Home Alone'),
  'Esqueceram de Mim é um filme de comédia.'
);
ok('PT-BR oficial: Esqueceram de Mim, Uma Noite de Crime e sinopse limpa');



// --- Só filme/série real: arquivo aleatório/não-vídeo fora ---
const junkHtml = `
  <h2>Foto da capa</h2><a href="https://cdn.exemplo.com/capa.jpg">Abrir</a>
  <h2>Documento</h2><a href="https://cdn.exemplo.com/roteiro.pdf">Abrir</a>
  <h2>Trilha</h2><a href="https://cdn.exemplo.com/tema.mp3">Ouvir</a>
  <h2>Pacote</h2><a href="https://cdn.exemplo.com/filme.zip">Baixar</a>
  <h2>Programa</h2><a href="https://cdn.exemplo.com/instalar.exe">Baixar</a>
  <a href="https://cdn.exemplo.com/a8f3c91d77e24b10.mp4">Assistir</a>
  <a href="https://cdn.exemplo.com/seg12.ts">Assistir</a>
  <a href="https://cdn.exemplo.com/video123.mp4">Assistir</a>
  <div data-video-src="/download/arquivo?id=9"></div>
  <h2>Filme de Verdade (2024)</h2>
  <a href="https://cdn.exemplo.com/filme-de-verdade.mkv">Assistir</a>`;
const junk = extractVideoCandidates(junkHtml, 'https://fonte.exemplo/catalogo');
assert.deepEqual(junk.map((c) => c.url), ['https://cdn.exemplo.com/filme-de-verdade.mkv'],
  'só o filme real entra; imagem/PDF/áudio/zip/exe/hash/segmento fora');
assert.equal(isWorkTitle('Esqueceram de Mim'), true);
assert.equal(isWorkTitle('a8f3c91d77e24b10'), false);
assert.equal(isWorkTitle('Episódio 3'), false);
assert.equal(isRealSourceWork({ title: 'Foto', mimeType: 'image/jpeg', streamUrl: '/api/web-source/stream?url=https%3A%2F%2Fx.exemplo%2Ffoto.jpg' }), false);
assert.equal(isRealSourceWork({ title: 'Filme de Verdade', mimeType: 'video/mp4', streamUrl: '/api/web-source/stream?url=https%3A%2F%2Fx.exemplo%2Ffilme.mp4' }), true);
const junkSource = 'https://fonte-lixo.exemplo/catalogo';
collectWebCandidates(junkSource, junk);
assert.equal(driveMaterializedSnapshot(junkSource).items.length, 1, 'materialização só com obra real');
ok('filtro obra real: não-vídeo e aleatório fora, filme/série dentro');

// --- Fonte PDF: links com título antes/perto, stream comprimido ---
function makePdf() {
  const content = [
    'BT /F1 18 Tf 72 720 Td (Catalogo de Filmes) Tj ET',
    'BT /F1 14 Tf 1 0 0 1 72 680 Tm (Esqueceram de Mim) Tj ET',
    'BT /F1 12 Tf 1 0 0 1 72 660 Tm (Assistir) Tj ET',
    'BT /F1 14 Tf 1 0 0 1 72 620 Tm (Harry Potter e a Pedra Filosofal) Tj ET',
    'BT /F1 12 Tf 1 0 0 1 72 600 Tm (Assistir) Tj ET',
    'BT /F1 14 Tf 1 0 0 1 72 560 Tm (Uma Noite de Crime) Tj ET',
    'BT /F1 10 Tf 1 0 0 1 72 540 Tm (https://cdn.exemplo.com/uma-noite-de-crime.mp4) Tj ET',
    'BT /F1 14 Tf 1 0 0 1 72 500 Tm (Foto do Filme) Tj ET',
    'BT /F1 12 Tf 1 0 0 1 72 480 Tm (Abrir) Tj ET',
  ].join('\n');
  const compressed = zlib.deflateSync(Buffer.from(content, 'latin1'));
  const annot = (rect, uri) =>
    `<< /Type /Annot /Subtype /Link /Rect [${rect}] /Border [0 0 0] /A << /S /URI /URI (${uri}) >> >>`;
  const parts = [
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'latin1'),
    Buffer.from(`3 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
    compressed,
    Buffer.from('\nendstream\nendobj\n', 'latin1'),
    Buffer.from(`4 0 obj\n${annot('72 655 160 672', 'https://drive.google.com/file/d/ESQUECERAM123456789/view')}\nendobj\n`, 'latin1'),
    Buffer.from(`5 0 obj\n${annot('72 595 160 612', 'https://drive.google.com/drive/folders/HARRYPOTTER123456789')}\nendobj\n`, 'latin1'),
    Buffer.from(`6 0 obj\n${annot('72 475 160 492', 'https://cdn.exemplo.com/foto-do-filme.jpg')}\nendobj\n`, 'latin1'),
    Buffer.from('7 0 obj\n<< /Title (Catalogo de Filmes) >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1'),
  ];
  return Buffer.concat(parts);
}
const pdf = parsePdf(makePdf());
assert.equal(pdf.title, 'Catalogo de Filmes');
const pdfByUrl = new Map(pdf.links.map((l) => [l.url, l]));
assert.equal(
  pdfByUrl.get('https://drive.google.com/file/d/ESQUECERAM123456789/view')?.title,
  'Esqueceram de Mim', 'PDF: título antes do link Drive (arquivo)');
assert.equal(
  pdfByUrl.get('https://drive.google.com/drive/folders/HARRYPOTTER123456789')?.title,
  'Harry Potter e a Pedra Filosofal', 'PDF: título antes do link Drive (pasta)');
assert.equal(
  pdfByUrl.get('https://cdn.exemplo.com/uma-noite-de-crime.mp4')?.title,
  'Uma Noite de Crime', 'PDF: URL no texto com título na linha anterior');
ok('fonte PDF: texto comprimido, anotações URI e título antes de cada link');

// --- PDF/Drive de verdade: cada link do PDF, nada de crawl genérico ---
assert.deepEqual(
  extractDriveLinks('https://drive.google.com/open?id=OPENFILE123456789&usp=sharing'),
  [{ kind: 'file', id: 'OPENFILE123456789' }], 'open?id entra');
assert.deepEqual(
  extractDriveLinks('https://drive.google.com/embeddedfolderview?id=FOLDER1234567890ABC#list'),
  [{ kind: 'folder', id: 'FOLDER1234567890ABC' }], 'embeddedfolderview é pasta');
assert.deepEqual(
  extractDriveLinks('https://www.google.com/url?q=https%3A%2F%2Fdrive.google.com%2Ffile%2Fd%2FREDIRECT123456789%2Fview&sa=D'),
  [{ kind: 'file', id: 'REDIRECT123456789' }], 'redirecionador do Google resolve o id');
assert.equal(isDocumentSourceUrl('https://drive.google.com/file/d/ABCDEFGHIJKLMNOP/view'), true);
assert.equal(isDocumentSourceUrl('https://exemplo.com/catalogo.pdf'), true);
assert.equal(isDocumentSourceUrl('https://exemplo.com/filmes'), false);
const pdfPage = pdfPageResult(makePdf(), 'https://drive.google.com/file/d/PDFCATALOGO1234567/view', 'Catalogo');
assert.equal(pdfPage.document, true, 'PDF hospedado no Drive é documento');
assert.equal(pdfPage.drive.length, 2, 'só os 2 links Drive do PDF, sem id aleatório da página do Drive');
assert.equal(pdfPage.drive[0].title, 'Esqueceram de Mim');
assert.equal(pdfPage.drive[1].title, 'Harry Potter e a Pedra Filosofal');
assert.ok(pdfPage.candidates.some((c) => c.url.endsWith('/uma-noite-de-crime.mp4')), 'vídeo independente do PDF');
assert.ok(!pdfPage.candidates.some((c) => c.url.endsWith('.jpg')), 'foto do PDF não vira vídeo');
assert.deepEqual(pdfPage.scripts, [], 'documento não varre script do hospedeiro');
ok('PDF no Drive: links titulados materializáveis, sem crawl genérico');

// --- Importar PDF: vários links em formatos reais, uma fonte só ---
function makeManyLinksPdf() {
  const titles = [
    'Filme Um (2020)', 'Filme Dois (2021)', 'Serie Tres Temporada 1',
    'Filme Quatro (2022)', 'Filme Cinco (2023)', 'Filme Seis (2024)',
  ];
  const content = titles.flatMap((title, i) => [
    `BT /F1 14 Tf 1 0 0 1 72 ${700 - i * 60} Tm (${title}) Tj ET`,
    `BT /F1 12 Tf 1 0 0 1 72 ${680 - i * 60} Tm (Assistir) Tj ET`,
  ]).concat([
    'BT /F1 10 Tf 1 0 0 1 72 320 Tm (drive.google.com/file/d/BROKENLINK123456789/vi) Tj ET',
    'BT /F1 10 Tf 1 0 0 1 72 308 Tm (ew?usp=sharing) Tj ET',
  ]).join('\n');
  const compressed = zlib.deflateSync(Buffer.from(content, 'latin1'));
  const annot = (rect, uri) =>
    `<< /Type /Annot /Subtype /Link /Rect [${rect}] /A << /S /URI /URI (${uri}) >> >>`;
  const hexUri = Buffer.from('https://drive.google.com/file/d/HEXFILE1234567890/view', 'latin1').toString('hex');
  const parts = [
    Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'latin1'),
    Buffer.from(`3 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\r\n`, 'latin1'),
    compressed,
    Buffer.from('\r\nendstream\nendobj\n', 'latin1'),
    // sem https://
    Buffer.from(`4 0 obj\n${annot('72 675 160 692', 'drive.google.com/file/d/SEMHTTPS123456789/view')}\nendobj\n`, 'latin1'),
    // redirecionador do Google codificado
    Buffer.from(`5 0 obj\n${annot('72 615 160 632', 'https://www.google.com/url?q=https%3A%2F%2Fdrive.google.com%2Fdrive%2Ffolders%2FREDIRFOLDER1234567&sa=D')}\nendobj\n`, 'latin1'),
    // URI hexadecimal
    Buffer.from(`6 0 obj\n<< /Type /Annot /Subtype /Link /Rect [72 555 160 572] /A << /S /URI /URI <${hexUri}> >> >>\nendobj\n`, 'latin1'),
    // open?id e vídeo direto www
    Buffer.from(`7 0 obj\n${annot('72 495 160 512', 'https://drive.google.com/open?id=OPENPDF1234567890&usp=sharing')}\nendobj\n`, 'latin1'),
    Buffer.from(`8 0 obj\n${annot('72 435 160 452', 'www.cdn.exemplo.com/filme-cinco.mp4')}\nendobj\n`, 'latin1'),
    Buffer.from(`9 0 obj\n${annot('72 375 160 392', 'https://cdn.exemplo.com/filme-seis.m3u8')}\nendobj\n`, 'latin1'),
    Buffer.from('10 0 obj\n<< /Title (Catalogo Completo) >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1'),
  ];
  return Buffer.concat(parts);
}
const manyPdf = parsePdf(makeManyLinksPdf());
assert.ok(manyPdf.links.length >= 7, `PDF com vários links não pode dar zero (achou ${manyPdf.links.length})`);
const imported = await importPdfSource({ buffer: makeManyLinksPdf(), fileName: 'Catalogo Completo.pdf', mediaToken: '' });
assert.equal(imported.source.sourceKind, 'pdf-file', 'PDF importado é uma fonte só');
assert.equal(imported.source.title, 'Catalogo Completo');
assert.ok(imported.pdfLinkCount >= 7, 'contagem real de links do PDF');
assert.equal(imported.mediaLinkCount, (imported.source.driveIndex || []).length, 'contagem de links é só Drive');
assert.ok((imported.source.driveIndex || []).length >= 5, 'links Drive dentro da mesma fonte');
assert.ok(imported.source.items.length >= 2, 'vídeos independentes materializados na mesma fonte');
assert.ok(imported.source.items.every((item) => item.channelId === imported.source.id),
  'nenhum link vira fonte diferente: tudo dentro da fonte do PDF');
const reimported = await importPdfSource({ buffer: makeManyLinksPdf(), fileName: 'Catalogo Completo.pdf', mediaToken: '' });
assert.equal(reimported.source.id, imported.source.id, 'reimportar o mesmo PDF atualiza a mesma fonte');
ok('importar PDF: vários links, contagem real, uma fonte só');


// --- PDF/site Drive: acessar cada link, título antes dele, vincular ---
function makeIndirectPdf() {
  // /URI e /Contents indiretos + título em código de glifo com ToUnicode,
  // como PDF gerado por Canva/Google Docs costuma sair.
  const cmap = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin begincmap',
    '1 begincodespacerange <0000> <FFFF> endcodespacerange',
    '7 beginbfchar',
    '<0001> <004C> <0002> <0075> <0003> <0063> <0004> <0069>',
    '<0005> <006E> <0006> <0064> <0007> <0061>',
    'endbfchar endcmap end end',
  ].join('\n');
  const content = 'BT /F1 14 Tf 1 0 0 1 72 680 Tm <0001000200030004000500060007> Tj ET';
  const parts = [
    Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'latin1'),
    Buffer.from(`3 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`, 'latin1'),
    Buffer.from(`4 0 obj\n<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream\nendobj\n`, 'latin1'),
    Buffer.from('5 0 obj\n<< /Type /Annot /Subtype /Link /Rect [72 655 160 672] /Contents 7 0 R /A << /S /URI /URI 6 0 R >> >>\nendobj\n', 'latin1'),
    Buffer.from('6 0 obj\n(https://drive.google.com/file/d/LUCINDAFILE1234567/view)\nendobj\n', 'latin1'),
    Buffer.from('7 0 obj\n(Lucinda \\(2023\\))\nendobj\n', 'latin1'),
    Buffer.from('8 0 obj\n<< /Type /Annot /Subtype /Link /Rect [72 595 160 612] /A << /S /URI /URI (https://drive.google.com/drive/folders/LUCINDAFOLDER12345) >> >>\nendobj\n', 'latin1'),
    Buffer.from('trailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1'),
  ];
  return Buffer.concat(parts);
}
const indirectPdf = parsePdf(makeIndirectPdf());
assert.ok(indirectPdf.links.some((l) => l.url.includes('LUCINDAFILE1234567')),
  'PDF: /URI indireto não some');
assert.equal(
  indirectPdf.links.find((l) => l.url.includes('LUCINDAFILE1234567'))?.title,
  'Lucinda (2023)', 'PDF: /Contents indireto é o título antes do link');
assert.ok(indirectPdf.textLines.some((line) => line.includes('Lucinda')),
  'PDF: título em código de glifo lê pelo ToUnicode');
const indirectPage = pdfPageResult(makeIndirectPdf(), 'https://exemplo.com/catalogo.pdf', 'Catalogo');
assert.equal(indirectPage.drive.length, 2, 'PDF: arquivo e pasta Drive entram para acessar');
assert.equal(indirectPage.drive[0].title, 'Lucinda (2023)');
// Site com links Drive: título antes da âncora identifica cada link.
const siteDrive = extractDriveContexts(
  '<h2>Lucinda (2023)</h2><a href="https://drive.google.com/file/d/LUCINDAFILE1234567/view">Assistir</a>',
  'MeuSite', 'https://exemplo.com/filmes');
assert.equal(siteDrive[0]?.title, 'Lucinda (2023)', 'site: título antes do link Drive');
// Arquivo genérico com título antes do link é a obra, não some no filtro.
const lucindaSource = {
  videoKey: 'drive_LUCINDAFILE1234567', source: 'drive', title: 'Lucinda',
  rawTitle: 'VID_20240101.mp4', description: 'Lucinda (2023)',
  channelId: 'web_pdf', channelName: 'Catalogo',
  posterUrl: '/api/drive/poster/LUCINDAFILE1234567?mt=x',
  streamUrl: '/api/drive/stream/LUCINDAFILE1234567?mt=x',
  duration: 0, sizeBytes: 0, year: '2023', date: Date.now(), mimeType: 'video/mp4',
};
assert.equal(isRealSourceWork(lucindaSource), true,
  'arquivo genérico titulado pelo PDF/site aparece como filme');
const lucindaCatalog = {
  videoKey: 'catalogo_lucinda', source: 'catalog', title: 'Lucinda',
  rawTitle: 'Lucinda', posterSearchTitle: 'Lucinda', channelId: 'catalogo',
  channelName: 'Catálogo', posterUrl: 'https://exemplo.com/lucinda.jpg',
  streamUrl: '', duration: 0, sizeBytes: 0, year: '2023', date: Date.now(),
  catalogKind: 'movie', catalogOnly: true,
};
const linkedFromSource = linkSourceItems([lucindaSource], [lucindaCatalog], []);
assert.equal(linkedFromSource.length, 1, 'fonte vincula num card só, sem filme novo');
assert.equal(linkedFromSource[0].videoKey, 'catalogo_lucinda', 'card é o do catálogo');
assert.equal(linkedFromSource[0].hasSource, true, 'tocar reconhece a fonte');
assert.equal(linkedFromSource[0].linkedSource?.streamUrl, lucindaSource.streamUrl);
assert.equal(linkedFromSource[0].posterUrl, 'https://exemplo.com/lucinda.jpg', 'capa normal do catálogo');
const linkedFromCatalog = linkCatalogItems([lucindaCatalog], [lucindaSource], []);
assert.equal(linkedFromCatalog[0].hasSource, true, 'catálogo reconhece fonte do PDF/site');
// Sem catálogo: aparece normal com título/capa da fonte e toca.
const sourceOnly = linkSourceItems([lucindaSource], [], []);
assert.equal(sourceOnly.length, 1);
assert.equal(sourceOnly[0].title, 'Lucinda');
assert.equal(sourceOnly[0].hasSource, true);
ok('PDF/site Drive: acessar link, título antes dele, vincular nome/ano sem duplicar');


// --- PDF só links acessíveis, sem texto nenhum ---
function makeLinksOnlyPdf() {
  const annot = (rect, uri) =>
    `<< /Type /Annot /Subtype /Link /Rect [${rect}] /Border [0 0 0] /A << /S /URI /URI (${uri}) >> >>`;
  // Anotações dentro de object stream comprimido, como gerador moderno faz.
  const objects = [
    annot('72 700 300 720', 'https://drive.google.com/file/d/SOLINKFILE12345678/view'),
    annot('72 660 300 680', 'drive.google.com/drive/folders/SOLINKFOLDER123456'),
    annot('72 620 300 640', 'https://cdn.exemplo.com/arquivo-generico-123456.mp4'),
  ];
  let header = '';
  let body = '';
  objects.forEach((object, index) => {
    header += `${10 + index} ${body.length} `;
    body += object;
  });
  const objectStream = zlib.deflateSync(Buffer.from(header + body, 'latin1'));
  return Buffer.concat([
    Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'latin1'),
    Buffer.from(`3 0 obj\n<< /Type /ObjStm /N 3 /First ${header.length} /Length ${objectStream.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
    objectStream,
    Buffer.from('\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1'),
  ]);
}
const linksOnlyPdf = parsePdf(makeLinksOnlyPdf());
assert.equal(linksOnlyPdf.links.length, 3, 'PDF só links: lê os 3 links clicáveis');
assert.ok(linksOnlyPdf.links.every((link) => !link.title), 'PDF só links: nenhum título inventado');
const linksOnlyPage = pdfPageResult(makeLinksOnlyPdf(), 'https://exemplo.com/links.pdf', 'Links');
assert.equal(linksOnlyPage.drive.length, 2, 'PDF só links: Drive arquivo+pasta para acessar');
assert.equal(linksOnlyPage.candidates.length, 1, 'PDF só links: link direto é lido');
assert.equal(linksOnlyPage.candidates[0].documentLink, true);
const linksOnlyImported = await importPdfSource({
  buffer: makeLinksOnlyPdf(), fileName: 'links.pdf', mediaToken: '',
});
assert.equal(linksOnlyImported.pdfLinkCount, 3);
assert.equal(linksOnlyImported.mediaLinkCount, 2, 'link direto não-Drive fora da contagem');
assert.equal((linksOnlyImported.source.driveIndex || []).length, 2);
assert.equal(linksOnlyImported.source.items.length, 0,
  'vídeo direto sem nome específico não aparece; Drive resolve pelo nome real do arquivo');
ok('PDF só links acessíveis, sem texto: lê e acessa, sem inventar nome');

// --- Qualquer arquivo com links: TXT e DOCX/ZIP ---
const txtImported = await importPdfSource({
  buffer: Buffer.from('https://drive.google.com/file/d/TXTFILE12345678901/view\nhttps://cdn.exemplo.com/sereia.mp4\nhttps://cdn.exemplo.com/filme-txt.mp4'),
  fileName: 'links.txt', mediaToken: '',
});
assert.equal(txtImported.pdfLinkCount, 3);
assert.equal((txtImported.source.driveIndex || []).length, 1);
assert.equal(txtImported.source.items.length, 1, 'nome real materializa, genérico sem nome não');
assert.equal(txtImported.source.items[0].title, 'Sereia');
function makeStoredZip(name, content) {
  const nameBuffer = Buffer.from(name);
  const data = Buffer.from(content);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt32LE(data.length, 18);
  header.writeUInt32LE(data.length, 22);
  header.writeUInt16LE(nameBuffer.length, 26);
  return Buffer.concat([header, nameBuffer, data]);
}
const docxPage = genericDocumentPageResult(
  makeStoredZip('word/document.xml',
    '<w:document><w:hyperlink r:id="rId1"><w:t>Filme Docx</w:t></w:hyperlink></w:document>'),
  'https://exemplo.com/links.docx', 'Links',
);
assert.equal(docxPage.document, true, 'DOCX/ZIP abre como documento, sem erro de formato');
const docxImported = await importPdfSource({
  buffer: makeStoredZip('word/_rels/document.xml.rels',
    '<Relationships><Relationship Target="https://drive.google.com/file/d/DOCXFILE1234567890/view"/></Relationships>'),
  fileName: 'links.docx', mediaToken: '',
});
assert.equal((docxImported.source.driveIndex || []).length, 1, 'link dentro do DOCX entra');
ok('qualquer arquivo com links: TXT e DOCX/ZIP sem aviso de formato');


// --- Nome limpo vincula, ano ajuda, aleatório nunca aparece ---
assert.equal(cleanWorkTitle('sereia dominio publico dublado.mkv'), 'Sereia');
assert.equal(cleanWorkTitle('Sereia (2023) Domínio Público Dublado 1080p WEB-DL DUAL-GRUPO.mkv'), 'Sereia');
assert.equal(parseCleanMediaTitle('Sereia (2023) dominio publico dublado.mkv').year, '2023');
assert.equal(cleanSeriesName('Sereia Temporada 2 Dublado 1080p').title, 'Sereia');
assert.equal(cleanSeriesName('Sereia Temporada 2 Dublado 1080p').seasonNumber, 2);
assert.equal(isWorkTitle('YYJÁÉ'), false, 'código aleatório com acento não é obra');
assert.equal(workDisplayTitle({ title: 'YYJÁÉ', rawTitle: 'sereia dominio publico dublado.mkv' }), 'Sereia');
assert.equal(workDisplayTitle({ title: 'YYJ' }), '');
const sereiaSource = {
  videoKey: 'drive_SEREIAFILE1234567', source: 'drive',
  title: 'sereia dominio publico dublado',
  rawTitle: 'sereia dominio publico dublado.mkv',
  channelId: 'web_pdf', channelName: 'Catalogo',
  posterUrl: '/api/drive/poster/SEREIAFILE1234567?mt=x',
  streamUrl: '/api/drive/transcode/SEREIAFILE1234567?mt=x',
  duration: 0, sizeBytes: 0, year: '2023', date: Date.now(), mimeType: 'video/x-matroska',
};
const sereiaCatalog = {
  videoKey: 'catalogo_sereia', source: 'catalog', title: 'Sereia',
  rawTitle: 'Sereia', posterSearchTitle: 'Sereia', channelId: 'catalogo',
  channelName: 'Catálogo', posterUrl: 'https://exemplo.com/sereia.jpg',
  streamUrl: '', duration: 0, sizeBytes: 0, year: '2023', date: Date.now(),
  overview: 'Sinopse normal da Sereia.', catalogKind: 'movie', catalogOnly: true,
};
const sereiaLinked = linkSourceItems([sereiaSource], [sereiaCatalog], []);
assert.equal(sereiaLinked.length, 1, 'Sereia: um card só, sem duplicar');
assert.equal(sereiaLinked[0].title, 'Sereia', 'nome igual limpo, sem domínio público/dublado');
assert.equal(sereiaLinked[0].posterUrl, 'https://exemplo.com/sereia.jpg');
assert.equal(sereiaLinked[0].overview, 'Sinopse normal da Sereia.');
assert.equal(sereiaLinked[0].linkedSource?.streamUrl, sereiaSource.streamUrl);
// Mesmo nome, ano diferente de filme: não vincula no remake errado.
assert.equal(linkCatalogItems([{ ...sereiaCatalog, year: '1989' }], [sereiaSource], [])[0].hasSource, false,
  'ano diferente não vincula filme errado');
// Série em pasta: episódios vinculam na série do catálogo.
const sereiaEpisodes = [1, 2].map((episodeNumber) => ({
  videoKey: `drive_sereia_ep${episodeNumber}`, source: 'drive',
  title: 'Sereia', rawTitle: `Sereia S01E0${episodeNumber} dominio publico dublado.mkv`,
  seriesTitle: 'Sereia', seriesKey: 'sereia', folderName: 'Sereia Temporada 1 Dublado',
  seasonNumber: 1, episodeNumber, channelId: 'web_pdf', channelName: 'Catalogo',
  posterUrl: '', streamUrl: `/api/drive/transcode/ep${episodeNumber}?mt=x`,
  duration: 2700, sizeBytes: 0, year: '2023', date: Date.now(), mimeType: 'video/x-matroska',
}));
const sereiaSeriesCatalog = {
  ...sereiaCatalog, videoKey: 'catalogo_sereia_serie', catalogKind: 'series',
};
const sereiaSeriesLinked = linkSourceItems(groupDuplicateVideos(sereiaEpisodes, true), [sereiaSeriesCatalog], []);
assert.equal(sereiaSeriesLinked.length, 1);
assert.equal(sereiaSeriesLinked[0].episodes?.length, 2, 'pasta de série: episódios dentro do card');
ok('nome limpo: Sereia vincula filme/série pelo nome e ano, sem nome aleatório');

// --- Um vídeo só de 1h e tanto é filme, nunca série de um episódio ---
const longSingle = {
  ...sereiaEpisodes[0], videoKey: 'drive_sereia_filme_longo',
  duration: 3720, episodeNumber: 1,
};
assert.equal(mediaKindOf(longSingle), 'movie');
const longGrouped = groupDuplicateVideos([longSingle], true);
assert.equal(longGrouped.length, 1);
assert.equal(longGrouped[0].episodes, undefined, 'não vira série de um episódio');
assert.equal(longGrouped[0].episodeNumber, undefined);
const longLinked = linkSourceItems(longGrouped, [sereiaCatalog], []);
assert.equal(longLinked[0].catalogKind, 'movie', 'vincula como filme');
assert.equal(longLinked[0].hasSource, true);
ok('vídeo único de 1h e tanto: filme, vincula como filme');

// --- Formato iPhone: Drive/site/Telegram convertem o que não toca ---
for (const name of ['filme.mkv', 'filme.avi', 'filme.ts', 'filme.wmv', 'filme.rmvb', 'filme.mpd']) {
  assert.equal(needsTranscodeForIphone({ fileName: name }), true, `${name} converte`);
}
for (const name of ['filme.mp4', 'filme.mov', 'filme.m4v', 'filme.m3u8']) {
  assert.equal(needsTranscodeForIphone({ fileName: name }), false, `${name} toca direto`);
}
assert.equal(needsTranscodeForIphone({ url: '/api/drive/stream/ABC?mt=x', mimeType: 'video/x-matroska' }), true,
  'Drive antigo salvo MKV abre convertido');
assert.equal(needsTranscodeForIphone({ url: '/api/web-source/stream?url=https%3A%2F%2Fx.exemplo%2Ffilme.avi' }), true,
  'site AVI converte');
ok('playback: formato incompatível converte em Drive/site/Telegram');





// --- Script minificado ao redor do link não vira título/contexto ---
const codeJunk = 'a return a?a height/a rows:0 SUa=function a return a qj?a TD:a Yc TUa-function a,b a=a Yc*';
const codePageWithRealName = `<html><head><title>${codeJunk}</title></head><body>
  <h2>Sereia (2023)</h2>
  <script>${codeJunk}; var file = "https://cdn.exemplo.com/arquivo-generico-123456.mp4";</script>
</body></html>`;
const codeCandidates = extractVideoCandidates(codePageWithRealName, 'https://fonte-codigo.exemplo/catalogo');
assert.equal(codeCandidates.length, 1, 'nome real antes do script salva o vídeo');
assert.equal(codeCandidates[0].title, 'Sereia (2023)');
assert.equal(/return|function|rows:/.test(codeCandidates[0].context || ''), false, 'contexto sem código');
const codePageNoName = `<html><head><title>${codeJunk}</title></head><body>
  <script>${codeJunk}; var file = "https://cdn.exemplo.com/arquivo-generico-123456.mp4";</script>
</body></html>`;
assert.deepEqual(extractVideoCandidates(codePageNoName, 'https://fonte-codigo.exemplo/sem-nome'), [],
  'código + arquivo genérico, sem nome específico: nada aparece');
const codeDrive = extractDriveContexts(
  `<h2>Lucinda (2023)</h2><script>${codeJunk}; var u = "https://drive.google.com/file/d/LUCINDACODE1234567/view";</script>`,
  codeJunk,
  'https://fonte-codigo.exemplo/drive',
);
assert.equal(codeDrive.length, 1);
assert.equal(codeDrive[0].title, 'Lucinda (2023)', 'Drive em script usa título real antes do link');
assert.equal(/return|function|rows:/.test(codeDrive[0].context), false, 'contexto Drive sem código');
const codeDriveNoName = extractDriveContexts(
  `<script>${codeJunk}; var u = "https://drive.google.com/file/d/SEMnomE12345678901/view";</script>`,
  codeJunk,
  'https://fonte-codigo.exemplo/drive-sem-nome',
);
assert.equal(codeDriveNoName[0].title, '');
assert.equal(/return|function|rows:/.test(codeDriveNoName[0].context), false);
collectWebCandidates('https://fonte-codigo.exemplo/coletar', [{
  url: 'https://cdn.exemplo.com/arquivo-generico-123456.mp4', title: codeJunk,
  posterUrl: '', pageUrl: 'https://fonte-codigo.exemplo/coletar', kind: 'script',
  context: codeJunk, documentLink: true,
}]);
assert.equal(driveMaterializedSnapshot('https://fonte-codigo.exemplo/coletar').items.length, 0,
  'candidato código/sem nome não materializa');
collectWebCandidates('https://fonte-codigo.exemplo/coletar-real', [{
  url: 'https://cdn.exemplo.com/sereia-2023-dublado.mp4', title: codeJunk,
  posterUrl: '', pageUrl: 'https://fonte-codigo.exemplo/coletar-real', kind: 'script',
  context: codeJunk, documentLink: true,
}]);
assert.equal(driveMaterializedSnapshot('https://fonte-codigo.exemplo/coletar-real').items[0]?.title, 'Sereia',
  'arquivo com nome real materializa limpo mesmo com título código');
ok('script código: não vira título/contexto, nome real salva, sem nome some');

console.log(`\n${passed} grupos de teste passaram.`);
