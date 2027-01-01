import { initializeApp } from 'firebase/app';
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  getAuth,
  linkWithCredential,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  getRedirectResult,
  sendPasswordResetEmail,
  signInAnonymously,
  signInWithRedirect,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updatePassword,
  updateProfile,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { DEFAULT_TELEGRAM_SOURCES } from '../../shared/types';
import { episodeDisplayTitle } from '../../shared/displayTitle';
import { cleanPtOverview, officialPtTitle } from '../../shared/ptTitles';
import { isCodeJunkTitle, isRealSourceWork, isWorkTitle } from '../../shared/workFilter';
import { cleanWorkTitle, parseCleanMediaTitle } from '../../shared/titleParser';
import { GOOGLE_WORKSPACE_SCOPES, clearGoogleAccessToken, setGoogleAccessToken } from './googleToken';
import type {
  TelegramSourcePrefs,
  ThemeMode,
  HiddenChannel,
  SeriesOverride,
  UserPreferences,
  UserRatingRecord,
  UserWatchList,
  VideoItem,
  VideoSource,
  WatchProgress,
  WebSource,
  DriveIndexEntry,
} from '../../shared/types';

// authDomain no mesmo domínio do site publicado: sem isso o iOS/PWA
// particiona o sessionStorage e o login Google morre em
// "missing initial state". Proxy /__/auth/* no _worker.js.
const sameDomainAuthHost =
  typeof window !== 'undefined' && window.location.hostname === 'yucine-yuapps.pages.dev'
    ? window.location.hostname
    : firebaseConfig.authDomain;
const app = initializeApp({ ...firebaseConfig, authDomain: sameDomainAuthHost });
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
// Completa login Google por redirect ao voltar para o app.
void getRedirectResult(auth).then((cred) => {
  const oauthCred = cred ? GoogleAuthProvider.credentialFromResult(cred) : null;
  if (oauthCred?.accessToken) setGoogleAccessToken(oauthCred.accessToken);
}).catch(() => undefined);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export function sanitizeId(raw: string): string {
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return clean || 'item';
}

function safeUrl(url?: string): string {
  if (!url) return '';
  const trimmed = url.trim().slice(0, 260000);
  if (/^data:image\/(jpeg|png|webp);base64,[a-z0-9+/=]+$/i.test(trimmed)) return trimmed;
  if (
    trimmed.startsWith('/api/') ||
    trimmed.startsWith('/assets/') ||
    trimmed.startsWith('/pwa-') ||
    trimmed.startsWith('/src/assets/') ||
    /^https?:\/\//i.test(trimmed)
  ) {
    return trimmed;
  }
  return '';
}

const VALID_SOURCES = new Set<VideoSource>([
  'telegram',
  'drive',
  'archive',
  'wikimedia',
  'mec',
  'nasa',
  'pexels',
  'pixabay',
  'catalog',
  'website',
  'youtube',
]);

function normalizeVideoSource(raw: unknown): VideoSource {
  const s = String(raw || '') as VideoSource;
  return VALID_SOURCES.has(s) ? s : 'archive';
}

function clamp(num: number, min: number, max: number): number {
  if (!Number.isFinite(num)) return min;
  return Math.min(max, Math.max(min, num));
}

export async function loginWithGoogle(): Promise<User> {
  const provider = new GoogleAuthProvider();
  for (const scope of GOOGLE_WORKSPACE_SCOPES) {
    provider.addScope(scope);
  }
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    const cred = await signInWithPopup(auth, provider);
    const oauthCred = GoogleAuthProvider.credentialFromResult(cred);
    if (oauthCred?.accessToken) {
      setGoogleAccessToken(oauthCred.accessToken);
    }
    return cred.user;
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/popup-blocked'
      || code === 'auth/operation-not-supported-in-this-environment'
      || code === 'auth/web-storage-unsupported') {
      await signInWithRedirect(auth, provider);
    }
    throw err;
  }
}

export async function loginWithEmail(email: string, password: string): Promise<User> {
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  return cred.user;
}

export const RESERVED_USERNAMES = new Set(['yuke', 'alan', 'davi']);
const RESERVED_OWNER_EMAIL = 'alanvictorsms@gmail.com';

export function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@+/, '').toLowerCase();
}

export function validateUsername(raw: string): { username: string; error?: string } {
  const username = normalizeUsername(raw);
  if (!/^[a-z0-9](?:[a-z0-9._]{1,22}[a-z0-9])?$/.test(username) || username.includes('..')) {
    return { username, error: 'Use de 3 a 24 letras, números, ponto ou underline, sem começar ou terminar com ponto.' };
  }
  return { username };
}

export async function resolveUsernameEmail(raw: string): Promise<string | null> {
  const { username, error } = validateUsername(raw);
  if (error) return null;
  try {
    const snap = await getDoc(doc(db, 'usernames', username));
    if (!snap.exists()) return null;
    const email = String(snap.data().email || '').trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
  } catch {
    return null;
  }
}

export async function loginWithIdentifier(identifier: string, password: string): Promise<User> {
  const value = identifier.trim();
  const email = value.includes('@') && !value.startsWith('@') ? value : await resolveUsernameEmail(value);
  if (!email) {
    const err = new Error('username-not-found') as Error & { code?: string };
    err.code = 'auth/invalid-credential';
    throw err;
  }
  return loginWithEmail(email, password);
}

export async function checkUsernameAvailability(raw: string, currentUid?: string): Promise<{ available: boolean; error?: string }> {
  const { username, error } = validateUsername(raw);
  if (error) return { available: false, error };
  if (RESERVED_USERNAMES.has(username) && auth.currentUser?.email?.toLowerCase() !== RESERVED_OWNER_EMAIL) {
    return { available: false, error: 'Esse nome de usuário é reservado.' };
  }
  try {
    const snap = await getDoc(doc(db, 'usernames', username));
    if (!snap.exists() || snap.data().uid === currentUid) return { available: true };
    return { available: false, error: 'Esse nome de usuário já está em uso.' };
  } catch {
    return { available: false, error: 'Não foi possível conferir agora.' };
  }
}

