import fs from 'fs';
import path from 'path';

export interface StoredTelegramRecord {
  encryptedSession: string;
  phoneMasked: string;
  accountName: string;
  username: string;
  connectedAt: string;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_PATH = path.resolve(DATA_DIR, 'telegram-sessions.json');

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function readAll(): Record<string, StoredTelegramRecord> {
  try {
    if (!fs.existsSync(STORE_PATH)) return {};
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, StoredTelegramRecord>;
    }
    return {};
  } catch {
    return {};
  }
}

function writeAll(records: Record<string, StoredTelegramRecord>) {
  ensureDir();
  const tmpPath = `${STORE_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(records), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, STORE_PATH);
}

export function getStoredTelegram(uid: string): StoredTelegramRecord | null {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) return null;
  const records = readAll();
  return Object.prototype.hasOwnProperty.call(records, uid) ? records[uid] : null;
}

export function saveStoredTelegram(uid: string, record: StoredTelegramRecord): void {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) return;
  const records = readAll();
  records[uid] = record;
  writeAll(records);
}

export function deleteStoredTelegram(uid: string): void {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) return;
  const records = readAll();
  if (Object.prototype.hasOwnProperty.call(records, uid)) {
    delete records[uid];
    writeAll(records);
  }
}
