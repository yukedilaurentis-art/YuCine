import React from 'react';

interface State {
  hasError: boolean;
  attempts: number;
}

// Nunca mostra tela de erro nem recarrega a pagina: se algo quebrar numa
// parte, espera um instante e tenta renderizar de novo sozinho.
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { hasError: false, attempts: 0 };
  private timer: number | undefined;

  static getDerivedStateFromError(): Partial<State> {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    console.error('YuCine error boundary:', error.message);
    if (this.state.attempts >= 6) return;
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.setState((prev) => ({ hasError: false, attempts: prev.attempts + 1 }));
    }, 700 + this.state.attempts * 700);
  }

  componentWillUnmount() {
    window.clearTimeout(this.timer);
  }

  render() {
    if (this.state.hasError) {
      return <div className="fixed inset-0 bg-black" aria-hidden="true" />;
    }
    return this.props.children;
  }
}
