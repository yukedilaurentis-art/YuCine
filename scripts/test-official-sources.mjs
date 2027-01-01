// Fontes oficiais gratuitas: Dailymotion + PeerTube (SepiaSearch),
// YouTube delegando. Só embed oficial público de filme/série completo.
// Rodar: npx tsx scripts/test-official-sources.mjs
// Real (opcional): YUCINE_REAL_OFFICIAL=1 npx tsx scripts/test-official-sources.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  browseDailymotionWorks,
  browsePeerTubeWorks,
  browseOfficialSource,
} from '../server/officialSources.ts';
import { isRealSourceWork } from '../shared/workFilter.ts';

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
const json = (data) => new Response(JSON.stringify(data), {
  status: 200, headers: { 'content-type': 'application/json' },
});

// Dailymotion: allow_embed false/privado/senha/live/trailer/curto fora;
// paginação por page+has_more e depois consulta variada, sem repetir.
{
  const seenParams = [];
  const fetchImpl = async (input) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'api.dailymotion.com');
    const search = url.searchParams.get('search') || '';
    const page = Number(url.searchParams.get('page') || 1);
    seenParams.push({ search, page, fields: url.searchParams.get('fields') || '' });
    if (search.includes('Sereia Azul')) {
      return json({
        has_more: false,
        list: [
          { id: 'xsereia1', title: 'Sereia Azul (2024) Filme Completo Dublado', duration: 5400, thumbnail_720_url: 'https://s1.dmcdn.net/v/xsereia1.jpg', url: 'https://www.dailymotion.com/video/xsereia1', allow_embed: true, language: 'pt', private: false, password_protected: false, mode: 'vod' },
          { id: 'xsereia2', title: 'Sereia Azul Temporada 1 Episódio 1 Dublado', duration: 1500, thumbnail_720_url: 'https://s1.dmcdn.net/v/xsereia2.jpg', url: 'https://www.dailymotion.com/video/xsereia2', allow_embed: true, language: 'pt', private: false, password_protected: false, mode: 'vod' },
          { id: 'xsereia3', title: 'Sereia Azul Trailer Oficial', duration: 130, allow_embed: true, private: false, password_protected: false, mode: 'vod' },
          { id: 'xsereia4', title: 'Sereia Azul Filme Completo Legendado', duration: 5400, allow_embed: false, private: false, password_protected: false, mode: 'vod' },
        ],
      });
    }
    const seed = hashText(`${search}:${page}`);
    const list = [0, 1, 2, 3, 4, 5].map((i) => ({
      id: `x${seed.toString(36)}p${page}i${i}`,
      title: `${pairTitle(seed + i * 11, i)} (2024) Filme Completo Dublado`,
      duration: 5400,
      thumbnail_720_url: 'https://s1.dmcdn.net/v/capa.jpg',
      url: `https://www.dailymotion.com/video/x${seed.toString(36)}p${page}i${i}`,
      allow_embed: true, language: 'pt', private: false, password_protected: false, mode: 'vod',
    }));
    if (page === 1) {
      list.push(
        { id: 'xbloqueado', title: 'Bloqueado Aurora Filme Completo Dublado', duration: 5400, allow_embed: false, private: false, password_protected: false, mode: 'vod' },
        { id: 'xprivado', title: 'Privado Brisa Filme Completo Dublado', duration: 5400, allow_embed: true, private: true, password_protected: false, mode: 'vod' },
        { id: 'xsenha', title: 'Senha Cais Filme Completo Dublado', duration: 5400, allow_embed: true, private: false, password_protected: true, mode: 'vod' },
        { id: 'xlive', title: 'Live Duna Filme Completo Dublado', duration: 5400, allow_embed: true, private: false, password_protected: false, mode: 'live' },
        { id: 'xtrailer', title: 'Estrela Trailer Oficial', duration: 5400, allow_embed: true, private: false, password_protected: false, mode: 'vod' },
        { id: 'xcurto', title: 'Farol Filme Completo', duration: 90, allow_embed: true, private: false, password_protected: false, mode: 'vod' },
      );
    }
    return json({ has_more: page < 2, list });
  };

  const page1 = await browseDailymotionWorks('', '', fetchImpl);
  assert.ok(page1.items.length >= 18, `dailymotion página 1: ${page1.items.length}`);
  assert.ok(page1.nextCursor);
  assert.ok(seenParams.every((entry) => entry.fields.includes('allow_embed')));
  assert.ok(seenParams.some((entry) => entry.page === 2), 'paginação real por page');
  for (const item of page1.items) {
    assert.equal(item.source, 'website');
    assert.equal(item.channelId, 'dailymotion');
    assert.equal(item.channelName, 'Dailymotion');
    assert.equal(item.officialSourceName, 'Dailymotion');
    assert.equal(item.officialEmbedUrl, item.streamUrl);
    assert.match(item.streamUrl, /^https:\/\/www\.dailymotion\.com\/embed\/video\/[A-Za-z0-9]+\?autoplay=1&mute=0$/);
    assert.equal(item.provenVideo, true);
    assert.equal(item.documentLink, false);
    assert.equal(isRealSourceWork(item), true);
  }
  assert.equal(page1.items.some((item) => /bloqueado|privado|senha|live|trailer/i.test(item.rawTitle || '')), false);
  assert.equal(new Set(page1.items.map((item) => item.videoKey)).size, page1.items.length);

  const page2 = await browseDailymotionWorks('', page1.nextCursor, fetchImpl);
  assert.ok(page2.items.length >= 12, `dailymotion página 2: ${page2.items.length}`);
  assert.ok(page2.nextCursor && page2.nextCursor !== page1.nextCursor);
  const page1Keys = new Set(page1.items.map((item) => item.videoKey));
  assert.ok(page2.items.every((item) => !page1Keys.has(item.videoKey)), 'sem repetir entre páginas');

  const found = await browseDailymotionWorks('Sereia Azul', '', fetchImpl);
  assert.ok(found.items.some((item) => item.title === 'Sereia Azul' && !item.episodeNumber));
  assert.ok(found.items.some((item) => item.episodeNumber === 1));
  assert.equal(found.items.length, 2, 'trailer e embed bloqueado fora da busca');
}

