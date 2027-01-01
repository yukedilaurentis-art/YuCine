import fs from 'fs';
import net from 'net';
import path from 'path';
import tls from 'tls';
import type { IncomingMessage } from 'http';
import type { Request, Response } from 'express';
import { decryptSession, decryptSessionFor, encryptSession, encryptSessionFor, isEncryptionConfigured } from './crypto.js';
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

export function browserProxyPath(mediaToken: string, target: URL): string {
  const host = target.port ? `${target.hostname}:${target.port}` : target.hostname;
  return `/api/browser/${encodeURIComponent(mediaToken)}/${target.protocol.replace(':', '')}/${encodeURIComponent(host)}${target.pathname || '/'}${target.search}`;
}

export interface ParsedBrowserPath {
  mediaToken: string;
  target: URL;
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
    return { mediaToken, target };
  } catch {
    return null;
  }
}

function rewriteUrl(raw: string, base: URL, mediaToken: string): string {
  const value = String(raw || '').trim();
  if (!value || /^(data|blob|javascript|mailto|tel|sms|about|chrome|#)/i.test(value)) return raw;
  try {
    const resolved = new URL(value, base);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return raw;
    const hash = resolved.hash;
    resolved.hash = '';
    return browserProxyPath(mediaToken, resolved) + hash;
  } catch {
    return raw;
  }
}

function rewriteSrcset(value: string, base: URL, mediaToken: string): string {
  if (/^\s*data:/i.test(value)) return value;
  return value.split(',').map((entry) => {
    const trimmed = entry.trim();
    if (!trimmed) return entry;
    const [url, ...descriptor] = trimmed.split(/\s+/);
    return [rewriteUrl(url, base, mediaToken), ...descriptor].join(' ');
  }).join(', ');
}

export function rewriteCss(css: string, base: URL, mediaToken: string): string {
  return css
    .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (_m, quote: string, url: string) =>
      `url(${quote}${rewriteUrl(url.trim(), base, mediaToken)}${quote})`)
    .replace(/@import\s+(['"])([^'"]+)\1/gi, (_m, quote: string, url: string) =>
      `@import ${quote}${rewriteUrl(url, base, mediaToken)}${quote}`);
}

const URL_ATTRS = ['src', 'href', 'action', 'poster', 'formaction', 'data-src', 'data-href', 'background', 'cite', 'longdesc', 'usemap', 'profile', 'manifest', 'icon'];

export function rewriteHtml(html: string, base: URL, mediaToken: string, shim: string): string {
  let out = html;
  // CSP/X-Frame em <meta> não pode travar o navegador interno.
  out = out.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?(?:content-security-policy|x-frame-options)["']?[^>]*>/gi, '');
  // <base> vira o caminho do proxy da mesma base resolvida.
  out = out.replace(/<base\b[^>]*>/gi, (tag) => {
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const value = href?.[1] ?? href?.[2] ?? href?.[3] ?? '';
    if (!value) return '';
    return `<base href="${rewriteUrl(value, base, mediaToken)}">`;
  });
  // Meta refresh.
  out = out.replace(/(<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*content\s*=\s*["'][^"']*?url=)([^"']+)(["'])/gi,
    (_m, pre: string, url: string, post: string) => `${pre}${rewriteUrl(url, base, mediaToken)}${post}`);
  // Atributos de URL (não mexe dentro de <script>: o shim cuida do JS).
  const scriptChunks: string[] = [];
  out = out.replace(/<script\b[\s\S]*?<\/script\s*>/gi, (chunk) => {
    // Só a tag de abertura é reescrita (src); o código fica intacto.
    const openEnd = chunk.indexOf('>');
    let open = chunk.slice(0, openEnd + 1);
    open = open.replace(/(\bsrc\s*=\s*)("([^"]*)"|'([^']*)'|([^\s>]+))/i,
      (_m, pre: string, _whole: string, dq?: string, sq?: string, bare?: string) => {
        const value = dq ?? sq ?? bare ?? '';
        const rewritten = rewriteUrl(value, base, mediaToken);
        return dq !== undefined ? `${pre}"${rewritten}"` : sq !== undefined ? `${pre}'${rewritten}'` : `${pre}${rewritten}`;
      });
    scriptChunks.push(open + chunk.slice(openEnd + 1));
    return `\u0000YCSCRIPT${scriptChunks.length - 1}\u0000`;
  });
  for (const attr of URL_ATTRS) {
    const re = new RegExp(`(\\b${attr}\\s*=\\s*)("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'gi');
    out = out.replace(re, (_m, pre: string, _whole: string, dq?: string, sq?: string, bare?: string) => {
      const value = dq ?? sq ?? bare ?? '';
      const rewritten = rewriteUrl(value, base, mediaToken);
      return dq !== undefined ? `${pre}"${rewritten}"` : sq !== undefined ? `${pre}'${rewritten}'` : `${pre}${rewritten}`;
    });
  }
  out = out.replace(/(\bsrcset\s*=\s*)("([^"]*)"|'([^']*)')/gi,
    (_m, pre: string, _whole: string, dq?: string, sq?: string) => {
      const value = dq ?? sq ?? '';
      const rewritten = rewriteSrcset(value, base, mediaToken);
      return dq !== undefined ? `${pre}"${rewritten}"` : `${pre}'${rewritten}'`;
    });
  // Estilo inline e <style>: url(...) reescrito.
  out = out.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi,
    (_m, open: string, css: string, close: string) => `${open}${rewriteCss(css, base, mediaToken)}${close}`);
  out = out.replace(/(\bstyle\s*=\s*)("([^"]*)"|'([^']*)')/gi,
    (_m, pre: string, _whole: string, dq?: string, sq?: string) => {
      const value = dq ?? sq ?? '';
      if (!/url\(/i.test(value)) return _m;
      const rewritten = rewriteCss(value, base, mediaToken);
      return dq !== undefined ? `${pre}"${rewritten}"` : `${pre}'${rewritten}'`;
    });
  // Integrity de CSS reescrito não confere mais; crossorigin em
  // subrecurso do proxy só atrapalha. Saem os dois.
  out = out.replace(/\s+integrity\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  out = out.replace(/\s+crossorigin(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, '');
  out = out.replace(/\u0000YCSCRIPT(\d+)\u0000/g, (_m, index: string) => scriptChunks[Number(index)] || '');
  // Shim antes de qualquer script do site.
  const shimTag = `<script data-yucine-browser-shim="1">${shim}</script>`;
  if (/<head\b[^>]*>/i.test(out)) out = out.replace(/<head\b[^>]*>/i, (head) => `${head}${shimTag}`);
  else if (/<html\b[^>]*>/i.test(out)) out = out.replace(/<html\b[^>]*>/i, (tag) => `${tag}<head>${shimTag}</head>`);
  else out = `${shimTag}${out}`;
  return out;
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
const storageJars = new Map<string, { data: string; updatedAt: number }>();
const concurrentByUser = new Map<string, number>();

// Persistência opcional criptografada por usuário (AES-256-GCM via server/crypto.ts).
// Nunca grava cookies ou localStorage em texto aberto no disco.
const BROWSER_DATA_DIR = path.resolve(process.cwd(), '.data');
const BROWSER_STORE_PATH = path.resolve(BROWSER_DATA_DIR, 'browser-sessions.enc.json');
const UID_SAFE_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const loadedUids = new Set<string>();
const persistTimers = new Map<string, NodeJS.Timeout>();

function readEncryptedBrowserFile(): Record<string, string> {
  if (!isEncryptionConfigured()) return {};
  try {
    if (!fs.existsSync(BROWSER_STORE_PATH)) return {};
    const parsed = JSON.parse(fs.readFileSync(BROWSER_STORE_PATH, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}

function hydrateBrowserUser(uid: string): void {
  if (loadedUids.has(uid) || !UID_SAFE_RE.test(uid) || !isEncryptionConfigured()) return;
  loadedUids.add(uid);
  try {
    const all = readEncryptedBrowserFile();
    const envelope = all[uid];
    if (!envelope) return;
    const decoded = JSON.parse(decryptSession(envelope, uid)) as {
      cookies?: Array<[string, JarCookie]>;
      storage?: Array<[string, { data: string; updatedAt: number }]>;
    };
    const now = Date.now();
    if (Array.isArray(decoded.cookies)) {
      const jar = new Map<string, JarCookie>();
      for (const [k, c] of decoded.cookies) {
        if (k && c && c.expiresAt > now) jar.set(k, c);
      }
      if (jar.size) cookieJars.set(uid, jar);
    }
    if (Array.isArray(decoded.storage)) {
      for (const [k, v] of decoded.storage) {
        if (k && k.startsWith(`${uid}|`) && v && typeof v.data === 'string') {
          storageJars.set(k, v);
        }
      }
    }
  } catch {
    // Sessão antiga ou chave trocada: segue vazio sem falhar.
  }
}

function schedulePersistBrowserUser(uid: string): void {
  if (!UID_SAFE_RE.test(uid) || !isEncryptionConfigured() || persistTimers.has(uid)) return;
  const timer = setTimeout(() => {
    persistTimers.delete(uid);
    try {
      const now = Date.now();
      const jar = cookieJars.get(uid);
      const cookies: Array<[string, JarCookie]> = jar
        ? [...jar.entries()].filter(([, c]) => c.expiresAt > now).slice(-MAX_COOKIES_PER_USER)
        : [];
      const prefix = `${uid}|`;
      const storage: Array<[string, { data: string; updatedAt: number }]> = [];
      for (const [k, v] of storageJars.entries()) {
        if (k.startsWith(prefix)) storage.push([k, v]);
      }
      const all = readEncryptedBrowserFile();
      all[uid] = encryptSession(JSON.stringify({ cookies, storage }), uid);
      if (!fs.existsSync(BROWSER_DATA_DIR)) {
        fs.mkdirSync(BROWSER_DATA_DIR, { recursive: true, mode: 0o700 });
      }
      const tmp = `${BROWSER_STORE_PATH}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(all), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, BROWSER_STORE_PATH);
    } catch {
      // Sem persistência disponível: mantém sessão em memória.
    }
  }, 500);
  timer.unref?.();
  persistTimers.set(uid, timer);
}

// Blob cifrado da sessão do navegador vinculado à conta: cliente guarda
// em users/{uid}/private/browser e devolve ao logar (sobrevive a restart
// do Railway, sair do app e reinstalar; só desconectar apaga).
export function exportEncryptedBrowserSession(uid: string): string | null {
  if (!UID_SAFE_RE.test(uid) || !isEncryptionConfigured()) return null;
  hydrateBrowserUser(uid);
  const now = Date.now();
  const jar = cookieJars.get(uid);
  const cookies: Array<[string, JarCookie]> = jar
    ? [...jar.entries()].filter(([, c]) => c.expiresAt > now).slice(-MAX_COOKIES_PER_USER)
    : [];
  const prefix = `${uid}|`;
  const storage: Array<[string, { data: string; updatedAt: number }]> = [];
  for (const [k, v] of storageJars.entries()) {
    if (k.startsWith(prefix)) storage.push([k, v]);
  }
  if (!cookies.length && !storage.length) return null;
  let blob = encryptSessionFor('browser', JSON.stringify({ cookies, storage }), uid);
  // Teto do documento Firestore: poda storage maior até caber.
  while (blob.length > 850000 && storage.length) {
    storage.sort((a, b) => a[1].data.length - b[1].data.length);
    storage.pop();
    blob = encryptSessionFor('browser', JSON.stringify({ cookies, storage }), uid);
  }
  return blob.length <= 900000 ? blob : null;
}

export function importEncryptedBrowserSession(uid: string, envelope: string): boolean {
  if (!UID_SAFE_RE.test(uid) || !envelope || envelope.length > 900000
    || !isEncryptionConfigured()) return false;
  try {
    const decoded = JSON.parse(decryptSessionFor('browser', envelope, uid)) as {
      cookies?: Array<[string, JarCookie]>;
      storage?: Array<[string, { data: string; updatedAt: number }]>;
    };
    const now = Date.now();
    if (Array.isArray(decoded.cookies)) {
      const jar = jarFor(uid);
      for (const [k, c] of decoded.cookies) {
        if (k && c && c.expiresAt > now) jar.set(k, c);
      }
    }
    if (Array.isArray(decoded.storage)) {
      for (const [k, v] of decoded.storage) {
        if (k && k.startsWith(`${uid}|`) && v && typeof v.data === 'string'
          && v.data.length <= MAX_STORAGE_BYTES) {
          storageJars.set(k, v);
        }
      }
    }
    loadedUids.add(uid);
    schedulePersistBrowserUser(uid);
    return true;
  } catch {
    return false;
  }
}

export function clearBrowserSession(uid: string): void {
  cookieJars.delete(uid);
  const prefix = `${uid}|`;
  for (const k of [...storageJars.keys()]) {
    if (k.startsWith(prefix)) storageJars.delete(k);
  }
  try {
    const all = readEncryptedBrowserFile();
    if (all[uid]) {
      delete all[uid];
      fs.writeFileSync(BROWSER_STORE_PATH, JSON.stringify(all), { encoding: 'utf8', mode: 0o600 });
    }
  } catch { /* memória já limpa */ }
}

function jarFor(uid: string): Map<string, JarCookie> {
  hydrateBrowserUser(uid);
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
  schedulePersistBrowserUser(uid);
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
  hydrateBrowserUser(uid);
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
  hydrateBrowserUser(uid);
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

export function browserShimScript(mediaToken: string, target: URL, visibleCookies: Record<string, string>): string {
  const config = JSON.stringify({
    mt: mediaToken,
    target: target.toString(),
    origin: target.origin,
    cookies: visibleCookies,
  }).replace(/</g, '\\u003c');
  return `(function(){try{
var C=${config};
var PREFIX='/api/browser/'+encodeURIComponent(C.mt)+'/';
var TARGET=new URL(C.target);
function rw(u){
  try{
    if(u==null)return u;
    var s=String(u);
    if(!s||/^(data|blob|javascript|mailto|tel|sms|about|#)/i.test(s))return u;
    var r=new URL(s,TARGET);
    if(r.protocol==='http:'||r.protocol==='https:'){
      var h=r.hash;r.hash='';
      return PREFIX+r.protocol.slice(0,-1)+'/'+encodeURIComponent(r.host)+r.pathname+r.search+h;
    }
    if(r.protocol==='ws:'||r.protocol==='wss:'){
      var wsProto=location.protocol==='https:'?'wss:':'ws:';
      return wsProto+'//'+location.host+'/api/browser-ws/'+encodeURIComponent(C.mt)+'/'+r.protocol.slice(0,-1)+'/'+encodeURIComponent(r.host)+r.pathname+r.search;
    }
    return u;
  }catch(e){return u;}
}
window.__yucineBrowserRewrite=rw;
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
var oopen=window.open;
window.open=function(u){try{if(u)u=rw(u);}catch(e){}return oopen.apply(this,[u].concat([].slice.call(arguments,1)));};
// history: URL continua no caminho do proxy
['pushState','replaceState'].forEach(function(k){var o=history[k];history[k]=function(s,t,u){try{if(u!=null)u=rw(u);}catch(e){}return o.call(history,s,t,u);};});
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
// localStorage persistente no servidor (por usuário+origem do site)
function makeStorage(seed,persist){
  var data=Object.assign({},seed||{});var timer=0;
  function save(){if(!persist)return;clearTimeout(timer);timer=setTimeout(function(){
    try{var body=JSON.stringify({origin:C.origin,data:JSON.stringify(data)});
      if(navigator.sendBeacon)navigator.sendBeacon('/api/browser-storage/'+encodeURIComponent(C.mt),new Blob([body],{type:'application/json'}));
      else ofetch('/api/browser-storage/'+encodeURIComponent(C.mt),{method:'POST',headers:{'content-type':'application/json'},body:body,keepalive:true}).catch(function(){});
    }catch(e){}},250);}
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
var seed={};
try{var xhr=new XMLHttpRequest();xhr.open('GET','/api/browser-storage/'+encodeURIComponent(C.mt)+'?origin='+encodeURIComponent(C.origin),false);xhr.send();
  if(xhr.status===200)seed=JSON.parse(xhr.responseText||'{}');}catch(e){}
try{Object.defineProperty(window,'localStorage',{value:makeStorage(seed,true),configurable:true});}catch(e){}
try{Object.defineProperty(window,'sessionStorage',{value:makeStorage({},false),configurable:true});}catch(e){}
// Service worker do site não registra na origem do YuCine.
try{if(navigator.serviceWorker){var fake={scope:C.target,unregister:function(){return Promise.resolve(true);},update:function(){return Promise.resolve();},addEventListener:function(){},removeEventListener:function(){}};
  Object.defineProperty(navigator,'serviceWorker',{value:{register:function(){return Promise.resolve(fake);},getRegistration:function(){return Promise.resolve(undefined);},getRegistrations:function(){return Promise.resolve([]);},ready:Promise.resolve(fake),addEventListener:function(){},removeEventListener:function(){},controller:null},configurable:true});}}catch(e){}
// Atributos dinâmicos + cliques + formulários
var ATTRS=['src','href','action','poster','formaction','data-src'];
function fixEl(el){
  try{
    ATTRS.forEach(function(a){var v=el.getAttribute&&el.getAttribute(a);if(v){var n=rw(v);if(n!==v)el.setAttribute(a,n);}});
    var ss=el.getAttribute&&el.getAttribute('srcset');
    if(ss&&!/^\\s*data:/i.test(ss)){var ns=ss.split(',').map(function(e){var p=e.trim().split(/\\s+/);p[0]=rw(p[0]);return p.join(' ');}).join(', ');if(ns!==ss)el.setAttribute('srcset',ns);}
  }catch(e){}
}
function fixTree(root){try{if(root.nodeType===1){fixEl(root);root.querySelectorAll&&root.querySelectorAll('[src],[href],[action],[poster],[srcset]').forEach(fixEl);}}catch(e){}}
document.addEventListener('DOMContentLoaded',function(){fixTree(document);});
try{new MutationObserver(function(muts){muts.forEach(function(m){
  if(m.type==='attributes')fixEl(m.target);
  m.addedNodes&&m.addedNodes.forEach(fixTree);
});}).observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:ATTRS.concat(['srcset'])});}catch(e){}
document.addEventListener('click',function(ev){
  try{var a=ev.target&&ev.target.closest?ev.target.closest('a[href]'):null;if(a)fixEl(a);}catch(e){}
},true);
document.addEventListener('submit',function(ev){try{fixEl(ev.target);}catch(e){}},true);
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

export async function handleBrowserProxy(req: Request, res: Response, uid: string): Promise<void> {
  const parsed = parseBrowserPath(req.originalUrl || req.url || '');
  if (!parsed) {
    res.status(400).json({ error: 'Endereço inválido.' });
    return;
  }
  const { mediaToken } = parsed;
  let target: URL;
  try {
    target = parsePublicUrl(parsed.target.toString());
  } catch (err) {
    res.status(err instanceof WebSourceError ? err.status : 400).json({ error: 'Endereço inválido.' });
    return;
  }
  if (isOwnApiTarget(req, target)) {
    res.status(400).json({ error: 'Endereço inválido.' });
    return;
  }
  const running = concurrentByUser.get(uid) || 0;
  if (running >= MAX_CONCURRENT_PER_USER) {
    res.status(429).json({ error: 'Muitas páginas abertas ao mesmo tempo.' });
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
    const status = upstream.status;

    const outHeaders: Record<string, string> = {};
    for (const [name, value] of Object.entries(upstream.headers)) {
      const lower = name.toLowerCase();
      if (STRIP_RESPONSE_HEADERS.has(lower) || value === undefined) continue;
      if (lower === 'location') {
        try {
          const location = new URL(Array.isArray(value) ? value[0] : String(value), target);
          if (location.protocol === 'http:' || location.protocol === 'https:') {
            location.hash = '';
            outHeaders.location = browserProxyPath(mediaToken, location);
          }
        } catch { /* redirect inválido some */ }
        continue;
      }
      outHeaders[lower] = Array.isArray(value) ? value.join(', ') : String(value);
    }
    // Página proxied nunca é cacheada pelo navegador como se fosse do
    // YuCine; subrecurso segue o cache que o site mandou.
    if (isHtml) outHeaders['cache-control'] = 'private, no-store';
    outHeaders['x-content-type-options'] = 'nosniff';

    if ((isHtml || isCss) && method !== 'HEAD' && status !== 204 && status !== 304) {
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
          ? rewriteHtml(text, target, mediaToken, browserShimScript(mediaToken, target, visibleCookiesFor(uid, target)))
          : rewriteCss(text, target, mediaToken);
        const payload = Buffer.from(rewritten, 'utf8');
        outHeaders['content-type'] = isHtml ? 'text/html; charset=utf-8' : 'text/css; charset=utf-8';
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
      const status = err instanceof WebSourceError ? err.status : 502;
      res.status(status).type('text/html; charset=utf-8').send(
        '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">'
        + '<body style="margin:0;background:#000;color:#fff;font-family:system-ui;display:flex;min-height:100dvh;align-items:center;justify-content:center;text-align:center;padding:24px">'
        + '<p>Não consegui carregar esta página agora.<br>Toque em recarregar ou em Abrir site no cabeçalho.</p></body>',
      );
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

export function handleBrowserStorageGet(uid: string, originRaw: string): string {
  hydrateBrowserUser(uid);
  try {
    const origin = parsePublicUrl(originRaw).origin;
    return storageJars.get(`${uid}|${origin}`)?.data || '{}';
  } catch {
    return '{}';
  }
}

export function handleBrowserStorageSet(uid: string, body: unknown): boolean {
  hydrateBrowserUser(uid);
  const data = (body || {}) as { origin?: unknown; data?: unknown };
  if (typeof data.origin !== 'string' || typeof data.data !== 'string') return false;
  if (data.data.length > MAX_STORAGE_BYTES) return false;
  try {
    const origin = parsePublicUrl(data.origin).origin;
    JSON.parse(data.data);
    if (storageJars.size > MAX_JAR_USERS * 20) storageJars.clear();
    storageJars.set(`${uid}|${origin}`, { data: data.data, updatedAt: Date.now() });
    schedulePersistBrowserUser(uid);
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