export async function claimUsername(user: User, raw: string): Promise<{ username: string }> {
  if (user.isAnonymous || !user.email) throw new Error('Entre com sua conta para escolher um nome de usuário.');
  const { username, error } = validateUsername(raw);
  if (error) throw new Error(error);
  if (RESERVED_USERNAMES.has(username) && user.email.toLowerCase() !== RESERVED_OWNER_EMAIL) {
    throw new Error('Esse nome de usuário é reservado.');
  }
  const usernameRef = doc(db, 'usernames', username);
  const userRef = doc(db, 'users', user.uid);
  await runTransaction(db, async (tx) => {
    const [claimed, profile] = await Promise.all([tx.get(usernameRef), tx.get(userRef)]);
    if (claimed.exists() && claimed.data().uid !== user.uid) {
      throw new Error('Esse nome de usuário já está em uso.');
    }
    const previous = profile.exists() ? normalizeUsername(String(profile.data().username || '')) : '';
    const previousRef = previous && previous !== username ? doc(db, 'usernames', previous) : null;
    const previousSnap = previousRef ? await tx.get(previousRef) : null;
    tx.set(usernameRef, {
      uid: user.uid,
      email: user.email!.toLowerCase(),
      username,
      updatedAt: serverTimestamp(),
    });
    if (profile.exists()) {
      tx.update(userRef, { username, updatedAt: serverTimestamp() });
    } else {
      tx.set(userRef, {
        ownerId: user.uid,
        displayName: (user.displayName || user.email!.split('@')[0]).slice(0, 80),
        photoUrl: user.photoURL && /^https?:\/\//i.test(user.photoURL) ? user.photoURL.slice(0, 500) : '',
        username,
        hiddenChannels: [],
        webSources: [],
        theme: DEFAULT_PREFERENCES.theme,
        accentColor: DEFAULT_PREFERENCES.accentColor,
        autoNextEpisode: DEFAULT_PREFERENCES.autoNextEpisode,
        defaultSpeed: DEFAULT_PREFERENCES.defaultSpeed,
        defaultQuality: DEFAULT_PREFERENCES.defaultQuality,
        wifiOnlyDownloads: DEFAULT_PREFERENCES.wifiOnlyDownloads,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    if (previousRef && previousSnap?.exists() && previousSnap.data().uid === user.uid) tx.delete(previousRef);
  });
  return { username };
}

export async function registerWithEmail(name: string, email: string, password: string): Promise<User> {
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  if (name.trim()) {
    await updateProfile(cred.user, { displayName: name.trim().slice(0, 80) });
  }
  return cred.user;
}

export async function resetPassword(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email.trim());
}

export async function loginAsGuest(): Promise<User> {
  const cred = await signInAnonymously(auth);
  return cred.user;
}

export async function logoutUser(): Promise<void> {
  clearGoogleAccessToken();
  await signOut(auth);
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  hiddenChannels: [],
  webSources: [],
  telegramSources: { ...DEFAULT_TELEGRAM_SOURCES },
  seriesOverrides: [],
  theme: 'oled-pro',
  accentColor: 'purple',
  autoNextEpisode: true,
  defaultSpeed: 1,
  defaultQuality: 'Auto',
  wifiOnlyDownloads: false,
};

export function normalizeTelegramSourcePrefs(raw: unknown): TelegramSourcePrefs | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  if (!('channels' in v) && !('groups' in v) && !('saved' in v)) return null;
  return {
    channels: v.channels !== false,
    groups: v.groups === true,
    saved: v.saved === true,
  };
}

function localTelegramSourcePrefs(): TelegramSourcePrefs | null {
  try {
    return normalizeTelegramSourcePrefs(JSON.parse(localStorage.getItem('yucine-telegram-sources') || 'null'));
  } catch { return null; }
}

// Fontes por URL salvas na conta/aparelho: só o necessário para vincular
// ao catálogo e reproduzir. Limites evitam estourar o documento do perfil.
function cleanSavedTitle(raw: string, fallbackRaw = ''): string {
  const clean = cleanWorkTitle(raw);
  if (clean && isWorkTitle(clean)) return officialPtTitle(clean);
  for (const candidate of String(fallbackRaw || '').split('\n')) {
    const fallback = cleanWorkTitle(candidate);
    if (fallback && isWorkTitle(fallback)) return officialPtTitle(fallback);
  }
  return clean && !/^(19|20)\d{2}$/.test(clean) ? 'Filme' : clean || 'Filme';
}

function sanitizeSavedContext(raw: string, max = 600): string {
  const original = String(raw || '').trim().slice(0, max);
  const text = original.replace(/\s+/g, ' ').trim();
  if (!text || !isCodeJunkTitle(text)) return original;
  return text.split(/(?<=[.!?])\s+|[;|]/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length >= 2 && chunk.length <= 220 && !isCodeJunkTitle(chunk))
    .join(' ').slice(0, max).trim();
}

export function normalizeWebSources(raw: unknown): WebSource[] {
  if (!Array.isArray(raw)) return [];
  const out: WebSource[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const id = sanitizeId(String(e.id || ''));
    const url = safeUrl(String(e.url || '')).slice(0, 8192);
    if (!id || id === 'item' || !/^https?:\/\//i.test(url) || seen.has(id)) continue;
    // YouTube virou fonte interna nativa: fonte antiga colada some das
    // configurações e não volta no refresh. Favorito/histórico do vídeo
    // continua tocando pelo embed oficial.
    if (e.sourceKind === 'youtube' || /(?:youtube\.com|youtu\.be)/i.test(url)) continue;
    seen.add(id);
    let host = String(e.host || '').slice(0, 160);
    if (!host) { try { host = new URL(url).hostname; } catch { host = ''; } }
    const rawSourceTitle = String(e.title || '').trim().slice(0, 120);
    const title = rawSourceTitle && !isCodeJunkTitle(rawSourceTitle) ? rawSourceTitle : host || 'Site';
    const items: VideoItem[] = [];
    const seenItems = new Set<string>();
    if (Array.isArray(e.items)) {
      for (const rawItem of e.items) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const item = rawItem as Record<string, unknown>;
        const videoKey = sanitizeId(String(item.videoKey || ''));
        const streamUrl = safeUrl(String(item.streamUrl || '')).slice(0, 8192);
        const itemTitle = String(item.title || '').trim().slice(0, 200);
        if (!videoKey || videoKey === 'item' || !streamUrl || !itemTitle || seenItems.has(videoKey)) continue;
        seenItems.add(videoKey);
        const titleIsCustom = item.titleIsCustom === true;
        const rawTitle = isCodeJunkTitle(String(item.rawTitle || ''))
          ? '' : String(item.rawTitle || '').slice(0, 300);
        const folderName = isCodeJunkTitle(String(item.folderName || ''))
          ? '' : String(item.folderName || '').slice(0, 200);
        const posterSearchTitle = cleanWorkTitle(String(item.posterSearchTitle || '').slice(0, 200));
        const description = sanitizeSavedContext(String(item.description || ''), 600);
        const fallbackTitle = [rawTitle, folderName, posterSearchTitle, description.split('\n')[0] || ''].join('\n');
        const youtubeVideoId = /^[A-Za-z0-9_-]{11}$/.test(String(item.youtubeVideoId || ''))
          ? String(item.youtubeVideoId)
          : '';
        const isYouTubeItem = item.source === 'youtube' && Boolean(youtubeVideoId);
        items.push({
          videoKey,
          source: isYouTubeItem ? 'youtube' : item.source === 'drive' ? 'drive' : 'website',
          title: titleIsCustom && !isCodeJunkTitle(itemTitle) ? itemTitle : cleanSavedTitle(itemTitle, fallbackTitle),
          titleIsCustom: titleIsCustom || undefined,
          documentLink: item.documentLink === true || undefined,
          provenVideo: item.provenVideo === true || undefined,
          posterIsCustom: item.posterIsCustom === true || undefined,
          rawTitle: rawTitle || (isCodeJunkTitle(itemTitle) ? '' : itemTitle),
          description: description || undefined,
          channelId: id,
          channelName: isYouTubeItem ? 'YouTube' : title,
          posterUrl: safeUrl(String(item.posterUrl || '')).slice(0, 8192),
          streamUrl: isYouTubeItem
            ? `https://www.youtube-nocookie.com/embed/${youtubeVideoId}?autoplay=1&playsinline=1&rel=0&enablejsapi=1&controls=0`
            : streamUrl,
          youtubeVideoId: isYouTubeItem ? youtubeVideoId : undefined,
          youtubeUrl: isYouTubeItem ? `https://www.youtube.com/watch?v=${youtubeVideoId}` : undefined,
          duration: clamp(Math.round(Number(item.duration || 0)), 0, 86400),
          sizeBytes: clamp(Math.round(Number(item.sizeBytes || 0)), 0, 100000000000),
          year: String(item.year || parseCleanMediaTitle(itemTitle, String(item.rawTitle || '')).year || '').slice(0, 12),
          date: clamp(Math.round(Number(item.date || 0)), 0, 4102444800) || undefined,
          mimeType: String(item.mimeType || '').slice(0, 80) || undefined,
          seriesTitle: String(item.seriesTitle || '').trim() ? (titleIsCustom && !isCodeJunkTitle(String(item.seriesTitle)) ? String(item.seriesTitle).slice(0, 200) : cleanSavedTitle(String(item.seriesTitle).slice(0, 200), fallbackTitle)) : undefined,
          seriesKey: String(item.seriesKey || '').slice(0, 140) || undefined,
          seasonNumber: clamp(Math.round(Number(item.seasonNumber || 0)), 0, 1000) || undefined,
          episodeNumber: clamp(Math.round(Number(item.episodeNumber || 0)), 0, 100000) || undefined,
          folderName: folderName || undefined,
          posterSearchTitle: (isWorkTitle(posterSearchTitle) ? posterSearchTitle : cleanWorkTitle(itemTitle)) || undefined,
          genre: String(item.genre || '').slice(0, 80) || undefined,
        });
      }
    }
    const driveIndex: DriveIndexEntry[] = [];
    const seenDrive = new Set<string>();
    if (Array.isArray(e.driveIndex)) {
      for (const rawEntry of e.driveIndex) {
        if (!rawEntry || typeof rawEntry !== 'object') continue;
        const d = rawEntry as Record<string, unknown>;
        const driveId = String(d.id || '').slice(0, 128);
        const kind = d.kind === 'folder' ? 'folder' : d.kind === 'file' ? 'file' : '';
        if (!driveId || !kind || seenDrive.has(`${kind}:${driveId}`)) continue;
        seenDrive.add(`${kind}:${driveId}`);
        driveIndex.push({
          url: safeUrl(String(d.url || '')).slice(0, 8192) || (kind === 'folder'
            ? `https://drive.google.com/drive/folders/${driveId}`
            : `https://drive.google.com/file/d/${driveId}/view`),
          id: driveId,
          kind,
          title: isCodeJunkTitle(String(d.title || '')) || !isWorkTitle(cleanWorkTitle(String(d.title || ''))) ? '' : String(d.title || '').trim().slice(0, 300),
          context: sanitizeSavedContext(String(d.context || ''), 600),
          pageUrl: safeUrl(String(d.pageUrl || '')).slice(0, 8192),
          foundAt: clamp(Math.round(Number(d.foundAt || Date.now())), 0, 4102444800000),
        });
      }
    }
    const now = Date.now();
    const realItems = items.filter(isRealSourceWork);
    const sourceKind = e.sourceKind === 'pdf' || e.sourceKind === 'pdf-file'
      ? e.sourceKind
      : /\/pdf-import\//.test(url) ? 'pdf-file' as const : 'website' as const;
    const pdfLinkCount = clamp(Math.round(Number(e.pdfLinkCount || 0)), 0, 100000000);
    out.push({
      id,
      title,
      url,
      host,
      sourceKind,
      pdfLinkCount: pdfLinkCount || undefined,
      items: realItems,
      driveIndex,
      driveLinkCount: driveIndex.length,
      linkCount: driveIndex.length,
      driveIndexUpdatedAt: clamp(Math.round(Number(e.driveIndexUpdatedAt || now)), 0, 4102444800000),
      driveIndexComplete: e.driveIndexComplete === true,
      addedAt: clamp(Math.round(Number(e.addedAt || now)), 0, 4102444800000),
      updatedAt: clamp(Math.round(Number(e.updatedAt || e.addedAt || now)), 0, 4102444800000),
    });
  }
  return out;
}

export function normalizeSeriesOverrides(raw: unknown, max = 300): SeriesOverride[] {
  if (!Array.isArray(raw)) return [];
  const byIdentity = new Map<string, SeriesOverride>();
  for (const entry of raw.slice(0, max)) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const id = String(e.id || '').slice(0, 140);
    if (!id) continue;
    const channelId = typeof e.channelId === 'string' ? e.channelId.trim().slice(0, 80) : '';
    const rawOverrideTitle = typeof e.title === 'string' ? e.title.trim().slice(0, 90) : '';
    const title = isCodeJunkTitle(rawOverrideTitle) ? '' : rawOverrideTitle;
    const posterUrl = safeUrl(typeof e.posterUrl === 'string' ? e.posterUrl : '');
    const kind = e.kind === 'movie' || e.kind === 'series' ? e.kind : undefined;
    const updatedAt = clamp(Math.round(Number(e.updatedAt || e.updatedAtMs || 0)), 0, 4102444800000);
    // Entrada vazia com data e remocao valida (nome/capa apagados).
    if (!title && !posterUrl && !kind && !updatedAt) continue;
    const normalized: SeriesOverride = {
      id,
      ...(channelId ? { channelId } : {}),
      ...(title ? { title } : {}),
      ...(posterUrl ? { posterUrl } : {}),
      ...(kind ? { kind } : {}),
      ...(updatedAt ? { updatedAt } : {}),
    };
    const identity = `${channelId}\u0000${id}`;
    const previous = byIdentity.get(identity);
    if (!previous || (normalized.updatedAt || 0) >= (previous.updatedAt || 0)) byIdentity.set(identity, normalized);
  }
  return [...byIdentity.values()];
}

