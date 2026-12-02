import { create } from 'zustand';
import {
  COMMANDS,
  type MediaControlAction,
  type MediaSnapshot,
} from '@contracts/ipc';
import { getMediaSnapshot, invokeCommand } from '@/lib/tauri-bridge';

const PAUSE_HIDE_TIMEOUT_MS = 180_000; // PRD M02: auto-exit media state after 3 min pause

interface MediaStoreState {
  media: MediaSnapshot | null;
  pausedAt: number | null;
  loadMedia: () => Promise<void>;
  setMedia: (snapshot: MediaSnapshot | null) => void;
  control: (action: MediaControlAction, value?: number) => Promise<void>;
  tickPlayback: () => void;
}

export const useMediaStore = create<MediaStoreState>((set, get) => ({
  media: null,
  pausedAt: null,

  loadMedia: async () => {
    const snapshot = await getMediaSnapshot();
    if (snapshot) {
      get().setMedia(snapshot);
    }
  },

  setMedia: (snapshot) => {
    if (!snapshot) {
      set({ media: null, pausedAt: null });
      return;
    }
    const prev = get();
    const pausedAt = snapshot.isPlaying
      ? null
      : (prev.pausedAt ?? Date.now());
    set({ media: snapshot, pausedAt });
  },

  control: async (action, value) => {
    const current = get().media;
    // Optimistic UI feedback so button feels instantaneous
    if (current) {
      if (action === 'play_pause') {
        const nextPlaying = !current.isPlaying;
        set({
          media: { ...current, isPlaying: nextPlaying },
          pausedAt: nextPlaying ? null : Date.now(),
        });
      } else if (action === 'seek' && typeof value === 'number') {
        set({
          media: {
            ...current,
            positionSec: Math.max(0, Math.min(current.durationSec, value)),
          },
        });
      }
    }
    try {
      await invokeCommand(COMMANDS.MEDIA_CONTROL, { action, value });
    } catch {
      // Backend will push authoritative snapshot on next poll/event
    }
  },

  tickPlayback: () => {
    const { media, pausedAt } = get();
    if (!media) return;
    if (media.isPlaying) {
      if (media.durationSec > 0 && media.positionSec < media.durationSec) {
        set({
          media: {
            ...media,
            positionSec: Math.min(media.durationSec, media.positionSec + 1),
          },
        });
      }
    } else if (pausedAt !== null && Date.now() - pausedAt > PAUSE_HIDE_TIMEOUT_MS) {
      set({ media: null, pausedAt: null });
    }
  },
}));
