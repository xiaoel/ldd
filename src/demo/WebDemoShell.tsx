import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  BellRing,
  Cat,
  Cpu,
  Download,
  EyeOff,
  FileSpreadsheet,
  FileText,
  Github,
  GripVertical,
  Image as ImageIcon,
  Inbox,
  Languages,
  Monitor,
  RotateCcw,
  Settings,
  ShieldAlert,
  Sparkles,
  Video,
  X,
  Zap,
} from 'lucide-react';
import { EVENTS, type DropZone } from '@contracts/ipc';
import { IslandApp } from '@/components/island/IslandApp';
import { emitBridgeEvent, listenDemoOpenSettings } from '@/lib/tauri-bridge';
import { useSettingsStore } from '@/stores/settings-store';
import {
  DEMO_SAMPLE_FILES,
  bootstrapDemoState,
  clearDemoScenarioTimers,
  cycleCompanionPreset,
  resetAllDemoState,
  triggerAgentRadarDemo,
  triggerAirShelfDemo,
  triggerGuardUrgentDemo,
  triggerMagicSlotDemo,
  triggerMeetingPromptDemo,
  triggerP0ApprovalDemo,
  triggerQuickAskDemo,
  triggerSampleDrop,
  triggerStealthTeleprompterDemo,
  triggerWoodenFishTap,
  type DemoLocale,
  type DemoSampleFile,
} from './demo-scenarios';

const LazySettingsApp = lazy(() =>
  import('@/components/settings/SettingsApp').then((m) => ({
    default: m.SettingsApp,
  })),
);

type OsFrameMode = 'win11' | 'macos';

interface ActiveDragState {
  sample: DemoSampleFile;
  clientX: number;
  clientY: number;
  inHotzone: boolean;
  cursorX: number;
  activeZone: DropZone;
}

const GITHUB_URL = 'https://github.com/xiaoel/ldd';
const RELEASES_URL = 'https://github.com/xiaoel/ldd/releases/latest';

function SampleKindIcon({ kind }: { kind: DemoSampleFile['kind'] }) {
  switch (kind) {
    case 'image':
      return <ImageIcon className="h-4 w-4 text-sky-300" />;
    case 'file':
      return <FileSpreadsheet className="h-4 w-4 text-emerald-300" />;
    case 'text':
      return <FileText className="h-4 w-4 text-amber-300" />;
  }
}

