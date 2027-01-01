import fs from 'fs';
import path from 'path';
import type { SourceOpenMode } from '../shared/types.js';

// Tipos mínimos exigidos para persistência e resolução de fontes internas.
export type InternalSourceServerKind = 'direct' | 'hls' | 'dash' | 'embed' | 'drive' | 'page';

export interface InternalSourceServer {
  url: string;
  kind: InternalSourceServerKind;
  referer?: string;
  origin?: string;
  proven: boolean;
  lastCheckedAt?: number;
}

export interface InternalSourceItem {
  id: string;
  sourceId: string;
  rawUrl: string;
  pageUrl: string;
  cleanTitle: string;
  originalTitle?: string;
  year?: number;
  kind: 'movie' | 'series' | 'episode';
  season?: number;
  episode?: number;
  durationSeconds?: number;
  posterUrl?: string;
  catalogId?: string;
  servers: InternalSourceServer[];
}

export type InternalScanStatus = 'idle' | 'scanning' | 'done';

export interface InternalSourceRecord {
  id: string;
  url: string;
  host: string;
  title: string;
  openMode: SourceOpenMode;
  sourceKind: 'website' | 'pdf' | 'pdf-file' | 'youtube';
  status: InternalScanStatus;
  pagesVisited: number;
  cursor: number;
  lastScannedAt: number;
  errorCount: number;
  retryAfter: number;
  addedAt: number;
  updatedAt: number;
  items: InternalSourceItem[];
}

interface StoreFileShape {
  version: 1;
  users: Record<string, Record<string, InternalSourceRecord>>;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_PATH = path.resolve(DATA_DIR, 'internal-sources.json');
const UID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

let memoryStore: StoreFileShape | null = null;
let flushTimer: NodeJS.Timeout | null = null;

function ensureDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function loadStore(): StoreFileShape {
  if (memoryStore) return memoryStore;
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoreFileShape>;
      if (parsed && parsed.users && typeof parsed.users === 'object') {
        memoryStore = { version: 1, users: parsed.users };
        return memoryStore;
      }
    }
  } catch {
    // Arquivo corrompido/ilegível: inicia limpo em memória sem derrubar o servidor.
  }
  memoryStore = { version: 1, users: {} };
  return memoryStore;
}

function flushStoreNow(): void {
  if (!memoryStore) return;
  try {
    ensureDir();
    const tmpPath = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(memoryStore), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, STORE_PATH);
  } catch {
    // Sem escrita em disco (ex.: filesystem somente leitura): segue em memória.
  }
}

function scheduleFlush(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushStoreNow();
  }, 400);
  flushTimer.unref?.();
}

function validUid(uid: string): boolean {
  return UID_RE.test(uid);
}

