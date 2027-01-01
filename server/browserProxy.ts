import net from 'net';
import tls from 'tls';
import type { IncomingMessage } from 'http';
import type { Request, Response } from 'express';
import {
  parsePublicUrl,
  readBodyCapped,
  requestPinned,
  validatePublicUrl,
  WebSourceError,
} from './webSource.js';

// Navegador interno de verdade para "Fonte de fora": qualquer site
// público abre aqui dentro, inclusive os que mandam X-Frame-Options/
// CSP frame-ancestors (Mercado Play, WeTV, Tubi...). O site é servido
// pelo nosso servidor num caminho que espelha o endereço dele
// (/api/browser/<token>/https/<host>/<caminho>), com URLs reescritas,
// jar de cookies por usuário no servidor e um shim de runtime que
// redireciona fetch/XHR/WebSocket/storage para o proxy.
//
// Segurança:
// - Auth: media token (mesmo das streams) no caminho; sem token, 401.
//   Não é proxy público.
// - SSRF: mesma validação da fonte interna (parsePublicUrl +
//   validatePublicUrl + conexão fixada no IP validado) em TODA
//   requisição, redirect e WebSocket. Privado/localhost/metadata
//   nunca conecta. URL com credencial embutida é recusada.
// - Isolamento: o cliente abre o proxy em iframe sandbox SEM
//   allow-same-origin (origem opaca): script do site não alcança
//   storage/token do YuCine. localStorage/cookies do site vivem no
//   jar do servidor, separados por usuário e por origem do site.
// - Nada de corpo de requisição, cookie ou senha é logado. Login é
//   entre a pessoa e o site; o proxy só transporta, como um
//   navegador. DRM/captcha/login protegido não são contornados:
//   se o site impõe, o caminho é "Abrir site" no cabeçalho.
// - Concorrência limitada por usuário para não virar proxy abusável.

const MAX_TRANSFORM_BYTES = 16 * 1024 * 1024;
const MAX_STORAGE_BYTES = 1024 * 1024;
const MAX_COOKIES_PER_USER = 2000;
const MAX_JAR_USERS = 500;
const MAX_CONCURRENT_PER_USER = 96;
const HEADER_TIMEOUT_MS = 30000;
const STREAM_IDLE_MS = 180000;
const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

// ---------------------------------------------------------------------------
// Caminho do proxy: /api/browser/<mt>/<scheme>/<host>[:porta]/<path>?<query>
// Espelhar o caminho faz URL relativa do site resolver sozinha dentro
// do proxy; só absoluta/raiz precisa de reescrita.
// ---------------------------------------------------------------------------

export function browserProxyPath(mediaToken: string, target: URL, sessionId = ''): string {
  const host = target.port ? `${target.hostname}:${target.port}` : target.hostname;
  const clean = new URL(target.toString());
  clean.searchParams.delete('__ycbs');
  const search = sessionId
    ? `${clean.search}${clean.search ? '&' : '?'}__ycbs=${encodeURIComponent(sessionId)}`
    : clean.search;
  return `/api/browser/${encodeURIComponent(mediaToken)}/${clean.protocol.replace(':', '')}/${encodeURIComponent(host)}${clean.pathname || '/'}${search}`;
}

export interface ParsedBrowserPath {
  mediaToken: string;
  target: URL;
  sessionId: string;
}

export function parseBrowserPath(originalUrl: string, prefix = '/api/browser/'): ParsedBrowserPath | null {
  try {
    const raw = new URL(originalUrl, 'http://yucine.invalid');
    if (!raw.pathname.startsWith(prefix)) return null;
    const rest = raw.pathname.slice(prefix.length);
    const parts = rest.split('/');
    if (parts.length < 3) return null;
    const mediaToken = decodeURIComponent(parts[0]);
    const scheme = parts[1];
    if (scheme !== 'http' && scheme !== 'https' && scheme !== 'ws' && scheme !== 'wss') return null;
    const host = decodeURIComponent(parts[2]);
    if (!host) return null;
    const path = `/${parts.slice(3).join('/')}`;
    const httpScheme = scheme === 'ws' ? 'http' : scheme === 'wss' ? 'https' : scheme;
    const target = new URL(`${httpScheme}://${host}${path}${raw.search}`);
    // Sessão de navegação do YuCine: viaja no caminho do proxy para o
    // sessionStorage do site sobreviver entre páginas, mas nunca é
    // entregue ao site (sai da URL antes de qualquer requisição).
    const sessionId = (target.searchParams.get('__ycbs') || '').slice(0, 128);
    target.searchParams.delete('__ycbs');
    return { mediaToken, target, sessionId };
  } catch {
    return null;
  }
}

