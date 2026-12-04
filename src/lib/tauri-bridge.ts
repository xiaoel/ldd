import {
  COMMANDS,
  EVENTS,
  type AgentTaskState,
  type AiToolQuotaStatus,
  type AppSettings,
  type AvDeviceState,
  type CalendarEvent,
  type ClipboardItem,
  type CommandContractMap,
  type CommandName,
  type CustomCompanionItem,
  type DailyStatsSummary,
  type DisplayMetrics,
  type DockEdge,
  type EventName,
  type EventPayloadMap,
  type ForegroundContext,
  type GuardIngestPayload,
  type GuardListenerStatus,
  type GuardMessage,
  type GuardMessagePriority,
  type GuardSettings,
  type HookInstallResult,
  type HookInstallStatus,
  type McpConnectionInfo,
  type MediaSnapshot,
  type MeetingAudioSource,
  type MeetingNote,
  type MeetingRecorderState,
  type MemoItem,
  type OfflineModelStatus,
  type PartialAppSettings,
  type QuickAskRequest,
  type SaveCustomCompanionPayload,
  type ShelfItem,
  type SkillExportResult,
  type SkillImportResult,
  type SkillManifest,
  type SkillUpsertPayload,
  type SttMode,
  type SttSettings,
  type SystemMetrics,
  type TeleprompterAssistMode,
  type TeleprompterAssistRequest,
  type TeleprompterScriptPayload,
  type UpdateDownloadProgress,
  type UpdateInfo,
  type WoodenFishTapResult,
  type WorkLifeSettings,
} from '@contracts/ipc';
import { guessKindFromMime, guessMimeFromName } from './format';
import { getOfflineSttModelMeta, type OfflineSttModelId } from './stt-models';
import { DEFAULT_WORKLIFE_SETTINGS } from './worklife';

export { DEFAULT_WORKLIFE_SETTINGS };

export type UnlistenFn = () => void;

export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return '__TAURI_INTERNALS__' in window || '__TAURI__' in window;
}

// ============================================================================
// Cross-Window & Local Event Bus (Supports Browser Preview & Demo Sandbox)
// ============================================================================

const DEMO_CHANNEL_NAME = 'island-ai-bridge-sync-v1';
const TELEPROMPTER_SCRIPT_SYNC_EVENT = 'island://teleprompter-script-updated';
const COMPANION_PET_SYNC_EVENT = 'island://companion-pet-trigger';
const DEMO_RESET_SYNC_EVENT = 'island://demo-reset';
const DEMO_OPEN_SETTINGS_EVENT = 'island://demo-open-settings';

type GenericListener = (payload: unknown) => void;
const localListeners = new Map<string, Set<GenericListener>>();

let broadcastChannel: BroadcastChannel | null = null;
function getBroadcastChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
    return null;
  }
  if (!broadcastChannel) {
    try {
      broadcastChannel = new BroadcastChannel(DEMO_CHANNEL_NAME);
      broadcastChannel.onmessage = (ev: MessageEvent) => {
        const data = ev.data as { event?: string; payload?: unknown } | null;
        if (data?.event) {
          dispatchLocalEvent(data.event, data.payload);
        }
      };
    } catch (err) {
      console.warn('[tauri-bridge] BroadcastChannel init failed:', err);
      return null;
    }
  }
  return broadcastChannel;
}

function dispatchLocalEvent(event: string, payload: unknown): void {
  const set = localListeners.get(event);
  if (!set) return;
  for (const fn of set) {
    try {
      fn(payload);
    } catch (err) {
      console.warn(`[tauri-bridge] local listener for "${event}" threw:`, err);
    }
  }
}

export function subscribeLocalEvent(event: string, handler: GenericListener): UnlistenFn {
  getBroadcastChannel();
  let set = localListeners.get(event);
  if (!set) {
    set = new Set();
    localListeners.set(event, set);
  }
  set.add(handler);
  return () => {
    set?.delete(handler);
  };
}

async function emitInternalCrossWindow(event: string, payload: unknown): Promise<void> {
  if (isTauriRuntime()) {
    try {
      const { emit } = await import('@tauri-apps/api/event');
      await emit(event, payload);
      return;
    } catch (err) {
      console.warn(
        `[tauri-bridge] Tauri emit("${event}") failed, falling back to local/BroadcastChannel:`,
        err,
      );
    }
  }
  dispatchLocalEvent(event, payload);
  try {
    getBroadcastChannel()?.postMessage({ event, payload });
  } catch (err) {
    console.warn(`[tauri-bridge] BroadcastChannel.postMessage("${event}") failed:`, err);
  }
}

async function listenInternalCrossWindow<T>(
  event: string,
  handler: (payload: T) => void,
): Promise<UnlistenFn> {
  if (isTauriRuntime()) {
    try {
      const { listen } = await import('@tauri-apps/api/event');
      return await listen<T>(event, (ev) => {
        handler(ev.payload);
      });
    } catch (err) {
      console.warn(
        `[tauri-bridge] Tauri listen("${event}") failed, falling back to local/BroadcastChannel:`,
        err,
      );
    }
  }
  return subscribeLocalEvent(event, (p) => {
    handler(p as T);
  });
}

/**
 * Emit an IslandAI event across windows (Tauri emit + local/BroadcastChannel fallback).
 * Used primarily by Settings Demo Sandbox and browser mock runtime.
 */
export async function emitBridgeEvent<K extends EventName>(
  event: K,
  payload: EventPayloadMap[K],
): Promise<void> {
  await emitInternalCrossWindow(event, payload);
}

export async function broadcastSettingsUpdated(settings: AppSettings): Promise<void> {
  await emitInternalCrossWindow(EVENTS.SETTINGS_UPDATED, settings);
}

export async function listenSettingsUpdated(
  handler: (settings: AppSettings) => void,
): Promise<UnlistenFn> {
  return listenInternalCrossWindow<AppSettings>(EVENTS.SETTINGS_UPDATED, handler);
}

export async function broadcastTeleprompterScriptUpdated(
  payload: TeleprompterScriptPayload,
): Promise<void> {
  await emitInternalCrossWindow(TELEPROMPTER_SCRIPT_SYNC_EVENT, payload);
}

export async function listenTeleprompterScriptUpdated(
  handler: (payload: TeleprompterScriptPayload) => void,
): Promise<UnlistenFn> {
  return listenInternalCrossWindow<TeleprompterScriptPayload>(
    TELEPROMPTER_SCRIPT_SYNC_EVENT,
    handler,
  );
}

export async function triggerCompanionPetBroadcast(): Promise<void> {
  await emitInternalCrossWindow(COMPANION_PET_SYNC_EVENT, { at: Date.now() });
}

export async function listenCompanionPetBroadcast(
  handler: () => void,
): Promise<UnlistenFn> {
  return listenInternalCrossWindow<{ at: number }>(COMPANION_PET_SYNC_EVENT, () => {
    handler();
  });
}

function clearMockMeetingTimers(): void {
  if (mockMeetingTickTimer !== null) {
    window.clearInterval(mockMeetingTickTimer);
    mockMeetingTickTimer = null;
  }
  if (mockMeetingTranscriptTimer !== null) {
    window.clearInterval(mockMeetingTranscriptTimer);
    mockMeetingTranscriptTimer = null;
  }
}

export async function triggerDemoResetBroadcast(): Promise<void> {
  clearMockMeetingTimers();
  if (mockMeetingRecorder.isRecording) {
    mockMeetingRecorder = {
      ...mockMeetingRecorder,
      activeNoteId: undefined,
      isRecording: false,
      isPaused: false,
      audioLevel: 0,
      liveTranscript: '',
      statusText: undefined,
    };
    void emitBridgeEvent(EVENTS.MEETING_STATE_UPDATED, { ...mockMeetingRecorder });
  }
  await emitInternalCrossWindow(DEMO_RESET_SYNC_EVENT, { at: Date.now() });
}

export async function listenDemoResetBroadcast(
  handler: () => void,
): Promise<UnlistenFn> {
  return listenInternalCrossWindow<{ at: number }>(DEMO_RESET_SYNC_EVENT, () => {
    handler();
  });
}

export function listenDemoOpenSettings(handler: () => void): UnlistenFn {
  return subscribeLocalEvent(DEMO_OPEN_SETTINGS_EVENT, () => {
    handler();
  });
}

// ============================================================================
// Mock Runtime Store (Pure Browser Preview Fallback)
// ============================================================================

const MOCK_SETTINGS_STORAGE_KEY = 'island-ai-mock-settings-v1';
const MOCK_TELEPROMPTER_STORAGE_KEY = 'island-ai-mock-teleprompter-v1';
const MOCK_CUSTOM_COMPANIONS_STORAGE_KEY = 'island-ai-mock-custom-companions-v1';
const MOCK_1PX_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

export const DEFAULT_GUARD_SETTINGS: GuardSettings = {
  enabled: true,
  urgentKeywords: ['紧急', '线上故障', '崩溃', 'P0', '老板', '审批', '宕机'],
  mutedSources: [],
  autoSummarizeCount: 5,
};

export const DEFAULT_STT_SETTINGS: SttSettings = {
  mode: 'cloud',
  audioSource: 'system_and_mic',
  cloudBaseUrl: '',
  cloudModel: 'whisper-1',
  language: 'zh',
  localModelId: 'whisper-tiny',
  hasCloudApiKey: false,
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  launchAtStartup: false,
  locale: 'zh-CN',
  toggleShortcut: 'Alt+Space',
  quickAskShortcut: 'Alt+Shift+Space',
  teleprompterShortcut: 'Alt+Shift+T',
  mcpPort: 37421,
  llm: {
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    visionModel: 'gpt-4o',
    hasApiKey: false,
  },
  layout: {
    displayIndex: 0,
    topOffsetPx: 6,
    dockEdge: 'top',
    dockPositionRatio: 0.5,
    sideAutoRetract: false,
    autoHideInFullscreen: true,
    fullscreenWhitelist: ['Code.exe', 'Cursor.exe', 'WindowsTerminal.exe'],
    showLyrics: true,
    companionPreset: 'cat',
    singingPraiseSound: false,
    clickToExpand: true,
  },
  teleprompter: {
    excludeFromCapture: true,
    autoPromptOnMeeting: true,
    fontSizePx: 16,
    opacity: 0.88,
    scrollSpeed: 1,
  },
  calendar: {
    enabled: false,
    icsUrl: '',
    refreshMinutes: 15,
  },
  guard: structuredClone(DEFAULT_GUARD_SETTINGS),
  stt: structuredClone(DEFAULT_STT_SETTINGS),
  worklife: structuredClone(DEFAULT_WORKLIFE_SETTINGS),
};

export const DEFAULT_TELEPROMPTER_SCRIPT: TeleprompterScriptPayload = {
  script:
    '大家好，今天用 60 秒带大家看一款真正长在屏幕顶部的 AI 桌面中枢 —— IslandAI。\n\n' +
    '平时写代码、做设计、开线上会议时，我们总要在十几个窗口之间反复切屏。\n\n' +
    '现在只需要把图片、表格或文案往屏幕顶部一拖，左半区直接收纳进 AirShelf，右半区丢进 Magic Slot 秒级流式出图提词、提炼洞察。\n\n' +
    '更关键的是，当 Claude Code 或 Cursor 在后台跑任务时，灵动岛实时展示进度环；一旦涉及删文件等高危命令，P0 红色审批闸门立刻拦截。\n\n' +
    '而此刻你正在看的这段流畅口播，其实就来自摄像头正下方的「防录屏隐形 AI 提词器」—— 共享屏幕和录屏软件里完全隐身，只有我自己肉眼可见。',
  contextNotes:
    '产品名：IslandAI（Tauri v2 跨平台 AI 灵动岛）\n核心亮点：固定大画布透明穿透不抢焦点、AirShelf 原生拖拽、Magic Slot 流式 Skill、本地 MCP P0 安全审批、防录屏隐形 AI 提词器、赛博打工搭子。',
};

