import fs from 'node:fs';
import assert from 'node:assert';
import net from 'node:net';
import { EventEmitter } from 'node:events';

const read = (p) => fs.readFileSync(p, 'utf8');
const overlay = read('src/components/VideoPlayerOverlay.tsx');
const controls = read('src/components/PlayerControls.tsx');
const catalog = read('src/components/CatalogScreen.tsx');
const app = read('src/App.tsx');
const ffmpegRetry = read('server/ffmpegRetry.ts');

// 1. Embed oficial com watchdog, sem loading infinito; onLoad de
// iframe não marca carregado sozinho (Dailymotion/PeerTube).
assert(overlay.includes('Watchdog do embed oficial'), 'watchdog de embed presente');
assert(overlay.includes('embedStuckSinceRef') && overlay.includes('stuckMs > 12000'),
  'buffering de embed dispara recuperação');
assert(overlay.includes('now - embedSinceRef.current > 15000'),
  'embed sem resposta dispara recuperação');
assert(overlay.includes("scheduleRecovery(true, 'watchdog')")
  && overlay.includes("scheduleRecovery(true, 'error')"),
  'watchdog recarrega, erro troca para alternativa');
assert(overlay.includes('embedRetry < 1') && overlay.includes('embedRetry < 2')
  && overlay.includes('setYoutubeError(true)'),
  'rodadas de embed finitas antes da saída oficial');
const onLoad = overlay.slice(overlay.indexOf('onLoad={() => {'), overlay.indexOf('onLoad={() => {') + 700);
assert(onLoad.includes('embedFrameLoadedAtRef.current = Date.now()')
  && !onLoad.includes('setLoadingMedia(false)'),
  'onLoad não marca carregado sozinho');
assert(overlay.includes('now - embedFrameLoadedAtRef.current > 4000'),
  'embed clicável confirma depois da graça, sem spinner eterno');
console.log('ok - 1 embed oficial com watchdog e onLoad sem confirmar sozinho');

// 2. Watchdog cobre pausado travado/autoplay recusado, sem matar
// pausa intencional (userPausedRef sai antes).
assert(overlay.includes('pausedReadyStuck = el.paused && el.readyState >= 3'),
  'pausado travado readyState>=3 recupera');
assert(overlay.includes('autoplayRefusedRef.current = Date.now()')
  && overlay.includes('autoplayRefusedStuck'),
  'autoplay som+mudo recusados recupera');
assert(overlay.includes('if (!el || userPausedRef.current || el.ended) return;'),
  'pausa intencional fora do watchdog');
assert(overlay.includes('const intentionalPause = userPausedRef.current || hasPlayedRef.current || ct > 0.25'),
  'YouTube pausado antes de tocar não vira pausa intencional');
console.log('ok - 2 buraco do pausado travado fechado sem matar pausa intencional');

// 3. Qualidade preserva posição e mostra loading.
const quality = overlay.slice(overlay.indexOf('const handleSelectQuality'), overlay.indexOf('const handleSelectChannelOption'));
assert(quality.includes('const pos = playbackPosition()')
  && quality.includes('pendingSeekRef.current = pos')
  && quality.includes('setLoadingMedia(true)')
  && quality.includes('setFirstFrameReady(false)')
  && quality.includes("setSrcOverride('')"),
  'qualidade preserva posição, limpa override e mostra loading/capa');
assert(overlay.includes('onClick={() => handleSelectQuality(q.url)}'),
  'botão de qualidade usa o handler que preserva posição');
console.log('ok - 3 troca de qualidade preserva posição com loading');

// 4. Próximo/auto-next só próximo episódio real.
assert(overlay.includes('const nextEpisode = video.seriesKey && video.episodeNumber'),
  'próximo exige série e número de episódio');
assert(overlay.includes('candidate.seriesKey === video.seriesKey')
  && overlay.includes('(candidate.episodeNumber || 0) > (video.episodeNumber || 0)'),
  'próximo é episódio posterior da mesma série');
assert(overlay.includes('if (autoNext && nextEpisode)')
  && overlay.includes('hasNext={Boolean(nextEpisode)}')
  && overlay.includes('onNext={() => nextEpisode && onSelectVideo(nextEpisode)}'),
  'auto-next/botão usam só o próximo episódio');
