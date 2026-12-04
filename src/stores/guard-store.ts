import { create } from 'zustand';
import {
  COMMANDS,
  type GuardIngestPayload,
  type GuardListenerStatus,
  type GuardMessage,
  type GuardSummaryProgress,
} from '@contracts/ipc';
import { invokeCommand } from '@/lib/tauri-bridge';

const URGENT_ALERT_AUTO_DISMISS_MS = 8000;

export interface GuardSummaryState {
  latestRunId: string | null;
  status: 'idle' | 'running' | 'completed' | 'failed';
  outputText: string;
  error: string | null;
}

interface GuardStoreState {
  messages: GuardMessage[];
  activeUrgentAlert: GuardMessage | null;
  summaryState: GuardSummaryState;
  loading: boolean;
  listenerStatus: GuardListenerStatus | null;
  listenerBusy: boolean;

  loadMessages: () => Promise<void>;
  loadListenerStatus: () => Promise<void>;
  requestListenerAccess: () => Promise<GuardListenerStatus | null>;
  ingestMessage: (payload: GuardIngestPayload) => Promise<GuardMessage>;
  markRead: (options: { ids?: string[]; all?: boolean }) => Promise<void>;
  clearMessages: (readOnly?: boolean) => Promise<void>;
  summarizeFolded: () => Promise<void>;
  dismissUrgentAlert: (markAsRead?: boolean) => void;
  handleMessageReceived: (msg: GuardMessage) => void;
  handleUrgentAlert: (msg: GuardMessage) => void;
  handleSummaryProgress: (progress: GuardSummaryProgress) => void;
  clearSummary: () => void;
  cleanupTimers: () => void;
}

let urgentAlertTimer: number | null = null;
const supersededSummaryRuns = new Set<string>();

function clearUrgentAlertTimer(): void {
  if (urgentAlertTimer !== null) {
    window.clearTimeout(urgentAlertTimer);
    urgentAlertTimer = null;
  }
}

function rememberSupersededSummary(runId: string | null): void {
  if (!runId || runId.startsWith('guard_pending_')) return;
  supersededSummaryRuns.add(runId);
  if (supersededSummaryRuns.size > 64) {
    const oldest = supersededSummaryRuns.values().next().value;
    if (oldest) supersededSummaryRuns.delete(oldest);
  }
}

const INITIAL_SUMMARY: GuardSummaryState = {
  latestRunId: null,
  status: 'idle',
  outputText: '',
  error: null,
};

