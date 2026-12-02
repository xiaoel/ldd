import { forwardRef, useEffect, useRef, useState, type PointerEvent } from 'react';
import { motion } from 'framer-motion';
import {
  AlertTriangle,
  Check,
  Copy,
  CornerDownLeft,
  FileDown,
  GripVertical,
  Loader2,
  RotateCcw,
  Settings,
  X,
} from 'lucide-react';
import { useSkillStore } from '@/stores/skill-store';
import { useShelfStore } from '@/stores/shelf-store';
import { copyToClipboard, formatBytes } from '@/lib/format';
import { COMMANDS } from '@contracts/ipc';
import { invokeCommand, openSettingsWindow } from '@/lib/tauri-bridge';
import { SkillIcon } from '@/components/island/SkillIcon';

interface SkillResultCardProps {
  onLayoutSync: () => void;
}

const SPRING = { type: 'spring' as const, stiffness: 420, damping: 32, mass: 0.85 };

export const SkillResultCard = forwardRef<HTMLDivElement, SkillResultCardProps>(
  function SkillResultCard({ onLayoutSync }, ref) {
    const activeRun = useSkillStore((s) => s.activeRun);
    const skills = useSkillStore((s) => s.skills);
    const retryLastSkill = useSkillStore((s) => s.retryLastSkill);
    const dismissResult = useSkillStore((s) => s.dismissResult);
    const pasteBackNotice = useSkillStore((s) => s.pasteBackNotice);
    const setPasteBackNotice = useSkillStore((s) => s.setPasteBackNotice);
    const startNativeDrag = useShelfStore((s) => s.startNativeDrag);

    const [copied, setCopied] = useState(false);
    const dragCleanupRef = useRef<(() => void) | null>(null);

    useEffect(() => {
      return () => {
        dragCleanupRef.current?.();
        dragCleanupRef.current = null;
      };
    }, []);

    if (!activeRun) return null;

    const handleFilePointerDown = (fileId: string, e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      dragCleanupRef.current?.();
      const startX = e.clientX;
      const startY = e.clientY;

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        if (dragCleanupRef.current === cleanup) {
          dragCleanupRef.current = null;
        }
      };

      const onMove = (ev: globalThis.PointerEvent) => {
        if ((ev.buttons & 1) === 0) {
          cleanup();
          return;
        }
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 6) {
          cleanup();
          void startNativeDrag([fileId]);
        }
      };

      dragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
    };

    const skill = skills.find((s) => s.id === activeRun.skillId);
    const displayText = activeRun.outputText || activeRun.streamChunk || '';
    const isRunning = activeRun.status === 'running';
    const isFailed = activeRun.status === 'failed';
    const isApiKeyMissing =
      isFailed && Boolean(activeRun.error && /key|api|配置|未设置/i.test(activeRun.error));
    const pasteNotice =
      pasteBackNotice && pasteBackNotice.runId === activeRun.runId ? pasteBackNotice : null;
    const showFileShelfFailure =
      activeRun.status === 'completed' &&
      skill?.output.mode === 'file_shelf' &&
      (!activeRun.outputFiles || activeRun.outputFiles.length === 0);

    const handleCopy = async () => {
      if (!displayText) return;
      const ok = await copyToClipboard(displayText);
      if (ok) {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      }
    };

    const handlePasteBack = async () => {
      if (!displayText) return;
      try {
        await invokeCommand(COMMANDS.QUICK_ASK_PASTE_BACK, {
          text: displayText,
          expectedWindowId: activeRun.pasteTargetWindowId,
        });
        setPasteBackNotice(null);
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : typeof err === 'string' && err.trim()
              ? err
              : '已复制到剪贴板，请手动 Ctrl+V';
        setPasteBackNotice({ runId: activeRun.runId, message });
      }
    };

    return (
      <motion.div
        ref={ref}
        initial={{ opacity: 0, y: -12, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: -10, scale: 0.96 }}
        transition={SPRING}
        onUpdate={onLayoutSync}
        onAnimationComplete={onLayoutSync}
        className={`relative mt-2 w-[520px] overflow-hidden rounded-[22px] p-3 ${
          isFailed
            ? 'island-shell ring-1 ring-amber-400/40'
            : 'island-shell'
        }`}
      >
        {isRunning && <div className="skill-shimmer-ring" />}

        {/* Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-white/[0.07] ring-1 ring-white/10">
              {isRunning ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-300" />
              ) : isFailed ? (
                <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
              ) : (
                <SkillIcon name={skill?.icon ?? 'sparkles'} className="h-3.5 w-3.5 text-emerald-300" />
              )}
            </span>
            <span className="truncate text-[12px] font-semibold text-zinc-100">
              {skill?.name ?? 'Magic Slot'}
            </span>
            <span
              className={`rounded-full px-1.5 py-0.5 text-[9.5px] font-medium ${
                isRunning
                  ? 'bg-sky-500/15 text-sky-300'
                  : isFailed
                    ? 'bg-amber-500/15 text-amber-300'
                    : 'bg-emerald-500/15 text-emerald-300'
              }`}
            >
              {isRunning ? '流式生成中' : isFailed ? '执行中断' : '成品就绪'}
            </span>
          </div>

          <div className="flex items-center gap-1">
            {!isRunning && !isFailed && displayText && (
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="flex cursor-pointer items-center gap-1 rounded-lg bg-white/[0.08] px-2 py-1 text-[10.5px] font-medium text-zinc-100 transition hover:bg-white/[0.15]"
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
            )}

            {!isRunning && !isFailed && displayText && skill?.output.allowPasteBack && (
              <button
                type="button"
                onClick={() => void handlePasteBack()}
                className="flex cursor-pointer items-center gap-1 rounded-lg bg-white/[0.08] px-2 py-1 text-[10.5px] font-medium text-zinc-100 transition hover:bg-white/[0.15]"
              >
                <CornerDownLeft className="h-3 w-3" />
                <span>{skill?.output.mode === 'paste_back' ? '再次粘贴' : '粘贴回原窗口'}</span>
              </button>
            )}

            {isFailed && (
              <>
                {isApiKeyMissing && (
                  <button
                    type="button"
                    onClick={() => void openSettingsWindow()}
                    className="flex cursor-pointer items-center gap-1 rounded-lg bg-white/[0.09] px-2 py-1 text-[10.5px] font-medium text-zinc-100 transition hover:bg-white/[0.16]"
                  >
                    <Settings className="h-3 w-3" />
                    <span>去配置 API</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void retryLastSkill()}
                  className="flex cursor-pointer items-center gap-1 rounded-lg bg-amber-400/15 px-2 py-1 text-[10.5px] font-medium text-amber-200 ring-1 ring-amber-400/30 transition hover:bg-amber-400/25"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>重试</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={dismissResult}
              title="收起结果卡"
              className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/10 hover:text-zinc-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Body Content */}
        {isFailed ? (
          <div className="mt-2 rounded-xl bg-amber-500/[0.08] px-3 py-2 text-[11.5px] leading-relaxed text-amber-200/90 ring-1 ring-amber-400/20">
            {activeRun.error || '网络超时或模型调用失败，原文件已保留在暂存架中。'}
          </div>
        ) : (
          <div className="island-scroll mt-2 max-h-[82px] overflow-y-auto rounded-xl bg-white/[0.035] px-3 py-2 text-[11.5px] leading-relaxed text-zinc-200 ring-1 ring-white/[0.06] whitespace-pre-wrap select-text">
            {displayText || '正在等待模型响应...'}
            {isRunning && (
              <span className="ml-0.5 inline-block h-3 w-1.5 animate-pulse rounded-[1px] bg-sky-300 align-middle" />
            )}
          </div>
        )}

        {/* Paste-back failure notice (surface the backend's guidance text) */}
        {pasteNotice && (
          <div className="mt-2 flex items-start gap-1.5 rounded-xl bg-amber-500/[0.08] px-3 py-1.5 text-[11px] leading-relaxed text-amber-200/90 ring-1 ring-amber-400/20">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
            <span>{pasteNotice.message}</span>
          </div>
        )}

        {/* file_shelf completed without artifacts */}
        {showFileShelfFailure && (
          <div className="mt-2 flex items-start gap-1.5 rounded-xl bg-amber-500/[0.08] px-3 py-1.5 text-[11px] leading-relaxed text-amber-200/90 ring-1 ring-amber-400/20">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
            <span>文件生成失败，结果已保留在卡片</span>
          </div>
        )}

        {/* Output Artifact Files (press & drag >6px directly out of the island) */}
        {activeRun.outputFiles && activeRun.outputFiles.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {activeRun.outputFiles.map((file) => (
              <div
                key={file.id}
                role="button"
                tabIndex={0}
                onPointerDown={(e) => handleFilePointerDown(file.id, e)}
                title="按住拖出到其他应用"
                className="flex cursor-grab items-center gap-1.5 rounded-xl bg-white/[0.07] px-2.5 py-1.5 text-[11px] text-zinc-100 ring-1 ring-white/12 transition hover:bg-white/[0.13] active:cursor-grabbing"
              >
                <FileDown className="h-3.5 w-3.5 text-emerald-300" />
                <span className="max-w-[200px] truncate font-medium">{file.name}</span>
                <span className="font-mono-num text-[10px] text-zinc-400">
                  {formatBytes(file.sizeBytes)}
                </span>
                <GripVertical className="h-3 w-3 text-zinc-400" />
              </div>
            ))}
          </div>
        )}
      </motion.div>
    );
  },
);
