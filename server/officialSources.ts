import crypto from 'crypto';
import type { OfficialFreeSiteSource, VideoItem } from '../shared/types.js';
import {
  browseYouTubeWorks,
  isCompleteYouTubeWork,
  matchesWorkTitle,
  normalizeWorkQuery,
  officialWorkFields,
  type YouTubeBrowseResult,
} from './youtubeSource.js';

// Fontes oficiais gratuitas e legais, no mesmo molde do YouTube:
// reprodução só pelo embed oficial público, sem hospedar, baixar ou
// extrair stream. Sem Internet Archive/Wikimedia/NASA/Pexels/Pixabay e
// sem Vimeo (a busca dele exige token: não fingimos fonte navegável).
// Se não reproduz oficialmente (embed bloqueado/privado/NSFW), não entra.

export type OfficialSourceId = 'youtube' | 'dailymotion' | 'peertube';
export type OfficialBrowseResult = YouTubeBrowseResult;
export type { OfficialFreeSiteSource };

// ---------------------------------------------------------------------
// Sites oficiais gratuitos (Fonte de fora): testados um a um em
// 2026-12-31 a partir do servidor (status, redirect e cabeçalhos de
// frame). Todos responderam 200; nenhum foi removido, porque nenhum
// comprovadamente deixou de abrir no navegador. mode 'iframe' só onde
// não há X-Frame-Options DENY/SAMEORIGIN nem CSP frame-ancestors
// restritivo; o resto abre fora. Nenhum ganha catálogo/busca internos
// fingidos: sem API/embed público real, é só o site oficial, com
// login só lá dentro. Fora da lista de propósito: Kanopy/Hoopla
// (cartão de biblioteca estrangeira), Samsung TV Plus (página de
// marketing, sem player web), Crunchyroll (pago e 403 anti-bot),
// DocuBay/MagellanTV/Dove/Screambox/Belas Artes/DarkFlix/Oldflix/
// Looke/Filmicca/MUBI (assinatura, não grátis). SBT/+SBT, TV Brasil/
// EBC e Globoplay responderam 403 a partir deste servidor (bloqueio
// geográfico/anti-bot), o que não prova que não abram no navegador da
// pessoa no Brasil; não entram até serem confirmados no aparelho.
// ---------------------------------------------------------------------

const LOGIN_NOTE = 'Pode exigir login/assinatura';
const BRAZIL_NOTE = 'Disponibilidade no Brasil pode variar';

function officialSite(
  id: string, title: string, url: string, host: string,
  aliases: string[], mode: 'iframe' | 'external', note: string,
): OfficialFreeSiteSource {
  return {
    id, title, url, host, aliases, mode, note,
    subtitle: mode === 'iframe'
      ? `Site oficial dentro do YuCine${note ? ` · ${note}` : ''}`
      : `Abre no site oficial${note ? ` · ${note}` : ''}`,
  };
}