export const BUILTIN_MOCK_SKILLS: SkillManifest[] = [
  {
    id: 'builtin.image.luxury-prompt',
    version: '1.0.0',
    name: '反推高奢提示词',
    icon: 'sparkles',
    description: '拆解构图、光影与材质，输出可复用的中英双语视觉提示词',
    acceptMime: ['image/*'],
    executor: { type: 'llm_vision', modelTier: 'vision_default' },
    output: { mode: 'text_card', autoCopy: false, allowPasteBack: true },
    author: 'IslandAI',
    shareable: true,
    builtin: true,
  },
  {
    id: 'builtin.image.ocr',
    version: '1.0.0',
    name: 'OCR 精准提字',
    icon: 'scan-text',
    description: '高保真提取图片中的排版文字、表格与代码片段',
    acceptMime: ['image/*'],
    executor: { type: 'llm_vision', modelTier: 'vision_default' },
    output: { mode: 'text_card', autoCopy: true, allowPasteBack: true },
    author: 'IslandAI',
    shareable: true,
    builtin: true,
  },
  {
    id: 'builtin.doc.insight',
    version: '1.0.0',
    name: '表格核心洞察',
    icon: 'file-spreadsheet',
    description: '解析 CSV / Excel / PDF 提炼关键指标、异常趋势与行动建议',
    acceptMime: [
      'text/csv',
      'application/pdf',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ],
    executor: { type: 'llm_text', modelTier: 'default' },
    output: { mode: 'text_card', autoCopy: false, allowPasteBack: false },
    author: 'IslandAI',
    shareable: true,
    builtin: true,
  },
  {
    id: 'builtin.text.polish',
    version: '1.0.0',
    name: '去 AI 味润色',
    icon: 'wand-sparkles',
    description: '消除机械过渡词，重构为克制自然、有呼吸感的人类表达',
    acceptMime: ['text/plain', 'text/markdown', 'text/*'],
    executor: { type: 'llm_text', modelTier: 'default' },
    output: { mode: 'text_card', autoCopy: false, allowPasteBack: true },
    author: 'IslandAI',
    shareable: true,
    builtin: true,
  },
  {
    id: 'builtin.text.translate',
    version: '1.0.0',
    name: '精准中英互译',
    icon: 'languages',
    description: '保持专业术语与原意语境的地道中英双语互译',
    acceptMime: ['text/plain', 'text/markdown', 'text/*'],
    executor: { type: 'llm_text', modelTier: 'fast' },
    output: { mode: 'text_card', autoCopy: false, allowPasteBack: true },
    author: 'IslandAI',
    shareable: true,
    builtin: true,
  },
  {
    id: 'builtin.text.todos',
    version: '1.0.0',
    name: '提炼行动待办',
    icon: 'list-checks',
    description: '从长文本、会议纪要或聊天记录中提炼结构化行动项与负责人',
    acceptMime: ['text/plain', 'text/markdown', 'text/*'],
    executor: { type: 'llm_text', modelTier: 'fast' },
    output: { mode: 'text_card', autoCopy: false, allowPasteBack: true },
    author: 'IslandAI',
    shareable: true,
    builtin: true,
  },
  {
    id: 'builtin.work.report',
    version: '1.0.0',
    name: '周报 / 日报一键生成',
    icon: 'file-text',
    description: '自动汇总备忘录与会议纪要，输出结构化 Markdown 工作周报/日报',
    acceptMime: ['text/plain', 'text/markdown', 'text/*'],
    executor: { type: 'llm_text', modelTier: 'default' },
    output: { mode: 'text_card', autoCopy: false, allowPasteBack: true },
    author: 'IslandAI',
    shareable: true,
    builtin: true,
  },
  {
    id: 'builtin.local.csv-summary',
    version: '1.0.0',
    name: 'CSV 本地速览',
    icon: 'table',
    description: '零 API Key 本地解析 CSV / TSV 行列统计、表头与前 5 行样本',
    acceptMime: ['text/csv', 'text/tab-separated-values', 'text/*'],
    executor: { type: 'local_transform', transformId: 'csv_summary' },
    output: { mode: 'text_card', autoCopy: false, allowPasteBack: true },
    author: 'IslandAI',
    shareable: true,
    builtin: true,
  },
  {
    id: 'builtin.local.json-pretty',
    version: '1.0.0',
    name: 'JSON 格式化校验',
    icon: 'braces',
    description: '零 API Key 本地校验 JSON 语法并格式化缩进输出',
    acceptMime: ['application/json', 'text/plain', 'text/*'],
    executor: { type: 'local_transform', transformId: 'json_format' },
    output: { mode: 'text_card', autoCopy: true, allowPasteBack: true },
    author: 'IslandAI',
    shareable: true,
    builtin: true,
  },
  {
    id: 'builtin.local.strip-exif',
    version: '1.0.0',
    name: '图片去 EXIF 隐私',
    icon: 'shield-check',
    description: '零 API Key 本地剥离 JPEG/PNG 隐私元数据，生成纯净图片放回 AirShelf',
    acceptMime: ['image/jpeg', 'image/png', 'image/*'],
    executor: { type: 'local_transform', transformId: 'image_strip_exif' },
    output: { mode: 'file_shelf', autoCopy: false, allowPasteBack: false },
    author: 'IslandAI',
    shareable: true,
    builtin: true,
  },
  {
    id: 'builtin.local.text-clean',
    version: '1.0.0',
    name: '文本去重清洗',
    icon: 'eraser',
    description: '零 API Key 本地去除重复行、空行与首尾多余空格',
    acceptMime: ['text/plain', 'text/*'],
    executor: { type: 'local_transform', transformId: 'text_clean' },
    output: { mode: 'text_card', autoCopy: true, allowPasteBack: true },
    author: 'IslandAI',
    shareable: true,
    builtin: true,
  },
];

function loadMockSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(MOCK_SETTINGS_STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_APP_SETTINGS);
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      ...DEFAULT_APP_SETTINGS,
      ...parsed,
      llm: { ...DEFAULT_APP_SETTINGS.llm, ...(parsed.llm ?? {}) },
      layout: { ...DEFAULT_APP_SETTINGS.layout, ...(parsed.layout ?? {}) },
      teleprompter: { ...DEFAULT_APP_SETTINGS.teleprompter, ...(parsed.teleprompter ?? {}) },
      calendar: { ...DEFAULT_APP_SETTINGS.calendar, ...(parsed.calendar ?? {}) },
      guard: { ...DEFAULT_GUARD_SETTINGS, ...(parsed.guard ?? {}) },
      stt: { ...DEFAULT_STT_SETTINGS, ...(parsed.stt ?? {}) },
      worklife: { ...DEFAULT_WORKLIFE_SETTINGS, ...(parsed.worklife ?? {}) },
    };
  } catch {
    return structuredClone(DEFAULT_APP_SETTINGS);
  }
}

function loadMockTeleprompterScript(): TeleprompterScriptPayload {
  try {
    const raw = localStorage.getItem(MOCK_TELEPROMPTER_STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_TELEPROMPTER_SCRIPT);
    const parsed = JSON.parse(raw) as Partial<TeleprompterScriptPayload>;
    return {
      script: typeof parsed.script === 'string' ? parsed.script : DEFAULT_TELEPROMPTER_SCRIPT.script,
      contextNotes:
        typeof parsed.contextNotes === 'string'
          ? parsed.contextNotes
          : DEFAULT_TELEPROMPTER_SCRIPT.contextNotes,
    };
  } catch {
    return structuredClone(DEFAULT_TELEPROMPTER_SCRIPT);
  }
}

function loadMockCustomCompanions(): CustomCompanionItem[] {
  try {
    const raw = localStorage.getItem(MOCK_CUSTOM_COMPANIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CustomCompanionItem =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as CustomCompanionItem).id === 'string' &&
        typeof (item as CustomCompanionItem).name === 'string' &&
        typeof (item as CustomCompanionItem).idleImageDataUrl === 'string' &&
        typeof (item as CustomCompanionItem).createdAt === 'number',
    );
  } catch {
    return [];
  }
}

let mockSettings: AppSettings = loadMockSettings();
let mockTeleprompterScript: TeleprompterScriptPayload = loadMockTeleprompterScript();
let mockCustomCompanions: CustomCompanionItem[] = loadMockCustomCompanions();
let mockAvState: AvDeviceState = { cameraActive: false, micActive: false };
let mockShelf: ShelfItem[] = [];
let mockMedia: MediaSnapshot | null = null;
let mockTasks: AgentTaskState[] = [];
let mockQuotas: AiToolQuotaStatus[] = [
  {
    toolId: 'claude-code',
    name: 'Claude Code',
    detected: true,
    activeSessions: 1,
    todaySessions: 3,
    todayTokens: 148_200,
    usedPercent: 30,
    statusLabel: '工作中',
    resetHint: '5h 窗口重置于 02:30',
    accentHex: '#D97757',
    updatedAt: Date.now(),
  },
  {
    toolId: 'codex',
    name: 'Codex CLI',
    detected: true,
    activeSessions: 0,
    todaySessions: 2,
    todayTokens: 42_600,
    usedPercent: 9,
    statusLabel: '已就绪',
    resetHint: '日额度重置于 08:00',
    accentHex: '#10A37F',
    updatedAt: Date.now(),
  },
  {
    toolId: 'cursor',
    name: 'Cursor',
    detected: true,
    activeSessions: 0,
    todaySessions: 1,
    statusLabel: '已就绪',
    accentHex: '#38BDF8',
    updatedAt: Date.now(),
  },
  {
    toolId: 'antigravity',
    name: 'Antigravity',
    detected: true,
    activeSessions: 0,
    todaySessions: 1,
    statusLabel: '已就绪',
    accentHex: '#6366F1',
    updatedAt: Date.now(),
  },
  {
    toolId: 'workbuddy',
    name: 'WorkBuddy',
    detected: true,
    activeSessions: 0,
    todaySessions: 1,
    statusLabel: '已就绪',
    accentHex: '#0EA5E9',
    updatedAt: Date.now(),
  },
];
let mockHookStatus: HookInstallStatus = {
  claudeCodeInstalled: false,
  claudeSettingsPath: '~/.claude/settings.json',
  hookScriptPath: '.../hooks/island-claude-hook.mjs',
  autoApproveLowRisk: true,
  mcpPort: 37421,
  workbuddyInstalled: false,
  workbuddySettingsPath: '~/.workbuddy/settings.json',
  workbuddyAutoApproveLowRisk: true,
};
let mockCustomSkills: SkillManifest[] = [];
let mockGuardMessages: GuardMessage[] = [];
let mockGuardListenerStatus: GuardListenerStatus = {
  supported: true,
  accessStatus: 'unspecified',
  enabled: true,
  capturedCount: 0,
  detail: '点击下方按钮授权 WinRT 通知监听（浏览器演示模式）',
};
let mockSkillRunsToday = 6;
let mockApprovalsToday = 3;
let mockContext: ForegroundContext = {
  appName: 'VS Code',
  title: 'IslandApp.tsx — island-ai',
  category: 'code',
};
let mockMetrics: SystemMetrics = {
  cpuPercent: 18,
  memPercent: 54,
  netDownKbps: 420,
  netUpKbps: 64,
  volumePercent: 68,
  isMuted: false,
  batteryPercent: 86,
  isCharging: true,
  updatedAt: Date.now(),
};
let mockClipboardSequence = 0;
let mockClipboard: ClipboardItem[] = [
  {
    id: 'clip_seed_1',
    kind: 'color',
    preview: '#38BDF8',
    fullText: '#38BDF8',
    pinned: true,
    createdAt: Date.now() - 120_000,
  },
  {
    id: 'clip_seed_2',
    kind: 'text',
    preview: "error TS2554: Expected 2 arguments, but got 1 in src/stores/settings-store.ts",
    fullText:
      "error TS2554: Expected 2 arguments, but got 1 in src/stores/settings-store.ts:34:30",
    pinned: false,
    createdAt: Date.now() - 45_000,
  },
  {
    id: 'clip_seed_3',
    kind: 'url',
    preview: 'https://v2.tauri.app/reference/javascript/api/',
    fullText: 'https://v2.tauri.app/reference/javascript/api/',
    pinned: false,
    createdAt: Date.now() - 260_000,
  },
  {
    id: 'clip_seed_4',
    kind: 'text',
    preview: '老板下午三点那个方案评审咱们先对齐核心指标，我把原型放到灵动岛暂存架了。',
    fullText: '老板下午三点那个方案评审咱们先对齐核心指标，我把原型放到灵动岛暂存架了。',
    pinned: false,
    createdAt: Date.now() - 510_000,
  },
];

let mockMemos: MemoItem[] = [
  {
    id: 'memo_seed_1',
    title: 'v1.1 发布前验收清单',
    content:
      '- [x] 灵动岛主窗口放宽至 820×640 透明画布\n- [ ] 验证会议纪要双引擎转写与离线模型下载\n- [ ] 检查 GitHub 一键更新安装包校验流程',
    pinned: true,
    completed: false,
    createdAt: Date.now() - 3_600_000,
    updatedAt: Date.now() - 1_200_000,
  },
  {
    id: 'memo_seed_2',
    title: '接口联调备注',
    content: '所有 IPC 命令统一走 `shared/contracts/ipc.ts` 契约，禁止明文落盘 API Key。',
    pinned: false,
    completed: false,
    createdAt: Date.now() - 7_200_000,
    updatedAt: Date.now() - 5_400_000,
  },
];

function createInitialMockOfflineModel(modelId: OfflineSttModelId): OfflineModelStatus {
  const meta = getOfflineSttModelMeta(modelId);
  return {
    modelId: meta.id,
    name: meta.mockFullName,
    sizeMb: meta.sizeMb,
    installed: false,
    downloading: false,
    progress: 0,
    downloadedBytes: 0,
    totalBytes: meta.sizeMb * 1024 * 1024,
  };
}

const mockOfflineModels: Record<OfflineSttModelId, OfflineModelStatus> = {
  'whisper-tiny': createInitialMockOfflineModel('whisper-tiny'),
  'whisper-base': createInitialMockOfflineModel('whisper-base'),
  'whisper-small': createInitialMockOfflineModel('whisper-small'),
};

function getActiveMockOfflineModel(): OfflineModelStatus {
  const meta = getOfflineSttModelMeta(mockSettings.stt?.localModelId);
  return mockOfflineModels[meta.id];
}

