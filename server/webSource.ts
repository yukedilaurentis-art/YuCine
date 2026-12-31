import crypto from 'crypto';
import dns from 'dns';
import http from 'http';
import https from 'https';
import net from 'net';
import zlib from 'zlib';
import type { Request, Response } from 'express';
import { parseCleanMediaTitle } from '../shared/titleParser.js';
import type { DriveIndexEntry, VideoItem } from '../shared/types.js';
import { driveItemsFromLinks, extractDriveLinks, type DriveLink } from './drive.js';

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
  items: VideoItem[];
  driveIndex?: DriveIndexEntry[];
  driveLinkCount?: number;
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
  concurrency: 16,
  maxItems: Number.POSITIVE_INFINITY,
  maxCandidatesPerPage: Number.POSITIVE_INFINITY,
  maxLinksPerPage: Number.POSITIVE_INFINITY,
  maxRedirects: 10,
  pageBytes: 64 * 1024 * 1024,
  manifestBytes: 16 * 1024 * 1024,
  requestTimeoutMs: 20000,
  scanTimeoutMs: 90000,
  deepScanExtraMs: 150000,
  deepMaxPages: Number.POSITIVE_INFINITY,
  deepMaxDepth: Number.POSITIVE_INFINITY,
  deepConcurrency: 16,
  streamHeaderTimeoutMs: 30000,
  streamIdleTimeoutMs: 180000,
} as const;

const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|m3u8|mkv|avi|ts|m2ts|mts|mpg|mpeg|ogv|3gp|3gpp|flv|wmv|asf|divx|vob|rm|rmvb|f4v)$/i;
const ALLOWED_PORTS = new Set([80, 443, 1935, 3000, 5000, 7000, 8000, 8008, 8080, 8081, 8082, 8443, 8888, 9000, 9090, 10000, 18080, 28080]);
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
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host)) throw invalidUrl();
    if (/^\d+$/.test(host.split('.').pop() || '')) throw invalidUrl(); // TLD numerico = IP disfarcado
  }
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (!ALLOWED_PORTS.has(port)) {
    throw new WebSourceError(400, 'Esse link usa uma porta que não consigo acessar. Use o endereço normal do site.');
  }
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
  const addresses = records.slice(0, 64);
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

interface PinnedResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: http.IncomingMessage;
  url: URL;
}

