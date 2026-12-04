import { useState, type DragEvent } from 'react';
import { Inbox, Sparkles, X } from 'lucide-react';
import { useIslandStore } from '@/stores/island-store';
import { useShelfStore } from '@/stores/shelf-store';
import { useSkillStore } from '@/stores/skill-store';
import { matchMime } from '@/lib/format';
import { SkillIcon } from '@/components/island/SkillIcon';

type FilterPreset = 'all' | 'image/*' | 'text/csv' | 'text/plain';

const FILTER_TABS: Array<{ id: FilterPreset; label: string }> = [
  { id: 'all', label: '推荐' },
  { id: 'image/*', label: '图片' },
  { id: 'text/csv', label: '表格' },
  { id: 'text/plain', label: '文本' },
];

export function DragMorphView({ splitMidX = 410 }: { splitMidX?: number }) {
  const dragCursorX = useIslandStore((s) => s.dragCursorX);
  const selectedDragSkillId = useIslandStore((s) => s.selectedDragSkillId);
  const setSelectedDragSkillId = useIslandStore((s) => s.setSelectedDragSkillId);
  const setDragWake = useIslandStore((s) => s.setDragWake);
  const handleNativeDrop = useIslandStore((s) => s.handleNativeDrop);

  const shelfCount = useShelfStore((s) => s.items.length);
  const skills = useSkillStore((s) => s.skills);

  const [hoverZone, setHoverZone] = useState<'shelf' | 'magic' | null>(null);
  const [mimeFilter, setMimeFilter] = useState<FilterPreset>('all');

  // Infer active side relative to the DragMorph panel's horizontal midpoint in canvas coordinates.
  const activeSide: 'shelf' | 'magic' =
    hoverZone ?? (dragCursorX < splitMidX ? 'shelf' : 'magic');

  const visibleSkills =
    mimeFilter === 'all'
      ? skills.slice(0, 6)
      : skills.filter((s) => matchMime(mimeFilter, s.acceptMime)).slice(0, 6);

  const handleZoneDrop = (zone: 'shelf' | 'magic', skillId?: string) => (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const files = Array.from(e.dataTransfer.files);
    const text = e.dataTransfer.getData('text/plain');
    void handleNativeDrop({
      paths: files.map((f) => f.name),
      text: text?.trim() ? text : undefined,
      zone,
      skillId,
    });
  };

  return (
    <div className="relative flex h-full w-full flex-col p-3">
      {/* Subtle close button in top-right corner for manual exit */}
      <button
        type="button"
        onClick={() => setDragWake(false)}
        title="退出拖放区"
        className="absolute right-2.5 top-2.5 z-10 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full bg-white/[0.06] text-zinc-400 transition hover:bg-white/15 hover:text-zinc-100"
      >
        <X className="h-3 w-3" />
      </button>

      <div className="grid h-full w-full grid-cols-[1fr_1.35fr] gap-2.5">
        {/* Left Zone: AirShelf Staging Drop Target */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setHoverZone('shelf');
          }}
          onDragLeave={() => setHoverZone(null)}
          onDrop={handleZoneDrop('shelf')}
          onMouseEnter={() => setHoverZone('shelf')}
          onMouseLeave={() => setHoverZone(null)}
          className={`flex flex-col items-center justify-center rounded-[18px] border border-dashed px-4 text-center transition-all duration-200 ${
            activeSide === 'shelf'
              ? 'border-zinc-200/45 bg-white/[0.085] shadow-[inset_0_0_24px_rgba(255,255,255,0.04)]'
              : 'border-white/[0.12] bg-white/[0.025]'
          }`}
        >
          <div
            className={`flex h-10 w-10 items-center justify-center rounded-2xl transition-transform duration-200 ${
              activeSide === 'shelf'
                ? 'scale-105 bg-zinc-100 text-zinc-950'
                : 'bg-white/[0.07] text-zinc-200 ring-1 ring-white/10'
            }`}
          >
            <Inbox className="h-5 w-5" />
          </div>
          <p className="mt-2.5 text-[13px] font-semibold tracking-[-0.01em] text-zinc-100">
            AirShelf 暂存架
          </p>
          <p className="mt-0.5 text-[10.5px] text-zinc-400">
            松手即刻暂存 · 随时拖入任意软件
          </p>
          <span className="mt-2 rounded-full bg-white/[0.06] px-2 py-0.5 font-mono-num text-[10px] text-zinc-300 ring-1 ring-white/[0.07]">
            当前 {shelfCount} 项
          </span>
        </div>

        {/* Right Zone: Magic Slot AI Skill Pipeline */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setHoverZone('magic');
          }}
          onDragLeave={() => setHoverZone(null)}
          onDrop={handleZoneDrop('magic', selectedDragSkillId ?? undefined)}
          onMouseEnter={() => setHoverZone('magic')}
          onMouseLeave={() => setHoverZone(null)}
          className={`flex flex-col justify-between rounded-[18px] border border-dashed p-3 transition-all duration-200 ${
            activeSide === 'magic'
              ? 'border-sky-300/45 bg-sky-400/[0.07] shadow-[inset_0_0_28px_rgba(56,189,248,0.06)]'
              : 'border-white/[0.12] bg-white/[0.025]'
          }`}
        >
          {/* Header + Type filter pills */}
          <div className="flex items-center justify-between pr-5">
            <div className="flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 text-sky-300" />
              <span className="text-[12px] font-semibold text-zinc-100">
                Magic Slot 魔法槽
              </span>
            </div>

            <div className="flex items-center gap-0.5 rounded-lg bg-black/40 p-0.5 ring-1 ring-white/[0.06]">
              {FILTER_TABS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setMimeFilter(f.id)}
                  className={`cursor-pointer rounded-md px-1.5 py-0.5 text-[9.5px] font-medium transition ${
                    mimeFilter === f.id
                      ? 'bg-white/14 text-zinc-100'
                      : 'text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {/* Dynamic Skill Bubbles */}
          <div className="island-scroll my-2 grid max-h-[108px] grid-cols-2 gap-1.5 overflow-y-auto pr-0.5">
            {visibleSkills.map((skill) => {
              const selected = selectedDragSkillId === skill.id;
              return (
                <button
                  key={skill.id}
                  type="button"
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setHoverZone('magic');
                    if (selectedDragSkillId !== skill.id) {
                      setSelectedDragSkillId(skill.id);
                    }
                  }}
                  onDrop={handleZoneDrop('magic', skill.id)}
                  onMouseEnter={() => setSelectedDragSkillId(skill.id)}
                  onClick={() => setSelectedDragSkillId(skill.id)}
                  className={`flex cursor-pointer items-center gap-2 rounded-xl px-2.5 py-2 text-left transition ${
                    selected
                      ? 'bg-sky-400/18 text-white ring-1 ring-sky-300/50'
                      : 'bg-white/[0.05] text-zinc-200 ring-1 ring-white/[0.08] hover:bg-white/[0.1]'
                  }`}
                >
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-black/40 ring-1 ring-white/10">
                    <SkillIcon name={skill.icon} className="h-3.5 w-3.5 text-sky-300" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[11px] font-medium leading-tight">
                      {skill.name}
                    </div>
                    <div
                      className={`mt-0.5 truncate text-[9.5px] ${
                        skill.executor.type === 'local_transform'
                          ? 'text-emerald-300'
                          : 'text-zinc-400'
                      }`}
                    >
                      {skill.executor.type === 'local_transform' ? '本地免Key' : 'AI 管道'}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          <p className="text-center text-[10px] text-zinc-400">
            丢入指定气泡即可自动流式运算并吐出成品卡片
          </p>
        </div>
      </div>
    </div>
  );
}
