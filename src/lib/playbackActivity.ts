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

export async function waitForPlaybackIdle(): Promise<void> {
  while (activeCount > 0) {
    await new Promise<void>((resolve) => waiters.add(resolve));
  }
}
