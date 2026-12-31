import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  isCompleteYouTubeWork,
  parseYouTubeDurationText,
  parseYouTubeSourceUrl,
  parseYouTubePage,
  browseYouTubeWorks,
  searchYouTubeWorks,
} from '../server/youtubeSource.ts';
import { isRealSourceWork } from '../shared/workFilter.ts';
import { isYouTubeSourceItem, linkCatalogItems, linkSourceItems, withoutYouTubeSourceItems } from '../src/lib/catalogLink.ts';

const page = (data, title = 'YouTube') =>
  `<html><head><title>${title} - YouTube</title></head><body><script>var ytInitialData = ${JSON.stringify(data)};</script></body></html>`;
const videoPage = (details) =>
  `<html><head><title>${details.title} - YouTube</title></head><body><script>var ytInitialPlayerResponse = ${JSON.stringify({ playabilityStatus: { status: 'OK' }, videoDetails: details })};</script></body></html>`;
const renderer = (videoId, title, duration, channel = 'Canal Filmes') => ({
  videoRenderer: {
    videoId,
    title: { runs: [{ text: title }] },
    lengthText: { simpleText: duration },
    ownerText: { runs: [{ text: channel }] },
  },
});

// Links aceitos: vídeo, playlist, canal, busca. Shorts fora.
assert.equal(parseYouTubeSourceUrl('https://youtu.be/abcdefghijk').kind, 'video');
assert.equal(parseYouTubeSourceUrl('https://www.youtube.com/watch?v=abcdefghijk').videoId, 'abcdefghijk');
assert.equal(parseYouTubeSourceUrl('https://www.youtube.com/playlist?list=PL123').kind, 'playlist');
assert.equal(parseYouTubeSourceUrl('https://www.youtube.com/@canalfilmes').kind, 'channel');
assert.equal(parseYouTubeSourceUrl('https://www.youtube.com/channel/UC1234567890').kind, 'channel');
assert.equal(parseYouTubeSourceUrl('https://www.youtube.com/results?search_query=filme+completo').query, 'filme completo');
assert.equal(parseYouTubeSourceUrl('https://www.youtube.com/shorts/abcdefghijk'), null);
assert.equal(parseYouTubeSourceUrl('https://example.com/watch?v=abcdefghijk'), null);
assert.equal(parseYouTubeDurationText('1:42:10'), 6130);
assert.equal(parseYouTubeDurationText('42:10'), 2530);

// Só completo real: trailer/clipe/curto/aleatório fora.
assert.equal(isCompleteYouTubeWork('Sereia (2023) Filme Completo Dublado', 5400), true);
assert.equal(isCompleteYouTubeWork('Sereia Trailer Oficial', 5400), false);
assert.equal(isCompleteYouTubeWork('Sereia clipe', 5400), false);
assert.equal(isCompleteYouTubeWork('Sereia Filme Completo', 90), false);
assert.equal(isCompleteYouTubeWork('YYJÁÉ', 5400), false);
assert.equal(isCompleteYouTubeWork('Luzia Temporada 2 Episódio 3', 1500), true);
assert.equal(isCompleteYouTubeWork('Luzia Episódio 3 trecho', 1500), false);

// Vídeo: nome limpo, ano, embed oficial, canal claro.
{
  const ref = parseYouTubeSourceUrl('https://www.youtube.com/watch?v=abcdefghijk');
  const parsed = parseYouTubePage(videoPage({
    videoId: 'abcdefghijk',
    title: 'Sereia (2023) Domínio Público Filme Completo Dublado | Canal Filmes',
    author: 'Canal Filmes',
    lengthSeconds: '5400',
  }), ref, 'youtube_fonte');
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].title, 'Sereia');
  assert.equal(parsed.items[0].year, '2023');
  assert.equal(parsed.items[0].source, 'youtube');
  assert.equal(parsed.items[0].channelName, 'YouTube');
  assert.match(parsed.items[0].streamUrl, /^https:\/\/www\.youtube-nocookie\.com\/embed\/abcdefghijk\?/);
  assert.equal(isRealSourceWork(parsed.items[0]), true);
  // Stream extraído/proxy nunca passa como YouTube.
  assert.equal(isRealSourceWork({ ...parsed.items[0], streamUrl: 'https://exemplo.com/video.mp4' }), false);
}

