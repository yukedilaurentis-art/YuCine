import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  isCompleteYouTubeWork,
  parseYouTubeDurationText,
  parseYouTubeSourceUrl,
  parseYouTubePage,
  scanYouTubeSource,
  findInYouTubeSource,
  findNativeYouTubeItems,
  fetchYouTubeHomeMovies,
} from '../server/youtubeSource.ts';
import { isRealSourceWork } from '../shared/workFilter.ts';
import { linkCatalogItems } from '../src/lib/catalogLink.ts';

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
  const [linked] = linkCatalogItems([catalog], [sourceItem], []);
  assert.equal(linked.videoKey, 'catalogo_sereia');
  assert.equal(linked.posterUrl, 'https://exemplo.com/capa.jpg');
  assert.equal(linked.linkedSource?.source, 'youtube');
}

// Scan com fetch de mentira: fonte YouTube, linkCount Drive = 0,
// embed bloqueado pelo dono não entra.
{
  const html = page({
    contents: [
      renderer('abcdefghijk', 'Sereia (2023) Filme Completo Dublado', '1:30:00'),
      renderer('bcdefghijkl', 'Lucinda (2024) Filme Completo Dublado', '1:40:00'),
    ],
  }, 'Canal Filmes');
  const fetchImpl = async (input) => {
    const url = String(input);
    if (url.includes('/oembed')) {
      return new Response('{}', { status: url.includes('bcdefghijkl') ? 401 : 200 });
    }
    return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
  };
  const source = await scanYouTubeSource('https://www.youtube.com/@canalfilmes', fetchImpl);
  assert.equal(source.sourceKind, 'youtube');
  assert.equal(source.title, 'Canal Filmes');
  assert.equal(source.linkCount, 0);
  assert.deepEqual(source.items.map((item) => item.title), ['Sereia']);
  const found = await findInYouTubeSource(source.url, ['Sereia'], fetchImpl);
  assert.equal(found.length, 1);
  assert.equal(found[0].source, 'youtube');
}

console.log('youtube-source: ok');


// Nativo/interno: abrir a obra procura sozinho por nome PT/EN/ano, sem
// colar link. Filme completo certo entra; trailer, ano errado e
// episódio não entram como filme. A fonte mostrada é só "YouTube".
{
  const html = page({
    contents: [
      renderer('abcdefghijk', 'Sereia (2023) Filme Completo Dublado', '1:30:00'),
      renderer('bcdefghijkl', 'Sereia (1999) Filme Completo Dublado', '1:30:00'),
      renderer('cdefghijklm', 'Sereia Trailer Oficial', '2:10'),
      renderer('defghijklmn', 'Sereia Temporada 1 Episódio 1', '25:00'),
      renderer('efghijklmno', 'YYJÁÉ a return a?a height', '1:30:00'),
    ],
  }, 'sereia filme completo');
  const seenQueries = [];
  const fetchImpl = async (input) => {
    const url = String(input);
    if (url.includes('/oembed')) return new Response('{}', { status: 200 });
    seenQueries.push(decodeURIComponent(new URL(url).searchParams.get('search_query') || ''));
    return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
  };
  const found = await findNativeYouTubeItems(
    { terms: ['Sereia', 'Mermaid'], year: '2023', kind: 'movie' },
    fetchImpl,
  );
  assert.deepEqual(found.map((item) => item.title), ['Sereia']);
  assert.equal(found[0].channelId, 'youtube');
  assert.equal(found[0].channelName, 'YouTube');
  assert.ok(seenQueries.some((query) => query.includes('Sereia 2023 filme completo')));
}

// Home nativa: fileira só de filmes completos reais, sem episódio,
// trailer, curto ou nome aleatório, e sem duplicar a mesma obra.
{
  const html = page({
    contents: [
      renderer('klmnopqrstu', 'Sereia (2023) Filme Completo Dublado', '1:30:00'),
      renderer('lmnopqrstuv', 'Lucinda (2024) Filme Completo Dublado', '1:40:00'),
      renderer('mnopqrstuvw', 'Sereia (2023) Filme Completo Legendado', '1:31:00'),
      renderer('defghijklmn', 'Luzia Temporada 2 Episódio 3', '25:00'),
      renderer('efghijklmno', 'Filme Trailer Oficial', '2:10'),
      renderer('fghijklmnop', 'YYJÁÉ a return a?a height', '1:30:00'),
    ],
  }, 'filme completo dublado');
  const fetchImpl = async (input) => {
    const url = String(input);
    if (url.includes('/oembed')) return new Response('{}', { status: 200 });
    return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
  };
  const movies = await fetchYouTubeHomeMovies(fetchImpl, Date.now() + 60 * 60_000);
  assert.deepEqual(movies.map((item) => item.title).sort(), ['Lucinda', 'Sereia']);
  assert.ok(movies.every((item) => item.channelName === 'YouTube' && !item.episodeNumber));
}

// Sem colar link: Configurações não tem bloco/campo YouTube; Home tem a
// fileira mais abaixo e o detalhe chama a busca nativa automaticamente.
{
  const settings = readFileSync(new URL('../src/components/SettingsScreen.tsx', import.meta.url), 'utf8');
  const home = readFileSync(new URL('../src/components/HomeScreen.tsx', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.equal(settings.includes('Adicionar YouTube'), false);
  assert.equal(settings.includes('youtubeInput'), false);
  assert.ok(home.includes('renderYouTubeRow()'));
  assert.ok(home.includes('Procurando filmes completos no YouTube'));
  const youtubeServer = readFileSync(new URL('../server/youtubeSource.ts', import.meta.url), 'utf8');
  assert.equal(youtubeServer.includes('iPhone; CPU iPhone OS'), false);
  assert.ok(app.includes('yucine-youtube-home-v2'));
  assert.ok(app.includes('findNativeYouTubeItems('));
  assert.ok(app.includes('fetchYouTubeHomeMovies('));
}