function requestPinned(
  validated: ValidatedUrl,
  opts: { method?: string; headers?: Record<string, string>; timeoutMs: number }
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
      method: opts.method,
      headers: opts.headers,
      timeoutMs: Math.min(opts.timeoutMs, remaining),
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

function baseHeaders(url: URL, accept: string): Record<string, string> {
  return {
    'User-Agent': UA,
    Accept: accept,
    'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.7',
    Referer: `${url.origin}/`,
  };
}

/** Le o corpo com teto de bytes (descomprimindo), sem estourar memoria. */
async function readBodyCapped(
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
  return VIDEO_EXT_RE.test(url.pathname);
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

const GENERIC_TITLES = /^(assistir|assista|play|ver agora|ver|abrir|download|baixar|clique aqui|video|vídeo|filme|episodio|episódio|player|stream|watch|now playing|▶|►)$/i;

function usableTitle(title: string): string {
  const t = cleanText(title);
  return t.length >= 2 && !GENERIC_TITLES.test(t) ? t : '';
}

export function extractVideoCandidates(html: string, pageUrl: string): VideoCandidate[] {
  const text = String(html || '');
  const base = baseHref(text, pageUrl);
  const meta = extractPageMeta(text, pageUrl);
  const out: VideoCandidate[] = [];
  const seen = new Map<string, VideoCandidate>();

  const push = (rawUrl: string, title: string, posterRaw: string, kind: VideoCandidateKind, force = false) => {
    if (out.length >= WEB_SOURCE_LIMITS.maxCandidatesPerPage) return;
    const url = resolveUrl(rawUrl, base);
    if (!url) return;
    if (!force && !isVideoUrl(url)) return;
    try { parsePublicUrl(url.toString()); } catch { return; } // privado/credencial fora
    const poster = posterRaw ? resolveUrl(posterRaw, base) : null;
    const posterUrl = poster && poster.protocol === 'https:' ? poster.toString() : '';
    const key = canonicalUrlKey(url);
    const existing = seen.get(key);
    if (existing) {
      if (!existing.title && usableTitle(title)) existing.title = usableTitle(title);
      if (!existing.posterUrl && posterUrl) existing.posterUrl = posterUrl;
      return;
    }
    const candidate: VideoCandidate = {
      url: url.toString(),
      title: usableTitle(title),
      posterUrl,
      pageUrl,
      kind,
    };
    seen.set(key, candidate);
    out.push(candidate);
  };

  // Meta tags de player (og:video e amigos): e o video principal da pagina.
  for (const m of text.matchAll(/<meta\b[^>]*>/gi)) {
    const key = (attr(m[0], 'property') || attr(m[0], 'name') || attr(m[0], 'itemprop')).toLowerCase();
    if (['og:video', 'og:video:url', 'og:video:secure_url', 'twitter:player:stream', 'contenturl'].includes(key)) {
      push(attr(m[0], 'content'), meta.title, meta.posterUrl, 'meta');
    }
  }

  // Tags de midia e links, na ordem em que aparecem (source herda o video).
  let lastVideoPoster = '';
  let lastVideoTitle = '';
  const tagRe = /<(video|source|a|iframe|embed|object|link|img)\b[^>]*>(?:([\s\S]*?)<\/\1>)?/gi;
  for (const m of text.matchAll(tagRe)) {
    const tag = m[0];
    const name = m[1].toLowerCase();
    const inner = m[2] || '';
    const title = attr(tag, 'aria-label') || attr(tag, 'title');
    const type = attr(tag, 'type').toLowerCase();
    const typedVideo = type.startsWith('video/') || type.includes('mpegurl');
    if (name === 'video') {
      lastVideoPoster = attr(tag, 'poster');
      lastVideoTitle = title;
      const src = attr(tag, 'src') || attr(tag, 'data-src');
      if (src) push(src, title || meta.title, lastVideoPoster || meta.posterUrl, 'video');
    } else if (name === 'source') {
      const src = attr(tag, 'src') || attr(tag, 'data-src');
      if (src) push(src, title || lastVideoTitle || meta.title, lastVideoPoster || meta.posterUrl, 'video', typedVideo);
    } else if (name === 'a') {
      const href = attr(tag, 'href');
      if (!href) continue;
      const imgTag = /<img\b[^>]*>/i.exec(inner)?.[0] || '';
      const poster = imgTag ? attr(imgTag, 'src') || attr(imgTag, 'data-src') : '';
      const linkTitle = title || cleanText(inner) || (imgTag ? attr(imgTag, 'alt') : '');
      push(href, linkTitle, poster, 'link', typedVideo);
    } else if (name === 'iframe' || name === 'embed') {
      const src = attr(tag, 'src') || attr(tag, 'data-src');
      // Iframe so entra se for video direto; pagina interna vira link de crawl.
      if (src) push(src, title || meta.title, meta.posterUrl, 'iframe');
    } else if (name === 'object') {
      const data = attr(tag, 'data');
      if (data) push(data, title || meta.title, meta.posterUrl, 'iframe', typedVideo);
    } else if (name === 'link') {
      const href = attr(tag, 'href');
      if (href) push(href, title, '', 'link', typedVideo);
    } else if (name === 'img') {
      const src = attr(tag, 'src') || attr(tag, 'data-src');
      if (src && VIDEO_EXT_RE.test(src.split(/[?#]/)[0])) push(src, attr(tag, 'alt') || title, '', 'link');
    }
    // Atributos data-* que players costumam usar para guardar o arquivo.
    for (const dataAttr of ['data-video', 'data-file', 'data-stream', 'data-url', 'data-hls', 'data-mp4']) {
      const value = attr(tag, dataAttr);
      if (value) push(value, title, attr(tag, 'poster') || attr(tag, 'data-poster'), 'raw');
    }
  }

  // JSON/scripts/texto cru: URLs escapadas (\/, \u0026), relativas e absolutas.
  const unescaped = decodeHtmlEntities(text)
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u003d/gi, '=')
    .replace(/\\"/g, '"');
  const rawRe =
    /(?:https?:\/\/[^\s"'<>\\]+?|\/\/[^\s"'<>\\]+?|\/[^\s"'<>\\]+?|[\w][\w\-./~%]*?)\.(?:mp4|webm|mov|m4v|m3u8|mkv|avi|ts|m2ts|mts|mpg|mpeg|ogv|3gp|3gpp|flv|wmv|asf|divx|vob|rm|rmvb|f4v)(?:\?[^\s"'<>\\]*)?/gi;
  for (const m of unescaped.matchAll(rawRe)) {
    let raw = m[0].replace(/[),.;]+$/, '');
    if (raw.startsWith('//')) raw = `https:${raw}`;
    // Titulo vizinho em JSON: {"title":"...","file":"...mp4"}
    const before = unescaped.slice(Math.max(0, m.index - 400), m.index);
    const after = unescaped.slice(m.index + m[0].length, m.index + m[0].length + 400)
      .split(/"(?:title|name|titulo)"\s*:/i)[0];
    const titleMatch = [...before.matchAll(/"(?:title|name|titulo)"\s*:\s*"([^"]{2,160})"/gi)].pop();
    const posterMatch =
      [...before.matchAll(/"(?:poster|thumbnail|image|thumb)"\s*:\s*"([^"]+)"/gi)].pop() ||
      [...after.matchAll(/"(?:poster|thumbnail|image|thumb)"\s*:\s*"([^"]+)"/gi)][0];
    push(raw, titleMatch?.[1] || '', posterMatch?.[1] || '', 'raw');
    if (out.length >= WEB_SOURCE_LIMITS.maxCandidatesPerPage) break;
  }

  // Players que escondem o arquivo em base64/atob ou texto codificado.
  for (const m of unescaped.matchAll(/(?:atob|decodeURIComponent|unescape)\s*\(\s*["']([A-Za-z0-9+/=_%-]{24,})["']\s*\)/g)) {
    const encoded = m[1];
    const attempts: string[] = [];
    try { attempts.push(decodeURIComponent(encoded)); } catch { /* segue */ }
    try { attempts.push(Buffer.from(encoded.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); } catch { /* segue */ }
    for (const decoded of attempts) {
      for (const found of decoded.matchAll(/(?:https?:\/\/[^\s"'<>\\]+?|\/\/[^\s"'<>\\]+?|\/[^\s"'<>\\]+?)\.(?:mp4|webm|mov|m4v|m3u8|mkv|avi|ts|m2ts|mts|mpg|mpeg|ogv|3gp|3gpp|flv|wmv|asf|divx|vob|rm|rmvb|f4v)(?:\?[^\s"'<>\\]*)?/gi)) {
        push(found[0].startsWith('//') ? `https:${found[0]}` : found[0], meta.title, meta.posterUrl, 'raw');
      }
    }
  }
  for (const m of unescaped.matchAll(/["']([A-Za-z0-9+/]{32,}={0,2})["']/g)) {
    try {
      const decoded = Buffer.from(m[1], 'base64').toString('utf8');
      if (!/\.(mp4|webm|mov|m4v|m3u8|mkv|avi|ts|m2ts|mts|mpg|mpeg|ogv|3gp|3gpp|flv|wmv|asf|divx|vob|rm|rmvb|f4v)(\?|$)/i.test(decoded)) continue;
      for (const found of decoded.matchAll(/(?:https?:\/\/[^\s"'<>\\]+?|\/\/[^\s"'<>\\]+?|\/[^\s"'<>\\]+?)\.(?:mp4|webm|mov|m4v|m3u8|mkv|avi|ts|m2ts|mts|mpg|mpeg|ogv|3gp|3gpp|flv|wmv|asf|divx|vob|rm|rmvb|f4v)(?:\?[^\s"'<>\\]*)?/gi)) {
        push(found[0].startsWith('//') ? `https:${found[0]}` : found[0], meta.title, meta.posterUrl, 'raw');
      }
    } catch { /* nao era base64 de video */ }
  }

  // Pagina de um video so: a capa da pagina e a capa dele.
  if (out.length === 1 && !out[0].posterUrl && meta.posterUrl) out[0].posterUrl = meta.posterUrl;
  if (out.length === 1 && !out[0].title && meta.title) out[0].title = usableTitle(meta.title);
  return out;
}

const SKIP_PATH_RE =
  /\/(login|logout|sign-?in|sign-?up|register|admin|wp-admin|wp-login|cart|carrinho|checkout)(\/|$|\?)/i;
const SKIP_EXT_RE = /\.(jpg|jpeg|png|gif|webp|svg|ico|css|js|json|xml|pdf|zip|rar|7z|mp3|ogg|wav|srt|vtt|ass|woff2?|ttf|eot)$/i;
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
    if (LINK_HINT_RE.test(`${url.pathname} ${label}`)) score += 10;
    if (/\/(filme|serie|episodio|video|assistir|watch|title|titulo)\b/i.test(url.pathname)) score += 6;
    if (/[?&](page|pagina|p)=\d+/i.test(url.search) || /\/(page|pagina)\/\d+/i.test(url.pathname)) score += 4;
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
  return [...scored.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, WEB_SOURCE_LIMITS.maxLinksPerPage)
    .map(([url]) => url);
}

const PLAYER_HINT_RE = /(player|embed|stream|watch|video|assistir|dood|streamtape|filemoon|vidhide|voe|mixdrop|upstream|fembed|uqload|supervideo|vudeo|playtube|dailymotion|vimeo|youtube)/i;
const PLAYER_SKIP_RE = /(facebook|instagram|twitter|x\.com|doubleclick|googlesyndication|recaptcha|hcaptcha|turnstile|analytics|tagmanager)/i;

/** Players externos embutidos: na busca funda a pagina do player e visitada. */
export function extractPlayerLinks(html: string, pageUrl: string): string[] {
  const text = String(html || '');
  const base = baseHref(text, pageUrl);
  const out = new Map<string, number>();
  const consider = (raw: string, bonus: number) => {
    const url = resolveUrl(raw, base);
    if (!url || isVideoUrl(url) || PLAYER_SKIP_RE.test(url.hostname)) return;
    try { parsePublicUrl(url.toString()); } catch { return; }
    const score = bonus + (PLAYER_HINT_RE.test(`${url.hostname}${url.pathname}`) ? 10 : 0);
    const key = canonicalUrlKey(url);
    if (!out.has(key) || out.get(key)! < score) out.set(key, score);
  };
  for (const m of text.matchAll(/<(?:iframe|embed|object)\b[^>]*>/gi)) {
    const src = attr(m[0], 'src') || attr(m[0], 'data-src') || attr(m[0], 'data');
    if (src) consider(src, 8);
  }
  for (const m of text.matchAll(/\bdata-(?:player|embed|video-url|stream-url|iframe)\s*=\s*["']([^"']+)["']/gi)) {
    consider(m[1], 6);
  }
  const unescaped = decodeHtmlEntities(text).replace(/\\\//g, '/').replace(/\\u0026/gi, '&');
  for (const m of unescaped.matchAll(/https?:\/\/[^\s"'<>\\]+/gi)) {
    const raw = m[0].replace(/[),.;]+$/, '');
    if (PLAYER_HINT_RE.test(raw) && !/\.(jpg|jpeg|png|gif|webp|svg|css|js)(\?|$)/i.test(raw)) consider(raw, 2);
  }
  return [...out.entries()].sort((a, b) => b[1] - a[1]).map(([url]) => url);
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
    if (rel.includes('sitemap')) feeds.add(url.toString());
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
  const ext = VIDEO_EXT_RE.exec(url.pathname)?.[1]?.toLowerCase();
  if (ext === 'm3u8') return 'application/vnd.apple.mpegurl';
  if (ext === 'webm') return 'video/webm';
  if (ext === 'mov') return 'video/quicktime';
  if (ext === 'm4v') return 'video/x-m4v';
  if (ext === 'mkv') return 'video/x-matroska';
  if (ext === 'avi' || ext === 'divx') return 'video/x-msvideo';
  if (ext === 'ts' || ext === 'm2ts' || ext === 'mts') return 'video/mp2t';
  if (ext === 'mpg' || ext === 'mpeg') return 'video/mpeg';
  if (ext === 'ogv') return 'video/ogg';
  if (ext === '3gp' || ext === '3gpp') return 'video/3gpp';
  if (ext === 'flv' || ext === 'f4v') return 'video/x-flv';
  if (ext === 'wmv' || ext === 'asf') return 'video/x-ms-wmv';
  return 'video/mp4';
}

interface FoundVideo {
  url: string;
  title: string;
  posterUrl: string;
  order: number;
}

interface PageResult {
  finalUrl: string;
  meta: PageMeta;
  candidates: VideoCandidate[];
  links: string[];
  playerLinks: string[];
  scripts: string[];
  feeds: string[];
  directVideo?: string;
  drive: DriveIndexEntry[];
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
  const strip = (t: string) => t.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const push = (link: DriveLink, title: string, context: string) => {
    const key = `${link.kind}:${link.id}`;
    const cleanTitle = strip(title).slice(0, 300);
    const cleanContext = strip(context).slice(0, 600);
    if (seen.has(key)) {
      const old = out.find((e) => e.kind === link.kind && e.id === link.id);
      if (old && cleanTitle.length > old.title.length) old.title = cleanTitle;
      if (old && cleanContext.length > old.context.length) old.context = cleanContext;
      return;
    }
    seen.add(key);
    out.push({ url: driveEntryUrl(link), id: link.id, kind: link.kind, title: cleanTitle, context: cleanContext, pageUrl, foundAt: Date.now() });
  };
  // Título antes do link: último título/cabeçalho/texto próximo antes da
  // âncora, mais o texto da própria âncora. É assim que esses sites listam.
  for (const m of decoded.matchAll(/<a\b[^>]*href=["']([^"']*(?:drive|docs)\.google\.com[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const links = extractDriveLinks(m[1]);
    if (!links.length) continue;
    const idx = m.index || 0;
    const beforeHtml = decoded.slice(Math.max(0, idx - 3000), idx);
    const headings = [...beforeHtml.matchAll(/<(?:h[1-6]|strong|b|p|li|td|div|span)\b[^>]*>([\s\S]{0,500}?)<\/(?:h[1-6]|strong|b|p|li|td|div|span)>/gi)]
      .map((h) => strip(h[1])).filter((t) => t.length >= 2);
    const before = strip(beforeHtml).slice(-500);
    const anchor = strip(m[2]);
    const titleBefore = headings[headings.length - 1] || before.split(/(?<=[.!?])\s+/).pop() || '';
    const after = strip(decoded.slice(idx + m[0].length, idx + m[0].length + 500)).slice(0, 220);
    for (const link of links) push(link, anchor && !/^(assistir|download|baixar|drive|clique aqui|ver)$/i.test(anchor) ? anchor : titleBefore,
      `${pageTitle} ${titleBefore} ${before} ${anchor} ${after}`);
  }
  // Links soltos em script/JSON/texto: contexto é o texto ao redor.
  for (const m of decoded.matchAll(/(?:https?:)?\/\/(?:drive|docs)\.google\.com[^\s"'<>\\]+/gi)) {
    const links = extractDriveLinks(m[0]);
    const idx = m.index || 0;
    const around = strip(decoded.slice(Math.max(0, idx - 800), idx + m[0].length + 300));
    const jsonTitle = [...decoded.slice(Math.max(0, idx - 800), idx).matchAll(/"(?:title|name|titulo)"\s*:\s*"([^"]{2,300})"/gi)].pop()?.[1] || '';
    for (const link of links) push(link, jsonTitle, `${pageTitle} ${around}`);
  }
  for (const link of extractDriveLinks(decoded)) push(link, '', pageTitle);
  return out;
}

async function fetchPage(url: string, rootUrl: string, deadline: number): Promise<PageResult> {
  const parsed = parsePublicUrl(url);
  const res = await fetchPublic(url, {
    headers: {
      ...baseHeaders(parsed, 'text/html,application/xhtml+xml,application/json;q=0.8,*/*;q=0.5'),
      'Accept-Encoding': 'gzip, deflate, br',
    },
    timeoutMs: WEB_SOURCE_LIMITS.requestTimeoutMs,
    deadline,
  });
  const contentType = String(res.headers['content-type'] || '').toLowerCase();
  const finalUrl = res.url.toString();
  if (res.status < 200 || res.status >= 300) {
    res.body.destroy();
    throw new WebSourceError(res.status === 404 ? 404 : 502, `O site respondeu ${res.status}.`);
  }
  // O proprio endereco ja e um video (ou redirecionou para um).
  if (isVideoUrl(res.url) || contentType.startsWith('video/') || contentType.includes('mpegurl')) {
    res.body.destroy();
    return {
      finalUrl,
      meta: { title: '', siteName: '', posterUrl: '' },
      candidates: [{ url: finalUrl, title: '', posterUrl: '', pageUrl: finalUrl, kind: 'video' }],
      links: [], playerLinks: [], scripts: [], feeds: [], drive: [],
      directVideo: finalUrl,
    };
  }
  const looksText =
    contentType.includes('text/') || contentType.includes('json') || contentType.includes('xml') || contentType.includes('javascript') || contentType.includes('ecmascript') || !contentType;
  if (!looksText) {
    res.body.destroy();
    return { finalUrl, meta: { title: '', siteName: '', posterUrl: '' }, candidates: [], links: [], playerLinks: [], scripts: [], feeds: [], drive: [] };
  }
  const { buffer } = await readBodyCapped(res, WEB_SOURCE_LIMITS.pageBytes, deadline);
  const html = decodeText(buffer, contentType);
  const resources = extractDeepResources(html, finalUrl);
  const meta = extractPageMeta(html, finalUrl);
  return {
    finalUrl,
    meta,
    drive: extractDriveContexts(html, meta.title, finalUrl),
    candidates: extractVideoCandidates(html, finalUrl),
    links: extractInternalLinks(html, finalUrl, rootUrl),
    playerLinks: extractPlayerLinks(html, finalUrl),
    scripts: resources.scripts,
    feeds: resources.feeds,
  };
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
  items: Map<string, VideoItem>;
  resolved: Set<string>;
  updatedAt: number;
  complete: boolean;
  pages: number;
  promise: Promise<void> | null;
  materializePromise: Promise<void> | null;
}
const driveIndexCache = new Map<string, DriveIndexState>();

function driveIndexKey(rawUrl: string): string {
  try { return canonicalUrlKey(parsePublicUrl(rawUrl)); } catch { return rawUrl; }
}
function driveIndexState(rawUrl: string): DriveIndexState {
  const key = driveIndexKey(rawUrl);
  let state = driveIndexCache.get(key);
  if (!state) {
    state = { entries: new Map(), items: new Map(), resolved: new Set(), updatedAt: 0, complete: false, pages: 0, promise: null, materializePromise: null };
    driveIndexCache.set(key, state);
  }
  return state;
}
export function mergeDriveIndexEntries(rawUrl: string, entries: DriveIndexEntry[] = []): DriveIndexEntry[] {
  const state = driveIndexState(rawUrl);
  for (const entry of entries) {
    if (!entry?.id || (entry.kind !== 'file' && entry.kind !== 'folder')) continue;
    const key = `${entry.kind}:${entry.id}`;
    const old = state.entries.get(key);
    if (!old) state.entries.set(key, { ...entry, url: entry.url || driveEntryUrl(entry), foundAt: entry.foundAt || Date.now() });
    else {
      if ((entry.title || '').length > (old.title || '').length) old.title = entry.title;
      if ((entry.context || '').length > (old.context || '').length) old.context = entry.context;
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
  if (seedPage?.drive?.length) mergeDriveIndexEntries(rawUrl, seedPage.drive);
  if (state.promise) return state.promise;
  if (!force && state.complete && Date.now() - state.updatedAt < 30 * 60 * 1000) return Promise.resolve();
  state.complete = false;
  const rootUrl = seedPage?.finalUrl || rawUrl;
  const deadline = Date.now() + 6 * 60 * 60 * 1000; // fundo: sem pressa, sem travar resposta
  const visited = new Set<string>();
  const queue: string[] = [];
  const enqueue = (urls: string[]) => {
    for (const raw of urls) {
      try {
        const url = parsePublicUrl(raw);
        if (isVideoUrl(url)) continue;
        const key = canonicalUrlKey(url);
        if (visited.has(key)) continue;
        visited.add(key);
        queue.push(url.toString());
      } catch { /* fora */ }
    }
  };
  if (seedPage) {
    visited.add(canonicalUrlKey(new URL(seedPage.finalUrl)));
    enqueue(seedPage.links); enqueue(seedPage.playerLinks); enqueue(seedPage.feeds); enqueue(seedPage.scripts);
  } else enqueue([rootUrl]);
  enqueue(deepSeedUrls(rootUrl));
  const run = (async () => {
    try { enqueue(await sitemapLinks(rootUrl, deadline, true)); } catch { /* bonus */ }
    while (queue.length) {
      const batch = queue.splice(0, 16);
      const results = await Promise.all(batch.map((url) => fetchPage(url, rootUrl, deadline).catch(() => null)));
      for (const result of results) {
        if (!result) continue;
        state.pages += 1;
        if (result.drive?.length) mergeDriveIndexEntries(rawUrl, result.drive);
        enqueue(result.links); enqueue(result.playerLinks); enqueue(result.feeds); enqueue(result.scripts);
      }
      // Respira entre lotes para nunca disputar com a reprodução.
      await new Promise((r) => setTimeout(r, 10));
    }
    state.complete = true;
    state.updatedAt = Date.now();
  })().catch(() => undefined).finally(() => { state.promise = null; });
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

export function startDriveMaterialize(rawUrl: string, mediaToken: string, force = false): Promise<void> {
  const state = driveIndexState(rawUrl);
  if (!mediaToken) return Promise.resolve();
  if (state.materializePromise) return state.materializePromise;
  if (force) state.resolved.clear();
  const host = (() => { try { return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, ''); } catch { return rawUrl; } })();
  const sourceId = `web_${hash16(`${host}\n${driveIndexKey(rawUrl)}`)}`;
  const run = (async () => {
    for (;;) {
      const pending = [...state.entries.values()].filter((e) => !state.resolved.has(`${e.kind}:${e.id}`));
      if (!pending.length) {
        if (state.promise) { await state.promise.catch(() => undefined); continue; }
        break;
      }
      for (let i = 0; i < pending.length; i += 16) {
        const batch = pending.slice(i, i + 16);
        const lists = await Promise.all(batch.map((entry) => driveItemsFromLinks({
          links: [{ kind: entry.kind, id: entry.id }],
          caption: entry.title || entry.context || '',
          channelId: sourceId, channelName: host, mediaToken,
          date: entry.foundAt || Date.now(), messageId: 0,
          maxItems: Number.POSITIVE_INFINITY,
        }).catch(() => [] as VideoItem[])));
        batch.forEach((entry, j) => {
          state.resolved.add(`${entry.kind}:${entry.id}`);
          for (const item of lists[j]) {
            // Titulo antes do link manda quando o arquivo/pasta vem generico.
            const titled = entry.title && (!item.seriesTitle || item.seriesTitle === host)
              ? { ...item, seriesTitle: entry.title, rawTitle: item.rawTitle || entry.title }
              : item;
            state.items.set(titled.videoKey, titled);
          }
        });
        state.updatedAt = Date.now();
      }
    }
  })().catch(() => undefined).finally(() => { state.materializePromise = null; });
  state.materializePromise = run;
  return run;
}
export function driveMaterializedSnapshot(rawUrl: string) {
  const state = driveIndexState(rawUrl);
  return {
    items: [...state.items.values()],
    hasVideos: state.items.size > 0,
    materializedComplete: state.complete && !state.promise && !state.materializePromise
      && [...state.entries.keys()].every((key) => state.resolved.has(key)),
    indexing: Boolean(state.promise || state.materializePromise),
  };
}

export async function scanWebSource(rawUrl: string, quick = false): Promise<WebSource> {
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
      const title = candidate.title || (candidates.length === 1 ? usableTitle(pageMeta.title) : '') || prettifyFileName(url);
      const existing = found.get(key);
      if (existing) {
        if (existing.title === prettifyFileName(url) && title !== existing.title) existing.title = title;
        if (!existing.posterUrl && candidate.posterUrl) existing.posterUrl = candidate.posterUrl;
        continue;
      }
      found.set(key, { url: candidate.url, title, posterUrl: candidate.posterUrl, order: order++ });
    }
  };

  let rootPage: PageResult;
  try {
    rootPage = await fetchPage(rootUrl, rootUrl, deadline);
  } catch (err) {
    // Adicionar e so guardar a fonte: mesmo se a pagina inicial nao
    // responder agora, a fonte entra e a procura acontece ao abrir a obra.
    if (quick) { void startDriveIndex(rootUrl); return sourceFromFound(rootUrl, null, found, driveIndexSnapshot(rootUrl).entries, driveIndexSnapshot(rootUrl).complete); }
    if (err instanceof WebSourceError) {
      if (err.status === 400) throw err;
      throw new WebSourceError(400, 'Não consegui abrir esse site. Confira se o link está certo e se o site está no ar.');
    }
    throw new WebSourceError(400, 'Não consegui abrir esse site. Confira se o link está certo e se o site está no ar.');
  }
  const finalRootUrl = rootPage.finalUrl;
  addCandidates(rootPage.candidates, rootPage.meta);
  // Adicionar fonte e leve: valida e guarda o site na hora. A procura
  // da obra acontece depois, individualmente, ao abrir filme ou serie.
  if (quick) {
    void startDriveIndex(finalRootUrl, rootPage);
    const driveIndex = await driveIndexWait(finalRootUrl, 2500);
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
  if (!rootPage.directVideo && found.size < 20 && Date.now() < deadline - 5000) {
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
        if (depth < WEB_SOURCE_LIMITS.maxDepth) enqueue(result.links, frontier);
      }
    }
  }

  // Busca funda: se a leitura normal achou pouco ou nada, nao desiste.
  // Entra em sitemap inteiro, robots, feeds, WordPress/API, scripts,
  // players externos embutidos, subdominios e caminhos comuns de video,
  // seguindo links bem mais fundo antes de dizer que nao tem video.
  if (!rootPage.directVideo) {
    const deepDeadline = Date.now() + WEB_SOURCE_LIMITS.deepScanExtraMs;
    type DeepJob = { url: string; depth: number; score: number };
    const deepVisited = new Set<string>(visited);
    let deepQueue: DeepJob[] = [];
    const enqueueDeep = (urls: string[], depth: number, score: number) => {
      for (const raw of urls) {
        try {
          const url = parsePublicUrl(raw);
          if (isVideoUrl(url)) {
            addCandidates([{ url: url.toString(), title: '', posterUrl: '', pageUrl: finalRootUrl, kind: 'link' }], rootPage.meta);
            continue;
          }
          const key = canonicalUrlKey(url);
          if (deepVisited.has(key)) continue;
          deepVisited.add(key);
          const hint = LINK_HINT_RE.test(`${url.hostname}${url.pathname}`) || PLAYER_HINT_RE.test(`${url.hostname}${url.pathname}`) ? 20 : 0;
          deepQueue.push({ url: url.toString(), depth, score: score + hint - depth * 2 });
        } catch { /* endereco fora */ }
      }
    };
    for (const page of deepResources) {
      enqueueDeep(page.playerLinks, 1, 50);
      enqueueDeep(page.feeds, 1, 35);
      enqueueDeep(page.scripts, 1, 25);
      enqueueDeep(page.links, 1, 20);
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
        try { return { job, result: await fetchPage(job.url, finalRootUrl, deepDeadline) }; }
        catch { return { job, result: null }; }
      }));
      for (const { job, result } of results) {
        if (!result) continue;
        deepResources.push(result);
        addCandidates(result.candidates, result.meta);
        if (job.depth >= WEB_SOURCE_LIMITS.deepMaxDepth) continue;
        enqueueDeep(result.playerLinks, job.depth + 1, 50);
        enqueueDeep(result.feeds, job.depth + 1, 35);
        enqueueDeep(result.scripts, job.depth + 1, 25);
        enqueueDeep(result.links, job.depth + 1, 20);
        // Player externo pode apontar para outro player: segue tambem.
        const pageUrl = new URL(result.finalUrl);
        if (!sameRegistrableSite(pageUrl, new URL(finalRootUrl))) {
          enqueueDeep(extractPlayerLinks('', result.finalUrl), job.depth + 1, 10);
        }
      }
    }
  }

  void startDriveIndex(finalRootUrl, rootPage);
  for (const page of deepResources) if (page.drive?.length) mergeDriveIndexEntries(finalRootUrl, page.drive);
  const driveIndex = await driveIndexWait(finalRootUrl, 2500);
  if (!found.size && !driveIndex.length) {
    throw new WebSourceError(422, 'Não há vídeos nesse site.');
  }
  return sourceFromFound(finalRootUrl, rootPage, found, driveIndex, driveIndexSnapshot(finalRootUrl).complete);
}

function sourceFromFound(finalRootUrl: string, rootPage: PageResult | null, found: Map<string, FoundVideo>, driveIndex: DriveIndexEntry[] = [], driveIndexComplete = false): WebSource {

  const host = new URL(finalRootUrl).hostname.toLowerCase().replace(/^www\./, '');
  const siteTitle =
    rootPage?.meta.siteName ||
    usableTitle((rootPage?.meta.title || '').split(/\s+[|\-–—:]\s+/)[0] || '') ||
    host;
  const sourceId = `web_${hash16(`${host}\n${canonicalUrlKey(new URL(finalRootUrl))}`)}`;
  const now = Date.now();
  const items: VideoItem[] = [...found.values()]
    .sort((a, b) => a.order - b.order)
    .map((video) => {
      const url = new URL(video.url);
      const parsed = parseCleanMediaTitle(video.title);
      return {
        videoKey: `web_${crypto.createHash('sha256').update(canonicalUrlKey(url)).digest('hex').slice(0, 24)}`,
        // 'website' entra em shared/types pelo outro agente; ate la o cast
        // mantem o backend compilando sem tocar no arquivo compartilhado.
        source: 'website' as VideoItem['source'],
        title: parsed.displayTitle || video.title,
        rawTitle: video.title,
        description: '',
        channelId: sourceId,
        channelName: siteTitle,
        posterUrl: video.posterUrl.startsWith('https://') ? video.posterUrl : '',
        streamUrl: `/api/web-source/stream?url=${encodeURIComponent(video.url)}`,
        duration: 0,
        sizeBytes: 0,
        year: parsed.year || '',
        date: now,
        mimeType: mimeFor(url),
        audioType: parsed.audioType,
        seriesTitle: parsed.seriesTitle,
        seriesKey: parsed.seriesKey,
        seasonNumber: parsed.seasonNumber,
        episodeNumber: parsed.episodeNumber,
        episodeTitle: parsed.episodeTitle,
        isNovelinha: false,
      };
    });

  return {
    id: sourceId,
    title: siteTitle,
    url: finalRootUrl,
    host,
    items,
    driveIndex,
    driveLinkCount: driveIndex.length,
    driveIndexUpdatedAt: now,
    driveIndexComplete,
    addedAt: now,
    updatedAt: now,
  };
}

// ---------------------------------------------------------------------------
// Stream: proxy com Range, HEAD e manifest HLS reescrito
// ---------------------------------------------------------------------------

export function proxyStreamUrl(absoluteUrl: string, mediaToken: string): string {
  if (mediaToken === 'trailer') return `/api/trailer/stream?url=${encodeURIComponent(absoluteUrl)}`;
  return `/api/web-source/stream?url=${encodeURIComponent(absoluteUrl)}&mt=${encodeURIComponent(mediaToken)}`;
}

/** Toda URI do manifest (segmentos, variantes, chave, mapa, legendas) volta pelo proxy. */
export function rewriteHlsManifest(manifest: string, manifestUrl: string, mediaToken: string): string {
  const rewrite = (raw: string): string => {
    const value = raw.trim();
    if (!value || value.startsWith('data:')) return raw;
    const resolved = resolveUrl(value, manifestUrl);
    if (!resolved) return raw;
    // Mesmo destino privado vira proxy: quem bloqueia e o stream, nao o
    // navegador da pessoa buscando endereco interno por conta propria.
    return proxyStreamUrl(resolved.toString(), mediaToken);
  };
  return String(manifest || '')
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        return line.replace(/URI="([^"]*)"/gi, (_m, uri: string) => `URI="${rewrite(uri)}"`);
      }
      return rewrite(trimmed);
    })
    .join('\n');
}

function inferContentType(url: URL, upstreamType: string): string {
  const type = upstreamType.split(';')[0].trim().toLowerCase();
  if (type && type !== 'application/octet-stream' && type !== 'binary/octet-stream') return upstreamType;
  const path = url.pathname.toLowerCase();
  if (path.endsWith('.m3u8')) return 'application/vnd.apple.mpegurl';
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
  uid: string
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
    const isHead = req.method === 'HEAD';
    const range = typeof req.headers.range === 'string' ? req.headers.range : '';
    const headers: Record<string, string> = {
      ...baseHeaders(target, '*/*'),
      // Sem Accept-Encoding: o corpo vai direto, sem baixar nem recomprimir.
    };
    if (range && !isHead && !target.pathname.toLowerCase().endsWith('.m3u8')) {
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

    const upstreamType = String(upstream.headers['content-type'] || '');
    const contentType = inferContentType(upstream.url, upstreamType);
    const isManifest =
      upstream.url.pathname.toLowerCase().endsWith('.m3u8') || contentType.toLowerCase().includes('mpegurl');

    if (upstream.status !== 200 && upstream.status !== 206) {
      upstream.body.destroy();
      res.status(upstream.status === 404 ? 404 : 502).json({ error: 'Esse vídeo não está mais disponível no site.' });
      return;
    }
    const bareType = contentType.split(';')[0].trim().toLowerCase();
    if (!isManifest && !isVideoUrl(upstream.url) && (bareType === 'text/html' || bareType === 'application/json')) {
      upstream.body.destroy();
      res.status(502).json({ error: 'Esse link não devolveu um vídeo. Talvez ele tenha expirado no site.' });
      return;
    }

    if (isManifest) {
      // Manifest e texto pequeno: le com teto, reescreve e devolve. No HEAD
      // o corpo nao vem, entao busca o manifest para saber o tamanho final.
      if (isHead) {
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
      const { buffer } = await readBodyCapped(upstream, WEB_SOURCE_LIMITS.manifestBytes, Date.now() + 20000);
      const text = decodeText(buffer, upstreamType);
      if (!text.trimStart().startsWith('#EXTM3U')) {
        res.status(502).json({ error: 'Esse link não devolveu um vídeo. Talvez ele tenha expirado no site.' });
        return;
      }
      const rewritten = rewriteHlsManifest(text, upstream.url.toString(), mediaToken);
      res.status(200);
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Cache-Control', 'private, max-age=30');
      res.setHeader('Content-Length', String(Buffer.byteLength(rewritten)));
      if (isHead) { res.end(); return; }
      res.end(rewritten);
      return;
    }

    res.status(upstream.status === 206 ? 206 : 200);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', String(upstream.headers['accept-ranges'] || 'bytes'));
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('X-Accel-Buffering', 'no');
    for (const name of ['content-range', 'content-length', 'etag', 'last-modified', 'content-encoding']) {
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


// ---------------------------------------------------------------------------
// Busca individual por obra numa fonte ja adicionada: rapida e focada no
// titulo aberto, sem varrer o site inteiro ao adicionar a fonte.
// ---------------------------------------------------------------------------

function normalizedWords(text: string): string[] {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .split(/[^a-z0-9]+/).filter((word) => word.length > 1 && !['de', 'da', 'do', 'das', 'dos', 'e', 'the', 'of'].includes(word));
}

export async function findInWebSource(rawUrl: string, terms: string[], mediaToken = '', suppliedIndex: DriveIndexEntry[] = []): Promise<VideoItem[]> {
  const deadline = Date.now() + 60000;
  const rootParsed = parsePublicUrl(rawUrl);
  const rootUrl = rootParsed.toString();
  const termWords = terms.map(normalizedWords).filter((words) => words.length);
  if (!termWords.length) return [];
  const overlap = (text: string) => {
    const words = new Set(normalizedWords(decodeURIComponent(text).replace(/[-_]+/g, ' ')));
    return Math.max(...termWords.map((wanted) => wanted.filter((word) => words.has(word)).length / wanted.length), 0);
  };

  const found = new Map<string, FoundVideo>();
  let order = 0;
  const addMatching = (candidates: VideoCandidate[], page: PageResult) => {
    const pageScore = Math.max(overlap(page.finalUrl), overlap(page.meta.title));
    for (const candidate of candidates) {
      const score = Math.max(pageScore, overlap(candidate.title), overlap(candidate.url));
      if (score < 0.34) continue;
      const url = new URL(candidate.url);
      const key = canonicalUrlKey(url);
      if (found.has(key)) continue;
      found.set(key, {
        url: candidate.url,
        title: candidate.title || usableTitle(page.meta.title) || prettifyFileName(url),
        posterUrl: candidate.posterUrl,
        order: order++,
      });
    }
  };

  const driveContexts: DriveIndexEntry[] = [];
  const collectDrive = (page: PageResult) => {
    if (page.drive?.length) {
      mergeDriveIndexEntries(rawUrl, page.drive);
      driveContexts.push(...page.drive);
    }
  };
  // Índice salvo no cliente + cache do servidor entram antes de varrer:
  // abrir a obra resolve só os links que casam, sem baixar o resto.
  if (suppliedIndex.length) mergeDriveIndexEntries(rawUrl, suppliedIndex);
  void startDriveIndex(rawUrl);
  let rootPage: PageResult | null = null;
  try {
    rootPage = await fetchPage(rootUrl, rootUrl, deadline);
  } catch { /* raiz bloqueada nao encerra: sementes e sitemap ainda tentam */ }
  const finalRootUrl = rootPage?.finalUrl || rootUrl;
  if (rootPage) { addMatching(rootPage.candidates, rootPage); collectDrive(rootPage); }

  const seeds = new Set<string>();
  // Todos os titulos conhecidos (portugues, ingles, original e traduzidos)
  // viram busca e caminho provavel. Antes so o primeiro termo semeava a
  // procura, entao fonte com o titulo no outro idioma nao associava.
  for (const query of [...new Set(terms.map((term) => term.trim()).filter(Boolean))]) {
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

  type Job = { url: string; depth: number; score: number };
  const visited = new Set<string>([canonicalUrlKey(new URL(finalRootUrl))]);
  const queue: Job[] = [];
  const enqueue = (urls: string[], depth: number, bonus: number) => {
    for (const raw of urls) {
      try {
        const url = parsePublicUrl(raw);
        if (isVideoUrl(url)) {
          if (overlap(url.toString()) >= 0.34) {
            const key = canonicalUrlKey(url);
            if (!found.has(key)) found.set(key, { url: url.toString(), title: prettifyFileName(url), posterUrl: '', order: order++ });
          }
          continue;
        }
        const key = canonicalUrlKey(url);
        if (visited.has(key)) continue;
        visited.add(key);
        const score = overlap(url.toString()) * 100 + bonus
          + (PLAYER_HINT_RE.test(`${url.hostname}${url.pathname}`) ? 18 : 0)
          + (LINK_HINT_RE.test(url.pathname) ? 8 : 0) - depth * 4;
        queue.push({ url: url.toString(), depth, score });
      } catch { /* endereco fora */ }
    }
  };
  enqueue([...seeds], 1, 35);
  if (rootPage) {
    enqueue(rootPage.links, 1, 10);
    enqueue(rootPage.playerLinks, 1, 25);
    enqueue(rootPage.feeds, 1, 15);
    enqueue(rootPage.scripts, 1, 12);
  }
  // Sitemap filtrado pelo titulo costuma achar a pagina da obra direto.
  try {
    const mapLinks = await sitemapLinks(finalRootUrl, Math.min(deadline, Date.now() + 15000), true);
    enqueue(mapLinks, 1, 45);
  } catch { /* sitemap e bonus */ }

  let pages = 0;
  while (queue.length && Date.now() < deadline - 800) {
    queue.sort((a, b) => b.score - a.score);
    // Depois das sementes, link sem relacao com o titulo nao entra.
    const batch = queue.splice(0, 16);
    if (!batch.length) break;
    pages += batch.length;
    const results = await Promise.all(batch.map(async (job) => {
      try { return { job, result: await fetchPage(job.url, finalRootUrl, deadline) }; }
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
    if ((found.size >= 3 || driveContexts.some((e) => Math.max(overlap(e.title), overlap(e.context)) >= 0.34)) && pages >= 24) break;
  }
  const webItems = sourceFromFound(finalRootUrl, rootPage, found).items;
  if (!mediaToken) return webItems;
  // Espera curta pelo índice de fundo só se ainda não casou nada.
  let index = driveIndexSnapshot(rawUrl).entries;
  const entryScore = (e: DriveIndexEntry) => Math.max(overlap(e.title), overlap(e.context), overlap(e.pageUrl));
  if (!index.some((e) => entryScore(e) >= 0.34)) {
    index = await driveIndexWait(rawUrl, 8000);
  }
  const allEntries = [...new Map([...index, ...driveContexts].map((e) => [`${e.kind}:${e.id}`, e])).values()];
  const matchedEntries = allEntries.filter((e) => entryScore(e) >= 0.34);
  if (!matchedEntries.length) return webItems;
  const host = new URL(finalRootUrl).hostname.toLowerCase().replace(/^www\./, '');
  const sourceId = webItems[0]?.channelId || `web_${hash16(`${host}\n${canonicalUrlKey(new URL(finalRootUrl))}`)}`;
  const driveItems: VideoItem[] = [];
  for (let i = 0; i < matchedEntries.length; i += 16) {
    const lists = await Promise.all(matchedEntries.slice(i, i + 16).map((entry) =>
      driveItemsFromLinks({
        links: [{ kind: entry.kind, id: entry.id }],
        caption: entry.title || entry.context,
        channelId: sourceId, channelName: host, mediaToken,
        date: Date.now(), messageId: 0, maxItems: Number.POSITIVE_INFINITY,
      }).catch(() => [] as VideoItem[])));
    driveItems.push(...lists.flat());
  }
  const matched = driveItems.filter((item) =>
    Math.max(overlap(item.title), overlap(item.rawTitle || ''), overlap(item.seriesTitle || ''), overlap(item.folderName || '')) >= 0.34
    || item.episodeNumber !== undefined);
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
        if (typeof v.url === 'string' && v.url.length <= 65536) {
          sources.push({ url: v.url, driveIndex: Array.isArray(v.driveIndex) ? v.driveIndex as DriveIndexEntry[] : [] });
        }
      }
    }
  }
  const terms = Array.isArray(body.terms)
    ? body.terms.filter((value): value is string => typeof value === 'string' && value.trim().length >= 2).map((value) => value.trim().slice(0, 1000))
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
  const driveIndexes = sources.map((source) => ({
    url: source.url,
    ...driveIndexSnapshot(source.url),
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

export async function handleWebSourceScan(req: Request, res: Response, uid: string): Promise<void> {
  void uid;
  const body = (req.body || {}) as { url?: unknown };
  const url = typeof body.url === 'string' ? body.url.trim() : '';
  if (!url || url.length > 65536) {
    res.status(400).json({ ok: false, error: 'Cole o endereço do site para eu procurar os vídeos.' });
    return;
  }
  try {
    const source = await scanWebSource(url, true);
    res.json({ ok: true, source });
  } catch (err) {
    if (err instanceof WebSourceError && err.status === 422) {
      res.status(422).json({ ok: false, error: 'Não há vídeos nesse site.', items: [] });
      return;
    }
    if (err instanceof WebSourceError) {
      res.status(err.status).json({ ok: false, error: err.message });
      return;
    }
    console.error('[web-source] scan failed:', err instanceof Error ? err.message : 'unknown');
    res.status(502).json({ ok: false, error: 'Não consegui acessar esse site agora. Tente de novo em instantes.' });
  }
}

export async function handleWebSourceIndex(req: Request, res: Response, mediaToken = ''): Promise<void> {
  const body = (req.body || {}) as { sources?: unknown; waitMs?: unknown; force?: unknown };
  const sources: Array<{ url: string; driveIndex: DriveIndexEntry[] }> = [];
  if (Array.isArray(body.sources)) for (const value of body.sources) {
    if (typeof value === 'string') sources.push({ url: value, driveIndex: [] });
    else if (value && typeof value === 'object') { const v=value as Record<string,unknown>; if (typeof v.url==='string') sources.push({url:v.url, driveIndex:Array.isArray(v.driveIndex)?v.driveIndex as DriveIndexEntry[]:[]}); }
  }
  const waitMs = Math.min(15000, Math.max(0, Number(body.waitMs || 8000)));
  await Promise.all(sources.map(async (source) => {
    try { parsePublicUrl(source.url); } catch { return; }
    if (source.driveIndex.length) mergeDriveIndexEntries(source.url, source.driveIndex);
    void startDriveIndex(source.url, null, body.force === true);
    void startDriveMaterialize(source.url, mediaToken, body.force === true);
    await driveIndexWait(source.url, waitMs);
    const state = driveIndexState(source.url);
    if (state.materializePromise) await Promise.race([state.materializePromise, new Promise((r) => setTimeout(r, waitMs))]);
    void startDriveMaterialize(source.url, mediaToken);
  }));
  res.json({ ok: true, driveIndexes: sources.map((source)=>({url:source.url,...driveIndexSnapshot(source.url),...driveMaterializedSnapshot(source.url),driveLinkCount:driveIndexSnapshot(source.url).entries.length})) });
}
