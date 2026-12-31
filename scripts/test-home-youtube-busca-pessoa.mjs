// Home: catálogo normal sem fileira/item do YouTube (só Fontes >
// YouTube), cabeçalho logo+YuCine no tamanho da aba Buscar. Busca geral: YouTube e
// pessoa fora, obra fica. Mesmo youtubeVideoId deduplica.
// Rodar: npx tsx scripts/test-home-youtube-busca-pessoa.mjs
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { readFileSync } from 'node:fs';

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
const {
  dedupeByYouTubeVideoId,
  groupDuplicateVideos,
  isYouTubeSourceItem,
  withoutTooShortVideos,
  withoutYouTubeSourceItems,
  youtubeVideoIdOf,
} = await vite.ssrLoadModule('/src/lib/dedupe.ts');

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

// YouTube não entra na Home: nem fileira, nem carregando, nem item
// solto em lista nenhuma. Cabeçalho é logo+YuCine no tamanho da aba Buscar.
{
  const soYoutube = { ...youtubeMovie, title: 'Só no YouTube XYZ' };
  for (const youtubeLoading of [true, false]) {
    const html = renderToStaticMarkup(React.createElement(HomeScreen, {
      ...homeProps,
      youtubeMovies: [soYoutube],
      youtubeLoading,
      sourceItems: [soYoutube, base({
        videoKey: 'telegram_1', source: 'telegram', title: 'Da Minha Fonte',
        channelId: 'canal1', channelName: 'Canal Um',
      })],
      catalogHighlights: [soYoutube],
      catalogGenres: [{ id: 'drama', title: 'Drama', items: [soYoutube] }],
      channels: [{ id: 'youtube', title: 'Canal YouTube XYZ', source: 'youtube', videoCount: 3 }],
      continueItems: [{
        videoKey: soYoutube.videoKey, source: 'youtube', title: soYoutube.title,
        channelId: 'youtube', channelName: 'YouTube', posterUrl: soYoutube.posterUrl,
        streamUrl: soYoutube.streamUrl, positionSec: 600, durationSec: 5400,
        completed: false, year: '2023', updatedAt: 1, video: soYoutube,
      }],
    }));
    assert.equal(html.includes('Filmes do YouTube'), false, 'sem fileira do YouTube na Home');
    assert.equal(html.includes('Só no YouTube XYZ'), false, 'item source youtube fora da Home');
    assert.equal(html.includes('Canal YouTube XYZ'), false, 'canal youtube fora da Home');
    assert.ok(html.includes('Da Minha Fonte'), 'fonte normal continua na Home');
    assert.ok(html.includes('aria-label="YuCine"'), 'cabeçalho logo+YuCine');
    assert.equal(html.includes('>Início</h1>'), false, 'sem Início enorme no cabeçalho');
  }
}

// Mesmo youtubeVideoId com títulos diferentes: um card só na Home.
{
  const um = base({ title: 'Obra Um', youtubeVideoId: 'abcdefghijk' });
  const dois = base({ title: 'Obra Dois Diferente', youtubeVideoId: 'abcdefghijk' });
  const html = renderToStaticMarkup(React.createElement(HomeScreen, {
    ...homeProps,
    catalogMovies: [um, dois],
    youtubeMovies: [],
    youtubeLoading: false,
  }));
  assert.equal((html.match(/yc-card-title[^>]*>Obra Um<\/p>/g) || []).length, 2, 'primeiro título só nas fileiras normais (populares + para você)');
  assert.equal(html.includes('Obra Dois Diferente'), false, 'mesmo youtubeVideoId não duplica');
}

