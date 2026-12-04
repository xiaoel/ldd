import { create } from 'zustand';
import {
  COMMANDS,
  EVENTS,
  type DisplayMetrics,
  type HudEvent,
  type IslandDragPreviewPayload,
  type IslandMode,
  type IslandNotificationPayload,
  type NativeDropPayload,
} from '@contracts/ipc';
import {
  invokeCommand,
  listenCompanionPetBroadcast,
  listenDemoResetBroadcast,
  listenEvent,
  listenSettingsUpdated,
  listenTeleprompterScriptUpdated,
  type UnlistenFn,
} from '@/lib/tauri-bridge';
import { guessMimeFromName, matchMime } from '@/lib/format';
import { useMediaStore } from './media-store';
import { useShelfStore } from './shelf-store';
import { selectPrimaryActiveAgent, useAgentStore } from './agent-store';
import { useSkillStore } from './skill-store';
import { useSettingsStore } from './settings-store';
import { useTeleprompterStore } from './teleprompter-store';
import { useCompanionStore } from './companion-store';
import { useSystemStore } from './system-store';
import { useClipboardStore } from './clipboard-store';
import { useQuickAskStore } from './quick-ask-store';
import { useGuardStore } from './guard-store';
import { startCalendarTicker, useCalendarStore } from './calendar-store';
import { useMemoStore } from './memo-store';
import { useMeetingStore } from './meeting-store';
import { useUpdaterStore } from './updater-store';
import {
  loadPersistedResizeHeight,
  type ResizeAreaKey,
} from '@/components/common/ResizeHandle';

export type ExpandedTab =
  | 'media'
  | 'shelf'
  | 'clipboard'
  | 'memo'
  | 'meeting'
  | 'inbox'
  | 'agent';
export type ModalKind = 'approval' | 'teleprompter' | 'guard_alert' | 'quick_ask' | null;

/** User-resizable island popups persisted by `ResizeHandle`. */
export type PopupResizeKey = ResizeAreaKey;

const NOTIFY_AUTO_DISMISS_MS = 3000;
const HUD_AUTO_DISMISS_MS = 1800;

interface IslandStoreState {
  isExpanded: boolean;
  isPinned: boolean;
  isHovered: boolean;
  isInputFocused: boolean;
  activeTab: ExpandedTab;

  // P1: Drag-wake morph state
  isDragAwake: boolean;
  dragCursorX: number;
  selectedDragSkillId: string | null;

  // P3 / P4: Transient overlays
  notification: IslandNotificationPayload | null;
  hud: HudEvent | null;

  // Fullscreen avoidance (Windows parity)
  fullscreenHidden: boolean;

  // Movable three-edge dock metrics & drag preview
  displayMetrics: DisplayMetrics | null;
  dragPreview: IslandDragPreviewPayload | null;

  // User-dragged popup heights (clamped by IslandApp / ResizeHandle)
  resizeHeights: Partial<Record<PopupResizeKey, number>>;

  // Actions
  setHovered: (hovered: boolean) => void;
  setFullscreenHidden: (hidden: boolean) => void;
  setDisplayMetrics: (metrics: DisplayMetrics | null) => void;
  loadDisplayMetrics: () => Promise<void>;
  setDragPreview: (preview: IslandDragPreviewPayload | null) => void;
  setResizeHeight: (key: PopupResizeKey, height: number | null) => void;
  setExpanded: (expanded: boolean, tab?: ExpandedTab) => void;
  togglePinned: () => void;
  setActiveTab: (tab: ExpandedTab) => void;
  setInputFocused: (focused: boolean) => void;
  setDragWake: (active: boolean, cursorX?: number) => void;
  setSelectedDragSkillId: (skillId: string | null) => void;
  pushNotification: (payload: IslandNotificationPayload) => void;
  dismissNotification: () => void;
  pushHud: (payload: HudEvent) => void;
  handleNativeDrop: (payload: NativeDropPayload) => Promise<void>;
  resetDemoOverlay: () => void;
}

let notifyTimer: number | null = null;
let hudTimer: number | null = null;

