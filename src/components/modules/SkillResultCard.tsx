import { forwardRef, useEffect, useRef, useState, type PointerEvent } from 'react';
import { motion } from 'framer-motion';
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  Copy,
  CornerDownLeft,
  FileDown,
  GripVertical,
  Loader2,
  Maximize2,
  Minimize2,
  RotateCcw,
  Settings,
  X,
} from 'lucide-react';
import { useSkillStore } from '@/stores/skill-store';
import { useShelfStore } from '@/stores/shelf-store';
import { useMemoStore } from '@/stores/memo-store';
import { useIslandStore } from '@/stores/island-store';
import { copyToClipboard, formatBytes } from '@/lib/format';
import { COMMANDS } from '@contracts/ipc';
import { invokeCommand, openSettingsWindow } from '@/lib/tauri-bridge';
import { SkillIcon } from '@/components/island/SkillIcon';
import { MarkdownContent } from '@/components/common/MarkdownContent';
import {
  POPUP_RESIZE_LIMITS,
  RESIZE_STORAGE_KEYS,
  ResizeHandle,
} from '@/components/common/ResizeHandle';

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
    const upsertMemo = useMemoStore((s) => s.upsertMemo);
    const pushNotification = useIslandStore((s) => s.pushNotification);
    const isIslandExpanded = useIslandStore((s) => s.isExpanded || s.isPinned);
    const resizeHeights = useIslandStore((s) => s.resizeHeights);
    const setResizeHeight = useIslandStore((s) => s.setResizeHeight);

    const [copied, setCopied] = useState(false);
    const [savedMemo, setSavedMemo] = useState(false);
    const [savingMemo, setSavingMemo] = useState(false);
    const [isEnlarged, setIsEnlarged] = useState(false);

    const cardResizeLimits = POPUP_RESIZE_LIMITS.skill_result;
    const cardWidth = isEnlarged ? 660 : 580;
    const cardDefaultBodyHeight = isEnlarged ? 360 : cardResizeLimits.defaultHeight;
    const cardBodyMaxHeight = Math.min(
      cardResizeLimits.maxHeight,
      Math.max(
        cardResizeLimits.minHeight,
        resizeHeights.skill_result ?? cardDefaultBodyHeight,
      ),
    );

    const dragCleanupRef = useRef<(() => void) | null>(null);
    const bodyScrollRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
      return () => {
        dragCleanupRef.current?.();
        dragCleanupRef.current = null;
      };
    }, []);

    // Reset per-run button state whenever a new run begins
    useEffect(() => {
      setSavedMemo(false);
      setCopied(false);
    }, [activeRun?.runId]);

    // If the user explicitly expands the main island while the card is enlarged,
    // revert the result card to standard height so total height stays <= 600px inside the 640px canvas.
    useEffect(() => {
      if (isIslandExpanded && isEnlarged) {
        setIsEnlarged(false);
        onLayoutSync();
      }
    }, [isIslandExpanded, isEnlarged, onLayoutSync]);

    // Keep HitRect synchronized immediately when switching enlarged/default size
    useEffect(() => {
      onLayoutSync();
      const raf = window.requestAnimationFrame(() => onLayoutSync());
      const timer = window.setTimeout(() => onLayoutSync(), 180);
      return () => {
        window.cancelAnimationFrame(raf);
        window.clearTimeout(timer);
      };
    }, [isEnlarged, activeRun?.runId, activeRun?.status, onLayoutSync]);

    // Auto-scroll smoothly while streaming
    useEffect(() => {
      if (activeRun?.status === 'running' && bodyScrollRef.current) {
        bodyScrollRef.current.scrollTop = bodyScrollRef.current.scrollHeight;
      }
    }, [activeRun?.status, activeRun?.streamChunk]);

    if (!activeRun) return null;

    const handleFilePointerDown = (fileId: string, e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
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
          void startNativeDrag([fileId]).then((res) => {
            if (!res.ok) {
              pushNotification({
                id: `drag_err_${Date.now()}`,
                title: '拖出文件失败',
                body: res.error ?? '无法拖出：原文件已移动或缺失',
                tone: 'warn',
                createdAt: Date.now(),
              });
            }
          });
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

    const handleSaveToMemo = async () => {
      if (!displayText || savingMemo) return;
      setSavingMemo(true);
      try {
        const title = skill?.name ? `${skill.name} · 分析结果` : 'Magic Slot 分析结果';
        await upsertMemo({
          title,
          content: displayText,
        });
        setSavedMemo(true);
        pushNotification({
          id: `memo_saved_${Date.now()}`,
          title: '已存入备忘录',
          body: title,
          tone: 'good',
          createdAt: Date.now(),
        });
        window.setTimeout(() => setSavedMemo(false), 2400);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err || '保存失败');
        pushNotification({
          id: `memo_err_${Date.now()}`,
          title: '存入备忘录失败',
          body: msg,
          tone: 'warn',
          createdAt: Date.now(),
        });
      } finally {
        setSavingMemo(false);
      }
    };

    const handleToggleEnlarged = () => {
      const nextEnlarged = !isEnlarged;
      if (nextEnlarged) {
        const island = useIslandStore.getState();
        if (island.isExpanded || island.isPinned) {
          island.setExpanded(false);
        }
      }
      setIsEnlarged(nextEnlarged);
      onLayoutSync();
      window.requestAnimationFrame(() => onLayoutSync());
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
        className={`relative mt-2 overflow-hidden rounded-[22px] p-3.5 transition-[width] duration-200 ease-out ${
          isEnlarged ? 'w-[660px]' : 'w-[580px]'
        } ${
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
            <span className="truncate text-[12.5px] font-semibold text-zinc-100">
              {skill?.name ?? 'Magic Slot'}
            </span>
            <span
              className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-medium ${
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

          <div className="flex shrink-0 items-center gap-1">
            {!isRunning && !isFailed && displayText && (
              <>
                <button
                  type="button"
                  disabled={savingMemo}
                  onClick={() => void handleSaveToMemo()}
                  title="将本次分析标题与正文一键收藏到备忘录"
                  className="flex cursor-pointer items-center gap-1 rounded-lg bg-white/[0.08] px-2 py-1 text-[10.5px] font-medium text-zinc-100 transition hover:bg-white/[0.15] disabled:opacity-50"
                >
                  {savedMemo ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" />
                      <span className="text-emerald-300">已存备忘</span>
                    </>
                  ) : (
                    <>
                      <BookmarkPlus className="h-3 w-3 text-amber-300" />
                      <span>存入备忘录</span>
                    </>
                  )}
                </button>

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
              </>
            )}

            {!isRunning && !isFailed && displayText && skill?.output.allowPasteBack && (
              <button
                type="button"
                onClick={() => void handlePasteBack()}
                className="flex cursor-pointer items-center gap-1 rounded-lg bg-white/[0.08] px-2 py-1 text-[10.5px] font-medium text-zinc-100 transition hover:bg-white/[0.15]"
              >
                <CornerDownLeft className="h-3 w-3" />
                <span>{skill?.output.mode === 'paste_back' ? '再次粘贴' : '贴回原窗口'}</span>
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

            {!isFailed && (
              <button
                type="button"
                onClick={handleToggleEnlarged}
                title={isEnlarged ? '还原标准尺寸' : '放大结果阅读区'}
                className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/10 hover:text-zinc-100"
              >
                {isEnlarged ? (
                  <Minimize2 className="h-3.5 w-3.5" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5" />
                )}
              </button>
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

        {/* Body Content (Safe Markdown Rendering) */}
        {isFailed ? (
          <div className="mt-2.5 rounded-xl bg-amber-500/[0.08] px-3 py-2 text-[11.5px] leading-relaxed text-amber-200/90 ring-1 ring-amber-400/20">
            {activeRun.error || '网络超时或模型调用失败，原文件已保留在暂存架中。'}
          </div>
        ) : (
          <div
            ref={bodyScrollRef}
            className="island-scroll mt-2.5 overflow-y-auto rounded-xl bg-white/[0.035] px-3.5 py-2.5 ring-1 ring-white/[0.07] transition-[max-height] duration-200"
            style={{ maxHeight: `${cardBodyMaxHeight}px` }}
          >
            <MarkdownContent
              content={displayText || '正在等待模型响应...'}
              streaming={isRunning}
            />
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
                draggable={false}
                onPointerDown={(e) => handleFilePointerDown(file.id, e)}
                title="按住拖出到其他应用"
                className="flex cursor-grab select-none items-center gap-1.5 rounded-xl bg-white/[0.07] px-2.5 py-1.5 text-[11px] text-zinc-100 ring-1 ring-white/12 transition hover:bg-white/[0.13] active:cursor-grabbing"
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

        <ResizeHandle
          key={isEnlarged ? 'skill-result-enlarged' : 'skill-result-normal'}
          storageKey={RESIZE_STORAGE_KEYS.skill_result}
          defaultSize={{ width: cardWidth, height: cardDefaultBodyHeight }}
          minHeight={cardResizeLimits.minHeight}
          maxHeight={cardResizeLimits.maxHeight}
          onChange={(size) => {
            setResizeHeight('skill_result', size.height);
            onLayoutSync();
          }}
          className="bottom-2 right-2"
        />
      </motion.div>
    );
  },
);
