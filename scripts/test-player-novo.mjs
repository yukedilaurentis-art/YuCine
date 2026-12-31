import fs from 'node:fs';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
const read=(p)=>fs.readFileSync(p,'utf8');
const srcFiles=[];
const walk=(d)=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=`${d}/${e.name}`; if(e.isDirectory()) walk(p); else if(/\.(tsx|ts)$/.test(e.name)) srcFiles.push(p);}};
walk('src');
const all=srcFiles.map(read).join('\n');
assert(!all.includes('webkitEnterFullscreen'),'player nativo antigo presente');
assert(!all.includes('SeriesScreen'),'SeriesScreen presente');
const videoTags=srcFiles.flatMap((p)=>[...read(p).matchAll(/<video\s/g)].map(()=>[p]));
assert.deepEqual(videoTags,[['src/components/VideoPlayerOverlay.tsx']],'so VideoPlayerOverlay pode ter <video>');
const overlay=read('src/components/VideoPlayerOverlay.tsx');
assert(overlay.includes('controls={false}')&&overlay.includes('playsInline')&&overlay.includes('disablePictureInPicture'));
assert(overlay.includes('attemptPlay')&&overlay.includes('mutedAutoplay')&&overlay.includes('scheduleRecovery'));
assert(!overlay.includes('Details & Related'),'layout antigo embaixo do player');
assert(overlay.includes("aspect-[16/10]")&&overlay.includes('max-h-[460px]'),'player tem que ficar inline no lugar da foto');
assert(!overlay.includes("fixed inset-0 z-[90]"),'player expandido nao pode ser tela grandona preta');
assert(overlay.includes('loadingMedia && video.posterUrl'),'capa atras enquanto carrega, sem tela preta');
const pwa=read('src/lib/pwaUpdate.ts');
assert(pwa.includes("updateViaCache: 'none'")&&pwa.includes('caches.delete')&&pwa.includes('reloadOnce'));
const tg=read('server/telegram.ts');
assert(tg.includes("res.status(range ? 206 : 200)"));
assert(tg.includes('await inFlight.get(firstPart)!'));
assert(!tg.includes('probeInternalMedia'),'ffprobe segurando transcode');
// Caminho transcode: gera amostra e converte com os mesmos codecs/fragmentacao.
try{
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc=duration=2:size=320x240:rate=15','-f','lavfi','-i','sine=frequency=440:duration=2','-shortest','-c:v','libx264','-c:a','aac','-y','/tmp/yucine-test-in.mp4']);
  const out=execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-i','/tmp/yucine-test-in.mp4','-map','0:v:0','-map','0:a:0?','-c:v','libx264','-preset','veryfast','-tune','zerolatency','-crf','20','-pix_fmt','yuv420p','-profile:v','main','-level','4.1','-c:a','aac','-ac','2','-b:a','160k','-movflags','frag_keyframe+empty_moov+default_base_moof+faststart','-frag_duration','1000000','-f','mp4','pipe:1'],{maxBuffer:10*1024*1024});
  assert(out.length>10000 && out.includes(Buffer.from('moof')),'transcode fragmentado falhou');
  console.log('ok - transcode H.264/AAC fragmentado gera moof');
}catch(e){ if(e.code!=='ENOENT') throw e; console.log('ffmpeg ausente: transcode nao testado'); }
const controls=read('src/components/PlayerControls.tsx');
assert(controls.includes('YuCineLogo'),'topo do player so com logo/nome YuCine');
assert(!controls.includes('Lock')&&!overlay.includes('locked'),'botao de bloquear tem que sair');
assert(!overlay.includes('title={displayTitle}')&&!overlay.includes('subtitle={video.channelName}'),'sem nome do filme/fonte no player');
assert(overlay.includes('stuckMs > 15000'),'watchdog nao pode interromper o inicio do stream');
assert(tg.includes('32 * 1024 * 1024'),'janela de range do stream Telegram');
console.log('ok - player unico novo, sem nativo/SeriesScreen, PWA forca update, stream range/transcode');
// Prioridade do player: fundo pausa no cliente e no servidor.
const app=read('src/App.tsx');
assert(app.includes('waitForPlaybackIdle')&&app.includes('catalogFindAbortRef'),'fundo tem que pausar/abortar ao tocar');
assert(overlay.includes('beginPlaybackActivity')&&overlay.includes('notifyPlaybackActive'),'player avisa prioridade');
const catalog=read('src/components/CatalogScreen.tsx');
assert(catalog.includes('prefetchVideoStart(playTarget.streamUrl)'),'detalhe pré-aquece primeiro episódio/filme');
const web=read('server/webSource.ts');
assert(web.includes('waitForPlaybackIdleServer'),'indexação/materialização pausa tocando');
const serverTs=read('server.ts');
assert(serverTs.includes("/api/playback/active")&&serverTs.includes("req.query.bg === '1'"),'rota de prioridade + fundo Telegram');
console.log('ok - player tem prioridade sobre fundo e detalhe pré-aquece');

