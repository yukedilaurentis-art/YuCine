import assert from 'node:assert';
import { isRealSourceWork, isWorkTitle } from '../shared/workFilter.ts';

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