// Restore persisted popup heights before the first render to avoid a resize jump.
const initialResizeHeights: Partial<Record<PopupResizeKey, number>> = {
  quick_ask: loadPersistedResizeHeight('quick_ask'),
  teleprompter: loadPersistedResizeHeight('teleprompter'),
  skill_result: loadPersistedResizeHeight('skill_result'),
};

export const useIslandStore = create<IslandStoreState>((set, get) => ({
  isExpanded: false,
  isPinned: false,
  isHovered: false,
  isInputFocused: false,
  activeTab: 'media',

  isDragAwake: false,
  dragCursorX: 410,
  selectedDragSkillId: null,

  notification: null,
  hud: null,
  fullscreenHidden: false,
  displayMetrics: null,
  dragPreview: null,
  resizeHeights: initialResizeHeights,

  setHovered: (hovered) => set({ isHovered: hovered }),

  setFullscreenHidden: (hidden) => set({ fullscreenHidden: hidden }),

  setDisplayMetrics: (metrics) => set({ displayMetrics: metrics }),

  loadDisplayMetrics: async () => {
    try {
      const metrics = await invokeCommand(COMMANDS.GET_DISPLAY_METRICS);
      set({ displayMetrics: metrics });
    } catch {
      // Ignore startup errors before window is ready
    }
  },

  setDragPreview: (preview) => set({ dragPreview: preview?.active ? preview : null }),

  setResizeHeight: (key, height) =>
    set((state) => {
      if (height === null) {
        if (!(key in state.resizeHeights)) return state;
        const next = { ...state.resizeHeights };
        delete next[key];
        return { resizeHeights: next };
      }
      if (state.resizeHeights[key] === height) return state;
      return { resizeHeights: { ...state.resizeHeights, [key]: height } };
    }),

  setExpanded: (expanded, tab) => {
    if (!expanded) {
      // Immediately release front camera hardware light if Mirror was open
      if (useSystemStore.getState().mirrorOpen) {
        useSystemStore.getState().setMirrorOpen(false);
      }
    }
    set((state) => ({
      isExpanded: expanded,
      activeTab: tab ?? state.activeTab,
      isPinned: expanded ? state.isPinned : false,
      isInputFocused: expanded ? state.isInputFocused : false,
    }));
    if (expanded) {
      const targetTab = tab ?? get().activeTab;
      if (targetTab === 'shelf') void useShelfStore.getState().loadItems();
      if (targetTab === 'clipboard') void useClipboardStore.getState().loadItems();
      if (targetTab === 'memo') void useMemoStore.getState().loadMemos();
      if (targetTab === 'meeting') {
        void useMeetingStore.getState().loadRecorderState();
        void useMeetingStore.getState().loadNotes();
        void useMeetingStore.getState().loadOfflineModelStatus();
      }
      if (targetTab === 'inbox') void useGuardStore.getState().loadMessages();
      if (targetTab === 'agent') {
        void useAgentStore.getState().loadQuotas();
        void useAgentStore.getState().loadHookStatus();
      }
    }
  },

  togglePinned: () =>
    set((state) => ({
      isPinned: !state.isPinned,
      isExpanded: !state.isPinned ? true : state.isExpanded,
    })),

  setActiveTab: (tab) => {
    if (useSystemStore.getState().mirrorOpen) {
      useSystemStore.getState().setMirrorOpen(false);
    }
    set({ activeTab: tab, isInputFocused: false });
    if (tab === 'shelf') {
      void useShelfStore.getState().loadItems();
    } else if (tab === 'clipboard') {
      void useClipboardStore.getState().loadItems();
    } else if (tab === 'memo') {
      void useMemoStore.getState().loadMemos();
    } else if (tab === 'meeting') {
      void useMeetingStore.getState().loadRecorderState();
      void useMeetingStore.getState().loadNotes();
      void useMeetingStore.getState().loadOfflineModelStatus();
    } else if (tab === 'inbox') {
      void useGuardStore.getState().loadMessages();
    } else if (tab === 'agent') {
      void useAgentStore.getState().loadQuotas();
      void useAgentStore.getState().loadHookStatus();
    }
  },

  setInputFocused: (focused) => set({ isInputFocused: focused }),

  setDragWake: (active, cursorX) =>
    set((state) => ({
      isDragAwake: active,
      dragCursorX: typeof cursorX === 'number' ? cursorX : state.dragCursorX,
      selectedDragSkillId: active ? state.selectedDragSkillId : null,
    })),

  setSelectedDragSkillId: (skillId) => set({ selectedDragSkillId: skillId }),

  pushNotification: (payload) => {
    if (notifyTimer !== null) {
      window.clearTimeout(notifyTimer);
      notifyTimer = null;
    }
    set({ notification: payload });
    notifyTimer = window.setTimeout(() => {
      notifyTimer = null;
      set((state) =>
        state.notification?.id === payload.id ? { notification: null } : state,
      );
    }, NOTIFY_AUTO_DISMISS_MS);
  },

  dismissNotification: () => {
    if (notifyTimer !== null) {
      window.clearTimeout(notifyTimer);
      notifyTimer = null;
    }
    set({ notification: null });
  },

  pushHud: (payload) => {
    if (hudTimer !== null) {
      window.clearTimeout(hudTimer);
      hudTimer = null;
    }
    set({ hud: payload });
    hudTimer = window.setTimeout(() => {
      hudTimer = null;
      set({ hud: null });
    }, HUD_AUTO_DISMISS_MS);
  },

  handleNativeDrop: async (payload) => {
    const { paths, text, zone, skillId } = payload;
    const shelfStore = useShelfStore.getState();
    const skillStore = useSkillStore.getState();

    set({ isDragAwake: false });

    const added = await shelfStore.addItems({
      paths: paths.length > 0 ? paths : undefined,
      text: text?.trim() ? text : undefined,
    });

    if (zone === 'shelf') {
      get().pushNotification({
        id: `drop_shelf_${Date.now()}`,
        title: `已暂存 ${added.length || 1} 项到 AirShelf`,
        body: added[0]?.name ?? '随时可按住拖出至任意软件',
        tone: 'good',
        createdAt: Date.now(),
      });
      return;
    }

    const targetInputs = added;
    const primaryMime =
      targetInputs[0]?.mimeType ??
      (paths[0] ? guessMimeFromName(paths[0]) : 'text/plain');

    const chosenSkillId =
      skillId ??
      get().selectedDragSkillId ??
      skillStore.skills.find((s) => matchMime(primaryMime, s.acceptMime))?.id ??
      skillStore.skills[0]?.id;

    set({ selectedDragSkillId: null });

    if (chosenSkillId && targetInputs.length > 0) {
      await skillStore.executeSkill(chosenSkillId, targetInputs);
    } else {
      get().pushNotification({
        id: `drop_magic_empty_${Date.now()}`,
        title: '未检测到可用素材',
        body: '请拖入图片、文档或文本片段到 Magic Slot',
        tone: 'warn',
        createdAt: Date.now(),
      });
    }
  },

  resetDemoOverlay: () => {
    if (notifyTimer !== null) window.clearTimeout(notifyTimer);
    if (hudTimer !== null) window.clearTimeout(hudTimer);
    notifyTimer = null;
    hudTimer = null;
    useTeleprompterStore.getState().closeTeleprompter();
    useTeleprompterStore.getState().dismissMeetingPrompt();
    useGuardStore.getState().dismissUrgentAlert(false);
    useQuickAskStore.getState().closeQuickAsk();
    const sys = useSystemStore.getState();
    sys.setMirrorOpen(false);
    sys.resetPomodoro();
    sys.setAmbientPreset('off');
    sys.clearWoodenFishBubble();
    set({
      isDragAwake: false,
      isExpanded: false,
      isPinned: false,
      isInputFocused: false,
      notification: null,
      hud: null,
      selectedDragSkillId: null,
    });
  },
}));

