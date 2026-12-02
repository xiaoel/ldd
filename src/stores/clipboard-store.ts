import { create } from 'zustand';
import { COMMANDS, type ClipboardItem } from '@contracts/ipc';
import { invokeCommand } from '@/lib/tauri-bridge';

function sortClipboardItems(list: ClipboardItem[]): ClipboardItem[] {
  return [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.createdAt - a.createdAt;
  });
}

/**
 * Returns the chronologically most recently copied clipboard item (by max `createdAt`),
 * unaffected by pinned-first display sorting.
 */
export function getLatestClipboardItem(items: ClipboardItem[]): ClipboardItem | null {
  if (items.length === 0) return null;
  let latest = items[0];
  for (let i = 1; i < items.length; i += 1) {
    if (items[i].createdAt > latest.createdAt) {
      latest = items[i];
    }
  }
  return latest;
}

interface ClipboardStoreState {
  items: ClipboardItem[];
  query: string;
  loading: boolean;
  loadItems: (query?: string) => Promise<void>;
  setQuery: (query: string) => void;
  upsertItem: (item: ClipboardItem) => void;
  togglePin: (id: string) => Promise<void>;
  deleteItem: (id: string) => Promise<void>;
  clearItems: (keepPinned?: boolean) => Promise<void>;
  pasteItem: (id: string) => Promise<boolean>;
}

export const useClipboardStore = create<ClipboardStoreState>((set, get) => ({
  items: [],
  query: '',
  loading: false,

  loadItems: async (explicitQuery) => {
    const q = explicitQuery !== undefined ? explicitQuery : get().query;
    set({ loading: true });
    try {
      const list = await invokeCommand(COMMANDS.CLIPBOARD_LIST, {
        query: q.trim() || undefined,
        limit: 80,
      });
      set({ items: sortClipboardItems(list), loading: false });
    } catch {
      set({ loading: false });
    }
  },

  setQuery: (query) => {
    set({ query });
  },

  upsertItem: (item) => {
    set((state) => {
      const rest = state.items.filter((existing) => existing.id !== item.id);
      return {
        items: sortClipboardItems([item, ...rest]).slice(0, 100),
      };
    });
  },

  togglePin: async (id) => {
    // Optimistic flip
    set((state) => ({
      items: sortClipboardItems(
        state.items.map((item) =>
          item.id === id ? { ...item, pinned: !item.pinned } : item,
        ),
      ),
    }));
    try {
      const updated = await invokeCommand(COMMANDS.CLIPBOARD_TOGGLE_PIN, { id });
      set((state) => ({
        items: sortClipboardItems(
          state.items.map((item) => (item.id === updated.id ? updated : item)),
        ),
      }));
    } catch {
      void get().loadItems();
    }
  },

  deleteItem: async (id) => {
    set((state) => ({
      items: state.items.filter((item) => item.id !== id),
    }));
    try {
      await invokeCommand(COMMANDS.CLIPBOARD_DELETE_ITEM, { id });
    } catch {
      void get().loadItems();
    }
  },

  clearItems: async (keepPinned = true) => {
    set((state) => ({
      items: keepPinned ? state.items.filter((item) => item.pinned) : [],
    }));
    try {
      await invokeCommand(COMMANDS.CLIPBOARD_CLEAR, { keepPinned });
    } catch {
      void get().loadItems();
    }
  },

  pasteItem: async (id) => {
    try {
      await invokeCommand(COMMANDS.CLIPBOARD_PASTE_ITEM, { id });
      return true;
    } catch {
      return false;
    }
  },
}));
