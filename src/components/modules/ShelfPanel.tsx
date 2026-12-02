import { useEffect, useRef, useState, type DragEvent, type PointerEvent } from 'react';
import {
  Archive,
  Check,
  ClipboardPaste,
  File,
  FileImage,
  FileText,
  GripVertical,
  Link2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { ShelfItem } from '@contracts/ipc';
import { useShelfStore } from '@/stores/shelf-store';
import { useSkillStore } from '@/stores/skill-store';
import { useIslandStore } from '@/stores/island-store';
import { formatBytes, matchMime, readFromClipboard } from '@/lib/format';
import { SkillIcon } from '@/components/island/SkillIcon';

function ItemGlyph({ item }: { item: ShelfItem }) {
  if (item.thumbBase64) {
    return (
      <img
        src={item.thumbBase64}
        alt={item.name}
        className="h-8 w-8 shrink-0 rounded-lg object-cover ring-1 ring-white/12"
        draggable={false}
      />
    );
  }
  const baseCls =
    'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] ring-1 ring-white/[0.08]';
  switch (item.kind) {
    case 'image':
      return (
        <div className={baseCls}>
          <FileImage className="h-4 w-4 text-sky-300" />
        </div>
      );
    case 'url':
      return (
        <div className={baseCls}>
          <Link2 className="h-4 w-4 text-emerald-300" />
        </div>
      );
    case 'text':
      return (
        <div className={baseCls}>
          <FileText className="h-4 w-4 text-amber-200" />
        </div>
      );
    default:
      return (
        <div className={baseCls}>
          <File className="h-4 w-4 text-zinc-300" />
        </div>
      );
  }
}

export function ShelfPanel() {
  const items = useShelfStore((s) => s.items);
  const selectedIds = useShelfStore((s) => s.selectedIds);
  const busy = useShelfStore((s) => s.busy);
  const addItems = useShelfStore((s) => s.addItems);
  const removeItem = useShelfStore((s) => s.removeItem);
  const clearAll = useShelfStore((s) => s.clearAll);
  const toggleSelect = useShelfStore((s) => s.toggleSelect);
  const packSelectedZip = useShelfStore((s) => s.packSelectedZip);
  const startNativeDrag = useShelfStore((s) => s.startNativeDrag);

  const skills = useSkillStore((s) => s.skills);
  const executeSkill = useSkillStore((s) => s.executeSkill);
  const pushNotification = useIslandStore((s) => s.pushNotification);

  const [magicTargetItem, setMagicTargetItem] = useState<ShelfItem | null>(null);
  const [isHtmlDropOver, setIsHtmlDropOver] = useState(false);

  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const handlePasteClipboard = async () => {
    const text = await readFromClipboard();
    if (!text || !text.trim()) {
      pushNotification({
        id: `clip_empty_${Date.now()}`,
        title: '剪贴板为空',
        body: '复制文本或链接后再点击粘贴入架',
        tone: 'warn',
        createdAt: Date.now(),
      });
      return;
    }
    const added = await addItems({ text: text.trim() });
    if (added.length > 0) {
      pushNotification({
        id: `clip_ok_${Date.now()}`,
        title: '已收纳剪贴板内容',
        body: added[0].name,
        tone: 'good',
        createdAt: Date.now(),
      });
    }
  };

  const handlePackZip = async () => {
    const zip = await packSelectedZip();
    if (zip) {
      pushNotification({
        id: `zip_ok_${Date.now()}`,
        title: '已打包为 ZIP 成品',
        body: `${zip.name} (${formatBytes(zip.sizeBytes)})`,
        tone: 'good',
        createdAt: Date.now(),
      });
    }
  };

  const handlePointerDownDrag = (item: ShelfItem, e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || item.missing) return;
    e.preventDefault();
    dragCleanupRef.current?.();
    const startX = e.clientX;
    const startY = e.clientY;
    const ids =
      selectedIds.includes(item.id) && selectedIds.length > 1
        ? selectedIds
        : [item.id];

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
        void startNativeDrag(ids).then((res) => {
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

  // Browser-friendly HTML5 drag & drop fallback
  const handleHtmlDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsHtmlDropOver(false);
    const files = Array.from(e.dataTransfer.files);
    const plainText = e.dataTransfer.getData('text/plain');
    if (files.length > 0) {
      void addItems({ paths: files.map((f) => f.name) });
    } else if (plainText.trim()) {
      void addItems({ text: plainText.trim() });
    }
  };

  const matchedSkills = magicTargetItem
    ? skills.filter((s) => matchMime(magicTargetItem.mimeType, s.acceptMime))
    : [];
  const candidateSkills =
    matchedSkills.length > 0 ? matchedSkills.slice(0, 4) : skills.slice(0, 4);

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setIsHtmlDropOver(true);
      }}
      onDragLeave={() => setIsHtmlDropOver(false)}
      onDrop={handleHtmlDrop}
      className={`relative flex h-full w-full flex-col px-4 pb-3 pt-2 transition-colors ${
        isHtmlDropOver ? 'bg-white/[0.04]' : ''
      }`}
    >
      {/* Toolbar */}
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-medium text-zinc-400">
            已暂存 <span className="font-mono-num text-zinc-200">{items.length}</span> 项
          </span>
          {selectedIds.length > 0 && (
            <span className="rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
              已选 {selectedIds.length}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handlePasteClipboard()}
            className="flex cursor-pointer items-center gap-1 rounded-lg bg-white/[0.06] px-2 py-1 text-[10.5px] font-medium text-zinc-200 ring-1 ring-white/[0.07] transition hover:bg-white/[0.12]"
          >
            <ClipboardPaste className="h-3 w-3 text-zinc-300" />
            <span>粘贴入架</span>
          </button>

          {items.length > 0 && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handlePackZip()}
                className="flex cursor-pointer items-center gap-1 rounded-lg bg-white/[0.06] px-2 py-1 text-[10.5px] font-medium text-zinc-200 ring-1 ring-white/[0.07] transition hover:bg-white/[0.12] disabled:opacity-40"
              >
                <Archive className="h-3 w-3 text-zinc-300" />
                <span>{selectedIds.length > 0 ? '打包已选' : '打包 ZIP'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMagicTargetItem(null);
                  void clearAll();
                }}
                title="清空暂存架"
                className="flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[10.5px] text-zinc-400 transition hover:bg-red-500/15 hover:text-red-300"
              >
                <Trash2 className="h-3 w-3" />
                <span>清空</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Inline Magic Slot Quick Skill Picker when user clicks Sparkles on an item */}
      {magicTargetItem && (
        <div className="mb-2 flex items-center justify-between gap-2 rounded-xl bg-white/[0.055] px-2.5 py-1.5 ring-1 ring-white/12">
          <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-300" />
            <span className="max-w-[92px] truncate text-[10.5px] text-zinc-300">
              {magicTargetItem.name}
            </span>
            <span className="text-zinc-600">→</span>
            {candidateSkills.map((skill) => (
              <button
                key={skill.id}
                type="button"
                onClick={() => {
                  const target = magicTargetItem;
                  setMagicTargetItem(null);
                  void executeSkill(skill.id, [target]);
                }}
                className="flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-zinc-900/90 px-2 py-1 text-[10.5px] font-medium text-zinc-100 ring-1 ring-white/10 transition hover:bg-white/15"
              >
                <SkillIcon name={skill.icon} className="h-3 w-3 text-sky-300" />
                <span>{skill.name}</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setMagicTargetItem(null)}
            className="shrink-0 cursor-pointer rounded-md p-0.5 text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Items Grid or Empty State */}
      {items.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 text-center">
          <p className="text-[12px] font-medium text-zinc-300">
            AirShelf 跨软件文件暂存架空闲中
          </p>
          <p className="mt-1 text-[11px] text-zinc-500">
            拖着任意文件、图片或文本靠近屏幕顶部自动张开收纳，或点击上方「粘贴入架」
          </p>
        </div>
      ) : (
        <div className="island-scroll grid flex-1 grid-cols-2 content-start gap-2 overflow-y-auto pr-0.5">
          {items.map((item) => {
            const isSelected = selectedIds.includes(item.id);
            const isMagicFocused = magicTargetItem?.id === item.id;
            return (
              <div
                key={item.id}
                draggable={false}
                onPointerDown={(e) => handlePointerDownDrag(item, e)}
                className={`group relative flex select-none items-center gap-2 rounded-xl px-2.5 py-2 transition ${
                  item.missing
                    ? 'bg-white/[0.02] opacity-50 ring-1 ring-white/[0.05]'
                    : isSelected
                      ? 'bg-sky-500/[0.12] ring-1 ring-sky-400/40'
                      : isMagicFocused
                        ? 'bg-white/[0.09] ring-1 ring-white/25'
                        : 'bg-white/[0.04] ring-1 ring-white/[0.07] hover:bg-white/[0.075]'
                }`}
              >
                {/* Select checkbox */}
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => toggleSelect(item.id)}
                  title="多选用于打包 ZIP"
                  className={`flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-[5px] border transition ${
                    isSelected
                      ? 'border-sky-400 bg-sky-400 text-zinc-950'
                      : 'border-white/20 bg-transparent text-transparent hover:border-white/40'
                  }`}
                >
                  <Check className="h-2.5 w-2.5 stroke-[3]" />
                </button>

                <ItemGlyph item={item} />

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1">
                    <span className="truncate text-[11.5px] font-medium text-zinc-100">
                      {item.name}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-zinc-500">
                    <span className="font-mono-num">{formatBytes(item.sizeBytes)}</span>
                    {item.missing ? (
                      <span className="text-amber-400">原文件已失效</span>
                    ) : (
                      <span className="truncate text-zinc-500">按住拖出</span>
                    )}
                  </div>
                </div>

                {/* Quick actions: Magic Slot / Drag handle / Remove */}
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  className="flex shrink-0 items-center gap-0.5"
                >
                  {!item.missing && (
                    <button
                      type="button"
                      onClick={() =>
                        setMagicTargetItem((cur) => (cur?.id === item.id ? null : item))
                      }
                      title="送入 Magic Slot AI 处理"
                      className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/10 hover:text-sky-300"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                    </button>
                  )}

                  {!item.missing && (
                    <span
                      role="button"
                      tabIndex={-1}
                      draggable={false}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        handlePointerDownDrag(item, e);
                      }}
                      title="按住拖动到其他应用"
                      className="flex h-6 w-6 cursor-grab select-none items-center justify-center rounded-lg text-zinc-500 transition hover:bg-white/10 hover:text-zinc-200 active:cursor-grabbing"
                    >
                      <GripVertical className="h-3.5 w-3.5" />
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      if (magicTargetItem?.id === item.id) setMagicTargetItem(null);
                      void removeItem(item.id);
                    }}
                    title="移除"
                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-500 transition hover:bg-red-500/15 hover:text-red-300"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
