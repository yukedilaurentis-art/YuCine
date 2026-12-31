// Teste local do lote Fontes por URL + correções de Home/busca/capa.
// Rodar: npx tsx scripts/test-fontes-url.mjs
import assert from 'node:assert/strict';
import { rankCatalogSearchResults, mergeCatalogSearchResults } from '../src/lib/catalog.ts';
import { posterTitleMatchScore } from '../src/lib/webPoster.ts';
import { episodeDisplayTitle, progressDisplayTitle } from '../shared/displayTitle.ts';
import { channelDisplayVideos } from '../src/lib/channelDisplay.ts';

const item = (patch) => ({
  videoKey: patch.videoKey || patch.title,
  source: 'catalog',
  title: patch.title,
  channelId: 'catalogo',
  channelName: 'Catálogo',
  posterUrl: patch.posterUrl || 'https://img.exemplo/capa.jpg',
  streamUrl: '',
  duration: 0,
  sizeBytes: 0,
  ...patch,
});

// Busca: só catálogo entra (quem chama passa só catálogo), exato não
// fica enterrado e, entre parecidos, o mais popular vem primeiro.
const ranked = rankCatalogSearchResults([
  item({ title: 'Homem-Aranha: Longe de Casa', year: '2019', popularity: 60 }),
  item({ title: 'Homem-Aranha', year: '2002', popularity: 90 }),
  item({ title: 'Homem-Aranha no Aranhaverso', year: '2018', popularity: 95 }),
  item({ title: 'Um Filme Obscuro Qualquer', year: '1985', popularity: 5 }),
], 'Homem-Aranha');
assert.equal(ranked[0].title, 'Homem-Aranha');
assert.ok(ranked.every((entry) => entry.source === 'catalog'));
const popularFirst = rankCatalogSearchResults([
  item({ title: 'Duna: A Série Perdida', popularity: 10 }),
  item({ title: 'Duna: Parte Três', popularity: 99 }),
], 'Duna');
assert.equal(popularFirst[0].title, 'Duna: Parte Três');

// Mesma obra de duas fontes do catálogo vira um card só.
const merged = mergeCatalogSearchResults([
  item({ title: 'Duna: Parte Três', year: '2026', popularity: 80 }),
  item({ title: 'Duna: Parte Três', year: '2026', popularity: 95, posterUrl: '' }),
]);
assert.equal(merged.length, 1);
assert.equal(merged[0].popularity, 95);
assert.ok(merged[0].posterUrl);

// Capa ambígua/errada é rejeitada; capa certa passa.
assert.ok(posterTitleMatchScore('Funcionário do Mês', 'Funcionário do Mês', '2006', '2006', 'movie') >= 90);
assert.ok(posterTitleMatchScore('Funcionário do Mês', 'Uma Senhora Qualquer', '2006', '1970', 'movie') < 90);
assert.ok(posterTitleMatchScore('Alice no País das Trevas', 'Alice no País das Maravilhas', '1985', '2010', 'movie') < 90);
assert.ok(posterTitleMatchScore('Merlin', 'Merlin', '2008', '2008', 'series') >= 90);
assert.ok(posterTitleMatchScore('Merlin', 'Merlin', '2008', '1979', 'series') < 90);

// Episódio limpo, sem nome bruto nem interrogação.
assert.equal(
  episodeDisplayTitle({ title: '??? Luzia 1x1 dublado @canal', seriesTitle: 'Luzia', seasonNumber: 1, episodeNumber: 1 }),
  'Luzia episódio 1'
);
assert.equal(
  progressDisplayTitle({ title: '?', seriesTitle: 'Luzia', seasonNumber: 2, episodeNumber: 3 }),
  'Luzia T2 episódio 3'
);
assert.equal(episodeDisplayTitle({ title: '13x1', episodeNumber: 1 }), 'Episódio 1');

// Canal sem identificação não fica vazio: mostra o conteúdo real.
const raw = [
  item({ videoKey: 'a', source: 'telegram', title: '???', rawTitle: 'arquivo estranho 01', channelId: 'c1', channelName: 'Canal' }),
  item({ videoKey: 'b', source: 'telegram', title: '?', rawTitle: '???', channelId: 'c1', channelName: 'Canal' }),
];
const shown = channelDisplayVideos([], raw, 'Canal');
assert.equal(shown.length, 2);
assert.equal(shown[0].title, 'arquivo estranho 01');
assert.equal(shown[1].title, 'Vídeo 2');

console.log('test-fontes-url: 5 grupos passaram');