// PeerTube/SepiaSearch: privado/NSFW/http/Archive/trailer/curto fora;
// paginação por start, depois consulta variada, sem repetir.
{
  const seenParams = [];
  const fetchImpl = async (input) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'sepiasearch.org');
    assert.equal(url.searchParams.get('nsfw'), 'false');
    assert.equal(url.searchParams.get('durationMin'), '600');
    assert.equal(url.searchParams.get('sort'), '-match');
    const search = url.searchParams.get('search') || '';
    const start = Number(url.searchParams.get('start') || 0);
    seenParams.push({ search, start });
    const video = (patch) => ({
      name: 'Aurora Brisa (2024) Filme Completo Dublado',
      duration: 5400,
      embedUrl: 'https://instancia.exemplo/videos/embed/uuid-aurora',
      thumbnailUrl: 'https://instancia.exemplo/lazy-static/thumbnails/aurora.jpg',
      previewUrl: 'https://instancia.exemplo/lazy-static/previews/aurora.jpg',
      url: 'https://instancia.exemplo/videos/watch/uuid-aurora',
      privacy: { id: 1, label: 'Public' },
      nsfw: false,
      licence: { id: 1, label: 'Attribution' },
      language: { id: 'pt', label: 'Português' },
      ...patch,
    });
    if (search.includes('Luzia')) {
      return json({
        total: 4,
        data: [
          video({ name: 'Luzia (2024) Filme Completo Dublado', embedUrl: 'https://instancia.exemplo/videos/embed/uuid-luzia-filme', url: 'https://instancia.exemplo/videos/watch/uuid-luzia-filme' }),
          video({ name: 'Luzia Temporada 1 Episódio 1 Dublado', duration: 1500, embedUrl: 'https://instancia.exemplo/videos/embed/uuid-luzia-ep1', url: 'https://instancia.exemplo/videos/watch/uuid-luzia-ep1' }),
          video({ name: 'Luzia Filme Completo Legendado', privacy: { id: 2, label: 'Unlisted' }, embedUrl: 'https://instancia.exemplo/videos/embed/uuid-luzia-privada' }),
          video({ name: 'Luzia Filme Completo Dublado', nsfw: true, embedUrl: 'https://instancia.exemplo/videos/embed/uuid-luzia-nsfw' }),
        ],
      });
    }
    const seed = hashText(`${search}:${start}`);
    const data = [0, 1, 2, 3, 4, 5].map((i) => video({
      name: `${pairTitle(seed + i * 17, i)} (2023) Filme Completo Dublado`,
      embedUrl: `https://instancia.exemplo/videos/embed/uuid-${seed}-${start}-${i}`,
      url: `https://instancia.exemplo/videos/watch/uuid-${seed}-${start}-${i}`,
    }));
    if (start === 0) {
      data.push(
        video({ name: 'Privada Aurora Filme Completo Dublado', privacy: { id: 3, label: 'Private' }, embedUrl: 'https://instancia.exemplo/videos/embed/uuid-privada' }),
        video({ name: 'Nsfw Brisa Filme Completo Dublado', nsfw: true, embedUrl: 'https://instancia.exemplo/videos/embed/uuid-nsfw' }),
        video({ name: 'Http Cais Filme Completo Dublado', embedUrl: 'http://instancia.exemplo/videos/embed/uuid-http' }),
        video({ name: 'Internet Archive Filme Completo Dublado', embedUrl: 'https://archive.org/embed/algum-filme' }),
        video({ name: 'Duna Trailer Oficial', embedUrl: 'https://instancia.exemplo/videos/embed/uuid-trailer' }),
        video({ name: 'Estrela Filme Completo', duration: 90, embedUrl: 'https://instancia.exemplo/videos/embed/uuid-curto' }),
      );
    }
    return json({ total: 120, data });
  };

  const page1 = await browsePeerTubeWorks('', '', fetchImpl);
  assert.ok(page1.items.length >= 18, `peertube página 1: ${page1.items.length}`);
  assert.ok(page1.nextCursor);
  assert.ok(seenParams.some((entry) => entry.start === 50), 'paginação real por start');
  for (const item of page1.items) {
    assert.equal(item.source, 'website');
    assert.equal(item.channelId, 'peertube');
    assert.equal(item.channelName, 'PeerTube');
    assert.equal(item.officialSourceName, 'PeerTube');
    assert.equal(item.officialEmbedUrl, item.streamUrl);
    assert.match(item.streamUrl, /^https:\/\/[^/]+\/videos\/embed\/[^?]+\?autoplay=1$/);
    assert.equal(item.provenVideo, true);
    assert.equal(item.documentLink, false);
    assert.equal(isRealSourceWork(item), true);
  }
  assert.equal(page1.items.some((item) => /privada|nsfw|http|archive|trailer/i.test(item.rawTitle || '')), false);
  assert.equal(new Set(page1.items.map((item) => item.videoKey)).size, page1.items.length);

  const page2 = await browsePeerTubeWorks('', page1.nextCursor, fetchImpl);
  assert.ok(page2.items.length >= 12, `peertube página 2: ${page2.items.length}`);
  assert.ok(page2.nextCursor && page2.nextCursor !== page1.nextCursor);
  const page1Keys = new Set(page1.items.map((item) => item.videoKey));
  assert.ok(page2.items.every((item) => !page1Keys.has(item.videoKey)), 'sem repetir entre páginas');

  const found = await browsePeerTubeWorks('Luzia', '', fetchImpl);
  assert.ok(found.items.some((item) => item.title === 'Luzia' && !item.episodeNumber));
  assert.ok(found.items.some((item) => item.episodeNumber === 1));
  assert.equal(found.items.length, 2, 'privado/NSFW fora da busca');
}

