import { create } from 'zustand';
import {
  COMMANDS,
  type ShelfItem,
  type SkillExecutionResult,
  type SkillExportResult,
  type SkillImportResult,
  type SkillManifest,
} from '@contracts/ipc';
import { BUILTIN_MOCK_SKILLS, invokeCommand } from '@/lib/tauri-bridge';
import { copyToClipboard, matchMime } from '@/lib/format';
import { useShelfStore } from './shelf-store';

/** Run IDs whose completed side effects have already been applied. */
const completedRunIds = new Set<string>();
const COMPLETED_RUN_CACHE_LIMIT = 200;

/** Run IDs superseded by a newer execution; late events from them are ignored. */
const retiredRunIds = new Set<string>();
const RETIRED_RUN_CACHE_LIMIT = 200;

function claimCompletedRun(runId: string): boolean {
  if (completedRunIds.has(runId)) return false;
  completedRunIds.add(runId);
  if (completedRunIds.size > COMPLETED_RUN_CACHE_LIMIT) {
    const oldest = completedRunIds.values().next().value;
    if (oldest) completedRunIds.delete(oldest);
  }
  return true;
}

function retireRun(runId: string | null | undefined): void {
  if (!runId || runId.startsWith('pending_')) return;
  retiredRunIds.add(runId);
  if (retiredRunIds.size > RETIRED_RUN_CACHE_LIMIT) {
    const oldest = retiredRunIds.values().next().value;
    if (oldest) retiredRunIds.delete(oldest);
  }
}

export interface PasteBackNotice {
  runId: string;
  message: string;
}

interface SkillStoreState {
  skills: SkillManifest[];
  activeRun: SkillExecutionResult | null;
  latestRunId: string | null;
  lastSkillId: string | null;
  lastInputs: ShelfItem[];
  isResultVisible: boolean;
  pasteBackNotice: PasteBackNotice | null;
  loadSkills: () => Promise<void>;
  setSkills: (skills: SkillManifest[]) => void;
  upsertSkill: (manifest: SkillManifest) => Promise<SkillManifest>;
  deleteSkill: (skillId: string) => Promise<void>;
  exportSkillCode: (skillId: string) => Promise<SkillExportResult>;
  importSkillCode: (raw: string) => Promise<SkillImportResult>;
  executeSkill: (skillId: string, inputs: ShelfItem[]) => Promise<void>;
  handleProgress: (result: SkillExecutionResult) => void;
  retryLastSkill: () => Promise<void>;
  dismissResult: () => void;
  setPasteBackNotice: (notice: PasteBackNotice | null) => void;
  getRecommendedSkills: (mimeType?: string) => SkillManifest[];
}

