// Prioridade do player no servidor: enquanto o cliente avisa que está
// tocando (heartbeat), indexação/materialização de fundo e busca de
// fundo do Telegram esperam. O stream fica com banda/sessão só para ele.
const activeUntil = new Map<string, number>();

export function markPlaybackActive(uid: string, active: boolean): void {
  if (!uid) return;
  if (active) activeUntil.set(uid, Date.now() + 45_000);
  else activeUntil.delete(uid);
}

export function isPlaybackActiveServer(uid?: string): boolean {
  const now = Date.now();
  if (uid) return (activeUntil.get(uid) || 0) > now;
  for (const [key, until] of activeUntil) {
    if (until > now) return true;
    activeUntil.delete(key);
  }
  return false;
}

export async function waitForPlaybackIdleServer(uid?: string, maxWaitMs = 15_000): Promise<void> {
  // Prioridade no começo do stream, sem fonte parada para sempre atrás
  // de heartbeat/mini player de qualquer pessoa.
  const deadline = Date.now() + Math.max(0, maxWaitMs);
  while (isPlaybackActiveServer(uid) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(1000, Math.max(0, deadline - Date.now()))));
  }
}
