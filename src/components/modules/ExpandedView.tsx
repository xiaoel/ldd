import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  CalendarClock,
  Camera,
  ChevronUp,
  Clipboard,
  Cpu,
  Disc3,
  Inbox,
  Layers,
  Loader2,
  Mic,
  Pin,
  PinOff,
  Pipette,
  ScanLine,
  ScrollText,
  Settings,
  Sparkles,
  StickyNote,
  X,
} from 'lucide-react';
import { useIslandStore, type ExpandedTab } from '@/stores/island-store';
import { useShelfStore } from '@/stores/shelf-store';
import { useClipboardStore } from '@/stores/clipboard-store';
import { useMemoStore } from '@/stores/memo-store';
import { useMeetingStore } from '@/stores/meeting-store';
import { useGuardStore } from '@/stores/guard-store';
import { selectPrimaryActiveAgent, useAgentStore } from '@/stores/agent-store';
import { useTeleprompterStore } from '@/stores/teleprompter-store';
import { useSystemStore } from '@/stores/system-store';
import { useQuickAskStore } from '@/stores/quick-ask-store';
import { useUpdaterStore } from '@/stores/updater-store';
import { openSettingsWindow } from '@/lib/tauri-bridge';
import { pickScreenColor } from '@/lib/eyedropper';
import { captureRegionScreenshot } from '@/lib/screenshot';
import {
  formatCountdown,
  isMeetingImminent,
  meetingCountdownSeconds,
  useCalendarStore,
} from '@/stores/calendar-store';
import { MediaPanel } from './MediaPanel';
import { ShelfPanel } from './ShelfPanel';
import { ClipboardPanel } from './ClipboardPanel';
import { MemoPanel } from './MemoPanel';
import { MeetingPanel } from './MeetingPanel';
import { GuardInboxPanel } from './GuardInboxPanel';
import { AgentRadarPanel } from './AgentRadarPanel';
import { MirrorOverlay } from './MirrorOverlay';
import { ContextActionBar } from './ContextActionBar';

const TABS: Array<{ id: ExpandedTab; label: string }> = [
  { id: 'media', label: '控制' },
  { id: 'shelf', label: '暂存' },
  { id: 'clipboard', label: '剪贴板' },
  { id: 'memo', label: '备忘' },
  { id: 'meeting', label: '会议' },
  { id: 'inbox', label: '信箱' },
  { id: 'agent', label: 'Agent' },
];

