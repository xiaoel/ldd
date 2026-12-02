import { create } from 'zustand';
import {
  COMMANDS,
  type MeetingAudioSource,
  type MeetingNote,
  type MeetingRecorderState,
  type MeetingSummaryProgress,
  type MeetingTranscriptUpdatedPayload,
  type OfflineModelStatus,
  type ShelfItem,
  type SttMode,
} from '@contracts/ipc';
import { invokeCommand } from '@/lib/tauri-bridge';
import { useShelfStore } from './shelf-store';

const INITIAL_RECORDER_STATE: MeetingRecorderState = {
  isRecording: false,
  isPaused: false,
  elapsedSec: 0,
  audioLevel: 0,
  audioSource: 'system_and_mic',
  sttMode: 'cloud',
  liveTranscript: '',
};

const SUMMARIZING_PLACEHOLDER = '正在整理会议要点与行动项...';
let offlineModelReqSeq = 0;

interface StartRecordingParams {
  title?: string;
  audioSource?: MeetingAudioSource;
  sttMode?: SttMode;
}

interface MeetingStoreState {
  recorder: MeetingRecorderState;
  notes: MeetingNote[];
  selectedNoteId: string | null;
  activeNote: MeetingNote | null;
  offlineModel: OfflineModelStatus | null;
  streamingSummaries: Record<string, string>;
  summaryErrors: Record<string, string>;
  loadingNotes: boolean;
  starting: boolean;
  stopping: boolean;
  exportingNoteId: string | null;
  actionError: string | null;

  loadRecorderState: () => Promise<void>;
  loadNotes: (query?: string) => Promise<void>;
  loadOfflineModelStatus: () => Promise<void>;
  selectNote: (id: string | null) => Promise<void>;
  startRecording: (params?: StartRecordingParams) => Promise<MeetingRecorderState>;
  pauseRecording: (paused: boolean) => Promise<void>;
  stopRecording: () => Promise<MeetingNote | null>;
  deleteNote: (id: string) => Promise<void>;
  summarizeNote: (id: string) => Promise<void>;
  exportNoteToShelf: (id: string) => Promise<ShelfItem>;
  downloadOfflineModel: () => Promise<void>;
  deleteOfflineModel: () => Promise<void>;
  clearActionError: () => void;

  // Event handlers
  handleStateUpdated: (state: MeetingRecorderState) => void;
  handleTranscriptUpdated: (payload: MeetingTranscriptUpdatedPayload) => void;
  handleSummaryProgress: (progress: MeetingSummaryProgress) => void;
  handleModelDownloadProgress: (status: OfflineModelStatus) => void;
}

function upsertNoteList(notes: MeetingNote[], note: MeetingNote): MeetingNote[] {
  const exists = notes.some((n) => n.id === note.id);
  const next = exists ? notes.map((n) => (n.id === note.id ? note : n)) : [note, ...notes];
  return next.sort((a, b) => b.createdAt - a.createdAt);
}

