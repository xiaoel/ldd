import { create } from 'zustand';
import {
  COMMANDS,
  type CompanionActivityEvent,
  type CompanionActivityLevel,
} from '@contracts/ipc';
import { invokeCommand } from '@/lib/tauri-bridge';

export type CompanionMood =
  | 'alert'
  | 'casting'
  | 'working'
  | 'hydrate'
  | 'happy'
  | 'flow'
  | 'listening'
  | 'idle';

const PETTING_DURATION_MS = 3200;

const PET_LINES: Record<'default' | 'working' | 'listening' | 'flow' | 'hydrate', string[]> = {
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
  flow: [
    '手速拉满！心流护盾已开启',
    '键盘冒火星了，注意呼吸节奏～',
  ],
  hydrate: [
    '吨吨吨补水完成，满血复活！',
    '站起来伸个懒腰，眼睛休息 10 秒吧',
  ],
};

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

  handleActivityEvent: (ev: CompanionActivityEvent) => void;
  petCompanion: (currentMood?: CompanionMood) => Promise<void>;
  acknowledgeHydrate: () => Promise<void>;
  cleanupTimers: () => void;
}

let pettingTimer: number | null = null;

function clearPettingTimer(): void {
  if (pettingTimer !== null) {
    window.clearTimeout(pettingTimer);
    pettingTimer = null;
  }
}

export const useCompanionStore = create<CompanionStoreState>((set, get) => ({
  activityLevel: 'idle',
  continuousActiveMins: 0,
  hydrateSuggested: false,
  updatedAt: Date.now(),
  pettingActive: false,
  pettingBubble: null,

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

  cleanupTimers: () => {
    clearPettingTimer();
  },
}));

/**
 * Strict companion mood priority derivation:
 *   alert > casting > working > hydrate > happy > flow > listening > idle
 */
export function deriveCompanionMood(params: {
  hasPendingApproval: boolean;
  hasErrorAgent: boolean;
  isSkillRunning: boolean;
  hasActiveAgent: boolean;
  hydrateSuggested: boolean;
  pettingActive: boolean;
  activityLevel: CompanionActivityLevel;
  isMediaPlaying: boolean;
}): CompanionMood {
  if (params.hasPendingApproval || params.hasErrorAgent) return 'alert';
  if (params.isSkillRunning) return 'casting';
  if (params.hasActiveAgent) return 'working';
  if (params.hydrateSuggested) return 'hydrate';
  if (params.pettingActive) return 'happy';
  if (params.activityLevel === 'flow') return 'flow';
  if (params.isMediaPlaying) return 'listening';
  return 'idle';
}
