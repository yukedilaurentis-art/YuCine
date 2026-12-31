// Fixture local: site sem vídeo próprio, player/servidor externo.
// Rodar: npx tsx scripts/test-embed-servidor.mjs
import assert from 'node:assert/strict';
import {
  cleanOfficialPageUrl,
  collectWebCandidates,
  driveMaterializedSnapshot,
  extractPlayerApiCalls,
  extractPlayerContexts,
  extractVideoCandidates,
  groupWebServerAlternatives,
  mergeDriveIndexEntries,
  orderServerAlternatives,
  proxyStreamUrl,
  rewriteDashManifest,
  rewriteHlsManifest,
} from '../server/webSource.ts';
import { linkCatalogItems, linkSourceItems } from '../src/lib/catalogLink.ts';
import { isRealSourceWork, isWorkTitle } from '../shared/workFilter.ts';

let passed = 0;
const ok = (name) => { passed += 1; console.log(`ok - ${name}`); };

// Site lista o filme e embute servidor de outro domínio.
const siteHtml = `<!doctype html><html><head>
<title>Assistir Sereia (2023) online</title>
<meta property="og:image" content="https://capas.exemplo.com/sereia.jpg">
</head><body>
<h2>Sereia (2023)</h2>
<iframe src="https://player.exemplo.net/embed/abc123" allowfullscreen></iframe>
<button data-server="srv9" data-title="Sereia (2023)">Servidor 2</button>
<button onclick="loadPlayer('https://embed.exemplo.org/watch/xyz')">Servidor 3</button>
<select><option value="https://player.exemplo.net/embed/def456">Servidor 4</option></select>
<script>const api = "/api/player/{id}";</script>
</body></html>`;
const contexts = extractPlayerContexts(siteHtml, 'https://site.exemplo.com/filme/sereia');
assert.ok(contexts.some((entry) => entry.url.includes('player.exemplo.net/embed/abc123')
  && entry.title.includes('Sereia') && entry.refererUrl.includes('site.exemplo.com')), 'iframe com título antes');
assert.ok(contexts.some((entry) => entry.url.includes('/api/player/srv9')
  && entry.title.includes('Sereia')), 'data-server + molde público');
assert.ok(contexts.some((entry) => entry.url.includes('embed.exemplo.org/watch/xyz')), 'onclick servidor');
assert.ok(contexts.some((entry) => entry.url.includes('/embed/def456')), 'option servidor');
ok('embed: iframe/data-server/onclick/select com nome da obra');

// API pública do player, sem auth/senha.
const apiHtml = `<html><head><title>Sereia (2023)</title></head><body><h1>Sereia</h1>
<script>
fetch('/api/player/source', { method: 'POST', body: JSON.stringify({ id: 'abc123', server: '2' }) });
axios.get('/api/video/stream?id=abc123');
fetch('/login', { method: 'POST', body: JSON.stringify({ password: 'x' }) });
</script>
<form action="/player/server" method="post">
<input type="hidden" name="video_id" value="abc123"><button>Servidor</button>
</form></body></html>`;
const calls = extractPlayerApiCalls(apiHtml, 'https://player.exemplo.net/embed/abc123');
assert.ok(calls.some((call) => call.method === 'POST' && call.url.endsWith('/api/player/source')
  && JSON.parse(call.body).id === 'abc123' && call.title.includes('Sereia')), 'fetch POST player API');
assert.ok(calls.some((call) => call.url.includes('/api/video/stream')), 'axios player API');
assert.ok(calls.some((call) => call.method === 'POST' && call.url.endsWith('/player/server')
  && call.body.includes('video_id=abc123')), 'form servidor');
assert.ok(!calls.some((call) => /login|password/i.test(`${call.url} ${call.body || ''}`)), 'auth/senha fora');
ok('player API pública: fetch/axios/form, login fora');

// Página do servidor externo: setup genérico herda Sereia.
const playerHtml = `<html><head><title>Player</title></head><body>
<script>
jwplayer('p').setup({ file: 'https://cdn.exemplo.net/hls/abc/master.m3u8' });
hls.loadSource('https://cdn.exemplo.net/hls/abc/master.m3u8');
video.src = 'https://cdn.exemplo.net/files/abc.mp4';
</script></body></html>`;
const inherited = {
  title: 'Sereia (2023)',
  posterUrl: 'https://capas.exemplo.com/sereia.jpg',
  context: 'Sereia (2023)',
  refererUrl: 'https://player.exemplo.net/embed/abc123',
  originUrl: 'https://site.exemplo.com/filme/sereia',
};
const candidates = extractVideoCandidates(playerHtml, inherited.refererUrl, inherited);
assert.ok(candidates.some((candidate) => candidate.url.endsWith('/master.m3u8')
  && candidate.title.includes('Sereia') && candidate.refererUrl === inherited.refererUrl
  && candidate.originUrl === inherited.originUrl), 'HLS setup herdou título/referer');
assert.ok(candidates.some((candidate) => candidate.url.endsWith('/abc.mp4')), 'video.src');
ok('servidor externo: setup HLS/MP4 com nome limpo');

// Materializa na fonte, contagem só Drive, stream com ref/oref.
const sourceUrl = 'https://site-embed.exemplo.com/catalogo';
mergeDriveIndexEntries(sourceUrl, [{
  url: 'https://drive.google.com/file/d/ABCDEFGHIJKLMNOP/view',
  id: 'ABCDEFGHIJKLMNOP', kind: 'file', title: 'Outro Filme',
  context: 'Outro Filme', pageUrl: sourceUrl, foundAt: Date.now(),
}]);
collectWebCandidates(sourceUrl, candidates.filter((candidate) => candidate.url.endsWith('.m3u8')));
const snapshot = driveMaterializedSnapshot(sourceUrl);
assert.equal(snapshot.linkCount, 1, 'externo não entra na contagem Drive');
const sereia = snapshot.items.find((item) => item.title === 'Sereia');
assert.ok(sereia, 'Sereia materializada');
assert.ok(sereia.streamUrl.includes('&ref=') && sereia.streamUrl.includes('&oref='), 'stream ref/oref');
assert.equal(isRealSourceWork(sereia), true, 'obra real');
ok('fonte embed: materializa, contagem só Drive, ref/oref');

