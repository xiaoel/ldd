/**
 * IslandAI Shared IPC Contract (Single Source of Truth)
 *
 * Strictly aligned with `docs/ARCHITECTURE_CONTRACT.md`.
 * Both Frontend (`src/lib/tauri-bridge.ts`) and Backend (`src-tauri/src/`)
 * must adhere to the exact field names (camelCase JSON) and event/command names here.
 */

// ============================================================================
// 1. Five-State Island Geometry & Hit-Testing
// ============================================================================

export type IslandMode = 'compact' | 'split' | 'expanded' | 'drag_morph' | 'modal';
export type DockEdge = 'top' | 'left' | 'right';

export interface IslandDragPreviewPayload {
  active: boolean;
  targetEdge: DockEdge;
  targetRatio: number;
}

export interface HitRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayMetrics {
  displayId: string;
  name: string;
  /** Physical screen width in logical pixels */
  screenWidth: number;
  /** Physical screen height in logical pixels */
  screenHeight: number;
  /** DPI scale factor (e.g. 1.0, 1.5, 2.0) */
  scaleFactor: number;
  /** Safe work area insets in logical pixels */
  safeAreaTop: number;
  safeAreaBottom: number;
  /** Whether the display has a physical hardware notch (e.g. MacBook Pro) */
  hasNotch: boolean;
  /** Hardware notch rectangle in screen logical coordinates, if present */
  notchRect?: HitRect | null;
  /** Computed island canvas origin in screen logical coordinates */
  canvasOriginX: number;
  canvasOriginY: number;
  /** Anchor coordinate of the compact capsule center in canvas-local logical pixels */
  anchorLocalX?: number;
  anchorLocalY?: number;
}

// ============================================================================
// 2. System Media Control (M02)
// ============================================================================

export interface MediaSnapshot {
  appName: string;
  title: string;
  artist: string;
  album?: string;
  coverBase64?: string;
  accentHex?: string;
  isPlaying: boolean;
  positionSec: number;
  durationSec: number;
  lyricLine?: string;
}

export type MediaControlAction = 'play_pause' | 'next' | 'prev' | 'seek';

export interface MediaControlPayload {
  action: MediaControlAction;
  /** Target position in seconds when action === 'seek' */
  value?: number;
}

// ============================================================================
// 3. AirShelf Cross-App File Staging (M03)
// ============================================================================

export type ShelfItemKind = 'file' | 'image' | 'text' | 'url';

export interface ShelfItem {
  id: string;
  kind: ShelfItemKind;
  name: string;
  /** Original file path or managed temp cache path */
  path?: string;
  previewText?: string;
  thumbBase64?: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: number;
  /** Indicates whether the backing file still exists on disk */
  missing?: boolean;
}

// ============================================================================
// 4. Embedded MCP Server / Agent Radar & Approval Gate (M05)
// ============================================================================

export type AgentStage = 'thinking' | 'running_tool' | 'waiting_approval' | 'done' | 'error';

export interface AgentTaskState {
  taskId: string;
  /** e.g. "claude-code", "cursor", "workbuddy", "custom" */
  source: string;
  title: string;
  stage: AgentStage;
  /** 0..100 */
  progress?: number;
  detail?: string;
  tokensUsed?: number;
  updatedAt: number;
}

export type ApprovalRisk = 'low' | 'medium' | 'high';
export type ApprovalDecision = 'approve' | 'deny';

export interface ApprovalRequest {
  requestId: string;
  taskId: string;
  source: string;
  risk: ApprovalRisk;
  /** e.g. "执行删除命令 rm -rf ./dist" */
  actionTitle: string;
  /** Affected files or parameter summary */
  payloadPreview: string;
  timeoutSec: number;
  createdAt: number;
}

export interface ApprovalRespondPayload {
  requestId: string;
  decision: ApprovalDecision;
  note?: string;
}

export interface ApprovalExpiredPayload {
  requestId: string;
}

export interface McpConnectionInfo {
  port: number;
  token: string;
  /** Ready-to-copy MCP JSON snippet for Claude Code / Cursor / etc. */
  configSnippet: string;
  endpointUrl?: string;
}

export type AiToolId = 'claude-code' | 'codex' | 'cursor' | 'antigravity' | 'workbuddy';

export interface AiToolQuotaStatus {
  toolId: AiToolId;
  name: string;
  detected: boolean;
  activeSessions: number;
  todaySessions: number;
  todayTokens?: number;
  usedPercent?: number;
  statusLabel: string;
  resetHint?: string;
  accentHex: string;
  updatedAt: number;
}

export interface HookInstallStatus {
  claudeCodeInstalled: boolean;
  claudeSettingsPath: string;
  hookScriptPath: string;
  autoApproveLowRisk: boolean;
  mcpPort: number;
  workbuddyInstalled?: boolean;
  workbuddySettingsPath?: string;
  workbuddyAutoApproveLowRisk?: boolean;
}

export interface HookInstallResult {
  ok: boolean;
  message: string;
  status: HookInstallStatus;
}

// ============================================================================
// 5. Magic Slot AI Skill Pipeline & `.island` Recipe Schema (M04 / M14)
// ============================================================================

export type SkillExecutorType = 'llm_text' | 'llm_vision' | 'local_transform';
export type SkillModelTier = 'fast' | 'default' | 'vision_default' | 'reasoning';
export type SkillOutputMode = 'text_card' | 'file_shelf' | 'paste_back';

export interface SkillExecutor {
  type: SkillExecutorType;
  modelTier?: SkillModelTier;
  modelOverride?: string;
  systemPrompt?: string;
  userPromptTemplate?: string;
  /** Optional local transform identifier (e.g. "image_compress", "csv_summary") */
  transformId?: string;
  temperature?: number;
}

export interface SkillOutputConfig {
  mode: SkillOutputMode;
  autoCopy?: boolean;
  allowPasteBack?: boolean;
}

