import React from 'react';

interface State {
  hasError: boolean;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    console.error('YuCine error boundary:', error.message);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="fixed inset-0 flex flex-col items-center justify-center gap-4 bg-[#040814] px-6 text-center text-white">
          <h1 className="font-display text-xl font-semibold">Algo deu errado</h1>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="h-11 rounded-full bg-violet-600 px-6 text-sm font-semibold text-white"
          >
            Recarregar
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
