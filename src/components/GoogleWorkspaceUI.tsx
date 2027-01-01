import React from 'react';
import { Loader2, X } from 'lucide-react';

export const GoogleLogoSvg: React.FC<{ className?: string }> = ({ className = 'h-5 w-5' }) => (
  <svg viewBox="0 0 48 48" className={`shrink-0 ${className}`} aria-hidden="true">
    <path
      fill="#EA4335"
      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
    />
    <path
      fill="#4285F4"
      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
    />
    <path
      fill="#FBBC05"
      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
    />
    <path
      fill="#34A853"
      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
    />
  </svg>
);

export const GoogleConnectCard: React.FC<{
  icon: React.ReactNode;
  title: string;
  description: string;
  busy: boolean;
  error?: string;
  onConnect: () => void;
}> = ({ icon, title, description, busy, error, onConnect }) => (
  <div className="mx-auto mt-10 max-w-md rounded-[28px] yc-glass-panel px-6 py-9 text-center">
    <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl yc-icon-ring text-[var(--yc-text)]">
      {icon}
    </div>
    <h2 className="mt-4 font-display text-[19px] font-semibold text-[var(--yc-text)]">{title}</h2>
    <p className="mt-2 text-[13.5px] leading-relaxed yc-muted">{description}</p>
    {error && (
      <p className="mt-3 text-[13px] font-medium text-rose-400" role="alert">
        {error}
      </p>
    )}
    <button
      type="button"
      disabled={busy}
      onClick={onConnect}
      className="gsi-material-button mt-6 inline-flex h-12 items-center justify-center gap-3 rounded-full border border-neutral-300 bg-white px-6 text-[14.5px] font-semibold text-neutral-800 shadow-md transition hover:bg-neutral-50 active:scale-[0.98] disabled:opacity-60"
    >
      {busy ? <Loader2 className="h-5 w-5 animate-spin text-neutral-700" /> : <GoogleLogoSvg />}
      <span>{busy ? 'Conectando...' : 'Continuar com o Google'}</span>
    </button>
  </div>
);

export const WorkspaceConfirmModal: React.FC<{
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}> = ({
  open,
  title,
  description,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  destructive = false,
  busy = false,
  onCancel,
  onConfirm,
}) => {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 px-5 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ws-confirm-title"
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div
        className="w-full max-w-[360px] rounded-[26px] yc-glass-panel p-5 text-[var(--yc-text)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <h3 id="ws-confirm-title" className="font-display text-[17px] font-semibold leading-snug">
            {title}
          </h3>
          <button
            type="button"
            aria-label="Fechar"
            disabled={busy}
            onClick={onCancel}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full yc-surface yc-muted disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mt-2.5 text-[13.5px] leading-relaxed yc-muted">{description}</p>
        <div className="mt-5 flex gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="flex h-11 flex-1 items-center justify-center rounded-full yc-surface text-[14px] font-medium text-[var(--yc-text)] disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`flex h-11 flex-1 items-center justify-center gap-2 rounded-full text-[14px] font-semibold text-white disabled:opacity-60 ${
              destructive
                ? 'bg-rose-600 hover:bg-rose-500'
                : 'bg-gradient-to-r from-blue-600 to-violet-600'
            }`}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>{confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