export interface SkillManifest {
  $schema?: string;
  id: string;
  version: string;
  name: string;
  /** lucide-react icon name (e.g. "sparkles", "scan-text", "languages") */
  icon: string;
  description: string;
  /** Supported MIME patterns (e.g. "image/png", "image/*", "text/plain") */
  acceptMime: string[];
  executor: SkillExecutor;
  output: SkillOutputConfig;
  author?: string;
  shareable?: boolean;
  builtin?: boolean;
}

export type SkillExecutionStatus = 'running' | 'completed' | 'failed';

export interface SkillExecutionResult {
  runId: string;
  skillId: string;
  status: SkillExecutionStatus;
  streamChunk?: string;
  outputText?: string;
  /** Generated artifact files ready to drag out from AirShelf / result card */
  outputFiles?: ShelfItem[];
  /** Foreground window id captured for paste_back; used to avoid pasting into a different window */
  pasteTargetWindowId?: number;
  error?: string;
}

// ============================================================================
// 6. System Context, AV Device, HUD, Drag-Wake & Clipboard (M01 / M06 / M08-M11)
// ============================================================================

export type AppContextCategory = 'code' | 'design' | 'chat' | 'docs' | 'other';

export interface ForegroundContext {
  appName: string;
  title: string;
  category: AppContextCategory;
  processPath?: string;
  url?: string;
}

export interface AvDeviceState {
  cameraActive: boolean;
  micActive: boolean;
  activeApp?: string;
}

export type HudKind = 'volume' | 'brightness' | 'bluetooth' | 'battery';

export interface HudEvent {
  kind: HudKind;
  /** Normalized 0..100 */
  value: number;
  label?: string;
}

export interface DragWakePayload {
  active: boolean;
  /** Cursor X in logical pixels relative to island canvas */
  cursorX: number;
}

export interface FullscreenChangedPayload {
  /** Whether the island should hide because a fullscreen app is active */
  hidden: boolean;
  /** Foreground application name, when known */
  app?: string;
}

export type DropZone = 'shelf' | 'magic';

export interface NativeDropPayload {
  paths: string[];
  text?: string;
  zone: DropZone;
  skillId?: string;
}

export type NotificationTone = 'info' | 'good' | 'warn' | 'bad';

export interface IslandNotificationPayload {
  id: string;
  title: string;
  body?: string;
  tone: NotificationTone;
  createdAt: number;
}

export type ClipboardItemKind = 'text' | 'image' | 'url' | 'color';

export interface ClipboardItem {
  id: string;
  kind: ClipboardItemKind;
  preview: string;
  fullText?: string;
  thumbBase64?: string;
  pinned: boolean;
  createdAt: number;
}

// ============================================================================
// 6.1 Stealth AI Teleprompter (M06) & Cyber Companion Activity (M07)
// ============================================================================

export type TeleprompterMode = 'script' | 'ai_assist';

export interface TeleprompterScriptPayload {
  script: string;
  contextNotes: string;
}

export type TeleprompterAssistMode = 'answer_points' | 'meeting_summary';

export interface TeleprompterAssistRequest {
  prompt: string;
  contextNotes?: string;
  mode: TeleprompterAssistMode;
}

export interface TeleprompterAssistProgress {
  runId: string;
  mode: TeleprompterAssistMode;
  status: 'running' | 'completed' | 'failed';
  streamChunk?: string;
  outputText?: string;
  shelfItem?: ShelfItem;
  error?: string;
}

export interface TeleprompterTogglePayload {
  source: 'shortcut' | 'tray' | 'meeting';
}

export type CompanionActivityLevel = 'idle' | 'active' | 'flow';

export interface CompanionActivityEvent {
  level: CompanionActivityLevel;
  continuousActiveMins: number;
  hydrateSuggested: boolean;
  updatedAt: number;
}

// ============================================================================
// 6.2 System Telemetry HUD (M08) & Global AI Quick Ask (M12)
// ============================================================================

export interface SystemMetrics {
  cpuPercent: number;
  memPercent: number;
  netDownKbps: number;
  netUpKbps: number;
  volumePercent?: number;
  isMuted?: boolean;
  batteryPercent?: number;
  isCharging?: boolean;
  updatedAt: number;
}

export interface QuickAskRequest {
  prompt: string;
  includeClipboard?: boolean;
  clipboardText?: string;
  contextApp?: string;
}

export interface QuickAskProgress {
  runId: string;
  status: 'running' | 'completed' | 'failed';
  streamChunk?: string;
  outputText?: string;
  error?: string;
}

export type QuickAskToggleSource = 'shortcut' | 'tray' | 'context_action';

export interface QuickAskTogglePayload {
  source: QuickAskToggleSource;
  prefillPrompt?: string;
  includeClipboard?: boolean;
}

// ============================================================================
// 6.3 AI Notification Guard (M13) & Skill Workshop / Daily Stats (M14)
// ============================================================================

export type GuardMessagePriority = 'urgent' | 'folded';

export interface GuardMessage {
  id: string;
  /** e.g. "微信", "飞书", "钉钉", "MCP", "Webhook" */
  source: string;
  sender?: string;
  title: string;
  body: string;
  /** Backend-generated single-sentence digest shown as the primary line */
  summary: string;
  priority: GuardMessagePriority;
  matchedKeyword?: string;
  read: boolean;
  createdAt: number;
}

export interface GuardSettings {
  enabled: boolean;
  /** Default: ["紧急", "线上故障", "崩溃", "P0", "老板", "审批", "宕机"] */
  urgentKeywords: string[];
  /** Source names forced into folded inbox regardless of content */
  mutedSources: string[];
  /** Threshold of folded unread messages to suggest AI summary (default: 5) */
  autoSummarizeCount: number;
}

export interface GuardSummaryProgress {
  runId: string;
  status: 'running' | 'completed' | 'failed';
  streamChunk?: string;
  outputText?: string;
  error?: string;
}

