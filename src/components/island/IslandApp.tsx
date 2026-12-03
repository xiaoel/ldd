import { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Mic, ShieldCheck, Video, X } from 'lucide-react';
import { COMMANDS } from '@contracts/ipc';
import {
  initIslandSubscriptions,
  useIslandStore,
  useResolvedIslandState,
} from '@/stores/island-store';
import { useMediaStore } from '@/stores/media-store';
import { selectPrimaryActiveAgent, useAgentStore } from '@/stores/agent-store';
import { useShelfStore } from '@/stores/shelf-store';
import { useSkillStore } from '@/stores/skill-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useTeleprompterStore } from '@/stores/teleprompter-store';
import { deriveCompanionMood, useCompanionStore } from '@/stores/companion-store';
import { useSystemStore } from '@/stores/system-store';
import { useQuickAskStore } from '@/stores/quick-ask-store';
import { useGuardStore } from '@/stores/guard-store';
import { isMeetingImminent, useCalendarStore } from '@/stores/calendar-store';
import { useMeetingStore } from '@/stores/meeting-store';
import { invokeCommand } from '@/lib/tauri-bridge';
import { useHitBoxSync } from '@/lib/hit-box';
import { DEFAULT_WORKLIFE_SETTINGS } from '@/lib/worklife';
import { CompactView } from './CompactView';
import { SplitSatellite } from './SplitSatellite';
import { LyricStrip } from './LyricStrip';
import { ExpandedView } from '@/components/modules/ExpandedView';
import { DragMorphView } from '@/components/modules/DragMorphView';
import { ApprovalModalView } from '@/components/modules/ApprovalModalView';
import { TeleprompterView } from '@/components/modules/TeleprompterView';
import { GuardAlertBanner } from '@/components/modules/GuardAlertBanner';
import { QuickAskView } from '@/components/modules/QuickAskView';
import { SkillResultCard } from '@/components/modules/SkillResultCard';

const ISLAND_SPRING = {
  type: 'spring' as const,
  stiffness: 420,
  damping: 32,
  mass: 0.85,
};

const HOVER_EXPAND_DELAY_MS = 180;
const LEAVE_COLLAPSE_DELAY_MS = 450;

