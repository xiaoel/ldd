import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Cpu,
  Plug,
  Radio,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unplug,
  Wrench,
} from 'lucide-react';
import type { AgentStage, AiToolQuotaStatus } from '@contracts/ipc';
import {
  isAgentStageActive,
  selectSortedAgentTasks,
  useAgentStore,
} from '@/stores/agent-store';
import { useSettingsStore } from '@/stores/settings-store';
import {
  copyToClipboard,
  formatElapsed,
  formatTokens,
  safeAccentColor,
} from '@/lib/format';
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

function QuotaToolCard({ quota }: { quota: AiToolQuotaStatus }) {
  const accent = safeAccentColor(quota.accentHex, '#38BDF8');
  const r = 10;
  const c = 2 * Math.PI * r;
  const pct =
    typeof quota.usedPercent === 'number'
      ? Math.max(6, Math.min(100, quota.usedPercent))
      : quota.detected
        ? 24
        : 0;
  const offset = c * (1 - pct / 100);

  return (
    <div
      title={quota.resetHint ?? `${quota.name} · ${quota.statusLabel}`}
      className={`flex items-center gap-2 rounded-xl px-2.5 py-1.5 ring-1 transition ${
        quota.detected
          ? 'bg-white/[0.045] ring-white/[0.08]'
          : 'bg-white/[0.02] opacity-55 ring-white/[0.04]'
      }`}
    >
      <div className="relative flex h-6 w-6 shrink-0 items-center justify-center">
        <svg width="24" height="24" viewBox="0 0 24 24" className="-rotate-90">
          <circle
            cx="12"
            cy="12"
            r={r}
            fill="none"
            stroke="rgba(255,255,255,0.1)"
            strokeWidth="2.2"
          />
          {quota.detected && (
            <circle
              cx="12"
              cy="12"
              r={r}
              fill="none"
              stroke={accent}
              strokeWidth="2.2"
              strokeDasharray={c}
              strokeDashoffset={offset}
              strokeLinecap="round"
            />
          )}
        </svg>
        {quota.activeSessions > 0 ? (
          <span
            className="absolute h-2 w-2 rounded-full animate-pulse"
            style={{ backgroundColor: accent }}
          />
        ) : (
          <span className="font-mono-num absolute text-[8.5px] font-semibold text-zinc-200">
            {typeof quota.usedPercent === 'number' ? `${quota.usedPercent}` : '·'}
          </span>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1">
          <span className="truncate text-[11px] font-medium text-zinc-100">
            {quota.name}
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-[9.5px] text-zinc-400">
          <span
            className={quota.activeSessions > 0 ? 'font-medium text-emerald-300' : ''}
          >
            {quota.statusLabel}
          </span>
          {typeof quota.todayTokens === 'number' && quota.todayTokens > 0 && (
            <>
              <span className="text-zinc-600">·</span>
              <span className="font-mono-num text-zinc-300">
                {formatTokens(quota.todayTokens)}
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function CompactHookButton({
  label,
  installed,
  busy,
  installTitle,
  uninstallTitle,
  onInstall,
  onUninstall,
}: {
  label: string;
  installed: boolean;
  busy: boolean;
  installTitle: string;
  uninstallTitle: string;
  onInstall: () => void;
  onUninstall: () => void;
}) {
  if (installed) {
    return (
      <div className="inline-flex items-center overflow-hidden rounded-lg bg-emerald-500/15 ring-1 ring-emerald-400/25">
        <span
          title={`${label} 已接入（含 Auto Mode 高危兜底）`}
          className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-medium text-emerald-300"
        >
          <Check className="h-2.5 w-2.5" />
          <span>{label}</span>
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={onUninstall}
          title={uninstallTitle}
          className="flex cursor-pointer items-center border-l border-emerald-400/25 px-1.5 py-1 text-[10px] text-emerald-200/80 transition hover:bg-red-500/20 hover:text-red-300 disabled:opacity-50"
        >
          <Unplug className="h-2.5 w-2.5" />
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      disabled={busy}
      onClick={onInstall}
      title={installTitle}
      className="flex cursor-pointer items-center gap-1 rounded-lg bg-zinc-100 px-2 py-1 text-[10px] font-semibold text-zinc-950 transition hover:bg-white active:scale-95 disabled:opacity-50"
    >
      <Plug className="h-2.5 w-2.5" />
      <span>{label}</span>
    </button>
  );
}

export function AgentRadarPanel() {
  const tasksMap = useAgentStore((s) => s.tasks);
  const quotas = useAgentStore((s) => s.quotas);
  const quotasLoading = useAgentStore((s) => s.quotasLoading);
  const hookStatus = useAgentStore((s) => s.hookStatus);
  const hookBusy = useAgentStore((s) => s.hookBusy);
  const clearCompletedTasks = useAgentStore((s) => s.clearCompletedTasks);
  const loadQuotas = useAgentStore((s) => s.loadQuotas);
  const refreshDiscovery = useAgentStore((s) => s.refreshDiscovery);
  const loadHookStatus = useAgentStore((s) => s.loadHookStatus);
  const installClaudeHooks = useAgentStore((s) => s.installClaudeHooks);
  const uninstallClaudeHooks = useAgentStore((s) => s.uninstallClaudeHooks);
  const installWorkbuddyHooks = useAgentStore((s) => s.installWorkbuddyHooks);
  const uninstallWorkbuddyHooks = useAgentStore((s) => s.uninstallWorkbuddyHooks);
  const mcpInfo = useSettingsStore((s) => s.mcpInfo);
  const loadMcpInfo = useSettingsStore((s) => s.loadMcpInfo);

  const [copied, setCopied] = useState(false);
  const [autoApproveLowRisk, setAutoApproveLowRisk] = useState(true);
  const [policyNotice, setPolicyNotice] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!mcpInfo) {
      void loadMcpInfo();
    }
    if (quotas.length === 0) {
      void loadQuotas();
    }
    if (!hookStatus) {
      void loadHookStatus();
    }
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, [mcpInfo, loadMcpInfo, quotas.length, loadQuotas, hookStatus, loadHookStatus]);

  useEffect(() => {
    if (!hookStatus) return;
    const effective = hookStatus.claudeCodeInstalled
      ? hookStatus.autoApproveLowRisk
      : hookStatus.workbuddyInstalled
        ? (hookStatus.workbuddyAutoApproveLowRisk ?? hookStatus.autoApproveLowRisk)
        : hookStatus.autoApproveLowRisk;
    setAutoApproveLowRisk(effective);
  }, [hookStatus]);

  useEffect(() => {
    if (!policyNotice) return;
    const timer = window.setTimeout(() => setPolicyNotice(null), 2400);
    return () => window.clearTimeout(timer);
  }, [policyNotice]);

  const tasks = selectSortedAgentTasks(tasksMap);
  const activeCount = tasks.filter((t) => isAgentStageActive(t.stage)).length;
  const hasCompleted = tasks.some((t) => !isAgentStageActive(t.stage));
  const claudeInstalled = Boolean(hookStatus?.claudeCodeInstalled);
  const workbuddyInstalled = Boolean(hookStatus?.workbuddyInstalled);

  const handleToggleAutoApprove = async () => {
    if (hookBusy) return;
    const next = !autoApproveLowRisk;
    setAutoApproveLowRisk(next);
    if (!claudeInstalled && !workbuddyInstalled) return;
    let ok = true;
    if (claudeInstalled) {
      const res = await installClaudeHooks(next);
      if (!res?.ok) ok = false;
    }
    if (workbuddyInstalled) {
      const res = await installWorkbuddyHooks(next);
      if (!res?.ok) ok = false;
    }
    setPolicyNotice(
      ok
        ? next
          ? '已同步：低危自动放行'
          : '已同步：严格拦截'
        : '策略同步失败，请检查配置',
    );
  };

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

  return (
    <div className="flex h-full w-full flex-col px-4 pb-2.5 pt-2">
      {/* Top Bar: 免配置 AI 雷达 & Hooks */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5 text-[11px] text-zinc-300">
          <span className="inline-flex items-center gap-1 font-medium text-zinc-100">
            <Cpu className="h-3 w-3 text-sky-400" />
            免配置 AI 雷达 & Hooks
          </span>
          <span className="text-zinc-600">·</span>
          <span className="font-mono-num text-[10px] text-zinc-500">
            :{mcpInfo?.port ?? 37421}
          </span>
          {activeCount > 0 && (
            <span className="rounded-full bg-sky-500/15 px-1.5 py-0.5 font-mono-num text-[9.5px] font-semibold text-sky-300">
              {activeCount} 活跃
            </span>
          )}
          {policyNotice && (
            <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-300">
              {policyNotice}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void refreshDiscovery()}
            disabled={quotasLoading}
            title="重新扫描本地 AI 工具与配额"
            className="flex cursor-pointer items-center justify-center rounded-lg bg-white/[0.06] p-1 text-zinc-300 ring-1 ring-white/[0.07] transition hover:bg-white/[0.12] disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${quotasLoading ? 'animate-spin' : ''}`} />
          </button>

          <button
            type="button"
            disabled={hookBusy}
            onClick={() => void handleToggleAutoApprove()}
            title="低危只读工具（Read/Grep/Glob）自动放行，含 Claude Auto Mode 高危正则兜底拦截；点击切换并同步已接入 Hooks"
            className={`flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-medium ring-1 transition disabled:opacity-50 ${
              autoApproveLowRisk
                ? 'bg-emerald-500/12 text-emerald-300 ring-emerald-400/25'
                : 'bg-white/[0.04] text-zinc-400 ring-white/[0.07]'
            }`}
          >
            <ShieldCheck className="h-2.5 w-2.5" />
            <span>低危自动放行</span>
          </button>

          <CompactHookButton
            label="Claude Hook"
            installed={claudeInstalled}
            busy={hookBusy}
            installTitle="一键接入 Claude Code Hooks（含 Auto Mode 高危兜底）"
            uninstallTitle="卸载 Claude Code Hooks"
            onInstall={() => void installClaudeHooks(autoApproveLowRisk)}
            onUninstall={() => void uninstallClaudeHooks()}
          />

          <CompactHookButton
            label="WorkBuddy Hook"
            installed={workbuddyInstalled}
            busy={hookBusy}
            installTitle="一键接入 WorkBuddy Hooks"
            uninstallTitle="卸载 WorkBuddy Hooks"
            onInstall={() => void installWorkbuddyHooks(autoApproveLowRisk)}
            onUninstall={() => void uninstallWorkbuddyHooks()}
          />

          <button
            type="button"
            onClick={() => void handleCopyMcp()}
            className="flex cursor-pointer items-center gap-1 rounded-lg bg-white/[0.06] px-2 py-1 text-[10px] font-medium text-zinc-200 ring-1 ring-white/[0.07] transition hover:bg-white/[0.12]"
          >
            {copied ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3 text-zinc-400" />
            )}
            <span>{copied ? '已复制' : '复制 MCP JSON'}</span>
          </button>

          {hasCompleted && (
            <button
              type="button"
              onClick={clearCompletedTasks}
              className="flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[10px] text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-200"
            >
              <Trash2 className="h-3 w-3" />
              <span>清除已结束</span>
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Body: Detected AI Tool Cards + Task List / Empty Prompt */}
      <div className="island-scroll flex flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
        {quotas.length > 0 && (
          <div className="grid grid-cols-4 gap-1.5">
            {quotas.map((q) => (
              <QuotaToolCard key={q.toolId} quota={q} />
            ))}
          </div>
        )}

        {tasks.length === 0 ? (
          <div className="flex flex-1 items-center justify-between gap-4 rounded-xl bg-white/[0.03] px-4 py-3 ring-1 ring-white/[0.06]">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-300 ring-1 ring-emerald-400/20">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                <span>本地雷达实时监听中</span>
              </div>
              <p className="text-[11.5px] font-medium text-zinc-200">
                实时洞察 Agent 进度、Token 消耗与高危操作审批
              </p>
              <p className="text-[10.5px] text-zinc-400">
                接入 Claude Code / WorkBuddy Hooks 或配置 MCP 后，任务启动即自动弹出伴飞状态环。
              </p>
            </div>
            <button
              type="button"
              onClick={() => void openSettingsWindow()}
              className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl bg-white/[0.06] px-3 py-1.5 text-[11px] font-medium text-zinc-300 ring-1 ring-white/[0.08] transition hover:bg-white/[0.11]"
            >
              <Radio className="h-3 w-3 text-zinc-400" />
              <span>完整设置</span>
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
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
        )}
      </div>
    </div>
  );
}