function rewriteUrl(raw: string, base: URL, mediaToken: string, sessionId = ''): string {
  const value = String(raw || '').trim();
  if (!value || /^(data|blob|javascript|mailto|tel|sms|about|chrome|#)/i.test(value)) return raw;
  try {
    const resolved = new URL(value, base);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return raw;
    const hash = resolved.hash;
    resolved.hash = '';
    return browserProxyPath(mediaToken, resolved, sessionId) + hash;
  } catch {
    return raw;
  }
}

function rewriteSrcset(value: string, base: URL, mediaToken: string, sessionId = ''): string {
  if (/^\s*data:/i.test(value)) return value;
  return value.split(',').map((entry) => {
    const trimmed = entry.trim();
    if (!trimmed) return entry;
    const [url, ...descriptor] = trimmed.split(/\s+/);
    return [rewriteUrl(url, base, mediaToken, sessionId), ...descriptor].join(' ');
  }).join(', ');
}

export function rewriteCss(css: string, base: URL, mediaToken: string, sessionId = ''): string {
  return css
    .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (_m, quote: string, url: string) =>
      `url(${quote}${rewriteUrl(url.trim(), base, mediaToken, sessionId)}${quote})`)
    .replace(/@import\s+(['"])([^'"]+)\1/gi, (_m, quote: string, url: string) =>
      `@import ${quote}${rewriteUrl(url, base, mediaToken, sessionId)}${quote}`);
}

const URL_ATTRS = ['src', 'href', 'action', 'poster', 'formaction', 'data-src', 'data-href', 'background', 'cite', 'longdesc', 'usemap', 'profile', 'manifest', 'icon'];

export function rewriteHtml(html: string, base: URL, mediaToken: string, shim: string, sessionId = ''): string {
  let out = html;
  // CSP/X-Frame em <meta> não pode travar o navegador interno.
  out = out.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?(?:content-security-policy|x-frame-options)["']?[^>]*>/gi, '');
  // <base> vira o caminho do proxy da mesma base resolvida.
  out = out.replace(/<base\b[^>]*>/gi, (tag) => {
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const value = href?.[1] ?? href?.[2] ?? href?.[3] ?? '';
    if (!value) return '';
    return `<base href="${rewriteUrl(value, base, mediaToken, sessionId)}">`;
  });
  // Meta refresh.
  out = out.replace(/(<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*content\s*=\s*["'][^"']*?url=)([^"']+)(["'])/gi,
    (_m, pre: string, url: string, post: string) => `${pre}${rewriteUrl(url, base, mediaToken, sessionId)}${post}`);
  // Atributos de URL (não mexe dentro de <script>: o shim cuida do JS).
  const scriptChunks: string[] = [];
  out = out.replace(/<script\b[\s\S]*?<\/script\s*>/gi, (chunk) => {
    // Só a tag de abertura é reescrita (src); o código fica intacto.
    const openEnd = chunk.indexOf('>');
    let open = chunk.slice(0, openEnd + 1);
    open = open.replace(/(\bsrc\s*=\s*)("([^"]*)"|'([^']*)'|([^\s>]+))/i,
      (_m, pre: string, _whole: string, dq?: string, sq?: string, bare?: string) => {
        const value = dq ?? sq ?? bare ?? '';
        const rewritten = rewriteUrl(value, base, mediaToken, sessionId);
        return dq !== undefined ? `${pre}"${rewritten}"` : sq !== undefined ? `${pre}'${rewritten}'` : `${pre}${rewritten}`;
      });
    scriptChunks.push(open + chunk.slice(openEnd + 1));
    return `\u0000YCSCRIPT${scriptChunks.length - 1}\u0000`;
  });
  for (const attr of URL_ATTRS) {
    const re = new RegExp(`(\\b${attr}\\s*=\\s*)("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'gi');
    out = out.replace(re, (_m, pre: string, _whole: string, dq?: string, sq?: string, bare?: string) => {
      const value = dq ?? sq ?? bare ?? '';
      const rewritten = rewriteUrl(value, base, mediaToken, sessionId);
      return dq !== undefined ? `${pre}"${rewritten}"` : sq !== undefined ? `${pre}'${rewritten}'` : `${pre}${rewritten}`;
    });
  }
  out = out.replace(/(\bsrcset\s*=\s*)("([^"]*)"|'([^']*)')/gi,
    (_m, pre: string, _whole: string, dq?: string, sq?: string) => {
      const value = dq ?? sq ?? '';
      const rewritten = rewriteSrcset(value, base, mediaToken, sessionId);
      return dq !== undefined ? `${pre}"${rewritten}"` : `${pre}'${rewritten}'`;
    });
  // Estilo inline e <style>: url(...) reescrito.
  out = out.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi,
    (_m, open: string, css: string, close: string) => `${open}${rewriteCss(css, base, mediaToken, sessionId)}${close}`);
  out = out.replace(/(\bstyle\s*=\s*)("([^"]*)"|'([^']*)')/gi,
    (_m, pre: string, _whole: string, dq?: string, sq?: string) => {
      const value = dq ?? sq ?? '';
      if (!/url\(/i.test(value)) return _m;
      const rewritten = rewriteCss(value, base, mediaToken, sessionId);
      return dq !== undefined ? `${pre}"${rewritten}"` : `${pre}'${rewritten}'`;
    });
  // Integrity de CSS reescrito não confere mais; crossorigin em
  // subrecurso do proxy só atrapalha. Saem os dois.
  out = out.replace(/\s+integrity\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  out = out.replace(/\s+crossorigin(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, '');
  // Nova aba/popup não sai do YuCine: link e formulário miram a
  // própria tela do navegador interno.
  out = out.replace(/\starget\s*=\s*(?:"(?:_blank|_new|_parent|_top)"|'(?:_blank|_new|_parent|_top)'|(?:_blank|_new|_parent|_top)(?=[\s>]))/gi, ' target="_self"');
  out = out.replace(/\u0000YCSCRIPT(\d+)\u0000/g, (_m, index: string) => scriptChunks[Number(index)] || '');
  // Shim antes de qualquer script do site.
  const shimTag = `<script data-yucine-browser-shim="1">${shim}</script>`;
  if (/<head\b[^>]*>/i.test(out)) out = out.replace(/<head\b[^>]*>/i, (head) => `${head}${shimTag}`);
  else if (/<html\b[^>]*>/i.test(out)) out = out.replace(/<html\b[^>]*>/i, (tag) => `${tag}<head>${shimTag}</head>`);
  else out = `${shimTag}${out}`;
  return out;
}

// HLS pelo proxy: variantes, segmentos, chaves, mapas e legendas
// voltam pelo proxy, para o player nativo do iPhone não escapar para
// o servidor do site sem referer/cookie da sessão.
export function rewriteHlsPlaylist(text: string, base: URL, mediaToken: string, sessionId = ''): string {
  return text.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      return line.replace(/URI="([^"]+)"/gi, (_m, uri: string) =>
        `URI="${rewriteUrl(uri, base, mediaToken, sessionId)}"`);
    }
    return rewriteUrl(trimmed, base, mediaToken, sessionId);
  }).join('\n');
}

// ---------------------------------------------------------------------------
// Jar de cookies por usuário (memória do servidor; reinício limpa).
// ---------------------------------------------------------------------------

interface JarCookie {
  name: string;
  value: string;
  domain: string;
  hostOnly: boolean;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expiresAt: number;
}

const cookieJars = new Map<string, Map<string, JarCookie>>();
interface StorageEntry {
  data: string;
  updatedAt: number;
  seq: number;
  instance: string;
  expiresAt: number;
}
const storageJars = new Map<string, StorageEntry>();
const concurrentByUser = new Map<string, number>();

function jarFor(uid: string): Map<string, JarCookie> {
  let jar = cookieJars.get(uid);
  if (!jar) {
    if (cookieJars.size >= MAX_JAR_USERS) {
      const oldest = cookieJars.keys().next().value;
      if (oldest) cookieJars.delete(oldest);
    }
    jar = new Map();
    cookieJars.set(uid, jar);
  }
  return jar;
}

function defaultCookiePath(pathname: string): string {
  if (!pathname || pathname[0] !== '/') return '/';
  const lastSlash = pathname.lastIndexOf('/');
  return lastSlash <= 0 ? '/' : pathname.slice(0, lastSlash);
}

export function storeSetCookies(uid: string, requestUrl: URL, setCookie: string[] | string | undefined): void {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  if (!list.length) return;
  const jar = jarFor(uid);
  const host = requestUrl.hostname.toLowerCase();
  for (const raw of list) {
    const segments = String(raw).split(';').map((part) => part.trim());
    const pair = segments[0] || '';
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!name || /[\s;=]/.test(name)) continue;
    let domain = host;
    let hostOnly = true;
    let path = defaultCookiePath(requestUrl.pathname);
    let secure = false;
    let httpOnly = false;
    let expiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
    let remove = false;
    let reject = false;
    for (const segment of segments.slice(1)) {
      const [rawKey, ...rest] = segment.split('=');
      const key = rawKey.trim().toLowerCase();
      const val = rest.join('=').trim();
      if (key === 'domain' && val) {
        const candidate = val.replace(/^\./, '').toLowerCase();
        // Domínio precisa ser sufixo do host e ter pelo menos 2
        // rótulos (nada de cookie para ".com" inteiro).
        if ((host === candidate || host.endsWith(`.${candidate}`)) && candidate.includes('.')) {
          domain = candidate;
          hostOnly = false;
        } else {
          reject = true;
        }
      } else if (key === 'path' && val.startsWith('/')) path = val;
      else if (key === 'secure') secure = true;
      else if (key === 'httponly') httpOnly = true;
      else if (key === 'max-age') {
        const seconds = Number(val);
        if (Number.isFinite(seconds)) {
          if (seconds <= 0) remove = true;
          else expiresAt = Date.now() + seconds * 1000;
        }
      } else if (key === 'expires') {
        const when = Date.parse(val);
        if (Number.isFinite(when)) {
          if (when <= Date.now()) remove = true;
          else expiresAt = when;
        }
      }
    }
    if (reject) continue;
    if (secure && requestUrl.protocol !== 'https:') continue;
    const key = `${domain}|${path}|${name}`;
    if (remove) {
      jar.delete(key);
      continue;
    }
    if (jar.size >= MAX_COOKIES_PER_USER && !jar.has(key)) continue;
    jar.set(key, { name, value, domain, hostOnly, path, secure, httpOnly, expiresAt });
  }
}

function cookieMatches(cookie: JarCookie, url: URL): boolean {
  const host = url.hostname.toLowerCase();
  if (cookie.expiresAt <= Date.now()) return false;
  if (cookie.secure && url.protocol !== 'https:') return false;
  if (cookie.hostOnly ? host !== cookie.domain : !(host === cookie.domain || host.endsWith(`.${cookie.domain}`))) return false;
  const path = url.pathname || '/';
  return path === cookie.path || path.startsWith(cookie.path.endsWith('/') ? cookie.path : `${cookie.path}/`);
}

export function cookieHeaderFor(uid: string, url: URL): string {
  const jar = cookieJars.get(uid);
  if (!jar) return '';
  const matches: JarCookie[] = [];
  for (const [key, cookie] of jar) {
    if (cookie.expiresAt <= Date.now()) {
      jar.delete(key);
      continue;
    }
    if (cookieMatches(cookie, url)) matches.push(cookie);
  }
  matches.sort((a, b) => b.path.length - a.path.length);
  return matches.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
}

/** Cookies visíveis ao JS do site (document.cookie), sem HttpOnly. */
export function visibleCookiesFor(uid: string, url: URL): Record<string, string> {
  const jar = cookieJars.get(uid);
  const out: Record<string, string> = {};
  if (!jar) return out;
  for (const cookie of jar.values()) {
    if (!cookie.httpOnly && cookieMatches(cookie, url)) out[cookie.name] = cookie.value;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Shim de runtime injetado na página proxied.
// ---------------------------------------------------------------------------

export function browserShimScript(
  mediaToken: string,
  target: URL,
  visibleCookies: Record<string, string>,
  sessionId = '',
): string {
  const config = JSON.stringify({
    mt: mediaToken,
    target: target.toString(),
    origin: target.origin,
    cookies: visibleCookies,
    session: sessionId,
  }).replace(/</g, '\\u003c');
  return `(function(){try{
var C=${config};
var PREFIX='/api/browser/'+encodeURIComponent(C.mt)+'/';
var TARGET=new URL(C.target);
var current=new URL(C.target);
function withSession(path){
  if(!C.session)return path;
  var hash='';var hi=path.indexOf('#');
  if(hi>=0){hash=path.slice(hi);path=path.slice(0,hi);}
  return path+(path.indexOf('?')>=0?'&':'?')+'__ycbs='+encodeURIComponent(C.session)+hash;
}
function rw(u){
  try{
    if(u==null)return u;
    var s=String(u);
    if(!s||/^(data|blob|javascript|mailto|tel|sms|about|#)/i.test(s))return u;
    // Rotas do próprio YuCine (cookie/storage do shim) nunca são
    // reescritas para o site.
    if(/^\\/api\\/browser(?:-|\\/|$)/.test(s))return u;
    try{var own=new URL(s,location.href);if(own.origin===location.origin&&/^\\/api\\/browser(?:-|\\/|$)/.test(own.pathname))return u;}catch(e){}
    var r=new URL(s,current);
    if(r.protocol==='http:'||r.protocol==='https:'){
      var h=r.hash;r.hash='';
      return withSession(PREFIX+r.protocol.slice(0,-1)+'/'+encodeURIComponent(r.host)+r.pathname+r.search)+h;
    }
    if(r.protocol==='ws:'||r.protocol==='wss:'){
      var wsProto=location.protocol==='https:'?'wss:':'ws:';
      return withSession(wsProto+'//'+location.host+'/api/browser-ws/'+encodeURIComponent(C.mt)+'/'+r.protocol.slice(0,-1)+'/'+encodeURIComponent(r.host)+r.pathname+r.search);
    }
    return u;
  }catch(e){return u;}
}
window.__yucineBrowserRewrite=rw;
// Navegação real do site avisa o YuCine: voltar usa o histórico de
// verdade (página cheia e SPA), sair só quando não há histórico.
function tellNav(action,url){
  try{
    var navType='';
    try{var entries=performance.getEntriesByType('navigation');if(entries&&entries[0])navType=entries[0].type||'';}catch(e){}
    parent.postMessage({type:'yucine-browser-nav',action:action,url:String(url||current),historyLength:history.length,navType:navType},'*');
  }catch(e){}
}
function decodeProxyLocation(){
  try{
    var path=location.pathname;
    var marker='/api/browser/';
    var at=path.indexOf(marker);
    if(at<0)return null;
    var parts=path.slice(at+marker.length).split('/');
    if(parts.length<3)return null;
    var scheme=parts[1]==='ws'?'http':parts[1]==='wss'?'https':parts[1];
    var url=new URL(scheme+'://'+decodeURIComponent(parts[2])+'/'+parts.slice(3).join('/')+location.search);
    url.searchParams.delete('__ycbs');
    return url;
  }catch(e){return null;}
}
['pushState','replaceState'].forEach(function(k){
  var o=history[k];
  history[k]=function(s,t,u){
    var real=null;
    try{if(u!=null){real=new URL(String(u),current);u=rw(real.toString());}}catch(e){}
    var result=o.call(history,s,t,u);
    if(real){current=real;tellNav(k==='pushState'?'push':'replace',real);}
    return result;
  };
});
window.addEventListener('popstate',function(){
  var decoded=decodeProxyLocation();
  if(decoded)current=decoded;
  tellNav('pop',current);
});
function tellLoad(){tellNav('load',current);}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',tellLoad);
else tellLoad();
window.addEventListener('load',tellLoad);
// Recarregar recarrega a página atual do site, nunca a inicial.
window.addEventListener('message',function(ev){
  try{
    if(ev.source!==parent)return;
    if(ev.data&&ev.data.type==='yucine-browser-reload')location.reload();
  }catch(e){}
});
// Nova aba/popup abre dentro do próprio navegador interno.
window.open=function(u){
  try{
    if(!u||String(u)==='about:blank')return window;
    var r=new URL(String(u),current);
    if(r.protocol==='http:'||r.protocol==='https:')location.assign(rw(r.toString()));
    else location.assign(r.toString());
  }catch(e){}
  return window;
};
// fetch / XHR / beacon / EventSource / WebSocket / Worker
var ofetch=window.fetch;
if(ofetch){window.fetch=function(input,init){
  try{
    if(typeof input==='string'||input instanceof URL)return ofetch.call(this,rw(String(input)),init);
    if(input&&input.url)return ofetch.call(this,new Request(rw(input.url),input),init);
  }catch(e){}
  return ofetch.call(this,input,init);
};}
var oxhr=XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open=function(m,u){try{u=rw(u);}catch(e){}return oxhr.apply(this,[m,u].concat([].slice.call(arguments,2)));};
if(navigator.sendBeacon){var ob=navigator.sendBeacon.bind(navigator);navigator.sendBeacon=function(u,d){return ob(rw(u),d);};}
if(window.EventSource){var OES=window.EventSource;window.EventSource=function(u,o){return new OES(rw(u),o);};window.EventSource.prototype=OES.prototype;}
if(window.WebSocket){var OWS=window.WebSocket;var NWS=function(u,p){return p!==undefined?new OWS(rw(u),p):new OWS(rw(u));};NWS.prototype=OWS.prototype;NWS.CONNECTING=OWS.CONNECTING;NWS.OPEN=OWS.OPEN;NWS.CLOSING=OWS.CLOSING;NWS.CLOSED=OWS.CLOSED;window.WebSocket=NWS;}
if(window.Worker){var OW=window.Worker;window.Worker=function(u,o){return new OW(rw(u),o);};window.Worker.prototype=OW.prototype;}
// document.cookie backed by server jar
var jar=Object.assign({},C.cookies||{});
try{Object.defineProperty(document,'cookie',{
  get:function(){return Object.keys(jar).map(function(k){return k+'='+jar[k];}).join('; ');},
  set:function(v){
    try{
      var pair=String(v).split(';')[0];var eq=pair.indexOf('=');
      if(eq>0){var name=pair.slice(0,eq).trim();var val=pair.slice(eq+1).trim();
        if(/max-age=0|expires=Thu, 01 Jan 1970/i.test(String(v)))delete jar[name];else jar[name]=val;}
      var body=JSON.stringify({url:C.target,cookie:String(v)});
      if(navigator.sendBeacon)navigator.sendBeacon('/api/browser-cookie/'+encodeURIComponent(C.mt),new Blob([body],{type:'application/json'}));
      else ofetch('/api/browser-cookie/'+encodeURIComponent(C.mt),{method:'POST',headers:{'content-type':'application/json'},body:body,keepalive:true}).catch(function(){});
    }catch(e){}
  },configurable:true});}catch(e){}
// localStorage persistente no servidor (por usuário+origem) e
// sessionStorage da sessão de navegação (por usuário+sessão+origem):
// nenhum dos dois nasce vazio a cada página nem perde escrita ao
// navegar rápido (grava na hora e despeja no pagehide).
var storageFlushers=[];
function makeStorage(seed,kind){
  var data=Object.assign({},seed||{});
  var timer=0;var dirty=false;var seq=0;
  var instance=Math.random().toString(36).slice(2)+Date.now().toString(36);
  function flush(){
    if(!dirty)return;
    dirty=false;clearTimeout(timer);
    try{
      seq+=1;
      var body=JSON.stringify({origin:C.origin,data:JSON.stringify(data),kind:kind,sessionId:C.session,seq:seq,instance:instance});
      var sent=false;
      if(navigator.sendBeacon)sent=navigator.sendBeacon('/api/browser-storage/'+encodeURIComponent(C.mt),new Blob([body],{type:'application/json'}));
      if(!sent&&ofetch)ofetch('/api/browser-storage/'+encodeURIComponent(C.mt),{method:'POST',headers:{'content-type':'application/json'},body:body,keepalive:true}).catch(function(){});
    }catch(e){}
  }
  function save(){dirty=true;clearTimeout(timer);timer=setTimeout(flush,0);}
  storageFlushers.push(flush);
  var store={
    getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(data,k)?data[k]:null;},
    setItem:function(k,v){data[String(k)]=String(v);save();},
    removeItem:function(k){delete data[String(k)];save();},
    clear:function(){data={};save();},
    key:function(i){return Object.keys(data)[i]||null;}
  };
  Object.defineProperty(store,'length',{get:function(){return Object.keys(data).length;}});
  return store;
}
function flushStorages(){storageFlushers.forEach(function(f){try{f();}catch(e){}});}
window.addEventListener('pagehide',flushStorages);
window.addEventListener('beforeunload',flushStorages);
document.addEventListener('visibilitychange',function(){if(document.visibilityState==='hidden')flushStorages();});
function seedFor(kind){
  try{
    var originParam=kind==='session'?C.origin+'#ycs='+encodeURIComponent(C.session||''):C.origin;
    var xhr=new XMLHttpRequest();
    xhr.open('GET','/api/browser-storage/'+encodeURIComponent(C.mt)+'?origin='+encodeURIComponent(originParam),false);
    xhr.send();
    if(xhr.status===200)return JSON.parse(xhr.responseText||'{}');
  }catch(e){}
  return {};
}
try{Object.defineProperty(window,'localStorage',{value:makeStorage(seedFor('local'),'local'),configurable:true});}catch(e){}
try{Object.defineProperty(window,'sessionStorage',{value:makeStorage(seedFor('session'),'session'),configurable:true});}catch(e){}
// Service worker do site não registra na origem do YuCine.
try{if(navigator.serviceWorker){var fake={scope:C.target,unregister:function(){return Promise.resolve(true);},update:function(){return Promise.resolve();},addEventListener:function(){},removeEventListener:function(){}};
  Object.defineProperty(navigator,'serviceWorker',{value:{register:function(){return Promise.resolve(fake);},getRegistration:function(){return Promise.resolve(undefined);},getRegistrations:function(){return Promise.resolve([]);},ready:Promise.resolve(fake),addEventListener:function(){},removeEventListener:function(){},controller:null},configurable:true});}}catch(e){}
// Atributos dinâmicos + cliques + formulários: tudo na mesma tela.
var ATTRS=['src','href','action','poster','formaction','data-src'];
function fixEl(el){
  try{
    ATTRS.forEach(function(a){var v=el.getAttribute&&el.getAttribute(a);if(v){var n=rw(v);if(n!==v)el.setAttribute(a,n);}});
    var target=el.getAttribute&&el.getAttribute('target');
    if(target&&/^(?:_blank|_new|_parent|_top)$/i.test(target))el.setAttribute('target','_self');
    var ss=el.getAttribute&&el.getAttribute('srcset');
    if(ss&&!/^\\s*data:/i.test(ss)){var ns=ss.split(',').map(function(e){var p=e.trim().split(/\\s+/);p[0]=rw(p[0]);return p.join(' ');}).join(', ');if(ns!==ss)el.setAttribute('srcset',ns);}
  }catch(e){}
}
function fixTree(root){try{if(root.nodeType===1){fixEl(root);root.querySelectorAll&&root.querySelectorAll('[src],[href],[action],[poster],[srcset],[target]').forEach(fixEl);}}catch(e){}}
document.addEventListener('DOMContentLoaded',function(){fixTree(document);});
try{new MutationObserver(function(muts){muts.forEach(function(m){
  if(m.type==='attributes')fixEl(m.target);
  m.addedNodes&&m.addedNodes.forEach(fixTree);
});}).observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:ATTRS.concat(['srcset','target'])});}catch(e){}
document.addEventListener('click',function(ev){
  try{
    var a=ev.target&&ev.target.closest?ev.target.closest('a[href]'):null;
    if(!a)return;
    fixEl(a);
    var target=a.getAttribute('target');
    if(target&&/^(?:_blank|_new|_parent|_top)$/i.test(target)){
      ev.preventDefault();
      location.assign(a.href);
    }
  }catch(e){}
},true);
document.addEventListener('submit',function(ev){
  try{
    fixEl(ev.target);
    if(ev.target&&ev.target.setAttribute)ev.target.setAttribute('target','_self');
  }catch(e){}
},true);
// Play e rolagem avisam o YuCine (cabeçalho some/volta sozinho).
function tell(type){try{parent.postMessage({type:type},'*');}catch(e){}}
document.addEventListener('play',function(){tell('yucine-browser-play');},true);
var lastY=window.scrollY||0;
window.addEventListener('scroll',function(){
  var y=window.scrollY||0;
  if(y>lastY+24&&y>40)tell('yucine-browser-scroll-down');
  else if(y<lastY-24||y<=40)tell('yucine-browser-scroll-up');
  lastY=y;
},{passive:true});
}catch(e){}})();`;
}

// ---------------------------------------------------------------------------
// Handler HTTP do proxy.
// ---------------------------------------------------------------------------

const STRIP_REQUEST_HEADERS = new Set([
  'host', 'connection', 'keep-alive', 'proxy-connection', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'cookie', 'content-length',
  'sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site', 'sec-fetch-user',
]);
const STRIP_RESPONSE_HEADERS = new Set([
  'connection', 'keep-alive', 'transfer-encoding', 'set-cookie',
  'x-frame-options', 'content-security-policy', 'content-security-policy-report-only',
  'cross-origin-opener-policy', 'cross-origin-embedder-policy',
  'cross-origin-resource-policy', 'strict-transport-security',
  'content-encoding', 'content-length',
]);

function decodeProxyReferer(referer: string | undefined, mediaToken: string): URL | null {
  if (!referer) return null;
  try {
    const parsed = parseBrowserPath(new URL(referer).pathname + new URL(referer).search);
    if (parsed && parsed.mediaToken === mediaToken) return parsed.target;
    return parsePublicUrl(referer);
  } catch {
    return null;
  }
}

function isOwnApiTarget(req: Request, target: URL): boolean {
  const reqHost = String(req.headers.host || '').toLowerCase();
  const targetHost = target.port ? `${target.hostname}:${target.port}` : target.hostname;
  if (target.pathname.startsWith('/api/browser') || target.pathname.startsWith('/api/browser-ws')) return true;
  return Boolean(reqHost) && targetHost.toLowerCase() === reqHost && target.pathname.startsWith('/api/');
}

function isDocumentRequest(req: Request): boolean {
  const dest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  if (dest === 'document' || dest === 'iframe' || dest === 'frame') return true;
  const accept = String(req.headers.accept || '').toLowerCase();
  return (req.method || 'GET').toUpperCase() === 'GET' && accept.includes('text/html');
}

// Falha de rota nunca vira mensagem na cara da pessoa: página mostra
// só o estado discreto e tenta de novo sozinha, espaçando as
// tentativas; subrecurso responde vazio, sem texto de erro.
export function sendBrowserRetry(req: Request, res: Response, status = 503): void {
  if (!isDocumentRequest(req)) {
    res.status(status).set('cache-control', 'no-store').end();
    return;
  }
  res.status(200).set('cache-control', 'private, no-store').type('text/html; charset=utf-8').send(
    '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<body style="margin:0;background:#000;color:#fff;font-family:system-ui;display:flex;min-height:100dvh;align-items:center;justify-content:center;text-align:center;padding:24px">'
    + '<p role="status">Procurando vídeos</p>'
    + '<script>(function(){var n=0;try{n=Number(sessionStorage.getItem("yc-browser-retry")||0)||0;sessionStorage.setItem("yc-browser-retry",String(n+1));}catch(e){}'
    + 'setTimeout(function(){location.reload();},Math.min(15000,2500+n*2500));})();</script></body>',
  );
}

export async function handleBrowserProxy(req: Request, res: Response, uid: string): Promise<void> {
  const parsed = parseBrowserPath(req.originalUrl || req.url || '');
  if (!parsed) {
    sendBrowserRetry(req, res, 400);
    return;
  }
  const { mediaToken, sessionId } = parsed;
  let target: URL;
  try {
    target = parsePublicUrl(parsed.target.toString());
  } catch (err) {
    sendBrowserRetry(req, res, err instanceof WebSourceError ? err.status : 400);
    return;
  }
  if (isOwnApiTarget(req, target)) {
    sendBrowserRetry(req, res, 400);
    return;
  }
  const running = concurrentByUser.get(uid) || 0;
  if (running >= MAX_CONCURRENT_PER_USER) {
    // Limite interno invisível: tenta de novo sozinho, sem número
    // nem texto de limite na tela.
    sendBrowserRetry(req, res, 503);
    return;
  }
  concurrentByUser.set(uid, running + 1);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const now = (concurrentByUser.get(uid) || 1) - 1;
    if (now <= 0) concurrentByUser.delete(uid);
    else concurrentByUser.set(uid, now);
  };
  res.on('close', release);

  try {
    const validated = await validatePublicUrl(target.toString());
    target = validated.url;
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(req.headers)) {
      const lower = name.toLowerCase();
      if (STRIP_REQUEST_HEADERS.has(lower) || value === undefined) continue;
      headers[lower] = Array.isArray(value) ? value.join(', ') : String(value);
    }
    headers['user-agent'] = headers['user-agent'] || UA;
    headers['accept-language'] = headers['accept-language'] || 'pt-BR,pt;q=0.9,en;q=0.7';
    headers['accept-encoding'] = 'identity';
    const refererTarget = decodeProxyReferer(req.headers.referer, mediaToken);
    if (refererTarget) headers.referer = refererTarget.toString();
    else delete headers.referer;
    if (headers.origin) {
      const originTarget = decodeProxyReferer(headers.origin, mediaToken);
      headers.origin = originTarget ? originTarget.origin : target.origin;
    }
    const cookies = cookieHeaderFor(uid, target);
    if (cookies) headers.cookie = cookies;

    const method = (req.method || 'GET').toUpperCase();
    const body = Buffer.isBuffer(req.body) && req.body.length ? req.body : undefined;
    if (body) headers['content-length'] = String(body.length);

    const upstream = await requestPinned(validated, {
      method,
      headers,
      timeoutMs: HEADER_TIMEOUT_MS,
      body: method === 'GET' || method === 'HEAD' ? undefined : body,
    });

    storeSetCookies(uid, target, upstream.headers['set-cookie']);

    const contentType = String(upstream.headers['content-type'] || '').toLowerCase();
    const isHtml = contentType.includes('text/html') || contentType.includes('application/xhtml');
    const isCss = contentType.includes('text/css');
    const isHls = contentType.includes('mpegurl')
      || /\.m3u8$/i.test(target.pathname);
    const status = upstream.status;

    // Página que responde limite/gateway não aparece como erro do
    // site: estado discreto e nova tentativa automática.
    if (isDocumentRequest(req) && (status === 429 || status === 502 || status === 504)) {
      upstream.body.destroy();
      sendBrowserRetry(req, res, 503);
      release();
      return;
    }

    const outHeaders: Record<string, string> = {};
    for (const [name, value] of Object.entries(upstream.headers)) {
      const lower = name.toLowerCase();
      if (STRIP_RESPONSE_HEADERS.has(lower) || value === undefined) continue;
      if (lower === 'location') {
        try {
          const location = new URL(Array.isArray(value) ? value[0] : String(value), target);
          if (location.protocol === 'http:' || location.protocol === 'https:') {
            location.hash = '';
            outHeaders.location = browserProxyPath(mediaToken, location, sessionId);
          }
        } catch { /* redirect inválido some */ }
        continue;
      }
      outHeaders[lower] = Array.isArray(value) ? value.join(', ') : String(value);
    }
    // Página proxied nunca é cacheada pelo navegador como se fosse do
    // YuCine; subrecurso segue o cache que o site mandou.
    if (isHtml || isHls) outHeaders['cache-control'] = 'private, no-store';
    outHeaders['x-content-type-options'] = 'nosniff';

    if ((isHtml || isCss || isHls) && method !== 'HEAD' && status !== 204 && status !== 304) {
      const { buffer, truncated } = await readBodyCapped(
        upstream,
        MAX_TRANSFORM_BYTES,
        Date.now() + 60000,
      );
      if (!truncated) {
        const charset = /charset=([^;]+)/i.exec(contentType)?.[1]?.trim().replace(/["']/g, '');
        let text: string;
        try {
          text = new TextDecoder(charset || 'utf-8').decode(buffer);
        } catch {
          text = buffer.toString('utf8');
        }
        const rewritten = isHtml
          ? rewriteHtml(text, target, mediaToken, browserShimScript(mediaToken, target, visibleCookiesFor(uid, target), sessionId), sessionId)
          : isHls && /^\s*#EXTM3U/.test(text)
            ? rewriteHlsPlaylist(text, target, mediaToken, sessionId)
            : isCss
              ? rewriteCss(text, target, mediaToken, sessionId)
              : text;
        const payload = Buffer.from(rewritten, 'utf8');
        outHeaders['content-type'] = isHtml
          ? 'text/html; charset=utf-8'
          : isHls
            ? 'application/vnd.apple.mpegurl; charset=utf-8'
            : 'text/css; charset=utf-8';
        outHeaders['content-length'] = String(payload.length);
        res.writeHead(status, outHeaders);
        res.end(payload);
        release();
        return;
      }
      // Grande demais para reescrever: entrega como veio (URL relativa
      // ainda resolve pelo caminho espelhado).
      res.writeHead(status, outHeaders);
      res.end(buffer);
      release();
      return;
    }

    res.writeHead(status, outHeaders);
    if (method === 'HEAD' || status === 204 || status === 304) {
      upstream.body.destroy();
      res.end();
      release();
      return;
    }
    const idle = setTimeout(() => {
      upstream.body.destroy();
      res.destroy();
    }, STREAM_IDLE_MS);
    idle.unref?.();
    upstream.body.on('data', () => idle.refresh());
    upstream.body.on('error', () => {
      clearTimeout(idle);
      res.destroy();
      release();
    });
    res.on('close', () => {
      clearTimeout(idle);
      upstream.body.destroy();
    });
    upstream.body.pipe(res);
    upstream.body.on('end', () => {
      clearTimeout(idle);
      release();
    });
  } catch (err) {
    release();
    if (!res.headersSent) {
      sendBrowserRetry(req, res, err instanceof WebSourceError ? err.status : 502);
    } else {
      res.destroy();
    }
  }
}

// document.cookie do site -> jar do servidor.
export function handleBrowserCookie(uid: string, body: unknown): boolean {
  const data = (body || {}) as { url?: unknown; cookie?: unknown };
  if (typeof data.url !== 'string' || typeof data.cookie !== 'string') return false;
  if (data.cookie.length > 8192) return false;
  try {
    const url = parsePublicUrl(data.url);
    storeSetCookies(uid, url, [data.cookie]);
    return true;
  } catch {
    return false;
  }
}

const SESSION_STORAGE_TTL_MS = 12 * 60 * 60 * 1000;

function storageKey(uid: string, origin: string, kind: string, sessionId: string): string {
  return kind === 'session'
    ? `${uid}|session|${sessionId || 'default'}|${origin}`
    : `${uid}|local|${origin}`;
}

function pruneStorageJars(): void {
  const now = Date.now();
  for (const [key, entry] of storageJars) {
    if (entry.expiresAt && entry.expiresAt <= now) storageJars.delete(key);
  }
  while (storageJars.size > MAX_JAR_USERS * 20) {
    const oldest = [...storageJars.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)[0];
    if (!oldest) break;
    storageJars.delete(oldest[0]);
  }
}

export function handleBrowserStorageGet(uid: string, originRaw: string): string {
  try {
    // Sessão viaja colada na origem ("<origem>#ycs=<sessão>") porque a
    // rota GET só repassa o parâmetro origin.
    const marker = '#ycs=';
    const at = String(originRaw || '').indexOf(marker);
    const kind = at >= 0 ? 'session' : 'local';
    const sessionId = at >= 0 ? decodeURIComponent(String(originRaw).slice(at + marker.length)).slice(0, 128) : '';
    const origin = parsePublicUrl(at >= 0 ? String(originRaw).slice(0, at) : originRaw).origin;
    const entry = storageJars.get(storageKey(uid, origin, kind, sessionId));
    if (!entry) return '{}';
    if (entry.expiresAt && entry.expiresAt <= Date.now()) {
      storageJars.delete(storageKey(uid, origin, kind, sessionId));
      return '{}';
    }
    return entry.data || '{}';
  } catch {
    return '{}';
  }
}

export function handleBrowserStorageSet(uid: string, body: unknown): boolean {
  const data = (body || {}) as {
    origin?: unknown; data?: unknown; kind?: unknown;
    sessionId?: unknown; seq?: unknown; instance?: unknown;
  };
  if (typeof data.origin !== 'string' || typeof data.data !== 'string') return false;
  if (data.data.length > MAX_STORAGE_BYTES) return false;
  try {
    const origin = parsePublicUrl(data.origin).origin;
    JSON.parse(data.data);
    const kind = data.kind === 'session' ? 'session' : 'local';
    const sessionId = typeof data.sessionId === 'string' ? data.sessionId.slice(0, 128) : '';
    const seq = Number.isFinite(Number(data.seq)) ? Number(data.seq) : 0;
    const instance = typeof data.instance === 'string' ? data.instance.slice(0, 64) : '';
    const key = storageKey(uid, origin, kind, sessionId);
    const previous = storageJars.get(key);
    // Beacon atrasado da mesma página não sobrescreve escrita nova.
    if (previous && instance && previous.instance === instance && seq <= previous.seq) return true;
    pruneStorageJars();
    storageJars.set(key, {
      data: data.data,
      updatedAt: Date.now(),
      seq,
      instance,
      expiresAt: kind === 'session' ? Date.now() + SESSION_STORAGE_TTL_MS : 0,
    });
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// WebSocket: túnel validado (SSRF + token) para o site.
// ---------------------------------------------------------------------------

export async function handleBrowserWsUpgrade(
  req: IncomingMessage,
  socket: net.Socket,
  head: Buffer,
  verifyToken: (token: string) => string | null,
): Promise<void> {
  try {
    const parsed = parseBrowserPath(req.url || '', '/api/browser-ws/');
    if (!parsed) throw new Error('path');
    const uid = verifyToken(parsed.mediaToken);
    if (!uid) throw new Error('auth');
    const target = parsePublicUrl(parsed.target.toString());
    if (target.pathname.startsWith('/api/browser')) throw new Error('loop');
    const validated = await validatePublicUrl(target.toString());
    const address = validated.addresses[0];
    const isTls = target.protocol === 'https:';
    const port = target.port ? Number(target.port) : isTls ? 443 : 80;
    const upstream = isTls
      ? tls.connect({ host: address.address, port, servername: net.isIP(target.hostname) ? undefined : target.hostname, rejectUnauthorized: true })
      : net.connect({ host: address.address, port });
    upstream.setTimeout(HEADER_TIMEOUT_MS, () => upstream.destroy());
    await new Promise<void>((resolve, reject) => {
      upstream.once(isTls ? 'secureConnect' : 'connect', resolve);
      upstream.once('error', reject);
    });
    upstream.setTimeout(0);
    const lines = [
      `GET ${target.pathname || '/'}${target.search} HTTP/1.1`,
      `Host: ${target.host}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
    ];
    for (const name of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions', 'user-agent', 'accept-language']) {
      const value = req.headers[name];
      if (value) lines.push(`${name}: ${Array.isArray(value) ? value.join(', ') : value}`);
    }
    lines.push(`Origin: ${target.origin}`);
    const cookies = cookieHeaderFor(uid, target);
    if (cookies) lines.push(`Cookie: ${cookies}`);
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
    const close = () => {
      upstream.destroy();
      socket.destroy();
    };
    upstream.on('error', close);
    socket.on('error', close);
    upstream.on('close', () => socket.destroy());
    socket.on('close', () => upstream.destroy());
  } catch {
    try {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    } catch { /* já fechou */ }
    socket.destroy();
  }
}
