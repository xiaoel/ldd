import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

export interface ResizeHandleSize {
  width: number;
  height: number;
}

export type ResizeAreaKey = 'quick_ask' | 'teleprompter' | 'skill_result';

export const RESIZE_STORAGE_KEYS: Record<ResizeAreaKey, string> = {
  quick_ask: 'island.resize.quick_ask',
  teleprompter: 'island.resize.teleprompter',
  skill_result: 'island.resize.skill_result',
};

export const POPUP_RESIZE_LIMITS: Record<
  ResizeAreaKey,
  { defaultHeight: number; minHeight: number; maxHeight: number }
> = {
  // Island popups live inside the fixed 820x640 transparent canvas, so cap
  // heights below the canvas limit to leave room for the dock offset.
  quick_ask: { defaultHeight: 256, minHeight: 180, maxHeight: 600 },
  teleprompter: { defaultHeight: 236, minHeight: 180, maxHeight: 600 },
  skill_result: { defaultHeight: 240, minHeight: 120, maxHeight: 360 },
};

/** Reads a persisted popup height so the first paint matches the saved size. */
export function loadPersistedResizeHeight(key: ResizeAreaKey): number {
  const limits = POPUP_RESIZE_LIMITS[key];
  return readStoredResizeSize(
    RESIZE_STORAGE_KEYS[key],
    { width: 0, height: limits.defaultHeight },
    limits.minHeight,
    limits.maxHeight,
  ).height;
}

interface ResizeHandleProps {
  /** localStorage key used to persist the user-resized size. */
  storageKey: string;
  /** Default size restored on double-click / first use. */
  defaultSize: ResizeHandleSize;
  minHeight: number;
  maxHeight: number;
  minWidth?: number;
  maxWidth?: number;
  /** `y` resizes height only (default), `xy` resizes width and height. */
  axis?: 'y' | 'xy';
  onChange?: (size: ResizeHandleSize) => void;
  className?: string;
  title?: string;
}

function clamp(value: number, lower: number, upper: number): number {
  return Math.min(upper, Math.max(lower, value));
}

export function readStoredResizeSize(
  storageKey: string,
  fallback: ResizeHandleSize,
  minHeight: number,
  maxHeight: number,
  minWidth?: number,
  maxWidth?: number,
): ResizeHandleSize {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<ResizeHandleSize> | null;
    if (!parsed || typeof parsed.height !== 'number') return fallback;
    return {
      width:
        typeof parsed.width === 'number'
          ? clamp(parsed.width, minWidth ?? parsed.width, maxWidth ?? parsed.width)
          : fallback.width,
      height: clamp(parsed.height, minHeight, maxHeight),
    };
  } catch {
    return fallback;
  }
}

/**
 * A small drag handle pinned to a panel's bottom-right corner.
 *
 * Pointer events are captured (and stopped) so resizing never bubbles into the
 * island's own drag-to-dock / click-to-expand handlers. The chosen size is
 * persisted to localStorage on pointer-up; double-click restores the default.
 */
export function ResizeHandle({
  storageKey,
  defaultSize,
  minHeight,
  maxHeight,
  minWidth,
  maxWidth,
  axis = 'y',
  onChange,
  className,
  title = '拖动调整高度，双击恢复默认',
}: ResizeHandleProps) {
  const [size, setSize] = useState<ResizeHandleSize>(() =>
    readStoredResizeSize(storageKey, defaultSize, minHeight, maxHeight, minWidth, maxWidth),
  );
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const lastEmittedRef = useRef<ResizeHandleSize | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  const emit = useCallback(
    (next: ResizeHandleSize) => {
      const prev = lastEmittedRef.current;
      if (prev && prev.width === next.width && prev.height === next.height) return;
      lastEmittedRef.current = next;
      onChange?.(next);
    },
    [onChange],
  );

  // Emit the size on mount only if it differs from the stored default, so
  // parents hear about a previously persisted size without overwriting baselines.
  useEffect(() => {
    if (size.height !== defaultSize.height || size.width !== defaultSize.width) {
      emit(size);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const persist = (value: ResizeHandleSize) => {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(value));
    } catch {
      // Ignore storage quota / privacy-mode failures
    }
  };

  const applySize = (next: ResizeHandleSize) => {
    sizeRef.current = next;
    setSize(next);
    emit(next);
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    cleanupRef.current?.();

    const target = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      target.setPointerCapture(pointerId);
    } catch {
      // Ignore synthetic or unsupported pointer capture environments
    }

    const startX = e.clientX;
    const startY = e.clientY;
    const start = { ...sizeRef.current };

    const cleanup = () => {
      try {
        if (target.hasPointerCapture(pointerId)) {
          target.releasePointerCapture(pointerId);
        }
      } catch {
        // Pointer already released
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      if (cleanupRef.current === cleanup) cleanupRef.current = null;
    };

    const onMove = (ev: globalThis.PointerEvent) => {
      if ((ev.buttons & 1) === 0) {
        cleanup();
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      const nextHeight = clamp(start.height + (ev.clientY - startY), minHeight, maxHeight);
      const nextWidth =
        axis === 'xy'
          ? clamp(start.width + (ev.clientX - startX), minWidth ?? start.width, maxWidth ?? start.width)
          : start.width;
      const next = { width: nextWidth, height: nextHeight };
      if (next.width === sizeRef.current.width && next.height === sizeRef.current.height) return;
      applySize(next);
    };

    const onEnd = (ev: globalThis.PointerEvent) => {
      ev.stopPropagation();
      cleanup();
      persist(sizeRef.current);
    };

    cleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  const handleDoubleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    cleanupRef.current?.();
    applySize(defaultSize);
    persist(defaultSize);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={title}
      title={title}
      onPointerDown={handlePointerDown}
      onDoubleClick={handleDoubleClick}
      onClick={(e) => e.stopPropagation()}
      className={`absolute bottom-1 right-1 z-20 flex h-4 w-4 cursor-nwse-resize touch-none select-none items-center justify-center rounded text-zinc-500 transition hover:text-sky-300 ${
        className ?? ''
      }`}
    >
      <svg viewBox="0 0 8 8" aria-hidden="true" className="h-2.5 w-2.5">
        <path
          d="M7 1 1 7M7 4 4 7M7 7h.01"
          stroke="currentColor"
          strokeWidth="1.1"
          strokeLinecap="round"
          fill="none"
        />
      </svg>
    </div>
  );
}
