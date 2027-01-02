import type { Request, Response } from 'express';
import { Readable } from 'stream';
import { isDriveId } from './drive.js';
import { issueInternalDriveToken } from './auth.js';
import { streamFfmpegWithRetry } from './ffmpegRetry.js';
import crypto from 'crypto';
import { decryptSessionFor, encryptSessionFor, isEncryptionConfigured } from './crypto.js';

interface StoredToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
}

export const GOOGLE_WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/drive.activity',
  'https://www.googleapis.com/auth/drive.activity.readonly',
  'https://www.googleapis.com/auth/drive.appdata',
  'https://www.googleapis.com/auth/drive.apps.readonly',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.install',
  'https://www.googleapis.com/auth/drive.meet.readonly',
  'https://www.googleapis.com/auth/drive.metadata',
  'https://www.googleapis.com/auth/drive.metadata.readonly',
  'https://www.googleapis.com/auth/drive.photos.readonly',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.scripts',
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/documents.readonly',
] as const;

function oauthClient(): { id: string; secret: string } | null {
  const id = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const secret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  return id && secret ? { id, secret } : null;
}

export function isGoogleOAuthConfigured(): boolean {
  return Boolean(oauthClient() && isEncryptionConfigured());
}

// Strict in-memory per-user cache of short-lived Google OAuth access tokens.
// Never persisted to disk, never logged, never returned to clients.
const userTokens = new Map<string, StoredToken>();
const TOKEN_TTL_MS = 55 * 60 * 1000;
const MAX_TOKENS = 500;

function pruneExpired(): void {
  const now = Date.now();
  for (const [uid, entry] of userTokens) {
    // Access vencido com refresh NÃO é desconexão: apagar aqui matava
    // a conexão vinculada à conta na próxima sincronização.
    if (entry.expiresAt <= now && !entry.refreshToken) userTokens.delete(uid);
  }
  while (userTokens.size > MAX_TOKENS) {
    const oldest = userTokens.keys().next().value;
    if (!oldest) break;
    userTokens.delete(oldest);
  }
}

export function setUserGoogleToken(uid: string, token: string): boolean {
  const clean = String(token || '').trim();
  if (!clean || clean.length < 20 || clean.length > 4096 || /\s/.test(clean)) {
    return false;
  }
  pruneExpired();
  const prev = userTokens.get(uid);
  userTokens.set(uid, {
    accessToken: clean,
    refreshToken: prev?.refreshToken,
    expiresAt: Date.now() + TOKEN_TTL_MS,
  });
  return true;
}

// Blob cifrado vinculado à conta: cliente guarda em
// users/{uid}/private/googleWorkspace e devolve ao logar em qualquer
// aparelho/reinstalação. Token em claro nunca sai daqui além do access
// token curto para o próprio dono usar Drive/Docs.
export function hasGoogleRefreshToken(uid: string): boolean {
  return Boolean(userTokens.get(uid)?.refreshToken);
}

export function exportEncryptedGoogle(uid: string): string | null {
  const entry = userTokens.get(uid);
  if (!entry || !isEncryptionConfigured()) return null;
  if (!entry.refreshToken && entry.expiresAt <= Date.now()) return null;
  return encryptSessionFor('googleWorkspace', JSON.stringify(entry), uid);
}

const refreshInFlight = new Map<string, Promise<StoredToken | null>>();

function refreshAccessToken(uid: string, entry: StoredToken): Promise<StoredToken | null> {
  const existing = refreshInFlight.get(uid);
  if (existing) return existing;
  const promise = refreshAccessTokenFresh(uid, entry)
    .finally(() => refreshInFlight.delete(uid));
  refreshInFlight.set(uid, promise);
  return promise;
}

async function refreshAccessTokenFresh(uid: string, entry: StoredToken): Promise<StoredToken | null> {
  const client = oauthClient();
  if (!client || !entry.refreshToken) return null;
  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: client.id,
        client_secret: client.secret,
        refresh_token: entry.refreshToken,
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) return null;
    const next: StoredToken = {
      accessToken: data.access_token,
      refreshToken: entry.refreshToken,
      expiresAt: Date.now() + Math.max(60, Number(data.expires_in || 3600) - 120) * 1000,
    };
    userTokens.set(uid, next);
    return next;
  } catch {
    return null;
  }
}

