import { create } from 'zustand';
import { COMMANDS, type QuickAskProgress } from '@contracts/ipc';
import { invokeCommand } from '@/lib/tauri-bridge';
import { getLatestClipboardItem, useClipboardStore } from './clipboard-store';
import { useSystemStore } from './system-store';

export type QuickAskStatus = 'idle' | 'running' | 'completed' | 'failed';

interface OpenQuickAskOptions {
  prefillPrompt?: string;
  includeClipboard?: boolean;
  clipboardTextOverride?: string;
  autoExecute?: boolean;
}

interface QuickAskStoreState {
  isOpen: boolean;
  prompt: string;
  includeClipboard: boolean;
  clipboardTextOverride: string | null;
  latestRunId: string | null;
  status: QuickAskStatus;
  outputText: string;
  error: string | null;

  openQuickAsk: (options?: OpenQuickAskOptions) => void;
  closeQuickAsk: () => void;
  toggleQuickAsk: (options?: OpenQuickAskOptions) => void;
  setPrompt: (prompt: string) => void;
  setIncludeClipboard: (include: boolean) => void;
  execute: (explicitPrompt?: string) => Promise<void>;
  handleProgress: (progress: QuickAskProgress) => void;
  pasteBack: () => Promise<boolean>;
}

const supersededRunIds = new Set<string>();

function rememberSupersededRun(runId: string | null): void {
  if (!runId || runId.startsWith('qa_pending_')) return;
  supersededRunIds.add(runId);
  if (supersededRunIds.size > 64) {
    const oldest = supersededRunIds.values().next().value;
    if (oldest) supersededRunIds.delete(oldest);
  }
}

export const useQuickAskStore = create<QuickAskStoreState>((set, get) => ({
  isOpen: false,
  prompt: '',
  includeClipboard: true,
  clipboardTextOverride: null,
  latestRunId: null,
  status: 'idle',
  outputText: '',
  error: null,

  openQuickAsk: (options) => {
    const hasPrefill = typeof options?.prefillPrompt === 'string';
    set((state) => ({
      isOpen: true,
      prompt: hasPrefill ? (options?.prefillPrompt ?? '') : state.prompt,
      includeClipboard:
        typeof options?.includeClipboard === 'boolean'
          ? options.includeClipboard
          : state.includeClipboard,
      clipboardTextOverride:
        options?.clipboardTextOverride !== undefined
          ? options.clipboardTextOverride
          : null,
      // Reset stale answer if a new prefill was explicitly requested
      ...(hasPrefill ? { status: 'idle', outputText: '', error: null } : {}),
    }));

    // Refresh clipboard history quietly so the attached preview stays fresh
    void useClipboardStore.getState().loadItems('');

    if (options?.autoExecute && options.prefillPrompt?.trim()) {
      void get().execute(options.prefillPrompt.trim());
    }
  },

  closeQuickAsk: () => {
    set({
      isOpen: false,
      clipboardTextOverride: null,
    });
  },

  toggleQuickAsk: (options) => {
    if (get().isOpen && !options?.prefillPrompt) {
      get().closeQuickAsk();
    } else {
      get().openQuickAsk(options);
    }
  },

  setPrompt: (prompt) => set({ prompt }),

  setIncludeClipboard: (includeClipboard) =>
    set({
      includeClipboard,
      clipboardTextOverride: includeClipboard ? get().clipboardTextOverride : null,
    }),

  execute: async (explicitPrompt) => {
    const prompt = (explicitPrompt ?? get().prompt).trim();
    if (!prompt) return;

    rememberSupersededRun(get().latestRunId);
    const provisionalRunId = `qa_pending_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const { includeClipboard, clipboardTextOverride } = get();
    const latestClip = getLatestClipboardItem(useClipboardStore.getState().items);
    const clipText = includeClipboard
      ? clipboardTextOverride ?? latestClip?.fullText ?? latestClip?.preview
      : undefined;
    const contextApp = useSystemStore.getState().foregroundContext?.appName;

    set({
      prompt,
      latestRunId: provisionalRunId,
      status: 'running',
      outputText: '',
      error: null,
    });

    try {
      const { runId } = await invokeCommand(COMMANDS.QUICK_ASK_EXECUTE, {
        prompt,
        includeClipboard,
        clipboardText: clipText,
        contextApp,
      });

      set((state) => {
        if (state.latestRunId !== provisionalRunId && state.latestRunId !== runId) {
          rememberSupersededRun(runId);
          return state;
        }
        return { latestRunId: runId };
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || 'AI 闪念调用失败');
      set((state) => {
        if (state.latestRunId !== provisionalRunId) return state;
        return {
          status: 'failed',
          error: msg,
        };
      });
    }
  },

  handleProgress: (progress) => {
    if (supersededRunIds.has(progress.runId)) {
      return;
    }

    set((state) => {
      const currentLatest = state.latestRunId;
      const isPendingClaim =
        currentLatest !== null &&
        currentLatest.startsWith('qa_pending_') &&
        !supersededRunIds.has(progress.runId);

      if (currentLatest !== null && progress.runId !== currentLatest && !isPendingClaim) {
        return state;
      }

      return {
        latestRunId: progress.runId,
        status: progress.status,
        outputText:
          progress.outputText ??
          progress.streamChunk ??
          state.outputText,
        error: progress.error ?? null,
      };
    });
  },

  pasteBack: async () => {
    const text = get().outputText.trim();
    if (!text) return false;
    try {
      await invokeCommand(COMMANDS.QUICK_ASK_PASTE_BACK, { text });
      set({ isOpen: false });
      return true;
    } catch {
      return false;
    }
  },
}));
