import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Cpu,
  Radio,
  ShieldAlert,
  Sparkles,
  Trash2,
  Wrench,
} from 'lucide-react';
import type { AgentStage } from '@contracts/ipc';
import {
  isAgentStageActive,
  selectSortedAgentTasks,
  useAgentStore,
} from '@/stores/agent-store';
import { useSettingsStore } from '@/stores/settings-store';
import { copyToClipboard, formatElapsed, formatTokens } from '@/lib/format';
import { openSettingsWindow } from '@/lib/tauri-bridge';

function stageMeta(stage: AgentStage): {
  label: string;
  pillClass: string;
  barClass: string;
} {
  switch (stage) {
    case 'thinking':
      return {
        label: '思考中',
        pillClass: 'bg-sky-500/15 text-sky-300 ring-sky-400/25',
        barClass: 'bg-sky-400',
      };
    case 'running_tool':
      return {
        label: '调用工具',
        pillClass: 'bg-amber-500/15 text-amber-300 ring-amber-400/25',
        barClass: 'bg-amber-400',
      };
    case 'waiting_approval':
      return {
        label: '等待审批',
        pillClass: 'bg-red-500/20 text-red-300 ring-red-400/35',
        barClass: 'bg-red-400',
      };
    case 'done':
      return {
        label: '已完成',
        pillClass: 'bg-emerald-500/15 text-emerald-300 ring-emerald-400/25',
        barClass: 'bg-emerald-400',
      };
    case 'error':
      return {
        label: '执行异常',
        pillClass: 'bg-red-500/15 text-red-300 ring-red-400/25',
        barClass: 'bg-red-400',
      };
  }
}

export function AgentRadarPanel() {
  const tasksMap = useAgentStore((s) => s.tasks);
  const clearCompletedTasks = useAgentStore((s) => s.clearCompletedTasks);
  const mcpInfo = useSettingsStore((s) => s.mcpInfo);
  const loadMcpInfo = useSettingsStore((s) => s.loadMcpInfo);

  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!mcpInfo) {
      void loadMcpInfo();
    }
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, [mcpInfo, loadMcpInfo]);

  const tasks = selectSortedAgentTasks(tasksMap);
  const activeCount = tasks.filter((t) => isAgentStageActive(t.stage)).length;
  const hasCompleted = tasks.some((t) => !isAgentStageActive(t.stage));

  const handleCopyMcp = async () => {
    const snippet =
      mcpInfo?.configSnippet ??
      JSON.stringify(
        {
          mcpServers: {
            island_ai: {
              url: 'http://127.0.0.1:37421/mcp',
            },
          },
        },
        null,
        2,
      );
    const ok = await copyToClipboard(snippet);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  if (tasks.length === 0) {
    return (
      <div className="flex h-full w-full items-center justify-between gap-4 px-5 py-3">
        <div className="min-w-0 flex-1 space-y-2">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-[10.5px] font-medium text-emerald-300 ring-1 ring-emerald-400/20">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
            <span>MCP 本地雷达监听中</span>
            <span className="font-mono-num text-emerald-200/80">
              127.0.0.1:{mcpInfo?.port ?? 37421}
            </span>
          </div>

          <h3 className="text-[14.5px] font-semibold tracking-[-0.01em] text-zinc-100">
            接入外部 Agent，实时洞察进度与拦截高危操作
          </h3>
          <p className="text-[11.5px] leading-relaxed text-zinc-400">
            支持 Claude Code、Cursor、Windsurf、WorkBuddy 与自定义脚本。上报状态后自动在岛上展示进度环、Token 消耗及 P0 安全审批闸门。
          </p>
        </div>

        <div className="flex shrink-0 flex-col gap-2">
          <button
            type="button"
            onClick={() => void handleCopyMcp()}
            className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-zinc-100 px-3.5 py-2 text-[11.5px] font-semibold text-zinc-950 transition hover:bg-white active:scale-95"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-600" />
                <span>已复制配置</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                <span>复制 MCP JSON</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => void openSettingsWindow()}
            className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-white/[0.06] px-3.5 py-1.5 text-[11px] font-medium text-zinc-300 ring-1 ring-white/[0.08] transition hover:bg-white/[0.11]"
          >
            <Radio className="h-3 w-3 text-zinc-400" />
            <span>查看完整接入 / 演示</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col px-4 pb-3 pt-2">
      {/* Header status bar */}
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[11px] text-zinc-400">
          <span className="inline-flex items-center gap-1 text-zinc-200">
            <Cpu className="h-3 w-3 text-sky-400" />
            活跃 <span className="font-mono-num font-semibold">{activeCount}</span>
          </span>
          <span className="text-zinc-600">·</span>
          <span className="font-mono-num text-[10.5px] text-zinc-500">
            127.0.0.1:{mcpInfo?.port ?? 37421}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleCopyMcp()}
            className="flex cursor-pointer items-center gap-1 rounded-lg bg-white/[0.06] px-2 py-1 text-[10.5px] font-medium text-zinc-200 ring-1 ring-white/[0.07] transition hover:bg-white/[0.12]"
          >
            {copied ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3 text-zinc-400" />
            )}
            <span>{copied ? '已复制' : 'MCP 配置'}</span>
          </button>

          {hasCompleted && (
            <button
              type="button"
              onClick={clearCompletedTasks}
              className="flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[10.5px] text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-200"
            >
              <Trash2 className="h-3 w-3" />
              <span>清除已结束</span>
            </button>
          )}
        </div>
      </div>

      {/* Task list */}
      <div className="island-scroll flex flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
        {tasks.map((task) => {
          const meta = stageMeta(task.stage);
          const pct =
            typeof task.progress === 'number'
              ? Math.max(0, Math.min(100, Math.round(task.progress)))
              : task.stage === 'done'
                ? 100
                : null;

          return (
            <div
              key={task.taskId}
              className="rounded-xl bg-white/[0.04] px-3 py-2 ring-1 ring-white/[0.07]"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 rounded-md bg-white/[0.07] px-1.5 py-0.5 font-mono-num text-[9.5px] font-medium uppercase tracking-wide text-zinc-300">
                    {task.source}
                  </span>
                  <span className="truncate text-[12px] font-medium text-zinc-100">
                    {task.title}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ring-1 ${meta.pillClass}`}
                  >
                    {task.stage === 'running_tool' && <Wrench className="h-2.5 w-2.5" />}
                    {task.stage === 'waiting_approval' && (
                      <ShieldAlert className="h-2.5 w-2.5" />
                    )}
                    {task.stage === 'thinking' && <Sparkles className="h-2.5 w-2.5" />}
                    {meta.label}
                  </span>
                </div>
              </div>

              {/* Detail & Metrics */}
              <div className="mt-1.5 flex items-center justify-between gap-3 text-[10.5px] text-zinc-400">
                <span className="truncate" title={task.detail}>
                  {task.detail || '等待下一步工具输出...'}
                </span>
                <div className="flex shrink-0 items-center gap-2.5 font-mono-num text-[10px] text-zinc-400">
                  {task.tokensUsed !== undefined && (
                    <span>{formatTokens(task.tokensUsed)} tok</span>
                  )}
                  <span>{formatElapsed(task.updatedAt, now)}</span>
                  {pct !== null && <span className="text-zinc-200">{pct}%</span>}
                </div>
              </div>

              {/* Progress bar */}
              {pct !== null && (
                <div className="mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-white/[0.08]">
                  <div
                    className={`h-full rounded-full transition-[width] duration-300 ${meta.barClass}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