export interface GuardIngestPayload {
  source: string;
  sender?: string;
  title: string;
  body: string;
}

export type GuardListenerAccessStatus =
  | 'allowed'
  | 'denied'
  | 'unspecified'
  | 'unsupported';

export interface GuardListenerStatus {
  supported: boolean;
  accessStatus: GuardListenerAccessStatus;
  enabled: boolean;
  capturedCount: number;
  detail: string;
}

export interface SkillUpsertPayload {
  manifest: SkillManifest;
}

export interface SkillExportResult {
  skillId: string;
  /** Shareable short token: "ISLAND-SKILL-V1:<base64url>.<checksum8>" */
  shareCode: string;
  /** Sanitized .island JSON stripped of any private/sensitive fields */
  jsonPretty: string;
}

export interface SkillImportResult {
  manifest: SkillManifest;
  /** Populated when an imported skill ID collided and was automatically renamed */
  renamedFrom?: string;
}

export interface DailyStatsSummary {
  skillRunsToday: number;
  approvalsHandledToday: number;
  foldedMessagesToday: number;
  urgentAlertsToday: number;
  customSkillCount: number;
  shelfItemCount: number;
  clipboardItemCount: number;
}

// ============================================================================
// 6.4 Quick Memo & Meeting Notes / Dual-Engine STT (M15 / M16)
// ============================================================================

export interface MemoItem {
  id: string;
  title: string;
  content: string;
  pinned: boolean;
  completed: boolean;
  createdAt: number;
  updatedAt: number;
}

export type SttMode = 'cloud' | 'local';
export type MeetingAudioSource = 'system_and_mic' | 'mic_only' | 'system_only';

export interface SttSettings {
  mode: SttMode;
  audioSource: MeetingAudioSource;
  cloudBaseUrl: string;
  cloudModel: string;
  language: string;
  localModelId: string;
  hasCloudApiKey: boolean;
}

export type PartialSttSettings = Partial<Omit<SttSettings, 'hasCloudApiKey'>>;

export interface OfflineModelStatus {
  modelId: string;
  name: string;
  sizeMb: number;
  installed: boolean;
  downloading: boolean;
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  error?: string;
  path?: string;
}

export type MeetingNoteStatus =
  | 'recording'
  | 'transcribing'
  | 'summarizing'
  | 'completed'
  | 'failed';

export interface MeetingNote {
  id: string;
  title: string;
  audioSource: MeetingAudioSource;
  sttMode: SttMode;
  durationSec: number;
  transcript: string;
  summaryMarkdown: string;
  status: MeetingNoteStatus;
  error?: string;
  createdAt: number;
  updatedAt: number;
}

export interface MeetingRecorderState {
  activeNoteId?: string;
  isRecording: boolean;
  isPaused: boolean;
  elapsedSec: number;
  audioLevel: number;
  audioSource: MeetingAudioSource;
  sttMode: SttMode;
  liveTranscript: string;
  statusText?: string;
}

export interface MeetingTranscriptUpdatedPayload {
  noteId: string;
  transcript: string;
  latestChunk: string;
}

export interface MeetingSummaryProgress {
  noteId: string;
  status: SkillExecutionStatus;
  streamChunk?: string;
  summaryMarkdown?: string;
  error?: string;
}

// ============================================================================
// 6.5 Auto-Updater via GitHub Releases (M17)
// ============================================================================

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'up_to_date'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'error';

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseName: string;
  releaseNotes: string;
  publishedAt?: string;
  releaseUrl: string;
  assetName?: string;
  assetSizeBytes?: number;
  downloadUrl?: string;
  sha256?: string;
}

export interface UpdateDownloadProgress {
  status: UpdateStatus;
  latestVersion?: string;
  downloadedBytes: number;
  totalBytes: number;
  progress: number;
  message?: string;
  error?: string;
}

// ============================================================================
// 7. Application Settings (No Plaintext Secrets — Keys Live in OS Keyring)
// ============================================================================

export interface LlmProviderSettings {
  /** OpenAI-compatible base URL (e.g. "https://api.openai.com/v1") */
  baseUrl: string;
  /** Default text model ID (e.g. "deepseek-chat", "gpt-4o-mini") */
  defaultModel: string;
  /** Default vision model ID (e.g. "gpt-4o", "qwen-vl-max") */
  visionModel: string;
  /** Read-only indicator: whether an API key is stored in OS keyring */
  hasApiKey: boolean;
}

export type BuiltinCompanionPreset = 'cat' | 'orb' | 'bot' | 'shiba' | 'panda' | 'none';

export type CompanionPreset = BuiltinCompanionPreset | `custom:${string}`;

export interface CustomCompanionItem {
  id: string;
  name: string;
  idleImageDataUrl: string;
  singOpenImageDataUrl?: string;
  createdAt: number;
}

export interface SaveCustomCompanionPayload {
  id?: string;
  name: string;
  idleImageDataUrl: string;
  singOpenImageDataUrl?: string;
}

export interface IslandLayoutSettings {
  /** Target monitor index (0 = primary) */
  displayIndex: number;
  /** Top offset in logical px (0 = flush to top, 6 = default floating) */
  topOffsetPx: number;
  /** Docked monitor edge ('top' | 'left' | 'right', default: 'top') */
  dockEdge?: DockEdge;
  /** Normalized position ratio 0..1 along the docked edge (default: 0.5) */
  dockPositionRatio?: number;
  /** Auto-retract side-docked capsule to a thin strip after 3s idle (default: false) */
  sideAutoRetract?: boolean;
  /** Hide automatically when a fullscreen game/video is active */
  autoHideInFullscreen: boolean;
  /** Process names allowed to keep the island visible in fullscreen */
  fullscreenWhitelist: string[];
  /** Show subtle floating lyric line under compact capsule */
  showLyrics: boolean;
  /** Companion sprite preset */
  companionPreset: CompanionPreset;
  /** Play a subtle chime when finishing a sing-along session */
  singingPraiseSound?: boolean;
  /** Require click to expand capsule instead of auto-expanding on hover (default: true) */
  clickToExpand?: boolean;
}

