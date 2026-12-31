import { initializeApp } from 'firebase/app';
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  getAuth,
  linkWithCredential,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  sendPasswordResetEmail,
  signInAnonymously,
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
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { DEFAULT_TELEGRAM_SOURCES } from '../../shared/types';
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
} from '../../shared/types';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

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
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  return cred.user;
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
  await signOut(auth);
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  hiddenChannels: [],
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

export function normalizeSeriesOverrides(raw: unknown): SeriesOverride[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SeriesOverride[] = [];
  for (const entry of raw.slice(0, 60)) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const id = String(e.id || '').slice(0, 140);
    if (!id || seen.has(id)) continue;
    const title = typeof e.title === 'string' ? e.title.trim().slice(0, 90) : '';
    const posterUrl = safeUrl(typeof e.posterUrl === 'string' ? e.posterUrl : '');
    if (!title && !posterUrl) continue;
    seen.add(id);
    out.push({ id, ...(title ? { title } : {}), ...(posterUrl ? { posterUrl } : {}) });
  }
  return out;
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
      };
    }

    const displayName = (user.displayName || user.email?.split('@')[0] || 'Convidado').slice(0, 80);
    const photoUrl = user.photoURL && /^https?:\/\//i.test(user.photoURL) ? user.photoURL.slice(0, 500) : '';
    await setDoc(ref, {
      ownerId: user.uid,
      displayName,
      photoUrl,
      hiddenChannels: [],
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

export async function listFavoritesFromCloud(uid: string): Promise<VideoItem[]> {
  const path = `users/${uid}/favorites`;
  try {
    const q = query(collection(db, 'users', uid, 'favorites'), where('ownerId', '==', uid), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        videoKey: String(data.videoKey),
        source: normalizeVideoSource(data.source),
        title: String(data.title || 'Vídeo'),
        channelId: String(data.channelId || ''),
        channelName: String(data.channelName || ''),
        posterUrl: String(data.posterUrl || ''),
        streamUrl: String(data.streamUrl || ''),
        duration: Number(data.duration || 0),
        sizeBytes: Number(data.sizeBytes || 0),
        year: String(data.year || ''),
        date: data.addedAt?.toMillis ? Math.floor(data.addedAt.toMillis() / 1000) : 0,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function addFavoriteToCloud(uid: string, item: VideoItem): Promise<void> {
  const key = sanitizeId(item.videoKey);
  const path = `users/${uid}/favorites/${key}`;
  try {
    await setDoc(doc(db, 'users', uid, 'favorites', key), {
      ownerId: uid,
      videoKey: key,
      source: item.source,
      title: (item.title || 'Vídeo').slice(0, 200),
      channelId: (item.channelId || '').slice(0, 80),
      channelName: (item.channelName || '').slice(0, 120),
      posterUrl: safeUrl(item.posterUrl),
      streamUrl: safeUrl(item.streamUrl),
      duration: clamp(Math.round(item.duration || 0), 0, 86400),
      sizeBytes: clamp(Math.round(item.sizeBytes || 0), 0, 100000000000),
      year: (item.year || '').slice(0, 12),
      addedAt: serverTimestamp(),
    });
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
        title: (item.title || 'Vídeo').slice(0, 200),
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
        title: (item.title || 'Vídeo').slice(0, 200),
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
        const items: VideoItem[] = itemsSnap.docs.map((itemDoc) => {
          const it = itemDoc.data();
          return {
            videoKey: String(it.videoKey),
            source: normalizeVideoSource(it.source),
            title: String(it.title || 'Vídeo'),
            channelId: String(it.channelId || ''),
            channelName: String(it.channelName || ''),
            posterUrl: String(it.posterUrl || ''),
            streamUrl: String(it.streamUrl || ''),
            duration: Number(it.duration || 0),
            sizeBytes: 0,
            year: String(it.year || ''),
          };
        });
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
    await setDoc(doc(db, 'users', uid, 'lists', safeListId, 'items', key), {
      ownerId: uid,
      listId: safeListId,
      videoKey: key,
      source: item.source,
      title: (item.title || 'Vídeo').slice(0, 200),
      channelId: (item.channelId || '').slice(0, 80),
      channelName: (item.channelName || '').slice(0, 120),
      posterUrl: safeUrl(item.posterUrl),
      streamUrl: safeUrl(item.streamUrl),
      duration: clamp(Math.round(item.duration || 0), 0, 86400),
      year: (item.year || '').slice(0, 12),
      addedAt: serverTimestamp(),
    });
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
      };
    }
    return map;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveRatingToCloud(uid: string, ratingKey: string, title: string, stars: number): Promise<void> {
  const key = sanitizeId(ratingKey);
  const path = `users/${uid}/ratings/${key}`;
  const cleanStars = clamp(Math.round(stars), 1, 5);
  try {
    await setDoc(doc(db, 'users', uid, 'ratings', key), {
      ownerId: uid,
      ratingKey: key,
      title: (title || 'Vídeo').slice(0, 200),
      stars: cleanStars,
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
