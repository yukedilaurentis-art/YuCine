// Regressões da auditoria da fonte interna (sem rede; Drive com fetch stub).
// Rodar: npx tsx scripts/test-prompt-fonte-interna.mjs
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import {
  extractVideoCandidates,
  isLikelyVideoEndpoint,
  playerCookiesFor,
  rememberPlayerCookies,
  rewriteDashManifest,
  rewriteHlsManifest,
  sequelAfterTitle,
  sniffManifestKind,
} from '../server/webSource.ts';
import { driveItemsFromLinks, parseDriveRange, streamDriveVideo } from '../server/drive.ts';
import { cleanWorkTitle, parseCleanMediaTitle } from '../shared/titleParser.ts';
import { isRealSourceWork } from '../shared/workFilter.ts';
import { linkCatalogItems } from '../src/lib/catalogLink.ts';

let passed = 0;
const ok = (name) => { passed += 1; console.log(`ok - ${name}`); };

// 1. Manifesto sem extensão farejado pelo conteúdo + HLS URI='...'
assert.equal(sniffManifestKind('#EXTM3U\n#EXTINF:6,\nseg1.ts'), 'hls');
assert.equal(sniffManifestKind('\uFEFF  #EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv'), 'hls');
assert.equal(sniffManifestKind('<?xml version="1.0"?><MPD><Period/></MPD>'), 'dash');
assert.equal(sniffManifestKind('<MPD xmlns="urn:mpeg:dash"><Period/></MPD>'), 'dash');
assert.equal(sniffManifestKind('<html><body>#EXTM3U</body></html>'), null, 'HTML não é manifesto');
assert.equal(sniffManifestKind('texto qualquer'), null);
const hls = rewriteHlsManifest([
  '#EXTM3U',
  "#EXT-X-KEY:METHOD=AES-128,URI='chave.bin'",
  '#EXT-X-MAP:URI="init.mp4"',
  '#EXTINF:6,',
  'seg1.ts',
].join('\n'), 'https://cdn.exemplo.com/vod/filme/lista', 'tok', 'https://exemplo.com/filme');
assert.ok(hls.includes("URI=\"/api/web-source/stream?url=https%3A%2F%2Fcdn.exemplo.com%2Fvod%2Ffilme%2Fchave.bin"),
  'HLS URI com aspas simples reescrita pelo proxy');
assert.ok(hls.includes('init.mp4') && hls.includes('seg1.ts'), 'HLS mapa/segmento presentes');
assert.ok(!/^seg1\.ts$/m.test(hls), 'segmento HLS não fica relativo solto');
ok('1 manifesto sem extensão farejado + HLS URI aspas simples');

// 2. DASH BaseURL diretório + SegmentTemplate: template dentro do url
// do proxy, nunca depois da query; hierarquia MPD>Period>Adaptation.
const dash = rewriteDashManifest(`<?xml version="1.0"?>
<MPD><BaseURL>https://cdn.exemplo.com/vod/</BaseURL>
<Period><BaseURL>filme/</BaseURL>
<AdaptationSet mimeType="video/mp4"><BaseURL>hd/</BaseURL>
<SegmentTemplate timescale="1" initialization="init-$RepresentationID$.m4s" media="seg-$Number%05d$.m4s"/>
<Representation id="v1" bandwidth="1000"/>
</AdaptationSet></Period></MPD>`,
'https://exemplo.com/player/manifest', 'tok', 'https://exemplo.com/filme');
const mediaAttr = /media="([^"]+)"/.exec(dash)[1].replace(/&amp;/g, '&');
// Placeholder fica literal para o player substituir ($Number%05d$);
// ele está dentro do parâmetro url, antes do &mt= do proxy.
assert.ok(mediaAttr.includes(
  'url=' + encodeURIComponent('https://cdn.exemplo.com/vod/filme/hd/seg-')
  + '$Number%05d$.m4s&mt=tok'),
  'DASH template resolvido contra BaseURL hierárquico, dentro do url do proxy');
