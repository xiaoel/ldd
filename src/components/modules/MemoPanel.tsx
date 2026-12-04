import { useEffect, useRef, useState, type FocusEvent } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileText,
  Loader2,
  Pencil,
  Pin,
  Plus,
  Save,
  Search,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import { COMMANDS, type MemoItem } from '@contracts/ipc';
import { useMemoStore } from '@/stores/memo-store';
import { useIslandStore } from '@/stores/island-store';
import { invokeCommand } from '@/lib/tauri-bridge';
import { copyToClipboard, formatElapsed } from '@/lib/format';
import { generateWeeklyWorkReport } from '@/lib/work-report';
import { MarkdownContent } from '@/components/common/MarkdownContent';

export function MemoPanel() {
  const items = useMemoStore((s) => s.items);
  const query = useMemoStore((s) => s.query);
  const saving = useMemoStore((s) => s.saving);
  const loadMemos = useMemoStore((s) => s.loadMemos);
  const setQuery = useMemoStore((s) => s.setQuery);
  const upsertMemo = useMemoStore((s) => s.upsertMemo);
  const togglePin = useMemoStore((s) => s.togglePin);
  const toggleComplete = useMemoStore((s) => s.toggleComplete);
  const deleteMemo = useMemoStore((s) => s.deleteMemo);

  const pushNotification = useIslandStore((s) => s.pushNotification);

  const [barMode, setBarMode] = useState<'create' | 'search'>('create');
  const [quickInput, setQuickInput] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [generatingReport, setGeneratingReport] = useState(false);

  const topInputRef = useRef<HTMLInputElement | null>(null);
  const editorContainerRef = useRef<HTMLDivElement | null>(null);
  const blurTimerRef = useRef<number | null>(null);
  const debounceRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const clearBlurTimer = () => {
    if (blurTimerRef.current !== null) {
      window.clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    void loadMemos();
    return () => {
      mountedRef.current = false;
      clearBlurTimer();
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
      }
      useIslandStore.getState().setInputFocused(false);
    };
  }, [loadMemos]);

  const activateIslandInput = async (el?: HTMLElement | null) => {
    clearBlurTimer();
    useIslandStore.getState().setInputFocused(true);
    try {
      await invokeCommand(COMMANDS.SET_ISLAND_FOCUSABLE, { focusable: true });
    } catch {
      // Ignore in browser preview
    }
    if (mountedRef.current && el) {
      el.focus();
    }
  };

  const handleEditorFocus = () => {
    clearBlurTimer();
    useIslandStore.getState().setInputFocused(true);
  };

  const handleEditorBlur = (e: FocusEvent<HTMLElement>) => {
    const nextTarget = e.relatedTarget as Node | null;
    if (nextTarget && editorContainerRef.current?.contains(nextTarget)) {
      return;
    }
    clearBlurTimer();
    blurTimerRef.current = window.setTimeout(() => {
      blurTimerRef.current = null;
      if (!mountedRef.current) return;
      const active = document.activeElement;
      if (active && editorContainerRef.current?.contains(active)) {
        return;
      }
      useIslandStore.getState().setInputFocused(false);
    }, 80);
  };

  const handleQuickCreate = async () => {
    const raw = quickInput.trim();
    if (!raw || saving) return;
    // Support "标题：正文" or single-line quick note
    const splitIdx = raw.search(/[：:]\s*/);
    let title = raw;
    let content = raw;
    if (splitIdx > 0 && splitIdx < 32 && raw.length > splitIdx + 1) {
      title = raw.slice(0, splitIdx).trim();
      content = raw.slice(splitIdx + 1).trim() || title;
    } else if (raw.length > 28) {
      title = `${raw.slice(0, 26)}…`;
      content = raw;
    }
    setQuickInput('');
    try {
      const created = await upsertMemo({ title, content });
      setExpandedId(created.id);
    } catch {
      // Error stored in store
    }
  };

  const handleSearchChange = (val: string) => {
    setQuery(val);
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current);
    }
    debounceRef.current = window.setTimeout(() => {
      debounceRef.current = null;
      void loadMemos(val);
    }, 120);
  };

  const toggleBarMode = () => {
    if (barMode === 'create') {
      setBarMode('search');
      window.requestAnimationFrame(() => void activateIslandInput(topInputRef.current));
    } else {
      setBarMode('create');
      if (query) {
        setQuery('');
        void loadMemos('');
      }
      window.requestAnimationFrame(() => void activateIslandInput(topInputRef.current));
    }
  };

  const startEditing = (item: MemoItem) => {
    setExpandedId(item.id);
    setEditingId(item.id);
    setEditTitle(item.title);
    setEditContent(item.content);
  };

  const cancelEditing = () => {
    clearBlurTimer();
    setEditingId(null);
    useIslandStore.getState().setInputFocused(false);
  };

  const commitEdit = async (item: MemoItem) => {
    clearBlurTimer();
    const nextTitle = editTitle.trim() || '未命名备忘';
    const nextContent = editContent;
    try {
      await upsertMemo({
        id: item.id,
        title: nextTitle,
        content: nextContent,
        pinned: item.pinned,
        completed: item.completed,
      });
      setEditingId(null);
      useIslandStore.getState().setInputFocused(false);
    } catch {
      // Keep editor open if save failed
    }
  };

  const handleGenerateReport = async () => {
    if (generatingReport) return;
    setGeneratingReport(true);
    try {
      await generateWeeklyWorkReport({ source: 'memo' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '生成周报失败');
      pushNotification({
        id: `memo_report_err_${Date.now()}`,
        title: '生成周报/日报失败',
        body: msg,
        tone: 'warn',
        createdAt: Date.now(),
      });
    } finally {
      if (mountedRef.current) {
        setGeneratingReport(false);
      }
    }
  };

  const handleCopy = async (item: MemoItem) => {
    const text =
      item.content && item.content.trim() !== item.title.trim()
        ? `${item.title}\n\n${item.content}`
        : item.title;
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedId(item.id);
      pushNotification({
        id: `memo_copy_${Date.now()}`,
        title: '已复制备忘录内容',
        body: item.title,
        tone: 'good',
        createdAt: Date.now(),
      });
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === item.id ? null : cur));
      }, 1600);
    }
  };

  return (
    <div className="flex h-full w-full flex-col px-3.5 pb-2 pt-2">
      {/* Top Quick Create / Search Bar */}
      <div className="mb-2 flex items-center gap-1.5">
        <div
          onPointerDown={() => void activateIslandInput(topInputRef.current)}
          className="flex flex-1 items-center gap-1.5 rounded-xl bg-black/45 px-2.5 py-1 ring-1 ring-white/[0.09] focus-within:ring-white/25"
        >
          {barMode === 'create' ? (
            <Plus className="h-3.5 w-3.5 shrink-0 text-amber-300" />
          ) : (
            <Search className="h-3 w-3 shrink-0 text-sky-300" />
          )}

          <input
            ref={topInputRef}
            type="text"
            value={barMode === 'create' ? quickInput : query}
            onFocus={() => useIslandStore.getState().setInputFocused(true)}
            onBlur={() => useIslandStore.getState().setInputFocused(false)}
            onChange={(e) => {
              if (barMode === 'create') {
                setQuickInput(e.target.value);
              } else {
                handleSearchChange(e.target.value);
              }
            }}
            onKeyDown={(e) => {
              if (barMode === 'create' && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleQuickCreate();
              } else if (e.key === 'Escape') {
                e.currentTarget.blur();
              }
            }}
            placeholder={
              barMode === 'create'
                ? '快速记一笔（回车新建，支持“标题：正文”）'
                : '搜索备忘录标题或正文...'
            }
            className="w-full bg-transparent text-[11.5px] text-zinc-100 placeholder-zinc-500 focus:outline-none select-text"
          />

          {barMode === 'create' && quickInput.trim() && (
            <button
              type="button"
              disabled={saving}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => void handleQuickCreate()}
              className="shrink-0 cursor-pointer rounded-lg bg-zinc-100 px-2 py-0.5 text-[10px] font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-40"
            >
              新建
            </button>
          )}

          {barMode === 'search' && query && (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => handleSearchChange('')}
              className="cursor-pointer rounded text-zinc-500 hover:text-zinc-200"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={toggleBarMode}
          title={barMode === 'create' ? '切换到搜索过滤' : '返回快速新建'}
          className={`flex h-[28px] shrink-0 cursor-pointer items-center gap-1 rounded-xl px-2.5 text-[10.5px] font-medium ring-1 transition ${
            barMode === 'search'
              ? 'bg-sky-500/15 text-sky-200 ring-sky-400/30 hover:bg-sky-500/25'
              : 'bg-white/[0.05] text-zinc-400 ring-white/[0.08] hover:bg-white/[0.1] hover:text-zinc-200'
          }`}
        >
          {barMode === 'search' ? (
            <>
              <Plus className="h-3 w-3" />
              <span>记事</span>
            </>
          ) : (
            <>
              <Search className="h-3 w-3" />
              <span>搜索</span>
            </>
          )}
        </button>

        <button
          type="button"
          disabled={generatingReport}
          onClick={() => void handleGenerateReport()}
          title="汇总本周备忘录与会议纪要，一键生成 Markdown 周报/日报"
          className="flex h-[28px] shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl bg-amber-400/15 px-2.5 text-[10.5px] font-medium text-amber-200 ring-1 ring-amber-400/30 transition hover:bg-amber-400/25 disabled:cursor-wait disabled:opacity-55"
        >
          {generatingReport ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <FileText className="h-3 w-3" />
          )}
          <span>周报/日报</span>
        </button>
      </div>

      {/* Memo List */}
      {items.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 text-center">
          <StickyNote className="h-5 w-5 text-zinc-600" />
          <p className="mt-1.5 text-[11.5px] font-medium text-zinc-300">
            {query ? '未找到匹配的备忘录' : '还没有备忘录'}
          </p>
          <p className="mt-0.5 text-[10.5px] text-zinc-500">
            上方输入框回车即可随手记录，也可将 Magic Slot 分析结果一键收藏到此
          </p>
        </div>
      ) : (
        <div className="island-scroll flex flex-1 flex-col gap-1.5 overflow-y-auto pr-0.5">
          {items.map((item) => {
            const isExpanded = expandedId === item.id;
            const isEditing = editingId === item.id;
            const isCopied = copiedId === item.id;

            return (
              <div
                key={item.id}
                className={`rounded-xl px-2.5 py-1.5 transition ${
                  item.pinned
                    ? 'bg-white/[0.065] ring-1 ring-amber-300/20'
                    : 'bg-white/[0.035] ring-1 ring-white/[0.06]'
                } ${item.completed ? 'opacity-65' : ''}`}
              >
                {/* Row Header */}
                <div className="flex items-center gap-2">
                  {/* Complete Checkbox */}
                  <button
                    type="button"
                    onClick={() => void toggleComplete(item.id)}
                    title={item.completed ? '标记为未完成' : '勾选完成'}
                    className={`flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-[5px] ring-1 transition ${
                      item.completed
                        ? 'bg-emerald-500/25 text-emerald-300 ring-emerald-400/45'
                        : 'bg-black/35 text-transparent ring-white/20 hover:ring-white/40'
                    }`}
                  >
                    <Check className="h-2.5 w-2.5 stroke-[2.8]" />
                  </button>

                  {/* Title & Snippet (click to expand) */}
                  <button
                    type="button"
                    onClick={() => {
                      if (isEditing) return;
                      setExpandedId(isExpanded ? null : item.id);
                    }}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                  >
                    <span
                      className={`truncate text-[11.5px] font-medium ${
                        item.completed ? 'text-zinc-400 line-through' : 'text-zinc-100'
                      }`}
                    >
                      {item.title}
                    </span>
                    {item.pinned && (
                      <span className="shrink-0 rounded-full bg-amber-400/15 px-1.5 py-[0.5px] text-[9px] font-medium text-amber-300">
                        置顶
                      </span>
                    )}
                    <span className="font-mono-num shrink-0 text-[9.5px] text-zinc-500">
                      {formatElapsed(item.updatedAt)}
                    </span>
                  </button>

                  {/* Quick Actions */}
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => void handleCopy(item)}
                      title="一键复制"
                      className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/10 hover:text-zinc-100"
                    >
                      {isCopied ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => void togglePin(item.id)}
                      title={item.pinned ? '取消置顶' : '置顶备忘录'}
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
                      onClick={() => (isEditing ? cancelEditing() : startEditing(item))}
                      title={isEditing ? '退出编辑' : '行内编辑'}
                      className={`flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg transition ${
                        isEditing
                          ? 'bg-sky-500/20 text-sky-300'
                          : 'text-zinc-500 hover:bg-white/10 hover:text-zinc-200'
                      }`}
                    >
                      <Pencil className="h-3 w-3" />
                    </button>

                    <button
                      type="button"
                      onClick={() => void deleteMemo(item.id)}
                      title="删除备忘录"
                      className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-500 transition hover:bg-red-500/15 hover:text-red-300"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>

                    <button
                      type="button"
                      onClick={() => setExpandedId(isExpanded ? null : item.id)}
                      title={isExpanded ? '收起正文' : '展开正文'}
                      className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-md text-zinc-500 hover:text-zinc-200"
                    >
                      {isExpanded ? (
                        <ChevronUp className="h-3 w-3" />
                      ) : (
                        <ChevronDown className="h-3 w-3" />
                      )}
                    </button>
                  </div>
                </div>

                {/* Collapsed 1-line preview when content differs from title */}
                {!isExpanded &&
                  item.content.trim() &&
                  item.content.trim() !== item.title.trim() && (
                    <p
                      onClick={() => setExpandedId(item.id)}
                      className="mt-0.5 cursor-pointer truncate pl-6 text-[10.5px] text-zinc-400"
                    >
                      {item.content.replace(/\s+/g, ' ')}
                    </p>
                  )}

                {/* Expanded Preview / Inline Editor */}
                {isExpanded && (
                  <div className="mt-2 border-t border-white/[0.06] pt-2">
                    {isEditing ? (
                      <div ref={editorContainerRef} className="space-y-1.5">
                        <input
                          type="text"
                          value={editTitle}
                          onPointerDown={(e) => void activateIslandInput(e.currentTarget)}
                          onFocus={handleEditorFocus}
                          onBlur={handleEditorBlur}
                          onChange={(e) => setEditTitle(e.target.value)}
                          placeholder="备忘标题..."
                          className="w-full rounded-lg bg-black/50 px-2.5 py-1 text-[11.5px] font-medium text-zinc-100 placeholder-zinc-500 ring-1 ring-white/12 focus:outline-none focus:ring-white/30 select-text"
                        />
                        <textarea
                          rows={3}
                          value={editContent}
                          onPointerDown={(e) => void activateIslandInput(e.currentTarget)}
                          onFocus={handleEditorFocus}
                          onBlur={handleEditorBlur}
                          onChange={(e) => setEditContent(e.target.value)}
                          onKeyDown={(e) => {
                            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                              e.preventDefault();
                              void commitEdit(item);
                            } else if (e.key === 'Escape') {
                              cancelEditing();
                            }
                          }}
                          placeholder="输入备忘正文（支持 Markdown，Ctrl+Enter 保存）..."
                          className="island-scroll w-full min-h-[72px] max-h-[200px] resize-y rounded-lg bg-black/50 px-2.5 py-1.5 text-[11px] leading-relaxed text-zinc-200 placeholder-zinc-500 ring-1 ring-white/12 focus:outline-none focus:ring-white/30 select-text"
                        />
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onPointerDown={clearBlurTimer}
                            onClick={cancelEditing}
                            className="cursor-pointer rounded-lg px-2 py-1 text-[10.5px] text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={saving}
                            onPointerDown={clearBlurTimer}
                            onClick={() => void commitEdit(item)}
                            className="flex cursor-pointer items-center gap-1 rounded-lg bg-zinc-100 px-2.5 py-1 text-[10.5px] font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
                          >
                            <Save className="h-3 w-3" />
                            <span>保存</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="island-scroll max-h-[120px] overflow-y-auto rounded-lg bg-black/30 px-2.5 py-2">
                        <MarkdownContent content={item.content || item.title} compact />
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
