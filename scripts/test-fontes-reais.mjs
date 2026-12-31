import assert from 'node:assert';
import { isCodeJunkTitle, isRandomCodeTitle, isRealSourceWork, isWorkTitle } from '../shared/workFilter.ts';
import { workDisplayTitle } from '../shared/displayTitle.ts';
import { withoutTooShortVideos } from '../src/lib/dedupe.ts';
import { normalizeWebSources } from '../src/lib/firebase.ts';

const base = { videoKey: 'x', channelId: 'c', channelName: 'Canal Filmes', date: 0, duration: 3600 };

// Vídeo real identificado entra.
assert(isRealSourceWork({ ...base, source: 'telegram', title: 'Esqueceram de Mim', streamUrl: '/api/telegram/stream/1/2?mt=t', mimeType: 'video/mp4' }));
assert(isRealSourceWork({ ...base, source: 'telegram', title: 'Episódio 3', seriesTitle: 'NCIS', episodeNumber: 3, seasonNumber: 1, streamUrl: '/api/telegram/stream/1/2?mt=t' }));
assert(isRealSourceWork({ ...base, source: 'drive', title: 'Uma Noite de Crime', streamUrl: '/api/drive/stream/abc?mt=t' }));
assert(isRealSourceWork({ ...base, source: 'website', title: 'Harry Potter e a Pedra Filosofal', streamUrl: '/api/web-source/stream?url=https%3A%2F%2Fx.com%2Ffilme.mp4&mt=t' }));

// Aleatório/não-vídeo não entra em fonte/Home/busca/detalhe.
for (const title of ['Trailer oficial', 'Vídeo 123', 'Filme', 'a1b2c3d4e5f6', 'Clique aqui para entrar no grupo', 'Promoção imperdível #filme #serie', 'Aula de inglês completa', '2024-01-01']) {
  assert(!isWorkTitle(title), `título aleatório passou: ${title}`);
  assert(!isRealSourceWork({ ...base, source: 'telegram', title, streamUrl: '/api/telegram/stream/1/2?mt=t', mimeType: 'video/mp4' }), `aleatório passou: ${title}`);
}
// Sem prova de vídeo não entra, mesmo com título bonito.
assert(!isRealSourceWork({ ...base, source: 'website', title: 'Esqueceram de Mim', streamUrl: '/api/web-source/stream?url=https%3A%2F%2Fx.com%2Fpagina&mt=t', mimeType: 'video/mp4' }));
assert(!isRealSourceWork({ ...base, source: 'telegram', title: 'Esqueceram de Mim', streamUrl: '/api/telegram/stream/1/2?mt=t', mimeType: 'application/pdf' }));
assert(!isRealSourceWork({ ...base, source: 'drive', title: 'Esqueceram de Mim', rawTitle: 'filme.zip', streamUrl: '/api/drive/stream/abc?mt=t' }));
assert(!isRealSourceWork({ ...base, source: 'website', title: 'Canal Filmes', streamUrl: '/api/web-source/stream?url=https%3A%2F%2Fx.com%2Ffilme.mp4&mt=t' }));
// Série só com episódio real.
assert(!isRealSourceWork({ ...base, source: 'telegram', title: 'NCIS', episodes: [{ ...base, source: 'telegram', title: 'Trailer', streamUrl: '/api/telegram/stream/1/2?mt=t' }] }));

console.log('ok - fonte só mostra vídeo real filme/série identificado');


// Código minificado da página nunca é nome de obra, nem em PDF/documento,
// nem vindo de cache antigo. Sem nome específico, não mostra.
const codeJunk = 'a return a?a height/a rows:0 SUa=function a return a qj?a TD:a Yc TUa-function a,b a=a Yc*';
assert.equal(isCodeJunkTitle(codeJunk), true);
assert.equal(isWorkTitle(codeJunk), false);
assert.equal(isRealSourceWork({ ...base, source: 'website', title: codeJunk, rawTitle: codeJunk, documentLink: true, streamUrl: '/api/web-source/stream?url=https%3A%2F%2Fx.com%2Ffilme.mp4&mt=t' }), false);
assert.equal(isRealSourceWork({ ...base, source: 'drive', title: 'Filme', rawTitle: 'arquivo-generico-123456.mp4', documentLink: true, streamUrl: '/api/drive/stream/abc?mt=t' }), false);
assert.equal(workDisplayTitle({ source: 'website', title: codeJunk, rawTitle: codeJunk, channelName: 'Site' }), '');
assert.equal(withoutTooShortVideos([{ ...base, source: 'website', title: codeJunk, rawTitle: codeJunk, documentLink: true, streamUrl: '/api/web-source/stream?url=https%3A%2F%2Fx.com%2Ffilme.mp4&mt=t' }]).length, 0);
const oldCache = normalizeWebSources([{
  id: 'web_site', url: 'https://site.exemplo/', host: 'site.exemplo', title: codeJunk,
  items: [
    { videoKey: 'junk', source: 'website', title: codeJunk, rawTitle: codeJunk, documentLink: true, streamUrl: '/api/web-source/stream?url=https%3A%2F%2Fx.com%2Ffilme.mp4&mt=t' },
    { videoKey: 'real', source: 'website', title: codeJunk, rawTitle: 'Sereia (2023) Dublado.mp4', documentLink: true, streamUrl: '/api/web-source/stream?url=https%3A%2F%2Fx.com%2Fsereia.mp4&mt=t' },
  ],
  driveIndex: [{ id: 'ABCDEFGHIJKLMNOP', kind: 'file', title: codeJunk, context: codeJunk, url: 'https://drive.google.com/file/d/ABCDEFGHIJKLMNOP/view' }],
}]);
assert.equal(oldCache[0].title, 'site.exemplo');
assert.deepEqual(oldCache[0].items.map((item) => item.title), ['Sereia']);
assert.equal(oldCache[0].driveIndex[0].title, '');
assert.equal(oldCache[0].driveIndex[0].context.includes('return'), false);

