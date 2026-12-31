// Home: fileira do YouTube sempre visível. Busca: pessoa fora, obra fica.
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

console.log('home-youtube-busca-pessoa: ok');

// Início igual Cinema: nome Início, abas, top ranqueado e até 60 do YouTube.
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
  assert.ok(html.includes('>Início</h1>'), 'nome Início igual Cinema');
  assert.ok(html.includes('Descobrir') && html.includes('Em breve'), 'abas do Cinema no Início');
  assert.ok(html.includes('Mais populares') && html.includes('Top 1: Maré Alta') && html.includes('Top 2: Rio Bravo'),
    'top 1/top 2 ranqueado');
  const shown = manyYoutube.filter((item) => html.includes(item.title)).length;
  assert.equal(shown, 60, `Filmes do YouTube até 60, mostrou ${shown}`);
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

// Fontes: oficiais fixas, Pluto/Mercado site oficial, Telegram, Drive/PDF
// só contagem oculta, um filtro só dentro da barra de pesquisa.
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
    'YouTube', 'Dailymotion', 'PeerTube', 'Pluto TV', 'Mercado Play', 'Telegram',
    'Rakuten Viki', 'iQIYI', 'KOCOWA+', 'WeTV', 'AsianCrush', 'Plex', 'Filmzie',
    'Rakuten TV', 'FilmRise', 'Tubi', 'Roku Channel',
  ]) {
    assert.ok(html.includes(name), `fonte ${name} na tela Fontes`);
  }
  assert.ok(html.includes('Oficiais grátis'), 'seção oficiais grátis');
  assert.equal((html.match(/Catálogo no YuCine/g) || []).length, 3, 'só embed oficial é catálogo');
  assert.equal((html.match(/Site oficial dentro do YuCine/g) || []).length, 10,
    'Pluto/Mercado/Viki/iQIYI/KOCOWA dentro');
  assert.equal((html.match(/Abre no site oficial/g) || []).length, 16, 'frame bloqueado abre fora');
  assert.ok(html.includes('Site oficial dentro do YuCine · sem conta'), 'Pluto honesto sem conta');
  assert.ok(html.includes('Pode exigir login/assinatura'), 'login/assinatura honesto');
  assert.equal((html.match(/Disponibilidade no Brasil pode variar/g) || []).length, 6,
    'FilmRise/Tubi/Roku Brasil incerto');
  assert.equal(/reproduz(?:ir)? no YuCine/i.test(html), false, 'sem fingir reprodução interna');
  assert.ok(html.includes('200 filmes encontrados'), 'Drive/PDF só contagem');
  assert.equal(html.includes('Meu PDF'), false, 'lista Drive/PDF oculta até tocar');
  assert.ok(html.includes('Filtro de fontes: Todas'), 'um filtro dentro da barra');
  assert.equal((html.match(/Filtro de fontes/g) || []).length, 1, 'só um botão de filtro, sem filtro no canto');
  assert.match(html, /placeholder="Buscar fonte por nome ou site"[^>]*pr-\[132px\][\s\S]*?aria-label="Filtro de fontes:[^"]*"[^>]*class="absolute right-1\.5 top-1\/2/,
    'filtro absoluto dentro da barra de pesquisa');
  assert.ok(html.includes('Buscar fonte por nome ou site'), 'busca diretório de fontes');
}
console.log('inicio-fontes-oficiais: ok');

// Oficiais grátis: modo/URL/rótulo de cada uma, sem catálogo fingido.
{
  const expected = [
    ['Pluto TV', 'iframe', 'https://pluto.tv/br/'],
    ['Mercado Play', 'iframe', 'https://play.mercadolivre.com.br/'],
    ['Rakuten Viki', 'iframe', 'https://www.viki.com/'],
    ['iQIYI', 'iframe', 'https://www.iq.com/'],
    ['KOCOWA+', 'iframe', 'https://www.kocowa.com/'],
    ['WeTV', 'external', 'https://wetv.vip/'],
    ['AsianCrush', 'external', 'https://www.asiancrush.com/'],
    ['Plex', 'external', 'https://watch.plex.tv/'],
    ['Filmzie', 'external', 'https://filmzie.com/'],
    ['Rakuten TV', 'external', 'https://www.rakuten.tv/br'],
    ['FilmRise', 'external', 'https://filmrise.com/'],
    ['Tubi', 'external', 'https://tubitv.com/'],
    ['Roku Channel', 'external', 'https://therokuchannel.roku.com/'],
  ];
  assert.deepEqual(
    OFFICIAL_FREE_SITE_SOURCES.map((source) => [source.title, source.mode, source.url]),
    expected,
  );
  for (const source of OFFICIAL_FREE_SITE_SOURCES) {
    const label = source.mode === 'iframe' ? 'Site oficial dentro do YuCine' : 'Abre no site oficial';
    assert.ok(source.subtitle.startsWith(label), `${source.title} rótulo ${label}`);
    assert.equal(source.subtitle.includes('Catálogo no YuCine'), false, `${source.title} sem catálogo fingido`);
    if (source.note) assert.ok(source.subtitle.includes(source.note), `${source.title} nota no rótulo`);
  }
  const byTitle = Object.fromEntries(OFFICIAL_FREE_SITE_SOURCES.map((source) => [source.title, source]));
  assert.ok(byTitle['KOCOWA+'].subtitle.includes('Pode exigir login/assinatura'));
  assert.ok(byTitle.Plex.subtitle.includes('login só na página oficial'));
  for (const title of ['FilmRise', 'Tubi', 'Roku Channel']) {
    assert.ok(byTitle[title].subtitle.includes('Disponibilidade no Brasil pode variar'), title);
  }
}