export interface TeleprompterSettings {
  /** Exclude island window from screen capture / screen sharing */
  excludeFromCapture: boolean;
  /** Prompt user when camera or mic becomes active */
  autoPromptOnMeeting: boolean;
  fontSizePx: number;
  opacity: number;
  scrollSpeed: number;
}

export interface CalendarSettings {
  enabled: boolean;
  /** iCalendar feed URL (https or webcal) */
  icsUrl: string;
  /** Background refresh interval in minutes (5-120) */
  refreshMinutes: number;
}

export type PartialCalendarSettings = Partial<CalendarSettings>;

export interface CalendarEvent {
  id: string;
  title: string;
  /** Unix epoch milliseconds */
  startAt: number;
  /** Unix epoch milliseconds */
  endAt: number;
  location?: string;
  joinUrl?: string;
  allDay: boolean;
}

export interface WorkLifeSettings {
  enabled: boolean;
  workStart: string;
  workEnd: string;
  lunchBreakEnabled: boolean;
  lunchStart: string;
  lunchEnd: string;
  /** 1 = Monday .. 7 = Sunday */
  workDays: number[];
  monthlySalary: number;
  showEarnings: boolean;
  hideInMeetingOrShare: boolean;
  woodenFishSound: boolean;
  woodenFishShortcut: string;
  woodenFishCount: number;
}

export type PartialWorkLifeSettings = Partial<WorkLifeSettings>;

export interface WoodenFishTapResult {
  count: number;
  phrase: string;
  tappedAt: number;
}

export interface AppSettings {
  launchAtStartup: boolean;
  locale: 'zh-CN' | 'en-US';
  toggleShortcut: string;
  quickAskShortcut: string;
  /** Global shortcut to toggle stealth teleprompter (default: "Alt+Shift+T") */
  teleprompterShortcut?: string;
  mcpPort: number;
  llm: LlmProviderSettings;
  layout: IslandLayoutSettings;
  teleprompter: TeleprompterSettings;
  /** ICS calendar feed settings */
  calendar: CalendarSettings;
  /** AI Notification Guard settings (M13) */
  guard?: GuardSettings;
  /** Speech-to-Text settings for Meeting Notes (M16) */
  stt?: SttSettings;
  /** WorkLife balance, salary pulse & cyber wooden fish settings (v1.0.6) */
  worklife?: WorkLifeSettings;
}

export type PartialAppSettings = {
  launchAtStartup?: boolean;
  locale?: AppSettings['locale'];
  toggleShortcut?: string;
  quickAskShortcut?: string;
  teleprompterShortcut?: string;
  mcpPort?: number;
  llm?: Partial<Omit<LlmProviderSettings, 'hasApiKey'>>;
  layout?: Partial<IslandLayoutSettings>;
  teleprompter?: Partial<TeleprompterSettings>;
  calendar?: PartialCalendarSettings;
  guard?: GuardSettings;
  stt?: PartialSttSettings;
  worklife?: PartialWorkLifeSettings;
};

// ============================================================================
// 8. Command & Event Name Constants (Authoritative Registry)
// ============================================================================