export const useSkillStore = create<SkillStoreState>((set, get) => ({
  skills: BUILTIN_MOCK_SKILLS,
  activeRun: null,
  latestRunId: null,
  lastSkillId: null,
  lastInputs: [],
  isResultVisible: false,
  pasteBackNotice: null,

  loadSkills: async () => {
    try {
      const list = await invokeCommand(COMMANDS.SKILL_LIST, {});
      if (list.length > 0) {
        set({ skills: list });
      }
    } catch {
      // Keep fallback list
    }
  },

  setSkills: (skills) => {
    if (skills.length > 0) {
      set({ skills });
    }
  },

  upsertSkill: async (manifest) => {
    const saved = await invokeCommand(COMMANDS.SKILL_UPSERT, { manifest });
    set((state) => {
      const exists = state.skills.some((s) => s.id === saved.id);
      return {
        skills: exists
          ? state.skills.map((s) => (s.id === saved.id ? saved : s))
          : [saved, ...state.skills],
      };
    });
    return saved;
  },

  deleteSkill: async (skillId) => {
    await invokeCommand(COMMANDS.SKILL_DELETE, { skillId });
    set((state) => ({
      skills: state.skills.filter((s) => s.id !== skillId),
    }));
  },

  exportSkillCode: async (skillId) => {
    return invokeCommand(COMMANDS.SKILL_EXPORT_CODE, { skillId });
  },

  importSkillCode: async (raw) => {
    const res = await invokeCommand(COMMANDS.SKILL_IMPORT_CODE, { raw });
    set((state) => ({
      skills: [res.manifest, ...state.skills.filter((s) => s.id !== res.manifest.id)],
    }));
    return res;
  },

  executeSkill: async (skillId, inputs) => {
    const provisionalRunId = `pending_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    retireRun(get().activeRun?.runId);
    set({
      latestRunId: provisionalRunId,
      lastSkillId: skillId,
      lastInputs: inputs,
      isResultVisible: true,
      pasteBackNotice: null,
      activeRun: {
        runId: provisionalRunId,
        skillId,
        status: 'running',
        streamChunk: '正在接入 Magic Slot 引擎...',
      },
    });

    try {
      const { runId } = await invokeCommand(COMMANDS.SKILL_EXECUTE, {
        skillId,
        inputs,
      });
      set((state) => {
        if (state.latestRunId !== provisionalRunId && state.latestRunId !== runId) {
          return state;
        }
        return {
          latestRunId: runId,
          activeRun: state.activeRun
            ? {
                ...state.activeRun,
                runId,
              }
            : state.activeRun,
        };
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || 'Skill 执行失败');
      set((state) => {
        if (state.latestRunId !== provisionalRunId) {
          return state;
        }
        return {
          isResultVisible: true,
          activeRun: {
            runId: provisionalRunId,
            skillId,
            status: 'failed',
            error: msg,
          },
        };
      });
    }
  },

  handleProgress: (result) => {
    if (retiredRunIds.has(result.runId)) return;
    let accepted = false;
    set((state) => {
      const currentLatest = state.latestRunId;
      const isPendingClaim =
        currentLatest !== null &&
        currentLatest.startsWith('pending_') &&
        result.skillId === state.lastSkillId;

      if (currentLatest !== null && result.runId !== currentLatest && !isPendingClaim) {
        return state;
      }

      accepted = true;
      const prevSameRun =
        state.activeRun &&
        (state.activeRun.runId === result.runId || isPendingClaim)
          ? state.activeRun
          : null;

      const merged: SkillExecutionResult = {
        ...result,
        streamChunk: result.streamChunk ?? prevSameRun?.streamChunk,
        outputText: result.outputText ?? prevSameRun?.outputText,
        outputFiles: result.outputFiles ?? prevSameRun?.outputFiles,
      };
      return {
        latestRunId: result.runId,
        activeRun: merged,
        isResultVisible: true,
      };
    });

    if (accepted && result.status === 'completed' && claimCompletedRun(result.runId)) {
      const manifest = get().skills.find((s) => s.id === result.skillId);
      const outputText = result.outputText ?? '';

      if (manifest?.output.mode === 'paste_back' && outputText.trim()) {
        void invokeCommand(COMMANDS.QUICK_ASK_PASTE_BACK, {
          text: outputText,
          expectedWindowId: result.pasteTargetWindowId,
        }).catch((err: unknown) => {
          const message =
            err instanceof Error
              ? err.message
              : typeof err === 'string' && err.trim()
                ? err
                : '已复制到剪贴板，请手动 Ctrl+V 粘贴';
          set((state) =>
            state.latestRunId === result.runId
              ? { pasteBackNotice: { runId: result.runId, message } }
              : state,
          );
        });
      }

      if (manifest?.output.autoCopy === true && outputText.trim()) {
        void copyToClipboard(outputText);
      }

      if (result.outputFiles && result.outputFiles.length > 0) {
        useShelfStore.getState().upsertItemsLocal(result.outputFiles);
      }
    }
  },

  retryLastSkill: async () => {
    const { lastSkillId, lastInputs } = get();
    if (!lastSkillId) return;
    await get().executeSkill(lastSkillId, lastInputs);
  },

  dismissResult: () => {
    set((state) => ({
      isResultVisible: false,
      activeRun: state.activeRun?.status === 'running' ? state.activeRun : null,
    }));
  },

  setPasteBackNotice: (notice) => {
    set({ pasteBackNotice: notice });
  },

  getRecommendedSkills: (mimeType) => {
    const all = get().skills;
    if (!mimeType) return all.slice(0, 4);
    const matched = all.filter((skill) => matchMime(mimeType, skill.acceptMime));
    return matched.length > 0 ? matched.slice(0, 4) : all.slice(0, 4);
  },
}));