let mockMeetingNotes: MeetingNote[] = [
  {
    id: 'meeting_seed_1',
    title: 'IslandAI 产品架构周会',
    audioSource: 'system_and_mic',
    sttMode: 'cloud',
    durationSec: 428,
    transcript:
      '[00:08] 产品：这周重点解决分析结果框截断、备忘录、会议纪要和一键更新四大需求。\n[01:15] 客户端：主窗口透明画布已经放宽到 820x640，支持结果卡放大与 Markdown 渲染。\n[03:42] 研发：会议纪要同时支持云端 Whisper API 和本地约 150MB 离线模型按需下载。',
    summaryMarkdown:
      '## 会议核心结论\n- **分析结果卡片**：放宽画布至 `820×640`，默认支持 Markdown 渲染与一键放大/存备忘。\n- **会议纪要双引擎**：支持系统声+麦克风采集，可在云端 API 与本地离线模型之间自由切换。\n\n## 行动待办\n- [x] 完成 IPC 契约定义\n- [ ] 完成前后端联调与打包校验',
    status: 'completed',
    createdAt: Date.now() - 86_400_000,
    updatedAt: Date.now() - 86_000_000,
  },
];

let mockMeetingRecorder: MeetingRecorderState = {
  isRecording: false,
  isPaused: false,
  elapsedSec: 0,
  audioLevel: 0,
  audioSource: 'system_and_mic',
  sttMode: 'cloud',
  liveTranscript: '',
};

let mockMeetingTickTimer: number | null = null;
let mockMeetingTranscriptTimer: number | null = null;
let mockModelDownloadTimer: number | null = null;
let mockUpdaterTimer: number | null = null;

let mockUpdateInfo: UpdateInfo = {
  currentVersion: '1.1.0',
  latestVersion: '1.1.0',
  hasUpdate: false,
  releaseName: 'IslandAI v1.1.0 — 备忘录、会议纪要与一键更新',
  releaseNotes:
    '### 本次更新亮点\n- 新增 **Markdown 渲染** 与可放大分析结果卡片，一键收藏到备忘录\n- 新增 **备忘录** 与 **会议纪要**（支持云端 Whisper 与 151MB 本地离线模型）\n- 增强 **实时同步歌词** 展示与 **GitHub 一键自动更新**',
  publishedAt: new Date(Date.now() - 3_600_000).toISOString(),
  releaseUrl: 'https://github.com/xiaoel/ldd/releases/tag/v1.1.0',
  assetName: 'IslandAI_1.1.0_x64-setup.exe',
  assetSizeBytes: 18_450_000,
  downloadUrl: 'https://github.com/xiaoel/ldd/releases/download/v1.1.0/IslandAI_1.1.0_x64-setup.exe',
  sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
};

let mockUpdateProgress: UpdateDownloadProgress = {
  status: 'idle',
  downloadedBytes: 0,
  totalBytes: 0,
  progress: 0,
};

function runMockMeetingSummarize(noteId: string): { noteId: string } {
  const note = mockMeetingNotes.find((n) => n.id === noteId);
  const title = note?.title || '未命名会议';
  const fullSummary =
    `## ${title} · AI 纪要\n\n` +
    `### 核心议题与结论\n` +
    `- 明确了本次会议的核心目标与交付节奏，相关成员已同步最新进展。\n` +
    `- 建议将关键结论同步至 **备忘录** 或导出 `.concat('`.md`', ' 至 **AirShelf** 方便分发。\n\n') +
    `### 行动待办\n` +
    `- [ ] 跟进关键节点进度并在下次例会复盘\n` +
    `- [ ] 整理会议输出文档并同步干系人`;

  const chunks = fullSummary.match(/.{1,16}/gs) ?? [fullSummary];
  let idx = 0;
  let acc = '';
  const timer = window.setInterval(() => {
    if (idx < chunks.length) {
      const delta = chunks[idx];
      acc += delta;
      idx += 1;
      void emitBridgeEvent(EVENTS.MEETING_SUMMARY_PROGRESS, {
        noteId,
        status: 'running',
        streamChunk: delta,
        summaryMarkdown: acc,
      });
    } else {
      window.clearInterval(timer);
      mockMeetingNotes = mockMeetingNotes.map((n) =>
        n.id === noteId
          ? { ...n, summaryMarkdown: fullSummary, status: 'completed', updatedAt: Date.now() }
          : n,
      );
      void emitBridgeEvent(EVENTS.MEETING_SUMMARY_PROGRESS, {
        noteId,
        status: 'completed',
        summaryMarkdown: fullSummary,
      });
    }
  }, 65);
  return { noteId };
}

function persistMockSettings(): void {
  try {
    localStorage.setItem(MOCK_SETTINGS_STORAGE_KEY, JSON.stringify(mockSettings));
  } catch {
    // Ignore storage quota errors
  }
}

function persistMockTeleprompterScript(): void {
  try {
    localStorage.setItem(
      MOCK_TELEPROMPTER_STORAGE_KEY,
      JSON.stringify(mockTeleprompterScript),
    );
  } catch {
    // Ignore storage quota errors
  }
}

function persistMockCustomCompanions(): void {
  try {
    localStorage.setItem(
      MOCK_CUSTOM_COMPANIONS_STORAGE_KEY,
      JSON.stringify(mockCustomCompanions),
    );
  } catch {
    // Ignore storage quota errors
  }
}

function buildMockMcpInfo(): McpConnectionInfo {
  const port = mockSettings.mcpPort || 37421;
  const token = 'isl_dev_9f4a2e8b1c7d6e3a5f0b9c8d7e6f5a4b';
  const endpointUrl = `http://127.0.0.1:${port}/mcp`;
  const configSnippet = JSON.stringify(
    {
      mcpServers: {
        island_ai: {
          url: endpointUrl,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    },
    null,
    2,
  );
  return { port, token, endpointUrl, configSnippet };
}

function getAllMockSkills(): SkillManifest[] {
  return [...mockCustomSkills, ...BUILTIN_MOCK_SKILLS];
}

function buildMockCalendarEvent(): CalendarEvent | null {
  const calendar = mockSettings.calendar;
  if (!calendar?.enabled || !calendar.icsUrl.trim()) return null;
  const now = Date.now();
  return {
    id: 'mock_calendar_next',
    title: '产品周会 · 进度对齐',
    startAt: now + 8 * 60_000,
    endAt: now + 38 * 60_000,
    location: '腾讯会议',
    joinUrl: 'https://meeting.tencent.com/demo',
    allDay: false,
  };
}

/**
 * Local mirror of the backend's one-sentence message digest used by the
 * browser mock runtime: fold whitespace, prefer the title, take the first
 * sentence, and truncate to 44 characters.
 */
export function deriveSummary(title?: string, body?: string): string {
  const fold = (value?: string) => (value ?? '').replace(/\s+/g, ' ').trim();
  const source = fold(title) || fold(body);
  if (!source) return '新消息';
  const firstSentence = (source.split(/[。！？!?；;]/)[0] ?? '').trim() || source;
  const chars = Array.from(firstSentence);
  return chars.length > 44 ? `${chars.slice(0, 44).join('')}…` : firstSentence;
}

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(b64: string): string {
  const normalized = b64.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/** Recursively serialize an object with keys in alphabetical order (serde_json compact style). */
function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(obj[key])}`)
      .join(',')}}`;
  }
  const serialized = JSON.stringify(value);
  return serialized === undefined ? 'null' : serialized;
}

/** SHA-256 digest truncated to the first 4 bytes, rendered as 8 lowercase hex chars. */
async function sha256Hex8(input: string): Promise<string> {
  const subtle =
    typeof globalThis.crypto !== 'undefined' ? globalThis.crypto.subtle : undefined;
  if (!subtle) {
    throw new Error('当前环境不支持 Web Crypto，无法生成或校验兼容的分享口令');
  }
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest).slice(0, 4))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** Canonical export payload matching the backend's serde_json field set (Option => null). */
function buildCanonicalExport(target: SkillManifest) {
  return {
    $schema: 'https://island-ai.local/schemas/skill-v1.json',
    id: target.id,
    version: target.version || '1.0.0',
    name: target.name,
    icon: target.icon,
    description: target.description,
    acceptMime: target.acceptMime,
    executor: {
      type: target.executor.type,
      modelTier: target.executor.modelTier ?? null,
      modelOverride: target.executor.modelOverride ?? null,
      systemPrompt: target.executor.systemPrompt ?? null,
      userPromptTemplate: target.executor.userPromptTemplate ?? null,
      temperature: target.executor.temperature ?? null,
    },
    output: {
      mode: target.output.mode,
      autoCopy: Boolean(target.output.autoCopy),
      allowPasteBack: target.output.allowPasteBack ?? true,
    },
    author: target.author || 'Community',
    shareable: true,
  };
}

function runMockGuardSummarize(): { runId: string } {
  const runId = `guard_sum_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const unreadFolded = mockGuardMessages.filter((m) => m.priority === 'folded' && !m.read);
  const fullText =
    unreadFolded.length === 0
      ? '当前没有待总结的未读折叠消息，桌面一片清净。'
      : `已为你提炼 ${unreadFolded.length} 条静默杂讯（无需切换软件）：\n` +
        `1. 社群闲聊与拼单通知：共 ${Math.max(1, unreadFolded.length - 1)} 条，均为非工作紧急动态，可下班再看。\n` +
        `2. 营销与系统常规推送：已自动归档至折叠信箱，无需要求立即回复。\n` +
        `3. 结论：当前无阻塞事项，可安心继续保持心流。`;

  const chunks = fullText.match(/.{1,16}/gs) ?? [fullText];
  let idx = 0;
  let acc = '';
  const timer = window.setInterval(() => {
    if (idx < chunks.length) {
      acc += chunks[idx];
      idx += 1;
      void emitBridgeEvent(EVENTS.GUARD_SUMMARY_PROGRESS, {
        runId,
        status: 'running',
        streamChunk: acc,
      });
    } else {
      window.clearInterval(timer);
      void emitBridgeEvent(EVENTS.GUARD_SUMMARY_PROGRESS, {
        runId,
        status: 'completed',
        outputText: fullText,
      });
    }
  }, 70);

  return { runId };
}

function runMockSkillExecution(skillId: string, inputs: ShelfItem[]): { runId: string } {
  mockSkillRunsToday += 1;
  const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const skill = getAllMockSkills().find((s) => s.id === skillId) ?? BUILTIN_MOCK_SKILLS[0];
  const inputLabel = inputs.map((i) => i.name).join(', ') || '已选素材';

  const outputBySkill: Record<string, string> = {
    'builtin.image.luxury-prompt':
      `【高奢视觉提示词 · ${inputLabel}】\n` +
      `Studio macro photography of minimalist matte obsidian hardware resting on honed basalt slate, soft directional rim lighting from 45 degrees, subtle brushed titanium specular highlights, shallow depth of field, 85mm f/1.8 lens, architectural shadows, ultra-clean commercial campaign aesthetic, zero clutter --ar 16:9 --stylize 150`,
    'builtin.image.ocr':
      `【OCR 提取正文 · ${inputLabel}】\n` +
      `IslandAI v0.5 架构核心原则：\n1. 固定 820×640 透明无边框大画布 + 动态 HitRect 精准穿透\n2. P0~P8 优先级仲裁状态机，审批闸门永不误折叠`,
    'builtin.doc.insight':
      `【数据核心洞察 · ${inputLabel}】\n` +
      `• 异常流量峰值集中在「桌面 AI 工作流」与「防录屏提词」两类场景，互动率高出均值 3.4×。\n` +
      `• 建议优先突出 15 秒一镜到底拖拽体验与 MCP 审批安全闭环。`,
    'builtin.text.polish':
      `把复杂留在后台，把克制留给桌面。文件一拖即收、AI 一放即算，高危命令弹出即审——不需要多开一个标签页，一切就在屏幕顶部安静发生。`,
    'builtin.text.translate':
      `Keep complexity behind the glass, and restraint at the top of your screen.\n把复杂留在幕后，把克制留在屏幕顶缘。`,
    'builtin.text.todos':
      `【提炼行动待办 · ${inputLabel}】\n` +
      `1. [高优] 完成 Windows 真机拖拽磁吸与 OLE 拖出冒烟验证\n` +
      `2. [常规] 在 Claude Code 中接入本地 MCP Server 并演练高危审批流\n` +
      `3. [后续] 录制 15 秒五态丝滑形变实机展示视频`,
    'builtin.work.report':
      `## 本周工作周报（自动汇总）\n\n` +
      `### 核心进展与交付\n` +
      `- **IslandAI v1.0.6 打工人护航**：完成下班倒计时、实时日薪进账测算与开会防社死自动隐身。\n` +
      `- **赛博木鱼 & 情绪价值**：接入纯 Web Audio 温润敲击音效与全局快捷键飘字。\n` +
      `- **备忘 & 会议联动**：打通近 7 天备忘录与会议纪要一键汇总生成周报闭环。\n\n` +
      `### 下周计划\n` +
      `- [ ] 完成客户端打包回归验收与更新渠道联调\n` +
      `- [ ] 跟进周会待办事项并同步相关干系人`,
    'builtin.local.csv-summary':
      `【CSV 本地速览 · ${inputLabel}（零 API Key）】\n` +
      `• 行数统计：共 48 行数据（含表头），5 列字段\n` +
      `• 表头字段：date, channel, clicks, conversions, revenue\n` +
      `• 前 3 行样本：\n` +
      `  1) 2026-12-01 | organic | 1,420 | 96 | ¥8,640\n` +
      `  2) 2026-12-02 | referral | 980 | 74 | ¥6,290\n` +
      `  3) 2026-12-03 | direct | 1,685 | 118 | ¥10,420`,
    'builtin.local.json-pretty':
      `{\n` +
      `  "status": "valid",\n` +
      `  "source": "${inputLabel}",\n` +
      `  "mode": "local_transform",\n` +
      `  "formatted": true,\n` +
      `  "keys": ["id", "version", "executor", "output"]\n` +
      `}`,
    'builtin.local.strip-exif':
      `【EXIF 隐私剥离完成 · ${inputLabel}】\n` +
      `已清除 GPS 经纬度、相机型号、拍摄时间与软件指纹等元数据，纯净图片已放回 AirShelf 暂存架，可直接拖出分享。`,
    'builtin.local.text-clean':
      `【文本去重清洗完成 · ${inputLabel}】\n` +
      `• 原始行数：24 行 → 清洗后：16 行（已剔除 5 行重复、3 行空白，并修剪首尾多余空格，结果已自动复制）`,
  };

  const fullText =
    outputBySkill[skill.id] ??
    `已完成「${skill.name}」处理（输入：${inputLabel}），结果已准备就绪。`;

  const chunks = fullText.match(/.{1,18}/gs) ?? [fullText];
  let idx = 0;
  let accumulated = '';

  const timer = window.setInterval(() => {
    if (idx < chunks.length) {
      accumulated += chunks[idx];
      idx += 1;
      void emitBridgeEvent(EVENTS.SKILL_PROGRESS, {
        runId,
        skillId: skill.id,
        status: 'running',
        streamChunk: accumulated,
      });
    } else {
      window.clearInterval(timer);
      const outputFiles: ShelfItem[] = [];
      if (skill.id === 'builtin.local.strip-exif') {
        const rawName = inputs[0]?.name?.trim() || 'image';
        const stem = rawName.replace(/\.[^/.]+$/, '') || 'image';
        const cleanFile: ShelfItem = {
          id: `shelf_skill_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          kind: 'image',
          name: `${stem}_clean.png`,
          previewText: '已剥离 EXIF 隐私元数据',
          mimeType: 'image/png',
          sizeBytes: 48_210,
          createdAt: Date.now(),
        };
        mockShelf = [cleanFile, ...mockShelf];
        outputFiles.push(cleanFile);
      } else if (skill.output.mode === 'file_shelf' && fullText.trim()) {
        const safeName =
          skill.name.trim().replace(/[\\/:*?"<>|]/g, '_') || 'skill-output';
        const fileItem: ShelfItem = {
          id: `shelf_skill_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          kind: 'file',
          name: `${safeName}.md`,
          previewText: fullText.slice(0, 160),
          mimeType: 'text/markdown',
          sizeBytes: new TextEncoder().encode(fullText).length,
          createdAt: Date.now(),
        };
        mockShelf = [fileItem, ...mockShelf];
        outputFiles.push(fileItem);
      }
      void emitBridgeEvent(EVENTS.SKILL_PROGRESS, {
        runId,
        skillId: skill.id,
        status: 'completed',
        outputText: fullText,
        ...(outputFiles.length > 0 ? { outputFiles } : {}),
      });
    }
  }, 95);

  return { runId };
}