// YouTube delega pelo browseOfficialSource; contrato no cliente/servidor.
{
  const renderer = (videoId, title, duration) => ({
    videoRenderer: {
      videoId,
      title: { runs: [{ text: title }] },
      lengthText: { simpleText: duration },
      ownerText: { runs: [{ text: 'Canal Filmes' }] },
    },
  });
  const html = '<html><head><title>busca - YouTube</title></head><body>'
    + `<script>var ytInitialData = ${JSON.stringify({
      contents: [renderer('abcdefghijk', 'Sereia (2023) Filme Completo Dublado', '1:30:00')],
    })};</script></body></html>`;
  const fetchImpl = async (input) => (String(input).includes('/oembed')
    ? new Response('{}', { status: 200 })
    : new Response(html, { status: 200, headers: { 'content-type': 'text/html' } }));
  const result = await browseOfficialSource('youtube', 'Sereia', '', fetchImpl);
  assert.deepEqual(result.items.map((item) => item.title), ['Sereia']);
  assert.equal(result.items[0].source, 'youtube');
  assert.ok(result.nextCursor);

  const api = readFileSync(new URL('../src/lib/api.ts', import.meta.url), 'utf8');
  assert.ok(api.includes("export type OfficialSourceId = 'youtube' | 'dailymotion' | 'peertube'"));
  assert.ok(api.includes('export async function fetchOfficialSourceBrowse('));
  assert.ok(api.includes("fetch('/api/sources/browse'"));
  assert.ok(api.includes('export async function fetchYouTubeBrowse('));
  assert.ok(api.includes("fetch('/api/youtube/browse'"));
  assert.ok(api.includes('export async function searchYouTubeWorks('));
  const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  assert.ok(server.includes("app.post('/api/youtube/browse'"));
  assert.ok(server.includes("app.post('/api/sources/browse'"));
  const types = readFileSync(new URL('../shared/types.ts', import.meta.url), 'utf8');
  assert.ok(types.includes('officialEmbedUrl?: string'));
  assert.ok(types.includes('officialSourceName?: string'));
  const official = readFileSync(new URL('../server/officialSources.ts', import.meta.url), 'utf8');
  assert.equal(official.includes('api.vimeo'), false, 'sem Vimeo fingido');
  assert.equal(official.includes('player.vimeo'), false, 'sem Vimeo fingido');
}