export function ExpandedView() {
  const activeTab = useIslandStore((s) => s.activeTab);
  const setActiveTab = useIslandStore((s) => s.setActiveTab);
  const isPinned = useIslandStore((s) => s.isPinned);
  const togglePinned = useIslandStore((s) => s.togglePinned);
  const pushNotification = useIslandStore((s) => s.pushNotification);
  const setExpanded = useIslandStore((s) => s.setExpanded);
  const [capturing, setCapturing] = useState(false);
  const calendarEvent = useCalendarStore((s) => s.nextEvent);
  const calendarNow = useCalendarStore((s) => s.now);
  const [dismissedCalendarId, setDismissedCalendarId] = useState<string | null>(null);

  const shelfCount = useShelfStore((s) => s.items.length);
  const loadShelfItems = useShelfStore((s) => s.loadItems);
  const loadClipboardItems = useClipboardStore((s) => s.loadItems);
  const loadMemos = useMemoStore((s) => s.loadMemos);
  const isMeetingRecording = useMeetingStore((s) => s.recorder.isRecording);
  const loadMeetingState = useMeetingStore((s) => s.loadRecorderState);
  const loadMeetingNotes = useMeetingStore((s) => s.loadNotes);
  const loadOfflineModelStatus = useMeetingStore((s) => s.loadOfflineModelStatus);
  const unreadGuardCount = useGuardStore(
    (s) => s.messages.filter((m) => !m.read).length,
  );
  const loadGuardMessages = useGuardStore((s) => s.loadMessages);
  const hasActiveAgent = useAgentStore((s) => selectPrimaryActiveAgent(s.tasks) !== null);
  const openTeleprompter = useTeleprompterStore((s) => s.openTeleprompter);
  const openQuickAsk = useQuickAskStore((s) => s.openQuickAsk);
  const updaterInfo = useUpdaterStore((s) => s.info);
  const hasAppUpdate = Boolean(updaterInfo?.hasUpdate);

  const mirrorOpen = useSystemStore((s) => s.mirrorOpen);
  const toggleMirror = useSystemStore((s) => s.toggleMirror);

  useEffect(() => {
    if (activeTab === 'shelf') {
      void loadShelfItems();
    } else if (activeTab === 'clipboard') {
      void loadClipboardItems();
    } else if (activeTab === 'memo') {
      void loadMemos();
    } else if (activeTab === 'meeting') {
      void loadMeetingState();
      void loadMeetingNotes();
      void loadOfflineModelStatus();
    } else if (activeTab === 'inbox') {
      void loadGuardMessages();
    }
  }, [
    activeTab,
    loadShelfItems,
    loadClipboardItems,
    loadMemos,
    loadMeetingState,
    loadMeetingNotes,
    loadOfflineModelStatus,
    loadGuardMessages,
  ]);

  const handleEyeDropper = async () => {
    const res = await pickScreenColor({
      shouldKeepFocusable: () =>
        useAgentStore.getState().approvalQueue.length > 0 ||
        useQuickAskStore.getState().isOpen ||
        (useTeleprompterStore.getState().isOpen &&
          (useTeleprompterStore.getState().mode === 'ai_assist' ||
            useTeleprompterStore.getState().isEditingScript)) ||
        useIslandStore.getState().isInputFocused,
    });
    if (res.ok) {
      pushNotification({
        id: `eyedrop_${Date.now()}`,
        title: `已吸取色值 ${res.hex}`,
        body: '已复制到剪贴板',
        tone: 'good',
        createdAt: Date.now(),
      });
    } else if (!res.cancelled && res.reason) {
      pushNotification({
        id: `eyedrop_err_${Date.now()}`,
        title: '屏幕取色不可用',
        body: res.reason,
        tone: 'warn',
        createdAt: Date.now(),
      });
    }
  };

  const handleScreenshot = async () => {
    if (capturing) return;
    setCapturing(true);
    try {
      const item = await captureRegionScreenshot();
      if (item) {
        useShelfStore.getState().upsertItemsLocal([item]);
        setExpanded(true, 'shelf');
        pushNotification({
          id: `screenshot_${Date.now()}`,
          title: '已截图并放入 AirShelf',
          body: item.name,
          tone: 'good',
          createdAt: Date.now(),
        });
      } else {
        pushNotification({
          id: `screenshot_cancel_${Date.now()}`,
          title: '截图已取消或超时',
          tone: 'warn',
          createdAt: Date.now(),
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || '截图失败');
      pushNotification({
        id: `screenshot_err_${Date.now()}`,
        title: '截图失败',
        body: message,
        tone: 'warn',
        createdAt: Date.now(),
      });
    } finally {
      setCapturing(false);
    }
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {/* Top Minimal 7-Tab Segmented Navigation + Quick Micro-Tools */}
      <div className="flex h-[40px] shrink-0 items-center justify-between gap-1.5 border-b border-white/[0.07] px-2.5">
        <div className="flex shrink-0 items-center gap-0.5 rounded-xl bg-white/[0.04] p-0.5 ring-1 ring-white/[0.05]">
          {TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`relative flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-[9px] px-1.5 py-1 text-[10px] font-medium transition-colors ${
                  active ? 'text-zinc-50' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="island-tab-pill"
                    transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                    className="absolute inset-0 rounded-[9px] bg-white/[0.11] ring-1 ring-white/[0.1]"
                  />
                )}
                <span className="relative flex items-center gap-1">
                  {tab.id === 'media' && <Disc3 className="h-3 w-3" />}
                  {tab.id === 'shelf' && <Layers className="h-3 w-3" />}
                  {tab.id === 'clipboard' && <Clipboard className="h-3 w-3" />}
                  {tab.id === 'memo' && <StickyNote className="h-3 w-3" />}
                  {tab.id === 'meeting' && (
                    <Mic className={`h-3 w-3 ${isMeetingRecording ? 'text-red-400' : ''}`} />
                  )}
                  {tab.id === 'inbox' && <Inbox className="h-3 w-3" />}
                  {tab.id === 'agent' && <Cpu className="h-3 w-3" />}
                  <span>{tab.label}</span>
                  {tab.id === 'shelf' && shelfCount > 0 && (
                    <span className="font-mono-num rounded-full bg-white/12 px-1 py-[0.5px] text-[8.5px] text-zinc-200">
                      {shelfCount}
                    </span>
                  )}
                  {tab.id === 'meeting' && isMeetingRecording && (
                    <span className="h-1.5 w-1.5 rounded-full bg-red-500 animate-pulse" />
                  )}
                  {tab.id === 'inbox' && unreadGuardCount > 0 && (
                    <span className="font-mono-num rounded-full bg-amber-400/20 px-1 py-[0.5px] text-[8.5px] text-amber-200">
                      {unreadGuardCount}
                    </span>
                  )}
                  {tab.id === 'agent' && hasActiveAgent && (
                    <span className="h-1.5 w-1.5 rounded-full bg-sky-400 animate-pulse" />
                  )}
                </span>
              </button>
            );
          })}
        </div>

        {/* Right utility icon rail */}
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={toggleMirror}
            title={mirrorOpen ? '关闭照镜子' : '一键照镜子（前置摄像头预览）'}
            className={`flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg transition ${
              mirrorOpen
                ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/35'
                : 'text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100'
            }`}
          >
            <Camera className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => void handleEyeDropper()}
            title="全局屏幕取色吸管"
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/[0.08] hover:text-amber-200"
          >
            <Pipette className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            disabled={capturing}
            onClick={() => void handleScreenshot()}
            title="Windows 区域截图（调用系统截图工具）"
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/[0.08] hover:text-sky-300 disabled:cursor-wait disabled:opacity-60"
          >
            {capturing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ScanLine className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => openQuickAsk({ includeClipboard: true })}
            title="全局 AI 闪念 (Alt+Shift+Space)"
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/[0.08] hover:text-sky-300"
          >
            <Sparkles className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => void openTeleprompter('script')}
            title="防录屏隐形提词器 (Alt+Shift+T)"
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/[0.08] hover:text-emerald-300"
          >
            <ScrollText className="h-3.5 w-3.5" />
          </button>

          <span className="mx-0.5 h-3.5 w-px bg-white/[0.08]" />

          <button
            type="button"
            onClick={togglePinned}
            title={isPinned ? '取消固定展开' : '固定保持展开'}
            className={`flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg transition ${
              isPinned
                ? 'bg-white/15 text-zinc-50 ring-1 ring-white/15'
                : 'text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200'
            }`}
          >
            {isPinned ? <Pin className="h-3.5 w-3.5" /> : <PinOff className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => void openSettingsWindow()}
            title={
              hasAppUpdate && updaterInfo
                ? `发现新版本 v${updaterInfo.latestVersion}，点击前往一键更新`
                : '打开设置、Skill 工坊与战报'
            }
            className="relative flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-100"
          >
            <Settings className="h-3.5 w-3.5" />
            {hasAppUpdate && (
              <span
                aria-label="发现新版本"
                className="absolute right-0.5 top-0.5 h-2 w-2 rounded-full bg-red-500 ring-2 ring-[#0E0F12]"
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => setExpanded(false)}
            title="收起灵动岛"
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-100"
          >
            <ChevronUp className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Imminent meeting banner (local dismissible) */}
      {calendarEvent &&
        calendarEvent.id !== dismissedCalendarId &&
        isMeetingImminent(calendarEvent, calendarNow) && (
          <div className="flex shrink-0 items-center gap-2 border-b border-white/[0.06] bg-sky-500/[0.08] px-2.5 py-1.5">
            <CalendarClock className="h-3.5 w-3.5 shrink-0 text-sky-300" />
            <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-zinc-100">
              {calendarEvent.title}
            </span>
            <span className="font-mono-num shrink-0 text-[10.5px] font-semibold text-sky-200">
              {formatCountdown(meetingCountdownSeconds(calendarEvent, calendarNow))}
            </span>
            {calendarEvent.joinUrl && (
              <button
                type="button"
                onClick={() =>
                  void useCalendarStore.getState().openJoin(calendarEvent.joinUrl as string)
                }
                className="shrink-0 cursor-pointer rounded-lg bg-sky-400 px-2 py-0.5 text-[10.5px] font-semibold text-zinc-950 transition hover:bg-sky-300"
              >
                入会
              </button>
            )}
            <button
              type="button"
              title="关闭日程提示"
              onClick={() => setDismissedCalendarId(calendarEvent.id)}
              className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/10 hover:text-zinc-100"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

      {/* Main Panel Body (with Optional In-Island Mirror Overlay) */}
      <div className="relative flex-1 overflow-hidden">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={activeTab}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.14, ease: 'easeOut' }}
            className="h-full w-full"
          >
            {activeTab === 'media' && <MediaPanel />}
            {activeTab === 'shelf' && <ShelfPanel />}
            {activeTab === 'clipboard' && <ClipboardPanel />}
            {activeTab === 'memo' && <MemoPanel />}
            {activeTab === 'meeting' && <MeetingPanel />}
            {activeTab === 'inbox' && <GuardInboxPanel />}
            {activeTab === 'agent' && <AgentRadarPanel />}
          </motion.div>
        </AnimatePresence>

        {mirrorOpen && <MirrorOverlay />}
      </div>

      {/* Bottom Context-Adaptive Action Strip (M11) */}
      <ContextActionBar />
    </div>
  );
}