function globalOverrideDocId(entry: SeriesOverride): string {
  const identity = `${entry.channelId || ''}\u0000${entry.id}`;
  let hash = 2166136261;
  for (let i = 0; i < identity.length; i++) {
    hash ^= identity.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return sanitizeId(`${entry.channelId || 'global'}_${entry.id}_${(hash >>> 0).toString(36)}`);
}

// Edicoes globais: nome, capa e juncao feitos por uma pessoa valem para
// todos os usuarios naquele mesmo canal. Leitura publica do catalogo de
// edicoes; escrita so de conta logada (nao anonima), pelas regras.
export function subscribeGlobalSeriesOverrides(
  onChange: (list: SeriesOverride[]) => void
): () => void {
  const q = query(collection(db, 'globalSeriesOverrides'), limit(1000));
  return onSnapshot(
    q,
    (snap) => onChange(normalizeSeriesOverrides(snap.docs.map((d) => d.data()), 1000)),
    () => undefined
  );
}

export async function saveGlobalSeriesOverride(user: User, entry: SeriesOverride): Promise<void> {
  if (user.isAnonymous || !entry.id || !entry.channelId) return;
  const normalized = normalizeSeriesOverrides([entry], 1)[0];
  if (!normalized) return;
  const docId = globalOverrideDocId(normalized);
  const path = `globalSeriesOverrides/${docId}`;
  try {
    await setDoc(doc(db, 'globalSeriesOverrides', docId), {
      ownerId: user.uid,
      id: normalized.id,
      channelId: normalized.channelId,
      title: normalized.title || '',
      posterUrl: normalized.posterUrl || '',
      kind: normalized.kind || '',
      updatedAtMs: normalized.updatedAt || Date.now(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function loadOrCreateProfile(user: User): Promise<UserPreferences> {
  const path = `users/${user.uid}`;
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const d = snap.data();
      return {
        hiddenChannels: Array.isArray(d.hiddenChannels)
          ? d.hiddenChannels.filter((c: any) => c && typeof c.id === 'string' && c.id).slice(0, 200).map((c: any) => ({ id: String(c.id).slice(0, 64), title: String(c.title || 'Canal').slice(0, 120), photoUrl: typeof c.photoUrl === 'string' ? c.photoUrl.slice(0, 500) : undefined, source: c.source || 'telegram' } as HiddenChannel))
          : [],
        theme: ((() => { try { const s = localStorage.getItem('yucine-theme'); if (s === 'light' || s === 'oled-pro') return s; } catch {} return d.theme === 'light' ? 'light' : 'oled-pro'; })()) as ThemeMode,
        accentColor: (['purple', 'pink', 'blue', 'orange', 'green', 'red'].includes(d.accentColor)
          ? d.accentColor
          : (() => { try { const s = localStorage.getItem('yucine-accent'); return ['purple','pink','blue','orange','green','red'].includes(s || '') ? s : 'purple'; } catch { return 'purple'; } })()) as UserPreferences['accentColor'],
        autoNextEpisode: Boolean(d.autoNextEpisode ?? true),
        defaultSpeed: clamp(Number(d.defaultSpeed || 1), 0.5, 2.5),
        defaultQuality: String(d.defaultQuality || 'Auto').slice(0, 20),
        wifiOnlyDownloads: Boolean(d.wifiOnlyDownloads ?? false),
        // Conta manda; sem escolha na conta, vale a deste aparelho; padrao so Canais.
        telegramSources:
          normalizeTelegramSourcePrefs(d.telegramSources) ||
          localTelegramSourcePrefs() ||
          { ...DEFAULT_TELEGRAM_SOURCES },
        seriesOverrides: normalizeSeriesOverrides(d.seriesOverrides),
        webSources: normalizeWebSources(d.webSources),
      };
    }

    const displayName = (user.displayName || user.email?.split('@')[0] || 'Convidado').slice(0, 80);
    const photoUrl = user.photoURL && /^https?:\/\//i.test(user.photoURL) ? user.photoURL.slice(0, 500) : '';
    await setDoc(ref, {
      ownerId: user.uid,
      displayName,
      photoUrl,
      hiddenChannels: [],
      webSources: [],
      theme: DEFAULT_PREFERENCES.theme,
      accentColor: DEFAULT_PREFERENCES.accentColor,
      autoNextEpisode: DEFAULT_PREFERENCES.autoNextEpisode,
      defaultSpeed: DEFAULT_PREFERENCES.defaultSpeed,
      defaultQuality: DEFAULT_PREFERENCES.defaultQuality,
      wifiOnlyDownloads: DEFAULT_PREFERENCES.wifiOnlyDownloads,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return DEFAULT_PREFERENCES;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function loadUserProfileInfo(uid: string): Promise<{ displayName: string; photoUrl: string; username: string }> {
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return { displayName: '', photoUrl: '', username: '' };
    const d = snap.data();
    return { displayName: String(d.displayName || '').slice(0, 80), photoUrl: safeUrl(String(d.photoUrl || '')), username: normalizeUsername(String(d.username || '')) };
  } catch { return { displayName: '', photoUrl: '', username: '' }; }
}

export async function saveUserPreferences(uid: string, patch: Partial<UserPreferences>): Promise<void> {
  const path = `users/${uid}`;
  try {
    const ref = doc(db, 'users', uid);
    const updatePayload: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (Array.isArray(patch.hiddenChannels)) {
      updatePayload.hiddenChannels = patch.hiddenChannels.slice(0, 200).map((c) => ({ id: String(c.id).slice(0, 64), title: String(c.title || 'Canal').slice(0, 120), ...(c.photoUrl ? { photoUrl: c.photoUrl.slice(0, 500) } : {}), source: c.source || 'telegram' }));
    }
    if (patch.theme && ['oled-pro', 'light'].includes(patch.theme)) {
      updatePayload.theme = patch.theme;
    }
    if (patch.accentColor && ['purple', 'pink', 'blue', 'orange', 'green', 'red'].includes(patch.accentColor)) {
      updatePayload.accentColor = patch.accentColor;
    }
    if (typeof patch.autoNextEpisode === 'boolean') {
      updatePayload.autoNextEpisode = patch.autoNextEpisode;
    }
    if (typeof patch.defaultSpeed === 'number') {
      updatePayload.defaultSpeed = clamp(patch.defaultSpeed, 0.5, 2.5);
    }
    if (typeof patch.defaultQuality === 'string') {
      updatePayload.defaultQuality = patch.defaultQuality.slice(0, 20) || 'Auto';
    }
    if (typeof patch.wifiOnlyDownloads === 'boolean') {
      updatePayload.wifiOnlyDownloads = patch.wifiOnlyDownloads;
    }
    const tgSources = normalizeTelegramSourcePrefs(patch.telegramSources);
    if (tgSources) {
      updatePayload.telegramSources = tgSources;
    }
    if (Array.isArray(patch.seriesOverrides)) {
      updatePayload.seriesOverrides = normalizeSeriesOverrides(patch.seriesOverrides);
    }
    if (Array.isArray(patch.webSources)) {
      updatePayload.webSources = normalizeWebSources(patch.webSources);
    }
    await updateDoc(ref, updatePayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export function getUserAccountProviders(user: User | null): {
  hasPassword: boolean;
  hasGoogle: boolean;
} {
  if (!user) return { hasPassword: false, hasGoogle: false };
  const ids = new Set(user.providerData.map((p) => p.providerId));
  return {
    hasPassword: ids.has('password'),
    hasGoogle: ids.has('google.com'),
  };
}

export async function updateUserProfileInfo(
  user: User,
  displayName: string,
  photoUrl?: string
): Promise<{ displayName: string; photoUrl: string }> {
  const cleanName = displayName.trim().slice(0, 80) || 'Usuário';
  const cleanPhoto = safeUrl(photoUrl);
  await updateProfile(user, {
    displayName: cleanName,
    photoURL: /^https?:\/\//i.test(cleanPhoto) ? cleanPhoto.slice(0, 500) : '',
  });
  const path = `users/${user.uid}`;
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, {
        displayName: cleanName,
        photoUrl: cleanPhoto,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ownerId: user.uid,
        displayName: cleanName,
        photoUrl: cleanPhoto,
        theme: DEFAULT_PREFERENCES.theme,
      accentColor: DEFAULT_PREFERENCES.accentColor,
        autoNextEpisode: DEFAULT_PREFERENCES.autoNextEpisode,
        defaultSpeed: DEFAULT_PREFERENCES.defaultSpeed,
        defaultQuality: DEFAULT_PREFERENCES.defaultQuality,
        wifiOnlyDownloads: DEFAULT_PREFERENCES.wifiOnlyDownloads,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
  return { displayName: cleanName, photoUrl: cleanPhoto };
}

export async function setOrUpdateAccountPassword(
  user: User,
  newPassword: string,
  currentPassword?: string
): Promise<{ ok: boolean; error?: string; mode?: 'linked' | 'updated' }> {
  if (newPassword.length < 6) {
    return { ok: false, error: 'A senha precisa ter pelo menos 6 caracteres.' };
  }
  const { hasPassword, hasGoogle } = getUserAccountProviders(user);
  try {
    if (!hasPassword && user.email) {
      const cred = EmailAuthProvider.credential(user.email, newPassword);
      try {
        await linkWithCredential(user, cred);
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code || '';
        if (code === 'auth/requires-recent-login' && hasGoogle) {
          await reauthenticateWithPopup(user, new GoogleAuthProvider());
          await linkWithCredential(user, cred);
        } else {
          throw err;
        }
      }
      return { ok: true, mode: 'linked' };
    }

    if (currentPassword && user.email) {
      const cred = EmailAuthProvider.credential(user.email, currentPassword);
      await reauthenticateWithCredential(user, cred);
    }

    try {
      await updatePassword(user, newPassword);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/requires-recent-login' && hasGoogle && !currentPassword) {
        await reauthenticateWithPopup(user, new GoogleAuthProvider());
        await updatePassword(user, newPassword);
      } else {
        throw err;
      }
    }
    return { ok: true, mode: 'updated' };
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
      return { ok: false, error: 'Senha atual incorreta.' };
    }
    if (code === 'auth/weak-password') {
      return { ok: false, error: 'Escolha uma senha mais forte (mínimo 6 caracteres).' };
    }
    if (code === 'auth/requires-recent-login') {
      return { ok: false, error: 'Informe sua senha atual ou entre novamente para continuar.' };
    }
    if (code === 'auth/popup-closed-by-user') {
      return { ok: false, error: 'Confirmação cancelada.' };
    }
    return { ok: false, error: 'Não foi possível atualizar a senha.' };
  }
}

export interface StoredEncryptedTelegram {
  encryptedSession: string;
  phoneMasked: string;
  accountName: string;
  username: string;
  connectedAt?: string;
}

export async function getEncryptedTelegramFromCloud(user: User): Promise<StoredEncryptedTelegram | null> {
  if (user.isAnonymous) return null;
  try {
    const snap = await getDoc(doc(db, 'users', user.uid, 'private', 'telegram'));
    if (!snap.exists()) return null;
    const d = snap.data();
    if (typeof d.encryptedSession !== 'string' || !d.encryptedSession.startsWith('v1:')) return null;
    return {
      encryptedSession: d.encryptedSession,
      phoneMasked: String(d.phoneMasked || ''),
      accountName: String(d.accountName || ''),
      username: String(d.username || ''),
      connectedAt: d.connectedAt?.toDate ? d.connectedAt.toDate().toISOString() : undefined,
    };
  } catch {
    return null;
  }
}

export async function saveEncryptedTelegramToCloud(user: User, data: StoredEncryptedTelegram): Promise<void> {
  if (user.isAnonymous) return;
  const path = `users/${user.uid}/private/telegram`;
  try {
    const ref = doc(db, 'users', user.uid, 'private', 'telegram');
    await setDoc(ref, {
      ownerId: user.uid,
      encryptedSession: data.encryptedSession.slice(0, 8192),
      phoneMasked: data.phoneMasked.slice(0, 32),
      accountName: data.accountName.slice(0, 100),
      username: data.username.slice(0, 64),
      connectedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteEncryptedTelegramFromCloud(user: User): Promise<void> {
  if (user.isAnonymous) return;
  const path = `users/${user.uid}/private/telegram`;
  try {
    await deleteDoc(doc(db, 'users', user.uid, 'private', 'telegram'));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// Conexões vinculadas à conta (Drive/Docs e navegador interno): blob
// cifrado pelo servidor em users/{uid}/private/{googleWorkspace,browser}.
// Sobrevive a sair do app, deslogar/logar e reinstalar; só o botão
// Desconectar apaga. Falha de rede nunca apaga o documento.
export type PrivateConnectionKind = 'googleWorkspace' | 'browser';
const PRIVATE_BLOB_MAX: Record<PrivateConnectionKind, number> = {
  googleWorkspace: 8192,
  browser: 900000,
};

export async function getEncryptedConnectionFromCloud(
  user: User,
  kind: PrivateConnectionKind,
): Promise<string | null> {
  if (user.isAnonymous) return null;
  try {
    const snap = await getDoc(doc(db, 'users', user.uid, 'private', kind));
    if (!snap.exists()) return null;
    const blob = snap.data().encryptedSession;
    return typeof blob === 'string' && blob.startsWith('v1:')
      && blob.length <= PRIVATE_BLOB_MAX[kind] ? blob : null;
  } catch {
    return null;
  }
}

export async function saveEncryptedConnectionToCloud(
  user: User,
  kind: PrivateConnectionKind,
  encryptedSession: string,
): Promise<void> {
  if (user.isAnonymous || !encryptedSession.startsWith('v1:')
    || encryptedSession.length > PRIVATE_BLOB_MAX[kind]) return;
  const ref = doc(db, 'users', user.uid, 'private', kind);
  const existing = await getDoc(ref).catch(() => null);
  await setDoc(ref, {
    ownerId: user.uid,
    encryptedSession,
    connectedAt: existing?.exists() ? existing.data().connectedAt : serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
}

export async function deleteEncryptedConnectionFromCloud(
  user: User,
  kind: PrivateConnectionKind,
): Promise<void> {
  if (user.isAnonymous) return;
  await deleteDoc(doc(db, 'users', user.uid, 'private', kind));
}


// Favorito/lista de serie guarda a serie inteira: nome, capa, identidade e
// todos os episodios. Assim apagar o app e entrar de novo nao transforma a
// serie num episodio solto com o nome original.
function cleanText(raw: unknown, max: number): string {
  return typeof raw === 'string' ? raw.slice(0, max) : '';
}
function cleanOptionalNumber(raw: unknown, min: number, max: number): number | undefined {
  const value = Number(raw || 0);
  return Number.isFinite(value) && value > 0 ? clamp(Math.round(value), min, max) : undefined;
}
function serializeSavedEpisode(item: VideoItem, parentPoster = ''): Record<string, unknown> {
  const posterUrl = safeUrl(item.posterUrl);
  return {
    videoKey: sanitizeId(item.videoKey),
    source: item.source,
    title: (item.title || 'Vídeo').slice(0, 200),
    rawTitle: (item.rawTitle || '').slice(0, 300),
    channelId: (item.channelId || '').slice(0, 80),
    channelName: (item.channelName || '').slice(0, 120),
    channelPhotoUrl: safeUrl(item.channelPhotoUrl),
    // Nao repete capa da galeria em cada episodio; ela fica no card da serie.
    posterUrl: posterUrl.startsWith('data:image/') && posterUrl === parentPoster ? '' : posterUrl,
    streamUrl: safeUrl(item.streamUrl),
    duration: clamp(Math.round(item.duration || 0), 0, 86400),
    sizeBytes: clamp(Math.round(item.sizeBytes || 0), 0, 100000000000),
    year: (item.year || '').slice(0, 12),
    date: clamp(Math.round(item.date || 0), 0, 4102444800),
    mimeType: (item.mimeType || '').slice(0, 80),
    messageId: clamp(Math.round(item.messageId || 0), 0, 1000000000),
    telegramKind: item.telegramKind || '',
    audioType: item.audioType || '',
    seriesTitle: (item.seriesTitle || '').slice(0, 200),
    seriesKey: (item.seriesKey || '').slice(0, 140),
    seasonNumber: clamp(Math.round(item.seasonNumber || 0), 0, 1000),
    episodeNumber: clamp(Math.round(item.episodeNumber || 0), 0, 100000),
    episodeTitle: (item.episodeTitle || '').slice(0, 200),
    folderName: (item.folderName || '').slice(0, 200),
    posterIsCustom: Boolean(item.posterIsCustom),
    posterSearchTitle: (item.posterSearchTitle || '').slice(0, 200),
    catalogKind: item.catalogKind || '',
    catalogOnly: Boolean(item.catalogOnly),
    trailerUrl: safeUrl(item.trailerUrl),
    overview: (item.overview || '').slice(0, 600),
    genre: (item.genre || '').slice(0, 80),
    kindOverride: item.kindOverride || '',
    catalogKey: (item.catalogKey || '').slice(0, 160),
    hasSource: Boolean(item.hasSource || item.linkedSource),
    titleIsCustom: Boolean(item.titleIsCustom),
    youtubeVideoId: item.youtubeVideoId || '',
    youtubeUrl: safeUrl(item.youtubeUrl),
  };
}
function serializeSavedAlternatives(item: VideoItem): Record<string, unknown>[] {
  return (item.alternatives || []).slice(0, 50).map((alt) => ({
    videoKey: sanitizeId(alt.videoKey),
    source: alt.source,
    channelId: (alt.channelId || '').slice(0, 80),
    channelName: (alt.channelName || '').slice(0, 120),
    channelPhotoUrl: safeUrl(alt.channelPhotoUrl),
    posterUrl: safeUrl(alt.posterUrl),
    streamUrl: safeUrl(alt.streamUrl),
    duration: clamp(Math.round(alt.duration || 0), 0, 86400),
    sizeBytes: clamp(Math.round(alt.sizeBytes || 0), 0, 100000000000),
    telegramKind: alt.telegramKind || '',
    audioType: alt.audioType || '',
    youtubeVideoId: alt.youtubeVideoId || '',
    youtubeUrl: safeUrl(alt.youtubeUrl),
  }));
}
function serializeSavedItem(item: VideoItem): Record<string, unknown> {
  const posterUrl = safeUrl(item.posterUrl);
  const linked = item.linkedSource;
  return {
    ...serializeSavedEpisode(item, posterUrl),
    posterUrl,
    episodes: (item.episodes || []).slice(0, 1000).map((episode) => serializeSavedEpisode(episode, posterUrl)),
    alternatives: serializeSavedAlternatives(item),
    // Fonte vinculada guardada junto da obra. Episodios nao repetem aqui:
    // sao os mesmos do card e voltam para a fonte ao ler da conta.
    linkedSource: linked ? {
      ...serializeSavedEpisode(linked, posterUrl),
      posterUrl: safeUrl(linked.posterUrl),
      episodes: [],
      alternatives: serializeSavedAlternatives(linked),
    } : {},
  };
}
function deserializeSavedEpisode(raw: unknown, parent?: Record<string, unknown>): VideoItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  const videoKey = cleanText(data.videoKey, 128);
  if (!videoKey) return null;
  const posterUrl = safeUrl(cleanText(data.posterUrl, 260000));
  const parentPoster = parent ? safeUrl(cleanText(parent.posterUrl, 260000)) : '';
  const telegramKind = cleanText(data.telegramKind, 20);
  const audioType = cleanText(data.audioType, 20);
  return {
    videoKey,
    source: normalizeVideoSource(data.source),
    title: data.titleIsCustom === true ? (cleanText(data.title, 200) || 'Vídeo') : cleanSavedTitle(cleanText(data.title, 200) || 'Vídeo', cleanText(data.rawTitle, 300) || cleanText(data.folderName, 200)),
    rawTitle: cleanText(data.rawTitle, 300) || undefined,
    channelId: cleanText(data.channelId, 80),
    channelName: cleanText(data.channelName, 120),
    channelPhotoUrl: safeUrl(cleanText(data.channelPhotoUrl, 1000)) || undefined,
    posterUrl: posterUrl || (parent?.posterIsCustom === true ? parentPoster : ''),
    streamUrl: safeUrl(cleanText(data.streamUrl, 1000)),
    duration: clamp(Math.round(Number(data.duration || 0)), 0, 86400),
    sizeBytes: clamp(Math.round(Number(data.sizeBytes || 0)), 0, 100000000000),
    year: cleanText(data.year, 12),
    date: cleanOptionalNumber(data.date, 0, 4102444800),
    mimeType: cleanText(data.mimeType, 80) || undefined,
    messageId: cleanOptionalNumber(data.messageId, 0, 1000000000),
    telegramKind: telegramKind === 'channel' || telegramKind === 'group' || telegramKind === 'saved' ? telegramKind : undefined,
    audioType: audioType === 'Dublado' || audioType === 'Legendado' ? audioType : undefined,
    seriesTitle: cleanText(data.seriesTitle, 200) ? (data.titleIsCustom === true ? cleanText(data.seriesTitle, 200) : cleanSavedTitle(cleanText(data.seriesTitle, 200), cleanText(data.folderName, 200) || cleanText(data.rawTitle, 300))) : undefined,
    seriesKey: cleanText(data.seriesKey, 140) || undefined,
    seasonNumber: cleanOptionalNumber(data.seasonNumber, 1, 1000),
    episodeNumber: cleanOptionalNumber(data.episodeNumber, 1, 100000),
    episodeTitle: cleanText(data.episodeTitle, 200) || undefined,
    folderName: cleanText(data.folderName, 200) || undefined,
    posterIsCustom: data.posterIsCustom === true || (!posterUrl && parent?.posterIsCustom === true),
    posterSearchTitle: cleanWorkTitle(cleanText(data.posterSearchTitle, 200)) || undefined,
    catalogKind: data.catalogKind === 'movie' || data.catalogKind === 'series' ? data.catalogKind : undefined,
    catalogOnly: data.catalogOnly === true || undefined,
    trailerUrl: safeUrl(cleanText(data.trailerUrl, 1000)) || undefined,
    overview: cleanPtOverview(cleanText(data.overview, 600), cleanText(data.title, 200), cleanText(data.rawTitle, 300) || cleanText(data.posterSearchTitle, 200)) || undefined,
    genre: cleanText(data.genre, 80) || undefined,
    kindOverride: data.kindOverride === 'movie' || data.kindOverride === 'series' ? data.kindOverride : undefined,
    catalogKey: cleanText(data.catalogKey, 160) || undefined,
    hasSource: data.hasSource === true || undefined,
    titleIsCustom: data.titleIsCustom === true || undefined,
    youtubeVideoId: /^[A-Za-z0-9_-]{11}$/.test(cleanText(data.youtubeVideoId, 20)) ? cleanText(data.youtubeVideoId, 20) : undefined,
    youtubeUrl: safeUrl(cleanText(data.youtubeUrl, 200)) || undefined,
  };
}
function deserializeSavedAlternatives(raw: unknown): VideoItem['alternatives'] {
  if (!Array.isArray(raw)) return undefined;
  const alternatives: NonNullable<VideoItem['alternatives']> = raw.slice(0, 50).flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const data = entry as Record<string, unknown>;
    const videoKey = cleanText(data.videoKey, 128);
    if (!videoKey) return [];
    const telegramKind = cleanText(data.telegramKind, 20);
    const audioType = cleanText(data.audioType, 20);
    return [{
      videoKey,
      source: normalizeVideoSource(data.source),
      channelId: cleanText(data.channelId, 80),
      channelName: cleanText(data.channelName, 120),
      channelPhotoUrl: safeUrl(cleanText(data.channelPhotoUrl, 1000)) || undefined,
      posterUrl: safeUrl(cleanText(data.posterUrl, 260000)),
      streamUrl: safeUrl(cleanText(data.streamUrl, 1000)),
      duration: clamp(Math.round(Number(data.duration || 0)), 0, 86400),
      sizeBytes: clamp(Math.round(Number(data.sizeBytes || 0)), 0, 100000000000),
      telegramKind: telegramKind === 'channel' || telegramKind === 'group' || telegramKind === 'saved' ? telegramKind : undefined,
      audioType: audioType === 'Dublado' || audioType === 'Legendado' ? audioType : undefined,
      youtubeVideoId: /^[A-Za-z0-9_-]{11}$/.test(cleanText(data.youtubeVideoId, 20)) ? cleanText(data.youtubeVideoId, 20) : undefined,
      youtubeUrl: safeUrl(cleanText(data.youtubeUrl, 200)) || undefined,
    }];
  });
  return alternatives.length ? alternatives : undefined;
}
function deserializeSavedItem(raw: unknown): VideoItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  const item = deserializeSavedEpisode(data);
  if (!item) return null;
  const episodes = Array.isArray(data.episodes)
    ? data.episodes.slice(0, 1000).map((episode) => deserializeSavedEpisode(episode, data)).filter((episode): episode is VideoItem => Boolean(episode))
    : [];
  const linkedRaw = data.linkedSource && typeof data.linkedSource === 'object'
    ? data.linkedSource as Record<string, unknown>
    : null;
  const linkedBase = linkedRaw ? deserializeSavedEpisode(linkedRaw, data) : null;
  const linkedSource = linkedBase ? {
    ...linkedBase,
    episodes: episodes.length ? episodes : undefined,
    alternatives: deserializeSavedAlternatives(linkedRaw?.alternatives),
  } : undefined;
  return {
    ...item,
    ...(episodes.length ? { episodes } : {}),
    alternatives: deserializeSavedAlternatives(data.alternatives),
    ...(linkedSource ? { linkedSource, hasSource: true } : {}),
  };
}

export async function listFavoritesFromCloud(uid: string): Promise<VideoItem[]> {
  const path = `users/${uid}/favorites`;
  try {
    const q = query(collection(db, 'users', uid, 'favorites'), where('ownerId', '==', uid), limit(100));
    const snap = await getDocs(q);
    return snap.docs
      .map((d): VideoItem | null => {
        const data = d.data();
        const item = deserializeSavedItem(data);
        return item ? { ...item, date: item.date || (data.addedAt?.toMillis ? Math.floor(data.addedAt.toMillis() / 1000) : 0) } : null;
      })
      .filter((item): item is VideoItem => Boolean(item));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function addFavoriteToCloud(uid: string, item: VideoItem): Promise<void> {
  const key = sanitizeId(item.videoKey);
  const path = `users/${uid}/favorites/${key}`;
  try {
    const ref = doc(db, 'users', uid, 'favorites', key);
    const existing = await getDoc(ref);
    const payload = { ...serializeSavedItem(item), videoKey: key };
    if (existing.exists()) {
      await updateDoc(ref, payload);
    } else {
      await setDoc(ref, { ownerId: uid, ...payload, addedAt: serverTimestamp() });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function removeFavoriteFromCloud(uid: string, videoKey: string): Promise<void> {
  const key = sanitizeId(videoKey);
  const path = `users/${uid}/favorites/${key}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'favorites', key));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listProgressFromCloud(uid: string): Promise<WatchProgress[]> {
  const path = `users/${uid}/progress`;
  try {
    const q = query(collection(db, 'users', uid, 'progress'), where('ownerId', '==', uid), limit(120));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          videoKey: String(data.videoKey),
          source: normalizeVideoSource(data.source),
          title: String(data.title || 'Vídeo'),
          channelId: String(data.channelId || ''),
          channelName: String(data.channelName || ''),
          posterUrl: String(data.posterUrl || ''),
          streamUrl: String(data.streamUrl || ''),
          positionSec: Number(data.positionSec || 0),
          durationSec: Number(data.durationSec || 0),
          completed: Boolean(data.completed),
          year: String(data.year || ''),
          seriesTitle: String(data.seriesTitle || '') || undefined,
          seasonNumber: Number(data.seasonNumber || 0) || undefined,
          episodeNumber: Number(data.episodeNumber || 0) || undefined,
          updatedAt: data.updatedAt?.toMillis ? data.updatedAt.toMillis() : Date.now(),
        };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveProgressToCloud(uid: string, item: VideoItem, positionSec: number, durationSec: number): Promise<void> {
  const key = sanitizeId(item.videoKey);
  const path = `users/${uid}/progress/${key}`;
  const safeDur = clamp(Math.round(durationSec || item.duration || 0), 0, 86400);
  const safePos = clamp(Math.round(positionSec || 0), 0, Math.max(safeDur, 86400));
  const completed = safeDur > 0 && safePos / safeDur >= 0.9;
  try {
    const ref = doc(db, 'users', uid, 'progress', key);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, {
        title: episodeDisplayTitle(item).slice(0, 200) || 'Vídeo',
        seriesTitle: (item.seriesTitle || '').slice(0, 200),
        seasonNumber: clamp(Math.round(item.seasonNumber || 0), 0, 1000),
        episodeNumber: clamp(Math.round(item.episodeNumber || 0), 0, 100000),
        channelId: (item.channelId || '').slice(0, 80),
        channelName: (item.channelName || '').slice(0, 120),
        posterUrl: safeUrl(item.posterUrl),
        streamUrl: safeUrl(item.streamUrl),
        positionSec: safePos,
        durationSec: safeDur,
        completed,
        year: (item.year || '').slice(0, 12),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ownerId: uid,
        videoKey: key,
        source: item.source,
        title: episodeDisplayTitle(item).slice(0, 200) || 'Vídeo',
        seriesTitle: (item.seriesTitle || '').slice(0, 200),
        seasonNumber: clamp(Math.round(item.seasonNumber || 0), 0, 1000),
        episodeNumber: clamp(Math.round(item.episodeNumber || 0), 0, 100000),
        channelId: (item.channelId || '').slice(0, 80),
        channelName: (item.channelName || '').slice(0, 120),
        posterUrl: safeUrl(item.posterUrl),
        streamUrl: safeUrl(item.streamUrl),
        positionSec: safePos,
        durationSec: safeDur,
        completed,
        year: (item.year || '').slice(0, 12),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function removeProgressFromCloud(uid: string, videoKey: string): Promise<void> {
  const key = sanitizeId(videoKey);
  const path = `users/${uid}/progress/${key}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'progress', key));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function clearAllProgressFromCloud(uid: string, keys: string[]): Promise<void> {
  await Promise.all(keys.map((k) => removeProgressFromCloud(uid, k)));
}

// Custom User Lists
export async function loadListsFromCloud(uid: string): Promise<UserWatchList[]> {
  const path = `users/${uid}/lists`;
  try {
    const q = query(collection(db, 'users', uid, 'lists'), where('ownerId', '==', uid), limit(30));
    const snap = await getDocs(q);
    const lists = await Promise.all(
      snap.docs.map(async (d) => {
        const data = d.data();
        const listId = String(data.listId);
        const itemsQuery = query(
          collection(db, 'users', uid, 'lists', listId, 'items'),
          where('ownerId', '==', uid),
          limit(60)
        );
        const itemsSnap = await getDocs(itemsQuery);
        const items: VideoItem[] = itemsSnap.docs
          .map((itemDoc) => deserializeSavedItem(itemDoc.data()))
          .filter((item): item is VideoItem => Boolean(item));
        return {
          listId,
          name: String(data.name || 'Lista'),
          items,
        };
      })
    );
    return lists;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createListInCloud(uid: string, name: string): Promise<UserWatchList> {
  const listId = sanitizeId(`lst_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  const cleanName = name.trim().slice(0, 80) || 'Minha lista';
  const path = `users/${uid}/lists/${listId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'lists', listId), {
      ownerId: uid,
      listId,
      name: cleanName,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { listId, name: cleanName, items: [] };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteListInCloud(uid: string, listId: string, itemKeys: string[]): Promise<void> {
  const safeListId = sanitizeId(listId);
  const path = `users/${uid}/lists/${safeListId}`;
  try {
    await Promise.all(
      itemKeys.map((k) => deleteDoc(doc(db, 'users', uid, 'lists', safeListId, 'items', sanitizeId(k))))
    );
    await deleteDoc(doc(db, 'users', uid, 'lists', safeListId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function addVideoToListInCloud(uid: string, listId: string, item: VideoItem): Promise<void> {
  const safeListId = sanitizeId(listId);
  const key = sanitizeId(item.videoKey);
  const path = `users/${uid}/lists/${safeListId}/items/${key}`;
  try {
    const ref = doc(db, 'users', uid, 'lists', safeListId, 'items', key);
    const existing = await getDoc(ref);
    const payload = { ...serializeSavedItem(item), videoKey: key };
    if (existing.exists()) {
      await updateDoc(ref, payload);
    } else {
      await setDoc(ref, { ownerId: uid, listId: safeListId, ...payload, addedAt: serverTimestamp() });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function removeVideoFromListInCloud(uid: string, listId: string, videoKey: string): Promise<void> {
  const safeListId = sanitizeId(listId);
  const key = sanitizeId(videoKey);
  const path = `users/${uid}/lists/${safeListId}/items/${key}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'lists', safeListId, 'items', key));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// Star Ratings (1..5)
export async function loadRatingsFromCloud(uid: string): Promise<Record<string, UserRatingRecord>> {
  const path = `users/${uid}/ratings`;
  try {
    const q = query(collection(db, 'users', uid, 'ratings'), where('ownerId', '==', uid), limit(200));
    const snap = await getDocs(q);
    const map: Record<string, UserRatingRecord> = {};
    for (const d of snap.docs) {
      const data = d.data();
      const ratingKey = String(data.ratingKey);
      map[ratingKey] = {
        ratingKey,
        title: String(data.title || ''),
        stars: clamp(Number(data.stars || 0), 1, 5),
        comment: typeof data.comment === 'string' ? data.comment : undefined,
      };
    }
    return map;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveRatingToCloud(uid: string, ratingKey: string, title: string, stars: number, comment = ''): Promise<void> {
  const key = sanitizeId(ratingKey);
  const path = `users/${uid}/ratings/${key}`;
  const cleanStars = clamp(Math.round(stars), 1, 5);
  try {
    await setDoc(doc(db, 'users', uid, 'ratings', key), {
      ownerId: uid,
      ratingKey: key,
      title: (title || 'Vídeo').slice(0, 200),
      stars: cleanStars,
      comment: (comment || '').trim().slice(0, 1000),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function removeRatingFromCloud(uid: string, ratingKey: string): Promise<void> {
  const key = sanitizeId(ratingKey);
  const path = `users/${uid}/ratings/${key}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'ratings', key));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