/**
 * Pure P0~P8 Priority Arbitrator (strictly aligned with PRD Section 2.3):
 *   P0: Pending MCP / Agent Approval     -> mode: 'modal', modalKind: 'approval'
 *   P1: Active drag-wake near top        -> mode: 'drag_morph'
 *   P2: Stealth AI Teleprompter          -> mode: 'modal', modalKind: 'teleprompter'
 *   P4: AI Guard Urgent Alert            -> mode: 'modal', modalKind: 'guard_alert'
 *   P5: Global AI Quick Ask              -> mode: 'modal', modalKind: 'quick_ask'
 *   P7 (interactive): Expanded / Pinned  -> mode: 'expanded'
 *   P7 (concurrent): Media + (Agent|Pomo) or (Agent + Pomo) -> mode: 'split'
 *   P8: Idle / single background         -> mode: 'compact'
 */
export function computeIslandState(params: {
  hasPendingApproval: boolean;
  isDragAwake: boolean;
  isTeleprompterOpen: boolean;
  hasUrgentGuardAlert: boolean;
  isQuickAskOpen: boolean;
  isExpanded: boolean;
  isPinned: boolean;
  hasMedia: boolean;
  hasActiveAgent: boolean;
  isPomoRunning: boolean;
}): { mode: IslandMode; modalKind: ModalKind } {
  if (params.hasPendingApproval) {
    return { mode: 'modal', modalKind: 'approval' };
  }
  if (params.isDragAwake) {
    return { mode: 'drag_morph', modalKind: null };
  }
  if (params.isTeleprompterOpen) {
    return { mode: 'modal', modalKind: 'teleprompter' };
  }
  if (params.hasUrgentGuardAlert) {
    return { mode: 'modal', modalKind: 'guard_alert' };
  }
  if (params.isQuickAskOpen) {
    return { mode: 'modal', modalKind: 'quick_ask' };
  }
  if (params.isExpanded || params.isPinned) {
    return { mode: 'expanded', modalKind: null };
  }
  if (
    (params.hasMedia && (params.hasActiveAgent || params.isPomoRunning)) ||
    (params.hasActiveAgent && params.isPomoRunning)
  ) {
    return { mode: 'split', modalKind: null };
  }
  return { mode: 'compact', modalKind: null };
}

