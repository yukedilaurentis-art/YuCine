// Home: fileira do YouTube sempre visível. Busca: pessoa fora, obra fica.
// Rodar: npx tsx scripts/test-home-youtube-busca-pessoa.mjs
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const vite = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
});
const { HomeScreen } = await vite.ssrLoadModule('/src/components/HomeScreen.tsx');
const { SearchScreen } = await vite.ssrLoadModule('/src/components/SearchScreen.tsx');
const {
  isFilmOrSeriesSearchResult,
  mergeCatalogSearchResults,
  rankCatalogSearchResults,
} = await vite.ssrLoadModule('/src/lib/catalog.ts');

const base = (patch) => ({
  videoKey: patch.videoKey || patch.title,
  source: 'catalog',
  title: patch.title,
  channelId: 'catalogo',
  channelName: 'Catálogo',
  posterUrl: 'https://img.exemplo/capa.jpg',
  streamUrl: '',
  duration: 5400,
  sizeBytes: 0,
  year: '2023',
  catalogKind: 'movie',
  ...patch,
});
const youtubeMovie = base({
  videoKey: 'youtube_abcdefghijk',
  source: 'youtube',
  title: 'Sereia',
  channelId: 'youtube',
  channelName: 'YouTube',
  streamUrl: 'https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=1',
  youtubeVideoId: 'abcdefghijk',
  youtubeUrl: 'https://www.youtube.com/watch?v=abcdefghijk',
  provenVideo: true,
});

const homeProps = {
  userName: 'Teste',
  continueItems: [],
  favorites: [],
  ratings: {},
  channels: [],
  sourceItems: [],
  catalogReleases: [],
  catalogHighlights: [],
  catalogNews: [],
  catalogMovies: [base({ title: 'Sereia' })],
  catalogSeries: [],
  catalogGenres: [],
  loading: false,
  onPlay: () => {},
  onToggleFavorite: () => {},
  onOpenSearch: () => {},
  onOpenChannel: () => {},
  onOpenProfile: () => {},
  onOpenLibrary: () => {},
};

// Carregando/vazio: título da fileira aparece mesmo sem filme ainda.
{
  const html = renderToStaticMarkup(React.createElement(HomeScreen, {
    ...homeProps,
    youtubeMovies: [],
    youtubeLoading: true,
  }));
  assert.ok(html.includes('Filmes do YouTube'), 'fileira visível carregando');
  assert.ok(html.includes('Procurando filmes completos no YouTube'));
}

// Falha parcial/cache velho: continua visível atualizando.
{
  const html = renderToStaticMarkup(React.createElement(HomeScreen, {
    ...homeProps,
    youtubeMovies: [],
    youtubeLoading: false,
  }));
  assert.ok(html.includes('Filmes do YouTube'), 'fileira visível na falha parcial');
  assert.ok(html.includes('Atualizando filmes completos do YouTube'));
}

// Mesmo filme no catálogo não consome a fileira inteira pela dedupe.
{
  const html = renderToStaticMarkup(React.createElement(HomeScreen, {
    ...homeProps,
    youtubeMovies: [youtubeMovie],
    youtubeLoading: false,
  }));
  assert.ok(html.includes('Filmes do YouTube'));
  assert.ok(html.includes('Sereia'));
}

// Busca por pessoa: celebridade fora, filme/série com ela dentro fica.
const person = base({
  videoKey: 'catalog_movie_wikidata_Q123',
  title: 'Fulana Famosa',
  overview: 'Atriz brasileira',
  popularity: 999,
});
const personBio = base({
  videoKey: 'catalog_series_wikipedia_pt_fulana',
  title: 'Fulana Famosa',
  catalogKind: 'series',
  overview: 'Fulana Famosa (nascida em 1 de janeiro de 1990) é uma atriz e cantora brasileira.',
  popularity: 998,
});
const film = base({
  title: 'Maré Alta de Fulana',
  overview: 'Um drama sobre uma família, estrelado pela atriz Fulana Famosa.',
  popularity: 50,
});
const series = base({
  title: 'Uma Série com Fulana',
  catalogKind: 'series',
  overview: 'Série de televisão brasileira de drama.',
  popularity: 49,
});
assert.equal(isFilmOrSeriesSearchResult(person), false);
assert.equal(isFilmOrSeriesSearchResult(personBio), false);
assert.equal(isFilmOrSeriesSearchResult(film), true);
assert.equal(isFilmOrSeriesSearchResult(series), true);
assert.deepEqual(
  rankCatalogSearchResults([person, personBio, film, series], 'Fulana Famosa').map((item) => item.title).sort(),
  ['Maré Alta de Fulana', 'Uma Série com Fulana'],
);
assert.deepEqual(
  mergeCatalogSearchResults([person, film]).map((item) => item.title),
  ['Maré Alta de Fulana'],
);

// Tela de busca também não renderiza celebridade vinda de estado antigo.
{
  const html = renderToStaticMarkup(React.createElement(SearchScreen, {
    results: [person, film],
    loading: false,
    hasSearched: true,
    query: 'Fulana Famosa',
    onQueryChange: () => {},
    onSearchSubmit: () => {},
    onPlay: () => {},
  }));
  assert.equal(html.includes('Fulana Famosa</p>'), false);
  assert.ok(html.includes('Maré Alta de Fulana'));
}

await vite.close();
console.log('home-youtube-busca-pessoa: ok');