export async function importEncryptedGoogle(
  uid: string,
  envelope: string,
): Promise<{ accessToken: string; encryptedSession: string; hasRefreshToken: boolean } | null> {
  if (!envelope || envelope.length > 8192 || !isEncryptionConfigured()) return null;
  let entry: StoredToken;
  try {
    entry = JSON.parse(decryptSessionFor('googleWorkspace', envelope, uid)) as StoredToken;
  } catch {
    return null;
  }
  if (!entry || typeof entry.accessToken !== 'string') return null;
  let current: StoredToken | null = entry.expiresAt > Date.now() + 30000 ? entry : null;
  if (!current) current = await refreshAccessToken(uid, entry);
  if (!current) return null;
  userTokens.set(uid, current);
  const blob = exportEncryptedGoogle(uid);
  return blob ? {
    accessToken: current.accessToken,
    encryptedSession: blob,
    hasRefreshToken: Boolean(current.refreshToken),
  } : null;
}

// Só diz se o blob salvo tem refresh/vencimento, sem devolver token:
// blob antigo só com access vencido não pode bloquear um login novo.
export function inspectEncryptedGoogle(
  uid: string,
  envelope: string,
): { hasRefreshToken: boolean; expiresAt: number } | null {
  if (!envelope || envelope.length > 8192 || !isEncryptionConfigured()) return null;
  try {
    const entry = JSON.parse(decryptSessionFor('googleWorkspace', envelope, uid)) as StoredToken;
    if (!entry || typeof entry.accessToken !== 'string') return null;
    return {
      hasRefreshToken: Boolean(entry.refreshToken),
      expiresAt: Number(entry.expiresAt || 0),
    };
  } catch {
    return null;
  }
}

export async function revokeUserGoogle(uid: string): Promise<void> {
  const entry = userTokens.get(uid);
  userTokens.delete(uid);
  const token = entry?.refreshToken || entry?.accessToken;
  if (!token) return;
  try {
    await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(8000),
    });
  } catch { /* desconectar local já vale */ }
}

// Fluxo OAuth no servidor (access_type=offline): é o único jeito de ter
// refresh token e a conexão sobreviver além de ~1h do access token.
const pendingGoogle = new Map<string, {
  blob: string; accessToken: string; hasRefreshToken: boolean; at: number;
}>();

function stateKey(): Buffer {
  return crypto.createHash('sha256')
    .update(process.env.TELEGRAM_SESSION_ENCRYPTION_KEY || '', 'utf8').digest();
}

