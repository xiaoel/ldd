import { create } from 'zustand';
import {
  COMMANDS,
  type AvDeviceState,
  type ShelfItem,
  type TeleprompterAssistMode,
  type TeleprompterAssistProgress,
  type TeleprompterMode,
  type TeleprompterScriptPayload,
} from '@contracts/ipc';
import {
  broadcastTeleprompterScriptUpdated,
  DEFAULT_TELEPROMPTER_SCRIPT,
  invokeCommand,
} from '@/lib/tauri-bridge';
import { useSettingsStore } from './settings-store';
import { useShelfStore } from './shelf-store';
import { useCompanionStore } from './companion-store';

const MEETING_PROMPT_DISMISS_MS = 6000;

export interface TeleprompterAssistState {
  latestRunId: string | null;
  runId: string | null;
  mode: TeleprompterAssistMode;
  status: 'idle' | 'running' | 'completed' | 'failed';
  outputText: string;
  shelfItem: ShelfItem | null;
  error: string | null;
}

interface TeleprompterStoreState {
  isOpen: boolean;
  mode: TeleprompterMode;
  /** Reflects the real OS-level return value of `set_capture_excluded` (null = verifying) */
  captureProtected: boolean | null;
  isScrolling: boolean;
  scrollProgress: number;
  voiceFollowEnabled: boolean;
  activeSpeakableIndex: number;
  lastCapturedQuestion: string | null;
  speechFollowStatus: 'idle' | 'listening_speech' | 'rms_fallback';
  script: string;
  contextNotes: string;
  isEditingScript: boolean;
  avState: AvDeviceState;
  meetingPromptVisible: boolean;
  meetingAppName: string | null;
  assistState: TeleprompterAssistState;

  loadScript: () => Promise<void>;
  loadAvState: () => Promise<void>;
  applyExternalScript: (payload: TeleprompterScriptPayload) => void;
  saveScript: (script: string, contextNotes: string) => Promise<void>;
  openTeleprompter: (mode?: TeleprompterMode) => Promise<void>;
  closeTeleprompter: () => void;
  toggleTeleprompter: (mode?: TeleprompterMode) => Promise<void>;
  setMode: (mode: TeleprompterMode) => void;
  setIsScrolling: (scrolling: boolean) => void;
  setScrollProgress: (progress: number) => void;
  setVoiceFollowEnabled: (enabled: boolean) => void;
  setActiveSpeakableIndex: (idx: number) => void;
  setSpeechFollowStatus: (status: 'idle' | 'listening_speech' | 'rms_fallback') => void;
  setLastCapturedQuestion: (q: string | null) => void;
  resetVoiceCursor: () => void;
  setEditingScript: (editing: boolean) => void;
  toggleCaptureProtection: () => Promise<boolean>;
  syncCaptureProtectionFromSettings: (excludeFromCapture: boolean) => Promise<void>;
  handleMeetingAvChange: (av: AvDeviceState) => void;
  dismissMeetingPrompt: () => void;
  runAiAssist: (prompt: string, mode: TeleprompterAssistMode) => Promise<void>;
  handleAssistProgress: (progress: TeleprompterAssistProgress) => void;
  resetAssist: () => void;
  cleanupTimers: () => void;
}

let meetingPromptTimer: number | null = null;
const supersededRunIds = new Set<string>();

function rememberSupersededRun(runId: string | null): void {
  if (!runId || runId.startsWith('tp_pending_')) return;
  supersededRunIds.add(runId);
  if (supersededRunIds.size > 64) {
    const oldest = supersededRunIds.values().next().value;
    if (oldest) supersededRunIds.delete(oldest);
  }
}

function clearMeetingPromptTimer(): void {
  if (meetingPromptTimer !== null) {
    window.clearTimeout(meetingPromptTimer);
    meetingPromptTimer = null;
  }
}

const INITIAL_ASSIST_STATE: TeleprompterAssistState = {
  latestRunId: null,
  runId: null,
  mode: 'answer_points',
  status: 'idle',
  outputText: '',
  shelfItem: null,
  error: null,
};