function plain(text: string): string {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function mergeServers(
  existing: InternalSourceServer[],
  incoming: InternalSourceServer[],
): InternalSourceServer[] {
  const byUrl = new Map<string, InternalSourceServer>();
  for (const srv of [...existing, ...incoming]) {
    if (!srv?.url) continue;
    const prev = byUrl.get(srv.url);
    if (!prev) {
      byUrl.set(srv.url, { ...srv });
    } else {
      byUrl.set(srv.url, {
        ...prev,
        kind: srv.kind !== 'page' ? srv.kind : prev.kind,
        referer: srv.referer || prev.referer,
        origin: srv.origin || prev.origin,
        proven: Boolean(prev.proven || srv.proven),
        lastCheckedAt: Math.max(prev.lastCheckedAt || 0, srv.lastCheckedAt || 0) || undefined,
      });
    }
  }
  return [...byUrl.values()].sort((a, b) => Number(b.proven) - Number(a.proven));
}

export function mergeInternalItems(
  existing: InternalSourceItem[],
  incoming: InternalSourceItem[],
): InternalSourceItem[] {
  const byId = new Map<string, InternalSourceItem>();
  for (const item of existing) {
    if (item?.id) byId.set(item.id, item);
  }
  for (const item of incoming) {
    if (!item?.id) continue;
    const prev = byId.get(item.id);
    if (!prev) {
      byId.set(item.id, { ...item, servers: mergeServers([], item.servers || []) });
    } else {
      byId.set(item.id, {
        ...prev,
        cleanTitle: item.cleanTitle || prev.cleanTitle,
        originalTitle: item.originalTitle || prev.originalTitle,
        year: item.year || prev.year,
        kind: item.kind || prev.kind,
        season: item.season ?? prev.season,
        episode: item.episode ?? prev.episode,
        durationSeconds: item.durationSeconds ?? prev.durationSeconds,
        posterUrl: item.posterUrl || prev.posterUrl,
        catalogId: item.catalogId || prev.catalogId,
        rawUrl: prev.rawUrl || item.rawUrl,
        pageUrl: prev.pageUrl || item.pageUrl,
        servers: mergeServers(prev.servers || [], item.servers || []),
      });
    }
  }
  return [...byId.values()];
}

export function listInternalSources(uid: string): InternalSourceRecord[] {
  if (!validUid(uid)) return [];
  const store = loadStore();
  const bucket = store.users[uid];
  if (!bucket) return [];
  return Object.values(bucket).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getInternalSource(uid: string, sourceId: string): InternalSourceRecord | null {
  if (!validUid(uid) || !sourceId) return null;
  const store = loadStore();
  return store.users[uid]?.[sourceId] || null;
}

export function findInternalSourceByUrl(
  uid: string,
  url: string,
  openMode: SourceOpenMode = 'internal',
): InternalSourceRecord | null {
  const target = String(url || '').trim().toLowerCase().replace(/\/+$/, '');
  return listInternalSources(uid).find(
    (src) => src.openMode === openMode && src.url.trim().toLowerCase().replace(/\/+$/, '') === target,
  ) || null;
}

export function upsertInternalSource(
  uid: string,
  incoming: Partial<InternalSourceRecord> & { id: string; url: string; host: string; title: string },
): InternalSourceRecord {
  const store = loadStore();
  if (!validUid(uid)) {
    return {
      id: incoming.id,
      url: incoming.url,
      host: incoming.host,
      title: incoming.title,
      openMode: incoming.openMode || 'internal',
      sourceKind: incoming.sourceKind || 'website',
      status: incoming.status || 'idle',
      pagesVisited: incoming.pagesVisited || 0,
      cursor: incoming.cursor || 0,
      lastScannedAt: incoming.lastScannedAt || 0,
      errorCount: incoming.errorCount || 0,
      retryAfter: incoming.retryAfter || 0,
      addedAt: incoming.addedAt || Date.now(),
      updatedAt: Date.now(),
      items: incoming.items || [],
    };
  }
  if (!store.users[uid]) store.users[uid] = {};
  const existing = store.users[uid][incoming.id];
  const now = Date.now();
  const next: InternalSourceRecord = existing
    ? {
        ...existing,
        url: incoming.url || existing.url,
        host: incoming.host || existing.host,
        title: incoming.title && incoming.title !== existing.host ? incoming.title : (existing.title || incoming.title),
        openMode: incoming.openMode || existing.openMode,
        sourceKind: incoming.sourceKind || existing.sourceKind,
        status: incoming.status || existing.status,
        pagesVisited: Math.max(existing.pagesVisited, incoming.pagesVisited ?? 0),
        cursor: incoming.cursor ?? existing.cursor,
        lastScannedAt: incoming.lastScannedAt ?? existing.lastScannedAt,
        errorCount: incoming.errorCount ?? existing.errorCount,
        retryAfter: incoming.retryAfter ?? existing.retryAfter,
        updatedAt: now,
        // Atualização nunca apaga itens bons que já existiam.
        items: incoming.items ? mergeInternalItems(existing.items, incoming.items) : existing.items,
      }
    : {
        id: incoming.id,
        url: incoming.url,
        host: incoming.host,
        title: incoming.title || incoming.host,
        openMode: incoming.openMode || 'internal',
        sourceKind: incoming.sourceKind || 'website',
        status: incoming.status || 'idle',
        pagesVisited: incoming.pagesVisited || 0,
        cursor: incoming.cursor || 0,
        lastScannedAt: incoming.lastScannedAt || 0,
        errorCount: incoming.errorCount || 0,
        retryAfter: incoming.retryAfter || 0,
        addedAt: incoming.addedAt || now,
        updatedAt: now,
        items: incoming.items ? mergeInternalItems([], incoming.items) : [],
      };
  store.users[uid][incoming.id] = next;
  scheduleFlush();
  return next;
}

export function updateInternalSourceProgress(
  uid: string,
  sourceId: string,
  patch: Partial<Pick<InternalSourceRecord, 'status' | 'pagesVisited' | 'cursor' | 'lastScannedAt' | 'errorCount' | 'retryAfter' | 'title'>>,
  newItems?: InternalSourceItem[],
): InternalSourceRecord | null {
  const existing = getInternalSource(uid, sourceId);
  if (!existing) return null;
  return upsertInternalSource(uid, {
    ...existing,
    ...patch,
    id: existing.id,
    url: existing.url,
    host: existing.host,
    title: patch.title || existing.title,
    items: newItems,
  });
}

export function removeInternalSource(uid: string, sourceId: string): boolean {
  if (!validUid(uid) || !sourceId) return false;
  const store = loadStore();
  if (!store.users[uid] || !Object.prototype.hasOwnProperty.call(store.users[uid], sourceId)) return false;
  delete store.users[uid][sourceId];
  scheduleFlush();
  return true;
}

export function isVisibleInternalItem(item: InternalSourceItem): boolean {
  if (!item?.cleanTitle || item.cleanTitle.trim().length < 2) return false;
  // Vídeo conhecido com menos de 2 minutos não aparece; 120s exato aparece.
  if (typeof item.durationSeconds === 'number' && item.durationSeconds > 0 && item.durationSeconds < 120) {
    return false;
  }
  return true;
}

export function queryInternalSourceItems(
  uid: string,
  opts: { sourceId?: string; q?: string; page?: number; pageSize?: number } = {},
): { items: InternalSourceItem[]; total: number; page: number; pageSize: number; hasMore: boolean } {
  const page = Math.max(1, Math.floor(opts.page || 1));
  const pageSize = Math.min(200, Math.max(1, Math.floor(opts.pageSize || 60)));
  const sources = opts.sourceId
    ? [getInternalSource(uid, opts.sourceId)].filter((s): s is InternalSourceRecord => Boolean(s))
    : listInternalSources(uid).filter((s) => s.openMode === 'internal');
  const words = plain(opts.q || '').split(/\s+/).filter(Boolean);
  const all: InternalSourceItem[] = [];
  for (const source of sources) {
    for (const item of source.items) {
      if (!isVisibleInternalItem(item)) continue;
      if (words.length) {
        const hay = plain([item.cleanTitle, item.originalTitle, item.year].filter(Boolean).join(' '));
        if (!words.every((w) => hay.includes(w))) continue;
      }
      all.push(item);
    }
  }
  const total = all.length;
  const start = (page - 1) * pageSize;
  const items = all.slice(start, start + pageSize);
  return { items, total, page, pageSize, hasMore: start + items.length < total };
}

export function findInternalItemById(uid: string, itemId: string): { source: InternalSourceRecord; item: InternalSourceItem } | null {
  for (const source of listInternalSources(uid)) {
    const item = source.items.find((entry) => entry.id === itemId);
    if (item) return { source, item };
  }
  return null;
}

export function searchInternalItemsByTerms(uid: string, terms: string[]): InternalSourceItem[] {
  const normalizedTerms = terms
    .map((t) => plain(t).replace(/[^a-z0-9]+/g, ' ').trim())
    .filter((t) => t.length >= 2);
  if (!normalizedTerms.length) return [];
  const matches: Array<{ item: InternalSourceItem; score: number }> = [];
  for (const source of listInternalSources(uid)) {
    if (source.openMode !== 'internal') continue;
    for (const item of source.items) {
      if (!isVisibleInternalItem(item)) continue;
      const hay = plain(`${item.cleanTitle} ${item.originalTitle || ''}`).replace(/[^a-z0-9]+/g, ' ').trim();
      if (!hay) continue;
      let score = 0;
      for (const term of normalizedTerms) {
        if (hay === term) score = Math.max(score, 100);
        else if (hay.includes(term) || term.includes(hay)) score = Math.max(score, 70);
        else {
          const words = term.split(' ').filter((w) => w.length >= 3);
          if (words.length && words.every((w) => hay.includes(w))) score = Math.max(score, 55);
        }
      }
      if (score > 0) matches.push({ item, score });
    }
  }
  return matches
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);
}