export function buildGoogleOAuthUrl(uid: string, redirectUri: string): string | null {
  const client = oauthClient();
  if (!client || !isEncryptionConfigured()) return null;
  const payload = Buffer.from(JSON.stringify({ uid, exp: Date.now() + 10 * 60 * 1000 }), 'utf8')
    .toString('base64url');
  const sig = crypto.createHmac('sha256', stateKey()).update(payload).digest('base64url');
  const params = new URLSearchParams({
    client_id: client.id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GOOGLE_WORKSPACE_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent select_account',
    include_granted_scopes: 'true',
    state: `${payload}.${sig}`,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export async function handleGoogleOAuthCallback(
  code: string,
  state: string,
  redirectUri: string,
): Promise<boolean> {
  const client = oauthClient();
  if (!client || !code || !state) return false;
  const [payload, sig] = state.split('.');
  if (!payload || !sig) return false;
  const expected = crypto.createHmac('sha256', stateKey()).update(payload).digest('base64url');
  if (sig.length !== expected.length
    || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
  let uid = '';
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as
      { uid?: string; exp?: number };
    if (!parsed.uid || !parsed.exp || parsed.exp < Date.now()) return false;
    uid = parsed.uid;
  } catch {
    return false;
  }
  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: client.id,
        client_secret: client.secret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as {
      access_token?: string; refresh_token?: string; expires_in?: number;
    };
    if (!data.access_token) return false;
    const prev = userTokens.get(uid);
    userTokens.set(uid, {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || prev?.refreshToken,
      expiresAt: Date.now() + Math.max(60, Number(data.expires_in || 3600) - 120) * 1000,
    });
    const blob = exportEncryptedGoogle(uid);
    if (!blob) return false;
    pendingGoogle.set(uid, {
      blob,
      accessToken: data.access_token,
      hasRefreshToken: Boolean(data.refresh_token || prev?.refreshToken),
      at: Date.now(),
    });
    return true;
  } catch {
    return false;
  }
}

export function takePendingGoogle(uid: string):
  { encryptedSession: string; accessToken: string; hasRefreshToken: boolean } | null {
  const pending = pendingGoogle.get(uid);
  if (!pending) return null;
  pendingGoogle.delete(uid);
  if (Date.now() - pending.at > 10 * 60 * 1000) return null;
  return {
    encryptedSession: pending.blob,
    accessToken: pending.accessToken,
    hasRefreshToken: pending.hasRefreshToken,
  };
}

export function clearUserGoogleToken(uid: string): void {
  // 401 do Google = access vencido, não desconexão: mantém refresh.
  const entry = userTokens.get(uid);
  if (!entry) return;
  if (entry.refreshToken) {
    entry.expiresAt = 0;
    void refreshAccessToken(uid, entry);
  } else {
    userTokens.delete(uid);
  }
}

export function getUserGoogleToken(uid: string): string | null {
  const entry = userTokens.get(uid);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    // Access vencido não desconecta: refresh (se houver) renova na
    // restauração; apagar aqui era o "volto e desconectou".
    if (entry.refreshToken) void refreshAccessToken(uid, entry);
    return null;
  }
  return entry.accessToken;
}

// Access vencido com refresh renova AQUI e espera: devolver 401 na
// hora fazia o player tentar de novo com o mesmo token morto.
export async function ensureUserGoogleToken(
  uid: string,
  forceRefresh = false,
): Promise<string | null> {
  const entry = userTokens.get(uid);
  if (!entry) return null;
  if (!forceRefresh && entry.expiresAt > Date.now() + 30_000) {
    return entry.accessToken;
  }
  if (!entry.refreshToken) {
    return entry.expiresAt > Date.now() ? entry.accessToken : null;
  }
  const next = await refreshAccessToken(uid, entry);
  return next?.accessToken || null;
}

// Timeout só até os cabeçalhos: AbortSignal.timeout no fetch inteiro
// aborta o corpo no meio do filme (30s e o vídeo morria).
async function fetchWithHeaderTimeout(
  url: string,
  headers: Record<string, string>,
  timeoutMs = 30_000,
): Promise<Awaited<ReturnType<typeof fetch>>> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { headers, redirect: 'follow', signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function hasUserGoogleConnection(uid: string): boolean {
  const entry = userTokens.get(uid);
  return Boolean(entry && (entry.refreshToken || entry.expiresAt > Date.now()));
}

function isTrustedGoogleImageUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return h === 'lh3.googleusercontent.com'
      || h.endsWith('.googleusercontent.com')
      || h === 'drive.google.com';
  } catch {
    return false;
  }
}

