import bigInt from 'big-integer';
import { streamFfmpegWithRetry } from './ffmpegRetry.js';
import type { Request, Response } from 'express';
import { Api, TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { cleanWorkTitle, parseCleanMediaTitle, parseExplicitEpisodeMetadata } from '../shared/titleParser.js';
import { mimeForExtension, needsTranscodeForIphone, playbackExtension } from '../shared/playbackFormat.js';
import type { ChannelItem, TelegramSourceKind, TelegramSourcePrefs, TelegramStatus, VideoItem } from '../shared/types.js';
import { DEFAULT_TELEGRAM_SOURCES } from '../shared/types.js';
import { issueInternalStreamToken } from './auth.js';
import { decryptSession, encryptSession, isEncryptionConfigured, maskPhoneNumber } from './crypto.js';
import { deleteStoredTelegram, getStoredTelegram, saveStoredTelegram } from './sessionStore.js';
import { driveItemsFromLinks, extractDriveLinks, type DriveLink } from './drive.js';
import { hasNonVideoExtension, isCodeJunkTitle, isNonVideoMime, isWorkTitle } from '../shared/workFilter.js';
import { isPlaybackActiveServer, waitForPlaybackIdleServer } from './playbackPriority.js';


interface PendingAuth {
  client: TelegramClient;
  phone: string;
  phoneCodeHash: string;
  createdAt: number;
}

interface ActiveClientEntry {
  client: TelegramClient;
  phoneMasked: string;
  accountName: string;
  username: string;
  connectedAt: string;
  lastUsedAt: number;
}

interface CachedChannels {
  items: ChannelItem[];
  fetchedAt: number;
}

interface CachedBuffer {
  data: Buffer;
  contentType: string;
  fetchedAt: number;
}

const activeClients = new Map<string, ActiveClientEntry>();
const pendingAuths = new Map<string, PendingAuth>();
const channelCaches = new Map<string, CachedChannels>();
const mediaCache = new Map<string, CachedBuffer>();
const mediaInFlight = new Map<string, Promise<CachedBuffer | null>>();
const mediaNegativeAt = new Map<string, number>();
// Curto de proposito: falha lembrada por muito tempo fazia a capa ficar
// vazia mesmo com o app tentando de novo.
const MEDIA_NEGATIVE_TTL_MS = 8 * 1000;
const entityCache = new WeakMap<TelegramClient, Map<string, unknown>>();
// Mensagens ja vistas na listagem/busca: a capa usa a mensagem guardada e
// pula uma chamada inteira ao Telegram (getMessages) por capa.
const posterMessageCache = new Map<string, Api.Message>();
function cachePosterMessages(uid: string, channelId: string, messages: Api.Message[]) {
  for (const msg of messages) {
    if (!(msg instanceof Api.Message) || !msg.media) continue;
    const key = `${uid}:${channelId}:${msg.id}`;
    posterMessageCache.delete(key);
    posterMessageCache.set(key, msg);
  }
  while (posterMessageCache.size > 3000) {
    const oldest = posterMessageCache.keys().next().value;
    if (!oldest) break;
    posterMessageCache.delete(oldest);
  }
}

const CHANNEL_CACHE_TTL_MS = 15 * 60 * 1000;
export const SAVED_MESSAGES_ID = 'saved';

export function normalizeTelegramSources(
  raw?: Partial<TelegramSourcePrefs> | string | null
): TelegramSourcePrefs {
  if (typeof raw === 'string') {
    const parts = new Set(raw.split(',').map((x) => x.trim()).filter(Boolean));
    if (!parts.size) return { ...DEFAULT_TELEGRAM_SOURCES };
    return {
      channels: parts.has('channels') || parts.has('channel'),
      groups: parts.has('groups') || parts.has('group'),
      saved: parts.has('saved'),
    };
  }
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_TELEGRAM_SOURCES };
  return {
    channels: raw.channels !== false,
    groups: raw.groups === true,
    saved: raw.saved === true,
  };
}

function kindEnabled(kind: TelegramSourceKind, sources: TelegramSourcePrefs): boolean {
  return kind === 'channel' ? sources.channels : kind === 'group' ? sources.groups : sources.saved;
}

function kindForChannelId(channelId: string): TelegramSourceKind {
  if (channelId === SAVED_MESSAGES_ID) return 'saved';
  if (channelId.startsWith('chat_')) return 'group';
  return 'channel';
}
const MEDIA_CACHE_MAX_ITEMS = 600;
const PENDING_TTL_MS = 10 * 60 * 1000;

function getApiCredentials(): { apiId: number; apiHash: string } | null {
  const apiIdRaw = process.env.TELEGRAM_API_ID?.trim();
  const apiHash = process.env.TELEGRAM_API_HASH?.trim();
  if (!apiIdRaw || !apiHash) return null;
  const apiId = Number.parseInt(apiIdRaw, 10);
  if (!Number.isFinite(apiId) || apiId <= 0) return null;
  return { apiId, apiHash };
}

export function isTelegramConfigured(): boolean {
  return Boolean(getApiCredentials() && isEncryptionConfigured());
}

function setMediaCache(key: string, entry: CachedBuffer) {
  mediaCache.delete(key);
  while (mediaCache.size >= MEDIA_CACHE_MAX_ITEMS) {
    const oldestKey = mediaCache.keys().next().value;
    if (!oldestKey) break;
    mediaCache.delete(oldestKey);
  }
  mediaCache.set(key, entry);
}

function clearUserCaches(uid: string) {
  channelCaches.delete(uid);
  for (const key of Array.from(driveScanCache.keys())) {
    if (key.startsWith(`${uid}:`)) driveScanCache.delete(key);
  }
  const prefix = `${uid}:`;
  for (const key of Array.from(mediaCache.keys())) {
    if (key.startsWith(prefix)) mediaCache.delete(key);
  }
}

function createRawClient(sessionString: string): TelegramClient {
  const creds = getApiCredentials();
  if (!creds) throw new Error('TELEGRAM_NOT_CONFIGURED');
  const client = new TelegramClient(new StringSession(sessionString), creds.apiId, creds.apiHash, {
    connectionRetries: 4,
    useWSS: false,
  });
  client.setLogLevel('none' as Parameters<typeof client.setLogLevel>[0]);
  return client;
}

const dialogsWarmupPromises = new WeakMap<TelegramClient, Promise<void>>();

