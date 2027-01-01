import {
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithPopup,
  signInWithPopup,
  type User,
} from 'firebase/auth';
import {
  auth,
  deleteEncryptedConnectionFromCloud,
  getEncryptedConnectionFromCloud,
  saveEncryptedConnectionToCloud,
} from './firebase';
import {
  GOOGLE_WORKSPACE_SCOPES,
  clearGoogleAccessToken,
  getGoogleAccessToken,
  setGoogleAccessToken,
} from './googleToken';

export {
  GOOGLE_WORKSPACE_SCOPES,
  clearGoogleAccessToken,
  getGoogleAccessToken,
  setGoogleAccessToken,
  subscribeGoogleAccessToken,
} from './googleToken';

export class GoogleWorkspaceAuthError extends Error {
  status: number;
  constructor(message = 'Sessão do Google expirada. Conecte novamente.', status = 401) {
    super(message);
    this.name = 'GoogleWorkspaceAuthError';
    this.status = status;
  }
}

export function addWorkspaceScopesToProvider(provider: GoogleAuthProvider): GoogleAuthProvider {
  for (const scope of GOOGLE_WORKSPACE_SCOPES) {
    provider.addScope(scope);
  }
  return provider;
}

let isConnecting = false;

async function authedFetch(path: string, init: RequestInit = {}): Promise<Response | null> {
  const user = auth.currentUser;
  if (!user || user.isAnonymous) return null;
  try {
    const idToken = await user.getIdToken();
    return await fetch(path, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
        ...(init.headers || {}),
      },
    });
  } catch {
    return null;
  }
}

// token=null aqui é só limpar memória do servidor NUNCA: logout não
// desconecta. Desconectar de verdade é disconnectGoogleWorkspace().
export async function syncGoogleTokenToServer(token: string | null): Promise<boolean> {
  if (!token) return true;
  const user = auth.currentUser;
  const res = await authedFetch('/api/google-drive/token', {
    method: 'POST',
    body: JSON.stringify({ accessToken: token }),
  });
  if (!res?.ok) return false;
  try {
    const data = (await res.json()) as { encryptedSession?: string };
    if (user && data.encryptedSession) {
      await saveEncryptedConnectionToCloud(user, 'googleWorkspace', data.encryptedSession)
        .catch(() => undefined);
    }
  } catch { /* blob é bônus, token já está no servidor */ }
  return true;
}

// Restaura Drive/Docs da conta ao logar (qualquer aparelho/reinstalação).
export async function restoreGoogleWorkspace(): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || user.isAnonymous) return false;
  if (getGoogleAccessToken()) return true;
  const blob = await getEncryptedConnectionFromCloud(user, 'googleWorkspace')
    .catch(() => null);
  if (!blob) return false;
  const res = await authedFetch('/api/google-drive/restore', {
    method: 'POST',
    body: JSON.stringify({ encryptedSession: blob }),
  });
  if (!res?.ok) return false;
  try {
    const data = (await res.json()) as {
      ok?: boolean; accessToken?: string; encryptedSession?: string;
    };
    if (!data.ok || !data.accessToken) return false;
    setGoogleAccessToken(data.accessToken);
    if (data.encryptedSession && data.encryptedSession !== blob) {
      await saveEncryptedConnectionToCloud(user, 'googleWorkspace', data.encryptedSession)
        .catch(() => undefined);
    }
    return true;
  } catch {
    return false;
  }
}

export async function disconnectGoogleWorkspace(): Promise<void> {
  const user = auth.currentUser;
  clearGoogleAccessToken();
  await authedFetch('/api/google-drive/token', { method: 'DELETE' }).catch(() => null);
  if (user) {
    await deleteEncryptedConnectionFromCloud(user, 'googleWorkspace').catch(() => undefined);
  }
}

// Sessão do navegador interno vinculada à conta.
export async function restoreBrowserSession(): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || user.isAnonymous) return false;
  const blob = await getEncryptedConnectionFromCloud(user, 'browser').catch(() => null);
  if (!blob) return false;
  const res = await authedFetch('/api/browser-session/import', {
    method: 'POST',
    body: JSON.stringify({ encryptedSession: blob }),
  });
  return Boolean(res?.ok);
}

export async function persistBrowserSession(): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || user.isAnonymous) return false;
  const res = await authedFetch('/api/browser-session/export');
  if (!res?.ok) return false;
  try {
    const data = (await res.json()) as { encryptedSession?: string | null };
    if (!data.encryptedSession) return false;
    await saveEncryptedConnectionToCloud(user, 'browser', data.encryptedSession);
    return true;
  } catch {
    return false;
  }
}

