export function getGreeting(): { text: string; isNight: boolean } {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 12) return { text: 'Bom dia', isNight: false };
  if (hour >= 12 && hour < 18) return { text: 'Boa tarde', isNight: false };
  return { text: 'Boa noite', isNight: true };
}

export function formatDuration(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}:${String(s).padStart(2, '0')}`;
  return `0:${String(s).padStart(2, '0')}`;
}

export function formatRemaining(positionSec: number, durationSec: number): string {
  const rem = Math.max(0, Math.round((durationSec || 0) - (positionSec || 0)));
  if (rem <= 0) return '';
  const h = Math.floor(rem / 3600);
  const m = Math.max(1, Math.floor((rem % 3600) / 60));
  if (h > 0) return `${h}h ${m}min restantes`;
  return `${m}min restantes`;
}

export function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1).replace('.', ',')} GB`;
}

export function isSafeMediaUrl(url?: string): boolean {
  if (!url) return false;
  return url.startsWith('/api/') || url.startsWith('blob:') || /^https?:\/\//i.test(url);
}

// Paletas vivas o bastante para o fundo sem capa nunca parecer vazio/preto,
// escuras o bastante para o titulo branco continuar legivel.
const POSTER_PALETTES = [
  ['#3b1d8f', '#9333ea'],
  ['#0e4d64', '#14b8a6'],
  ['#6d28d9', '#db2777'],
  ['#1e40af', '#38bdf8'],
  ['#7c2d12', '#f97316'],
  ['#14532d', '#22c55e'],
  ['#831843', '#ec4899'],
  ['#312e81', '#6366f1'],
];

export function posterGradientFor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  const idx = Math.abs(hash) % POSTER_PALETTES.length;
  const [a, b] = POSTER_PALETTES[idx];
  return `linear-gradient(145deg, ${a} 0%, ${b} 100%)`;
}

export function mapAuthError(code?: string): string {
  switch (code) {
    case 'auth/invalid-email':
      return 'E-mail inválido.';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'E-mail ou senha incorretos.';
    case 'auth/email-already-in-use':
      return 'Este e-mail já está cadastrado.';
    case 'auth/weak-password':
      return 'A senha precisa ter pelo menos 6 caracteres.';
    case 'auth/popup-closed-by-user':
      return 'Login cancelado.';
    case 'auth/too-many-requests':
      return 'Muitas tentativas. Aguarde um instante.';
    case 'auth/operation-not-allowed':
      return 'Ative este método de login no console do Firebase.';
    default:
      return 'Não foi possível entrar. Tente novamente.';
  }
}
