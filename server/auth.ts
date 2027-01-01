import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

export interface AuthUser {
  uid: string;
  isAnonymous: boolean;
  email?: string;
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
}

const EPHEMERAL_MEDIA_SECRET = crypto
  .createHash('sha256')
  .update(process.env.MEDIA_TOKEN_SECRET || process.env.TELEGRAM_SESSION_ENCRYPTION_KEY || crypto.randomBytes(32))
  .digest();

let adminReady = false;

function ensureAdminInit() {
  if (adminReady) return;
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) return;
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { projectId?: string };
  if (!raw.projectId || raw.projectId === 'remixed-project-id') return;
  if (!getApps().length) {
    initializeApp({ projectId: raw.projectId });
  } else {
    getApp();
  }
  adminReady = true;
}

export function issueMediaToken(uid: string): string {
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 6; // 6 hours
  const payload = Buffer.from(JSON.stringify({ uid, exp }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', EPHEMERAL_MEDIA_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyMediaToken(token: string): string | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payload, sig] = parts;
    const expected = crypto.createHmac('sha256', EPHEMERAL_MEDIA_SECRET).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { uid?: string; exp?: number };
    if (!parsed.uid || !parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(parsed.uid)) return null;
    return parsed.uid;
  } catch {
    return null;
  }
}

export function issueInternalStreamToken(uid: string, channelId: string, messageId: number): string {
  const exp = Math.floor(Date.now() / 1000) + 60 * 30; // 30 minutes
  const payload = Buffer.from(JSON.stringify({ uid, channelId, messageId, exp, internal: true }), 'utf8').toString(
    'base64url'
  );
  const sig = crypto.createHmac('sha256', EPHEMERAL_MEDIA_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyInternalStreamToken(
  token: string
): { uid: string; channelId: string; messageId: number } | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payload, sig] = parts;
    const expected = crypto.createHmac('sha256', EPHEMERAL_MEDIA_SECRET).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      uid?: string;
      channelId?: string;
      messageId?: number;
      exp?: number;
      internal?: boolean;
    };
    if (!parsed.internal || !parsed.uid || !parsed.channelId || !parsed.messageId || !parsed.exp) return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return { uid: parsed.uid, channelId: parsed.channelId, messageId: parsed.messageId };
  } catch {
    return null;
  }
}

export function issueInternalDriveToken(uid: string, fileId: string): string {
  const exp = Math.floor(Date.now() / 1000) + 60 * 30; // 30 minutes
  const payload = Buffer.from(JSON.stringify({ uid, fileId, exp, internalDrive: true }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', EPHEMERAL_MEDIA_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyInternalDriveToken(token: string): { uid: string; fileId: string } | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payload, sig] = parts;
    const expected = crypto.createHmac('sha256', EPHEMERAL_MEDIA_SECRET).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      uid?: string;
      fileId?: string;
      exp?: number;
      internalDrive?: boolean;
    };
    if (!parsed.internalDrive || !parsed.uid || !parsed.fileId || !parsed.exp) return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return { uid: parsed.uid, fileId: parsed.fileId };
  } catch {
    return null;
  }
}

export async function requireFirebaseAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    ensureAdminInit();
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Sessão necessária.' });
      return;
    }
    const idToken = header.slice('Bearer '.length).trim();
    if (!idToken) {
      res.status(401).json({ error: 'Sessão necessária.' });
      return;
    }
    const decoded = await getAuth().verifyIdToken(idToken);
    const provider = decoded.firebase?.sign_in_provider;
    req.user = {
      uid: decoded.uid,
      isAnonymous: provider === 'anonymous',
      email: decoded.email,
    };
    next();
  } catch {
    res.status(401).json({ error: 'Sessão expirada.' });
  }
}

export function requireNonAnonymous(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user || req.user.isAnonymous) {
    res.status(403).json({ error: 'Entre com sua conta para usar o Telegram.' });
    return;
  }
  next();
}