export async function disconnectBrowserSession(): Promise<void> {
  const user = auth.currentUser;
  await authedFetch('/api/browser-session', { method: 'DELETE' }).catch(() => null);
  if (user) {
    await deleteEncryptedConnectionFromCloud(user, 'browser').catch(() => undefined);
  }
}

export function attachGoogleTokenAuthListener(): () => void {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (!user && !isConnecting) {
      clearGoogleAccessToken();
    }
  });
}

async function connectViaServerOAuth(): Promise<string | null> {
  const start = await authedFetch('/api/google-oauth/start');
  if (!start?.ok) return null;
  const { url } = (await start.json().catch(() => ({}))) as { url?: string };
  if (!url) return null;
  const popup = window.open(url, 'yucine-google-oauth', 'width=520,height=720');
  if (!popup) return null;
  const deadline = Date.now() + 5 * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1500));
    const res = await authedFetch('/api/google-oauth/pending');
    if (res?.ok) {
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean; accessToken?: string; encryptedSession?: string;
      };
      if (data.ok && data.accessToken) {
        const user = auth.currentUser;
        if (user && data.encryptedSession) {
          await saveEncryptedConnectionToCloud(user, 'googleWorkspace', data.encryptedSession)
            .catch(() => undefined);
        }
        try { popup.close(); } catch { /* já fechou */ }
        return data.accessToken;
      }
    }
    if (popup.closed) {
      // Última chance: callback pode ter terminado junto com o fechar.
      const res = await authedFetch('/api/google-oauth/pending');
      const data = res?.ok
        ? (await res.json().catch(() => ({}))) as { ok?: boolean; accessToken?: string; encryptedSession?: string }
        : {};
      if (data.ok && data.accessToken) {
        const user = auth.currentUser;
        if (user && data.encryptedSession) {
          await saveEncryptedConnectionToCloud(user, 'googleWorkspace', data.encryptedSession)
            .catch(() => undefined);
        }
        return data.accessToken;
      }
      return null;
    }
  }
  return null;
}

export async function connectGoogleWorkspace(): Promise<{ user: User; accessToken: string }> {
  isConnecting = true;
  try {
    const serverToken = await connectViaServerOAuth().catch(() => null);
    if (serverToken && auth.currentUser) {
      setGoogleAccessToken(serverToken);
      return { user: auth.currentUser, accessToken: serverToken };
    }
  } finally {
    isConnecting = false;
  }
  const provider = addWorkspaceScopesToProvider(new GoogleAuthProvider());
  provider.setCustomParameters({ prompt: 'consent select_account' });
  isConnecting = true;
  try {
    const current = auth.currentUser;
    const hasGoogle = Boolean(current?.providerData.some((p) => p.providerId === 'google.com'));
    const result = current && hasGoogle
      ? await reauthenticateWithPopup(current, provider)
      : await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new GoogleWorkspaceAuthError('Não foi possível obter acesso ao Google. Tente novamente.', 401);
    }
    setGoogleAccessToken(credential.accessToken);
    await syncGoogleTokenToServer(credential.accessToken);
    return { user: result.user, accessToken: credential.accessToken };
  } finally {
    isConnecting = false;
  }
}

async function workspaceFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const token = getGoogleAccessToken();
  if (!token) {
    throw new GoogleWorkspaceAuthError('Conecte sua conta Google para continuar.', 401);
  }
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init.headers || {}),
      Authorization: `Bearer ${token}`,
    },
  });
  if (res.status === 401) {
    clearGoogleAccessToken();
    // Access vencido não desconecta: tenta renovar da conta antes de
    // pedir login de novo. Blob salvo nunca é apagado aqui.
    if (await restoreGoogleWorkspace().catch(() => false)) {
      const retryToken = getGoogleAccessToken();
      if (retryToken) {
        return fetch(url, {
          ...init,
          headers: { ...(init.headers || {}), Authorization: `Bearer ${retryToken}` },
        });
      }
    }
    throw new GoogleWorkspaceAuthError('Sua conexão com o Google expirou. Conecte novamente.', 401);
  }
  return res;
}

export interface DriveFileEntry {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  modifiedTime: string;
  thumbnailLink?: string;
  webViewLink?: string;
  videoDurationMs?: number;
  videoWidth?: number;
  videoHeight?: number;
  parents?: string[];
  trashed?: boolean;
}

export type DriveListFilter = 'videos' | 'folders' | 'docs' | 'all';

