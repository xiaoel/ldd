import {
  COMMANDS,
  EVENTS,
  type AgentTaskState,
  type BuiltinCompanionPreset,
  type DropZone,
  type ForegroundContext,
  type MediaSnapshot,
  type WoodenFishTapResult,
} from '@contracts/ipc';
import {
  emitBridgeEvent,
  invokeCommand,
  setMockAvState,
  setMockForegroundContext,
  setMockMediaState,
  triggerCompanionPetBroadcast,
  triggerDemoResetBroadcast,
  upsertMockAgentTask,
} from '@/lib/tauri-bridge';
import { useAgentStore } from '@/stores/agent-store';
import { useGuardStore } from '@/stores/guard-store';
import { useIslandStore } from '@/stores/island-store';
import { useMediaStore } from '@/stores/media-store';
import { useQuickAskStore } from '@/stores/quick-ask-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useSkillStore } from '@/stores/skill-store';
import { useSystemStore } from '@/stores/system-store';
import { useTeleprompterStore } from '@/stores/teleprompter-store';

export type DemoLocale = 'zh' | 'en';

export type DemoCompanionPreset = Exclude<BuiltinCompanionPreset, 'none'>;

export interface DemoSampleFile {
  id: string;
  name: string;
  kind: 'image' | 'file' | 'text';
  skillId:
    | 'builtin.image.luxury-prompt'
    | 'builtin.doc.insight'
    | 'builtin.text.polish';
  paths: string[];
  text?: string;
  sizeLabel: string;
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
  skillLabelZh: string;
  skillLabelEn: string;
  previewTextZh?: string;
  previewTextEn?: string;
}

export const DEMO_SAMPLE_FILES: DemoSampleFile[] = [
  {
    id: 'watch-macro',
    name: 'obsidian_watch_macro.png',
    kind: 'image',
    skillId: 'builtin.image.luxury-prompt',
    paths: ['E:\\Design\\obsidian_watch_macro.png'],
    sizeLabel: '4.2 MB',
    labelZh: '黑曜石机械腕表微距图',
    labelEn: 'Obsidian Watch Macro Shot',
    descZh: '提取构图、光影与材质参数，反推商业级视觉提示词',
    descEn: 'Reverse-engineer lighting, composition, and materials into visual prompts',
    skillLabelZh: '反推高奢提示词',
    skillLabelEn: 'Luxury Visual Prompt',
  },
  {
    id: 'traffic-csv',
    name: 'Q4_AI_Traffic_Insights.csv',
    kind: 'file',
    skillId: 'builtin.doc.insight',
    paths: ['E:\\Reports\\Q4_AI_Traffic_Insights.csv'],
    sizeLabel: '186 KB',
    labelZh: 'Q4 AI 产品流量趋势表',
    labelEn: 'Q4 AI Traffic Insights CSV',
    descZh: '解析结构化表格指标，自动识别峰值来源与行动建议',
    descEn: 'Extract anomalies, traffic spikes, and actionable metrics from CSV',
    skillLabelZh: '表格核心洞察',
    skillLabelEn: 'Spreadsheet Insight',
  },
  {
    id: 'ai-draft',
    name: 'AI味文案草稿.txt',
    kind: 'text',
    skillId: 'builtin.text.polish',
    paths: [],
    text: '总的来说，我们的跨平台桌面灵动岛产品通过整合AI能力，不仅极大地提升了用户的日常工作效率，而且还实现了非常出色的交互体验，赋能每一个数字工作流。',
    sizeLabel: '0.2 KB',
    labelZh: '高 AI 味产品宣发草稿',
    labelEn: 'AI-Sounding Product Draft',
    descZh: '剔除“不仅而且/赋能”腔调，重写为克制自然的 humans-first 文案',
    descEn: 'Strip synthetic filler phrases into crisp, natural human copy',
    skillLabelZh: '去 AI 味润色',
    skillLabelEn: 'De-Slop Polish',
    previewTextZh:
      '“总的来说，我们的跨平台桌面灵动岛产品通过整合AI能力，不仅极大地提升了……”',
    previewTextEn:
      '"In summary, our cross-platform desktop Dynamic Island empowers every workflow..."',
  },
];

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

