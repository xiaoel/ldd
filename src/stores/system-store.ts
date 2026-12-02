import { create } from 'zustand';
import {
  COMMANDS,
  EVENTS,
  type ForegroundContext,
  type SystemMetrics,
  type WoodenFishTapResult,
} from '@contracts/ipc';
import { emitBridgeEvent, invokeCommand } from '@/lib/tauri-bridge';
import { ambientNoiseEngine, type AmbientPreset } from '@/lib/ambient-noise';
import { DEFAULT_WORKLIFE_SETTINGS } from '@/lib/worklife';
import { woodenFishAudio } from '@/lib/wooden-fish';
import { useSettingsStore } from './settings-store';

export type PomodoroPhase = 'focus' | 'break';

export interface WoodenFishBubble {
  id: number;
  phrase: string;
  count: number;
}

const FOCUS_DURATION_SEC = 25 * 60;
const BREAK_DURATION_SEC = 5 * 60;
const WOODEN_FISH_BUBBLE_MS = 1600;
const WOODEN_FISH_PHRASES = [
  '功德+1',
  '血压-1',
  '耐心+1',
  '烦恼-1',
  'Bug-1',
  '灵感+1',
];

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

  // Cyber Wooden Fish bubble state
  woodenFishBubble: WoodenFishBubble | null;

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

  tapWoodenFish: (fromRemoteEvent?: WoodenFishTapResult) => Promise<void>;
  clearWoodenFishBubble: () => void;

  cleanup: () => void;
}

let pomoInterval: number | null = null;
let woodenFishTimer: number | null = null;
let woodenFishBubbleSeq = 0;
let pendingLocalFishTaps = 0;

function stopPomoInterval(): void {
  if (pomoInterval !== null) {
    window.clearInterval(pomoInterval);
    pomoInterval = null;
  }
}

function stopWoodenFishTimer(): void {
  if (woodenFishTimer !== null) {
    window.clearTimeout(woodenFishTimer);
    woodenFishTimer = null;
  }
}

function syncWoodenFishCount(count: number): void {
  const settingsState = useSettingsStore.getState();
  const currentWorklife = settingsState.settings.worklife ?? DEFAULT_WORKLIFE_SETTINGS;
  if (currentWorklife.woodenFishCount === count) return;
  useSettingsStore.setState({
    settings: {
      ...settingsState.settings,
      worklife: {
        ...currentWorklife,
        woodenFishCount: count,
      },
    },
  });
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

  woodenFishBubble: null,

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

  tapWoodenFish: async (fromRemoteEvent) => {
    const worklife =
      useSettingsStore.getState().settings.worklife ?? DEFAULT_WORKLIFE_SETTINGS;

    const showBubble = (phrase: string, count: number, reuseExistingId = false) => {
      stopWoodenFishTimer();
      const existing = get().woodenFishBubble;
      const bubbleId = reuseExistingId && existing ? existing.id : ++woodenFishBubbleSeq;
      set({ woodenFishBubble: { id: bubbleId, phrase, count } });
      woodenFishTimer = window.setTimeout(() => {
        woodenFishTimer = null;
        set((state) =>
          state.woodenFishBubble?.id === bubbleId ? { woodenFishBubble: null } : state,
        );
      }, WOODEN_FISH_BUBBLE_MS);
    };

    if (fromRemoteEvent) {
      syncWoodenFishCount(fromRemoteEvent.count);
      if (pendingLocalFishTaps > 0) {
        pendingLocalFishTaps -= 1;
        // Echo from our own local click: keep sound/animation from firing twice
        if (get().woodenFishBubble) {
          showBubble(fromRemoteEvent.phrase, fromRemoteEvent.count, true);
        }
        return;
      }
      if (worklife.woodenFishSound) {
        woodenFishAudio.playTap();
      }
      showBubble(fromRemoteEvent.phrase, fromRemoteEvent.count);
      return;
    }

    // Manual tap: optimistic UI update + sound + backend persistence
    const optimisticCount = (worklife.woodenFishCount ?? 0) + 1;
    const optimisticPhrase =
      WOODEN_FISH_PHRASES[(optimisticCount - 1) % WOODEN_FISH_PHRASES.length];

    syncWoodenFishCount(optimisticCount);
    if (worklife.woodenFishSound) {
      woodenFishAudio.playTap();
    }
    showBubble(optimisticPhrase, optimisticCount);

    pendingLocalFishTaps += 1;
    let echoConsumedByTimeout = false;
    const graceTimer = window.setTimeout(() => {
      if (!echoConsumedByTimeout && pendingLocalFishTaps > 0) {
        pendingLocalFishTaps -= 1;
        echoConsumedByTimeout = true;
      }
    }, 600);

    try {
      const result = await invokeCommand(COMMANDS.WORKLIFE_TAP_WOODEN_FISH);
      syncWoodenFishCount(result.count);
      if (get().woodenFishBubble) {
        showBubble(result.phrase, result.count, true);
      }
    } catch {
      window.clearTimeout(graceTimer);
      if (!echoConsumedByTimeout && pendingLocalFishTaps > 0) {
        pendingLocalFishTaps -= 1;
      }
    }
  },

  clearWoodenFishBubble: () => {
    stopWoodenFishTimer();
    set({ woodenFishBubble: null });
  },

  cleanup: () => {
    stopPomoInterval();
    stopWoodenFishTimer();
    pendingLocalFishTaps = 0;
    ambientNoiseEngine.dispose();
    woodenFishAudio.dispose();
    set({
      mirrorOpen: false,
      pomoRunning: false,
      ambientPreset: 'off',
      woodenFishBubble: null,
    });
  },
}));