function runMockTeleprompterAssist(req: TeleprompterAssistRequest): { runId: string } {
  const runId = `tp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const mode: TeleprompterAssistMode = req.mode;
  const topic = req.prompt.trim() || '当前议题';

  const fullText =
    mode === 'meeting_summary'
      ? `# 会议结构化纪要\n\n` +
        `## 核心结论\n` +
        `- 确认围绕「${topic.slice(0, 36)}」推进 v0.5 隐形提词与赛博搭子联合发布。\n` +
        `- 防录屏能力基于系统原生窗口显示亲和性（WDA_EXCLUDEFROMCAPTURE / NSWindowSharingNone），共享屏幕零泄露。\n\n` +
        `## 行动待办\n` +
        `1. 完成腾讯会议与 OBS 录屏双场景实机隐身验收。\n` +
        `2. 制作 15 秒一镜到底口播与搭子联动演示短片。`
      : `• 直接切入核心：针对「${topic.slice(0, 28)}」，先给 1 句明确结论，再补数据支撑。\n` +
        `• 技术差异化：零 Resize 透明画布 + 系统级防录屏，会议共享屏幕时完全不可见且不抢焦点。\n` +
        `• 自然收口反问：顺势确认对方最关注的落地指标（耗时、稳定性或团队接入成本）。`;

  const chunks = fullText.match(/.{1,14}/gs) ?? [fullText];
  let idx = 0;
  let accumulated = '';

  const timer = window.setInterval(() => {
    if (idx < chunks.length) {
      accumulated += chunks[idx];
      idx += 1;
      void emitBridgeEvent(EVENTS.TELEPROMPTER_ASSIST_PROGRESS, {
        runId,
        mode,
        status: 'running',
        streamChunk: accumulated,
      });
    } else {
      window.clearInterval(timer);
      if (mode === 'meeting_summary') {
        const summaryItem: ShelfItem = {
          id: `shelf_meeting_${Date.now()}`,
          kind: 'text',
          name: `会议纪要_${new Date().toTimeString().slice(0, 5).replace(':', '')}.md`,
          previewText: fullText,
          mimeType: 'text/markdown',
          sizeBytes: new TextEncoder().encode(fullText).length,
          createdAt: Date.now(),
        };
        mockShelf = [summaryItem, ...mockShelf];
        void emitBridgeEvent(EVENTS.TELEPROMPTER_ASSIST_PROGRESS, {
          runId,
          mode,
          status: 'completed',
          outputText: fullText,
          shelfItem: summaryItem,
        });
      } else {
        void emitBridgeEvent(EVENTS.TELEPROMPTER_ASSIST_PROGRESS, {
          runId,
          mode,
          status: 'completed',
          outputText: fullText,
        });
      }
    }
  }, 85);

  return { runId };
}

function runMockQuickAsk(req: QuickAskRequest): { runId: string } {
  const runId = `qa_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const prompt = req.prompt.trim();
  const clipNote =
    req.includeClipboard && req.clipboardText
      ? `\n（已结合剪贴板上下文：${req.clipboardText.slice(0, 42)}${req.clipboardText.length > 42 ? '…' : ''}）`
      : '';

  const fullText = /报错|error|ts\d+/i.test(`${prompt} ${req.clipboardText ?? ''}`)
    ? `诊断结论：函数泛型签名中的条件类型判断未覆盖空对象类型，导致无参命令被推断为必填 2 个参数。${clipNote}\n\n` +
      `修复建议：\n将 \`keyof T extends never\` 调整为 \`Record<string, never> extends T\`，即可同时兼容无参命令与全可选参数命令。`
    : /改写|润色|高情商|草稿/.test(prompt)
      ? `润色建议：${clipNote}\n\n` +
        `「下午三点的方案评审我们优先对齐几个核心指标，最新交互原型已经放在共享目录了，大家有空可以先过一遍，会上直接聚焦关键决策。」`
      : `围绕「${prompt.slice(0, 36)}」的极速回答：${clipNote}\n\n` +
        `1. 先锚定单一高频场景做通最小闭环，再逐步叠加自动化能力。\n` +
        `2. 结果已准备好，可直接点击下方「贴回原光标」无缝写入原编辑窗口。`;

  const chunks = fullText.match(/.{1,16}/gs) ?? [fullText];
  let idx = 0;
  let accumulated = '';

  const timer = window.setInterval(() => {
    if (idx < chunks.length) {
      accumulated += chunks[idx];
      idx += 1;
      void emitBridgeEvent(EVENTS.QUICK_ASK_PROGRESS, {
        runId,
        status: 'running',
        streamChunk: accumulated,
      });
    } else {
      window.clearInterval(timer);
      void emitBridgeEvent(EVENTS.QUICK_ASK_PROGRESS, {
        runId,
        status: 'completed',
        outputText: fullText,
      });
    }
  }, 70);

  return { runId };
}

function computeMockDisplayMetrics(dockEdge: DockEdge, ratioRaw: number): DisplayMetrics {
  const screenWidth = typeof window !== 'undefined' ? window.innerWidth || 1920 : 1920;
  const screenHeight = typeof window !== 'undefined' ? window.innerHeight || 1080 : 1080;
  const scaleFactor = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  const safeAreaTop = 0;
  const safeAreaBottom = 48;
  const ratio = Number.isFinite(ratioRaw) ? Math.max(0, Math.min(1, ratioRaw)) : 0.5;
  const canvasW = 820;
  const canvasH = 640;

  let canvasOriginX = Math.max(0, Math.round((screenWidth - canvasW) / 2));
  let canvasOriginY = 0;
  let anchorLocalX = 410;
  let anchorLocalY = 24;

  if (dockEdge === 'top') {
    const marginX = Math.min(140, screenWidth / 2);
    const anchorX = marginX + ratio * Math.max(0, screenWidth - 2 * marginX);
    const maxOriginX = Math.max(0, screenWidth - canvasW);
    canvasOriginX = Math.max(0, Math.min(maxOriginX, anchorX - canvasW / 2));
    anchorLocalX = Math.max(120, Math.min(canvasW - 120, anchorX - canvasOriginX));
    anchorLocalY = 24;
  } else {
    canvasOriginX = dockEdge === 'left' ? 0 : Math.max(0, screenWidth - canvasW);
    const workTop = safeAreaTop;
    const workBottom = Math.max(workTop + 200, screenHeight - safeAreaBottom);
    const workH = workBottom - workTop;
    const marginY = Math.min(90, workH / 2);
    const anchorY = workTop + marginY + ratio * Math.max(0, workH - 2 * marginY);
    const maxOriginY = Math.max(0, workBottom - canvasH);
    canvasOriginY = Math.max(Math.min(workTop, maxOriginY), Math.min(maxOriginY, anchorY - 180));
    anchorLocalX = dockEdge === 'left' ? 21 : canvasW - 21;
    anchorLocalY = Math.max(72, Math.min(canvasH - 72, anchorY - canvasOriginY));
  }

  return {
    displayId: 'mock-primary',
    name: 'Primary Display (Browser Preview)',
    screenWidth,
    screenHeight,
    scaleFactor,
    safeAreaTop,
    safeAreaBottom,
    hasNotch: false,
    notchRect: null,
    canvasOriginX,
    canvasOriginY,
    anchorLocalX,
    anchorLocalY,
  };
}

