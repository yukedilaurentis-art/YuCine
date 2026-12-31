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

export async function waitForPlaybackIdleServer(uid?: string): Promise<void> {
  while (isPlaybackActiveServer(uid)) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