async function warmUpDialogsOnce(client: TelegramClient): Promise<void> {
  const existing = dialogsWarmupPromises.get(client);
  if (existing) {
    await existing;
    return;
  }
  const p = client
    .getDialogs({})
    .then(() => undefined)
    .finally(() => {
      dialogsWarmupPromises.delete(client);
    });
  dialogsWarmupPromises.set(client, p);
  await p;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function resolveChannelEntity(client: TelegramClient, channelId: string): Promise<any> {
  let perClient = entityCache.get(client);
  if (!perClient) { perClient = new Map(); entityCache.set(client, perClient); }
  const cached = perClient.get(channelId);
  if (cached) return cached;
  if (channelId === SAVED_MESSAGES_ID) {
    // Mensagens salvas = conversa consigo mesmo ('me').
    perClient.set(channelId, 'me');
    return 'me';
  }
  const isBasicGroup = channelId.startsWith('chat_');
  const idStr = channelId.replace(/^chat_/, '').replace(/^-100/, '');
  const peer = isBasicGroup
    ? new Api.PeerChat({ chatId: bigInt(idStr) })
    : new Api.PeerChannel({ channelId: bigInt(idStr) });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let entity: any;
  try {
    entity = await client.getEntity(peer);
  } catch {
    await warmUpDialogsOnce(client);
    try {
      entity = await client.getEntity(peer);
    } catch {
      // Id numerico pode ser grupo basico antigo: tenta como chat.
      if (isBasicGroup) throw new Error('ENTITY_NOT_FOUND');
      entity = await client.getEntity(new Api.PeerChat({ chatId: bigInt(idStr) }));
    }
  }
  perClient.set(channelId, entity);
  return entity;
}

// Mesma capa pedida por varias fileiras ao mesmo tempo = um download so.
// Falha fica lembrada por 10 min para nao martelar o Telegram.
const POSTER_CACHE_DIR = process.env.POSTER_CACHE_DIR || '/tmp/yucine-poster-cache';
function posterDiskPath(key: string) { return path.join(POSTER_CACHE_DIR, crypto.createHash('sha256').update(key).digest('hex') + '.jpg'); }
async function readPosterDisk(key: string): Promise<CachedBuffer | null> {
  if (!key.includes(':th:') && !key.includes(':ch:')) return null;
  try { const data = await fs.promises.readFile(posterDiskPath(key)); return data.length ? { data, contentType: 'image/jpeg', fetchedAt: Date.now() } : null; } catch { return null; }
}
function writePosterDisk(key: string, data: Buffer) {
  if (!key.includes(':th:') && !key.includes(':ch:')) return;
  void fs.promises.mkdir(POSTER_CACHE_DIR, { recursive: true }).then(() => fs.promises.writeFile(posterDiskPath(key), data)).catch(() => undefined);
}
const warmQueued = new Set<string>();
const warmQueue: Array<{ uid: string; channelId: string; messageId: number }> = [];
let warmActive = 0;
function pumpWarmQueue() {
  if (isPlaybackActiveServer()) { setTimeout(pumpWarmQueue, 2000); return; }
  while (warmActive < 3 && warmQueue.length) {
    const job = warmQueue.shift()!;
    warmActive += 1;
    // Capa de fundo nunca disputa sessão/banda com o vídeo tocando.
    void waitForPlaybackIdleServer(job.uid)
      .then(() => getVideoPosterBuffer(job.uid, job.channelId, job.messageId))
      .catch(() => null)
      .finally(() => {
        warmActive -= 1;
        warmQueued.delete(`${job.uid}:${job.channelId}:${job.messageId}`);
        pumpWarmQueue();
      });
  }
}
export function warmVideoPosters(uid: string, items: VideoItem[]) {
  for (const it of items) {
    const m = it.posterUrl.match(/\/poster\/([^/]+)\/(\d+)/);
    if (!m) continue;
    const channelId = decodeURIComponent(m[1]);
    const messageId = Number(m[2]);
    const k = `${uid}:${channelId}:${messageId}`;
    if (warmQueued.has(k)) continue;
    if (mediaCache.has(`${uid}:th:${channelId}:${messageId}`)) continue;
    warmQueued.add(k);
    warmQueue.push({ uid, channelId, messageId });
  }
  pumpWarmQueue();
}
async function dedupeMedia(
  cacheKey: string,
  load: () => Promise<CachedBuffer | null>
): Promise<CachedBuffer | null> {
  const hit = mediaCache.get(cacheKey);
  if (hit) { setMediaCache(cacheKey, hit); return hit; }
  const existing = mediaInFlight.get(cacheKey);
  if (existing) return existing;
  const disk = await readPosterDisk(cacheKey);
  if (disk) { setMediaCache(cacheKey, disk); return disk; }
  const raced = mediaInFlight.get(cacheKey);
  if (raced) return raced;
  if (Date.now() - (mediaNegativeAt.get(cacheKey) || 0) < MEDIA_NEGATIVE_TTL_MS) return null;
  // Retry no servidor: falha passageira do Telegram nao vira capa vazia.
  // Ate 3 tentativas com espera curta antes de desistir (e lembrar a falha
  // so por poucos segundos, para o app conseguir na proxima tentativa).
  const promise = (async (): Promise<CachedBuffer | null> => {
    for (const waitMs of [0, 400, 1000]) {
      if (waitMs) await new Promise((r) => setTimeout(r, waitMs));
      try {
        const out = await load();
        if (out && out.data.length) {
          setMediaCache(cacheKey, out);
          writePosterDisk(cacheKey, out.data);
          mediaNegativeAt.delete(cacheKey);
          return out;
        }
      } catch { /* tenta de novo */ }
    }
    mediaNegativeAt.set(cacheKey, Date.now());
    return null;
  })().finally(() => mediaInFlight.delete(cacheKey));
  mediaInFlight.set(cacheKey, promise);
  return promise;
}

interface CachedVideoLoc {
  doc: Api.Document;
  msgMedia: Api.MessageMediaDocument;
  dcId: number;
  totalSize: number;
  mimeType: string;
  fetchedAt: number;
}

const videoLocCache = new Map<string, CachedVideoLoc>();
const VIDEO_LOC_TTL_MS = 55 * 60 * 1000;

function setVideoLocCache(key: string, entry: CachedVideoLoc) {
  if (videoLocCache.size >= 1000) {
    const oldest = videoLocCache.keys().next().value;
    if (oldest) videoLocCache.delete(oldest);
  }
  videoLocCache.set(key, entry);
}

async function restoreClientFromEnvelope(
  uid: string,
  encryptedSession: string,
  meta?: Partial<{ phoneMasked: string; accountName: string; username: string; connectedAt: string }>
): Promise<ActiveClientEntry | null> {
  if (!isTelegramConfigured()) return null;
  try {
    const rawSession = decryptSession(encryptedSession, uid);
    if (!rawSession) return null;
    const client = createRawClient(rawSession);
    await client.connect();
    const authorized = await client.checkAuthorization();
    if (!authorized) {
      await client.disconnect().catch(() => undefined);
      deleteStoredTelegram(uid);
      return null;
    }
    const me = (await client.getMe()) as Api.User;
    const accountName = [me?.firstName, me?.lastName].filter(Boolean).join(' ').trim() || meta?.accountName || 'Telegram';
    const username = me?.username || meta?.username || '';
    const phoneMasked = me?.phone ? maskPhoneNumber(me.phone) : meta?.phoneMasked || '';
    const connectedAt = meta?.connectedAt || new Date().toISOString();

    const entry: ActiveClientEntry = {
      client,
      phoneMasked,
      accountName,
      username,
      connectedAt,
      lastUsedAt: Date.now(),
    };
    activeClients.set(uid, entry);
    saveStoredTelegram(uid, {
      encryptedSession,
      phoneMasked,
      accountName,
      username,
      connectedAt,
    });
    return entry;
  } catch {
    return null;
  }
}

async function getActiveClient(uid: string): Promise<ActiveClientEntry | null> {
  const existing = activeClients.get(uid);
  if (existing) {
    existing.lastUsedAt = Date.now();
    if (!existing.client.connected) {
      const ok = await existing.client.connect().then(() => true).catch(() => false);
      if (!ok) {
        // Cliente morto nao pode fingir conectado e devolver vazio:
        // descarta e restaura da sessao guardada.
        activeClients.delete(uid);
        await existing.client.disconnect().catch(() => undefined);
        const stored = getStoredTelegram(uid);
        if (stored) return restoreClientFromEnvelope(uid, stored.encryptedSession, stored);
        return null;
      }
    }
    return existing;
  }
  const stored = getStoredTelegram(uid);
  if (!stored) return null;
  return restoreClientFromEnvelope(uid, stored.encryptedSession, stored);
}

export async function disconnectAllTelegramClients(): Promise<void> {
  const tasks: Promise<void>[] = [];
  for (const [, entry] of activeClients) {
    tasks.push(entry.client.disconnect().catch(() => undefined));
  }
  for (const [, pending] of pendingAuths) {
    tasks.push(pending.client.disconnect().catch(() => undefined));
  }
  activeClients.clear();
  pendingAuths.clear();
  await Promise.allSettled(tasks);
}

export async function getTelegramStatus(
  uid: string,
  syncedEnvelope?: {
    encryptedSession?: string;
    phoneMasked?: string;
    accountName?: string;
    username?: string;
    connectedAt?: string;
  }
): Promise<TelegramStatus> {
  const configured = isTelegramConfigured();
  if (!configured) {
    return { configured: false, connected: false };
  }

  let entry = await getActiveClient(uid);
  if (!entry && syncedEnvelope?.encryptedSession) {
    entry = await restoreClientFromEnvelope(uid, syncedEnvelope.encryptedSession, syncedEnvelope);
  }

  if (entry) {
    return {
      configured: true,
      connected: true,
      phoneMasked: entry.phoneMasked,
      accountName: entry.accountName,
      username: entry.username,
      connectedAt: entry.connectedAt,
    };
  }

  const pending = pendingAuths.get(uid);
  return {
    configured: true,
    connected: false,
    needsPassword: Boolean(pending && Date.now() - pending.createdAt < PENDING_TTL_MS && pending.phoneCodeHash === '__2FA__'),
  };
}

export async function sendTelegramCode(uid: string, phoneInput: string): Promise<{ ok: boolean; error?: string }> {
  const creds = getApiCredentials();
  if (!creds || !isEncryptionConfigured()) {
    return { ok: false, error: 'Serviço do Telegram indisponível no momento.' };
  }

  const phone = phoneInput.replace(/[^\d+]/g, '');
  if (!/^\+\d{8,15}$/.test(phone)) {
    return { ok: false, error: 'Informe o número com +DDI e DDD.' };
  }

  const prev = pendingAuths.get(uid);
  if (prev) {
    await prev.client.disconnect().catch(() => undefined);
    pendingAuths.delete(uid);
  }

  try {
    const client = createRawClient('');
    await client.connect();
    const result = await client.sendCode({ apiId: creds.apiId, apiHash: creds.apiHash }, phone);
    pendingAuths.set(uid, {
      client,
      phone,
      phoneCodeHash: result.phoneCodeHash,
      createdAt: Date.now(),
    });
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (message.includes('PHONE_NUMBER_INVALID')) {
      return { ok: false, error: 'Número inválido.' };
    }
    if (message.includes('FLOOD_WAIT')) {
      return { ok: false, error: 'Muitas tentativas. Aguarde alguns minutos.' };
    }
    return { ok: false, error: 'Não foi possível enviar o código.' };
  }
}

export async function signInTelegram(
  uid: string,
  codeInput: string,
  passwordInput?: string
): Promise<{
  ok: boolean;
  needsPassword?: boolean;
  error?: string;
  encryptedSession?: string;
  phoneMasked?: string;
  accountName?: string;
  username?: string;
  connectedAt?: string;
}> {
  const pending = pendingAuths.get(uid);
  if (!pending || Date.now() - pending.createdAt > PENDING_TTL_MS) {
    pendingAuths.delete(uid);
    return { ok: false, error: 'Código vencido. Solicite um novo.' };
  }

  try {
    if (passwordInput && pending.phoneCodeHash === '__2FA__') {
      const { computeCheck } = await import('telegram/Password.js');
      const srp = await pending.client.invoke(new Api.account.GetPassword());
      await pending.client.invoke(
        new Api.auth.CheckPassword({
          password: await computeCheck(srp, passwordInput),
        })
      );
    } else {
      const code = codeInput.replace(/\D/g, '');
      if (code.length < 4 || code.length > 8) {
        return { ok: false, error: 'Código inválido.' };
      }
      await pending.client.invoke(
        new Api.auth.SignIn({
          phoneNumber: pending.phone,
          phoneCodeHash: pending.phoneCodeHash,
          phoneCode: code,
        })
      );
    }

    const me = (await pending.client.getMe()) as Api.User;
    const rawSession = pending.client.session.save() as unknown as string;
    const encryptedSession = encryptSession(rawSession, uid);
    const phoneMasked = maskPhoneNumber(me?.phone || pending.phone);
    const accountName = [me?.firstName, me?.lastName].filter(Boolean).join(' ').trim() || 'Telegram';
    const username = me?.username || '';
    const connectedAt = new Date().toISOString();

    const prevActive = activeClients.get(uid);
    if (prevActive) {
      await prevActive.client.disconnect().catch(() => undefined);
    }
    activeClients.set(uid, {
      client: pending.client,
      phoneMasked,
      accountName,
      username,
      connectedAt,
      lastUsedAt: Date.now(),
    });
    pendingAuths.delete(uid);
    clearUserCaches(uid);
    saveStoredTelegram(uid, { encryptedSession, phoneMasked, accountName, username, connectedAt });

    return {
      ok: true,
      encryptedSession,
      phoneMasked,
      accountName,
      username,
      connectedAt,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (message.includes('SESSION_PASSWORD_NEEDED')) {
      pending.phoneCodeHash = '__2FA__';
      pending.createdAt = Date.now();
      return { ok: false, needsPassword: true, error: 'Digite sua senha de verificação em duas etapas.' };
    }
    if (message.includes('PHONE_CODE_INVALID')) {
      return { ok: false, error: 'Código incorreto. Tente novamente.' };
    }
    if (message.includes('PHONE_CODE_EXPIRED')) {
      pendingAuths.delete(uid);
      return { ok: false, error: 'Código vencido. Solicite um novo.' };
    }
    if (message.includes('PASSWORD_HASH_INVALID')) {
      return { ok: false, needsPassword: true, error: 'Senha incorreta. Tente novamente.' };
    }
    return { ok: false, error: 'Não foi possível conectar.' };
  }
}

export async function disconnectTelegram(uid: string): Promise<void> {
  const pending = pendingAuths.get(uid);
  if (pending) {
    await pending.client.disconnect().catch(() => undefined);
    pendingAuths.delete(uid);
  }
  const active = activeClients.get(uid);
  if (active) {
    await active.client.invoke(new Api.auth.LogOut()).catch(() => undefined);
    await active.client.disconnect().catch(() => undefined);
    activeClients.delete(uid);
  }
  deleteStoredTelegram(uid);
  clearUserCaches(uid);
}

function extractVideoMeta(
  msg: Api.Message,
  channelId: string,
  channelName: string,
  mediaToken: string,
  pairedPosterMsgId?: number,
  telegramKind: TelegramSourceKind = kindForChannelId(channelId),
  uid = ''
): VideoItem | null {
  if (!msg.media || !(msg.media instanceof Api.MessageMediaDocument)) return null;
  const doc = msg.media.document;
  if (!(doc instanceof Api.Document)) return null;

  const mime = (doc.mimeType || '').toLowerCase();
  const videoAttr = doc.attributes.find((a) => a instanceof Api.DocumentAttributeVideo) as Api.DocumentAttributeVideo | undefined;
  const fileAttr = doc.attributes.find((a) => a instanceof Api.DocumentAttributeFilename) as Api.DocumentAttributeFilename | undefined;
  const fileName = fileAttr?.fileName || '';
  const audioAttr = doc.attributes.find((a) => a instanceof Api.DocumentAttributeAudio);
  const stickerAttr = doc.attributes.find((a) => a instanceof Api.DocumentAttributeSticker);
  const isVideoMime =
    mime.startsWith('video/') || mime.includes('matroska') || mime.includes('msvideo') || /\.(mp4|mkv|webm|mov|m4v|avi|flv|wmv|ts|m2ts|mts|m2v|mpg|mpeg|ogv|3gp|3gpp|3g2|asf|divx|vob|rm|rmvb|f4v|qt|mp4v|ogv)$/i.test(fileName);
  // Só vídeo real: áudio/sticker/imagem/PDF/zip/iso/bin/swf/amr e afins
  // nunca viram filme/série, mesmo com legenda bonita.
  if (audioAttr || stickerAttr || isNonVideoMime(mime) || hasNonVideoExtension(fileName)) return null;
  if (!videoAttr && !isVideoMime) return null;

  const rawCaption = (msg.message || '').trim();
  const firstLine = rawCaption.split(/\r?\n/)[0]?.trim() || '';
  // Legenda aleatória não vira nome se o arquivo tem nome real, e
  // arquivo aleatório não vira nome se a legenda tem nome real.
  const captionClean = cleanWorkTitle(firstLine);
  const fileClean = cleanWorkTitle(fileName);
  const rawBase = isWorkTitle(captionClean) ? firstLine
    : isWorkTitle(fileClean) ? fileName
    : firstLine.length >= 2 ? firstLine : fileName;
  const parsedCaption = parseCleanMediaTitle(rawBase, `${rawCaption} ${fileName}`);
  // Marcador explicito do arquivo (Show.S02E01.mkv, Show T2 EP1) manda
  // sobre a legenda: legenda generica/errada ("Temporada 1") nao troca
  // a temporada do episodio que realmente vai tocar. Sem marcador no
  // arquivo, vale a legenda inteira como antes.
  const explicitFile = parseExplicitEpisodeMetadata(fileName);
  const parsed = explicitFile.episodeNumber !== undefined
    ? {
        ...parsedCaption,
        seriesTitle: explicitFile.seriesTitle || parsedCaption.seriesTitle,
        seriesKey: explicitFile.seriesKey || parsedCaption.seriesKey,
        seasonNumber: explicitFile.seasonExplicit
          ? explicitFile.seasonNumber
          : parsedCaption.seasonExplicit ? parsedCaption.seasonNumber : explicitFile.seasonNumber,
        episodeNumber: explicitFile.episodeNumber,
        episodeTitle: explicitFile.episodeTitle || parsedCaption.episodeTitle,
      }
    : parsedCaption;

  const lines = rawCaption.split(/\r?\n/);
  const rawDescription = lines.length > 1 ? lines.slice(1).join('\n').trim().slice(0, 600) : '';
  const description = isCodeJunkTitle(rawDescription) ? '' : rawDescription;
  const duration = videoAttr?.duration ? Math.round(videoAttr.duration) : 0;
  // Canal do Telegram: vídeo conhecido com menos de 10 minutos não entra.
  // Duração desconhecida entra. Nome confuso não some do canal: aparece
  // lá com o nome bruto e lápis para editar (catálogo só vincula pelo
  // nome certo); a purga de lixo continua valendo fora do canal.
  if (duration > 0 && duration < 600) return null;
  const sizeBytes = doc.size ? Number(doc.size.toString()) : 0;
  const safeKey = `tg_${channelId.replace(/[^a-zA-Z0-9_-]/g, '')}_${msg.id}`;
  const encodedToken = encodeURIComponent(mediaToken);
  const posterMsgId = pairedPosterMsgId || msg.id; // sempre tenta a miniatura do proprio video

  const needsRemuxContainer = needsTranscodeForIphone({ mimeType: mime, fileName });

  const streamEndpoint = needsRemuxContainer ? 'transcode' : 'stream';
  const novelinhaChannelHint = /\b(novelinha|novela|dorama|drama|k-?drama|c-?drama|micro\s*drama|mini\s*s[eé]rie)\b/i.test(
    `${channelName} ${rawCaption}`
  );
  const isNovelinha = Boolean(
    parsed.episodeNumber !== undefined && (novelinhaChannelHint || (duration > 0 && duration <= 900))
  );

  if (uid && sizeBytes > 0) {
    // A listagem já tem o documento: tocar não precisa buscar a
    // mensagem de novo no Telegram antes do primeiro trecho.
    setVideoLocCache(`${uid}:${channelId}:${msg.id}`, {
      doc,
      msgMedia: msg.media,
      dcId: doc.dcId,
      totalSize: sizeBytes,
      mimeType: normalizePlayableMime(mime, fileName),
      fetchedAt: Date.now(),
    });
  }
  return {
    videoKey: safeKey,
    source: 'telegram',
    title: isWorkTitle(parsed.displayTitle) ? parsed.displayTitle
      : isWorkTitle(captionClean) ? captionClean
      : isWorkTitle(fileClean) ? fileClean
      : (firstLine || fileName.replace(/\.[a-z0-9]{2,8}$/i, '')).replace(/\s+/g, ' ').slice(0, 90)
        || (parsed.episodeNumber !== undefined ? 'Série' : 'Filme'),
    // Nome guardado preserva o marcador do arquivo para serie antiga
    // reler T2 EP1 sem depender da legenda de novo.
    rawTitle: explicitFile.episodeNumber !== undefined && !isCodeJunkTitle(fileName)
      ? fileName
      : isCodeJunkTitle(rawBase) ? (isWorkTitle(fileClean) ? fileName : '') : rawBase,
    posterSearchTitle: isWorkTitle(parsed.displayTitle) ? parsed.displayTitle : (isWorkTitle(captionClean) ? captionClean : isWorkTitle(fileClean) ? fileClean : undefined),
    description,
    channelId,
    channelName,
    channelPhotoUrl: `/api/telegram/channel-photo/${encodeURIComponent(channelId)}?mt=${encodedToken}`,
    posterUrl: posterMsgId ? `/api/telegram/poster/${encodeURIComponent(channelId)}/${posterMsgId}?mt=${encodedToken}` : '',
    streamUrl: `/api/telegram/${streamEndpoint}/${encodeURIComponent(channelId)}/${msg.id}?mt=${encodedToken}`,
    duration,
    sizeBytes,
    year: parsed.year,
    date: msg.date || 0,
    mimeType: playbackExtension(fileName) ? mimeForExtension(playbackExtension(fileName)) : (mime || 'video/mp4'),
    messageId: msg.id,
    telegramKind,
    audioType: parsed.audioType,
    // Legenda so "13x1"/"Temporada 13 Ep 1": vincula a serie do canal.
    // O nome inicial e o do canal; a pessoa renomeia/troca a capa no app.
    seriesTitle: (isCodeJunkTitle(parsed.seriesTitle || '') ? undefined : parsed.seriesTitle) || (parsed.episodeNumber !== undefined && !isCodeJunkTitle(firstLine) && !isCodeJunkTitle(fileName) ? channelName : undefined),
    seriesKey: parsed.seriesKey || (parsed.episodeNumber !== undefined ? `canal_${channelId.replace(/[^a-zA-Z0-9_-]/g, '_')}` : undefined),
    seasonNumber: parsed.seasonNumber,
    episodeNumber: parsed.episodeNumber,
    episodeTitle: parsed.episodeTitle,
    isNovelinha,
  };
}

// Links do Drive na mensagem: texto, link escondido no texto e preview.
// Cada link guarda o título que estava junto dele: o texto clicável ou a
// linha do nome do filme/série logo antes do link. Assim mensagem com
// vários links ("Lucinda\n<link>\nMaria\n<link>") vincula cada arquivo
// do Drive à obra certa do catálogo pelo nome, sem misturar vizinhos.
function cleanLinkTitle(raw: string): string {
  const line = String(raw || '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/^[\s\u{1F000}-\u{1FAFF}\u2600-\u27BF\uFE0F•·\-–—*_#>]+/u, '')
    .replace(/^(?:assistir(?: agora)?|assista|link(?: do drive)?|download|baixar|clique aqui|ver filme|ver serie|ver série)\s*[:\-–—]?\s*/i, '')
    .replace(/[\s:\-–—]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!line || line.length > 120) return '';
  if (/^(?:assistir|assista|link|download|baixar|clique aqui|dublado|legendado|completo|drive|google drive)$/i.test(line)) return '';
  return line;
}
export function driveLinksInMessage(msg: Api.Message): DriveLink[] {
  const text = msg.message || '';
  interface Candidate { url: string; start: number; end: number; anchor: string }
  const candidates: Candidate[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    candidates.push({ url: m[0], start: m.index || 0, end: (m.index || 0) + m[0].length, anchor: '' });
  }
  for (const e of msg.entities || []) {
    if (e instanceof Api.MessageEntityTextUrl) {
      candidates.push({ url: e.url, start: e.offset, end: e.offset + e.length, anchor: text.slice(e.offset, e.offset + e.length) });
    }
  }
  if (msg.media instanceof Api.MessageMediaWebPage) {
    const page = msg.media.webpage as { url?: string; displayUrl?: string };
    if (page?.url) candidates.push({ url: page.url, start: Number.POSITIVE_INFINITY, end: Number.POSITIVE_INFINITY, anchor: '' });
    if (page?.displayUrl) candidates.push({ url: page.displayUrl, start: Number.POSITIVE_INFINITY, end: Number.POSITIVE_INFINITY, anchor: '' });
  }
  const reply = (msg as { replyMarkup?: { rows?: Array<{ buttons?: Array<{ url?: string; text?: string }> }> } }).replyMarkup;
  for (const row of reply?.rows || []) for (const b of row.buttons || []) {
    if (b.url) candidates.push({ url: b.url, start: Number.POSITIVE_INFINITY, end: Number.POSITIVE_INFINITY, anchor: b.text || '' });
  }
  candidates.sort((a, b) => a.start - b.start);
  const out: DriveLink[] = [];
  const byKey = new Map<string, DriveLink>();
  let prevEnd = 0;
  for (const candidate of candidates) {
    const links = extractDriveLinks(candidate.url);
    if (!links.length) continue;
    let title = cleanLinkTitle(candidate.anchor);
    if (!title && Number.isFinite(candidate.start)) {
      const before = text.slice(prevEnd, candidate.start);
      const lines = before.split(/\r?\n/).map(cleanLinkTitle).filter(Boolean);
      // Última linha com nome antes do link; linhas só de qualidade/
      // áudio ("1080p", "Dublado") não são o nome da obra.
      title = [...lines].reverse().find((line) =>
        !/^(?:\d{3,4}p|4k|hd|full\s?hd|bluray|web-?dl|dublado|legendado)(?:\s*[·|/-]\s*(?:\d{3,4}p|4k|hd|full\s?hd|bluray|web-?dl|dublado|legendado))*$/i.test(line)) || '';
    }
    if (Number.isFinite(candidate.end)) prevEnd = Math.max(prevEnd, candidate.end);
    for (const link of links) {
      const key = `${link.kind}:${link.id}`;
      const existing = byKey.get(key);
      if (existing) {
        if (!existing.title && title) existing.title = title;
        continue;
      }
      const entry: DriveLink = { ...link, ...(title ? { title } : {}) };
      byKey.set(key, entry);
      out.push(entry);
    }
  }
  return out;
}

async function driveItemsInMessages(
  messages: Api.Message[], channelId: string, channelName: string, mediaToken: string,
  query?: string, maxItems = Number.POSITIVE_INFINITY, telegramKind: TelegramSourceKind = kindForChannelId(channelId)
): Promise<VideoItem[]> {
  const withLinks = messages
    .map((msg) => ({ msg, links: driveLinksInMessage(msg) }))
    .filter((x) => x.links.length);
  if (!withLinks.length) return [];
  // Todas as mensagens com link, em lotes paralelos (antes cortava em 12).
  const groups: VideoItem[][] = [];
  for (let i = 0; i < withLinks.length; i += 24) {
    const batch = withLinks.slice(i, i + 24);
    groups.push(...await Promise.all(batch.map(({ msg, links }) =>
      driveItemsFromLinks({
        links, caption: msg.message || '', channelId, channelName, mediaToken,
        date: msg.date || 0, messageId: msg.id, query, maxItems, telegramKind,
      }).catch(() => [] as VideoItem[])
    )));
  }
  const seen = new Set<string>();
  const out: VideoItem[] = [];
  for (const g of groups) for (const item of g) {
    if (seen.has(item.videoKey)) continue;
    seen.add(item.videoKey);
    out.push(item);
    if (out.length >= maxItems) return out;
  }
  return out;
}

// Varredura profunda do canal atras de links do Drive: pagina o historico
// inteiro (ate 2000 mensagens) em vez de so as recentes, com cache e
// deduplicacao de varreduras simultaneas (home/busca/canal compartilham).
const DRIVE_SCAN_TTL_MS = 30 * 60 * 1000;
const driveScanCache = new Map<string, { items: VideoItem[]; at: number }>();
const driveScanInFlight = new Map<string, Promise<VideoItem[]>>();
let driveScanActive = 0;
const driveScanWaiters: Array<() => void> = [];
async function withDriveScanSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (driveScanActive >= 8) await new Promise<void>((r) => driveScanWaiters.push(r));
  driveScanActive += 1;
  try { return await fn(); } finally {
    driveScanActive -= 1;
    driveScanWaiters.shift()?.();
  }
}
function retokenizeDriveItems(items: VideoItem[], mediaToken: string): VideoItem[] {
  const token = encodeURIComponent(mediaToken);
  const swap = (url: string) => url ? url.replace(/([?&]mt=)[^&]*/, `$1${token}`) : url;
  return items.map((it) => ({
    ...it,
    posterUrl: swap(it.posterUrl),
    streamUrl: swap(it.streamUrl),
    channelPhotoUrl: it.channelPhotoUrl ? swap(it.channelPhotoUrl) : it.channelPhotoUrl,
  }));
}
async function scanChannelDriveItems(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  uid: string, client: TelegramClient, entity: any,
  channelId: string, channelName: string, mediaToken: string,
  telegramKind: TelegramSourceKind = kindForChannelId(channelId),
  fast = false,
  force = false
): Promise<VideoItem[]> {
  const key = `${uid}:${channelId}`;
  const cached = driveScanCache.get(key);
  const startScan = (): Promise<VideoItem[]> => {
    const existing = driveScanInFlight.get(key);
    if (existing) return existing;
    const promise = withDriveScanSlot(async () => {
      const withLinks: Api.Message[] = [];
      let offsetId: number | undefined;
      for (let page = 0; ; page++) {
        const messages = await client.getMessages(entity, { limit: 100, offsetId });
        const msgList = messages.filter((m): m is Api.Message => m instanceof Api.Message);
        if (!msgList.length) break;
        for (const msg of msgList) if (driveLinksInMessage(msg).length) withLinks.push(msg);
        const lastId = msgList[msgList.length - 1].id;
        if (msgList.length < 100 || lastId === offsetId) break;
        offsetId = lastId;
      }
      const items = await driveItemsInMessages(withLinks, channelId, channelName, mediaToken, undefined, Number.POSITIVE_INFINITY, telegramKind);
      items.sort((a, b) => (b.date || 0) - (a.date || 0));
      driveScanCache.set(key, { items, at: Date.now() });
      if (driveScanCache.size > 60) driveScanCache.delete(driveScanCache.keys().next().value as string);
      return items;
    }).catch(() => cached?.items || [] as VideoItem[]);
    driveScanInFlight.set(key, promise);
    void promise.finally(() => driveScanInFlight.delete(key));
    return promise;
  };
  if (cached && !force) {
    // Cache velho volta na hora; a varredura nova roda em segundo plano
    // e so entra na proxima leitura. Nada de home esperando 2000 mensagens.
    if (Date.now() - cached.at >= DRIVE_SCAN_TTL_MS) void startScan();
    return retokenizeDriveItems(cached.items, mediaToken);
  }
  if (cached && force) {
    // Atualizacao pedida: varre de novo sem apagar o que ja tinha;
    // espera so um pouco e o resto entra na proxima leitura.
    const promise = startScan();
    const items = await Promise.race([
      promise,
      new Promise<VideoItem[]>((resolve) => setTimeout(() => resolve(cached.items), fast ? 2500 : 8000)),
    ]);
    return retokenizeDriveItems(items.length ? items : cached.items, mediaToken);
  }
  const promise = startScan();
  if (!fast) return retokenizeDriveItems(await promise, mediaToken);
  // Home sem cache: espera so um pouquinho; se a varredura demorar, ela
  // continua em segundo plano e o Drive entra na proxima abertura/atualizacao.
  const items = await Promise.race([
    promise,
    new Promise<VideoItem[]>((resolve) => setTimeout(() => resolve([]), 2500)),
  ]);
  return retokenizeDriveItems(items, mediaToken);
}
const normDriveQuery = (v: string) => v.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function filterDriveByQuery(items: VideoItem[], query?: string): VideoItem[] {
  if (!query) return items;
  const q = normDriveQuery(query);
  return items.filter((it) => normDriveQuery(`${it.title} ${it.rawTitle || ''}`).includes(q));
}

export async function listFollowedChannels(
  uid: string,
  mediaToken: string,
  rawSources?: Partial<TelegramSourcePrefs> | string | null,
  force = false
): Promise<ChannelItem[]> {
  const entry = await getActiveClient(uid);
  if (!entry) return [];
  const sources = normalizeTelegramSources(rawSources);
  const photoFor = (id: string) =>
    `/api/telegram/channel-photo/${encodeURIComponent(id)}?mt=${encodeURIComponent(mediaToken)}`;
  const finish = (all: ChannelItem[]): ChannelItem[] => {
    const out = all
      .filter((ch) => kindEnabled(ch.kind || 'channel', sources))
      .map((ch) => ({ ...ch, photoUrl: ch.photoUrl ? photoFor(ch.id) : '' }));
    if (sources.saved) {
      out.unshift({
        id: SAVED_MESSAGES_ID,
        title: 'Mensagens salvas',
        username: '',
        photoUrl: photoFor(SAVED_MESSAGES_ID),
        source: 'telegram',
        kind: 'saved',
      });
    }
    return out;
  };

  const cached = channelCaches.get(uid);
  if (cached && !force && Date.now() - cached.fetchedAt < CHANNEL_CACHE_TTL_MS) {
    return finish(cached.items);
  }

  let dialogs;
  try {
    dialogs = await entry.client.getDialogs({});
  } catch (err) {
    // Falha passageira nao apaga a lista: devolve o cache mesmo velho.
    if (cached?.items.length) return finish(cached.items);
    throw err;
  }
  const channels: ChannelItem[] = [];

  for (const dialog of dialogs) {
    const entity = dialog.entity;
    if (!entity) continue;
    if (entity instanceof Api.Channel) {
      // broadcast = canal; megagroup = supergrupo.
      const kind: TelegramSourceKind = entity.megagroup ? 'group' : 'channel';
      const id = entity.id.toString();
      const hasPhoto = Boolean(entity.photo && !(entity.photo instanceof Api.ChatPhotoEmpty));
      channels.push({
        id,
        title: entity.title || (kind === 'group' ? 'Grupo' : 'Canal'),
        username: entity.username || '',
        participantsCount: entity.participantsCount || undefined,
        photoUrl: hasPhoto ? photoFor(id) : '',
        source: 'telegram',
        kind,
      });
    } else if (entity instanceof Api.Chat) {
      // Grupo basico: id com prefixo para nao colidir com canal.
      const id = `chat_${entity.id.toString()}`;
      const hasPhoto = Boolean(entity.photo && !(entity.photo instanceof Api.ChatPhotoEmpty));
      channels.push({
        id,
        title: entity.title || 'Grupo',
        username: '',
        participantsCount: entity.participantsCount || undefined,
        photoUrl: hasPhoto ? photoFor(id) : '',
        source: 'telegram',
        kind: 'group',
      });
    }
  }

  channelCaches.set(uid, { items: channels, fetchedAt: Date.now() });
  return finish(channels);
}

export async function getChannelPhotoBuffer(uid: string, channelId: string): Promise<CachedBuffer | null> {
  return dedupeMedia(`${uid}:ch:${channelId}`, async () => {
  const entry = await getActiveClient(uid);
  if (!entry) return null;

  try {
    const entity = await resolveChannelEntity(entry.client, channelId);
    const buf = await entry.client.downloadProfilePhoto(entity, { isBig: false });
    if (!buf || (Buffer.isBuffer(buf) && buf.length === 0)) return null;
    const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    return { data, contentType: 'image/jpeg', fetchedAt: Date.now() };
  } catch {
    return null;
  }
  });
}

export async function getVideoPosterBuffer(uid: string, channelId: string, messageId: number): Promise<CachedBuffer | null> {
  return dedupeMedia(`${uid}:th:${channelId}:${messageId}`, async () => {
  const entry = await getActiveClient(uid);
  if (!entry) return null;

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let entity: any = null;
    let msg = posterMessageCache.get(`${uid}:${channelId}:${messageId}`);
    if (!msg) {
      entity = await resolveChannelEntity(entry.client, channelId);
      const messages = await entry.client.getMessages(entity, { ids: [messageId] });
      msg = messages[0];
      if (msg) cachePosterMessages(uid, channelId, [msg]);
    }
    if (!msg) return null;

    let buf: Buffer | string | undefined;
    const isImage = (b: Buffer | string | undefined): b is Buffer => {
      if (!b || typeof b === 'string' || b.length <= 200) return false;
      return (b[0] === 0xff && b[1] === 0xd8) || // jpeg
        (b[0] === 0x89 && b[1] === 0x50) || // png
        (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP');
    };
    const downloadPhotoMsg = async (photoMsg: Api.Message): Promise<Buffer | undefined> => {
      const media = photoMsg.media;
      const photo = media instanceof Api.MessageMediaPhoto ? media.photo
        : media instanceof Api.MessageMediaWebPage && media.webpage instanceof Api.WebPage ? media.webpage.photo
        : undefined;
      const sizes = (photo instanceof Api.Photo ? photo.sizes : []) as Api.TypePhotoSize[];
      const widthOf = (x: Api.TypePhotoSize) => ('w' in x ? Number(x.w || 0) : 0);
      const usable = sizes.filter((t) => !(t instanceof Api.PhotoSizeEmpty) && widthOf(t) > 0).sort((a, b) => widthOf(a) - widthOf(b));
      const atLeast320 = usable.find((t) => widthOf(t) >= 320);
      const chosen = atLeast320 && widthOf(atLeast320) <= 800 ? atLeast320
        : [...usable].reverse().find((t) => widthOf(t) <= 800) || atLeast320 || usable[usable.length - 1];
      try {
        // Miniatura de verdade ja serve: baixar a foto inteira (varios MB)
        // era o que fazia a capa demorar horrores.
        const first = chosen ? await entry.client.downloadMedia(photoMsg, { thumb: chosen }) : undefined;
        if (isImage(first)) return first;
        const full = await entry.client.downloadMedia(photoMsg, {});
        return isImage(full) ? full : undefined;
      } catch {
        return undefined;
      }
    };
    if (msg.media instanceof Api.MessageMediaPhoto || msg.media instanceof Api.MessageMediaWebPage) {
      buf = await downloadPhotoMsg(msg);
    } else if (msg.media instanceof Api.MessageMediaDocument && msg.media.document instanceof Api.Document) {
      const thumbs = msg.media.document.thumbs || [];
      // Tenta da maior miniatura do video para a menor ate vir imagem de verdade.
      const widthOf = (x: Api.TypePhotoSize) => ('w' in x ? Number(x.w || 0) : 0);
      const usable = [...thumbs].filter((t) => !(t instanceof Api.PhotoSizeEmpty));
      const medium = usable
        .filter((t) => widthOf(t) >= 320 && widthOf(t) <= 800)
        .sort((a, b) => widthOf(a) - widthOf(b));
      const rest = usable
        .filter((t) => widthOf(t) < 320)
        .sort((a, b) => widthOf(b) - widthOf(a));
      const ordered = [...medium, ...rest];
      for (const thumb of ordered) {
        try {
          const candidate = await entry.client.downloadMedia(msg, { thumb });
          if (candidate && typeof candidate !== 'string' && candidate.length > 1200) { buf = candidate; break; }
          if (candidate && typeof candidate !== 'string' && candidate.length > 0 && !buf) buf = candidate;
        } catch { /* tenta a proxima */ }
      }
      if (!isImage(buf) && !ordered.length) {
        for (const thumbIndex of [0, 1, 2]) {
          try {
            const candidate = await entry.client.downloadMedia(msg, { thumb: thumbIndex });
            if (isImage(candidate)) { buf = candidate; break; }
          } catch { /* tenta o proximo indice */ }
        }
      }
      if (!isImage(buf)) {
        // Sem miniatura no video: canal de filme costuma postar a capa
        // como foto logo antes/depois. Busca as mensagens vizinhas.
        try {
          if (!entity) entity = await resolveChannelEntity(entry.client, channelId);
          const neighborIds = [messageId - 1, messageId + 1, messageId - 2, messageId + 2].filter((id) => id > 0);
          const neighbors = await entry.client.getMessages(entity, { ids: neighborIds });
          for (const neighbor of neighbors) {
            if (!(neighbor instanceof Api.Message)) continue;
            if (!(neighbor.media instanceof Api.MessageMediaPhoto)) continue;
            if (Math.abs((neighbor.date || 0) - (msg.date || 0)) > 300) continue;
            const photo = await downloadPhotoMsg(neighbor);
            if (photo) { buf = photo; break; }
          }
        } catch { /* frontend usa capa da internet/gradiente bonito */ }
      }
    }

    if (!isImage(buf)) return null;
    const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    return { data, contentType: 'image/jpeg', fetchedAt: Date.now() };
  } catch {
    return null;
  }
  });
}

function findAdjacentPhotoMap(messages: Api.Message[]): Map<number, number> {
  // Many Telegram movie channels post a cover photo immediately before/after the video message
  const photoMap = new Map<number, number>();
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (!(m instanceof Api.Message)) continue;
    if (m.media instanceof Api.MessageMediaDocument) {
      for (const offset of [-1, 1, -2, 2]) {
        const neighbor = messages[i + offset];
        if (
          neighbor instanceof Api.Message &&
          neighbor.media instanceof Api.MessageMediaPhoto &&
          Math.abs((neighbor.date || 0) - (m.date || 0)) <= 120
        ) {
          photoMap.set(m.id, neighbor.id);
          break;
        }
      }
    }
  }
  return photoMap;
}

// Entidade em cache pode ficar velha (access hash muda, cliente reconecta):
// a leitura falhava e o canal inteiro voltava vazio, mesmo tendo videos.
// Esquece a entidade, recarrega os dialogos e tenta de novo antes de desistir.
function forgetChannelEntity(client: TelegramClient, channelId: string) {
  entityCache.get(client)?.delete(channelId);
}

async function fetchChannelMessages(
  entry: ActiveClientEntry,
  channelId: string,
  offsetId: number,
  limit: number,
  search?: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<{ entity: any; messages: Api.Message[] }> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const entity: any = await resolveChannelEntity(entry.client, channelId);
      const messages = await entry.client.getMessages(entity, {
        limit,
        offsetId: offsetId || undefined,
        ...(search !== undefined ? { search: search || undefined } : {}),
      });
      return {
        entity,
        messages: messages.filter((m): m is Api.Message => m instanceof Api.Message),
      };
    } catch (err) {
      lastError = err;
      forgetChannelEntity(entry.client, channelId);
      if (attempt === 0) await warmUpDialogsOnce(entry.client).catch(() => undefined);
      if (attempt === 1 && !entry.client.connected) {
        await entry.client.connect().catch(() => undefined);
      }
      if (attempt < 2) await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error('CHANNEL_FETCH_FAILED');
}

export async function getChannelVideos(
  uid: string,
  channelId: string,
  mediaToken: string,
  offsetId = 0,
  limit = 24,
  fast = false,
  force = false,
  background = false
): Promise<{ items: VideoItem[]; nextOffsetId: number; channel?: ChannelItem; error?: boolean }> {
  if (background) await waitForPlaybackIdleServer(uid);
  const entry = await getActiveClient(uid);
  if (!entry) return { items: [], nextOffsetId: 0, error: true };

  try {
    const firstPageMessages = Math.min(Math.max(limit * 2, 100), 300);
    // Pagina do canal: se as mensagens recentes forem so texto/foto/aviso,
    // continua para tras ate achar videos (antes parava na primeira pagina
    // e o canal parecia vazio). Home (fast) nao espera essa varredura.
    const maxScannedMessages = fast ? firstPageMessages : Number.POSITIVE_INFINITY;
    const msgList: Api.Message[] = [];
    const items: VideoItem[] = [];
    const seenMessageIds = new Set<number>();
    let cursor = offsetId;
    let lastId = 0;
    let hasMore = false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let entity: any = null;
    let telegramKind: TelegramSourceKind = kindForChannelId(channelId);
    let channelName = telegramKind === 'saved' ? 'Mensagens salvas' : 'Canal';

    while (msgList.length < maxScannedMessages) {
      const pageSize = Math.min(firstPageMessages, maxScannedMessages - msgList.length);
      const page = await fetchChannelMessages(entry, channelId, cursor, pageSize);
      entity = page.entity;
      telegramKind =
        channelId === SAVED_MESSAGES_ID ? 'saved'
        : entity instanceof Api.Channel ? (entity.megagroup ? 'group' : 'channel')
        : entity instanceof Api.Chat ? 'group'
        : kindForChannelId(channelId);
      channelName =
        telegramKind === 'saved' ? 'Mensagens salvas'
        : entity?.title || (telegramKind === 'group' ? 'Grupo' : 'Canal');

      const fresh = page.messages.filter((m) => !seenMessageIds.has(m.id));
      cachePosterMessages(uid, channelId, fresh);
      for (const m of fresh) seenMessageIds.add(m.id);
      msgList.push(...fresh);
      if (fresh.length) lastId = fresh[fresh.length - 1].id;
      hasMore = page.messages.length >= pageSize && fresh.length > 0;

      const photoMap = findAdjacentPhotoMap(fresh);
      for (const msg of fresh) {
        try {
          const item = extractVideoMeta(msg, channelId, channelName, mediaToken, photoMap.get(msg.id), telegramKind, uid);
          if (item) items.push(item);
        } catch {
          // Uma legenda/midia estranha nao pode apagar o canal inteiro.
        }
      }

      if (!hasMore || items.length >= limit) break;
      if (fast) break;
      cursor = lastId;
    }

    // Links do Drive entram junto, mas falha do Drive nunca apaga os
    // videos do Telegram que ja foram encontrados.
    let driveItems: VideoItem[] = [];
    try {
      driveItems = offsetId
        ? await driveItemsInMessages(msgList, channelId, channelName, mediaToken, undefined, Number.POSITIVE_INFINITY, telegramKind)
        : await scanChannelDriveItems(uid, entry.client, entity, channelId, channelName, mediaToken, telegramKind, fast, force);
    } catch {
      driveItems = [];
    }
    const seenKeys = new Set<string>();
    const merged = [...items, ...driveItems]
      .sort((a, b) => (b.date || 0) - (a.date || 0))
      .filter((it) => !seenKeys.has(it.videoKey) && seenKeys.add(it.videoKey));

    warmVideoPosters(uid, merged);
    return {
      items: merged,
      nextOffsetId: hasMore ? lastId : 0,
      channel: {
        id: channelId,
        title: channelName,
        username: entity?.username || '',
        participantsCount: entity?.participantsCount || undefined,
        photoUrl: `/api/telegram/channel-photo/${encodeURIComponent(channelId)}?mt=${encodeURIComponent(mediaToken)}`,
        source: 'telegram',
        kind: telegramKind,
      },
    };
  } catch {
    // error:true separa "falhou agora" de "canal realmente sem videos":
    // o app tenta de novo em vez de mostrar vazio.
    return { items: [], nextOffsetId: 0, error: true };
  }
}

export async function searchTelegramVideos(
  uid: string,
  queryText: string,
  mediaToken: string,
  channelId?: string,
  limitPerChannel = Number.POSITIVE_INFINITY,
  rawSources?: Partial<TelegramSourcePrefs> | string | null,
  force = false,
  background = false
): Promise<VideoItem[]> {
  if (background) await waitForPlaybackIdleServer(uid);
  const entry = await getActiveClient(uid);
  if (!entry) return [];

  const channels = channelId
    ? (await listFollowedChannels(uid, mediaToken, { channels: true, groups: true, saved: true }, force))
        .filter((c) => c.id === channelId)
    : await listFollowedChannels(uid, mediaToken, rawSources, force);

  if (!channels.length) return [];

  const results: VideoItem[] = [];
  const concurrency = 10;

  for (let i = 0; i < channels.length; i += concurrency) {
    const slice = channels.slice(i, i + concurrency);
    const batch = await Promise.all(
      slice.map(async (ch) => {
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          let entity: any = null;
          // Busca paginada no Telegram (3 paginas) sem filtro de video:
          // mensagem com link do Drive tambem entra.
          const msgList: Api.Message[] = [];
          let searchOffset: number | undefined;
          for (let page = 0; ; page++) {
            const page = await fetchChannelMessages(entry, ch.id, searchOffset || 0, 100, queryText || '');
            entity = page.entity;
            const batch = page.messages;
            if (!batch.length) break;
            msgList.push(...batch);
            const lastId = batch[batch.length - 1].id;
            if (batch.length < 100 || lastId === searchOffset) break;
            searchOffset = lastId;
          }
          cachePosterMessages(uid, ch.id, msgList);
          const photoMap = findAdjacentPhotoMap(msgList);
          const local: VideoItem[] = [];
          for (const msg of msgList) {
            const item = extractVideoMeta(msg, ch.id, ch.title, mediaToken, photoMap.get(msg.id), ch.kind || 'channel', uid);
            if (item) local.push(item);
          }
          // Drive: todos os links do canal (varredura profunda com cache),
          // filtrados pela busca. Sem corte por canal.
          const allDrive = await scanChannelDriveItems(uid, entry.client, entity, ch.id, ch.title, mediaToken, ch.kind || 'channel', false, force);
          const driveItems = filterDriveByQuery(allDrive, queryText || undefined);
          const seenKeys = new Set<string>();
          return [...local.slice(0, limitPerChannel === Number.POSITIVE_INFINITY ? undefined : limitPerChannel), ...driveItems]
            .sort((a, b) => (b.date || 0) - (a.date || 0))
            .filter((it) => !seenKeys.has(it.videoKey) && seenKeys.add(it.videoKey));
        } catch {
          return [];
        }
      })
    );
    for (const group of batch) results.push(...group);
  }

  const sorted = results.sort((a, b) => (b.date || 0) - (a.date || 0));
  warmVideoPosters(uid, sorted);
  return sorted;
}