async function handleMockCommand<K extends CommandName>(
  cmd: K,
  args?: CommandContractMap[K]['args'],
): Promise<CommandContractMap[K]['result']> {
  switch (cmd) {
    case COMMANDS.SYNC_HIT_RECTS:
    case COMMANDS.SET_ISLAND_FOCUSABLE:
    case COMMANDS.SET_ISLAND_INTERACTION_HIDDEN:
      return undefined as CommandContractMap[K]['result'];

    case COMMANDS.OPEN_SETTINGS_WINDOW: {
      if (localListeners.get(DEMO_OPEN_SETTINGS_EVENT)?.size) {
        dispatchLocalEvent(DEMO_OPEN_SETTINGS_EVENT, { at: Date.now() });
        return undefined as CommandContractMap[K]['result'];
      }
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        url.searchParams.set('view', 'settings');
        window.open(url.toString(), 'island-ai-settings', 'width=940,height=680');
      }
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.AUTOSTART_GET:
      return Boolean(mockSettings.launchAtStartup) as CommandContractMap[K]['result'];

    case COMMANDS.AUTOSTART_SET: {
      const { enabled } = args as { enabled: boolean };
      mockSettings = { ...mockSettings, launchAtStartup: enabled };
      persistMockSettings();
      return enabled as CommandContractMap[K]['result'];
    }

    case COMMANDS.SYSTEM_OPEN_URL: {
      const { url } = args as { url: string };
      void emitBridgeEvent(EVENTS.ISLAND_NOTIFY, {
        id: `system_open_${Date.now()}`,
        title: '已请求系统打开链接',
        body: url,
        tone: 'info',
        createdAt: Date.now(),
      });
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.SCREENSHOT_SAVE_IMAGE: {
      const payload = args as {
        pngBase64: string;
        thumbDataUrl?: string;
        name?: string;
      };
      const item: ShelfItem = {
        id: `shelf_shot_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'image',
        name: payload.name?.trim() || '区域截图',
        thumbBase64: payload.thumbDataUrl || MOCK_1PX_PNG_DATA_URL,
        mimeType: 'image/png',
        sizeBytes: Math.max(64, Math.round(payload.pngBase64.length * 0.75)),
        createdAt: Date.now(),
      };
      mockShelf = [item, ...mockShelf];
      return item as CommandContractMap[K]['result'];
    }

    case COMMANDS.SET_CAPTURE_EXCLUDED: {
      const excluded = (args as { excluded: boolean } | undefined)?.excluded ?? true;
      mockSettings = {
        ...mockSettings,
        teleprompter: { ...mockSettings.teleprompter, excludeFromCapture: excluded },
      };
      persistMockSettings();
      return excluded as CommandContractMap[K]['result'];
    }

    case COMMANDS.GET_DISPLAY_METRICS: {
      return computeMockDisplayMetrics(
        mockSettings.layout.dockEdge ?? 'top',
        mockSettings.layout.dockPositionRatio ?? 0.5,
      ) as CommandContractMap[K]['result'];
    }

    case COMMANDS.START_ISLAND_DRAG: {
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.SET_ISLAND_TOP_CENTER_OVERRIDE: {
      const active = (args as { active: boolean } | undefined)?.active ?? false;
      const edge: DockEdge = active ? 'top' : (mockSettings.layout.dockEdge ?? 'top');
      const ratio = active ? 0.5 : (mockSettings.layout.dockPositionRatio ?? 0.5);
      return computeMockDisplayMetrics(edge, ratio) as CommandContractMap[K]['result'];
    }

    case COMMANDS.RESET_ISLAND_POSITION: {
      mockSettings = {
        ...mockSettings,
        layout: {
          ...mockSettings.layout,
          dockEdge: 'top',
          dockPositionRatio: 0.5,
        },
      };
      persistMockSettings();
      void emitInternalCrossWindow(EVENTS.SETTINGS_UPDATED, structuredClone(mockSettings));
      return structuredClone(mockSettings) as CommandContractMap[K]['result'];
    }

    case COMMANDS.MEDIA_GET_SNAPSHOT:
      return mockMedia as CommandContractMap[K]['result'];

    case COMMANDS.MEDIA_CONTROL: {
      const payload = args as CommandContractMap[typeof COMMANDS.MEDIA_CONTROL]['args'];
      if (mockMedia) {
        if (payload.action === 'play_pause') {
          mockMedia = { ...mockMedia, isPlaying: !mockMedia.isPlaying };
        } else if (payload.action === 'seek' && typeof payload.value === 'number') {
          mockMedia = {
            ...mockMedia,
            positionSec: Math.max(0, Math.min(mockMedia.durationSec, payload.value)),
          };
        } else if (payload.action === 'next' || payload.action === 'prev') {
          mockMedia = {
            ...mockMedia,
            title: payload.action === 'next' ? 'Midnight City (Acoustic)' : 'Cornfield Chase',
            artist: payload.action === 'next' ? 'M83 · Live Session' : 'Hans Zimmer',
            accentHex: payload.action === 'next' ? '#38BDF8' : '#D97706',
            positionSec: 0,
            isPlaying: true,
          };
        }
        void emitBridgeEvent(EVENTS.MEDIA_UPDATED, mockMedia);
      }
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.SHELF_LIST:
      return [...mockShelf] as CommandContractMap[K]['result'];

    case COMMANDS.SHELF_ADD_ITEMS: {
      const payload = (args ?? {}) as { paths?: string[]; text?: string };
      const added: ShelfItem[] = [];
      const now = Date.now();
      if (payload.paths && payload.paths.length > 0) {
        payload.paths.forEach((p, idx) => {
          const name = p.split(/[\\/]/).pop() || `file_${idx + 1}`;
          const mimeType = guessMimeFromName(name);
          added.push({
            id: `shelf_${now}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
            kind: guessKindFromMime(mimeType),
            name,
            path: p,
            mimeType,
            sizeBytes: 128000 + idx * 45000,
            createdAt: now,
          });
        });
      }
      if (payload.text && payload.text.trim()) {
        const trimmed = payload.text.trim();
        const isUrl = /^https?:\/\//i.test(trimmed);
        added.push({
          id: `shelf_${now}_txt_${Math.random().toString(36).slice(2, 6)}`,
          kind: isUrl ? 'url' : 'text',
          name: isUrl
            ? new URL(trimmed).hostname
            : `${trimmed.slice(0, 24)}${trimmed.length > 24 ? '…' : ''}`,
          previewText: trimmed,
          mimeType: 'text/plain',
          sizeBytes: new TextEncoder().encode(trimmed).length,
          createdAt: now,
        });
      }
      mockShelf = [...added, ...mockShelf];
      return added as CommandContractMap[K]['result'];
    }

    case COMMANDS.SHELF_REMOVE_ITEM: {
      const id = (args as { id: string }).id;
      mockShelf = mockShelf.filter((item) => item.id !== id);
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.SHELF_CLEAR:
      mockShelf = [];
      return undefined as CommandContractMap[K]['result'];

    case COMMANDS.SHELF_PACK_ZIP: {
      const ids = (args as { ids: string[] }).ids;
      const picked = mockShelf.filter((item) => ids.includes(item.id));
      const totalSize = picked.reduce((sum, i) => sum + i.sizeBytes, 0) || 40960;
      const zipItem: ShelfItem = {
        id: `shelf_zip_${Date.now()}`,
        kind: 'file',
        name: `AirShelf_${picked.length || 1}items.zip`,
        path: `C:\\Temp\\IslandAI\\AirShelf_${Date.now()}.zip`,
        mimeType: 'application/zip',
        sizeBytes: Math.round(totalSize * 0.72),
        createdAt: Date.now(),
      };
      mockShelf = [zipItem, ...mockShelf];
      return zipItem as CommandContractMap[K]['result'];
    }

    case COMMANDS.SHELF_START_DRAG: {
      void emitBridgeEvent(EVENTS.ISLAND_NOTIFY, {
        id: `notify_drag_${Date.now()}`,
        title: '原生拖出已就绪',
        body: '浏览器预览模式模拟系统拖拽（Tauri 客户端将直接拖入外部软件）',
        tone: 'info',
        createdAt: Date.now(),
      });
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.SKILL_LIST:
      return getAllMockSkills() as CommandContractMap[K]['result'];

    case COMMANDS.SKILL_EXECUTE: {
      const payload = args as { skillId: string; inputs: ShelfItem[] };
      return runMockSkillExecution(payload.skillId, payload.inputs) as CommandContractMap[K]['result'];
    }

    case COMMANDS.SKILL_UPSERT: {
      const { manifest } = args as SkillUpsertPayload;
      const sanitized: SkillManifest = {
        ...manifest,
        id: manifest.id.trim() || `custom.${Date.now()}`,
        builtin: false,
        shareable: true,
      };
      mockCustomSkills = [
        sanitized,
        ...mockCustomSkills.filter((s) => s.id !== sanitized.id),
      ];
      void emitBridgeEvent(EVENTS.SKILLS_UPDATED, getAllMockSkills());
      return sanitized as CommandContractMap[K]['result'];
    }

    case COMMANDS.SKILL_DELETE: {
      const { skillId } = args as { skillId: string };
      if (BUILTIN_MOCK_SKILLS.some((b) => b.id === skillId)) {
        throw new Error('内置官方配方受只读保护，不可删除');
      }
      mockCustomSkills = mockCustomSkills.filter((s) => s.id !== skillId);
      void emitBridgeEvent(EVENTS.SKILLS_UPDATED, getAllMockSkills());
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.SKILL_EXPORT_CODE: {
      const { skillId } = args as { skillId: string };
      const target = getAllMockSkills().find((s) => s.id === skillId);
      if (!target) {
        throw new Error(`未找到配方：${skillId}`);
      }
      const payload = buildCanonicalExport(target);
      const canonical = canonicalJson(payload);
      const b64 = toBase64Url(canonical);
      const checksum = await sha256Hex8(canonical);
      const shareCode = `ISLAND-SKILL-V1:${b64}.${checksum}`;
      const res: SkillExportResult = {
        skillId: target.id,
        shareCode,
        jsonPretty: JSON.stringify(payload, null, 2),
      };
      return res as CommandContractMap[K]['result'];
    }

    case COMMANDS.SKILL_IMPORT_CODE: {
      const { raw } = args as { raw: string };
      const trimmed = raw.trim();
      let jsonStr = trimmed;
      let expectedChecksum: string | null = null;
      if (trimmed.startsWith('ISLAND-SKILL-V1:')) {
        const body = trimmed.slice('ISLAND-SKILL-V1:'.length);
        const dotIdx = body.lastIndexOf('.');
        if (dotIdx <= 0) {
          throw new Error('分享口令格式无效（缺少校验和）');
        }
        const b64 = body.slice(0, dotIdx);
        expectedChecksum = body.slice(dotIdx + 1).trim().toLowerCase();
        jsonStr = fromBase64Url(b64);
      }
      let rawParsed: unknown;
      try {
        rawParsed = JSON.parse(jsonStr);
      } catch {
        throw new Error('无法解析 .island JSON 配方，请检查格式');
      }
      if (expectedChecksum !== null) {
        // Hash the decoded token body bytes, matching the backend's verification.
        const actualChecksum = await sha256Hex8(jsonStr);
        if (actualChecksum !== expectedChecksum) {
          throw new Error('分享口令校验失败，请确认口令复制完整');
        }
      }
      const parsed = rawParsed as Partial<SkillManifest>;
      if (!parsed.name || !parsed.executor?.type) {
        throw new Error('配方缺少必填字段（name / executor.type）');
      }
      if (parsed.executor.type === 'local_transform') {
        throw new Error('安全策略已拦截：禁止自动导入包含本地脚本/Transform 的外部配方');
      }
      const existingIds = new Set(getAllMockSkills().map((s) => s.id));
      let finalId = (parsed.id || `custom.imported.${Date.now()}`).trim();
      let renamedFrom: string | undefined;
      if (existingIds.has(finalId)) {
        renamedFrom = finalId;
        finalId = `${finalId.replace(/^builtin\./, 'custom.')}.${Math.random().toString(36).slice(2, 6)}`;
      }
      const imported: SkillManifest = {
        id: finalId,
        version: parsed.version || '1.0.0',
        name: parsed.name,
        icon: parsed.icon || 'sparkles',
        description: parsed.description || '导入的自定义 Skill 配方',
        acceptMime:
          Array.isArray(parsed.acceptMime) && parsed.acceptMime.length > 0
            ? parsed.acceptMime
            : ['*/*'],
        executor: {
          type: parsed.executor.type,
          modelTier: parsed.executor.modelTier ?? 'default',
          modelOverride: parsed.executor.modelOverride ?? undefined,
          systemPrompt: parsed.executor.systemPrompt,
          userPromptTemplate: parsed.executor.userPromptTemplate,
          temperature: parsed.executor.temperature,
        },
        output: parsed.output ?? { mode: 'text_card', autoCopy: false, allowPasteBack: true },
        author: parsed.author || 'Community',
        shareable: true,
        builtin: false,
      };
      mockCustomSkills = [imported, ...mockCustomSkills];
      void emitBridgeEvent(EVENTS.SKILLS_UPDATED, getAllMockSkills());
      const result: SkillImportResult = { manifest: imported, renamedFrom };
      return result as CommandContractMap[K]['result'];
    }

    case COMMANDS.STATS_GET_DAILY: {
      const foldedToday = mockGuardMessages.filter((m) => m.priority === 'folded').length;
      const urgentToday = mockGuardMessages.filter((m) => m.priority === 'urgent').length;
      const summary: DailyStatsSummary = {
        skillRunsToday: mockSkillRunsToday,
        approvalsHandledToday: mockApprovalsToday,
        foldedMessagesToday: foldedToday + 14,
        urgentAlertsToday: urgentToday + 2,
        customSkillCount: mockCustomSkills.length,
        shelfItemCount: mockShelf.length,
        clipboardItemCount: mockClipboard.length,
      };
      return summary as CommandContractMap[K]['result'];
    }

    case COMMANDS.GUARD_LIST_MESSAGES: {
      const payload = (args ?? {}) as {
        priority?: GuardMessagePriority;
        unreadOnly?: boolean;
        limit?: number;
      };
      let list = [...mockGuardMessages].sort((a, b) => b.createdAt - a.createdAt);
      if (payload.priority) {
        list = list.filter((m) => m.priority === payload.priority);
      }
      if (payload.unreadOnly) {
        list = list.filter((m) => !m.read);
      }
      return list.slice(0, payload.limit ?? 100) as CommandContractMap[K]['result'];
    }

    case COMMANDS.GUARD_INGEST_MESSAGE: {
      const payload = args as GuardIngestPayload;
      const guardCfg = mockSettings.guard ?? DEFAULT_GUARD_SETTINGS;
      const hay = `${payload.source} ${payload.sender ?? ''} ${payload.title} ${payload.body}`.toLowerCase();
      const isMuted = guardCfg.mutedSources.some(
        (s) => s.trim() && payload.source.toLowerCase().includes(s.trim().toLowerCase()),
      );
      const matchedKeyword = isMuted
        ? undefined
        : guardCfg.urgentKeywords.find(
            (kw) => kw.trim() && hay.includes(kw.trim().toLowerCase()),
          );
      const priority: GuardMessagePriority =
        !guardCfg.enabled || Boolean(matchedKeyword) ? 'urgent' : 'folded';
      const msg: GuardMessage = {
        id: `gmsg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        source: payload.source,
        sender: payload.sender,
        title: payload.title,
        body: payload.body,
        summary: deriveSummary(payload.title, payload.body),
        priority,
        matchedKeyword,
        read: false,
        createdAt: Date.now(),
      };
      mockGuardMessages = [msg, ...mockGuardMessages].slice(0, 200);
      void emitBridgeEvent(EVENTS.GUARD_MESSAGE_RECEIVED, msg);
      if (msg.priority === 'urgent') {
        void emitBridgeEvent(EVENTS.GUARD_URGENT_ALERT, msg);
      }
      return msg as CommandContractMap[K]['result'];
    }

    case COMMANDS.GUARD_MARK_READ: {
      const payload = (args ?? {}) as { ids?: string[]; all?: boolean };
      if (payload.all) {
        mockGuardMessages = mockGuardMessages.map((m) => ({ ...m, read: true }));
      } else if (payload.ids && payload.ids.length > 0) {
        const setIds = new Set(payload.ids);
        mockGuardMessages = mockGuardMessages.map((m) =>
          setIds.has(m.id) ? { ...m, read: true } : m,
        );
      }
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.GUARD_CLEAR_MESSAGES: {
      const readOnly = (args as { readOnly?: boolean } | undefined)?.readOnly ?? false;
      mockGuardMessages = readOnly ? mockGuardMessages.filter((m) => !m.read) : [];
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.GUARD_SUMMARIZE_FOLDED:
      return runMockGuardSummarize() as CommandContractMap[K]['result'];

    case COMMANDS.GUARD_OPEN_SOURCE: {
      const { source } = args as { source: string };
      void emitBridgeEvent(EVENTS.ISLAND_NOTIFY, {
        id: `guard_open_${Date.now()}`,
        title: '已尝试直达来源应用',
        body: source,
        tone: 'info',
        createdAt: Date.now(),
      });
      return false as CommandContractMap[K]['result'];
    }

    case COMMANDS.GUARD_GET_LISTENER_STATUS:
      return { ...mockGuardListenerStatus } as CommandContractMap[K]['result'];

    case COMMANDS.GUARD_REQUEST_LISTENER_ACCESS: {
      mockGuardListenerStatus = {
        ...mockGuardListenerStatus,
        accessStatus: 'allowed',
        capturedCount: Math.max(3, mockGuardListenerStatus.capturedCount),
        detail: '已授权 WinRT Toast 通知监听，正在每 4 秒自动静默接管系统通知',
      };
      return { ...mockGuardListenerStatus } as CommandContractMap[K]['result'];
    }

    case COMMANDS.APPROVAL_RESPOND: {
      mockApprovalsToday += 1;
      const payload = args as CommandContractMap[typeof COMMANDS.APPROVAL_RESPOND]['args'];
      void emitBridgeEvent(EVENTS.ISLAND_NOTIFY, {
        id: `notify_apr_${Date.now()}`,
        title: payload.decision === 'approve' ? '已批准 Agent 操作' : '已拒绝高危操作',
        body: `请求 ${payload.requestId.slice(0, 12)} 已同步回传给 MCP 客户端`,
        tone: payload.decision === 'approve' ? 'good' : 'warn',
        createdAt: Date.now(),
      });
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.MCP_GET_CONNECTION_INFO:
      return buildMockMcpInfo() as CommandContractMap[K]['result'];

    case COMMANDS.AGENT_LIST_TASKS:
      return [...mockTasks] as CommandContractMap[K]['result'];

    case COMMANDS.AGENT_GET_QUOTA_SNAPSHOTS:
      return structuredClone(mockQuotas) as CommandContractMap[K]['result'];

    case COMMANDS.AGENT_REFRESH_DISCOVERY: {
      const now = Date.now();
      mockQuotas = mockQuotas.map((q) => ({ ...q, updatedAt: now }));
      const snapshot = structuredClone(mockQuotas);
      void emitBridgeEvent(EVENTS.AGENT_QUOTAS_UPDATED, snapshot);
      return snapshot as CommandContractMap[K]['result'];
    }

    case COMMANDS.HOOKS_GET_STATUS:
      return { ...mockHookStatus } as CommandContractMap[K]['result'];

    case COMMANDS.HOOKS_INSTALL_CLAUDE_CODE: {
      const payload = args as
        | CommandContractMap[typeof COMMANDS.HOOKS_INSTALL_CLAUDE_CODE]['args']
        | undefined;
      mockHookStatus = {
        ...mockHookStatus,
        claudeCodeInstalled: true,
        autoApproveLowRisk: Boolean(payload?.autoApproveLowRisk ?? true),
      };
      void emitBridgeEvent(EVENTS.ISLAND_NOTIFY, {
        id: `notify_hook_${Date.now()}`,
        title: 'Claude Code Hooks 已接入',
        body: '已写入 ~/.claude/settings.json（自动备份原配置）',
        tone: 'good',
        createdAt: Date.now(),
      });
      const result: HookInstallResult = {
        ok: true,
        message: '已写入 ~/.claude/settings.json（已自动备份原配置）',
        status: { ...mockHookStatus },
      };
      return result as CommandContractMap[K]['result'];
    }

    case COMMANDS.HOOKS_UNINSTALL_CLAUDE_CODE: {
      mockHookStatus = {
        ...mockHookStatus,
        claudeCodeInstalled: false,
      };
      const result: HookInstallResult = {
        ok: true,
        message: '已安全移除 IslandAI Claude Code Hooks',
        status: { ...mockHookStatus },
      };
      return result as CommandContractMap[K]['result'];
    }

    case COMMANDS.HOOKS_INSTALL_WORKBUDDY: {
      const payload = args as
        | CommandContractMap[typeof COMMANDS.HOOKS_INSTALL_WORKBUDDY]['args']
        | undefined;
      mockHookStatus = {
        ...mockHookStatus,
        workbuddyInstalled: true,
        workbuddyAutoApproveLowRisk: Boolean(payload?.autoApproveLowRisk ?? true),
      };
      void emitBridgeEvent(EVENTS.ISLAND_NOTIFY, {
        id: `notify_hook_wb_${Date.now()}`,
        title: 'WorkBuddy Hooks 已接入',
        body: '已写入 ~/.workbuddy/settings.json（自动备份原配置）',
        tone: 'good',
        createdAt: Date.now(),
      });
      const result: HookInstallResult = {
        ok: true,
        message: '已写入 ~/.workbuddy/settings.json（已自动备份原配置）',
        status: { ...mockHookStatus },
      };
      return result as CommandContractMap[K]['result'];
    }

    case COMMANDS.HOOKS_UNINSTALL_WORKBUDDY: {
      mockHookStatus = {
        ...mockHookStatus,
        workbuddyInstalled: false,
      };
      const result: HookInstallResult = {
        ok: true,
        message: '已安全移除 IslandAI WorkBuddy Hooks',
        status: { ...mockHookStatus },
      };
      return result as CommandContractMap[K]['result'];
    }

    case COMMANDS.AV_GET_DEVICE_STATE:
      return { ...mockAvState } as CommandContractMap[K]['result'];

    case COMMANDS.TELEPROMPTER_GET_SCRIPT:
      return { ...mockTeleprompterScript } as CommandContractMap[K]['result'];

    case COMMANDS.TELEPROMPTER_SAVE_SCRIPT: {
      const payload = args as TeleprompterScriptPayload;
      mockTeleprompterScript = {
        script: payload.script,
        contextNotes: payload.contextNotes,
      };
      persistMockTeleprompterScript();
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.TELEPROMPTER_AI_ASSIST: {
      const payload = args as TeleprompterAssistRequest;
      return runMockTeleprompterAssist(payload) as CommandContractMap[K]['result'];
    }

    case COMMANDS.COMPANION_RESET_HYDRATE: {
      void emitBridgeEvent(EVENTS.COMPANION_ACTIVITY, {
        level: 'idle',
        continuousActiveMins: 0,
        hydrateSuggested: false,
        updatedAt: Date.now(),
      });
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.COMPANION_LIST_CUSTOM: {
      return structuredClone(mockCustomCompanions) as CommandContractMap[K]['result'];
    }

    case COMMANDS.COMPANION_SAVE_CUSTOM: {
      const payload = args as SaveCustomCompanionPayload;
      const requestedId = payload.id?.trim();
      const existing = requestedId
        ? mockCustomCompanions.find((item) => item.id === requestedId)
        : undefined;
      const id =
        requestedId ||
        `pet_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const item: CustomCompanionItem = {
        id,
        name: payload.name.trim() || '自定义萌宠',
        idleImageDataUrl: payload.idleImageDataUrl,
        ...(payload.singOpenImageDataUrl?.trim()
          ? { singOpenImageDataUrl: payload.singOpenImageDataUrl }
          : {}),
        createdAt: existing?.createdAt ?? Date.now(),
      };
      if (existing) {
        mockCustomCompanions = mockCustomCompanions.map((entry) =>
          entry.id === id ? item : entry,
        );
      } else {
        mockCustomCompanions = [item, ...mockCustomCompanions];
      }
      persistMockCustomCompanions();
      void emitBridgeEvent(
        EVENTS.COMPANION_CUSTOM_UPDATED,
        structuredClone(mockCustomCompanions),
      );
      return structuredClone(item) as CommandContractMap[K]['result'];
    }

    case COMMANDS.COMPANION_DELETE_CUSTOM: {
      const { id } = args as { id: string };
      mockCustomCompanions = mockCustomCompanions.filter((item) => item.id !== id);
      persistMockCustomCompanions();
      void emitBridgeEvent(
        EVENTS.COMPANION_CUSTOM_UPDATED,
        structuredClone(mockCustomCompanions),
      );
      if (mockSettings.layout.companionPreset === `custom:${id}`) {
        mockSettings = {
          ...mockSettings,
          layout: {
            ...mockSettings.layout,
            companionPreset: 'cat',
          },
        };
        persistMockSettings();
        void emitBridgeEvent(EVENTS.SETTINGS_UPDATED, structuredClone(mockSettings));
      }
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.SYSTEM_GET_METRICS:
      mockMetrics = {
        ...mockMetrics,
        cpuPercent: Math.max(4, Math.min(92, Math.round(mockMetrics.cpuPercent + (Math.random() * 6 - 3)))),
        netDownKbps: Math.max(0, Math.round(180 + Math.random() * 620)),
        netUpKbps: Math.max(0, Math.round(18 + Math.random() * 96)),
        updatedAt: Date.now(),
      };
      return { ...mockMetrics } as CommandContractMap[K]['result'];

    case COMMANDS.CONTEXT_GET_FOREGROUND:
      return { ...mockContext } as CommandContractMap[K]['result'];

    case COMMANDS.CALENDAR_GET_NEXT:
    case COMMANDS.CALENDAR_REFRESH:
      return buildMockCalendarEvent() as CommandContractMap[K]['result'];

    case COMMANDS.CLIPBOARD_GET_SEQUENCE: {
      mockClipboardSequence += 1;
      return mockClipboardSequence as CommandContractMap[K]['result'];
    }

    case COMMANDS.CLIPBOARD_LIST: {
      const payload = (args ?? {}) as { query?: string; limit?: number };      const q = payload.query?.trim().toLowerCase() ?? '';
      const filtered = mockClipboard
        .filter((item) => {
          if (!q) return true;
          return (
            item.preview.toLowerCase().includes(q) ||
            (item.fullText?.toLowerCase().includes(q) ?? false)
          );
        })
        .sort((a, b) => {
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
          return b.createdAt - a.createdAt;
        });
      const limit = payload.limit ?? 80;
      return filtered.slice(0, limit) as CommandContractMap[K]['result'];
    }

    case COMMANDS.CLIPBOARD_TOGGLE_PIN: {
      const { id } = args as { id: string };
      let updated: ClipboardItem | undefined;
      mockClipboard = mockClipboard.map((item) => {
        if (item.id === id) {
          updated = { ...item, pinned: !item.pinned };
          return updated;
        }
        return item;
      });
      return (updated ?? mockClipboard[0]) as CommandContractMap[K]['result'];
    }

    case COMMANDS.CLIPBOARD_DELETE_ITEM: {
      const { id } = args as { id: string };
      mockClipboard = mockClipboard.filter((item) => item.id !== id);
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.CLIPBOARD_CLEAR: {
      const keepPinned = (args as { keepPinned?: boolean } | undefined)?.keepPinned ?? true;
      mockClipboard = keepPinned ? mockClipboard.filter((i) => i.pinned) : [];
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.CLIPBOARD_PASTE_ITEM: {
      const { id } = args as { id: string };
      const item = mockClipboard.find((c) => c.id === id);
      void emitBridgeEvent(EVENTS.ISLAND_NOTIFY, {
        id: `clip_paste_${Date.now()}`,
        title: '已回填粘贴至原窗口',
        body: item?.preview.slice(0, 32) ?? '剪贴板内容已写入',
        tone: 'good',
        createdAt: Date.now(),
      });
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.QUICK_ASK_EXECUTE: {
      const payload = args as QuickAskRequest;
      return runMockQuickAsk(payload) as CommandContractMap[K]['result'];
    }

    case COMMANDS.QUICK_ASK_PASTE_BACK: {
      const { text } = args as { text: string };
      void emitBridgeEvent(EVENTS.ISLAND_NOTIFY, {
        id: `qa_paste_${Date.now()}`,
        title: '闪念回答已贴回原光标',
        body: text.slice(0, 34),
        tone: 'good',
        createdAt: Date.now(),
      });
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.MEMO_LIST: {
      const q = ((args as { query?: string } | undefined)?.query ?? '').trim().toLowerCase();
      const sorted = [...mockMemos]
        .filter((m) => {
          if (!q) return true;
          return (
            m.title.toLowerCase().includes(q) || m.content.toLowerCase().includes(q)
          );
        })
        .sort((a, b) => {
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
          if (a.completed !== b.completed) return a.completed ? 1 : -1;
          return b.updatedAt - a.updatedAt;
        });
      return sorted as CommandContractMap[K]['result'];
    }

    case COMMANDS.MEMO_UPSERT: {
      const payload = args as CommandContractMap[typeof COMMANDS.MEMO_UPSERT]['args'];
      const now = Date.now();
      const existing = payload.id ? mockMemos.find((m) => m.id === payload.id) : undefined;
      if (existing) {
        const updated: MemoItem = {
          ...existing,
          title: payload.title.trim() || '未命名备忘',
          content: payload.content,
          pinned: payload.pinned ?? existing.pinned,
          completed: payload.completed ?? existing.completed,
          updatedAt: now,
        };
        mockMemos = mockMemos.map((m) => (m.id === updated.id ? updated : m));
        return updated as CommandContractMap[K]['result'];
      }
      const created: MemoItem = {
        id: `memo_${now}_${Math.random().toString(36).slice(2, 6)}`,
        title: payload.title.trim() || '快速备忘',
        content: payload.content,
        pinned: Boolean(payload.pinned),
        completed: Boolean(payload.completed),
        createdAt: now,
        updatedAt: now,
      };
      mockMemos = [created, ...mockMemos];
      return created as CommandContractMap[K]['result'];
    }

    case COMMANDS.MEMO_TOGGLE_PIN: {
      const { id } = args as { id: string };
      let updated: MemoItem | undefined;
      mockMemos = mockMemos.map((m) => {
        if (m.id === id) {
          updated = { ...m, pinned: !m.pinned, updatedAt: Date.now() };
          return updated;
        }
        return m;
      });
      return (updated ?? mockMemos[0]) as CommandContractMap[K]['result'];
    }

    case COMMANDS.MEMO_TOGGLE_COMPLETE: {
      const { id } = args as { id: string };
      let updated: MemoItem | undefined;
      mockMemos = mockMemos.map((m) => {
        if (m.id === id) {
          updated = { ...m, completed: !m.completed, updatedAt: Date.now() };
          return updated;
        }
        return m;
      });
      return (updated ?? mockMemos[0]) as CommandContractMap[K]['result'];
    }

    case COMMANDS.MEMO_DELETE: {
      const { id } = args as { id: string };
      mockMemos = mockMemos.filter((m) => m.id !== id);
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.MEETING_GET_STATE:
      return { ...mockMeetingRecorder } as CommandContractMap[K]['result'];

    case COMMANDS.MEETING_START_RECORDING: {
      const payload = (args ?? {}) as CommandContractMap[typeof COMMANDS.MEETING_START_RECORDING]['args'];
      const now = Date.now();
      const noteId = `meeting_${now}_${Math.random().toString(36).slice(2, 6)}`;
      const audioSource: MeetingAudioSource =
        payload.audioSource ?? mockSettings.stt?.audioSource ?? 'system_and_mic';
      const sttMode: SttMode = payload.sttMode ?? mockSettings.stt?.mode ?? 'cloud';
      const title =
        payload.title?.trim() ||
        `会议纪要 ${new Date().toTimeString().slice(0, 5)}`;

      const newNote: MeetingNote = {
        id: noteId,
        title,
        audioSource,
        sttMode,
        durationSec: 0,
        transcript: '',
        summaryMarkdown: '',
        status: 'recording',
        createdAt: now,
        updatedAt: now,
      };
      mockMeetingNotes = [newNote, ...mockMeetingNotes];
      mockMeetingRecorder = {
        activeNoteId: noteId,
        isRecording: true,
        isPaused: false,
        elapsedSec: 0,
        audioLevel: 0.25,
        audioSource,
        sttMode,
        liveTranscript: '',
        statusText:
          audioSource === 'system_only'
            ? '隐形听会中 · 仅采集系统音频'
            : sttMode === 'local'
              ? '本地离线转写就绪'
              : '云端转写就绪',
      };

      clearMockMeetingTimers();

      const demoLines =
        audioSource === 'system_only'
          ? [
              '面试官：你们的灵动岛在 Windows 共享屏幕时，怎么保证提词器不被腾讯会议和 OBS 录进去？',
              '以及本地模型和云端 API 的密钥安全是如何隔离的？',
              '如果用户不想安装本地大模型，前端透明窗口又是怎么做到零焦点抢占和 60fps 丝滑动画的？',
              '最后一个问题：你们的 MCP 安全审批闸门在遇到高危命令时会怎么拦截？',
            ]
          : [
              '大家下午好，我们先快速过一下本周的核心里程碑。',
              '前端已经把结果卡片放宽并接入安全 Markdown 渲染，不再出现原始星号。',
              '会议纪要支持系统声音与麦克风混录，离线模型按需下载不占安装包体积。',
              '接下来确认 GitHub 一键更新的 SHA-256 校验与静默安装体验。',
            ];
      let lineIdx = 0;

      mockMeetingTickTimer = window.setInterval(() => {
        if (!mockMeetingRecorder.isRecording) {
          clearMockMeetingTimers();
          return;
        }
        if (mockMeetingRecorder.isPaused) {
          mockMeetingRecorder = { ...mockMeetingRecorder, audioLevel: 0.04 };
          void emitBridgeEvent(EVENTS.MEETING_STATE_UPDATED, { ...mockMeetingRecorder });
          return;
        }
        const nextSec = mockMeetingRecorder.elapsedSec + 1;
        const level = Number((0.18 + Math.random() * 0.72).toFixed(2));
        mockMeetingRecorder = {
          ...mockMeetingRecorder,
          elapsedSec: nextSec,
          audioLevel: level,
        };
        void emitBridgeEvent(EVENTS.MEETING_STATE_UPDATED, { ...mockMeetingRecorder });
      }, 1000);

      mockMeetingTranscriptTimer = window.setInterval(() => {
        if (!mockMeetingRecorder.isRecording) {
          clearMockMeetingTimers();
          return;
        }
        if (mockMeetingRecorder.isPaused || lineIdx >= demoLines.length) {
          return;
        }
        const sec = mockMeetingRecorder.elapsedSec;
        const mm = String(Math.floor(sec / 60)).padStart(2, '0');
        const ss = String(sec % 60).padStart(2, '0');
        const chunk = `[${mm}:${ss}] ${demoLines[lineIdx]}`;
        lineIdx += 1;
        const transcript = mockMeetingRecorder.liveTranscript
          ? `${mockMeetingRecorder.liveTranscript}\n${chunk}`
          : chunk;

        mockMeetingNotes = mockMeetingNotes.map((n) =>
          n.id === noteId
            ? { ...n, transcript, durationSec: Math.max(1, sec), updatedAt: Date.now() }
            : n,
        );
        mockMeetingRecorder = {
          ...mockMeetingRecorder,
          liveTranscript: transcript,
        };
        void emitBridgeEvent(EVENTS.MEETING_TRANSCRIPT_UPDATED, {
          noteId,
          transcript,
          latestChunk: chunk,
        });
        void emitBridgeEvent(EVENTS.MEETING_STATE_UPDATED, { ...mockMeetingRecorder });
      }, 2500);

      void emitBridgeEvent(EVENTS.MEETING_STATE_UPDATED, { ...mockMeetingRecorder });
      return { ...mockMeetingRecorder } as CommandContractMap[K]['result'];
    }

    case COMMANDS.MEETING_PAUSE_RECORDING: {
      const { paused } = args as { paused: boolean };
      mockMeetingRecorder = {
        ...mockMeetingRecorder,
        isPaused: paused,
        audioLevel: paused ? 0.03 : 0.25,
        statusText: paused ? '录音已暂停' : '正在实时录音',
      };
      void emitBridgeEvent(EVENTS.MEETING_STATE_UPDATED, { ...mockMeetingRecorder });
      return { ...mockMeetingRecorder } as CommandContractMap[K]['result'];
    }

    case COMMANDS.MEETING_STOP_RECORDING: {
      clearMockMeetingTimers();
      const noteId = mockMeetingRecorder.activeNoteId;
      const elapsed = mockMeetingRecorder.elapsedSec;
      const transcript =
        mockMeetingRecorder.liveTranscript ||
        '[00:02] 本次会议已完成录音，正在生成结构化 AI 纪要。';
      mockMeetingRecorder = {
        ...mockMeetingRecorder,
        activeNoteId: undefined,
        isRecording: false,
        isPaused: false,
        audioLevel: 0,
        statusText: '正在生成 AI 纪要...',
      };
      void emitBridgeEvent(EVENTS.MEETING_STATE_UPDATED, { ...mockMeetingRecorder });

      let target = mockMeetingNotes.find((n) => n.id === noteId);
      if (target) {
        target = {
          ...target,
          durationSec: Math.max(1, elapsed),
          transcript,
          status: 'summarizing',
          updatedAt: Date.now(),
        };
        mockMeetingNotes = mockMeetingNotes.map((n) => (n.id === target!.id ? target! : n));
      } else {
        target = {
          id: `meeting_${Date.now()}`,
          title: '快速会议纪要',
          audioSource: mockMeetingRecorder.audioSource,
          sttMode: mockMeetingRecorder.sttMode,
          durationSec: Math.max(1, elapsed),
          transcript,
          summaryMarkdown: '',
          status: 'summarizing',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        mockMeetingNotes = [target, ...mockMeetingNotes];
      }
      runMockMeetingSummarize(target.id);
      return { ...target } as CommandContractMap[K]['result'];
    }

    case COMMANDS.MEETING_LIST_NOTES: {
      const payload = (args ?? {}) as { query?: string; limit?: number };
      const q = (payload.query ?? '').trim().toLowerCase();
      const filtered = mockMeetingNotes
        .filter((n) => {
          if (!q) return true;
          return (
            n.title.toLowerCase().includes(q) ||
            n.transcript.toLowerCase().includes(q) ||
            n.summaryMarkdown.toLowerCase().includes(q)
          );
        })
        .sort((a, b) => b.createdAt - a.createdAt);
      return filtered.slice(0, payload.limit ?? 50) as CommandContractMap[K]['result'];
    }

    case COMMANDS.MEETING_GET_NOTE: {
      const { id } = args as { id: string };
      const found = mockMeetingNotes.find((n) => n.id === id) ?? null;
      return (found ? { ...found } : null) as CommandContractMap[K]['result'];
    }

    case COMMANDS.MEETING_DELETE_NOTE: {
      const { id } = args as { id: string };
      mockMeetingNotes = mockMeetingNotes.filter((n) => n.id !== id);
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.MEETING_SUMMARIZE_NOTE: {
      const { id } = args as { id: string };
      mockMeetingNotes = mockMeetingNotes.map((n) =>
        n.id === id ? { ...n, status: 'summarizing', updatedAt: Date.now() } : n,
      );
      return runMockMeetingSummarize(id) as CommandContractMap[K]['result'];
    }

    case COMMANDS.MEETING_EXPORT_TO_SHELF: {
      const { id } = args as { id: string };
      const note = mockMeetingNotes.find((n) => n.id === id);
      const md =
        note?.summaryMarkdown ||
        `# ${note?.title ?? '会议纪要'}\n\n${note?.transcript ?? ''}`;
      const safeTitle = (note?.title ?? '会议纪要').replace(/[\\/:*?"<>|]/g, '_');
      const shelfItem: ShelfItem = {
        id: `shelf_meeting_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'file',
        name: `${safeTitle}.md`,
        previewText: md.slice(0, 180),
        mimeType: 'text/markdown',
        sizeBytes: new TextEncoder().encode(md).length,
        createdAt: Date.now(),
      };
      mockShelf = [shelfItem, ...mockShelf];
      return shelfItem as CommandContractMap[K]['result'];
    }

    case COMMANDS.STT_SET_API_KEY: {
      const { apiKey } = args as { apiKey: string };
      const saved = apiKey.trim().length > 0;
      mockSettings = {
        ...mockSettings,
        stt: { ...(mockSettings.stt ?? DEFAULT_STT_SETTINGS), hasCloudApiKey: saved },
      };
      persistMockSettings();
      return saved as CommandContractMap[K]['result'];
    }

    case COMMANDS.STT_GET_OFFLINE_MODEL_STATUS:
      return { ...getActiveMockOfflineModel() } as CommandContractMap[K]['result'];

    case COMMANDS.STT_DOWNLOAD_OFFLINE_MODEL: {
      const targetId = getOfflineSttModelMeta(mockSettings.stt?.localModelId).id;
      const current = mockOfflineModels[targetId];
      if (current.installed) {
        return { ...current } as CommandContractMap[K]['result'];
      }
      if (mockModelDownloadTimer !== null) {
        window.clearInterval(mockModelDownloadTimer);
      }
      mockOfflineModels[targetId] = {
        ...current,
        downloading: true,
        progress: 4,
        downloadedBytes: Math.round(current.totalBytes * 0.04),
        error: undefined,
      };
      void emitBridgeEvent(EVENTS.MEETING_MODEL_DOWNLOAD_PROGRESS, {
        ...mockOfflineModels[targetId],
      });
      mockModelDownloadTimer = window.setInterval(() => {
        const prev = mockOfflineModels[targetId];
        const nextPct = Math.min(100, prev.progress + 12);
        const done = nextPct >= 100;
        const nextStatus: OfflineModelStatus = {
          ...prev,
          downloading: !done,
          installed: done,
          progress: nextPct,
          downloadedBytes: done
            ? prev.totalBytes
            : Math.round((prev.totalBytes * nextPct) / 100),
          path: done
            ? `C:\\Users\\Demo\\AppData\\Local\\IslandAI\\models\\${targetId}.bin`
            : undefined,
        };
        mockOfflineModels[targetId] = nextStatus;
        if (getOfflineSttModelMeta(mockSettings.stt?.localModelId).id === targetId) {
          void emitBridgeEvent(EVENTS.MEETING_MODEL_DOWNLOAD_PROGRESS, { ...nextStatus });
        }
        if (done && mockModelDownloadTimer !== null) {
          window.clearInterval(mockModelDownloadTimer);
          mockModelDownloadTimer = null;
        }
      }, 280);
      return { ...mockOfflineModels[targetId] } as CommandContractMap[K]['result'];
    }

    case COMMANDS.STT_DELETE_OFFLINE_MODEL: {
      const targetId = getOfflineSttModelMeta(mockSettings.stt?.localModelId).id;
      if (mockModelDownloadTimer !== null) {
        window.clearInterval(mockModelDownloadTimer);
        mockModelDownloadTimer = null;
      }
      const nextStatus = createInitialMockOfflineModel(targetId);
      mockOfflineModels[targetId] = nextStatus;
      void emitBridgeEvent(EVENTS.MEETING_MODEL_DOWNLOAD_PROGRESS, { ...nextStatus });
      return { ...nextStatus } as CommandContractMap[K]['result'];
    }

    case COMMANDS.UPDATER_CHECK: {
      mockUpdateProgress = {
        status: mockUpdateInfo.hasUpdate ? 'available' : 'up_to_date',
        latestVersion: mockUpdateInfo.latestVersion,
        downloadedBytes: 0,
        totalBytes: mockUpdateInfo.assetSizeBytes ?? 0,
        progress: 0,
        message: mockUpdateInfo.hasUpdate
          ? `发现新版本 v${mockUpdateInfo.latestVersion}`
          : '已是最新版本',
      };
      void emitBridgeEvent(EVENTS.UPDATER_PROGRESS, { ...mockUpdateProgress });
      return { ...mockUpdateInfo } as CommandContractMap[K]['result'];
    }

    case COMMANDS.UPDATER_GET_STATUS:
      return { ...mockUpdateProgress } as CommandContractMap[K]['result'];

    case COMMANDS.UPDATER_INSTALL: {
      if (mockUpdaterTimer !== null) {
        window.clearInterval(mockUpdaterTimer);
      }
      const total = mockUpdateInfo.assetSizeBytes ?? 18_450_000;
      let pct = 0;
      mockUpdateProgress = {
        status: 'downloading',
        latestVersion: mockUpdateInfo.latestVersion,
        downloadedBytes: 0,
        totalBytes: total,
        progress: 0,
        message: '正在从 GitHub 下载更新安装包...',
      };
      void emitBridgeEvent(EVENTS.UPDATER_PROGRESS, { ...mockUpdateProgress });
      mockUpdaterTimer = window.setInterval(() => {
        pct = Math.min(100, pct + 20);
        if (pct < 100) {
          mockUpdateProgress = {
            status: 'downloading',
            latestVersion: mockUpdateInfo.latestVersion,
            downloadedBytes: Math.round((total * pct) / 100),
            totalBytes: total,
            progress: pct,
            message: `正在下载 ${mockUpdateInfo.assetName ?? '安装包'} (${pct}%)`,
          };
          void emitBridgeEvent(EVENTS.UPDATER_PROGRESS, { ...mockUpdateProgress });
        } else {
          if (mockUpdaterTimer !== null) {
            window.clearInterval(mockUpdaterTimer);
            mockUpdaterTimer = null;
          }
          mockUpdateProgress = {
            status: 'verifying',
            latestVersion: mockUpdateInfo.latestVersion,
            downloadedBytes: total,
            totalBytes: total,
            progress: 100,
            message: '正在校验 SHA-256 完整性...',
          };
          void emitBridgeEvent(EVENTS.UPDATER_PROGRESS, { ...mockUpdateProgress });
          window.setTimeout(() => {
            mockUpdateProgress = {
              status: 'installing',
              latestVersion: mockUpdateInfo.latestVersion,
              downloadedBytes: total,
              totalBytes: total,
              progress: 100,
              message: '校验通过，正在启动安装程序并自动重启...',
            };
            void emitBridgeEvent(EVENTS.UPDATER_PROGRESS, { ...mockUpdateProgress });
          }, 800);
        }
      }, 320);
      return undefined as CommandContractMap[K]['result'];
    }

    case COMMANDS.WORKLIFE_TAP_WOODEN_FISH: {
      const phrases = ['功德+1', '血压-1', '耐心+1', '烦恼-1', 'Bug-1', '灵感+1'];
      const currentWorklife: WorkLifeSettings =
        mockSettings.worklife ?? structuredClone(DEFAULT_WORKLIFE_SETTINGS);
      const nextCount = (currentWorklife.woodenFishCount ?? 0) + 1;
      const phrase = phrases[(nextCount - 1) % phrases.length];
      mockSettings = {
        ...mockSettings,
        worklife: {
          ...currentWorklife,
          woodenFishCount: nextCount,
        },
      };
      persistMockSettings();
      const result: WoodenFishTapResult = {
        count: nextCount,
        phrase,
        tappedAt: Date.now(),
      };
      void emitBridgeEvent(EVENTS.WOODEN_FISH_TAPPED, result);
      return result as CommandContractMap[K]['result'];
    }

    case COMMANDS.CONFIG_GET:
      return structuredClone(mockSettings) as CommandContractMap[K]['result'];

    case COMMANDS.CONFIG_UPDATE: {
      const patch = (args as { patch: PartialAppSettings }).patch;
      mockSettings = {
        ...mockSettings,
        ...patch,
        llm: { ...mockSettings.llm, ...(patch.llm ?? {}) },
        layout: { ...mockSettings.layout, ...(patch.layout ?? {}) },
        teleprompter: { ...mockSettings.teleprompter, ...(patch.teleprompter ?? {}) },
        calendar: patch.calendar
          ? { ...mockSettings.calendar, ...patch.calendar }
          : mockSettings.calendar,
        guard: patch.guard
          ? { ...DEFAULT_GUARD_SETTINGS, ...patch.guard }
          : (mockSettings.guard ?? structuredClone(DEFAULT_GUARD_SETTINGS)),
        stt: patch.stt
          ? { ...(mockSettings.stt ?? DEFAULT_STT_SETTINGS), ...patch.stt }
          : (mockSettings.stt ?? structuredClone(DEFAULT_STT_SETTINGS)),
        worklife: patch.worklife
          ? { ...(mockSettings.worklife ?? DEFAULT_WORKLIFE_SETTINGS), ...patch.worklife }
          : (mockSettings.worklife ?? structuredClone(DEFAULT_WORKLIFE_SETTINGS)),
      };
      persistMockSettings();
      void emitInternalCrossWindow(EVENTS.SETTINGS_UPDATED, structuredClone(mockSettings));
      return structuredClone(mockSettings) as CommandContractMap[K]['result'];
    }

    case COMMANDS.CONFIG_SET_API_KEY: {
      const apiKey = (args as { apiKey: string }).apiKey;
      const saved = apiKey.trim().length > 0;
      mockSettings = {
        ...mockSettings,
        llm: { ...mockSettings.llm, hasApiKey: saved },
      };
      persistMockSettings();
      return saved as CommandContractMap[K]['result'];
    }

    default:
      return undefined as CommandContractMap[K]['result'];
  }
}

// ============================================================================
// Strongly-Typed Public IPC Bridge API
// ============================================================================

export async function invokeCommand<K extends CommandName>(
  cmd: K,
  ...argsList: Record<string, never> extends CommandContractMap[K]['args']
    ? [args?: CommandContractMap[K]['args']]
    : [args: CommandContractMap[K]['args']]
): Promise<CommandContractMap[K]['result']> {
  const args = argsList[0] as CommandContractMap[K]['args'] | undefined;
  if (!isTauriRuntime()) {
    return handleMockCommand(cmd, args);
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<CommandContractMap[K]['result']>(cmd, args as Record<string, unknown> | undefined);
}

export async function listenEvent<K extends EventName>(
  event: K,
  handler: (payload: EventPayloadMap[K]) => void,
): Promise<UnlistenFn> {
  if (isTauriRuntime()) {
    const { listen } = await import('@tauri-apps/api/event');
    return listen<EventPayloadMap[K]>(event, (ev) => {
      handler(ev.payload);
    });
  }

  return subscribeLocalEvent(event, (payload) => {
    handler(payload as EventPayloadMap[K]);
  });
}

// ============================================================================
// Typed Convenience Wrappers (Strictly backed by COMMANDS registry)
// ============================================================================

export async function openSettingsWindow(): Promise<void> {
  await invokeCommand(COMMANDS.OPEN_SETTINGS_WINDOW);
}

export async function getMediaSnapshot(): Promise<MediaSnapshot | null> {
  try {
    return await invokeCommand(COMMANDS.MEDIA_GET_SNAPSHOT);
  } catch {
    return null;
  }
}

export async function listAgentTasks(): Promise<AgentTaskState[]> {
  try {
    return await invokeCommand(COMMANDS.AGENT_LIST_TASKS);
  } catch {
    return [];
  }
}

// Memo helpers (M15)
export async function listMemos(query?: string): Promise<MemoItem[]> {
  return invokeCommand(COMMANDS.MEMO_LIST, query ? { query } : {});
}

export async function upsertMemoItem(
  payload: CommandContractMap[typeof COMMANDS.MEMO_UPSERT]['args'],
): Promise<MemoItem> {
  return invokeCommand(COMMANDS.MEMO_UPSERT, payload);
}

export async function toggleMemoPin(id: string): Promise<MemoItem> {
  return invokeCommand(COMMANDS.MEMO_TOGGLE_PIN, { id });
}

export async function toggleMemoComplete(id: string): Promise<MemoItem> {
  return invokeCommand(COMMANDS.MEMO_TOGGLE_COMPLETE, { id });
}

export async function deleteMemoItem(id: string): Promise<void> {
  return invokeCommand(COMMANDS.MEMO_DELETE, { id });
}

// Meeting Notes & Dual-Engine STT helpers (M16)
export async function getMeetingRecorderState(): Promise<MeetingRecorderState> {
  return invokeCommand(COMMANDS.MEETING_GET_STATE);
}

export async function startMeetingRecording(
  payload?: CommandContractMap[typeof COMMANDS.MEETING_START_RECORDING]['args'],
): Promise<MeetingRecorderState> {
  return invokeCommand(COMMANDS.MEETING_START_RECORDING, payload ?? {});
}

export async function pauseMeetingRecording(paused: boolean): Promise<MeetingRecorderState> {
  return invokeCommand(COMMANDS.MEETING_PAUSE_RECORDING, { paused });
}

export async function stopMeetingRecording(): Promise<MeetingNote> {
  return invokeCommand(COMMANDS.MEETING_STOP_RECORDING);
}

export async function listMeetingNotes(
  payload?: CommandContractMap[typeof COMMANDS.MEETING_LIST_NOTES]['args'],
): Promise<MeetingNote[]> {
  return invokeCommand(COMMANDS.MEETING_LIST_NOTES, payload ?? {});
}

export async function getMeetingNote(id: string): Promise<MeetingNote | null> {
  return invokeCommand(COMMANDS.MEETING_GET_NOTE, { id });
}

export async function deleteMeetingNote(id: string): Promise<void> {
  return invokeCommand(COMMANDS.MEETING_DELETE_NOTE, { id });
}

export async function summarizeMeetingNote(id: string): Promise<{ noteId: string }> {
  return invokeCommand(COMMANDS.MEETING_SUMMARIZE_NOTE, { id });
}

export async function exportMeetingNoteToShelf(id: string): Promise<ShelfItem> {
  return invokeCommand(COMMANDS.MEETING_EXPORT_TO_SHELF, { id });
}

export async function setSttCloudApiKey(apiKey: string): Promise<boolean> {
  return invokeCommand(COMMANDS.STT_SET_API_KEY, { apiKey });
}

export async function getOfflineSttModelStatus(): Promise<OfflineModelStatus> {
  return invokeCommand(COMMANDS.STT_GET_OFFLINE_MODEL_STATUS);
}

export async function downloadOfflineSttModel(): Promise<OfflineModelStatus> {
  return invokeCommand(COMMANDS.STT_DOWNLOAD_OFFLINE_MODEL);
}

export async function deleteOfflineSttModel(): Promise<OfflineModelStatus> {
  return invokeCommand(COMMANDS.STT_DELETE_OFFLINE_MODEL);
}

// Auto-Updater helpers (M17)
export async function checkAppUpdate(): Promise<UpdateInfo> {
  return invokeCommand(COMMANDS.UPDATER_CHECK);
}

export async function installAppUpdate(): Promise<void> {
  return invokeCommand(COMMANDS.UPDATER_INSTALL);
}

export async function getAppUpdateStatus(): Promise<UpdateDownloadProgress> {
  return invokeCommand(COMMANDS.UPDATER_GET_STATUS);
}

/** Helpers for Demo Sandbox to keep browser mock state synchronized */
export function setMockMediaState(snapshot: MediaSnapshot | null): void {
  mockMedia = snapshot;
}

export function setMockAvState(av: AvDeviceState): void {
  mockAvState = av;
}

export function setMockForegroundContext(ctx: ForegroundContext): void {
  mockContext = ctx;
}

export function pushMockClipboardItem(item: ClipboardItem): void {
  mockClipboard = [item, ...mockClipboard.filter((c) => c.id !== item.id)];
}

export function upsertMockAgentTask(task: AgentTaskState): void {
  const idx = mockTasks.findIndex((t) => t.taskId === task.taskId);
  if (idx >= 0) {
    mockTasks = [...mockTasks.slice(0, idx), task, ...mockTasks.slice(idx + 1)];
  } else {
    mockTasks = [task, ...mockTasks];
  }
}
