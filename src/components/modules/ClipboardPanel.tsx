import { useEffect, useRef } from 'react';
import {
  Clipboard,
  Link2,
  Pin,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { COMMANDS, type ClipboardItem } from '@contracts/ipc';
import { useClipboardStore } from '@/stores/clipboard-store';
import { useIslandStore } from '@/stores/island-store';
import { useQuickAskStore } from '@/stores/quick-ask-store';
import { invokeCommand } from '@/lib/tauri-bridge';
import { formatElapsed } from '@/lib/format';

function ClipboardKindBadge({ item }: { item: ClipboardItem }) {
  if (item.kind === 'color') {
    const swatch = item.preview.trim();
    return (
      <span
        className="h-6 w-6 shrink-0 rounded-lg ring-1 ring-white/25 shadow-inner"
        style={{ backgroundColor: swatch }}
        title={swatch}
      />
    );
  }
  if (item.kind === 'url') {
    return (
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-sky-500/12 text-sky-300 ring-1 ring-sky-400/20">
        <Link2 className="h-3.5 w-3.5" />
      </span>
    );
  }
  return (
    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-zinc-300 ring-1 ring-white/[0.08]">
      <Clipboard className="h-3.5 w-3.5" />
    </span>
  );
}

export function ClipboardPanel() {
  const items = useClipboardStore((s) => s.items);
  const query = useClipboardStore((s) => s.query);
  const loadItems = useClipboardStore((s) => s.loadItems);
  const setQuery = useClipboardStore((s) => s.setQuery);
  const togglePin = useClipboardStore((s) => s.togglePin);
  const deleteItem = useClipboardStore((s) => s.deleteItem);
  const clearItems = useClipboardStore((s) => s.clearItems);
  const pasteItem = useClipboardStore((s) => s.pasteItem);

  const setInputFocused = useIslandStore((s) => s.setInputFocused);
  const setExpanded = useIslandStore((s) => s.setExpanded);
  const isPinned = useIslandStore((s) => s.isPinned);
  const openQuickAsk = useQuickAskStore((s) => s.openQuickAsk);

  const debounceRef = useRef<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    void loadItems();
    return () => {
      mountedRef.current = false;
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
      }
      setInputFocused(false);
    };
  }, [loadItems, setInputFocused]);

  const handleActivateSearchInput = async () => {
    setInputFocused(true);
    try {
      await invokeCommand(COMMANDS.SET_ISLAND_FOCUSABLE, { focusable: true });
    } catch {
      // Ignore in browser preview
    }
    if (mountedRef.current) {
      searchInputRef.current?.focus();
    }
  };

  const handleQueryChange = (val: string) => {
    setQuery(val);
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current);
    }
    debounceRef.current = window.setTimeout(() => {
      debounceRef.current = null;
      void loadItems(val);
    }, 120);
  };

  const handlePaste = async (item: ClipboardItem) => {
    setInputFocused(false);
    if (!isPinned) {
      setExpanded(false);
    }
    await pasteItem(item.id);
  };

  const handleSendToQuickAsk = (item: ClipboardItem) => {
    setInputFocused(false);
    openQuickAsk({
      prefillPrompt: '',
      includeClipboard: true,
      clipboardTextOverride: item.fullText ?? item.preview,
    });
  };

  const hasUnpinned = items.some((i) => !i.pinned);

  return (
    <div className="flex h-full w-full flex-col px-3.5 pb-2 pt-2">
      {/* Minimal Search + Clear Unpinned Toolbar */}
      <div className="mb-2 flex items-center gap-1.5">
        <div
          onPointerDown={() => void handleActivateSearchInput()}
          className="flex flex-1 items-center gap-1.5 rounded-xl bg-black/45 px-2.5 py-1 ring-1 ring-white/[0.09] focus-within:ring-white/25"
        >
          <Search className="h-3 w-3 shrink-0 text-zinc-500" />
          <input
            ref={searchInputRef}
            type="text"
            value={query}
            onFocus={() => setInputFocused(true)}
            onBlur={() => setInputFocused(false)}
            onChange={(e) => handleQueryChange(e.target.value)}
            placeholder="搜索剪贴板历史（单击条目直接贴回原光标）"
            className="w-full bg-transparent text-[11px] text-zinc-100 placeholder-zinc-500 focus:outline-none select-text"
          />
          {query && (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => handleQueryChange('')}
              className="cursor-pointer rounded text-zinc-500 hover:text-zinc-200"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        {hasUnpinned && (
          <button
            type="button"
            onClick={() => void clearItems(true)}
            title="清空所有未置顶记录"
            className="flex shrink-0 cursor-pointer items-center gap-1 rounded-xl bg-white/[0.05] px-2.5 py-1 text-[10.5px] text-zinc-400 ring-1 ring-white/[0.07] transition hover:bg-red-500/15 hover:text-red-300"
          >
            <Trash2 className="h-3 w-3" />
            <span>清空非置顶</span>
          </button>
        )}
      </div>

      {/* History List */}
      {items.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 text-center">
          <p className="text-[11.5px] font-medium text-zinc-300">
            {query ? '未找到匹配的剪贴板记录' : '剪贴板历史暂无条目'}
          </p>
          <p className="mt-0.5 text-[10.5px] text-zinc-500">
            复制任意文本、链接或 HEX 色值时会自动收纳至此，自动忽略密码管理器敏感内容
          </p>
        </div>
      ) : (
        <div className="island-scroll flex flex-1 flex-col gap-1.5 overflow-y-auto pr-0.5">
          {items.map((item) => (
            <div
              key={item.id}
              onClick={() => void handlePaste(item)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handlePaste(item);
              }}
              className={`group flex cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-1.5 transition ${
                item.pinned
                  ? 'bg-white/[0.065] ring-1 ring-white/[0.13] hover:bg-white/[0.1]'
                  : 'bg-white/[0.035] ring-1 ring-white/[0.06] hover:bg-white/[0.075]'
              }`}
            >
              <ClipboardKindBadge item={item} />

              <div className="min-w-0 flex-1">
                <p
                  className={`truncate text-[11.5px] leading-tight ${
                    item.kind === 'color'
                      ? 'font-mono-num font-semibold text-zinc-100'
                      : 'text-zinc-100'
                  }`}
                >
                  {item.preview}
                </p>
                <div className="mt-0.5 flex items-center gap-2 text-[9.5px] text-zinc-500">
                  <span className="font-mono-num">{formatElapsed(item.createdAt)}</span>
                  {item.pinned && <span className="text-amber-300/90">已置顶</span>}
                  <span className="opacity-0 transition-opacity group-hover:opacity-100 text-zinc-400">
                    点击贴回原窗口
                  </span>
                </div>
              </div>

              <div
                onClick={(e) => e.stopPropagation()}
                className="flex shrink-0 items-center gap-0.5"
              >
                <button
                  type="button"
                  onClick={() => void togglePin(item.id)}
                  title={item.pinned ? '取消置顶' : '置顶常用片段'}
                  className={`flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg transition ${
                    item.pinned
                      ? 'bg-amber-400/15 text-amber-300'
                      : 'text-zinc-500 hover:bg-white/10 hover:text-zinc-200'
                  }`}
                >
                  <Pin className="h-3 w-3" />
                </button>

                <button
                  type="button"
                  onClick={() => handleSendToQuickAsk(item)}
                  title="送入 AI 闪念处理"
                  className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-500 transition hover:bg-white/10 hover:text-sky-300"
                >
                  <Sparkles className="h-3 w-3" />
                </button>

                <button
                  type="button"
                  onClick={() => void deleteItem(item.id)}
                  title="删除"
                  className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-500 transition hover:bg-red-500/15 hover:text-red-300"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
