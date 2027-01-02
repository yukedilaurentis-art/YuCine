import crypto from 'crypto';
import { streamFfmpegWithRetry } from './ffmpegRetry.js';
import dns from 'dns';
import http from 'http';
import https from 'https';
import net from 'net';
import zlib from 'zlib';
import { Readable } from 'stream';
import type { Request, Response } from 'express';
import { cleanWorkTitle, normalizeSeriesKey, parseCleanMediaTitle, parseExplicitEpisodeMetadata } from '../shared/titleParser.js';
import { mimeForExtension, needsTranscodeForIphone, playbackExtension } from '../shared/playbackFormat.js';
import { titleAliases } from '../shared/ptTitles.js';
import type { DriveIndexEntry, SourceOpenMode, VideoItem, VideoSourceOption } from '../shared/types.js';
import { downloadDriveFileBuffer, driveItemsFromLinks, extractDriveLinks, getDriveFileName, isGoogleDriveHost, listDriveFolder, probeDriveFileIsVideo, type DriveLink } from './drive.js';
import { hasNonVideoExtension, hasVideoExtension, isCodeJunkTitle, isNonVideoMime, isRandomCodeTitle, isRealSourceWork, isWorkTitle, VIDEO_EXT_PATTERN } from '../shared/workFilter.js';
import { waitForPlaybackIdleServer } from './playbackPriority.js';
import { isPdfBuffer, parsePdf } from './pdfSource.js';
import { isYouTubeHost, isYouTubeSourceUrl } from './youtubeSource.js';
import {
  frameBlockedByHeaders,
  isProtectedOfficialHost as isProtectedOfficialRegistryHost,
} from './officialSources.js';

// Fonte generica por URL: a pessoa cola o endereco de um site e o servidor
// procura videos publicos nas paginas dele (mp4/webm/mov/m4v/m3u8), sem
// login no site e sem baixar arquivo inteiro para assistir (proxy com
// Range/HLS). Seguranca SSRF: so http/https publico, sem credenciais na
// URL, DNS resolvido e validado por inteiro antes de conectar, conexao
// fixada no IP validado (Host e SNI continuam sendo o nome do site, entao
// certificado e virtual-host funcionam e DNS rebinding nao troca o destino
// entre validar e conectar). Redirect tambem e validado destino a destino.
//
// Auth: scan exige Firebase (anonimo vale) e stream exige media token, que
// tambem pode ser emitido para anonimo. Convidado local sem nenhuma conta
// nao entra: sem isso isto viraria um proxy publico abusavel. O frontend
// precisa logar anonimo (loginAsGuest) antes de adicionar fonte de site.

export interface WebSource {
  id: string;
  title: string;
  url: string;
  host: string;
  sourceKind?: 'website' | 'pdf' | 'pdf-file' | 'youtube';
  // Intenção escolhida: internal lê catálogo no servidor e nunca vira
  // navegador se não carregar; external é só navegador, sem varredura.
  openMode?: SourceOpenMode;
  pdfLinkCount?: number;
  items: VideoItem[];
  driveIndex?: DriveIndexEntry[];
  driveLinkCount?: number;
  linkCount?: number;
  driveIndexUpdatedAt?: number;
  driveIndexComplete?: boolean;
  addedAt: number;
  updatedAt: number;
}

export type VideoCandidateKind = 'meta' | 'video' | 'link' | 'iframe' | 'raw';

export interface VideoCandidate {
  url: string;
  title: string;
  posterUrl: string;
  pageUrl: string;
  kind: VideoCandidateKind;
  context?: string;
  documentLink?: boolean;
  provenVideo?: boolean;
  // Endpoint provável sem extensão: só vira item depois da prova leve
  // (probeWebStream) ou se outro contexto forte provar o mesmo URL.
  needsProbe?: boolean;
  officialPageUrl?: string;
  // Só página oficial titulada (login/DRM/protegido): sem stream, o
  // cliente abre o site; nunca fingir reprodução dentro do YuCine.
  officialOnly?: boolean;
  serverIndex?: number;
  // Servidor externo: página do player que precisa ir como Referer e
  // página do site que embutiu o player (Origin), validadas no stream.
  refererUrl?: string;
  originUrl?: string;
}

export interface PlayerContext {
  url: string;
  title: string;
  posterUrl: string;
  context: string;
  refererUrl: string;
  serverIndex?: number;
  officialPageUrl?: string;
}

export interface PlayerApiCall {
  url: string;
  method: 'GET' | 'POST';
  body?: string;
  contentType?: string;
  title: string;
  posterUrl: string;
  context: string;
  refererUrl: string;
}

export class WebSourceError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const WEB_SOURCE_LIMITS = {
  maxPages: Number.POSITIVE_INFINITY,
  maxDepth: Number.POSITIVE_INFINITY,
  concurrency: 24,
  maxItems: Number.POSITIVE_INFINITY,
  maxCandidatesPerPage: Number.POSITIVE_INFINITY,
  maxLinksPerPage: Number.POSITIVE_INFINITY,
  maxRedirects: 50,
  pageBytes: 24 * 1024 * 1024,
  manifestBytes: 8 * 1024 * 1024,
  requestTimeoutMs: 20000,
  scanTimeoutMs: 90000,
  deepScanExtraMs: 150000,
  deepMaxPages: Number.POSITIVE_INFINITY,
  deepMaxDepth: Number.POSITIVE_INFINITY,
  deepConcurrency: 8,
  streamHeaderTimeoutMs: 30000,
  streamIdleTimeoutMs: 180000,
} as const;

const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const VIDEO_EXT_RE = new RegExp(`\\.(${VIDEO_EXT_PATTERN})$`, 'i');
const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.home', '.lan', '.corp'];
const BLOCKED_HOSTS = new Set(['localhost', 'metadata.google', 'metadata.google.internal', 'instance-data']);

// ---------------------------------------------------------------------------
// IP publico ou nao (privado, reservado, loopback, link-local, multicast...)
// ---------------------------------------------------------------------------

function parseIpv4(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

function isNonPublicIpv4(nums: number[]): boolean {
  const [a, b, c] = nums;
  if (a === 0 || a === 10 || a === 127) return true; // this-host, privado, loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 169 && b === 254) return true; // link-local (metadata de nuvem)
  if (a === 172 && b >= 16 && b <= 31) return true; // privado
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0/24 especial
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay (deprecado)
  if (a === 192 && b === 168) return true; // privado
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast + reservado + broadcast
  return false;
}

function parseIpv6(ip: string): number[] | null {
  let s = ip.toLowerCase().split('%')[0]; // zone id sai; link-local cai no bloqueio
  if (!s.includes(':')) return null;
  // Cauda IPv4 embutida (::ffff:127.0.0.1) vira dois grupos hex.
  const v4Tail = s.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4Tail) {
    const v4 = parseIpv4(v4Tail[1]);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    s = `${s.slice(0, s.length - v4Tail[1].length)}${hi}:${lo}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const parseHalf = (h: string): number[] | null => {
    if (!h) return [];
    const groups = h.split(':').map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
    return groups.some((g) => Number.isNaN(g)) ? null : groups;
  };
  const left = parseHalf(halves[0]);
  const right = halves.length === 2 ? parseHalf(halves[1]) : [];
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...Array(missing).fill(0), ...right];
}

function isNonPublicIpv6(g: number[]): boolean {
  const embeddedV4 = [g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff];
  if (g.every((x) => x === 0)) return true; // :: nao especificado
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1 loopback
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isNonPublicIpv4(embeddedV4); // v4-mapeado
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    return isNonPublicIpv4(embeddedV4); // NAT64 publico: vale o IPv4 embutido
  }
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) return true; // NAT64 local
  if (g[0] === 0x0100 && (g[1] & 0xffc0) === 0) return true; // 100::/64 descarte
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentacao
  if (g[0] === 0x2001 && (g[1] & 0xfff0) === 0x0010) return true; // ORCHID (deprecado)
  if (g[0] === 0x2001 && (g[1] & 0xfff0) === 0x0020) return true; // ORCHIDv2
  if (g[0] === 0x2001 && g[1] === 0x0000) {
    // Teredo: servidor IPv4 nos grupos 2-3.
    return isNonPublicIpv4([g[2] >> 8, g[2] & 0xff, g[3] >> 8, g[3] & 0xff]);
  }
  if (g[0] === 0x2002) {
    // 6to4: IPv4 embutido nos grupos 1-2.
    return isNonPublicIpv4([g[1] >> 8, g[1] & 0xff, g[2] >> 8, g[2] & 0xff]);
  }
  if ((g[0] & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if ((g[0] & 0xe000) !== 0x2000) return true; // fora do unicast global 2000::/3
  return false;
}

/** true para IP privado/reservado/loopback/link-local/multicast/invalido. */
export function isPrivateIp(ip: string): boolean {
  const clean = String(ip || '').trim().replace(/^\[|\]$/g, '');
  const family = net.isIP(clean);
  if (family === 4) {
    const nums = parseIpv4(clean);
    return !nums || isNonPublicIpv4(nums);
  }
  if (family === 6) {
    const groups = parseIpv6(clean);
    return !groups || isNonPublicIpv6(groups);
  }
  return true; // nao e IP: nao e destino publico comprovado
}
export const isNonPublicIp = isPrivateIp;

// ---------------------------------------------------------------------------
// Validacao de URL (sintaxe + DNS)
// ---------------------------------------------------------------------------

const invalidUrl = (msg = 'Esse endereço não é válido. Confira o link e tente de novo.') =>
  new WebSourceError(400, msg);
const blockedUrl = () =>
  new WebSourceError(400, 'Esse endereço não pode ser acessado por aqui. Use o link público de um site.');

/** Validacao sem rede: esquema, credenciais, host, porta e IP literal. */
export function parsePublicUrl(input: string): URL {
  let raw = String(input || '').trim();
  if (!raw || raw.length > 65536) throw invalidUrl();
  if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) raw = `https://${raw}`; // "exemplo.com/videos"
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw invalidUrl();
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw invalidUrl('Só consigo abrir links que começam com http:// ou https://.');
  }
  if (url.username || url.password) {
    throw invalidUrl('Esse link tem usuário e senha embutidos. Tire essa parte e tente de novo.');
  }
  let host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) throw invalidUrl();
  if (host !== url.hostname) {
    try { url.hostname = host; } catch { /* mantem original */ }
    host = url.hostname.toLowerCase().replace(/\.$/, '');
  }
  if (BLOCKED_HOSTS.has(host) || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s))) throw blockedUrl();
  const family = net.isIP(host);
  if (family) {
    if (isPrivateIp(host)) throw blockedUrl();
  } else {
    if (!host.includes('.')) throw blockedUrl(); // nome interno de uma palavra so
    if (!/^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)+$/.test(host)) throw invalidUrl();
    if (/^\d+$/.test(host.split('.').pop() || '')) throw invalidUrl(); // TLD numerico = IP disfarcado
  }
  // Qualquer porta pública: quem protege é a validação SSRF do IP,
  // não uma lista de portas permitidas.
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw invalidUrl();
  url.hash = '';
  return url;
}

export interface ValidatedUrl {
  url: URL;
  addresses: Array<{ address: string; family: number }>;
}

/** Sintaxe + DNS: todos os enderecos resolvidos precisam ser publicos. */
export async function validatePublicUrl(input: string): Promise<ValidatedUrl> {
  const url = parsePublicUrl(input);
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const family = net.isIP(host);
  if (family) return { url, addresses: [{ address: host, family }] };
  let records: Array<{ address: string; family: number }>;
  try {
    records = await Promise.race([
      dns.promises.lookup(host, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('dns-timeout')), 10000)),
    ]);
  } catch {
    throw new WebSourceError(400, 'Não consegui encontrar esse site. Confira o endereço e tente de novo.');
  }
  const addresses = records;
  if (!addresses.length) {
    throw new WebSourceError(400, 'Não consegui encontrar esse site. Confira o endereço e tente de novo.');
  }
  // Um unico endereco privado no meio ja bloqueia: e o truque classico de
  // rebinding (resposta mista publico+privado).
  if (addresses.some((a) => isPrivateIp(a.address))) throw blockedUrl();
  return { url, addresses };
}

// ---------------------------------------------------------------------------
// HTTP com conexao fixada no IP validado
// ---------------------------------------------------------------------------

export interface PinnedResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: http.IncomingMessage;
  url: URL;
}

export function requestPinned(
  validated: ValidatedUrl,
  opts: { method?: string; headers?: Record<string, string>; timeoutMs: number; body?: string | Buffer }
): Promise<PinnedResponse> {
  const { url, addresses } = validated;
  const isHttps = url.protocol === 'https:';
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err: Error) => {
      if (!settled) { settled = true; reject(err); }
    };
    const req = (isHttps ? https : http).request(
      {
        protocol: url.protocol,
        hostname: host,
        port: url.port ? Number(url.port) : isHttps ? 443 : 80,
        path: `${url.pathname || '/'}${url.search}`,
        method: opts.method || 'GET',
        headers: opts.headers,
        agent: false,
        // O ponto central do anti-rebinding: o DNS ja foi validado e a
        // conexao so pode ir para esses IPs. Host/SNI seguem o nome.
        lookup: ((_hostname: string, options: dns.LookupOptions, callback: (...args: unknown[]) => void) => {
          if (options && options.all) callback(null, addresses);
          else callback(null, addresses[0].address, addresses[0].family);
        }) as never,
        ...(isHttps && !net.isIP(host) ? { servername: host } : {}),
      },
      (res) => {
        if (!settled) {
          settled = true;
          clearTimeout(headerTimer);
          resolve({ status: res.statusCode || 502, headers: res.headers, body: res, url });
        }
      }
    );
    const headerTimer = setTimeout(() => {
      req.destroy(new Error('timeout'));
    }, opts.timeoutMs);
    headerTimer.unref?.();
    req.on('error', (err) => { clearTimeout(headerTimer); fail(err); });
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

async function fetchPublic(
  input: string,
  opts: {
    method?: string;
    headers?: Record<string, string>;
    timeoutMs: number;
    deadline?: number;
    body?: string;
  }
): Promise<PinnedResponse> {
  let current = input;
  const seen = new Set<string>();
  for (let hop = 0; hop <= WEB_SOURCE_LIMITS.maxRedirects; hop++) {
    if (opts.deadline && Date.now() > opts.deadline) throw new Error('deadline');
    const validated = await validatePublicUrl(current); // cada destino, de novo
    const key = validated.url.toString();
    if (seen.has(key)) throw new WebSourceError(502, 'Esse site ficou redirecionando em círculo.');
    seen.add(key);
    const remaining = opts.deadline ? Math.max(1000, opts.deadline - Date.now()) : opts.timeoutMs;
    const res = await requestPinned(validated, {
      method: hop > 0 ? 'GET' : opts.method,
      headers: opts.headers,
      timeoutMs: Math.min(opts.timeoutMs, remaining),
      body: hop === 0 ? opts.body : undefined,
    });
    const location = res.headers.location;
    if (!REDIRECT_STATUSES.has(res.status) || !location) return res;
    res.body.destroy();
    if (hop === WEB_SOURCE_LIMITS.maxRedirects) {
      throw new WebSourceError(502, 'Esse site redirecionou vezes demais.');
    }
    try {
      current = new URL(location, validated.url).toString();
    } catch {
      throw new WebSourceError(502, 'Esse site mandou para um endereço inválido.');
    }
    // Redirect para privado/localhost morre na validacao da proxima volta.
  }
  throw new WebSourceError(502, 'Esse site redirecionou vezes demais.');
}

export interface PublicSiteFrameProbe {
  ok: boolean;
  status: number;
  finalUrl: string;
  frameBlocked: boolean;
  mode: 'iframe' | 'external';
}

/**
 * Checa, com a mesma validação SSRF da fonte interna, se um site de
 * fora aceita abrir no navegador interno. Só status/cabeçalhos da
 * página pública: sem login, sem varrer catálogo e sem extrair vídeo.
 * Falha de rede/anti-bot não vira "bloqueio real": só X-Frame-Options
 * ou CSP frame-ancestors restritivo marca frameBlocked.
 */
export async function probePublicSiteFrame(rawUrl: string): Promise<PublicSiteFrameProbe> {
  try {
    const res = await fetchPublic(String(rawUrl || ''), {
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.7',
      },
      timeoutMs: 12000,
    });
    const headers = new Headers();
    for (const [name, value] of Object.entries(res.headers)) {
      if (Array.isArray(value)) value.forEach((entry) => headers.append(name, entry));
      else if (value !== undefined) headers.set(name, String(value));
    }
    const frameBlocked = frameBlockedByHeaders(headers);
    res.body.destroy();
    return {
      ok: res.status >= 200 && res.status < 400,
      status: res.status,
      finalUrl: res.url.toString(),
      frameBlocked,
      mode: frameBlocked ? 'external' : 'iframe',
    };
  } catch {
    return {
      ok: false,
      status: 0,
      finalUrl: String(rawUrl || ''),
      frameBlocked: false,
      mode: 'iframe',
    };
  }
}

function safeReferer(raw?: string): URL | null {
  if (!raw) return null;
  try { return parsePublicUrl(raw); } catch { return null; }
}

function baseHeaders(url: URL, accept: string, refererRaw = '', originRaw = ''): Record<string, string> {
  const referer = safeReferer(refererRaw);
  const origin = safeReferer(originRaw) || referer;
  return {
    'User-Agent': UA,
    Accept: accept,
    'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.7',
    Referer: referer ? referer.toString() : `${url.origin}/`,
    ...(origin ? { Origin: origin.origin } : {}),
  };
}

// Cookies públicos que o próprio player entrega ao abrir (sessão do
// player, sem login da pessoa): ficam só na memória do servidor, nunca
// vão para o cliente nem para a URL.
interface PlayerCookie {
  name: string; value: string;
  domain: string; hostOnly: boolean;
  path: string; secure: boolean; expiresAt: number;
}
const playerCookieCache: PlayerCookie[] = [];
function cookiePathMatches(cookiePath: string, requestPath: string): boolean {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith('/') || requestPath[cookiePath.length] === '/';
}
export function rememberPlayerCookies(targetUrl: string, refererUrl: string, headers: http.IncomingHttpHeaders) {
  void refererUrl;
  const raw = headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  if (!list.length) return;
  let responseUrl: URL;
  try { responseUrl = parsePublicUrl(targetUrl); } catch { return; }
  const responseHost = responseUrl.hostname.toLowerCase().replace(/\.$/, '');
  for (const entry of list) {
    const parts = String(entry).split(';').map((part) => part.trim());
    const pair = parts[0] || '';
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!name || /[\s;=]/.test(name)) continue;
    const attrs = new Map<string, string>();
    for (const part of parts.slice(1)) {
      const at = part.indexOf('=');
      if (at > 0) attrs.set(part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).trim());
      else if (part) attrs.set(part.toLowerCase(), '');
    }
    // Domain só vale se for o host da resposta ou pai dele; cookie de
    // um host nunca é guardado para outro host.
    let domain = responseHost;
    let hostOnly = true;
    const domainAttr = (attrs.get('domain') || '').toLowerCase().replace(/^\./, '').replace(/\.$/, '');
    if (domainAttr) {
      if (responseHost !== domainAttr && !responseHost.endsWith(`.${domainAttr}`)) continue;
      domain = domainAttr;
      hostOnly = false;
    }
    let path = attrs.get('path') || '';
    if (!path.startsWith('/')) {
      const dir = responseUrl.pathname.slice(0, responseUrl.pathname.lastIndexOf('/') + 1);
      path = dir || '/';
    }
    let expiresAt = Date.now() + 30 * 60_000;
    const maxAge = Number(attrs.get('max-age'));
    if (Number.isFinite(maxAge) && attrs.has('max-age')) {
      expiresAt = Date.now() + maxAge * 1000;
    } else if (attrs.get('expires')) {
      const parsed = Date.parse(attrs.get('expires') || '');
      if (Number.isFinite(parsed)) expiresAt = parsed;
    }
    const existing = playerCookieCache.findIndex((cookie) =>
      cookie.name === name && cookie.domain === domain && cookie.path === path);
    if (existing >= 0) playerCookieCache.splice(existing, 1);
    if (expiresAt <= Date.now()) continue;
    playerCookieCache.push({
      name, value, domain, hostOnly, path,
      secure: attrs.has('secure'), expiresAt,
    });
  }
  const now = Date.now();
  for (let k = playerCookieCache.length - 1; k >= 0; k--) {
    if (playerCookieCache[k].expiresAt <= now) playerCookieCache.splice(k, 1);
  }
  if (playerCookieCache.length > 500) {
    playerCookieCache.splice(0, playerCookieCache.length - 500);
  }
}
export function playerCookiesFor(targetUrl: string, refererUrl: string): string {
  void refererUrl;
  let target: URL;
  try { target = parsePublicUrl(targetUrl); } catch { return ''; }
  const host = target.hostname.toLowerCase().replace(/\.$/, '');
  const now = Date.now();
  const pairs: string[] = [];
  for (let k = playerCookieCache.length - 1; k >= 0; k--) {
    const cookie = playerCookieCache[k];
    if (cookie.expiresAt <= now) { playerCookieCache.splice(k, 1); continue; }
    const hostMatches = cookie.hostOnly
      ? host === cookie.domain
      : host === cookie.domain || host.endsWith(`.${cookie.domain}`);
    if (!hostMatches) continue;
    if (cookie.secure && target.protocol !== 'https:') continue;
    if (!cookiePathMatches(cookie.path, target.pathname || '/')) continue;
    pairs.unshift(`${cookie.name}=${cookie.value}`);
  }
  return pairs.join('; ');
}

/** Le o corpo com teto de bytes (descomprimindo), sem estourar memoria. */
export async function readBodyCapped(
  res: PinnedResponse,
  capBytes: number,
  deadline: number
): Promise<{ buffer: Buffer; truncated: boolean }> {
  const encoding = String(res.headers['content-encoding'] || '').toLowerCase();
  let stream: NodeJS.ReadableStream = res.body;
  if (encoding.includes('gzip') || encoding.includes('x-gzip')) stream = res.body.pipe(zlib.createGunzip());
  else if (encoding.includes('deflate')) stream = res.body.pipe(zlib.createInflate());
  else if (encoding.includes('br')) stream = res.body.pipe(zlib.createBrotliDecompress());
  const chunks: Buffer[] = [];
  let total = 0;
  let truncated = false;
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      if (Date.now() > deadline) { truncated = true; break; }
      total += chunk.length;
      if (total > capBytes) {
        chunks.push(chunk.subarray(0, chunk.length - (total - capBytes)));
        truncated = true;
        break;
      }
      chunks.push(chunk);
    }
  } finally {
    res.body.destroy();
  }
  return { buffer: Buffer.concat(chunks), truncated };
}

