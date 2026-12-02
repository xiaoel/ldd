import { create } from 'zustand';
import {
  COMMANDS,
  type AgentStage,
  type AgentTaskState,
  type ApprovalDecision,
  type ApprovalRequest,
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
}

export const useAgentStore = create<AgentStoreState>((set, get) => ({
  tasks: {},
  approvalQueue: [],
  respondingId: null,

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
