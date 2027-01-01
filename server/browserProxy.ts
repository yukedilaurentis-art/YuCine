import fs from 'fs';
import net from 'net';
import path from 'path';
import tls from 'tls';
import zlib from 'zlib';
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

export function browserProxyPath(mediaToken: string, target: URL, sessionId?: string): string {
  const host = target.port ? `${target.hostname}:${target.port}` : target.hostname;
  const clean = new URL(target.toString());
  clean.searchParams.delete('__ycbs');
  if (sessionId) clean.searchParams.set('__ycbs', sessionId);
  return `/api/browser/${encodeURIComponent(mediaToken)}/${target.protocol.replace(':', '')}/${encodeURIComponent(host)}${clean.pathname || '/'}${clean.search}`;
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
    // A sessão de navegação do YuCine viaja na query e sai aqui:
    // o site nunca recebe __ycbs.
    const sessionId = (target.searchParams.get('__ycbs') || '').slice(0, 128);
    target.searchParams.delete('__ycbs');
    return { mediaToken, target, sessionId };
  } catch {
    return null;
  }
}

function rewriteUrl(raw: string, base: URL, mediaToken: string, sessionId?: string): string {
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

function rewriteSrcset(value: string, base: URL, mediaToken: string, sessionId?: string): string {
  if (/^\s*data:/i.test(value)) return value;
  return value.split(',').map((entry) => {
    const trimmed = entry.trim();
    if (!trimmed) return entry;
    const [url, ...descriptor] = trimmed.split(/\s+/);
    return [rewriteUrl(url, base, mediaToken, sessionId), ...descriptor].join(' ');
  }).join(', ');
}

export function rewriteCss(css: string, base: URL, mediaToken: string, sessionId?: string): string {
  return css
    .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (_m, quote: string, url: string) =>
      `url(${quote}${rewriteUrl(url.trim(), base, mediaToken, sessionId)}${quote})`)
    .replace(/@import\s+(['"])([^'"]+)\1/gi, (_m, quote: string, url: string) =>
      `@import ${quote}${rewriteUrl(url, base, mediaToken, sessionId)}${quote}`);
}

const URL_ATTRS = ['src', 'href', 'action', 'poster', 'formaction', 'data-src', 'data-href', 'background', 'cite', 'longdesc', 'usemap', 'profile', 'manifest', 'icon'];

export function rewriteHtml(html: string, base: URL, mediaToken: string, shim: string, sessionId?: string): string {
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
  // Nova aba/popup/_top dentro do navegador interno navega na mesma
  // tela (o código dos scripts fica intacto: o shim cuida dele).
  out = out.replace(/(\btarget\s*=\s*)("(_blank|_new|_top|_parent)"|'(_blank|_new|_top|_parent)'|(_blank|_new|_top|_parent)\b)/gi,
    (_m, pre: string) => `${pre}"_self"`);
  out = out.replace(/\u0000YCSCRIPT(\d+)\u0000/g, (_m, index: string) => scriptChunks[Number(index)] || '');
  // Shim antes de qualquer script do site.
  const shimTag = `<script data-yucine-browser-shim="1">${shim}</script>`;
  if (/<head\b[^>]*>/i.test(out)) out = out.replace(/<head\b[^>]*>/i, (head) => `${head}${shimTag}`);
  else if (/<html\b[^>]*>/i.test(out)) out = out.replace(/<html\b[^>]*>/i, (tag) => `${tag}<head>${shimTag}</head>`);
  else out = `${shimTag}${out}`;
  return out;
}

// HLS: manifesto inteiro volta pelo proxy (variantes, áudio, legenda,
// chave AES, init e segmentos), senão o player busca fora e perde
// cookie/referer da sessão.
export function rewriteHlsPlaylist(text: string, base: URL, mediaToken: string, sessionId?: string): string {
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

// DASH: BaseURL e templates de segmento voltam pelo proxy; os
// marcadores $Number$/$Time$/$RepresentationID$ ficam intactos.
export function rewriteDashManifest(text: string, base: URL, mediaToken: string, sessionId?: string): string {
  let out = text.replace(/(<BaseURL[^>]*>)([^<]+)(<\/BaseURL>)/gi,
    (_m, open: string, value: string, close: string) =>
      `${open}${rewriteUrl(value.trim(), base, mediaToken, sessionId)}${close}`);
  out = out.replace(/\b(media|initialization|sourceURL|index|href|xlink:href)="([^"]+)"/gi,
    (_m, attr: string, value: string) => {
      if (/^urn:/i.test(value)) return _m;
      return `${attr}="${rewriteUrl(value, base, mediaToken, sessionId)}"`;
    });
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
// sessionStorage: por usuário+origem+sessão de navegação, só memória
// (não vai para a conta; sessão nova nasce limpa, como no Chrome).
const sessionStorageJars = new Map<string, { data: string; updatedAt: number }>();
// Última escrita aceita por página: beacon atrasado da mesma página
// não desfaz escrita mais nova do localStorage/sessionStorage.
const storageSeqByInstance = new Map<string, number>();
const SESSION_STORAGE_TTL_MS = 12 * 60 * 60 * 1000;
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
  for (const k of [...sessionStorageJars.keys()]) {
    if (k.startsWith(prefix)) sessionStorageJars.delete(k);
  }
  for (const k of [...storageSeqByInstance.keys()]) {
    if (k.startsWith(prefix)) storageSeqByInstance.delete(k);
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

export function browserShimScript(
  mediaToken: string,
  target: URL,
  visibleCookies: Record<string, string>,
  sessionId = '',
  seeds?: { local?: string; session?: string },
): string {
  const capSeed = (value?: string) => (value && value.length <= 262144 ? value : undefined);
  const config = JSON.stringify({
    mt: mediaToken,
    target: target.toString(),
    origin: target.origin,
    cookies: visibleCookies,
    sessionId,
    seeds: { local: capSeed(seeds?.local), session: capSeed(seeds?.session) },
  }).replace(/</g, '\\u003c');
  return `(function(){try{
var C=${config};
var PREFIX='/api/browser/'+encodeURIComponent(C.mt)+'/';
var TARGET=new URL(C.target);
var INSTANCE=Math.random().toString(36).slice(2,12);
function rw(u){
  try{
    if(u==null)return u;
    var s=String(u);
    if(!s||/^(data|blob|javascript|mailto|tel|sms|about|#)/i.test(s))return u;
    if(/^\\/?api\\/browser(?:-|\\/)/.test(s))return u;
    var r=new URL(s,TARGET);
    if(r.origin===location.origin&&/^\\/api\\/browser(?:-|\\/)/.test(r.pathname))return u;
    if(r.protocol==='http:'||r.protocol==='https:'){
      var h=r.hash;r.hash='';r.searchParams.delete('__ycbs');
      if(C.sessionId)r.searchParams.set('__ycbs',C.sessionId);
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
function realUrl(){
  try{
    var parts=location.pathname.split('/');
    // /api/browser/<mt>/<scheme>/<host>/<caminho>
    if(parts[1]==='api'&&parts[2]==='browser'&&parts.length>=6){
      var u=new URL(parts[4]+'://'+decodeURIComponent(parts[5])+'/'+parts.slice(6).join('/'));
      var q=new URLSearchParams(location.search);q.delete('__ycbs');
      var qs=q.toString();u.search=qs?'?'+qs:'';u.hash=location.hash;
      return u.toString();
    }
  }catch(e){}
  return C.target;
}
function tell(type,extra){
  try{parent.postMessage(Object.assign({type:type},extra||{}),'*');}catch(e){}
}
function tellNav(action){
  tell('yucine-browser-nav',{action:action,url:realUrl(),title:document.title||''});
}
window.addEventListener('message',function(ev){
  try{
    if(ev.data&&ev.data.type==='yucine-browser-reload')location.reload();
    if(ev.data&&ev.data.type==='yucine-browser-token'&&ev.data.token){
      C.mt=String(ev.data.token);
      PREFIX='/api/browser/'+encodeURIComponent(C.mt)+'/';
      fixTree(document);
    }
  }catch(e){}
});
// fetch / XHR / beacon / EventSource / WebSocket / Worker
var ofetch=window.fetch;
var lastCookieRefresh=0;
function refreshCookies(){
  var now=Date.now();
  if(now-lastCookieRefresh<2000)return;
  lastCookieRefresh=now;
  try{
    ofetch('/api/browser-cookie/'+encodeURIComponent(C.mt)+'?url='+encodeURIComponent(realUrl()),{credentials:'omit'})
      .then(function(r){return r.ok?r.json():null;})
      .then(function(data){if(data&&data.cookies)jar=Object.assign({},data.cookies);})
      .catch(function(){});
  }catch(e){}
}
if(ofetch){window.fetch=function(input,init){
  try{
    var result;
    if(typeof input==='string'||input instanceof URL)result=ofetch.call(this,rw(String(input)),init);
    else if(input&&input.url)result=ofetch.call(this,new Request(rw(input.url),input),init);
    else result=ofetch.call(this,input,init);
    if(result&&result.then)result.then(function(){refreshCookies();},function(){});
    return result;
  }catch(e){}
  return ofetch.call(this,input,init);
};}
var oxhr=XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open=function(m,u){try{u=rw(u);}catch(e){}return oxhr.apply(this,[m,u].concat([].slice.call(arguments,2)));};
if(navigator.sendBeacon){var ob=navigator.sendBeacon.bind(navigator);navigator.sendBeacon=function(u,d){return ob(rw(u),d);};}
if(window.EventSource){var OES=window.EventSource;window.EventSource=function(u,o){return new OES(rw(u),o);};window.EventSource.prototype=OES.prototype;}
if(window.WebSocket){var OWS=window.WebSocket;var NWS=function(u,p){return p!==undefined?new OWS(rw(u),p):new OWS(rw(u));};NWS.prototype=OWS.prototype;NWS.CONNECTING=OWS.CONNECTING;NWS.OPEN=OWS.OPEN;NWS.CLOSING=OWS.CLOSING;NWS.CLOSED=OWS.CLOSED;window.WebSocket=NWS;}
if(window.Worker){var OW=window.Worker;window.Worker=function(u,o){return new OW(rw(u),o);};window.Worker.prototype=OW.prototype;}
if(window.SharedWorker){var OSW=window.SharedWorker;window.SharedWorker=function(u,o){return new OSW(rw(u),o);};window.SharedWorker.prototype=OSW.prototype;}
// Nova aba/popup navega na mesma tela do navegador interno.
window.open=function(u){
  try{
    if(u){
      var r=new URL(String(u),TARGET);
      if(r.protocol==='http:'||r.protocol==='https:'){
        location.assign(rw(r.toString()));
        return window;
      }
    }
  }catch(e){}
  return null;
};
// history: URL continua no caminho do proxy e o YuCine sabe a página
// real (voltar por página, barra de endereço, título).
['pushState','replaceState'].forEach(function(k){var o=history[k];history[k]=function(s,t,u){try{if(u!=null)u=rw(u);}catch(e){}var out=o.call(history,s,t,u);tellNav(k==='pushState'?'push':'replace');return out;};});
window.addEventListener('popstate',function(){tellNav('pop');});
document.addEventListener('DOMContentLoaded',function(){tellNav('load');});
window.addEventListener('load',function(){tellNav('load');});
try{
  var lastTitle=document.title||'';
  var watchTitle=function(){
    var titleEl=document.querySelector('title');
    if(titleEl)new MutationObserver(function(){
      if(document.title!==lastTitle){lastTitle=document.title||'';tell('yucine-browser-title',{url:realUrl(),title:lastTitle});}
    }).observe(titleEl,{childList:true,characterData:true,subtree:true});
  };
  if(document.head)watchTitle();
  document.addEventListener('DOMContentLoaded',watchTitle);
}catch(e){}
// document.cookie backed by server jar
var jar=Object.assign({},C.cookies||{});
try{Object.defineProperty(document,'cookie',{
  get:function(){return Object.keys(jar).map(function(k){return k+'='+jar[k];}).join('; ');},
  set:function(v){
    try{
      var pair=String(v).split(';')[0];var eq=pair.indexOf('=');
      if(eq>0){var name=pair.slice(0,eq).trim();var val=pair.slice(eq+1).trim();
        if(/max-age=0|expires=Thu, 01 Jan 1970/i.test(String(v)))delete jar[name];else jar[name]=val;}
      var body=JSON.stringify({url:realUrl(),cookie:String(v)});
      if(navigator.sendBeacon)navigator.sendBeacon('/api/browser-cookie/'+encodeURIComponent(C.mt),new Blob([body],{type:'application/json'}));
      else ofetch('/api/browser-cookie/'+encodeURIComponent(C.mt),{method:'POST',headers:{'content-type':'application/json'},body:body,keepalive:true}).catch(function(){});
    }catch(e){}
  },configurable:true});}catch(e){}
// localStorage na conta (servidor) e sessionStorage da sessão de
// navegação: os dois sobrevivem à troca de página dentro do site.
function seedFor(kind){
  try{
    var embedded=C.seeds&&C.seeds[kind];
    if(typeof embedded==='string')return JSON.parse(embedded||'{}');
    var originParam=C.origin+(kind==='session'&&C.sessionId?'#ycs='+C.sessionId:'');
    var xhr=new XMLHttpRequest();
    xhr.open('GET','/api/browser-storage/'+encodeURIComponent(C.mt)+'?origin='+encodeURIComponent(originParam),false);
    xhr.send();
    if(xhr.status===200)return JSON.parse(xhr.responseText||'{}');
  }catch(e){}
  return {};
}
var storageFlushers=[];
function flushStorages(){storageFlushers.forEach(function(f){try{f(true);}catch(e){}});}
window.addEventListener('pagehide',flushStorages);
document.addEventListener('visibilitychange',function(){if(document.visibilityState==='hidden')flushStorages();});
function makeStorage(seed,kind){
  var data=Object.assign({},seed||{});var timer=0;var seq=0;var dirty=false;
  function flush(force){
    if(!dirty&&!force)return;
    dirty=false;seq+=1;
    try{
      var body=JSON.stringify({origin:C.origin,data:JSON.stringify(data),kind:kind,sessionId:C.sessionId,seq:seq,instance:INSTANCE});
      if(navigator.sendBeacon)navigator.sendBeacon('/api/browser-storage/'+encodeURIComponent(C.mt),new Blob([body],{type:'application/json'}));
      else ofetch('/api/browser-storage/'+encodeURIComponent(C.mt),{method:'POST',headers:{'content-type':'application/json'},body:body,keepalive:true}).catch(function(){});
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
  Object.defineProperty(store,'length',{get:function(){return Object.keys(data).length;},configurable:true});
  try{
    return new Proxy(store,{
      get:function(t,k){
        if(k in t)return t[k];
        return Object.prototype.hasOwnProperty.call(data,k)?data[k]:undefined;
      },
      set:function(t,k,v){
        if(k in t){t[k]=v;return true;}
        data[String(k)]=String(v);save();return true;
      },
      deleteProperty:function(t,k){delete data[String(k)];save();return true;},
      has:function(t,k){return k in t||Object.prototype.hasOwnProperty.call(data,k);},
      ownKeys:function(){return Object.keys(data);},
      getOwnPropertyDescriptor:function(t,k){
        if(Object.prototype.hasOwnProperty.call(data,k))return{value:data[k],writable:true,enumerable:true,configurable:true};
        return Object.getOwnPropertyDescriptor(t,k);
      }
    });
  }catch(e){return store;}
}
try{Object.defineProperty(window,'localStorage',{value:makeStorage(seedFor('local'),'local'),configurable:true});}catch(e){}
try{Object.defineProperty(window,'sessionStorage',{value:makeStorage(seedFor('session'),'session'),configurable:true});}catch(e){}
// Service worker/cache do site não registram na origem do YuCine;
// stubs evitam o site quebrar ao tentar usar.
try{if(navigator.serviceWorker){var fake={scope:C.target,unregister:function(){return Promise.resolve(true);},update:function(){return Promise.resolve();},addEventListener:function(){},removeEventListener:function(){}};
  Object.defineProperty(navigator,'serviceWorker',{value:{register:function(){return Promise.resolve(fake);},getRegistration:function(){return Promise.resolve(undefined);},getRegistrations:function(){return Promise.resolve([]);},ready:Promise.resolve(fake),addEventListener:function(){},removeEventListener:function(){},controller:null},configurable:true});}}catch(e){}
try{
  var fakeCache={match:function(){return Promise.resolve(undefined);},matchAll:function(){return Promise.resolve([]);},put:function(){return Promise.resolve();},add:function(){return Promise.resolve();},addAll:function(){return Promise.resolve();},delete:function(){return Promise.resolve(false);},keys:function(){return Promise.resolve([]);}};
  Object.defineProperty(window,'caches',{value:{open:function(){return Promise.resolve(fakeCache);},has:function(){return Promise.resolve(false);},delete:function(){return Promise.resolve(false);},keys:function(){return Promise.resolve([]);},match:function(){return Promise.resolve(undefined);}},configurable:true});
}catch(e){}
// Atributos dinâmicos + propriedades src/href + cliques + formulários
var ATTRS=['src','href','action','poster','formaction','data-src','data-href','background','cite','longdesc','manifest'];
function fixEl(el){
  try{
    ATTRS.forEach(function(a){var v=el.getAttribute&&el.getAttribute(a);if(v){var n=rw(v);if(n!==v)el.setAttribute(a,n);}});
    var target=el.getAttribute&&el.getAttribute('target');
    if(target&&/^(_blank|_new|_top|_parent)$/i.test(target))el.setAttribute('target','_self');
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
try{
  var oSetAttr=Element.prototype.setAttribute;
  Element.prototype.setAttribute=function(name,value){
    try{
      var n=String(name).toLowerCase();
      if(ATTRS.indexOf(n)>=0)value=rw(value);
      else if(n==='target'&&/^(_blank|_new|_top|_parent)$/i.test(String(value)))value='_self';
    }catch(e){}
    return oSetAttr.call(this,name,value);
  };
}catch(e){}
[['HTMLMediaElement','src'],['HTMLImageElement','src'],['HTMLScriptElement','src'],
 ['HTMLIFrameElement','src'],['HTMLSourceElement','src'],['HTMLTrackElement','src'],
 ['HTMLAnchorElement','href'],['HTMLLinkElement','href'],['HTMLFormElement','action']
].forEach(function(pair){
  try{
    var proto=window[pair[0]]&&window[pair[0]].prototype;
    var desc=proto&&Object.getOwnPropertyDescriptor(proto,pair[1]);
    if(desc&&desc.set&&desc.configurable){
      Object.defineProperty(proto,pair[1],{
        get:desc.get,
        set:function(v){return desc.set.call(this,rw(v));},
        configurable:true,enumerable:desc.enumerable
      });
    }
  }catch(e){}
});
document.addEventListener('click',function(ev){
  try{
    var a=ev.target&&ev.target.closest?ev.target.closest('a[href]'):null;
    if(!a)return;
    fixEl(a);
    var t=a.getAttribute('target');
    if(t&&t!=='_self'){
      ev.preventDefault();
      location.assign(rw(a.getAttribute('href')));
    }
  }catch(e){}
},true);
document.addEventListener('submit',function(ev){try{fixEl(ev.target);}catch(e){}},true);
// Play e rolagem avisam o YuCine (cabeçalho some/volta sozinho).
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
  // CORS do site não vale aqui: quem responde é o proxy (abaixo).
  'access-control-allow-origin', 'access-control-allow-credentials',
  'access-control-allow-headers', 'access-control-allow-methods',
  'access-control-expose-headers', 'access-control-max-age',
]);

// A página proxied roda em sandbox de origem opaca: fetch/XHR dela
// para o próprio proxy é cross-origin (Origin: null) e sem CORS o
// navegador bloqueia a leitura — login, API e vídeo MSE quebram.
// O proxy ecoa a origem (a auth é o media token secreto no caminho;
// cookie do site vive no jar do servidor, não no navegador).
export function applyBrowserCors(req: Request, res: Response): void {
  const origin = String(req.headers.origin || '');
  const set = (name: string, value: string) => {
    if (typeof res.setHeader === 'function') res.setHeader(name, value);
    else if (typeof res.set === 'function') res.set(name, value);
  };
  set('Access-Control-Allow-Origin', origin || '*');
  set('Access-Control-Allow-Credentials', 'true');
  set('Vary', 'Origin');
  const requestHeaders = String(req.headers['access-control-request-headers'] || '');
  if (requestHeaders) set('Access-Control-Allow-Headers', requestHeaders);
  set('Access-Control-Allow-Methods', 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS');
  set('Access-Control-Expose-Headers', '*');
  set('Access-Control-Max-Age', '86400');
}

export function isBrowserPreflight(req: Request): boolean {
  return (req.method || '').toUpperCase() === 'OPTIONS'
    && Boolean(req.headers['access-control-request-method']);
}

// Falha em navegação vira estado discreto que tenta de novo sozinho;
// subrecurso recebe só o status, sem texto. Nada de tela de erro.
export function sendBrowserRetry(req: Request, res: Response, status: number): void {
  applyBrowserCors(req, res);
  const dest = String(req.headers['sec-fetch-dest'] || '');
  const accept = String(req.headers.accept || '');
  const isDocument = dest === 'iframe' || dest === 'document' || dest === 'frame'
    || ((req.method || 'GET').toUpperCase() === 'GET' && accept.includes('text/html'));
  if (!isDocument) {
    res.status(status).end();
    return;
  }
  res.status(200)
    .set('cache-control', 'private, no-store')
    .type('text/html; charset=utf-8')
    .send(
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">'
      + '<body style="margin:0;background:#000;color:#fff;font-family:system-ui;display:flex;min-height:100dvh;align-items:center;justify-content:center;text-align:center;padding:24px">'
      + '<p role="status">Procurando vídeos</p>'
      + '<script>try{parent.postMessage({type:"yucine-browser-retry"},"*");}catch(e){}setTimeout(function(){location.reload();},5000);</script></body>',
    );
}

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
    sendBrowserRetry(req, res, 400);
    return;
  }
  const { mediaToken, sessionId } = parsed;
  if (isBrowserPreflight(req)) {
    applyBrowserCors(req, res);
    res.status(204).end();
    return;
  }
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
    sendBrowserRetry(req, res, 429);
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
    // Documento nunca valida cache: HTML reescrito carrega token e
    // shim da sessão atual; 304 reusaria a página velha.
    if (String(req.headers.accept || '').includes('text/html')) {
      delete headers['if-none-match'];
      delete headers['if-modified-since'];
    }
    const refererTarget = decodeProxyReferer(req.headers.referer, mediaToken);
    if (refererTarget) headers.referer = refererTarget.toString();
    else delete headers.referer;
    if (headers.origin) {
      const originTarget = decodeProxyReferer(headers.origin, mediaToken);
      headers.origin = originTarget ? originTarget.origin : target.origin;
    }
    const cookies = cookieHeaderFor(uid, target);
    if (cookies) headers.cookie = cookies;
    // Como um navegador de verdade: navegação chega como document/
    // navigate (não como iframe embutido, que login anti-embed barra)
    // e subrecurso mantém dest/mode com site coerente ao referer.
    const rawDest = String(req.headers['sec-fetch-dest'] || '');
    const rawMode = String(req.headers['sec-fetch-mode'] || '');
    const isDocument = rawDest === 'iframe' || rawDest === 'document' || rawDest === 'frame'
      || (!rawDest && String(req.headers.accept || '').includes('text/html'));
    if (isDocument) {
      headers['sec-fetch-dest'] = 'document';
      headers['sec-fetch-mode'] = 'navigate';
      headers['sec-fetch-site'] = refererTarget
        ? (refererTarget.hostname === target.hostname ? 'same-origin' : 'cross-site')
        : 'none';
      if ((req.method || 'GET').toUpperCase() === 'GET') headers['sec-fetch-user'] = '?1';
      headers['upgrade-insecure-requests'] = '1';
    } else if (rawDest) {
      headers['sec-fetch-dest'] = rawDest;
      if (rawMode) headers['sec-fetch-mode'] = rawMode;
      headers['sec-fetch-site'] = refererTarget
        ? (refererTarget.hostname === target.hostname ? 'same-origin' : 'cross-site')
        : 'cross-site';
    }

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
    const isHls = contentType.includes('application/vnd.apple.mpegurl')
      || contentType.includes('application/x-mpegurl')
      || contentType.includes('audio/mpegurl')
      || /\.m3u8$/i.test(target.pathname);
    const isDash = contentType.includes('application/dash+xml')
      || /\.mpd$/i.test(target.pathname);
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
            outHeaders.location = browserProxyPath(mediaToken, location, sessionId);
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
    // CORS do proxy em toda resposta (origem opaca do sandbox).
    const requestOrigin = String(req.headers.origin || '');
    outHeaders['access-control-allow-origin'] = requestOrigin || '*';
    outHeaders['access-control-allow-credentials'] = 'true';
    outHeaders['access-control-expose-headers'] = '*';
    outHeaders.vary = 'Origin';

    if ((isHtml || isCss || isHls || isDash) && method !== 'HEAD' && status !== 204 && status !== 304 && status !== 206) {
      const { buffer, truncated } = await readBodyCapped(
        upstream,
        MAX_TRANSFORM_BYTES,
        Date.now() + 60000,
      );
      if (!truncated) {
        // Site que ignora accept-encoding: identity e manda gzip/br
        // mesmo assim: descompacta antes de reescrever.
        let raw = buffer;
        const encoding = String(upstream.headers['content-encoding'] || '').toLowerCase();
        try {
          if (encoding.includes('gzip') || encoding.includes('x-gzip')) raw = zlib.gunzipSync(buffer);
          else if (encoding.includes('deflate')) raw = zlib.inflateSync(buffer);
          else if (encoding.includes('br')) raw = zlib.brotliDecompressSync(buffer);
        } catch { raw = buffer; }
        const charset = /charset=([^;]+)/i.exec(contentType)?.[1]?.trim().replace(/["']/g, '');
        let text: string;
        try {
          text = new TextDecoder(charset || 'utf-8').decode(raw);
        } catch {
          text = raw.toString('utf8');
        }
        const rewritten = isHtml
          ? rewriteHtml(text, target, mediaToken, browserShimScript(
            mediaToken,
            target,
            visibleCookiesFor(uid, target),
            sessionId,
            {
              local: handleBrowserStorageGet(uid, target.origin),
              session: sessionId
                ? handleBrowserStorageGet(uid, `${target.origin}#ycs=${sessionId}`)
                : undefined,
            },
          ), sessionId)
          : isHls
            ? rewriteHlsPlaylist(text, target, mediaToken, sessionId)
            : isDash
              ? rewriteDashManifest(text, target, mediaToken, sessionId)
              : rewriteCss(text, target, mediaToken, sessionId);
        const payload = Buffer.from(rewritten, 'utf8');
        delete outHeaders['content-encoding'];
        delete outHeaders.etag;
        delete outHeaders['last-modified'];
        outHeaders['content-type'] = isHtml
          ? 'text/html; charset=utf-8'
          : isHls
            ? 'application/vnd.apple.mpegurl; charset=utf-8'
            : isDash
              ? 'application/dash+xml; charset=utf-8'
              : 'text/css; charset=utf-8';
        outHeaders['content-length'] = String(payload.length);
        res.writeHead(status, outHeaders);
        res.end(payload);
        release();
        return;
      }
      // Grande demais para reescrever: entrega como veio (URL relativa
      // ainda resolve pelo caminho espelhado).
      delete outHeaders['content-length'];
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
      sendBrowserRetry(req, res, status);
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

