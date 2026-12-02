import { create } from 'zustand';
import {
  COMMANDS,
  EVENTS,
  type ForegroundContext,
  type SystemMetrics,
} from '@contracts/ipc';
import { emitBridgeEvent, invokeCommand } from '@/lib/tauri-bridge';
import { ambientNoiseEngine, type AmbientPreset } from '@/lib/ambient-noise';

export type PomodoroPhase = 'focus' | 'break';

const FOCUS_DURATION_SEC = 25 * 60;
const BREAK_DURATION_SEC = 5 * 60;

interface SystemStoreState {
  metrics: SystemMetrics | null;
  foregroundContext: ForegroundContext | null;
  mirrorOpen: boolean;

  // Pomodoro state
  pomoRunning: boolean;
  pomoPhase: PomodoroPhase;
  pomoRemainingSec: number;
  pomoTotalSec: number;

  // Ambient white noise state
  ambientPreset: AmbientPreset;
  ambientVolume: number;

  loadMetrics: () => Promise<void>;
  setMetrics: (metrics: SystemMetrics) => void;
  loadForegroundContext: () => Promise<void>;
  setForegroundContext: (ctx: ForegroundContext | null) => void;
  setMirrorOpen: (open: boolean) => void;
  toggleMirror: () => void;

  togglePomodoro: () => void;
  resetPomodoro: () => void;
  switchPomoPhase: () => void;

  setAmbientPreset: (preset: AmbientPreset) => void;
  cycleAmbientPreset: () => void;
  setAmbientVolume: (volume: number) => void;

  cleanup: () => void;
}

let pomoInterval: number | null = null;

function stopPomoInterval(): void {
  if (pomoInterval !== null) {
    window.clearInterval(pomoInterval);
    pomoInterval = null;
  }
}

const AMBIENT_ORDER: AmbientPreset[] = ['off', 'rain', 'cafe', 'brown'];

export const useSystemStore = create<SystemStoreState>((set, get) => ({
  metrics: null,
  foregroundContext: null,
  mirrorOpen: false,

  pomoRunning: false,
  pomoPhase: 'focus',
  pomoRemainingSec: FOCUS_DURATION_SEC,
  pomoTotalSec: FOCUS_DURATION_SEC,

  ambientPreset: 'off',
  ambientVolume: 0.45,

  loadMetrics: async () => {
    try {
      const metrics = await invokeCommand(COMMANDS.SYSTEM_GET_METRICS);
      set({ metrics });
    } catch {
      // Ignore startup errors
    }
  },

  setMetrics: (metrics) => set({ metrics }),

  loadForegroundContext: async () => {
    try {
      const ctx = await invokeCommand(COMMANDS.CONTEXT_GET_FOREGROUND);
      if (ctx) {
        set({ foregroundContext: ctx });
      }
    } catch {
      // Ignore startup errors
    }
  },

  setForegroundContext: (foregroundContext) => set({ foregroundContext }),

  setMirrorOpen: (mirrorOpen) => set({ mirrorOpen }),

  toggleMirror: () => set((state) => ({ mirrorOpen: !state.mirrorOpen })),

  togglePomodoro: () => {
    const { pomoRunning } = get();
    if (pomoRunning) {
      stopPomoInterval();
      set({ pomoRunning: false });
      return;
    }

    stopPomoInterval();
    set({ pomoRunning: true });
    pomoInterval = window.setInterval(() => {
      const st = get();
      if (!st.pomoRunning) {
        stopPomoInterval();
        return;
      }
      if (st.pomoRemainingSec <= 1) {
        stopPomoInterval();
        const completedFocus = st.pomoPhase === 'focus';
        const nextPhase: PomodoroPhase = completedFocus ? 'break' : 'focus';
        const nextTotal = completedFocus ? BREAK_DURATION_SEC : FOCUS_DURATION_SEC;
        set({
          pomoRunning: false,
          pomoPhase: nextPhase,
          pomoRemainingSec: nextTotal,
          pomoTotalSec: nextTotal,
        });
        void emitBridgeEvent(EVENTS.ISLAND_NOTIFY, {
          id: `pomo_done_${Date.now()}`,
          title: completedFocus ? '番茄专注完成！' : '短暂休息结束',
          body: completedFocus ? '起身活动 5 分钟，喝口水放松眼睛' : '准备好开启下一轮 25 分钟心流吧',
          tone: 'good',
          createdAt: Date.now(),
        });
        return;
      }
      set({ pomoRemainingSec: st.pomoRemainingSec - 1 });
    }, 1000);
  },

  resetPomodoro: () => {
    stopPomoInterval();
    const total = get().pomoPhase === 'focus' ? FOCUS_DURATION_SEC : BREAK_DURATION_SEC;
    set({
      pomoRunning: false,
      pomoRemainingSec: total,
      pomoTotalSec: total,
    });
  },

  switchPomoPhase: () => {
    stopPomoInterval();
    const nextPhase: PomodoroPhase = get().pomoPhase === 'focus' ? 'break' : 'focus';
    const nextTotal = nextPhase === 'focus' ? FOCUS_DURATION_SEC : BREAK_DURATION_SEC;
    set({
      pomoRunning: false,
      pomoPhase: nextPhase,
      pomoRemainingSec: nextTotal,
      pomoTotalSec: nextTotal,
    });
  },

  setAmbientPreset: (preset) => {
    const vol = get().ambientVolume;
    ambientNoiseEngine.setPreset(preset, vol);
    set({ ambientPreset: preset });
  },

  cycleAmbientPreset: () => {
    const cur = get().ambientPreset;
    const idx = AMBIENT_ORDER.indexOf(cur);
    const next = AMBIENT_ORDER[(idx + 1) % AMBIENT_ORDER.length];
    get().setAmbientPreset(next);
  },

  setAmbientVolume: (volume) => {
    const clamped = Math.max(0, Math.min(1, volume));
    ambientNoiseEngine.setVolume(clamped);
    set({ ambientVolume: clamped });
  },

  cleanup: () => {
    stopPomoInterval();
    ambientNoiseEngine.dispose();
    set({ mirrorOpen: false, pomoRunning: false, ambientPreset: 'off' });
  },
}));