function normalizePlayableMime(rawMime: string, fileName = ''): string {
  const ext = playbackExtension(fileName);
  if (ext) return mimeForExtension(ext);
  const lower = (rawMime || '').split(';')[0].trim().toLowerCase();
  if (lower.startsWith('video/') || lower.includes('dash+xml') || lower.includes('realmedia')) return lower;
  return 'video/mp4';
}

async function fetchTelegramVideoLocation(
  client: TelegramClient,
  uid: string,
  channelId: string,
  messageId: number,
  forceRefresh = false
): Promise<CachedVideoLoc | null> {
  const cacheKey = `${uid}:${channelId}:${messageId}`;
  if (!forceRefresh) {
    const cached = videoLocCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < VIDEO_LOC_TTL_MS) {
      return cached;
    }
  }

  const entity = await resolveChannelEntity(client, channelId);
  const messages = await client.getMessages(entity, { ids: [messageId] });
  const msg = messages[0];
  if (!msg || !(msg.media instanceof Api.MessageMediaDocument)) return null;
  const doc = msg.media.document;
  if (!(doc instanceof Api.Document)) return null;

  const totalSize = Number(doc.size.toString());
  if (!Number.isFinite(totalSize) || totalSize <= 0) return null;

  const fileAttr = doc.attributes.find((a) => a instanceof Api.DocumentAttributeFilename) as
    | Api.DocumentAttributeFilename
    | undefined;
  const mimeType = normalizePlayableMime(doc.mimeType || '', fileAttr?.fileName || '');
  const entry: CachedVideoLoc = {
    doc,
    msgMedia: msg.media,
    dcId: doc.dcId,
    totalSize,
    mimeType,
    fetchedAt: Date.now(),
  };
  setVideoLocCache(cacheKey, entry);
  return entry;
}

