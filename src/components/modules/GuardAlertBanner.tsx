import { Check, ExternalLink, Inbox, ShieldAlert } from 'lucide-react';
import { COMMANDS, type GuardMessage } from '@contracts/ipc';
import { invokeCommand } from '@/lib/tauri-bridge';
import { useGuardStore } from '@/stores/guard-store';
import { useIslandStore } from '@/stores/island-store';
import { formatElapsed } from '@/lib/format';

interface GuardAlertBannerProps {
  message: GuardMessage;
}

/**
 * P4 High-Priority AI Notification Guard Alert Banner.
 * Strictly non-focus-stealing (focusable = false) with subtle amber breathing edge.
 */
export function GuardAlertBanner({ message }: GuardAlertBannerProps) {
  const dismissUrgentAlert = useGuardStore((s) => s.dismissUrgentAlert);
  const setExpanded = useIslandStore((s) => s.setExpanded);

  const handleOpenInbox = () => {
    dismissUrgentAlert(false);
    setExpanded(true, 'inbox');
  };

  const handleOpenSource = async () => {
    try {
      const opened = await invokeCommand(COMMANDS.GUARD_OPEN_SOURCE, {
        source: message.source,
      });
      if (opened) {
        dismissUrgentAlert(false);
        return;
      }
    } catch {
      // Fall back to the inbox when the source app cannot be focused.
    }
    setExpanded(true, 'inbox');
  };

  return (
    <div className="flex h-full w-full flex-col justify-between px-4 py-3 text-zinc-100">
      {/* Top Row: Shield + Source/Sender + Matched Keyword Pill */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/40">
            <ShieldAlert className="h-3.5 w-3.5" />
          </span>

          <span className="rounded-md bg-white/[0.08] px-1.5 py-0.5 text-[10px] font-medium text-zinc-200">
            {message.source}
          </span>

          {message.sender && (
            <span className="max-w-[110px] truncate text-[11px] font-medium text-zinc-300">
              {message.sender}
            </span>
          )}

          {message.matchedKeyword && (
            <span className="inline-flex shrink-0 items-center rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-200 ring-1 ring-amber-400/40">
              命中：{message.matchedKeyword}
            </span>
          )}
        </div>

        <span className="font-mono-num shrink-0 text-[10px] text-amber-200/70">
          P4 紧急透传 · {formatElapsed(message.createdAt)}
        </span>
      </div>

      {/* Middle Row: Summary + Original Body (max two lines) */}
      <div className="my-1.5 min-w-0">
        <p className="truncate text-[13px] font-semibold tracking-[-0.01em] text-zinc-50">
          {message.summary || message.title}
        </p>
        {message.body && (
          <p className="mt-0.5 truncate text-[11px] text-zinc-300/90">
            {message.body}
          </p>
        )}
      </div>

      {/* Bottom Row: Dismiss Read, Open Inbox & Direct Source */}
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => dismissUrgentAlert(true)}
          className="flex cursor-pointer items-center gap-1 rounded-xl bg-white/[0.08] px-3 py-1 text-[11px] font-medium text-zinc-200 ring-1 ring-white/12 transition hover:bg-white/[0.15]"
        >
          <Check className="h-3 w-3" />
          <span>已读收起</span>
        </button>

        <button
          type="button"
          onClick={handleOpenInbox}
          className="flex cursor-pointer items-center gap-1 rounded-xl bg-amber-500/20 px-3 py-1 text-[11px] font-medium text-amber-100 ring-1 ring-amber-400/40 transition hover:bg-amber-500/30"
        >
          <Inbox className="h-3 w-3" />
          <span>查看信箱</span>
        </button>

        <button
          type="button"
          onClick={() => void handleOpenSource()}
          className="flex cursor-pointer items-center gap-1 rounded-xl bg-amber-400 px-3 py-1 text-[11px] font-semibold text-zinc-950 transition hover:bg-amber-300"
        >
          <ExternalLink className="h-3 w-3" />
          <span>直达 {message.source}</span>
        </button>
      </div>
    </div>
  );
}
