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


// Franquia inteira com título brasileiro que muda por completo:
// buscar Uma Noite de Crime traz os 5, em PT-BR e sem duplicar PT/EN.
const purgeRanked = rankCatalogSearchResults([
  item({ videoKey: 'purge-en-2013', title: 'The Purge', rawTitle: 'The Purge', year: '2013', popularity: 80 }),
  item({ videoKey: 'purge-pt-2013', title: 'Uma Noite de Crime', rawTitle: 'The Purge', year: '2013', popularity: 70 }),
  item({ videoKey: 'purge-2014', title: 'The Purge: Anarchy', rawTitle: 'The Purge: Anarchy', year: '2014', popularity: 75 }),
  item({ videoKey: 'purge-2016', title: '12 Horas para Sobreviver: O Ano da Eleição', rawTitle: 'The Purge: Election Year', year: '2016', popularity: 72 }),
  item({ videoKey: 'purge-2018', title: 'The First Purge', rawTitle: 'The First Purge', year: '2018', popularity: 68 }),
  item({ videoKey: 'purge-2021', title: 'The Forever Purge', rawTitle: 'The Forever Purge', year: '2021', popularity: 66 }),
  item({ videoKey: 'outro', title: 'Outro Filme de Crime', year: '2020', popularity: 99 }),
], 'Uma Noite de Crime');
assert.deepEqual(purgeRanked.slice(0, 5).map((entry) => entry.title), [
  'Uma Noite de Crime',
  'Uma Noite de Crime: Anarquia',
  '12 Horas para Sobreviver: O Ano da Eleição',
  'A Primeira Noite de Crime',
  'Uma Noite de Crime: A Fronteira',
]);
assert.equal(purgeRanked.filter((entry) => entry.year === '2013').length, 1, 'PT/EN mesmo filme não duplica');
assert.ok(purgeRanked[0].posterUrl && purgeRanked[0].year === '2013');

// Home Alone aparece Esqueceram de Mim e continua achável pelo original.
const homeRanked = rankCatalogSearchResults([
  item({ title: 'Home Alone', rawTitle: 'Home Alone', year: '1990', popularity: 90 }),
  item({ title: 'Home Alone 2: Lost in New York', rawTitle: 'Home Alone 2: Lost in New York', year: '1992', popularity: 85 }),
], 'Esqueceram de Mim');
assert.equal(homeRanked[0].title, 'Esqueceram de Mim');
assert.equal(homeRanked[1].title, 'Esqueceram de Mim 2: Perdido em Nova York');
assert.equal(homeRanked[0].rawTitle, 'Home Alone');

assert.equal(
  episodeDisplayTitle({ title: 'YYJÁÉ', seriesTitle: 'YYJÁÉ', rawTitle: 'Serie Boa S01E02.mp4', seasonNumber: 1, episodeNumber: 2 }),
  'Serie Boa episódio 2', 'código YY não vira nome da série');
assert.equal(
  episodeDisplayTitle({ title: 'Historia Boa 2', episodeNumber: undefined }),
  'Historia Boa 2', 'filme com número continua filme');
console.log('test-fontes-url: 8 grupos passaram');