const initAttr = /initialization="([^"]+)"/.exec(dash)[1].replace(/&amp;/g, '&');
assert.equal(new URL(initAttr, 'https://yucine.invalid').searchParams.get('url'),
  'https://cdn.exemplo.com/vod/filme/hd/init-$RepresentationID$.m4s');
assert.ok(!dash.includes('<BaseURL>'), 'BaseURL de diretório removido após resolver');
// BaseURL com token na query: segmento herda, template continua no url.
const dashToken = rewriteDashManifest(
  '<MPD><Period><AdaptationSet><BaseURL>https://cdn.exemplo.com/vod/?token=abc</BaseURL>'
  + '<SegmentTemplate media="seg-$Number$.m4s"/><Representation id="v1"/></AdaptationSet></Period></MPD>',
  'https://exemplo.com/manifest', 'tok');
const tokenMedia = /media="([^"]+)"/.exec(dashToken)[1].replace(/&amp;/g, '&');
assert.equal(new URL(tokenMedia, 'https://yucine.invalid').searchParams.get('url'),
  'https://cdn.exemplo.com/vod/seg-$Number$.m4s?token=abc');
// Representation com BaseURL próprio + template compartilhado.
const dashReps = rewriteDashManifest(
  '<MPD><Period><AdaptationSet>'
  + '<SegmentTemplate media="seg-$Number$.m4s"/>'
  + '<Representation id="a"><BaseURL>https://cdn.exemplo.com/a/</BaseURL></Representation>'
  + '<Representation id="b"><BaseURL>https://cdn.exemplo.com/b/</BaseURL></Representation>'
  + '</AdaptationSet></Period></MPD>',
  'https://exemplo.com/manifest', 'tok');
const repUrls = [...dashReps.matchAll(/media="([^"]+)"/g)]
  .map((m) => new URL(m[1].replace(/&amp;/g, '&'), 'https://yucine.invalid').searchParams.get('url'));
assert.deepEqual(repUrls.sort(), [
  'https://cdn.exemplo.com/a/seg-$Number$.m4s',
  'https://cdn.exemplo.com/b/seg-$Number$.m4s',
], 'DASH template por Representation com BaseURL próprio');
ok('2 DASH BaseURL hierárquico + SegmentTemplate sem template após query');

// 3. Cookie público por host/path, sem vazar para outro host.
rememberPlayerCookies('https://player.exemplo.com/vod/filme/lista', 'https://exemplo.com/filme', {
  'set-cookie': ['sessao=abc; Path=/vod; Secure', 'outro=xyz; Domain=exemplo.com; Path=/'],
});
assert.ok(playerCookiesFor('https://player.exemplo.com/vod/filme/variante', '')
  .includes('sessao=abc'), 'variante no mesmo host/path recebe cookie');
assert.ok(playerCookiesFor('https://player.exemplo.com/vod/outro/seg1.ts', '')
  .includes('sessao=abc'), 'segmento sob o path recebe cookie');
assert.ok(!playerCookiesFor('https://player.exemplo.com/fora/seg1.ts', '')
  .includes('sessao=abc'), 'fora do path não recebe');
assert.ok(!playerCookiesFor('https://cdn.outro.com/vod/filme/seg1.ts', '')
  .includes('sessao=abc'), 'host diferente não recebe (sem vazar)');
assert.ok(playerCookiesFor('https://cdn.exemplo.com/qualquer/seg.ts', '')
  .includes('outro=xyz'), 'Domain pai vale para subdomínio');
assert.ok(!playerCookiesFor('http://player.exemplo.com/vod/filme/seg.ts', '')
  .includes('sessao=abc'), 'cookie Secure não vai por http');
rememberPlayerCookies('https://player.exemplo.com/vod/filme/lista', '', {
  'set-cookie': ['sessao=; Path=/vod; Max-Age=0'],
});
assert.ok(!playerCookiesFor('https://player.exemplo.com/vod/filme/seg.ts', '')
  .includes('sessao='), 'Max-Age=0 apaga o cookie');
