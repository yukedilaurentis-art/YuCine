import crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

function deriveKey(): Buffer {
  const raw = process.env.TELEGRAM_SESSION_ENCRYPTION_KEY?.trim();
  if (!raw) {
    throw new Error('ENCRYPTION_KEY_MISSING');
  }
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  const b64Candidate = Buffer.from(raw, 'base64');
  if (b64Candidate.length === 32) {
    return b64Candidate;
  }
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

export function isEncryptionConfigured(): boolean {
  return Boolean(process.env.TELEGRAM_SESSION_ENCRYPTION_KEY?.trim());
}

export type SessionKind = 'telegram' | 'googleWorkspace' | 'browser';

export function encryptSessionFor(kind: SessionKind, plaintext: string, uid: string): string {
  return encryptWithAad(plaintext, `${uid}:${kind}`);
}

export function decryptSessionFor(kind: SessionKind, envelope: string, uid: string): string {
  try {
    return decryptWithAad(envelope, `${uid}:${kind}`);
  } catch {
    // Blob antigo (AAD só uid, ex.: navegador em disco) continua legível.
    return decryptWithAad(envelope, uid);
  }
}

function encryptWithAad(plaintext: string, aad: string): string {
  const key = deriveKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function encryptSession(plaintext: string, uid: string): string {
  return encryptWithAad(plaintext, uid);
}

function decryptWithAad(envelope: string, aad: string): string {
  const parts = envelope.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('INVALID_ENVELOPE');
  }
  const [, ivB64, tagB64, ctB64] = parts;
  const key = deriveKey();
  const iv = Buffer.from(ivB64, 'base64url');
  const tag = Buffer.from(tagB64, 'base64url');
  const ciphertext = Buffer.from(ctB64, 'base64url');
  if (iv.length !== IV_LENGTH || tag.length !== AUTH_TAG_LENGTH) {
    throw new Error('INVALID_ENVELOPE');
  }
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

export function maskPhoneNumber(phone: string): string {
  const cleaned = phone.replace(/[^\d+]/g, '');
  if (cleaned.length <= 6) return '••••';
  return `${cleaned.slice(0, 4)} •••• ${cleaned.slice(-2)}`;
}

export function decryptSession(envelope: string, uid: string): string {
  return decryptWithAad(envelope, uid);
}