export const useGuardStore = create<GuardStoreState>((set, get) => ({
  messages: [],
  activeUrgentAlert: null,
  summaryState: INITIAL_SUMMARY,
  loading: false,
  listenerStatus: null,
  listenerBusy: false,

  loadMessages: async () => {
    set({ loading: true });
    try {
      const list = await invokeCommand(COMMANDS.GUARD_LIST_MESSAGES, { limit: 120 });
      set({
        messages: [...list].sort((a, b) => b.createdAt - a.createdAt),
        loading: false,
      });
    } catch {
      set({ loading: false });
    }
  },

  loadListenerStatus: async () => {
    try {
      const status = await invokeCommand(COMMANDS.GUARD_GET_LISTENER_STATUS);
      set({ listenerStatus: status });
    } catch {
      // Ignore transient listener status read errors
    }
  },

  requestListenerAccess: async () => {
    set({ listenerBusy: true });
    try {
      const status = await invokeCommand(COMMANDS.GUARD_REQUEST_LISTENER_ACCESS);
      set({ listenerStatus: status, listenerBusy: false });
      return status;
    } catch {
      set({ listenerBusy: false });
      return null;
    }
  },

  ingestMessage: async (payload) => {
    const msg = await invokeCommand(COMMANDS.GUARD_INGEST_MESSAGE, payload);
    get().handleMessageReceived(msg);
    return msg;
  },

  markRead: async (options) => {
    set((state) => {
      const idSet = new Set(options.ids ?? []);
      const nextMessages = state.messages.map((m) => {
        if (options.all || idSet.has(m.id)) {
          return { ...m, read: true };
        }
        return m;
      });
      const currentAlert = state.activeUrgentAlert;
      const shouldDismissAlert =
        currentAlert !== null && (options.all || idSet.has(currentAlert.id));
      if (shouldDismissAlert) {
        clearUrgentAlertTimer();
      }
      return {
        messages: nextMessages,
        activeUrgentAlert: shouldDismissAlert ? null : currentAlert,
      };
    });

    try {
      await invokeCommand(COMMANDS.GUARD_MARK_READ, options);
    } catch {
      void get().loadMessages();
    }
  },

  clearMessages: async (readOnly = true) => {
    set((state) => ({
      messages: readOnly ? state.messages.filter((m) => !m.read) : [],
    }));
    try {
      await invokeCommand(COMMANDS.GUARD_CLEAR_MESSAGES, { readOnly });
    } catch {
      void get().loadMessages();
    }
  },

  summarizeFolded: async () => {
    rememberSupersededSummary(get().summaryState.latestRunId);
    const provisionalRunId = `guard_pending_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    set({
      summaryState: {
        latestRunId: provisionalRunId,
        status: 'running',
        outputText: '正在提炼未读折叠消息要点...',
        error: null,
      },
    });

    try {
      const { runId } = await invokeCommand(COMMANDS.GUARD_SUMMARIZE_FOLDED);
      set((state) => {
        if (
          state.summaryState.latestRunId !== provisionalRunId &&
          state.summaryState.latestRunId !== runId
        ) {
          rememberSupersededSummary(runId);
          return state;
        }
        return {
          summaryState: {
            ...state.summaryState,
            latestRunId: runId,
          },
        };
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || 'AI 总结失败');
      set((state) => {
        if (state.summaryState.latestRunId !== provisionalRunId) return state;
        return {
          summaryState: {
            ...state.summaryState,
            status: 'failed',
            error: msg,
          },
        };
      });
    }
  },

  dismissUrgentAlert: (markAsRead = false) => {
    const alert = get().activeUrgentAlert;
    clearUrgentAlertTimer();
    set({ activeUrgentAlert: null });
    if (markAsRead && alert) {
      void get().markRead({ ids: [alert.id] });
    }
  },

  handleMessageReceived: (msg) => {
    set((state) => {
      const rest = state.messages.filter((m) => m.id !== msg.id);
      return {
        messages: [msg, ...rest]
          .sort((a, b) => b.createdAt - a.createdAt)
          .slice(0, 200),
      };
    });
  },

  handleUrgentAlert: (msg) => {
    get().handleMessageReceived(msg);
    clearUrgentAlertTimer();
    set({ activeUrgentAlert: msg });
    urgentAlertTimer = window.setTimeout(() => {
      urgentAlertTimer = null;
      set((state) =>
        state.activeUrgentAlert?.id === msg.id
          ? { activeUrgentAlert: null }
          : state,
      );
    }, URGENT_ALERT_AUTO_DISMISS_MS);
  },

  handleSummaryProgress: (progress) => {
    if (supersededSummaryRuns.has(progress.runId)) {
      return;
    }

    set((state) => {
      const currentLatest = state.summaryState.latestRunId;
      const isPendingClaim =
        currentLatest !== null &&
        currentLatest.startsWith('guard_pending_') &&
        !supersededSummaryRuns.has(progress.runId);

      if (currentLatest !== null && progress.runId !== currentLatest && !isPendingClaim) {
        return state;
      }

      return {
        summaryState: {
          latestRunId: progress.runId,
          status: progress.status,
          outputText:
            progress.outputText ??
            progress.streamChunk ??
            state.summaryState.outputText,
          error: progress.error ?? null,
        },
      };
    });
  },

  clearSummary: () => {
    rememberSupersededSummary(get().summaryState.latestRunId);
    set({ summaryState: INITIAL_SUMMARY });
  },

  cleanupTimers: () => {
    clearUrgentAlertTimer();
  },
}));