// Contrato da interface de Fontes/navegador interno.
{
  const readUi = (name) => readFileSync(new URL(`../src/components/${name}`, import.meta.url), 'utf8');
  const sources = readUi('SourcesScreen.tsx');
  const official = readUi('OfficialSourceScreen.tsx');
  const webSource = readUi('WebSourceScreen.tsx');
  const settings = readUi('SettingsScreen.tsx');
  const channels = readUi('ChannelsScreen.tsx');
  const profile = readUi('ProfileScreen.tsx');
  const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');

  for (const label of ['Favoritas', 'Adicionar fonte', 'Importar arquivo', 'Arquivo por link', 'Fonte interna', 'Fonte de fora', 'Seus canais', 'Fontes grátis', 'Ver todas']) {
    assert.ok(sources.includes(label), `Fontes sem "${label}"`);
  }
  assert.ok(sources.includes('grid grid-cols-4'), 'favoritas/adicionar em 4 por linha');
  assert.equal(sources.includes('Não carregou como fonte interna'), false, 'sem mensagem proibida de falha interna');
  assert.ok(sources.includes('Procurando vídeos'), 'interna tentando em segundo plano, sem virar navegador');
  assert.equal(/Resumo|4 opções|Conectar conta|Site oficial|Abrir fora/i.test(sources), false);
  assert.equal(/Conectar conta|Site oficial|Abrir fora/i.test(official), false);
  assert.ok(official.includes('yc-internal-browser-open'), 'navegador esconde a nav do app');
  assert.ok(css.includes('body.yc-internal-browser-open .yc-bottom-nav'), 'CSS esconde a nav no navegador');
  assert.ok(official.includes('aria-label="Abrir site"'), 'Abrir site só botão no cabeçalho');
  assert.equal(sources.includes('Abrir site'), false, 'lista de fontes sem Abrir site');
  assert.equal(official.includes('não deixa abrir'), false, 'sem mensagem de bloqueio');
  assert.ok(official.includes('data-yc-browser-header-toggle'), 'botão lateral do cabeçalho');
  assert.ok(official.includes('headerVisible'), 'cabeçalho mínimo que some e volta');
  assert.ok(official.includes('allow="autoplay; fullscreen; encrypted-media; picture-in-picture'), 'vídeo dentro do site');
  assert.equal(webSource.includes('onOpenSite({'), false, 'fonte interna sem saída para navegador');
  assert.equal(/Assistir no site/i.test(webSource), false);
  assert.equal(webSource.includes('Nenhum vídeo carregou nesta fonte'), false, 'sem mensagem proibida na fonte');
  assert.ok(webSource.includes('Procurando vídeos nesta fonte'));
  assert.equal(settings.includes("id: 'sources'"), false, 'sem Fontes em Configurações');
  assert.equal(settings.includes('<SourcesScreen'), false, 'sem tela de Fontes em Configurações');
  for (const [name, text] of [['Fontes', sources], ['Canais', channels], ['Perfil', profile], ['Configurações', settings]]) {
    assert.ok(text.includes('<YuCineLogo size="md"'), `${name} com logo do mesmo tamanho da aba Buscar`);
    assert.equal(text.includes('<YuCineLogo size="sm"'), false, `${name} sem logo pequena`);
  }
}

console.log('official-sources: ok');

// Fetch real opcional: só contagem, sem segredo/log de chave.
if (process.env.YUCINE_REAL_OFFICIAL === '1') {
  for (const source of ['youtube', 'dailymotion', 'peertube']) {
    const first = await browseOfficialSource(source, '');
    const second = first.nextCursor
      ? await browseOfficialSource(source, '', first.nextCursor)
      : { items: [] };
    const overlap = second.items.filter((item) =>
      first.items.some((other) => other.videoKey === item.videoKey)).length;
    console.log(`real ${source}: página1=${first.items.length} página2=${second.items.length} repetidos=${overlap}`);
  }
  const search = await browseOfficialSource('youtube', 'Sereia');
  console.log(`real youtube busca "Sereia": ${search.items.length}`);
}