assert(!overlay.includes('related[0]'), 'filme não pula para recomendação da fila');
console.log('ok - 4 próximo/auto-next só episódio real, filme não pula');

// 5. Controles do embed clicável somem como os demais.
assert(controls.includes('const embedShown = visible || loading || hasError'),
  'embed clicável respeita visible, loading e erro seguram');
assert(controls.includes('data-controls-visible={embedShown}')
  && controls.includes("embedShown ? 'opacity-100' : 'opacity-0'"),
  'controles do embed clicável somem de verdade');
assert(overlay.includes('(!playing && !isClickableOfficialEmbed)')
  && overlay.includes('aria-label="Mostrar controles"'),
  'auto-hide vale para embed clicável e faixa do topo traz de volta');
console.log('ok - 5 controles do embed clicável somem e voltam pelo topo');

// 6. Codec incompatível no mime vai para transcode antes do frame,
// sem descartar o parâmetro codecs.
const { needsTranscodeForIphone, hasIncompatibleCodec, mimeCodecs } =
  await import('../shared/playbackFormat.ts');
assert.equal(mimeCodecs('video/mp4; codecs="avc1.640028, mp4a.40.2"'), 'avc1.640028, mp4a.40.2');
for (const mimeType of [
  'video/mp4; codecs="av01.0.08M.08, mp4a.40.2"',
  'video/mp4; codecs="avc1.640028, ac-3"',
  'video/mp4; codecs="hvc1.1.6.L120.90, mp4a.40.2"',
  'video/mp4; codecs="hev1.1.6.L120.90"',
  'video/webm; codecs="vp9, opus"',
  'video/mp4; codecs="vp09.00.10.08, mp4a.40.2"',
  'video/quicktime; codecs="hvc1.1.6.L120.90"',
]) {
  assert.equal(hasIncompatibleCodec(mimeType), true, `codec incompatível: ${mimeType}`);
  assert.equal(needsTranscodeForIphone({ url: 'https://x/filme.mp4', mimeType }), true,
    `transcode antes do frame: ${mimeType}`);
}
assert.equal(needsTranscodeForIphone({
  url: 'https://x/filme.mp4',
  mimeType: 'video/mp4; codecs="avc1.640028, mp4a.40.2"',
}), false, 'H.264/AAC em MP4 toca direto');
assert.equal(needsTranscodeForIphone({ fileName: 'filme.mkv' }), true, 'MKV continua transcode');
assert.equal(needsTranscodeForIphone({ mimeType: 'video/quicktime' }), false, 'MOV compatível direto');
console.log('ok - 6 codec av01/ac-3/hevc/vp9 no mime converte antes do frame');

// 7. ffmpegRetry: timeout primeiro byte/ociosidade, stderr drenado,
// retry finito e sem repetir falha determinística.
assert(ffmpegRetry.includes('firstByteTimeoutMs') && ffmpegRetry.includes('idleTimeoutMs'),
  'timeout de primeiro byte e ociosidade');
assert(ffmpegRetry.includes("current.stderr.on('data'"), 'stderr sempre consumido');
assert(ffmpegRetry.includes('attempt < 2') && ffmpegRetry.includes('PERMANENT_FFMPEG_ERROR_RE'),
  'retry finito e falha determinística não repete igual');
assert(ffmpegRetry.includes('waitingDrain'), 'backpressure não conta como ociosidade');

