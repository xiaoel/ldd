import { create } from 'zustand';
import {
  COMMANDS,
  type AgentStage,
  type AgentTaskState,
  type AiToolQuotaStatus,
  type ApprovalDecision,
  type ApprovalRequest,
  type HookInstallResult,
  type HookInstallStatus,
} from '@contracts/ipc';
import { invokeCommand, listAgentTasks } from '@/lib/tauri-bridge';

const ACTIVE_STAGES: ReadonlySet<AgentStage> = new Set([
  'thinking',
  'running_tool',
  'waiting_approval',
]);

export function isAgentStageActive(stage: AgentStage): boolean {
  return ACTIVE_STAGES.has(stage);
}

interface AgentStoreState {
  tasks: Record<string, AgentTaskState>;
  approvalQueue: ApprovalRequest[];
  respondingId: string | null;
  quotas: AiToolQuotaStatus[];
  quotasLoading: boolean;
  hookStatus: HookInstallStatus | null;
  hookBusy: boolean;
  hookMessage: string | null;
  loadTasks: () => Promise<void>;
  upsertTask: (task: AgentTaskState) => void;
  clearCompletedTasks: () => void;
  clearAllTasks: () => void;
  enqueueApproval: (req: ApprovalRequest) => void;
  expireApproval: (requestId: string) => void;
  respondApproval: (
    requestId: string,
    decision: ApprovalDecision,
    note?: string,
  ) => Promise<void>;
  setQuotas: (quotas: AiToolQuotaStatus[]) => void;
  loadQuotas: () => Promise<void>;
  refreshDiscovery: () => Promise<void>;
  loadHookStatus: () => Promise<void>;
  installClaudeHooks: (autoApproveLowRisk?: boolean) => Promise<HookInstallResult | null>;
  uninstallClaudeHooks: () => Promise<HookInstallResult | null>;
  installWorkbuddyHooks: (autoApproveLowRisk?: boolean) => Promise<HookInstallResult | null>;
  uninstallWorkbuddyHooks: () => Promise<HookInstallResult | null>;
}

async function executeHookAction(
  set: (partial: Partial<AgentStoreState>) => void,
  get: () => AgentStoreState,
  runner: () => Promise<HookInstallResult>,
  fallbackError: string,
): Promise<HookInstallResult | null> {
  if (get().hookBusy) return null;
  set({ hookBusy: true, hookMessage: null });
  try {
    const result = await runner();
    set({
      hookStatus: result.status,
      hookMessage: result.message,
    });
    return result;
  } catch (err) {
    set({
      hookMessage: err instanceof Error ? err.message : fallbackError,
    });
    return null;
  } finally {
    set({ hookBusy: false });
  }
}

export const useAgentStore = create<AgentStoreState>((set, get) => ({
  tasks: {},
  approvalQueue: [],
  respondingId: null,
  quotas: [],
  quotasLoading: false,
  hookStatus: null,
  hookBusy: false,
  hookMessage: null,

  loadTasks: async () => {
    const list = await listAgentTasks();
    if (list.length === 0) return;
    const map: Record<string, AgentTaskState> = {};
    for (const task of list) {
      map[task.taskId] = task;
    }
    set({ tasks: map });
  },

  upsertTask: (task) => {
    set((state) => ({
      tasks: {
        ...state.tasks,
        [task.taskId]: task,
      },
    }));
  },

  clearCompletedTasks: () => {
    set((state) => {
      const next: Record<string, AgentTaskState> = {};
      for (const [id, task] of Object.entries(state.tasks)) {
        if (isAgentStageActive(task.stage)) {
          next[id] = task;
        }
      }
      return { tasks: next };
    });
  },

  clearAllTasks: () => {
    set({ tasks: {}, approvalQueue: [], respondingId: null });
  },

  enqueueApproval: (req) => {
    set((state) => {
      const exists = state.approvalQueue.some((r) => r.requestId === req.requestId);
      if (exists) return state;
      return {
        approvalQueue: [...state.approvalQueue, req],
      };
    });
  },

  expireApproval: (requestId) => {
    set((state) => ({
      approvalQueue: state.approvalQueue.filter((r) => r.requestId !== requestId),
      respondingId: state.respondingId === requestId ? null : state.respondingId,
    }));
  },

  respondApproval: async (requestId, decision, note) => {
    if (get().respondingId === requestId) return;
    set({ respondingId: requestId });
    try {
      await invokeCommand(COMMANDS.APPROVAL_RESPOND, {
        requestId,
        decision,
        note,
      });
    } catch {
      // Even if mock or expired, remove from queue cleanly
    } finally {
      set((state) => ({
        approvalQueue: state.approvalQueue.filter((r) => r.requestId !== requestId),
        respondingId: state.respondingId === requestId ? null : state.respondingId,
      }));
    }
  },

  setQuotas: (quotas) => set({ quotas }),

  loadQuotas: async () => {
    set({ quotasLoading: true });
    try {
      const quotas = await invokeCommand(COMMANDS.AGENT_GET_QUOTA_SNAPSHOTS);
      set({ quotas });
    } catch {
      // Ignore transient startup errors
    } finally {
      set({ quotasLoading: false });
    }
  },

  refreshDiscovery: async () => {
    set({ quotasLoading: true });
    try {
      const quotas = await invokeCommand(COMMANDS.AGENT_REFRESH_DISCOVERY);
      set({ quotas });
    } catch {
      // Ignore refresh errors
    } finally {
      set({ quotasLoading: false });
    }
  },

  loadHookStatus: async () => {
    try {
      const hookStatus = await invokeCommand(COMMANDS.HOOKS_GET_STATUS);
      set({ hookStatus });
    } catch {
      // Ignore startup errors
    }
  },

  installClaudeHooks: async (autoApproveLowRisk = true) =>
    executeHookAction(
      set,
      get,
      () => invokeCommand(COMMANDS.HOOKS_INSTALL_CLAUDE_CODE, { autoApproveLowRisk }),
      '安装 Claude Code Hooks 失败',
    ),

  uninstallClaudeHooks: async () =>
    executeHookAction(
      set,
      get,
      () => invokeCommand(COMMANDS.HOOKS_UNINSTALL_CLAUDE_CODE),
      '卸载 Claude Code Hooks 失败',
    ),

  installWorkbuddyHooks: async (autoApproveLowRisk = true) =>
    executeHookAction(
      set,
      get,
      () => invokeCommand(COMMANDS.HOOKS_INSTALL_WORKBUDDY, { autoApproveLowRisk }),
      '安装 WorkBuddy Hooks 失败',
    ),

  uninstallWorkbuddyHooks: async () =>
    executeHookAction(
      set,
      get,
      () => invokeCommand(COMMANDS.HOOKS_UNINSTALL_WORKBUDDY),
      '卸载 WorkBuddy Hooks 失败',
    ),
}));

export function selectSortedAgentTasks(tasks: Record<string, AgentTaskState>): AgentTaskState[] {
  return Object.values(tasks).sort((a, b) => {
    const aActive = isAgentStageActive(a.stage) ? 1 : 0;
    const bActive = isAgentStageActive(b.stage) ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;
    return b.updatedAt - a.updatedAt;
  });
}

export function selectPrimaryActiveAgent(
  tasks: Record<string, AgentTaskState>,
): AgentTaskState | null {
  const sorted = selectSortedAgentTasks(tasks);
  return sorted.find((t) => isAgentStageActive(t.stage)) ?? null;
}
