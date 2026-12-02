import { create } from 'zustand';
import { COMMANDS, type ShelfItem } from '@contracts/ipc';
import { invokeCommand } from '@/lib/tauri-bridge';

interface ShelfStoreState {
  items: ShelfItem[];
  selectedIds: string[];
  busy: boolean;
  loadItems: () => Promise<void>;
  addItems: (payload: { paths?: string[]; text?: string }) => Promise<ShelfItem[]>;
  upsertItemsLocal: (items: ShelfItem[]) => void;
  removeItem: (id: string) => Promise<void>;
  clearAll: () => Promise<void>;
  toggleSelect: (id: string) => void;
  clearSelection: () => void;
  packSelectedZip: (ids?: string[]) => Promise<ShelfItem | null>;
  startNativeDrag: (ids: string[]) => Promise<{ ok: boolean; error?: string }>;
}

export const useShelfStore = create<ShelfStoreState>((set, get) => ({
  items: [],
  selectedIds: [],
  busy: false,

  loadItems: async () => {
    try {
      const items = await invokeCommand(COMMANDS.SHELF_LIST);
      set({ items });
    } catch {
      // Keep current items
    }
  },

  addItems: async (payload) => {
    set({ busy: true });
    try {
      const added = await invokeCommand(COMMANDS.SHELF_ADD_ITEMS, payload);
      if (added.length > 0) {
        set((state) => {
          const existingIds = new Set(added.map((a) => a.id));
          const merged = [...added, ...state.items.filter((i) => !existingIds.has(i.id))];
          return { items: merged, busy: false };
        });
      } else {
        set({ busy: false });
      }
      return added;
    } catch {
      set({ busy: false });
      return [];
    }
  },

  upsertItemsLocal: (newItems) => {
    if (newItems.length === 0) return;
    set((state) => {
      const incoming = new Set(newItems.map((n) => n.id));
      return {
        items: [...newItems, ...state.items.filter((item) => !incoming.has(item.id))],
      };
    });
  },

  removeItem: async (id) => {
    set((state) => ({
      items: state.items.filter((item) => item.id !== id),
      selectedIds: state.selectedIds.filter((sid) => sid !== id),
    }));
    try {
      await invokeCommand(COMMANDS.SHELF_REMOVE_ITEM, { id });
    } catch {
      // Re-sync from backend on failure
      void get().loadItems();
    }
  },

  clearAll: async () => {
    set({ items: [], selectedIds: [] });
    try {
      await invokeCommand(COMMANDS.SHELF_CLEAR);
    } catch {
      void get().loadItems();
    }
  },

  toggleSelect: (id) => {
    set((state) => {
      const exists = state.selectedIds.includes(id);
      return {
        selectedIds: exists
          ? state.selectedIds.filter((sid) => sid !== id)
          : [...state.selectedIds, id],
      };
    });
  },

  clearSelection: () => {
    set({ selectedIds: [] });
  },

  packSelectedZip: async (explicitIds) => {
    const ids = explicitIds ?? (get().selectedIds.length > 0
      ? get().selectedIds
      : get().items.map((i) => i.id));
    if (ids.length === 0) return null;
    set({ busy: true });
    try {
      const zipItem = await invokeCommand(COMMANDS.SHELF_PACK_ZIP, { ids });
      set((state) => ({
        items: [zipItem, ...state.items.filter((i) => i.id !== zipItem.id)],
        selectedIds: [],
        busy: false,
      }));
      return zipItem;
    } catch {
      set({ busy: false });
      return null;
    }
  },

  startNativeDrag: async (ids) => {
    if (ids.length === 0) {
      return { ok: false, error: '未选择可拖出的文件' };
    }
    try {
      await invokeCommand(COMMANDS.SHELF_START_DRAG, { ids });
      return { ok: true };
    } catch (err) {
      const raw =
        err instanceof Error
          ? err.message
          : typeof err === 'string'
            ? err
            : '';
      const message = raw.trim() || '无法拖出：原文件已移动或缺失';
      return { ok: false, error: message };
    }
  },
}));