// Dedupe cliente: id pelo campo, URL, embed e videoKey; listas
// recebidas agrupam pelo id mesmo com títulos diferentes; <2min fora.
{
  assert.equal(youtubeVideoIdOf(youtubeMovie), 'abcdefghijk');
  assert.equal(youtubeVideoIdOf({ youtubeUrl: 'https://youtu.be/abcdefghijk?t=3' }), 'abcdefghijk');
  assert.equal(youtubeVideoIdOf({ streamUrl: 'https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=1' }), 'abcdefghijk');
  assert.equal(youtubeVideoIdOf({ videoKey: 'youtube_abcdefghijk' }), 'abcdefghijk');
  assert.equal(isYouTubeSourceItem(youtubeMovie), true);
  assert.equal(isYouTubeSourceItem(base({ title: 'Obra', youtubeVideoId: 'abcdefghijk' })), false,
    'obra do catálogo vinculada ao YouTube continua obra');
  const a = { ...youtubeMovie, videoKey: 'copia_a', title: 'Sereia' };
  const b = { ...youtubeMovie, videoKey: 'copia_b', title: 'Outro Nome Qualquer' };
  const c = { ...youtubeMovie, videoKey: 'youtube_12345678901', title: 'Maré', youtubeVideoId: '12345678901', youtubeUrl: 'https://www.youtube.com/watch?v=12345678901', streamUrl: 'https://www.youtube-nocookie.com/embed/12345678901?autoplay=1' };
  assert.deepEqual(dedupeByYouTubeVideoId([a, b, c]).map((item) => item.title), ['Sereia', 'Maré']);
  assert.deepEqual(withoutYouTubeSourceItems([a, base({ title: 'Obra' })]).map((item) => item.title), ['Obra']);
  assert.equal(groupDuplicateVideos([a, b], true).length, 1, 'agrupamento pelo youtubeVideoId');
  assert.deepEqual(
    withoutTooShortVideos([a, b, c, { ...c, videoKey: 'curto', title: 'Curto', youtubeVideoId: '09876543210', youtubeUrl: '', streamUrl: '', duration: 60 }]).map((item) => item.title),
    ['Sereia', 'Maré'],
    'lista recebida deduplica e esconde <2min',
  );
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

// Tela de busca também não renderiza celebridade nem YouTube vindos
// de estado antigo, e deduplica o mesmo youtubeVideoId.
{
  const html = renderToStaticMarkup(React.createElement(SearchScreen, {
    results: [
      person,
      { ...youtubeMovie, title: 'Só no YouTube XYZ' },
      base({ title: 'Obra Um', youtubeVideoId: 'abcdefghijk' }),
      base({ title: 'Obra Dois Diferente', youtubeVideoId: 'abcdefghijk' }),
      film,
    ],
    suggestions: {
      movies: [{ ...youtubeMovie, title: 'Sugestão YouTube XYZ' }],
      series: [series],
      genres: [{ id: 'drama', title: 'Drama', items: [{ ...youtubeMovie, title: 'Gênero YouTube XYZ' }] }],
    },
    loading: false,
    hasSearched: true,
    query: 'Fulana Famosa',
    onQueryChange: () => {},
    onSearchSubmit: () => {},
    onPlay: () => {},
  }));
  assert.equal(html.includes('Fulana Famosa</p>'), false);
  assert.equal(html.includes('Só no YouTube XYZ'), false, 'busca geral sem YouTube');
  assert.ok(html.includes('Maré Alta de Fulana'));
  assert.equal((html.match(/yc-card-title[^>]*>Obra Um<\/p>/g) || []).length, 1);
  assert.equal(html.includes('Obra Dois Diferente'), false, 'busca deduplica youtubeVideoId');
}

// Sugestões da busca geral também sem item do YouTube.
{
  const html = renderToStaticMarkup(React.createElement(SearchScreen, {
    results: [],
    suggestions: {
      movies: [{ ...youtubeMovie, title: 'Sugestão YouTube XYZ' }, film],
      series: [series],
      genres: [{ id: 'drama', title: 'Drama', items: [{ ...youtubeMovie, title: 'Gênero YouTube XYZ' }, film] }],
    },
    loading: false,
    hasSearched: false,
    query: '',
    onQueryChange: () => {},
    onSearchSubmit: () => {},
    onPlay: () => {},
  }));
  assert.equal(html.includes('Sugestão YouTube XYZ'), false);
  assert.equal(html.includes('Gênero YouTube XYZ'), false);
  assert.ok(html.includes('Maré Alta de Fulana'));
}

console.log('home-youtube-busca-pessoa: ok');

// Home catálogo normal: logo+YuCine no tamanho da aba Buscar, abas, top ranqueado e
// nenhum item do YouTube, mesmo recebendo a lista antiga dele.
const {
  SourcesScreen,
  OFFICIAL_FREE_SITE_SOURCES,
  sourceDirectoryMatches,
} = await vite.ssrLoadModule('/src/components/SourcesScreen.tsx');
const { OFFICIAL_SOURCES, OfficialSiteScreen } = await vite.ssrLoadModule('/src/components/OfficialSourceScreen.tsx');
const { BottomNav } = await vite.ssrLoadModule('/src/components/BottomNav.tsx');
const manyYoutube = Array.from({ length: 70 }, (_, i) => ({
  ...youtubeMovie,
  videoKey: `youtube_filme${i}`,
  title: `Historia ${i}`,
  youtubeVideoId: `abcdefghij${i % 10}`,
}));
{
  const html = renderToStaticMarkup(React.createElement(HomeScreen, {
    ...homeProps,
    catalogMovies: [base({ title: 'Maré Alta' })],
    catalogPopularMovies: [base({ title: 'Maré Alta' }), base({ title: 'Rio Bravo' })],
    youtubeMovies: manyYoutube,
    youtubeLoading: false,
  }));
  assert.equal(html.includes('>Início</h1>'), false, 'sem Início enorme');
  assert.ok(html.includes('aria-label="YuCine"'), 'logo+YuCine no tamanho da aba Buscar no cabeçalho');
  assert.ok(html.includes('Descobrir') && html.includes('Em breve'), 'abas da Home');
  assert.ok(html.includes('Mais populares') && html.includes('Top 1: Maré Alta') && html.includes('Top 2: Rio Bravo'),
    'top 1/top 2 ranqueado');
  const shown = manyYoutube.filter((item) => html.includes(item.title)).length;
  assert.equal(shown, 0, `nenhum filme do YouTube na Home, mostrou ${shown}`);
  assert.equal(html.includes('Filmes do YouTube'), false, 'sem fileira do YouTube');
}

// Nav exatamente Início Buscar Fontes Canais Perfil, Fontes no centro.
{
  const html = renderToStaticMarkup(React.createElement(BottomNav, {
    activeTab: 'sources',
    onChange: () => {},
  }));
  const labels = [...html.matchAll(/<span class="mt-0\.5[^"]*">([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(labels, ['Início', 'Buscar', 'Fontes', 'Canais', 'Perfil']);
  assert.equal(html.includes('Cinema'), false);
}

// Fontes: interface compacta aprovada, oficiais grátis no navegador
// interno, PDF só contagem oculta e um filtro dentro da busca.
{
  const html = renderToStaticMarkup(React.createElement(SourcesScreen, {
    telegramStatus: { configured: true, connected: true, username: 'teste' },
    channels: [],
    webSources: [{
      id: 'pdf1', title: 'Meu PDF', url: 'https://exemplo.com/lista.pdf', host: 'exemplo.com',
      sourceKind: 'pdf', items: [], driveIndex: Array.from({ length: 200 }, (_, i) => ({ url: `https://drive.exemplo/${i}` })),
      driveLinkCount: 200, addedAt: 1, updatedAt: 1,
    }],
    onOpenOfficialSource: () => {},
    onOpenOfficialSite: () => {},
    onOpenTelegram: () => {},
    onOpenWebSource: () => {},
    onPlay: () => {},
    onAddWebSource: async () => ({ ok: true }),
    onImportPdf: async () => ({ ok: true }),
  }));
  for (const name of [
    'Favoritas', 'YouTube', 'Dailymotion', 'PeerTube', 'Telegram',
    'Adicionar fonte', 'Importar arquivo', 'Arquivo por link',
    'Fonte interna', 'Fonte de fora', 'Suas fontes', 'Fontes grátis',
    'Pluto TV', 'Mercado Play', 'Rakuten Viki', 'iQIYI', 'Ver todas',
  ]) assert.ok(html.includes(name), `${name} na tela Fontes`);
  assert.equal(/4 opções|Resumo|Conectar conta|Site oficial|Abrir fora/.test(html), false);
  assert.ok(html.includes('200 filmes encontrados'), 'Drive/PDF só contagem');
  assert.equal((html.match(/Filtro de fontes/g) || []).length, 1, 'um filtro dentro da busca');
  assert.ok(html.includes('Buscar fonte por nome ou site'));
  const expectedTitles = [
    'Pluto TV', 'Mercado Play', 'Rakuten Viki', 'iQIYI', 'KOCOWA+',
    'WeTV', 'AsianCrush', 'Plex', 'Filmzie', 'Rakuten TV', 'FilmRise',
    'Tubi', 'Roku Channel', 'Libreflix', 'BandPlay', 'Sesc Digital',
    'Cultura Play', 'SPCine Play', 'ViX', 'Canela.TV', 'Xumo Play',
    'Fawesome', 'RetroCrush',
  ];
  assert.deepEqual(OFFICIAL_FREE_SITE_SOURCES.map((source) => source.title), expectedTitles);
  const modeByTitle = new Map(OFFICIAL_FREE_SITE_SOURCES.map((source) => [source.title, source.mode]));
  assert.equal(modeByTitle.get('Pluto TV'), 'iframe', 'Pluto abre no navegador interno');
  assert.equal(modeByTitle.get('iQIYI'), 'iframe', 'iQIYI abre no navegador interno');
  assert.equal(modeByTitle.get('Mercado Play'), 'external', 'Mercado Play tem bloqueio real de frame');
  const directory = OFFICIAL_FREE_SITE_SOURCES.map((source) => ({
    name: source.title, host: source.host, aliases: source.aliases,
    state: 'Fonte de fora', detail: source.host,
  }));
  const find = (query) => directory.filter((entry) => sourceDirectoryMatches(entry, query)).map((entry) => entry.name);
  for (const [query, name] of [
    ['viki', 'Rakuten Viki'], ['kocowa+', 'KOCOWA+'], ['we tv', 'WeTV'],
    ['plex.tv', 'Plex'], ['tubi tv', 'Tubi'], ['pluto', 'Pluto TV'],
    ['mercado livre play', 'Mercado Play'], ['libreflix', 'Libreflix'],
    ['band play', 'BandPlay'], ['spcine', 'SPCine Play'],
  ]) assert.ok(find(query).includes(name), `busca ${query} encontra ${name}`);
  const appCode = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.ok(appCode.includes('setOfficialSite(target)'), 'App preserva o modo testado da fonte');
  const sourcesCode = readFileSync(new URL('../src/components/SourcesScreen.tsx', import.meta.url), 'utf8');
  assert.ok(sourcesCode.includes("onAddWebSource(site.url, 'internal')"));
  assert.ok(sourcesCode.includes("onAddWebSource(site.url, 'external')"));
  assert.ok(sourcesCode.includes("source.openMode === 'external'"));
}
console.log('inicio-fontes-oficiais: ok');

// Navegador interno: Pluto direto dentro; Mercado Play bloqueado
// abre pelo proxy (carregando, sem iframe branco nem tela de erro).
{
  const pluto = OFFICIAL_FREE_SITE_SOURCES.find((source) => source.title === 'Pluto TV');
  const plutoHtml = renderToStaticMarkup(React.createElement(OfficialSiteScreen, {
    title: pluto.title, url: pluto.url, subtitle: pluto.subtitle,
    mode: pluto.mode, onBack: () => {},
  }));
  assert.ok(plutoHtml.includes('<iframe'), 'Pluto no navegador interno');
  assert.ok(plutoHtml.includes('aria-label="Abrir site"'), 'Abrir site só botão no cabeçalho');
  assert.ok(plutoHtml.includes('data-yc-browser-header-toggle'), 'botão lateral oculta/mostra');
  assert.ok(plutoHtml.includes('var(--yc-safe-top)'), 'conteúdo abaixo da barra de notificação');
  assert.ok(plutoHtml.includes('encrypted-media'), 'vídeo/DRM liberado no iframe');
  assert.ok(plutoHtml.includes('storage-access'), 'sessão/cookies do site liberados');
  assert.ok(plutoHtml.includes('data-yc-browser-gesture="right"'), 'gesto lateral traz o cabeçalho');
  assert.ok(plutoHtml.includes('aria-label="Voltar"'));
  assert.ok(plutoHtml.includes('aria-label="Sair"'), 'sair fácil no cabeçalho');

  const mercado = OFFICIAL_FREE_SITE_SOURCES.find((source) => source.title === 'Mercado Play');
  const mercadoHtml = renderToStaticMarkup(React.createElement(OfficialSiteScreen, {
    title: mercado.title, url: mercado.url, subtitle: mercado.subtitle,
    mode: mercado.mode, onBack: () => {},
  }));
  assert.equal(mercadoHtml.includes('não deixa abrir'), false, 'Mercado Play sem mensagem de bloqueio');
  assert.ok(mercadoHtml.includes('data-yc-browser-header-toggle'), 'botão lateral no Mercado Play');
  assert.equal(/Conectar conta|Site oficial|Abrir fora|login só/.test(mercadoHtml), false);
  assert.ok(mercadoHtml.includes('aria-label="Voltar"'));
}
console.log('fontes-oficiais-gratis: ok');
await vite.close();