// Busca Fontes por nome/variação/domínio encontra e conecta a certa.
{
  const directory = [
    ...OFFICIAL_SOURCES.map((source) => ({
      name: source.name, host: source.host, aliases: source.aliases,
      state: 'Catálogo no YuCine', detail: 'Filmes e séries completos',
    })),
    ...OFFICIAL_FREE_SITE_SOURCES.map((source) => ({
      name: source.title, host: source.host, aliases: source.aliases,
      state: source.mode === 'iframe' ? 'Site oficial dentro do YuCine' : 'Abre no site oficial',
      detail: source.note,
    })),
  ];
  const find = (query) => directory.filter((entry) => sourceDirectoryMatches(entry, query)).map((entry) => entry.name);
  const cases = [
    ['yt', 'YouTube'], ['daily motion', 'Dailymotion'], ['peer tube', 'PeerTube'],
    ['viki', 'Rakuten Viki'], ['rakuten viki', 'Rakuten Viki'], ['viki.com', 'Rakuten Viki'],
    ['iqiyi', 'iQIYI'], ['iq.com', 'iQIYI'],
    ['kocowa+', 'KOCOWA+'], ['kocowa plus', 'KOCOWA+'],
    ['we tv', 'WeTV'], ['wetv.vip', 'WeTV'],
    ['asian crush', 'AsianCrush'], ['plex.tv', 'Plex'], ['filmzie.com', 'Filmzie'],
    ['rakuten tv', 'Rakuten TV'], ['film rise', 'FilmRise'],
    ['tubi tv', 'Tubi'], ['roku', 'Roku Channel'], ['therokuchannel.roku.com', 'Roku Channel'],
    ['pluto', 'Pluto TV'], ['mercado livre play', 'Mercado Play'],
  ];
  for (const [query, name] of cases) {
    assert.ok(find(query).includes(name), `busca "${query}" encontra ${name}: ${find(query)}`);
  }
  assert.deepEqual(find('rakuten').sort(), ['Rakuten TV', 'Rakuten Viki'], 'rakuten encontra as duas');
  const sourcesCode = readFileSync(new URL('../src/components/SourcesScreen.tsx', import.meta.url), 'utf8');
  assert.ok((sourcesCode.match(/actionLabel: 'Conectar'/g) || []).length >= 2,
    'resultado oficial da busca tem Conectar');
  const appCode = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.ok(appCode.includes("if (target.mode === 'external')"), 'externa abre fora no App');
  assert.ok(appCode.includes("window.open(target.url, '_blank', 'noopener,noreferrer')"));
  assert.ok(appCode.includes('mode={officialSite.mode}'), 'modo chega na tela oficial');
  assert.equal((appCode.match(/onOpenOfficialSite=\{openOfficialSite\}/g) || []).length, 2,
    'Fontes e Configurações conectam pelo mesmo fluxo');
}

// Tela oficial: iframe só onde permitido, externa sem iframe, voltar
// e safe-area preservados, fallback fora e login só no oficial.
{
  const viki = OFFICIAL_FREE_SITE_SOURCES.find((source) => source.title === 'Rakuten Viki');
  const iframeHtml = renderToStaticMarkup(React.createElement(OfficialSiteScreen, {
    title: viki.title, url: viki.url, subtitle: viki.subtitle, mode: viki.mode, onBack: () => {},
  }));
  assert.ok(iframeHtml.includes('<iframe'), 'Viki tenta iframe oficial');
  assert.ok(iframeHtml.includes('src="https://www.viki.com/"'));
  assert.ok(iframeHtml.includes('Site oficial dentro do YuCine'));
  assert.ok(iframeHtml.includes('Pode exigir login/assinatura'));
  assert.ok(iframeHtml.includes('Abrir fora') && iframeHtml.includes('Conectar conta'));
  assert.ok(iframeHtml.includes('aria-label="Voltar"') && iframeHtml.includes('yc-safe-header'));

  const wetv = OFFICIAL_FREE_SITE_SOURCES.find((source) => source.title === 'WeTV');
  const externalHtml = renderToStaticMarkup(React.createElement(OfficialSiteScreen, {
    title: wetv.title, url: wetv.url, subtitle: wetv.subtitle, mode: wetv.mode, onBack: () => {},
  }));
  assert.equal(externalHtml.includes('<iframe'), false, 'WeTV bloqueada sem iframe');
  assert.ok(externalHtml.includes('Abre no site oficial'));
  assert.ok(externalHtml.includes('Abrir WeTV no site oficial'));
  assert.ok(externalHtml.includes('login é só lá'));
  assert.ok(externalHtml.includes('aria-label="Voltar"') && externalHtml.includes('yc-safe-header'));
  assert.ok(externalHtml.includes('safe-area-inset-bottom'), 'safe-area inferior externa');

  const pluto = OFFICIAL_FREE_SITE_SOURCES.find((source) => source.title === 'Pluto TV');
  const plutoHtml = renderToStaticMarkup(React.createElement(OfficialSiteScreen, {
    title: pluto.title, url: pluto.url, subtitle: pluto.subtitle, mode: pluto.mode, onBack: () => {},
  }));
  assert.equal(plutoHtml.includes('Conectar conta'), false, 'Pluto sem conta não pede conectar');
}
console.log('fontes-oficiais-gratis: ok');
await vite.close();
