import React from 'react';

interface State {
  hasError: boolean;
  attempts: number;
}

// Recuperação silenciosa: registra o erro real no console e tenta remontar
// sem exibir tela de "algo travou" ou botão de recarregar para o usuário.
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { hasError: false, attempts: 0 };
  private retryTimer: number | undefined;
  private resetTimer: number | undefined;

  static getDerivedStateFromError(): Partial<State> {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('YuCine error boundary:', error?.message || error, error?.stack || '', info?.componentStack || '');
    window.clearTimeout(this.resetTimer);
    window.clearTimeout(this.retryTimer);
    if (this.state.attempts >= 5) return;
    const delay = Math.min(2000, 120 + this.state.attempts * 250);
    this.retryTimer = window.setTimeout(() => {
      this.setState((prev) => ({ hasError: false, attempts: prev.attempts + 1 }));
      this.resetTimer = window.setTimeout(() => {
        this.setState((prev) => (prev.hasError ? prev : { ...prev, attempts: 0 }));
      }, 10000);
    }, delay);
  }

  componentWillUnmount() {
    window.clearTimeout(this.retryTimer);
    window.clearTimeout(this.resetTimer);
  }

  render() {
    if (this.state.hasError) {
      return <div className="fixed inset-0 yc-bg" />;
    }
    return this.props.children;
  }
}

