import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  BatteryLow,
  CalendarClock,
  Check,
  CheckCircle2,
  Clipboard,
  Clock,
  Cloud,
  Coins,
  Copy,
  Cpu,
  Disc3,
  Download,
  Droplets,
  EyeOff,
  Flame,
  FlaskConical,
  Heart,
  ImagePlus,
  Inbox,
  Keyboard,
  KeyRound,
  Layers,
  LayoutPanelTop,
  Loader2,
  Lock,
  Mic,
  Music,
  Pencil,
  Play,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Unplug,
  Upload,
  Video,
  Volume2,
  WandSparkles,
  X,
} from 'lucide-react';
import {
  COMMANDS,
  EVENTS,
  type AgentTaskState,
  type CalendarSettings,
  type CustomCompanionItem,
  type DockEdge,
  type ForegroundContext,
  type GuardSettings,
  type MediaSnapshot,
  type MeetingAudioSource,
  type SttMode,
  type WorkLifeSettings,
} from '@contracts/ipc';
import { useSettingsStore } from '@/stores/settings-store';
import { useAgentStore } from '@/stores/agent-store';
import { useTeleprompterStore } from '@/stores/teleprompter-store';
import { useCompanionStore } from '@/stores/companion-store';
import { useSkillStore } from '@/stores/skill-store';
import { useGuardStore } from '@/stores/guard-store';
import { useMeetingStore } from '@/stores/meeting-store';
import { useUpdaterStore } from '@/stores/updater-store';
import {
  formatMeetingWhen,
  startCalendarTicker,
  useCalendarStore,
} from '@/stores/calendar-store';
import { copyToClipboard, formatBytes, formatTokens, safeAccentColor } from '@/lib/format';
import {
  OFFLINE_STT_MODELS,
  getOfflineSttModelMeta,
  type OfflineSttModelId,
} from '@/lib/stt-models';
import {
  DEFAULT_GUARD_SETTINGS,
  DEFAULT_STT_SETTINGS,
  DEFAULT_WORKLIFE_SETTINGS,
  emitBridgeEvent,
  invokeCommand,
  isTauriRuntime,
  listenEvent,
  listenSettingsUpdated,
  listenTeleprompterScriptUpdated,
  pushMockClipboardItem,
  setMockAvState,
  setMockForegroundContext,
  setMockMediaState,
  triggerCompanionPetBroadcast,
  triggerDemoResetBroadcast,
  upsertMockAgentTask,
} from '@/lib/tauri-bridge';
import { BUILTIN_COMPANION_ITEMS, CompanionSprite } from '@/components/island/CompanionSprite';
import { MarkdownContent } from '@/components/common/MarkdownContent';
import { computeWorkLifeSnapshot, formatCurrency } from '@/lib/worklife';
import { woodenFishAudio } from '@/lib/wooden-fish';
import { SkillStudioTab } from './SkillStudioTab';
import { DailyReportCard } from './DailyReportCard';

type SettingsSection =
  | 'general'
  | 'teleprompter'
  | 'calendar'
  | 'studio'
  | 'guard'
  | 'ai_mcp'
  | 'sandbox';

interface LlmPreset {
  id: string;
  label: string;
  hint: string;
  baseUrl: string;
  defaultModel: string;
  visionModel: string;
}

const LLM_PRESETS: LlmPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    hint: '高性价比中文推理',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    visionModel: 'deepseek-chat',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    hint: 'GPT-4o 多模态旗舰',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    visionModel: 'gpt-4o',
  },
  {
    id: 'ollama',
    label: '本地 Ollama',
    hint: '零云端隐私离线运行',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:7b',
    visionModel: 'llama3.2-vision',
  },
];

const MAX_COMPANION_IMAGE_BYTES = Math.round(1.5 * 1024 * 1024);
const ALLOWED_COMPANION_IMAGE_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

function readCompanionImageAsDataUrl(file: File): Promise<string> {
  const mime = file.type.trim().toLowerCase();
  const extValid = /\.(png|jpe?g|webp|gif)$/i.test(file.name);
  if (mime ? !ALLOWED_COMPANION_IMAGE_MIME.has(mime) : !extValid) {
    return Promise.reject(
      new Error('仅支持 PNG / JPG / JPEG / WebP / GIF 格式图片'),
    );
  }
  if (file.size > MAX_COMPANION_IMAGE_BYTES) {
    return Promise.reject(
      new Error(
        `单张图片不能超过 1.5MB（当前 ${(file.size / (1024 * 1024)).toFixed(2)}MB）`,
      ),
    );
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!result.startsWith('data:image/')) {
        reject(new Error('图片数据读取异常，请重新选择'));
        return;
      }
      resolve(result);
    };
    reader.onerror = () => {
      reject(new Error('读取本地图片失败，请重试'));
    };
    reader.readAsDataURL(file);
  });
}

const DEFAULT_CALENDAR_SETTINGS: CalendarSettings = {
  enabled: false,
  icsUrl: '',
  refreshMinutes: 15,
};

const DEMO_COVER_SVG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#1E293B"/>
          <stop offset="55%" stop-color="#0F172A"/>
          <stop offset="100%" stop-color="#020617"/>
        </linearGradient>
      </defs>
      <rect width="120" height="120" rx="18" fill="url(#g)"/>
      <circle cx="60" cy="60" r="38" fill="none" stroke="#38BDF8" stroke-opacity="0.28" stroke-width="1.5"/>
      <circle cx="60" cy="60" r="26" fill="none" stroke="#94A3B8" stroke-opacity="0.22" stroke-width="1"/>
      <circle cx="60" cy="60" r="14" fill="#38BDF8" fill-opacity="0.22"/>
      <circle cx="60" cy="60" r="5" fill="#E2E8F0"/>
    </svg>`,
  );

function ToggleSwitch({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-[22px] w-[40px] shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors disabled:opacity-40 ${
        checked ? 'bg-zinc-100' : 'bg-white/12'
      }`}
    >
      <span
        className={`inline-block h-[18px] w-[18px] rounded-full shadow-sm transition-transform ${
          checked ? 'translate-x-[18px] bg-zinc-950' : 'translate-x-0 bg-zinc-300'
        }`}
      />
    </button>
  );
}

