import { spawn, type ChildProcessByStdio } from 'child_process';
import type { Readable } from 'stream';
import type { Response } from 'express';

// Conversão que falha antes do primeiro byte tenta de novo sozinha no
// servidor (token/trecho passageiro do Telegram, Drive ou site), sem
// devolver erro para o player pedir ação da pessoa.
export function streamFfmpegWithRetry(res: Response, args: string[]): void {
  let headersSent = false;
  let closed = false;
  let attempt = 0;
  let proc: ChildProcessByStdio<null, Readable, Readable> | null = null;
  let retryTimer: NodeJS.Timeout | null = null;

  const cleanup = () => {
    closed = true;
    if (retryTimer) clearTimeout(retryTimer);
    if (proc && !proc.killed) proc.kill('SIGKILL');
  };
  res.on('close', () => {
    if (!res.writableFinished) cleanup();
  });

  const start = () => {
    if (closed) return;
    const current = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    proc = current;
    let settled = false;
    const fail = () => {
      if (settled || closed) return;
      settled = true;
      if (!headersSent && attempt < 2) {
        attempt += 1;
        retryTimer = setTimeout(start, attempt === 1 ? 400 : 1200);
        return;
      }
      if (!headersSent) {
        res.status(502).json({ error: 'Não foi possível converter este vídeo.' });
      } else if (!res.writableEnded) {
        res.end();
      }
    };
    current.stdout.on('data', (chunk: Buffer) => {
      if (closed || current !== proc) return;
      if (!headersSent) {
        headersSent = true;
        res.status(200);
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Accel-Buffering', 'no');
      }
      if (!res.write(chunk)) {
        current.stdout.pause();
        res.once('drain', () => {
          if (!closed && current === proc) current.stdout.resume();
        });
      }
    });
    current.on('close', fail);
    current.on('error', fail);
  };

  start();
}