function escapeDriveQuery(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

const VIDEO_EXT_RE = /\.(mp4|mkv|webm|mov|m4v|avi|flv|wmv|ts|m2ts|mts|mpg|mpeg|ogv|3gp)$/i;

export function isDriveVideoFile(file: Pick<DriveFileEntry, 'name' | 'mimeType'>): boolean {
  return file.mimeType.startsWith('video/') || VIDEO_EXT_RE.test(file.name);
}

export function isDriveFolder(file: Pick<DriveFileEntry, 'mimeType'>): boolean {
  return file.mimeType === 'application/vnd.google-apps.folder';
}

export function isGoogleDocFile(file: Pick<DriveFileEntry, 'mimeType'>): boolean {
  return file.mimeType === 'application/vnd.google-apps.document';
}

export async function listDriveFiles(opts: {
  folderId?: string;
  filter?: DriveListFilter;
  query?: string;
  pageToken?: string;
  pageSize?: number;
} = {}): Promise<{ files: DriveFileEntry[]; nextPageToken: string }> {
  const parts: string[] = ['trashed = false'];
  const cleanQuery = (opts.query || '').trim();

  if (cleanQuery) {
    parts.push(`name contains '${escapeDriveQuery(cleanQuery)}'`);
  } else if (opts.folderId) {
    parts.push(`'${escapeDriveQuery(opts.folderId)}' in parents`);
  } else if (opts.filter === 'all' || opts.filter === 'folders') {
    parts.push("'root' in parents");
  }

  if (opts.filter === 'videos') {
    parts.push("(mimeType contains 'video/' or mimeType = 'application/vnd.google-apps.folder')");
  } else if (opts.filter === 'folders') {
    parts.push("mimeType = 'application/vnd.google-apps.folder'");
  } else if (opts.filter === 'docs') {
    parts.push("mimeType = 'application/vnd.google-apps.document'");
  }

  const params = new URLSearchParams({
    q: parts.join(' and '),
    fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,thumbnailLink,webViewLink,videoMediaMetadata,parents,trashed)',
    pageSize: String(Math.min(Math.max(opts.pageSize || 50, 1), 100)),
    orderBy: 'folder,modifiedTime desc',
    includeItemsFromAllDrives: 'true',
    supportsAllDrives: 'true',
  });
  if (opts.pageToken) params.set('pageToken', opts.pageToken);

  const res = await workspaceFetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`);
  if (!res.ok) {
    const errBody = await res.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new Error(errBody?.error?.message || `Erro ao listar arquivos (${res.status}).`);
  }
  const data = (await res.json()) as {
    nextPageToken?: string;
    files?: Array<{
      id: string;
      name: string;
      mimeType: string;
      size?: string;
      modifiedTime?: string;
      thumbnailLink?: string;
      webViewLink?: string;
      videoMediaMetadata?: { durationMillis?: string; width?: number; height?: number };
      parents?: string[];
      trashed?: boolean;
    }>;
  };

  const files: DriveFileEntry[] = (data.files || []).map((f) => ({
    id: f.id,
    name: f.name || 'Sem nome',
    mimeType: f.mimeType || 'application/octet-stream',
    sizeBytes: Number(f.size || 0) || 0,
    modifiedTime: f.modifiedTime || '',
    thumbnailLink: f.thumbnailLink,
    webViewLink: f.webViewLink,
    videoDurationMs: Number(f.videoMediaMetadata?.durationMillis || 0) || undefined,
    videoWidth: f.videoMediaMetadata?.width,
    videoHeight: f.videoMediaMetadata?.height,
    parents: f.parents,
    trashed: f.trashed,
  }));

  return { files, nextPageToken: data.nextPageToken || '' };
}

export async function trashDriveFile(fileId: string): Promise<void> {
  const res = await workspaceFetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    }
  );
  if (!res.ok) {
    const errBody = await res.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new Error(errBody?.error?.message || `Não foi possível mover para a lixeira (${res.status}).`);
  }
}

export interface ParsedGoogleDocLink {
  url: string;
  label: string;
  kind: 'drive' | 'video' | 'other';
}

export interface ParsedGoogleDoc {
  documentId: string;
  title: string;
  plainText: string;
  endIndex: number;
  links: ParsedGoogleDocLink[];
  mediaLinks: ParsedGoogleDocLink[];
}

interface DocsParagraphElement {
  textRun?: {
    content?: string;
    textStyle?: {
      link?: { url?: string };
    };
  };
}

interface DocsStructuralElement {
  endIndex?: number;
  paragraph?: {
    elements?: DocsParagraphElement[];
  };
  table?: {
    tableRows?: Array<{
      tableCells?: Array<{
        content?: DocsStructuralElement[];
      }>;
    }>;
  };
}

function classifyDocUrl(url: string): ParsedGoogleDocLink['kind'] {
  const lower = url.toLowerCase();
  if (lower.includes('drive.google.com/') || lower.includes('drive.usercontent.google.com/')) {
    return 'drive';
  }
  if (/\.(mp4|mkv|webm|mov|m4v|avi|m3u8|mpd|ts)(\?|#|$)/i.test(lower)) {
    return 'video';
  }
  return 'other';
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function extractElements(
  elements: DocsStructuralElement[],
  textParts: string[],
  links: ParsedGoogleDocLink[],
  seenUrls: Set<string>,
): void {
  const pushLink = (rawUrl: string, label: string) => {
    const url = rawUrl.trim().replace(/[),.;]+$/, '');
    if (!url || !isSafeHttpUrl(url) || seenUrls.has(url)) return;
    seenUrls.add(url);
    links.push({
      url,
      label: label.trim().slice(0, 140) || url,
      kind: classifyDocUrl(url),
    });
  };

  for (const el of elements) {
    if (el.paragraph?.elements) {
      let lineText = '';
      for (const pe of el.paragraph.elements) {
        const content = pe.textRun?.content || '';
        lineText += content;
        const linkUrl = pe.textRun?.textStyle?.link?.url;
        if (linkUrl) {
          pushLink(linkUrl, content.trim() || lineText.trim());
        }
      }
      textParts.push(lineText);
      const urlMatches = lineText.match(/https?:\/\/[^\s"'<>]+/gi) || [];
      for (const match of urlMatches) {
        pushLink(match, lineText.replace(/https?:\/\/\S+/g, '').trim() || match);
      }
    }
    if (el.table?.tableRows) {
      for (const row of el.table.tableRows) {
        for (const cell of row.tableCells || []) {
          if (cell.content) {
            extractElements(cell.content, textParts, links, seenUrls);
          }
        }
      }
    }
  }
}

export async function getGoogleDoc(documentId: string): Promise<ParsedGoogleDoc> {
  const res = await workspaceFetch(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}`);
  if (!res.ok) {
    const errBody = await res.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new Error(errBody?.error?.message || `Erro ao abrir documento (${res.status}).`);
  }
  const data = (await res.json()) as {
    documentId: string;
    title?: string;
    body?: { content?: DocsStructuralElement[] };
  };
  const content = data.body?.content || [];
  const textParts: string[] = [];
  const links: ParsedGoogleDocLink[] = [];
  const seenUrls = new Set<string>();
  extractElements(content, textParts, links, seenUrls);
  const lastEnd = content.at(-1)?.endIndex || 1;
  const plainText = textParts.join('').replace(/\n$/, '');

  return {
    documentId: data.documentId || documentId,
    title: data.title || 'Documento sem título',
    plainText,
    endIndex: Math.max(1, lastEnd - 1),
    links,
    mediaLinks: links.filter((l) => l.kind === 'drive' || l.kind === 'video'),
  };
}