export const COMMANDS = {
  // Window & Hit-Test
  SYNC_HIT_RECTS: 'sync_hit_rects',
  SET_ISLAND_FOCUSABLE: 'set_island_focusable',
  SET_ISLAND_INTERACTION_HIDDEN: 'set_island_interaction_hidden',
  SET_CAPTURE_EXCLUDED: 'set_capture_excluded',
  GET_DISPLAY_METRICS: 'get_display_metrics',
  START_ISLAND_DRAG: 'start_island_drag',
  SET_ISLAND_TOP_CENTER_OVERRIDE: 'set_island_top_center_override',
  RESET_ISLAND_POSITION: 'reset_island_position',
  OPEN_SETTINGS_WINDOW: 'open_settings_window',

  // Windows parity: autostart, URL open & region screenshot
  AUTOSTART_GET: 'autostart_get',
  AUTOSTART_SET: 'autostart_set',
  SYSTEM_OPEN_URL: 'system_open_url',
  SCREENSHOT_SAVE_IMAGE: 'screenshot_save_image',

  // Media
  MEDIA_GET_SNAPSHOT: 'media_get_snapshot',
  MEDIA_CONTROL: 'media_control',

  // AirShelf
  SHELF_LIST: 'shelf_list',
  SHELF_ADD_ITEMS: 'shelf_add_items',
  SHELF_REMOVE_ITEM: 'shelf_remove_item',
  SHELF_CLEAR: 'shelf_clear',
  SHELF_PACK_ZIP: 'shelf_pack_zip',
  SHELF_START_DRAG: 'shelf_start_drag',

  // Magic Slot Skills & Workshop (M04 / M14)
  SKILL_LIST: 'skill_list',
  SKILL_EXECUTE: 'skill_execute',
  SKILL_UPSERT: 'skill_upsert',
  SKILL_DELETE: 'skill_delete',
  SKILL_EXPORT_CODE: 'skill_export_code',
  SKILL_IMPORT_CODE: 'skill_import_code',

  // Daily Focus & AI Telemetry Report (M14)
  STATS_GET_DAILY: 'stats_get_daily',

  // AI Notification Guard (M13)
  GUARD_LIST_MESSAGES: 'guard_list_messages',
  GUARD_INGEST_MESSAGE: 'guard_ingest_message',
  GUARD_MARK_READ: 'guard_mark_read',
  GUARD_CLEAR_MESSAGES: 'guard_clear_messages',
  GUARD_SUMMARIZE_FOLDED: 'guard_summarize_folded',
  GUARD_OPEN_SOURCE: 'guard_open_source',
  GUARD_GET_LISTENER_STATUS: 'guard_get_listener_status',
  GUARD_REQUEST_LISTENER_ACCESS: 'guard_request_listener_access',

  // MCP / Agent Approval
  APPROVAL_RESPOND: 'approval_respond',
  MCP_GET_CONNECTION_INFO: 'mcp_get_connection_info',
  AGENT_LIST_TASKS: 'agent_list_tasks',
  AGENT_GET_QUOTA_SNAPSHOTS: 'agent_get_quota_snapshots',
  AGENT_REFRESH_DISCOVERY: 'agent_refresh_discovery',
  HOOKS_GET_STATUS: 'hooks_get_status',
  HOOKS_INSTALL_CLAUDE_CODE: 'hooks_install_claude_code',
  HOOKS_UNINSTALL_CLAUDE_CODE: 'hooks_uninstall_claude_code',
  HOOKS_INSTALL_WORKBUDDY: 'hooks_install_workbuddy',
  HOOKS_UNINSTALL_WORKBUDDY: 'hooks_uninstall_workbuddy',

  // Teleprompter & AV Sensing (M06)
  AV_GET_DEVICE_STATE: 'av_get_device_state',
  TELEPROMPTER_GET_SCRIPT: 'teleprompter_get_script',
  TELEPROMPTER_SAVE_SCRIPT: 'teleprompter_save_script',
  TELEPROMPTER_AI_ASSIST: 'teleprompter_ai_assist',

  // Cyber Companion (M07)
  COMPANION_RESET_HYDRATE: 'companion_reset_hydrate',
  COMPANION_LIST_CUSTOM: 'companion_list_custom',
  COMPANION_SAVE_CUSTOM: 'companion_save_custom',
  COMPANION_DELETE_CUSTOM: 'companion_delete_custom',

  // System Telemetry & Context (M08 / M11)
  SYSTEM_GET_METRICS: 'system_get_metrics',
  CONTEXT_GET_FOREGROUND: 'context_get_foreground',

  // ICS Calendar (Windows parity)
  CALENDAR_GET_NEXT: 'calendar_get_next',
  CALENDAR_REFRESH: 'calendar_refresh',

  // Clipboard History (M09)
  CLIPBOARD_LIST: 'clipboard_list',
  CLIPBOARD_GET_SEQUENCE: 'clipboard_get_sequence',
  CLIPBOARD_TOGGLE_PIN: 'clipboard_toggle_pin',
  CLIPBOARD_DELETE_ITEM: 'clipboard_delete_item',
  CLIPBOARD_CLEAR: 'clipboard_clear',
  CLIPBOARD_PASTE_ITEM: 'clipboard_paste_item',

  // Global AI Quick Ask (M12)
  QUICK_ASK_EXECUTE: 'quick_ask_execute',
  QUICK_ASK_PASTE_BACK: 'quick_ask_paste_back',

  // Quick Memo (M15)
  MEMO_LIST: 'memo_list',
  MEMO_UPSERT: 'memo_upsert',
  MEMO_TOGGLE_PIN: 'memo_toggle_pin',
  MEMO_TOGGLE_COMPLETE: 'memo_toggle_complete',
  MEMO_DELETE: 'memo_delete',

  // Meeting Notes & Dual-Engine STT (M16)
  MEETING_GET_STATE: 'meeting_get_state',
  MEETING_START_RECORDING: 'meeting_start_recording',
  MEETING_PAUSE_RECORDING: 'meeting_pause_recording',
  MEETING_STOP_RECORDING: 'meeting_stop_recording',
  MEETING_LIST_NOTES: 'meeting_list_notes',
  MEETING_GET_NOTE: 'meeting_get_note',
  MEETING_DELETE_NOTE: 'meeting_delete_note',
  MEETING_SUMMARIZE_NOTE: 'meeting_summarize_note',
  MEETING_EXPORT_TO_SHELF: 'meeting_export_to_shelf',
  STT_SET_API_KEY: 'stt_set_api_key',
  STT_GET_OFFLINE_MODEL_STATUS: 'stt_get_offline_model_status',
  STT_DOWNLOAD_OFFLINE_MODEL: 'stt_download_offline_model',
  STT_DELETE_OFFLINE_MODEL: 'stt_delete_offline_model',

  // Auto-Updater (M17)
  UPDATER_CHECK: 'updater_check',
  UPDATER_INSTALL: 'updater_install',
  UPDATER_GET_STATUS: 'updater_get_status',

  // WorkLife & Cyber Wooden Fish (v1.0.6)
  WORKLIFE_TAP_WOODEN_FISH: 'worklife_tap_wooden_fish',

  // Config & Keyring
  CONFIG_GET: 'config_get',
  CONFIG_UPDATE: 'config_update',
  CONFIG_SET_API_KEY: 'config_set_api_key',
} as const;

export type CommandName = (typeof COMMANDS)[keyof typeof COMMANDS];

