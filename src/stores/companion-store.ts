import { create } from 'zustand';
import {
  COMMANDS,
  type CompanionActivityEvent,
  type CompanionActivityLevel,
  type CustomCompanionItem,
  type SaveCustomCompanionPayload,
} from '@contracts/ipc';
import { invokeCommand } from '@/lib/tauri-bridge';
import {
  SingMicAnalyzer,
  computeAutoSingFrame,
  hasSingableLyric,
  playSingPraiseSound,
} from '@/lib/sing-engine';
import { useSettingsStore } from './settings-store';

export type CompanionMood =
  | 'alert'
  | 'casting'
  | 'working'
  | 'hydrate'
  | 'happy'
  | 'singing'
  | 'flow'
  | 'listening'
  | 'idle';

export interface SyncPlaybackSingParams {
  isPlaying: boolean;
  lyricLine?: string;
  trackKey?: string;
  title?: string;
  artist?: string;
  positionSec?: number;
  timestampMs?: number;
  singingPraiseSound?: boolean;
}

const PETTING_DURATION_MS = 3200;
const SING_MIN_SEGMENT_MS = 1600;
const SING_PRAISE_COOLDOWN_MS = 4000;

const PET_LINES: Record<
  'default' | 'working' | 'listening' | 'singing' | 'flow' | 'hydrate',
  string[]
> = {
  default: [
    '摸摸头，今天也要保持心流～',
    '再肝一小会儿就去摸鱼！',
    '在的在的，顶部全程为你待命',
    '能量 +10，随时准备开工',
  ],
  working: [
    '安全帽已戴稳，Agent 搬砖中…',
    '后台算力全开，你只管喝茶',
    '盯紧每个工具调用，绝不越权',
  ],
  listening: [
    '这首节拍太对味了 ♪',
    '戴上耳机，思路丝滑起飞',
    '跟着节奏敲代码效率翻倍',
  ],
  singing: [
    '麦霸附体！这句副歌稳稳拿捏 ♪',
    '跟着节拍一起唱，多巴胺瞬间拉满 ✨',
    '声线状态极佳，再来一首安可～',
  ],
  flow: [
    '手速拉满！心流护盾已开启',
    '键盘冒火星了，注意呼吸节奏～',
  ],
  hydrate: [
    '吨吨吨补水完成，满血复活！',
    '站起来伸个懒腰，眼睛休息 10 秒吧',
  ],
};

const SING_PRAISE_LINES = [
  '唱得太棒啦！掌声送给你 ♪✨',
  '这波跟唱满分，气氛组起立鼓掌！',
  '余音绕梁～ 下首歌继续一起唱！',
];

function pickRandomLine(list: string[]): string {
  return list[Math.floor(Math.random() * list.length)] ?? list[0];
}

interface CompanionStoreState {
  activityLevel: CompanionActivityLevel;
  continuousActiveMins: number;
  hydrateSuggested: boolean;
  updatedAt: number;
  pettingActive: boolean;
  pettingBubble: string | null;

  customCompanions: CustomCompanionItem[];
  singAutoEnabled: boolean;
  singAutoActive: boolean;
  singMicEnabled: boolean;
  singMicStarting: boolean;
  singMicLevel: number;
  singMicError: string | null;
  singMouthOpen: boolean;
  singEnergy: number;

  handleActivityEvent: (ev: CompanionActivityEvent) => void;
  petCompanion: (currentMood?: CompanionMood) => Promise<void>;
  acknowledgeHydrate: () => Promise<void>;

  loadCustomCompanions: () => Promise<void>;
  saveCustomCompanion: (
    payload: SaveCustomCompanionPayload,
  ) => Promise<CustomCompanionItem>;
  deleteCustomCompanion: (id: string) => Promise<void>;
  setCustomCompanions: (list: CustomCompanionItem[]) => void;