export async function createGoogleDoc(title: string, initialText = ''): Promise<ParsedGoogleDoc> {
  const res = await workspaceFetch('https://docs.googleapis.com/v1/documents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: title.trim() || 'Novo documento YuCine' }),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new Error(errBody?.error?.message || `Não foi possível criar documento (${res.status}).`);
  }
  const created = (await res.json()) as { documentId: string };
  if (initialText.trim()) {
    await appendTextToGoogleDoc(created.documentId, initialText.trim(), 1);
  }
  return getGoogleDoc(created.documentId);
}

export async function appendTextToGoogleDoc(
  documentId: string,
  text: string,
  insertIndex?: number,
): Promise<void> {
  const index = insertIndex ?? (await getGoogleDoc(documentId)).endIndex;
  const prefix = index > 1 ? '\n' : '';
  const res = await workspaceFetch(
    `https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}:batchUpdate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requests: [
          {
            insertText: {
              location: { index },
              text: `${prefix}${text}`,
            },
          },
        ],
      }),
    }
  );
  if (!res.ok) {
    const errBody = await res.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new Error(errBody?.error?.message || `Não foi possível atualizar o documento (${res.status}).`);
  }
}

export async function replaceGoogleDocText(documentId: string, newText: string): Promise<void> {
  const doc = await getGoogleDoc(documentId);
  const requests: Array<Record<string, unknown>> = [];
  if (doc.endIndex > 1) {
    requests.push({
      deleteContentRange: {
        range: {
          startIndex: 1,
          endIndex: doc.endIndex,
        },
      },
    });
  }
  if (newText) {
    requests.push({
      insertText: {
        location: { index: 1 },
        text: newText,
      },
    });
  }
  if (!requests.length) return;
  const res = await workspaceFetch(
    `https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}:batchUpdate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requests }),
    }
  );
  if (!res.ok) {
    const errBody = await res.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new Error(errBody?.error?.message || `Não foi possível salvar o documento (${res.status}).`);
  }
}