export const OFFICIAL_FREE_SITE_SOURCES: OfficialFreeSiteSource[] = [
  officialSite('pluto-tv', 'Pluto TV', 'https://pluto.tv/br/', 'pluto.tv',
    ['pluto', 'pluto tv', 'pluto.tv'], 'iframe', 'sem conta'),
  // Mercado Play manda X-Frame-Options DENY + frame-ancestors só dos
  // domínios Mercado Livre: iframe fica branco, então abre fora.
  officialSite('mercado-play', 'Mercado Play', 'https://play.mercadolivre.com.br/', 'play.mercadolivre.com.br',
    ['mercado livre play', 'mercadolivre', 'play.mercadolivre.com.br'], 'external',
    `${LOGIN_NOTE} · login só na página oficial`),
  officialSite('rakuten-viki', 'Rakuten Viki', 'https://www.viki.com/', 'viki.com',
    ['viki', 'rakuten viki', 'viki.com'], 'iframe', LOGIN_NOTE),
  officialSite('iqiyi', 'iQIYI', 'https://www.iq.com/', 'iq.com',
    ['iqiyi', 'i qiyi', 'aiqiyi', 'iq.com'], 'iframe', LOGIN_NOTE),
  officialSite('kocowa', 'KOCOWA+', 'https://www.kocowa.com/', 'kocowa.com',
    ['kocowa', 'kocowa plus', 'kocowa.com'], 'iframe', LOGIN_NOTE),
  officialSite('libreflix', 'Libreflix', 'https://libreflix.org/', 'libreflix.org',
    ['libreflix', 'libreflix.org'], 'iframe', 'sem conta'),
  officialSite('bandplay', 'BandPlay', 'https://www.bandplay.com.br/', 'bandplay.com.br',
    ['bandplay', 'band play', 'bandplay.com.br'], 'iframe', LOGIN_NOTE),
  officialSite('sesc-digital', 'Sesc Digital', 'https://sesc.digital/', 'sesc.digital',
    ['sesc', 'sesc digital', 'sesc.digital'], 'iframe', LOGIN_NOTE),
  officialSite('cultura-play', 'Cultura Play', 'https://culturaplay.com.br/', 'culturaplay.com.br',
    ['cultura play', 'tv cultura', 'culturaplay.com.br'], 'iframe', LOGIN_NOTE),
  officialSite('wetv', 'WeTV', 'https://wetv.vip/', 'wetv.vip',
    ['we tv', 'wetv', 'wetv.vip'], 'external', LOGIN_NOTE),
  officialSite('asiancrush', 'AsianCrush', 'https://www.asiancrush.com/', 'asiancrush.com',
    ['asian crush', 'asiancrush', 'asiancrush.com'], 'external', LOGIN_NOTE),
  officialSite('plex', 'Plex', 'https://watch.plex.tv/', 'watch.plex.tv',
    ['plex tv', 'watch plex', 'plex.tv', 'watch.plex.tv'], 'external',
    `${LOGIN_NOTE} · login só na página oficial`),
  officialSite('filmzie', 'Filmzie', 'https://filmzie.com/', 'filmzie.com',
    ['filmzie', 'filmzie.com'], 'external', ''),
  officialSite('rakuten-tv', 'Rakuten TV', 'https://www.rakuten.tv/br', 'rakuten.tv',
    ['rakuten tv', 'rakuten.tv'], 'external', LOGIN_NOTE),
  officialSite('filmrise', 'FilmRise', 'https://filmrise.com/', 'filmrise.com',
    ['film rise', 'filmrise', 'filmrise.com'], 'external', BRAZIL_NOTE),
  officialSite('tubi', 'Tubi', 'https://tubitv.com/', 'tubitv.com',
    ['tubi tv', 'tubi', 'tubitv.com'], 'external', BRAZIL_NOTE),
  officialSite('roku-channel', 'Roku Channel', 'https://therokuchannel.roku.com/', 'therokuchannel.roku.com',
    ['roku', 'roku channel', 'the roku channel', 'therokuchannel.roku.com'], 'external', BRAZIL_NOTE),
  officialSite('spcine-play', 'SPCine Play', 'https://www.spcineplay.com.br/', 'spcineplay.com.br',
    ['spcine', 'spcine play', 'spcineplay.com.br'], 'external', LOGIN_NOTE),
  officialSite('vix', 'ViX', 'https://vix.com/', 'vix.com',
    ['vix', 'vix.com'], 'external', BRAZIL_NOTE),
  officialSite('canela-tv', 'Canela.TV', 'https://www.canela.tv/', 'canela.tv',
    ['canela', 'canela tv', 'canela.tv'], 'external', BRAZIL_NOTE),
  officialSite('xumo-play', 'Xumo Play', 'https://www.xumo.tv/', 'xumo.tv',
    ['xumo', 'xumo play', 'xumo.tv'], 'external', BRAZIL_NOTE),
  officialSite('fawesome', 'Fawesome', 'https://fawesome.tv/', 'fawesome.tv',
    ['fawesome', 'fawesome.tv'], 'external', BRAZIL_NOTE),
  officialSite('retrocrush', 'RetroCrush', 'https://www.retrocrush.tv/', 'retrocrush.tv',
    ['retrocrush', 'retro crush', 'retrocrush.tv'], 'external', BRAZIL_NOTE),
];