export function WebDemoShell() {
  const [locale, setLocale] = useState<DemoLocale>('zh');
  const [osMode, setOsMode] = useState<OsFrameMode>('win11');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440,
  );
  const [activeDrag, setActiveDrag] = useState<ActiveDragState | null>(null);
  const [clockText, setClockText] = useState<string>(() =>
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  );

  const companionPreset = useSettingsStore(
    (s) => s.settings.layout.companionPreset,
  );

  const islandCanvasRef = useRef<HTMLDivElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const isZh = locale === 'zh';
  const islandScale =
    viewportWidth < 860 ? Math.max(0.42, (viewportWidth - 24) / 820) : 1;

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToastMessage(msg);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToastMessage(null);
    }, 4200);
  }, []);

  // Bootstrap lively media + context once IslandApp mounts, and clean up timers on exit.
  useEffect(() => {
    const bootTimer = window.setTimeout(() => {
      void bootstrapDemoState();
    }, 40);

    const unlistenSettings = listenDemoOpenSettings(() => {
      setSettingsOpen(true);
    });

    const onResize = () => {
      setViewportWidth(window.innerWidth);
    };
    window.addEventListener('resize', onResize);

    const clockTimer = window.setInterval(() => {
      setClockText(
        new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      );
    }, 15_000);

    return () => {
      window.clearTimeout(bootTimer);
      window.clearInterval(clockTimer);
      window.removeEventListener('resize', onResize);
      unlistenSettings();
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      clearDemoScenarioTimers();
    };
  }, []);

  // Close in-page settings modal cleanly on Escape without leaking to background island modals.
  useEffect(() => {
    if (!settingsOpen) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        setSettingsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [settingsOpen]);

  const mapPointerToIslandX = useCallback((clientX: number): number => {
    const rect = islandCanvasRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 410;
    const mapped = ((clientX - rect.left) / rect.width) * 820;
    return Math.max(40, Math.min(780, Math.round(mapped)));
  }, []);

  const handleCardPointerDown = (
    sample: DemoSampleFile,
    e: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (e.button !== 0) return;
    dragCleanupRef.current?.();

    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;
    let wasInHotzone = false;
    let lastEmittedCursorX = 410;

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      document.body.style.userSelect = '';
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    };

    const onMove = (ev: globalThis.PointerEvent) => {
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) {
          return;
        }
        dragging = true;
        document.body.style.userSelect = 'none';
      }

      const cursorX = mapPointerToIslandX(ev.clientX);
      const inHotzone = ev.clientY <= 230;
      const activeZone: DropZone = cursorX < 410 ? 'shelf' : 'magic';

      setActiveDrag({
        sample,
        clientX: ev.clientX,
        clientY: ev.clientY,
        inHotzone,
        cursorX,
        activeZone,
      });

      if (inHotzone) {
        if (!wasInHotzone || Math.abs(cursorX - lastEmittedCursorX) >= 5) {
          wasInHotzone = true;
          lastEmittedCursorX = cursorX;
          void emitBridgeEvent(EVENTS.DRAG_WAKE, { active: true, cursorX });
        }
      } else if (wasInHotzone) {
        wasInHotzone = false;
        lastEmittedCursorX = 410;
        void emitBridgeEvent(EVENTS.DRAG_WAKE, { active: false, cursorX: 410 });
      }
    };

    const finishDrag = (commit: boolean, ev: globalThis.PointerEvent) => {
      cleanup();
      setActiveDrag(null);
      if (!dragging) return;

      const cursorX = mapPointerToIslandX(ev.clientX);
      const droppedInZone = commit && ev.clientY <= 260;

      if (wasInHotzone || droppedInZone) {
        void emitBridgeEvent(EVENTS.DRAG_WAKE, { active: false, cursorX });
      }

      if (droppedInZone) {
        const zone: DropZone = cursorX < 410 ? 'shelf' : 'magic';
        void triggerSampleDrop(sample, zone);
        if (zone === 'magic') {
          showToast(
            isZh
              ? `已投喂 ${sample.name} 至 Magic Slot · 正在流式执行「${sample.skillLabelZh}」`
              : `Dropped ${sample.name} into Magic Slot · Streaming "${sample.skillLabelEn}"`,
          );
        } else {
          showToast(
            isZh
              ? `已暂存 ${sample.name} 到 AirShelf（点击顶部灵动岛「暂存」标签可查看或拖出）`
              : `Staged ${sample.name} in AirShelf (click the Island Shelf tab to inspect)`,
          );
        }
      }
    };

    const onUp = (ev: globalThis.PointerEvent) => finishDrag(true, ev);
    const onCancel = (ev: globalThis.PointerEvent) => finishDrag(false, ev);

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const handleToggleLocale = () => {
    const next: DemoLocale = isZh ? 'en' : 'zh';
    setLocale(next);
    void useSettingsStore
      .getState()
      .updateSettings({ locale: next === 'zh' ? 'zh-CN' : 'en-US' })
      .catch(() => {});
  };

  const handleRunMagicSlot = async (sampleId?: string) => {
    await triggerMagicSlotDemo(sampleId);
    const target =
      DEMO_SAMPLE_FILES.find((f) => f.id === sampleId) ?? DEMO_SAMPLE_FILES[0];
    showToast(
      isZh
        ? `唤醒磁吸区并投喂 ${target.name} → ${target.skillLabelZh}`
        : `Waking DragMorph & running ${target.skillLabelEn} on ${target.name}`,
    );
  };

  const handleRunAirShelf = async (sampleId?: string) => {
    await triggerAirShelfDemo(sampleId);
    const target =
      DEMO_SAMPLE_FILES.find((f) => f.id === sampleId) ?? DEMO_SAMPLE_FILES[1];
    showToast(
      isZh
        ? `已将 ${target.name} 收纳至 AirShelf 暂存架`
        : `Staged ${target.name} in AirShelf`,
    );
  };

  const handleRunP0Approval = async () => {
    await triggerP0ApprovalDemo();
    showToast(
      isZh
        ? 'P0 红色审批闸门已抢占顶部 · 按 Esc 拒绝 / Enter 批准'
        : 'P0 Approval Gate active · Press Esc to deny or Enter to approve',
    );
  };

  const handleRunTeleprompter = async () => {
    await triggerStealthTeleprompterDemo();
    showToast(
      isZh
        ? '已切换摄像头正下方「防录屏隐形提词器」（支持脚本滚动与 AI 答题要点）'
        : 'Toggled Stealth Anti-Capture Teleprompter beneath webcam',
    );
  };

  const handleRunMeetingPrompt = async () => {
    await triggerMeetingPromptDemo();
    showToast(
      isZh
        ? '已模拟「腾讯会议」开启麦/摄 · 主岛已弹出隐形提词与纪要建议'
        : 'Simulated meeting mic/camera active · Prompt bubble shown below capsule',
    );
  };

  const handleRunAgentRadar = async () => {
    await triggerAgentRadarDemo();
    showToast(
      isZh
        ? '已推入 Claude Code 多步任务流 · 听歌时右侧自动分裂进度副岛'
        : 'Streaming Claude Code task · SplitSatellite active beside media pill',
    );
  };

  const handleCycleCompanion = async () => {
    const { label } = await cycleCompanionPreset(locale);
    showToast(
      isZh
        ? `已切换桌面搭子：${label}（点击灵动岛内小宠物可摸头互动）`
        : `Companion switched to ${label} (click pet inside capsule to interact)`,
    );
  };

  const handleTapWoodenFish = async () => {
    const res = await triggerWoodenFishTap();
    showToast(
      isZh
        ? `🪵 ${res.phrase} · 累计功德 ${res.count}`
        : `🪵 ${res.phrase} · Merit ${res.count}`,
    );
  };

  const handleRunQuickAsk = async () => {
    await triggerQuickAskDemo();
    showToast(
      isZh
        ? '已呼出 AI 闪念浮窗（已挂载剪贴板上下文，Esc 可关闭）'
        : 'Opened AI Quick Ask with clipboard context (Esc to dismiss)',
    );
  };

  const handleRunGuardUrgent = async () => {
    await triggerGuardUrgentDemo();
    showToast(
      isZh
        ? '已拦截 2 条群聊杂讯并透传 1 条老板 P0 急报（命中关键词：紧急 / 老板）'
        : 'Folded 2 noisy chats & surfaced 1 Urgent P0 Alert from Boss',
    );
  };

  const handleResetDemo = async () => {
    await resetAllDemoState();
    showToast(
      isZh
        ? '已重置全部演示状态（可随时再点下方任意场景）'
        : 'All demo scenarios reset cleanly',
    );
  };

  const brandBlock = (
    <div className="flex items-center gap-2.5">
      <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-zinc-900/90 ring-1 ring-white/12 shadow-sm">
        <img
          src="favicon.png"
          alt="IslandAI"
          className="h-6 w-6 rounded-lg object-contain"
          draggable={false}
        />
      </div>
      <div className="flex items-center gap-2">
        <span className="text-[13.5px] font-semibold tracking-[-0.015em] text-zinc-100">
          IslandAI
        </span>
        <span className="font-mono-num rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10.5px] font-medium text-zinc-400 ring-1 ring-white/[0.08]">
          v1.4.0
        </span>
        <span className="hidden sm:inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10.5px] font-medium text-emerald-300 ring-1 ring-emerald-400/25">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
          Interactive Web Demo
        </span>
      </div>
    </div>
  );

  const actionsBlock = (
    <div className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onClick={handleToggleLocale}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-zinc-950/75 px-2.5 py-1.5 text-[11.5px] font-medium text-zinc-200 ring-1 ring-white/10 backdrop-blur-xl transition hover:bg-zinc-900 hover:text-white"
      >
        <Languages className="h-3.5 w-3.5 text-sky-300" />
        <span>{isZh ? '中文 / EN' : 'EN / 中文'}</span>
      </button>

      <button
        type="button"
        onClick={() => setOsMode((m) => (m === 'win11' ? 'macos' : 'win11'))}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-zinc-950/75 px-2.5 py-1.5 text-[11.5px] font-medium text-zinc-200 ring-1 ring-white/10 backdrop-blur-xl transition hover:bg-zinc-900 hover:text-white"
        title={isZh ? '切换桌面系统框预览' : 'Toggle desktop frame style'}
      >
        <Monitor className="h-3.5 w-3.5 text-zinc-400" />
        <span>{osMode === 'win11' ? 'Win 11' : 'macOS'}</span>
      </button>

      <a
        href={GITHUB_URL}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-950/75 px-2.5 py-1.5 text-[11.5px] font-medium text-zinc-200 ring-1 ring-white/10 backdrop-blur-xl transition hover:bg-zinc-900 hover:text-white"
      >
        <Github className="h-3.5 w-3.5 text-zinc-300" />
        <span>GitHub</span>
      </a>

      <a
        href={RELEASES_URL}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-2.5 py-1.5 text-[11.5px] font-semibold text-zinc-950 transition hover:bg-white"
      >
        <Download className="h-3.5 w-3.5" />
        <span>{isZh ? '下载客户端' : 'Download'}</span>
      </a>
    </div>
  );

  const pillars = [
    {
      id: 'magic',
      icon: Inbox,
      accent: 'text-sky-300',
      ring: 'ring-sky-400/20',
      badge: isZh ? '拖拽吞吐' : 'Drag & Drop',
      title: isZh ? 'AirShelf + Magic Slot' : 'AirShelf + Magic Slot',
      desc: isZh
        ? '拖入左半区跨软件暂存文件；拖入右半区秒级流式执行 AI Skill 并吐出结果卡片。'
        : 'Drop left to stage files across apps; drop right to stream AI skills into artifact cards.',
      actionLabel: isZh ? '演示魔法槽' : 'Try Magic Slot',
      onClick: () => void handleRunMagicSlot('watch-macro'),
    },
    {
      id: 'p0',
      icon: ShieldAlert,
      accent: 'text-red-300',
      ring: 'ring-red-400/25',
      badge: isZh ? 'MCP 安全门' : 'MCP Guard',
      title: isZh ? 'MCP P0 高危审批闸门' : 'MCP P0 Approval Gate',
      desc: isZh
        ? '实时监听 Claude Code / Cursor 任务进度，删库强推等高危调用弹出红色闸门拦截。'
        : 'Live radar for Claude Code & Cursor; destructive commands pause at a red P0 gate.',
      actionLabel: isZh ? '触发 P0 拦截' : 'Trigger P0 Gate',
      onClick: () => void handleRunP0Approval(),
    },
    {
      id: 'tele',
      icon: EyeOff,
      accent: 'text-emerald-300',
      ring: 'ring-emerald-400/25',
      badge: isZh ? '系统防录屏' : 'Anti-Capture',
      title: isZh ? '摄像头下方隐形提词器' : 'Stealth Teleprompter',
      desc: isZh
        ? '腾讯会议/OBS 共享屏幕时硬件级隐身，支持文本自动滚屏与实时 AI 答题要点。'
        : 'Hardware-excluded from screen capture & Zoom/OBS; stays invisible to viewers.',
      actionLabel: isZh ? '模拟会议检测' : 'Simulate Meeting',
      onClick: () => void handleRunMeetingPrompt(),
    },
    {
      id: 'pet',
      icon: Sparkles,
      accent: 'text-amber-300',
      ring: 'ring-amber-400/25',
      badge: isZh ? '情绪陪伴' : 'Companions',
      title: isZh ? '会唱歌的搭子 & 赛博木鱼' : 'Singing Pets & Wooden Fish',
      desc: isZh
        ? '5 款内置灵动搭子随歌词张嘴跟唱、久坐端水提醒，搭配温润 Web Audio 赛博木鱼。'
        : '5 animated pets lip-sync to lyrics, nudge hydration breaks, and chime on wooden fish taps.',
      actionLabel: isZh ? '敲一下木鱼' : 'Tap Wooden Fish',
      onClick: () => void handleTapWoodenFish(),
    },
  ];

  const dockButtons = [
    {
      id: 'magic',
      icon: Sparkles,
      label: isZh ? '魔法槽' : 'Magic Slot',
      tone: 'text-sky-200 hover:bg-sky-500/15 hover:ring-sky-400/35',
      onClick: () => void handleRunMagicSlot(),
    },
    {
      id: 'p0',
      icon: ShieldAlert,
      label: isZh ? 'P0 拦截' : 'P0 Gate',
      tone: 'text-red-200 hover:bg-red-500/15 hover:ring-red-400/35',
      onClick: () => void handleRunP0Approval(),
    },
    {
      id: 'teleprompter',
      icon: EyeOff,
      label: isZh ? '隐形提词' : 'Teleprompter',
      tone: 'text-emerald-200 hover:bg-emerald-500/15 hover:ring-emerald-400/35',
      onClick: () => void handleRunTeleprompter(),
    },
    {
      id: 'agent',
      icon: Cpu,
      label: isZh ? 'Agent 雷达' : 'Agent Radar',
      tone: 'text-zinc-100 hover:bg-white/[0.12]',
      onClick: () => void handleRunAgentRadar(),
    },
    {
      id: 'companion',
      icon: Cat,
      label: isZh ? '换搭子' : 'Companion',
      tone: 'text-zinc-100 hover:bg-white/[0.12]',
      badge: companionPreset,
      onClick: () => void handleCycleCompanion(),
    },
    {
      id: 'fish',
      icon: null,
      emoji: '🪵',
      label: isZh ? '木鱼' : 'Wooden Fish',
      tone: 'text-amber-200 hover:bg-amber-500/15 hover:ring-amber-400/35',
      onClick: () => void handleTapWoodenFish(),
    },
    {
      id: 'quick-ask',
      icon: Zap,
      label: isZh ? '闪念' : 'Quick Ask',
      tone: 'text-zinc-100 hover:bg-white/[0.12]',
      onClick: () => void handleRunQuickAsk(),
    },
    {
      id: 'guard',
      icon: BellRing,
      label: isZh ? '急报' : 'Guard Alert',
      tone: 'text-amber-200 hover:bg-amber-500/15 hover:ring-amber-400/35',
      onClick: () => void handleRunGuardUrgent(),
    },
    {
      id: 'settings',
      icon: Settings,
      label: isZh ? '设置' : 'Settings',
      tone: 'text-zinc-100 hover:bg-white/[0.12]',
      onClick: () => setSettingsOpen(true),
    },
    {
      id: 'reset',
      icon: RotateCcw,
      label: isZh ? '重置' : 'Reset',
      tone: 'text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100',
      onClick: () => void handleResetDemo(),
    },
  ];

  return (
    <div className="relative min-h-screen w-full overflow-x-hidden bg-[#06080d] text-zinc-100">
      {/* Deep Obsidian / Slate Ambient Desktop Backdrop (zero purple slop) */}
      <div
        aria-hidden
        className="pointer-events-none fixed inset-0"
        style={{
          backgroundImage: [
            'radial-gradient(ellipse 68% 45% at 50% -6%, rgba(56, 189, 248, 0.11), transparent 70%)',
            'radial-gradient(ellipse 52% 40% at 84% 78%, rgba(16, 185, 129, 0.07), transparent 72%)',
            'radial-gradient(ellipse 50% 42% at 14% 72%, rgba(148, 163, 184, 0.06), transparent 70%)',
            'radial-gradient(rgba(255, 255, 255, 0.045) 1px, transparent 1px)',
          ].join(', '),
          backgroundSize: '100% 100%, 100% 100%, 100% 100%, 24px 24px',
        }}
      />

      {/* Simulated OS Frame Subtle Hints */}
      {osMode === 'macos' ? (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-x-0 top-0 z-10 flex h-7 items-center justify-between border-b border-white/[0.06] bg-zinc-950/60 px-4 text-[11px] text-zinc-400 backdrop-blur-md"
        >
          <div className="hidden items-center gap-3 lg:flex">
            <span className="font-semibold text-zinc-200"></span>
            <span className="font-medium text-zinc-200">IslandAI</span>
            <span>File</span>
            <span>Edit</span>
            <span>Window</span>
          </div>
          <div className="ml-auto hidden items-center gap-3 font-mono-num lg:flex">
            <span>Wi-Fi</span>
            <span>94%</span>
            <span>{clockText}</span>
          </div>
        </div>
      ) : (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-x-0 bottom-0 z-10 hidden h-10 items-center justify-between border-t border-white/[0.06] bg-zinc-950/60 px-5 text-[11px] text-zinc-500 backdrop-blur-md xl:flex"
        >
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-5 w-5 items-center justify-center rounded bg-sky-500/15 text-[10px] font-semibold text-sky-300 ring-1 ring-sky-400/25">
              ⊞
            </span>
            <span>Windows 11 Desktop</span>
          </div>
          <div className="flex items-center gap-3 font-mono-num">
            <span>ZH / EN</span>
            <span>MCP :37421</span>
            <span>{clockText}</span>
          </div>
        </div>
      )}

      {/* Flanking Desktop Header on Wide Viewports (>= 1400px so 400px per side never collides with 600px expanded Island) */}
      <header
        className={`pointer-events-none hidden min-[1400px]:fixed min-[1400px]:inset-x-0 min-[1400px]:z-20 min-[1400px]:flex min-[1400px]:items-center min-[1400px]:justify-between min-[1400px]:px-6 ${
          osMode === 'macos' ? 'min-[1400px]:top-9' : 'min-[1400px]:top-3.5'
        }`}
      >
        <div className="pointer-events-auto">{brandBlock}</div>
        <div className="pointer-events-auto">{actionsBlock}</div>
      </header>

      {/* Top Drag-Drop Highlight Banner when dragging a file card into top hotzone */}
      {activeDrag?.inHotzone && (
        <div className="pointer-events-none fixed inset-x-0 top-[212px] z-20 flex justify-center px-4">
          <div className="flex items-center gap-3 rounded-full bg-zinc-950/90 px-4 py-1.5 text-[11.5px] font-medium ring-1 ring-white/15 shadow-xl backdrop-blur-xl">
            <span
              className={`rounded-full px-2 py-0.5 transition ${
                activeDrag.activeZone === 'shelf'
                  ? 'bg-zinc-100 font-semibold text-zinc-950'
                  : 'text-zinc-400'
              }`}
            >
              {isZh ? '← AirShelf 暂存架' : '← AirShelf Staging'}
            </span>
            <span className="text-zinc-600">|</span>
            <span
              className={`rounded-full px-2 py-0.5 transition ${
                activeDrag.activeZone === 'magic'
                  ? 'bg-sky-400/25 font-semibold text-sky-200 ring-1 ring-sky-400/45'
                  : 'text-zinc-400'
              }`}
            >
              {isZh ? 'Magic Slot AI 魔法槽 →' : 'Magic Slot AI Skills →'}
            </span>
          </div>
        </div>
      )}

      {/* Real <IslandApp demoMode /> mounted centered at the top edge */}
      <div
        ref={islandCanvasRef}
        className="pointer-events-none fixed top-0 left-1/2 z-30 h-[640px] w-[820px]"
        style={{
          transform: `translateX(-50%) scale(${islandScale})`,
          transformOrigin: 'top center',
        }}
      >
        <IslandApp demoMode />
      </div>

      {/* Simulated Desktop Workspace */}
      <main className="relative z-10 mx-auto max-w-[1060px] px-4 pt-[90px] pb-[128px] sm:px-6 min-[1400px]:pt-[135px] min-[1400px]:pb-[116px]">
        {/* Compact Responsive Header Bar on < 1400px viewports (below top island capsule) */}
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-zinc-950/75 px-4 py-3 ring-1 ring-white/10 backdrop-blur-xl min-[1400px]:hidden">
          {brandBlock}
          {actionsBlock}
        </div>

        {/* Hero / Quick Orientation Strip */}
        <section className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-zinc-300 ring-1 ring-white/[0.08]">
              <span className="h-1.5 w-1.5 rounded-full bg-sky-400" />
              <span>
                {isZh
                  ? '拖拽下方桌面文件到顶部灵动岛 · 或点击胶囊展开 7 大中枢面板'
                  : 'Drag any desktop file card to the top Island · Or click the pill to expand'}
              </span>
            </div>
            <h1 className="mt-2.5 text-[22px] font-semibold tracking-[-0.02em] text-zinc-50 sm:text-[26px]">
              {isZh
                ? '悬浮在屏幕顶部的全链路 AI 桌面中枢'
                : 'Your Cross-Platform AI Dynamic Island'}
            </h1>
            <p className="mt-1 max-w-[680px] text-[13px] leading-relaxed text-zinc-400">
              {isZh
                ? '这是基于真实 IslandAI 前端状态机与模拟 IPC 引擎运行的交互式沙盒。拖拽素材靠近顶部即可自动形变吞吐，点按底部场景坞一键体验高危 MCP 拦截、防录屏提词与赛博搭子。'
                : 'Powered by the real IslandAI frontend state machine and IPC bridge. Drag files toward the top edge to trigger DragMorph, or launch live scenarios from the dock below.'}
            </p>
          </div>

          <button
            type="button"
            onClick={() => void handleRunMeetingPrompt()}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 self-start rounded-xl bg-zinc-950/75 px-3 py-2 text-[12px] font-medium text-emerald-300 ring-1 ring-emerald-400/25 backdrop-blur-xl transition hover:bg-emerald-500/12"
          >
            <Video className="h-3.5 w-3.5" />
            <span>{isZh ? '模拟腾讯会议弹窗' : 'Trigger Meeting Prompt'}</span>
          </button>
        </section>

        {/* Interactive Draggable Desktop File Cards */}
        <section aria-label={isZh ? '桌面可拖拽测试素材' : 'Draggable Demo Files'}>
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-[12.5px] font-semibold text-zinc-200">
                {isZh ? '模拟桌面文件（按住向上拖进顶部灵动岛）' : 'Simulated Desktop Files (Drag Up Into Island)'}
              </span>
              <span className="rounded-md bg-white/[0.05] px-1.5 py-0.5 font-mono-num text-[10.5px] text-zinc-400 ring-1 ring-white/[0.07]">
                {isZh ? '左半区 AirShelf · 右半区 Magic Slot' : 'Left: AirShelf · Right: Magic Slot'}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
            {DEMO_SAMPLE_FILES.map((sample) => {
              const isBeingDragged = activeDrag?.sample.id === sample.id;
              return (
                <div
                  key={sample.id}
                  onPointerDown={(e) => handleCardPointerDown(sample, e)}
                  className={`group relative flex touch-none select-none flex-col justify-between rounded-2xl bg-zinc-950/75 p-4 ring-1 backdrop-blur-xl transition duration-200 ${
                    isBeingDragged
                      ? 'scale-[0.98] opacity-55 ring-sky-400/45'
                      : 'cursor-grab ring-white/10 hover:-translate-y-0.5 hover:bg-zinc-900/80 hover:ring-white/20 active:cursor-grabbing'
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.05] ring-1 ring-white/10">
                          <SampleKindIcon kind={sample.kind} />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate font-mono-num text-[12.5px] font-semibold text-zinc-100">
                            {sample.name}
                          </p>
                          <p className="mt-0.5 text-[11px] text-zinc-400">
                            {isZh ? sample.labelZh : sample.labelEn} ·{' '}
                            <span className="font-mono-num">{sample.sizeLabel}</span>
                          </p>
                        </div>
                      </div>
                      <GripVertical className="h-4 w-4 shrink-0 text-zinc-600 transition group-hover:text-zinc-300" />
                    </div>

                    <p className="mt-3 text-[12px] leading-relaxed text-zinc-400">
                      {isZh ? sample.descZh : sample.descEn}
                    </p>

                    {(sample.previewTextZh || sample.previewTextEn) && (
                      <div className="mt-2.5 rounded-lg bg-black/45 px-2.5 py-1.5 text-[11px] italic text-zinc-400 ring-1 ring-white/[0.06]">
                        {isZh ? sample.previewTextZh : sample.previewTextEn}
                      </div>
                    )}
                  </div>

                  <div className="mt-4 flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => void handleRunMagicSlot(sample.id)}
                      className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg bg-sky-500/15 px-2.5 py-1.5 text-[11.5px] font-medium text-sky-200 ring-1 ring-sky-400/30 transition hover:bg-sky-500/25"
                    >
                      <Sparkles className="h-3 w-3 shrink-0" />
                      <span>→ Magic Slot</span>
                    </button>
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => void handleRunAirShelf(sample.id)}
                      className="inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg bg-white/[0.06] px-2.5 py-1.5 text-[11.5px] font-medium text-zinc-200 ring-1 ring-white/10 transition hover:bg-white/[0.12]"
                    >
                      <Inbox className="h-3 w-3 shrink-0" />
                      <span>→ AirShelf</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* 4-Pillar Feature Hint Strip */}
        <section
          aria-label={isZh ? '核心能力亮点' : 'Core Capabilities'}
          className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
        >
          {pillars.map((pillar) => {
            const Icon = pillar.icon;
            return (
              <div
                key={pillar.id}
                className="flex flex-col justify-between rounded-2xl bg-zinc-950/75 p-3.5 ring-1 ring-white/10 backdrop-blur-xl transition hover:ring-white/20"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`inline-flex h-7 w-7 items-center justify-center rounded-lg bg-white/[0.05] ring-1 ${pillar.ring}`}
                    >
                      <Icon className={`h-3.5 w-3.5 ${pillar.accent}`} />
                    </span>
                    <span className="rounded-full bg-white/[0.05] px-2 py-0.5 text-[10px] font-medium text-zinc-400 ring-1 ring-white/[0.07]">
                      {pillar.badge}
                    </span>
                  </div>
                  <h2 className="mt-2.5 text-[13px] font-semibold text-zinc-100">
                    {pillar.title}
                  </h2>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-zinc-400">
                    {pillar.desc}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={pillar.onClick}
                  className="mt-3 inline-flex w-fit cursor-pointer items-center gap-1 text-[11px] font-medium text-zinc-300 transition hover:text-white"
                >
                  <span>{pillar.actionLabel}</span>
                  <span aria-hidden>→</span>
                </button>
              </div>
            );
          })}
        </section>
      </main>

      {/* Floating Drag Ghost Card following pointer */}
      {activeDrag && (
        <div
          aria-hidden
          className="pointer-events-none fixed z-50 w-[230px] -translate-x-1/2 -translate-y-1/2 rounded-xl bg-zinc-900/95 p-3 ring-1 ring-sky-400/50 shadow-[0_18px_40px_rgba(0,0,0,0.75)] backdrop-blur-xl"
          style={{
            left: `${activeDrag.clientX}px`,
            top: `${activeDrag.clientY}px`,
          }}
        >
          <div className="flex items-center gap-2">
            <SampleKindIcon kind={activeDrag.sample.kind} />
            <span className="truncate font-mono-num text-[12px] font-semibold text-zinc-100">
              {activeDrag.sample.name}
            </span>
          </div>
          <p className="mt-1 text-[10.5px] text-sky-300">
            {activeDrag.inHotzone
              ? activeDrag.activeZone === 'shelf'
                ? isZh
                  ? '松手暂存至 AirShelf'
                  : 'Release to stage in AirShelf'
                : isZh
                  ? `松手运行：${activeDrag.sample.skillLabelZh}`
                  : `Release to run: ${activeDrag.sample.skillLabelEn}`
              : isZh
                ? '继续向上拖入顶部灵动岛'
                : 'Drag up to the top Island'}
          </p>
        </div>
      )}

      {/* Bottom Scenario Control Dock + Live Status Toast */}
      <div className="pointer-events-none fixed bottom-4 left-1/2 z-40 flex w-[94vw] max-w-[980px] -translate-x-1/2 flex-col items-center">
        {toastMessage && (
          <div className="pointer-events-auto mb-2.5 flex items-center gap-2 rounded-full bg-zinc-950/90 px-3.5 py-1.5 text-[11.5px] font-medium text-zinc-100 ring-1 ring-white/15 shadow-xl backdrop-blur-xl">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400" />
            <span>{toastMessage}</span>
          </div>
        )}

        <nav
          aria-label={isZh ? '演示场景控制坞' : 'Scenario Control Dock'}
          className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-2xl bg-zinc-950/85 p-1.5 ring-1 ring-white/12 shadow-[0_20px_50px_rgba(0,0,0,0.8)] backdrop-blur-2xl"
        >
          {dockButtons.map((btn) => {
            const Icon = btn.icon;
            return (
              <button
                key={btn.id}
                type="button"
                onClick={btn.onClick}
                className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-[11.5px] font-medium ring-1 ring-transparent transition ${btn.tone}`}
              >
                {btn.emoji ? (
                  <span aria-hidden className="text-[12px] leading-none">
                    {btn.emoji}
                  </span>
                ) : (
                  Icon && <Icon className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>{btn.label}</span>
                {btn.badge && (
                  <span className="rounded bg-white/[0.08] px-1 py-0.5 font-mono-num text-[9.5px] uppercase text-zinc-300">
                    {btn.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* In-Page Settings Overlay Modal */}
      {settingsOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={isZh ? 'IslandAI 设置与联调' : 'IslandAI Settings'}
          onClick={() => setSettingsOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative h-[min(84vh,680px)] w-[92vw] max-w-[960px] overflow-hidden rounded-2xl bg-[#0B0C0E] ring-1 ring-white/15 shadow-2xl"
          >
            <button
              type="button"
              onClick={() => setSettingsOpen(false)}
              title={isZh ? '关闭设置 (Esc)' : 'Close Settings (Esc)'}
              aria-label={isZh ? '关闭设置' : 'Close Settings'}
              className="absolute top-3 right-3 z-20 flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg bg-zinc-900/90 text-zinc-300 ring-1 ring-white/15 transition hover:bg-zinc-800 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>

            <div data-demo-settings-modal className="h-full w-full">
              <Suspense
                fallback={
                  <div className="flex h-full w-full items-center justify-center text-[13px] text-zinc-400">
                    {isZh ? '正在加载设置中心...' : 'Loading Settings...'}
                  </div>
                }
              >
                <LazySettingsApp />
              </Suspense>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default WebDemoShell;
