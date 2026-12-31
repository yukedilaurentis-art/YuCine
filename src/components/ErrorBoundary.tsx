import React from 'react';

interface State {
  hasError: boolean;
  attempts: number;
}

// Se algo quebrar numa parte, tenta de novo sozinho algumas vezes.
// Nunca fica tela preta vazia: se continuar quebrando, mostra o nome
// do app e um botão para recarregar (limpando o cache do PWA).
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { hasError: false, attempts: 0 };
  private timer: number | undefined;

  static getDerivedStateFromError(): Partial<State> {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    console.error('YuCine error boundary:', error.message);
    if (this.state.attempts >= 3) return;
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.setState((prev) => ({ hasError: false, attempts: prev.attempts + 1 }));
    }, 700 + this.state.attempts * 700);
  }

  componentWillUnmount() {
    window.clearTimeout(this.timer);
  }

  private reload = async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    } catch { /* segue para recarregar */ }
    try {
      const regs = await navigator.serviceWorker?.getRegistrations();
      await Promise.all((regs || []).map((r) => r.update().catch(() => undefined)));
    } catch { /* segue para recarregar */ }
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            position: 'fixed', inset: 0, background: '#000', color: '#f5f5f7',
            display: 'flex', flexDirection: 'column', alignItems: 'center',
            justifyContent: 'center', gap: 18, padding: 24, textAlign: 'center',
            fontFamily: '-apple-system, BlinkMacSystemFont, sans-serif', zIndex: 9999,
          }}
        >
          <div style={{ fontSize: 34, fontWeight: 700, letterSpacing: -0.5 }}>
            Yu<span style={{ color: '#a855f7' }}>Cine</span>
          </div>
          <div style={{ fontSize: 15, color: '#a1a1aa', maxWidth: 300 }}>
            Algo travou ao abrir. Toque para recarregar o aplicativo.
          </div>
          <button
            type="button"
            onClick={() => void this.reload()}
            style={{
              background: '#9333ea', color: '#fff', border: 'none', borderRadius: 999,
              padding: '13px 30px', fontSize: 16, fontWeight: 600, cursor: 'pointer',
            }}
          >
            Recarregar
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