// Se outro campo guarda o nome real, mostra com o nome limpo.
const rescued = { ...base, source: 'website', title: codeJunk, rawTitle: 'Sereia (2023) Dublado.mp4', documentLink: true, streamUrl: '/api/web-source/stream?url=https%3A%2F%2Fx.com%2Fsereia.mp4&mt=t' };
assert.equal(isRealSourceWork(rescued), true);
assert.equal(workDisplayTitle(rescued), 'Sereia');
assert.equal(withoutTooShortVideos([rescued])[0].title, 'Sereia');

// Título normal com pontuação não é código.
for (const title of ['Missão: Impossível', 'Velozes & Furiosos', 'Homem-Aranha: De Volta ao Lar', '2001: Uma Odisseia no Espaço', 'Se7en', 'WALL·E', 'Amélie', 'O Auto da Compadecida 2']) {
  assert.equal(isCodeJunkTitle(title), false, `título normal virou código: ${title}`);
  assert.equal(isWorkTitle(title), true, `título normal caiu: ${title}`);
}
assert.equal(workDisplayTitle({ source: 'catalog', videoKey: 'catalog_1917', title: '1917', channelName: 'Catálogo' }), '1917');

// Catálogo genuíno continua, mas perde play de fonte código/sem nome.
const catalogWithJunkSource = withoutTooShortVideos([{
  ...base, source: 'catalog', videoKey: 'catalog_sereia', title: 'Sereia', channelName: 'Catálogo',
  catalogOnly: true, hasSource: true, streamUrl: '/api/web-source/stream?url=https%3A%2F%2Fx.com%2Ffilme.mp4&mt=t',
  linkedSource: { ...base, source: 'website', videoKey: 'junk', title: codeJunk, rawTitle: codeJunk, documentLink: true, streamUrl: '/api/web-source/stream?url=https%3A%2F%2Fx.com%2Ffilme.mp4&mt=t' },
}]);
assert.equal(catalogWithJunkSource.length, 1);
assert.equal(catalogWithJunkSource[0].hasSource, false);
assert.equal(catalogWithJunkSource[0].linkedSource, undefined);
assert.equal(catalogWithJunkSource[0].streamUrl, '');

assert.equal(isRealSourceWork({ ...base, source: 'website', title: 'Sereia', provenVideo: true, streamUrl: '/api/web-source/stream?url=https%3A%2F%2Fx.com%2Fplayer%2F123&mt=t' }), true,
  'tag video/endpoint provado sem extensão continua');
assert.equal(isRealSourceWork({ ...base, source: 'website', title: 'Sereia', streamUrl: '/api/web-source/stream?url=https%3A%2F%2Fx.com%2Fplayer%3Ffile%3Dsereia.mp4&mt=t' }), true,
  'endpoint nomeado com arquivo de vídeo continua');
console.log('ok - código lixo/sem nome específico oculto, nome real resgata');

// Página oficial titulada sem stream entra só para abrir no site;
// curto conhecido e código YY nunca entram.
assert.equal(isRealSourceWork({ ...base, source: 'website', title: 'Historia Boa', streamUrl: '', provenVideo: false, officialPageUrl: 'https://pluto.tv/watch/historia-boa' }), true);
assert.equal(isRealSourceWork({ ...base, source: 'website', title: 'Historia Boa', streamUrl: '', provenVideo: true, officialPageUrl: 'https://pluto.tv/watch/historia-boa' }), false,
  'sem stream não finge provenVideo');
assert.equal(isRealSourceWork({ ...base, source: 'website', title: 'Historia Boa', streamUrl: '', provenVideo: false, officialPageUrl: 'https://exemplo.com/login' }), false);
assert.equal(isRealSourceWork({ ...base, source: 'website', title: 'Historia Boa', duration: 90, streamUrl: '/api/web-source/stream?url=https%3A%2F%2Fx.com%2Ffilme.mp4&mt=t' }), false,
  'menos de 2 min fora');
assert.equal(isRandomCodeTitle('YYJÁÉ.mp4'), true);
assert.equal(isRandomCodeTitle('Historia Boa 2 (2024).mp4'), false);
assert.equal(workDisplayTitle({ title: 'YYJÁÉ', rawTitle: 'YYJÁÉ.mp4', posterSearchTitle: 'YYJÁÉ' }), '');
assert.equal(workDisplayTitle({ title: 'YYJÁÉ', rawTitle: 'Historia Boa (2024).mp4' }), 'Historia Boa');
console.log('ok - oficial sem stream, curto fora, YY nunca display');
