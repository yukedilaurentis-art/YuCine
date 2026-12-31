// Prioridade do player: enquanto um filme/episódio está abrindo ou
// tocando, trabalho de fundo (completar série, atualizar fontes,
// aquecer capas) espera. Era isso que roubava banda/sessão do Telegram
// bem na hora do toque e o episódio demorava horrores ou nem começava.
let activeCount = 0;
const waiters = new Set<() => void>();

export function beginPlaybackActivity(): () => void {
  activeCount += 1;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    activeCount = Math.max(0, activeCount - 1);
    if (activeCount === 0) {
      for (const wake of [...waiters]) wake();
      waiters.clear();
    }
  };
}

export function isPlaybackActive(): boolean {
  return activeCount > 0;
}

export async function waitForPlaybackIdle(maxWaitMs = 15_000): Promise<void> {
  // Prioridade no começo da reprodução, sem travar a fonte para sempre:
  // mini player aberto não pode impedir atualização/materialização.
  const deadline = Date.now() + Math.max(0, maxWaitMs);
  while (activeCount > 0 && Date.now() < deadline) {
    await new Promise<void>((resolve) => {
      const wake = () => {
        window.clearTimeout(timer);
        waiters.delete(wake);
        resolve();
      };
      const timer = window.setTimeout(wake, Math.max(0, deadline - Date.now()));
      waiters.add(wake);
    });
  }
}
