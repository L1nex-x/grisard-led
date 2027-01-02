import { X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';

interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  headerLeft?: ReactNode;
  instantBody?: boolean;
  fixedHeight?: boolean;
  /** Если true, прокрутка управляется слоями внутри children (для GPU Drill-Down стека) */
  rawBody?: boolean;
  /** Если true, содержимое остаётся смонтированным в закрытом <dialog> (display:none) для 0 мс повторного открытия и 0 Long Tasks при закрытии */
  keepMounted?: boolean;
  /** Вызывается сразу в начале закрытия <dialog>, позволяя мягко разгрузить скрытые подслои до завершения 180 мс анимации */
  onBeforeClose?: () => void;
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
export function ModalDialog({
  open,
  onClose,
  title,
  subtitle,
  headerLeft,
  instantBody = false,
  fixedHeight = false,
  rawBody = false,
  keepMounted = false,
  onBeforeClose,
  children,
}: ModalDialogProps) {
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
    if (keepMounted) return;
    clearUnmountTimer();
    unmountTimerRef.current = window.setTimeout(() => {
      unmountTimerRef.current = null;
      setMounted(false);
    }, 480);
  }, [clearUnmountTimer, keepMounted]);

  const requestClose = useCallback(() => {
    const dialog = dialogRef.current;
    if (!dialog?.open) return;
    onBeforeClose?.();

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
      if (!keepMounted) setMounted(false);
      return;
    }
    void Promise.race([
      Promise.allSettled(animations.map((a) => a.finished)),
      new Promise((r) => window.setTimeout(r, 300)),
    ]).then(() => {
      if (!dialog.hasAttribute('data-closing')) return;
      dialog.removeAttribute('data-closing');
      if (dialog.open) dialog.close();
      if (!keepMounted) setMounted(false);
    });
  }, [scheduleUnmount, keepMounted, onBeforeClose]);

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
      // Развязываем монтаж содержимого шторки от нативного top-layer showModal() -> 0 Long Tasks на 4× CPU
      const mountTimer = window.setTimeout(
        () => {
          setMounted(true);
        },
        instantBody ? 48 : 55,
      );
      return () => window.clearTimeout(mountTimer);
    }
    if (dialog.open) {
      requestClose();
    } else if (mounted) {
      scheduleUnmount();
    }
  }, [open, mounted, instantBody, clearUnmountTimer, requestClose, scheduleUnmount]);

  useEffect(() => () => clearUnmountTimer(), [clearUnmountTimer]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      pauseCanvasDuringSheetTransition(280);
      dialog.removeAttribute('data-closing');
      dialog.returnValue = '';
      scheduleUnmount();
      // Развязываем React root re-render от поштучной разгрузки скрытых панелей и закрытия <dialog>
      window.setTimeout(onClose, 165);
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
      className={fixedHeight ? 'app-sheet app-sheet-fixed' : 'app-sheet'}
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="flex shrink-0 justify-center pt-3 pb-1" aria-hidden="true">
        <span className="h-1 w-9 rounded-full bg-ink-subtle/45" />
      </div>

      <div
        className={`flex shrink-0 items-center justify-between gap-2.5 border-b border-line px-5 ${
          fixedHeight ? 'h-[62px]' : 'pt-2 pb-3.5'
        }`}
        style={{ contain: 'layout style' }}
      >
        {headerLeft ? <div className="shrink-0">{headerLeft}</div> : null}
        <div className="min-w-0 flex-1">
          <h2
            id={titleId}
            className="font-display truncate text-[19px] leading-tight font-medium text-ink"
          >
            {title}
          </h2>
          {subtitle ? (
            <p className="mt-0.5 truncate text-[13px] leading-snug text-ink-muted">{subtitle}</p>
          ) : null}
        </div>
        <button
          type="button"
          onClick={requestClose}
          aria-label="Закрыть"
          className="btn-tonal flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-ink-muted"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div
        ref={bodyRef}
        className={
          rawBody
            ? 'relative min-h-0 flex-1 overflow-hidden'
            : `safe-bottom-sheet overflow-y-auto px-5 pt-4 ${fixedHeight ? 'min-h-0 flex-1' : ''}`
        }
        style={{ contain: rawBody || fixedHeight ? 'strict' : 'layout style' }}
      >
        {mounted ? (typeof children === 'function' ? children() : children) : null}
      </div>
    </dialog>
  );
}