export const EVENTS = {
  DRAG_WAKE: 'island://drag-wake',
  ISLAND_DRAG_PREVIEW: 'island://drag-preview',
  FULLSCREEN_CHANGED: 'island://fullscreen-changed',
  NATIVE_DROP: 'island://native-drop',
  ISLAND_NOTIFY: 'island://notify',
  MEDIA_UPDATED: 'media://updated',
  AGENT_TASK_UPDATED: 'agent://task-updated',
  AGENT_APPROVAL_REQUESTED: 'agent://approval-requested',
  AGENT_APPROVAL_EXPIRED: 'agent://approval-expired',
  AGENT_QUOTAS_UPDATED: 'agent://quotas-updated',
  SKILL_PROGRESS: 'skill://progress',
  CONTEXT_CHANGED: 'context://changed',
  DEVICE_AV_CHANGED: 'device://av-changed',
  HUD_TRIGGERED: 'hud://triggered',
  TELEPROMPTER_TOGGLE_REQUESTED: 'teleprompter://toggle-requested',
  TELEPROMPTER_ASSIST_PROGRESS: 'teleprompter://assist-progress',
  COMPANION_ACTIVITY: 'companion://activity',
  COMPANION_CUSTOM_UPDATED: 'companion://custom-updated',
  SYSTEM_METRICS: 'system://metrics',
  CLIPBOARD_UPDATED: 'clipboard://updated',
  QUICK_ASK_TOGGLE_REQUESTED: 'quick_ask://toggle-requested',
  QUICK_ASK_PROGRESS: 'quick_ask://progress',
  GUARD_MESSAGE_RECEIVED: 'guard://message-received',
  GUARD_URGENT_ALERT: 'guard://urgent-alert',
  GUARD_SUMMARY_PROGRESS: 'guard://summary-progress',
  SKILLS_UPDATED: 'skills://updated',
  CALENDAR_UPDATED: 'calendar://updated',
  MEETING_STATE_UPDATED: 'meeting://state-updated',
  MEETING_TRANSCRIPT_UPDATED: 'meeting://transcript-updated',
  MEETING_SUMMARY_PROGRESS: 'meeting://summary-progress',
  MEETING_MODEL_DOWNLOAD_PROGRESS: 'meeting://model-download-progress',
  UPDATER_PROGRESS: 'updater://progress',
  WOODEN_FISH_TAPPED: 'worklife://wooden-fish-tapped',
  SETTINGS_UPDATED: 'island://settings-updated',
} as const;

export type EventName = (typeof EVENTS)[keyof typeof EVENTS];

// ============================================================================
// 9. Strongly-Typed Command & Event Maps (Helper Types for Bridge)
// ============================================================================