export function useResolvedIslandState(): { mode: IslandMode; modalKind: ModalKind } {
  const hasPendingApproval = useAgentStore((s) => s.approvalQueue.length > 0);
  const hasActiveAgent = useAgentStore((s) => selectPrimaryActiveAgent(s.tasks) !== null);
  const hasMedia = useMediaStore((s) => s.media !== null);
  const isTeleprompterOpen = useTeleprompterStore((s) => s.isOpen);
  const hasUrgentGuardAlert = useGuardStore((s) => s.activeUrgentAlert !== null);
  const isQuickAskOpen = useQuickAskStore((s) => s.isOpen);
  const isPomoRunning = useSystemStore((s) => s.pomoRunning);
  const isDragAwake = useIslandStore((s) => s.isDragAwake);
  const isExpanded = useIslandStore((s) => s.isExpanded);
  const isPinned = useIslandStore((s) => s.isPinned);

  return computeIslandState({
    hasPendingApproval,
    isDragAwake,
    isTeleprompterOpen,
    hasUrgentGuardAlert,
    isQuickAskOpen,
    isExpanded,
    isPinned,
    hasMedia,
    hasActiveAgent,
    isPomoRunning,
  });
}

export function useResolvedIslandMode(): IslandMode {
  return useResolvedIslandState().mode;
}

/**
 * Initializes all backend IPC snapshots & event subscriptions once for the main island.
 */