// Vincula no catálogo pelo nome limpo, sem duplicar card.
const catalog = [{
  videoKey: 'catalogo_sereia', source: 'catalog', title: 'Sereia', rawTitle: 'Sereia',
  posterSearchTitle: 'Sereia', channelId: 'catalogo', channelName: 'Catálogo',
  posterUrl: 'https://capas.exemplo.com/sereia-oficial.jpg',
  streamUrl: '', duration: 0, sizeBytes: 0, year: '2023', date: Date.now(),
  catalogKind: 'movie',
}];
const linked = linkCatalogItems(catalog, [sereia], []);
assert.equal(linked.length, 1, 'um card só');
assert.equal(linked[0].hasSource, true, 'catálogo com fonte');
assert.ok(linked[0].linkedSource?.streamUrl.includes('master.m3u8'), 'toca pelo servidor externo');
assert.equal(linkSourceItems([sereia], catalog, []).length, 1, 'fonte não duplica');
ok('vínculo catálogo: nome limpo, sem duplicar');

// Referer privado nunca entra; manifest propaga ref/oref.
assert.ok(!proxyStreamUrl('https://cdn.exemplo.net/a.m3u8', 'T', 'http://127.0.0.1/admin', 'http://10.0.0.1/')
  .includes('ref='), 'referer privado fora');
const hls = rewriteHlsManifest('#EXTM3U\nseg1.ts\n', 'https://cdn.exemplo.net/hls/master.m3u8', 'T',
  inherited.refererUrl, inherited.originUrl);
assert.ok(hls.includes('&ref=') && hls.includes('&oref='), 'HLS segmento ref/oref');
const dash = rewriteDashManifest('<MPD><Period><AdaptationSet><SegmentTemplate media="seg-$Number$.m4s"/></AdaptationSet></Period></MPD>',
  'https://cdn.exemplo.net/dash/manifest.mpd', 'T', inherited.refererUrl, inherited.originUrl);
assert.ok(dash.includes('&amp;ref=') && dash.includes('$Number$'), 'DASH segmento ref/template');
ok('SSRF referer + HLS/DASH ref/oref');

// Nome aleatório/código continua fora.
for (const title of ['YYJÁÉ', 'a return a?a height/a rows:0 SUa=function(x){}', '@canal123', 'IMG_4821', 'x9k2p8q7z']) {
  assert.equal(isWorkTitle(title), false, `${title} oculto`);
}
assert.equal(isWorkTitle('Sereia'), true, 'Sereia dentro');
ok('títulos lixo/aleatórios ocultos');


// Servidor 1/2: rótulo não é título, válido é escolhido, outro é alternativa.
const serverHtml = `<html><head><title>Historia Boa (2024)</title></head><body>
<h2>Historia Boa (2024)</h2>
<a href="https://player.exemplo.net/embed/um">Servidor 1</a>
<a href="https://player.exemplo.net/embed/dois">Servidor 2</a>
</body></html>`;
const serverContexts = extractPlayerContexts(serverHtml, 'https://site.exemplo/filme/historia-boa?token=segredo');
assert.deepEqual(serverContexts.map((entry) => entry.serverIndex), [1, 2]);
assert.ok(serverContexts.every((entry) => entry.title.includes('Historia Boa')));
assert.ok(serverContexts.every((entry) => !/token|segredo/.test(entry.officialPageUrl || '')));
const ordered = await orderServerAlternatives(
  serverContexts.map((entry) => ({ url: entry.url, serverIndex: entry.serverIndex })),
  async (option) => ({ valid: option.serverIndex === 2, reason: option.serverIndex === 2 ? 'ok' : 'http' }),
);
assert.equal(ordered[0].serverIndex, 2, 'válido primeiro sem escolha manual');
assert.equal(ordered[1].serverIndex, 1, 'inválido como alternativa');
const altItems = collectWebCandidates('https://site-alt.exemplo/filme/historia-boa', [1, 2].map((n) => ({
  url: `https://cdn.exemplo.net/historia-boa/s${n}.m3u8`,
  title: 'Historia Boa (2024)', posterUrl: '',
  pageUrl: 'https://site-alt.exemplo/filme/historia-boa?token=segredo',
  kind: 'link', context: 'Historia Boa (2024)', documentLink: true,
  provenVideo: true, serverIndex: n,
  refererUrl: `https://player.exemplo.net/embed/${n}`,
  originUrl: 'https://site-alt.exemplo/filme/historia-boa',
})));
const grouped = groupWebServerAlternatives(
  [...altItems].sort((a, b) => Number(b.streamUrl.includes('s2')) - Number(a.streamUrl.includes('s2'))));
assert.equal(grouped.length, 1);
assert.ok(grouped[0].streamUrl.includes('s2.m3u8'), 'reproduz pelo servidor válido');
assert.equal(grouped[0].alternatives.length, 1);
assert.ok(!/token|segredo/.test(grouped[0].officialPageUrl || ''));
assert.equal(cleanOfficialPageUrl('https://exemplo.com/login?token=x'), '');
ok('servidor 1/2: válido escolhido, alternativa, officialPageUrl limpo');

console.log(`\n${passed} grupos embed passaram.`);

process.exit(0);