export interface CommandContractMap {
  [COMMANDS.SYNC_HIT_RECTS]: {
    args: { rects: HitRect[] };
    result: void;
  };
  [COMMANDS.SET_ISLAND_FOCUSABLE]: {
    args: { focusable: boolean };
    result: void;
  };
  [COMMANDS.SET_ISLAND_INTERACTION_HIDDEN]: {
    args: { hidden: boolean };
    result: void;
  };
  [COMMANDS.SET_CAPTURE_EXCLUDED]: {
    args: { excluded: boolean };
    result: boolean;
  };
  [COMMANDS.GET_DISPLAY_METRICS]: {
    args: Record<string, never>;
    result: DisplayMetrics;
  };
  [COMMANDS.START_ISLAND_DRAG]: {
    args: { grabLocalX: number; grabLocalY: number };
    result: void;
  };
  [COMMANDS.SET_ISLAND_TOP_CENTER_OVERRIDE]: {
    args: { active: boolean };
    result: DisplayMetrics;
  };
  [COMMANDS.RESET_ISLAND_POSITION]: {
    args: Record<string, never>;
    result: AppSettings;
  };
  [COMMANDS.OPEN_SETTINGS_WINDOW]: {
    args: Record<string, never>;
    result: void;
  };
  [COMMANDS.AUTOSTART_GET]: {
    args: Record<string, never>;
    result: boolean;
  };
  [COMMANDS.AUTOSTART_SET]: {
    args: { enabled: boolean };
    result: boolean;
  };
  [COMMANDS.SYSTEM_OPEN_URL]: {
    args: { url: string };
    result: void;
  };
  [COMMANDS.SCREENSHOT_SAVE_IMAGE]: {
    args: { pngBase64: string; thumbDataUrl?: string; name?: string };
    result: ShelfItem;
  };
  [COMMANDS.MEDIA_GET_SNAPSHOT]: {
    args: Record<string, never>;
    result: MediaSnapshot | null;
  };
  [COMMANDS.MEDIA_CONTROL]: {
    args: MediaControlPayload;
    result: void;
  };
  [COMMANDS.SHELF_LIST]: {
    args: Record<string, never>;
    result: ShelfItem[];
  };
  [COMMANDS.SHELF_ADD_ITEMS]: {
    args: { paths?: string[]; text?: string };
    result: ShelfItem[];
  };
  [COMMANDS.SHELF_REMOVE_ITEM]: {
    args: { id: string };
    result: void;
  };
  [COMMANDS.SHELF_CLEAR]: {
    args: Record<string, never>;
    result: void;
  };
  [COMMANDS.SHELF_PACK_ZIP]: {
    args: { ids: string[] };
    result: ShelfItem;
  };
  [COMMANDS.SHELF_START_DRAG]: {
    args: { ids: string[] };
    result: void;
  };
  [COMMANDS.SKILL_LIST]: {
    args: { mimeType?: string };
    result: SkillManifest[];
  };
  [COMMANDS.SKILL_EXECUTE]: {
    args: { skillId: string; inputs: ShelfItem[] };
    result: { runId: string };
  };
  [COMMANDS.SKILL_UPSERT]: {
    args: SkillUpsertPayload;
    result: SkillManifest;
  };
  [COMMANDS.SKILL_DELETE]: {
    args: { skillId: string };
    result: void;
  };
  [COMMANDS.SKILL_EXPORT_CODE]: {
    args: { skillId: string };
    result: SkillExportResult;
  };
  [COMMANDS.SKILL_IMPORT_CODE]: {
    args: { raw: string };
    result: SkillImportResult;
  };
  [COMMANDS.STATS_GET_DAILY]: {
    args: Record<string, never>;
    result: DailyStatsSummary;
  };
  [COMMANDS.GUARD_LIST_MESSAGES]: {
    args: { priority?: GuardMessagePriority; unreadOnly?: boolean; limit?: number };
    result: GuardMessage[];
  };
  [COMMANDS.GUARD_INGEST_MESSAGE]: {
    args: GuardIngestPayload;
    result: GuardMessage;
  };
  [COMMANDS.GUARD_MARK_READ]: {
    args: { ids?: string[]; all?: boolean };
    result: void;
  };
  [COMMANDS.GUARD_CLEAR_MESSAGES]: {
    args: { readOnly?: boolean };
    result: void;
  };
  [COMMANDS.GUARD_SUMMARIZE_FOLDED]: {
    args: Record<string, never>;
    result: { runId: string };
  };
  [COMMANDS.GUARD_OPEN_SOURCE]: {
    args: { source: string };
    result: boolean;
  };
  [COMMANDS.GUARD_GET_LISTENER_STATUS]: {
    args: Record<string, never>;
    result: GuardListenerStatus;
  };
  [COMMANDS.GUARD_REQUEST_LISTENER_ACCESS]: {
    args: Record<string, never>;
    result: GuardListenerStatus;
  };
  [COMMANDS.APPROVAL_RESPOND]: {
    args: ApprovalRespondPayload;
    result: void;
  };
  [COMMANDS.MCP_GET_CONNECTION_INFO]: {
    args: Record<string, never>;
    result: McpConnectionInfo;
  };
  [COMMANDS.AGENT_LIST_TASKS]: {
    args: Record<string, never>;
    result: AgentTaskState[];
  };
  [COMMANDS.AGENT_GET_QUOTA_SNAPSHOTS]: {
    args: Record<string, never>;
    result: AiToolQuotaStatus[];
  };
  [COMMANDS.AGENT_REFRESH_DISCOVERY]: {
    args: Record<string, never>;
    result: AiToolQuotaStatus[];
  };
  [COMMANDS.HOOKS_GET_STATUS]: {
    args: Record<string, never>;
    result: HookInstallStatus;
  };
  [COMMANDS.HOOKS_INSTALL_CLAUDE_CODE]: {
    args: { autoApproveLowRisk?: boolean };
    result: HookInstallResult;
  };
  [COMMANDS.HOOKS_UNINSTALL_CLAUDE_CODE]: {
    args: Record<string, never>;
    result: HookInstallResult;
  };
  [COMMANDS.HOOKS_INSTALL_WORKBUDDY]: {
    args: { autoApproveLowRisk?: boolean };
    result: HookInstallResult;
  };
  [COMMANDS.HOOKS_UNINSTALL_WORKBUDDY]: {
    args: Record<string, never>;
    result: HookInstallResult;
  };
  [COMMANDS.AV_GET_DEVICE_STATE]: {
    args: Record<string, never>;
    result: AvDeviceState;
  };
  [COMMANDS.TELEPROMPTER_GET_SCRIPT]: {
    args: Record<string, never>;
    result: TeleprompterScriptPayload;
  };
  [COMMANDS.TELEPROMPTER_SAVE_SCRIPT]: {
    args: TeleprompterScriptPayload;
    result: void;
  };
  [COMMANDS.TELEPROMPTER_AI_ASSIST]: {
    args: TeleprompterAssistRequest;
    result: { runId: string };
  };
  [COMMANDS.COMPANION_RESET_HYDRATE]: {
    args: Record<string, never>;
    result: void;
  };
  [COMMANDS.COMPANION_LIST_CUSTOM]: {
    args: Record<string, never>;
    result: CustomCompanionItem[];
  };
  [COMMANDS.COMPANION_SAVE_CUSTOM]: {
    args: SaveCustomCompanionPayload;
    result: CustomCompanionItem;
  };
  [COMMANDS.COMPANION_DELETE_CUSTOM]: {
    args: { id: string };
    result: void;
  };
  [COMMANDS.SYSTEM_GET_METRICS]: {
    args: Record<string, never>;
    result: SystemMetrics;
  };
  [COMMANDS.CONTEXT_GET_FOREGROUND]: {
    args: Record<string, never>;
    result: ForegroundContext | null;
  };
  [COMMANDS.CALENDAR_GET_NEXT]: {
    args: Record<string, never>;
    result: CalendarEvent | null;
  };
  [COMMANDS.CALENDAR_REFRESH]: {
    args: Record<string, never>;
    result: CalendarEvent | null;
  };
  [COMMANDS.CLIPBOARD_LIST]: {
    args: { query?: string; limit?: number };
    result: ClipboardItem[];
  };
  [COMMANDS.CLIPBOARD_GET_SEQUENCE]: {
    args: Record<string, never>;
    result: number | null;
  };
  [COMMANDS.CLIPBOARD_TOGGLE_PIN]: {
    args: { id: string };
    result: ClipboardItem;
  };
  [COMMANDS.CLIPBOARD_DELETE_ITEM]: {
    args: { id: string };
    result: void;
  };
  [COMMANDS.CLIPBOARD_CLEAR]: {
    args: { keepPinned?: boolean };
    result: void;
  };
  [COMMANDS.CLIPBOARD_PASTE_ITEM]: {
    args: { id: string };
    result: void;
  };
  [COMMANDS.QUICK_ASK_EXECUTE]: {
    args: QuickAskRequest;
    result: { runId: string };
  };
  [COMMANDS.QUICK_ASK_PASTE_BACK]: {
    args: { text: string; expectedWindowId?: number };
    result: void;
  };
  [COMMANDS.MEMO_LIST]: {
    args: { query?: string };
    result: MemoItem[];
  };
  [COMMANDS.MEMO_UPSERT]: {
    args: {
      id?: string;
      title: string;
      content: string;
      pinned?: boolean;
      completed?: boolean;
    };
    result: MemoItem;
  };
  [COMMANDS.MEMO_TOGGLE_PIN]: {
    args: { id: string };
    result: MemoItem;
  };
  [COMMANDS.MEMO_TOGGLE_COMPLETE]: {
    args: { id: string };
    result: MemoItem;
  };
  [COMMANDS.MEMO_DELETE]: {
    args: { id: string };
    result: void;
  };
  [COMMANDS.MEETING_GET_STATE]: {
    args: Record<string, never>;
    result: MeetingRecorderState;
  };
  [COMMANDS.MEETING_START_RECORDING]: {
    args: {
      title?: string;
      audioSource?: MeetingAudioSource;
      sttMode?: SttMode;
    };
    result: MeetingRecorderState;
  };
  [COMMANDS.MEETING_PAUSE_RECORDING]: {
    args: { paused: boolean };
    result: MeetingRecorderState;
  };
  [COMMANDS.MEETING_STOP_RECORDING]: {
    args: Record<string, never>;
    result: MeetingNote;
  };
  [COMMANDS.MEETING_LIST_NOTES]: {
    args: { query?: string; limit?: number };
    result: MeetingNote[];
  };
  [COMMANDS.MEETING_GET_NOTE]: {
    args: { id: string };
    result: MeetingNote | null;
  };
  [COMMANDS.MEETING_DELETE_NOTE]: {
    args: { id: string };
    result: void;
  };
  [COMMANDS.MEETING_SUMMARIZE_NOTE]: {
    args: { id: string };
    result: { noteId: string };
  };
  [COMMANDS.MEETING_EXPORT_TO_SHELF]: {
    args: { id: string };
    result: ShelfItem;
  };
  [COMMANDS.STT_SET_API_KEY]: {
    args: { apiKey: string };
    result: boolean;
  };
  [COMMANDS.STT_GET_OFFLINE_MODEL_STATUS]: {
    args: Record<string, never>;
    result: OfflineModelStatus;
  };
  [COMMANDS.STT_DOWNLOAD_OFFLINE_MODEL]: {
    args: Record<string, never>;
    result: OfflineModelStatus;
  };
  [COMMANDS.STT_DELETE_OFFLINE_MODEL]: {
    args: Record<string, never>;
    result: OfflineModelStatus;
  };
  [COMMANDS.UPDATER_CHECK]: {
    args: Record<string, never>;
    result: UpdateInfo;
  };
  [COMMANDS.UPDATER_INSTALL]: {
    args: Record<string, never>;
    result: void;
  };
  [COMMANDS.UPDATER_GET_STATUS]: {
    args: Record<string, never>;
    result: UpdateDownloadProgress;
  };
  [COMMANDS.WORKLIFE_TAP_WOODEN_FISH]: {
    args: Record<string, never>;
    result: WoodenFishTapResult;
  };
  [COMMANDS.CONFIG_GET]: {
    args: Record<string, never>;
    result: AppSettings;
  };
  [COMMANDS.CONFIG_UPDATE]: {
    args: { patch: PartialAppSettings };
    result: AppSettings;
  };
  [COMMANDS.CONFIG_SET_API_KEY]: {
    args: { apiKey: string };
    result: boolean;
  };
}

