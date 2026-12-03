import { create } from 'zustand';
import {
  COMMANDS,
  type AppSettings,
  type McpConnectionInfo,
  type PartialAppSettings,
} from '@contracts/ipc';
import {
  broadcastSettingsUpdated,
  DEFAULT_APP_SETTINGS,
  DEFAULT_STT_SETTINGS,
  invokeCommand,
} from '@/lib/tauri-bridge';

interface SettingsStoreState {
  settings: AppSettings;
  mcpInfo: McpConnectionInfo | null;
  loaded: boolean;
  saving: boolean;
  loadSettings: () => Promise<void>;
  loadMcpInfo: () => Promise<void>;
  updateSettings: (patch: PartialAppSettings) => Promise<AppSettings>;
  setApiKey: (apiKey: string) => Promise<boolean>;
  setSttApiKey: (apiKey: string) => Promise<boolean>;
  applyExternalSettings: (settings: AppSettings) => void;
}

export const useSettingsStore = create<SettingsStoreState>((set, get) => ({
  settings: DEFAULT_APP_SETTINGS,
  mcpInfo: null,
  loaded: false,
  saving: false,

  loadSettings: async () => {
    try {
      const settings = await invokeCommand(COMMANDS.CONFIG_GET);
      set({ settings, loaded: true });
    } catch (err) {
      console.warn('[settings-store] loadSettings failed:', err);
      set({ loaded: true });
    }
  },

  loadMcpInfo: async () => {
    try {
      const mcpInfo = await invokeCommand(COMMANDS.MCP_GET_CONNECTION_INFO);
      set({ mcpInfo });
    } catch {
      // Leave null if backend not yet ready
    }
  },

  updateSettings: async (patch) => {
    set({ saving: true });
    try {
      const updated = await invokeCommand(COMMANDS.CONFIG_UPDATE, { patch });
      set({ settings: updated, saving: false });
      return updated;
    } catch (err) {
      set({ saving: false });
      throw err;
    }
  },

  setApiKey: async (apiKey) => {
    set({ saving: true });
    try {
      const saved = await invokeCommand(COMMANDS.CONFIG_SET_API_KEY, { apiKey });
      set((state) => ({
        settings: {
          ...state.settings,
          llm: { ...state.settings.llm, hasApiKey: saved },
        },
        saving: false,
      }));
      await broadcastSettingsUpdated(get().settings).catch((err) => {
        console.warn('[settings-store] broadcastSettingsUpdated failed:', err);
      });
      return saved;
    } catch (err) {
      set({ saving: false });
      throw err;
    }
  },

  setSttApiKey: async (apiKey) => {
    set({ saving: true });
    try {
      const saved = await invokeCommand(COMMANDS.STT_SET_API_KEY, { apiKey });
      set((state) => ({
        settings: {
          ...state.settings,
          stt: {
            ...(state.settings.stt ?? DEFAULT_STT_SETTINGS),
            hasCloudApiKey: saved,
          },
        },
        saving: false,
      }));
      await broadcastSettingsUpdated(get().settings).catch((err) => {
        console.warn('[settings-store] broadcastSettingsUpdated failed:', err);
      });
      return saved;
    } catch (err) {
      set({ saving: false });
      throw err;
    }
  },

  applyExternalSettings: (settings) => {
    set({ settings, loaded: true });
  },
}));
