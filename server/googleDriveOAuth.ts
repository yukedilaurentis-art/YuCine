import type { Request, Response } from 'express';
import { Readable } from 'stream';
import { isDriveId } from './drive.js';
import { issueInternalDriveToken } from './auth.js';
import { streamFfmpegWithRetry } from './ffmpegRetry.js';

interface StoredToken {
  accessToken: string;
  expiresAt: number;
}

// Strict in-memory per-user cache of short-lived Google OAuth access tokens.
// Never persisted to disk, never logged, never returned to clients.
const userTokens = new Map<string, StoredToken>();
const TOKEN_TTL_MS = 55 * 60 * 1000;
const MAX_TOKENS = 500;

function pruneExpired(): void {
  const now = Date.now();
  for (const [uid, entry] of userTokens) {
    if (entry.expiresAt <= now) userTokens.delete(uid);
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
  userTokens.set(uid, { accessToken: clean, expiresAt: Date.now() + TOKEN_TTL_MS });
  return true;
}

export function clearUserGoogleToken(uid: string): void {
  userTokens.delete(uid);
}

export function getUserGoogleToken(uid: string): string | null {
  const entry = userTokens.get(uid);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    userTokens.delete(uid);
    return null;
  }
  return entry.accessToken;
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
  const token = getUserGoogleToken(uid);
  if (!token) {
    res.status(401).end();
    return;
  }
  try {
    const metaRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=thumbnailLink&supportsAllDrives=true`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8000),
      }
    );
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
  const token = getUserGoogleToken(uid);
  if (!token) {
    res.status(401).json({ error: 'Conecte sua conta Google.' });
    return;
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  if (typeof req.headers.range === 'string' && req.headers.range.trim()) {
    headers.Range = req.headers.range.trim();
  }

  try {
    const upstream = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
      {
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(30000),
      }
    );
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
  if (!getUserGoogleToken(uid)) {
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