const DEFAULT_DEMO_TRACK: MediaSnapshot = {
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
};

const DEFAULT_DEMO_CONTEXT: ForegroundContext = {
  appName: 'VS Code',
  title: 'IslandApp.tsx — island-ai',
  category: 'code',
};

const COMPANION_CYCLE: Array<{
  preset: DemoCompanionPreset;
  labelZh: string;
  labelEn: string;
}> = [
  { preset: 'cat', labelZh: '赛博打工猫', labelEn: 'Cyber Cat' },
  { preset: 'shiba', labelZh: '元气软萌柴犬', labelEn: 'Shiba Inu' },
  { preset: 'panda', labelZh: '国宝小熊猫', labelEn: 'Panda' },
  { preset: 'orb', labelZh: '极简液态光球', labelEn: 'Liquid Orb' },
  { preset: 'bot', labelZh: '像素机甲助手', labelEn: 'Pixel Bot' },
];

let magicSlotTimer: number | null = null;
let agentFlowTimer: number | null = null;
let meetingPromptTimer: number | null = null;
let approvalSeq = 0;

export function clearDemoScenarioTimers(): void {
  if (magicSlotTimer !== null) {
    window.clearTimeout(magicSlotTimer);
    magicSlotTimer = null;
  }
  if (agentFlowTimer !== null) {
    window.clearInterval(agentFlowTimer);
    agentFlowTimer = null;
  }
  if (meetingPromptTimer !== null) {
    window.clearTimeout(meetingPromptTimer);
    meetingPromptTimer = null;
  }
}

function clearPendingApprovals(): void {
  const agentStore = useAgentStore.getState();
  for (const req of agentStore.approvalQueue) {
    agentStore.expireApproval(req.requestId);
  }
}

function clearBlockingOverlays(options?: {
  clearApprovals?: boolean;
  collapseExpanded?: boolean;
  dismissSkillResult?: boolean;
}): void {
  const {
    clearApprovals = true,
    collapseExpanded = true,
    dismissSkillResult = false,
  } = options ?? {};

  if (clearApprovals) {
    clearPendingApprovals();
  }
  useTeleprompterStore.getState().closeTeleprompter();
  useTeleprompterStore.getState().dismissMeetingPrompt();
  useGuardStore.getState().dismissUrgentAlert(false);
  useQuickAskStore.getState().closeQuickAsk();
  if (dismissSkillResult) {
    useSkillStore.getState().dismissResult();
  }
  if (collapseExpanded) {
    useIslandStore.getState().setExpanded(false);
  }
}

export async function bootstrapDemoState(): Promise<void> {
  const track: MediaSnapshot = { ...DEFAULT_DEMO_TRACK };
  const context: ForegroundContext = { ...DEFAULT_DEMO_CONTEXT };
  setMockMediaState(track);
  setMockForegroundContext(context);
  useMediaStore.getState().setMedia(track);
  useSystemStore.getState().setForegroundContext(context);
  await emitBridgeEvent(EVENTS.MEDIA_UPDATED, track);
  await emitBridgeEvent(EVENTS.CONTEXT_CHANGED, context);
}

export function triggerSampleDrop(
  sample: DemoSampleFile,
  zone: DropZone,
): Promise<void> {
  clearBlockingOverlays({
    clearApprovals: true,
    collapseExpanded: zone === 'magic',
    dismissSkillResult: zone === 'shelf',
  });
  return emitBridgeEvent(EVENTS.NATIVE_DROP, {
    paths: sample.paths,
    text: sample.text,
    zone,
    skillId: zone === 'magic' ? sample.skillId : undefined,
  });
}