export function IslandApp() {
  const { mode, modalKind } = useResolvedIslandState();

  const media = useMediaStore((s) => s.media);
  const tasksMap = useAgentStore((s) => s.tasks);
  const primaryAgent = selectPrimaryActiveAgent(tasksMap);
  const hasErrorAgent = Object.values(tasksMap).some((t) => t.stage === 'error');
  const approvalQueue = useAgentStore((s) => s.approvalQueue);
  const shelfCount = useShelfStore((s) => s.items.length);
  const activeRun = useSkillStore((s) => s.activeRun);
  const isResultVisible = useSkillStore((s) => s.isResultVisible);
  const settings = useSettingsStore((s) => s.settings);

  // Teleprompter & AV privacy state
  const teleprompterMode = useTeleprompterStore((s) => s.mode);
  const isTeleprompterOpen = useTeleprompterStore((s) => s.isOpen);
  const captureProtected = useTeleprompterStore((s) => s.captureProtected);
  const avState = useTeleprompterStore((s) => s.avState);
  const isEditingScript = useTeleprompterStore((s) => s.isEditingScript);
  const meetingPromptVisible = useTeleprompterStore((s) => s.meetingPromptVisible);
  const meetingAppName = useTeleprompterStore((s) => s.meetingAppName);
  const openTeleprompter = useTeleprompterStore((s) => s.openTeleprompter);
  const dismissMeetingPrompt = useTeleprompterStore((s) => s.dismissMeetingPrompt);

  // Guard state (M13)
  const activeUrgentAlert = useGuardStore((s) => s.activeUrgentAlert);
  const unreadFoldedCount = useGuardStore(
    (s) => s.messages.filter((m) => m.priority === 'folded' && !m.read).length,
  );

  // Calendar (ICS)
  const calendarEvent = useCalendarStore((s) => s.nextEvent);
  const calendarNow = useCalendarStore((s) => s.now);

  // Meeting recorder state (M16)
  const meetingRecorder = useMeetingStore((s) => s.recorder);

  // Quick Ask state
  const quickAskStatus = useQuickAskStore((s) => s.status);
  const quickAskOutput = useQuickAskStore((s) => s.outputText);
  const quickAskError = useQuickAskStore((s) => s.error);

  // System / Pomodoro / Mirror state
  const pomoRunning = useSystemStore((s) => s.pomoRunning);
  const pomoPhase = useSystemStore((s) => s.pomoPhase);
  const pomoRemainingSec = useSystemStore((s) => s.pomoRemainingSec);
  const pomoTotalSec = useSystemStore((s) => s.pomoTotalSec);
  const mirrorOpen = useSystemStore((s) => s.mirrorOpen);
  const setMirrorOpen = useSystemStore((s) => s.setMirrorOpen);
  const woodenFishBubble = useSystemStore((s) => s.woodenFishBubble);

  // Companion state
  const activityLevel = useCompanionStore((s) => s.activityLevel);
  const hydrateSuggested = useCompanionStore((s) => s.hydrateSuggested);
  const pettingActive = useCompanionStore((s) => s.pettingActive);
  const pettingBubble = useCompanionStore((s) => s.pettingBubble);
  const petCompanion = useCompanionStore((s) => s.petCompanion);
  const customCompanions = useCompanionStore((s) => s.customCompanions);
  const singAutoEnabled = useCompanionStore((s) => s.singAutoEnabled);
  const singAutoActive = useCompanionStore((s) => s.singAutoActive);
  const singMicEnabled = useCompanionStore((s) => s.singMicEnabled);
  const singMouthOpen = useCompanionStore((s) => s.singMouthOpen);
  const singEnergy = useCompanionStore((s) => s.singEnergy);
  const syncPlaybackSingFrame = useCompanionStore((s) => s.syncPlaybackSingFrame);

  const activeTab = useIslandStore((s) => s.activeTab);
  const isHovered = useIslandStore((s) => s.isHovered);
  const isPinned = useIslandStore((s) => s.isPinned);
  const isInputFocused = useIslandStore((s) => s.isInputFocused);
  const fullscreenHidden = useIslandStore((s) => s.fullscreenHidden);
  const notification = useIslandStore((s) => s.notification);
  const hud = useIslandStore((s) => s.hud);
  const setHovered = useIslandStore((s) => s.setHovered);
  const setExpanded = useIslandStore((s) => s.setExpanded);

  const mainCapsuleRef = useRef<HTMLDivElement | null>(null);
  const satelliteRef = useRef<HTMLButtonElement | null>(null);
  const resultCardRef = useRef<HTMLDivElement | null>(null);
  const meetingPromptRef = useRef<HTMLDivElement | null>(null);

  const expandTimerRef = useRef<number | null>(null);
  const collapseTimerRef = useRef<number | null>(null);

  // Subscribe to all Rust backend events & initial snapshots once
  useEffect(() => {
    let cleanup: (() => void) | null = null;
    let disposed = false;

    void initIslandSubscriptions().then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        cleanup = unlisten;
      }
    });

    return () => {
      disposed = true;
      cleanup?.();
      if (expandTimerRef.current !== null) window.clearTimeout(expandTimerRef.current);
      if (collapseTimerRef.current !== null) window.clearTimeout(collapseTimerRef.current);
    };
  }, []);

  // Automatically release Mirror camera whenever leaving expanded view
  useEffect(() => {
    if (mode !== 'expanded' && mirrorOpen) {
      setMirrorOpen(false);
    }
  }, [mode, mirrorOpen, setMirrorOpen]);

  // Sing-along playback & lyric cadence driver (runs 110ms loop only when playing or mic active)
  const mediaPlaying = Boolean(media?.isPlaying);
  const mediaLyricLine = media?.lyricLine;
  const mediaTitle = media?.title;
  const mediaArtist = media?.artist;
  const singingPraiseSound = settings.layout.singingPraiseSound;

  useEffect(() => {
    const syncNow = () => {
      const latestMedia = useMediaStore.getState().media;
      const latestPraise =
        useSettingsStore.getState().settings.layout.singingPraiseSound;
      syncPlaybackSingFrame({
        isPlaying: Boolean(latestMedia?.isPlaying),
        lyricLine: latestMedia?.lyricLine,
        title: latestMedia?.title,
        artist: latestMedia?.artist,
        positionSec: latestMedia?.positionSec,
        singingPraiseSound: latestPraise,
      });
    };

    syncNow();

    if (!mediaPlaying && !singMicEnabled) {
      return;
    }

    const timer = window.setInterval(syncNow, 110);
    return () => {
      window.clearInterval(timer);
    };
  }, [
    mediaPlaying,
    mediaLyricLine,
    mediaTitle,
    mediaArtist,
    singMicEnabled,
    singAutoEnabled,
    singingPraiseSound,
    syncPlaybackSingFrame,
  ]);

  /**
   * Unified OS focusability control (Zero-Focus-Steal Guarantee):
   * - P0 Approval modal: focusable (Esc / Enter)
   * - P5 Quick Ask modal: focusable (auto-focused input + Esc to return focus)
   * - P2 Teleprompter ONLY when editing script or typing AI assist prompt: focusable
   * - Expanded view ONLY when clipboard search input is explicitly focused: focusable
   * - Pure teleprompter script reading & all other views: strictly focusable = false!
   */
  const needsKeyboardFocus =
    modalKind === 'approval' ||
    modalKind === 'quick_ask' ||
    (modalKind === 'teleprompter' &&
      (teleprompterMode === 'ai_assist' || isEditingScript)) ||
    (mode === 'expanded' && isInputFocused);

  // Fullscreen hiding forces the backend to ignore cursor / stop drag-wake,
  // but approval must always remain interactive.
  const interactionHidden = fullscreenHidden && modalKind !== 'approval';

  useEffect(() => {
    void invokeCommand(COMMANDS.SET_ISLAND_INTERACTION_HIDDEN, {
      hidden: interactionHidden,
    }).catch(() => {});
  }, [interactionHidden]);

  useEffect(() => {
    return () => {
      void invokeCommand(COMMANDS.SET_ISLAND_INTERACTION_HIDDEN, {
        hidden: false,
      }).catch(() => {});
    };
  }, []);

  const lastFocusableRef = useRef<boolean | null>(null);

  useEffect(() => {
    if (lastFocusableRef.current === needsKeyboardFocus) {
      return;
    }
    lastFocusableRef.current = needsKeyboardFocus;
    void invokeCommand(COMMANDS.SET_ISLAND_FOCUSABLE, {
      focusable: needsKeyboardFocus,
    }).catch(() => {});
  }, [needsKeyboardFocus]);

  useEffect(() => {
    return () => {
      lastFocusableRef.current = false;
      void invokeCommand(COMMANDS.SET_ISLAND_FOCUSABLE, { focusable: false }).catch(
        () => {},
      );
    };
  }, []);

  const activeApproval = approvalQueue[0] ?? null;
  const isSkillRunning = activeRun?.status === 'running';
  const showResultCard =
    isResultVisible &&
    activeRun !== null &&
    mode !== 'modal' &&
    mode !== 'drag_morph';

  const showMeetingPrompt =
    meetingPromptVisible &&
    mode !== 'modal' &&
    mode !== 'drag_morph' &&
    !showResultCard;

  const worklife = settings.worklife ?? DEFAULT_WORKLIFE_SETTINGS;
  const effectiveMicActive = avState.micActive && !singMicEnabled;
  const isWorklifePrivacyHidden = Boolean(
    worklife.hideInMeetingOrShare &&
      (avState.cameraActive ||
        effectiveMicActive ||
        isTeleprompterOpen ||
        captureProtected === true ||
        meetingRecorder.isRecording),
  );
  const showWorklifeCompact = worklife.enabled && !isWorklifePrivacyHidden;

  const isSinging = singAutoActive || singMicEnabled;
  const companionMood = deriveCompanionMood({
    hasPendingApproval: approvalQueue.length > 0,
    hasErrorAgent,
    isSkillRunning,
    hasActiveAgent: primaryAgent !== null,
    hydrateSuggested,
    pettingActive,
    isSinging,
    activityLevel: pomoRunning && activityLevel === 'idle' ? 'flow' : activityLevel,
    isMediaPlaying: Boolean(media?.isPlaying),
  });

  const topOffsetPx =
    modalKind === 'teleprompter'
      ? Math.min(4, Math.max(0, settings.layout.topOffsetPx ?? 6))
      : Math.max(0, Math.min(28, settings.layout.topOffsetPx ?? 6));

  const quickAskHasResult =
    quickAskStatus !== 'idle' || Boolean(quickAskOutput) || Boolean(quickAskError);

  // Compute target geometry for the physics spring capsule
  const geometry = (() => {
    if (modalKind === 'approval') {
      return { width: 540, height: 214, borderRadius: 26 };
    }
    if (modalKind === 'teleprompter') {
      const expandedTeleprompter = teleprompterMode === 'ai_assist' || isEditingScript;
      return {
        width: 620,
        height: expandedTeleprompter ? 236 : 128,
        borderRadius: 22,
      };
    }
    if (modalKind === 'guard_alert') {
      return { width: 540, height: 126, borderRadius: 24 };
    }
    if (modalKind === 'quick_ask') {
      return {
        width: 580,
        height: quickAskHasResult ? 256 : 80,
        borderRadius: 24,
      };
    }
    if (mode === 'drag_morph') {
      return { width: 560, height: 196, borderRadius: 26 };
    }
    if (mode === 'expanded') {
      return {
        width: 600,
        height: showResultCard
          ? 204
          : activeTab === 'meeting'
            ? 316
            : activeTab === 'memo'
              ? 292
              : activeTab === 'media'
                ? media
                  ? 404
                  : 348
                : 284,
        borderRadius: 26,
      };
    }
    if (mode === 'split') {
      return { width: 236, height: 36, borderRadius: 999 };
    }
    if (hud) {
      return { width: 276, height: 36, borderRadius: 999 };
    }
    if (notification) {
      return { width: 336, height: 38, borderRadius: 999 };
    }
    if (meetingRecorder.isRecording) {
      return { width: 248, height: 36, borderRadius: 999 };
    }
    if (media || primaryAgent || pomoRunning || isSkillRunning) {
      return { width: 244, height: 36, borderRadius: 999 };
    }
    if (showWorklifeCompact) {
      return {
        width: isHovered ? 268 : 254,
        height: 36,
        borderRadius: 999,
      };
    }
    return {
      width: isHovered ? 228 : 216,
      height: 36,
      borderRadius: 999,
    };
  })();

  // Determine what SplitSatellite renders (Agent takes precedence, else Pomodoro ring)
  const satelliteAgent = mode === 'split' && media && primaryAgent ? primaryAgent : null;
  const satellitePomodoro =
    mode === 'split' && !satelliteAgent && pomoRunning
      ? { remainingSec: pomoRemainingSec, totalSec: pomoTotalSec, phase: pomoPhase }
      : null;

  const satelliteMeeting =
    calendarEvent && isMeetingImminent(calendarEvent, calendarNow)
      ? {
          title: calendarEvent.title,
          startAt: calendarEvent.startAt,
          endAt: calendarEvent.endAt,
          joinUrl: calendarEvent.joinUrl,
        }
      : null;

  // Sync HitRects of all currently visible interactive capsules
  const requestHitBoxSync = useHitBoxSync(
    [mainCapsuleRef, satelliteRef, resultCardRef, meetingPromptRef],
    [
      mode,
      modalKind,
      teleprompterMode,
      isEditingScript,
      quickAskHasResult,
      geometry.width,
      geometry.height,
      topOffsetPx,
      showResultCard,
      showMeetingPrompt,
      Boolean(satelliteAgent),
      Boolean(satellitePomodoro),
      Boolean(satelliteMeeting),
      Boolean(activeApproval),
      fullscreenHidden,
    ],
  );

  // Fullscreen avoidance: keep only the transparent 820x640 canvas; approval always wins.
  if (fullscreenHidden && modalKind !== 'approval') {
    return (
      <div
        data-island-mode="fullscreen-hidden"
        className="h-[640px] w-[820px] bg-transparent"
        aria-hidden
      />
    );
  }

  const clearTimers = () => {
    if (expandTimerRef.current !== null) {
      window.clearTimeout(expandTimerRef.current);
      expandTimerRef.current = null;
    }
    if (collapseTimerRef.current !== null) {
      window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = null;
    }
  };

  const clickToExpand = settings.layout.clickToExpand !== false;

  const handleInteractiveEnter = () => {
    clearTimers();
    setHovered(true);
    if (!clickToExpand && (mode === 'compact' || mode === 'split')) {
      expandTimerRef.current = window.setTimeout(() => {
        expandTimerRef.current = null;
        const st = useIslandStore.getState();
        if (st.isHovered && !st.isDragAwake) {
          st.setExpanded(true);
        }
      }, HOVER_EXPAND_DELAY_MS);
    }
  };

  const handleInteractiveLeave = () => {
    clearTimers();
    setHovered(false);
    if (mode === 'expanded' && !isPinned && !isInputFocused) {
      collapseTimerRef.current = window.setTimeout(() => {
        collapseTimerRef.current = null;
        const st = useIslandStore.getState();
        if (!st.isHovered && !st.isPinned && !st.isInputFocused) {
          st.setExpanded(false);
        }
      }, LEAVE_COLLAPSE_DELAY_MS);
    }
  };

  const handleResultCardEnter = () => {
    // Keep hover alive so moving from an expanded island onto SkillResultCard never collapses it,
    // while NOT auto-expanding a compact island when reading an enlarged result card.
    clearTimers();
    setHovered(true);
  };

  const handleCompactClick = () => {
    if (mode === 'compact' || mode === 'split') {
      clearTimers();
      const targetTab = meetingRecorder.isRecording
        ? 'meeting'
        : media
          ? 'media'
          : primaryAgent
            ? 'agent'
            : 'media';
      setExpanded(true, targetTab);
    }
  };

  const handleStartMeetingFromPrompt = async () => {
    dismissMeetingPrompt();
    setExpanded(true, 'meeting');
    if (!useIslandStore.getState().isPinned) {
      useIslandStore.getState().togglePinned();
    }
    if (!useMeetingStore.getState().recorder.isRecording) {
      try {
        await useMeetingStore.getState().startRecording({
          title: meetingAppName ? `${meetingAppName} 会议纪要` : undefined,
        });
      } catch {
        // MeetingPanel surfaces actionError cleanly
      }
    }
  };

  const showWoodenFishBubble =
    Boolean(woodenFishBubble) &&
    mode !== 'modal' &&
    mode !== 'drag_morph' &&
    !showResultCard &&
    !showMeetingPrompt;

  const showPettingBubble =
    Boolean(pettingBubble) &&
    (mode === 'compact' || mode === 'split') &&
    !showResultCard &&
    !showMeetingPrompt &&
    !showWoodenFishBubble;

  const showFloatingLyrics =
    settings.layout.showLyrics &&
    (mode === 'compact' || mode === 'split') &&
    !showResultCard &&
    !showMeetingPrompt &&
    !showPettingBubble &&
    !showWoodenFishBubble &&
    !notification &&
    !hud &&
    Boolean(media?.lyricLine?.trim());

  const shellClass =
    modalKind === 'approval'
      ? 'island-shell-modal animate-approval-pulse'
      : modalKind === 'guard_alert'
        ? 'island-shell-guard'
        : modalKind === 'teleprompter'
          ? 'ring-1 ring-white/14 shadow-[0_14px_38px_-8px_rgba(0,0,0,0.78)]'
          : 'island-shell';

  return (
    <div
      data-island-mode={mode}
      data-modal-kind={modalKind ?? undefined}
      className="flex h-[640px] w-[820px] flex-col items-center bg-transparent overflow-hidden select-none"
      style={{ paddingTop: `${topOffsetPx}px` }}
    >
      {/* Top Capsule Row: Main Island + Optional Split Satellite */}
      <div className="flex items-center justify-center gap-2">
        <motion.div
          ref={mainCapsuleRef}
          onMouseEnter={handleInteractiveEnter}
          onMouseLeave={handleInteractiveLeave}
          onClick={handleCompactClick}
          animate={{
            width: geometry.width,
            height: geometry.height,
            borderRadius: geometry.borderRadius,
          }}
          transition={ISLAND_SPRING}
          onUpdate={requestHitBoxSync}
          onAnimationComplete={requestHitBoxSync}
          className={`relative overflow-hidden text-zinc-100 ${shellClass} ${
            mode === 'compact' || mode === 'split' ? 'cursor-pointer' : ''
          }`}
        >
          {/* Flowing edge shimmer while Magic Slot Skill or Quick Ask is actively computing */}
          {(isSkillRunning || (modalKind === 'quick_ask' && quickAskStatus === 'running')) &&
            modalKind !== 'approval' && <div className="skill-shimmer-ring" />}

          <AnimatePresence mode="wait" initial={false} onExitComplete={requestHitBoxSync}>
            {modalKind === 'approval' && activeApproval ? (
              <motion.div
                key={`modal-${activeApproval.requestId}`}
                initial={{ opacity: 0, scale: 0.97 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.97 }}
                transition={{ duration: 0.16 }}
                className="h-full w-full"
              >
                <ApprovalModalView
                  request={activeApproval}
                  queueLength={approvalQueue.length}
                />
              </motion.div>
            ) : modalKind === 'teleprompter' ? (
              <motion.div
                key="modal-teleprompter"
                initial={{ opacity: 0, scale: 0.98 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.98 }}
                transition={{ duration: 0.16 }}
                className="h-full w-full"
              >
                <TeleprompterView />
              </motion.div>
            ) : modalKind === 'guard_alert' && activeUrgentAlert ? (
              <motion.div
                key={`modal-guard-${activeUrgentAlert.id}`}
                initial={{ opacity: 0, scale: 0.97 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.97 }}
                transition={{ duration: 0.16 }}
                className="h-full w-full"
              >
                <GuardAlertBanner message={activeUrgentAlert} />
              </motion.div>
            ) : modalKind === 'quick_ask' ? (
              <motion.div
                key="modal-quick-ask"
                initial={{ opacity: 0, scale: 0.97 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.97 }}
                transition={{ duration: 0.15 }}
                className="h-full w-full"
              >
                <QuickAskView />
              </motion.div>
            ) : mode === 'drag_morph' ? (
              <motion.div
                key="drag-morph"
                initial={{ opacity: 0, scale: 0.97 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.97 }}
                transition={{ duration: 0.15 }}
                className="h-full w-full"
              >
                <DragMorphView />
              </motion.div>
            ) : mode === 'expanded' ? (
              <motion.div
                key="expanded"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                className="h-full w-full"
              >
                <ExpandedView />
              </motion.div>
            ) : (
              <motion.div
                key="compact"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.12 }}
                className="h-full w-full"
              >
                <CompactView
                  media={media}
                  primaryAgent={primaryAgent}
                  pomoActive={
                    pomoRunning ? { remainingSec: pomoRemainingSec, phase: pomoPhase } : null
                  }
                  meetingRecording={
                    meetingRecorder.isRecording
                      ? {
                          isRecording: meetingRecorder.isRecording,
                          isPaused: meetingRecorder.isPaused,
                          elapsedSec: meetingRecorder.elapsedSec,
                          audioLevel: meetingRecorder.audioLevel,
                        }
                      : null
                  }
                  notification={notification}
                  hud={hud}
                  shelfCount={shelfCount}
                  unreadFoldedCount={unreadFoldedCount}
                  isSkillRunning={isSkillRunning}
                  isSplit={mode === 'split'}
                  companionPreset={settings.layout.companionPreset}
                  companionMood={companionMood}
                  hydrateSuggested={hydrateSuggested}
                  onPetCompanion={() => void petCompanion(companionMood)}
                  singMouthOpen={singMouthOpen}
                  singEnergy={singEnergy}
                  customCompanions={customCompanions}
                  worklife={worklife}
                  worklifePrivacyHidden={isWorklifePrivacyHidden}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>

        {/* P7 Concurrent Split Satellite (Meeting > Active Agent Ring > Pomodoro Ring) */}
        <AnimatePresence onExitComplete={requestHitBoxSync}>
          {(satelliteMeeting || satelliteAgent || satellitePomodoro) && (
            <SplitSatellite
              ref={satelliteRef}
              task={satelliteAgent}
              pomodoro={satellitePomodoro}
              meeting={satelliteMeeting}
              onLayoutSync={requestHitBoxSync}
              onClick={() => {
                clearTimers();
                if (satelliteMeeting) {
                  if (satelliteMeeting.joinUrl) {
                    void useCalendarStore.getState().openJoin(satelliteMeeting.joinUrl);
                  } else {
                    setExpanded(true, 'media');
                  }
                  return;
                }
                setExpanded(true, satelliteAgent ? 'agent' : 'media');
              }}
            />
          )}
        </AnimatePresence>
      </div>

      {/* Magic Slot Streaming / Finished Artifact Card below main capsule */}
      <AnimatePresence onExitComplete={requestHitBoxSync}>
        {showResultCard && (
          <div
            onMouseEnter={handleResultCardEnter}
            onMouseLeave={handleInteractiveLeave}
          >
            <SkillResultCard
              ref={resultCardRef}
              onLayoutSync={requestHitBoxSync}
            />
          </div>
        )}
      </AnimatePresence>

      {/* Meeting AV Detection Prompt Bubble (Interactive HitRect) */}
      <AnimatePresence onExitComplete={requestHitBoxSync}>
        {showMeetingPrompt && (
          <motion.div
            ref={meetingPromptRef}
            initial={{ opacity: 0, y: -8, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.95 }}
            transition={ISLAND_SPRING}
            onUpdate={requestHitBoxSync}
            onAnimationComplete={requestHitBoxSync}
            className="island-shell mt-2 flex items-center gap-2.5 rounded-full px-3 py-1.5 text-zinc-100"
          >
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500/18 text-emerald-300 ring-1 ring-emerald-400/30">
              <Video className="h-3 w-3" />
            </span>
            <span className="text-[11.5px] font-medium text-zinc-100">
              检测到 {meetingAppName || '视频会议'}
            </span>
            <button
              type="button"
              onClick={() => void openTeleprompter('ai_assist')}
              className="flex cursor-pointer items-center gap-1 rounded-full bg-emerald-500/90 px-2.5 py-0.5 text-[11px] font-semibold text-zinc-950 transition hover:bg-emerald-400"
            >
              <ShieldCheck className="h-3 w-3" />
              <span>开启提词器</span>
            </button>
            <button
              type="button"
              onClick={() => void handleStartMeetingFromPrompt()}
              className="flex cursor-pointer items-center gap-1 rounded-full bg-red-500/90 px-2.5 py-0.5 text-[11px] font-semibold text-white transition hover:bg-red-400"
            >
              <Mic className="h-3 w-3" />
              <span>录音纪要</span>
            </button>
            <button
              type="button"
              onClick={dismissMeetingPrompt}
              title="本次忽略"
              className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-full text-zinc-400 transition hover:bg-white/10 hover:text-zinc-100"
            >
              <X className="h-3 w-3" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Cyber Wooden Fish Floating Merit Bubble (strictly pointer-events-none) */}
      <AnimatePresence>
        {showWoodenFishBubble && woodenFishBubble && (
          <motion.div
            key={`fish-bubble-${woodenFishBubble.id}`}
            initial={{ opacity: 0, y: 6, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.94 }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
            className="pointer-events-none mt-1.5 flex items-center gap-1.5 rounded-full bg-black/88 px-3 py-1 text-[11px] font-medium text-amber-200 ring-1 ring-amber-400/30 shadow-[0_8px_22px_rgba(0,0,0,0.65)]"
          >
            <span>🪵</span>
            <span className="font-semibold text-amber-100">{woodenFishBubble.phrase}</span>
            <span className="font-mono-num text-[10px] text-amber-300/80">
              · 功德 {woodenFishBubble.count}
            </span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Cyber Companion Petting Micro-Bubble (strictly pointer-events-none) */}
      <AnimatePresence>
        {showPettingBubble && (
          <motion.div
            key={pettingBubble}
            initial={{ opacity: 0, y: -4, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.96 }}
            transition={{ duration: 0.18 }}
            className="pointer-events-none mt-1.5 rounded-full bg-black/82 px-3 py-1 text-[11px] font-medium text-zinc-100 ring-1 ring-white/12 shadow-[0_6px_18px_rgba(0,0,0,0.6)]"
          >
            {pettingBubble}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Subtle floating single-line lyrics (strictly pointer-events-none) */}
      {settings.layout.showLyrics &&
        !showResultCard &&
        !showMeetingPrompt &&
        !showPettingBubble &&
        !showWoodenFishBubble && (
          <LyricStrip lyricLine={media?.lyricLine} visible={showFloatingLyrics} />
        )}
    </div>
  );
}