export interface EventPayloadMap {
  [EVENTS.DRAG_WAKE]: DragWakePayload;
  [EVENTS.ISLAND_DRAG_PREVIEW]: IslandDragPreviewPayload;
  [EVENTS.FULLSCREEN_CHANGED]: FullscreenChangedPayload;
  [EVENTS.NATIVE_DROP]: NativeDropPayload;
  [EVENTS.ISLAND_NOTIFY]: IslandNotificationPayload;
  [EVENTS.MEDIA_UPDATED]: MediaSnapshot | null;
  [EVENTS.AGENT_TASK_UPDATED]: AgentTaskState;
  [EVENTS.AGENT_APPROVAL_REQUESTED]: ApprovalRequest;
  [EVENTS.AGENT_APPROVAL_EXPIRED]: ApprovalExpiredPayload;
  [EVENTS.AGENT_QUOTAS_UPDATED]: AiToolQuotaStatus[];
  [EVENTS.SKILL_PROGRESS]: SkillExecutionResult;
  [EVENTS.CONTEXT_CHANGED]: ForegroundContext;
  [EVENTS.DEVICE_AV_CHANGED]: AvDeviceState;
  [EVENTS.HUD_TRIGGERED]: HudEvent;
  [EVENTS.TELEPROMPTER_TOGGLE_REQUESTED]: TeleprompterTogglePayload;
  [EVENTS.TELEPROMPTER_ASSIST_PROGRESS]: TeleprompterAssistProgress;
  [EVENTS.COMPANION_ACTIVITY]: CompanionActivityEvent;
  [EVENTS.COMPANION_CUSTOM_UPDATED]: CustomCompanionItem[];
  [EVENTS.SYSTEM_METRICS]: SystemMetrics;
  [EVENTS.CLIPBOARD_UPDATED]: ClipboardItem;
  [EVENTS.QUICK_ASK_TOGGLE_REQUESTED]: QuickAskTogglePayload;
  [EVENTS.QUICK_ASK_PROGRESS]: QuickAskProgress;
  [EVENTS.GUARD_MESSAGE_RECEIVED]: GuardMessage;
  [EVENTS.GUARD_URGENT_ALERT]: GuardMessage;
  [EVENTS.GUARD_SUMMARY_PROGRESS]: GuardSummaryProgress;
  [EVENTS.SKILLS_UPDATED]: SkillManifest[];
  [EVENTS.CALENDAR_UPDATED]: CalendarEvent | null;
  [EVENTS.MEETING_STATE_UPDATED]: MeetingRecorderState;
  [EVENTS.MEETING_TRANSCRIPT_UPDATED]: MeetingTranscriptUpdatedPayload;
  [EVENTS.MEETING_SUMMARY_PROGRESS]: MeetingSummaryProgress;
  [EVENTS.MEETING_MODEL_DOWNLOAD_PROGRESS]: OfflineModelStatus;
  [EVENTS.UPDATER_PROGRESS]: UpdateDownloadProgress;
  [EVENTS.WOODEN_FISH_TAPPED]: WoodenFishTapResult;
  [EVENTS.SETTINGS_UPDATED]: AppSettings;
}