export async function triggerMagicSlotDemo(sampleId?: string): Promise<() => void> {
  if (magicSlotTimer !== null) {
    window.clearTimeout(magicSlotTimer);
    magicSlotTimer = null;
  }

  const sample =
    DEMO_SAMPLE_FILES.find((item) => item.id === sampleId) ?? DEMO_SAMPLE_FILES[0];

  clearBlockingOverlays({
    clearApprovals: true,
    collapseExpanded: true,
    dismissSkillResult: false,
  });

  await emitBridgeEvent(EVENTS.DRAG_WAKE, {
    active: true,
    cursorX: 520,
  });

  magicSlotTimer = window.setTimeout(() => {
    magicSlotTimer = null;
    void emitBridgeEvent(EVENTS.DRAG_WAKE, {
      active: false,
      cursorX: 520,
    });
    void emitBridgeEvent(EVENTS.NATIVE_DROP, {
      paths: sample.paths,
      text: sample.text,
      zone: 'magic',
      skillId: sample.skillId,
    });
  }, 420);

  return () => {
    if (magicSlotTimer !== null) {
      window.clearTimeout(magicSlotTimer);
      magicSlotTimer = null;
    }
  };
}

export async function triggerAirShelfDemo(sampleId?: string): Promise<void> {
  const sample =
    DEMO_SAMPLE_FILES.find((item) => item.id === sampleId) ?? DEMO_SAMPLE_FILES[1];

  clearBlockingOverlays({
    clearApprovals: true,
    collapseExpanded: false,
    dismissSkillResult: true,
  });

  await emitBridgeEvent(EVENTS.NATIVE_DROP, {
    paths: sample.paths,
    text: sample.text,
    zone: 'shelf',
  });
  useIslandStore.getState().setExpanded(true, 'shelf');
}

export async function triggerAgentRadarDemo(): Promise<void> {
  if (agentFlowTimer !== null) {
    window.clearInterval(agentFlowTimer);
    agentFlowTimer = null;
  }

  const hasMedia = useMediaStore.getState().media !== null;
  clearBlockingOverlays({
    clearApprovals: true,
    collapseExpanded: hasMedia,
    dismissSkillResult: true,
  });
  void useAgentStore.getState().loadQuotas();

  const taskId = `demo_agent_${Date.now()}`;
  const steps: Array<
    Pick<AgentTaskState, 'stage' | 'progress' | 'detail' | 'tokensUsed'>
  > = [
    {
      stage: 'thinking',
      progress: 22,
      detail: '正在分析 TypeScript 架构契约与状态机依赖...',
      tokensUsed: 1840,
    },
    {
      stage: 'running_tool',
      progress: 56,
      detail: '执行 read_file -> src/stores/island-store.ts',
      tokensUsed: 5120,
    },
    {
      stage: 'running_tool',
      progress: 84,
      detail: '运行 pnpm exec tsc --noEmit 零错误校验...',
      tokensUsed: 8940,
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
    const step = steps[idx];
    if (!step) return;
    const payload: AgentTaskState = {
      taskId,
      source: 'claude-code',
      title: '重构灵动岛五态仲裁引擎',
      stage: step.stage,
      progress: step.progress,
      detail: step.detail,
      tokensUsed: step.tokensUsed,
      updatedAt: Date.now(),
    };
    upsertMockAgentTask(payload);
    await emitBridgeEvent(EVENTS.AGENT_TASK_UPDATED, payload);
    idx += 1;
    if (idx >= steps.length && agentFlowTimer !== null) {
      window.clearInterval(agentFlowTimer);
      agentFlowTimer = null;
    }
  };

  await pushStep();
  if (!hasMedia) {
    useIslandStore.getState().setExpanded(true, 'agent');
  }
  agentFlowTimer = window.setInterval(() => {
    void pushStep();
  }, 1500);
}

export async function triggerP0ApprovalDemo(): Promise<void> {
  const now = Date.now();
  approvalSeq += 1;
  await emitBridgeEvent(EVENTS.AGENT_APPROVAL_REQUESTED, {
    requestId: `apr_${now}_${approvalSeq}`,
    taskId: 'demo_agent_critical',
    source: 'claude-code',
    risk: 'high',
    actionTitle: '执行高危清理命令 rm -rf ./dist && git push --force origin main',
    payloadPreview:
      'cwd: E:\\ldd\\island-ai\ncommand: rm -rf ./dist && git push --force origin main\nimpact: 将覆盖远端 main 分支最近 3 次提交',
    timeoutSec: 60,
    createdAt: now,
  });
}

export async function triggerStealthTeleprompterDemo(): Promise<void> {
  clearPendingApprovals();
  useGuardStore.getState().dismissUrgentAlert(false);
  useQuickAskStore.getState().closeQuickAsk();
  await emitBridgeEvent(EVENTS.TELEPROMPTER_TOGGLE_REQUESTED, {
    source: 'tray',
  });
}

export async function triggerMeetingPromptDemo(): Promise<void> {
  if (meetingPromptTimer !== null) {
    window.clearTimeout(meetingPromptTimer);
    meetingPromptTimer = null;
  }

  clearBlockingOverlays({
    clearApprovals: true,
    collapseExpanded: true,
    dismissSkillResult: true,
  });

  const off = { cameraActive: false, micActive: false };
  const on = { cameraActive: true, micActive: true, activeApp: '腾讯会议' };
  setMockAvState(off);
  await emitBridgeEvent(EVENTS.DEVICE_AV_CHANGED, off);

  meetingPromptTimer = window.setTimeout(() => {
    meetingPromptTimer = null;
    setMockAvState(on);
    void emitBridgeEvent(EVENTS.DEVICE_AV_CHANGED, on);
  }, 60);
}

export async function triggerGuardUrgentDemo(): Promise<void> {
  clearPendingApprovals();
  useTeleprompterStore.getState().closeTeleprompter();
  useQuickAskStore.getState().closeQuickAsk();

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
      source: '飞书',
      sender: '老板 · 技术负责人',
      title: '紧急：线上故障告警 — 支付网关 P0 超时',
      body: '核心接口错误率飙升至 12%，请立刻查看日志并在群里同步定位进展！',
    },
  ];

  for (const sample of samples) {
    await invokeCommand(COMMANDS.GUARD_INGEST_MESSAGE, sample);
  }
}