// Canal/playlist/busca: completa entra, resto não.
for (const [url, title] of [
  ['https://www.youtube.com/@canalfilmes', 'Canal Filmes'],
  ['https://www.youtube.com/playlist?list=PL123', 'Filmes Completos'],
  ['https://www.youtube.com/results?search_query=sereia+filme+completo', 'sereia filme completo'],
]) {
  const ref = parseYouTubeSourceUrl(url);
  const parsed = parseYouTubePage(page({
    contents: [
      renderer('abcdefghijk', 'Sereia (2023) Filme Completo Dublado', '1:30:00'),
      renderer('bcdefghijkl', 'Sereia Trailer Oficial', '2:10'),
      renderer('cdefghijklm', 'Sereia Filme Completo', '1:30'),
      renderer('defghijklmn', 'YYJÁÉ a return a?a height', '1:30:00'),
      renderer('efghijklmno', 'Luzia Temporada 2 Episódio 3 Dublado', '25:00'),
    ],
  }, title), ref, 'youtube_fonte');
  assert.deepEqual(parsed.items.map((item) => item.title).sort(), ['Luzia', 'Sereia'], url);
  assert.equal(parsed.items.find((item) => item.title === 'Luzia').episodeNumber, 3);
}

// Catálogo: mesmo nome/ano vincula sem duplicar, capa do catálogo fica.
{
  const ref = parseYouTubeSourceUrl('https://www.youtube.com/watch?v=abcdefghijk');
  const [sourceItem] = parseYouTubePage(videoPage({
    videoId: 'abcdefghijk',
    title: 'Sereia (2023) Filme Completo Dublado',
    author: 'Canal Filmes',
    lengthSeconds: '5400',
  }), ref, 'youtube_fonte').items;
  const catalog = {
    videoKey: 'catalogo_sereia', source: 'catalog', title: 'Sereia',
    channelId: '', channelName: 'Catálogo', posterUrl: 'https://exemplo.com/capa.jpg',
    streamUrl: '', duration: 5400, sizeBytes: 0, year: '2023', catalogKind: 'movie',
  };
  // Catálogo normal (Home/busca/detalhe) nunca usa YouTube como fonte.
  const [linked] = linkCatalogItems([catalog], [sourceItem], []);
  assert.equal(linked.videoKey, 'catalogo_sereia');
  assert.equal(linked.posterUrl, 'https://exemplo.com/capa.jpg');
  assert.equal(linked.linkedSource, undefined, 'catálogo normal sem fonte YouTube');
  assert.equal(isYouTubeSourceItem(sourceItem), true);
  assert.deepEqual(withoutYouTubeSourceItems([sourceItem]), []);
  // Dentro da fonte oficial (Fontes), o card explícito mantém o vídeo
  // e empresta nome/capa do catálogo sem duplicar.
  const [fromSource] = linkSourceItems([sourceItem], [catalog], []);
  assert.equal(fromSource.linkedSource?.source, 'youtube');
  assert.equal(fromSource.posterUrl, 'https://exemplo.com/capa.jpg');
}

console.log('youtube-source: ok');