ok('3 cookie do player por host/path sem vazar');

// 4. Endpoint sem extensão entra para prova leve, não vira item sem provar.
for (const raw of [
  'https://exemplo.com/watch/abc123',
  'https://exemplo.com/v/xyz789',
  'https://exemplo.com/player?id=42',
  'https://exemplo.com/get_video?id=42',
  'https://cdn.exemplo.com/hls/abc123',
]) assert.equal(isLikelyVideoEndpoint(new URL(raw)), true, raw);
assert.equal(isLikelyVideoEndpoint(new URL('https://exemplo.com/filme/abc')), false);
assert.equal(isLikelyVideoEndpoint(new URL('https://exemplo.com/watch/foto.jpg')), false);
const candidates = extractVideoCandidates(`
  <h2>Filme Bom</h2><a href="/watch/abc123">Filme Bom</a>
  <h2>Outro Filme</h2><a href="/v/xyz789">Outro Filme</a>
  <h2>Terceiro Filme</h2><iframe src="/player?id=42" title="Terceiro Filme"></iframe>
  <h2>Quarto Filme</h2><a href="/get_video?id=7">Quarto Filme</a>
  <video src="/watch/direto123" title="Quinto Filme"></video>
`, 'https://exemplo.com/catalogo');
const byUrl = new Map(candidates.map((c) => [c.url, c]));
for (const url of [
  'https://exemplo.com/watch/abc123',
  'https://exemplo.com/v/xyz789',
  'https://exemplo.com/player?id=42',
  'https://exemplo.com/get_video?id=7',
]) {
  assert.ok(byUrl.has(url), `candidato entra: ${url}`);
  assert.equal(byUrl.get(url).needsProbe, true, `prova leve pendente: ${url}`);
  assert.ok(!byUrl.get(url).provenVideo, `não provado ainda: ${url}`);
}
assert.equal(byUrl.get('https://exemplo.com/watch/direto123')?.provenVideo, true,
  'tag <video> é contexto forte de player');
// workFilter não barra stream interno provável já provado/criado.
assert.equal(isRealSourceWork({
  title: 'Filme Bom', source: 'website', provenVideo: true,
  streamUrl: '/api/web-source/stream?url=' + encodeURIComponent('https://exemplo.com/watch/abc123') + '&mt=x',
}), true, 'stream interno provável com título de obra não é barrado');
assert.equal(isRealSourceWork({
  title: 'Filme Bom', source: 'website',
  streamUrl: '/api/web-source/stream?url=' + encodeURIComponent('https://exemplo.com/pagina/abc123') + '&mt=x',
}), false, 'página qualquer sem prova continua fora');
ok('4 endpoint sem extensão para prova leve + workFilter provável');

// 5. Nome: palavra legítima fica, ano até 2035, temporada sem episódio.
assert.equal(cleanWorkTitle('Free Guy (2021) 1080p WEB-DL.mkv'), 'Free Guy');
assert.equal(cleanWorkTitle('Full Metal Jacket 1987 BluRay.mkv'), 'Full Metal Jacket');
assert.equal(cleanWorkTitle('Drive (2011) Dublado.mkv'), 'Drive');
assert.equal(cleanWorkTitle('The Final Destination (2009).mkv'), 'The Final Destination');
assert.equal(cleanWorkTitle('Sereia (2023) Domínio Público Dublado 1080p.mkv'), 'Sereia');
assert.equal(cleanWorkTitle('Sereia Free 1080p.mkv'), 'Sereia', 'cauda de release continua saindo');
assert.equal(parseCleanMediaTitle('Filme Futuro (2032) Dublado.mkv').year, '2032');
assert.equal(parseCleanMediaTitle('Filme Futuro (2035)').year, '2035');
assert.equal(parseCleanMediaTitle('Filme Futuro (2036)').year, '', 'acima de 2035 não é ano da obra');
const temporada = parseCleanMediaTitle('Sereia Temporada 2');
assert.equal(temporada.cleanTitle, 'Sereia');
assert.equal(temporada.seriesTitle, 'Sereia');
assert.equal(temporada.seasonNumber, 2);
assert.equal(temporada.episodeNumber, undefined);
ok('5 nome legítimo, ano até 2035, Sereia Temporada 2 é série');