// Hosts oficiais protegidos (login/DRM/anúncio): fonte interna nunca
// varre nem extrai stream deles; no máximo a página oficial titulada
// entra no catálogo, sem stream fingido. Libreflix fica fora: é
// catálogo aberto e a leitura interna pode tentar de verdade.
export const PROTECTED_OFFICIAL_HOSTS = [
  'pluto.tv', 'mercadoplay.com.br', 'play.mercadolibre.com.br',
  'play.mercadolivre.com.br', 'viki.com', 'iq.com', 'iqiyi.com',
  'wetv.vip', 'kocowa.com', 'asiancrush.com', 'plex.tv', 'filmzie.com',
  'rakuten.tv', 'filmrise.com', 'tubitv.com', 'roku.com', 'vix.com',
  'canela.tv', 'xumo.tv', 'fawesome.tv', 'retrocrush.tv',
  'bandplay.com.br', 'bandplay.com', 'sesc.digital', 'culturaplay.com.br',
  'spcineplay.com.br',
];

export function isProtectedOfficialHost(hostname: string): boolean {
  const host = String(hostname || '').toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  if (host.startsWith('play.mercadolibre.') || host.startsWith('play.mercadolivre.')) return true;
  return PROTECTED_OFFICIAL_HOSTS.some((entry) => host === entry || host.endsWith(`.${entry}`));
}

export interface OfficialSiteProbe {
  ok: boolean;
  status: number;
  finalUrl: string;
  frameBlocked: boolean;
  mode: 'iframe' | 'external';
}

/** Frame bloqueado pelos cabeçalhos? ALLOW-FROM é ignorado pelos
 * navegadores atuais, então não conta como bloqueio. */
export function frameBlockedByHeaders(headers: Headers): boolean {
  const xfo = String(headers.get('x-frame-options') || '').toLowerCase();
  if (/\b(deny|sameorigin)\b/.test(xfo)) return true;
  const csp = String(headers.get('content-security-policy') || '');
  const ancestors = /frame-ancestors\s+([^;]+)/i.exec(csp)?.[1]?.trim().toLowerCase() || '';
  if (!ancestors) return false;
  // Só libera se qualquer origem pode embutir.
  return !ancestors.split(/\s+/).includes('*');
}

/** Testa se um site oficial abre e se aceita navegador interno. Só lê
 * cabeçalhos/status da página pública: sem login, sem contornar
 * captcha/DRM e sem extrair catálogo ou stream. */