// YouTube só em Fontes: nada de fileira da Home, busca geral ou
// procura automática no detalhe do catálogo, nem rota no servidor.
{
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const api = readFileSync(new URL('../src/lib/api.ts', import.meta.url), 'utf8');
  const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  const youtubeServer = readFileSync(new URL('../server/youtubeSource.ts', import.meta.url), 'utf8');
  for (const banned of ['findNativeYouTubeItems', 'fetchYouTubeHomeMovies']) {
    assert.equal(app.includes(banned), false, `App sem ${banned}`);
    assert.equal(api.includes(banned), false, `api sem ${banned}`);
  }
  assert.equal(server.includes('/api/youtube/home'), false, 'sem rota Home YouTube');
  assert.equal(server.includes('/api/youtube/find'), false, 'sem rota detalhe YouTube');
  assert.ok(server.includes('/api/youtube/browse'), 'browse da fonte continua');
  assert.ok(server.includes('/api/sources/browse'), 'browse oficial continua');
  assert.equal(youtubeServer.includes('iPhone; CPU iPhone OS'), false);
  assert.equal(app.includes('searchYouTubeWorks'), false, 'busca geral sem YouTube');
  assert.ok(app.includes('youtubeMovies={[]}'), 'Home sem fileira YouTube');
  assert.ok(app.includes('allowYouTubeSource: false'), 'busca/Home sem YouTube');
}

// ---------------------------------------------------------------------
// Browse infinito: página 1 das consultas variadas, página 2 pelo
// continuation token real (youtubei/v1/search), cursor diferente,
// itens novos sem repetir, trailer/curto fora, chave fora do cursor.
// ---------------------------------------------------------------------
const vid = (n) => `vid${String(n).padStart(8, '0')}`;
const NAMES = [
  'Aurora', 'Brisa', 'Cais', 'Duna', 'Estrela', 'Farol', 'Gaivota', 'Horizonte',
  'Ilha', 'Jardim', 'Lagoa', 'Maré', 'Neblina', 'Oceano', 'Palmeira', 'Queda',
  'Rio', 'Serra', 'Terra', 'Vale', 'Vento', 'Zênite', 'Âncora', 'Íris',
];
const hashText = (text) => [...String(text)].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) % 100000, 7);
const pairTitle = (seed, i) => {
  const a = NAMES[(seed + i) % NAMES.length];
  let b = NAMES[(seed * 7 + i * 3 + 5) % NAMES.length];
  if (b === a) b = NAMES[(seed + i + 1) % NAMES.length];
  return `${a} ${b}`;
};
const pageWithToken = (contents, token) => `<html><head><title>busca - YouTube</title></head><body>`
  + `<script>var ytInitialData = ${JSON.stringify({
    contents: [
      ...contents,
      { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token } } } },
    ],
  })};</script>`
  + '<script>ytcfg.set({"INNERTUBE_API_KEY":"AIzaFixtureKey123","INNERTUBE_CONTEXT":{"client":{"clientName":"WEB","clientVersion":"2.999.0","visitorData":"nao-deve-vazar"}}});</script>'
  + '</body></html>';