export function SettingsApp() {
  const settings = useSettingsStore((s) => s.settings);
  const mcpInfo = useSettingsStore((s) => s.mcpInfo);
  const saving = useSettingsStore((s) => s.saving);
  const loadSettings = useSettingsStore((s) => s.loadSettings);
  const loadMcpInfo = useSettingsStore((s) => s.loadMcpInfo);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const applyExternalSettings = useSettingsStore((s) => s.applyExternalSettings);
  const setApiKey = useSettingsStore((s) => s.setApiKey);
  const setSttApiKey = useSettingsStore((s) => s.setSttApiKey);

  // Zero-config AI Quota & Claude Code / WorkBuddy Hooks state
  const quotas = useAgentStore((s) => s.quotas);
  const quotasLoading = useAgentStore((s) => s.quotasLoading);
  const hookStatus = useAgentStore((s) => s.hookStatus);
  const hookBusy = useAgentStore((s) => s.hookBusy);
  const hookMessage = useAgentStore((s) => s.hookMessage);
  const refreshDiscovery = useAgentStore((s) => s.refreshDiscovery);
  const installClaudeHooks = useAgentStore((s) => s.installClaudeHooks);
  const uninstallClaudeHooks = useAgentStore((s) => s.uninstallClaudeHooks);
  const installWorkbuddyHooks = useAgentStore((s) => s.installWorkbuddyHooks);
  const uninstallWorkbuddyHooks = useAgentStore((s) => s.uninstallWorkbuddyHooks);
  const [hookAutoApproveLowRisk, setHookAutoApproveLowRisk] = useState(true);

  useEffect(() => {
    if (!hookStatus) return;
    const effective = hookStatus.claudeCodeInstalled
      ? hookStatus.autoApproveLowRisk
      : hookStatus.workbuddyInstalled
        ? (hookStatus.workbuddyAutoApproveLowRisk ?? hookStatus.autoApproveLowRisk)
        : hookStatus.autoApproveLowRisk;
    setHookAutoApproveLowRisk(effective);
  }, [hookStatus]);

  // STT & Offline Model state (M16)
  const offlineModel = useMeetingStore((s) => s.offlineModel);
  const loadOfflineModelStatus = useMeetingStore((s) => s.loadOfflineModelStatus);
  const downloadOfflineModel = useMeetingStore((s) => s.downloadOfflineModel);
  const deleteOfflineModel = useMeetingStore((s) => s.deleteOfflineModel);

  // GitHub Auto-Updater state (M17)
  const updaterInfo = useUpdaterStore((s) => s.info);
  const updaterProgress = useUpdaterStore((s) => s.progress);
  const updaterChecking = useUpdaterStore((s) => s.checking);
  const updaterInstalling = useUpdaterStore((s) => s.installing);
  const updaterError = useUpdaterStore((s) => s.error);
  const checkForUpdates = useUpdaterStore((s) => s.checkForUpdates);
  const installUpdate = useUpdaterStore((s) => s.installUpdate);
  const loadUpdaterStatus = useUpdaterStore((s) => s.loadStatus);

  const tpScript = useTeleprompterStore((s) => s.script);
  const tpNotes = useTeleprompterStore((s) => s.contextNotes);
  const loadTpScript = useTeleprompterStore((s) => s.loadScript);
  const saveTpScript = useTeleprompterStore((s) => s.saveScript);

  const continuousActiveMins = useCompanionStore((s) => s.continuousActiveMins);
  const hydrateSuggested = useCompanionStore((s) => s.hydrateSuggested);
  const acknowledgeHydrate = useCompanionStore((s) => s.acknowledgeHydrate);
  const customCompanions = useCompanionStore((s) => s.customCompanions);

  const [companionFormOpen, setCompanionFormOpen] = useState(false);
  const [companionEditingId, setCompanionEditingId] = useState<string | null>(null);
  const [companionDraftName, setCompanionDraftName] = useState('');
  const [companionDraftIdleDataUrl, setCompanionDraftIdleDataUrl] = useState('');
  const [companionDraftSingOpenDataUrl, setCompanionDraftSingOpenDataUrl] = useState('');
  const [companionSaving, setCompanionSaving] = useState(false);
  const [companionDeletingId, setCompanionDeletingId] = useState<string | null>(null);
  const [companionPreviewSinging, setCompanionPreviewSinging] = useState(false);
  const [companionPreviewMouthOpen, setCompanionPreviewMouthOpen] = useState(false);
  const [companionPreviewEnergy, setCompanionPreviewEnergy] = useState(0);

  const [section, setSection] = useState<SettingsSection>('general');
  const [studioSubTab, setStudioSubTab] = useState<'skills' | 'report'>('skills');

  const [localTopOffset, setLocalTopOffset] = useState(settings.layout.topOffsetPx);
  const [localFontSize, setLocalFontSize] = useState(settings.teleprompter.fontSizePx);
  const [localOpacity, setLocalOpacity] = useState(settings.teleprompter.opacity);
  const [localSpeed, setLocalSpeed] = useState(settings.teleprompter.scrollSpeed);
  const [fullscreenWhitelistInput, setFullscreenWhitelistInput] = useState(
    settings.layout.fullscreenWhitelist.join(', '),
  );
  const [calendarDraft, setCalendarDraft] = useState<CalendarSettings>(
    settings.calendar ?? DEFAULT_CALENDAR_SETTINGS,
  );
  const calendarEvent = useCalendarStore((s) => s.nextEvent);
  const calendarLoading = useCalendarStore((s) => s.loading);
  const calendarNow = useCalendarStore((s) => s.now);
  const calendarError = useCalendarStore((s) => s.error);

  const [quickAskShortcutInput, setQuickAskShortcutInput] = useState(
    settings.quickAskShortcut || 'Alt+Shift+Space',
  );
  const [teleprompterShortcutInput, setTeleprompterShortcutInput] = useState(
    settings.teleprompterShortcut || 'Alt+Shift+T',
  );
  const [demoContextIndex, setDemoContextIndex] = useState(0);

  const [scriptDraft, setScriptDraft] = useState(tpScript);
  const [notesDraft, setNotesDraft] = useState(tpNotes);
  const [savingScript, setSavingScript] = useState(false);

  // Guard settings local tag inputs
  const guardSettings: GuardSettings = settings.guard ?? DEFAULT_GUARD_SETTINGS;
  const listenerStatus = useGuardStore((s) => s.listenerStatus);
  const listenerBusy = useGuardStore((s) => s.listenerBusy);
  const [keywordInput, setKeywordInput] = useState('');
  const [mutedSourceInput, setMutedSourceInput] = useState('');
  const [autoSummarizeInput, setAutoSummarizeInput] = useState(
    String(guardSettings.autoSummarizeCount),
  );
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  const [baseUrl, setBaseUrl] = useState(settings.llm.baseUrl);
  const [defaultModel, setDefaultModel] = useState(settings.llm.defaultModel);
  const [visionModel, setVisionModel] = useState(settings.llm.visionModel);
  const [apiKeyInput, setApiKeyInput] = useState('');

  // WorkLife settings local inputs
  const worklifeSettings: WorkLifeSettings = settings.worklife ?? DEFAULT_WORKLIFE_SETTINGS;
  const [salaryInput, setSalaryInput] = useState(String(worklifeSettings.monthlySalary));
  const [woodenFishShortcutInput, setWoodenFishShortcutInput] = useState(
    worklifeSettings.woodenFishShortcut || 'Alt+Shift+M',
  );

  // STT local form drafts
  const sttSettings = settings.stt ?? DEFAULT_STT_SETTINGS;
  const selectedOfflineModelMeta = getOfflineSttModelMeta(sttSettings.localModelId);
  const selectedOfflineModelId = selectedOfflineModelMeta.id;
  const activeOfflineSizeMb = offlineModel?.sizeMb || selectedOfflineModelMeta.sizeMb;
  const [sttCloudBaseUrl, setSttCloudBaseUrl] = useState(sttSettings.cloudBaseUrl);
  const [sttCloudModel, setSttCloudModel] = useState(sttSettings.cloudModel || 'whisper-1');
  const [sttLanguage, setSttLanguage] = useState(sttSettings.language || 'zh');
  const [sttApiKeyInput, setSttApiKeyInput] = useState('');

  const [toast, setToast] = useState<{ msg: string; isError?: boolean } | null>(null);
  const [copiedMcp, setCopiedMcp] = useState(false);

  const agentDemoTimerRef = useRef<number | null>(null);
  const meetingDemoTimerRef = useRef<number | null>(null);
  const debounceTimersRef = useRef<Record<string, number>>({});

  useEffect(() => {
    void loadSettings().then(async () => {
      try {
        const enabled = await invokeCommand(COMMANDS.AUTOSTART_GET);
        if (enabled !== useSettingsStore.getState().settings.launchAtStartup) {
          await updateSettings({ launchAtStartup: enabled });
        }
      } catch {
        // Keep the persisted setting when OS autostart state cannot be read.
      }
    });
    void loadMcpInfo();
    void loadTpScript();
    void useAgentStore.getState().loadQuotas();
    void useAgentStore.getState().loadHookStatus();
    void useSkillStore.getState().loadSkills();
    void useCompanionStore.getState().loadCustomCompanions();
    void useGuardStore.getState().loadMessages();
    void useGuardStore.getState().loadListenerStatus();
    void useCalendarStore.getState().loadNext();
    void loadOfflineModelStatus();
    void loadUpdaterStatus();
    if (!useUpdaterStore.getState().silentChecked) {
      void checkForUpdates({ silent: true });
    }
    const stopCalendarTicker = startCalendarTicker();

    let disposed = false;
    let unlisteners: Array<() => void> = [];

    void Promise.all([
      listenEvent(EVENTS.COMPANION_ACTIVITY, (activity) => {
        useCompanionStore.getState().handleActivityEvent(activity);
      }),
      listenEvent(EVENTS.COMPANION_CUSTOM_UPDATED, (list) => {
        useCompanionStore.getState().setCustomCompanions(list);
      }),
      listenEvent(EVENTS.AGENT_QUOTAS_UPDATED, (nextQuotas) => {
        useAgentStore.getState().setQuotas(nextQuotas);
      }),
      listenEvent(EVENTS.SKILLS_UPDATED, (skills) => {
        useSkillStore.getState().setSkills(skills);
      }),
      listenEvent(EVENTS.GUARD_MESSAGE_RECEIVED, (msg) => {
        useGuardStore.getState().handleMessageReceived(msg);
      }),
      listenEvent(EVENTS.CALENDAR_UPDATED, (event) => {
        useCalendarStore.getState().handleUpdated(event);
      }),
      listenEvent(EVENTS.MEETING_MODEL_DOWNLOAD_PROGRESS, (status) => {
        useMeetingStore.getState().handleModelDownloadProgress(status);
      }),
      listenEvent(EVENTS.UPDATER_PROGRESS, (progress) => {
        useUpdaterStore.getState().handleProgress(progress);
      }),
      listenEvent(EVENTS.WOODEN_FISH_TAPPED, (payload) => {
        const cur = useSettingsStore.getState().settings;
        const wl = cur.worklife ?? DEFAULT_WORKLIFE_SETTINGS;
        if (wl.woodenFishCount !== payload.count) {
          useSettingsStore.getState().applyExternalSettings({
            ...cur,
            worklife: { ...wl, woodenFishCount: payload.count },
          });
        }
      }),
      listenSettingsUpdated((nextSettings) => {
        useSettingsStore.getState().applyExternalSettings(nextSettings);
      }),
      listenTeleprompterScriptUpdated((payload) => {
        useTeleprompterStore.getState().applyExternalScript(payload);
      }),
    ]).then((list) => {
      if (disposed) {
        list.forEach((fn) => fn());
      } else {
        unlisteners = list;
      }
    });

    return () => {
      disposed = true;
      stopCalendarTicker();
      unlisteners.forEach((fn) => {
        try {
          fn();
        } catch {
          // Ignore cleanup errors
        }
      });
      if (agentDemoTimerRef.current !== null) {
        window.clearInterval(agentDemoTimerRef.current);
        agentDemoTimerRef.current = null;
      }
      if (meetingDemoTimerRef.current !== null) {
        window.clearTimeout(meetingDemoTimerRef.current);
        meetingDemoTimerRef.current = null;
      }
      for (const id of Object.values(debounceTimersRef.current)) {
        window.clearTimeout(id);
      }
    };
  }, [loadSettings, loadMcpInfo, loadTpScript]);

  useEffect(() => {
    setLocalTopOffset(settings.layout.topOffsetPx);
    setLocalFontSize(settings.teleprompter.fontSizePx);
    setLocalOpacity(settings.teleprompter.opacity);
    setLocalSpeed(settings.teleprompter.scrollSpeed);
    setFullscreenWhitelistInput(settings.layout.fullscreenWhitelist.join(', '));
    setQuickAskShortcutInput(settings.quickAskShortcut || 'Alt+Shift+Space');
    setTeleprompterShortcutInput(settings.teleprompterShortcut || 'Alt+Shift+T');
  }, [
    settings.layout.topOffsetPx,
    settings.layout.fullscreenWhitelist,
    settings.teleprompter.fontSizePx,
    settings.teleprompter.opacity,
    settings.teleprompter.scrollSpeed,
    settings.quickAskShortcut,
    settings.teleprompterShortcut,
  ]);

  useEffect(() => {
    setScriptDraft(tpScript);
    setNotesDraft(tpNotes);
  }, [tpScript, tpNotes]);

  useEffect(() => {
    setBaseUrl(settings.llm.baseUrl);
    setDefaultModel(settings.llm.defaultModel);
    setVisionModel(settings.llm.visionModel);
  }, [settings.llm.baseUrl, settings.llm.defaultModel, settings.llm.visionModel]);

  useEffect(() => {
    setCalendarDraft(settings.calendar ?? DEFAULT_CALENDAR_SETTINGS);
  }, [settings.calendar]);

  useEffect(() => {
    if (section === 'guard') {
      void useGuardStore.getState().loadListenerStatus();
    }
  }, [section]);

  useEffect(() => {
    setAutoSummarizeInput(String(guardSettings.autoSummarizeCount));
  }, [guardSettings.autoSummarizeCount]);

  useEffect(() => {
    setSttCloudBaseUrl(sttSettings.cloudBaseUrl);
    setSttCloudModel(sttSettings.cloudModel || 'whisper-1');
    setSttLanguage(sttSettings.language || 'zh');
  }, [sttSettings.cloudBaseUrl, sttSettings.cloudModel, sttSettings.language]);

  useEffect(() => {
    setSalaryInput(String(worklifeSettings.monthlySalary));
    setWoodenFishShortcutInput(worklifeSettings.woodenFishShortcut || 'Alt+Shift+M');
  }, [worklifeSettings.monthlySalary, worklifeSettings.woodenFishShortcut]);

  useEffect(() => {
    if (!companionFormOpen || !companionPreviewSinging || !companionDraftIdleDataUrl) {
      setCompanionPreviewMouthOpen(false);
      setCompanionPreviewEnergy(0);
      return;
    }
    let tick = 0;
    setCompanionPreviewMouthOpen(true);
    setCompanionPreviewEnergy(0.76);
    const timer = window.setInterval(() => {
      tick += 1;
      const open = tick % 2 === 0;
      setCompanionPreviewMouthOpen(open);
      setCompanionPreviewEnergy(open ? 0.84 : 0.42);
    }, 260);
    return () => {
      window.clearInterval(timer);
    };
  }, [companionFormOpen, companionPreviewSinging, companionDraftIdleDataUrl]);

  const showToast = (msg: string, isError = false) => {
    setToast({ msg, isError });
    window.setTimeout(() => {
      setToast((cur) => (cur?.msg === msg ? null : cur));
    }, 2600);
  };

  const scheduleDebounced = (key: string, fn: () => void, delayMs = 120) => {
    const prev = debounceTimersRef.current[key];
    if (prev !== undefined) {
      window.clearTimeout(prev);
    }
    debounceTimersRef.current[key] = window.setTimeout(() => {
      delete debounceTimersRef.current[key];
      fn();
    }, delayMs);
  };

  const handleTopOffsetChange = (val: number) => {
    setLocalTopOffset(val);
    scheduleDebounced('topOffset', () => {
      void updateSettings({ layout: { topOffsetPx: val } }).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err || '保存失败');
        showToast(`更新顶部间距失败：${msg}`, true);
      });
    });
  };

  const commitFullscreenWhitelist = () => {
    const next = fullscreenWhitelistInput
      .split(/[,，]/)
      .map((name) => name.trim())
      .filter(Boolean);
    const current = settings.layout.fullscreenWhitelist;
    if (next.length === current.length && next.every((name, i) => name === current[i])) {
      return;
    }
    void updateSettings({ layout: { fullscreenWhitelist: next } }).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err || '保存失败');
      showToast(`更新全屏白名单失败：${msg}`, true);
    });
  };

  const handleToggleAutostart = async (enabled: boolean) => {
    try {
      const applied = await invokeCommand(COMMANDS.AUTOSTART_SET, { enabled });
      await updateSettings({ launchAtStartup: applied });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '未知错误');
      showToast(`设置开机自启失败：${msg}`, true);
    }
  };

  const handleSaveCalendar = async () => {
    const next: CalendarSettings = {
      enabled: calendarDraft.enabled,
      icsUrl: calendarDraft.icsUrl.trim(),
      refreshMinutes: Math.min(
        120,
        Math.max(5, Math.round(calendarDraft.refreshMinutes || 15)),
      ),
    };
    try {
      await updateSettings({ calendar: next });
      setCalendarDraft(next);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '未知错误');
      showToast(`保存日程配置失败：${msg}`, true);
      return;
    }

    if (next.enabled && next.icsUrl) {
      try {
        await useCalendarStore.getState().refresh();
        showToast('已保存并刷新');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err || '未知错误');
        showToast(`日历刷新失败：${msg}`, true);
      }
    } else {
      useCalendarStore.getState().clear();
      showToast('日程已关闭');
    }
  };

  const handleFontSizeChange = (val: number) => {
    setLocalFontSize(val);
    scheduleDebounced('tpFontSize', () => {
      void updateSettings({ teleprompter: { fontSizePx: val } }).catch(() => {
        showToast('更新提词字号失败', true);
      });
    });
  };

  const handleOpacityChange = (val: number) => {
    setLocalOpacity(val);
    scheduleDebounced('tpOpacity', () => {
      void updateSettings({ teleprompter: { opacity: val } }).catch(() => {
        showToast('更新背景透明度失败', true);
      });
    });
  };

  const handleSpeedChange = (val: number) => {
    setLocalSpeed(val);
    scheduleDebounced('tpSpeed', () => {
      void updateSettings({ teleprompter: { scrollSpeed: val } }).catch(() => {
        showToast('更新滚屏速度失败', true);
      });
    });
  };

  const handleToggleCaptureExcluded = async (nextWant: boolean) => {
    try {
      const applied = await invokeCommand(COMMANDS.SET_CAPTURE_EXCLUDED, {
        excluded: nextWant,
      });
      if (nextWant && !applied) {
        await updateSettings({ teleprompter: { excludeFromCapture: false } });
        showToast('当前系统不支持防录屏，未能开启隐身保护', true);
        return;
      }
      const effective = nextWant ? Boolean(applied) : false;
      await updateSettings({ teleprompter: { excludeFromCapture: effective } });
      showToast(
        effective ? '已开启系统级防录屏隐身保护' : '已关闭防录屏隐身保护',
      );
    } catch {
      await updateSettings({ teleprompter: { excludeFromCapture: false } }).catch(() => {});
      showToast('当前系统不支持防录屏，切换失败', true);
    }
  };

  const handleSaveShortcuts = async () => {
    const qa = quickAskShortcutInput.trim();
    const tp = teleprompterShortcutInput.trim();
    if (!qa || !tp) {
      showToast('快捷键不能为空', true);
      return;
    }
    try {
      await updateSettings({
        quickAskShortcut: qa,
        teleprompterShortcut: tp,
      });
      showToast('全局快捷键已更新并即时注册生效');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '快捷键注册冲突');
      setQuickAskShortcutInput(settings.quickAskShortcut || 'Alt+Shift+Space');
      setTeleprompterShortcutInput(settings.teleprompterShortcut || 'Alt+Shift+T');
      showToast(`快捷键注册失败：${msg}`, true);
    }
  };

  const handleSaveTeleprompterScript = async () => {
    setSavingScript(true);
    try {
      await saveTpScript(scriptDraft, notesDraft);
      showToast('默认提词稿与背景知识库已保存同步');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '未知错误');
      showToast(`保存提词稿失败：${msg}`, true);
    } finally {
      setSavingScript(false);
    }
  };

  const resetCompanionForm = () => {
    setCompanionFormOpen(false);
    setCompanionEditingId(null);
    setCompanionDraftName('');
    setCompanionDraftIdleDataUrl('');
    setCompanionDraftSingOpenDataUrl('');
    setCompanionPreviewSinging(false);
    setCompanionPreviewMouthOpen(false);
    setCompanionPreviewEnergy(0);
  };

  const openCreateCompanionForm = () => {
    setCompanionEditingId(null);
    setCompanionDraftName('');
    setCompanionDraftIdleDataUrl('');
    setCompanionDraftSingOpenDataUrl('');
    setCompanionPreviewSinging(false);
    setCompanionPreviewMouthOpen(false);
    setCompanionPreviewEnergy(0);
    setCompanionFormOpen(true);
  };

  const openEditCompanionForm = (item: CustomCompanionItem) => {
    setCompanionEditingId(item.id);
    setCompanionDraftName(item.name);
    setCompanionDraftIdleDataUrl(item.idleImageDataUrl);
    setCompanionDraftSingOpenDataUrl(item.singOpenImageDataUrl ?? '');
    setCompanionPreviewSinging(false);
    setCompanionPreviewMouthOpen(false);
    setCompanionPreviewEnergy(0);
    setCompanionFormOpen(true);
  };

  const handleCompanionImageUpload = async (
    slot: 'idle' | 'singOpen',
    file?: File | null,
  ) => {
    if (!file) return;
    try {
      const dataUrl = await readCompanionImageAsDataUrl(file);
      if (slot === 'idle') {
        setCompanionDraftIdleDataUrl(dataUrl);
      } else {
        setCompanionDraftSingOpenDataUrl(dataUrl);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '图片校验失败');
      showToast(msg, true);
    }
  };

  const handleSaveCustomCompanion = async () => {
    const trimmedName = companionDraftName.trim();
    if (!trimmedName) {
      showToast('请输入自定义萌宠名称', true);
      return;
    }
    if (trimmedName.length > 32) {
      showToast('萌宠名称不能超过 32 个字', true);
      return;
    }
    if (!companionDraftIdleDataUrl) {
      showToast('请先上传「待机 / 闭嘴图」', true);
      return;
    }

    setCompanionSaving(true);
    try {
      const saved = await useCompanionStore.getState().saveCustomCompanion({
        ...(companionEditingId ? { id: companionEditingId } : {}),
        name: trimmedName,
        idleImageDataUrl: companionDraftIdleDataUrl,
        ...(companionDraftSingOpenDataUrl
          ? { singOpenImageDataUrl: companionDraftSingOpenDataUrl }
          : {}),
      });
      await updateSettings({ layout: { companionPreset: `custom:${saved.id}` } });
      showToast(
        companionEditingId
          ? `已更新并启用「${saved.name}」`
          : `已导入并切换搭子为「${saved.name}」`,
      );
      resetCompanionForm();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '保存失败');
      showToast(`保存自定义萌宠失败：${msg}`, true);
    } finally {
      setCompanionSaving(false);
    }
  };

  const handleDeleteCustomCompanion = async (item: CustomCompanionItem) => {
    setCompanionDeletingId(item.id);
    try {
      await useCompanionStore.getState().deleteCustomCompanion(item.id);
      if (companionEditingId === item.id) {
        resetCompanionForm();
      }
      if (settings.layout.companionPreset === `custom:${item.id}`) {
        await updateSettings({ layout: { companionPreset: 'cat' } }).catch(() => {});
      }
      showToast(`已删除自定义萌宠「${item.name}」`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '删除失败');
      showToast(`删除自定义萌宠失败：${msg}`, true);
    } finally {
      setCompanionDeletingId((cur) => (cur === item.id ? null : cur));
    }
  };

  const handleUpdateWorklife = async (patch: Partial<WorkLifeSettings>) => {
    const next: WorkLifeSettings = { ...worklifeSettings, ...patch };
    try {
      await updateSettings({ worklife: next });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '保存失败');
      showToast(`保存打工人护航设置失败：${msg}`, true);
    }
  };

  const commitWorklifeSalary = () => {
    const parsed = Number(salaryInput);
    const nextSalary = Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : worklifeSettings.monthlySalary;
    setSalaryInput(String(nextSalary));
    if (nextSalary !== worklifeSettings.monthlySalary) {
      void handleUpdateWorklife({ monthlySalary: nextSalary }).then(() => {
        showToast('月薪配置已更新（纯本地计算，绝不联网上传）');
      });
    }
  };

  const handleToggleWorkDay = (dayValue: number) => {
    const current = worklifeSettings.workDays ?? [1, 2, 3, 4, 5];
    // Normalize legacy 0 (JS Sunday) -> 7 (contract 1=Mon..7=Sun)
    const normalized = current.map((d) => (d === 0 ? 7 : d));
    const hasDay = normalized.includes(dayValue);
    const nextDays = hasDay
      ? normalized.filter((d) => d !== dayValue)
      : [...normalized, dayValue].sort((a, b) => a - b);
    void handleUpdateWorklife({ workDays: nextDays });
  };

  const handleSaveWoodenFishShortcut = async () => {
    const sc = woodenFishShortcutInput.trim();
    if (!sc) {
      showToast('木鱼快捷键不能为空', true);
      return;
    }
    try {
      await updateSettings({
        worklife: { ...worklifeSettings, woodenFishShortcut: sc },
      });
      showToast('木鱼全局快捷键已更新');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '快捷键注册冲突');
      setWoodenFishShortcutInput(worklifeSettings.woodenFishShortcut || 'Alt+Shift+M');
      showToast(`木鱼快捷键注册失败：${msg}`, true);
    }
  };

  const handleTestTapWoodenFish = async () => {
    if (worklifeSettings.woodenFishSound) {
      woodenFishAudio.playTap();
    }
    try {
      const res = await invokeCommand(COMMANDS.WORKLIFE_TAP_WOODEN_FISH);
      const cur = useSettingsStore.getState().settings;
      const wl = cur.worklife ?? DEFAULT_WORKLIFE_SETTINGS;
      useSettingsStore.getState().applyExternalSettings({
        ...cur,
        worklife: { ...wl, woodenFishCount: res.count },
      });
      showToast(`🪵 ${res.phrase}（累计功德 ${res.count}）`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '敲击失败');
      showToast(`试敲木鱼失败：${msg}`, true);
    }
  };

  const handleUpdateGuard = async (patch: Partial<GuardSettings>) => {
    const next: GuardSettings = { ...guardSettings, ...patch };
    try {
      await updateSettings({ guard: next });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '保存失败');
      showToast(`保存降噪门卫规则失败：${msg}`, true);
    }
  };

  const commitAutoSummarizeCount = () => {
    const parsed = Number(autoSummarizeInput);
    const next = Number.isFinite(parsed)
      ? Math.min(50, Math.max(1, Math.round(parsed)))
      : guardSettings.autoSummarizeCount;
    setAutoSummarizeInput(String(next));
    if (next !== guardSettings.autoSummarizeCount) {
      void handleUpdateGuard({ autoSummarizeCount: next });
    }
  };

  const handleAddUrgentKeyword = () => {
    const kw = keywordInput.trim();
    if (!kw) return;
    if (guardSettings.urgentKeywords.includes(kw)) {
      setKeywordInput('');
      return;
    }
    setKeywordInput('');
    void handleUpdateGuard({
      urgentKeywords: [...guardSettings.urgentKeywords, kw],
    });
  };

  const handleRemoveUrgentKeyword = (kw: string) => {
    void handleUpdateGuard({
      urgentKeywords: guardSettings.urgentKeywords.filter((k) => k !== kw),
    });
  };

  const handleAddMutedSource = () => {
    const src = mutedSourceInput.trim();
    if (!src) return;
    if (guardSettings.mutedSources.includes(src)) {
      setMutedSourceInput('');
      return;
    }
    setMutedSourceInput('');
    void handleUpdateGuard({
      mutedSources: [...guardSettings.mutedSources, src],
    });
  };

  const handleRemoveMutedSource = (src: string) => {
    void handleUpdateGuard({
      mutedSources: guardSettings.mutedSources.filter((s) => s !== src),
    });
  };

  const webhookCurlSnippet = `curl -X POST http://127.0.0.1:${mcpInfo?.port ?? settings.mcpPort}/webhook/message \\
  -H "Authorization: Bearer ${mcpInfo?.token ?? '<YOUR_LOCAL_TOKEN>'}" \\
  -H "Content-Type: application/json" \\
  -d '{"source":"微信","sender":"产品群","title":"紧急：线上登录接口超时","body":"请尽快排查网关 504 报错"}'`;

  const handleCopyWebhook = async () => {
    const ok = await copyToClipboard(webhookCurlSnippet);
    if (ok) {
      setCopiedWebhook(true);
      showToast('POST /webhook/message 接入模板已复制');
      window.setTimeout(() => setCopiedWebhook(false), 1800);
    }
  };

  const handleSaveLlm = async () => {
    try {
      await updateSettings({
        llm: {
          baseUrl: baseUrl.trim(),
          defaultModel: defaultModel.trim(),
          visionModel: visionModel.trim(),
        },
      });
      showToast('模型配置已保存并实时同步');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '未知错误');
      showToast(`保存模型配置失败：${msg}`, true);
    }
  };

  const handleSaveApiKey = async () => {
    if (!apiKeyInput.trim()) return;
    try {
      const saved = await setApiKey(apiKeyInput.trim());
      setApiKeyInput('');
      showToast(saved ? 'API Key 已安全加密存入系统钥匙串' : 'API Key 已清除');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '未知错误');
      showToast(`写入系统钥匙串失败：${msg}`, true);
    }
  };

  const handleClearApiKey = async () => {
    try {
      await setApiKey('');
      setApiKeyInput('');
      showToast('已从系统钥匙串移除 API Key');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '未知错误');
      showToast(`移除系统钥匙串密钥失败：${msg}`, true);
    }
  };

  const handleCopyMcp = async () => {
    if (!mcpInfo?.configSnippet) return;
    const ok = await copyToClipboard(mcpInfo.configSnippet);
    if (ok) {
      setCopiedMcp(true);
      showToast('MCP JSON 配置已复制到剪贴板');
      window.setTimeout(() => setCopiedMcp(false), 1800);
    }
  };

  const handleUpdateSttMode = async (mode: SttMode) => {
    try {
      await updateSettings({ stt: { mode } });
      showToast(mode === 'local' ? '默认转写已切换为本地离线模型' : '默认转写已切换为云端 Whisper API');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '保存失败');
      showToast(`切换转写模式失败：${msg}`, true);
    }
  };

  const handleUpdateSttAudioSource = async (audioSource: MeetingAudioSource) => {
    try {
      await updateSettings({ stt: { audioSource } });
      showToast(
        audioSource === 'system_and_mic'
          ? '默认录音来源：系统声音 + 麦克风'
          : '默认录音来源：仅麦克风',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '保存失败');
      showToast(`切换录音来源失败：${msg}`, true);
    }
  };

  const handleSaveSttCloudConfig = async () => {
    try {
      await updateSettings({
        stt: {
          cloudBaseUrl: sttCloudBaseUrl.trim(),
          cloudModel: sttCloudModel.trim() || 'whisper-1',
          language: sttLanguage.trim() || 'zh',
        },
      });
      showToast('云端 STT 转写配置已保存');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '保存失败');
      showToast(`保存 STT 配置失败：${msg}`, true);
    }
  };

  const handleSaveSttApiKey = async () => {
    if (!sttApiKeyInput.trim()) return;
    try {
      const saved = await setSttApiKey(sttApiKeyInput.trim());
      setSttApiKeyInput('');
      showToast(saved ? 'STT 独立 API Key 已加密存入系统钥匙串' : '已清除 STT 独立 API Key');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '保存失败');
      showToast(`保存 STT API Key 失败：${msg}`, true);
    }
  };

  const handleClearSttApiKey = async () => {
    try {
      await setSttApiKey('');
      setSttApiKeyInput('');
      showToast('已清除 STT 独立密钥（将自动复用上方 LLM API Key）');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '清除失败');
      showToast(`清除 STT API Key 失败：${msg}`, true);
    }
  };

  const handleSelectOfflineModel = async (modelId: OfflineSttModelId) => {
    if (modelId === selectedOfflineModelId || offlineModel?.downloading) return;
    try {
      await updateSettings({ stt: { localModelId: modelId } });
      await loadOfflineModelStatus();
      const meta = getOfflineSttModelMeta(modelId);
      showToast(`已切换离线模型为 ${meta.label}（~${meta.sizeMb}MB）`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '切换失败');
      showToast(`切换离线模型失败：${msg}`, true);
    }
  };

  const handleDownloadOfflineModel = async () => {
    try {
      await downloadOfflineModel();
      showToast(
        `已开始下载 ${selectedOfflineModelMeta.label} 离线语音模型（~${selectedOfflineModelMeta.sizeMb}MB）`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '下载启动失败');
      showToast(`启动离线模型下载失败：${msg}`, true);
    }
  };

  const handleDeleteOfflineModel = async () => {
    try {
      await deleteOfflineModel();
      showToast('已删除本地离线语音模型并释放磁盘空间');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '删除失败');
      showToast(`删除离线模型失败：${msg}`, true);
    }
  };

  const handleCheckUpdate = async () => {
    const res = await checkForUpdates({ silent: false });
    if (!res) {
      showToast(useUpdaterStore.getState().error || '检查更新失败，请稍后重试', true);
    } else if (res.hasUpdate) {
      showToast(`发现新版本 v${res.latestVersion}，可一键自动安装`);
    } else {
      showToast(`当前 v${res.currentVersion} 已是最新版本`);
    }
  };

  const handleInstallUpdate = async () => {
    try {
      await installUpdate();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '更新失败');
      showToast(`自动更新失败：${msg}`, true);
    }
  };

  // ============================================================================
  // Demo Sandbox Triggers
  // ============================================================================

  const triggerDemoMedia = async (trackIndex = 0) => {
    const tracks: MediaSnapshot[] = [
      {
        appName: 'Spotify',
        title: 'Midnight Signal',
        artist: 'Tycho · Ambient Sessions',
        album: 'Obsidian Horizon',
        coverBase64: DEMO_COVER_SVG,
        accentHex: '#38BDF8',
        isPlaying: true,
        positionSec: 48,
        durationSec: 236,
        lyricLine: 'Quietly floating at the edge of light, every signal stays in place.',
      },
      {
        appName: '网易云音乐',
        title: '夜航星 (Night Voyager)',
        artist: '不才 / 三体宇宙原声',
        album: '我的三体之章北海传',
        coverBase64: DEMO_COVER_SVG,
        accentHex: '#F59E0B',
        isPlaying: true,
        positionSec: 72,
        durationSec: 268,
        lyricLine: '我的梦境，生于深海与星辰之间。',
      },
    ];
    const picked = tracks[trackIndex % tracks.length];
    setMockMediaState(picked);
    await emitBridgeEvent(EVENTS.MEDIA_UPDATED, picked);
    showToast(`已推送模拟曲目：${picked.title}`);
  };

  const stopDemoMedia = async () => {
    setMockMediaState(null);
    await emitBridgeEvent(EVENTS.MEDIA_UPDATED, null);
    showToast('已停止模拟媒体');
  };

  const triggerDemoAgentFlow = async () => {
    if (agentDemoTimerRef.current !== null) {
      window.clearInterval(agentDemoTimerRef.current);
      agentDemoTimerRef.current = null;
    }
    const taskId = `demo_agent_${Date.now()}`;
    const steps: Array<Partial<AgentTaskState>> = [
      {
        stage: 'thinking',
        progress: 18,
        detail: '正在分析 TypeScript 架构契约与依赖图谱...',
        tokensUsed: 1840,
      },
      {
        stage: 'running_tool',
        progress: 46,
        detail: '执行 read_file -> src/stores/island-store.ts',
        tokensUsed: 4620,
      },
      {
        stage: 'running_tool',
        progress: 78,
        detail: '运行 pnpm exec tsc --noEmit 零错误校验...',
        tokensUsed: 8910,
      },
      {
        stage: 'done',
        progress: 100,
        detail: '重构完成，全部模块构建验证通过',
        tokensUsed: 11420,
      },
    ];

    let idx = 0;
    const pushStep = async () => {
      const s = steps[idx];
      const payload: AgentTaskState = {
        taskId,
        source: 'claude-code',
        title: '重构灵动岛五态仲裁引擎',
        stage: s.stage ?? 'thinking',
        progress: s.progress,
        detail: s.detail,
        tokensUsed: s.tokensUsed,
        updatedAt: Date.now(),
      };
      upsertMockAgentTask(payload);
      await emitBridgeEvent(EVENTS.AGENT_TASK_UPDATED, payload);
      idx += 1;
      if (idx >= steps.length && agentDemoTimerRef.current !== null) {
        window.clearInterval(agentDemoTimerRef.current);
        agentDemoTimerRef.current = null;
      }
    };

    await pushStep();
    agentDemoTimerRef.current = window.setInterval(() => {
      void pushStep();
    }, 1800);
    showToast('已推入模拟 Agent 任务流（搭子自动戴上安全帽搬砖）');
  };

  const triggerDemoApproval = async () => {
    const now = Date.now();
    await emitBridgeEvent(EVENTS.AGENT_APPROVAL_REQUESTED, {
      requestId: `apr_${now}`,
      taskId: 'demo_agent_critical',
      source: 'claude-code',
      risk: 'high',
      actionTitle: '执行高危清理命令 rm -rf ./dist && git push --force',
      payloadPreview:
        'cwd: E:\\ldd\\island-ai\ncommand: rm -rf ./dist && git push --force origin main\nimpact: 将覆盖远端 main 分支最近 3 次提交',
      timeoutSec: 60,
      createdAt: now,
    });
    showToast('已触发 P0 红色安全审批闸门（支持 Esc 拒绝 / Enter 批准）');
  };

  const triggerDemoDragWake = async (active: boolean) => {
    await emitBridgeEvent(EVENTS.DRAG_WAKE, {
      active,
      cursorX: active ? 460 : 410,
    });
    showToast(active ? '已唤醒 DRAG_MORPH 磁吸吞吐态' : '已退出磁吸吞吐态');
  };

  const triggerDemoMagicDrop = async () => {
    if (isTauriRuntime()) {
      await emitBridgeEvent(EVENTS.NATIVE_DROP, {
        paths: [],
        text: '总的来说，我们的跨平台桌面灵动岛产品通过整合AI能力，不仅极大地提升了用户的日常工作效率，而且还实现了非常出色的交互体验，赋能每一个数字工作流。',
        zone: 'magic',
        skillId: 'builtin.text.polish',
      });
      showToast('已投入真实文本到 Magic Slot（去 AI 味润色）');
      return;
    }
    await emitBridgeEvent(EVENTS.NATIVE_DROP, {
      paths: ['E:\\Design\\obsidian_watch_macro.png'],
      zone: 'magic',
      skillId: 'builtin.image.luxury-prompt',
    });
    showToast('已模拟图片投入 Magic Slot（反推高奢提示词）');
  };

  const triggerDemoShelfDrop = async () => {
    if (isTauriRuntime()) {
      await emitBridgeEvent(EVENTS.NATIVE_DROP, {
        paths: [],
        text: 'IslandAI v1.0 联调纪要：降噪门卫、自定义 Skill 工坊与今日战报全链路已贯通。',
        zone: 'shelf',
      });
      showToast('已写入真实文本卡片至 AirShelf 暂存架');
      return;
    }
    await emitBridgeEvent(EVENTS.NATIVE_DROP, {
      paths: ['E:\\Reports\\Q4_AI_Traffic_Insights.csv'],
      zone: 'shelf',
    });
    showToast('已模拟文件收纳至 AirShelf 暂存架');
  };

  const triggerDemoTeleprompter = async () => {
    await emitBridgeEvent(EVENTS.TELEPROMPTER_TOGGLE_REQUESTED, {
      source: 'tray',
    });
    showToast('已切换摄像头正下方「防录屏隐形 AI 提词器」');
  };

  const triggerDemoMeetingPrompt = async () => {
    if (meetingDemoTimerRef.current !== null) {
      window.clearTimeout(meetingDemoTimerRef.current);
      meetingDemoTimerRef.current = null;
    }
    const off = { cameraActive: false, micActive: false };
    const on = { cameraActive: true, micActive: true, activeApp: '腾讯会议' };
    setMockAvState(off);
    await emitBridgeEvent(EVENTS.DEVICE_AV_CHANGED, off);
    meetingDemoTimerRef.current = window.setTimeout(() => {
      meetingDemoTimerRef.current = null;
      setMockAvState(on);
      void emitBridgeEvent(EVENTS.DEVICE_AV_CHANGED, on);
    }, 60);
    showToast('已模拟「腾讯会议」开启麦/摄，主岛已浮现隐形提词器建议气泡');
  };

  const triggerDemoFlow = async () => {
    await emitBridgeEvent(EVENTS.COMPANION_ACTIVITY, {
      level: 'flow',
      continuousActiveMins: 28,
      hydrateSuggested: false,
      updatedAt: Date.now(),
    });
    showToast('已切换赛博搭子为「心流狂敲键盘 (Flow)」状态');
  };

  const triggerDemoHydrate = async () => {
    await emitBridgeEvent(EVENTS.COMPANION_ACTIVITY, {
      level: 'active',
      continuousActiveMins: 62,
      hydrateSuggested: true,
      updatedAt: Date.now(),
    });
    showToast('已触发久坐 62 分钟端水杯提醒（点主岛搭子可打卡喝水）');
  };

  const triggerDemoPet = async () => {
    await triggerCompanionPetBroadcast();
    showToast('已隔空摸头！看看主岛搭子的俏皮冒泡反应');
  };

  const triggerDemoQuickAsk = async () => {
    await emitBridgeEvent(EVENTS.QUICK_ASK_TOGGLE_REQUESTED, {
      source: 'tray',
      includeClipboard: true,
    });
    showToast('已呼出全局 AI 闪念浮窗（自动聚焦，Esc 可关闭）');
  };

  const triggerDemoSwitchContext = async () => {
    const presets: ForegroundContext[] = [
      { appName: 'VS Code', title: 'IslandApp.tsx — island-ai', category: 'code' },
      { appName: 'Figma', title: 'IslandAI Design System', category: 'design' },
      { appName: '微信', title: '产品核心群', category: 'chat' },
      { appName: 'Notion', title: 'Q4 架构评审纪要', category: 'docs' },
    ];
    const nextIdx = (demoContextIndex + 1) % presets.length;
    setDemoContextIndex(nextIdx);
    const chosen = presets[nextIdx];
    setMockForegroundContext(chosen);
    await emitBridgeEvent(EVENTS.CONTEXT_CHANGED, chosen);
    showToast(`已切换模拟前台上下文：${chosen.appName} (${chosen.category})`);
  };

  const triggerDemoClipboardColor = async () => {
    const palette = ['#38BDF8', '#10B981', '#F59E0B', '#F43F5E', '#E4E4E7'];
    const hex = palette[Math.floor(Math.random() * palette.length)];
    if (isTauriRuntime()) {
      const ok = await copyToClipboard(hex);
      showToast(
        ok
          ? `已写入系统剪贴板色值 ${hex}（后端监听将自动识别入库）`
          : `写入系统剪贴板失败`,
        !ok,
      );
      return;
    }
    const item = {
      id: `clip_demo_${Date.now()}`,
      kind: 'color' as const,
      preview: hex,
      fullText: hex,
      pinned: false,
      createdAt: Date.now(),
    };
    pushMockClipboardItem(item);
    await emitBridgeEvent(EVENTS.CLIPBOARD_UPDATED, item);
    showToast(`已写入新剪贴板色值 ${hex}（展开剪贴板面板可见）`);
  };

  const triggerDemoFoldedMessages = async () => {
    const samples = [
      {
        source: '微信',
        sender: '摸鱼拼奶茶群',
        title: '下午三点瑞幸拼单最后 2 分钟！',
        body: '生椰拿铁半糖去冰有人一起吗？凑满减免配送费～',
      },
      {
        source: '飞书',
        sender: '行政通知',
        title: '本周五下午茶水果清单公示',
        body: '阳光玫瑰、车厘子与气泡水将于 15:30 放至茶水间。',
      },
      {
        source: '钉钉',
        sender: '营销活动助手',
        title: '云厂商双十二算力券限时领',
        body: '老用户续费立减，点击查看年度账单与积分兑换。',
      },
    ];
    try {
      for (const sample of samples) {
        await invokeCommand(COMMANDS.GUARD_INGEST_MESSAGE, sample);
      }
      showToast('已投喂 3 条水群杂讯至折叠信箱（主岛空闲态微盾牌可见）');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '投喂失败');
      showToast(`投喂折叠消息失败：${msg}`, true);
    }
  };

  const triggerDemoUrgentGuardAlert = async () => {
    try {
      await invokeCommand(COMMANDS.GUARD_INGEST_MESSAGE, {
        source: '飞书',
        sender: '老板 · 技术负责人',
        title: '紧急：线上故障告警 — 支付网关 P0 超时',
        body: '核心接口错误率飙升至 12%，请立刻查看日志并在群里同步定位进展！',
      });
      showToast('已触发 P4 紧急透传横幅（命中关键词：紧急 / 线上故障 / 老板）');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '触发失败');
      showToast(`触发紧急告警失败：${msg}`, true);
    }
  };

  const triggerDemoLowBatteryHud = async () => {
    await emitBridgeEvent(EVENTS.HUD_TRIGGERED, {
      kind: 'battery',
      value: 15,
      label: '低电量提醒',
    });
  };

  const triggerDemoNotify = async () => {
    await emitBridgeEvent(EVENTS.ISLAND_NOTIFY, {
      id: `demo_notify_${Date.now()}`,
      title: 'Agent 已交付新成品',
      body: 'Q4_洞察摘要.md 已自动收纳至 AirShelf',
      tone: 'good',
      createdAt: Date.now(),
    });
  };

  const triggerDemoHud = async () => {
    await emitBridgeEvent(EVENTS.HUD_TRIGGERED, {
      kind: 'volume',
      value: 74,
      label: '扬声器',
    });
  };

  const handleResetDemo = async () => {
    if (agentDemoTimerRef.current !== null) {
      window.clearInterval(agentDemoTimerRef.current);
      agentDemoTimerRef.current = null;
    }
    if (meetingDemoTimerRef.current !== null) {
      window.clearTimeout(meetingDemoTimerRef.current);
      meetingDemoTimerRef.current = null;
    }
    setMockMediaState(null);
    setMockAvState({ cameraActive: false, micActive: false });
    await triggerDemoResetBroadcast();
    await emitBridgeEvent(EVENTS.MEDIA_UPDATED, null);
    await emitBridgeEvent(EVENTS.DRAG_WAKE, { active: false, cursorX: 410 });
    await emitBridgeEvent(EVENTS.DEVICE_AV_CHANGED, {
      cameraActive: false,
      micActive: false,
    });
    await emitBridgeEvent(EVENTS.COMPANION_ACTIVITY, {
      level: 'idle',
      continuousActiveMins: 0,
      hydrateSuggested: false,
      updatedAt: Date.now(),
    });
    showToast('已重置全部演示状态（含提词器、告警横幅、番茄钟与白噪音）');
  };

  const navItems: Array<{
    id: SettingsSection;
    label: string;
    desc: string;
    icon: typeof LayoutPanelTop;
  }> = [
    { id: 'general', label: '常规与快捷键', desc: '位置、歌词与组合键', icon: LayoutPanelTop },
    { id: 'teleprompter', label: '提词器与搭子', desc: '防录屏提词 & 伴侣', icon: ScrollText },
    { id: 'calendar', label: '日程与专注', desc: 'ICS 日程 & 打工人护航', icon: CalendarClock },
    { id: 'studio', label: 'Skill 工坊与战报', desc: '自定义配方 & 算力图', icon: WandSparkles },
    { id: 'guard', label: '消息降噪门卫', desc: '心流过滤 & Webhook', icon: Shield },
    { id: 'ai_mcp', label: 'BYOK 与 MCP', desc: '模型密钥 & Agent 桥', icon: KeyRound },
    { id: 'sandbox', label: '演示沙盒', desc: '全版本一键联调验收', icon: FlaskConical },
  ];

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#0B0C0E] text-zinc-100">
      {/* Left 6-Item Sidebar */}
      <aside className="flex w-[228px] shrink-0 flex-col justify-between border-r border-white/[0.07] bg-[#090A0C] p-4">
        <div>
          <div className="mb-5 flex items-center gap-2.5 px-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-zinc-900 ring-1 ring-white/12">
              <CompanionSprite
                preset={settings.layout.companionPreset === 'none' ? 'orb' : settings.layout.companionPreset}
                mood="idle"
                size="sm"
                customCompanions={customCompanions}
              />
            </div>
            <div>
              <h1 className="text-[14px] font-semibold tracking-[-0.015em] text-zinc-50">
                IslandAI
              </h1>
              <p className="font-mono-num text-[10px] text-zinc-500">
                v{updaterInfo?.currentVersion ?? '1.1.0'} · {isTauriRuntime() ? 'Native' : 'Preview'}
              </p>
            </div>
          </div>

          <nav className="space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left transition ${
                    active
                      ? 'bg-white/[0.09] text-zinc-50 ring-1 ring-white/[0.09]'
                      : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                  }`}
                >
                  <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-zinc-100' : 'text-zinc-500'}`} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[12.5px] font-medium leading-tight">{item.label}</span>
                      {item.id === 'general' && updaterInfo?.hasUpdate && (
                        <span className="h-2 w-2 shrink-0 rounded-full bg-red-500" />
                      )}
                    </div>
                    <div className="mt-0.5 truncate text-[10px] text-zinc-500">{item.desc}</div>
                  </div>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="rounded-xl bg-white/[0.03] px-3 py-2.5 ring-1 ring-white/[0.06]">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-zinc-400">MCP & Webhook</span>
            <span className="inline-flex items-center gap-1 font-mono-num text-[10.5px] text-emerald-400">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              :{mcpInfo?.port ?? settings.mcpPort}
            </span>
          </div>
          <p className="mt-1 text-[10px] leading-relaxed text-zinc-500">
            仅绑定 127.0.0.1 回环地址，凭随机 Bearer Token 鉴权。
          </p>
        </div>
      </aside>

      {/* Right Content Area */}
      <main className="island-scroll relative flex-1 overflow-y-auto px-8 py-7">
        {/* Toast feedback */}
        {toast && (
          <div
            className={`fixed right-6 top-5 z-50 flex items-center gap-2 rounded-xl px-3.5 py-2 text-[12px] font-medium shadow-xl ring-1 ${
              toast.isError
                ? 'bg-red-950/95 text-red-100 ring-red-400/35'
                : 'bg-zinc-900/95 text-zinc-100 ring-white/15'
            }`}
          >
            {toast.isError ? (
              <AlertCircle className="h-3.5 w-3.5 text-red-400" />
            ) : (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            )}
            <span>{toast.msg}</span>
          </div>
        )}

        {/* Section 1: General & Hotkeys */}
        {section === 'general' && (
          <div className="mx-auto max-w-[620px] space-y-5">
            <div>
              <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-zinc-50">
                常规与快捷键
              </h2>
              <p className="mt-1 text-[12.5px] text-zinc-400">
                调整灵动岛的物理停靠位置、贴底歌词、全屏避让与全局热键，所有改动即时生效。
              </p>
            </div>

            <div className="divide-y divide-white/[0.06] rounded-2xl bg-[#121317] ring-1 ring-white/[0.08]">
              <div className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-[13px] font-medium text-zinc-100">停靠边缘与位置</div>
                    <div className="mt-0.5 text-[11.5px] text-zinc-400">
                      按住灵动岛胶囊拖动可直接换边与滑动停靠，左右两侧自动变形为 42px 贴边竖胶囊
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void (async () => {
                        try {
                          const updated = await invokeCommand(COMMANDS.RESET_ISLAND_POSITION);
                          applyExternalSettings(updated);
                          showToast('已复位到顶部居中');
                        } catch (err) {
                          const msg = err instanceof Error ? err.message : String(err || '复位失败');
                          showToast(`复位位置失败：${msg}`, true);
                        }
                      })();
                    }}
                    className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-white/[0.06] px-2.5 py-1.5 text-[11.5px] font-medium text-zinc-200 ring-1 ring-white/[0.09] transition hover:bg-white/[0.12]"
                  >
                    <RotateCcw className="h-3.5 w-3.5 text-zinc-300" />
                    <span>一键复位顶部居中</span>
                  </button>
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'top', label: '顶部（横向胶囊）' },
                      { id: 'left', label: '左侧（贴边竖胶囊）' },
                      { id: 'right', label: '右侧（贴边竖胶囊）' },
                    ] as Array<{ id: DockEdge; label: string }>
                  ).map((opt) => {
                    const active = (settings.layout.dockEdge ?? 'top') === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          void (async () => {
                            try {
                              await updateSettings({ layout: { dockEdge: opt.id } });
                            } catch (err) {
                              const msg =
                                err instanceof Error ? err.message : String(err || '切换失败');
                              showToast(`切换停靠边缘失败：${msg}`, true);
                            }
                          })();
                        }}
                        className={`cursor-pointer rounded-xl px-3 py-2 text-[12px] font-medium transition ${
                          active
                            ? 'bg-zinc-100 text-zinc-950 shadow-sm'
                            : 'bg-white/[0.04] text-zinc-300 ring-1 ring-white/[0.07] hover:bg-white/[0.09]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 p-4">
                <div>
                  <div className="text-[13px] font-medium text-zinc-100">侧边空闲自动缩窄</div>
                  <div className="mt-0.5 text-[11.5px] text-zinc-400">
                    停靠在左/右边缘且无交互 3 秒后缩为 10px 状态微光条，鼠标移近边缘自动滑出
                  </div>
                </div>
                <ToggleSwitch
                  checked={Boolean(settings.layout.sideAutoRetract)}
                  onChange={(v) => {
                    void (async () => {
                      try {
                        await updateSettings({ layout: { sideAutoRetract: v } });
                      } catch (err) {
                        const msg = err instanceof Error ? err.message : String(err || '保存失败');
                        showToast(`更新侧边自动缩窄失败：${msg}`, true);
                      }
                    })();
                  }}
                />
              </div>

              <div className="p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-[13px] font-medium text-zinc-100">顶部悬浮间距</div>
                    <div className="mt-0.5 text-[11.5px] text-zinc-400">
                      仅顶部停靠生效：设为 0px 紧贴屏幕顶部边缘，默认 6px 呈现轻盈悬浮感
                    </div>
                  </div>
                  <span className="font-mono-num rounded-lg bg-white/[0.06] px-2.5 py-1 text-[12px] font-medium text-zinc-100 ring-1 ring-white/[0.08]">
                    {localTopOffset} px
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={24}
                  step={1}
                  value={localTopOffset}
                  onChange={(e) => handleTopOffsetChange(Number(e.target.value))}
                  className="mt-3 h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/15 accent-zinc-100"
                />
              </div>

              <div className="flex items-center justify-between gap-4 p-4">
                <div>
                  <div className="text-[13px] font-medium text-zinc-100">静默态显示贴底歌词</div>
                  <div className="mt-0.5 text-[11.5px] text-zinc-400">
                    在灵动岛正下方轻浮展示单行当前歌词，完全不拦截鼠标点击
                  </div>
                </div>
                <ToggleSwitch
                  checked={settings.layout.showLyrics}
                  onChange={(v) => {
                    void (async () => {
                      try {
                        await updateSettings({ layout: { showLyrics: v } });
                      } catch (err) {
                        const msg = err instanceof Error ? err.message : String(err || '保存失败');
                        showToast(`更新贴底歌词显示失败：${msg}`, true);
                      }
                    })();
                  }}
                />
              </div>

              <div className="flex items-center justify-between gap-4 p-4">
                <div>
                  <div className="text-[13px] font-medium text-zinc-100">点击展开灵动岛</div>
                  <div className="mt-0.5 text-[11.5px] text-zinc-400">
                    开启后需点击顶部胶囊才展开面板，鼠标经过不再自动弹出；关闭可恢复悬停展开
                  </div>
                </div>
                <ToggleSwitch
                  checked={settings.layout.clickToExpand !== false}
                  onChange={(v) => {
                    void (async () => {
                      try {
                        await updateSettings({ layout: { clickToExpand: v } });
                      } catch (err) {
                        const msg = err instanceof Error ? err.message : String(err || '保存失败');
                        showToast(`更新展开方式失败：${msg}`, true);
                      }
                    })();
                  }}
                />
              </div>

              <div className="flex items-center justify-between gap-4 p-4">
                <div>
                  <div className="text-[13px] font-medium text-zinc-100">全屏游戏 / 视频自动隐藏</div>
                  <div className="mt-0.5 text-[11.5px] text-zinc-400">
                    检测到全屏影音或游戏时自动隐身，白名单内的 IDE 仍可保留
                  </div>
                </div>
                <ToggleSwitch
                  checked={settings.layout.autoHideInFullscreen}
                  onChange={(v) => void updateSettings({ layout: { autoHideInFullscreen: v } })}
                />
              </div>

              <div className="flex items-center justify-between gap-4 p-4">
                <div>
                  <div className="text-[13px] font-medium text-zinc-100">登录系统时自动启动</div>
                  <div className="mt-0.5 text-[11.5px] text-zinc-400">
                    静默常驻顶部与系统托盘，开机即用
                  </div>
                </div>
                <ToggleSwitch
                  checked={settings.launchAtStartup}
                  onChange={(v) => void handleToggleAutostart(v)}
                />
              </div>

              <div className="p-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[13px] font-medium text-zinc-100">全屏白名单</div>
                    <div className="mt-0.5 text-[11.5px] text-zinc-400">
                      逗号分隔的进程名，命中时即使全屏也不隐藏灵动岛
                    </div>
                  </div>
                  <span className="font-mono-num shrink-0 text-[10.5px] text-zinc-500">
                    {settings.layout.fullscreenWhitelist.length} 项
                  </span>
                </div>
                <input
                  type="text"
                  value={fullscreenWhitelistInput}
                  onChange={(e) => setFullscreenWhitelistInput(e.target.value)}
                  onBlur={commitFullscreenWhitelist}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                  }}
                  placeholder="Code.exe, Cursor.exe, WindowsTerminal.exe"
                  className="mt-3 w-full rounded-xl bg-black/50 px-3 py-2 font-mono-num text-[12px] text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                />
              </div>

              <div className="flex items-center justify-between gap-4 p-4">
                <div className="flex items-start gap-2.5">
                  <EyeOff className="mt-0.5 h-4 w-4 shrink-0 text-zinc-400" />
                  <div>
                    <div className="text-[13px] font-medium text-zinc-100">
                      防录屏 / 防共享屏幕隐身保护
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-zinc-400">
                      调用系统级窗口防捕获标记，会议共享屏幕时他人不可见灵动岛
                    </div>
                  </div>
                </div>
                <ToggleSwitch
                  checked={settings.teleprompter.excludeFromCapture}
                  onChange={(v) => void handleToggleCaptureExcluded(v)}
                />
              </div>
            </div>

            {/* Global Hotkeys Card */}
            <div className="space-y-4 rounded-2xl bg-[#121317] p-5 ring-1 ring-white/[0.08]">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Keyboard className="h-4 w-4 text-zinc-300" />
                  <span className="text-[13.5px] font-semibold text-zinc-100">
                    全局快捷键
                  </span>
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveShortcuts()}
                  className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl bg-zinc-100 px-3.5 py-1.5 text-[11.5px] font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
                >
                  应用快捷键
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-[11.5px] font-medium text-zinc-400">
                    全局 AI 闪念入口
                  </label>
                  <input
                    type="text"
                    value={quickAskShortcutInput}
                    onChange={(e) => setQuickAskShortcutInput(e.target.value)}
                    placeholder="Alt+Shift+Space"
                    className="w-full rounded-xl bg-black/50 px-3 py-2 font-mono-num text-[12px] text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-[11.5px] font-medium text-zinc-400">
                    防录屏隐形提词器开关
                  </label>
                  <input
                    type="text"
                    value={teleprompterShortcutInput}
                    onChange={(e) => setTeleprompterShortcutInput(e.target.value)}
                    placeholder="Alt+Shift+T"
                    className="w-full rounded-xl bg-black/50 px-3 py-2 font-mono-num text-[12px] text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                  />
                </div>
              </div>
              <p className="text-[11px] text-zinc-500">
                支持标准 Tauri 组合键格式（如 Alt+Shift+Space、Ctrl+Alt+T）。若与其他软件冲突会自动提示并保留原绑定。
              </p>
            </div>

            {/* Software Auto-Updater Card (GitHub One-Click Update) */}
            <div className="space-y-4 rounded-2xl bg-[#121317] p-5 ring-1 ring-white/[0.08]">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white/[0.06] ring-1 ring-white/[0.08]">
                    <Download className="h-4 w-4 text-sky-300" />
                  </span>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13.5px] font-semibold text-zinc-100">
                        软件更新（GitHub 一键更新）
                      </span>
                      <span className="font-mono-num shrink-0 whitespace-nowrap rounded-full bg-white/[0.06] px-2 py-0.5 text-[10.5px] text-zinc-300 ring-1 ring-white/[0.08]">
                        当前 v{updaterInfo?.currentVersion ?? '1.1.0'}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11.5px] text-zinc-400">
                      自动检查 GitHub Releases，支持安装包校验与一键静默升级重启
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={updaterChecking || updaterInstalling}
                  onClick={() => void handleCheckUpdate()}
                  className="flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl bg-white/[0.08] px-3 py-1.5 text-[11.5px] font-medium text-zinc-100 ring-1 ring-white/10 transition hover:bg-white/[0.15] disabled:opacity-45"
                >
                  <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${updaterChecking ? 'animate-spin' : ''}`} />
                  <span>{updaterChecking ? '检查中...' : '检查更新'}</span>
                </button>
              </div>

              {/* Up-to-date indicator */}
              {!updaterChecking &&
                ((updaterInfo && !updaterInfo.hasUpdate) ||
                  updaterProgress.status === 'up_to_date') && (
                  <div className="flex items-center gap-2 rounded-xl bg-emerald-500/[0.08] px-3.5 py-2.5 text-[12px] font-medium text-emerald-300 ring-1 ring-emerald-400/25">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>当前已是最新版本（v{updaterInfo?.currentVersion ?? '1.1.0'}）</span>
                  </div>
                )}

              {/* New update available */}
              {updaterInfo?.hasUpdate && (
                <div className="space-y-3 rounded-xl bg-sky-500/[0.06] p-4 ring-1 ring-sky-400/25">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-sky-400/20 px-2.5 py-0.5 font-mono-num text-[11px] font-semibold text-sky-200 ring-1 ring-sky-400/35">
                        新版本 v{updaterInfo.latestVersion}
                      </span>
                      <span className="text-[12.5px] font-semibold text-zinc-100">
                        {updaterInfo.releaseName || `IslandAI v${updaterInfo.latestVersion}`}
                      </span>
                    </div>
                    {updaterInfo.publishedAt && (
                      <span className="font-mono-num text-[10.5px] text-zinc-400">
                        {new Date(updaterInfo.publishedAt).toLocaleDateString('zh-CN')}
                      </span>
                    )}
                  </div>

                  {updaterInfo.releaseNotes && (
                    <div className="island-scroll max-h-[160px] overflow-y-auto rounded-xl bg-black/40 p-3 ring-1 ring-white/[0.06]">
                      <MarkdownContent content={updaterInfo.releaseNotes} compact />
                    </div>
                  )}

                  {updaterInfo.assetName && (
                    <div className="flex items-center justify-between text-[11px] text-zinc-400">
                      <span className="font-mono-num truncate">{updaterInfo.assetName}</span>
                      {typeof updaterInfo.assetSizeBytes === 'number' &&
                        updaterInfo.assetSizeBytes > 0 && (
                          <span className="font-mono-num shrink-0">
                            {formatBytes(updaterInfo.assetSizeBytes)}
                          </span>
                        )}
                    </div>
                  )}

                  {/* Active Download / Verify / Install Progress */}
                  {(updaterProgress.status === 'downloading' ||
                    updaterProgress.status === 'verifying' ||
                    updaterProgress.status === 'installing') && (
                    <div className="space-y-1.5 rounded-xl bg-black/45 p-3 ring-1 ring-white/[0.07]">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="flex items-center gap-1.5 font-medium text-sky-200">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>
                            {updaterProgress.message ||
                              (updaterProgress.status === 'verifying'
                                ? '正在进行 SHA-256 完整性校验...'
                                : updaterProgress.status === 'installing'
                                  ? '正在启动安装程序并重启...'
                                  : '正在下载更新安装包...')}
                          </span>
                        </span>
                        <span className="font-mono-num text-zinc-300">
                          {Math.round(updaterProgress.progress)}%
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                        <div
                          className="h-full rounded-full bg-sky-400 transition-all duration-200"
                          style={{
                            width: `${Math.max(3, Math.min(100, updaterProgress.progress))}%`,
                          }}
                        />
                      </div>
                      {updaterProgress.totalBytes > 0 && (
                        <div className="font-mono-num text-right text-[10px] text-zinc-400">
                          {formatBytes(updaterProgress.downloadedBytes)} /{' '}
                          {formatBytes(updaterProgress.totalBytes)}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={updaterInstalling}
                      onClick={() => void handleInstallUpdate()}
                      className="flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl bg-sky-400 px-4 py-2 text-[12px] font-semibold text-zinc-950 shadow-sm transition hover:bg-sky-300 disabled:cursor-not-allowed disabled:opacity-55"
                    >
                      {updaterInstalling ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>
                            {updaterProgress.status === 'verifying'
                              ? 'SHA-256 校验中...'
                              : updaterProgress.status === 'installing'
                                ? '正在安装并重启...'
                                : '正在下载更新...'}
                          </span>
                        </>
                      ) : (
                        <>
                          <Download className="h-3.5 w-3.5" />
                          <span>一键下载并自动更新</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              {updaterError && (
                <div className="flex items-center justify-between gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-200 ring-1 ring-amber-400/25">
                  <span>{updaterError}</span>
                  <button
                    type="button"
                    onClick={() => void handleCheckUpdate()}
                    className="shrink-0 cursor-pointer rounded-lg bg-amber-400/20 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-400/30"
                  >
                    重试
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Section 2: Stealth AI Teleprompter & Cyber Companion */}
        {section === 'teleprompter' && (
          <div className="mx-auto max-w-[620px] space-y-6">
            <div>
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-zinc-50">
                  隐形提词器 & 赛博打工搭子
                </h2>
                <span className="font-mono-num shrink-0 whitespace-nowrap rounded-lg bg-white/[0.06] px-2.5 py-1 text-[11px] text-zinc-300 ring-1 ring-white/[0.08]">
                  提词快捷键：{settings.teleprompterShortcut || 'Alt+Shift+T'}
                </span>
              </div>
              <p className="mt-1 text-[12.5px] text-zinc-400">
                摄像头正下方防录屏隐形口播/面试助攻，以及随工作状态实时联动的桌面伴侣精灵。
              </p>
            </div>

            <div className="space-y-3 rounded-2xl bg-[#121317] p-5 ring-1 ring-white/[0.08]">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-[13.5px] font-semibold text-zinc-100">赛博打工搭子形象</h3>
                  <p className="mt-0.5 text-[11.5px] text-zinc-400">
                    实时联动听歌节拍、Agent 搬砖、心流打字、久坐喝水与摸头彩蛋
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2 text-[11px] text-zinc-400">
                  <span className="font-mono-num shrink-0 whitespace-nowrap rounded-full bg-white/[0.05] px-2.5 py-0.5 ring-1 ring-white/[0.07]">
                    本次连续用机 {continuousActiveMins} min
                  </span>
                  {hydrateSuggested && (
                    <button
                      type="button"
                      onClick={() => {
                        void acknowledgeHydrate();
                        showToast('已打卡喝水，重新开始久坐计时');
                      }}
                      className="flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full bg-sky-500/20 px-2.5 py-0.5 text-[11px] font-medium text-sky-200 ring-1 ring-sky-400/35 hover:bg-sky-500/30"
                    >
                      <Droplets className="h-3 w-3 shrink-0" />
                      <span>重置喝水</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                {BUILTIN_COMPANION_ITEMS.map((item) => {
                  const active = settings.layout.companionPreset === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        void updateSettings({ layout: { companionPreset: item.id } })
                          .then(() => {
                            showToast(`已切换搭子为「${item.label}」`);
                          })
                          .catch((err) => {
                            const msg =
                              err instanceof Error ? err.message : String(err || '保存失败');
                            showToast(`切换搭子失败：${msg}`, true);
                          });
                      }}
                      className={`flex cursor-pointer items-center gap-3 rounded-2xl p-3.5 text-left transition ${
                        active
                          ? 'bg-white/[0.1] ring-1 ring-white/30'
                          : 'bg-black/35 ring-1 ring-white/[0.07] hover:bg-white/[0.05]'
                      }`}
                    >
                      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-zinc-950 ring-1 ring-white/10">
                        {item.id === 'none' ? (
                          <span className="h-2.5 w-2.5 rounded-full bg-zinc-400 animate-idle-breathe" />
                        ) : (
                          <CompanionSprite
                            preset={item.id}
                            mood={active ? 'happy' : 'idle'}
                            size="lg"
                            customCompanions={customCompanions}
                          />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[12.5px] font-semibold text-zinc-100">
                            {item.label}
                          </span>
                          {active && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
                        </div>
                        <p className="mt-0.5 text-[10.5px] leading-snug text-zinc-400">
                          {item.desc}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Custom Companions Gallery & Importer */}
              <div className="space-y-3 border-t border-white/[0.06] pt-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <h4 className="text-[12.5px] font-semibold text-zinc-100">
                      我的自定义萌宠
                    </h4>
                    <span className="font-mono-num rounded-full bg-white/[0.06] px-2 py-0.5 text-[10.5px] text-zinc-400 ring-1 ring-white/[0.08]">
                      {customCompanions.length}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (companionFormOpen && !companionEditingId) {
                        resetCompanionForm();
                      } else {
                        openCreateCompanionForm();
                      }
                    }}
                    className="flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl bg-white/[0.08] px-3 py-1.5 text-[11.5px] font-medium text-zinc-100 ring-1 ring-white/12 transition hover:bg-white/[0.14]"
                  >
                    <Plus className="h-3.5 w-3.5 shrink-0" />
                    <span>{companionFormOpen && !companionEditingId ? '收起导入' : '导入萌宠'}</span>
                  </button>
                </div>

                {customCompanions.length > 0 ? (
                  <div className="grid grid-cols-2 gap-2.5">
                    {customCompanions.map((item) => {
                      const presetKey = `custom:${item.id}` as const;
                      const active = settings.layout.companionPreset === presetKey;
                      const hasDualMouth = Boolean(item.singOpenImageDataUrl);
                      const deleting = companionDeletingId === item.id;
                      return (
                        <div
                          key={item.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => {
                            void updateSettings({ layout: { companionPreset: presetKey } })
                              .then(() => {
                                showToast(`已切换搭子为「${item.name}」`);
                              })
                              .catch((err) => {
                                const msg =
                                  err instanceof Error ? err.message : String(err || '保存失败');
                                showToast(`切换自定义萌宠失败：${msg}`, true);
                              });
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              void updateSettings({ layout: { companionPreset: presetKey } })
                                .then(() => {
                                  showToast(`已切换搭子为「${item.name}」`);
                                })
                                .catch((err) => {
                                  const msg =
                                    err instanceof Error ? err.message : String(err || '保存失败');
                                  showToast(`切换自定义萌宠失败：${msg}`, true);
                                });
                            }
                          }}
                          className={`group flex cursor-pointer items-center gap-3 rounded-2xl p-3 text-left transition ${
                            active
                              ? 'bg-white/[0.1] ring-1 ring-white/30'
                              : 'bg-black/35 ring-1 ring-white/[0.07] hover:bg-white/[0.05]'
                          }`}
                        >
                          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-zinc-950 ring-1 ring-white/10">
                            <CompanionSprite
                              preset={presetKey}
                              mood={active ? 'happy' : 'idle'}
                              size="lg"
                              customCompanions={customCompanions}
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="truncate text-[12.5px] font-semibold text-zinc-100">
                                {item.name}
                              </span>
                              {active && (
                                <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                              )}
                            </div>
                            <div className="mt-1 flex items-center justify-between gap-2">
                              <span
                                className={`inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-[10px] font-medium ring-1 ${
                                  hasDualMouth
                                    ? 'bg-emerald-500/15 text-emerald-300 ring-emerald-400/25'
                                    : 'bg-white/[0.05] text-zinc-400 ring-white/[0.08]'
                                }`}
                              >
                                {hasDualMouth ? '双图口型' : '单图律动'}
                              </span>
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  title="编辑自定义萌宠"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openEditCompanionForm(item);
                                  }}
                                  className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg bg-white/[0.06] text-zinc-300 ring-1 ring-white/[0.08] transition hover:bg-white/[0.14] hover:text-zinc-50"
                                >
                                  <Pencil className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  title="删除自定义萌宠"
                                  disabled={deleting}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleDeleteCustomCompanion(item);
                                  }}
                                  className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg bg-white/[0.06] text-zinc-400 ring-1 ring-white/[0.08] transition hover:bg-red-500/20 hover:text-red-300 hover:ring-red-400/30 disabled:opacity-40"
                                >
                                  {deleting ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Trash2 className="h-3 w-3" />
                                  )}
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  !companionFormOpen && (
                    <div className="rounded-xl bg-black/25 px-3.5 py-3 text-[11.5px] text-zinc-400 ring-1 ring-white/[0.06]">
                      暂未导入自定义萌宠。点击右上角「导入萌宠」，上传爱宠或二次元头像，即可跟随音乐节奏与麦克风张嘴合唱。
                    </div>
                  )
                )}

                {companionFormOpen && (
                  <div className="space-y-4 rounded-2xl bg-black/45 p-4 ring-1 ring-white/[0.11]">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-[12.5px] font-semibold text-zinc-100">
                          {companionEditingId ? '编辑自定义萌宠' : '导入新自定义萌宠'}
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-400">
                          支持 PNG / JPG / JPEG / WebP / GIF，单张图片不超过 1.5MB
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={resetCompanionForm}
                        className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg bg-white/[0.06] text-zinc-400 hover:bg-white/[0.12] hover:text-zinc-100"
                        title="关闭表单"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {/* Name Input */}
                    <div>
                      <div className="mb-1.5 flex items-center justify-between text-[11.5px]">
                        <label className="font-medium text-zinc-300" htmlFor="custom-pet-name">
                          萌宠名称（最多 32 字）
                        </label>
                        <span className="font-mono-num text-[10.5px] text-zinc-500">
                          {companionDraftName.length}/32
                        </span>
                      </div>
                      <input
                        id="custom-pet-name"
                        type="text"
                        maxLength={32}
                        value={companionDraftName}
                        onChange={(e) => setCompanionDraftName(e.target.value)}
                        placeholder="例如：糯米小柴 / 吉他橘猫"
                        className="w-full rounded-xl bg-black/50 px-3 py-2 text-[12.5px] text-zinc-100 placeholder-zinc-500 ring-1 ring-white/10 outline-none focus:ring-white/30"
                      />
                    </div>

                    {/* Dual Image Uploaders */}
                    <div className="grid grid-cols-2 gap-3">
                      {/* Idle / Closed mouth image (Required) */}
                      <div className="rounded-xl bg-white/[0.03] p-3 ring-1 ring-white/[0.07]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11.5px] font-medium text-zinc-200">
                            待机 / 闭嘴图
                          </span>
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300 ring-1 ring-amber-400/25">
                            必选
                          </span>
                        </div>
                        <div className="mt-2.5 flex items-center gap-2.5">
                          <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full bg-zinc-950 ring-1 ring-white/12">
                            {companionDraftIdleDataUrl ? (
                              <img
                                src={companionDraftIdleDataUrl}
                                alt="待机闭嘴图预览"
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <ImagePlus className="h-4 w-4 text-zinc-500" />
                            )}
                          </div>
                          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-white/[0.08] px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 ring-1 ring-white/10 transition hover:bg-white/[0.15]">
                            <Upload className="h-3 w-3 shrink-0" />
                            <span>{companionDraftIdleDataUrl ? '更换图片' : '选择图片'}</span>
                            <input
                              type="file"
                              accept=".png,.jpg,.jpeg,.webp,.gif,image/png,image/jpeg,image/webp,image/gif"
                              className="hidden"
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                e.target.value = '';
                                void handleCompanionImageUpload('idle', file);
                              }}
                            />
                          </label>
                        </div>
                      </div>

                      {/* Open mouth singing image (Optional) */}
                      <div className="rounded-xl bg-white/[0.03] p-3 ring-1 ring-white/[0.07]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11.5px] font-medium text-zinc-200">
                            张嘴唱歌图
                          </span>
                          <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-400 ring-1 ring-white/[0.08]">
                            可选
                          </span>
                        </div>
                        <div className="mt-2.5 flex items-center gap-2.5">
                          <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full bg-zinc-950 ring-1 ring-white/12">
                            {companionDraftSingOpenDataUrl ? (
                              <img
                                src={companionDraftSingOpenDataUrl}
                                alt="张嘴唱歌图预览"
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <Music className="h-4 w-4 text-zinc-500" />
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-white/[0.08] px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 ring-1 ring-white/10 transition hover:bg-white/[0.15]">
                              <Upload className="h-3 w-3 shrink-0" />
                              <span>{companionDraftSingOpenDataUrl ? '更换图片' : '选择图片'}</span>
                              <input
                                type="file"
                                accept=".png,.jpg,.jpeg,.webp,.gif,image/png,image/jpeg,image/webp,image/gif"
                                className="hidden"
                                onChange={(e) => {
                                  const file = e.target.files?.[0];
                                  e.target.value = '';
                                  void handleCompanionImageUpload('singOpen', file);
                                }}
                              />
                            </label>
                            {companionDraftSingOpenDataUrl && (
                              <button
                                type="button"
                                onClick={() => setCompanionDraftSingOpenDataUrl('')}
                                className="cursor-pointer rounded-lg bg-white/[0.05] px-2 py-1.5 text-[10.5px] text-zinc-400 ring-1 ring-white/[0.08] hover:bg-white/[0.12] hover:text-zinc-200"
                              >
                                清除
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Instant Sing-Along Preview */}
                    <div className="flex items-center justify-between gap-4 rounded-xl bg-zinc-950/75 px-4 py-3 ring-1 ring-white/[0.08]">
                      <div className="flex items-center gap-3.5">
                        <div className="flex h-[78px] w-[78px] shrink-0 items-center justify-center rounded-2xl bg-black/60 ring-1 ring-white/10">
                          {companionDraftIdleDataUrl ? (
                            <CompanionSprite
                              preset={`custom:${companionEditingId ?? '__draft_preview__'}`}
                              mood={companionPreviewSinging ? 'singing' : 'idle'}
                              mouthOpen={
                                companionPreviewSinging ? companionPreviewMouthOpen : false
                              }
                              singEnergy={companionPreviewSinging ? companionPreviewEnergy : 0}
                              size="xl"
                              customCompanions={[
                                {
                                  id: companionEditingId ?? '__draft_preview__',
                                  name: companionDraftName.trim() || '试唱预览',
                                  idleImageDataUrl: companionDraftIdleDataUrl,
                                  ...(companionDraftSingOpenDataUrl
                                    ? { singOpenImageDataUrl: companionDraftSingOpenDataUrl }
                                    : {}),
                                  createdAt: 0,
                                },
                              ]}
                            />
                          ) : (
                            <span className="text-[10.5px] text-zinc-500">待上传</span>
                          )}
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-[12px] font-medium text-zinc-100">
                              即时试唱预览区
                            </span>
                            <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-300 ring-1 ring-white/[0.08]">
                              {companionDraftSingOpenDataUrl ? '双图口型切换' : '单图律动形变'}
                            </span>
                          </div>
                          <p className="mt-1 text-[11px] text-zinc-400">
                            {companionDraftIdleDataUrl
                              ? companionPreviewSinging
                                ? companionPreviewMouthOpen
                                  ? '正在模拟高潮张嘴吟唱（含音符粒子）…'
                                  : '正在模拟换气闭嘴节拍…'
                                : '点击右侧「试唱动效」预览真实唱歌摇摆与对口型效果'
                              : '先上传「待机 / 闭嘴图」即可实时预览唱歌动效'}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={!companionDraftIdleDataUrl}
                        onClick={() => setCompanionPreviewSinging((prev) => !prev)}
                        className={`flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-1.5 text-[11.5px] font-medium ring-1 transition disabled:cursor-not-allowed disabled:opacity-40 ${
                          companionPreviewSinging
                            ? 'bg-emerald-500/20 text-emerald-200 ring-emerald-400/35 hover:bg-emerald-500/30'
                            : 'bg-white/[0.08] text-zinc-100 ring-white/12 hover:bg-white/[0.15]'
                        }`}
                      >
                        {companionPreviewSinging ? (
                          <>
                            <Square className="h-3 w-3 shrink-0" />
                            <span>停止试唱</span>
                          </>
                        ) : (
                          <>
                            <Play className="h-3 w-3 shrink-0" />
                            <span>试唱动效</span>
                          </>
                        )}
                      </button>
                    </div>

                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={resetCompanionForm}
                        className="cursor-pointer rounded-xl bg-white/[0.06] px-3.5 py-1.5 text-[11.5px] font-medium text-zinc-300 ring-1 ring-white/[0.08] hover:bg-white/[0.12]"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={companionSaving}
                        onClick={() => void handleSaveCustomCompanion()}
                        className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-zinc-100 px-4 py-1.5 text-[11.5px] font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
                      >
                        {companionSaving ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span>保存中…</span>
                          </>
                        ) : (
                          <span>{companionEditingId ? '保存修改' : '保存并启用'}</span>
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Sing-Along Praise Sound Toggle */}
              <div className="flex items-center justify-between gap-4 border-t border-white/[0.06] pt-4">
                <div>
                  <div className="text-[13px] font-medium text-zinc-100">
                    唱完 / 连唱轻喝彩音效
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-zinc-400">
                    默认静音，开启后切歌/停歌时播放轻柔喝彩小铃音，不抢伴奏
                  </div>
                </div>
                <ToggleSwitch
                  checked={Boolean(settings.layout.singingPraiseSound)}
                  onChange={(v) => {
                    void (async () => {
                      try {
                        await updateSettings({ layout: { singingPraiseSound: v } });
                        showToast(v ? '已开启唱完轻喝彩音效' : '已静音唱完喝彩音效');
                      } catch (err) {
                        const msg =
                          err instanceof Error ? err.message : String(err || '保存失败');
                        showToast(`更新喝彩音效开关失败：${msg}`, true);
                      }
                    })();
                  }}
                />
              </div>
            </div>

            <div className="divide-y divide-white/[0.06] rounded-2xl bg-[#121317] ring-1 ring-white/[0.08]">
              <div className="flex items-center justify-between gap-4 p-4">
                <div>
                  <div className="text-[13px] font-medium text-zinc-100">
                    开启提词器时强制防录屏隐身
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-zinc-400">
                    腾讯会议 / Zoom / 飞书共享屏幕及 OBS 录屏画面完全不可见提词器
                  </div>
                </div>
                <ToggleSwitch
                  checked={settings.teleprompter.excludeFromCapture}
                  onChange={(v) => void handleToggleCaptureExcluded(v)}
                />
              </div>

              <div className="flex items-center justify-between gap-4 p-4">
                <div>
                  <div className="text-[13px] font-medium text-zinc-100">
                    会议麦 / 摄激活自动轻提醒
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-zinc-400">
                    检测到摄像头或麦克风开启时，岛底柔和弹出 6 秒建议气泡一键呼出
                  </div>
                </div>
                <ToggleSwitch
                  checked={settings.teleprompter.autoPromptOnMeeting}
                  onChange={(v) =>
                    void updateSettings({ teleprompter: { autoPromptOnMeeting: v } })
                  }
                />
              </div>

              <div className="grid grid-cols-3 gap-4 p-4">
                <div>
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="text-zinc-300">提词字号</span>
                    <span className="font-mono-num text-zinc-100">{localFontSize} px</span>
                  </div>
                  <input
                    type="range"
                    min={14}
                    max={26}
                    step={1}
                    value={localFontSize}
                    onChange={(e) => handleFontSizeChange(Number(e.target.value))}
                    className="mt-2 h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/15 accent-zinc-100"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="text-zinc-300">背景不透明度</span>
                    <span className="font-mono-num text-zinc-100">
                      {Math.round(localOpacity * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.55}
                    max={0.95}
                    step={0.05}
                    value={localOpacity}
                    onChange={(e) => handleOpacityChange(Number(e.target.value))}
                    className="mt-2 h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/15 accent-zinc-100"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="text-zinc-300">默认滚速</span>
                    <span className="font-mono-num text-zinc-100">{localSpeed.toFixed(1)}×</span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={2.5}
                    step={0.1}
                    value={localSpeed}
                    onChange={(e) => handleSpeedChange(Number(e.target.value))}
                    className="mt-2 h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/15 accent-zinc-100"
                  />
                </div>
              </div>
            </div>

            <div className="space-y-3 rounded-2xl bg-[#121317] p-5 ring-1 ring-white/[0.08]">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-[13.5px] font-semibold text-zinc-100">
                    默认口播稿件 & AI 助攻背景知识库
                  </h3>
                  <p className="mt-0.5 text-[11.5px] text-zinc-400">
                    保存后立即持久化到本地并实时同步到主岛隐形提词器
                  </p>
                </div>
                <button
                  type="button"
                  disabled={savingScript}
                  onClick={() => void handleSaveTeleprompterScript()}
                  className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl bg-zinc-100 px-3.5 py-1.5 text-[12px] font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
                >
                  保存稿件
                </button>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11.5px] font-medium text-zinc-400">演讲 / 口播脚本</label>
                <textarea
                  rows={5}
                  value={scriptDraft}
                  onChange={(e) => setScriptDraft(e.target.value)}
                  className="island-scroll w-full min-h-[120px] max-h-[280px] resize-y rounded-xl bg-black/50 p-3 text-[12.5px] leading-relaxed text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[11.5px] font-medium text-zinc-400">
                  面试 / 会议背景资料（供 AI 实时助攻参考）
                </label>
                <textarea
                  rows={2}
                  value={notesDraft}
                  onChange={(e) => setNotesDraft(e.target.value)}
                  className="island-scroll w-full min-h-[64px] max-h-[200px] resize-y rounded-xl bg-black/50 p-3 text-[12px] leading-relaxed text-zinc-200 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                />
              </div>
            </div>
          </div>
        )}

        {/* Section: ICS Calendar & Focus */}
        {section === 'calendar' && (
          <div className="mx-auto max-w-[620px] space-y-5">
            <div>
              <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-zinc-50">
                日程与专注
              </h2>
              <p className="mt-1 text-[12.5px] text-zinc-400">
                订阅 ICS 日程；临近 10 分钟的会议会在灵岛卫星与展开态顶部自动提醒，一键入会。
              </p>
            </div>

            <div className="space-y-4 rounded-2xl bg-[#121317] p-5 ring-1 ring-white/[0.08]">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-[13px] font-medium text-zinc-100">启用 ICS 日程</div>
                  <div className="mt-0.5 text-[11.5px] text-zinc-400">
                    开启后按刷新间隔拉取下一场日程
                  </div>
                </div>
                <ToggleSwitch
                  checked={calendarDraft.enabled}
                  onChange={(v) => setCalendarDraft({ ...calendarDraft, enabled: v })}
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[11.5px] font-medium text-zinc-300">ICS 订阅地址</label>
                <input
                  type="url"
                  value={calendarDraft.icsUrl}
                  onChange={(e) =>
                    setCalendarDraft({ ...calendarDraft, icsUrl: e.target.value })
                  }
                  placeholder="https://example.com/calendar.ics 或 webcal://..."
                  className="w-full rounded-xl bg-black/50 px-3 py-2 font-mono-num text-[12px] text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                />
              </div>

              <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="space-y-1.5">
                  <label className="text-[11.5px] font-medium text-zinc-300">
                    刷新间隔（分钟，5-120）
                  </label>
                  <input
                    type="number"
                    min={5}
                    max={120}
                    step={1}
                    value={calendarDraft.refreshMinutes}
                    onChange={(e) => {
                      const raw = Number(e.target.value);
                      if (!Number.isFinite(raw)) return;
                      setCalendarDraft({
                        ...calendarDraft,
                        refreshMinutes: Math.min(120, Math.max(5, Math.round(raw))),
                      });
                    }}
                    className="w-24 rounded-xl bg-black/50 px-3 py-2 text-center font-mono-num text-[12.5px] text-zinc-100 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                  />
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    disabled={
                      calendarLoading ||
                      !calendarDraft.enabled ||
                      !calendarDraft.icsUrl.trim()
                    }
                    onClick={() =>
                      void useCalendarStore.getState().refresh().catch(() => {})
                    }
                    className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl bg-white/[0.08] px-3.5 py-2 text-[12px] font-medium text-zinc-200 ring-1 ring-white/10 transition hover:bg-white/[0.14] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {calendarLoading ? '刷新中…' : '立即刷新'}
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveCalendar()}
                    className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl bg-zinc-100 px-4 py-2 text-[12px] font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
                  >
                    保存并刷新
                  </button>
                </div>
              </div>
            </div>

            <div className="space-y-3 rounded-2xl bg-[#121317] p-5 ring-1 ring-white/[0.08]">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CalendarClock className="h-4 w-4 text-sky-300" />
                  <span className="text-[13.5px] font-semibold text-zinc-100">下一场日程</span>
                </div>
                {calendarLoading && (
                  <span className="font-mono-num text-[10.5px] text-zinc-500">刷新中…</span>
                )}
              </div>

              {calendarError && (
                <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-200 ring-1 ring-amber-400/25">
                  日历刷新失败：{calendarError}
                </p>
              )}

              {calendarEvent ? (
                <div className="space-y-2">
                  <div className="text-[13px] font-semibold text-zinc-100">
                    {calendarEvent.title}
                  </div>
                  <div className="font-mono-num text-[11.5px] text-sky-200/90">
                    {formatMeetingWhen(calendarEvent, calendarNow)}
                  </div>
                  {calendarEvent.location && (
                    <div className="text-[11.5px] text-zinc-400">
                      地点：{calendarEvent.location}
                    </div>
                  )}
                  {calendarEvent.joinUrl && (
                    <button
                      type="button"
                      onClick={() =>
                        void useCalendarStore
                          .getState()
                          .openJoin(calendarEvent.joinUrl as string)
                      }
                      className="flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl bg-sky-500/15 px-3 py-1.5 text-[11.5px] font-medium text-sky-200 ring-1 ring-sky-400/30 transition hover:bg-sky-500/25"
                    >
                      入会
                    </button>
                  )}
                </div>
              ) : (
                <p className="text-[11.5px] leading-relaxed text-zinc-500">
                  暂无即将开始的日程。启用并填写 ICS 地址后，点击「保存并刷新」即可拉取。
                </p>
              )}
            </div>

            <p className="px-1 text-[10.5px] leading-relaxed text-zinc-500">
              当前按本机时区解析 ICS；暂不支持 EXDATE/跨时区 TZID 与月度重复
            </p>

            {/* WorkLife Escort Card: Off-work Countdown, Real-time Earnings & Cyber Wooden Fish */}
            {(() => {
              const worklifeSnap = computeWorkLifeSnapshot(worklifeSettings);
              const weekdayButtons = [
                { value: 1, label: '周一' },
                { value: 2, label: '周二' },
                { value: 3, label: '周三' },
                { value: 4, label: '周四' },
                { value: 5, label: '周五' },
                { value: 6, label: '周六' },
                { value: 7, label: '周日' },
              ];
              return (
                <div className="space-y-4 rounded-2xl bg-[#121317] p-5 ring-1 ring-white/[0.08]">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/12 ring-1 ring-amber-400/25">
                        <Clock className="h-4 w-4 text-amber-300" />
                      </span>
                      <div>
                        <h3 className="text-[13.5px] font-semibold text-zinc-100">
                          打工人护航（下班倒计时 & 赛博木鱼）
                        </h3>
                        <p className="mt-0.5 text-[11.5px] text-zinc-400">
                          主岛静默态实时显示距下班倒计时与当日进账，开会共享自动隐身
                        </p>
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={worklifeSettings.enabled}
                      onChange={(v) => void handleUpdateWorklife({ enabled: v })}
                    />
                  </div>

                  {/* Core Toggles */}
                  <div className="divide-y divide-white/[0.06] rounded-xl bg-black/30 ring-1 ring-white/[0.06]">
                    <div className="flex items-center justify-between gap-4 px-3.5 py-3">
                      <div>
                        <div className="text-[12.5px] font-medium text-zinc-100">
                          显示实时已赚金额
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-400">
                          主岛右侧每秒跳动展示今日已赚人民币（关闭则退回普通时钟）
                        </div>
                      </div>
                      <ToggleSwitch
                        checked={worklifeSettings.showEarnings}
                        onChange={(v) => void handleUpdateWorklife({ showEarnings: v })}
                      />
                    </div>

                    <div className="flex items-center justify-between gap-4 px-3.5 py-3">
                      <div>
                        <div className="text-[12.5px] font-medium text-zinc-100">
                          开会 / 共享屏幕自动隐身防社死
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-400">
                          检测到摄像头/麦克风活跃、会议录音或防录屏提词器开启时自动隐藏倒计时与薪资
                        </div>
                      </div>
                      <ToggleSwitch
                        checked={worklifeSettings.hideInMeetingOrShare}
                        onChange={(v) => void handleUpdateWorklife({ hideInMeetingOrShare: v })}
                      />
                    </div>
                  </div>

                  {/* Work Hours & Lunch Break */}
                  <div className="space-y-3 rounded-xl bg-black/30 p-3.5 ring-1 ring-white/[0.06]">
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <label className="text-[11.5px] font-medium text-zinc-300">上班时间</label>
                        <input
                          type="time"
                          value={worklifeSettings.workStart}
                          onChange={(e) => void handleUpdateWorklife({ workStart: e.target.value })}
                          style={{ colorScheme: 'dark' }}
                          className="w-full rounded-xl bg-black/50 px-3 py-2 font-mono-num text-[12px] text-zinc-100 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-[11.5px] font-medium text-zinc-300">下班时间</label>
                        <input
                          type="time"
                          value={worklifeSettings.workEnd}
                          onChange={(e) => void handleUpdateWorklife({ workEnd: e.target.value })}
                          style={{ colorScheme: 'dark' }}
                          className="w-full rounded-xl bg-black/50 px-3 py-2 font-mono-num text-[12px] text-zinc-100 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-4 border-t border-white/[0.06] pt-3">
                      <div>
                        <div className="text-[12.5px] font-medium text-zinc-100">
                          扣除午休时段（午休不计工时）
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-400">
                          开启后将在日薪计算中自动扣除午休时段，午休期间已赚进度暂停跳动
                        </div>
                      </div>
                      <ToggleSwitch
                        checked={worklifeSettings.lunchBreakEnabled}
                        onChange={(v) => void handleUpdateWorklife({ lunchBreakEnabled: v })}
                      />
                    </div>

                    {worklifeSettings.lunchBreakEnabled && (
                      <div className="grid grid-cols-2 gap-3 pt-1">
                        <div className="space-y-1.5">
                          <label className="text-[11px] font-medium text-zinc-400">午休开始</label>
                          <input
                            type="time"
                            value={worklifeSettings.lunchStart}
                            onChange={(e) =>
                              void handleUpdateWorklife({ lunchStart: e.target.value })
                            }
                            style={{ colorScheme: 'dark' }}
                            className="w-full rounded-xl bg-black/50 px-3 py-1.5 font-mono-num text-[12px] text-zinc-100 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-[11px] font-medium text-zinc-400">午休结束</label>
                          <input
                            type="time"
                            value={worklifeSettings.lunchEnd}
                            onChange={(e) =>
                              void handleUpdateWorklife({ lunchEnd: e.target.value })
                            }
                            style={{ colorScheme: 'dark' }}
                            className="w-full rounded-xl bg-black/50 px-3 py-1.5 font-mono-num text-[12px] text-zinc-100 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Custom Workdays (Mon-Sun) */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[11.5px]">
                      <span className="font-medium text-zinc-300">自定义工作日</span>
                      <span className="font-mono-num text-[10.5px] text-zinc-400">
                        本月命中 {worklifeSnap.workDaysInMonth} 个工作日
                      </span>
                    </div>
                    <div className="grid grid-cols-7 gap-1.5">
                      {weekdayButtons.map((day) => {
                        const active =
                          worklifeSettings.workDays.includes(day.value) ||
                          (day.value === 7 && worklifeSettings.workDays.includes(0));
                        return (
                          <button
                            key={day.value}
                            type="button"
                            onClick={() => handleToggleWorkDay(day.value)}
                            className={`cursor-pointer rounded-xl py-2 text-[11.5px] font-medium ring-1 transition ${
                              active
                                ? 'bg-zinc-100 text-zinc-950 ring-zinc-100'
                                : 'bg-black/40 text-zinc-400 ring-white/[0.08] hover:bg-white/[0.07] hover:text-zinc-200'
                            }`}
                          >
                            {day.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Monthly Salary Input */}
                  <div className="space-y-2 rounded-xl bg-black/30 p-3.5 ring-1 ring-white/[0.06]">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Coins className="h-3.5 w-3.5 text-emerald-300" />
                        <label className="text-[12.5px] font-medium text-zinc-100">
                          税前 / 税后月薪（元）
                        </label>
                      </div>
                      <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-300 ring-1 ring-emerald-400/25">
                        100% 纯本地计算，绝不联网上传
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <input
                        type="number"
                        min={0}
                        step={100}
                        value={salaryInput}
                        onChange={(e) => setSalaryInput(e.target.value)}
                        onBlur={commitWorklifeSalary}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') e.currentTarget.blur();
                        }}
                        placeholder="10000"
                        className="w-40 rounded-xl bg-black/50 px-3 py-2 font-mono-num text-[13px] font-semibold text-zinc-100 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                      />
                      <span className="font-mono-num text-[11.5px] text-zinc-400">
                        本月折合日薪{' '}
                        <span className="font-semibold text-emerald-300">
                          {formatCurrency(worklifeSnap.dailySalary, 2)}
                        </span>
                      </span>
                    </div>
                  </div>

                  {/* Cyber Wooden Fish Settings */}
                  <div className="space-y-3 rounded-xl bg-black/30 p-3.5 ring-1 ring-white/[0.06]">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <span className="text-[15px]">🪵</span>
                        <div>
                          <div className="text-[12.5px] font-semibold text-zinc-100">
                            赛博木鱼 · 累计功德{' '}
                            <span className="font-mono-num text-amber-300">
                              {worklifeSettings.woodenFishCount ?? 0}
                            </span>
                          </div>
                          <div className="text-[11px] text-zinc-400">
                            支持全局快捷键随时静音/轻柔敲鱼减压
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => void handleTestTapWoodenFish()}
                        className="flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl bg-amber-500/18 px-3 py-1.5 text-[11.5px] font-semibold text-amber-200 ring-1 ring-amber-400/30 transition hover:bg-amber-500/28 active:scale-95"
                      >
                        <span>🪵</span>
                        <span>试敲一下</span>
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-4 border-t border-white/[0.06] pt-3">
                      <div className="flex items-center gap-2">
                        <Volume2 className="h-3.5 w-3.5 text-zinc-400" />
                        <span className="text-[12px] font-medium text-zinc-200">
                          开启轻柔木鱼音效（Web Audio 纯本地合成）
                        </span>
                      </div>
                      <ToggleSwitch
                        checked={worklifeSettings.woodenFishSound}
                        onChange={(v) => void handleUpdateWorklife({ woodenFishSound: v })}
                      />
                    </div>

                    <div className="flex items-end gap-2.5 border-t border-white/[0.06] pt-3">
                      <div className="flex-1 space-y-1.5">
                        <label className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                          <Keyboard className="h-3 w-3" />
                          <span>全局敲木鱼快捷键</span>
                        </label>
                        <input
                          type="text"
                          value={woodenFishShortcutInput}
                          onChange={(e) => setWoodenFishShortcutInput(e.target.value)}
                          placeholder="Alt+Shift+M"
                          className="w-full rounded-xl bg-black/50 px-3 py-2 font-mono-num text-[12px] text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleSaveWoodenFishShortcut()}
                        className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl bg-zinc-100 px-3.5 py-2 text-[11.5px] font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
                      >
                        应用快捷键
                      </button>
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>
        )}

        {/* Section 3: M14 Skill Workshop & Daily Compute Report */}
        {section === 'studio' && (
          <div className="mx-auto max-w-[640px] space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-zinc-50">
                  Skill 配方工坊 & 今日战报
                </h2>
                <p className="mt-1 text-[12.5px] text-zinc-400">
                  零代码共创魔法管道、一键 `.island` 口令裂变分享与 2x 高清小红书战报导出。
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-1 rounded-xl bg-white/[0.05] p-1 ring-1 ring-white/[0.08]">
                <button
                  type="button"
                  onClick={() => setStudioSubTab('skills')}
                  className={`flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-[12px] font-medium transition ${
                    studioSubTab === 'skills'
                      ? 'bg-zinc-100 text-zinc-950'
                      : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  <WandSparkles className="h-3.5 w-3.5 shrink-0" />
                  <span>Skill 配方工坊</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStudioSubTab('report')}
                  className={`flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-[12px] font-medium transition ${
                    studioSubTab === 'report'
                      ? 'bg-zinc-100 text-zinc-950'
                      : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  <BarChart3 className="h-3.5 w-3.5 shrink-0" />
                  <span>今日算力战报</span>
                </button>
              </div>
            </div>

            {studioSubTab === 'skills' ? (
              <SkillStudioTab onToast={showToast} />
            ) : (
              <DailyReportCard onToast={showToast} />
            )}
          </div>
        )}

        {/* Section 4: M13 AI Notification Guard */}
        {section === 'guard' && (
          <div className="mx-auto max-w-[620px] space-y-5">
            <div>
              <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-zinc-50">
                AI 消息降噪门卫
              </h2>
              <p className="mt-1 text-[12.5px] text-zinc-400">
                开启心流勿扰后，普通水群与营销消息自动归档至「折叠信箱」；命中紧急关键词时以 P4 琥珀横幅无焦点透传提醒。
              </p>
            </div>

            {/* Guard Master Switch */}
            <div className="flex items-center justify-between gap-4 rounded-2xl bg-[#121317] p-4 ring-1 ring-white/[0.08]">
              <div className="flex items-start gap-2.5">
                <Shield className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                <div>
                  <div className="text-[13px] font-semibold text-zinc-100">启用心流消息降噪门卫</div>
                  <div className="mt-0.5 text-[11.5px] text-zinc-400">
                    开启时仅高优关键词消息触发顶部 P4 紧急横幅，其余静默折叠待 AI 一句话总结
                  </div>
                </div>
              </div>
              <ToggleSwitch
                checked={guardSettings.enabled}
                onChange={(v) => void handleUpdateGuard({ enabled: v })}
              />
            </div>

            {/* WinRT System Notification Auto-Ingest */}
            <div className="space-y-3 rounded-2xl bg-[#121317] p-4 ring-1 ring-white/[0.08]">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-semibold text-zinc-100">
                        WinRT 系统通知自动接管（Windows 10 / 11）
                      </span>
                      {(() => {
                        if (!listenerStatus?.supported || listenerStatus.accessStatus === 'unsupported') {
                          return (
                            <span className="rounded-full bg-zinc-500/15 px-2 py-0.5 text-[10.5px] font-medium text-zinc-400 ring-1 ring-zinc-500/25">
                              仅 Windows 支持
                            </span>
                          );
                        }
                        if (listenerStatus.accessStatus === 'allowed') {
                          return (
                            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-medium text-emerald-300 ring-1 ring-emerald-400/30">
                              已授权监听中
                            </span>
                          );
                        }
                        if (listenerStatus.accessStatus === 'denied') {
                          return (
                            <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-[10.5px] font-medium text-red-300 ring-1 ring-red-400/30">
                              已拒绝
                            </span>
                          );
                        }
                        return (
                          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium text-amber-300 ring-1 ring-amber-400/30">
                            未授权
                          </span>
                        );
                      })()}
                    </div>
                    <p className="mt-1 text-[11.5px] text-zinc-400">
                      {listenerStatus?.detail ?? '正在读取 WinRT 通知监听状态...'}
                    </p>
                  </div>
                </div>
                <span className="shrink-0 rounded-full bg-white/[0.05] px-2.5 py-1 font-mono-num text-[11px] text-zinc-300 ring-1 ring-white/[0.08]">
                  已捕获 {listenerStatus?.capturedCount ?? 0} 条
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={listenerBusy || !listenerStatus?.supported}
                  onClick={() => void useGuardStore.getState().requestListenerAccess()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-sky-500/15 px-3 py-1.5 text-[12px] font-medium text-sky-200 ring-1 ring-sky-400/30 transition hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {listenerBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5" />
                  )}
                  授权并开启 WinRT 接管
                </button>
                <button
                  type="button"
                  disabled={listenerBusy}
                  onClick={() => void useGuardStore.getState().loadListenerStatus()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-white/[0.05] px-3 py-1.5 text-[12px] font-medium text-zinc-300 ring-1 ring-white/10 transition hover:bg-white/[0.1] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${listenerBusy ? 'animate-spin' : ''}`} />
                  刷新状态
                </button>
              </div>
            </div>

            {/* Auto Summary Threshold */}
            <div className="flex items-center justify-between gap-4 rounded-2xl bg-[#121317] p-4 ring-1 ring-white/[0.08]">
              <div>
                <div className="text-[13px] font-semibold text-zinc-100">自动总结阈值</div>
                <div className="mt-0.5 text-[11.5px] text-zinc-400">
                  未读折叠消息积压达到该数量时，信箱内浮出「建议 AI 总结」脉冲提示（1-50，不会自动调用）
                </div>
              </div>
              <input
                type="number"
                min={1}
                max={50}
                step={1}
                value={autoSummarizeInput}
                onChange={(e) => setAutoSummarizeInput(e.target.value)}
                onBlur={commitAutoSummarizeCount}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitAutoSummarizeCount();
                }}
                className="w-20 shrink-0 rounded-xl bg-black/50 px-3 py-2 text-center font-mono-num text-[12.5px] text-zinc-100 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
              />
            </div>

            {/* Urgent Keywords Tag Manager */}
            <div className="space-y-3 rounded-2xl bg-[#121317] p-5 ring-1 ring-white/[0.08]">
              <div>
                <h3 className="text-[13.5px] font-semibold text-zinc-100">紧急透传关键词</h3>
                <p className="mt-0.5 text-[11.5px] text-zinc-400">
                  消息标题、正文或发送人命中任意关键词时立即弹出 P4 琥珀紧急横幅
                </p>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {guardSettings.urgentKeywords.map((kw) => (
                  <span
                    key={kw}
                    className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-1 text-[11.5px] font-medium text-amber-200 ring-1 ring-amber-400/30"
                  >
                    <span>{kw}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveUrgentKeyword(kw)}
                      className="cursor-pointer rounded-full text-amber-300/70 hover:text-white"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={keywordInput}
                  onChange={(e) => setKeywordInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleAddUrgentKeyword();
                  }}
                  placeholder="输入高优关键词（如：线上报警、总监名字），回车添加..."
                  className="flex-1 rounded-xl bg-black/50 px-3 py-2 text-[12px] text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                />
                <button
                  type="button"
                  onClick={handleAddUrgentKeyword}
                  className="flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl bg-white/[0.1] px-3.5 py-2 text-[12px] font-medium text-zinc-100 ring-1 ring-white/10 hover:bg-white/[0.16]"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  <span>添加</span>
                </button>
              </div>
            </div>

            {/* Muted Sources Tag Manager */}
            <div className="space-y-3 rounded-2xl bg-[#121317] p-5 ring-1 ring-white/[0.08]">
              <div>
                <h3 className="text-[13.5px] font-semibold text-zinc-100">强制静音来源</h3>
                <p className="mt-0.5 text-[11.5px] text-zinc-400">
                  来自以下应用/通道的消息无论内容如何均强制折叠进信箱，绝不打断心流
                </p>
              </div>

              {guardSettings.mutedSources.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {guardSettings.mutedSources.map((src) => (
                    <span
                      key={src}
                      className="inline-flex items-center gap-1 rounded-full bg-white/[0.07] px-2.5 py-1 text-[11.5px] text-zinc-200 ring-1 ring-white/12"
                    >
                      <span>{src}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveMutedSource(src)}
                        className="cursor-pointer rounded-full text-zinc-400 hover:text-white"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={mutedSourceInput}
                  onChange={(e) => setMutedSourceInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleAddMutedSource();
                  }}
                  placeholder="输入来源名称（如：广告推送、营销短信），回车添加..."
                  className="flex-1 rounded-xl bg-black/50 px-3 py-2 text-[12px] text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                />
                <button
                  type="button"
                  onClick={handleAddMutedSource}
                  className="flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl bg-white/[0.08] px-3.5 py-2 text-[12px] font-medium text-zinc-200 ring-1 ring-white/10 hover:bg-white/[0.15]"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  <span>添加静音源</span>
                </button>
              </div>
            </div>

            {/* Local Webhook Integration Card */}
            <div className="overflow-hidden rounded-2xl bg-[#0D0E12] ring-1 ring-white/[0.08]">
              <div className="flex items-center justify-between border-b border-white/[0.06] px-4 py-2.5">
                <div>
                  <div className="text-[12.5px] font-semibold text-zinc-100">
                    POST /webhook/message 外部消息接入
                  </div>
                  <div className="text-[10.5px] text-zinc-500">
                    可供 n8n / Dify / 企微机器人 / 个人脚本直接向门卫投递消息
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopyWebhook()}
                  className="flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl bg-zinc-100 px-3 py-1.5 text-[11.5px] font-semibold text-zinc-950 hover:bg-white"
                >
                  {copiedWebhook ? (
                    <>
                      <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5 shrink-0" />
                      <span>复制 curl 模板</span>
                    </>
                  )}
                </button>
              </div>
              <pre className="island-scroll overflow-x-auto p-4 font-mono-num text-[11px] leading-relaxed text-zinc-300">
                {webhookCurlSnippet}
              </pre>
            </div>
          </div>
        )}

        {/* Section 5: BYOK AI Model & MCP Ecosystem */}
        {section === 'ai_mcp' && (
          <div className="mx-auto max-w-[620px] space-y-6">
            <div>
              <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-zinc-50">
                BYOK AI 模型 & MCP 生态接入
              </h2>
              <p className="mt-1 text-[12.5px] text-zinc-400">
                统一管理 OpenAI-Compatible 模型密钥（系统钥匙串加密托管）与本地 MCP Server 接入配置。
              </p>
            </div>

            {/* Zero-Config AI Agent Radar & Native Hooks */}
            <div className="space-y-4 rounded-2xl bg-[#121317] p-5 ring-1 ring-white/[0.08]">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[14px] font-semibold text-zinc-100">
                      免配置 AI Agent 雷达 & Hooks
                    </h3>
                    {hookStatus?.claudeCodeInstalled || hookStatus?.workbuddyInstalled ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-medium text-emerald-300 ring-1 ring-emerald-400/25">
                        <CheckCircle2 className="h-3 w-3" />
                        {[
                          hookStatus?.claudeCodeInstalled ? 'Claude Code' : null,
                          hookStatus?.workbuddyInstalled ? 'WorkBuddy' : null,
                        ]
                          .filter(Boolean)
                          .join(' + ')}{' '}
                        已接入
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-white/[0.06] px-2 py-0.5 text-[10.5px] text-zinc-400 ring-1 ring-white/[0.08]">
                        未接入
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-[12px] text-zinc-400">
                    自动读取本地 AI 工具会话与配额，并通过 Claude Code / WorkBuddy 原生 Hooks 免配接管 PreToolUse 审批闸门。
                  </p>
                </div>

                <button
                  type="button"
                  disabled={quotasLoading}
                  onClick={() => void refreshDiscovery()}
                  className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-white/[0.06] px-3 py-1.5 text-[12px] font-medium text-zinc-200 ring-1 ring-white/10 transition hover:bg-white/[0.12] disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${quotasLoading ? 'animate-spin' : ''}`}
                  />
                  <span>重新扫描</span>
                </button>
              </div>

              {/* Detected AI Tools Grid */}
              <div className="grid grid-cols-2 gap-2.5">
                {quotas.map((q) => {
                  const accent = safeAccentColor(q.accentHex, '#38BDF8');
                  return (
                    <div
                      key={q.toolId}
                      className={`flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 ring-1 ${
                        q.detected
                          ? 'bg-black/40 ring-white/10'
                          : 'bg-black/20 opacity-55 ring-white/5'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                            q.activeSessions > 0 ? 'animate-pulse' : ''
                          }`}
                          style={{ backgroundColor: q.detected ? accent : '#52525b' }}
                        />
                        <div className="min-w-0">
                          <div className="truncate text-[12.5px] font-medium text-zinc-100">
                            {q.name}
                          </div>
                          <div className="truncate text-[11px] text-zinc-400">
                            {q.statusLabel}
                            {q.resetHint ? ` · ${q.resetHint}` : ''}
                          </div>
                        </div>
                      </div>
                      <div className="shrink-0 text-right font-mono-num">
                        {typeof q.usedPercent === 'number' && (
                          <div className="text-[11.5px] font-semibold text-zinc-200">
                            {q.usedPercent}%
                          </div>
                        )}
                        {typeof q.todayTokens === 'number' && q.todayTokens > 0 && (
                          <div className="text-[10.5px] text-zinc-400">
                            {formatTokens(q.todayTokens)} tok
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Hook Path & Auto-Approve Toggle */}
              {(() => {
                const claudeInstalled = Boolean(hookStatus?.claudeCodeInstalled);
                const workbuddyInstalled = Boolean(hookStatus?.workbuddyInstalled);
                const policyNeedsSync =
                  (claudeInstalled &&
                    hookStatus?.autoApproveLowRisk !== hookAutoApproveLowRisk) ||
                  (workbuddyInstalled &&
                    (hookStatus?.workbuddyAutoApproveLowRisk ??
                      hookStatus?.autoApproveLowRisk) !== hookAutoApproveLowRisk);

                const syncInstalledPolicies = async (nextAutoApprove: boolean) => {
                  if (hookBusy) return;
                  let updated = false;
                  if (claudeInstalled) {
                    const res = await installClaudeHooks(nextAutoApprove);
                    if (res?.ok) updated = true;
                  }
                  if (workbuddyInstalled) {
                    const res = await installWorkbuddyHooks(nextAutoApprove);
                    if (res?.ok) updated = true;
                  }
                  if (updated) {
                    showToast(
                      nextAutoApprove
                        ? '已更新策略：低危工具自动放行'
                        : '已更新策略：严格拦截确认',
                    );
                  }
                };

                const handleToggleAutoApprove = async () => {
                  if (hookBusy) return;
                  const next = !hookAutoApproveLowRisk;
                  setHookAutoApproveLowRisk(next);
                  if (claudeInstalled || workbuddyInstalled) {
                    await syncInstalledPolicies(next);
                  }
                };

                const hookTargets = [
                  {
                    id: 'claude-code',
                    label: 'Claude Code',
                    installed: claudeInstalled,
                    settingsPath: hookStatus?.claudeSettingsPath ?? '~/.claude/settings.json',
                    onInstall: () => void installClaudeHooks(hookAutoApproveLowRisk),
                    onUninstall: () => void uninstallClaudeHooks(),
                    installText: '一键安装 Claude Code Hooks',
                    uninstallText: '卸载 Claude Code Hooks',
                  },
                  {
                    id: 'workbuddy',
                    label: 'WorkBuddy',
                    installed: workbuddyInstalled,
                    settingsPath:
                      hookStatus?.workbuddySettingsPath ?? '~/.workbuddy/settings.json',
                    onInstall: () => void installWorkbuddyHooks(hookAutoApproveLowRisk),
                    onUninstall: () => void uninstallWorkbuddyHooks(),
                    installText: '一键安装 WorkBuddy Hooks',
                    uninstallText: '卸载 WorkBuddy Hooks',
                  },
                ];

                return (
                  <div className="space-y-3 rounded-xl bg-black/40 p-3.5 ring-1 ring-white/[0.07]">
                    {/* Side-by-side Claude Code & WorkBuddy Hook Cards */}
                    <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                      {hookTargets.map((target) => (
                        <div
                          key={target.id}
                          className="flex flex-col justify-between gap-2.5 rounded-xl bg-white/[0.03] p-3 ring-1 ring-white/[0.07]"
                        >
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[12.5px] font-semibold text-zinc-100">
                                {target.label}
                              </span>
                              {target.installed ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300 ring-1 ring-emerald-400/25">
                                  <CheckCircle2 className="h-2.5 w-2.5" />
                                  已接入
                                </span>
                              ) : (
                                <span className="inline-flex items-center rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] text-zinc-400 ring-1 ring-white/[0.08]">
                                  未接入
                                </span>
                              )}
                            </div>
                            <code
                              title={target.settingsPath}
                              className="block truncate rounded-md bg-white/[0.05] px-2 py-1 font-mono-num text-[11px] text-zinc-300"
                            >
                              {target.settingsPath}
                            </code>
                          </div>

                          {target.installed ? (
                            <button
                              type="button"
                              disabled={hookBusy}
                              onClick={target.onUninstall}
                              className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-red-500/15 px-3 py-1.5 text-[11.5px] font-medium text-red-300 ring-1 ring-red-400/25 transition hover:bg-red-500/25 disabled:opacity-50"
                            >
                              <Unplug className="h-3.5 w-3.5" />
                              <span>{hookBusy ? '处理中...' : target.uninstallText}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={hookBusy}
                              onClick={target.onInstall}
                              className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-zinc-100 px-3 py-1.5 text-[11.5px] font-semibold text-zinc-950 transition hover:bg-white active:scale-95 disabled:opacity-50"
                            >
                              <Plug className="h-3.5 w-3.5" />
                              <span>{hookBusy ? '写入配置中...' : target.installText}</span>
                            </button>
                          )}
                        </div>
                      ))}
                    </div>

                    {/* Auto-Approve Low-Risk Toggle */}
                    <div className="flex items-center justify-between gap-3 pt-0.5">
                      <div>
                        <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-zinc-200">
                          <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                          <span>低危工具自动放行</span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-zinc-400">
                          Read / Glob / Grep 等只读检索自动放行，仅拦截 Bash / Write / Edit 等变更操作；已安装态切换将直接同步重装生效。
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {policyNeedsSync && (
                          <button
                            type="button"
                            disabled={hookBusy}
                            onClick={() => void syncInstalledPolicies(hookAutoApproveLowRisk)}
                            className="cursor-pointer rounded-lg bg-sky-500/20 px-2.5 py-1 text-[11px] font-medium text-sky-300 ring-1 ring-sky-400/30 transition hover:bg-sky-500/30 disabled:opacity-50"
                          >
                            {hookBusy ? '更新中...' : '更新策略'}
                          </button>
                        )}
                        <button
                          type="button"
                          role="switch"
                          disabled={hookBusy}
                          aria-checked={hookAutoApproveLowRisk}
                          onClick={() => void handleToggleAutoApprove()}
                          className={`relative h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors disabled:opacity-50 ${
                            hookAutoApproveLowRisk ? 'bg-emerald-500' : 'bg-zinc-700'
                          }`}
                        >
                          <span
                            className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-transform ${
                              hookAutoApproveLowRisk ? 'left-[22px]' : 'left-0.5'
                            }`}
                          />
                        </button>
                      </div>
                    </div>

                    {/* Auto Mode Safety Fallback Notice */}
                    <div className="flex items-start gap-2 rounded-lg bg-emerald-500/[0.07] px-3 py-2 text-[11px] leading-relaxed text-emerald-200/90 ring-1 ring-emerald-400/20">
                      <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      <span>
                        已启用 Auto Mode 安全兜底（Claude{' '}
                        <code className="rounded bg-white/10 px-1 py-0.5 font-mono-num text-[10.5px] text-emerald-100">
                          auto
                        </code>{' '}
                        /{' '}
                        <code className="rounded bg-white/10 px-1 py-0.5 font-mono-num text-[10.5px] text-emerald-100">
                          bypassPermissions
                        </code>{' '}
                        模式下日常读写与常规命令自动放行，仅命中{' '}
                        <code className="rounded bg-white/10 px-1 py-0.5 font-mono-num text-[10.5px] text-amber-200">
                          rm -rf
                        </code>{' '}
                        /{' '}
                        <code className="rounded bg-white/10 px-1 py-0.5 font-mono-num text-[10.5px] text-amber-200">
                          git push --force
                        </code>{' '}
                        /{' '}
                        <code className="rounded bg-white/10 px-1 py-0.5 font-mono-num text-[10.5px] text-amber-200">
                          DROP TABLE
                        </code>{' '}
                        等高危正则时弹灵动岛确认）
                      </span>
                    </div>

                    {hookMessage && (
                      <div className="text-[11.5px] text-emerald-300">{hookMessage}</div>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* Quick Presets */}
            <div className="grid grid-cols-3 gap-2.5">
              {LLM_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setBaseUrl(preset.baseUrl);
                    setDefaultModel(preset.defaultModel);
                    setVisionModel(preset.visionModel);
                    showToast(`已填入 ${preset.label} 预设参数，点击下方保存生效`);
                  }}
                  className="flex cursor-pointer flex-col items-start rounded-2xl bg-[#121317] p-3.5 text-left ring-1 ring-white/[0.08] transition hover:bg-white/[0.06] hover:ring-white/18"
                >
                  <span className="text-[13px] font-semibold text-zinc-100">{preset.label}</span>
                  <span className="mt-1 text-[11px] text-zinc-400">{preset.hint}</span>
                </button>
              ))}
            </div>

            {/* Endpoint & Models Form */}
            <div className="space-y-4 rounded-2xl bg-[#121317] p-5 ring-1 ring-white/[0.08]">
              <div className="space-y-1.5">
                <label className="text-[12px] font-medium text-zinc-300">API Base URL</label>
                <input
                  type="text"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://api.openai.com/v1"
                  className="w-full rounded-xl bg-black/50 px-3 py-2 font-mono-num text-[12.5px] text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-[12px] font-medium text-zinc-300">默认文本模型</label>
                  <input
                    type="text"
                    value={defaultModel}
                    onChange={(e) => setDefaultModel(e.target.value)}
                    placeholder="deepseek-chat"
                    className="w-full rounded-xl bg-black/50 px-3 py-2 font-mono-num text-[12.5px] text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-[12px] font-medium text-zinc-300">
                    默认视觉模型 (Vision)
                  </label>
                  <input
                    type="text"
                    value={visionModel}
                    onChange={(e) => setVisionModel(e.target.value)}
                    placeholder="gpt-4o"
                    className="w-full rounded-xl bg-black/50 px-3 py-2 font-mono-num text-[12.5px] text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                  />
                </div>
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveLlm()}
                  className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl bg-zinc-100 px-4 py-2 text-[12px] font-semibold text-zinc-950 transition hover:bg-white active:scale-97 disabled:opacity-50"
                >
                  保存模型配置
                </button>
              </div>
            </div>

            {/* Keyring API Key Card */}
            <div className="space-y-3 rounded-2xl bg-[#121317] p-5 ring-1 ring-white/[0.08]">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Lock className="h-4 w-4 shrink-0 text-zinc-300" />
                  <span className="text-[13px] font-semibold text-zinc-100">
                    API Key（系统钥匙串加密托管）
                  </span>
                </div>

                {settings.llm.hasApiKey ? (
                  <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300 ring-1 ring-emerald-400/30">
                    <Check className="h-3 w-3 shrink-0" />
                    已安全存入系统钥匙串
                  </span>
                ) : (
                  <span className="shrink-0 whitespace-nowrap rounded-full bg-white/[0.06] px-2.5 py-0.5 text-[11px] text-zinc-400 ring-1 ring-white/[0.08]">
                    尚未配置密钥
                  </span>
                )}
              </div>

              <p className="text-[11.5px] leading-relaxed text-zinc-400">
                密钥仅写入 Windows Credential Manager / macOS Keychain，配置文件中绝不保存明文，也不支持明文回显。
              </p>

              <div className="flex items-center gap-2">
                <input
                  type="password"
                  autoComplete="off"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder={
                    settings.llm.hasApiKey
                      ? '输入新 Key 以覆盖当前钥匙串凭证...'
                      : 'sk-...'
                  }
                  className="min-w-0 flex-1 rounded-xl bg-black/50 px-3 py-2 font-mono-num text-[12.5px] text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                />
                <button
                  type="button"
                  disabled={saving || !apiKeyInput.trim()}
                  onClick={() => void handleSaveApiKey()}
                  className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl bg-white/[0.12] px-4 py-2 text-[12px] font-medium text-zinc-100 ring-1 ring-white/12 transition hover:bg-white/[0.18] disabled:opacity-40"
                >
                  加密保存
                </button>
                {settings.llm.hasApiKey && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleClearApiKey()}
                    className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl px-3 py-2 text-[12px] text-zinc-400 transition hover:bg-red-500/15 hover:text-red-300"
                  >
                    清除
                  </button>
                )}
              </div>
            </div>

            {/* Speech-to-Text & Offline Model Management Card (M16) */}
            <div className="space-y-4 rounded-2xl bg-[#121317] p-5 ring-1 ring-white/[0.08]">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Mic className="h-4 w-4 shrink-0 text-emerald-300" />
                  <span className="text-[13.5px] font-semibold text-zinc-100">
                    语音转写与离线模型 (STT)
                  </span>
                </div>
                <span className="shrink-0 whitespace-nowrap rounded-full bg-white/[0.06] px-2.5 py-0.5 text-[10.5px] text-zinc-300 ring-1 ring-white/[0.08]">
                  会议纪要双引擎
                </span>
              </div>

              {/* Default Mode & Default Audio Source */}
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-[11.5px] font-medium text-zinc-300">默认转写模式</label>
                  <div className="grid grid-cols-2 gap-1 rounded-xl bg-black/45 p-1 ring-1 ring-white/[0.08]">
                    <button
                      type="button"
                      onClick={() => void handleUpdateSttMode('cloud')}
                      className={`flex cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-lg py-1.5 text-[11.5px] font-medium transition ${
                        sttSettings.mode === 'cloud'
                          ? 'bg-sky-500/20 text-sky-200 ring-1 ring-sky-400/35'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      <Cloud className="h-3.5 w-3.5 shrink-0" />
                      <span>云端 Whisper</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleUpdateSttMode('local')}
                      className={`flex cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-lg py-1.5 text-[11.5px] font-medium transition ${
                        sttSettings.mode === 'local'
                          ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/35'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      <Cpu className="h-3.5 w-3.5 shrink-0" />
                      <span>本地离线 ~{activeOfflineSizeMb}MB</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[11.5px] font-medium text-zinc-300">默认录音来源</label>
                  <div className="grid grid-cols-2 gap-1 rounded-xl bg-black/45 p-1 ring-1 ring-white/[0.08]">
                    <button
                      type="button"
                      onClick={() => void handleUpdateSttAudioSource('system_and_mic')}
                      className={`flex cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-lg py-1.5 text-[11.5px] font-medium transition ${
                        sttSettings.audioSource === 'system_and_mic'
                          ? 'bg-white/[0.14] text-zinc-100 ring-1 ring-white/15'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      <Volume2 className="h-3.5 w-3.5 shrink-0" />
                      <span>系统声 + 麦</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleUpdateSttAudioSource('mic_only')}
                      className={`flex cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-lg py-1.5 text-[11.5px] font-medium transition ${
                        sttSettings.audioSource === 'mic_only'
                          ? 'bg-white/[0.14] text-zinc-100 ring-1 ring-white/15'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      <Mic className="h-3.5 w-3.5 shrink-0" />
                      <span>仅麦克风</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Cloud Whisper API Independent Config */}
              <div className="space-y-3 rounded-xl bg-black/30 p-3.5 ring-1 ring-white/[0.06]">
                <div className="text-[12px] font-medium text-zinc-200">
                  云端 STT 独立配置（留空项自动复用上方 LLM 配置）
                </div>

                <div className="grid grid-cols-[1.4fr_1fr_0.6fr] gap-2.5">
                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">STT Base URL</label>
                    <input
                      type="text"
                      value={sttCloudBaseUrl}
                      onChange={(e) => setSttCloudBaseUrl(e.target.value)}
                      placeholder="留空复用 LLM Base URL"
                      className="w-full rounded-xl bg-black/50 px-3 py-1.5 font-mono-num text-[12px] text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">STT 模型</label>
                    <input
                      type="text"
                      value={sttCloudModel}
                      onChange={(e) => setSttCloudModel(e.target.value)}
                      placeholder="whisper-1"
                      className="w-full rounded-xl bg-black/50 px-3 py-1.5 font-mono-num text-[12px] text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">语种</label>
                    <input
                      type="text"
                      value={sttLanguage}
                      onChange={(e) => setSttLanguage(e.target.value)}
                      placeholder="zh"
                      className="w-full rounded-xl bg-black/50 px-3 py-1.5 font-mono-num text-[12px] text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                    />
                  </div>
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveSttCloudConfig()}
                    className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl bg-zinc-100 px-3.5 py-1.5 text-[11.5px] font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
                  >
                    保存 STT 参数
                  </button>
                </div>

                <div className="space-y-1.5 border-t border-white/[0.06] pt-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-medium text-zinc-300">
                      独立 STT API Key（选填）
                    </span>
                    {sttSettings.hasCloudApiKey ? (
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300 ring-1 ring-emerald-400/30">
                        已独立加密存储
                      </span>
                    ) : (
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] text-zinc-400">
                        留空时自动复用 LLM Key
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      autoComplete="off"
                      value={sttApiKeyInput}
                      onChange={(e) => setSttApiKeyInput(e.target.value)}
                      placeholder={
                        sttSettings.hasCloudApiKey
                          ? '输入新 STT Key 以覆盖...'
                          : '留空则自动复用上方 LLM API Key'
                      }
                      className="min-w-0 flex-1 rounded-xl bg-black/50 px-3 py-1.5 font-mono-num text-[12px] text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
                    />
                    <button
                      type="button"
                      disabled={saving || !sttApiKeyInput.trim()}
                      onClick={() => void handleSaveSttApiKey()}
                      className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl bg-white/[0.12] px-3.5 py-1.5 text-[11.5px] font-medium text-zinc-100 ring-1 ring-white/12 transition hover:bg-white/[0.18] disabled:opacity-40"
                    >
                      保存密钥
                    </button>
                    {sttSettings.hasCloudApiKey && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleClearSttApiKey()}
                        className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl px-2.5 py-1.5 text-[11.5px] text-zinc-400 transition hover:bg-red-500/15 hover:text-red-300"
                      >
                        清除
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Local Offline Model 3-Tier Selector & Management Sub-Card */}
              <div className="space-y-3 rounded-xl bg-emerald-500/[0.05] p-3.5 ring-1 ring-emerald-400/20">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12px] font-medium text-zinc-200">
                    离线 Whisper 模型档位（按需下载）
                  </span>
                  <span className="text-[10.5px] text-zinc-400">
                    中文会议推荐 Base 或 Small 以降低同音字误识别
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {OFFLINE_STT_MODELS.map((model) => {
                    const active = selectedOfflineModelId === model.id;
                    return (
                      <button
                        key={model.id}
                        type="button"
                        disabled={saving || Boolean(offlineModel?.downloading)}
                        onClick={() => void handleSelectOfflineModel(model.id)}
                        className={`flex cursor-pointer flex-col justify-between rounded-xl p-2.5 text-left ring-1 transition disabled:cursor-not-allowed disabled:opacity-60 ${
                          active
                            ? 'bg-emerald-500/15 ring-emerald-400/45'
                            : 'bg-black/35 ring-white/[0.08] hover:bg-white/[0.06]'
                        }`}
                      >
                        <div>
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="truncate text-[12px] font-semibold text-zinc-100">
                              {model.label}
                            </span>
                            <span className="font-mono-num shrink-0 whitespace-nowrap rounded-full bg-white/[0.08] px-1.5 py-0.5 text-[9.5px] text-zinc-300">
                              ~{model.sizeMb}MB
                            </span>
                          </div>
                          <span
                            className={`mt-1 inline-block whitespace-nowrap rounded-full px-1.5 py-0.5 text-[9.5px] font-medium ${
                              active
                                ? 'bg-emerald-400/20 text-emerald-200'
                                : 'bg-white/[0.06] text-zinc-400'
                            }`}
                          >
                            {model.badge}
                          </span>
                        </div>
                        <p className="mt-1.5 text-[10.5px] leading-snug text-zinc-400">
                          {model.summary}
                        </p>
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span
                        title={offlineModel?.name ?? selectedOfflineModelMeta.mockFullName}
                        className="min-w-0 truncate text-[12.5px] font-semibold text-zinc-100"
                      >
                        {offlineModel?.name ?? selectedOfflineModelMeta.mockFullName}
                      </span>
                      <span className="font-mono-num shrink-0 whitespace-nowrap rounded-full bg-white/[0.07] px-2 py-0.5 text-[10px] text-zinc-300">
                        ~{activeOfflineSizeMb} MB
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-zinc-400">
                      按需下载到本地，会议录音完全离线转写，零音频上传更私密
                    </p>
                  </div>

                  {offlineModel?.installed ? (
                    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-emerald-500/18 px-2.5 py-0.5 text-[10.5px] font-medium text-emerald-300 ring-1 ring-emerald-400/35">
                      <Check className="h-3 w-3 shrink-0" />
                      已安装
                    </span>
                  ) : offlineModel?.downloading ? (
                    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-sky-500/18 px-2.5 py-0.5 text-[10.5px] font-medium text-sky-300 ring-1 ring-sky-400/35">
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                      下载中
                    </span>
                  ) : (
                    <span className="shrink-0 whitespace-nowrap rounded-full bg-white/[0.06] px-2.5 py-0.5 text-[10.5px] text-zinc-400">
                      未下载
                    </span>
                  )}
                </div>

                {selectedOfflineModelId === 'whisper-tiny' && (
                  <p className="rounded-lg bg-amber-500/[0.08] px-2.5 py-1.5 text-[10.5px] text-amber-200/90 ring-1 ring-amber-400/20">
                    提示：当前选中 Tiny（~151MB），适合英文或快速草稿；若主要用于中文会议，建议切换至 Base（~290MB）或 Small（~967MB）提升中文识别准确率。
                  </p>
                )}

                {offlineModel?.downloading && (
                  <div className="space-y-1">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/50">
                      <div
                        className="h-full rounded-full bg-emerald-400 transition-all duration-200"
                        style={{
                          width: `${Math.max(2, Math.min(100, offlineModel.progress))}%`,
                        }}
                      />
                    </div>
                    <div className="flex items-center justify-between font-mono-num text-[10.5px] text-emerald-200/90">
                      <span>正在下载离线语音模型...</span>
                      <span>
                        {Math.round(offlineModel.progress)}% ·{' '}
                        {formatBytes(offlineModel.downloadedBytes)} /{' '}
                        {formatBytes(
                          offlineModel.totalBytes || activeOfflineSizeMb * 1024 * 1024,
                        )}
                      </span>
                    </div>
                  </div>
                )}

                {offlineModel?.error && (
                  <p className="rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                    {offlineModel.error}
                  </p>
                )}

                {offlineModel?.installed && offlineModel.path && (
                  <p className="truncate font-mono-num text-[10px] text-zinc-500">
                    模型路径：{offlineModel.path}
                  </p>
                )}

                <div className="flex items-center justify-end gap-2 pt-0.5">
                  {offlineModel?.installed ? (
                    <button
                      type="button"
                      onClick={() => void handleDeleteOfflineModel()}
                      className="flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl bg-red-500/15 px-3 py-1.5 text-[11.5px] font-medium text-red-200 ring-1 ring-red-400/25 transition hover:bg-red-500/25"
                    >
                      <Trash2 className="h-3.5 w-3.5 shrink-0" />
                      <span>删除释放空间</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={Boolean(offlineModel?.downloading)}
                      onClick={() => void handleDownloadOfflineModel()}
                      className="flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-400 px-3.5 py-1.5 text-[11.5px] font-semibold text-zinc-950 transition hover:bg-emerald-300 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {offlineModel?.downloading ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                          <span>下载中 ({Math.round(offlineModel.progress)}%)</span>
                        </>
                      ) : (
                        <>
                          <Download className="h-3.5 w-3.5 shrink-0" />
                          <span>一键下载离线模型 (~{activeOfflineSizeMb}MB)</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Local MCP Server Card */}
            <div className="space-y-3 rounded-2xl bg-[#121317] p-5 ring-1 ring-white/[0.08]">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400 animate-pulse" />
                    <span className="truncate text-[13.5px] font-semibold text-zinc-100">
                      本地 MCP Server（Claude Code / Cursor 桥接）
                    </span>
                  </div>
                  <div className="truncate font-mono-num text-[11px] text-zinc-400">
                    {mcpInfo?.endpointUrl ?? `http://127.0.0.1:${mcpInfo?.port ?? settings.mcpPort}/mcp`}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => void handleCopyMcp()}
                  className="flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl bg-zinc-100 px-3.5 py-2 text-[12px] font-semibold text-zinc-950 transition hover:bg-white active:scale-97"
                >
                  {copiedMcp ? (
                    <>
                      <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                      <span>已复制 JSON</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5 shrink-0" />
                      <span>一键复制 MCP 配置</span>
                    </>
                  )}
                </button>
              </div>

              <pre className="island-scroll max-h-[160px] overflow-auto rounded-xl bg-black/60 p-3 font-mono-num text-[11px] leading-relaxed text-zinc-200 ring-1 ring-white/[0.07]">
                {mcpInfo?.configSnippet ?? '正在加载本机 MCP 连接信息...'}
              </pre>

              <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                {[
                  ['island_report_status', '实时推送进度与 Token'],
                  ['island_request_approval', '弹出 P0 红色审批闸门'],
                  ['island_deliver_artifact', '成品自动投递 AirShelf'],
                  ['island_notify', '推送 3 秒轻量气泡提示'],
                ].map(([tool, desc]) => (
                  <div
                    key={tool}
                    className="flex flex-col rounded-xl bg-white/[0.03] px-3 py-2"
                  >
                    <code className="font-mono-num text-[10.5px] font-medium text-sky-300">
                      {tool}
                    </code>
                    <span className="mt-0.5 text-[10.5px] text-zinc-400">{desc}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Section 6: Demo & Integration Sandbox */}
        {section === 'sandbox' && (
          <div className="mx-auto max-w-[620px] space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-zinc-50">
                  演示与联调沙盒
                </h2>
                <p className="mt-1 text-[12.5px] text-zinc-400">
                  一键向主灵动岛注入真实 IPC 事件，完整验收 v0.1~v1.0 全部 14 大模块与五态仲裁体验。
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleResetDemo()}
                className="flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl bg-white/[0.07] px-3 py-1.5 text-[11.5px] font-medium text-zinc-200 ring-1 ring-white/10 transition hover:bg-white/[0.13]"
              >
                <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                <span>重置状态</span>
              </button>
            </div>

            {/* v1.0 Notification Guard Demos */}
            <div className="rounded-2xl bg-[#16130E] p-4 ring-1 ring-amber-400/25">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2 text-[13px] font-semibold text-zinc-50">
                  <Shield className="h-4 w-4 shrink-0 text-amber-300" />
                  <span className="truncate">v1.0 AI 消息降噪门卫演示（M13）</span>
                </div>
                <span className="shrink-0 whitespace-nowrap rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200">
                  P4 紧急横幅 · 折叠信箱
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void triggerDemoFoldedMessages()}
                  className="flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-white/[0.09] px-3 py-2 text-[11.5px] font-medium text-zinc-100 ring-1 ring-white/10 transition hover:bg-white/[0.16]"
                >
                  <Inbox className="h-3.5 w-3.5 shrink-0 text-sky-300" />
                  <span>投喂 3 条水群折叠消息</span>
                </button>

                <button
                  type="button"
                  onClick={() => void triggerDemoUrgentGuardAlert()}
                  className="flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-amber-400 px-3 py-2 text-[11.5px] font-semibold text-zinc-950 transition hover:bg-amber-300"
                >
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                  <span>触发 1 条紧急透传告警（老板/故障）</span>
                </button>
              </div>
            </div>

            {/* v0.5 Killer Feature Demos */}
            <div className="rounded-2xl bg-[#111518] p-4 ring-1 ring-emerald-400/20">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2 text-[13px] font-semibold text-zinc-50">
                  <ScrollText className="h-4 w-4 shrink-0 text-emerald-400" />
                  <span className="truncate">v0.5 王炸体验演示（隐形提词器 & 赛博打工搭子）</span>
                </div>
                <span className="shrink-0 whitespace-nowrap rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                  M06 · M07
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void triggerDemoTeleprompter()}
                  className="flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-zinc-100 px-3 py-2 text-[11.5px] font-semibold text-zinc-950 transition hover:bg-white"
                >
                  <ScrollText className="h-3.5 w-3.5 shrink-0" />
                  <span>打开防录屏隐形提词器</span>
                </button>

                <button
                  type="button"
                  onClick={() => void triggerDemoMeetingPrompt()}
                  className="flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-500/15 px-3 py-2 text-[11.5px] font-medium text-emerald-200 ring-1 ring-emerald-400/30 transition hover:bg-emerald-500/25"
                >
                  <Video className="h-3.5 w-3.5 shrink-0" />
                  <span>模拟视频会议自动弹窗</span>
                </button>

                <button
                  type="button"
                  onClick={() => void triggerDemoFlow()}
                  className="flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-white/[0.08] px-3 py-2 text-[11.5px] font-medium text-zinc-100 ring-1 ring-white/10 transition hover:bg-white/[0.14]"
                >
                  <Flame className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                  <span>模拟心流狂敲键盘 (Flow)</span>
                </button>

                <button
                  type="button"
                  onClick={() => void triggerDemoHydrate()}
                  className="flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-sky-500/15 px-3 py-2 text-[11.5px] font-medium text-sky-200 ring-1 ring-sky-400/30 transition hover:bg-sky-500/25"
                >
                  <Droplets className="h-3.5 w-3.5 shrink-0 text-sky-300" />
                  <span>模拟久坐端水杯提醒 (Hydrate)</span>
                </button>

                <button
                  type="button"
                  onClick={() => void triggerDemoPet()}
                  className="col-span-2 flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-white/[0.06] px-3 py-2 text-[11.5px] font-medium text-zinc-100 ring-1 ring-white/[0.09] transition hover:bg-white/[0.12]"
                >
                  <Heart className="h-3.5 w-3.5 shrink-0 text-rose-300" />
                  <span>摸头彩蛋互动（触发开心表情与俏皮冒泡）</span>
                </button>
              </div>
            </div>

            {/* v0.5 Final Suite Demos (M08-M12) */}
            <div className="rounded-2xl bg-[#111319] p-4 ring-1 ring-sky-400/20">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2 text-[13px] font-semibold text-zinc-50">
                  <Sparkles className="h-4 w-4 shrink-0 text-sky-300" />
                  <span className="truncate">v0.5 全家桶联动演示（AI 闪念 / 上下文 / HUD / 剪贴板）</span>
                </div>
                <span className="shrink-0 whitespace-nowrap rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-300">
                  M08 · M12
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void triggerDemoQuickAsk()}
                  className="flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-zinc-100 px-3 py-2 text-[11.5px] font-semibold text-zinc-950 transition hover:bg-white"
                >
                  <Sparkles className="h-3.5 w-3.5 shrink-0" />
                  <span>呼出全局 AI 闪念</span>
                </button>

                <button
                  type="button"
                  onClick={() => void triggerDemoSwitchContext()}
                  className="flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-sky-500/15 px-3 py-2 text-[11.5px] font-medium text-sky-200 ring-1 ring-sky-400/30 transition hover:bg-sky-500/25"
                >
                  <Layers className="h-3.5 w-3.5 shrink-0" />
                  <span>切换前台上下文 (Coding/设计/微信)</span>
                </button>

                <button
                  type="button"
                  onClick={() => void triggerDemoClipboardColor()}
                  className="flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-white/[0.08] px-3 py-2 text-[11.5px] font-medium text-zinc-100 ring-1 ring-white/10 transition hover:bg-white/[0.14]"
                >
                  <Clipboard className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                  <span>模拟写入新剪贴板色值</span>
                </button>

                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => void triggerDemoHud()}
                    className="flex flex-1 shrink-0 cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-white/[0.07] px-2 py-2 text-[11px] font-medium text-zinc-200 ring-1 ring-white/[0.08] hover:bg-white/[0.14]"
                  >
                    <Volume2 className="h-3.5 w-3.5 shrink-0" />
                    <span>音量 HUD</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void triggerDemoLowBatteryHud()}
                    className="flex flex-1 shrink-0 cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-red-500/15 px-2 py-2 text-[11px] font-medium text-red-200 ring-1 ring-red-400/25 hover:bg-red-500/25"
                  >
                    <BatteryLow className="h-3.5 w-3.5 shrink-0" />
                    <span>低电量 HUD</span>
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              {/* Media Demo */}
              <div className="flex flex-col justify-between rounded-2xl bg-[#121317] p-4 ring-1 ring-white/[0.08]">
                <div>
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                    <Disc3 className="h-4 w-4 text-sky-400" />
                    <span>系统媒体 + 贴底歌词</span>
                  </div>
                  <p className="mt-1.5 text-[11.5px] leading-relaxed text-zinc-400">
                    模拟 Spotify / 网易云播放状态、动态 4 柱频谱与搭子戴耳机摇摆。
                  </p>
                </div>
                <div className="mt-4 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => void triggerDemoMedia(0)}
                    className="flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg bg-zinc-100 px-2.5 py-1.5 text-[11px] font-semibold text-zinc-950 hover:bg-white"
                  >
                    <Play className="h-3 w-3 shrink-0 fill-current" />
                    播放曲目 A
                  </button>
                  <button
                    type="button"
                    onClick={() => void triggerDemoMedia(1)}
                    className="shrink-0 cursor-pointer whitespace-nowrap rounded-lg bg-white/[0.08] px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-white/[0.14]"
                  >
                    切到曲目 B
                  </button>
                  <button
                    type="button"
                    onClick={() => void stopDemoMedia()}
                    className="flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-[11px] text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200"
                  >
                    <Square className="h-2.5 w-2.5 shrink-0 fill-current" />
                    停止
                  </button>
                </div>
              </div>

              {/* Agent Radar & Split Demo */}
              <div className="flex flex-col justify-between rounded-2xl bg-[#121317] p-4 ring-1 ring-white/[0.08]">
                <div>
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                    <Cpu className="h-4 w-4 text-amber-300" />
                    <span>Agent 雷达 & 分体副岛</span>
                  </div>
                  <p className="mt-1.5 text-[11.5px] leading-relaxed text-zinc-400">
                    推入 Claude Code 渐进任务流；搭子自动戴安全帽敲键盘，听歌时分裂副岛。
                  </p>
                </div>
                <div className="mt-4">
                  <button
                    type="button"
                    onClick={() => void triggerDemoAgentFlow()}
                    className="w-full cursor-pointer rounded-lg bg-white/[0.1] px-3 py-1.5 text-[11.5px] font-medium text-zinc-100 ring-1 ring-white/10 transition hover:bg-white/[0.16]"
                  >
                    推入 Agent 实时任务流
                  </button>
                </div>
              </div>

              {/* P0 Approval Modal Demo */}
              <div className="flex flex-col justify-between rounded-2xl bg-[#171113] p-4 ring-1 ring-red-500/25">
                <div>
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-red-200">
                    <ShieldAlert className="h-4 w-4 text-red-400" />
                    <span>P0 高危 MCP 审批闸门</span>
                  </div>
                  <p className="mt-1.5 text-[11.5px] leading-relaxed text-zinc-400">
                    最高优先级立刻抢占灵动岛，展示红色呼吸光晕与 Esc / Enter 决策闸门。
                  </p>
                </div>
                <div className="mt-4">
                  <button
                    type="button"
                    onClick={() => void triggerDemoApproval()}
                    className="w-full cursor-pointer rounded-lg bg-red-500/90 px-3 py-1.5 text-[11.5px] font-semibold text-white transition hover:bg-red-500"
                  >
                    触发高危删除审批弹窗
                  </button>
                </div>
              </div>

              {/* Drag Morph & Magic Slot Demo */}
              <div className="flex flex-col justify-between rounded-2xl bg-[#121317] p-4 ring-1 ring-white/[0.08]">
                <div>
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                    <Sparkles className="h-4 w-4 text-sky-300" />
                    <span>磁吸吞吐 & Magic Slot</span>
                  </div>
                  <p className="mt-1.5 text-[11.5px] leading-relaxed text-zinc-400">
                    模拟拖拽文件靠近顶部张开双区，或直接投入素材触发流式 AI 吐卡。
                  </p>
                </div>
                <div className="mt-4 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => void triggerDemoDragWake(true)}
                    className="flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg bg-white/[0.1] px-2.5 py-1.5 text-[11px] font-medium text-zinc-100 hover:bg-white/[0.16]"
                  >
                    <Upload className="h-3 w-3 shrink-0" />
                    唤醒磁吸区
                  </button>
                  <button
                    type="button"
                    onClick={() => void triggerDemoMagicDrop()}
                    className="shrink-0 cursor-pointer whitespace-nowrap rounded-lg bg-sky-400/20 px-2.5 py-1.5 text-[11px] font-medium text-sky-200 ring-1 ring-sky-400/30 hover:bg-sky-400/30"
                  >
                    跑 AI 魔法槽
                  </button>
                  <button
                    type="button"
                    onClick={() => void triggerDemoShelfDrop()}
                    className="shrink-0 cursor-pointer whitespace-nowrap rounded-lg bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-zinc-300 hover:bg-white/[0.12]"
                  >
                    入暂存架
                  </button>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-2xl bg-[#121317] px-4 py-3 ring-1 ring-white/[0.08]">
              <span className="text-[12px] text-zinc-300">瞬态胶囊验证（自动消退）</span>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => void triggerDemoNotify()}
                  className="shrink-0 cursor-pointer whitespace-nowrap rounded-lg bg-white/[0.07] px-3 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-white/[0.13]"
                >
                  推送 3s 通知气泡
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