export async function probeOfficialSite(
  rawUrl: string,
  fetchImpl: FetchLike = fetch,
): Promise<OfficialSiteProbe> {
  try {
    const url = new URL(String(rawUrl || ''));
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('url');
    const res = await fetchImpl(url.toString(), {
      headers: { 'User-Agent': UA, 'Accept-Language': 'pt-BR,pt;q=0.9' },
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
    });
    const frameBlocked = frameBlockedByHeaders(res.headers);
    // Corpo descartado: a checagem é só abertura/frame.
    await res.body?.cancel().catch(() => undefined);
    return {
      ok: res.status >= 200 && res.status < 400,
      status: res.status,
      finalUrl: res.url || url.toString(),
      frameBlocked,
      mode: frameBlocked ? 'external' : 'iframe',
    };
  } catch {
    return { ok: false, status: 0, finalUrl: String(rawUrl || ''), frameBlocked: true, mode: 'external' };
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_CURSOR_LENGTH = 8192;
const BANNED_HOSTS = [
  'archive.org', 'wikimedia.org', 'wikipedia.org', 'nasa.gov',
  'pexels.com', 'pixabay.com',
];
const BANNED_TITLE_RE = /\b(internet archive|archive\.org|wikimedia|nasa|pexels|pixabay)\b/;

function plain(text: string): string {
  return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function isBannedSource(rawTitle: string, urls: Array<string | undefined>): boolean {
  if (BANNED_TITLE_RE.test(plain(rawTitle))) return true;
  return urls.some((raw) => {
    if (!raw) return false;
    try {
      const host = new URL(raw).hostname.toLowerCase();
      return BANNED_HOSTS.some((banned) => host === banned || host.endsWith(`.${banned}`));
    } catch {
      return true;
    }
  });
}

function httpsUrl(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return '';
  try {
    const url = new URL(text);
    return url.protocol === 'https:' ? url.toString() : '';
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------------
// Cursor opaco limitado, igual ao do YouTube: índice da consulta
// variada + página/start da API + chaves já entregues (sem repetir).
// ---------------------------------------------------------------------

interface OfficialCursorState {
  f: number;
  p: number;
  seen: string[];
  sid?: string;
}

// O cursor só carrega as chaves recentes (teto de tamanho); a sessão
// no servidor guarda todas as já entregues nesta rolagem, para o mesmo
// vídeo não voltar páginas depois com outro título. Servidor reiniciou:
// vale o que está no cursor e a rolagem continua sem travar.
const browseSessions = new Map<string, { seen: Set<string>; at: number }>();

function sessionSeen(sid: string | undefined, cursorSeen: string[]): Set<string> {
  const seen = new Set(cursorSeen);
  if (sid) {
    const session = browseSessions.get(sid);
    if (session) {
      session.at = Date.now();
      for (const key of session.seen) seen.add(key);
    }
  }
  return seen;
}

function rememberSession(sid: string, keys: Iterable<string>): void {
  let session = browseSessions.get(sid);
  if (!session) {
    session = { seen: new Set(), at: Date.now() };
    browseSessions.set(sid, session);
  }
  session.at = Date.now();
  for (const key of keys) session.seen.add(key);
  if (session.seen.size > 4000) {
    const keep = [...session.seen].slice(-2000);
    session.seen = new Set(keep);
  }
  if (browseSessions.size > 200) {
    const oldest = [...browseSessions.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) browseSessions.delete(oldest[0]);
  }
}

function newSessionId(): string {
  return crypto.randomBytes(8).toString('hex');
}

function cursorHash(source: OfficialSourceId, query: string): string {
  return crypto.createHash('sha256').update(`${source}:${plain(query)}`).digest('hex').slice(0, 16);
}

function encodeCursor(source: OfficialSourceId, query: string, state: OfficialCursorState): string {
  const seen = [...state.seen];
  for (;;) {
    const payload = JSON.stringify({
      v: 1, s: source, qh: cursorHash(source, query), f: state.f, p: state.p, seen,
      sid: state.sid || '',
    });
    const cursor = Buffer.from(payload, 'utf8').toString('base64url');
    if (cursor.length <= MAX_CURSOR_LENGTH || !seen.length) return cursor;
    seen.splice(0, Math.ceil(seen.length / 4));
  }
}

function decodeCursor(source: OfficialSourceId, query: string, raw?: string): OfficialCursorState {
  const fresh: OfficialCursorState = { f: 0, p: source === 'dailymotion' ? 1 : 0, seen: [] };
  const text = String(raw || '').trim();
  if (!text || text.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(text)) return fresh;
  try {
    const data = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (data.v !== 1 || data.s !== source || data.qh !== cursorHash(source, query)) return fresh;
    const f = Number(data.f);
    const p = Number(data.p);
    if (!Number.isInteger(f) || f < 0 || f > 100_000) return fresh;
    if (!Number.isInteger(p) || p < 0 || p > 100_000) return fresh;
    const seen = Array.isArray(data.seen)
      ? data.seen.filter((entry): entry is string =>
          typeof entry === 'string' && entry.length > 0 && entry.length <= 64).slice(-160)
      : [];
    const sid = typeof data.sid === 'string' && /^[a-f0-9]{16}$/.test(data.sid)
      ? data.sid
      : undefined;
    return { f, p, seen, sid };
  } catch {
    return fresh;
  }
}

// Coletor de página: intercala consultas, dedupe dentro da página e
// contra o cursor, só completo real e (com query) match forte.
function makeCollector(query: string, seen: Iterable<string>, pageSize: number) {
  const seenKeys = new Set(seen);
  const pageKeys = new Set<string>();
  const out: VideoItem[] = [];
  const deliveredKeys: string[] = [];
  const workKeyOf = (item: VideoItem) => `w:${crypto.createHash('sha256')
    .update(`${plain(item.seriesTitle || item.title)}:${item.year || ''}:${item.seasonNumber || ''}:${item.episodeNumber || ''}`)
    .digest('hex').slice(0, 16)}`;
  const collect = (lists: VideoItem[][]) => {
    for (let index = 0; out.length < pageSize; index += 1) {
      let progressed = false;
      for (const list of lists) {
        const item = list[index];
        if (!item) continue;
        progressed = true;
        if (!isCompleteYouTubeWork(item.rawTitle || item.title, item.duration)) continue;
        if (query && !matchesWorkTitle(item, [query])) continue;
        const workKey = workKeyOf(item);
        // Mesmo vídeo com título diferente: a identidade é o embed
        // oficial (ID), nunca o título.
        const embedKey = item.officialEmbedUrl
          ? `e:${crypto.createHash('sha256').update(item.officialEmbedUrl.split('?')[0]).digest('hex').slice(0, 16)}`
          : item.videoKey;
        if (seenKeys.has(item.videoKey) || seenKeys.has(embedKey) || seenKeys.has(workKey)
          || pageKeys.has(item.videoKey) || pageKeys.has(embedKey) || pageKeys.has(workKey)) continue;
        pageKeys.add(item.videoKey);
        pageKeys.add(embedKey);
        pageKeys.add(workKey);
        deliveredKeys.push(item.videoKey, embedKey, workKey);
        out.push(item);
        if (out.length >= pageSize) break;
      }
      if (!progressed) break;
    }
  };
  return { out, deliveredKeys, collect };
}

// Cache curto de página da API: abrir de novo não repete a rede toda.
const pageCache = new Map<string, { at: number; value: unknown }>();

async function fetchJsonPage<T>(cacheKey: string, url: string, fetchImpl: FetchLike): Promise<T | null> {
  const cached = pageCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.value as T;
  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null) as T | null;
    if (data) {
      pageCache.set(cacheKey, { at: Date.now(), value: data });
      if (pageCache.size > 200) {
        const oldest = pageCache.keys().next().value;
        if (oldest) pageCache.delete(oldest);
      }
    }
    return data;
  } catch {
    return null;
  }
}

function queryVariantAt(query: string, index: number): string {
  const templates = [
    `${query} filme completo`,
    `${query} episódio completo dublado`,
    `${query} filme completo dublado`,
    `${query} filme completo legendado`,
    `${query} temporada 1 episódio 1`,
    `${query} full movie`,
    `${query} série completa episódio`,
    `${query} full episode`,
    `${query} filme inteiro dublado`,
    `${query} temporada 1 episódio 2`,
  ];
  if (index < templates.length) return templates[index];
  const rest = index - templates.length;
  if (rest % 4 === 3) return `${query} filme completo ${2024 - (Math.floor(rest / 4) % 20)}`;
  return `${query} temporada ${1 + Math.floor(rest / 12)} episódio ${3 + (rest % 12)} dublado`;
}

function seedAt(seeds: string[], index: number): string {
  const base = seeds[index % seeds.length];
  const cycle = Math.floor(index / seeds.length);
  if (!cycle) return base;
  const modifiers = ['2024', '2023', 'legendado', 'dublado', '2022', 'clássico', '2021', 'nacional'];
  for (let offset = 0; offset < modifiers.length; offset++) {
    const modifier = modifiers[(cycle - 1 + offset) % modifiers.length];
    if (!plain(base).includes(plain(modifier))) return `${base} ${modifier}`;
  }
  return `${base} ${2024 - (cycle % 15)}`;
}

// ---------------------------------------------------------------------
// Dailymotion: API pública sem token. Só allow_embed, público, sem
// senha, fora de live, completo pela mesma regra do YouTube.
// ---------------------------------------------------------------------

const DAILYMOTION_SEEDS = [
  'filme completo dublado',
  'série episódio completo dublado',
  'filme completo legendado',
  'filme de ação completo dublado',
  'filme de drama completo dublado',
  'filme de comédia completo dublado',
  'filme de terror completo dublado',
  'filme completo dublado 2024',
  'filme de romance completo dublado',
  'filme de suspense completo dublado',
  'episódio completo de série',
  'filme brasileiro completo',
  'filme de animação completo dublado',
  'full movie',
  'filme clássico completo',
  'filme completo dublado 2023',
  'filme de aventura completo dublado',
  'filme nacional completo',
  'longa metragem completo',
  'filme de mistério completo legendado',
  'filme de ficção científica completo dublado',
  'filme completo legendado 2022',
  'novela capítulo completo',
  'filme de crime completo dublado',
];

interface DailymotionVideo {
  id?: unknown;
  title?: unknown;
  duration?: unknown;
  thumbnail_720_url?: unknown;
  url?: unknown;
  allow_embed?: unknown;
  language?: unknown;
  private?: unknown;
  password_protected?: unknown;
  mode?: unknown;
}

function dailymotionItem(video: DailymotionVideo, now = Date.now()): VideoItem | null {
  const id = typeof video.id === 'string' ? video.id.trim() : '';
  if (!/^[A-Za-z0-9]{4,32}$/.test(id)) return null;
  if (video.allow_embed !== true) return null;
  if (video.private === true || video.password_protected === true) return null;
  const mode = typeof video.mode === 'string' ? video.mode.toLowerCase() : '';
  if (mode && mode !== 'vod') return null;
  const rawTitle = typeof video.title === 'string' ? video.title.trim() : '';
  const duration = Math.round(Number(video.duration || 0));
  if (!isCompleteYouTubeWork(rawTitle, duration)) return null;
  const posterUrl = httpsUrl(video.thumbnail_720_url);
  const watchUrl = httpsUrl(video.url);
  if (isBannedSource(rawTitle, [watchUrl, posterUrl])) return null;
  const fields = officialWorkFields(rawTitle);
  if (!fields) return null;
  const embedUrl = `https://www.dailymotion.com/embed/video/${id}?autoplay=1&mute=0`;
  return {
    videoKey: `dailymotion_${id}`,
    source: 'website',
    title: fields.title,
    rawTitle,
    posterSearchTitle: fields.posterSearchTitle,
    description: 'Reprodução pelo Dailymotion · o YuCine não hospeda este vídeo',
    channelId: 'dailymotion',
    channelName: 'Dailymotion',
    posterUrl,
    streamUrl: embedUrl,
    officialEmbedUrl: embedUrl,
    officialSourceName: 'Dailymotion',
    duration,
    sizeBytes: 0,
    year: fields.year,
    date: Math.floor(now / 1000),
    audioType: fields.audioType,
    seriesTitle: fields.seriesTitle,
    seriesKey: fields.seriesKey,
    seasonNumber: fields.seasonNumber,
    episodeNumber: fields.episodeNumber,
    episodeTitle: fields.episodeTitle,
    provenVideo: true,
    documentLink: false,
  };
}

interface DailymotionPage {
  items: VideoItem[];
  hasMore: boolean;
}

async function fetchDailymotionPage(
  text: string,
  page: number,
  fetchImpl: FetchLike,
): Promise<DailymotionPage> {
  const params = new URLSearchParams({
    search: text,
    page: String(Math.max(1, page)),
    limit: '50',
    fields: 'id,title,duration,thumbnail_720_url,url,allow_embed,language,private,password_protected,mode',
    sort: 'relevance',
  });
  const data = await fetchJsonPage<{ list?: DailymotionVideo[]; has_more?: boolean }>(
    `dailymotion:${plain(text)}:${page}`,
    `https://api.dailymotion.com/videos?${params.toString()}`,
    fetchImpl,
  );
  const list = Array.isArray(data?.list) ? data.list : [];
  return {
    items: list.map((video) => dailymotionItem(video))
      .filter((item): item is VideoItem => Boolean(item)),
    hasMore: data?.has_more === true,
  };
}

export async function browseDailymotionWorks(
  query = '',
  cursor = '',
  fetchImpl: FetchLike = fetch,
): Promise<OfficialBrowseResult> {
  const q = normalizeWorkQuery(query);
  const state = decodeCursor('dailymotion', q, cursor);
  const sid = state.sid || newSessionId();
  const pageSize = q ? 24 : 36;
  const collector = makeCollector(q, sessionSeen(state.sid, state.seen), pageSize);
  // Par de consultas por página da API: variedade + paginação real
  // (page/has_more); acabou o par, gira para as próximas consultas.
  for (let attempt = 0; attempt < 3 && collector.out.length < pageSize; attempt++) {
    const texts = [0, 1].map((offset) => (q
      ? queryVariantAt(q, state.f + offset)
      : seedAt(DAILYMOTION_SEEDS, state.f + offset)));
    const pages = await Promise.all(texts.map((text) =>
      fetchDailymotionPage(text, state.p, fetchImpl)));
    collector.collect(pages.map((page) => page.items));
    if (pages.some((page) => page.hasMore) && state.p < 10) {
      state.p += 1;
    } else {
      state.f += 2;
      state.p = 1;
    }
    if (collector.out.length >= Math.ceil(pageSize * 0.6)) break;
  }
  rememberSession(sid, collector.deliveredKeys);
  const seen = [...state.seen, ...collector.deliveredKeys].slice(-160);
  return {
    items: collector.out,
    nextCursor: encodeCursor('dailymotion', q, { f: state.f, p: state.p, seen, sid }),
  };
}

// ---------------------------------------------------------------------
// PeerTube via SepiaSearch: índice público das instâncias. Só público
// (privacy id 1), NSFW fora, embedUrl https válido, completo igual.
// ---------------------------------------------------------------------

const PEERTUBE_SEEDS = [
  'filme completo',
  'full movie',
  'série episódio completo',
  'filme dublado completo',
  'longa metragem completo',
  'filme completo legendado',
  'classic film full movie',
  'episódio completo série',
  'filme brasileiro completo',
  'filme de ação completo',
  'filme de drama completo',
  'full episode series',
  'filme clássico completo',
  'filme de comédia completo',
  'filme de terror completo',
  'cinema filme completo',
  'filme nacional completo',
  'filme de romance completo',
  'filme completo 2024',
  'filme de suspense completo',
];

interface PeerTubeVideo {
  name?: unknown;
  duration?: unknown;
  embedUrl?: unknown;
  thumbnailUrl?: unknown;
  previewUrl?: unknown;
  url?: unknown;
  privacy?: unknown;
  nsfw?: unknown;
  licence?: unknown;
  language?: unknown;
}

function peerTubeIsPublic(privacy: unknown): boolean {
  if (privacy === 1 || privacy === 'public') return true;
  if (privacy && typeof privacy === 'object') {
    const value = privacy as Record<string, unknown>;
    return value.id === 1 || value.label === 'Public';
  }
  return false;
}

function peerTubeItem(video: PeerTubeVideo, now = Date.now()): VideoItem | null {
  if (!peerTubeIsPublic(video.privacy)) return null;
  if (video.nsfw !== false) return null;
  const rawTitle = typeof video.name === 'string' ? video.name.trim() : '';
  const duration = Math.round(Number(video.duration || 0));
  if (!isCompleteYouTubeWork(rawTitle, duration)) return null;
  const embedRaw = httpsUrl(video.embedUrl);
  if (!embedRaw) return null;
  let embedUrl = '';
  try {
    const parsed = new URL(embedRaw);
    if (!parsed.pathname.includes('embed')) return null;
    parsed.searchParams.set('autoplay', '1');
    embedUrl = parsed.toString();
  } catch {
    return null;
  }
  const watchUrl = httpsUrl(video.url);
  const posterUrl = httpsUrl(video.thumbnailUrl) || httpsUrl(video.previewUrl);
  if (isBannedSource(rawTitle, [embedUrl, watchUrl, posterUrl])) return null;
  const fields = officialWorkFields(rawTitle);
  if (!fields) return null;
  const id = crypto.createHash('sha256').update(embedRaw).digest('hex').slice(0, 16);
  return {
    videoKey: `peertube_${id}`,
    source: 'website',
    title: fields.title,
    rawTitle,
    posterSearchTitle: fields.posterSearchTitle,
    description: 'Reprodução pelo PeerTube · o YuCine não hospeda este vídeo',
    channelId: 'peertube',
    channelName: 'PeerTube',
    posterUrl,
    streamUrl: embedUrl,
    officialEmbedUrl: embedUrl,
    officialSourceName: 'PeerTube',
    duration,
    sizeBytes: 0,
    year: fields.year,
    date: Math.floor(now / 1000),
    audioType: fields.audioType,
    seriesTitle: fields.seriesTitle,
    seriesKey: fields.seriesKey,
    seasonNumber: fields.seasonNumber,
    episodeNumber: fields.episodeNumber,
    episodeTitle: fields.episodeTitle,
    provenVideo: true,
    documentLink: false,
  };
}

interface PeerTubePage {
  items: VideoItem[];
  total: number;
}

async function fetchPeerTubePage(
  text: string,
  start: number,
  fetchImpl: FetchLike,
): Promise<PeerTubePage> {
  const params = new URLSearchParams({
    search: text,
    start: String(Math.max(0, start)),
    count: '50',
    sort: '-match',
    nsfw: 'false',
    // Nada válido (episódio/filme completo) tem menos de 10min.
    durationMin: '600',
  });
  const data = await fetchJsonPage<{ total?: number; data?: PeerTubeVideo[] }>(
    `peertube:${plain(text)}:${start}`,
    `https://sepiasearch.org/api/v1/search/videos?${params.toString()}`,
    fetchImpl,
  );
  const list = Array.isArray(data?.data) ? data.data : [];
  return {
    items: list.map((video) => peerTubeItem(video))
      .filter((item): item is VideoItem => Boolean(item)),
    total: Number(data?.total || 0),
  };
}

export async function browsePeerTubeWorks(
  query = '',
  cursor = '',
  fetchImpl: FetchLike = fetch,
): Promise<OfficialBrowseResult> {
  const q = normalizeWorkQuery(query);
  const state = decodeCursor('peertube', q, cursor);
  const sid = state.sid || newSessionId();
  const pageSize = q ? 24 : 36;
  const collector = makeCollector(q, sessionSeen(state.sid, state.seen), pageSize);
  // Par de consultas por start do SepiaSearch; acabou, gira a consulta.
  for (let attempt = 0; attempt < 3 && collector.out.length < pageSize; attempt++) {
    const texts = [0, 1].map((offset) => (q
      ? queryVariantAt(q, state.f + offset)
      : seedAt(PEERTUBE_SEEDS, state.f + offset)));
    const pages = await Promise.all(texts.map((text) =>
      fetchPeerTubePage(text, state.p, fetchImpl)));
    collector.collect(pages.map((page) => page.items));
    if (pages.some((page) => page.total > state.p + 50) && state.p < 500) {
      state.p += 50;
    } else {
      state.f += 2;
      state.p = 0;
    }
    if (collector.out.length >= Math.ceil(pageSize * 0.6)) break;
  }
  rememberSession(sid, collector.deliveredKeys);
  const seen = [...state.seen, ...collector.deliveredKeys].slice(-160);
  return {
    items: collector.out,
    nextCursor: encodeCursor('peertube', q, { f: state.f, p: state.p, seen, sid }),
  };
}

/** Browse de uma fonte oficial; YouTube é o centro e delega direto. */
export async function browseOfficialSource(
  source: OfficialSourceId,
  query = '',
  cursor = '',
  fetchImpl: FetchLike = fetch,
): Promise<OfficialBrowseResult> {
  if (source === 'dailymotion') return browseDailymotionWorks(query, cursor, fetchImpl);
  if (source === 'peertube') return browsePeerTubeWorks(query, cursor, fetchImpl);
  return browseYouTubeWorks(query, cursor, fetchImpl);
}
