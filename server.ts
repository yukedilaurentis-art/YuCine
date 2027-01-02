import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import {
  issueMediaToken,
  requireFirebaseAuth,
  requireNonAnonymous,
  verifyInternalDriveToken,
  verifyInternalStreamToken,
  verifyMediaToken,
  type AuthedRequest,
} from './server/auth.js';
import {
  getPublicSourceChannels,
  proxyPublicPoster,
  proxyPublicStream,
} from './server/publicSources.js';
import {
  disconnectAllTelegramClients,
  disconnectTelegram,
  getChannelPhotoBuffer,
  getChannelVideos,
  getTelegramStatus,
  getVideoPosterBuffer,
  listFollowedChannels,
  normalizeTelegramSources,
  searchTelegramVideos,
  sendTelegramCode,
  signInTelegram,
  streamTelegramVideo,
  transcodeTelegramVideo,
} from './server/telegram.js';
import { isDriveId, proxyDrivePoster, streamDriveVideo, transcodeDriveVideo } from './server/drive.js';
import {
  buildGoogleOAuthUrl,
  exportEncryptedGoogle,
  getUserGoogleToken,
  hasGoogleRefreshToken,
  handleGoogleOAuthCallback,
  hasUserGoogleConnection,
  importEncryptedGoogle,
  inspectEncryptedGoogle,
  isGoogleOAuthConfigured,
  proxyOAuthDrivePoster,
  revokeUserGoogle,
  setUserGoogleToken,
  streamOAuthDriveVideo,
  takePendingGoogle,
  transcodeOAuthDriveVideo,
} from './server/googleDriveOAuth.js';
import { markPlaybackActive } from './server/playbackPriority.js';
import { handlePdfImport, handleWebSourceFind, handleWebSourceIndex, handleWebSourceScan, probePublicSiteFrame, streamDailymotionTrailer, streamTrailerSegment, streamWebSource, transcodeWebSource } from './server/webSource.js';
import {
  handleInternalSourceAdd,
  handleInternalSourceItems,
  handleInternalSourceResolve,
  handleInternalSourceScan,
  handleInternalSourceSearchTitle,
} from './server/internalSource.js';
import { browseYouTubeWorks } from './server/youtubeSource.js';
import { OFFICIAL_FREE_SITE_SOURCES, browseOfficialSource, type OfficialSourceId } from './server/officialSources.js';
import {
  applyBrowserCors,
  clearBrowserSession,
  exportEncryptedBrowserSession,
  handleBrowserCookie,
  handleBrowserVisibleCookies,
  importEncryptedBrowserSession,
  handleBrowserProxy,
  handleBrowserStorageGet,
  handleBrowserStorageSet,
  handleBrowserWsUpgrade,
  isBrowserPreflight,
  parseBrowserPath,
  sendBrowserRetry,
} from './server/browserProxy.js';

// Erro de fundo (varredura/materialização/Telegram) nunca derruba o
// servidor inteiro: registra e continua atendendo. Sem isto, uma
// rejeição não tratada mata o processo no Railway (Deploy Crashed).
process.on('unhandledRejection', (err) => {
  console.error('Unhandled rejection (servidor continua):', err instanceof Error ? err.message : String(err));
});
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception (servidor continua):', err instanceof Error ? err.message : String(err));
});

const PORT = Number(process.env.PORT || 3000);
// Canal numerico, grupo basico (chat_123) ou Mensagens salvas (saved).
const TELEGRAM_PEER_ID_RE = /^(saved|chat_\d{1,24}|-?\d{1,24})$/;
const isProd = process.env.NODE_ENV === 'production';

function listenWithRetry(server: http.Server, port: number, attemptsLeft = 6): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.removeListener('listening', onListening);
      if (err.code === 'EADDRINUSE' && attemptsLeft > 0) {
        setTimeout(() => {
          void listenWithRetry(server, port, attemptsLeft - 1).then(resolve, reject);
        }, 500);
        return;
      }
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '0.0.0.0');
  });
}