export function handleBrowserVisibleCookies(uid: string, urlRaw: string): Record<string, string> {
  try {
    return visibleCookiesFor(uid, parsePublicUrl(urlRaw));
  } catch {
    return {};
  }
}

export function handleBrowserStorageGet(uid: string, originRaw: string): string {
  hydrateBrowserUser(uid);
  try {
    const raw = String(originRaw || '');
    const hashAt = raw.indexOf('#ycs=');
    const sessionId = hashAt >= 0 ? decodeURIComponent(raw.slice(hashAt + 5)).slice(0, 128) : '';
    const origin = parsePublicUrl(hashAt >= 0 ? raw.slice(0, hashAt) : raw).origin;
    if (sessionId) {
      const entry = sessionStorageJars.get(`${uid}|${origin}|${sessionId}`);
      if (!entry || Date.now() - entry.updatedAt > SESSION_STORAGE_TTL_MS) return '{}';
      return entry.data || '{}';
    }
    return storageJars.get(`${uid}|${origin}`)?.data || '{}';
  } catch {
    return '{}';
  }
}

export function handleBrowserStorageSet(uid: string, body: unknown): boolean {
  hydrateBrowserUser(uid);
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
    if (kind === 'session' && !sessionId) return false;
    // Escrita velha da mesma página (beacon atrasado) não volta atrás.
    const instance = typeof data.instance === 'string' ? data.instance.slice(0, 128) : '';
    const seq = typeof data.seq === 'number' && Number.isFinite(data.seq) ? data.seq : null;
    if (instance && seq !== null) {
      const seqKey = `${uid}|${origin}|${kind}|${sessionId}|${instance}`;
      const last = storageSeqByInstance.get(seqKey);
      if (last !== undefined && seq < last) return true;
      if (storageSeqByInstance.size > MAX_JAR_USERS * 40) storageSeqByInstance.clear();
      storageSeqByInstance.set(seqKey, seq);
    }
    if (kind === 'session') {
      const now = Date.now();
      for (const [k, v] of sessionStorageJars) {
        if (now - v.updatedAt > SESSION_STORAGE_TTL_MS) sessionStorageJars.delete(k);
      }
      if (sessionStorageJars.size > MAX_JAR_USERS * 20) {
        const oldest = sessionStorageJars.keys().next().value;
        if (oldest) sessionStorageJars.delete(oldest);
      }
      sessionStorageJars.set(`${uid}|${origin}|${sessionId}`, { data: data.data, updatedAt: now });
    } else {
      if (storageJars.size > MAX_JAR_USERS * 20) storageJars.clear();
      storageJars.set(`${uid}|${origin}`, { data: data.data, updatedAt: Date.now() });
      schedulePersistBrowserUser(uid);
    }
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