function decodeText(buffer: Buffer, contentType: string): string {
  const charset = /charset=([^;]+)/i.exec(contentType)?.[1]?.trim().replace(/["']/g, '');
  for (const label of [charset, 'utf-8']) {
    if (!label) continue;
    try { return new TextDecoder(label).decode(buffer); } catch { /* tenta o proximo */ }
  }
  return buffer.toString('utf8');
}

// ---------------------------------------------------------------------------
// Parser puro de pagina (sem rede): candidatos a video + links internos
// ---------------------------------------------------------------------------

export function decodeHtmlEntities(s: string): string {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => safeCodePoint(Number(n)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function safeCodePoint(n: number): string {
  try { return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''; }
  catch { return ''; }
}

function cleanText(s: string, max = 200): string {
  return decodeHtmlEntities(String(s || '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function attr(tag: string, name: string): string {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(tag);
  return decodeHtmlEntities(m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim();
}

function resolveUrl(raw: string, base: string): URL | null {
  const value = decodeHtmlEntities(String(raw || '')).trim()
    .replace(/\\\//g, '/').replace(/\\u0026/gi, '&').replace(/\\u003d/gi, '=');
  if (!value || /^(javascript|data|blob|mailto|tel|#)/i.test(value)) return null;
  try {
    const url = new URL(value, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}

export function isVideoUrl(url: URL): boolean {
  // Arquivo que não é vídeo nunca vira vídeo, nem com ?format=mp4.
  if (hasNonVideoExtension(url.pathname)) return false;
  if (VIDEO_EXT_RE.test(url.pathname)) return true;
  const query = url.search.toLowerCase();
  if (/(?:format|type|output|ext)=(?:m3u8|mpd|mp4|webm|mov|mkv|hls|dash)\b/.test(query)) return true;
  // Endpoint de player sem extensao, mas com nome inequivoco de manifesto/stream.
  return /\/(?:manifest|playlist|master|index)\.(?:m3u8|mpd)$/i.test(url.pathname)
    || /\/(?:hls|dash)\/[^/]+$/i.test(url.pathname);
}

/** Endpoint com nome inequívoco de stream/manifesto (contexto forte). */
export function isStrongVideoEndpoint(url: URL): boolean {
  if (hasNonVideoExtension(url.pathname)) return false;
  if (isVideoUrl(url)) return true;
  const path = url.pathname.toLowerCase();
  if (/\/(?:hls|dash|manifest|playlist|stream)\/[^/]+$/.test(path)) return true;
  if (/(?:^|[?&])(?:format|type|output|ext)=(?:m3u8|mpd|mp4|webm|mov|mkv|hls|dash)\b/i.test(url.search)) return true;
  const named = /[?&](?:file|video|stream|source|manifest|hls|dash|playurl|video_?url)=([^&]+)/i.exec(url.search);
  if (named) {
    try { return VIDEO_EXT_RE.test(decodeURIComponent(named[1]).split(/[?#]/)[0]); } catch { return false; }
  }
  return false;
}

/**
 * Endpoint sem extensão que pode ser vídeo/manifesto (/watch/abc123,
 * /v/id, /player?id=, /get_video): entra para prova leve, não é
 * descartado antes nem vira item sem provar (ver needsProbe).
 */
export function isLikelyVideoEndpoint(url: URL): boolean {
  if (hasNonVideoExtension(url.pathname)) return false;
  if (isStrongVideoEndpoint(url)) return true;
  const path = url.pathname.toLowerCase();
  if (/\/(?:watch|v|video|videos|play|playback|embed)\/[^/]+$/.test(path)) return true;
  if (/\/(?:get[_-]?video|videoplayback)\/?$/.test(path)) return true;
  if (/\/(?:player|watch|play|embed)\/?$/.test(path)
    && /[?&](?:id|v|video|file|vid|media)=[^&]+/i.test(url.search)) return true;
  return false;
}

/** Fareja manifesto pelo conteúdo, mesmo text/plain/octet-stream sem extensão. */
export function sniffManifestKind(text: string): 'hls' | 'dash' | null {
  const head = String(text || '').replace(/^\uFEFF/, '').slice(0, 8192);
  if (head.trimStart().startsWith('#EXTM3U')) return 'hls';
  const trimmed = head.trimStart();
  if ((trimmed.startsWith('<?xml') || trimmed.startsWith('<MPD'))
    && /<MPD[\s>]/i.test(head)) return 'dash';
  return null;
}

/** Chave de dedupe: ignora fragmento, porta padrao, ordem e rastreadores. */
export function canonicalUrlKey(url: URL): string {
  const u = new URL(url.toString());
  u.hash = '';
  u.hostname = u.hostname.toLowerCase().replace(/\.$/, '');
  if ((u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80')) u.port = '';
  const params = [...u.searchParams.entries()]
    .filter(([k]) => !/^(utm_|fbclid|gclid|mc_cid|mc_eid)/i.test(k))
    .sort(([a], [b]) => a.localeCompare(b));
  u.search = params.length ? `?${new URLSearchParams(params).toString()}` : '';
  return u.toString();
}

function baseHref(html: string, pageUrl: string): string {
  const m = /<base\b[^>]*>/i.exec(html);
  const href = m ? attr(m[0], 'href') : '';
  const resolved = href ? resolveUrl(href, pageUrl) : null;
  return resolved ? resolved.toString() : pageUrl;
}

export interface PageMeta {
  title: string;
  siteName: string;
  posterUrl: string;
}

export function extractPageMeta(html: string, pageUrl: string): PageMeta {
  const base = baseHref(html, pageUrl);
  const meta = new Map<string, string>();
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const key = (attr(m[0], 'property') || attr(m[0], 'name') || attr(m[0], 'itemprop')).toLowerCase();
    const content = attr(m[0], 'content');
    if (key && content && !meta.has(key)) meta.set(key, content);
  }
  const h1 = cleanText(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] || '');
  const titleTag = cleanText(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || '');
  const posterRaw = meta.get('og:image') || meta.get('og:image:url') || meta.get('twitter:image') || '';
  const poster = posterRaw ? resolveUrl(posterRaw, base) : null;
  return {
    title: cleanText(meta.get('og:title') || h1 || titleTag),
    siteName: cleanText(meta.get('og:site_name') || '', 80),
    posterUrl: poster && poster.protocol === 'https:' ? poster.toString() : '',
  };
}

const GENERIC_TITLES = /^(assistir|assista|play|ver agora|ver|abrir|download|baixar|clique aqui|video|vídeo|filme|episodio|episódio|player|stream|watch|drive|google drive|now playing|▶|►)$/i;
// Rótulo de opção de servidor ("Servidor 1", "Opção 2 - Dublado", "HD")
// não é nome da obra: vale o título antes do player.
const GENERIC_SERVER_LABEL = /^(?:servidor|server|op[cç][aã]o|option|fonte|source|player|link|qualidade|quality|assistir|watch|play)(?:\s*[-–—:#]?\s*\d+)?(?:\s*[-–—|]\s*(?:dublado|legendado|dual|hd|full\s*hd|4k|720p|1080p))*$/i;

function usableTitle(title: string): string {
  const t = cleanText(title, 300);
  if (t.length < 2 || t.length > 140 || GENERIC_TITLES.test(t) || GENERIC_SERVER_LABEL.test(t)
    || isCodeJunkTitle(t) || isRandomCodeTitle(t)) return '';
  return isWorkTitle(cleanWorkTitle(t)) ? t : '';
}

const OFFICIAL_AUTH_PATH_RE = /\/(?:login|logout|sign-?in|sign-?up|register|auth|oauth|password|admin|wp-admin|wp-login|cart|carrinho|checkout|captcha|recaptcha|hcaptcha|turnstile)(\/|$|\?)/i;
const SENSITIVE_QUERY_RE = /^(?:token|access_token|refresh_token|auth|authorization|password|passwd|secret|session|sessionid|sid|sig|signature|key|api_key|apikey|code|credential|credentials|jwt|bearer|utm_.*|fbclid|gclid|mc_cid|mc_eid)$/i;

/**
 * Página oficial do título/player para abrir no site: só URL pública,
 * sem login/captcha, sem token/segredo na query, sem arquivo de mídia
 * nem página interna de importação. O resto é descartado, não limpo
 * pela metade fingindo que é oficial.
 */
export function cleanOfficialPageUrl(raw?: string): string {
  const value = String(raw || '').trim();
  if (!value) return '';
  let url: URL;
  try { url = parsePublicUrl(value); } catch { return ''; }
  if (OFFICIAL_AUTH_PATH_RE.test(url.pathname)) return '';
  if (/\/pdf-import\//i.test(url.pathname)) return '';
  if (/\.(?:m3u8|mpd|mp4|webm|mov|mkv|avi|ts|jpg|jpeg|png|gif|webp|svg|css|js|mjs|json|xml|rss|atom|pdf|zip|mp3|srt|vtt)$/i.test(url.pathname)) return '';
  if (/(?:^|\/)(?:sitemap[^/]*|feed|rss)(?:\/|$)/i.test(url.pathname)) return '';
  for (const key of [...url.searchParams.keys()]) {
    if (SENSITIVE_QUERY_RE.test(key)) url.searchParams.delete(key);
  }
  url.hash = '';
  return url.toString();
}

// Player oficial protegido (login/DRM): nunca varrer nem extrair stream.
// Só página oficial titulada para abrir no site, se o título for público.
export function isProtectedOfficialHost(hostname: string): boolean {
  // Lista única dos oficiais protegidos (login/DRM/anúncio) fica em
  // officialSources.ts, junto do registro testado das Fontes de fora.
  return isProtectedOfficialRegistryHost(hostname);
}

function isProtectedRootUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return isProtectedOfficialHost(url.hostname) || AUTH_PATH_RE.test(url.pathname);
  } catch { return false; }
}

function officialSlugTitle(url: URL): string {
  const parts = url.pathname.split('/').filter(Boolean)
    .map((part) => { try { return decodeURIComponent(part); } catch { return part; } })
    .filter((part) => !/^(?:filme|filmes|serie|series|série|watch|assistir|video|videos|title|titulo|título|detail|detalhe|movie|movies|tv|show|shows|live|channel|canal|pt|br|en|es)$/i.test(part)
      && !/^[0-9a-f-]{16,}$/i.test(part) && !/^\d+$/.test(part));
  const slug = (parts[parts.length - 1] || '').replace(/[-_.+]+/g, ' ').trim();
  return usableTitle(slug);
}

function stripHtmlText(html: string): string {
  let text = String(html || '');
  // Fatia que começa/termina dentro de <script>/<style>: o código não
  // pode sobrar como título/contexto só porque a tag de abertura ficou
  // fora da fatia ao redor do link.
  text = text.replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/^[\s\S]*?<\/(?:script|style)>/i, ' ')
    .replace(/<(?:script|style)\b[\s\S]*$/i, ' ');
  return cleanText(text, 600);
}

function sanitizeContextText(raw: string, max = 600): string {
  const text = stripHtmlText(raw);
  if (!text) return '';
  if (!isCodeJunkTitle(text)) return text.slice(0, max);
  const chunks = text.split(/(?<=[.!?])\s+|\s{2,}|[;|]/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length >= 2 && chunk.length <= 220 && !isCodeJunkTitle(chunk));
  return chunks.join(' ').slice(0, max).trim();
}

// Título imediatamente antes do link/player: é assim que catálogos listam
// "Nome da obra" e logo abaixo o botão/link. Sem isso o vídeo entrava com
// nome genérico do arquivo e não vinculava à obra do catálogo.
function titleBeforeAt(html: string, index: number): string {
  const before = html.slice(Math.max(0, index - 5000), index);
  const headingMatches = [...before.matchAll(/<(?:h[1-6]|strong|b|p|li|td|figcaption|div|span)\b[^>]*>([\s\S]{0,700}?)<\/(?:h[1-6]|strong|b|p|li|td|figcaption|div|span)>/gi)]
    .map((m) => ({ title: stripHtmlText(m[1]), end: (m.index || 0) + m[0].length }))
    .filter(({ title }) => usableTitle(title));
  const lastHeading = headingMatches[headingMatches.length - 1];
  if (lastHeading) {
    // Título de outro item não vale: se outro link/player passou entre o
    // título e este candidato, o título era daquele item, não deste.
    const between = before.slice(lastHeading.end);
    if (/<(?:a|video|iframe|embed|object)\b/i.test(between)) return '';
    return lastHeading.title;
  }
  // Sem cabeçalho: só texto depois do último link/player anterior.
  // Título do item vizinho, antes do link dele, não é deste item.
  const lastLinkAt = Math.max(
    before.toLowerCase().lastIndexOf('</a>'),
    before.toLowerCase().lastIndexOf('</iframe>'),
    before.toLowerCase().lastIndexOf('</video>'),
    before.toLowerCase().lastIndexOf('</embed>'),
    before.toLowerCase().lastIndexOf('</object>'),
  );
  const segment = lastLinkAt >= 0 ? before.slice(lastLinkAt) : before;
  const text = stripHtmlText(segment).slice(-500);
  const parts = text.split(/(?<=[.!?])\s+|\s{2,}/).map((t) => t.trim()).filter((t) => usableTitle(t));
  return parts[parts.length - 1] || '';
}

function posterNearAt(html: string, index: number, base: string): string {
  const around = html.slice(Math.max(0, index - 3000), Math.min(html.length, index + 3000));
  const posters: Array<{ url: string; distance: number }> = [];
  for (const m of around.matchAll(/<(?:img|video)\b[^>]*>/gi)) {
    const raw = attr(m[0], 'poster') || attr(m[0], 'src') || attr(m[0], 'data-src') || attr(m[0], 'data-poster');
    const url = raw ? resolveUrl(raw, base) : null;
    if (!url || url.protocol !== 'https:' || VIDEO_EXT_RE.test(url.pathname)) continue;
    posters.push({ url: url.toString(), distance: Math.abs((m.index || 0) - Math.min(index, 3000)) });
  }
  return posters.sort((a, b) => a.distance - b.distance)[0]?.url || '';
}

export function extractVideoCandidates(
  html: string,
  pageUrl: string,
  inherited: { title?: string; posterUrl?: string; context?: string; refererUrl?: string; originUrl?: string; officialPageUrl?: string; serverIndex?: number } = {},
): VideoCandidate[] {
  const text = String(html || '');
  const base = baseHref(text, pageUrl);
  const meta = extractPageMeta(text, pageUrl);
  const out: VideoCandidate[] = [];
  const seen = new Map<string, VideoCandidate>();

  const push = (
    rawUrl: string,
    title: string,
    posterRaw: string,
    kind: VideoCandidateKind,
    force = false,
    context = '',
    atIndex = -1,
    needsProbe = false,
  ) => {
    if (out.length >= WEB_SOURCE_LIMITS.maxCandidatesPerPage) return;
    const url = resolveUrl(rawUrl, base);
    if (!url) return;
    // YouTube só pelo embed oficial na fonte YouTube; nunca vira
    // candidato de stream/proxy de site.
    if (isYouTubeHost(url.hostname)) return;
    if (hasNonVideoExtension(url.pathname)) return;
    const provenVideo = !needsProbe && (force || kind === 'video');
    if (!provenVideo && !needsProbe && !isVideoUrl(url)) return;
    if (needsProbe && !isLikelyVideoEndpoint(url)) return;
    // force só vem de type="video/..." declarado ou endpoint já provado;
    // tag <video>/<source> também é prova, mesmo endpoint sem extensão.
    try { parsePublicUrl(url.toString()); } catch { return; }
    const beforeTitle = atIndex >= 0 ? titleBeforeAt(text, atIndex) : '';
    const inheritedTitle = usableTitle(inherited.title || '');
    const fileTitleEarly = prettifyFileName(url);
    const chosenTitle = usableTitle(title) || usableTitle(beforeTitle)
      || inheritedTitle
      || (isWorkTitle(fileTitleEarly) ? fileTitleEarly : '');
    // Contexto isolado: só o título deste candidato. Contexto da página
    // e de itens vizinhos nunca empresta série/episódio/nome.
    void context;
    const cleanContext = sanitizeContextText(chosenTitle, 600);
    // Só filme/série: candidato sem título de obra (nem no título antes do
    // link, nem no nome do arquivo) é arquivo aleatório e fica fora.
    // og:video principal da página é a exceção: título vem da página.
    const fileTitle = fileTitleEarly;
    if (kind !== 'meta' && !isWorkTitle(chosenTitle) && !isWorkTitle(fileTitle)) return;
    const poster = posterRaw ? resolveUrl(posterRaw, base) : null;
    const posterUrl = (poster && poster.protocol === 'https:' ? poster.toString() : '')
      || (atIndex >= 0 ? posterNearAt(text, atIndex, base) : '')
      || inherited.posterUrl
      || (meta.posterUrl && chosenTitle && usableTitle(meta.title) === chosenTitle ? meta.posterUrl : '');
    const key = canonicalUrlKey(url);
    const existing = seen.get(key);
    if (existing) {
      if (provenVideo) { existing.provenVideo = true; existing.needsProbe = undefined; }
      if ((!usableTitle(existing.title) && chosenTitle)) existing.title = chosenTitle;
      if (!existing.posterUrl && posterUrl) existing.posterUrl = posterUrl;
      if (!existing.refererUrl && inherited.refererUrl) existing.refererUrl = inherited.refererUrl;
      if (!existing.originUrl && inherited.originUrl) existing.originUrl = inherited.originUrl;
      if (cleanContext && (!existing.context || isCodeJunkTitle(existing.context))) {
        existing.context = cleanContext;
      }
      if (!existing.officialPageUrl && inherited.officialPageUrl) {
        existing.officialPageUrl = cleanOfficialPageUrl(inherited.officialPageUrl) || undefined;
      }
      return;
    }
    const candidate: VideoCandidate = {
      url: url.toString(),
      title: chosenTitle,
      posterUrl,
      pageUrl,
      kind,
      context: cleanContext,
      provenVideo: provenVideo || undefined,
      needsProbe: needsProbe && !provenVideo ? true : undefined,
      officialPageUrl: cleanOfficialPageUrl(inherited.officialPageUrl || inherited.originUrl || pageUrl) || undefined,
      serverIndex: inherited.serverIndex,
      refererUrl: inherited.refererUrl || pageUrl,
      originUrl: inherited.originUrl || undefined,
    };
    seen.set(key, candidate);
    out.push(candidate);
  };

  // Meta/JSON-LD de player: vídeo principal da página.
  for (const m of text.matchAll(/<meta\b[^>]*>/gi)) {
    const key = (attr(m[0], 'property') || attr(m[0], 'name') || attr(m[0], 'itemprop')).toLowerCase();
    if (['og:video', 'og:video:url', 'og:video:secure_url', 'twitter:player:stream', 'contenturl'].includes(key)) {
      push(attr(m[0], 'content'), meta.title, meta.posterUrl, 'meta', false, meta.title, m.index || 0);
    }
  }

  // Tags de mídia/links/players, na ordem da página e com título vizinho.
  let lastVideoPoster = '';
  let lastVideoTitle = '';
  const tagRe = /<(video|source|a|iframe|embed|object|link|img|track|enclosure)\b[^>]*>(?:([\s\S]*?)<\/\1>)?/gi;
  for (const m of text.matchAll(tagRe)) {
    const tag = m[0];
    const name = m[1].toLowerCase();
    const inner = m[2] || '';
    const at = m.index || 0;
    const title = attr(tag, 'aria-label') || attr(tag, 'title') || attr(tag, 'alt');
    const type = attr(tag, 'type').toLowerCase();
    const typedVideo = type.startsWith('video/') || type.includes('mpegurl') || type.includes('dash+xml');
    if (name === 'video') {
      lastVideoPoster = attr(tag, 'poster') || attr(tag, 'data-poster');
      lastVideoTitle = title;
      const src = attr(tag, 'src') || attr(tag, 'data-src');
      if (src) push(src, title, lastVideoPoster, 'video', typedVideo, '', at);
    } else if (name === 'source') {
      const src = attr(tag, 'src') || attr(tag, 'data-src');
      if (src) push(src, title || lastVideoTitle, lastVideoPoster, 'video', typedVideo, '', at);
    } else if (name === 'a') {
      const href = attr(tag, 'href');
      if (!href) continue;
      const imgTag = /<img\b[^>]*>/i.exec(inner)?.[0] || '';
      const poster = imgTag ? attr(imgTag, 'src') || attr(imgTag, 'data-src') : '';
      const linkTitle = title || cleanText(inner) || (imgTag ? attr(imgTag, 'alt') : '');
      const resolved = resolveUrl(href, base);
      const strongLink = typedVideo || Boolean(resolved && isStrongVideoEndpoint(resolved)
        && /assistir|play|video|stream|download|baixar/i.test(`${linkTitle} ${href}`));
      const probableLink = Boolean(resolved && !strongLink && isLikelyVideoEndpoint(resolved));
      push(href, linkTitle, poster, 'link', strongLink, '', at, probableLink);
    } else if (name === 'iframe' || name === 'embed') {
      const src = attr(tag, 'src') || attr(tag, 'data-src');
      if (src) {
        const resolved = resolveUrl(src, base);
        push(src, title, '', 'iframe', typedVideo, '', at,
          Boolean(resolved && !typedVideo && isLikelyVideoEndpoint(resolved)));
      }
    } else if (name === 'object') {
      const data = attr(tag, 'data');
      if (data) {
        const resolved = resolveUrl(data, base);
        push(data, title, '', 'iframe', typedVideo, '', at,
          Boolean(resolved && !typedVideo && isLikelyVideoEndpoint(resolved)));
      }
    } else if (name === 'link' || name === 'enclosure') {
      const href = attr(tag, 'href') || attr(tag, 'url');
      if (href) push(href, title, '', 'link', typedVideo, '', at);
    } else if (name === 'img') {
      const src = attr(tag, 'src') || attr(tag, 'data-src');
      if (src && VIDEO_EXT_RE.test(src.split(/[?#]/)[0])) push(src, attr(tag, 'alt') || title, '', 'link', false, '', at);
    }
    // Qualquer atributo data-* pode guardar arquivo/manifesto/endpoint.
    for (const am of tag.matchAll(/\b(data-[a-z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const value = decodeHtmlEntities(am[2] ?? am[3] ?? '').trim();
      if (!value) continue;
      const resolved = resolveUrl(value, base);
      if (!resolved) continue;
      const attrName = am[1].toLowerCase();
      const playerAttr = /(video|file|stream|hls|dash|manifest|source|play|media)/.test(attrName);
      const force = typedVideo || (playerAttr && isStrongVideoEndpoint(resolved));
      const probable = playerAttr && !force && isLikelyVideoEndpoint(resolved);
      if (isVideoUrl(resolved) || force || probable) {
        push(value, title, attr(tag, 'poster') || attr(tag, 'data-poster'), 'raw', force, '', at, probable);
      }
    }
    const srcset = attr(tag, 'srcset');
    if (srcset) {
      for (const part of srcset.split(',')) {
        const value = part.trim().split(/\s+/)[0];
        if (value) push(value, title, '', 'raw', typedVideo, '', at);
      }
    }
  }

  // data-* em qualquer elemento (div/button/section de catálogo), não
  // só nas tags de mídia: é onde muito player guarda o endpoint.
  for (const m of text.matchAll(/<[a-z][a-z0-9-]*\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/\bdata-/i.test(tag)) continue;
    const at = m.index || 0;
    const title = attr(tag, 'aria-label') || attr(tag, 'title') || attr(tag, 'alt') || attr(tag, 'data-title');
    for (const am of tag.matchAll(/\b(data-[a-z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const value = decodeHtmlEntities(am[2] ?? am[3] ?? '').trim();
      if (!value) continue;
      const resolved = resolveUrl(value, base);
      if (!resolved) continue;
      const attrName = am[1].toLowerCase();
      const playerAttr = /(video|file|stream|hls|dash|manifest|source|play|media)/.test(attrName);
      const force = playerAttr && isStrongVideoEndpoint(resolved);
      const probable = playerAttr && !force && isLikelyVideoEndpoint(resolved);
      if (isVideoUrl(resolved) || force || probable) {
        push(value, title, attr(tag, 'poster') || attr(tag, 'data-poster'), 'raw', force, '', at, probable);
      }
    }
  }

  // JSON/scripts/feeds/texto cru: URLs escapadas, relativas e absolutas,
  // incluindo DASH e endpoints nomeados de player sem extensão.
  const unescaped = decodeHtmlEntities(text)
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u003d/gi, '=')
    .replace(/\\"/g, '"');
  const nearby = (index: number, length: number) => {
    const rawBefore = unescaped.slice(Math.max(0, index - 900), index);
    const rawAfter = unescaped.slice(index + length, index + length + 700);
    // Mesmo objeto/entrada só: título do item anterior/seguinte em
    // JSON/XML com vários itens não vaza para este vídeo.
    const beforeBoundary = Math.max(
      rawBefore.lastIndexOf('},{'), rawBefore.lastIndexOf('}, {'),
      rawBefore.toLowerCase().lastIndexOf('</url>'),
      rawBefore.toLowerCase().lastIndexOf('</item>'),
      rawBefore.toLowerCase().lastIndexOf('</entry>'),
    );
    const before = beforeBoundary >= 0 ? rawBefore.slice(beforeBoundary) : rawBefore;
    const afterBoundary = [rawAfter.indexOf('},{'), rawAfter.indexOf('}, {'),
      rawAfter.toLowerCase().indexOf('</url>'), rawAfter.toLowerCase().indexOf('</item>'),
      rawAfter.toLowerCase().indexOf('</entry>')]
      .filter((n) => n >= 0).sort((a, b) => a - b)[0];
    const after = afterBoundary === undefined ? rawAfter : rawAfter.slice(0, afterBoundary);
    const titleMatch = [...before.matchAll(/"(?:title|name|titulo|episodeTitle|fileName|filename)"\s*:\s*"([^"]{2,220})"/gi)].pop()
      || [...after.matchAll(/"(?:title|name|titulo|episodeTitle|fileName|filename)"\s*:\s*"([^"]{2,220})"/gi)][0];
    const posterMatch = [...before.matchAll(/"(?:poster|thumbnail|image|thumb|cover)"\s*:\s*"([^"]+)"/gi)].pop()
      || [...after.matchAll(/"(?:poster|thumbnail|image|thumb|cover)"\s*:\s*"([^"]+)"/gi)][0];
    const xmlTitleMatch = [...before.matchAll(/<(?:video:)?title>\s*([^<]{2,220})\s*<\/(?:video:)?title>/gi)].pop()
      || [...after.matchAll(/<(?:video:)?title>\s*([^<]{2,220})\s*<\/(?:video:)?title>/gi)][0];
    const xmlPosterMatch = [...before.matchAll(/<(?:video:)?thumbnail_loc>\s*([^<\s]+)\s*<\/(?:video:)?thumbnail_loc>/gi)].pop()
      || [...after.matchAll(/<(?:video:)?thumbnail_loc>\s*([^<\s]+)\s*<\/(?:video:)?thumbnail_loc>/gi)][0];
    const nearTitle = usableTitle(titleMatch?.[1] || '') || usableTitle(xmlTitleMatch?.[1] || '')
      || titleBeforeAt(text, Math.min(index, text.length));
    return {
      title: nearTitle,
      poster: posterMatch?.[1] || xmlPosterMatch?.[1] || '',
      context: nearTitle,
    };
  };
  const rawRe = new RegExp(
    `(?:https?:\\/\\/[^\\s"'<>\\\\]+?|\\/\\/[^\\s"'<>\\\\]+?|\\/[^\\s"'<>\\\\]+?|[\\w][\\w\\-./~%]*?)\\.(?:${VIDEO_EXT_PATTERN})(?:\\?[^\\s"'<>\\\\]*)?`,
    'gi',
  );
  for (const m of unescaped.matchAll(rawRe)) {
    let raw = m[0].replace(/[),.;]+$/, '');
    if (raw.startsWith('//')) raw = `https:${raw}`;
    const near = nearby(m.index || 0, m[0].length);
    push(raw, near.title, near.poster, 'raw', false, near.context, Math.min(m.index || 0, text.length));
    if (out.length >= WEB_SOURCE_LIMITS.maxCandidatesPerPage) break;
  }
  // Chaves de player (JW/Video.js/Plyr/Clappr/Shaka/dash.js/JSON-LD/API):
  // file/sources/src/manifestUri/contentUrl/embedUrl, mesmo sem extensão.
  const keyedRe = /"(file|src|url|source|manifest|manifestUri|manifestUrl|stream|streamUrl|videoUrl|playUrl|contentUrl|embedUrl|hls|dash)"\s*:\s*"([^"]{4,8192})"/gi;
  for (const m of unescaped.matchAll(keyedRe)) {
    const raw = m[2].replace(/[),.;]+$/, '');
    const resolved = resolveUrl(raw.startsWith('//') ? `https:${raw}` : raw, base);
    if (!resolved || (!isVideoUrl(resolved) && !isLikelyVideoEndpoint(resolved))) continue;
    const near = nearby(m.index || 0, m[0].length);
    const strongKey = /^(?:file|manifest|manifestUri|manifestUrl|stream|streamUrl|videoUrl|playUrl|contentUrl|hls|dash)$/i.test(m[1]);
    const probable = !strongKey && !isStrongVideoEndpoint(resolved);
    push(resolved.toString(), near.title, near.poster, 'raw', !probable, near.context, Math.min(m.index || 0, text.length), probable);
  }
  // Atribuições JS comuns: source = "...", file: '...', manifestUri = `...`.
  const assignedRe = /(?:\b(?:var|let|const)\s+|\bwindow\.|[{,]\s*)(?:file|source|src|manifestUri|manifestUrl|streamUrl|videoUrl|playUrl|hlsUrl|dashUrl)\s*[:=]\s*["'`]([^"'`]{4,8192})["'`]/gi;
  for (const m of unescaped.matchAll(assignedRe)) {
    const resolved = resolveUrl(m[1].startsWith('//') ? `https:${m[1]}` : m[1], base);
    if (!resolved || (!isVideoUrl(resolved) && !isLikelyVideoEndpoint(resolved))) continue;
    const near = nearby(m.index || 0, m[0].length);
    push(resolved.toString(), near.title, near.poster, 'raw', true, near.context, Math.min(m.index || 0, text.length));
  }
  // Video sitemap/feed: content_loc é arquivo; player_loc é página do player
  // (entra no crawl por extractPlayerLinks, não como arquivo falso).
  for (const m of unescaped.matchAll(/<(?:video:)?content_loc>\s*([^<\s]+)\s*<\/(?:video:)?content_loc>/gi)) {
    const near = nearby(m.index || 0, m[0].length);
    push(decodeHtmlEntities(m[1]), near.title, near.poster, 'raw', true, near.context, Math.min(m.index || 0, text.length));
  }

  // Setup de player: JW/Video.js/Plyr/Clappr/Shaka/dash.js/hls.js e
  // atribuição direta, inclusive endpoint sem extensão.
  const setupRe = /(?:loadSource|\.load|\.src|initialize|setup|source)\s*\(\s*(?:\{[^}]{0,500}?(?:file|src|source|manifestUri|manifestUrl|streamUrl|videoUrl|playUrl)\s*:\s*)?["'`]([^"'`]{4,8192})["'`]/gi;
  for (const m of unescaped.matchAll(setupRe)) {
    const resolved = resolveUrl(m[1].startsWith('//') ? `https:${m[1]}` : m[1], base);
    if (!resolved || (!isVideoUrl(resolved) && !isLikelyVideoEndpoint(resolved))) continue;
    const near = nearby(m.index || 0, m[0].length);
    push(resolved.toString(), near.title, near.poster, 'raw', true, near.context, Math.min(m.index || 0, text.length));
  }
  const dotSrcRe = /\b(?:video|player|media|element|el)\s*\.\s*src\s*=\s*["'`]([^"'`]{4,8192})["'`]/gi;
  for (const m of unescaped.matchAll(dotSrcRe)) {
    const resolved = resolveUrl(m[1].startsWith('//') ? `https:${m[1]}` : m[1], base);
    if (!resolved || (!isVideoUrl(resolved) && !isLikelyVideoEndpoint(resolved))) continue;
    const near = nearby(m.index || 0, m[0].length);
    push(resolved.toString(), near.title, near.poster, 'raw', true, near.context, Math.min(m.index || 0, text.length));
  }

  // Players que escondem o arquivo em base64/atob ou texto codificado.
  const decodedVideoRe = new RegExp(
    `(?:https?:\\/\\/[^\\s"'<>\\\\]+?|\\/\\/[^\\s"'<>\\\\]+?|\\/[^\\s"'<>\\\\]+?)\\.(?:${VIDEO_EXT_PATTERN})(?:\\?[^\\s"'<>\\\\]*)?`,
    'gi',
  );
  for (const m of unescaped.matchAll(/(?:atob|decodeURIComponent|unescape)\s*\(\s*["']([A-Za-z0-9+/=_%-]{24,})["']\s*\)/g)) {
    const encoded = m[1];
    const attempts: string[] = [];
    try { attempts.push(decodeURIComponent(encoded)); } catch { /* segue */ }
    try { attempts.push(Buffer.from(encoded.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); } catch { /* segue */ }
    for (const decoded of attempts) {
      for (const found of decoded.matchAll(decodedVideoRe)) {
        push(found[0].startsWith('//') ? `https:${found[0]}` : found[0], meta.title, meta.posterUrl, 'raw', false, meta.title, m.index || 0);
      }
    }
  }
  for (const m of unescaped.matchAll(/["']([A-Za-z0-9+/]{32,}={0,2})["']/g)) {
    try {
      const decoded = Buffer.from(m[1], 'base64').toString('utf8');
      if (!new RegExp(`\\.(?:${VIDEO_EXT_PATTERN})(\\?|$)`, 'i').test(decoded)) continue;
      for (const found of decoded.matchAll(decodedVideoRe)) {
        push(found[0].startsWith('//') ? `https:${found[0]}` : found[0], meta.title, meta.posterUrl, 'raw', false, meta.title, m.index || 0);
      }
    } catch { /* nao era base64 de video */ }
  }

  if (out.length === 1 && !out[0].posterUrl && meta.posterUrl) out[0].posterUrl = meta.posterUrl;
  if (out.length === 1 && !out[0].title && meta.title) out[0].title = usableTitle(meta.title);
  return out;
}

const SKIP_PATH_RE =
  /\/(login|logout|sign-?in|sign-?up|register|admin|wp-admin|wp-login|cart|carrinho|checkout)(\/|$|\?)/i;
const SKIP_EXT_RE = /\.(jpg|jpeg|png|gif|webp|svg|ico|bmp|avif|heic|css|js|json|zip|rar|7z|tar|gz|iso|img|bin|exe|msi|dmg|apk|mp3|ogg|wav|flac|aac|m4a|opus|srt|vtt|ass|txt|docx?|xlsx?|pptx?|epub|woff2?|ttf|eot|swf)$/i;
const LINK_HINT_RE =
  /(filme|serie|série|episodio|episódio|video|vídeo|assistir|watch|temporada|season|episode|categoria|catalogo|catálogo|genero|gênero|pagina|página|page|novela|anime|dublado|legendado)/i;

function sameSite(a: URL, b: URL): boolean {
  const norm = (h: string) => h.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  return norm(a.hostname) === norm(b.hostname);
}

/** Links internos que vale a pena visitar, melhores primeiro. */
export function extractInternalLinks(html: string, pageUrl: string, rootUrl: string): string[] {
  const text = String(html || '');
  const base = baseHref(text, pageUrl);
  const root = resolveUrl(rootUrl, rootUrl);
  if (!root) return [];
  const scored = new Map<string, number>();
  const consider = (raw: string, label: string, bonus: number) => {
    const url = resolveUrl(raw, base);
    if (!url || !sameSite(url, root)) return;
    if (isVideoUrl(url) || SKIP_EXT_RE.test(url.pathname) || SKIP_PATH_RE.test(url.pathname)) return;
    try { parsePublicUrl(url.toString()); } catch { return; }
    let score = bonus;
    if (/\.pdf$/i.test(url.pathname)) score += 14; // catálogo em PDF é fonte
    if (LINK_HINT_RE.test(`${url.pathname} ${label}`)) score += 10;
    if (/\/(filme|serie|episodio|video|assistir|watch|title|titulo)\b/i.test(url.pathname)) score += 6;
    if (/[?&](page|pagina|p)=\d+/i.test(url.search) || /\/(page|pagina)\/\d+/i.test(url.pathname)) score += 4;
    if (/\b(próxima|proxima|seguinte|next|ver mais|carregar mais)\b/i.test(label)) score += 8;
    if (url.pathname === '/' || url.pathname === root.pathname) score -= 20;
    const key = canonicalUrlKey(url);
    if (!scored.has(key) || scored.get(key)! < score) scored.set(key, score);
  };
  for (const m of text.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = attr(m[0], 'href');
    if (href) consider(href, `${attr(m[0], 'title')} ${cleanText(m[1] || '', 80)}`, 0);
  }
  const unescaped = decodeHtmlEntities(text).replace(/\\\//g, '/').replace(/\\u0026/gi, '&');
  for (const m of unescaped.matchAll(/https?:\/\/[^\s"'<>\\]+/gi)) {
    consider(m[0].replace(/[),.;]+$/, ''), '', 1);
  }
  for (const m of unescaped.matchAll(/["'](\/(?:filme|filmes|serie|series|episodio|episodios|video|videos|assistir|watch|player|embed|catalogo|categoria|anime|novela)[^"'\s<>]*)["']/gi)) {
    consider(m[1], '', 3);
  }
  // Iframe de pagina interna (player embutido do proprio site): visita tambem.
  for (const m of text.matchAll(/<iframe\b[^>]*>/gi)) {
    const src = attr(m[0], 'src') || attr(m[0], 'data-src');
    if (src) consider(src, 'player video', 8);
  }
  // Paginação/feed/sitemap/API declarados e links em JSON/XML/script.
  for (const m of text.matchAll(/<link\b[^>]*>/gi)) {
    const rel = attr(m[0], 'rel').toLowerCase();
    const href = attr(m[0], 'href');
    if (href && /(next|prev|alternate|sitemap)/.test(rel)) consider(href, rel, 7);
  }
  for (const m of text.matchAll(/<(?:link|guid|loc|video:player_loc|player_loc)>\s*([^<\s]+)\s*<\/(?:link|guid|loc|video:player_loc|player_loc)>/gi)) {
    consider(decodeHtmlEntities(m[1]), 'feed video', 6);
  }
  for (const m of unescaped.matchAll(/"(?:url|link|href|page|permalink|player|embed|watch)"\s*:\s*"([^"]{2,8192})"/gi)) {
    consider(m[1], 'video', 3);
  }
  for (const m of text.matchAll(/\bdata-(?:url|href|link|page|player|embed|watch)\s*=\s*["']([^"']+)["']/gi)) {
    consider(m[1], 'video player', 5);
  }
  return [...scored.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, WEB_SOURCE_LIMITS.maxLinksPerPage)
    .map(([url]) => url);
}


/** Qualquer link de página/post/comentário: externo também é seguido
 * (encurtador, outro site, documento), menos login/social/arquivo morto.
 * Drive/vídeo direto já viram item; aqui é a página que guarda o link. */
export function extractAnyPageLinks(html: string, pageUrl: string): string[] {
  const text = decodeHtmlEntities(String(html || '')).replace(/\\\//g, '/').replace(/\\u0026/gi, '&');
  const base = baseHref(text, pageUrl);
  const scored = new Map<string, number>();
  const consider = (raw: string, label = '') => {
    const url = resolveUrl(String(raw || '').replace(/[),.;]+$/, ''), base);
    if (!url) return;
    try { parsePublicUrl(url.toString()); } catch { return; }
    if (isGoogleDriveHost(url.hostname) || isVideoUrl(url)) return;
    if (SKIP_EXT_RE.test(url.pathname) && !/\.pdf$/i.test(url.pathname)) return;
    if (SKIP_PATH_RE.test(url.pathname) || AUTH_PATH_RE.test(url.pathname)) return;
    if (/(^|\.)(facebook|instagram|twitter|x|tiktok|whatsapp|telegram|t\.me|youtube|youtu\.be|google|gstatic|googleapis|doubleclick|googlesyndication)\./i.test(url.hostname)) return;
    let score = 0;
    if (/\.pdf$/i.test(url.pathname)) score += 30;
    if (LINK_HINT_RE.test(`${url.hostname}${url.pathname} ${label}`)) score += 18;
    if (PLAYER_HINT_RE.test(`${url.hostname}${url.pathname}`)) score += 16;
    if (/download|baixar|drive|link|assistir|filme|serie|episodio/i.test(label)) score += 14;
    const key = canonicalUrlKey(url);
    if (!scored.has(key) || scored.get(key)! < score) scored.set(key, score);
  };
  for (const m of text.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = attr(m[0], 'href');
    if (href) consider(href, `${attr(m[0], 'title')} ${cleanText(m[1] || '', 100)}`);
  }
  for (const m of text.matchAll(/https?:\/\/[^\s"'<>\\]+/gi)) consider(m[0]);
  for (const m of text.matchAll(/\b(?:href|src|data-url|data-link|data-href)\s*=\s*["']([^"']+)["']/gi)) consider(m[1]);
  for (const m of text.matchAll(/"(?:url|link|href|permalink|content|rendered)"\s*:\s*"([^"]{2,8192})"/gi)) {
    for (const u of m[1].matchAll(/https?:\/\/[^\s"'<>\\]+/gi)) consider(u[0]);
    consider(m[1]);
  }
  return [...scored.entries()].sort((a,b)=>b[1]-a[1]).slice(0, 160).map(([url])=>url);
}

const PLAYER_HINT_RE = /(player|embed|stream|watch|video|assistir|dood|streamtape|filemoon|vidhide|voe|mixdrop|upstream|fembed|uqload|supervideo|vudeo|playtube|dailymotion|vimeo|youtube)/i;
const PLAYER_SKIP_RE = /(recaptcha|hcaptcha|turnstile)/i;

const AUTH_PATH_RE = /\/(login|logout|sign-?in|sign-?up|register|auth|oauth|password|admin|wp-admin|wp-login|cart|carrinho|checkout|captcha)(\/|$|\?)/i;

function endpointTemplates(text: string): string[] {
  const out = new Set<string>();
  const unescaped = decodeHtmlEntities(text).replace(/\\\//g, '/').replace(/\\u0026/g, '&');
  for (const m of unescaped.matchAll(/["'`]([^"'`\s]{4,8192})["'`]/g)) {
    const value = m[1];
    if (!/(api|player|embed|server|servidor|source|stream|watch|video)/i.test(value)) continue;
    if (/(\{[^}]+\}|\$\{[^}]+\}|:[a-z_]+|%s|\+\s*[A-Za-z_$][\w$]*\s*\+)/.test(value)) out.add(value);
    else if (/^\/?(?:api\/)?(?:player|embed|server|servidor|source|stream|watch)\/?$/i.test(value)) out.add(value);
  }
  return [...out];
}

function urlFromServerValue(rawValue: string, text: string, base: string): string {
  const value = decodeHtmlEntities(String(rawValue || '')).trim();
  if (!value) return '';
  const direct = resolveUrl(value.startsWith('//') ? `https:${value}` : value, base);
  if (direct && (/^https?:\/\//i.test(value) || value.startsWith('/') || value.includes('/'))) {
    try { parsePublicUrl(direct.toString()); return direct.toString(); } catch { return ''; }
  }
  // Botão só com id do servidor: usa o molde público declarado na página.
  for (const template of endpointTemplates(text)) {
    const filled = template
      .replace(/\{[^}]+\}|\$\{[^}]+\}|:[a-z_]+|%s/i, encodeURIComponent(value))
      .replace(/["'`]\s*\+\s*[A-Za-z_$][\w$]*\s*\+\s*["'`]/g, encodeURIComponent(value));
    const candidate = filled.endsWith('/') ? `${filled}${encodeURIComponent(value)}` : filled;
    const resolved = resolveUrl(candidate.startsWith('//') ? `https:${candidate}` : candidate, base);
    if (!resolved) continue;
    try { parsePublicUrl(resolved.toString()); return resolved.toString(); } catch { /* próximo molde */ }
  }
  return '';
}

/**
 * Players/servidores externos com o nome da obra junto: iframe, embed,
 * data-server/data-embed/data-id, onclick de servidor, opção de select,
 * JSON embedUrl/playerUrl e player_loc. O título antes do player viaja
 * com ele, então o stream do servidor externo vincula no catálogo pelo
 * nome limpo em vez de virar nome aleatório.
 */
export function extractPlayerContexts(html: string, pageUrl: string): PlayerContext[] {
  const text = String(html || '');
  const base = baseHref(text, pageUrl);
  const meta = extractPageMeta(text, pageUrl);
  const out = new Map<string, { context: PlayerContext; score: number }>();
  const consider = (raw: string, bonus: number, at = -1, rawTitle = '', rawPoster = '', label = '') => {
    const url = resolveUrl(String(raw || '').startsWith('//') ? `https:${raw}` : raw, base);
    if (!url || isYouTubeHost(url.hostname) || isVideoUrl(url) || PLAYER_SKIP_RE.test(url.hostname) || AUTH_PATH_RE.test(url.pathname)) return;
    try { parsePublicUrl(url.toString()); } catch { return; }
    // "Servidor 1/2" é rótulo da opção, não título: o nome é o título
    // antes do player (ou o da página do título).
    const title = usableTitle(rawTitle)
      || (at >= 0 ? titleBeforeAt(text, at) : '')
      || usableTitle(meta.title);
    const serverMatch = /\b(?:servidor|server|op[cç][aã]o|option)\s*[-–—:#]?\s*(\d{1,3})\b/i
      .exec(`${label} ${rawTitle}`);
    const serverIndex = serverMatch ? Number.parseInt(serverMatch[1], 10) : undefined;
    const posterUrl = rawPoster
      ? (resolveUrl(rawPoster, base)?.toString() || '')
      : (at >= 0 ? posterNearAt(text, at, base) : '')
        || (title && usableTitle(meta.title) === title ? meta.posterUrl : '');
    const score = bonus + (PLAYER_HINT_RE.test(`${url.hostname}${url.pathname}`) ? 10 : 0)
      + (title ? 6 : 0) + (serverIndex ? 4 : 0);
    const key = canonicalUrlKey(url);
    const previous = out.get(key);
    const context: PlayerContext = {
      url: url.toString(),
      title: title || previous?.context.title || '',
      posterUrl: posterUrl || previous?.context.posterUrl || '',
      context: sanitizeContextText(title || previous?.context.title || '', 600),
      refererUrl: pageUrl,
      serverIndex: serverIndex ?? previous?.context.serverIndex,
      officialPageUrl: cleanOfficialPageUrl(pageUrl) || undefined,
    };
    if (!previous || score > previous.score || (!previous.context.title && title)) {
      out.set(key, { context, score: Math.max(score, previous?.score || 0) });
    }
  };

  for (const m of text.matchAll(/<(?:iframe|embed|object)\b[^>]*>/gi)) {
    const src = attr(m[0], 'src') || attr(m[0], 'data-src') || attr(m[0], 'data');
    if (src) consider(src, 30, m.index || 0, attr(m[0], 'title') || attr(m[0], 'aria-label'));
  }
  for (const m of text.matchAll(/<[a-z][a-z0-9-]*\b[^>]*>/gi)) {
    const tag = m[0];
    const at = m.index || 0;
    const tagTitle = attr(tag, 'data-title') || attr(tag, 'title') || attr(tag, 'aria-label');
    for (const am of tag.matchAll(/\b(data-(?:server|embed|player|source|stream|watch|video|id|video-id|file-id|url|link|href|embed-url|player-url|server-url))\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const value = decodeHtmlEntities(am[2] ?? am[3] ?? '').trim();
      if (!value) continue;
      const genericAttr = /^data-(?:url|link|href)$/i.test(am[1]);
      if (genericAttr && !PLAYER_HINT_RE.test(value)
        && !/\b(?:servidor|server|op[cç][aã]o|option)\b/i.test(tagTitle)) continue;
      const url = urlFromServerValue(value, text, base);
      if (url) consider(url, 26, at, tagTitle, attr(tag, 'data-poster') || attr(tag, 'poster'), tagTitle);
    }
    const onclick = attr(tag, 'onclick');
    if (onclick && /(loadPlayer|openServer|changeServer|selectServer|setServer|switchServer|playServer|servidor|playVideo|openPlayer|location\.href)/i.test(onclick)) {
      for (const arg of onclick.matchAll(/["']([^"']{2,8192})["']/g)) {
        const url = urlFromServerValue(arg[1], text, base);
        if (url) consider(url, 25, at, tagTitle, '', tagTitle);
      }
    }
  }
  for (const m of text.matchAll(/<option\b[^>]*>([\s\S]*?)<\/option>/gi)) {
    const value = attr(m[0], 'value') || attr(m[0], 'data-server') || attr(m[0], 'data-embed');
    if (!value) continue;
    const label = cleanText(m[1] || '');
    const url = urlFromServerValue(value, text, base);
    if (url && (PLAYER_HINT_RE.test(url) || GENERIC_SERVER_LABEL.test(label))) {
      consider(url, 22, m.index || 0, label, '', label);
    }
  }
  // Botão/link "Servidor 1/2" com o player no href/data-*: opção de
  // servidor na ordem da página, título é o de antes do player.
  for (const m of text.matchAll(/<(a|button|li|div|span)\b[^>]*>([\s\S]{0,300}?)<\/\1>/gi)) {
    const label = cleanText(m[2] || '');
    if (!/\b(?:servidor|server|op[cç][aã]o|option)\s*[-–—:#]?\s*\d+\b/i.test(label)) continue;
    const tag = /^<[^>]+>/.exec(m[0])?.[0] || '';
    const value = attr(tag, 'href') || attr(tag, 'data-url') || attr(tag, 'data-link')
      || attr(tag, 'data-server') || attr(tag, 'data-embed') || attr(tag, 'data-player')
      || attr(tag, 'value');
    if (!value) continue;
    const url = urlFromServerValue(value, text, base);
    if (url) consider(url, 24, m.index || 0, label, attr(tag, 'data-poster') || '', label);
  }
  for (const m of text.matchAll(/<(?:video:)?player_loc>\s*([^<\s]+)\s*<\/(?:video:)?player_loc>/gi)) {
    consider(decodeHtmlEntities(m[1]), 28, m.index || 0);
  }
  const unescaped = decodeHtmlEntities(text).replace(/\\\//g, '/').replace(/\\u0026/g, '&');
  for (const m of unescaped.matchAll(/"(?:embedUrl|player|playerUrl|iframe|watchUrl|serverUrl|sourceUrl)"\s*:\s*"([^"]{4,8192})"/gi)) {
    const rawBefore = unescaped.slice(Math.max(0, (m.index || 0) - 700), m.index || 0);
    const boundary = Math.max(rawBefore.lastIndexOf('},{'), rawBefore.lastIndexOf('}, {'));
    const before = boundary >= 0 ? rawBefore.slice(boundary) : rawBefore;
    const jsonTitle = [...before.matchAll(/"(?:title|name|titulo)"\s*:\s*"([^"]{2,220})"/gi)].pop()?.[1] || '';
    consider(m[1], 24, Math.min(m.index || 0, text.length), jsonTitle);
  }
  for (const m of unescaped.matchAll(/https?:\/\/[^\s"'<>\\]+/gi)) {
    const raw = m[0].replace(/[),.;]+$/, '');
    if (PLAYER_HINT_RE.test(raw) && !/\.(jpg|jpeg|png|gif|webp|svg|css)(\?|$)/i.test(raw)) {
      consider(raw, 8, Math.min(m.index || 0, text.length));
    }
  }
  return [...out.values()]
    .sort((a, b) => b.score - a.score
      || (a.context.serverIndex ?? 999) - (b.context.serverIndex ?? 999))
    .map((entry) => entry.context);
}

/** Players externos embutidos: na busca funda a pagina do player e visitada. */
export function extractPlayerLinks(html: string, pageUrl: string): string[] {
  return extractPlayerContexts(html, pageUrl).map((entry) => entry.url);
}

function literalObjectBody(raw: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  let found = false;
  for (const m of raw.matchAll(/["']?([A-Za-z_$][\w$-]*)["']?\s*:\s*(?:"([^"]*)"|'([^']*)'|(-?\d+(?:\.\d+)?)|(true|false))/g)) {
    const key = m[1];
    if (/(password|passwd|token|secret|captcha|auth|credential)/i.test(key)) return null;
    out[key] = m[2] ?? m[3] ?? m[4] ?? m[5] ?? '';
    found = true;
  }
  return found ? out : null;
}

/**
 * API pública do player declarada na página: fetch/axios/XHR/jQuery e
 * formulário de servidor, só com valores literais. Sem login, sem
 * segredo, sem token: caminho de auth/senha/captcha nunca é chamado.
 */
export function extractPlayerApiCalls(html: string, pageUrl: string): PlayerApiCall[] {
  const text = String(html || '');
  const base = baseHref(text, pageUrl);
  const meta = extractPageMeta(text, pageUrl);
  const unescaped = decodeHtmlEntities(text).replace(/\\\//g, '/').replace(/\\u0026/g, '&').replace(/\\"/g, '"');
  const out = new Map<string, PlayerApiCall>();
  const consider = (
    rawUrl: string,
    method: 'GET' | 'POST',
    body: string | undefined,
    contentType: string | undefined,
    at: number,
  ) => {
    const url = resolveUrl(rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl, base);
    if (!url || AUTH_PATH_RE.test(url.pathname)) return;
    try { parsePublicUrl(url.toString()); } catch { return; }
    const around = unescaped.slice(Math.max(0, at - 350), at + 500);
    const hint = PLAYER_HINT_RE.test(`${url.hostname}${url.pathname}${url.search}`)
      || /(api|server|servidor|source|stream|embed|watch)/i.test(`${url.pathname}${url.search}`)
      || /(player|video|server|servidor|source|stream|embed)/i.test(around);
    if (!hint) return;
    if (body && /(password|passwd|token|secret|captcha|credential)/i.test(body)) return;
    const title = (at >= 0 ? titleBeforeAt(text, Math.min(at, text.length)) : '') || usableTitle(meta.title);
    const key = `${method}:${url.toString()}:${body || ''}`;
    if (!out.has(key)) {
      out.set(key, {
        url: url.toString(), method, body, contentType,
        title, posterUrl: title && usableTitle(meta.title) === title ? meta.posterUrl : '',
        context: sanitizeContextText(title, 600),
        refererUrl: pageUrl,
      });
    }
  };

  const callRe = /\b(fetch|axios\.(?:get|post)|jQuery\.(?:get|post)|\$\.(?:get|post|ajax))\s*\(\s*(?:["'`]([^"'`]{2,8192})["'`](?:\s*,\s*(\{[\s\S]{0,1600}?\}))?|(\{[\s\S]{0,1600}?\}))/gi;
  for (const m of unescaped.matchAll(callRe)) {
    const fn = m[1].toLowerCase();
    const options = m[3] || m[4] || '';
    const rawUrl = m[2] || /url\s*:\s*["'`]([^"'`]+)["'`]/i.exec(options)?.[1] || '';
    if (!rawUrl) continue;
    const method = /\.post$/.test(fn) || /method\s*:\s*["'`]post["'`]/i.test(options)
      || /type\s*:\s*["'`]post["'`]/i.test(options) ? 'POST' : 'GET';
    let body: string | undefined;
    let contentType: string | undefined;
    const bodyRaw = /body\s*:\s*JSON\.stringify\s*\(\s*(\{[\s\S]*?\})\s*\)/i.exec(options)?.[1]
      || /data\s*:\s*(\{[\s\S]*?\})/i.exec(options)?.[1]
      || (method === 'POST' && m[3] ? m[3] : '');
    if (method === 'POST' && bodyRaw) {
      const literal = literalObjectBody(bodyRaw);
      if (literal) {
        body = JSON.stringify(literal);
        contentType = 'application/json';
      }
    }
    consider(rawUrl, method, body, contentType, m.index || 0);
  }
  for (const m of unescaped.matchAll(/\.open\s*\(\s*["'`](GET|POST)["'`]\s*,\s*["'`]([^"'`]{2,8192})["'`]/gi)) {
    consider(m[2], m[1].toUpperCase() as 'GET' | 'POST', undefined, undefined, m.index || 0);
  }
  for (const m of text.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/gi)) {
    const formTag = /^<form\b[^>]*>/i.exec(m[0])?.[0] || '';
    const action = attr(formTag, 'action');
    if (!action || /password/i.test(m[1])) continue;
    if (!/(player|server|servidor|source|stream|embed|watch|video|api)/i.test(`${action} ${m[1].slice(0, 500)}`)) continue;
    const method = attr(formTag, 'method').toUpperCase() === 'POST' ? 'POST' : 'GET';
    const fields = new URLSearchParams();
    for (const input of m[1].matchAll(/<input\b[^>]*>/gi)) {
      const name = attr(input[0], 'name');
      const value = attr(input[0], 'value');
      if (!name || /(password|token|secret|captcha)/i.test(name)) continue;
      fields.set(name, value);
    }
    const resolved = resolveUrl(action, base);
    if (!resolved) continue;
    if (method === 'GET') {
      for (const [key, value] of fields) resolved.searchParams.set(key, value);
      consider(resolved.toString(), 'GET', undefined, undefined, m.index || 0);
    } else {
      consider(resolved.toString(), 'POST', fields.toString(),
        'application/x-www-form-urlencoded', m.index || 0);
    }
  }
  return [...out.values()].slice(0, 12);
}

/** Scripts e feeds declarados na pagina, para a busca funda. */
export function extractDeepResources(html: string, pageUrl: string): { scripts: string[]; feeds: string[] } {
  const text = String(html || '');
  const base = baseHref(text, pageUrl);
  const scripts = new Set<string>();
  const feeds = new Set<string>();
  for (const m of text.matchAll(/<script\b[^>]*>/gi)) {
    const src = attr(m[0], 'src');
    const url = src ? resolveUrl(src, base) : null;
    if (url) { try { parsePublicUrl(url.toString()); scripts.add(url.toString()); } catch { /* fora */ } }
  }
  for (const m of text.matchAll(/<link\b[^>]*>/gi)) {
    const rel = attr(m[0], 'rel').toLowerCase();
    const type = attr(m[0], 'type').toLowerCase();
    const href = attr(m[0], 'href');
    const url = href ? resolveUrl(href, base) : null;
    if (!url) continue;
    try { parsePublicUrl(url.toString()); } catch { continue; }
    if (rel.includes('alternate') && /(rss|atom|xml|json)/.test(type)) feeds.add(url.toString());
    if (rel.includes('sitemap') || /sitemap[^/]*\.xml$/i.test(url.pathname)) feeds.add(url.toString());
    if (/\.(?:rss|atom|xml)$/i.test(url.pathname) && /(feed|rss|atom|sitemap)/i.test(url.pathname)) feeds.add(url.toString());
  }
  return { scripts: [...scripts], feeds: [...feeds] };
}

function registrableHost(hostname: string): string {
  const parts = hostname.toLowerCase().replace(/^www\./, '').split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  return /(com|net|org|gov|edu)\.br$/.test(parts.join('.')) ? parts.slice(-3).join('.') : parts.slice(-2).join('.');
}

function sameRegistrableSite(a: URL, b: URL): boolean {
  return registrableHost(a.hostname) === registrableHost(b.hostname);
}

// ---------------------------------------------------------------------------
// Scanner: pagina inicial + links internos (profundidade e tetos limitados)
// ---------------------------------------------------------------------------

function hash16(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function prettifyFileName(url: URL): string {
  const last = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');
  const base = last.replace(VIDEO_EXT_RE, '').replace(/[-_.+]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (base.length >= 2 && !/^(index|video|stream|playlist|master|file|media|output|chunklist)$/i.test(base)) {
    return base.slice(0, 160);
  }
  // Nome generico (master.m3u8): usa a pasta anterior, que costuma ser o titulo.
  const parts = url.pathname.split('/').filter(Boolean).map((p) => {
    try { return decodeURIComponent(p); } catch { return p; }
  });
  for (let i = parts.length - 2; i >= 0; i--) {
    const part = parts[i].replace(/[-_.+]+/g, ' ').trim();
    if (part.length >= 3 && !/^(hls|video|videos|media|stream|streams|files|uploads|wp-content)$/i.test(part)) {
      return part.slice(0, 160);
    }
  }
  return 'Vídeo';
}

function mimeFor(url: URL): string {
  return mimeForExtension(playbackExtension(url.pathname));
}

interface FoundVideo {
  url: string;
  title: string;
  posterUrl: string;
  order: number;
  context?: string;
  documentLink?: boolean;
  provenVideo?: boolean;
  needsProbe?: boolean;
  officialPageUrl?: string;
  officialOnly?: boolean;
  serverIndex?: number;
  refererUrl?: string;
  originUrl?: string;
}

interface PageResult {
  finalUrl: string;
  meta: PageMeta;
  candidates: VideoCandidate[];
  links: string[];
  externalLinks?: string[];
  playerLinks: PlayerContext[];
  scripts: string[];
  feeds: string[];
  directVideo?: string;
  drive: DriveIndexEntry[];
  // PDF/Drive: documento com links, não site para sair varrendo caminho
  // genérico (/videos, sitemap, login) do hospedeiro.
  document?: boolean;
  pdfLinkCount?: number;
  mediaLinkCount?: number;
}

function driveEntryUrl(link: DriveLink): string {
  return link.kind === 'folder'
    ? `https://drive.google.com/drive/folders/${link.id}`
    : `https://drive.google.com/file/d/${link.id}/view`;
}

export function extractDriveContexts(html: string, pageTitle: string, pageUrl = ''): DriveIndexEntry[] {
  const decoded = decodeHtmlEntities(html).replace(/\\\//g, '/').replace(/\\u0026/gi, '&');
  const out: DriveIndexEntry[] = [];
  const seen = new Set<string>();
  const strip = (t: string) => stripHtmlText(t);
  void pageTitle; // título da página/catálogo nunca titula link individual
  const push = (link: DriveLink, title: string, context: string) => {
    const key = `${link.kind}:${link.id}`;
    const cleanTitle = usableTitle(title);
    // Contexto isolado: só o título deste link, sem vizinhos/página.
    void context;
    if (seen.has(key)) {
      const old = out.find((e) => e.kind === link.kind && e.id === link.id);
      if (old && cleanTitle && !usableTitle(old.title)) {
        old.title = cleanTitle;
        old.context = cleanTitle;
      }
      return;
    }
    seen.add(key);
    out.push({ url: driveEntryUrl(link), id: link.id, kind: link.kind, title: cleanTitle, context: cleanTitle, pageUrl, foundAt: Date.now() });
  };
  // Título antes do link: último título/cabeçalho/texto próximo antes da
  // âncora, mais o texto da própria âncora. É assim que esses sites listam.
  for (const m of decoded.matchAll(/<a\b[^>]*href=["']([^"']*(?:drive|docs)\.google\.com[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const links = extractDriveLinks(m[1]);
    if (!links.length) continue;
    const idx = m.index || 0;
    const beforeHtml = decoded.slice(Math.max(0, idx - 3000), idx);
    const headingMatches = [...beforeHtml.matchAll(/<(?:h[1-6]|strong|b|p|li|td|div|span)\b[^>]*>([\s\S]{0,500}?)<\/(?:h[1-6]|strong|b|p|li|td|div|span)>/gi)]
      .map((h) => ({ title: strip(h[1]), end: (h.index || 0) + h[0].length }))
      .filter(({ title, end }) => usableTitle(title) && !/<(?:a|video|iframe)\b/i.test(beforeHtml.slice(end)));
    const headings = headingMatches.map(({ title }) => title);
    const anchor = usableTitle(strip(m[2]));
    // Fallback só depois do link anterior: título do vizinho não vaza.
    const lastLinkEnd = beforeHtml.toLowerCase().lastIndexOf('</a>');
    const segment = lastLinkEnd >= 0 ? beforeHtml.slice(lastLinkEnd + 4) : beforeHtml;
    const before = sanitizeContextText(segment).slice(-500);
    const titleBefore = usableTitle(headings[headings.length - 1] || '')
      || usableTitle(before.split(/(?<=[.!?])\s+/).pop() || '');
    for (const link of links) push(link, anchor || titleBefore, anchor || titleBefore);
  }
  // Links soltos em script/JSON/texto: título só do mesmo objeto ou
  // imediatamente antes, sem atravessar o link anterior.
  for (const m of decoded.matchAll(/(?:https?:)?\/\/(?:drive|docs)\.google\.com[^\s"'<>\\]+/gi)) {
    const links = extractDriveLinks(m[0]);
    const idx = m.index || 0;
    const rawBefore = decoded.slice(Math.max(0, idx - 800), idx);
    const boundary = Math.max(rawBefore.lastIndexOf('},{'), rawBefore.lastIndexOf('}, {'),
      rawBefore.toLowerCase().lastIndexOf('</a>'));
    const segment = boundary >= 0 ? rawBefore.slice(boundary) : rawBefore;
    const jsonTitle = usableTitle([...segment.matchAll(/"(?:title|name|titulo)"\s*:\s*"([^"]{2,300})"/gi)].pop()?.[1] || '');
    const titleBefore = titleBeforeAt(decoded, idx);
    for (const link of links) push(link, jsonTitle || titleBefore, jsonTitle || titleBefore);
  }
  for (const link of extractDriveLinks(decoded)) push(link, '', '');
  return out;
}

export function isPdfImportUrl(rawUrl: string): boolean {
  try { return /\/pdf-import\/[a-f0-9]{16,}/i.test(new URL(rawUrl).pathname); } catch { return false; }
}

export function isDocumentSourceUrl(rawUrl: string): boolean {
  try {
    const url = parsePublicUrl(rawUrl);
    return isGoogleDriveHost(url.hostname) || /\.pdf$/i.test(url.pathname);
  } catch {
    return false;
  }
}

function emptyDocumentPage(finalUrl: string, title = ''): PageResult {
  return {
    finalUrl,
    meta: { title, siteName: '', posterUrl: '' },
    candidates: [], links: [], playerLinks: [], scripts: [], feeds: [], drive: [],
    document: true,
  };
}


interface DocumentLink { url: string; title: string; context: string }

function documentPageFromLinks(
  documentLinks: DocumentLink[],
  finalUrl: string,
  title = '',
  pdfLinkCount?: number,
): PageResult {
  const candidates: VideoCandidate[] = [];
  const drive: DriveIndexEntry[] = [];
  const links: string[] = [];
  const playerLinks: PlayerContext[] = [];
  const seenDrive = new Set<string>();
  const seenOther = new Set<string>();
  for (const rawLink of documentLinks) {
    const link = {
      ...rawLink,
      title: usableTitle(rawLink.title),
      context: usableTitle(rawLink.title),
    };
    const resolved = resolveUrl(link.url, finalUrl);
    if (!resolved) continue;
    try { parsePublicUrl(resolved.toString()); } catch { continue; }
    const driveLinks = extractDriveLinks(resolved.toString());
    if (driveLinks.length) {
      for (const driveLink of driveLinks) {
        const key = `${driveLink.kind}:${driveLink.id}`;
        if (seenDrive.has(key)) continue;
        seenDrive.add(key);
        drive.push({
          url: driveEntryUrl(driveLink), id: driveLink.id, kind: driveLink.kind,
          title: link.title, context: link.title,
          pageUrl: finalUrl, foundAt: Date.now(),
        });
      }
      continue;
    }
    if (isGoogleDriveHost(resolved.hostname)) continue;
    const key = canonicalUrlKey(resolved);
    if (seenOther.has(key)) continue;
    seenOther.add(key);
    if (isVideoUrl(resolved) || isLikelyVideoEndpoint(resolved)) {
      candidates.push({
        url: resolved.toString(),
        title: link.title || prettifyFileName(resolved),
        posterUrl: '', pageUrl: finalUrl, kind: 'link',
        context: link.title, documentLink: true, provenVideo: true,
        officialPageUrl: cleanOfficialPageUrl(finalUrl) || undefined,
      });
    } else if (PLAYER_HINT_RE.test(`${resolved.hostname}${resolved.pathname}`)) {
      playerLinks.push({
        url: resolved.toString(), title: link.title, posterUrl: '',
        context: link.title, refererUrl: finalUrl,
        officialPageUrl: cleanOfficialPageUrl(finalUrl) || undefined,
      });
    } else if (!/\.(jpg|jpeg|png|gif|webp|svg|ico|bmp|avif|heic|css|woff2?|ttf|otf|eot|mp3|wav|flac|aac|m4a|opus|srt|vtt|ass)$/i.test(resolved.pathname)) {
      // Página, PDF, TXT, DOCX, ZIP, playlist ou qualquer outro arquivo:
      // segue o link e lê o que estiver dentro, sem descartar pelo formato.
      links.push(resolved.toString());
    }
  }
  return {
    finalUrl,
    meta: { title, siteName: '', posterUrl: '' },
    candidates, links, playerLinks, scripts: [], feeds: [], drive,
    document: true,
    pdfLinkCount,
    mediaLinkCount: drive.length,
  };
}

function zipEntryTexts(buffer: Buffer, depth = 0): string[] {
  if (depth > 3 || buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034b50) return [];
  const texts: string[] = [];
  let offset = 0;
  let total = 0;
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    if (dataStart > buffer.length) break;
    const name = buffer.subarray(nameStart, nameStart + nameLength).toString('utf8');
    // Tamanhos zerados com data descriptor: procura a próxima assinatura.
    let dataEnd = compressedSize ? dataStart + compressedSize : buffer.length;
    if (!compressedSize) {
      const next = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), dataStart);
      const central = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), dataStart);
      dataEnd = [next, central, buffer.length].filter((n) => n >= 0).sort((a, b) => a - b)[0];
    }
    if (dataEnd > buffer.length) break;
    const compressed = buffer.subarray(dataStart, dataEnd);
    try {
      const data = method === 8 ? zlib.inflateRawSync(compressed) : method === 0 ? compressed : null;
      if (data && total + data.length <= 256 * 1024 * 1024) {
        total += data.length;
        texts.push(name);
        if (isPdfBuffer(data)) {
          for (const link of parsePdf(data).links) texts.push(`${link.title}\n${link.url}`);
        } else if (data.length >= 4 && data.readUInt32LE(0) === 0x04034b50) {
          texts.push(...zipEntryTexts(data, depth + 1));
        } else {
          texts.push(data.toString('utf8'), data.toString('latin1'), data.toString('utf16le'));
        }
      }
    } catch { /* entrada estranha não bloqueia as outras */ }
    offset = dataEnd;
    // Assinatura opcional do data descriptor.
    if (offset + 4 <= buffer.length && buffer.readUInt32LE(offset) === 0x08074b50) offset += 16;
  }
  return texts;
}

function genericDocumentLinks(buffer: Buffer): DocumentLink[] {
  const swapped = Buffer.alloc(buffer.length - (buffer.length % 2));
  for (let i = 0; i + 1 < buffer.length; i += 2) {
    swapped[i] = buffer[i + 1];
    swapped[i + 1] = buffer[i];
  }
  const texts = [
    buffer.toString('utf8'), buffer.toString('latin1'),
    buffer.toString('utf16le'), swapped.toString('utf16le'),
    ...zipEntryTexts(buffer),
  ].map((text) => decodeHtmlEntities(text)
    .replace(/\\\//g, '/').replace(/\\u0026/gi, '&').replace(/\\u003d/gi, '=')
    .replace(/\\'([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\u(-?\d+)\??/g, (_, n) => {
      const code = Number(n);
      return String.fromCharCode(code < 0 ? code + 65536 : code);
    }));
  const out: DocumentLink[] = [];
  const seen = new Set<string>();
  const add = (raw: string, title = '', context = '') => {
    let url = String(raw || '').trim().replace(/\s+/g, '').replace(/[),.;\]}]+$/, '')
;
    const pathAt = url.indexOf('/', url.indexOf('://') + 3);
    if (pathAt > 0) {
      const secondAt = url.slice(pathAt + 1).search(/https?:\/\/|drive\.google\.com\/|docs\.google\.com\//i);
      if (secondAt >= 0) url = url.slice(0, pathAt + 1 + secondAt);
    }
    for (let i = 0; i < 3; i++) {
      try {
        const next = decodeURIComponent(url);
        if (next === url) break;
        url = next;
      } catch { break; }
    }
    if (/^\/\//.test(url)) url = `https:${url}`;
    else if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\//i.test(url)) url = `https://${url}`;
    try {
      const parsed = new URL(url);
      if (/(^|\.)google\.[a-z.]+$/i.test(parsed.hostname) && parsed.pathname === '/url') {
        url = parsed.searchParams.get('q') || parsed.searchParams.get('url') || url;
      }
    } catch { /* relativo ainda pode resolver na página */ }
    void context;
    if (!/^(?:https?:\/\/|\/)/i.test(url)) return;
    const existing = out.find((entry) => entry.url === url);
    if (existing) {
      if (!existing.title && usableTitle(title)) {
        existing.title = usableTitle(title);
        existing.context = existing.title;
      }
      return;
    }
    if (seen.has(url)) return;
    seen.add(url);
    out.push({ url, title: usableTitle(title), context: usableTitle(title) });
  };
  for (const text of texts) {
    for (const m of text.matchAll(/<a\b[^>]*href\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi)) {
      const anchorTitle = usableTitle(cleanText(m[4] || ''));
      const beforeTitle = anchorTitle || titleBeforeAt(text, m.index || 0);
      add(m[1] || m[2] || m[3] || '', beforeTitle, beforeTitle);
    }
    for (const m of text.matchAll(/\b(?:href|src|content|url|link|file|stream|source|embedUrl|contentUrl)\s*[:=]\s*["']([^"']+)["']/gi)) {
      add(m[1]);
    }
    const plainUrls = [...text.matchAll(/(?:https?:\/\/|\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,}\/)[^\s<>"'\\]+/gi)];
    plainUrls.forEach((m, urlIndex) => {
      const start = m.index || 0;
      const previous = plainUrls[urlIndex - 1];
      const segmentStart = previous ? (previous.index || 0) + previous[0].length : Math.max(0, start - 300);
      const before = cleanText(text.slice(segmentStart, start));
      const title = before.split(/(?<=[.!?])\s+|\n/).pop() || '';
      add(m[0], usableTitle(title), usableTitle(title));
    });
    for (const m of text.matchAll(/[A-Za-z0-9+/=_-]{24,}/g)) {
      try {
        const decoded = Buffer.from(m[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
        for (const url of decoded.matchAll(/(?:https?:\/\/|\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,}\/)[^\s<>"']+/gi)) add(url[0]);
      } catch { /* token qualquer */ }
    }
  }
  return out;
}

export function genericDocumentPageResult(buffer: Buffer, finalUrl: string, fallbackTitle = ''): PageResult {
  if (isPdfBuffer(buffer)) return pdfPageResult(buffer, finalUrl, fallbackTitle);
  const links = genericDocumentLinks(buffer);
  const text = buffer.toString('utf8');
  const title = cleanText(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(text)?.[1] || '')
    || cleanText(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i.exec(text)?.[1] || '')
    || fallbackTitle;
  return documentPageFromLinks(links, finalUrl, title, links.length);
}

export function pdfPageResult(buffer: Buffer, finalUrl: string, fallbackTitle = ''): PageResult {
  const pdf = parsePdf(buffer);
  // PDF só com links clicáveis e nenhum texto/título também entra: cada
  // link é acessado e o título vem do arquivo Drive/vídeo/catálogo.
  return documentPageFromLinks(
    pdf.links,
    finalUrl,
    pdf.title || fallbackTitle,
    pdf.links.length,
  );
}

async function drivePageResult(url: URL): Promise<PageResult> {
  const finalUrl = url.toString();
  const links = extractDriveLinks(finalUrl);
  if (!links.length) return emptyDocumentPage(finalUrl); // home/login/my-drive: não varre
  const link = links[0];
  if (link.kind === 'folder') {
    const name = await getDriveFileName(link.id).catch(() => '');
    return {
      ...emptyDocumentPage(finalUrl, name),
      drive: [{
        url: driveEntryUrl(link), id: link.id, kind: 'folder',
        title: name, context: name, pageUrl: finalUrl, foundAt: Date.now(),
      }],
    };
  }
  const name = await getDriveFileName(link.id).catch(() => '');
  const isDocsFile = /\/(document|presentation|spreadsheets|drawings)\/d\//i.test(url.pathname);
  if (isDocsFile || /\.pdf$/i.test(name)) {
    // O PDF está hospedado no Drive: baixa o arquivo e lê os links dele,
    // em vez de ler a página do Drive em si.
    const buffer = await downloadDriveFileBuffer(link.id, 512 * 1024 * 1024).catch(() => null);
    if (buffer) return genericDocumentPageResult(buffer, finalUrl, name.replace(/\.[a-z0-9]{2,8}$/i, ''));
    return emptyDocumentPage(finalUrl, name);
  }
  if (name && hasNonVideoExtension(name)) {
    const buffer = await downloadDriveFileBuffer(link.id, 512 * 1024 * 1024).catch(() => null);
    return buffer
      ? genericDocumentPageResult(buffer, finalUrl, name.replace(/\.[a-z0-9]{2,8}$/i, ''))
      : emptyDocumentPage(finalUrl, name);
  }
  if (name && hasVideoExtension(name)) {
    return {
      ...emptyDocumentPage(finalUrl, name),
      drive: [{
        url: driveEntryUrl(link), id: link.id, kind: 'file',
        title: name, context: name, pageUrl: finalUrl, foundAt: Date.now(),
      }],
    };
  }
  // Sem extensão/nome: prova o começo do arquivo ou descobre que era pasta.
  const [video, inner] = await Promise.all([
    probeDriveFileIsVideo(link.id).catch(() => false),
    listDriveFolder(link.id).catch(() => []),
  ]);
  if (!video && inner.length) {
    return {
      ...emptyDocumentPage(finalUrl, name),
      drive: [{
        url: driveEntryUrl({ kind: 'folder', id: link.id }), id: link.id, kind: 'folder',
        title: name, context: name, pageUrl: finalUrl, foundAt: Date.now(),
      }],
    };
  }
  if (!video) {
    // Pode ser PDF sem .pdf no nome: só aceita se a assinatura for PDF.
    const buffer = await downloadDriveFileBuffer(link.id, 512 * 1024 * 1024).catch(() => null);
    if (buffer) return genericDocumentPageResult(buffer, finalUrl, name);
    return emptyDocumentPage(finalUrl, name);
  }
  return {
    ...emptyDocumentPage(finalUrl, name),
    drive: [{
      url: driveEntryUrl(link), id: link.id, kind: 'file',
      title: name, context: name, pageUrl: finalUrl, foundAt: Date.now(),
    }],
  };
}

function mergePageResults(base: PageResult, extra: PageResult): PageResult {
  const unique = <T,>(items: T[], key: (item: T) => string) =>
    [...new Map(items.map((item) => [key(item), item])).values()];
  return {
    ...base,
    meta: {
      title: base.meta.title || extra.meta.title,
      siteName: base.meta.siteName || extra.meta.siteName,
      posterUrl: base.meta.posterUrl || extra.meta.posterUrl,
    },
    candidates: unique([...base.candidates, ...extra.candidates], (c) => c.url),
    links: [...new Set([...base.links, ...extra.links])],
    externalLinks: [...new Set([...(base.externalLinks || []), ...(extra.externalLinks || [])])],
    playerLinks: unique([...base.playerLinks, ...extra.playerLinks], (entry) => `${entry.url}|${entry.title}`),
    scripts: [...new Set([...base.scripts, ...extra.scripts])],
    feeds: [...new Set([...base.feeds, ...extra.feeds])],
    drive: unique([...base.drive, ...extra.drive], (d) => `${d.kind}:${d.id}`),
    document: base.document || extra.document,
    pdfLinkCount: Math.max(base.pdfLinkCount || 0, extra.pdfLinkCount || 0) || undefined,
    mediaLinkCount: Math.max(base.mediaLinkCount || 0, extra.mediaLinkCount || 0) || undefined,
  };
}

async function resolvePlayerApiCalls(calls: PlayerApiCall[], deadline: number): Promise<PageResult | null> {
  if (!calls.length || Date.now() > deadline - 800) return null;
  const results: PageResult[] = [];
  const queue = [...calls.slice(0, 8)];
  const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
    while (queue.length && Date.now() < deadline - 500) {
      const call = queue.shift()!;
      try {
        const parsed = parsePublicUrl(call.url);
        const cookie = playerCookiesFor(call.url, call.refererUrl);
        const res = await fetchPublic(call.url, {
          method: call.method,
          body: call.body,
          headers: {
            ...baseHeaders(parsed, 'application/json,text/html,*/*;q=0.5', call.refererUrl, call.refererUrl),
            ...(call.contentType ? { 'Content-Type': call.contentType } : {}),
            ...(cookie ? { Cookie: cookie } : {}),
            'Accept-Encoding': 'gzip, deflate, br',
          },
          timeoutMs: WEB_SOURCE_LIMITS.requestTimeoutMs,
          deadline,
        });
        const finalUrl = res.url.toString();
        rememberPlayerCookies(finalUrl, call.refererUrl, res.headers);
        const contentType = String(res.headers['content-type'] || '').toLowerCase();
        if (res.status < 200 || res.status >= 300) { res.body.destroy(); continue; }
        if (isVideoUrl(res.url) || contentType.startsWith('video/')
          || contentType.includes('mpegurl') || contentType.includes('dash+xml')) {
          res.body.destroy();
          results.push({
            finalUrl, meta: { title: call.title, siteName: '', posterUrl: call.posterUrl },
            candidates: [{
              url: finalUrl, title: call.title || prettifyFileName(res.url),
              posterUrl: call.posterUrl, pageUrl: call.refererUrl, kind: 'video',
              context: usableTitle(call.title), documentLink: true, provenVideo: true,
              officialPageUrl: cleanOfficialPageUrl(call.refererUrl) || undefined,
              refererUrl: call.url, originUrl: call.refererUrl,
            }],
            links: [], playerLinks: [], scripts: [], feeds: [], drive: [],
          });
          continue;
        }
        const { buffer } = await readBodyCapped(res, WEB_SOURCE_LIMITS.pageBytes, deadline);
        const text = decodeText(buffer, contentType);
        const candidates = extractVideoCandidates(text, finalUrl, {
          title: call.title, posterUrl: call.posterUrl, context: usableTitle(call.title),
          refererUrl: finalUrl, originUrl: call.refererUrl,
          officialPageUrl: cleanOfficialPageUrl(call.refererUrl) || undefined,
        });
        rememberPlayerCookies(finalUrl, call.refererUrl, res.headers);
        results.push({
          finalUrl, meta: { title: call.title, siteName: '', posterUrl: call.posterUrl },
          candidates,
          links: [],
          playerLinks: extractPlayerContexts(text, finalUrl).map((entry) => ({
            ...entry,
            title: entry.title || call.title,
            posterUrl: entry.posterUrl || call.posterUrl,
            context: usableTitle(entry.title || call.title),
          })),
          scripts: [], feeds: [],
          drive: extractDriveContexts(text, '', finalUrl),
        });
      } catch { /* API do player não respondeu: segue o resto */ }
    }
  });
  await Promise.all(workers);
  if (!results.length) return null;
  return results.reduce((acc, entry) => mergePageResults(acc, entry));
}

// Página oficial protegida (Mercado Play/Pluto/login/captcha): não
// varre, não extrai stream. Só item titulado para abrir no site.
function officialPageResult(url: URL, inherited?: PlayerContext, titleHint = ''): PageResult {
  const finalUrl = url.toString();
  const title = usableTitle(inherited?.title || '') || usableTitle(titleHint) || officialSlugTitle(url);
  return {
    finalUrl,
    meta: { title, siteName: '', posterUrl: inherited?.posterUrl || '' },
    candidates: title ? [{
      url: finalUrl,
      title,
      posterUrl: inherited?.posterUrl || '',
      pageUrl: inherited?.refererUrl || finalUrl,
      kind: 'link',
      context: title,
      documentLink: true,
      provenVideo: false,
      officialOnly: true,
      officialPageUrl: cleanOfficialPageUrl(finalUrl) || undefined,
      refererUrl: inherited?.refererUrl || finalUrl,
    }] : [],
    links: [], playerLinks: [], scripts: [], feeds: [], drive: [],
  };
}

async function fetchPage(
  url: string,
  rootUrl: string,
  deadline: number,
  pdfHop = 0,
  inherited?: PlayerContext,
): Promise<PageResult> {
  const parsed = parsePublicUrl(url);
  // Drive nunca é varrido como site: arquivo/pasta resolve direto e o
  // PDF hospedado lá é baixado e lido link a link.
  if (isGoogleDriveHost(parsed.hostname)) return drivePageResult(parsed);
  // Player oficial protegido: sem scan e sem stream, só página oficial.
  if (isProtectedOfficialHost(parsed.hostname) || AUTH_PATH_RE.test(parsed.pathname)) {
    return officialPageResult(parsed, inherited);
  }
  const inheritedReferer = inherited?.refererUrl || '';
  const pageCookie = playerCookiesFor(url, inheritedReferer);
  const res = await fetchPublic(url, {
    headers: {
      ...baseHeaders(parsed, 'text/html,application/xhtml+xml,application/json;q=0.8,*/*;q=0.5', inheritedReferer, inheritedReferer),
      ...(pageCookie ? { Cookie: pageCookie } : {}),
      'Accept-Encoding': 'gzip, deflate, br',
    },
    timeoutMs: WEB_SOURCE_LIMITS.requestTimeoutMs,
    deadline,
  });
  const contentType = String(res.headers['content-type'] || '').toLowerCase();
  const finalUrl = res.url.toString();
  rememberPlayerCookies(finalUrl, inheritedReferer, res.headers);
  if (res.status < 200 || res.status >= 300) {
    res.body.destroy();
    throw new WebSourceError(res.status === 404 ? 404 : 502, `O site respondeu ${res.status}.`);
  }
  // O proprio endereco ja e um video (ou redirecionou para um).
  if (isVideoUrl(res.url) || contentType.startsWith('video/') || contentType.includes('mpegurl') || contentType.includes('dash+xml')) {
    res.body.destroy();
    return {
      finalUrl,
      meta: { title: '', siteName: '', posterUrl: '' },
      candidates: [{
        url: finalUrl,
        title: usableTitle(inherited?.title || '') || prettifyFileName(res.url),
        posterUrl: inherited?.posterUrl || '', pageUrl: finalUrl, kind: 'video',
        context: usableTitle(inherited?.title || ''), documentLink: true, provenVideo: true,
        officialPageUrl: cleanOfficialPageUrl(inherited?.officialPageUrl || inheritedReferer || '') || undefined,
        serverIndex: inherited?.serverIndex,
        refererUrl: url, originUrl: inheritedReferer || undefined,
      }],
      links: [], playerLinks: [], scripts: [], feeds: [], drive: [],
      directVideo: finalUrl,
    };
  }
  const looksPdf = contentType.includes('pdf') || /\.pdf$/i.test(res.url.pathname)
    || contentType.includes('octet-stream') || contentType.includes('binary')
    || /\.(docx?|xlsx?|pptx?|odt|ods|odp|epub|zip|rar|7z|txt|rtf|csv|json|xml|m3u8?|pls)$/i.test(res.url.pathname);
  if (looksPdf) {
    const { buffer } = await readBodyCapped(res, 512 * 1024 * 1024, deadline);
    const fileTitle = decodeURIComponent(res.url.pathname.split('/').filter(Boolean).pop() || '')
      .replace(/\.[a-z0-9]{2,8}$/i, '').replace(/[-_.+]+/g, ' ').trim();
    // Manifesto sem extensão servido como octet-stream/texto: o
    // conteúdo prova, o endpoint é o vídeo.
    if (sniffManifestKind(decodeText(buffer.subarray(0, 8192), contentType))) {
      return {
        finalUrl,
        meta: { title: usableTitle(inherited?.title || ''), siteName: '', posterUrl: inherited?.posterUrl || '' },
        candidates: [{
          url: finalUrl,
          title: usableTitle(inherited?.title || '') || fileTitle,
          posterUrl: inherited?.posterUrl || '', pageUrl: finalUrl, kind: 'video',
          context: usableTitle(inherited?.title || ''), documentLink: true, provenVideo: true,
          officialPageUrl: cleanOfficialPageUrl(inherited?.officialPageUrl || inheritedReferer || '') || undefined,
          serverIndex: inherited?.serverIndex,
          refererUrl: url, originUrl: inheritedReferer || undefined,
        }],
        links: [], playerLinks: [], scripts: [], feeds: [], drive: [],
        directVideo: finalUrl,
      };
    }
    if (isPdfBuffer(buffer)) return pdfPageResult(buffer, finalUrl, fileTitle);
    const generic = genericDocumentPageResult(buffer, finalUrl, fileTitle);
    if (generic.drive.length || generic.candidates.length || generic.links.length || generic.playerLinks.length) {
      // HTML visualizador ainda pode esconder o arquivo real: continua
      // abaixo e funde os dois, em vez de escolher um e perder o outro.
      if (!/<html|<!doctype/i.test(buffer.toString('latin1').slice(0, 4096))) return generic;
    }
    // Link .pdf que abre visualizador/página de download em HTML: segue
    // o botão/link do arquivo de verdade em vez de devolver zero links.
    const html = decodeText(buffer, contentType);
    if (pdfHop < 8 && /<html|<!doctype/i.test(html.slice(0, 4096))) {
      const hrefs = [...html.matchAll(/(?:href|src|content)\s*=\s*["']([^"']+)["']/gi)]
        .map((m) => resolveUrl(m[1], finalUrl)?.toString() || '')
        .filter((href) => href && href !== finalUrl);
      const target = hrefs.find((href) => /\.pdf(?:[?#]|$)/i.test(href))
        || hrefs.find((href) => extractDriveLinks(href).length > 0)
        || hrefs.find((href) => /download|baixar|arquivo|file/i.test(href));
      if (target) {
        const page = await fetchPage(target, rootUrl, deadline, pdfHop + 1, inherited).catch(() => null);
        if (page && (page.pdfLinkCount || page.drive.length || page.candidates.length)) {
          return { ...page, finalUrl };
        }
      }
      const drive = extractDriveContexts(html, '', finalUrl);
      if (drive.length) return mergePageResults(generic, { ...emptyDocumentPage(finalUrl), drive, mediaLinkCount: drive.length });
    }
    return generic;
  }
  // Redirect caiu numa página genérica do Drive: não extrai id aleatório
  // do HTML dela.
  if (isGoogleDriveHost(res.url.hostname)) {
    res.body.destroy();
    return drivePageResult(res.url);
  }
  if (isProtectedOfficialHost(res.url.hostname) || AUTH_PATH_RE.test(res.url.pathname)) {
    res.body.destroy();
    return officialPageResult(res.url, inherited);
  }
  const looksText =
    contentType.includes('text/') || contentType.includes('json') || contentType.includes('xml') || contentType.includes('javascript') || contentType.includes('ecmascript') || !contentType;
  if (!looksText) {
    const { buffer } = await readBodyCapped(res, 512 * 1024 * 1024, deadline);
    const fileTitle = decodeURIComponent(res.url.pathname.split('/').filter(Boolean).pop() || '')
      .replace(/\.[a-z0-9]{2,8}$/i, '').replace(/[-_.+]+/g, ' ').trim();
    return genericDocumentPageResult(buffer, finalUrl, fileTitle);
  }
  const { buffer } = await readBodyCapped(res, WEB_SOURCE_LIMITS.pageBytes, deadline);
  if (isPdfBuffer(buffer)) {
    const fileTitle = decodeURIComponent(res.url.pathname.split('/').filter(Boolean).pop() || '')
      .replace(/\.pdf$/i, '').replace(/[-_.+]+/g, ' ').trim();
    return pdfPageResult(buffer, finalUrl, fileTitle);
  }
  const html = decodeText(buffer, contentType);
  if (sniffManifestKind(html)) {
    return {
      finalUrl,
      meta: { title: usableTitle(inherited?.title || ''), siteName: '', posterUrl: inherited?.posterUrl || '' },
      candidates: [{
        url: finalUrl,
        title: usableTitle(inherited?.title || '') || prettifyFileName(res.url),
        posterUrl: inherited?.posterUrl || '', pageUrl: finalUrl, kind: 'video',
        context: usableTitle(inherited?.title || ''), documentLink: true, provenVideo: true,
        officialPageUrl: cleanOfficialPageUrl(inherited?.officialPageUrl || inheritedReferer || '') || undefined,
        serverIndex: inherited?.serverIndex,
        refererUrl: url, originUrl: inheritedReferer || undefined,
      }],
      links: [], playerLinks: [], scripts: [], feeds: [], drive: [],
      directVideo: finalUrl,
    };
  }
  const resources = extractDeepResources(html, finalUrl);
  const meta = extractPageMeta(html, finalUrl);
  const challengePage = /(?:captcha|verifique que voc|não sou um robô|nao sou um robo|just a moment|attention required)/i
    .test(`${meta.title} ${html.slice(0, 4000)}`)
    && /(?:recaptcha|hcaptcha|turnstile|challenge-platform)/i.test(html);
  const loginPage = /^(?:login|entrar|sign in|fazer login)\b/i.test(meta.title)
    && /type=["']password["']/i.test(html);
  if (challengePage || loginPage) {
    return officialPageResult(res.url, inherited, usableTitle(inherited?.title || ''));
  }
  const inheritedTitle = usableTitle(inherited?.title || '');
  const page: PageResult = {
    finalUrl,
    meta: {
      ...meta,
      title: usableTitle(meta.title) || inheritedTitle || meta.title,
      posterUrl: meta.posterUrl || inherited?.posterUrl || '',
    },
    drive: (() => {
      const entries = extractDriveContexts(html, '', finalUrl);
      // Link Drive único numa página de título: o título da página é
      // dele. Com vários links, título da página não titula nenhum.
      if (entries.length === 1 && !entries[0].title) {
        const pageWorkTitle = usableTitle(meta.title) || inheritedTitle;
        if (pageWorkTitle) {
          entries[0].title = pageWorkTitle;
          entries[0].context = pageWorkTitle;
        }
      }
      return entries;
    })(),
    candidates: extractVideoCandidates(html, finalUrl, {
      title: inheritedTitle,
      posterUrl: inherited?.posterUrl,
      context: inheritedTitle,
      refererUrl: finalUrl,
      originUrl: inheritedReferer || undefined,
      officialPageUrl: inherited?.officialPageUrl
        || cleanOfficialPageUrl(inheritedReferer || finalUrl) || undefined,
      serverIndex: inherited?.serverIndex,
    }),
    links: extractInternalLinks(html, finalUrl, rootUrl),
    externalLinks: extractAnyPageLinks(html, finalUrl),
    playerLinks: extractPlayerContexts(html, finalUrl).map((entry) => ({
      ...entry,
      title: entry.title || inheritedTitle,
      posterUrl: entry.posterUrl || inherited?.posterUrl || '',
      context: usableTitle(entry.title || inheritedTitle),
    })),
    scripts: resources.scripts,
    feeds: resources.feeds,
  };
  rememberPlayerCookies(finalUrl, inheritedReferer, res.headers);
  // API pública declarada pelo player/servidor: resolve na hora, com o
  // nome da obra e a página que embutiu como Referer.
  let withApis = page;
  if (inherited || /(fetch|axios|XMLHttpRequest|<form|data-(?:server|embed|player|id))/i.test(html)) {
    const apiBase = /\.(?:js|mjs)(?:\?|$)/i.test(finalUrl) && inheritedReferer ? inheritedReferer : finalUrl;
    const calls = extractPlayerApiCalls(html, apiBase).map((call) => ({
      ...call,
      title: call.title || inheritedTitle,
      posterUrl: call.posterUrl || inherited?.posterUrl || '',
      context: usableTitle(call.title || inheritedTitle),
      refererUrl: finalUrl,
    }));
    const apiResult = await resolvePlayerApiCalls(calls, deadline).catch(() => null);
    if (apiResult) withApis = mergePageResults(withApis, apiResult);
  }
  // Link externo para PDF/documento/arquivo também é seguido: ele pode
  // guardar os Drive/vídeos que a página só aponta.
  const generic = genericDocumentPageResult(buffer, finalUrl, withApis.meta.title);
  const knownUrls = new Set(withApis.candidates.map((candidate) => candidate.url));
  return mergePageResults(withApis, {
    ...generic,
    document: false,
    candidates: generic.candidates
      .filter((candidate) => !knownUrls.has(candidate.url))
      .map((candidate) => ({
        ...candidate,
        title: usableTitle(candidate.title) || inheritedTitle || candidate.title,
        posterUrl: candidate.posterUrl || inherited?.posterUrl || '',
        officialPageUrl: candidate.officialPageUrl
          || cleanOfficialPageUrl(inheritedReferer || finalUrl) || undefined,
        refererUrl: candidate.refererUrl || finalUrl,
        originUrl: candidate.originUrl || inheritedReferer || undefined,
      })),
    playerLinks: generic.playerLinks.map((entry) => ({
      ...entry,
      title: entry.title || inheritedTitle,
      posterUrl: entry.posterUrl || inherited?.posterUrl || '',
    })),
  });
}

async function fetchTextPublic(url: string, deadline: number, cap = 8 * 1024 * 1024): Promise<string> {
  const parsed = parsePublicUrl(url);
  const res = await fetchPublic(url, {
    headers: { ...baseHeaders(parsed, 'text/html,application/xhtml+xml,application/json,application/xml,text/plain,*/*;q=0.5'), 'Accept-Encoding': 'gzip, deflate, br' },
    timeoutMs: WEB_SOURCE_LIMITS.requestTimeoutMs,
    deadline,
  });
  if (res.status < 200 || res.status >= 300) { res.body.destroy(); return ''; }
  const { buffer } = await readBodyCapped(res, cap, deadline);
  return decodeText(buffer, String(res.headers['content-type'] || ''));
}

async function sitemapLinks(rootUrl: string, deadline: number, deep = false): Promise<string[]> {
  const root = parsePublicUrl(rootUrl);
  const seeds = new Set<string>([
    new URL('/sitemap.xml', root).toString(),
    new URL('/sitemap_index.xml', root).toString(),
    new URL('/wp-sitemap.xml', root).toString(),
    new URL('/sitemap-index.xml', root).toString(),
  ]);
  if (deep) {
    try {
      const robots = await fetchTextPublic(new URL('/robots.txt', root).toString(), deadline, 512 * 1024);
      for (const m of robots.matchAll(/^\s*sitemap:\s*(\S+)/gim)) {
        const url = resolveUrl(m[1], rootUrl);
        if (url) seeds.add(url.toString());
      }
    } catch { /* robots e bonus */ }
  }
  const links: string[] = [];
  const seenMaps = new Set<string>();
  const queue = [...seeds];
  while (queue.length && Date.now() < deadline - 1000) {
    const mapUrl = queue.shift()!;
    const key = canonicalUrlKey(new URL(mapUrl));
    if (seenMaps.has(key)) continue;
    seenMaps.add(key);
    try {
      const xml = await fetchTextPublic(mapUrl, deadline, 16 * 1024 * 1024);
      for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
        const url = resolveUrl(decodeHtmlEntities(m[1]), rootUrl);
        if (!url || isVideoUrl(url)) continue;
        if (/sitemap[^/]*\.xml$/i.test(url.pathname) && deep) {
          if (!seenMaps.has(canonicalUrlKey(url))) queue.push(url.toString());
          continue;
        }
        if (!sameRegistrableSite(url, root) || SKIP_EXT_RE.test(url.pathname) || SKIP_PATH_RE.test(url.pathname)) continue;
        if (deep || LINK_HINT_RE.test(url.pathname)) links.push(url.toString());
        
      }
    } catch { /* sitemap e bonus */ }
  }
  return [...new Set(links)].sort((a, b) =>
    Number(LINK_HINT_RE.test(new URL(b).pathname)) - Number(LINK_HINT_RE.test(new URL(a).pathname)));
}

function deepSeedUrls(rootUrl: string): string[] {
  const root = parsePublicUrl(rootUrl);
  const paths = [
    '/videos', '/video', '/filmes', '/filme', '/series', '/serie', '/assistir', '/watch',
    '/catalogo', '/categorias', '/categoria', '/generos', '/lancamentos', '/novidades',
    '/animes', '/anime', '/novelas', '/episodios', '/player', '/embed', '/stream',
    '/feed', '/feed/', '/rss', '/rss.xml', '/atom.xml', '/wp-json/wp/v2/media?media_type=video&per_page=100',
    '/wp-json/wp/v2/posts?per_page=100&_fields=link,title,content',
    '/wp-json/wp/v2/comments?per_page=100&_fields=link,content,post',
    '/wp-json/wp/v2/pages?per_page=100&_fields=link,title,content',
    '/wp-json/wp/v2/search?search=video&per_page=100',
    '/api/videos', '/api/filmes', '/api/series', '/api/catalogo', '/api/home',
  ];
  const out = new Set<string>();
  for (const path of paths) out.add(new URL(path, root).toString());
  const parts = root.pathname.split('/').filter(Boolean);
  if (parts.length) {
    const slug = parts[parts.length - 1].replace(/\.(html?|php)$/i, '');
    for (const prefix of ['player', 'assistir', 'watch', 'embed', 'video', 'filme', 'serie']) {
      out.add(new URL(`/${prefix}/${slug}`, root).toString());
      out.add(new URL(`/${prefix}?v=${encodeURIComponent(slug)}`, root).toString());
    }
    out.add(new URL(`${root.pathname.replace(/\/?$/, '/')}amp`, root).toString());
  }
  const amp = new URL(root.toString()); amp.searchParams.set('amp', '1'); out.add(amp.toString());
  const output = new URL(root.toString()); output.searchParams.set('output', '1'); out.add(output.toString());
  return [...out];
}


// ---------------------------------------------------------------------------
// Índice Drive da fonte: coleta TODOS os links Drive do site (sem teto
// prático), guarda só o leve (URL/id/tipo/título antes do link/contexto/
// página) em cache no servidor e devolve para o cliente salvar. Não baixa
// vídeo nenhum; arquivo/pasta só resolve sob demanda ao abrir a obra.
// A coleta roda em segundo plano: adicionar/atualizar responde rápido com
// o índice parcial já achado e a varredura continua sem travar a tela.
// ---------------------------------------------------------------------------

interface DriveIndexState {
  entries: Map<string, DriveIndexEntry>;
  items: Map<string, VideoItem>; // Drive resolvido
  webItems: Map<string, VideoItem>; // vídeo independente do site/servidor/player
  resolved: Set<string>;
  resolveAttempts: Map<string, number>;
  updatedAt: number;
  complete: boolean;
  pages: number;
  rootTitle: string;
  pdfLinkCount: number;
  mediaLinkCount: number;
  promise: Promise<void> | null;
  materializePromise: Promise<void> | null;
  forcePending: boolean;
  materializeForcePending: boolean;
  lastMediaToken: string;
}
const driveIndexCache = new Map<string, DriveIndexState>();

function driveIndexKey(rawUrl: string): string {
  try { return canonicalUrlKey(parsePublicUrl(rawUrl)); } catch { return rawUrl; }
}
function driveIndexState(rawUrl: string): DriveIndexState {
  const key = driveIndexKey(rawUrl);
  let state = driveIndexCache.get(key);
  if (!state) {
    state = {
      entries: new Map(), items: new Map(), webItems: new Map(), resolved: new Set(), resolveAttempts: new Map(),
      updatedAt: 0, complete: false, pages: 0, rootTitle: '', pdfLinkCount: 0, mediaLinkCount: 0, promise: null,
      materializePromise: null, forcePending: false, materializeForcePending: false,
      lastMediaToken: '',
    };
    driveIndexCache.set(key, state);
  }
  return state;
}

const sourceRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
function scheduleSourceRetry(rawUrl: string, mediaToken = '', delayMs = 30_000): void {
  if (isPdfImportUrl(rawUrl) || isYouTubeSourceUrl(rawUrl)) return; // arquivo já foi lido; YouTube não é fonte colada
  const key = driveIndexKey(rawUrl);
  if (sourceRetryTimers.has(key)) return;
  const timer = setTimeout(() => {
    sourceRetryTimers.delete(key);
    const state = driveIndexState(rawUrl);
    const snapshot = driveMaterializedSnapshot(rawUrl);
    if (snapshot.materializedComplete && snapshot.hasVideos) return;
    void startDriveIndex(rawUrl, null, true);
    const token = mediaToken || state.lastMediaToken;
    if (token) void startDriveMaterialize(rawUrl, token, true);
    // Se ainda não materializou, agenda outra tentativa mais espaçada.
    scheduleSourceRetry(rawUrl, token, Math.min(delayMs * 2, 10 * 60_000));
  }, delayMs);
  timer.unref?.();
  sourceRetryTimers.set(key, timer);
}

export function sourceIdentity(rawUrl: string): { host: string; sourceId: string } {
  const url = parsePublicUrl(rawUrl);
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  return { host, sourceId: `web_${hash16(`${host}\n${canonicalUrlKey(url)}`)}` };
}

function itemFromFoundVideo(
  video: FoundVideo,
  sourceId: string,
  channelName: string,
  now = Date.now(),
): VideoItem {
  const url = new URL(video.url);
  // Arquivo/link individual: episódio só explícito no próprio título.
  const parsed = parseCleanMediaTitle(video.title, '', {
    explicitEpisodeOnly: true, ignoreContext: true,
  });
  const cleanTitle = cleanWorkTitle(video.title);
  const title = isWorkTitle(parsed.displayTitle) ? parsed.displayTitle
    : isWorkTitle(cleanTitle) ? cleanTitle
    : parsed.episodeNumber ? 'Série' : 'Filme';
  // Episódio explícito ou "Sereia Temporada 2" sem episódio: série.
  const seriesTitle = parsed.seriesTitle
    && (parsed.episodeNumber || parsed.seasonNumber)
    && isWorkTitle(cleanWorkTitle(parsed.seriesTitle))
    ? cleanWorkTitle(parsed.seriesTitle) : undefined;
  const rawTitle = isCodeJunkTitle(video.title) || isRandomCodeTitle(video.title)
    ? '' : video.title;
  const posterSearchTitle = seriesTitle
    || (isWorkTitle(title) ? title : undefined);
  return {
    videoKey: `web_${crypto.createHash('sha256').update(canonicalUrlKey(url)).digest('hex').slice(0, 24)}`,
    source: 'website' as VideoItem['source'],
    title,
    rawTitle,
    posterSearchTitle,
    description: usableTitle(video.title) || undefined,
    channelId: sourceId,
    channelName,
    posterUrl: video.posterUrl.startsWith('https://') ? video.posterUrl : '',
    // Só página oficial: sem stream, sem fingir reprodução no YuCine.
    streamUrl: video.officialOnly ? ''
      : `/api/web-source/${needsTranscodeForIphone({ url: video.url, mimeType: mimeFor(url) }) ? 'transcode' : 'stream'}?url=${encodeURIComponent(video.url)}${safeReferer(video.refererUrl) ? `&ref=${encodeURIComponent(video.refererUrl!)}` : ''}${safeReferer(video.originUrl) ? `&oref=${encodeURIComponent(video.originUrl!)}` : ''}`,
    duration: 0,
    sizeBytes: 0,
    year: parsed.year || '',
    date: now,
    mimeType: video.officialOnly ? undefined : mimeFor(url),
    audioType: parsed.audioType,
    seriesTitle,
    seriesKey: seriesTitle ? parsed.seriesKey : undefined,
    seasonNumber: seriesTitle ? parsed.seasonNumber : undefined,
    episodeNumber: parsed.episodeNumber,
    episodeTitle: parsed.episodeNumber ? parsed.episodeTitle : undefined,
    isNovelinha: false,
    documentLink: video.documentLink || undefined,
    provenVideo: video.officialOnly ? false : video.provenVideo || undefined,
    officialPageUrl: cleanOfficialPageUrl(video.officialPageUrl || '') || undefined,
  };
}

function foundFromCandidate(candidate: VideoCandidate, pageTitle = '', order = 0): FoundVideo {
  const url = new URL(candidate.url);
  const fileTitle = prettifyFileName(url);
  const title = usableTitle(candidate.title)
    || (isWorkTitle(cleanWorkTitle(fileTitle)) && !isRandomCodeTitle(fileTitle) ? fileTitle : '')
    || usableTitle(pageTitle)
    || fileTitle;
  return {
    url: candidate.url,
    title,
    posterUrl: candidate.posterUrl,
    order,
    context: usableTitle(title),
    documentLink: candidate.documentLink,
    provenVideo: candidate.officialOnly ? false : candidate.provenVideo,
    needsProbe: candidate.needsProbe || undefined,
    officialPageUrl: cleanOfficialPageUrl(
      candidate.officialPageUrl || candidate.originUrl || candidate.pageUrl || '',
    ) || undefined,
    officialOnly: candidate.officialOnly || undefined,
    serverIndex: candidate.serverIndex,
    refererUrl: candidate.refererUrl,
    originUrl: candidate.originUrl,
  };
}

// ---------------------------------------------------------------------------
// Servidor 1/2/...: prova de stream público, seleção automática do válido
// e alternativas para recovery. Paralelo, timeout curto e cache; SSRF pelo
// mesmo fetchPublic (DNS validado + conexão fixada + redirect validado).
// Login/captcha/DRM nunca é contornado: vira inválido/protegido.
// ---------------------------------------------------------------------------

export interface StreamProbeResult {
  valid: boolean;
  duration?: number;
  reason?: 'ok' | 'http' | 'html' | 'login' | 'captcha' | 'drm' | 'manifest' | 'short' | 'timeout' | 'network' | 'blocked';
}

const streamProbeCache = new Map<string, { result: StreamProbeResult; at: number }>();
const streamProbeInFlight = new Map<string, Promise<StreamProbeResult>>();

function looksLikeVideoMagic(buf: Buffer): boolean {
  if (buf.length < 12) return false;
  if (buf.toString('ascii', 4, 8) === 'ftyp') return true;
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return true;
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'AVI ') return true;
  if (buf.toString('ascii', 0, 4) === 'OggS' || buf.toString('ascii', 0, 3) === 'FLV') return true;
  if (buf.toString('hex', 0, 16) === '3026b2758e66cf11a6d900aa0062ce6c') return true;
  if (buf[0] === 0x47 && buf[188] === 0x47) return true;
  if (buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && (buf[3] === 0xba || buf[3] === 0xb3)) return true;
  return false;
}

export async function probeWebStream(
  rawUrl: string,
  refererUrl = '',
  originUrl = '',
  timeoutMs = 4000,
): Promise<StreamProbeResult> {
  let target: URL;
  try {
    target = parsePublicUrl(rawUrl);
    if (refererUrl) parsePublicUrl(refererUrl);
    if (originUrl) parsePublicUrl(originUrl);
  } catch {
    return { valid: false, reason: 'blocked' };
  }
  if (isProtectedOfficialHost(target.hostname) || AUTH_PATH_RE.test(target.pathname)) {
    return { valid: false, reason: 'login' };
  }
  const cacheKey = `${canonicalUrlKey(target)}|${refererUrl}`;
  const cached = streamProbeCache.get(cacheKey);
  const ttl = cached?.result.valid ? 30 * 60_000 : 5 * 60_000;
  if (cached && Date.now() - cached.at < ttl) return cached.result;
  const existing = streamProbeInFlight.get(cacheKey);
  if (existing) return existing;
  const promise = (async (): Promise<StreamProbeResult> => {
    const deadline = Date.now() + timeoutMs;
    try {
      const cookie = playerCookiesFor(target.toString(), refererUrl);
      const isManifestUrl = /\.(?:m3u8|mpd)$/i.test(target.pathname);
      let res = await fetchPublic(target.toString(), {
        method: 'GET',
        headers: {
          ...baseHeaders(target, '*/*', refererUrl, originUrl),
          ...(cookie ? { Cookie: cookie } : {}),
          ...(isManifestUrl ? {} : { Range: 'bytes=0-262143' }),
        },
        timeoutMs,
        deadline,
      });
      if (res.status === 416 && !isManifestUrl) {
        // Servidor que não aceita Range no manifesto/endpoint: prova
        // de novo sem Range em vez de descartar o candidato.
        res.body.destroy();
        res = await fetchPublic(target.toString(), {
          method: 'GET',
          headers: {
            ...baseHeaders(target, '*/*', refererUrl, originUrl),
            ...(cookie ? { Cookie: cookie } : {}),
          },
          timeoutMs,
          deadline,
        });
      }
      rememberPlayerCookies(res.url.toString(), refererUrl, res.headers);
      if (res.status !== 200 && res.status !== 206) {
        res.body.destroy();
        return { valid: false, reason: 'http' };
      }
      if (AUTH_PATH_RE.test(res.url.pathname) || isProtectedOfficialHost(res.url.hostname)) {
        res.body.destroy();
        return { valid: false, reason: 'login' };
      }
      const type = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      const { buffer } = await readBodyCapped(res, 512 * 1024, deadline);
      const text = buffer.toString('utf8', 0, Math.min(buffer.length, 512 * 1024));
      const sniffed = sniffManifestKind(text);
      const isHls = res.url.pathname.toLowerCase().endsWith('.m3u8')
        || type.includes('mpegurl') || sniffed === 'hls';
      const isDash = res.url.pathname.toLowerCase().endsWith('.mpd')
        || type.includes('dash+xml') || sniffed === 'dash';
      if (isHls || isDash) {
        if (isHls && !text.trimStart().startsWith('#EXTM3U')) return { valid: false, reason: 'manifest' };
        if (isDash && !/<MPD[\s>]/i.test(text)) return { valid: false, reason: 'manifest' };
        // DRM (Widevine/FairPlay/PlayReady) não se extrai nem contorna.
        if (/SAMPLE-AES|ContentProtection|widevine|fairplay|playready/i.test(text)) {
          return { valid: false, reason: 'drm' };
        }
        const hasMedia = isHls
          ? /#EXTINF|#EXT-X-STREAM-INF/.test(text)
          : /<AdaptationSet|<Representation|<SegmentTemplate|<BaseURL/i.test(text);
        if (!hasMedia) return { valid: false, reason: 'manifest' };
        let duration: number | undefined;
        if (isHls && /#EXT-X-ENDLIST/.test(text)) {
          duration = [...text.matchAll(/#EXTINF:([\d.]+)/g)]
            .reduce((sum, m) => sum + (Number.parseFloat(m[1]) || 0), 0);
          if (duration > 0 && duration < 120) return { valid: false, duration, reason: 'short' };
        }
        return { valid: true, duration, reason: 'ok' };
      }
      if (type === 'text/html' || type === 'application/json' || type.startsWith('text/')) {
        if (/captcha|recaptcha|hcaptcha|turnstile|verifique que voc|não sou um robô|nao sou um robo/i.test(text)) {
          return { valid: false, reason: 'captcha' };
        }
        if (/type=["']password["']|\/login|sign in|fazer login|entrar na conta/i.test(text)) {
          return { valid: false, reason: 'login' };
        }
        return { valid: false, reason: 'html' };
      }
      if (looksLikeVideoMagic(buffer)) return { valid: true, reason: 'ok' };
      const length = Number(res.headers['content-length'] || 0);
      if ((type.startsWith('video/') || type === 'application/octet-stream'
        || type === 'binary/octet-stream') && (buffer.length > 8192 || length > 1024 * 1024)) {
        return { valid: true, reason: 'ok' };
      }
      return { valid: false, reason: 'html' };
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      return { valid: false, reason: /timeout|deadline/i.test(message) ? 'timeout' : 'network' };
    }
  })().then((result) => {
    if (streamProbeCache.size > 2000) streamProbeCache.clear();
    streamProbeCache.set(cacheKey, { result, at: Date.now() });
    return result;
  }).finally(() => streamProbeInFlight.delete(cacheKey));
  streamProbeInFlight.set(cacheKey, promise);
  return promise;
}

export interface ServerOptionLike {
  url: string;
  refererUrl?: string;
  originUrl?: string;
  serverIndex?: number;
}

/**
 * Ordena opções de servidor provando todas em paralelo: válido primeiro
 * (na ordem Servidor 1, 2, ...), inválido depois como alternativa de
 * recovery. Ninguém precisa escolher na mão.
 */
export async function orderServerAlternatives<T extends ServerOptionLike>(
  options: T[],
  probe: (option: T) => Promise<StreamProbeResult> = (option) =>
    probeWebStream(option.url, option.refererUrl || '', option.originUrl || ''),
): Promise<Array<T & { probe: StreamProbeResult }>> {
  const probed = await Promise.all(options.map(async (option, index) => ({
    option, index, probe: await probe(option).catch(() => ({ valid: false, reason: 'network' as const })),
  })));
  return probed
    .sort((a, b) => Number(b.probe.valid) - Number(a.probe.valid)
      || (a.option.serverIndex ?? a.index + 1) - (b.option.serverIndex ?? b.index + 1)
      || a.index - b.index)
    .map(({ option, probe: result }) => ({ ...option, probe: result }));
}

function webItemIdentity(item: VideoItem): string {
  const title = cleanWorkTitle(item.seriesTitle || item.title || '')
    .toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
  return [
    item.channelId, title, item.year || '', item.seasonNumber || '',
    item.episodeNumber || '', item.audioType || '',
  ].join('|');
}

function toSourceOption(item: VideoItem): VideoSourceOption {
  return {
    videoKey: item.videoKey,
    source: item.source,
    channelId: item.channelId,
    channelName: item.channelName,
    channelPhotoUrl: item.channelPhotoUrl,
    posterUrl: item.posterUrl,
    streamUrl: item.streamUrl,
    duration: item.duration,
    sizeBytes: item.sizeBytes,
    telegramKind: item.telegramKind,
    audioType: item.audioType,
    mimeType: item.mimeType,
    youtubeVideoId: item.youtubeVideoId,
    youtubeUrl: item.youtubeUrl,
  };
}

/**
 * Mesma obra por vários servidores vira um item só: o primeiro da lista
 * (já ordenado por prova) é o que reproduz, os outros ficam em
 * alternatives para recovery automático se o primeiro cair.
 */
export function groupWebServerAlternatives(items: VideoItem[]): VideoItem[] {
  const groups = new Map<string, VideoItem>();
  const order: string[] = [];
  for (const item of items) {
    if (item.source !== 'website' || !item.streamUrl) {
      const key = `single:${item.videoKey}`;
      if (!groups.has(key)) { groups.set(key, item); order.push(key); }
      continue;
    }
    const key = webItemIdentity(item);
    const primary = groups.get(key);
    if (!primary) {
      groups.set(key, { ...item, alternatives: [...(item.alternatives || [])] });
      order.push(key);
      continue;
    }
    const known = new Set([
      primary.streamUrl,
      ...(primary.alternatives || []).map((option) => option.streamUrl),
    ]);
    const extra = [toSourceOption(item), ...(item.alternatives || [])]
      .filter((option) => option.streamUrl && !known.has(option.streamUrl));
    primary.alternatives = [...(primary.alternatives || []), ...extra];
    if (!primary.posterUrl && item.posterUrl) primary.posterUrl = item.posterUrl;
    if (!primary.officialPageUrl && item.officialPageUrl) {
      primary.officialPageUrl = item.officialPageUrl;
    }
    if (item.provenVideo) primary.provenVideo = true;
  }
  return order.map((key) => groups.get(key)!).filter(Boolean);
}

// Prova leve de endpoint provável: só entra como item se responder
// vídeo/manifesto de verdade. HTML/login/JSON fica fora (anti-lixo),
// sem travar quem coletou; resultado entra no snapshot da fonte.
const candidateProbeAttempted = new Map<string, number>();
function scheduleCandidateProbe(rawUrl: string, candidate: VideoCandidate, pageTitle = ''): void {
  const key = `${driveIndexKey(rawUrl)}|${canonicalUrlKey(new URL(candidate.url))}`;
  const attemptedAt = candidateProbeAttempted.get(key) || 0;
  if (Date.now() - attemptedAt < 5 * 60_000) return;
  candidateProbeAttempted.set(key, Date.now());
  if (candidateProbeAttempted.size > 4000) candidateProbeAttempted.clear();
  void probeWebStream(candidate.url, candidate.refererUrl || '', candidate.originUrl || '', 4000)
    .then((probe) => {
      if (!probe.valid) return;
      collectWebCandidates(rawUrl, [{
        ...candidate, needsProbe: undefined, provenVideo: true,
      }], pageTitle);
    })
    .catch(() => undefined);
}

export function collectWebCandidates(
  rawUrl: string,
  candidates: VideoCandidate[],
  pageTitle = '',
): VideoItem[] {
  const state = driveIndexState(rawUrl);
  const { host, sourceId } = sourceIdentity(rawUrl);
  const channelName = state.rootTitle || host;
  for (const [key, oldItem] of state.webItems) {
    if (!isRealSourceWork(oldItem)) state.webItems.delete(key);
  }
  for (const candidate of candidates) {
    if (!candidate.officialOnly && hasNonVideoExtension(new URL(candidate.url).pathname)) continue;
    if (candidate.needsProbe && !candidate.provenVideo) {
      scheduleCandidateProbe(rawUrl, candidate, pageTitle);
      continue;
    }
    const item = itemFromFoundVideo(foundFromCandidate(candidate, pageTitle), sourceId, channelName);
    if (!isRealSourceWork(item)) continue;
    // Título da página/site repetido em vídeo solto é contexto aleatório,
    // não identidade da obra (episódio numerado continua valendo).
    if (!candidate.documentLink && !candidate.officialOnly && !item.episodeNumber
      && (item.title === channelName || item.title === host
        || item.rawTitle === channelName || item.rawTitle === host)) continue;
    const old = state.webItems.get(item.videoKey);
    if (!old) {
      state.webItems.set(item.videoKey, item);
    } else {
      const betterTitle = isWorkTitle(item.title)
        && (!isWorkTitle(old.title) || (isWorkTitle(item.rawTitle) && !isWorkTitle(old.rawTitle)));
      state.webItems.set(item.videoKey, {
        ...old,
        ...(betterTitle ? {
          title: item.title, rawTitle: item.rawTitle, seriesTitle: item.seriesTitle,
          seriesKey: item.seriesKey, seasonNumber: item.seasonNumber,
          episodeNumber: item.episodeNumber, episodeTitle: item.episodeTitle, year: item.year,
        } : {}),
        posterUrl: old.posterUrl || item.posterUrl,
        description: old.description || item.description,
        provenVideo: old.officialPageUrl && !old.streamUrl ? false
          : old.provenVideo || item.provenVideo || undefined,
        officialPageUrl: old.officialPageUrl || item.officialPageUrl,
        streamUrl: item.streamUrl.includes('&ref=') && !old.streamUrl.includes('&ref=')
          ? item.streamUrl : old.streamUrl,
        channelName,
      });
    }
  }
  if (candidates.length) {
    state.updatedAt = Date.now();
    scheduleWebItemProbes(rawUrl);
  }
  return [...state.webItems.values()];
}

// Prova em segundo plano dos itens do site: servidor válido vira o
// principal do grupo, inválido fica só como alternativa. Não bloqueia
// adicionar/abrir a fonte; cache evita reprovar a cada atualização.
const webProbeScheduled = new Set<string>();
function scheduleWebItemProbes(rawUrl: string): void {
  const key = driveIndexKey(rawUrl);
  if (webProbeScheduled.has(key)) return;
  webProbeScheduled.add(key);
  const timer = setTimeout(() => {
    webProbeScheduled.delete(key);
    void probeAndOrderWebItems(rawUrl).catch(() => undefined);
  }, 50);
  timer.unref?.();
}

async function probeAndOrderWebItems(rawUrl: string): Promise<void> {
  const state = driveIndexState(rawUrl);
  const items = [...state.webItems.values()]
    .filter((item) => item.source === 'website' && item.streamUrl);
  if (items.length < 2) return;
  const groups = new Map<string, VideoItem[]>();
  for (const item of items) {
    const identity = webItemIdentity(item);
    groups.set(identity, [...(groups.get(identity) || []), item]);
  }
  const multi = [...groups.values()].filter((group) => group.length > 1);
  if (!multi.length) return;
  await Promise.all(multi.map(async (group) => {
    const options = group.map((item) => {
      let inner = '';
      let ref = '';
      let oref = '';
      try {
        const parsed = new URL(item.streamUrl, 'https://yucine.invalid');
        inner = parsed.searchParams.get('url') || '';
        ref = parsed.searchParams.get('ref') || '';
        oref = parsed.searchParams.get('oref') || '';
      } catch { /* item antigo */ }
      return { url: inner, refererUrl: ref, originUrl: oref, item };
    }).filter((option) => option.url);
    if (options.length < 2) return;
    const ordered = await orderServerAlternatives(options);
    const valid = ordered.filter((option) => option.probe.valid);
    if (!valid.length) return; // nenhum provou: mantém ordem/alternativas
    const ranked = ordered.map((option) => option.item);
    // Reinsere o grupo na ordem provada: snapshot agrupa com o válido
    // como principal e os demais como alternatives de recovery.
    for (const item of ranked) state.webItems.delete(item.videoKey);
    for (const item of ranked) {
      const probe = ordered.find((option) => option.item.videoKey === item.videoKey)?.probe;
      state.webItems.set(item.videoKey, {
        ...item,
        provenVideo: probe?.valid ? true : item.provenVideo,
        duration: probe?.duration && probe.duration >= 120 ? Math.round(probe.duration) : item.duration,
      });
    }
    state.updatedAt = Date.now();
  }));
}

function collectPage(rawUrl: string, page: PageResult): void {
  const state = driveIndexState(rawUrl);
  if (page.document && page.meta.title && !state.rootTitle) state.rootTitle = page.meta.title;
  if (!state.rootTitle && page.meta.siteName) state.rootTitle = page.meta.siteName;
  if (page.pdfLinkCount) state.pdfLinkCount = Math.max(state.pdfLinkCount, page.pdfLinkCount);
  if (page.mediaLinkCount) state.mediaLinkCount = Math.max(state.mediaLinkCount, page.mediaLinkCount);
  if (page.drive?.length) mergeDriveIndexEntries(rawUrl, page.drive);
  if (page.candidates?.length) {
    collectWebCandidates(rawUrl, page.candidates, page.candidates.length === 1 ? page.meta.title : '');
  }
}

function collectOfficialContext(rawUrl: string, context: PlayerContext): void {
  let url: URL;
  try { url = parsePublicUrl(context.url); } catch { return; }
  const title = usableTitle(context.title) || officialSlugTitle(url);
  if (!title) return;
  collectWebCandidates(rawUrl, [{
    url: url.toString(),
    title,
    posterUrl: context.posterUrl || '',
    pageUrl: context.refererUrl || url.toString(),
    kind: 'link',
    context: title,
    documentLink: true,
    provenVideo: false,
    officialOnly: true,
    officialPageUrl: cleanOfficialPageUrl(url.toString()) || undefined,
    refererUrl: context.refererUrl,
  }]);
}

export function mergeDriveIndexEntries(rawUrl: string, entries: DriveIndexEntry[] = []): DriveIndexEntry[] {
  const state = driveIndexState(rawUrl);
  for (const entry of entries) {
    if (!entry?.id || (entry.kind !== 'file' && entry.kind !== 'folder')) continue;
    const key = `${entry.kind}:${entry.id}`;
    const old = state.entries.get(key);
    // Índice salvo antigo pode trazer contexto com vizinhos: limpa na
    // entrada, contexto passa a ser só o título deste link.
    const cleanEntry = {
      ...entry,
      title: usableTitle(entry.title || ''),
      context: usableTitle(entry.title || ''),
    };
    if (!old) state.entries.set(key, { ...cleanEntry, url: entry.url || driveEntryUrl(entry), foundAt: entry.foundAt || Date.now() });
    else {
      if (cleanEntry.title && !usableTitle(old.title)) old.title = cleanEntry.title;
      old.context = usableTitle(old.title);
      if (!old.pageUrl && entry.pageUrl) old.pageUrl = entry.pageUrl;
    }
  }
  if (entries.length) state.updatedAt = Date.now();
  return [...state.entries.values()];
}
export function driveIndexSnapshot(rawUrl: string): { entries: DriveIndexEntry[]; complete: boolean; updatedAt: number } {
  const state = driveIndexState(rawUrl);
  return { entries: [...state.entries.values()], complete: state.complete, updatedAt: state.updatedAt };
}

export function startDriveIndex(rawUrl: string, seedPage?: PageResult | null, force = false): Promise<void> {
  const state = driveIndexState(rawUrl);
  if (seedPage) collectPage(rawUrl, seedPage);
  if (isProtectedRootUrl(rawUrl)) {
    state.complete = true;
    state.updatedAt = Date.now();
    return Promise.resolve();
  }
  if (state.promise) {
    if (force) state.forcePending = true;
    return state.promise;
  }
  if (!force && state.complete && Date.now() - state.updatedAt < 30 * 60 * 1000) return Promise.resolve();
  state.complete = false;
  const rootUrl = seedPage?.finalUrl || rawUrl;
  const deadline = Number.MAX_SAFE_INTEGER;
  const visited = new Set<string>();
  type Job = { url: string; score: number; depth: number; context?: PlayerContext };
  const queue: Job[] = [];
  const enqueue = (urls: Array<string | PlayerContext>, score: number, depth = 1) => {
    for (const entry of urls) {
      const raw = typeof entry === 'string' ? entry : entry.url;
      const context = typeof entry === 'string' ? undefined : entry;
      try {
        const url = parsePublicUrl(raw);
        if (context && (isProtectedOfficialHost(url.hostname) || AUTH_PATH_RE.test(url.pathname))) {
          collectOfficialContext(rawUrl, context);
          continue;
        }
        if (isVideoUrl(url)) {
          collectWebCandidates(rawUrl, [{
            url: url.toString(), title: context?.title || '', posterUrl: context?.posterUrl || '',
            pageUrl: context?.refererUrl || rootUrl, kind: 'link',
            context: usableTitle(context?.title || ''), documentLink: Boolean(context?.title), provenVideo: true,
            officialPageUrl: context?.officialPageUrl
              || cleanOfficialPageUrl(context?.refererUrl || '') || undefined,
            serverIndex: context?.serverIndex,
            refererUrl: context?.refererUrl, originUrl: context?.refererUrl,
          }]);
          continue;
        }
        const key = `${canonicalUrlKey(url)}|${context?.title || ''}`;
        if (visited.has(key)) continue;
        visited.add(key);
        const hint = LINK_HINT_RE.test(`${url.hostname}${url.pathname}`) ? 18 : 0;
        const player = PLAYER_HINT_RE.test(`${url.hostname}${url.pathname}`) ? 22 : 0;
        const titled = context?.title ? 30 : 0;
        queue.push({ url: url.toString(), score: score + hint + player + titled - depth * 2, depth, context });
      } catch { /* fora */ }
    }
  };
  if (seedPage) {
    visited.add(canonicalUrlKey(new URL(seedPage.finalUrl)));
    enqueue(seedPage.playerLinks, 55);
    enqueue(seedPage.feeds, 40);
    enqueue(seedPage.scripts, 28);
    enqueue(seedPage.links, 24);
    enqueue(seedPage.externalLinks || [], 38);
  } else {
    enqueue([rootUrl], 100, 0);
  }
  // PDF/Drive é documento: segue só os links titulados dele. Nada de
  // /videos, /filmes ou sitemap no hospedeiro genérico competindo.
  const documentRoot = Boolean(seedPage?.document) || isDocumentSourceUrl(rootUrl);
  if (!documentRoot) {
    enqueue(deepSeedUrls(rootUrl), 30);
    try {
      const root = parsePublicUrl(rootUrl);
      enqueue([
        new URL('/sitemap.xml', root).toString(),
        new URL('/sitemap_index.xml', root).toString(),
        new URL('/wp-sitemap.xml', root).toString(),
        new URL('/sitemap-index.xml', root).toString(),
      ], 42);
    } catch { /* raiz já validada */ }
  }

  const run = (async () => {
    if (!documentRoot) {
      try { enqueue(await sitemapLinks(rootUrl, deadline, true), 44); } catch { /* bonus */ }
    }
    while (queue.length) {
      await waitForPlaybackIdleServer();
      queue.sort((a, b) => b.score - a.score);
      const batch = queue.splice(0, 4);
      const results = await Promise.all(batch.map(async (job) => {
        try { return { job, result: await fetchPage(job.url, rootUrl, deadline, 0, job.context) }; }
        catch { return { job, result: null }; }
      }));
      for (const { job, result } of results) {
        if (!result) continue;
        state.pages += 1;
        // O ponto que faltava: toda página/player/script/feed visitado
        // materializa Drive E vídeo independente dentro da fonte.
        collectPage(rawUrl, result);
        enqueue(result.playerLinks, 55, job.depth + 1);
        enqueue(result.feeds, 40, job.depth + 1);
        enqueue(result.scripts, 28, job.depth + 1);
        enqueue(result.links, 24, job.depth + 1);
        enqueue(result.externalLinks || [], 38, job.depth + 1);
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    state.complete = true;
    state.updatedAt = Date.now();
  })().catch(() => undefined).finally(() => {
    state.promise = null;
    if (state.forcePending) {
      state.forcePending = false;
      void startDriveIndex(rawUrl, null, true);
      if (state.lastMediaToken) void startDriveMaterialize(rawUrl, state.lastMediaToken, true);
    }
  });
  state.promise = run;
  return run;
}

async function driveIndexWait(rawUrl: string, waitMs: number): Promise<DriveIndexEntry[]> {
  const state = driveIndexState(rawUrl);
  if (state.promise && waitMs > 0) {
    await Promise.race([state.promise, new Promise((r) => setTimeout(r, waitMs))]);
  }
  return [...state.entries.values()];
}

function titledDriveItem(item: VideoItem, entry: DriveIndexEntry, host: string): VideoItem {
  // Só o título deste link. Contexto (vizinhos/página/documento) nunca
  // titula nem vira episódio/série deste arquivo.
  const contextTitle = usableTitle(entry.title || '');
  const officialPageUrl = cleanOfficialPageUrl(entry.pageUrl || '')
    || cleanOfficialPageUrl(item.officialPageUrl || '') || undefined;
  const itemTitleClean = cleanWorkTitle(item.title || '');
  const itemRawClean = cleanWorkTitle(item.rawTitle || '');
  const rawIsCode = !item.rawTitle || isCodeJunkTitle(item.rawTitle)
    || isRandomCodeTitle(item.rawTitle);
  if (!contextTitle) {
    const title = isWorkTitle(itemTitleClean) ? itemTitleClean
      : isWorkTitle(itemRawClean) ? itemRawClean
      : item.episodeNumber ? 'Série' : 'Filme';
    // Arquivo individual sem episódio explícito no nome não é série,
    // mesmo que item antigo tenha herdado episódio de contexto/pasta.
    const explicit = parseExplicitEpisodeMetadata(item.rawTitle || item.title || '');
    const stripSeries = entry.kind === 'file' && !explicit.episodeNumber
      && !(item.seriesTitle && item.seasonNumber); // "Sereia Temporada 2" é série
    return {
      ...item,
      title,
      rawTitle: rawIsCode ? '' : item.rawTitle,
      posterSearchTitle: isWorkTitle(title) ? title : undefined,
      description: usableTitle(item.description || '') || undefined,
      seriesTitle: stripSeries ? undefined : item.seriesTitle,
      seriesKey: stripSeries ? undefined : item.seriesKey,
      seasonNumber: stripSeries ? undefined : item.seasonNumber,
      episodeNumber: stripSeries ? undefined : item.episodeNumber,
      episodeTitle: stripSeries ? undefined : item.episodeTitle,
      folderName: stripSeries ? undefined : item.folderName,
      officialPageUrl,
    };
  }
  const parsed = parseCleanMediaTitle(contextTitle, '', {
    explicitEpisodeOnly: true, ignoreContext: true,
  });
  const contextClean = cleanWorkTitle(contextTitle);
  const explicit = parseExplicitEpisodeMetadata(contextTitle).episodeNumber
    ? parseExplicitEpisodeMetadata(contextTitle)
    : parseExplicitEpisodeMetadata(item.rawTitle || '');
  const isFolder = entry.kind === 'folder';
  // Pasta de episódios: item já vem episódio da pasta. Arquivo: episódio
  // só explícito no título deste link ou no nome deste arquivo.
  const episodeNumber = isFolder ? item.episodeNumber : explicit.episodeNumber;
  const seasonOnlyTitle = !episodeNumber && parsed.seriesTitle && parsed.seasonNumber
    && isWorkTitle(cleanWorkTitle(parsed.seriesTitle))
    ? cleanWorkTitle(parsed.seriesTitle) : undefined;
  const seriesTitle = episodeNumber
    ? (isFolder && item.seriesTitle && isWorkTitle(cleanWorkTitle(item.seriesTitle))
      ? cleanWorkTitle(item.seriesTitle)
      : explicit.seriesTitle && isWorkTitle(cleanWorkTitle(explicit.seriesTitle))
        ? cleanWorkTitle(explicit.seriesTitle)
        : isWorkTitle(contextClean) ? contextClean : undefined)
    : seasonOnlyTitle;
  const genericItemTitle = !item.title || item.title === host || item.seriesTitle === host
    || !isWorkTitle(itemTitleClean)
    || /^(video|vídeo|arquivo|file|download|filme|série|serie)$/i.test(item.title);
  const title = seriesTitle && (episodeNumber || seasonOnlyTitle) ? seriesTitle
    : genericItemTitle && isWorkTitle(parsed.displayTitle) ? parsed.displayTitle
    : genericItemTitle && isWorkTitle(contextClean) ? contextClean
    : isWorkTitle(itemTitleClean) ? itemTitleClean
    : isWorkTitle(contextClean) ? contextClean
    : episodeNumber ? 'Série' : 'Filme';
  return {
    ...item,
    // Título antes do link é a identidade da obra (PDF/site): vincula
    // com o catálogo pelo nome/ano. Nome do arquivo normal continua
    // alias; código aleatório nunca aparece em raw/poster/display.
    title,
    rawTitle: !rawIsCode && (isWorkTitle(itemRawClean) || explicit.episodeNumber)
      ? item.rawTitle : contextTitle,
    posterSearchTitle: seriesTitle || (isWorkTitle(title) ? title : undefined),
    description: contextTitle,
    seriesTitle,
    seriesKey: seriesTitle ? normalizeSeriesKey(seriesTitle) : undefined,
    seasonNumber: episodeNumber
      ? (isFolder ? item.seasonNumber || explicit.seasonNumber || 1
        : explicit.seasonNumber || 1)
      : seasonOnlyTitle ? parsed.seasonNumber : undefined,
    episodeNumber,
    episodeTitle: episodeNumber ? explicit.episodeTitle || item.episodeTitle : undefined,
    folderName: isFolder && episodeNumber && item.folderName
      && !isCodeJunkTitle(item.folderName) && !isRandomCodeTitle(item.folderName)
      ? item.folderName : undefined,
    year: parsed.year || item.year || '',
    officialPageUrl,
  };
}

export function startDriveMaterialize(rawUrl: string, mediaToken: string, force = false): Promise<void> {
  const state = driveIndexState(rawUrl);
  if (!mediaToken) return Promise.resolve();
  state.lastMediaToken = mediaToken;
  if (state.materializePromise) {
    if (force) state.materializeForcePending = true;
    return state.materializePromise;
  }
  if (force) { state.resolved.clear(); state.resolveAttempts.clear(); }
  const { host, sourceId } = sourceIdentity(rawUrl);
  const run = (async () => {
    for (;;) {
      await waitForPlaybackIdleServer();
      const pending = [...state.entries.values()]
        .filter((e) => !state.resolved.has(`${e.kind}:${e.id}`))
        // Título de obra e arquivo primeiro: o primeiro vídeo aparece
        // rápido; pasta grande resolve depois, sem segurar os filmes.
        .sort((a, b) => Number(isWorkTitle(b.title)) - Number(isWorkTitle(a.title))
          || Number(a.kind === 'folder') - Number(b.kind === 'folder')
          || (a.foundAt || 0) - (b.foundAt || 0));
      if (!pending.length) {
        if (state.promise) {
          // Progressivo: espera um pouco e pega links novos da varredura,
          // sem esperar o site inteiro para mostrar o que já resolveu.
          await Promise.race([state.promise.catch(() => undefined), new Promise((r) => setTimeout(r, 600))]);
          continue;
        }
        break;
      }
      for (let i = 0; i < pending.length;) {
        await waitForPlaybackIdleServer();
        const first = pending[i];
        const size = first.kind === 'folder' ? 3 : 12;
        const batch = pending.slice(i, i + size);
        i += batch.length;
        const lists = await Promise.all(batch.map((entry) => driveItemsFromLinks({
          links: [{ kind: entry.kind, id: entry.id }],
          caption: entry.title || '',
          channelId: sourceId, channelName: state.rootTitle || host, mediaToken,
          date: entry.foundAt || Date.now(), messageId: 0,
          maxItems: Number.POSITIVE_INFINITY,
          documentLink: true,
        }).catch(() => [] as VideoItem[])));
        batch.forEach((entry, j) => {
          const key = `${entry.kind}:${entry.id}`;
          const titledItems = lists[j].map((item) => titledDriveItem(item, entry, host));
          for (const titled of titledItems) state.items.set(titled.videoKey, titled);
          if (titledItems.length) {
            state.resolved.add(key);
            state.resolveAttempts.delete(key);
          } else {
            // Link que não resolveu uma vez (Drive lento/consentimento/
            // pasta que não listou) não fica marcado como resolvido
            // para sempre mostrando só a contagem de links: tenta de
            // novo nas próximas rodadas antes de desistir.
            const attempts = (state.resolveAttempts.get(key) || 0) + 1;
            state.resolveAttempts.set(key, attempts);
            // Nunca marca como resolvido sem vídeo: retry em segundo plano.
          }
        });
        state.updatedAt = Date.now();
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      if ([...state.entries.keys()].some((key) => !state.resolved.has(key))) {
        const attempts = Math.max(1, ...[...state.resolveAttempts.values()]);
        const timer = setTimeout(() => {
          void startDriveMaterialize(rawUrl, mediaToken);
        }, Math.min(30_000 * attempts, 10 * 60_000));
        timer.unref?.();
        break;
      }
    }
  })().catch(() => undefined).finally(() => {
    state.materializePromise = null;
    if (state.materializeForcePending) {
      state.materializeForcePending = false;
      void startDriveMaterialize(rawUrl, mediaToken, true);
    }
  });
  state.materializePromise = run;
  return run;
}

export function driveMaterializedSnapshot(rawUrl: string) {
  const state = driveIndexState(rawUrl);
  for (const [key, item] of state.webItems) if (!isRealSourceWork(item)) state.webItems.delete(key);
  for (const [key, item] of state.items) if (!isRealSourceWork(item)) state.items.delete(key);
  const webGrouped = groupWebServerAlternatives([...state.webItems.values()]);
  const items = [...new Map(
    [...webGrouped, ...state.items.values()].map((item) => [item.videoKey, item]),
  ).values()].filter(isRealSourceWork);
  // Página oficial sem stream não é "tem vídeos": só abre no site.
  const visible = items.filter((item) => item.streamUrl
    && !(item.duration > 0 && item.duration < 120));
  return {
    items,
    hasVideos: visible.length > 0,
    linkCount: state.entries.size,
    materializedComplete: state.complete && !state.promise && !state.materializePromise
      && [...state.entries.keys()].every((key) => state.resolved.has(key)),
    indexing: Boolean(state.promise || state.materializePromise),
  };
}

async function waitMaterialized(rawUrl: string, waitMs: number): Promise<void> {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    const snapshot = driveMaterializedSnapshot(rawUrl);
    if (snapshot.hasVideos || snapshot.materializedComplete) return;
    const state = driveIndexState(rawUrl);
    const waits = [state.promise, state.materializePromise].filter(Boolean) as Array<Promise<void>>;
    if (!waits.length) return;
    await Promise.race([
      Promise.allSettled(waits),
      new Promise((resolve) => setTimeout(resolve, Math.min(400, Math.max(1, deadline - Date.now())))),
    ]);
  }
}

export async function scanWebSource(rawUrl: string, quick = false, mediaToken = ''): Promise<WebSource> {
  // YouTube só existe como fonte oficial em Fontes (busca/browse).
  // Link do YouTube não vira fonte de site colada; dentro de um site,
  // só embed oficial conta.
  if (isYouTubeSourceUrl(rawUrl)) throw new Error('youtube-native');
  const startedAt = Date.now();
  const deadline = startedAt + (quick ? 12000 : WEB_SOURCE_LIMITS.scanTimeoutMs);
  const rootParsed = parsePublicUrl(rawUrl); // 400 claro antes de qualquer rede
  const rootUrl = rootParsed.toString();

  const found = new Map<string, FoundVideo>();
  let order = 0;
  const addCandidates = (candidates: VideoCandidate[], pageMeta: PageMeta) => {
    for (const candidate of candidates) {
      if (found.size >= WEB_SOURCE_LIMITS.maxItems) return;
      const url = new URL(candidate.url);
      const key = canonicalUrlKey(url);
      const fileTitle = prettifyFileName(url);
      const title = usableTitle(candidate.title)
        || (isWorkTitle(cleanWorkTitle(fileTitle)) && !isRandomCodeTitle(fileTitle) ? fileTitle : '')
        || (candidates.length === 1 ? usableTitle(pageMeta.title) : '');
      if ((!title || title === pageMeta.siteName) && !candidate.documentLink) continue;
      const existing = found.get(key);
      if (existing) {
        if (candidate.provenVideo && !candidate.officialOnly) {
          existing.provenVideo = true;
          existing.needsProbe = undefined;
        }
        if (!usableTitle(existing.title) && title) existing.title = title;
        if (!existing.posterUrl && candidate.posterUrl) existing.posterUrl = candidate.posterUrl;
        if (!existing.context && title) existing.context = title;
        if (!existing.officialPageUrl && candidate.officialPageUrl) {
          existing.officialPageUrl = cleanOfficialPageUrl(candidate.officialPageUrl) || undefined;
        }
        if (!existing.refererUrl && candidate.refererUrl) existing.refererUrl = candidate.refererUrl;
        if (!existing.originUrl && candidate.originUrl) existing.originUrl = candidate.originUrl;
        continue;
      }
      found.set(key, {
        url: candidate.url, title: title || fileTitle, posterUrl: candidate.posterUrl,
        order: order++, context: usableTitle(title), documentLink: candidate.documentLink,
        provenVideo: candidate.officialOnly ? false : candidate.provenVideo,
        needsProbe: candidate.needsProbe || undefined,
        officialPageUrl: cleanOfficialPageUrl(
          candidate.officialPageUrl || candidate.originUrl || candidate.pageUrl || '',
        ) || undefined,
        officialOnly: candidate.officialOnly || undefined,
        serverIndex: candidate.serverIndex,
        refererUrl: candidate.refererUrl, originUrl: candidate.originUrl,
      });
    }
  };

  // Servidor 1/2 da mesma obra: prova em paralelo e ordena válido
  // primeiro; inválido fica alternativa, curto/DRM/login sai se há válido.
  const probeFoundGroups = async () => {
    // Endpoint provável: prova leve antes de virar item, mesmo sozinho.
    const pending = [...found.values()].filter((video) => video.needsProbe && !video.officialOnly);
    for (let i = 0; i < pending.length; i += 8) {
      await Promise.all(pending.slice(i, i + 24).map(async (video) => {
        const probe = await probeWebStream(
          video.url, video.refererUrl || '', video.originUrl || '', 3000,
        ).catch(() => ({ valid: false } as StreamProbeResult));
        if (probe.valid) {
          video.provenVideo = true;
          video.needsProbe = undefined;
        } else {
          found.delete(canonicalUrlKey(new URL(video.url)));
        }
      }));
    }
    const groups = new Map<string, FoundVideo[]>();
    for (const video of found.values()) {
      if (video.officialOnly) continue;
      const parsed = parseCleanMediaTitle(video.title, '', {
        explicitEpisodeOnly: true, ignoreContext: true,
      });
      const identity = [
        cleanWorkTitle(parsed.seriesTitle || video.title).toLowerCase(),
        parsed.year, parsed.seasonNumber || '', parsed.episodeNumber || '',
        parsed.audioType || '',
      ].join('|');
      groups.set(identity, [...(groups.get(identity) || []), video]);
    }
    const multi = [...groups.values()].filter((group) => group.length > 1);
    if (!multi.length) return;
    await Promise.all(multi.map(async (group) => {
      const ordered = await orderServerAlternatives(
        group.map((video) => ({
          url: video.url, refererUrl: video.refererUrl, originUrl: video.originUrl,
          serverIndex: video.serverIndex, video,
        })),
        (option) => probeWebStream(option.url, option.refererUrl || '', option.originUrl || '', 3000),
      );
      const hasValid = ordered.some((option) => option.probe.valid);
      const baseOrder = Math.min(...group.map((video) => video.order));
      ordered.forEach((option, index) => {
        if (hasValid && !option.probe.valid
          && ['short', 'drm', 'login', 'captcha'].includes(option.probe.reason || '')) {
          found.delete(canonicalUrlKey(new URL(option.video.url)));
          return;
        }
        option.video.order = baseOrder + index / 100;
        if (option.probe.valid) option.video.provenVideo = true;
      });
    }));
  };

  let rootPage: PageResult;
  try {
    rootPage = await fetchPage(rootUrl, rootUrl, deadline);
  } catch (err) {
    // Adicionar e so guardar a fonte: mesmo se a pagina inicial nao
    // responder agora, a fonte entra e a procura acontece ao abrir a obra.
    void err;
    void startDriveIndex(rootUrl);
    if (mediaToken) void startDriveMaterialize(rootUrl, mediaToken);
    scheduleSourceRetry(rootUrl, mediaToken);
    return sourceFromFound(rootUrl, null, found, driveIndexSnapshot(rootUrl).entries, false);
  }
  const finalRootUrl = rootPage.finalUrl;
  addCandidates(rootPage.candidates, rootPage.meta);
  if (isProtectedRootUrl(finalRootUrl)) {
    // Protegido (Pluto/Mercado Play/login): só a página oficial
    // titulada, sem crawl, seeds, sitemap ou stream.
    await probeFoundGroups();
    collectPage(finalRootUrl, rootPage);
    return sourceFromFound(finalRootUrl, rootPage, found, [], true);
  }
  // Adicionar fonte e leve: valida e guarda o site na hora. A procura
  // da obra acontece depois, individualmente, ao abrir filme ou serie.
  collectPage(finalRootUrl, rootPage);
  // Site que só embute servidor externo: resolve já os players com nome
  // da obra, em lote pequeno, para o filme tocar pelo mesmo servidor.
  if (!rootPage.document && !rootPage.directVideo && rootPage.playerLinks.some((entry) => entry.title)) {
    const playerDeadline = Math.min(deadline, Date.now() + (quick ? 5500 : 9000));
    const playerQueue = rootPage.playerLinks.filter((entry) => entry.title)
      .sort((a, b) => (a.serverIndex ?? 999) - (b.serverIndex ?? 999))
      .slice(0, 16);
    const playerWorkers = Array.from({ length: Math.min(6, playerQueue.length) }, async () => {
      while (playerQueue.length && Date.now() < playerDeadline - 500) {
        const entry = playerQueue.shift()!;
        const result = await fetchPage(entry.url, finalRootUrl, playerDeadline, 0, entry).catch(() => null);
        if (!result) continue;
        addCandidates(result.candidates, result.meta);
        collectPage(finalRootUrl, result);
      }
    });
    await Promise.all(playerWorkers);
    await probeFoundGroups();
  }
  if (quick || rootPage.document) {
    await probeFoundGroups();
    void startDriveIndex(finalRootUrl, rootPage);
    if (mediaToken) void startDriveMaterialize(finalRootUrl, mediaToken);
    // Documento/PDF/Drive: espera o primeiro vídeo real materializar
    // (progressivo) em vez de devolver só a contagem de links.
    await waitMaterialized(finalRootUrl, rootPage.document ? 9000 : 2500);
    const driveIndex = driveIndexSnapshot(finalRootUrl).entries;
    return sourceFromFound(finalRootUrl, rootPage, found, driveIndex, driveIndexSnapshot(finalRootUrl).complete);
  }

  // Crawl por niveis: profundidade 2, ate 40 paginas, 4 ao mesmo tempo.
  const visited = new Set<string>([canonicalUrlKey(new URL(finalRootUrl))]);
  let frontier: string[] = [];
  const enqueue = (links: string[], into: string[]) => {
    for (const link of links) {
      const key = canonicalUrlKey(new URL(link));
      if (visited.has(key)) continue;
      visited.add(key);
      into.push(link);
    }
  };
  const deepResources: PageResult[] = [rootPage];
  enqueue(rootPage.links, frontier);
  if (!rootPage.document && !rootPage.directVideo && found.size < 20 && Date.now() < deadline - 5000) {
    enqueue(await sitemapLinks(finalRootUrl, deadline), frontier);
  }

  let pagesFetched = 1;
  for (let depth = 1; depth <= WEB_SOURCE_LIMITS.maxDepth; depth++) {
    if (!frontier.length || found.size >= WEB_SOURCE_LIMITS.maxItems) break;
    if (Date.now() > deadline - 2000) break;
    const level = frontier.slice(0, WEB_SOURCE_LIMITS.maxPages - pagesFetched);
    frontier = [];
    if (!level.length) break;
    // Lotes com concorrencia limitada, resultado na ordem da fila.
    for (let i = 0; i < level.length; i += WEB_SOURCE_LIMITS.concurrency) {
      if (Date.now() > deadline - 1000 || found.size >= WEB_SOURCE_LIMITS.maxItems) break;
      const batch = level.slice(i, i + WEB_SOURCE_LIMITS.concurrency);
      pagesFetched += batch.length;
      const results = await Promise.all(
        batch.map((link) => fetchPage(link, finalRootUrl, deadline).catch(() => null))
      );
      for (const result of results) {
        if (!result) continue;
        deepResources.push(result);
        addCandidates(result.candidates, result.meta);
        collectPage(finalRootUrl, result);
        if (depth < WEB_SOURCE_LIMITS.maxDepth) enqueue(result.links, frontier);
      }
    }
  }

  // Busca funda: se a leitura normal achou pouco ou nada, nao desiste.
  // Entra em sitemap inteiro, robots, feeds, WordPress/API, scripts,
  // players externos embutidos, subdominios e caminhos comuns de video,
  // seguindo links bem mais fundo antes de dizer que nao tem video.
  if (!rootPage.document && !rootPage.directVideo) {
    const deepDeadline = Date.now() + WEB_SOURCE_LIMITS.deepScanExtraMs;
    type DeepJob = { url: string; depth: number; score: number; context?: PlayerContext };
    const deepVisited = new Set<string>(visited);
    let deepQueue: DeepJob[] = [];
    const enqueueDeep = (urls: Array<string | PlayerContext>, depth: number, score: number) => {
      for (const entry of urls) {
        const raw = typeof entry === 'string' ? entry : entry.url;
        const context = typeof entry === 'string' ? undefined : entry;
        try {
          const url = parsePublicUrl(raw);
          if (context && (isProtectedOfficialHost(url.hostname) || AUTH_PATH_RE.test(url.pathname))) {
            collectOfficialContext(finalRootUrl, context);
            const title = usableTitle(context.title) || officialSlugTitle(url);
            if (title) addCandidates([{
              url: url.toString(), title, posterUrl: context.posterUrl || '',
              pageUrl: context.refererUrl || finalRootUrl, kind: 'link', context: title,
              documentLink: true, provenVideo: false, officialOnly: true,
              officialPageUrl: cleanOfficialPageUrl(url.toString()) || undefined,
              refererUrl: context.refererUrl,
            }], rootPage.meta);
            continue;
          }
          if (isVideoUrl(url)) {
            addCandidates([{
              url: url.toString(), title: context?.title || '', posterUrl: context?.posterUrl || '',
              pageUrl: context?.refererUrl || finalRootUrl, kind: 'link',
              context: usableTitle(context?.title || ''),
              documentLink: Boolean(context?.title), provenVideo: true,
              officialPageUrl: context?.officialPageUrl
                || cleanOfficialPageUrl(context?.refererUrl || '') || undefined,
              serverIndex: context?.serverIndex,
              refererUrl: context?.refererUrl, originUrl: context?.refererUrl,
            }], rootPage.meta);
            continue;
          }
          const key = `${canonicalUrlKey(url)}|${context?.title || ''}`;
          if (deepVisited.has(key)) continue;
          deepVisited.add(key);
          const hint = LINK_HINT_RE.test(`${url.hostname}${url.pathname}`) || PLAYER_HINT_RE.test(`${url.hostname}${url.pathname}`) ? 20 : 0;
          deepQueue.push({ url: url.toString(), depth, score: score + hint + (context?.title ? 30 : 0) - depth * 2, context });
        } catch { /* endereco fora */ }
      }
    };
    for (const page of deepResources) {
      enqueueDeep(page.playerLinks, 1, 50);
      enqueueDeep(page.feeds, 1, 35);
      enqueueDeep(page.scripts, 1, 25);
      enqueueDeep(page.links, 1, 20);
      enqueueDeep(page.externalLinks || [], 1, 34);
    }
    enqueueDeep(deepSeedUrls(finalRootUrl), 1, 30);
    enqueueDeep(await sitemapLinks(finalRootUrl, deepDeadline, true), 1, 28);
    let deepPages = 0;
    while (deepQueue.length && deepPages < WEB_SOURCE_LIMITS.deepMaxPages && found.size < WEB_SOURCE_LIMITS.maxItems) {
      if (Date.now() > deepDeadline - 1000) break;
      deepQueue.sort((a, b) => b.score - a.score);
      const batch = deepQueue.splice(0, Math.min(WEB_SOURCE_LIMITS.deepConcurrency, WEB_SOURCE_LIMITS.deepMaxPages - deepPages));
      deepPages += batch.length;
      const results = await Promise.all(batch.map(async (job) => {
        try { return { job, result: await fetchPage(job.url, finalRootUrl, deepDeadline, 0, job.context) }; }
        catch { return { job, result: null }; }
      }));
      for (const { job, result } of results) {
        if (!result) continue;
        deepResources.push(result);
        addCandidates(result.candidates, result.meta);
        collectPage(finalRootUrl, result);
        if (job.depth >= WEB_SOURCE_LIMITS.deepMaxDepth) continue;
        enqueueDeep(result.playerLinks, job.depth + 1, 50);
        enqueueDeep(result.feeds, job.depth + 1, 35);
        enqueueDeep(result.scripts, job.depth + 1, 25);
        enqueueDeep(result.links, job.depth + 1, 20);
        enqueueDeep(result.externalLinks || [], job.depth + 1, 34);
        // Player externo pode apontar para outro player: segue tambem.
        const pageUrl = new URL(result.finalUrl);
        if (!sameRegistrableSite(pageUrl, new URL(finalRootUrl))) {
          enqueueDeep(extractPlayerLinks('', result.finalUrl), job.depth + 1, 10);
        }
      }
    }
  }

  await probeFoundGroups();
  void startDriveIndex(finalRootUrl, rootPage);
  if (mediaToken) void startDriveMaterialize(finalRootUrl, mediaToken);
  for (const page of deepResources) collectPage(finalRootUrl, page);
  const driveIndex = await driveIndexWait(finalRootUrl, 2500);
  if (!found.size && !driveIndex.length) scheduleSourceRetry(finalRootUrl, mediaToken);
  return sourceFromFound(finalRootUrl, rootPage, found, driveIndex, driveIndexSnapshot(finalRootUrl).complete);
}

function sourceFromFound(finalRootUrl: string, rootPage: PageResult | null, found: Map<string, FoundVideo>, driveIndex: DriveIndexEntry[] = [], driveIndexComplete = false): WebSource {
  const { host, sourceId } = sourceIdentity(finalRootUrl);
  const isPdfFile = /\/pdf-import\//.test(finalRootUrl);
  const isPdf = isPdfFile || Boolean(rootPage?.document && (rootPage.pdfLinkCount || /\.pdf$/i.test(new URL(finalRootUrl).pathname) || isGoogleDriveHost(new URL(finalRootUrl).hostname)));
  const siteTitle =
    (isPdf ? (rootPage?.meta.title || driveIndexState(finalRootUrl).rootTitle) : '') ||
    rootPage?.meta.siteName ||
    driveIndexState(finalRootUrl).rootTitle ||
    usableTitle((rootPage?.meta.title || '').split(/\s+[|\-–—:]\s+/)[0] || '') ||
    (isPdf ? 'PDF' : host);
  const now = Date.now();
  const foundItems = [...found.values()]
    .filter((video) => !video.needsProbe || video.provenVideo)
    .sort((a, b) => a.order - b.order)
    .map((video) => itemFromFoundVideo(video, sourceId, siteTitle, now))
    .filter(isRealSourceWork);
  const snapshot = driveMaterializedSnapshot(finalRootUrl);
  const merged = [...new Map(
    [...snapshot.items, ...foundItems].map((item) => [item.videoKey, { ...item, channelId: sourceId, channelName: siteTitle }]),
  ).values()];
  const items = groupWebServerAlternatives(merged);
  const mergedDriveIndex = [...new Map(
    [...driveIndexSnapshot(finalRootUrl).entries, ...driveIndex].map((entry) => [`${entry.kind}:${entry.id}`, entry]),
  ).values()];
  return {
    id: sourceId,
    title: siteTitle,
    url: finalRootUrl,
    host: isPdfFile ? 'PDF' : host,
    sourceKind: isPdfFile ? 'pdf-file' : isPdf ? 'pdf' : 'website',
    openMode: 'internal',
    pdfLinkCount: driveIndexState(finalRootUrl).pdfLinkCount || rootPage?.pdfLinkCount || undefined,
    items,
    driveIndex: mergedDriveIndex,
    driveLinkCount: mergedDriveIndex.length,
    linkCount: mergedDriveIndex.length,
    driveIndexUpdatedAt: now,
    driveIndexComplete,
    addedAt: now,
    updatedAt: now,
  };
}

// ---------------------------------------------------------------------------
// Stream: proxy com Range, HEAD e manifest HLS reescrito
// ---------------------------------------------------------------------------

export function proxyStreamUrl(
  absoluteUrl: string,
  mediaToken: string,
  refererUrl = '',
  originUrl = '',
): string {
  if (mediaToken === 'trailer') return `/api/trailer/stream?url=${encodeURIComponent(absoluteUrl)}`;
  const ref = safeReferer(refererUrl);
  const oref = safeReferer(originUrl);
  return `/api/web-source/stream?url=${encodeURIComponent(absoluteUrl)}&mt=${encodeURIComponent(mediaToken)}`
    + (ref ? `&ref=${encodeURIComponent(ref.toString())}` : '')
    + (oref ? `&oref=${encodeURIComponent(oref.toString())}` : '');
}

/** Toda URI do manifest (segmentos, variantes, chave, mapa, legendas) volta pelo proxy. */
export function rewriteHlsManifest(manifest: string, manifestUrl: string, mediaToken: string, refererUrl = '', originUrl = ''): string {
  const rewrite = (raw: string): string => {
    const value = raw.trim();
    if (!value || value.startsWith('data:')) return raw;
    const resolved = resolveUrl(value, manifestUrl);
    if (!resolved) return raw;
    // Mesmo destino privado vira proxy: quem bloqueia e o stream, nao o
    // navegador da pessoa buscando endereco interno por conta propria.
    return proxyStreamUrl(resolved.toString(), mediaToken, refererUrl || manifestUrl, originUrl);
  };
  return String(manifest || '')
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        return line.replace(/URI=(?:"([^"]*)"|'([^']*)'|([^\s,]+))/gi,
          (_m, dq: string, sq: string, bare: string) => `URI="${rewrite(dq ?? sq ?? bare ?? '')}"`);
      }
      return rewrite(trimmed);
    })
    .join('\n');
}

export function rewriteDashManifest(manifest: string, manifestUrl: string, mediaToken: string, refererUrl = '', originUrl = ''): string {
  // BaseURL hierárquico (MPD > Period > AdaptationSet > Representation)
  // é resolvido aqui, antes do proxy: template de segmento nunca pode
  // cair depois da query da URL do proxy. SegmentTemplate/SegmentList/
  // SegmentBase saem com media/initialization/sourceURL já absolutos
  // pelo proxy (placeholder $Number$ visível para o player trocar) e
  // os BaseURL de diretório são removidos para o player não resolver
  // de novo contra o endereço errado.
  const protect = (value: string) => {
    const placeholders: string[] = [];
    const protectedValue = value.replace(/\$[A-Za-z]+(?:%[^$]+)?\$/g, (match) => {
      placeholders.push(match);
      return `__YC_DASH_${placeholders.length - 1}__`;
    });
    return { protectedValue, placeholders };
  };
  const restore = (value: string, placeholders: string[]) => {
    let out = value;
    placeholders.forEach((placeholder, index) => {
      out = out.replaceAll(`__YC_DASH_${index}__`, placeholder);
    });
    return out;
  };
  const resolveAgainst = (raw: string, base: string): string => {
    const value = decodeHtmlEntities(raw.trim());
    if (!value || value.startsWith('data:')) return '';
    const { protectedValue, placeholders } = protect(value);
    const baseProtected = protect(base);
    const resolved = resolveUrl(protectedValue, baseProtected.protectedValue);
    if (!resolved) return '';
    // BaseURL de diretório com token na query: o segmento herda a
    // query quando o template não traz a própria.
    try {
      const baseUrl = new URL(baseProtected.protectedValue);
      if (baseUrl.search && !resolved.search
        && !/^[a-z][a-z0-9+.-]*:/i.test(protectedValue)
        && !protectedValue.startsWith('//')) {
        resolved.search = baseUrl.search;
      }
    } catch { /* base já validada pelo resolveUrl */ }
    return restore(resolved.toString(), [...placeholders, ...baseProtected.placeholders]);
  };
  const rewriteAgainst = (raw: string, base: string): string => {
    const absolute = resolveAgainst(raw, base);
    if (!absolute) return raw;
    const { protectedValue, placeholders } = protect(absolute);
    const proxied = proxyStreamUrl(protectedValue, mediaToken, refererUrl || manifestUrl, originUrl);
    return restore(proxied, placeholders).replace(/&/g, '&amp;');
  };

  interface DashNode {
    name: string;
    attrs: string;
    children: Array<DashNode | string>;
    selfClosing: boolean;
  }
  const text = String(manifest || '');
  const root: DashNode = { name: '#root', attrs: '', children: [], selfClosing: false };
  const stack: DashNode[] = [root];
  const tokenRe = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<\/([A-Za-z0-9_:-]+)\s*>|<([A-Za-z0-9_:-]+)((?:\s+[^<>]*?)?)(\/?)>|[^<]+|</g;
  for (const m of text.matchAll(tokenRe)) {
    const token = m[0];
    const parent = stack[stack.length - 1];
    if (m[1]) {
      // Fecha o elemento correspondente (tolera manifesto imperfeito).
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].name.toLowerCase() === m[1].toLowerCase()) {
          stack.length = k;
          break;
        }
      }
      continue;
    }
    if (m[2]) {
      const node: DashNode = {
        name: m[2], attrs: m[3] || '', children: [], selfClosing: m[4] === '/',
      };
      parent.children.push(node);
      if (!node.selfClosing) stack.push(node);
      continue;
    }
    parent.children.push(token);
  }

  const localName = (name: string) => name.split(':').pop()?.toLowerCase() || '';
  const nodeText = (node: DashNode): string =>
    node.children.filter((child): child is string => typeof child === 'string').join('').trim();
  const hasDescendant = (node: DashNode, names: string[]): boolean =>
    node.children.some((child) => typeof child !== 'string'
      && (names.includes(localName(child.name)) || hasDescendant(child, names)));

  // SegmentTemplate compartilhado com BaseURL diferente embaixo
  // (Representation com diretório próprio): desce uma cópia do
  // template para cada nível até a Representation, para cada cópia
  // resolver contra a BaseURL certa em vez de uma só para todas.
  const pushTemplatesDown = (node: DashNode): void => {
    for (const child of node.children) {
      if (typeof child !== 'string') pushTemplatesDown(child);
    }
    const templateIndex = node.children.findIndex((child) =>
      typeof child !== 'string' && localName(child.name) === 'segmenttemplate');
    if (templateIndex < 0) return;
    const targets = node.children.filter((child): child is DashNode =>
      typeof child !== 'string'
      && ['period', 'adaptationset', 'representation'].includes(localName(child.name)));
    if (!targets.length) return;
    const descendantBase = targets.some((target) => hasDescendant(target, ['baseurl']));
    if (!descendantBase) return;
    const template = node.children[templateIndex] as DashNode;
    for (const target of targets) {
      const hasOwn = target.children.some((child) =>
        typeof child !== 'string' && localName(child.name) === 'segmenttemplate');
      if (!hasOwn) {
        target.children.push(JSON.parse(JSON.stringify(template)) as DashNode);
      }
      pushTemplatesDown(target);
    }
    node.children.splice(templateIndex, 1);
  };
  pushTemplatesDown(root);

  const serialize = (node: DashNode, parentBase: string, ancestorHasTemplate: boolean): string => {
    if (node.name === '#root') {
      return node.children.map((child) =>
        typeof child === 'string' ? child : serialize(child, parentBase, false)).join('');
    }
    const name = localName(node.name);
    // BaseURL filho direto define a base deste nível para os filhos.
    let effectiveBase = parentBase;
    const baseChildren = node.children.filter((child): child is DashNode =>
      typeof child !== 'string' && localName(child.name) === 'baseurl');
    if (baseChildren.length) {
      const resolved = resolveAgainst(nodeText(baseChildren[0]), parentBase);
      if (resolved) effectiveBase = resolved;
    }
    const ownTemplate = ['segmenttemplate', 'segmentlist', 'segmentbase'].includes(name)
      || hasDescendant(node, ['segmenttemplate', 'segmentlist', 'segmentbase']);
    let attrs = node.attrs;
    if (['segmenttemplate', 'segmenturl', 'initialization'].includes(name)) {
      attrs = attrs.replace(/\b(media|initialization|sourceURL)\s*=\s*"([^"]*)"/gi,
        (_m, attrName: string, uri: string) =>
          `${attrName}="${rewriteAgainst(uri, effectiveBase)}"`);
      attrs = attrs.replace(/\b(media|initialization|sourceURL)\s*=\s*'([^']*)'/gi,
        (_m, attrName: string, uri: string) =>
          `${attrName}="${rewriteAgainst(uri, effectiveBase)}"`);
    }
    if (name === 'baseurl') {
      // Representation sem template: o BaseURL é o próprio arquivo,
      // sai absoluto pelo proxy. Diretório de nível superior some,
      // porque os segmentos já foram resolvidos contra ele.
      const isMediaFile = !ancestorHasTemplate
        && /\.[a-z0-9]{2,8}(?:[?#]|$)/i.test(nodeText(node));
      if (!isMediaFile) return '';
      const rewritten = rewriteAgainst(nodeText(node), parentBase);
      return `<${node.name}${attrs}>${rewritten}</${node.name}>`;
    }
    const inner = node.children.map((child) =>
      typeof child === 'string'
        ? child
        : serialize(child, effectiveBase, ancestorHasTemplate || ownTemplate)).join('');
    if (node.selfClosing && !inner) return `<${node.name}${attrs}/>`;
    return `<${node.name}${attrs}>${inner}</${node.name}>`;
  };
  return serialize(root, manifestUrl, false);
}

function inferContentType(url: URL, upstreamType: string): string {
  const type = upstreamType.split(';')[0].trim().toLowerCase();
  if (type && type !== 'application/octet-stream' && type !== 'binary/octet-stream') return upstreamType;
  const path = url.pathname.toLowerCase();
  if (path.endsWith('.m3u8')) return 'application/vnd.apple.mpegurl';
  if (path.endsWith('.mpd')) return 'application/dash+xml';
  if (path.endsWith('.ts')) return 'video/mp2t';
  if (path.endsWith('.m4s') || path.endsWith('.mp4')) return 'video/mp4';
  if (path.endsWith('.webm')) return 'video/webm';
  if (path.endsWith('.mov')) return 'video/quicktime';
  if (path.endsWith('.m4v')) return 'video/x-m4v';
  if (path.endsWith('.aac')) return 'audio/aac';
  if (path.endsWith('.mp3')) return 'audio/mpeg';
  if (path.endsWith('.vtt')) return 'text/vtt; charset=utf-8';
  return type || 'application/octet-stream';
}

const streamInFlightByUser = new Map<string, number>();
let streamInFlightTotal = 0;

export async function streamWebSource(
  req: Request,
  res: Response,
  rawUrl: string,
  mediaToken: string,
  uid: string,
  refererUrl = '',
  originUrl = '',
): Promise<void> {
  const perUser = streamInFlightByUser.get(uid) || 0;
  if (perUser >= 64 || streamInFlightTotal >= 256) {
    res.status(429).json({ error: 'Muitas reproduções ao mesmo tempo. Tente de novo em instantes.' });
    return;
  }
  streamInFlightByUser.set(uid, perUser + 1);
  streamInFlightTotal += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    streamInFlightTotal = Math.max(0, streamInFlightTotal - 1);
    const left = (streamInFlightByUser.get(uid) || 1) - 1;
    if (left <= 0) streamInFlightByUser.delete(uid);
    else streamInFlightByUser.set(uid, left);
  };
  res.on('close', release);
  res.on('finish', release);

  try {
    const target = parsePublicUrl(rawUrl); // 400 antes da rede
    if (isProtectedOfficialHost(target.hostname) || AUTH_PATH_RE.test(target.pathname)) {
      res.status(502).json({ error: 'Esse vídeo só abre no site oficial.' });
      return;
    }
    // Referer/Origin do player também passam pela mesma validação
    // pública: endereço privado aqui é recusado, nunca usado.
    if (refererUrl) parsePublicUrl(refererUrl);
    if (originUrl) parsePublicUrl(originUrl);
    const isHead = req.method === 'HEAD';
    const range = typeof req.headers.range === 'string' ? req.headers.range : '';
    const playerCookie = playerCookiesFor(target.toString(), refererUrl);
    const headers: Record<string, string> = {
      ...baseHeaders(target, '*/*', refererUrl, originUrl),
      ...(playerCookie ? { Cookie: playerCookie } : {}),
      // Sem Accept-Encoding: o corpo vai direto, sem baixar nem recomprimir.
    };
    if (range && !isHead && !/\.(?:m3u8|mpd)$/i.test(target.pathname)) {
      headers.Range = range;
      if (typeof req.headers['if-range'] === 'string') headers['If-Range'] = req.headers['if-range'];
    }

    let upstream = await fetchPublic(target.toString(), {
      method: isHead ? 'HEAD' : 'GET',
      headers,
      timeoutMs: WEB_SOURCE_LIMITS.streamHeaderTimeoutMs,
    });
    // Servidor que nao aceita HEAD: busca de verdade e entrega so os cabecalhos.
    if (isHead && (upstream.status === 405 || upstream.status === 501)) {
      upstream.body.destroy();
      upstream = await fetchPublic(target.toString(), {
        method: 'GET',
        headers,
        timeoutMs: WEB_SOURCE_LIMITS.streamHeaderTimeoutMs,
      });
    }

    rememberPlayerCookies(upstream.url.toString(), refererUrl, upstream.headers);
    const upstreamType = String(upstream.headers['content-type'] || '');
    const contentType = inferContentType(upstream.url, upstreamType);
    let isHlsManifest =
      upstream.url.pathname.toLowerCase().endsWith('.m3u8') || contentType.toLowerCase().includes('mpegurl');
    let isDashManifest =
      upstream.url.pathname.toLowerCase().endsWith('.mpd') || contentType.toLowerCase().includes('dash+xml');
    let isManifest = isHlsManifest || isDashManifest;
    let preloadedManifestText = '';
    let peekedBuffer: Buffer | null = null;
    let peekedRest: AsyncIterator<Buffer> | null = null;
    let peekDecoded = false;

    if (upstream.status !== 200 && upstream.status !== 206) {
      upstream.body.destroy();
      res.status(upstream.status === 404 ? 404 : 502).json({ error: 'Esse vídeo não está mais disponível no site.' });
      return;
    }
    const bareType = contentType.split(';')[0].trim().toLowerCase();
    // Manifesto sem extensão, servido como text/plain/octet-stream:
    // fareja o começo do corpo. Se não for manifesto, o pedaço lido
    // volta para o pipe (vídeo sem extensão continua tocando).
    const sniffableType = !bareType
      || ['text/plain', 'application/octet-stream', 'binary/octet-stream',
        'application/xml', 'text/xml', 'application/x-mpegurl'].includes(bareType);
    const rangeFromStart = !range || /^bytes=0-/.test(range);
    if (!isManifest && sniffableType && rangeFromStart
      && !hasNonVideoExtension(upstream.url.pathname)) {
      if (isHead) {
        upstream.body.destroy();
        const { Range: _range, 'If-Range': _ifRange, ...getHeaders } = headers;
        upstream = await fetchPublic(upstream.url.toString(), {
          method: 'GET', headers: getHeaders,
          timeoutMs: WEB_SOURCE_LIMITS.streamHeaderTimeoutMs,
        });
        rememberPlayerCookies(upstream.url.toString(), refererUrl, upstream.headers);
        if (upstream.status !== 200 && upstream.status !== 206) {
          upstream.body.destroy();
          res.status(502).json({ error: 'Esse vídeo não está mais disponível no site.' });
          return;
        }
      }
      const encoding = String(upstream.headers['content-encoding'] || '').toLowerCase();
      let source: NodeJS.ReadableStream = upstream.body;
      if (encoding.includes('gzip') || encoding.includes('x-gzip')) {
        source = upstream.body.pipe(zlib.createGunzip()); peekDecoded = true;
      } else if (encoding.includes('deflate')) {
        source = upstream.body.pipe(zlib.createInflate()); peekDecoded = true;
      } else if (encoding.includes('br')) {
        source = upstream.body.pipe(zlib.createBrotliDecompress()); peekDecoded = true;
      }
      const iterator = (source as AsyncIterable<Buffer>)[Symbol.asyncIterator]();
      const chunks: Buffer[] = [];
      let peeked = 0;
      while (peeked < 8192) {
        const next = await iterator.next();
        if (next.done) break;
        const chunk = Buffer.from(next.value as Buffer);
        chunks.push(chunk);
        peeked += chunk.length;
      }
      peekedBuffer = Buffer.concat(chunks);
      peekedRest = iterator;
      const kind = sniffManifestKind(decodeText(peekedBuffer, upstreamType));
      if (kind) {
        isHlsManifest = kind === 'hls';
        isDashManifest = kind === 'dash';
        isManifest = true;
        const rest: Buffer[] = [peekedBuffer];
        let total = peekedBuffer.length;
        while (total < WEB_SOURCE_LIMITS.manifestBytes) {
          const next = await iterator.next();
          if (next.done) break;
          const chunk = Buffer.from(next.value as Buffer);
          rest.push(chunk);
          total += chunk.length;
        }
        upstream.body.destroy();
        preloadedManifestText = decodeText(Buffer.concat(rest), upstreamType);
        peekedBuffer = null;
        peekedRest = null;
      } else if (bareType.startsWith('text/') || bareType.endsWith('/xml')) {
        // Texto que não é manifesto nem vídeo: não vira stream.
        if (!looksLikeVideoMagic(peekedBuffer) && !isVideoUrl(upstream.url)) {
          upstream.body.destroy();
          res.status(502).json({ error: 'Esse link não devolveu um vídeo. Talvez ele tenha expirado no site.' });
          return;
        }
      }
    }
    const peekedVideo = Boolean(peekedBuffer && looksLikeVideoMagic(peekedBuffer));
    if (!isManifest && !peekedVideo && (hasNonVideoExtension(upstream.url.pathname) || isNonVideoMime(bareType)
      || (!isVideoUrl(upstream.url) && (bareType === 'text/html' || bareType === 'application/json')))) {
      upstream.body.destroy();
      res.status(502).json({ error: 'Esse link não devolveu um vídeo. Talvez ele tenha expirado no site.' });
      return;
    }

    if (isManifest) {
      // Manifest e texto pequeno: le com teto, reescreve e devolve. No HEAD
      // o corpo nao vem, entao busca o manifest para saber o tamanho final.
      if (isHead && !preloadedManifestText) {
        upstream.body.destroy();
        upstream = await fetchPublic(upstream.url.toString(), {
          method: 'GET',
          headers,
          timeoutMs: WEB_SOURCE_LIMITS.streamHeaderTimeoutMs,
        });
        if (upstream.status !== 200) {
          upstream.body.destroy();
          res.status(502).json({ error: 'Esse vídeo não está mais disponível no site.' });
          return;
        }
      }
      const text = preloadedManifestText || decodeText(
        (await readBodyCapped(upstream, WEB_SOURCE_LIMITS.manifestBytes, Date.now() + 20000)).buffer,
        upstreamType,
      );
      const validManifest = isDashManifest
        ? /<MPD[\s>]/i.test(text)
        : text.trimStart().startsWith('#EXTM3U');
      if (!validManifest) {
        res.status(502).json({ error: 'Esse link não devolveu um vídeo. Talvez ele tenha expirado no site.' });
        return;
      }
      if (/SAMPLE-AES|ContentProtection|widevine|fairplay|playready/i.test(text)) {
        res.status(502).json({ error: 'Esse vídeo só abre no site oficial.' });
        return;
      }
      if (isHlsManifest && /#EXT-X-ENDLIST/.test(text)) {
        const duration = [...text.matchAll(/#EXTINF:([\d.]+)/g)]
          .reduce((sum, m) => sum + (Number.parseFloat(m[1]) || 0), 0);
        if (duration > 0 && duration < 120) {
          res.status(502).json({ error: 'Esse vídeo é curto demais para ser filme ou série.' });
          return;
        }
      }
      const rewritten = isDashManifest
        ? rewriteDashManifest(text, upstream.url.toString(), mediaToken, refererUrl, originUrl)
        : rewriteHlsManifest(text, upstream.url.toString(), mediaToken, refererUrl, originUrl);
      res.status(200);
      res.setHeader('Content-Type', isDashManifest ? 'application/dash+xml' : 'application/vnd.apple.mpegurl');
      res.setHeader('Cache-Control', 'private, max-age=30');
      res.setHeader('Content-Length', String(Buffer.byteLength(rewritten)));
      if (isHead) { res.end(); return; }
      res.end(rewritten);
      return;
    }

    res.status(!peekDecoded && upstream.status === 206 ? 206 : 200);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', String(upstream.headers['accept-ranges'] || 'bytes'));
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('X-Accel-Buffering', 'no');
    for (const name of ['content-range', 'content-length', 'etag', 'last-modified', 'content-encoding']) {
      if (peekDecoded && (name === 'content-range' || name === 'content-length'
        || name === 'content-encoding')) continue;
      const value = upstream.headers[name];
      if (value) res.setHeader(name, value);
    }
    if (isHead) {
      upstream.body.destroy();
      res.end();
      return;
    }
    // Pipe direto com backpressure; fechar a aba derruba o upstream junto.
    upstream.body.setTimeout?.(WEB_SOURCE_LIMITS.streamIdleTimeoutMs, () => upstream.body.destroy());
    res.on('close', () => { if (!res.writableFinished) upstream.body.destroy(); });
    if (peekedBuffer && peekedRest) {
      const first = peekedBuffer;
      const rest = peekedRest;
      const body = Readable.from((async function* () {
        yield first;
        for (;;) {
          const next = await rest.next();
          if (next.done) break;
          yield Buffer.from(next.value as Buffer);
        }
      })());
      body.on('error', () => { if (!res.writableEnded) res.end(); });
      body.pipe(res);
      return;
    }
    upstream.body.on('error', () => { if (!res.writableEnded) res.end(); });
    upstream.body.pipe(res);
  } catch (err) {
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }
    if (err instanceof WebSourceError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    res.status(502).json({ error: 'Não consegui buscar esse vídeo no site agora.' });
  }
}


// Formato que o aparelho não toca (DASH, MKV, AVI, TS...): o servidor
// converte para MP4 fragmentado no mesmo player. O ffmpeg só enxerga o
// proxy local autenticado; cada segmento continua validado contra SSRF.
export async function transcodeWebSource(
  req: Request,
  res: Response,
  rawUrl: string,
  mediaToken: string,
  uid: string,
  port: number,
  refererUrl = '',
  originUrl = '',
): Promise<void> {
  void uid;
  try {
    parsePublicUrl(rawUrl);
    if (refererUrl) parsePublicUrl(refererUrl);
    if (originUrl) parsePublicUrl(originUrl);
  } catch (err) {
    res.status(err instanceof WebSourceError ? err.status : 400)
      .json({ error: err instanceof Error ? err.message : 'Link inválido.' });
    return;
  }
  const startSec = Math.max(0, Number.parseFloat(String(req.query.start || '0')) || 0);
  const input = `http://127.0.0.1:${port}${proxyStreamUrl(rawUrl, mediaToken, refererUrl, originUrl)}`;
  const args = [
    '-hide_banner', '-loglevel', 'error',
    '-analyzeduration', '500000', '-probesize', '500000',
    '-seekable', '1',
    ...(startSec > 0 ? ['-ss', startSec.toFixed(2)] : []),
    '-i', input,
    '-sn', '-vf', "scale=w='min(1920,iw)':h=-2", '-map', '0:v:0', '-map', '0:a:0?',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency',
    '-crf', '20', '-pix_fmt', 'yuv420p', '-profile:v', 'main', '-level', '4.1',
    '-c:a', 'aac', '-ac', '2', '-b:a', '160k',
    '-avoid_negative_ts', 'make_zero',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '500000',
    '-f', 'mp4', 'pipe:1',
  ];
  streamFfmpegWithRetry(res, args);
}

// ---------------------------------------------------------------------------
// Busca individual por obra numa fonte ja adicionada: rapida e focada no
// titulo aberto, sem varrer o site inteiro ao adicionar a fonte.
// ---------------------------------------------------------------------------

const TITLE_STOPWORDS = new Set([
  'de', 'da', 'do', 'das', 'dos', 'e', 'the', 'of', 'and', 'o', 'a', 'os',
  'as', 'um', 'uma', 'para', 'com', 'em', 'no', 'na', 'nos', 'nas', 'ao', 'aos',
]);
function normalizedWords(text: string): string[] {
  // Número de um dígito fica: é o que separa "Esqueceram de Mim" da
  // continuação "Esqueceram de Mim 2".
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => (word.length > 1 || /^\d$/.test(word)) && !TITLE_STOPWORDS.has(word));
}

/**
 * Título procurado seguido de número/parte N no texto candidato é
 * continuação, não a obra base: subconjunto não casa.
 */
export function sequelAfterTitle(wanted: string[], candidateText: string): boolean {
  let decoded = candidateText;
  try { decoded = decodeURIComponent(candidateText); } catch { /* texto cru */ }
  const sequence = normalizedWords(decoded.replace(/[-_]+/g, ' '));
  for (let i = 0; i + wanted.length <= sequence.length; i++) {
    if (!wanted.every((word, j) => sequence[i + j] === word)) continue;
    const next = sequence[i + wanted.length];
    const afterNext = sequence[i + wanted.length + 1];
    if (next && (/^\d+$/.test(next) || /^[ivxlcdm]+$/.test(next))) return true;
    if (next && ['parte', 'part', 'capitulo', 'chapter', 'volume', 'vol'].includes(next)
      && afterNext && (/^\d+$/.test(afterNext) || /^[ivxlcdm]+$/.test(afterNext))) return true;
    return false;
  }
  return false;
}

export async function findInWebSource(rawUrl: string, terms: string[], mediaToken = '', suppliedIndex: DriveIndexEntry[] = []): Promise<VideoItem[]> {
  if (isYouTubeSourceUrl(rawUrl)) return [];
  const deadline = Date.now() + 60000;
  const rootParsed = parsePublicUrl(rawUrl);
  const rootUrl = rootParsed.toString();
  const allTerms = [...new Set(terms.flatMap((term) => titleAliases(term)))];
  const termWords = allTerms.map(normalizedWords).filter((words) => words.length);
  if (!termWords.length) return [];
  const overlap = (text: string) => {
    let decoded = text;
    try { decoded = decodeURIComponent(text); } catch { /* texto cru mesmo */ }
    const words = new Set(normalizedWords(decoded.replace(/[-_]+/g, ' ')));
    return Math.max(...termWords.map((wanted) => wanted.filter((word) => words.has(word)).length / wanted.length), 0);
  };
  // Associação firme, varredura livre: a página continua sendo lida sem
  // restrição nenhuma, mas mídia só entra na obra quando o título dela
  // (PT, EN ou original) casa inteiro no título/contexto/link. Antes
  // bastava 1 palavra igual e entrava um monte de coisa aleatória.
  const strongMatch = (text: string) => {
    let decoded = text;
    try { decoded = decodeURIComponent(text); } catch { /* texto cru mesmo */ }
    const sequence = normalizedWords(decoded.replace(/[-_]+/g, ' '));
    const words = new Set(sequence);
    // Subconjunto não casa continuação: título procurado seguido de
    // número/romano ou "parte N" é outra obra ("Esqueceram de Mim 2",
    // "Filme Parte 2" não entram no card base).
    return termWords.some((wanted) => {
      if (sequelAfterTitle(wanted, text)) return false;
      const matched = wanted.filter((word) => words.has(word)).length;
      return matched === wanted.length
        || (wanted.length >= 4 && matched >= wanted.length - 1);
    });
  };
  const genericCandidate = (title: string) => {
    const words = normalizedWords(title || '');
    return words.length <= 2
      || words.every((word) => ['episodio', 'episode', 'temporada', 'season', 'parte', 'part', 'capitulo', 'dublado', 'legendado', 'assistir', 'online', 'completo', 'video', 'filme', 'serie'].includes(word) || /^\d+$/.test(word));
  };

  const found = new Map<string, FoundVideo>();
  const pendingProbe: FoundVideo[] = [];
  let order = 0;
  const addMatching = (candidates: VideoCandidate[], page: PageResult) => {
    // Página da obra (não página de busca, cujo título repete a procura)
    // identifica os candidatos genéricos dela, tipo "Episódio 3".
    const isSearchPage = /[?&](s|q|search|busca|pesquisa)=|wp-json/i.test(page.finalUrl);
    const pageMatches = !isSearchPage
      && (strongMatch(page.finalUrl) || strongMatch(page.meta.title));
    for (const candidate of candidates) {
      const ownMatch = strongMatch(candidate.title)
        || strongMatch(candidate.url);
      if (!ownMatch && !(pageMatches && genericCandidate(candidate.title))) continue;
      const url = new URL(candidate.url);
      const key = canonicalUrlKey(url);
      if (found.has(key)) continue;
      const entry: FoundVideo = {
        url: candidate.url,
        title: usableTitle(candidate.title)
          || (pageMatches ? usableTitle(page.meta.title) : '')
          || (isWorkTitle(cleanWorkTitle(prettifyFileName(url)))
            && !isRandomCodeTitle(prettifyFileName(url)) ? prettifyFileName(url) : '')
          || usableTitle(allTerms[0] || '') || prettifyFileName(url),
        posterUrl: candidate.posterUrl,
        order: order++,
        context: usableTitle(candidate.title),
        documentLink: candidate.documentLink,
        provenVideo: candidate.officialOnly ? false : candidate.provenVideo,
        officialPageUrl: cleanOfficialPageUrl(
          candidate.officialPageUrl || candidate.originUrl || candidate.pageUrl || '',
        ) || undefined,
        officialOnly: candidate.officialOnly || undefined,
        serverIndex: candidate.serverIndex,
        refererUrl: candidate.refererUrl,
        originUrl: candidate.originUrl,
        needsProbe: candidate.needsProbe || undefined,
      };
      // Endpoint provável que casa com a obra: prova leve antes de
      // virar item, mas não é descartado antes da prova.
      if (entry.needsProbe && !entry.provenVideo) pendingProbe.push(entry);
      else found.set(key, entry);
    }
  };

  const driveContexts: DriveIndexEntry[] = [];
  const collectDrive = (page: PageResult) => {
    collectPage(rawUrl, page);
    if (page.drive?.length) driveContexts.push(...page.drive);
  };
  // Índice salvo no cliente + cache do servidor entram antes de varrer:
  // abrir a obra resolve só os links que casam, sem baixar o resto.
  if (suppliedIndex.length) mergeDriveIndexEntries(rawUrl, suppliedIndex);
  if (mediaToken) void startDriveMaterialize(rawUrl, mediaToken);
  const matchedSnapshot = () => driveMaterializedSnapshot(rawUrl).items.filter((item) =>
    strongMatch(item.title) || strongMatch(item.rawTitle || '')
    || strongMatch(item.seriesTitle || '') || strongMatch(item.folderName || ''));
  // Já materializou e casa: devolve na hora. Antes varria o site inteiro
  // por até 60s mesmo com o vídeo na mão, e abrir a obra demorava demais.
  const alreadyMatched = matchedSnapshot();
  if (alreadyMatched.length) {
    if (!isPdfImportUrl(rawUrl)) void startDriveIndex(rawUrl);
    return alreadyMatched.filter(isRealSourceWork);
  }
  if (!isPdfImportUrl(rawUrl)) void startDriveIndex(rawUrl);
  let rootPage: PageResult | null = null;
  if (!isPdfImportUrl(rawUrl)) {
    try {
      rootPage = await fetchPage(rootUrl, rootUrl, deadline);
    } catch { /* raiz bloqueada nao encerra: sementes e sitemap ainda tentam */ }
  }
  const finalRootUrl = rootPage?.finalUrl || rootUrl;
  if (rootPage) { addMatching(rootPage.candidates, rootPage); collectDrive(rootPage); }
  if (isProtectedRootUrl(finalRootUrl)) {
    const { sourceId } = sourceIdentity(finalRootUrl);
    const host = new URL(finalRootUrl).hostname.toLowerCase().replace(/^www\./, '');
    return groupWebServerAlternatives([...found.values()]
      .sort((a, b) => a.order - b.order)
      .map((video) => itemFromFoundVideo(video, sourceId, host))
      .filter(isRealSourceWork));
  }

  const seeds = new Set<string>();
  // Todos os titulos conhecidos (portugues, ingles, original e traduzidos)
  // viram busca e caminho provavel. Antes so o primeiro termo semeava a
  // procura, entao fonte com o titulo no outro idioma nao associava.
  for (const query of [...new Set(allTerms.map((term) => term.trim()).filter(Boolean))]) {
    const slug = normalizedWords(query).join('-');
    for (const path of [
      `/?s=${encodeURIComponent(query)}`,
      `/search?q=${encodeURIComponent(query)}`,
      `/busca?q=${encodeURIComponent(query)}`,
      `/pesquisa?q=${encodeURIComponent(query)}`,
      `/wp-json/wp/v2/search?search=${encodeURIComponent(query)}&per_page=100`,
      ...(slug ? [
        `/${slug}`, `/filme/${slug}`, `/serie/${slug}`, `/assistir/${slug}`,
        `/filmes/${slug}`, `/series/${slug}`, `/assistir-filme/${slug}`,
        `/assistir-serie/${slug}`, `/watch/${slug}`, `/movie/${slug}`,
        `/movies/${slug}`, `/tv/${slug}`,
      ] : []),
    ]) seeds.add(new URL(path, finalRootUrl).toString());
  }

  type Job = { url: string; depth: number; score: number; context?: PlayerContext };
  const visited = new Set<string>([canonicalUrlKey(new URL(finalRootUrl))]);
  const queue: Job[] = [];
  const enqueue = (urls: Array<string | PlayerContext>, depth: number, bonus: number) => {
    for (const entry of urls) {
      const raw = typeof entry === 'string' ? entry : entry.url;
      const context = typeof entry === 'string' ? undefined : entry;
      try {
        const url = parsePublicUrl(raw);
        const contextMatches = Boolean(context && strongMatch(context.title));
        if (context && contextMatches
          && (isProtectedOfficialHost(url.hostname) || AUTH_PATH_RE.test(url.pathname))) {
          collectOfficialContext(rawUrl, context);
          const key = canonicalUrlKey(url);
          const title = usableTitle(context.title) || officialSlugTitle(url);
          if (title && !found.has(key)) found.set(key, {
            url: url.toString(), title, posterUrl: context.posterUrl || '',
            order: order++, context: title, documentLink: true, provenVideo: false,
            officialOnly: true,
            officialPageUrl: cleanOfficialPageUrl(url.toString()) || undefined,
            refererUrl: context.refererUrl,
          });
          continue;
        }
        if (isVideoUrl(url)) {
          if (strongMatch(url.toString()) || contextMatches) {
            const key = canonicalUrlKey(url);
            collectWebCandidates(rawUrl, [{
              url: url.toString(), title: context?.title || '', posterUrl: context?.posterUrl || '',
              pageUrl: context?.refererUrl || rootUrl, kind: 'link',
              context: usableTitle(context?.title || ''),
              documentLink: contextMatches, provenVideo: true,
              officialPageUrl: context?.officialPageUrl
                || cleanOfficialPageUrl(context?.refererUrl || '') || undefined,
              serverIndex: context?.serverIndex,
              refererUrl: context?.refererUrl, originUrl: context?.refererUrl,
            }]);
            if (!found.has(key)) found.set(key, {
              url: url.toString(),
              title: context?.title || prettifyFileName(url),
              posterUrl: context?.posterUrl || '', order: order++,
              context: usableTitle(context?.title || ''),
              officialPageUrl: context?.officialPageUrl
                || cleanOfficialPageUrl(context?.refererUrl || '') || undefined,
              serverIndex: context?.serverIndex,
              refererUrl: context?.refererUrl, originUrl: context?.refererUrl,
            });
          }
          continue;
        }
        const key = `${canonicalUrlKey(url)}|${context?.title || ''}`;
        if (visited.has(key)) continue;
        visited.add(key);
        const score = Math.max(overlap(url.toString()), context ? overlap(context.title) : 0) * 100
          + bonus + (contextMatches ? 160 : context?.title ? 25 : 0)
          + (PLAYER_HINT_RE.test(`${url.hostname}${url.pathname}`) ? 18 : 0)
          + (LINK_HINT_RE.test(url.pathname) ? 8 : 0) - depth * 4;
        queue.push({ url: url.toString(), depth, score, context });
      } catch { /* endereco fora */ }
    }
  };
  const documentRoot = Boolean(rootPage?.document) || isDocumentSourceUrl(finalRootUrl) || isPdfImportUrl(finalRootUrl);
  if (!documentRoot) enqueue([...seeds], 1, 35);
  if (rootPage) {
    enqueue(rootPage.links, 1, 10);
    enqueue(rootPage.playerLinks, 1, 25);
    enqueue(rootPage.feeds, 1, 15);
    enqueue(rootPage.scripts, 1, 12);
  }
  // Sitemap filtrado pelo titulo costuma achar a pagina da obra direto.
  if (!documentRoot) {
    try {
      const mapLinks = await sitemapLinks(finalRootUrl, Math.min(deadline, Date.now() + 15000), true);
      enqueue(mapLinks, 1, 45);
    } catch { /* sitemap e bonus */ }
  }

  let pages = 0;
  let batches = 0;
  let stagnantBatches = 0;
  let lastFoundSize = found.size + pendingProbe.length;
  while (queue.length && Date.now() < deadline - 800) {
    queue.sort((a, b) => b.score - a.score);
    // Depois das sementes, link sem relacao com o titulo nao entra.
    const batch = queue.splice(0, 6);
    if (!batch.length) break;
    pages += batch.length;
    const results = await Promise.all(batch.map(async (job) => {
      try { return { job, result: await fetchPage(job.url, finalRootUrl, deadline, 0, job.context) }; }
      catch { return { job, result: null }; }
    }));
    for (const { job, result } of results) {
      if (!result) continue;
      addMatching(result.candidates, result);
      collectDrive(result);
      
      enqueue(result.playerLinks, job.depth + 1, 30);
      enqueue(result.links, job.depth + 1, 8);
      enqueue(result.feeds, job.depth + 1, 12);
      enqueue(result.scripts, job.depth + 1, 10);
    }
    batches += 1;
    const currentSize = found.size + pendingProbe.length;
    stagnantBatches = currentSize > lastFoundSize ? 0 : stagnantBatches + 1;
    lastFoundSize = currentSize;
    // Match parcial não encerra: servidor 2 e episódios costumam vir
    // nos lotes seguintes (playerLinks enfileirados). Continua lotes
    // razoáveis até estabilizar, sem varrer o site inteiro à toa.
    if ((found.size || pendingProbe.length || matchedSnapshot().length)
      && (pages >= 48 || batches >= 8 || stagnantBatches >= 3)) break;
  }
  // Prova leve dos endpoints prováveis que casaram com a obra.
  for (let i = 0; i < pendingProbe.length; i += 8) {
    await Promise.all(pendingProbe.slice(i, i + 24).map(async (video) => {
      const probe = await probeWebStream(
        video.url, video.refererUrl || '', video.originUrl || '', 3000,
      ).catch(() => ({ valid: false } as StreamProbeResult));
      if (!probe.valid) return;
      video.provenVideo = true;
      video.needsProbe = undefined;
      found.set(canonicalUrlKey(new URL(video.url)), video);
    }));
  }
  const { host: sourceHost, sourceId: webSourceId } = sourceIdentity(finalRootUrl);
  const channelName = rootPage?.meta.siteName || driveIndexState(finalRootUrl).rootTitle || sourceHost;
  const snapshotMatched = driveMaterializedSnapshot(finalRootUrl).items.filter((item) =>
    strongMatch(item.title) || strongMatch(item.rawTitle || '')
    || strongMatch(item.seriesTitle || '') || strongMatch(item.folderName || ''));
  const webItems = groupWebServerAlternatives([...new Map([
    ...snapshotMatched,
    ...[...found.values()].sort((a, b) => a.order - b.order)
      .map((video) => itemFromFoundVideo(video, webSourceId, channelName)),
  ].map((item) => [item.videoKey, item])).values()].filter(isRealSourceWork));
  if (!mediaToken) return webItems;
  // Espera curta pelo índice de fundo só se ainda não casou nada.
  let index = driveIndexSnapshot(rawUrl).entries;
  const entryScore = (e: DriveIndexEntry) => overlap(e.title);
  // Link do Drive só entra quando o título antes dele casa inteiro com
  // a obra. Contexto/vizinho não associa; página que lista muita coisa
  // não arrasta tudo.
  const entryMatches = (e: DriveIndexEntry) => strongMatch(e.title)
    || (genericCandidate(e.title) && strongMatch(e.pageUrl));
  if (!index.some(entryMatches)) {
    index = await driveIndexWait(rawUrl, 8000);
  }
  const allEntries = [...new Map([...index, ...driveContexts].map((e) => [`${e.kind}:${e.id}`, e])).values()];
  const matchedEntries = allEntries.filter(entryMatches)
    .sort((a, b) => entryScore(b) - entryScore(a));
  if (!matchedEntries.length) return webItems;
  const host = new URL(finalRootUrl).hostname.toLowerCase().replace(/^www\./, '');
  const sourceId = webSourceId;
  const driveItems: VideoItem[] = [];
  for (let i = 0; i < matchedEntries.length; i += 16) {
    const lists = await Promise.all(matchedEntries.slice(i, i + 32).map((entry) =>
      driveItemsFromLinks({
        links: [{ kind: entry.kind, id: entry.id }],
        caption: entry.title || '',
        channelId: sourceId, channelName, mediaToken,
        date: Date.now(), messageId: 0, maxItems: Number.POSITIVE_INFINITY,
      }).catch(() => [] as VideoItem[])));
    lists.forEach((list, index) => {
      const entry = matchedEntries[i + index];
      // A entrada já casou pelo título antes do link/contexto: tudo que
      // está dentro dela é da obra, mesmo arquivo genérico/numerado.
      driveItems.push(...list.map((item) => titledDriveItem(item, entry, host)));
    });
  }
  const matched = driveItems.filter(isRealSourceWork);
  const seen = new Set(webItems.map((item) => item.videoKey));
  return [...webItems, ...matched.filter((item) => !seen.has(item.videoKey) && seen.add(item.videoKey))];
}

export async function handleWebSourceFind(req: Request, res: Response, mediaToken = ''): Promise<void> {
  const body = (req.body || {}) as { sources?: unknown; terms?: unknown };
  const sources: Array<{ url: string; driveIndex: DriveIndexEntry[] }> = [];
  if (Array.isArray(body.sources)) {
    for (const value of body.sources) {
      if (typeof value === 'string' && value.length <= 65536) sources.push({ url: value, driveIndex: [] });
      else if (value && typeof value === 'object') {
        const v = value as Record<string, unknown>;
        // Fonte de fora nunca é varrida, nem para achar uma obra.
        if (v.openMode === 'external' || v.intent === 'external') continue;
        if (typeof v.url === 'string' && v.url.length <= 65536) {
          sources.push({ url: v.url, driveIndex: Array.isArray(v.driveIndex) ? v.driveIndex as DriveIndexEntry[] : [] });
        }
      }
    }
  }
  const terms = Array.isArray(body.terms)
    ? body.terms.filter((value): value is string => typeof value === 'string' && value.trim().length >= 1).map((value) => value.trim())
    : [];
  if (!sources.length || !terms.length) {
    res.json({ ok: true, items: [], driveIndexes: [] });
    return;
  }
  const lists = await Promise.all(sources.map((source) =>
    findInWebSource(source.url, terms, mediaToken, source.driveIndex).catch(() => [] as VideoItem[])));
  const seen = new Set<string>();
  const items = lists.flat().filter((item) => {
    if (seen.has(item.videoKey)) return false;
    seen.add(item.videoKey);
    return true;
  });
  // Devolve o índice atualizado para o cliente salvar o que já foi achado.
  const driveIndexes = sources.map((source, index) => ({
    url: source.url,
    ...driveIndexSnapshot(source.url),
    ...driveMaterializedSnapshot(source.url),
    items: lists[index],
    driveLinkCount: driveIndexSnapshot(source.url).entries.length,
  }));
  res.json({ ok: true, items, driveIndexes });
}

// Trailer padrao sem YouTube: resolve o HLS do Dailymotion no servidor e
// entrega pelo mesmo proxy, sem iframe e sem a tela forbidden.
export async function streamDailymotionTrailer(req: Request, res: Response, id: string): Promise<void> {
  if (!/^[a-z0-9]{5,20}$/i.test(id)) {
    res.status(400).json({ error: 'Trailer inválido.' });
    return;
  }
  try {
    const metadataUrl = `https://www.dailymotion.com/player/metadata/video/${encodeURIComponent(id)}`;
    const metadataRes = await fetch(metadataUrl, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    if (!metadataRes.ok) throw new Error(`metadata ${metadataRes.status}`);
    const text = await metadataRes.text();
    const data = JSON.parse(text) as { qualities?: { auto?: Array<{ url?: string }> } };
    const hls = data.qualities?.auto?.find((entry) => entry.url)?.url;
    if (!hls) throw new Error('sem hls');
    const host = new URL(hls).hostname.toLowerCase();
    if (!host.endsWith('.dailymotion.com') && host !== 'dailymotion.com') throw new Error('host fora');
    await streamTrailerSegment(req, res, hls);
  } catch (err) {
    console.error('[trailer]', err);
    if (!res.headersSent) res.status(502).json({ error: 'Não consegui carregar esse trailer agora.' });
  }
}

export async function streamTrailerSegment(req: Request, res: Response, rawUrl: string): Promise<void> {
  let target: URL;
  try {
    target = new URL(rawUrl);
    const host = target.hostname.toLowerCase();
    const allowed = target.protocol === 'https:' && (host.endsWith('.dailymotion.com') || host === 'dailymotion.com'
      || host.endsWith('.dmcdn.net') || host === 'dmcdn.net');
    if (!allowed) throw new Error('host fora');
  } catch {
    res.status(400).json({ error: 'Trailer inválido.' });
    return;
  }
  try {
    const headers: Record<string, string> = { 'User-Agent': UA, Accept: '*/*' };
    if (typeof req.headers.range === 'string') headers.Range = req.headers.range;
    const upstream = await fetch(target, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers,
      signal: AbortSignal.timeout(30000),
    });
    if (!upstream.ok && upstream.status !== 206) {
      console.error('[trailer] upstream', upstream.status, target.hostname);
      res.status(502).json({ error: 'Não consegui carregar esse trailer agora.' });
      return;
    }
    const type = upstream.headers.get('content-type') || '';
    const isManifest = target.pathname.toLowerCase().endsWith('.m3u8') || type.toLowerCase().includes('mpegurl');
    if (isManifest) {
      const text = await upstream.text();
      if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('manifest invalido');
      const rewritten = rewriteHlsManifest(text, upstream.url || target.toString(), 'trailer');
      res.status(200);
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Cache-Control', 'private, max-age=30');
      res.setHeader('Content-Length', String(Buffer.byteLength(rewritten)));
      res.end(req.method === 'HEAD' ? undefined : rewritten);
      return;
    }
    res.status(upstream.status === 206 ? 206 : 200);
    res.setHeader('Content-Type', type || 'application/octet-stream');
    res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    for (const name of ['content-range', 'content-length', 'etag', 'last-modified']) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    if (req.method === 'HEAD' || !upstream.body) {
      res.end();
      return;
    }
    const reader = upstream.body.getReader();
    res.on('close', () => { void reader.cancel().catch(() => undefined); });
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(Buffer.from(value))) {
        await new Promise<void>((resolve) => res.once('drain', resolve));
      }
    }
    res.end();
  } catch (err) {
    console.error('[trailer] segment', err);
    if (!res.headersSent) res.status(502).json({ error: 'Não consegui carregar esse trailer agora.' });
    else if (!res.writableEnded) res.end();
  }
}

// ---------------------------------------------------------------------------
// Handler do scan, sem limite de buscas para a pessoa
// ---------------------------------------------------------------------------



export function placeholderWebSource(
  raw: string,
  title = '',
  kind: WebSource['sourceKind'] = 'website',
  openMode: SourceOpenMode = 'internal',
): WebSource {
  const now = Date.now();
  let url = '';
  let host = kind === 'pdf-file' ? 'PDF' : '';
  try {
    const parsed = parsePublicUrl(raw);
    parsed.username = '';
    parsed.password = '';
    url = parsed.toString();
    host = parsed.hostname.replace(/^www\./, '');
  } catch {
    const hash = crypto.createHash('sha256').update(String(raw || title || 'fonte')).digest('hex');
    url = `https://yucine-yuapps.pages.dev/pdf-import/${hash}`;
    host = 'PDF';
    kind = 'pdf-file';
  }
  const identity = sourceIdentity(url);
  return {
    // Fonte de fora leva o prefixo no id: a intenção sobrevive à
    // normalização/sincronização do cliente, que não guarda openMode.
    id: openMode === 'external' ? identity.sourceId.replace(/^web_/, 'web_ext_') : identity.sourceId,
    title: title || host || 'Fonte',
    url,
    host: kind === 'pdf-file' ? 'PDF' : host,
    sourceKind: kind,
    openMode,
    pdfLinkCount: kind?.startsWith('pdf') ? 0 : undefined,
    items: [],
    driveIndex: [],
    driveLinkCount: 0,
    linkCount: 0,
    driveIndexUpdatedAt: now,
    driveIndexComplete: openMode === 'external',
    addedAt: now,
    updatedAt: now,
  };
}

/** Fonte de fora escolhida: casca salva sem nenhuma varredura. O
 * servidor não lê, não indexa e não extrai nada dela; abrir é sempre
 * navegador (interno quando o site permite frame, fora quando não). */
export function externalWebSource(raw: string): WebSource {
  return placeholderWebSource(raw, '', 'website', 'external');
}

export interface PdfImportResult {
  source: WebSource;
  pdfLinkCount: number;
  mediaLinkCount: number;
  videoCount: number;
  indexing: boolean;
}

// Importar PDF: um PDF = uma fonte só. Todos os links/vídeos de dentro
// dele materializam dentro desta fonte; nenhum link vira fonte separada.
// Arquivo enviado só é processado em memória, nunca guardado.
export async function importPdfSource(args: {
  url?: string;
  buffer?: Buffer;
  fileName?: string;
  mediaToken?: string;
}): Promise<PdfImportResult> {
  const mediaToken = args.mediaToken || '';
  let page: PageResult;
  let sourceUrl: string;
  if (args.buffer) {
    // Qualquer arquivo: PDF, TXT, HTML, DOCX, XLSX, PPTX, EPUB, ZIP,
    // RTF, JSON ou outro formato com links dentro. Sem aviso de formato.
    const hash = crypto.createHash('sha256').update(args.buffer).digest('hex');
    sourceUrl = `https://yucine-yuapps.pages.dev/pdf-import/${hash}`;
    const fileTitle = String(args.fileName || 'PDF').replace(/\.[a-z0-9]{2,8}$/i, '').replace(/[-_.+]+/g, ' ').trim();
    try {
      page = genericDocumentPageResult(args.buffer, sourceUrl, fileTitle || 'PDF');
    } catch {
      page = emptyDocumentPage(sourceUrl, fileTitle || 'PDF');
    }
  } else {
    try {
      const parsed = parsePublicUrl(String(args.url || ''));
      sourceUrl = parsed.toString();
      page = await fetchPage(sourceUrl, sourceUrl, Date.now() + 90000);
      sourceUrl = page.finalUrl || sourceUrl;
    } catch {
      const placeholder = placeholderWebSource(String(args.url || ''), 'PDF', 'pdf');
      sourceUrl = placeholder.url;
      page = emptyDocumentPage(sourceUrl, 'PDF');
      scheduleSourceRetry(sourceUrl, mediaToken);
    }
  }
  const state = driveIndexState(sourceUrl);
  collectPage(sourceUrl, page);
  if (args.buffer) state.complete = true;
  void startDriveIndex(sourceUrl, page);
  if (mediaToken) void startDriveMaterialize(sourceUrl, mediaToken);
  await waitMaterialized(sourceUrl, page.drive.length || page.candidates.length ? 15000 : 0);
  const source = sourceFromFound(sourceUrl, page, new Map(), driveIndexSnapshot(sourceUrl).entries, driveIndexSnapshot(sourceUrl).complete);
  const snapshot = driveMaterializedSnapshot(sourceUrl);
  return {
    source,
    pdfLinkCount: state.pdfLinkCount || page.pdfLinkCount || 0,
    mediaLinkCount: source.driveLinkCount ?? source.driveIndex?.length ?? 0,
    videoCount: source.items.filter((item) => !(item.duration > 0 && item.duration < 120)).length,
    indexing: snapshot.indexing || !snapshot.materializedComplete || !source.items.length,
  };
}

export async function handlePdfImport(req: Request, res: Response, mediaToken = ''): Promise<void> {
  let fileName = 'PDF';
  try { fileName = decodeURIComponent(String(req.headers['x-file-name'] || 'PDF')); } catch { /* nome cru */ }
  const body = (req.body || {}) as { url?: unknown };
  const url = typeof body.url === 'string' ? body.url.trim() : '';
  try {
    const result = Buffer.isBuffer(req.body)
      ? await importPdfSource({ buffer: req.body, fileName, mediaToken })
      : await importPdfSource({ url, mediaToken });
    res.json({ ok: true, ...result });
  } catch {
    // Parcial/falha de leitura nunca vira aviso: fonte salva procurando.
    const source = placeholderWebSource(
      url || fileName,
      fileName.replace(/\.[a-z0-9]{2,8}$/i, '').replace(/[-_.+]+/g, ' ').trim() || 'PDF',
      url ? 'pdf' : 'pdf-file',
    );
    if (url) scheduleSourceRetry(source.url, mediaToken);
    res.json({
      ok: true, source, pdfLinkCount: 0, mediaLinkCount: 0,
      videoCount: 0, indexing: true,
    });
  }
}

export async function handleWebSourceScan(req: Request, res: Response, uid: string, mediaToken = ''): Promise<void> {
  void uid;
  const body = (req.body || {}) as { url?: unknown; intent?: unknown; openMode?: unknown };
  const url = typeof body.url === 'string' ? body.url.trim() : '';
  // Fonte de fora é intenção escolhida: salva sem varrer nada.
  if (body.intent === 'external' || body.openMode === 'external') {
    res.json({ ok: true, source: externalWebSource(url) });
    return;
  }
  try {
    const source = await scanWebSource(url, true, mediaToken);
    res.json({ ok: true, source });
  } catch {
    // Fonte interna que não carregou continua interna, procurando de
    // novo em segundo plano. Nunca vira navegador sozinha.
    const source = placeholderWebSource(url);
    scheduleSourceRetry(source.url, mediaToken);
    res.json({ ok: true, source });
  }
}

export async function handleWebSourceIndex(req: Request, res: Response, mediaToken = ''): Promise<void> {
  const body = (req.body || {}) as { sources?: unknown; waitMs?: unknown; force?: unknown };
  const sources: Array<{ url: string; driveIndex: DriveIndexEntry[] }> = [];
  if (Array.isArray(body.sources)) for (const value of body.sources) {
    if (typeof value === 'string' && value.length <= 65536) sources.push({ url: value, driveIndex: [] });
    else if (value && typeof value === 'object') {
      const v = value as Record<string, unknown>;
      if (v.openMode === 'external' || v.intent === 'external') continue;
      if (typeof v.url === 'string' && v.url.length <= 65536) {
        sources.push({ url: v.url, driveIndex: Array.isArray(v.driveIndex) ? v.driveIndex as DriveIndexEntry[] : [] });
      }
    }
  }
  const waitMs = Math.min(15000, Math.max(0, Number(body.waitMs || 8000)));
  const deadline = Date.now() + waitMs;
  await Promise.all(sources.map(async (source) => {
    try { parsePublicUrl(source.url); } catch { return; }
    if (isYouTubeSourceUrl(source.url)) return; // fonte antiga colada: YouTube só em Fontes
    if (source.driveIndex.length) mergeDriveIndexEntries(source.url, source.driveIndex);
    if (isPdfImportUrl(source.url)) driveIndexState(source.url).complete = true;
    else void startDriveIndex(source.url, null, body.force === true);
    void startDriveMaterialize(source.url, mediaToken, body.force === true);
    // Um orçamento só para varredura + materialização. Devolve o que já
    // materializou dentro do prazo; o resto continua em segundo plano e
    // o cliente busca de novo sem forçar revarredura.
    while (Date.now() < deadline) {
      const snapshot = driveMaterializedSnapshot(source.url);
      if (snapshot.materializedComplete) break;
      const state = driveIndexState(source.url);
      const waits = [state.promise, state.materializePromise].filter(Boolean) as Array<Promise<void>>;
      if (!waits.length) break;
      await Promise.race([
        Promise.allSettled(waits),
        new Promise((resolve) => setTimeout(resolve, Math.min(500, Math.max(1, deadline - Date.now())))),
      ]);
      void startDriveMaterialize(source.url, mediaToken);
    }
  }));
  res.json({
    ok: true,
    driveIndexes: sources.map((source) => isYouTubeSourceUrl(source.url)
      ? {
          url: source.url, entries: [], complete: true, updatedAt: Date.now(),
          items: [], hasVideos: true, linkCount: 0,
          materializedComplete: true, indexing: false, driveLinkCount: 0,
        }
      : {
          url: source.url,
          ...driveIndexSnapshot(source.url),
          ...driveMaterializedSnapshot(source.url),
          driveLinkCount: driveIndexSnapshot(source.url).entries.length,
        }),
  });
}