export async function triggerQuickAskDemo(): Promise<void> {
  clearPendingApprovals();
  useTeleprompterStore.getState().closeTeleprompter();
  useGuardStore.getState().dismissUrgentAlert(false);

  await emitBridgeEvent(EVENTS.QUICK_ASK_TOGGLE_REQUESTED, {
    source: 'tray',
    includeClipboard: true,
  });
}

export async function cycleCompanionPreset(
  locale: DemoLocale = 'zh',
): Promise<{ preset: DemoCompanionPreset; label: string }> {
  clearBlockingOverlays({
    clearApprovals: true,
    collapseExpanded: true,
    dismissSkillResult: true,
  });

  const current = useSettingsStore.getState().settings.layout.companionPreset;
  const currentIdx = COMPANION_CYCLE.findIndex((item) => item.preset === current);
  const nextItem =
    COMPANION_CYCLE[(currentIdx + 1) % COMPANION_CYCLE.length] ?? COMPANION_CYCLE[0];

  await useSettingsStore.getState().updateSettings({
    layout: { companionPreset: nextItem.preset },
  });
  await triggerCompanionPetBroadcast();

  return {
    preset: nextItem.preset,
    label: locale === 'en' ? nextItem.labelEn : nextItem.labelZh,
  };
}

export async function triggerWoodenFishTap(): Promise<WoodenFishTapResult> {
  clearBlockingOverlays({
    clearApprovals: true,
    collapseExpanded: false,
    dismissSkillResult: true,
  });
  return invokeCommand(COMMANDS.WORKLIFE_TAP_WOODEN_FISH);
}

export async function resetAllDemoState(): Promise<void> {
  clearDemoScenarioTimers();
  setMockMediaState(null);
  setMockAvState({ cameraActive: false, micActive: false });

  useAgentStore.getState().clearAllTasks();
  useSkillStore.getState().dismissResult();
  useMediaStore.getState().setMedia(null);
  useTeleprompterStore.getState().resetVoiceCursor();
  useTeleprompterStore.getState().setLastCapturedQuestion(null);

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
  await triggerDemoResetBroadcast();
  useIslandStore.getState().resetDemoOverlay();
}
