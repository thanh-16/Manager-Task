import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, RotateCcw, X } from 'lucide-react';
import { useWorkspaceStore, type ToastItem } from '../store/useWorkspaceStore';

function ToastRow({ toast }: { toast: ToastItem }) {
  const dismissToast = useWorkspaceStore((s) => s.dismissToast);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const [isRunning, setIsRunning] = useState(false);
  const runningRef = useRef(false);

  const duration = toast.durationMs ?? (toast.action ? 6000 : 3500);

  useEffect(() => {
    if (duration <= 0 || isRunning) return;
    const timer = window.setTimeout(() => {
      dismissToast(toast.id);
    }, duration);
    return () => {
      window.clearTimeout(timer);
    };
  }, [toast.id, duration, isRunning, dismissToast]);

  const handleActionClick = async () => {
    if (!toast.action || runningRef.current) return;
    runningRef.current = true;
    setIsRunning(true);
    try {
      await toast.action.onClick();
      dismissToast(toast.id);
    } catch (err) {
      runningRef.current = false;
      setIsRunning(false);
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Không thể hoàn tác thao tác này.';
      pushToast({ message, variant: 'error' });
    }
  };

  const variantBorder =
    toast.variant === 'success'
      ? 'border-success/35'
      : toast.variant === 'error'
        ? 'border-danger/40'
        : toast.variant === 'info'
          ? 'border-accent/35'
          : 'border-line';

  const variantIcon =
    toast.variant === 'success' ? (
      <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
    ) : toast.variant === 'error' ? (
      <AlertCircle className="h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
    ) : toast.variant === 'info' ? (
      <Info className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
    ) : null;

  return (
    <div
      className={`pointer-events-auto flex items-center gap-2.5 rounded-xl border bg-bg px-3.5 py-2.5 text-sm text-ink shadow-xl ${variantBorder}`}
    >
      {variantIcon}
      <span className="min-w-0 flex-1 break-words text-[13px] leading-snug">{toast.message}</span>
      {toast.action && (
        <button
          type="button"
          disabled={isRunning}
          onClick={() => void handleActionClick()}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-accent/35 bg-accent-soft px-2 py-1 text-xs font-medium text-accent transition-colors hover:bg-accent hover:text-white disabled:opacity-50"
        >
          <RotateCcw className="h-3 w-3" aria-hidden="true" />
          <span>{toast.action.label}</span>
        </button>
      )}
      <button
        type="button"
        aria-label="Đóng thông báo"
        onClick={() => dismissToast(toast.id)}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-ink"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

export function ToastViewport() {
  const toasts = useWorkspaceStore((s) => s.toasts);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="false"
      aria-label="Thông báo"
      data-print-hide="true"
      className="pointer-events-none fixed bottom-4 right-4 z-[70] flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2"
    >
      {toasts.map((toast) => (
        <ToastRow key={toast.id} toast={toast} />
      ))}
    </div>
  );
}