// 6. Vínculo: continuação e remake de série não vinculam na base.
const catalogItem = (title, year, kind = 'movie') => ({
  videoKey: `catalogo_${title}_${year}`, source: 'catalog', title,
  rawTitle: title, posterSearchTitle: title, channelId: 'catalogo',
  channelName: 'Catálogo', posterUrl: 'https://exemplo.com/capa.jpg',
  streamUrl: '', duration: 0, sizeBytes: 0, year, date: Date.now(),
  catalogKind: kind, catalogOnly: true,
});
const sourceItem = (title, year, extra = {}) => ({
  videoKey: `drive_${title.replace(/\W+/g, '_')}_${year}`, source: 'drive',
  title, rawTitle: `${title}.mkv`, channelId: 'web_fonte', channelName: 'Fonte',
  posterUrl: '', streamUrl: '/api/drive/stream/ABC123456789?mt=x',
  duration: 5400, sizeBytes: 0, year, date: Date.now(), mimeType: 'video/mp4',
  ...extra,
});
assert.equal(
  linkCatalogItems([catalogItem('Esqueceram de Mim', '1990')],
    [sourceItem('Esqueceram de Mim 2', '1992')], [])[0].hasSource,
  false, 'Esqueceram de Mim 2 não vincula no card base');
assert.equal(
  linkCatalogItems([catalogItem('Historia Boa', '2020')],
    [sourceItem('Historia Boa Parte 2', '2020')], [])[0].hasSource,
  false, 'Filme Parte 2 não vincula no card base');
assert.equal(
  linkCatalogItems([catalogItem('Historia Boa Parte 2', '2020')],
    [sourceItem('Historia Boa Parte 2', '2020')], [])[0].hasSource,
  true, 'Parte 2 vincula no card da Parte 2');
const remakeCatalog = catalogItem('Sereia', '2010', 'series');
const remakeSource = sourceItem('Sereia', '2024', {
  seriesTitle: 'Sereia', seriesKey: 'sereia', seasonNumber: 1, episodeNumber: 1,
  duration: 2700,
});
assert.equal(linkCatalogItems([remakeCatalog], [remakeSource], [])[0].hasSource,
  false, 'remake de série mesmo título ano diferente não vincula');
assert.equal(linkCatalogItems([catalogItem('Sereia', '2024', 'series')],
  [remakeSource], [])[0].hasSource, true, 'série mesmo ano vincula');
// findInWebSource: subconjunto não casa continuação.
assert.equal(sequelAfterTitle(['esqueceram', 'mim'], 'Esqueceram de Mim 2'), true);
assert.equal(sequelAfterTitle(['filme'], 'Filme Parte 2'), true);
assert.equal(sequelAfterTitle(['esqueceram', 'mim'], 'Esqueceram de Mim'), false);
assert.equal(sequelAfterTitle(['sereia'], 'Sereia Temporada 2 Episódio 1'), false,
  'temporada/episódio de série não é continuação');
assert.equal(sequelAfterTitle(['filme', 'parte', '2'], 'Filme Parte 2'), false);
ok('6 continuação/remake não vinculam; find não casa subconjunto');

