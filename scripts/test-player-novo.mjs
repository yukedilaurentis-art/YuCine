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
