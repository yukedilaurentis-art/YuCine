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
  verifyInternalStreamToken,
  verifyMediaToken,
  type AuthedRequest,
} from './server/auth.js';
import {
  getPublicSourceChannels,
  proxyPublicPoster,
  proxyPublicStream,
  searchInternetArchive,
  searchNasaVideos,
  searchPexelsVideos,
  searchPixabayVideos,
  searchWikimediaCommons,
} from './server/publicSources.js';
import {
  disconnectAllTelegramClients,
  disconnectTelegram,
  getChannelPhotoBuffer,
  getChannelVideos,
  getTelegramStatus,
  getVideoPosterBuffer,
  listFollowedChannels,
  searchTelegramVideos,
  sendTelegramCode,
  signInTelegram,
  streamTelegramVideo,
  transcodeTelegramVideo,
} from './server/telegram.js';

const PORT = Number(process.env.PORT || 3000);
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
  app.use(express.json({ limit: '64kb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/media-token', requireFirebaseAuth, requireNonAnonymous, (req: AuthedRequest, res) => {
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
    const channels = await listFollowedChannels(uid, mediaToken);
    res.json({ channels });
  });

  app.get('/api/telegram/channels/:channelId/videos', requireFirebaseAuth, requireNonAnonymous, async (req: AuthedRequest, res) => {
    const uid = req.user!.uid;
    const channelId = String(req.params.channelId || '');
    if (!/^-?\d{1,24}$/.test(channelId)) {
      res.status(400).json({ error: 'Canal inválido.' });
      return;
    }
    const offsetId = Math.max(0, Number.parseInt(String(req.query.offsetId || '0'), 10) || 0);
    const limit = Math.min(40, Math.max(1, Number.parseInt(String(req.query.limit || '24'), 10) || 24));
    const mediaToken = issueMediaToken(uid);
    const data = await getChannelVideos(uid, channelId, mediaToken, offsetId, limit);
    res.json(data);
  });

  app.get('/api/telegram/search', requireFirebaseAuth, requireNonAnonymous, async (req: AuthedRequest, res) => {
    const uid = req.user!.uid;
    const q = String(req.query.q || '').trim().slice(0, 100);
    const channelId = req.query.channelId ? String(req.query.channelId) : undefined;
    if (channelId && !/^-?\d{1,24}$/.test(channelId)) {
      res.status(400).json({ error: 'Canal inválido.' });
      return;
    }
    const mediaToken = issueMediaToken(uid);
    const items = await searchTelegramVideos(uid, q, mediaToken, channelId, channelId ? 24 : 10);
    res.json({ items });
  });

  app.get('/api/telegram/channel-photo/:channelId', async (req, res) => {
    const uid = verifyMediaToken(String(req.query.mt || ''));
    const channelId = String(req.params.channelId || '');
    if (!uid || !/^-?\d{1,24}$/.test(channelId)) {
      res.status(401).end();
      return;
    }
    const buf = await getChannelPhotoBuffer(uid, channelId);
    if (!buf) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', buf.contentType);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(buf.data);
  });

  app.get('/api/telegram/poster/:channelId/:messageId', async (req, res) => {
    const uid = verifyMediaToken(String(req.query.mt || ''));
    const channelId = String(req.params.channelId || '');
    const messageId = Number.parseInt(String(req.params.messageId || ''), 10);
    if (!uid || !/^-?\d{1,24}$/.test(channelId) || !Number.isFinite(messageId) || messageId <= 0) {
      res.status(401).end();
      return;
    }
    const buf = await getVideoPosterBuffer(uid, channelId, messageId);
    if (!buf) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', buf.contentType);
    res.setHeader('Cache-Control', 'private, max-age=86400');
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
    if (!uid || !/^-?\d{1,24}$/.test(channelId) || !Number.isFinite(messageId) || messageId <= 0) {
      res.status(401).json({ error: 'Sessão necessária.' });
      return;
    }
    await streamTelegramVideo(req, res, uid, channelId, messageId);
  });

  app.get('/api/telegram/transcode/:channelId/:messageId', async (req, res) => {
    const uid = verifyMediaToken(String(req.query.mt || ''));
    const channelId = String(req.params.channelId || '');
    const messageId = Number.parseInt(String(req.params.messageId || ''), 10);
    if (!uid || !/^-?\d{1,24}$/.test(channelId) || !Number.isFinite(messageId) || messageId <= 0) {
      res.status(401).json({ error: 'Sessão necessária.' });
      return;
    }
    await transcodeTelegramVideo(req, res, uid, channelId, messageId, PORT);
  });

  app.get('/api/public/sources', (_req, res) => {
    res.json({ sources: getPublicSourceChannels() });
  });

  app.get('/api/public/catalog', async (req, res) => {
    const source = String(req.query.source || 'all');
    const q = String(req.query.q || '').trim().slice(0, 100);
    const limit = Math.min(24, Math.max(4, Number.parseInt(String(req.query.limit || '12'), 10) || 12));

    if (source === 'archive') {
      res.json({ items: await searchInternetArchive(q, limit) });
      return;
    }
    if (source === 'wikimedia') {
      res.json({ items: await searchWikimediaCommons(q, limit) });
      return;
    }
    if (source === 'nasa') {
      res.json({ items: await searchNasaVideos(q, limit) });
      return;
    }
    if (source === 'pexels') {
      res.json({ items: await searchPexelsVideos(q, limit) });
      return;
    }
    if (source === 'pixabay') {
      res.json({ items: await searchPixabayVideos(q, limit) });
      return;
    }

    const lists = await Promise.all([
      searchInternetArchive(q, Math.ceil(limit * 0.45)),
      searchNasaVideos(q, Math.ceil(limit * 0.35)),
      searchWikimediaCommons(q, Math.ceil(limit * 0.35)),
      searchPexelsVideos(q, 4),
      searchPixabayVideos(q, 4),
    ]);
    const mixed: typeof lists[number] = [];
    const maxLen = Math.max(...lists.map((l) => l.length));
    for (let i = 0; i < maxLen; i++) {
      for (const l of lists) {
        if (l[i]) mixed.push(l[i]);
      }
    }
    res.json({ items: mixed });
  });

  app.get('/api/public/poster', (req, res) => {
    void proxyPublicPoster(req, res);
  });

  app.get('/api/public/stream', (req, res) => {
    void proxyPublicStream(req, res);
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