export async function initIslandSubscriptions(): Promise<UnlistenFn> {
  void Promise.all([
    useSettingsStore.getState().loadSettings(),
    useSettingsStore.getState().loadMcpInfo(),
    useShelfStore.getState().loadItems(),
    useSkillStore.getState().loadSkills(),
    useMediaStore.getState().loadMedia(),
    useAgentStore.getState().loadTasks(),
    useAgentStore.getState().loadQuotas(),
    useAgentStore.getState().loadHookStatus(),
    useTeleprompterStore.getState().loadAvState(),
    useTeleprompterStore.getState().loadScript(),
    useSystemStore.getState().loadMetrics(),
    useSystemStore.getState().loadForegroundContext(),
    useClipboardStore.getState().loadItems(),
    useGuardStore.getState().loadMessages(),
    useCalendarStore.getState().loadNext(),
    useMemoStore.getState().loadMemos(),
    useMeetingStore.getState().loadRecorderState(),
    useMeetingStore.getState().loadNotes(),
    useMeetingStore.getState().loadOfflineModelStatus(),
    useUpdaterStore.getState().loadStatus(),
    useCompanionStore.getState().loadCustomCompanions(),
    useIslandStore.getState().loadDisplayMetrics(),
  ]);

  const unlisteners = await Promise.all([
    listenEvent(EVENTS.DRAG_WAKE, (payload) => {
      useIslandStore.getState().setDragWake(payload.active, payload.cursorX);
    }),
    listenEvent(EVENTS.ISLAND_DRAG_PREVIEW, (payload) => {
      useIslandStore.getState().setDragPreview(payload);
    }),
    listenEvent(EVENTS.FULLSCREEN_CHANGED, (payload) => {
      useIslandStore.getState().setFullscreenHidden(payload.hidden);
    }),
    listenEvent(EVENTS.NATIVE_DROP, (payload) => {
      void useIslandStore.getState().handleNativeDrop(payload);
    }),
    listenEvent(EVENTS.ISLAND_NOTIFY, (payload) => {
      useIslandStore.getState().pushNotification(payload);
      const text = `${payload.title} ${payload.body ?? ''}`;
      if (/成品|交付|暂存|AirShelf|artifact|deliver|shelf/i.test(text)) {
        void useShelfStore.getState().loadItems();
      }
    }),
    listenEvent(EVENTS.MEDIA_UPDATED, (snapshot) => {
      useMediaStore.getState().setMedia(snapshot);
    }),
    listenEvent(EVENTS.AGENT_TASK_UPDATED, (task) => {
      useAgentStore.getState().upsertTask(task);
    }),
    listenEvent(EVENTS.AGENT_QUOTAS_UPDATED, (quotas) => {
      useAgentStore.getState().setQuotas(quotas);
    }),
    listenEvent(EVENTS.AGENT_APPROVAL_REQUESTED, (req) => {
      useAgentStore.getState().enqueueApproval(req);
    }),
    listenEvent(EVENTS.AGENT_APPROVAL_EXPIRED, ({ requestId }) => {
      useAgentStore.getState().expireApproval(requestId);
    }),
    listenEvent(EVENTS.SKILL_PROGRESS, (result) => {
      useSkillStore.getState().handleProgress(result);
    }),
    listenEvent(EVENTS.HUD_TRIGGERED, (hud) => {
      useIslandStore.getState().pushHud(hud);
    }),
    listenEvent(EVENTS.DEVICE_AV_CHANGED, (av) => {
      useTeleprompterStore.getState().handleMeetingAvChange(av);
    }),
    listenEvent(EVENTS.TELEPROMPTER_TOGGLE_REQUESTED, (payload) => {
      const store = useTeleprompterStore.getState();
      if (payload.source === 'meeting') {
        void store.openTeleprompter('ai_assist');
      } else {
        void store.toggleTeleprompter();
      }
    }),
    listenEvent(EVENTS.TELEPROMPTER_ASSIST_PROGRESS, (progress) => {
      useTeleprompterStore.getState().handleAssistProgress(progress);
    }),
    listenEvent(EVENTS.COMPANION_ACTIVITY, (activity) => {
      useCompanionStore.getState().handleActivityEvent(activity);
    }),
    listenEvent(EVENTS.COMPANION_CUSTOM_UPDATED, (list) => {
      useCompanionStore.getState().setCustomCompanions(list);
    }),
    listenEvent(EVENTS.SYSTEM_METRICS, (metrics) => {
      useSystemStore.getState().setMetrics(metrics);
    }),
    listenEvent(EVENTS.CLIPBOARD_UPDATED, (item) => {
      useClipboardStore.getState().upsertItem(item);
    }),
    listenEvent(EVENTS.CONTEXT_CHANGED, (ctx) => {
      useSystemStore.getState().setForegroundContext(ctx);
    }),
    listenEvent(EVENTS.QUICK_ASK_TOGGLE_REQUESTED, (payload) => {
      useQuickAskStore.getState().toggleQuickAsk({
        prefillPrompt: payload.prefillPrompt,
        includeClipboard: payload.includeClipboard,
      });
    }),
    listenEvent(EVENTS.QUICK_ASK_PROGRESS, (progress) => {
      useQuickAskStore.getState().handleProgress(progress);
    }),
    listenEvent(EVENTS.GUARD_MESSAGE_RECEIVED, (msg) => {
      useGuardStore.getState().handleMessageReceived(msg);
    }),
    listenEvent(EVENTS.GUARD_URGENT_ALERT, (msg) => {
      useGuardStore.getState().handleUrgentAlert(msg);
    }),
    listenEvent(EVENTS.GUARD_SUMMARY_PROGRESS, (progress) => {
      useGuardStore.getState().handleSummaryProgress(progress);
    }),
    listenEvent(EVENTS.SKILLS_UPDATED, (skills) => {
      useSkillStore.getState().setSkills(skills);
    }),
    listenEvent(EVENTS.CALENDAR_UPDATED, (event) => {
      useCalendarStore.getState().handleUpdated(event);
    }),
    listenEvent(EVENTS.MEETING_STATE_UPDATED, (state) => {
      useMeetingStore.getState().handleStateUpdated(state);
    }),
    listenEvent(EVENTS.MEETING_TRANSCRIPT_UPDATED, (payload) => {
      useMeetingStore.getState().handleTranscriptUpdated(payload);
    }),
    listenEvent(EVENTS.MEETING_SUMMARY_PROGRESS, (progress) => {
      useMeetingStore.getState().handleSummaryProgress(progress);
    }),
    listenEvent(EVENTS.MEETING_MODEL_DOWNLOAD_PROGRESS, (status) => {
      useMeetingStore.getState().handleModelDownloadProgress(status);
    }),
    listenEvent(EVENTS.UPDATER_PROGRESS, (progress) => {
      useUpdaterStore.getState().handleProgress(progress);
    }),
    listenEvent(EVENTS.WOODEN_FISH_TAPPED, (payload) => {
      void useSystemStore.getState().tapWoodenFish(payload);
    }),
    listenSettingsUpdated((settings) => {
      const prevSettings = useSettingsStore.getState().settings;
      const prevExcluded = prevSettings.teleprompter.excludeFromCapture;
      const prevLocalModelId = prevSettings.stt?.localModelId;
      useSettingsStore.getState().applyExternalSettings(settings);
      void useIslandStore.getState().loadDisplayMetrics();
      const nextExcluded = settings.teleprompter.excludeFromCapture;
      if (nextExcluded !== prevExcluded || useTeleprompterStore.getState().isOpen) {
        void useTeleprompterStore
          .getState()
          .syncCaptureProtectionFromSettings(nextExcluded);
      }
      if (settings.stt?.localModelId !== prevLocalModelId) {
        void useMeetingStore.getState().loadOfflineModelStatus();
      }
    }),
    listenTeleprompterScriptUpdated((payload) => {
      useTeleprompterStore.getState().applyExternalScript(payload);
    }),
    listenCompanionPetBroadcast(() => {
      void useCompanionStore.getState().petCompanion();
    }),
    listenDemoResetBroadcast(() => {
      useIslandStore.getState().resetDemoOverlay();
    }),
  ]);

  const mediaTicker = window.setInterval(() => {
    useMediaStore.getState().tickPlayback();
  }, 1000);
  const stopCalendarTicker = startCalendarTicker();
  const silentUpdateTimer = window.setTimeout(() => {
    if (!useUpdaterStore.getState().silentChecked) {
      void useUpdaterStore.getState().checkForUpdates({ silent: true });
    }
  }, 4500);

  return () => {
    window.clearInterval(mediaTicker);
    window.clearTimeout(silentUpdateTimer);
    stopCalendarTicker();
    if (notifyTimer !== null) {
      window.clearTimeout(notifyTimer);
      notifyTimer = null;
    }
    if (hudTimer !== null) {
      window.clearTimeout(hudTimer);
      hudTimer = null;
    }
    useTeleprompterStore.getState().cleanupTimers();
    useCompanionStore.getState().stopSingMic();
    useCompanionStore.getState().cleanupTimers();
    useGuardStore.getState().cleanupTimers();
    useSystemStore.getState().cleanup();
    for (const unlisten of unlisteners) {
      try {
        unlisten();
      } catch {
        // Ignore cleanup errors
      }
    }
  };
}
