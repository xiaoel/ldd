import { create } from 'zustand';
import { COMMANDS, type CalendarEvent } from '@contracts/ipc';
import { invokeCommand } from '@/lib/tauri-bridge';

export const MEETING_SOON_MS = 10 * 60 * 1000;
const TICK_INTERVAL_MS = 30_000;

interface CalendarStoreState {
  nextEvent: CalendarEvent | null;
  loading: boolean;
  error: string | null;
  /** Local clock used to drive countdown re-renders without extra IPC calls */
  now: number;
  loadNext: () => Promise<void>;
  refresh: () => Promise<void>;
  handleUpdated: (event: CalendarEvent | null) => void;
  openJoin: (url: string) => Promise<void>;
  tick: () => void;
  clear: () => void;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err || '日程获取失败');
}

export const useCalendarStore = create<CalendarStoreState>((set) => ({
  nextEvent: null,
  loading: false,
  error: null,
  now: Date.now(),

  loadNext: async () => {
    set({ loading: true, error: null });
    try {
      const event = await invokeCommand(COMMANDS.CALENDAR_GET_NEXT);
      set({ nextEvent: event, loading: false, now: Date.now() });
    } catch (err) {
      set({ loading: false, error: errorText(err) });
    }
  },

  refresh: async () => {
    set({ loading: true, error: null });
    try {
      const event = await invokeCommand(COMMANDS.CALENDAR_REFRESH);
      set({ nextEvent: event, loading: false, error: null, now: Date.now() });
    } catch (err) {
      set({ loading: false, error: errorText(err) });
      throw err instanceof Error ? err : new Error(errorText(err));
    }
  },

  handleUpdated: (event) => {
    set({ nextEvent: event, now: Date.now() });
  },

  openJoin: async (url) => {
    try {
      await invokeCommand(COMMANDS.SYSTEM_OPEN_URL, { url });
    } catch {
      // Opening an external URL is best-effort.
    }
  },

  tick: () => set({ now: Date.now() }),

  clear: () => set({ nextEvent: null, error: null, now: Date.now() }),
}));

/** Drives mm:ss countdowns once every 30s. Returns a cleanup function. */
export function startCalendarTicker(): () => void {
  if (typeof window === 'undefined') return () => {};
  const timer = window.setInterval(() => {
    useCalendarStore.getState().tick();
  }, TICK_INTERVAL_MS);
  return () => window.clearInterval(timer);
}

/** Upcoming within 10 minutes, or currently in progress. All-day events never trigger. */
export function isMeetingImminent(event: CalendarEvent | null, now: number): boolean {
  if (!event || event.allDay) return false;
  if (event.endAt <= now) return false;
  return event.startAt - now <= MEETING_SOON_MS;
}

/** Seconds until start (upcoming) or until end (in progress). */
export function meetingCountdownSeconds(event: CalendarEvent, now: number): number {
  const target = event.startAt > now ? event.startAt : event.endAt;
  return Math.max(0, Math.ceil((target - now) / 1000));
}

export function formatCountdown(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function pad2(value: number): string {
  return value.toString().padStart(2, '0');
}

/** Today: HH:mm; later: M月D日 HH:mm; in progress: 进行中 · 剩余 X 分钟. */
export function formatMeetingWhen(event: CalendarEvent, now: number): string {
  if (event.startAt <= now && event.endAt > now) {
    const remaining = Math.max(0, Math.ceil((event.endAt - now) / 60_000));
    return `进行中 · 剩余 ${remaining} 分钟`;
  }
  const start = new Date(event.startAt);
  const today = new Date(now);
  const isToday =
    start.getFullYear() === today.getFullYear() &&
    start.getMonth() === today.getMonth() &&
    start.getDate() === today.getDate();
  const time = `${pad2(start.getHours())}:${pad2(start.getMinutes())}`;
  return isToday ? time : `${start.getMonth() + 1}月${start.getDate()}日 ${time}`;
}