const driveTs=read('server/drive.ts');
assert(driveTs.includes('transcodeDriveVideo')&&driveTs.includes("needsTranscodeForIphone"),'Drive MKV/AVI tem conversão');
assert(serverTs.includes('/api/drive/transcode/:fileId'),'rota de conversão do Drive');
assert(overlay.includes('/api/drive/transcode/')&&overlay.includes('sourceNeedsTranscode'),'player abre Drive incompatível convertido');
assert(overlay.includes('maxAttempts')&&overlay.includes('Recuperação invisível'),'recuperação invisível');
assert(!overlay.includes('const delays = [700, 1800, 4000, 8000, 12000]'),'sem repetir mesmo stream por 26s');
console.log('ok - Drive converte e recuperação não entra em ciclo');

assert(!overlay.includes('Tentar de novo')&&!overlay.includes('Não foi possível reproduzir este vídeo')&&!overlay.includes('mediaError'),
  'player nunca pede para tentar de novo');
assert(overlay.includes('recoveryRoundRef')&&overlay.includes('waitMs')&&overlay.includes('scheduleRecovery(true)'),
  'rodadas automáticas invisíveis com espera crescente');
assert(tg.includes('GetCdnFile')&&tg.includes('aes-256-ctr')&&tg.includes('ReuploadCdnFile')&&tg.includes('cdnDisabled'),
  'Telegram CDN descriptografa/confere e volta ao DC principal');
assert(tg.includes('SHORT_PART')&&tg.includes('FLOOD_WAIT')&&tg.includes('refreshLocation')&&tg.includes('reconnectClient'),
  'trecho Telegram recupera referência/conexão/flood');
assert(!tg.includes("ext.endsWith('.mkv')) return 'video/webm'"),'MKV não disfarçado de WebM');
const ffmpegRetry=read('server/ffmpegRetry.ts');
assert(ffmpegRetry.includes('attempt < 2')&&ffmpegRetry.includes('streamFfmpegWithRetry'),
  'conversão tenta de novo no servidor antes do primeiro byte');
console.log('ok - recuperação invisível, sem pedir tentar novamente, Telegram CDN/flood/referência');

// Pseudo-fullscreen iPhone/PWA + embed oficial generalizado.
assert(overlay.includes('pseudoFullscreenRef') && overlay.includes('100dvh') && overlay.includes('z-[120]'),
  'fullscreen pseudo CSS fixed/100dvh/z alto');
assert(overlay.includes('requestFullscreen') && overlay.includes('webkitRequestFullscreen'),
  'tenta nativo quando suportado sem quebrar');
assert(overlay.includes('key={`official-embed-${video.videoKey}`}'),
  'iframe com chave estável, sem remontar no fullscreen/minimizar');
assert(!overlay.includes('key={youtubeEmbedSrc}'), 'chave do iframe não pode mudar com a URL');
assert(overlay.includes('allowFullScreen') && overlay.includes('loading="eager"'),
  'embed oficial allowFullScreen + eager');
assert(overlay.includes('isClickableOfficialEmbed') && overlay.includes('officialSourceName'),
  'Dailymotion/PeerTube embed oficial clicável, sem fingir controle');
const indexHtml = read('index.html');
assert(indexHtml.includes('rel="preconnect" href="https://www.youtube-nocookie.com"')
  && indexHtml.includes('rel="preconnect" href="https://i.ytimg.com"'),
  'preconnect youtube-nocookie/i.ytimg');
const controlsFs = read('src/components/PlayerControls.tsx');
assert(controlsFs.includes('Sair da tela cheia') && controlsFs.includes('officialEmbed')
  && controlsFs.includes('YuCineLogo') && !controlsFs.includes('Lock'),
  'controles fullscreen com logo YuCine e sem cadeado');
console.log('ok - pseudo-fullscreen iPhone/PWA, embed oficial YouTube/Dailymotion/PeerTube, preconnect');