// 7. Drive: coleção não vira série, episódios ordenados, suffix range.
const folderHtml = (entries) => entries.map(([id, name]) =>
  `<div class="flip-entry" id="entry-${id}"><div class="flip-entry-title">${name}</div></div>`).join('');
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  const text = String(url);
  if (text.includes('embeddedfolderview') && text.includes('COLECAOFOLDER123')) {
    return new Response(folderHtml([
      ['FREEGUYFILE12345', 'Free Guy (2021).mkv'],
      ['DRIVEFILE1234567', 'Drive (2011).mkv'],
      ['FULLMETALFILE123', 'Full Metal Jacket (1987).mkv'],
    ]), { status: 200, headers: { 'content-type': 'text/html' } });
  }
  if (text.includes('embeddedfolderview') && text.includes('SEREIAFOLDER1234')) {
    return new Response(folderHtml([
      ['SEREIAEP10FILE12', 'Sereia S02E10.mkv'],
      ['SEREIAEP2FILE123', 'Sereia S02E02.mkv'],
      ['SEREIAEP1FILE123', 'Sereia S02E01.mkv'],
    ]), { status: 200, headers: { 'content-type': 'text/html' } });
  }
  if (text.includes('/file/d/COLECAOFOLDER123/')) {
    return new Response('<meta property="og:title" content="Coleção da Família">',
      { status: 200, headers: { 'content-type': 'text/html' } });
  }
  if (text.includes('/file/d/SEREIAFOLDER1234/')) {
    return new Response('<meta property="og:title" content="Sereia Temporada 2">',
      { status: 200, headers: { 'content-type': 'text/html' } });
  }
  if (text.includes('uc?export=download')) {
    const body = Buffer.alloc(1000, 7);
    return new Response(body, {
      status: 200,
      headers: { 'content-type': 'video/mp4', 'content-length': '1000' },
    });
  }
  return new Response('', { status: 404 });
};
try {
  const collection = await driveItemsFromLinks({
    links: [{ kind: 'folder', id: 'COLECAOFOLDER123' }], caption: '',
    channelId: 'web_fonte', channelName: 'Fonte', mediaToken: 'x',
    date: Date.now(), messageId: 0,
  });
  assert.equal(collection.length, 3, 'coleção: 3 filmes');
  assert.ok(collection.every((item) => !item.episodeNumber && !item.seriesKey),
    'coleção com filmes nomeados diferentes não vira série de episódios');
  assert.deepEqual(collection.map((item) => item.title).sort(),
    ['Drive', 'Free Guy', 'Full Metal Jacket']);
  const series = await driveItemsFromLinks({
    links: [{ kind: 'folder', id: 'SEREIAFOLDER1234' }], caption: '',
    channelId: 'web_fonte', channelName: 'Fonte', mediaToken: 'x',
    date: Date.now(), messageId: 0,
  });
  assert.deepEqual(series.map((item) => item.episodeNumber), [1, 2, 10],
    'episódios ordenados por número, não pela listagem');
  assert.ok(series.every((item) => item.seasonNumber === 2 && item.seriesTitle === 'Sereia'));

  assert.deepEqual(parseDriveRange('bytes=-500', 1000), { start: 500, end: 999, suffix: 500 });
  assert.deepEqual(parseDriveRange('bytes=10-19', 1000), { start: 10, end: 19 });
  assert.equal(parseDriveRange('bytes=-0', 1000), null);
  const chunks = [];
  const res = new Writable({
    write(chunk, _enc, cb) { chunks.push(Buffer.from(chunk)); cb(); },
  });
  res.headers = {};
  res.statusCode = 0;
  res.status = (code) => { res.statusCode = code; return res; };
  res.setHeader = (name, value) => { res.headers[name.toLowerCase()] = value; };
  res.json = () => res;
  await streamDriveVideo(
    { method: 'GET', headers: { range: 'bytes=-500' } }, res, 'SUFFIXFILE123456');
  await new Promise((resolve) => res.on('finish', resolve));
  assert.equal(res.statusCode, 206);
  assert.equal(res.headers['content-range'], 'bytes 500-999/1000');
  assert.equal(Buffer.concat(chunks).length, 500, 'suffix entrega só os últimos bytes');
} finally {
  globalThis.fetch = realFetch;
}
ok('7 Drive coleção, ordem de episódios e suffix range');

console.log(`\n${passed} grupos ok`);
