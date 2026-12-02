import { create } from 'zustand';
import { COMMANDS, type MemoItem } from '@contracts/ipc';
import { invokeCommand } from '@/lib/tauri-bridge';

function sortMemos(items: MemoItem[]): MemoItem[] {
  return [...items].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.completed !== b.completed) return a.completed ? 1 : -1;
    return b.updatedAt - a.updatedAt;
  });
}

interface MemoUpsertInput {
  id?: string;
  title: string;
  content: string;
  pinned?: boolean;
  completed?: boolean;
}

interface MemoStoreState {
  items: MemoItem[];
  query: string;
  loading: boolean;
  saving: boolean;
  error: string | null;
  loadMemos: (queryOverride?: string) => Promise<void>;
  setQuery: (query: string) => void;
  upsertMemo: (input: MemoUpsertInput) => Promise<MemoItem>;
  togglePin: (id: string) => Promise<void>;
  toggleComplete: (id: string) => Promise<void>;
  deleteMemo: (id: string) => Promise<void>;
}

export const useMemoStore = create<MemoStoreState>((set, get) => ({
  items: [],
  query: '',
  loading: false,
  saving: false,
  error: null,

  loadMemos: async (queryOverride) => {
    const q = queryOverride !== undefined ? queryOverride : get().query;
    set({ loading: true, error: null });
    try {
      const list = await invokeCommand(COMMANDS.MEMO_LIST, q.trim() ? { query: q.trim() } : {});
      set({ items: sortMemos(list), loading: false });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || '加载备忘录失败');
      set({ loading: false, error: message });
    }
  },

  setQuery: (query) => set({ query }),

  upsertMemo: async (input) => {
    set({ saving: true, error: null });
    try {
      const saved = await invokeCommand(COMMANDS.MEMO_UPSERT, {
        ...(input.id ? { id: input.id } : {}),
        title: input.title,
        content: input.content,
        ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
        ...(input.completed !== undefined ? { completed: input.completed } : {}),
      });
      set((state) => {
        const exists = state.items.some((m) => m.id === saved.id);
        const next = exists
          ? state.items.map((m) => (m.id === saved.id ? saved : m))
          : [saved, ...state.items];
        return { items: sortMemos(next), saving: false };
      });
      return saved;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || '保存备忘录失败');
      set({ saving: false, error: message });
      throw err;
    }
  },

  togglePin: async (id) => {
    try {
      const updated = await invokeCommand(COMMANDS.MEMO_TOGGLE_PIN, { id });
      set((state) => ({
        items: sortMemos(state.items.map((m) => (m.id === id ? updated : m))),
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || '置顶操作失败');
      set({ error: message });
    }
  },

  toggleComplete: async (id) => {
    try {
      const updated = await invokeCommand(COMMANDS.MEMO_TOGGLE_COMPLETE, { id });
      set((state) => ({
        items: sortMemos(state.items.map((m) => (m.id === id ? updated : m))),
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || '切换完成状态失败');
      set({ error: message });
    }
  },

  deleteMemo: async (id) => {
    try {
      await invokeCommand(COMMANDS.MEMO_DELETE, { id });
      set((state) => ({
        items: state.items.filter((m) => m.id !== id),
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || '删除备忘录失败');
      set({ error: message });
    }
  },
}));
