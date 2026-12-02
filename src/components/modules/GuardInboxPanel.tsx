import { useEffect, useRef, useState, type MouseEvent } from 'react';
import {
  Check,
  CheckCheck,
  Copy,
  ExternalLink,
  Loader2,
  Settings,
  Shield,
  ShieldAlert,
  ShieldOff,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { COMMANDS } from '@contracts/ipc';
import { useGuardStore } from '@/stores/guard-store';
import { useSettingsStore } from '@/stores/settings-store';
import { DEFAULT_GUARD_SETTINGS, invokeCommand, openSettingsWindow } from '@/lib/tauri-bridge';
import { copyToClipboard, formatElapsed } from '@/lib/format';

export function GuardInboxPanel() {
  const messages = useGuardStore((s) => s.messages);
  const summaryState = useGuardStore((s) => s.summaryState);
  const loadMessages = useGuardStore((s) => s.loadMessages);
  const markRead = useGuardStore((s) => s.markRead);
  const clearMessages = useGuardStore((s) => s.clearMessages);
  const summarizeFolded = useGuardStore((s) => s.summarizeFolded);
  const clearSummary = useGuardStore((s) => s.clearSummary);

  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const guardSettings = settings.guard ?? DEFAULT_GUARD_SETTINGS;

  const [copiedSummary, setCopiedSummary] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);
  const [sourceOpenFailed, setSourceOpenFailed] = useState(false);
  const sourceOpenTimerRef = useRef<number | null>(null);

  useEffect(() => {
    void loadMessages();
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      if (sourceOpenTimerRef.current !== null) {
        window.clearTimeout(sourceOpenTimerRef.current);
      }
    };
  }, [loadMessages]);

  const unreadFoldedCount = messages.filter(
    (m) => m.priority === 'folded' && !m.read,
  ).length;
  const unreadTotal = messages.filter((m) => !m.read).length;
  const hasReadMessages = messages.some((m) => m.read);

  const handleToggleGuard = () => {
    void updateSettings({
      guard: {
        ...guardSettings,
        enabled: !guardSettings.enabled,
      },
    }).catch(() => {});
  };

  const handleCopySummary = async () => {
    if (!summaryState.outputText) return;
    const ok = await copyToClipboard(summaryState.outputText);
    if (ok) {
      setCopiedSummary(true);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedSummary(false);
      }, 1800);
    }
  };

  const isApiKeyMissing =
    summaryState.status === 'failed' &&
    Boolean(summaryState.error && /key|api|配置|未设置/i.test(summaryState.error));

  const handleOpenSource = async (
    e: MouseEvent<HTMLButtonElement>,
    source: string,
  ) => {
    e.stopPropagation();
    let opened = false;
    try {
      opened = await invokeCommand(COMMANDS.GUARD_OPEN_SOURCE, { source });
    } catch {
      opened = false;
    }
    if (opened) return;
    setSourceOpenFailed(true);
    if (sourceOpenTimerRef.current !== null) {
      window.clearTimeout(sourceOpenTimerRef.current);
    }
    sourceOpenTimerRef.current = window.setTimeout(() => {
      sourceOpenTimerRef.current = null;
      setSourceOpenFailed(false);
    }, 2500);
  };

  return (
    <div className="flex h-full w-full flex-col px-3.5 pb-2 pt-2">
      {sourceOpenFailed && (
        <div className="mb-2 rounded-xl bg-rose-500/12 px-3 py-1.5 text-[10.5px] font-medium text-rose-200 ring-1 ring-rose-400/25">
          未能直达来源应用（未找到或被系统前台锁拦截）
        </div>
      )}

      {/* Top Action Bar */}
      <div className="mb-2 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={handleToggleGuard}
          className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-[10.5px] font-medium ring-1 transition ${
            guardSettings.enabled
              ? 'bg-emerald-500/14 text-emerald-300 ring-emerald-400/30 hover:bg-emerald-500/22'
              : 'bg-white/[0.05] text-zinc-400 ring-white/[0.08] hover:bg-white/[0.1]'
          }`}
        >
          {guardSettings.enabled ? (
            <Shield className="h-3 w-3 text-emerald-400" />
          ) : (
            <ShieldOff className="h-3 w-3 text-zinc-500" />
          )}
          <span>{guardSettings.enabled ? '心流降噪门卫：开' : '心流降噪门卫：关'}</span>
        </button>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={summaryState.status === 'running' || unreadFoldedCount === 0}
            onClick={() => void summarizeFolded()}
            className={`flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[10.5px] font-medium ring-1 transition disabled:cursor-not-allowed disabled:opacity-40 ${
              unreadFoldedCount > 0
                ? 'bg-sky-500/18 text-sky-200 ring-sky-400/35 hover:bg-sky-500/28'
                : 'bg-white/[0.05] text-zinc-400 ring-white/[0.07]'
            }`}
          >
            {summaryState.status === 'running' ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Sparkles className="h-3 w-3" />
            )}
            <span>AI 一句话总结{unreadFoldedCount > 0 ? ` (${unreadFoldedCount})` : ''}</span>
          </button>

          {unreadTotal > 0 && (
            <button
              type="button"
              onClick={() => void markRead({ all: true })}
              title="全部标为已读"
              className="flex cursor-pointer items-center gap-1 rounded-lg bg-white/[0.05] px-2 py-1 text-[10.5px] text-zinc-300 ring-1 ring-white/[0.07] transition hover:bg-white/[0.11]"
            >
              <CheckCheck className="h-3 w-3" />
              <span>全读</span>
            </button>
          )}

          {hasReadMessages && (
            <button
              type="button"
              onClick={() => void clearMessages(true)}
              title="清空已读消息"
              className="flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[10.5px] text-zinc-400 transition hover:bg-red-500/15 hover:text-red-300"
            >
              <Trash2 className="h-3 w-3" />
              <span>清已读</span>
            </button>
          )}
        </div>
      </div>

      {/* Backlog Summary Hint (never auto-invoked) */}
      {unreadFoldedCount >= guardSettings.autoSummarizeCount &&
        summaryState.status !== 'running' && (
          <button
            type="button"
            onClick={() => void summarizeFolded()}
            className="mb-2 flex w-full animate-pulse cursor-pointer items-center gap-1.5 rounded-xl bg-sky-500/10 px-3 py-1.5 text-left text-[11px] font-medium text-sky-200 ring-1 ring-sky-400/30 transition hover:bg-sky-500/20"
          >
            <Sparkles className="h-3 w-3 shrink-0" />
            <span>已积压 {unreadFoldedCount} 条，建议 AI 总结</span>
          </button>
        )}

      {/* Inline AI Summary Result Box */}
      {summaryState.status !== 'idle' && (
        <div className="mb-2 rounded-xl bg-sky-500/[0.08] px-3 py-2 ring-1 ring-sky-400/25">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1 text-[10.5px] font-semibold text-sky-200">
              <Sparkles className="h-3 w-3" />
              <span>AI 折叠杂讯提炼</span>
            </span>
            <div className="flex items-center gap-1">
              {summaryState.status === 'completed' && summaryState.outputText && (
                <button
                  type="button"
                  onClick={() => void handleCopySummary()}
                  className="flex cursor-pointer items-center gap-1 rounded-md bg-white/10 px-1.5 py-0.5 text-[10px] text-zinc-100 hover:bg-white/20"
                >
                  {copiedSummary ? (
                    <>
                      <Check className="h-2.5 w-2.5 text-emerald-400" />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-2.5 w-2.5" />
                      <span>复制</span>
                    </>
                  )}
                </button>
              )}
              {isApiKeyMissing && (
                <button
                  type="button"
                  onClick={() => void openSettingsWindow()}
                  className="flex cursor-pointer items-center gap-1 rounded-md bg-white/10 px-1.5 py-0.5 text-[10px] text-zinc-100 hover:bg-white/20"
                >
                  <Settings className="h-2.5 w-2.5" />
                  <span>去设置</span>
                </button>
              )}
              <button
                type="button"
                onClick={clearSummary}
                className="flex h-4 w-4 cursor-pointer items-center justify-center rounded text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          </div>

          {summaryState.status === 'failed' ? (
            <p className="mt-1 line-clamp-2 text-[11px] text-amber-200">
              {summaryState.error || '总结失败，请检查模型配置。'}
            </p>
          ) : (
            <div className="island-scroll mt-1 max-h-[56px] overflow-y-auto text-[11px] leading-relaxed text-zinc-100 whitespace-pre-wrap select-text">
              {summaryState.outputText}
              {summaryState.status === 'running' && (
                <span className="ml-1 inline-block h-2.5 w-1 animate-pulse bg-sky-300 align-middle" />
              )}
            </div>
          )}
        </div>
      )}

      {/* Messages List */}
      {messages.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 text-center">
          <p className="text-[11.5px] font-medium text-zinc-300">
            折叠信箱一片清净
          </p>
          <p className="mt-0.5 text-[10.5px] text-zinc-500">
            水群与营销消息将静默归档至此；命中高优关键词（如老板/线上故障/紧急）将穿透至 P4 琥珀横幅
          </p>
        </div>
      ) : (
        <div className="island-scroll flex flex-1 flex-col gap-1.5 overflow-y-auto pr-0.5">
          {messages.map((msg) => {
            const isUrgent = msg.priority === 'urgent';
            return (
              <div
                key={msg.id}
                onClick={() => {
                  if (!msg.read) void markRead({ ids: [msg.id] });
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !msg.read) void markRead({ ids: [msg.id] });
                }}
                className={`flex cursor-pointer items-start gap-2.5 rounded-xl px-2.5 py-2 transition ${
                  msg.read
                    ? 'bg-white/[0.02] opacity-55 ring-1 ring-white/[0.05] hover:opacity-80'
                    : isUrgent
                      ? 'bg-amber-500/[0.09] ring-1 ring-amber-400/30 hover:bg-amber-500/[0.14]'
                      : 'bg-white/[0.045] ring-1 ring-white/[0.08] hover:bg-white/[0.08]'
                }`}
              >
                <span
                  className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md ${
                    isUrgent
                      ? 'bg-amber-500/20 text-amber-300'
                      : 'bg-white/[0.07] text-zinc-400'
                  }`}
                >
                  {isUrgent ? (
                    <ShieldAlert className="h-3 w-3" />
                  ) : (
                    <Shield className="h-3 w-3" />
                  )}
                </span>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0 rounded bg-white/[0.08] px-1.5 py-0.5 text-[9.5px] font-medium text-zinc-200">
                        {msg.source}
                      </span>
                      {msg.sender && (
                        <span className="max-w-[78px] truncate text-[10.5px] text-zinc-400">
                          {msg.sender}
                        </span>
                      )}
                      {isUrgent ? (
                        <span className="shrink-0 rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[9.5px] font-medium text-amber-200">
                          {msg.matchedKeyword ? `紧急·${msg.matchedKeyword}` : '紧急透传'}
                        </span>
                      ) : (
                        <span className="shrink-0 rounded-full bg-white/[0.06] px-1.5 py-0.5 text-[9.5px] text-zinc-400">
                          已折叠
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        title="直达来源应用"
                        aria-label="直达来源应用"
                        onClick={(e) => void handleOpenSource(e, msg.source)}
                        className="flex h-4 w-4 cursor-pointer items-center justify-center rounded text-zinc-500 transition hover:bg-white/10 hover:text-zinc-200"
                      >
                        <ExternalLink className="h-3 w-3" />
                      </button>
                      {!msg.read && (
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            isUrgent ? 'bg-amber-400' : 'bg-sky-400'
                          }`}
                        />
                      )}
                      <span className="font-mono-num text-[9.5px] text-zinc-500">
                        {formatElapsed(msg.createdAt)}
                      </span>
                    </div>
                  </div>

                  <p className="mt-1 truncate text-[11.5px] font-medium text-zinc-100">
                    {msg.summary || msg.title}
                  </p>
                  {msg.body && (
                    <p className="mt-0.5 truncate text-[10.5px] text-zinc-400">
                      {msg.body}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