{
  const youtubeiCalls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    if (url.includes('/oembed')) return new Response('{}', { status: 200 });
    if (url.includes('/youtubei/v1/search')) {
      const body = JSON.parse(init.body);
      youtubeiCalls.push({ url, body });
      assert.equal(body.continuation, 'TOKEN_PAGINA_2');
      assert.ok(url.includes('key=AIzaFixtureKey123'), 'chave pública da página no youtubei');
      assert.equal(body.context.client.clientVersion, '2.999.0');
      assert.equal(JSON.stringify(body).includes('nao-deve-vazar'), false, 'sem visitorData');
      return new Response(JSON.stringify({
        onResponseReceivedCommands: [{
          appendContinuationItemsAction: {
            continuationItems: [
              renderer(vid(2001), 'Continua Aurora (2025) Filme Completo Dublado', '1:35:00'),
              renderer(vid(2002), 'Continua Brisa (2025) Filme Completo Dublado', '1:40:00'),
              renderer(vid(2003), 'Continua Cais Temporada 1 Episódio 4 Dublado', '42:00'),
              renderer(vid(2004), 'Continua Duna Trailer Oficial', '2:10'),
              { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'TOKEN_PAGINA_3' } } } },
            ],
          },
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const query = decodeURIComponent(new URL(url).searchParams.get('search_query') || '');
    const seed = hashText(query);
    const contents = [0, 1, 2, 3].map((i) =>
      renderer(vid(1000 + (seed % 500) * 10 + i), `${pairTitle(seed, i)} (2024) Filme Completo Dublado`, '1:30:00'));
    contents.push(renderer(vid(1990), 'Aurora Trailer Oficial', '2:10'));
    contents.push(renderer(vid(1991), 'Brisa Filme Completo', '1:30'));
    contents.push(renderer(vid(1992), 'Cais ao vivo agora', '2:00:00'));
    return new Response(pageWithToken(contents, 'TOKEN_PAGINA_2'), {
      status: 200, headers: { 'content-type': 'text/html' },
    });
  };

  const page1 = await browseYouTubeWorks('', '', fetchImpl);
  assert.ok(page1.items.length >= 10, `página 1 cheia: ${page1.items.length}`);
  assert.ok(page1.nextCursor, 'nextCursor sempre volta');
  assert.equal(page1.nextCursor.includes('AIzaFixtureKey123'), false, 'chave fora do cursor');
  assert.equal(page1.nextCursor.includes('TOKEN_PAGINA_2'), false, 'cursor opaco');
  assert.equal(new Set(page1.items.map((item) => item.videoKey)).size, page1.items.length, 'dedupe na página');
  assert.ok(page1.items.every((item) => item.duration >= 120 && !/trailer|ao vivo/i.test(item.rawTitle || '')));
  assert.ok(page1.items.every((item) => item.channelName === 'YouTube'
    && /^https:\/\/www\.youtube-nocookie\.com\/embed\//.test(item.streamUrl)));

  const page2 = await browseYouTubeWorks('', page1.nextCursor, fetchImpl);
  assert.equal(youtubeiCalls.length, 1, 'página 2 veio do continuation token');
  assert.ok(page2.items.some((item) => item.title === 'Continua Aurora'), 'item da continuação');
  assert.ok(page2.items.some((item) => item.episodeNumber === 4), 'episódio da continuação');
  assert.equal(page2.items.some((item) => /trailer/i.test(item.rawTitle || '')), false);
  const page1Keys = new Set(page1.items.map((item) => item.videoKey));
  assert.ok(page2.items.every((item) => !page1Keys.has(item.videoKey)), 'página 2 só itens novos');
  assert.ok(page2.nextCursor && page2.nextCursor !== page1.nextCursor, 'cursor avança');

  // Cursor lixo/enorme não quebra: começa de novo, limitado.
  const fresh = await browseYouTubeWorks('', '!!!lixo!!!', fetchImpl);
  assert.ok(fresh.items.length >= 10 && fresh.nextCursor);
  const huge = await browseYouTubeWorks('', 'a'.repeat(9000), fetchImpl);
  assert.ok(huge.items.length >= 10 && huge.nextCursor.length <= 8192);
}

// Busca por título sem catálogo: filme + episódio da obra, trailer e
// celebridade (entrevista) fora; match forte pelo nome buscado.
{
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    if (url.includes('/oembed')) return new Response('{}', { status: 200 });
    if (url.includes('/youtubei/v1/search')) {
      const body = JSON.parse(init.body);
      const items = body.continuation === 'TOKEN_BUSCA_2'
        ? [renderer(vid(3003), 'Luzia Temporada 1 Episódio 2 Dublado', '25:00')]
        : [renderer(vid(3009), 'Outra Obra (2024) Filme Completo Dublado', '1:30:00')];
      return new Response(JSON.stringify({ contents: items }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    }
    const query = decodeURIComponent(new URL(url).searchParams.get('search_query') || '');
    if (query.includes('Fulana Famosa')) {
      return new Response(pageWithToken([
        renderer(vid(3101), 'Fulana Famosa Filme Completo Dublado', '1:30:00'),
        renderer(vid(3102), 'Fulana Famosa entrevista exclusiva', '1:00:00'),
        renderer(vid(3103), 'Fulana Famosa Trailer Oficial', '2:10'),
      ], 'TOKEN_FULANA_2'), { status: 200, headers: { 'content-type': 'text/html' } });
    }
    return new Response(pageWithToken([
      renderer(vid(3001), 'Luzia (2024) Filme Completo Dublado', '1:35:00'),
      renderer(vid(3002), 'Luzia Temporada 1 Episódio 1 Dublado', '25:00'),
      renderer(vid(3004), 'Luzia Trailer Oficial', '2:10'),
      renderer(vid(3005), 'Luzia clipe oficial', '3:00'),
      renderer(vid(3006), 'Maré Alta (2024) Filme Completo Dublado', '1:30:00'),
    ], 'TOKEN_BUSCA_2'), { status: 200, headers: { 'content-type': 'text/html' } });
  };

  const found = await searchYouTubeWorks('Luzia', fetchImpl);
  assert.ok(found.some((item) => item.title === 'Luzia' && !item.episodeNumber), 'filme pelo título');
  assert.ok(found.some((item) => item.episodeNumber === 1), 'episódio 1 pelo título');
  assert.ok(found.some((item) => item.episodeNumber === 2), 'episódio 2 pela continuação');
  assert.ok(found.every((item) => /luzia/i.test(`${item.title} ${item.seriesTitle || ''}`)), 'só a obra buscada');
  assert.equal(found.some((item) => /trailer|clipe/i.test(item.rawTitle || '')), false);

  const celebrity = await searchYouTubeWorks('Fulana Famosa', fetchImpl);
  assert.deepEqual(celebrity.map((item) => item.title), ['Fulana Famosa'], 'obra fica, entrevista/trailer fora');
}

// Mesmo vídeo com títulos diferentes deduplica pelo ID, dentro da
// página e entre páginas da rolagem (sessão do browse).
{
  const fetchImpl = async (input) => {
    const url = String(input);
    if (url.includes('/oembed')) return new Response('{}', { status: 200 });
    const query = decodeURIComponent(new URL(url).searchParams.get('search_query') || '');
    const seed = hashText(query);
    const contents = [0, 1, 2, 3, 4, 5].map((i) =>
      renderer(vid(5000 + (seed % 900) * 10 + i), `${pairTitle(seed + i * 13, i)} (${2018 + (i % 7)}) Filme Completo Dublado`, '1:30:00'));
    // Mesmo ID, outro nome: nunca entra duas vezes.
    contents.push(renderer(vid(5000 + (seed % 900) * 10), 'Nome Completamente Diferente (2024) Filme Completo Dublado', '1:30:00'));
    contents.push(renderer(vid(4990), 'Luzia Temporada 2 Episódio 3', '25:00'));
    contents.push(renderer(vid(4991), 'Aurora Trailer Oficial', '2:10'));
    return new Response(page({ contents }, query), {
      status: 200, headers: { 'content-type': 'text/html' },
    });
  };
  const first = await browseYouTubeWorks('', '', fetchImpl);
  const second = await browseYouTubeWorks('', first.nextCursor, fetchImpl);
  const third = await browseYouTubeWorks('', second.nextCursor, fetchImpl);
  const all = [...first.items, ...second.items, ...third.items];
  assert.ok(all.length >= 50, `browse amplo: ${all.length}`);
  assert.equal(new Set(all.map((item) => item.youtubeVideoId)).size, all.length,
    'mesmo ID nunca repete, mesmo com título diferente');
  assert.ok(all.every((item) => item.channelName === 'YouTube' && item.duration >= 120));
}

console.log('youtube-browse-busca-fontes: ok');