export const useTeleprompterStore = create<TeleprompterStoreState>((set, get) => ({
  isOpen: false,
  mode: 'script',
  captureProtected: null,
  isScrolling: false,
  scrollProgress: 0,
  voiceFollowEnabled: false,
  activeSpeakableIndex: -1,
  lastCapturedQuestion: null,
  speechFollowStatus: 'idle',
  script: DEFAULT_TELEPROMPTER_SCRIPT.script,
  contextNotes: DEFAULT_TELEPROMPTER_SCRIPT.contextNotes,
  isEditingScript: false,
  avState: { cameraActive: false, micActive: false },
  meetingPromptVisible: false,
  meetingAppName: null,
  assistState: INITIAL_ASSIST_STATE,

  loadScript: async () => {
    try {
      const payload = await invokeCommand(COMMANDS.TELEPROMPTER_GET_SCRIPT);
      set({
        script: payload.script,
        contextNotes: payload.contextNotes,
      });
    } catch {
      // Keep default script
    }
  },

  loadAvState: async () => {
    try {
      const avState = await invokeCommand(COMMANDS.AV_GET_DEVICE_STATE);
      set({ avState });
    } catch {
      // Ignore startup errors
    }
  },

  applyExternalScript: (payload) => {
    set({
      script: payload.script,
      contextNotes: payload.contextNotes,
      activeSpeakableIndex: -1,
    });
  },

  saveScript: async (script, contextNotes) => {
    await invokeCommand(COMMANDS.TELEPROMPTER_SAVE_SCRIPT, {
      script,
      contextNotes,
    });
    set({ script, contextNotes, activeSpeakableIndex: -1 });
    void broadcastTeleprompterScriptUpdated({ script, contextNotes });
  },

  openTeleprompter: async (targetMode) => {
    clearMeetingPromptTimer();
    const prevMode = get().mode;
    const nextMode = targetMode ?? prevMode;
    const wantExcluded = useSettingsStore.getState().settings.teleprompter.excludeFromCapture;

    set({
      isOpen: true,
      mode: nextMode,
      meetingPromptVisible: false,
      isEditingScript: false,
      captureProtected: wantExcluded ? null : false,
    });

    if (wantExcluded) {
      try {
        const applied = await invokeCommand(COMMANDS.SET_CAPTURE_EXCLUDED, {
          excluded: true,
        });
        set({ captureProtected: Boolean(applied) });
      } catch {
        set({ captureProtected: false });
      }
    }
  },

  closeTeleprompter: () => {
    set({
      isOpen: false,
      isScrolling: false,
      voiceFollowEnabled: false,
      speechFollowStatus: 'idle',
      isEditingScript: false,
    });
  },

  toggleTeleprompter: async (targetMode) => {
    if (get().isOpen) {
      get().closeTeleprompter();
    } else {
      await get().openTeleprompter(targetMode);
    }
  },

  setMode: (mode) =>
    set({
      mode,
      isEditingScript: mode === 'ai_assist' ? false : get().isEditingScript,
    }),

  setIsScrolling: (isScrolling) => set({ isScrolling }),

  setScrollProgress: (scrollProgress) =>
    set({ scrollProgress: Math.max(0, Math.min(1, scrollProgress)) }),

  setVoiceFollowEnabled: (voiceFollowEnabled) =>
    set((state) => ({
      voiceFollowEnabled,
      speechFollowStatus: voiceFollowEnabled ? state.speechFollowStatus : 'idle',
    })),

  setActiveSpeakableIndex: (activeSpeakableIndex) => set({ activeSpeakableIndex }),

  setSpeechFollowStatus: (speechFollowStatus) => set({ speechFollowStatus }),

  setLastCapturedQuestion: (lastCapturedQuestion) => set({ lastCapturedQuestion }),

  resetVoiceCursor: () => set({ activeSpeakableIndex: -1 }),

  setEditingScript: (isEditingScript) =>
    set((state) => ({
      isEditingScript,
      isScrolling: isEditingScript ? false : state.isScrolling,
    })),

  toggleCaptureProtection: async () => {
    const nextWant = !(get().captureProtected === true);
    if (nextWant) {
      set({ captureProtected: null });
    }
    try {
      const applied = await invokeCommand(COMMANDS.SET_CAPTURE_EXCLUDED, {
        excluded: nextWant,
      });
      const effective = nextWant ? Boolean(applied) : false;
      set({ captureProtected: effective });
      void useSettingsStore
        .getState()
        .updateSettings({ teleprompter: { excludeFromCapture: effective } })
        .catch(() => {});
      return effective;
    } catch {
      set({ captureProtected: false });
      return false;
    }
  },

  syncCaptureProtectionFromSettings: async (excludeFromCapture) => {
    if (!excludeFromCapture) {
      set({ captureProtected: false });
      return;
    }
    if (!get().isOpen) {
      return;
    }
    set({ captureProtected: null });
    try {
      const applied = await invokeCommand(COMMANDS.SET_CAPTURE_EXCLUDED, {
        excluded: true,
      });
      set({ captureProtected: Boolean(applied) });
    } catch {
      set({ captureProtected: false });
    }
  },

  handleMeetingAvChange: (av) => {
    const prev = get().avState;
    const singMicEnabled = useCompanionStore.getState().singMicEnabled;
    const singMicOnly = singMicEnabled && !av.cameraActive;
    const wasActive = prev.cameraActive || (prev.micActive && !singMicEnabled);
    const nowActive = av.cameraActive || (av.micActive && !singMicOnly);

    set({ avState: av });

    const autoPrompt = useSettingsStore.getState().settings.teleprompter.autoPromptOnMeeting;
    if (!wasActive && nowActive && !singMicOnly && autoPrompt && !get().isOpen) {
      clearMeetingPromptTimer();
      set({
        meetingPromptVisible: true,
        meetingAppName: av.activeApp?.trim() || null,
      });
      meetingPromptTimer = window.setTimeout(() => {
        meetingPromptTimer = null;
        set({ meetingPromptVisible: false });
      }, MEETING_PROMPT_DISMISS_MS);
    } else if ((!nowActive || singMicOnly) && get().meetingPromptVisible) {
      clearMeetingPromptTimer();
      set({ meetingPromptVisible: false });
    }
  },

  dismissMeetingPrompt: () => {
    clearMeetingPromptTimer();
    set({ meetingPromptVisible: false });
  },

  runAiAssist: async (prompt, mode) => {
    // Mark previous confirmed run as superseded so late events cannot be claimed by the new pending run
    rememberSupersededRun(get().assistState.latestRunId);

    const provisionalRunId = `tp_pending_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const contextNotes = get().contextNotes;

    set({
      assistState: {
        latestRunId: provisionalRunId,
        runId: provisionalRunId,
        mode,
        status: 'running',
        outputText:
          mode === 'meeting_summary' ? '正在提炼结构化会议纪要...' : '正在组织高密度回答要点...',
        shelfItem: null,
        error: null,
      },
    });

    try {
      const { runId } = await invokeCommand(COMMANDS.TELEPROMPTER_AI_ASSIST, {
        prompt,
        contextNotes: contextNotes.trim() || undefined,
        mode,
      });
      set((state) => {
        if (
          state.assistState.latestRunId !== provisionalRunId &&
          state.assistState.latestRunId !== runId
        ) {
          // A newer assist run started while this invoke was in flight
          rememberSupersededRun(runId);
          return state;
        }
        return {
          assistState: {
            ...state.assistState,
            latestRunId: runId,
            runId,
          },
        };
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || 'AI 助攻请求失败');
      set((state) => {
        if (state.assistState.latestRunId !== provisionalRunId) {
          return state;
        }
        return {
          assistState: {
            ...state.assistState,
            status: 'failed',
            error: msg,
          },
        };
      });
    }
  },

  handleAssistProgress: (progress) => {
    if (supersededRunIds.has(progress.runId)) {
      return;
    }

    let accepted = false;
    set((state) => {
      const currentLatest = state.assistState.latestRunId;
      const isPendingClaim =
        currentLatest !== null &&
        currentLatest.startsWith('tp_pending_') &&
        progress.mode === state.assistState.mode &&
        !supersededRunIds.has(progress.runId);

      if (currentLatest !== null && progress.runId !== currentLatest && !isPendingClaim) {
        return state;
      }

      accepted = true;
      const nextText =
        progress.outputText ??
        progress.streamChunk ??
        state.assistState.outputText;

      return {
        assistState: {
          latestRunId: progress.runId,
          runId: progress.runId,
          mode: progress.mode,
          status: progress.status,
          outputText: nextText,
          shelfItem: progress.shelfItem ?? state.assistState.shelfItem,
          error: progress.error ?? null,
        },
      };
    });

    if (accepted && progress.status === 'completed' && progress.shelfItem) {
      useShelfStore.getState().upsertItemsLocal([progress.shelfItem]);
    }
  },

  resetAssist: () => {
    rememberSupersededRun(get().assistState.latestRunId);
    set({ assistState: INITIAL_ASSIST_STATE });
  },

  cleanupTimers: () => {
    clearMeetingPromptTimer();
  },
}));
