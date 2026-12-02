import { useEffect, useState } from 'react';
import { Check, ShieldAlert, X } from 'lucide-react';
import type { ApprovalRequest, ApprovalRisk } from '@contracts/ipc';
import { useAgentStore } from '@/stores/agent-store';

interface ApprovalModalViewProps {
  request: ApprovalRequest;
  queueLength: number;
}

function riskBadge(risk: ApprovalRisk): { label: string; cls: string } {
  switch (risk) {
    case 'high':
      return {
        label: '高危权限',
        cls: 'bg-red-500/20 text-red-200 ring-red-400/45',
      };
    case 'medium':
      return {
        label: '中度风险',
        cls: 'bg-amber-500/20 text-amber-200 ring-amber-400/40',
      };
    default:
      return {
        label: '常规确认',
        cls: 'bg-zinc-500/20 text-zinc-200 ring-zinc-400/35',
      };
  }
}

export function ApprovalModalView({ request, queueLength }: ApprovalModalViewProps) {
  const respondApproval = useAgentStore((s) => s.respondApproval);
  const expireApproval = useAgentStore((s) => s.expireApproval);
  const respondingId = useAgentStore((s) => s.respondingId);

  const totalSec = Math.max(1, request.timeoutSec || 120);
  const [remainingSec, setRemainingSec] = useState<number>(() => {
    const elapsed = Math.floor((Date.now() - request.createdAt) / 1000);
    return Math.max(0, totalSec - Math.max(0, elapsed));
  });

  const isBusy = respondingId === request.requestId;

  // Countdown ticker
  useEffect(() => {
    const update = () => {
      const elapsed = Math.floor((Date.now() - request.createdAt) / 1000);
      const next = Math.max(0, totalSec - Math.max(0, elapsed));
      setRemainingSec(next);
      if (next <= 0) {
        expireApproval(request.requestId);
      }
    };
    update();
    const timer = window.setInterval(update, 500);
    return () => window.clearInterval(timer);
  }, [request.requestId, request.createdAt, totalSec, expireApproval]);

  // Keyboard shortcuts: Esc = deny, Enter = approve
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        void respondApproval(request.requestId, 'deny');
      } else if (e.key === 'Enter') {
        e.preventDefault();
        void respondApproval(request.requestId, 'approve');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [request.requestId, respondApproval]);

  const badge = riskBadge(request.risk);
  const ratio = Math.max(0, Math.min(1, remainingSec / totalSec));

  return (
    <div className="flex h-full w-full flex-col justify-between p-4">
      {/* Top Row: Source, Risk Badge, Countdown */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-red-500/20 text-red-300 ring-1 ring-red-400/35">
              <ShieldAlert className="h-3.5 w-3.5" />
            </span>
            <span className="rounded-md bg-white/[0.08] px-1.5 py-0.5 font-mono-num text-[10px] font-medium uppercase tracking-wide text-zinc-200">
              {request.source}
            </span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${badge.cls}`}
            >
              {badge.label}
            </span>
            {queueLength > 1 && (
              <span className="font-mono-num rounded-full bg-white/[0.07] px-1.5 py-0.5 text-[10px] text-zinc-300">
                1 / {queueLength}
              </span>
            )}
          </div>

          <span className="font-mono-num text-[11px] font-medium text-red-200/90">
            {remainingSec}s 后自动拒绝
          </span>
        </div>

        {/* Countdown Progress Bar */}
        <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/[0.08]">
          <div
            className="h-full rounded-full bg-red-400 transition-[width] duration-500 ease-linear"
            style={{ width: `${ratio * 100}%` }}
          />
        </div>
      </div>

      {/* Middle Row: Action Title & Payload Preview */}
      <div className="my-2.5 space-y-1.5">
        <h3 className="truncate text-[14px] font-semibold tracking-[-0.01em] text-zinc-50">
          {request.actionTitle}
        </h3>
        <pre className="island-scroll max-h-[60px] overflow-y-auto rounded-xl bg-black/55 px-3 py-2 font-mono-num text-[11px] leading-relaxed text-zinc-300 ring-1 ring-white/[0.08] whitespace-pre-wrap break-all">
          {request.payloadPreview}
        </pre>
      </div>

      {/* Bottom Row: Deny (Esc) & Approve (Enter) */}
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void respondApproval(request.requestId, 'deny')}
          className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-white/[0.08] px-3.5 py-1.5 text-[12px] font-medium text-zinc-200 ring-1 ring-white/12 transition hover:bg-white/[0.15] active:scale-96 disabled:opacity-50"
        >
          <X className="h-3.5 w-3.5" />
          <span>拒绝</span>
          <kbd className="rounded bg-black/40 px-1 py-0.5 font-mono-num text-[9.5px] text-zinc-400">
            Esc
          </kbd>
        </button>

        <button
          type="button"
          disabled={isBusy}
          onClick={() => void respondApproval(request.requestId, 'approve')}
          className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-red-500 px-4 py-1.5 text-[12px] font-semibold text-white shadow-[0_4px_16px_rgba(239,68,68,0.35)] transition hover:bg-red-400 active:scale-96 disabled:opacity-50"
        >
          <Check className="h-3.5 w-3.5 stroke-[2.5]" />
          <span>批准执行</span>
          <kbd className="rounded bg-red-950/45 px-1 py-0.5 font-mono-num text-[9.5px] text-red-100">
            Enter
          </kbd>
        </button>
      </div>
    </div>
  );
}