export async function proxyOAuthDrivePoster(req: Request, res: Response, uid: string, fileId: string): Promise<void> {
  if (!isDriveId(fileId)) {
    res.status(400).end();
    return;
  }
  let token = await ensureUserGoogleToken(uid);
  if (!token) {
    res.status(401).end();
    return;
  }
  try {
    const metaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=thumbnailLink&supportsAllDrives=true`;
    let metaRes = await fetchWithHeaderTimeout(metaUrl, { Authorization: `Bearer ${token}` }, 8000);
    if (metaRes.status === 401) {
      await metaRes.body?.cancel().catch(() => undefined);
      token = await ensureUserGoogleToken(uid, true);
      if (!token) {
        res.status(401).end();
        return;
      }
      metaRes = await fetchWithHeaderTimeout(metaUrl, { Authorization: `Bearer ${token}` }, 8000);
    }
    if (metaRes.status === 401) {
      clearUserGoogleToken(uid);
      res.status(401).end();
      return;
    }
    if (!metaRes.ok) {
      res.status(404).end();
      return;
    }
    const meta = (await metaRes.json()) as { thumbnailLink?: string };
    const thumbUrl = meta.thumbnailLink ? meta.thumbnailLink.replace(/=s\d+$/, '=s480') : '';
    if (!thumbUrl || !isTrustedGoogleImageUrl(thumbUrl)) {
      res.status(404).end();
      return;
    }
    const imgRes = await fetch(thumbUrl, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    });
    const contentType = imgRes.headers.get('content-type') || '';
    if (!imgRes.ok || !contentType.startsWith('image/')) {
      res.status(404).end();
      return;
    }
    const data = Buffer.from(await imgRes.arrayBuffer());
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(data);
    void req;
  } catch {
    if (!res.headersSent) res.status(502).end();
  }
}

export async function streamOAuthDriveVideo(req: Request, res: Response, uid: string, fileId: string): Promise<void> {
  if (!isDriveId(fileId)) {
    res.status(400).json({ error: 'Arquivo inválido.' });
    return;
  }
  let token = await ensureUserGoogleToken(uid);
  if (!token) {
    res.status(401).json({ error: 'Conecte sua conta Google.' });
    return;
  }

  const range = typeof req.headers.range === 'string' && req.headers.range.trim()
    ? req.headers.range.trim() : '';
  const mediaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
  const fetchMedia = (accessToken: string) => fetchWithHeaderTimeout(mediaUrl, {
    Authorization: `Bearer ${accessToken}`,
    ...(range ? { Range: range } : {}),
  });

  try {
    let upstream = await fetchMedia(token);
    if (upstream.status === 401) {
      await upstream.body?.cancel().catch(() => undefined);
      token = await ensureUserGoogleToken(uid, true);
      if (!token) {
        res.status(401).json({ error: 'Conexão com o Google expirada.' });
        return;
      }
      upstream = await fetchMedia(token);
    }
    if (upstream.status === 401) {
      clearUserGoogleToken(uid);
      res.status(401).json({ error: 'Conexão com o Google expirada.' });
      return;
    }
    if (!upstream.ok && upstream.status !== 206) {
      await upstream.body?.cancel().catch(() => undefined);
      res.status(upstream.status === 404 ? 404 : 502).json({ error: 'Vídeo do Google Drive indisponível.' });
      return;
    }
    const rawType = upstream.headers.get('content-type') || '';
    const contentType = rawType.startsWith('video/') ? rawType : 'video/mp4';

    res.status(upstream.status === 206 ? 206 : 200);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    for (const h of ['content-range', 'content-length']) {
      const value = upstream.headers.get(h);
      if (value) res.setHeader(h, value);
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Accel-Buffering', 'no');

    if (req.method === 'HEAD' || !upstream.body) {
      await upstream.body?.cancel().catch(() => undefined);
      res.end();
      return;
    }

    const body = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
    res.on('close', () => {
      if (!res.writableFinished) body.destroy();
    });
    body.on('error', () => {
      if (!res.writableEnded) res.end();
    });
    body.pipe(res);
  } catch {
    if (!res.headersSent) res.status(502).json({ error: 'Vídeo do Google Drive indisponível.' });
    else if (!res.writableEnded) res.end();
  }
}

export async function transcodeOAuthDriveVideo(
  req: Request,
  res: Response,
  uid: string,
  fileId: string,
  port: number,
): Promise<void> {
  if (!isDriveId(fileId)) {
    res.status(400).json({ error: 'Arquivo inválido.' });
    return;
  }
  if (!(await ensureUserGoogleToken(uid))) {
    res.status(401).json({ error: 'Conecte sua conta Google.' });
    return;
  }
  // Use loopback signed URL so the Google OAuth access token never appears in ffmpeg args.
  const it = issueInternalDriveToken(uid, fileId);
  const input = `http://127.0.0.1:${port}/internal/gdrive-raw/${encodeURIComponent(fileId)}?it=${encodeURIComponent(it)}`;
  const startSec = Math.max(0, Number.parseFloat(String(req.query.start || '0')) || 0);
  const args = [
    '-hide_banner', '-loglevel', 'error',
    '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5',
    '-analyzeduration', '500000', '-probesize', '500000',
    '-seekable', '1',
    ...(startSec > 0 ? ['-ss', startSec.toFixed(2)] : []),
    '-i', input,
    '-sn', '-map', '0:v:0', '-map', '0:a:0?',
    '-vf', "scale=w='min(1920,iw)':h=-2",
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency',
    '-crf', '20', '-pix_fmt', 'yuv420p', '-profile:v', 'main', '-level', '4.1',
    '-c:a', 'aac', '-ac', '2', '-b:a', '160k',
    '-avoid_negative_ts', 'make_zero',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '500000',
    '-f', 'mp4', 'pipe:1',
  ];
  streamFfmpegWithRetry(res, args);
}
