import { spawn, type ChildProcessByStdio } from 'child_process';
import type { Readable } from 'stream';
import type { Response } from 'express';

export interface FfmpegRetryOptions {
  // Sem o primeiro byte nesse prazo, a tentativa é morta e outra
  // rota/rodada assume: conversão pendurada não segura o player.
  firstByteTimeoutMs?: number;
  // Depois de começar, silêncio maior que isso encerra a resposta
  // para o watchdog do player pedir de novo da posição atual, em
  // vez de deixar o stream aberto sem entregar nada.
  idleTimeoutMs?: number;
  retryDelaysMs?: number[];
}

const DEFAULT_FIRST_BYTE_TIMEOUT_MS = 15000;
const DEFAULT_IDLE_TIMEOUT_MS = 25000;

// Falha determinística (arquivo/codec que o ffmpeg nunca vai abrir)
// não melhora repetindo os mesmos argumentos: responde logo para o
// player trocar de rota, sem gastar as rodadas idênticas.
const PERMANENT_FFMPEG_ERROR_RE =
  /(invalid data found|moov atom not found|unknown decoder|unknown encoder|codec .* not currently supported|unsupported codec|invalid argument|no such file or directory|permission denied|protocol .* not found)/i;

// Conversão que falha antes do primeiro byte tenta de novo sozinha no
// servidor (token/trecho passageiro do Telegram, Drive ou site), sem
// devolver erro para o player pedir ação da pessoa. Tentativas são
// finitas (attempt < 2), com espera crescente e jitter; stderr é
// sempre consumido (pipe cheio travava o ffmpeg no meio da conversão)
// e primeiro byte/ociosidade têm timeout.
export function streamFfmpegWithRetry(
  res: Response,
  args: string[],
  options: FfmpegRetryOptions = {},
): void {
  const firstByteTimeoutMs = Math.max(250, options.firstByteTimeoutMs || DEFAULT_FIRST_BYTE_TIMEOUT_MS);
  const idleTimeoutMs = Math.max(250, options.idleTimeoutMs || DEFAULT_IDLE_TIMEOUT_MS);
  const retryDelaysMs = options.retryDelaysMs?.length ? options.retryDelaysMs : [400, 1200];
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
    let gotFirstByte = false;
    let waitingDrain = false;
    let stderrTail = '';
    let firstByteTimer: NodeJS.Timeout | null = null;
    let idleTimer: NodeJS.Timeout | null = null;

    const clearTimers = () => {
      if (firstByteTimer) clearTimeout(firstByteTimer);
      if (idleTimer) clearTimeout(idleTimer);
      firstByteTimer = null;
      idleTimer = null;
    };

    const fail = (permanent = false) => {
      if (settled || closed) return;
      settled = true;
      clearTimers();
      if (proc === current && !current.killed) current.kill('SIGKILL');
      if (!headersSent && !permanent && attempt < 2) {
        attempt += 1;
        const base = retryDelaysMs[Math.min(attempt - 1, retryDelaysMs.length - 1)] || 400;
        // Jitter evita todas as conversões repetirem no mesmo instante
        // depois de uma queda do servidor de origem.
        retryTimer = setTimeout(start, base + Math.floor(Math.random() * 250));
        return;
      }
      if (!headersSent) {
        res.status(502).json({ error: 'Não foi possível converter este vídeo.' });
      } else if (!res.writableEnded) {
        res.end();
      }
    };

    const armIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (settled || closed || current !== proc) return;
        // Pausado esperando o cliente drenar não é ociosidade da
        // origem: espera outro ciclo em vez de matar a conversão.
        if (waitingDrain) {
          armIdleTimer();
          return;
        }
        fail(true);
      }, idleTimeoutMs);
    };

    firstByteTimer = setTimeout(() => {
      if (settled || closed || current !== proc || gotFirstByte) return;
      // Pendurou antes do primeiro byte: mata e tenta outra rodada
      // (finita); se já entregou algo, quem manda é o idle timeout.
      fail(false);
    }, firstByteTimeoutMs);

    // stderr sempre drenado, guardando só o rabo para classificar a
    // falha. Nunca vai para log/resposta: pode conter URL com token.
    current.stderr.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-8192);
    });
    current.stdout.on('data', (chunk: Buffer) => {
      if (closed || current !== proc || settled) return;
      if (!gotFirstByte) {
        gotFirstByte = true;
        if (firstByteTimer) clearTimeout(firstByteTimer);
        firstByteTimer = null;
      }
      armIdleTimer();
      if (!headersSent) {
        headersSent = true;
        res.status(200);
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Accel-Buffering', 'no');
      }
      if (!res.write(chunk)) {
        waitingDrain = true;
        current.stdout.pause();
        res.once('drain', () => {
          waitingDrain = false;
          if (!closed && current === proc && !settled) {
            armIdleTimer();
            current.stdout.resume();
          }
        });
      }
    });
    current.on('close', (code) => {
      if (settled || closed) return;
      // Saída limpa depois de entregar bytes é fim normal do stream.
      if (headersSent && code === 0) {
        settled = true;
        clearTimers();
        if (!res.writableEnded) res.end();
        return;
      }
      fail(PERMANENT_FFMPEG_ERROR_RE.test(stderrTail));
    });
    current.on('error', (err: NodeJS.ErrnoException) => {
      // ffmpeg ausente/sem permissão não se resolve repetindo igual.
      fail(err?.code === 'ENOENT' || err?.code === 'EACCES');
    });
  };

  start();
}
