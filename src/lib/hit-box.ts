import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { COMMANDS, type HitRect } from '@contracts/ipc';
import { invokeCommand } from './tauri-bridge';

const CANVAS_WIDTH = 820;
const CANVAS_HEIGHT = 640;
const HIT_PADDING_PX = 2;
const THROTTLE_MS = 30;

function collectHitRects(refs: Array<RefObject<HTMLElement | null>>): HitRect[] {
  const rects: HitRect[] = [];
  const canvasW =
    typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : CANVAS_WIDTH;
  const canvasH =
    typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : CANVAS_HEIGHT;

  for (const ref of refs) {
    const el = ref.current;
    if (!el || !el.isConnected) continue;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') {
      continue;
    }
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;

    const x = Math.max(0, Math.floor(r.left - HIT_PADDING_PX));
    const y = Math.max(0, Math.floor(r.top - HIT_PADDING_PX));
    const right = Math.min(canvasW, Math.ceil(r.right + HIT_PADDING_PX));
    const bottom = Math.min(canvasH, Math.ceil(r.bottom + HIT_PADDING_PX));
    const width = Math.max(0, right - x);
    const height = Math.max(0, bottom - y);

    if (width > 0 && height > 0) {
      rects.push({ x, y, width, height });
    }
  }
  return rects;
}

function areRectsEqual(a: HitRect[], b: HitRect[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const ra = a[i];
    const rb = b[i];
    if (
      ra.x !== rb.x ||
      ra.y !== rb.y ||
      ra.width !== rb.width ||
      ra.height !== rb.height
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Tracks all visible interactive capsule DOM elements and throttles (~30ms)
 * reporting padded (+6px) logical HitRects to Rust via `sync_hit_rects`.
 *
 * Returns a `requestSync` callback suitable for Framer Motion's `onUpdate` /
 * `onAnimationComplete` hooks so spring transitions never miss a frame.
 */
export function useHitBoxSync(
  refs: Array<RefObject<HTMLElement | null>>,
  deps: readonly unknown[] = [],
): () => void {
  const refsRef = useRef(refs);
  refsRef.current = refs;

  const lastSentRef = useRef<HitRect[]>([]);
  const lastRunTimeRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);

  const flushNow = useCallback(() => {
    lastRunTimeRef.current = performance.now();
    const rects = collectHitRects(refsRef.current);
    if (areRectsEqual(rects, lastSentRef.current)) {
      return;
    }
    lastSentRef.current = rects;
    void invokeCommand(COMMANDS.SYNC_HIT_RECTS, { rects }).catch(() => {
      // Ignore transient IPC errors during startup/shutdown
    });
  }, []);

  const requestSync = useCallback(() => {
    const now = performance.now();
    const elapsed = now - lastRunTimeRef.current;

    if (elapsed >= THROTTLE_MS) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        flushNow();
      });
      return;
    }

    if (timerRef.current === null) {
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        flushNow();
      }, Math.max(8, THROTTLE_MS - elapsed));
    }
  }, [flushNow]);

  useEffect(() => {
    const observer = new ResizeObserver(() => {
      requestSync();
    });

    for (const ref of refsRef.current) {
      if (ref.current) {
        observer.observe(ref.current);
      }
    }

    // Immediate sync + trailing settle sync after spring transition
    requestSync();
    const settle1 = window.setTimeout(requestSync, 120);
    const settle2 = window.setTimeout(requestSync, 360);

    return () => {
      observer.disconnect();
      window.clearTimeout(settle1);
      window.clearTimeout(settle2);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestSync, ...deps]);

  return requestSync;
}