export const useMeetingStore = create<MeetingStoreState>((set, get) => ({
  recorder: INITIAL_RECORDER_STATE,
  notes: [],
  selectedNoteId: null,
  activeNote: null,
  offlineModel: null,
  streamingSummaries: {},
  summaryErrors: {},
  loadingNotes: false,
  starting: false,
  stopping: false,
  exportingNoteId: null,
  actionError: null,

  loadRecorderState: async () => {
    try {
      const recorder = await invokeCommand(COMMANDS.MEETING_GET_STATE);
      set({ recorder });
    } catch {
      // Keep current recorder state
    }
  },

  loadNotes: async (query) => {
    set({ loadingNotes: true });
    try {
      const notes = await invokeCommand(
        COMMANDS.MEETING_LIST_NOTES,
        query?.trim() ? { query: query.trim(), limit: 50 } : { limit: 50 },
      );
      set((state) => {
        const selected = state.selectedNoteId
          ? notes.find((n) => n.id === state.selectedNoteId) ?? state.activeNote
          : state.activeNote;
        return {
          notes: [...notes].sort((a, b) => b.createdAt - a.createdAt),
          activeNote: selected,
          loadingNotes: false,
        };
      });
    } catch {
      set({ loadingNotes: false });
    }
  },

  loadOfflineModelStatus: async () => {
    const seq = ++offlineModelReqSeq;
    try {
      const offlineModel = await invokeCommand(COMMANDS.STT_GET_OFFLINE_MODEL_STATUS);
      if (seq === offlineModelReqSeq) {
        set({ offlineModel });
      }
    } catch {
      // Ignore when backend not ready
    }
  },

  selectNote: async (id) => {
    if (!id) {
      set({ selectedNoteId: null, activeNote: null });
      return;
    }
    const cached = get().notes.find((n) => n.id === id) ?? null;
    set({ selectedNoteId: id, activeNote: cached });
    try {
      const full = await invokeCommand(COMMANDS.MEETING_GET_NOTE, { id });
      if (full) {
        set((state) => ({
          notes: upsertNoteList(state.notes, full),
          activeNote: state.selectedNoteId === id ? full : state.activeNote,
        }));
      }
    } catch {
      // Keep cached note
    }
  },

  startRecording: async (params) => {
    set({ starting: true, actionError: null });
    try {
      const recorder = await invokeCommand(COMMANDS.MEETING_START_RECORDING, params ?? {});
      set({ recorder, starting: false });
      void get().loadNotes();
      return recorder;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || '启动会议录音失败');
      set({ starting: false, actionError: message });
      throw err;
    }
  },

  pauseRecording: async (paused) => {
    set({ actionError: null });
    try {
      const recorder = await invokeCommand(COMMANDS.MEETING_PAUSE_RECORDING, { paused });
      set({ recorder });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || '切换录音状态失败');
      set({ actionError: message });
    }
  },

  stopRecording: async () => {
    set({ stopping: true, actionError: null });
    try {
      const note = await invokeCommand(COMMANDS.MEETING_STOP_RECORDING);
      set((state) => ({
        stopping: false,
        recorder: {
          ...state.recorder,
          activeNoteId: undefined,
          isRecording: false,
          isPaused: false,
          audioLevel: 0,
        },
        notes: upsertNoteList(state.notes, note),
        selectedNoteId: note.id,
        activeNote: note,
      }));
      return note;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || '停止录音失败');
      set({ stopping: false, actionError: message });
      return null;
    }
  },

  deleteNote: async (id) => {
    set({ actionError: null });
    try {
      await invokeCommand(COMMANDS.MEETING_DELETE_NOTE, { id });
      set((state) => ({
        notes: state.notes.filter((n) => n.id !== id),
        selectedNoteId: state.selectedNoteId === id ? null : state.selectedNoteId,
        activeNote: state.activeNote?.id === id ? null : state.activeNote,
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || '删除会议纪要失败');
      set({ actionError: message });
    }
  },

  summarizeNote: async (id) => {
    set((state) => {
      const nextErrors = { ...state.summaryErrors };
      delete nextErrors[id];
      return {
        actionError: null,
        summaryErrors: nextErrors,
        streamingSummaries: {
          ...state.streamingSummaries,
          [id]: SUMMARIZING_PLACEHOLDER,
        },
        notes: state.notes.map((n) => (n.id === id ? { ...n, status: 'summarizing' } : n)),
        activeNote:
          state.activeNote?.id === id
            ? { ...state.activeNote, status: 'summarizing' }
            : state.activeNote,
      };
    });
    try {
      await invokeCommand(COMMANDS.MEETING_SUMMARIZE_NOTE, { id });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || '生成 AI 纪要失败');
      set((state) => {
        const nextStreams = { ...state.streamingSummaries };
        delete nextStreams[id];
        return {
          streamingSummaries: nextStreams,
          summaryErrors: { ...state.summaryErrors, [id]: message },
          actionError: message,
        };
      });
    }
  },

  exportNoteToShelf: async (id) => {
    set({ exportingNoteId: id, actionError: null });
    try {
      const shelfItem = await invokeCommand(COMMANDS.MEETING_EXPORT_TO_SHELF, { id });
      useShelfStore.getState().upsertItemsLocal([shelfItem]);
      set({ exportingNoteId: null });
      return shelfItem;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || '导出到暂存架失败');
      set({ exportingNoteId: null, actionError: message });
      throw err;
    }
  },

  downloadOfflineModel: async () => {
    offlineModelReqSeq += 1;
    set({ actionError: null });
    try {
      const status = await invokeCommand(COMMANDS.STT_DOWNLOAD_OFFLINE_MODEL);
      set({ offlineModel: status });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || '离线模型下载启动失败');
      set({ actionError: message });
      throw err;
    }
  },

  deleteOfflineModel: async () => {
    offlineModelReqSeq += 1;
    set({ actionError: null });
    try {
      const status = await invokeCommand(COMMANDS.STT_DELETE_OFFLINE_MODEL);
      set({ offlineModel: status });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || '删除离线模型失败');
      set({ actionError: message });
      throw err;
    }
  },

  clearActionError: () => set({ actionError: null }),

  handleStateUpdated: (recorder) => {
    set({ recorder });
  },

  handleTranscriptUpdated: (payload) => {
    set((state) => {
      const isCurrentRecording = state.recorder.activeNoteId === payload.noteId;
      const nextNotes = state.notes.map((n) =>
        n.id === payload.noteId
          ? { ...n, transcript: payload.transcript, updatedAt: Date.now() }
          : n,
      );
      const nextActive =
        state.activeNote?.id === payload.noteId
          ? { ...state.activeNote, transcript: payload.transcript, updatedAt: Date.now() }
          : state.activeNote;
      return {
        recorder: isCurrentRecording
          ? { ...state.recorder, liveTranscript: payload.transcript }
          : state.recorder,
        notes: nextNotes,
        activeNote: nextActive,
      };
    });
  },

  handleSummaryProgress: (progress) => {
    set((state) => {
      const { noteId, status, streamChunk, summaryMarkdown, error } = progress;
      if (status === 'running') {
        const prevRaw = state.streamingSummaries[noteId] ?? '';
        const prev = prevRaw === SUMMARIZING_PLACEHOLDER ? '' : prevRaw;
        let nextText: string;
        if (typeof summaryMarkdown === 'string' && summaryMarkdown.length > 0) {
          nextText = summaryMarkdown;
        } else if (typeof streamChunk === 'string' && streamChunk.length > 0) {
          nextText = prev + streamChunk;
        } else {
          nextText = prevRaw || SUMMARIZING_PLACEHOLDER;
        }
        const nextErrors = { ...state.summaryErrors };
        delete nextErrors[noteId];
        return {
          streamingSummaries: { ...state.streamingSummaries, [noteId]: nextText },
          summaryErrors: nextErrors,
          notes: state.notes.map((n) => (n.id === noteId ? { ...n, status: 'summarizing' } : n)),
          activeNote:
            state.activeNote?.id === noteId
              ? { ...state.activeNote, status: 'summarizing' }
              : state.activeNote,
        };
      }

      if (status === 'completed') {
        const prevRaw = state.streamingSummaries[noteId] ?? '';
        const prevClean = prevRaw === SUMMARIZING_PLACEHOLDER ? '' : prevRaw;
        const finalMd = summaryMarkdown ?? prevClean;
        const nextStreams = { ...state.streamingSummaries };
        delete nextStreams[noteId];
        const nextErrors = { ...state.summaryErrors };
        delete nextErrors[noteId];
        const now = Date.now();
        return {
          streamingSummaries: nextStreams,
          summaryErrors: nextErrors,
          notes: state.notes.map((n) =>
            n.id === noteId
              ? { ...n, summaryMarkdown: finalMd, status: 'completed', error: undefined, updatedAt: now }
              : n,
          ),
          activeNote:
            state.activeNote?.id === noteId
              ? {
                  ...state.activeNote,
                  summaryMarkdown: finalMd,
                  status: 'completed',
                  error: undefined,
                  updatedAt: now,
                }
              : state.activeNote,
        };
      }

      // status === 'failed'
      const errMsg = error || 'AI 会议纪要生成失败';
      const nextStreams = { ...state.streamingSummaries };
      delete nextStreams[noteId];
      return {
        streamingSummaries: nextStreams,
        summaryErrors: { ...state.summaryErrors, [noteId]: errMsg },
        notes: state.notes.map((n) =>
          n.id === noteId ? { ...n, status: 'failed', error: errMsg } : n,
        ),
        activeNote:
          state.activeNote?.id === noteId
            ? { ...state.activeNote, status: 'failed', error: errMsg }
            : state.activeNote,
      };
    });
  },

  handleModelDownloadProgress: (status) => {
    set({ offlineModel: status });
  },
}));