const { streamFfmpegWithRetry } = await import('../server/ffmpegRetry.ts');
const fakeRes = () => {
  const res = new EventEmitter();
  res.headers = {};
  res.chunks = [];
  res.statusCode = 0;
  res.writableFinished = false;
  res.writableEnded = false;
  res.status = (code) => { res.statusCode = code; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.write = (chunk) => { res.chunks.push(chunk); return true; };
  res.end = () => { res.writableEnded = true; res.writableFinished = true; res.emit('finish'); };
  res.json = (body) => { res.body = body; res.end(); return res; };
  return res;
};
const waitFinish = (res, ms = 15000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('ffmpegRetry não terminou')), ms);
  res.once('finish', () => { clearTimeout(timer); resolve(res); });
});
try {
  // Sucesso com stderr verboso: drenar stderr não trava a conversão.
  const okRes = fakeRes();
  streamFfmpegWithRetry(okRes, [
    '-hide_banner', '-loglevel', 'verbose',
    '-f', 'lavfi', '-i', 'testsrc=duration=1:size=160x120:rate=10',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-shortest', '-c:v', 'libx264', '-c:a', 'aac',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
    '-f', 'mp4', 'pipe:1',
  ], { firstByteTimeoutMs: 8000, idleTimeoutMs: 8000 });
  await waitFinish(okRes);
  assert.equal(okRes.statusCode, 200, 'conversão responde 200');
  assert(Buffer.concat(okRes.chunks).length > 1000, 'conversão entrega bytes');

  // Origem que aceita e nunca manda: primeiro byte estoura, tenta
  // as rodadas finitas e responde 502 em vez de pendurar.
  let connections = 0;
  const sockets = new Set();
  const hangServer = net.createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
  });
  await new Promise((resolve) => hangServer.listen(0, '127.0.0.1', resolve));
  const hangRes = fakeRes();
  const started = Date.now();
  streamFfmpegWithRetry(hangRes, [
    '-hide_banner', '-loglevel', 'error',
    '-i', `http://127.0.0.1:${hangServer.address().port}/filme.mp4`,
    '-f', 'mp4', 'pipe:1',
  ], { firstByteTimeoutMs: 600, idleTimeoutMs: 600, retryDelaysMs: [50, 50] });
  await waitFinish(hangRes);
  for (const socket of sockets) socket.destroy();
  hangServer.close();
  assert.equal(hangRes.statusCode, 502, 'sem primeiro byte responde 502, não pendura');
  assert(connections >= 1 && connections <= 3, `retry finito, conexões=${connections}`);
  assert(Date.now() - started < 10000, 'timeout de primeiro byte é rápido');
  console.log(`ok - 7 ffmpegRetry entrega, drena stderr e timeout finito (conexões=${connections})`);
} catch (err) {
  if (err?.code !== 'ENOENT') throw err;
  console.log('ffmpeg ausente: parte funcional do ffmpegRetry não testada');
}

// 8. MyMemory com timeout/AbortSignal no App.
const myMemory = app.slice(app.indexOf('const translateTerm'), app.indexOf('const terms ='));
assert(myMemory.includes('new AbortController()')
  && myMemory.includes('controller.abort()')
  && myMemory.includes('3500')
  && myMemory.includes('signal: controller.signal')
  && myMemory.includes('findController.signal'),
  'tradução MyMemory com timeout e abort ligado à busca');
assert(!app.includes('api.mymemory.translated.net/get?q=${encodeURIComponent(term)}&langpair=en|pt-BR`).then'),
  'fetch MyMemory sem timeout não volta');
console.log('ok - 8 MyMemory com timeout/AbortSignal, procurando não trava');

// 9. Capa atrás do loading até o primeiro frame, backdrop quando houver.
assert(overlay.includes('firstFrameReady')
  && overlay.includes('src={video.backdropUrl || video.posterUrl}'),
  'backdrop/capa atrás do loading');
const loadedMetadata = overlay.slice(
  overlay.indexOf('onLoadedMetadata={(e) => {'),
  overlay.indexOf('onLoadedData={(e) => {'),
);
assert(!loadedMetadata.includes('setLoadingMedia(false)')
  && !loadedMetadata.includes('setFirstFrameReady(true)'),
  'loadedmetadata não tira capa/loading');
assert(overlay.includes('requestVideoFrameCallback')
  && overlay.includes('onPlaying={() => {')
  && overlay.includes('setFirstFrameReady(true)'),
  'primeiro frame de verdade tira a capa');
assert(catalog.includes('backdropUrl: video.backdropUrl || item.backdropUrl')
  && catalog.includes('withCatalogArt(playTarget)'),
  'detalhe passa backdrop do catálogo para o player');
console.log('ok - 9 capa/backdrop até o primeiro frame');

console.log('ok - prompt player: embed, pausa, qualidade, próximo, controles, codec, ffmpeg, MyMemory e capa');
