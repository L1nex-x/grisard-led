import { X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';

interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode | (() => ReactNode);
}

let modalTransitionPauseUntilMs = 0;

/** Сигнал фоновым Canvas-анимациям пропустить 2D-отрисовку на время въезда/выезда шторки (BLE-стрим не прерывается) */
export function isModalTransitionPaused(): boolean {
  return typeof performance !== 'undefined' && performance.now() < modalTransitionPauseUntilMs;
}

function pauseCanvasDuringSheetTransition(durationMs = 280): void {
  if (typeof performance !== 'undefined') {
    modalTransitionPauseUntilMs = Math.max(
      modalTransitionPauseUntilMs,
      performance.now() + durationMs,
    );
  }
}

function supportsTopLayerExit(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.CSS?.supports?.('overlay', 'auto')) &&
    Boolean(window.CSS?.supports?.('transition-behavior', 'allow-discrete'))
  );
}

/**
 * Нативная шторка Bottom Sheet на базе <dialog> (Modern Web Guidance + ДНК «Формы»):
 * — Плавный выезд снизу и быстрый чистый уход (0 blur, только GPU transform + opacity);
 * — Содержимое остаётся в DOM до конца анимации закрытия (без пустых кадров);
 * — Light-dismiss через closedby="any" + fallback для браузеров без поддержки.
 */
export function ModalDialog({ open, onClose, title, subtitle, children }: ModalDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const unmountTimerRef = useRef<number | null>(null);
  const titleId = useId();

  const [mounted, setMounted] = useState(open);

  const clearUnmountTimer = useCallback(() => {
    if (unmountTimerRef.current !== null) {
      window.clearTimeout(unmountTimerRef.current);
      unmountTimerRef.current = null;
    }
  }, []);

  const scheduleUnmount = useCallback(() => {
    clearUnmountTimer();
    unmountTimerRef.current = window.setTimeout(() => {
      unmountTimerRef.current = null;
      setMounted(false);
    }, 390);
  }, [clearUnmountTimer]);

  const requestClose = useCallback(() => {
    const dialog = dialogRef.current;
    if (!dialog?.open) return;

    if (supportsTopLayerExit()) {
      dialog.close();
      scheduleUnmount();
      return;
    }

    if (dialog.hasAttribute('data-closing')) return;
    dialog.setAttribute('data-closing', '');
    const animations = dialog.getAnimations({ subtree: true });
    if (animations.length === 0) {
      dialog.removeAttribute('data-closing');
      dialog.close();
      setMounted(false);
      return;
    }
    void Promise.race([
      Promise.allSettled(animations.map((a) => a.finished)),
      new Promise((r) => window.setTimeout(r, 300)),
    ]).then(() => {
      if (!dialog.hasAttribute('data-closing')) return;
      dialog.removeAttribute('data-closing');
      if (dialog.open) dialog.close();
      setMounted(false);
    });
  }, [scheduleUnmount]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      clearUnmountTimer();
      pauseCanvasDuringSheetTransition(300);
      if (!dialog.open) {
        dialog.removeAttribute('data-closing');
        dialog.showModal();
      }
      // Монтируем содержимое шторки в отдельном macrotask после showModal() — 0 forced reflow и 0 Long Tasks
      const mountTimer = window.setTimeout(() => {
        if (bodyRef.current && bodyRef.current.scrollTop !== 0) {
          bodyRef.current.scrollTop = 0;
        }
        setMounted(true);
      }, 45);
      return () => window.clearTimeout(mountTimer);
    }
    if (dialog.open) {
      requestClose();
    } else if (mounted) {
      scheduleUnmount();
    }
  }, [open, mounted, clearUnmountTimer, requestClose, scheduleUnmount]);

  useEffect(() => () => clearUnmountTimer(), [clearUnmountTimer]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      pauseCanvasDuringSheetTransition(280);
      dialog.removeAttribute('data-closing');
      dialog.returnValue = '';
      scheduleUnmount();
      // Развязываем React root re-render от нативного top-layer закрытия <dialog> (0 Long Tasks на Escape/backdrop)
      window.setTimeout(onClose, 65);
    };

    const handleCancel = (event: Event) => {
      if (!supportsTopLayerExit()) {
        event.preventDefault();
        requestClose();
      }
    };

    dialog.addEventListener('close', handleClose);
    dialog.addEventListener('cancel', handleCancel);

    if ('closedBy' in HTMLDialogElement.prototype) {
      return () => {
        dialog.removeEventListener('close', handleClose);
        dialog.removeEventListener('cancel', handleCancel);
      };
    }

    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom
      );
    };

    const handlePointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const handlePointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && dialog.open) {
        requestClose();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', handlePointerDown);
    dialog.addEventListener('pointerup', handlePointerUp);

    return () => {
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('pointerdown', handlePointerDown);
      dialog.removeEventListener('pointerup', handlePointerUp);
    };
  }, [onClose, requestClose, scheduleUnmount]);

  return (
    <dialog
      ref={dialogRef}
      className="app-sheet"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="flex shrink-0 justify-center pt-3 pb-1" aria-hidden="true">
        <span className="h-1 w-9 rounded-full bg-ink-subtle/45" />
      </div>

      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-line px-5 pt-2 pb-3.5">
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="font-display text-[19px] leading-tight font-medium text-ink">
            {title}
          </h2>
          {subtitle ? (
            <p className="mt-0.5 text-[13px] leading-snug text-ink-muted">{subtitle}</p>
          ) : null}
        </div>
        <button
          type="button"
          onClick={requestClose}
          aria-label="Закрыть"
          className="btn-tonal flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] text-ink-muted"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div ref={bodyRef} className="safe-bottom-sheet overflow-y-auto px-5 pt-4">
        {mounted ? (typeof children === 'function' ? children() : children) : null}
      </div>
    </dialog>
  );
}
