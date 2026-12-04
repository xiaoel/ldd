import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Check,
  Clipboard,
  Copy,
  CornerDownLeft,
  Loader2,
  Send,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import { COMMANDS } from '@contracts/ipc';
import { useQuickAskStore } from '@/stores/quick-ask-store';
import { useIslandStore } from '@/stores/island-store';
import { getLatestClipboardItem, useClipboardStore } from '@/stores/clipboard-store';
import { copyToClipboard } from '@/lib/format';
import { invokeCommand, openSettingsWindow } from '@/lib/tauri-bridge';
import {
  POPUP_RESIZE_LIMITS,
  RESIZE_STORAGE_KEYS,
  ResizeHandle,
} from '@/components/common/ResizeHandle';

export function QuickAskView() {
  const prompt = useQuickAskStore((s) => s.prompt);
  const includeClipboard = useQuickAskStore((s) => s.includeClipboard);
  const clipboardTextOverride = useQuickAskStore((s) => s.clipboardTextOverride);
  const status = useQuickAskStore((s) => s.status);
  const outputText = useQuickAskStore((s) => s.outputText);
  const error = useQuickAskStore((s) => s.error);

  const setPrompt = useQuickAskStore((s) => s.setPrompt);
  const setIncludeClipboard = useQuickAskStore((s) => s.setIncludeClipboard);
  const execute = useQuickAskStore((s) => s.execute);
  const pasteBack = useQuickAskStore((s) => s.pasteBack);
  const closeQuickAsk = useQuickAskStore((s) => s.closeQuickAsk);
  const setResizeHeight = useIslandStore((s) => s.setResizeHeight);

  const quickAskLimits = POPUP_RESIZE_LIMITS.quick_ask;

  const clipboardItems = useClipboardStore((s) => s.items);
  const latestClip = getLatestClipboardItem(clipboardItems);
  const clipPreview = clipboardTextOverride ?? latestClip?.preview ?? '';

  const inputRef = useRef<HTMLInputElement | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const [copied, setCopied] = useState(false);

  // Await OS window activation via SET_ISLAND_FOCUSABLE before focusing input (eliminates 30ms race)
  useEffect(() => {
    let cancelled = false;
    let rafId: number | null = null;

    const activateAndFocus = async () => {
      try {
        await invokeCommand(COMMANDS.SET_ISLAND_FOCUSABLE, { focusable: true });
      } catch {
        // Ignore in browser preview
      }
      if (cancelled) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (!cancelled) {
          inputRef.current?.focus();
          inputRef.current?.select();
        }
      });
    };

    void activateAndFocus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeQuickAsk();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      cancelled = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', onKeyDown);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, [closeQuickAsk]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || status === 'running') return;
    void execute();
  };

  const handleCopy = async () => {
    if (!outputText) return;
    const ok = await copyToClipboard(outputText);
    if (ok) {
      setCopied(true);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopied(false);
      }, 1800);
    }
  };

  const hasResultArea = status !== 'idle' || Boolean(outputText) || Boolean(error);
  const isApiKeyMissing =
    status === 'failed' && Boolean(error && /key|api|配置|未设置/i.test(error));

  return (
    <div className="flex h-full w-full flex-col overflow-hidden p-3">
      {/* Top Single-Line Prompt Bar */}
      <form onSubmit={handleSubmit} className="flex items-center gap-2">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-white/[0.07] ring-1 ring-white/10">
          {status === 'running' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-300" />
          ) : (
            <Sparkles className="h-3.5 w-3.5 text-sky-300" />
          )}
        </span>

        <input
          ref={inputRef}
          type="text"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="输入 AI 闪念指令，Enter 发送，Esc 关闭归还焦点..."
          className="flex-1 bg-transparent text-[13px] font-medium text-zinc-50 placeholder-zinc-500 focus:outline-none select-text"
        />

        <button
          type="submit"
          disabled={!prompt.trim() || status === 'running'}
          className="flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-xl bg-zinc-100 px-3 text-[11.5px] font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-35"
        >
          <Send className="h-3 w-3" />
          <span>发送</span>
        </button>

        <button
          type="button"
          onClick={closeQuickAsk}
          title="关闭 (Esc)"
          className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-xl text-zinc-400 transition hover:bg-white/10 hover:text-zinc-100"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </form>

      {/* Clipboard Context Toggle Strip */}
      <div className="mt-2 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setIncludeClipboard(!includeClipboard)}
          className={`flex min-w-0 max-w-[430px] cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10.5px] ring-1 transition ${
            includeClipboard
              ? 'bg-sky-500/12 text-sky-200 ring-sky-400/30 hover:bg-sky-500/20'
              : 'bg-white/[0.04] text-zinc-400 ring-white/[0.08] hover:bg-white/[0.08]'
          }`}
        >
          <Clipboard className="h-3 w-3 shrink-0" />
          <span className="shrink-0 font-medium">
            {includeClipboard ? '附带最新剪贴板' : '未附带剪贴板'}
          </span>
          {includeClipboard && clipPreview && (
            <span className="truncate text-[10px] text-sky-200/75">
              · {clipPreview}
            </span>
          )}
        </button>

        <span className="font-mono-num shrink-0 text-[10px] text-zinc-500">
          Enter 发送 · Esc 关闭
        </span>
      </div>

      {/* Streaming Answer / Error Expansion Area */}
      {hasResultArea && (
        <div className="relative mt-2.5 flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl bg-white/[0.035] ring-1 ring-white/[0.08]">
          {status === 'failed' ? (
            <div className="flex flex-1 items-center justify-between gap-3 px-3.5 py-2.5 text-[11.5px] text-amber-200">
              <span className="line-clamp-2 flex-1 leading-relaxed">
                {error || 'AI 闪念调用失败，请检查模型配置或网络。'}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                {isApiKeyMissing && (
                  <button
                    type="button"
                    onClick={() => void openSettingsWindow()}
                    className="flex cursor-pointer items-center gap-1 rounded-lg bg-white/[0.1] px-2.5 py-1 text-[11px] font-medium text-zinc-100 ring-1 ring-white/15 hover:bg-white/[0.16]"
                  >
                    <Settings className="h-3 w-3" />
                    <span>去设置</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void execute()}
                  className="cursor-pointer rounded-lg bg-amber-400/20 px-2.5 py-1 text-[11px] font-medium text-amber-100 ring-1 ring-amber-400/35 hover:bg-amber-400/30"
                >
                  重试
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="island-scroll flex-1 overflow-y-auto px-3.5 py-2.5 text-[12px] leading-[1.6] text-zinc-100 whitespace-pre-wrap select-text">
                {outputText || '正在思考中...'}
                {status === 'running' && (
                  <span className="ml-1 inline-block h-3 w-1.5 animate-pulse rounded-[1px] bg-sky-300 align-middle" />
                )}
              </div>

              {status === 'completed' && outputText && (
                <div className="flex shrink-0 items-center justify-end gap-1.5 border-t border-white/[0.06] bg-black/25 px-3 py-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopy()}
                    className="flex cursor-pointer items-center gap-1 rounded-lg bg-white/[0.07] px-2.5 py-1 text-[11px] font-medium text-zinc-200 ring-1 ring-white/[0.08] transition hover:bg-white/[0.14]"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-400" />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>复制</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => void pasteBack()}
                    className="flex cursor-pointer items-center gap-1 rounded-lg bg-zinc-100 px-3 py-1 text-[11px] font-semibold text-zinc-950 transition hover:bg-white active:scale-96"
                  >
                    <CornerDownLeft className="h-3 w-3" />
                    <span>直接贴回原光标</span>
                  </button>
                </div>
              )}
            </>
          )}
          <ResizeHandle
            storageKey={RESIZE_STORAGE_KEYS.quick_ask}
            defaultSize={{ width: 580, height: quickAskLimits.defaultHeight }}
            minHeight={quickAskLimits.minHeight}
            maxHeight={quickAskLimits.maxHeight}
            onChange={(size) => setResizeHeight('quick_ask', size.height)}
            className="bottom-1.5 right-2"
          />
        </div>
      )}
    </div>
  );
}