  toggleSingMic: () => Promise<void>;
  stopSingMic: () => void;
  setSingAutoEnabled: (enabled: boolean) => void;
  syncPlaybackSingFrame: (params: SyncPlaybackSingParams) => void;

  cleanupTimers: () => void;
}

let pettingTimer: number | null = null;
let micAnalyzer: SingMicAnalyzer | null = null;
let micUnlisten: (() => void) | null = null;
let micStartSeq = 0;
let latestMicReading = { level: 0, speaking: false };
let latestAutoFrame = { autoMouthOpen: false, autoEnergy: 0 };
let lastPlaybackPlaying = false;
let lastPlaybackTrackKey: string | null = null;
let singAccumulatedMs = 0;
let lastSingTimestampMs: number | null = null;
let lastPraiseTriggeredAt = 0;

function clearPettingTimer(): void {
  if (pettingTimer !== null) {
    window.clearTimeout(pettingTimer);
    pettingTimer = null;
  }
}

function resolveCombinedMouthState(
  singMicEnabled: boolean,
  singAutoActive: boolean,
): { singMouthOpen: boolean; singEnergy: number } {
  if (singMicEnabled && singAutoActive) {
    return {
      singMouthOpen: latestMicReading.speaking || latestAutoFrame.autoMouthOpen,
      singEnergy: Math.max(latestMicReading.level, latestAutoFrame.autoEnergy),
    };
  }
  if (singMicEnabled) {
    return {
      singMouthOpen: latestMicReading.speaking,
      singEnergy: latestMicReading.level,
    };
  }
  if (singAutoActive) {
    return {
      singMouthOpen: latestAutoFrame.autoMouthOpen,
      singEnergy: latestAutoFrame.autoEnergy,
    };
  }
  return { singMouthOpen: false, singEnergy: 0 };
}

function recordSingActivity(active: boolean, now: number): void {
  if (active) {
    if (lastSingTimestampMs !== null) {
      singAccumulatedMs += Math.min(1000, Math.max(0, now - lastSingTimestampMs));
    }
    lastSingTimestampMs = now;
  } else {
    lastSingTimestampMs = null;
  }
}

