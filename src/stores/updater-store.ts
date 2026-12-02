import { create } from 'zustand';
import {
  COMMANDS,
  type UpdateDownloadProgress,
  type UpdateInfo,
} from '@contracts/ipc';
import { invokeCommand } from '@/lib/tauri-bridge';

const INITIAL_PROGRESS: UpdateDownloadProgress = {
  status: 'idle',
  downloadedBytes: 0,
  totalBytes: 0,
  progress: 0,
};

interface UpdaterStoreState {
  info: UpdateInfo | null;
  progress: UpdateDownloadProgress;
  checking: boolean;
  installing: boolean;
  silentChecked: boolean;
  lastCheckedAt: number | null;
  error: string | null;

  loadStatus: () => Promise<void>;
  checkForUpdates: (opts?: { silent?: boolean }) => Promise<UpdateInfo | null>;
  installUpdate: () => Promise<void>;
  handleProgress: (progress: UpdateDownloadProgress) => void;
}

export const useUpdaterStore = create<UpdaterStoreState>((set, get) => ({
  info: null,
  progress: INITIAL_PROGRESS,
  checking: false,
  installing: false,
  silentChecked: false,
  lastCheckedAt: null,
  error: null,

  loadStatus: async () => {
    try {
      const progress = await invokeCommand(COMMANDS.UPDATER_GET_STATUS);
      set({
        progress,
        installing:
          progress.status === 'downloading' ||
          progress.status === 'verifying' ||
          progress.status === 'installing',
        error: progress.status === 'error' ? progress.error ?? null : null,
      });
    } catch {
      // Ignore if backend not ready
    }
  },

  checkForUpdates: async (opts) => {
    const silent = Boolean(opts?.silent);
    if (get().checking) return get().info;
    set({
      checking: true,
      ...(silent ? { silentChecked: true } : { error: null }),
    });
    try {
      const info = await invokeCommand(COMMANDS.UPDATER_CHECK);
      set((state) => ({
        info,
        checking: false,
        silentChecked: true,
        lastCheckedAt: Date.now(),
        error: null,
        progress:
          state.progress.status === 'downloading' ||
          state.progress.status === 'verifying' ||
          state.progress.status === 'installing'
            ? state.progress
            : {
                status: info.hasUpdate ? 'available' : 'up_to_date',
                latestVersion: info.latestVersion,
                downloadedBytes: 0,
                totalBytes: info.assetSizeBytes ?? 0,
                progress: 0,
                message: info.hasUpdate
                  ? `发现新版本 v${info.latestVersion}`
                  : '当前已是最新版本',
              },
      }));
      return info;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || '检查更新失败');
      set({
        checking: false,
        silentChecked: true,
        error: silent ? null : message,
      });
      return null;
    }
  },

  installUpdate: async () => {
    set({ installing: true, error: null });
    try {
      await invokeCommand(COMMANDS.UPDATER_INSTALL);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || '下载安装更新失败');
      set({
        installing: false,
        error: message,
        progress: {
          ...get().progress,
          status: 'error',
          error: message,
        },
      });
      throw err;
    }
  },

  handleProgress: (progress) => {
    const isBusy =
      progress.status === 'downloading' ||
      progress.status === 'verifying' ||
      progress.status === 'installing';
    set({
      progress,
      installing: isBusy,
      error: progress.status === 'error' ? progress.error ?? '更新过程出错' : null,
    });
  },
}));