const CHUNK_TIMEOUT_MS = 12000;
// Janela grande por requisicao: antes 1 MB forcava dezenas de idas e
// voltas (cada uma reabria o download no Telegram) e o video travava
// carregando mesmo sendo curto.
const PART_BYTES = 256 * 1024; // primeiro trecho chega antes (maximo do upload.getFile e 512 KB)
const PARALLEL_PARTS = 4; // 8 ao mesmo tempo estourava timeout/flood e truncava o stream
const HEAD_CACHE_PARTS = 16; // inicio do video (4 MB) guardado em memoria
const HEAD_CACHE_MAX_VIDEOS = 32;
const partInFlight = new Map<string, Promise<Buffer>>();
const headPartCache = new Map<string, Map<number, Buffer>>();

function cacheHeadPart(key: string, partIndex: number, buf: Buffer) {
  if (partIndex >= HEAD_CACHE_PARTS) return;
  let parts = headPartCache.get(key);
  if (!parts) {
    if (headPartCache.size >= HEAD_CACHE_MAX_VIDEOS) {
      const oldest = headPartCache.keys().next().value;
      if (oldest) headPartCache.delete(oldest);
    }
    parts = new Map();
    headPartCache.set(key, parts);
  }
  parts.set(partIndex, buf);
}

async function fetchPartWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error('CHUNK_TIMEOUT')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function streamTelegramVideo(
  req: Request,
  res: Response,
  uid: string,
  channelId: string,
  messageId: number
): Promise<void> {
  const entry = await getActiveClient(uid);
  if (!entry) {
    res.status(401).json({ error: 'Telegram não conectado.' });
    return;
  }

  try {
    let locInfo = await fetchTelegramVideoLocation(entry.client, uid, channelId, messageId, false);
    if (!locInfo) {
      res.status(404).json({ error: 'Vídeo não encontrado.' });
      return;
    }

    const totalSize = locInfo.totalSize;
    let start = 0;
    let end = totalSize - 1;
    const range = req.headers.range;

    if (range) {
      const match = /bytes=(\d*)-(\d*)/.exec(range);
      if (match) {
        if (!match[1] && match[2]) {
          const suffix = Number.parseInt(match[2], 10);
          start = Math.max(0, totalSize - suffix);
          end = totalSize - 1;
        } else {
          start = match[1] ? Number.parseInt(match[1], 10) : 0;
          end = match[2]
            ? Math.min(Number.parseInt(match[2], 10), totalSize - 1)
            : totalSize - 1;
          // Janela de 32 MB por resposta (como era quando reproduzia):
          // range aberto ate o fim do filme virava uma resposta gigante
          // pelo proxy e o Safari nao comecava. Ele pede a proxima
          // janela sozinho pelo Content-Range.
          end = Math.min(end, start + 32 * 1024 * 1024 - 1);
        }
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= totalSize) {
          res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
          return;
        }
      }
    }

    const contentLength = end - start + 1;
    let aborted = false;
    res.on('close', () => {
      if (!res.writableFinished) aborted = true;
    });
    req.socket?.setNoDelay?.(true);

    const rawMime = (locInfo.mimeType || '').toLowerCase();
    const contentType = rawMime.startsWith('video/') || rawMime.includes('realmedia')
      ? rawMime
      : 'video/mp4';
    const sendHeaders = () => {
      if (res.headersSent) return;
      res.status(range ? 206 : 200);
      if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Length', String(contentLength));
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();
    };
    if (req.method === 'HEAD') {
      sendHeaders();
      res.end();
      return;
    }

    const cacheKey = `${uid}:${channelId}:${messageId}`;
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    let cdnRedirect: Api.upload.FileCdnRedirect | null = null;
    let cdnDisabled = false;
    const cdnHashes = new Map<string, Api.FileHash>();
    let refreshPromise: Promise<boolean> | null = null;
    let reconnectPromise: Promise<boolean> | null = null;
    let lastReconnectAt = 0;

    const rememberCdnHashes = (hashes: Api.TypeFileHash[] | undefined) => {
      for (const hash of hashes || []) {
        if (hash instanceof Api.FileHash) {
          cdnHashes.set(`${hash.offset.toString()}:${hash.limit}`, hash);
        }
      }
    };
    const refreshLocation = async (): Promise<boolean> => {
      if (!refreshPromise) {
        refreshPromise = fetchTelegramVideoLocation(entry.client, uid, channelId, messageId, true)
          .then((refreshed) => {
            if (!refreshed) return false;
            locInfo = refreshed;
            return true;
          })
          .catch(() => false)
          .finally(() => { refreshPromise = null; });
      }
      return refreshPromise;
    };
    const reconnectClient = async (): Promise<boolean> => {
      if (Date.now() - lastReconnectAt < 5000) return true;
      if (!reconnectPromise) {
        reconnectPromise = entry.client.connect()
          .then(() => true)
          .catch(() => false)
          .finally(() => {
            lastReconnectAt = Date.now();
            reconnectPromise = null;
          });
      }
      return reconnectPromise;
    };
    const decryptCdnPart = (
      redirect: Api.upload.FileCdnRedirect,
      offset: number,
      encrypted: Buffer
    ): Buffer => {
      const iv = Buffer.from(redirect.encryptionIv);
      iv.writeUInt32BE(Math.floor(offset / 16) >>> 0, iv.length - 4);
      const decipher = crypto.createDecipheriv('aes-256-ctr', Buffer.from(redirect.encryptionKey), iv);
      return Buffer.concat([decipher.update(encrypted), decipher.final()]);
    };
    const verifyCdnPart = async (
      redirect: Api.upload.FileCdnRedirect,
      offset: number,
      plain: Buffer
    ): Promise<boolean> => {
      const covering = () => Array.from(cdnHashes.values())
        .map((hash) => ({ hash, start: Number(hash.offset.toString()) }))
        .filter(({ hash, start: hashStart }) => hashStart >= offset && hashStart + hash.limit <= offset + plain.length)
        .sort((a, b) => a.start - b.start);
      let entries = covering();
      if (!entries.length) {
        const hashes = await fetchPartWithTimeout(
          entry.client.invoke(
            new Api.upload.GetCdnFileHashes({
              fileToken: redirect.fileToken,
              offset: bigInt(offset),
            }),
            locInfo!.dcId
          ),
          CHUNK_TIMEOUT_MS
        );
        rememberCdnHashes(hashes);
        entries = covering();
      }
      if (!entries.length) return false;
      let cursor = offset;
      for (const { hash, start: hashStart } of entries) {
        if (hashStart > cursor) return false;
        if (hashStart + hash.limit <= cursor) continue;
        const slice = plain.subarray(hashStart - offset, hashStart - offset + hash.limit);
        const digest = crypto.createHash('sha256').update(slice).digest();
        if (!digest.equals(Buffer.from(hash.hash))) return false;
        cursor = hashStart + hash.limit;
        if (cursor >= offset + plain.length) return true;
      }
      return cursor >= offset + plain.length;
    };
    const fetchCdnPart = async (
      redirect: Api.upload.FileCdnRedirect,
      partIndex: number
    ): Promise<Buffer> => {
      const offset = partIndex * PART_BYTES;
      for (let reuploadAttempt = 0; reuploadAttempt < 2; reuploadAttempt++) {
        const result = await fetchPartWithTimeout(
          entry.client.invoke(
            new Api.upload.GetCdnFile({
              fileToken: redirect.fileToken,
              offset: bigInt(offset),
              limit: PART_BYTES,
            }),
            redirect.dcId
          ),
          CHUNK_TIMEOUT_MS
        );
        if (result instanceof Api.upload.CdnFileReuploadNeeded) {
          const hashes = await fetchPartWithTimeout(
            entry.client.invoke(
              new Api.upload.ReuploadCdnFile({
                fileToken: redirect.fileToken,
                requestToken: result.requestToken,
              }),
              locInfo!.dcId
            ),
            CHUNK_TIMEOUT_MS
          );
          rememberCdnHashes(hashes);
          continue;
        }
        if (!(result instanceof Api.upload.CdnFile)) throw new Error('CDN_BAD_RESPONSE');
        const encrypted = Buffer.isBuffer(result.bytes) ? result.bytes : Buffer.from(result.bytes);
        const plain = decryptCdnPart(redirect, offset, encrypted);
        if (!(await verifyCdnPart(redirect, offset, plain))) {
          throw new Error('CDN_HASH_UNVERIFIED');
        }
        return plain;
      }
      throw new Error('CDN_REUPLOAD_FAILED');
    };
    const fetchMasterPart = async (
      partIndex: number,
      cdnSupported: boolean
    ): Promise<Buffer> => {
      const location = new Api.InputDocumentFileLocation({
        id: locInfo!.doc.id,
        accessHash: locInfo!.doc.accessHash,
        fileReference: locInfo!.doc.fileReference,
        thumbSize: '',
      });
      const result = await fetchPartWithTimeout(
        entry.client.invoke(
          new Api.upload.GetFile({
            cdnSupported,
            location,
            offset: bigInt(partIndex * PART_BYTES),
            limit: PART_BYTES,
          }),
          locInfo!.dcId
        ),
        CHUNK_TIMEOUT_MS
      );
      if (result instanceof Api.upload.FileCdnRedirect) {
        cdnRedirect = result;
        rememberCdnHashes(result.fileHashes);
        return fetchCdnPart(result, partIndex);
      }
      return Buffer.isBuffer(result.bytes) ? result.bytes : Buffer.from(result.bytes);
    };

    const fetchPart = async (partIndex: number): Promise<Buffer> => {
      const cached = headPartCache.get(cacheKey)?.get(partIndex);
      if (cached) return cached;
      // Prefetch e play pedem o mesmo trecho: um download só, não dois
      // competindo pela mesma sessão do Telegram.
      const sharedKey = `${cacheKey}:${partIndex}`;
      const shared = partInFlight.get(sharedKey);
      if (shared) return shared;
      const promise = fetchPartFresh(partIndex).finally(() => partInFlight.delete(sharedKey));
      partInFlight.set(sharedKey, promise);
      return promise;
    };
    const fetchPartFresh = async (partIndex: number): Promise<Buffer> => {
      const expected = Math.min(PART_BYTES, totalSize - partIndex * PART_BYTES);
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          let buf: Buffer;
          if (cdnRedirect && !cdnDisabled) {
            try {
              buf = await fetchCdnPart(cdnRedirect, partIndex);
            } catch {
              // CDN recusou/token venceu/hash não conferiu: volta ao
              // DC principal no mesmo trecho, sem erro para o player.
              cdnDisabled = true;
              cdnRedirect = null;
              buf = await fetchMasterPart(partIndex, false);
            }
          } else {
            try {
              buf = await fetchMasterPart(partIndex, !cdnDisabled);
            } catch (err) {
              if (!cdnRedirect || cdnDisabled) throw err;
              cdnDisabled = true;
              cdnRedirect = null;
              buf = await fetchMasterPart(partIndex, false);
            }
          }
          if (buf.length < expected) throw new Error('SHORT_PART');
          const part = buf.subarray(0, expected);
          cacheHeadPart(cacheKey, partIndex, part);
          return part;
        } catch (err: unknown) {
          lastError = err;
          const rpc = err as { errorMessage?: string; message?: string; seconds?: number };
          const errMsg = rpc?.errorMessage || rpc?.message || '';
          if (attempt >= 4) break;
          if (errMsg.includes('FILE_REFERENCE') || errMsg.includes('FILEREF')) {
            await refreshLocation();
          } else if (
            errMsg.includes('CONNECTION_NOT_INITED') ||
            errMsg.includes('disconnected') ||
            errMsg.includes('Not connected') ||
            errMsg === 'CHUNK_TIMEOUT' ||
            errMsg === 'TIMEOUT'
          ) {
            await reconnectClient();
          }
          const floodSeconds = Number(rpc?.seconds) ||
            Number(errMsg.match(/FLOOD_WAIT_(\d+)/)?.[1] || 0);
          if (floodSeconds > 0) {
            await sleep(Math.min(15000, Math.max(1000, floodSeconds * 1000)));
          } else {
            await sleep(Math.min(2000, 250 * 2 ** attempt));
          }
        }
      }
      throw lastError instanceof Error ? lastError : new Error('PART_FAILED');
    };

    const firstPart = Math.floor(start / PART_BYTES);
    const lastPart = Math.floor(end / PART_BYTES);
    const inFlight = new Map<number, Promise<Buffer>>();
    const launch = (idx: number) => {
      if (idx > lastPart || inFlight.has(idx)) return;
      const p = fetchPart(idx);
      p.catch(() => undefined); // erro tratado na hora de escrever
      inFlight.set(idx, p);
    };
    // Primeiro trecho sozinho na frente: várias partes ao mesmo tempo
    // disputavam a mesma sessão e o primeiro frame demorava. Depois
    // que ele chega, o resto baixa em paralelo como antes.
    launch(firstPart);
    // Primeiro trecho na mao antes dos cabecalhos: se o Telegram
    // falhar, responde erro limpo e o player entra na recuperacao,
    // em vez de cabecalho 206 com corpo truncado travando no timestamp.
    await inFlight.get(firstPart)!;
    if (aborted) return;
    sendHeaders();
    for (let i = 1; i < PARALLEL_PARTS; i++) launch(firstPart + i);

    let sentBytes = 0;
    for (let idx = firstPart; idx <= lastPart && !aborted && sentBytes < contentLength; idx++) {
      launch(idx + PARALLEL_PARTS);
      const part = await inFlight.get(idx)!;
      inFlight.delete(idx);
      if (aborted) break;
      const partStart = idx * PART_BYTES;
      const sliceStart = Math.max(0, start - partStart);
      const sliceEnd = Math.min(part.length, end - partStart + 1);
      if (sliceEnd <= sliceStart) continue;
      const chunk = part.subarray(sliceStart, sliceEnd);
      sentBytes += chunk.length;
      if (!res.write(chunk)) {
        await new Promise<void>((resolve) => {
          const onDone = () => {
            res.removeListener('drain', onDone);
            res.removeListener('close', onDone);
            resolve();
          };
          res.once('drain', onDone);
          res.once('close', onDone);
        });
      }
    }

    if (!res.writableEnded) {
      res.end();
    }
  } catch (err) {
    console.error('Telegram stream error:', err instanceof Error ? err.message : 'unknown');
    if (!res.headersSent) {
      res.status(502).json({ error: 'Não foi possível reproduzir este vídeo.' });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}

export async function transcodeTelegramVideo(
  req: Request,
  res: Response,
  uid: string,
  channelId: string,
  messageId: number,
  port: number
): Promise<void> {
  const entry = await getActiveClient(uid);
  if (!entry) {
    res.status(401).json({ error: 'Telegram não conectado.' });
    return;
  }

  const startSec = Math.max(0, Number.parseFloat(String(req.query.start || '0')) || 0);
  const internalToken = issueInternalStreamToken(uid, channelId, messageId);
  const internalUrl = `http://127.0.0.1:${port}/internal/tg-raw/${encodeURIComponent(channelId)}/${messageId}?it=${encodeURIComponent(internalToken)}`;

  // Sem ffprobe antes (ele segurava o inicio por ate 30s e o player
  // ficava so no timestamp): converte direto para H.264/AAC compativel
  // com o iPhone e o primeiro fragmento sai assim que o ffmpeg le.
  const args: string[] = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-analyzeduration',
    '500000',
    '-probesize',
    '500000',
    '-seekable',
    '1',
    ...(startSec > 0 ? ['-ss', startSec.toFixed(2)] : []),
    '-i',
    internalUrl,
    '-sn',
    '-vf', "scale=w='min(1920,iw)':h=-2",
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-tune',
    'zerolatency',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-profile:v',
    'main',
    '-level',
    '4.1',
    '-c:a',
    'aac',
    '-ac',
    '2',
    '-b:a',
    '160k',
    '-avoid_negative_ts',
    'make_zero',
    '-movflags',
    'frag_keyframe+empty_moov+default_base_moof+faststart',
    '-frag_duration',
    '500000',
    '-f',
    'mp4',
    'pipe:1',
  ];

  streamFfmpegWithRetry(res, args);
}