export const useCompanionStore = create<CompanionStoreState>((set, get) => {
  const triggerSingPraise = () => {
    const now = Date.now();
    if (now - lastPraiseTriggeredAt < SING_PRAISE_COOLDOWN_MS) return;
    lastPraiseTriggeredAt = now;

    clearPettingTimer();
    set({
      pettingActive: true,
      pettingBubble: pickRandomLine(SING_PRAISE_LINES),
    });
    pettingTimer = window.setTimeout(() => {
      pettingTimer = null;
      set({ pettingActive: false, pettingBubble: null });
    }, PETTING_DURATION_MS);

    playSingPraiseSound();
  };

  return {
    activityLevel: 'idle',
    continuousActiveMins: 0,
    hydrateSuggested: false,
    updatedAt: Date.now(),
    pettingActive: false,
    pettingBubble: null,

    customCompanions: [],
    singAutoEnabled: true,
    singAutoActive: false,
    singMicEnabled: false,
    singMicStarting: false,
    singMicLevel: 0,
    singMicError: null,
    singMouthOpen: false,
    singEnergy: 0,

    handleActivityEvent: (ev) => {
      set({
        activityLevel: ev.level,
        continuousActiveMins: ev.continuousActiveMins,
        hydrateSuggested: ev.hydrateSuggested,
        updatedAt: ev.updatedAt,
      });
    },

    acknowledgeHydrate: async () => {
      clearPettingTimer();
      set({
        hydrateSuggested: false,
        continuousActiveMins: 0,
        pettingActive: true,
        pettingBubble: pickRandomLine(PET_LINES.hydrate),
      });

      pettingTimer = window.setTimeout(() => {
        pettingTimer = null;
        set({ pettingActive: false, pettingBubble: null });
      }, PETTING_DURATION_MS);

      try {
        await invokeCommand(COMMANDS.COMPANION_RESET_HYDRATE);
      } catch {
        // Optimistic reset already applied
      }
    },

    petCompanion: async (currentMood) => {
      if (get().hydrateSuggested) {
        await get().acknowledgeHydrate();
        return;
      }

      clearPettingTimer();
      const bucket =
        currentMood === 'working' || currentMood === 'casting'
          ? PET_LINES.working
          : currentMood === 'singing'
            ? PET_LINES.singing
            : currentMood === 'listening'
              ? PET_LINES.listening
              : currentMood === 'flow'
                ? PET_LINES.flow
                : PET_LINES.default;

      set({
        pettingActive: true,
        pettingBubble: pickRandomLine(bucket),
      });

      pettingTimer = window.setTimeout(() => {
        pettingTimer = null;
        set({ pettingActive: false, pettingBubble: null });
      }, PETTING_DURATION_MS);
    },

    loadCustomCompanions: async () => {
      try {
        const list = await invokeCommand(COMMANDS.COMPANION_LIST_CUSTOM);
        set({ customCompanions: list });
      } catch (err) {
        console.warn('[companion-store] loadCustomCompanions failed:', err);
      }
    },

    saveCustomCompanion: async (payload) => {
      const saved = await invokeCommand(COMMANDS.COMPANION_SAVE_CUSTOM, payload);
      set((state) => {
        const exists = state.customCompanions.some((item) => item.id === saved.id);
        return {
          customCompanions: exists
            ? state.customCompanions.map((item) =>
                item.id === saved.id ? saved : item,
              )
            : [saved, ...state.customCompanions],
        };
      });
      return saved;
    },

    deleteCustomCompanion: async (id) => {
      await invokeCommand(COMMANDS.COMPANION_DELETE_CUSTOM, { id });
      set((state) => ({
        customCompanions: state.customCompanions.filter((item) => item.id !== id),
      }));
    },

    setCustomCompanions: (list) => set({ customCompanions: list }),

    toggleSingMic: async () => {
      if (get().singMicStarting) return;
      if (get().singMicEnabled) {
        get().stopSingMic();
        return;
      }

      if (!micAnalyzer) {
        micAnalyzer = new SingMicAnalyzer();
      }
      if (!micUnlisten) {
        micUnlisten = micAnalyzer.onLevel((reading) => {
          latestMicReading = reading;
          const state = get();
          if (!state.singMicEnabled) return;
          if (reading.speaking) {
            recordSingActivity(true, Date.now());
          }
          const combined = resolveCombinedMouthState(true, state.singAutoActive);
          set({
            singMicLevel: reading.level,
            singMouthOpen: combined.singMouthOpen,
            singEnergy: combined.singEnergy,
          });
        });
      }

      const seq = ++micStartSeq;
      set({ singMicStarting: true, singMicError: null });
      try {
        await micAnalyzer.start();
        if (seq !== micStartSeq || !micAnalyzer.isRunning()) {
          set({ singMicStarting: false, singMicEnabled: false });
          return;
        }
        set({ singMicEnabled: true, singMicStarting: false, singMicError: null });
      } catch (err) {
        if (seq !== micStartSeq) {
          set({ singMicStarting: false });
          return;
        }
        const msg =
          err instanceof Error && err.message.trim()
            ? err.message
            : '无法开启麦克风跟唱';
        latestMicReading = { level: 0, speaking: false };
        set({
          singMicEnabled: false,
          singMicStarting: false,
          singMicLevel: 0,
          singMicError: msg,
          ...resolveCombinedMouthState(false, get().singAutoActive),
        });
      }
    },

    stopSingMic: () => {
      micStartSeq += 1;
      if (micAnalyzer) {
        micAnalyzer.stop();
      }
      if (micUnlisten) {
        micUnlisten();
        micUnlisten = null;
      }
      latestMicReading = { level: 0, speaking: false };
      const { singAutoActive } = get();
      set({
        singMicEnabled: false,
        singMicStarting: false,
        singMicLevel: 0,
        singMicError: null,
        ...resolveCombinedMouthState(false, singAutoActive),
      });
    },

    setSingAutoEnabled: (enabled) => {
      if (!enabled) {
        latestAutoFrame = { autoMouthOpen: false, autoEnergy: 0 };
        set({
          singAutoEnabled: false,
          singAutoActive: false,
          ...resolveCombinedMouthState(get().singMicEnabled, false),
        });
        return;
      }
      set({ singAutoEnabled: true });
    },

    syncPlaybackSingFrame: (params) => {
      const now = params.timestampMs ?? Date.now();
      const resolvedTrackKey =
        params.trackKey ??
        (params.title || params.artist
          ? `${params.title ?? ''}::${params.artist ?? ''}`
          : null);

      const trackChanged =
        lastPlaybackTrackKey !== null &&
        resolvedTrackKey !== null &&
        resolvedTrackKey !== lastPlaybackTrackKey;
      const playbackStopped = lastPlaybackPlaying && !params.isPlaying;

      if ((trackChanged || playbackStopped) && singAccumulatedMs >= SING_MIN_SEGMENT_MS) {
        const praiseEnabled =
          params.singingPraiseSound ??
          Boolean(useSettingsStore.getState().settings.layout.singingPraiseSound);
        if (praiseEnabled) {
          triggerSingPraise();
        }
        singAccumulatedMs = 0;
        lastSingTimestampMs = null;
      } else if (trackChanged || playbackStopped) {
        singAccumulatedMs = 0;
        lastSingTimestampMs = null;
      }

      lastPlaybackPlaying = params.isPlaying;
      if (resolvedTrackKey !== null) {
        lastPlaybackTrackKey = resolvedTrackKey;
      } else if (!params.isPlaying) {
        lastPlaybackTrackKey = null;
      }

      const { singAutoEnabled, singMicEnabled } = get();
      const singAutoActive =
        singAutoEnabled && params.isPlaying && hasSingableLyric(params.lyricLine);

      latestAutoFrame = singAutoActive
        ? computeAutoSingFrame({
            isPlaying: true,
            lyricLine: params.lyricLine,
            positionSec: params.positionSec,
            timestampMs: now,
          })
        : { autoMouthOpen: false, autoEnergy: 0 };

      recordSingActivity(
        singAutoActive || (singMicEnabled && latestMicReading.speaking),
        now,
      );

      const combined = resolveCombinedMouthState(singMicEnabled, singAutoActive);
      set({
        singAutoActive,
        singMouthOpen: combined.singMouthOpen,
        singEnergy: combined.singEnergy,
      });
    },

    cleanupTimers: () => {
      clearPettingTimer();
      get().stopSingMic();
      latestAutoFrame = { autoMouthOpen: false, autoEnergy: 0 };
      lastPlaybackPlaying = false;
      lastPlaybackTrackKey = null;
      singAccumulatedMs = 0;
      lastSingTimestampMs = null;
    },
  };
});

/**
 * Strict companion mood priority derivation:
 *   alert > casting > working > hydrate > happy > singing > flow > listening > idle
 */
export function deriveCompanionMood(params: {
  hasPendingApproval: boolean;
  hasErrorAgent: boolean;
  isSkillRunning: boolean;
  hasActiveAgent: boolean;
  hydrateSuggested: boolean;
  pettingActive: boolean;
  isSinging?: boolean;
  activityLevel: CompanionActivityLevel;
  isMediaPlaying: boolean;
}): CompanionMood {
  if (params.hasPendingApproval || params.hasErrorAgent) return 'alert';
  if (params.isSkillRunning) return 'casting';
  if (params.hasActiveAgent) return 'working';
  if (params.hydrateSuggested) return 'hydrate';
  if (params.pettingActive) return 'happy';
  if (params.isSinging) return 'singing';
  if (params.activityLevel === 'flow') return 'flow';
  if (params.isMediaPlaying) return 'listening';
  return 'idle';
}
