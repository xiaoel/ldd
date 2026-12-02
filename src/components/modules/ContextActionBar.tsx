import {
  Camera,
  Code2,
  Cpu,
  FileText,
  Layers,
  MessageSquare,
  Palette,
  Pipette,
  ScrollText,
  Sparkles,
  Timer,
} from 'lucide-react';
import type { AppContextCategory } from '@contracts/ipc';
import { useSystemStore } from '@/stores/system-store';
import { useIslandStore } from '@/stores/island-store';
import { useQuickAskStore } from '@/stores/quick-ask-store';
import { useTeleprompterStore } from '@/stores/teleprompter-store';
import { useAgentStore } from '@/stores/agent-store';
import { pickScreenColor } from '@/lib/eyedropper';

const CATEGORY_META: Record<
  AppContextCategory,
  { label: string; icon: typeof Code2; badgeCls: string }
> = {
  code: {
    label: 'Coding',
    icon: Code2,
    badgeCls: 'bg-sky-500/15 text-sky-300 ring-sky-400/25',
  },
  design: {
    label: '设计',
    icon: Palette,
    badgeCls: 'bg-amber-500/15 text-amber-200 ring-amber-400/25',
  },
  chat: {
    label: '沟通',
    icon: MessageSquare,
    badgeCls: 'bg-emerald-500/15 text-emerald-300 ring-emerald-400/25',
  },
  docs: {
    label: '文档',
    icon: FileText,
    badgeCls: 'bg-zinc-500/20 text-zinc-200 ring-zinc-400/25',
  },
  other: {
    label: '桌面',
    icon: Sparkles,
    badgeCls: 'bg-white/[0.07] text-zinc-300 ring-white/[0.1]',
  },
};

export function ContextActionBar() {
  const ctx = useSystemStore((s) => s.foregroundContext);
  const toggleMirror = useSystemStore((s) => s.toggleMirror);
  const togglePomodoro = useSystemStore((s) => s.togglePomodoro);
  const pomoRunning = useSystemStore((s) => s.pomoRunning);

  const setActiveTab = useIslandStore((s) => s.setActiveTab);
  const pushNotification = useIslandStore((s) => s.pushNotification);
  const openQuickAsk = useQuickAskStore((s) => s.openQuickAsk);
  const openTeleprompter = useTeleprompterStore((s) => s.openTeleprompter);

  const category: AppContextCategory = ctx?.category ?? 'other';
  const meta = CATEGORY_META[category];
  const CatIcon = meta.icon;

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
        id: `color_${Date.now()}`,
        title: `已吸取色值 ${res.hex}`,
        body: '已自动复制到剪贴板',
        tone: 'good',
        createdAt: Date.now(),
      });
    } else if (!res.cancelled && res.reason) {
      pushNotification({
        id: `color_err_${Date.now()}`,
        title: '屏幕取色不可用',
        body: res.reason,
        tone: 'warn',
        createdAt: Date.now(),
      });
    }
  };

  const btnCls =
    'flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-white/[0.06] px-2 py-1 text-[10.5px] font-medium text-zinc-200 ring-1 ring-white/[0.08] transition hover:bg-white/[0.13] hover:text-white';

  return (
    <div className="flex h-[34px] shrink-0 items-center justify-between gap-2 border-t border-white/[0.07] bg-white/[0.02] px-3.5">
      {/* Left: Recognized Foreground App & Scene Badge */}
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[9.5px] font-medium ring-1 ${meta.badgeCls}`}
        >
          <CatIcon className="h-2.5 w-2.5" />
          <span>{meta.label}</span>
        </span>
        <span className="max-w-[140px] truncate text-[10.5px] text-zinc-400">
          {ctx?.appName || '系统桌面'}
        </span>
      </div>

      {/* Right: Context-Adaptive One-Click Actions */}
      <div className="flex items-center gap-1.5">
        {category === 'code' && (
          <>
            <button
              type="button"
              onClick={() =>
                openQuickAsk({
                  prefillPrompt: '请诊断并修复剪贴板里的这段报错，直接给出原因和修改代码：',
                  includeClipboard: true,
                })
              }
              className={btnCls}
            >
              <Sparkles className="h-3 w-3 text-sky-300" />
              <span>解释剪贴板报错</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('agent')}
              className={btnCls}
            >
              <Cpu className="h-3 w-3 text-zinc-300" />
              <span>查看 Agent</span>
            </button>
          </>
        )}

        {category === 'design' && (
          <>
            <button type="button" onClick={() => void handleEyeDropper()} className={btnCls}>
              <Pipette className="h-3 w-3 text-amber-300" />
              <span>屏幕取色吸管</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('shelf')}
              className={btnCls}
            >
              <Layers className="h-3 w-3 text-zinc-300" />
              <span>打开 AirShelf</span>
            </button>
          </>
        )}

        {category === 'chat' && (
          <>
            <button
              type="button"
              onClick={() =>
                openQuickAsk({
                  prefillPrompt: '请把剪贴板里的这段草稿改写得高情商、精炼自然且不生硬：',
                  includeClipboard: true,
                })
              }
              className={btnCls}
            >
              <Sparkles className="h-3 w-3 text-emerald-300" />
              <span>高情商改写草稿</span>
            </button>
            <button type="button" onClick={toggleMirror} className={btnCls}>
              <Camera className="h-3 w-3 text-zinc-300" />
              <span>照镜子</span>
            </button>
          </>
        )}

        {category === 'docs' && (
          <>
            <button
              type="button"
              onClick={() =>
                openQuickAsk({
                  prefillPrompt: '请提炼剪贴板文档的核心观点与关键行动项（3 条以内）：',
                  includeClipboard: true,
                })
              }
              className={btnCls}
            >
              <Sparkles className="h-3 w-3 text-sky-300" />
              <span>总结剪贴板内容</span>
            </button>
            <button
              type="button"
              onClick={() => void openTeleprompter('script')}
              className={btnCls}
            >
              <ScrollText className="h-3 w-3 text-emerald-300" />
              <span>隐形提词器</span>
            </button>
          </>
        )}

        {category === 'other' && (
          <>
            <button
              type="button"
              onClick={() => openQuickAsk({ includeClipboard: true })}
              className={btnCls}
            >
              <Sparkles className="h-3 w-3 text-sky-300" />
              <span>AI 闪念</span>
            </button>
            <button type="button" onClick={() => void handleEyeDropper()} className={btnCls}>
              <Pipette className="h-3 w-3 text-zinc-300" />
              <span>屏幕取色</span>
            </button>
            <button type="button" onClick={togglePomodoro} className={btnCls}>
              <Timer className={`h-3 w-3 ${pomoRunning ? 'text-amber-300' : 'text-zinc-300'}`} />
              <span>{pomoRunning ? '暂停专注' : '专注番茄钟'}</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