async function bootstrap() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({
    limit: '2mb',
    type: (req) => !(req.url?.startsWith('/api/web-source/import-pdf') && req.headers['x-file-name'])
      && !req.url?.startsWith('/api/browser/')
      && String(req.headers['content-type'] || '').includes('json'),
  }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Anonimo (convidado) tambem recebe media token: e o que permite assistir
  // fonte de site sem conta. Telegram continua exigindo conta de verdade nas
  // rotas dele; o token sozinho nao abre sessao de ninguem.
  app.post('/api/playback/active', requireFirebaseAuth, (req: AuthedRequest, res) => {
    markPlaybackActive(req.user!.uid, Boolean((req.body as { active?: unknown })?.active));
    res.json({ ok: true });
  });

  app.post('/api/media-token', requireFirebaseAuth, (req: AuthedRequest, res) => {
    const token = issueMediaToken(req.user!.uid);
    res.json({ token });
  });

  const statusBodySchema = z.object({
    encryptedSession: z.string().min(16).max(8192).optional(),
    phoneMasked: z.string().max(32).optional(),
    accountName: z.string().max(100).optional(),
    username: z.string().max(64).optional(),
    connectedAt: z.string().max(64).optional(),
  });

  app.post('/api/telegram/status', requireFirebaseAuth, requireNonAnonymous, async (req: AuthedRequest, res) => {
    const parsed = statusBodySchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Dados inválidos.' });
      return;
    }
    const status = await getTelegramStatus(req.user!.uid, parsed.data);
    res.json(status);
  });

  app.post('/api/telegram/send-code', requireFirebaseAuth, requireNonAnonymous, async (req: AuthedRequest, res) => {
    const schema = z.object({ phone: z.string().min(6).max(24) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Número inválido.' });
      return;
    }
    const result = await sendTelegramCode(req.user!.uid, parsed.data.phone);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/telegram/sign-in', requireFirebaseAuth, requireNonAnonymous, async (req: AuthedRequest, res) => {
    const schema = z.object({
      code: z.string().max(12).optional().default(''),
      password: z.string().max(256).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Dados inválidos.' });
      return;
    }
    const result = await signInTelegram(req.user!.uid, parsed.data.code, parsed.data.password);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/telegram/disconnect', requireFirebaseAuth, requireNonAnonymous, async (req: AuthedRequest, res) => {
    await disconnectTelegram(req.user!.uid);
    res.json({ ok: true });
  });

  app.get('/api/telegram/channels', requireFirebaseAuth, requireNonAnonymous, async (req: AuthedRequest, res) => {
    const uid = req.user!.uid;
    const mediaToken = issueMediaToken(uid);
    const sources = normalizeTelegramSources(
      typeof req.query.sources === 'string' ? req.query.sources : undefined
    );
    const channels = await listFollowedChannels(uid, mediaToken, sources, req.query.refresh === '1');
    res.json({ channels });
  });

  app.get('/api/telegram/channels/:channelId/videos', requireFirebaseAuth, requireNonAnonymous, async (req: AuthedRequest, res) => {
    const uid = req.user!.uid;
    const channelId = String(req.params.channelId || '');
    if (!TELEGRAM_PEER_ID_RE.test(channelId)) {
      res.status(400).json({ error: 'Canal inválido.' });
      return;
    }
    const offsetId = Math.max(0, Number.parseInt(String(req.query.offsetId || '0'), 10) || 0);
    const limit = Math.max(1, Number.parseInt(String(req.query.limit || '24'), 10) || 24);
    const mediaToken = issueMediaToken(uid);
    const data = await getChannelVideos(uid, channelId, mediaToken, offsetId, limit, req.query.fast === '1', req.query.refresh === '1', req.query.bg === '1');
    res.json(data);
  });

  app.get('/api/telegram/search', requireFirebaseAuth, requireNonAnonymous, async (req: AuthedRequest, res) => {
    const uid = req.user!.uid;
    const q = String(req.query.q || '').trim();
    const channelId = req.query.channelId ? String(req.query.channelId) : undefined;
    if (channelId && !TELEGRAM_PEER_ID_RE.test(channelId)) {
      res.status(400).json({ error: 'Canal inválido.' });
      return;
    }
    const mediaToken = issueMediaToken(uid);
    const sources = normalizeTelegramSources(
      typeof req.query.sources === 'string' ? req.query.sources : undefined
    );
    const items = await searchTelegramVideos(uid, q, mediaToken, channelId, Number.POSITIVE_INFINITY, sources, req.query.refresh === '1', req.query.bg === '1');
    res.json({ items });
  });

  app.get('/api/telegram/channel-photo/:channelId', async (req, res) => {
    const uid = verifyMediaToken(String(req.query.mt || ''));
    const channelId = String(req.params.channelId || '');
    if (!uid || !TELEGRAM_PEER_ID_RE.test(channelId)) {
      res.status(401).end();
      return;
    }
    const buf = await getChannelPhotoBuffer(uid, channelId);
    if (!buf) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', buf.contentType);
    res.setHeader('Cache-Control', 'private, max-age=2592000, immutable');
    res.send(buf.data);
  });

  app.get('/api/telegram/poster/:channelId/:messageId', async (req, res) => {
    const uid = verifyMediaToken(String(req.query.mt || ''));
    const channelId = String(req.params.channelId || '');
    const messageId = Number.parseInt(String(req.params.messageId || ''), 10);
    if (!uid || !TELEGRAM_PEER_ID_RE.test(channelId) || !Number.isFinite(messageId) || messageId <= 0) {
      res.status(401).end();
      return;
    }
    const buf = await getVideoPosterBuffer(uid, channelId, messageId);
    if (!buf) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', buf.contentType);
    res.setHeader('Cache-Control', 'private, max-age=2592000, immutable');
    res.send(buf.data);
  });

  app.get('/internal/tg-raw/:channelId/:messageId', async (req, res) => {
    const remote = req.socket.remoteAddress || '';
    const isLoopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    const verified = verifyInternalStreamToken(String(req.query.it || ''));
    const channelId = String(req.params.channelId || '');
    const messageId = Number.parseInt(String(req.params.messageId || ''), 10);
    if (!isLoopback || !verified || verified.channelId !== channelId || verified.messageId !== messageId) {
      res.status(403).end();
      return;
    }
    await streamTelegramVideo(req, res, verified.uid, channelId, messageId);
  });

  app.get('/api/telegram/stream/:channelId/:messageId', async (req, res) => {
    const uid = verifyMediaToken(String(req.query.mt || ''));
    const channelId = String(req.params.channelId || '');
    const messageId = Number.parseInt(String(req.params.messageId || ''), 10);
    if (!uid || !TELEGRAM_PEER_ID_RE.test(channelId) || !Number.isFinite(messageId) || messageId <= 0) {
      res.status(401).json({ error: 'Sessão necessária.' });
      return;
    }
    await streamTelegramVideo(req, res, uid, channelId, messageId);
  });

  app.get('/api/telegram/transcode/:channelId/:messageId', async (req, res) => {
    const uid = verifyMediaToken(String(req.query.mt || ''));
    const channelId = String(req.params.channelId || '');
    const messageId = Number.parseInt(String(req.params.messageId || ''), 10);
    if (!uid || !TELEGRAM_PEER_ID_RE.test(channelId) || !Number.isFinite(messageId) || messageId <= 0) {
      res.status(401).json({ error: 'Sessão necessária.' });
      return;
    }
    await transcodeTelegramVideo(req, res, uid, channelId, messageId, PORT);
  });

  app.get('/api/drive/poster/:fileId', async (req, res) => {
    const uid = verifyMediaToken(String(req.query.mt || ''));
    const fileId = String(req.params.fileId || '');
    if (!uid || !isDriveId(fileId)) { res.status(401).end(); return; }
    await proxyDrivePoster(req, res, fileId);
  });

  app.get('/api/drive/stream/:fileId', async (req, res) => {
    const uid = verifyMediaToken(String(req.query.mt || ''));
    const fileId = String(req.params.fileId || '');
    if (!uid || !isDriveId(fileId)) { res.status(401).json({ error: 'Sessão necessária.' }); return; }
    await streamDriveVideo(req, res, fileId);
  });

  app.get('/api/drive/transcode/:fileId', async (req, res) => {
    const uid = verifyMediaToken(String(req.query.mt || ''));
    const fileId = String(req.params.fileId || '');
    if (!uid || !isDriveId(fileId)) { res.status(401).json({ error: 'Sessão necessária.' }); return; }
    await transcodeDriveVideo(req, res, fileId);
  });

  // Google Drive/Docs vinculados à conta: servidor devolve blob cifrado
  // para o cliente guardar em users/{uid}/private/googleWorkspace e
  // restaurar ao logar em qualquer aparelho. Só Desconectar apaga.
  app.post('/api/google-drive/token', requireFirebaseAuth, requireNonAnonymous, (req: AuthedRequest, res) => {
    const token = typeof req.body?.accessToken === 'string' ? req.body.accessToken : '';
    if (!setUserGoogleToken(req.user!.uid, token)) {
      res.status(400).json({ ok: false, error: 'Token inválido.' });
      return;
    }
    res.json({
      ok: true,
      encryptedSession: exportEncryptedGoogle(req.user!.uid),
      hasRefreshToken: hasGoogleRefreshToken(req.user!.uid),
    });
  });

  app.post('/api/google-drive/inspect-blob', requireFirebaseAuth, requireNonAnonymous, (req: AuthedRequest, res) => {
    const blob = typeof req.body?.encryptedSession === 'string' ? req.body.encryptedSession : '';
    const inspected = inspectEncryptedGoogle(req.user!.uid, blob);
    res.json(inspected ? { ok: true, ...inspected } : { ok: false });
  });

  app.post('/api/google-drive/restore', requireFirebaseAuth, requireNonAnonymous, async (req: AuthedRequest, res) => {
    const blob = typeof req.body?.encryptedSession === 'string' ? req.body.encryptedSession : '';
    const restored = await importEncryptedGoogle(req.user!.uid, blob);
    if (!restored) {
      res.json({ ok: false, connected: false });
      return;
    }
    res.json({ ok: true, connected: true, ...restored });
  });

  // Desconectar manual (nunca chamado no logout): revoga e apaga servidor.
  app.delete('/api/google-drive/token', requireFirebaseAuth, requireNonAnonymous, async (req: AuthedRequest, res) => {
    await revokeUserGoogle(req.user!.uid);
    res.json({ ok: true });
  });

  app.get('/api/google-drive/status', requireFirebaseAuth, (req: AuthedRequest, res) => {
    res.json({
      connected: hasUserGoogleConnection(req.user!.uid),
      oauthConfigured: isGoogleOAuthConfigured(),
    });
  });

  const googleRedirectUri = (req: AuthedRequest) =>
    `${req.protocol}://${req.get('host')}/api/google-oauth/callback`;

  app.get('/api/google-oauth/start', requireFirebaseAuth, requireNonAnonymous, (req: AuthedRequest, res) => {
    const url = buildGoogleOAuthUrl(req.user!.uid, googleRedirectUri(req));
    if (!url) {
      res.status(501).json({ ok: false, error: 'OAuth do servidor não configurado.' });
      return;
    }
    res.json({ ok: true, url });
  });

  app.get('/api/google-oauth/callback', async (req, res) => {
    const ok = await handleGoogleOAuthCallback(
      String(req.query.code || ''),
      String(req.query.state || ''),
      `${req.protocol}://${req.get('host')}/api/google-oauth/callback`,
    );
    res.type('html').send(`<!doctype html><meta charset="utf-8"><title>YuCine</title>`
      + `<body style="background:#000;color:#fff;font-family:sans-serif;text-align:center;padding-top:40vh">`
      + (ok ? 'Google conectado. Pode fechar esta janela.' : 'Não foi possível conectar. Feche e tente de novo.')
      + `<script>setTimeout(()=>window.close(),800)</script></body>`);
  });

  app.get('/api/google-oauth/pending', requireFirebaseAuth, requireNonAnonymous, (req: AuthedRequest, res) => {
    const pending = takePendingGoogle(req.user!.uid);
    res.json(pending ? { ok: true, ...pending } : { ok: false });
  });

  // Sessão do navegador interno vinculada à conta (blob cifrado).
  app.get('/api/browser-session/export', requireFirebaseAuth, requireNonAnonymous, (req: AuthedRequest, res) => {
    res.json({ ok: true, encryptedSession: exportEncryptedBrowserSession(req.user!.uid) });
  });
  app.post('/api/browser-session/import', requireFirebaseAuth, requireNonAnonymous, (req: AuthedRequest, res) => {
    const blob = typeof req.body?.encryptedSession === 'string' ? req.body.encryptedSession : '';
    res.json({ ok: importEncryptedBrowserSession(req.user!.uid, blob) });
  });
  app.delete('/api/browser-session', requireFirebaseAuth, requireNonAnonymous, (req: AuthedRequest, res) => {
    clearBrowserSession(req.user!.uid);
    res.json({ ok: true });
  });

  app.get('/internal/gdrive-raw/:fileId', async (req, res) => {
    const remote = req.socket.remoteAddress || '';
    const isLoopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    const verified = verifyInternalDriveToken(String(req.query.it || ''));
    const fileId = String(req.params.fileId || '');
    if (!isLoopback || !verified || verified.fileId !== fileId) {
      res.status(403).end();
      return;
    }
    await streamOAuthDriveVideo(req, res, verified.uid, fileId);
  });

  app.get('/api/google-drive/poster/:fileId', async (req, res) => {
    const uid = verifyMediaToken(String(req.query.mt || ''));
    const fileId = String(req.params.fileId || '');
    if (!uid || !isDriveId(fileId)) { res.status(401).end(); return; }
    await proxyOAuthDrivePoster(req, res, uid, fileId);
  });

  app.get('/api/google-drive/stream/:fileId', async (req, res) => {
    const uid = verifyMediaToken(String(req.query.mt || ''));
    const fileId = String(req.params.fileId || '');
    if (!uid || !isDriveId(fileId)) { res.status(401).json({ error: 'Sessão necessária.' }); return; }
    await streamOAuthDriveVideo(req, res, uid, fileId);
  });

  app.get('/api/google-drive/transcode/:fileId', async (req, res) => {
    const uid = verifyMediaToken(String(req.query.mt || ''));
    const fileId = String(req.params.fileId || '');
    if (!uid || !isDriveId(fileId)) { res.status(401).json({ error: 'Sessão necessária.' }); return; }
    await transcodeOAuthDriveVideo(req, res, uid, fileId, PORT);
  });

  // Fonte generica por URL: convidado anonimo pode adicionar; convidado
  // local sem nenhuma conta nao (seria proxy publico). Stream so com token.
  app.post('/api/web-source/scan', requireFirebaseAuth, async (req: AuthedRequest, res) => {
    await handleWebSourceScan(req, res, req.user!.uid, issueMediaToken(req.user!.uid));
  });

  // Importar PDF: arquivo do aparelho (só processa em memória, não
  // guarda) ou link do PDF. Um PDF = uma fonte só.
  const importFileBody = express.raw({
    // Qualquer arquivo do aparelho, qualquer tipo que o sistema mandar.
    // Link continua JSON. Arquivo só processa em memória, não guarda.
    type: (req) => Boolean(req.headers['x-file-name'])
      || !String(req.headers['content-type'] || '').includes('json'),
    limit: '128mb',
  });
  app.post(
    '/api/web-source/import-pdf',
    requireFirebaseAuth,
    (req, res, next) => {
      importFileBody(req, res, () => {
        if (!Buffer.isBuffer(req.body) && req.headers['x-file-name']) req.body = Buffer.alloc(0);
        next();
      });
    },
    async (req: AuthedRequest, res) => {
      await handlePdfImport(req, res, issueMediaToken(req.user!.uid));
    },
  );

  app.post('/api/web-source/index', requireFirebaseAuth, async (req: AuthedRequest, res) => {
    await handleWebSourceIndex(req, res, issueMediaToken(req.user!.uid));
  });

  app.post('/api/web-source/find', requireFirebaseAuth, async (req: AuthedRequest, res) => {
    await handleWebSourceFind(req, res, issueMediaToken(req.user!.uid));
  });

  // Rotas dedicadas da fonte interna (salva imediatamente, varre em
  // segundo plano por partes, busca por título, paginação e resolve).
  app.post('/api/internal-source/add', requireFirebaseAuth, async (req: AuthedRequest, res) => {
    await handleInternalSourceAdd(req, res, req.user!.uid, issueMediaToken(req.user!.uid));
  });
  app.post('/api/internal-source/scan', requireFirebaseAuth, async (req: AuthedRequest, res) => {
    await handleInternalSourceScan(req, res, req.user!.uid, issueMediaToken(req.user!.uid));
  });
  app.post('/api/internal-source/search-title', requireFirebaseAuth, async (req: AuthedRequest, res) => {
    await handleInternalSourceSearchTitle(req, res, req.user!.uid, issueMediaToken(req.user!.uid));
  });
  app.get('/api/internal-source/items', requireFirebaseAuth, (req: AuthedRequest, res) => {
    handleInternalSourceItems(req, res, req.user!.uid, issueMediaToken(req.user!.uid));
  });
  app.get('/api/internal-source/resolve', requireFirebaseAuth, async (req: AuthedRequest, res) => {
    await handleInternalSourceResolve(req, res, req.user!.uid, issueMediaToken(req.user!.uid));
  });
  app.post('/api/internal-source/resolve', requireFirebaseAuth, async (req: AuthedRequest, res) => {
    await handleInternalSourceResolve(req, res, req.user!.uid, issueMediaToken(req.user!.uid));
  });

  // YouTube SÓ em Fontes: browse infinito sem query e busca interna
  // da fonte com query. Não existe rota de Home nem de procura
  // automática no detalhe do catálogo. Cursor opaco e limitado;
  // query limitada. Só embed oficial, sem login/link.
  app.post('/api/youtube/browse', requireFirebaseAuth, async (req: AuthedRequest, res) => {
    const body = (req.body || {}) as { query?: unknown; cursor?: unknown };
    const query = typeof body.query === 'string' ? body.query.slice(0, 160) : '';
    const cursor = typeof body.cursor === 'string' && body.cursor.length <= 8192
      ? body.cursor
      : '';
    const result = await browseYouTubeWorks(query, cursor)
      .catch(() => ({ items: [], nextCursor: '' }));
    res.json({ ok: true, items: result.items, nextCursor: result.nextCursor });
  });

  // Fontes oficiais gratuitas com catálogo interno real: YouTube,
  // Dailymotion e PeerTube (SepiaSearch), só embed oficial. Sem
  // Archive/Wikimedia/NASA/Pexels/Pixabay e sem Vimeo (busca exige
  // token). Fonte desconhecida é erro, não vira YouTube disfarçado.
  app.post('/api/sources/browse', requireFirebaseAuth, async (req: AuthedRequest, res) => {
    const body = (req.body || {}) as { source?: unknown; query?: unknown; cursor?: unknown };
    if (body.source !== 'youtube' && body.source !== 'dailymotion' && body.source !== 'peertube') {
      res.status(400).json({ ok: false, error: 'Fonte oficial desconhecida.' });
      return;
    }
    const source: OfficialSourceId = body.source;
    const query = typeof body.query === 'string' ? body.query.slice(0, 160) : '';
    const cursor = typeof body.cursor === 'string' && body.cursor.length <= 8192
      ? body.cursor
      : '';
    const result = await browseOfficialSource(source, query, cursor)
      .catch(() => ({ items: [], nextCursor: '' }));
    res.json({ ok: true, items: result.items, nextCursor: result.nextCursor });
  });

  // Sites oficiais gratuitos sem catálogo interno (Fonte de fora):
  // registro testado, com modo iframe/external por bloqueio de frame.
  // Abrir é sempre navegador; nada é varrido nem extraído deles.
  app.get('/api/sources/official-sites', requireFirebaseAuth, (_req: AuthedRequest, res) => {
    res.json({ ok: true, sources: OFFICIAL_FREE_SITE_SOURCES });
  });

  // Fonte de fora desconhecida: só descobre se o site bloqueia frame
  // de verdade (X-Frame-Options/CSP), com validação SSRF. Não varre,
  // não faz login e não extrai vídeo; "Abrir site" só aparece se
  // frameBlocked vier true.
  app.post('/api/sources/probe-site', requireFirebaseAuth, async (req: AuthedRequest, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url.slice(0, 8192) : '';
    const probe = await probePublicSiteFrame(url);
    res.json({ ok: true, probe });
  });

  // Navegador interno (Fonte de fora): qualquer site público abre
  // dentro do YuCine pelo proxy, inclusive quem bloqueia iframe.
  // Auth pelo media token no caminho (iframe não manda Authorization);
  // SSRF validado a cada requisição no handler. Corpo cru (formulário,
  // JSON, multipart) com teto; nada de corpo/cookie é logado.
  const browserRawBody = express.raw({ type: () => true, limit: '32mb' });
  // Página proxied em sandbox de origem opaca: fetch/XHR/beacon dela
  // para cookie/storage/proxy precisa de CORS, senão o navegador
  // bloqueia antes de chegar aqui.
  app.use(/^\/api\/browser(?:\/|-(?:cookie|storage)\/)/, (req, res, next) => {
    applyBrowserCors(req, res);
    if (isBrowserPreflight(req)) {
      res.status(204).end();
      return;
    }
    next();
  });
  app.all('/api/browser/*', browserRawBody, async (req, res) => {
    const parsed = parseBrowserPath(req.originalUrl || '');
    const uid = parsed ? verifyMediaToken(parsed.mediaToken) : null;
    if (!uid) {
      sendBrowserRetry(req, res, 401);
      return;
    }
    await handleBrowserProxy(req, res, uid);
  });
  app.get('/api/browser-cookie/:mt', (req, res) => {
    const uid = verifyMediaToken(String(req.params.mt || ''));
    if (!uid) { res.status(401).end(); return; }
    res.json({ ok: true, cookies: handleBrowserVisibleCookies(uid, String(req.query.url || '')) });
  });
  app.post('/api/browser-cookie/:mt', express.json({ limit: '64kb' }), (req, res) => {
    const uid = verifyMediaToken(String(req.params.mt || ''));
    if (!uid) { res.status(401).end(); return; }
    res.json({ ok: handleBrowserCookie(uid, req.body) });
  });
  app.get('/api/browser-storage/:mt', (req, res) => {
    const uid = verifyMediaToken(String(req.params.mt || ''));
    if (!uid) { res.status(401).end(); return; }
    res.type('application/json').send(handleBrowserStorageGet(uid, String(req.query.origin || '')));
  });
  app.post('/api/browser-storage/:mt', express.json({ limit: '1mb' }), (req, res) => {
    const uid = verifyMediaToken(String(req.params.mt || ''));
    if (!uid) { res.status(401).end(); return; }
    res.json({ ok: handleBrowserStorageSet(uid, req.body) });
  });

  app.get('/api/trailer/dailymotion/:id', async (req, res) => {
    await streamDailymotionTrailer(req, res, String(req.params.id || ''));
  });

  app.get('/api/trailer/stream', async (req, res) => {
    await streamTrailerSegment(req, res, String(req.query.url || ''));
  });

  app.get('/api/web-source/stream', async (req, res) => {
    const mt = String(req.query.mt || '');
    const uid = verifyMediaToken(mt);
    if (!uid) {
      res.status(401).json({ error: 'Sessão necessária.' });
      return;
    }
    await streamWebSource(req, res, String(req.query.url || ''), mt, uid, String(req.query.ref || ''), String(req.query.oref || ''));
  });

  app.get('/api/web-source/transcode', async (req, res) => {
    const mt = String(req.query.mt || '');
    const uid = verifyMediaToken(mt);
    if (!uid) {
      res.status(401).json({ error: 'Sessão necessária.' });
      return;
    }
    await transcodeWebSource(req, res, String(req.query.url || ''), mt, uid, PORT, String(req.query.ref || ''), String(req.query.oref || ''));
  });

  app.get('/api/public/sources', (_req, res) => {
    res.json({ sources: getPublicSourceChannels() });
  });

  app.get('/api/public/catalog', async (_req, res) => {
    // Fontes publicas removidas; nao reintroduzir NASA/Wikimedia/Archive.
    res.json({ items: [] });
  });

  app.get('/api/public/poster', (req, res) => {
    void proxyPublicPoster(req, res);
  });

  app.get('/api/public/stream', (req, res) => {
    void proxyPublicStream(req, res);
  });

  // Erro numa rota vira resposta, nunca queda do processo.
  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    console.error('Route error:', err instanceof Error ? err.message : String(err));
    if (res.headersSent) { next(err); return; }
    res.status(500).json({ error: 'Erro interno.' });
  });

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'Rota não encontrada.' });
        return;
      }
      const indexHtml = path.resolve(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build missing');
      }
    });
  }

  const httpServer = http.createServer(app);
  httpServer.on('upgrade', (req, socket, head) => {
    if ((req.url || '').startsWith('/api/browser-ws/')) {
      void handleBrowserWsUpgrade(req, socket as import('net').Socket, head, verifyMediaToken);
    } else {
      socket.destroy();
    }
  });
  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    console.error('Server error:', err.code || err.message);
  });

  await listenWithRetry(httpServer, PORT);
  console.log(`YuCine server running on http://0.0.0.0:${PORT}`);

  const shutdown = async () => {
    await disconnectAllTelegramClients().catch(() => undefined);
    httpServer.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.once('SIGTERM', () => void shutdown());
  process.once('SIGINT', () => void shutdown());
}

bootstrap().catch((err) => {
  console.error('Failed to start YuCine server:', err instanceof Error ? err.message : 'Unknown error');
  process.exit(1);
});
