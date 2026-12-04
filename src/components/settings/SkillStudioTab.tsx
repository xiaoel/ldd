import { useEffect, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Download,
  Lock,
  Pencil,
  Plus,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import type {
  SkillExecutorType,
  SkillExportResult,
  SkillManifest,
  SkillModelTier,
  SkillOutputMode,
} from '@contracts/ipc';
import { useSkillStore } from '@/stores/skill-store';
import { copyToClipboard } from '@/lib/format';
import { SKILL_ICON_OPTIONS, SkillIcon } from '@/components/island/SkillIcon';

interface SkillStudioTabProps {
  onToast: (msg: string, isError?: boolean) => void;
}

type MimePresetId = 'image' | 'text' | 'doc' | 'all';

const MIME_PRESETS: Array<{ id: MimePresetId; label: string; mimes: string[] }> = [
  { id: 'image', label: '图片', mimes: ['image/*'] },
  { id: 'text', label: '文本 / Markdown', mimes: ['text/plain', 'text/markdown', 'text/*'] },
  {
    id: 'doc',
    label: '表格 / PDF 文档',
    mimes: [
      'text/csv',
      'application/pdf',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ],
  },
  { id: 'all', label: '任意文件', mimes: ['*/*'] },
];

interface SkillDraft {
  id: string;
  name: string;
  icon: string;
  description: string;
  mimePresets: MimePresetId[];
  executorType: Extract<SkillExecutorType, 'llm_text' | 'llm_vision'>;
  modelTier: SkillModelTier;
  modelOverride: string;
  systemPrompt: string;
  userPromptTemplate: string;
  outputMode: SkillOutputMode;
  autoCopy: boolean;
  allowPasteBack: boolean;
}

const MODEL_TIER_OPTIONS: Array<{ id: SkillModelTier; label: string; hint: string }> = [
  { id: 'fast', label: '快速', hint: '低延迟轻量' },
  { id: 'default', label: '默认', hint: '均衡通用' },
  { id: 'reasoning', label: '深度推理', hint: '复杂任务' },
  { id: 'vision_default', label: '视觉', hint: '图片理解' },
];

const OUTPUT_MODE_OPTIONS: Array<{ id: SkillOutputMode; label: string; hint: string }> = [
  {
    id: 'text_card',
    label: '文本卡片',
    hint: '结果直接展示在灵动岛结果卡中，可复制或收藏',
  },
  {
    id: 'file_shelf',
    label: '生成文件进 AirShelf',
    hint: '把成品文件收纳进暂存架，可拖拽到其他应用',
  },
  {
    id: 'paste_back',
    label: '直接粘贴回原窗口',
    hint: '完成后自动把结果写回原光标位置',
  },
];

const OUTPUT_MODE_LABELS: Record<SkillOutputMode, string> = {
  text_card: '文本卡片',
  file_shelf: '文件进 AirShelf',
  paste_back: '粘贴回原窗口',
};

function emptyDraft(): SkillDraft {
  return {
    id: `custom.skill.${Date.now().toString(36)}`,
    name: '',
    icon: 'sparkles',
    description: '',
    mimePresets: ['text'],
    executorType: 'llm_text',
    modelTier: 'default',
    modelOverride: '',
    systemPrompt: '你是克制高效的桌面 AI 专家，直接输出高质量成品结果，不要寒暄铺垫。',
    userPromptTemplate: '请帮我处理以下素材：\n{{input}}',
    outputMode: 'text_card',
    autoCopy: false,
    allowPasteBack: true,
  };
}

function draftFromManifest(m: SkillManifest): SkillDraft {
  const presets: MimePresetId[] = [];
  const joined = m.acceptMime.join(',');
  if (joined.includes('*/*')) {
    presets.push('all');
  } else {
    if (joined.includes('image/')) presets.push('image');
    if (joined.includes('text/plain') || joined.includes('text/*')) presets.push('text');
    if (joined.includes('csv') || joined.includes('pdf') || joined.includes('sheet')) {
      presets.push('doc');
    }
  }
  return {
    id: m.id,
    name: m.name,
    icon: m.icon || 'sparkles',
    description: m.description,
    mimePresets: presets.length > 0 ? presets : ['text'],
    executorType: m.executor.type === 'llm_vision' ? 'llm_vision' : 'llm_text',
    modelTier: m.executor.modelTier ?? 'default',
    modelOverride: m.executor.modelOverride ?? '',
    systemPrompt: m.executor.systemPrompt ?? '',
    userPromptTemplate: m.executor.userPromptTemplate ?? '',
    outputMode: m.output.mode,
    autoCopy: Boolean(m.output.autoCopy),
    allowPasteBack: m.output.allowPasteBack ?? true,
  };
}

export function SkillStudioTab({ onToast }: SkillStudioTabProps) {
  const skills = useSkillStore((s) => s.skills);
  const loadSkills = useSkillStore((s) => s.loadSkills);
  const upsertSkill = useSkillStore((s) => s.upsertSkill);
  const deleteSkill = useSkillStore((s) => s.deleteSkill);
  const exportSkillCode = useSkillStore((s) => s.exportSkillCode);
  const importSkillCode = useSkillStore((s) => s.importSkillCode);

  const [editingDraft, setEditingDraft] = useState<SkillDraft | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [importRaw, setImportRaw] = useState('');
  const [importing, setImporting] = useState(false);

  const [shareModal, setShareModal] = useState<{
    skillName: string;
    data: SkillExportResult;
  } | null>(null);
  const [showJsonPreview, setShowJsonPreview] = useState(false);
  const [copiedMode, setCopiedMode] = useState<'code' | 'json' | null>(null);

  useEffect(() => {
    void loadSkills();
  }, [loadSkills]);

  const customSkills = skills.filter((s) => !s.builtin);
  const builtinSkills = skills.filter((s) => Boolean(s.builtin));

  const toggleMimePreset = (presetId: MimePresetId) => {
    setEditingDraft((prev) => {
      if (!prev) return prev;
      if (presetId === 'all') {
        return { ...prev, mimePresets: ['all'] };
      }
      const withoutAll = prev.mimePresets.filter((p) => p !== 'all');
      const exists = withoutAll.includes(presetId);
      const next = exists
        ? withoutAll.filter((p) => p !== presetId)
        : [...withoutAll, presetId];
      return {
        ...prev,
        mimePresets: next.length > 0 ? next : ['text'],
      };
    });
  };

  const handleSaveDraft = async () => {
    if (!editingDraft) return;
    const name = editingDraft.name.trim();
    if (!name) {
      onToast('请填写 Skill 配方名称', true);
      return;
    }

    const acceptMime = Array.from(
      new Set(
        editingDraft.mimePresets.flatMap(
          (pid) => MIME_PRESETS.find((p) => p.id === pid)?.mimes ?? [],
        ),
      ),
    );

    const manifest: SkillManifest = {
      id: editingDraft.id,
      version: '1.0.0',
      name,
      icon: editingDraft.icon,
      description: editingDraft.description.trim() || `${name} 自定义魔法管道`,
      acceptMime: acceptMime.length > 0 ? acceptMime : ['*/*'],
      executor: {
        type: editingDraft.executorType,
        modelTier: editingDraft.modelTier,
        modelOverride: editingDraft.modelOverride.trim() || undefined,
        systemPrompt: editingDraft.systemPrompt.trim() || undefined,
        userPromptTemplate: editingDraft.userPromptTemplate.trim() || undefined,
      },
      output: {
        mode: editingDraft.outputMode,
        autoCopy: editingDraft.autoCopy,
        allowPasteBack: editingDraft.allowPasteBack,
      },
      author: 'Custom',
      shareable: true,
      builtin: false,
    };

    setSavingDraft(true);
    try {
      await upsertSkill(manifest);
      setEditingDraft(null);
      onToast(`配方「${manifest.name}」已保存并热更新至主岛 Magic Slot`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '保存失败');
      onToast(`保存配方失败：${msg}`, true);
    } finally {
      setSavingDraft(false);
    }
  };

  const handleDelete = async (skill: SkillManifest) => {
    try {
      await deleteSkill(skill.id);
      onToast(`已删除自定义配方「${skill.name}」`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '删除失败');
      onToast(`删除失败：${msg}`, true);
    }
  };

  const handleExport = async (skill: SkillManifest) => {
    try {
      const data = await exportSkillCode(skill.id);
      setShowJsonPreview(false);
      setCopiedMode(null);
      setShareModal({ skillName: skill.name, data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '导出失败');
      onToast(`生成分享口令失败：${msg}`, true);
    }
  };

  const handleImport = async () => {
    if (!importRaw.trim()) return;
    setImporting(true);
    try {
      const res = await importSkillCode(importRaw.trim());
      setImportRaw('');
      setImportOpen(false);
      if (res.renamedFrom) {
        onToast(
          `已导入「${res.manifest.name}」（原 ID ${res.renamedFrom} 冲突，已自动重命名）`,
        );
      } else {
        onToast(`成功导入配方「${res.manifest.name}」，已热加载至 Magic Slot`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '口令解析失败');
      onToast(`导入被拦截或失败：${msg}`, true);
    } finally {
      setImporting(false);
    }
  };

  const handleCopyShare = async (mode: 'code' | 'json') => {
    if (!shareModal) return;
    const text = mode === 'code' ? shareModal.data.shareCode : shareModal.data.jsonPretty;
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedMode(mode);
      onToast(mode === 'code' ? '分享口令已复制，发小红书别人 1 秒导入！' : '.island JSON 已复制');
      window.setTimeout(() => setCopiedMode(null), 1800);
    }
  };

  const handleDownloadIsland = () => {
    if (!shareModal) return;
    const safeName =
      shareModal.skillName.replace(/[\\/:*?"<>|]/g, '_').trim() || 'island-skill';
    const blob = new Blob([shareModal.data.jsonPretty], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${safeName}.island`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    onToast('已下载 .island 配方文件');
  };

  return (
    <div className="space-y-5">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-[12px] text-zinc-400">
          可视化编排专属 Magic Slot 魔法配方，保存后即刻热生效，并可生成免密钥 `.island` 口令一键分享。
        </p>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl bg-white/[0.08] px-3 py-1.5 text-[12px] font-medium text-zinc-100 ring-1 ring-white/10 transition hover:bg-white/[0.14]"
          >
            <Download className="h-3.5 w-3.5 shrink-0 text-sky-300" />
            <span>导入 .island 口令</span>
          </button>

          <button
            type="button"
            onClick={() => setEditingDraft(emptyDraft())}
            className="flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl bg-zinc-100 px-3.5 py-1.5 text-[12px] font-semibold text-zinc-950 transition hover:bg-white"
          >
            <Plus className="h-3.5 w-3.5 shrink-0 stroke-[2.5]" />
            <span>新建 Skill 配方</span>
          </button>
        </div>
      </div>

      {/* Inline Visual Editor Form */}
      {editingDraft && (
        <div className="space-y-4 rounded-2xl bg-[#12141A] p-5 ring-1 ring-sky-400/30">
          <div className="flex items-center justify-between">
            <h3 className="text-[14px] font-semibold text-zinc-50">
              {skills.some((s) => s.id === editingDraft.id) ? '编辑自定义配方' : '新建 Skill 魔法配方'}
            </h3>
            <button
              type="button"
              onClick={() => setEditingDraft(null)}
              className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-[11.5px] font-medium text-zinc-300">配方名称</label>
              <input
                type="text"
                value={editingDraft.name}
                onChange={(e) => setEditingDraft({ ...editingDraft, name: e.target.value })}
                placeholder="例如：小红书爆款封面标题"
                className="w-full rounded-xl bg-black/50 px-3 py-2 text-[12.5px] text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[11.5px] font-medium text-zinc-300">执行模型类型</label>
              <div className="grid grid-cols-2 gap-1.5">
                {([
                  ['llm_text', '文本模型'],
                  ['llm_vision', '视觉模型 (图)'],
                ] as const).map(([type, label]) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => setEditingDraft({ ...editingDraft, executorType: type })}
                    className={`cursor-pointer rounded-xl px-2.5 py-2 text-[12px] font-medium ring-1 transition ${
                      editingDraft.executorType === type
                        ? 'bg-zinc-100 text-zinc-950 ring-zinc-100'
                        : 'bg-black/40 text-zinc-300 ring-white/10 hover:bg-white/[0.08]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-[11.5px] font-medium text-zinc-300">一句话功能描述</label>
            <input
              type="text"
              value={editingDraft.description}
              onChange={(e) => setEditingDraft({ ...editingDraft, description: e.target.value })}
              placeholder="简短描述拖入文件后会输出什么成品"
              className="w-full rounded-xl bg-black/50 px-3 py-2 text-[12px] text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
            />
          </div>

          {/* Icon Grid Picker */}
          <div className="space-y-1.5">
            <label className="text-[11.5px] font-medium text-zinc-300">图标</label>
            <div className="grid grid-cols-8 gap-1.5">
              {SKILL_ICON_OPTIONS.map((opt) => {
                const active = editingDraft.icon === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    title={opt.label}
                    onClick={() => setEditingDraft({ ...editingDraft, icon: opt.id })}
                    className={`flex h-9 cursor-pointer items-center justify-center rounded-xl ring-1 transition ${
                      active
                        ? 'bg-sky-500/20 text-sky-200 ring-sky-400/50'
                        : 'bg-black/40 text-zinc-400 ring-white/[0.08] hover:bg-white/[0.08] hover:text-zinc-100'
                    }`}
                  >
                    <SkillIcon name={opt.id} className="h-4 w-4" />
                  </button>
                );
              })}
            </div>
          </div>

          {/* Target Model Tier & Optional Override */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-[11.5px] font-medium text-zinc-300">目标模型</label>
              <span className="text-[10.5px] text-zinc-500">未覆盖时跟随全局模型设置</span>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {MODEL_TIER_OPTIONS.map((opt) => {
                const active = editingDraft.modelTier === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    title={opt.hint}
                    onClick={() => setEditingDraft({ ...editingDraft, modelTier: opt.id })}
                    className={`cursor-pointer rounded-xl px-2 py-2 text-[12px] font-medium ring-1 transition ${
                      active
                        ? 'bg-sky-500/20 text-sky-200 ring-sky-400/50'
                        : 'bg-black/40 text-zinc-300 ring-white/10 hover:bg-white/[0.08]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <input
              type="text"
              value={editingDraft.modelOverride}
              onChange={(e) =>
                setEditingDraft({ ...editingDraft, modelOverride: e.target.value })
              }
              placeholder="模型 ID 覆盖（留空跟随全局设置）"
              className="w-full rounded-xl bg-black/50 px-3 py-2 font-mono-num text-[12px] text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
            />
            <p className="text-[10.5px] leading-relaxed text-zinc-500">
              快速/深度推理档位当前共用默认文本模型；如需独立模型，请填写下方模型 ID 覆盖
            </p>
          </div>

          {/* Accept MIME Presets */}
          <div className="space-y-1.5">
            <label className="text-[11.5px] font-medium text-zinc-300">触发文件类型（多选）</label>
            <div className="flex flex-wrap gap-1.5">
              {MIME_PRESETS.map((preset) => {
                const active = editingDraft.mimePresets.includes(preset.id);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => toggleMimePreset(preset.id)}
                    className={`cursor-pointer rounded-xl px-3 py-1.5 text-[11.5px] font-medium ring-1 transition ${
                      active
                        ? 'bg-sky-500/20 text-sky-200 ring-sky-400/45'
                        : 'bg-black/35 text-zinc-400 ring-white/[0.08] hover:bg-white/[0.08]'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Prompts */}
          <div className="space-y-1.5">
            <label className="text-[11.5px] font-medium text-zinc-300">System Prompt（角色与要求）</label>
            <textarea
              rows={2}
              value={editingDraft.systemPrompt}
              onChange={(e) => setEditingDraft({ ...editingDraft, systemPrompt: e.target.value })}
              className="island-scroll w-full min-h-[64px] max-h-[220px] resize-y rounded-xl bg-black/50 p-2.5 text-[12px] leading-relaxed text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-[11.5px] font-medium text-zinc-300">
              User Prompt 模板（支持 <code className="font-mono-num text-sky-300">{'{{input}}'}</code> 占位符）
            </label>
            <textarea
              rows={2}
              value={editingDraft.userPromptTemplate}
              onChange={(e) =>
                setEditingDraft({ ...editingDraft, userPromptTemplate: e.target.value })
              }
              className="island-scroll w-full min-h-[64px] max-h-[220px] resize-y rounded-xl bg-black/50 p-2.5 text-[12px] leading-relaxed text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
            />
          </div>

          {/* Output Action */}
          <div className="space-y-2">
            <label className="text-[11.5px] font-medium text-zinc-300">输出动作</label>
            <div className="grid grid-cols-3 gap-1.5">
              {OUTPUT_MODE_OPTIONS.map((opt) => {
                const active = editingDraft.outputMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setEditingDraft({ ...editingDraft, outputMode: opt.id })}
                    className={`flex cursor-pointer flex-col rounded-xl px-2.5 py-2 text-left ring-1 transition ${
                      active
                        ? 'bg-emerald-500/15 text-emerald-100 ring-emerald-400/40'
                        : 'bg-black/40 text-zinc-300 ring-white/10 hover:bg-white/[0.08]'
                    }`}
                  >
                    <span className="text-[11.5px] font-semibold">{opt.label}</span>
                    <span className="mt-1 text-[10px] leading-snug text-zinc-400">
                      {opt.hint}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-1">
              <label className="flex cursor-pointer items-center gap-2 text-[12px] text-zinc-300">
                <input
                  type="checkbox"
                  checked={editingDraft.autoCopy}
                  onChange={(e) =>
                    setEditingDraft({ ...editingDraft, autoCopy: e.target.checked })
                  }
                  className="h-3.5 w-3.5 rounded accent-zinc-100"
                />
                <span>执行完成后自动复制成品文本</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2 text-[12px] text-zinc-300">
                <input
                  type="checkbox"
                  checked={editingDraft.allowPasteBack}
                  onChange={(e) =>
                    setEditingDraft({ ...editingDraft, allowPasteBack: e.target.checked })
                  }
                  className="h-3.5 w-3.5 rounded accent-zinc-100"
                />
                <span>允许结果卡「粘贴回原窗口」</span>
              </label>
            </div>
          </div>

          <div className="flex items-center justify-end pt-1">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setEditingDraft(null)}
                className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl px-3 py-1.5 text-[12px] text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200"
              >
                取消
              </button>
              <button
                type="button"
                disabled={savingDraft}
                onClick={() => void handleSaveDraft()}
                className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl bg-zinc-100 px-4 py-1.5 text-[12px] font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
              >
                保存并热更新
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import Code Modal */}
      {importOpen && (
        <div className="space-y-3 rounded-2xl bg-[#12141A] p-4 ring-1 ring-sky-400/30">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-zinc-100">
              导入 `.island` 分享口令或 JSON
            </span>
            <button
              type="button"
              onClick={() => setImportOpen(false)}
              className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <textarea
            rows={4}
            value={importRaw}
            onChange={(e) => setImportRaw(e.target.value)}
            placeholder="粘贴 ISLAND-SKILL-V1:... 短口令，或完整 .island JSON 配方（自动校验安全性并剥离私钥）"
            className="island-scroll w-full min-h-[96px] max-h-[220px] resize-y rounded-xl bg-black/55 p-3 font-mono-num text-[11.5px] leading-relaxed text-zinc-100 placeholder-zinc-600 ring-1 ring-white/10 focus:outline-none focus:ring-white/30"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setImportOpen(false)}
              className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl px-3 py-1.5 text-[11.5px] text-zinc-400 hover:bg-white/[0.08]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={importing || !importRaw.trim()}
              onClick={() => void handleImport()}
              className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl bg-zinc-100 px-4 py-1.5 text-[11.5px] font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-40"
            >
              校验并导入
            </button>
          </div>
        </div>
      )}

      {/* Share Code Modal Card */}
      {shareModal && (
        <div className="space-y-3 rounded-2xl bg-[#12141A] p-4 ring-1 ring-emerald-400/30">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Share2 className="h-4 w-4 text-emerald-400" />
              <span className="text-[13px] font-semibold text-zinc-100">
                分享「{shareModal.skillName}」配方口令（已自动脱敏，不含 API Key）
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShareModal(null)}
              className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="rounded-xl bg-black/55 p-3 font-mono-num text-[11px] leading-relaxed text-emerald-200/95 ring-1 ring-white/10 break-all">
            {shareModal.data.shareCode}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowJsonPreview((v) => !v)}
              className="flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap text-[11px] text-zinc-400 hover:text-zinc-200"
            >
              <Code2 className="h-3.5 w-3.5 shrink-0" />
              <span>{showJsonPreview ? '收起 .island JSON' : '查看 .island JSON 原文'}</span>
            </button>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleDownloadIsland}
                className="flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl bg-white/[0.08] px-3 py-1.5 text-[11.5px] font-medium text-zinc-200 ring-1 ring-white/10 hover:bg-white/[0.15]"
              >
                <Download className="h-3.5 w-3.5 shrink-0 text-sky-300" />
                <span>下载 .island 文件</span>
              </button>

              <button
                type="button"
                onClick={() => void handleCopyShare('json')}
                className="flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl bg-white/[0.08] px-3 py-1.5 text-[11.5px] font-medium text-zinc-200 ring-1 ring-white/10 hover:bg-white/[0.15]"
              >
                {copiedMode === 'json' ? (
                  <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>复制 JSON</span>
              </button>

              <button
                type="button"
                onClick={() => void handleCopyShare('code')}
                className="flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl bg-zinc-100 px-3.5 py-1.5 text-[11.5px] font-semibold text-zinc-950 hover:bg-white"
              >
                {copiedMode === 'code' ? (
                  <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>一键复制分享口令</span>
              </button>
            </div>
          </div>

          {showJsonPreview && (
            <pre className="island-scroll max-h-[180px] overflow-auto rounded-xl bg-black/70 p-3 font-mono-num text-[10.5px] leading-relaxed text-zinc-300 ring-1 ring-white/[0.08]">
              {shareModal.data.jsonPretty}
            </pre>
          )}
        </div>
      )}

      {/* Section A: Custom / Imported Skills */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-[12.5px] font-semibold text-zinc-200">
            自定义 / 已导入配方 ({customSkills.length})
          </h3>
        </div>

        {customSkills.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-6 text-center">
            <p className="text-[12px] font-medium text-zinc-300">尚未创建自定义 Skill 配方</p>
            <p className="mt-1 text-[11px] text-zinc-500">
              点击上方「新建 Skill 配方」打造你的专属工作流，或粘贴他人分享的 `ISLAND-SKILL-V1:...` 口令
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {customSkills.map((skill) => {
              const metaLabel = `${skill.executor.type === 'llm_vision' ? 'Vision' : 'Text'} · ${OUTPUT_MODE_LABELS[skill.output.mode]}`;
              return (
                <div
                  key={skill.id}
                  className="flex flex-col justify-between rounded-2xl bg-[#121317] p-3.5 ring-1 ring-white/[0.08]"
                >
                  <div className="flex items-start gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-500/12 text-sky-300 ring-1 ring-sky-400/25">
                      <SkillIcon name={skill.icon} className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          title={skill.name}
                          className="min-w-0 flex-1 truncate text-[13px] font-semibold text-zinc-100"
                        >
                          {skill.name}
                        </span>
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[9.5px] text-sky-300">
                          自定义
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-zinc-400">
                        {skill.description}
                      </p>
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5">
                    <span
                      title={metaLabel}
                      className="min-w-0 flex-1 truncate font-mono-num text-[10px] text-zinc-500"
                    >
                      {metaLabel}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleExport(skill)}
                        title="生成免密钥 .island 分享口令"
                        className="flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg bg-white/[0.07] px-2 py-1 text-[10.5px] text-zinc-200 hover:bg-white/[0.14]"
                      >
                        <Share2 className="h-3 w-3 shrink-0" />
                        <span>分享口令</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingDraft(draftFromManifest(skill))}
                        title="编辑"
                        className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(skill)}
                        title="删除"
                        className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-lg text-zinc-500 hover:bg-red-500/15 hover:text-red-300"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Section B: Built-in Official Skills */}
      <div className="space-y-2.5">
        <h3 className="text-[12.5px] font-semibold text-zinc-300">
          内置官方配方 ({builtinSkills.length})
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {builtinSkills.map((skill) => {
            const metaLabel = `${skill.executor.type === 'llm_vision' ? 'Vision' : 'Text'} · ${OUTPUT_MODE_LABELS[skill.output.mode]} · 只读`;
            return (
              <div
                key={skill.id}
                className="flex flex-col justify-between rounded-2xl bg-[#121317] p-3.5 ring-1 ring-white/[0.07]"
              >
                <div className="flex items-start gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white/[0.06] text-zinc-200 ring-1 ring-white/10">
                    <SkillIcon name={skill.icon} className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        title={skill.name}
                        className="min-w-0 flex-1 truncate text-[13px] font-semibold text-zinc-100"
                      >
                        {skill.name}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full bg-white/[0.07] px-1.5 py-0.5 text-[9.5px] text-zinc-400">
                        <Lock className="h-2.5 w-2.5 shrink-0" />
                        官方
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-zinc-400">
                      {skill.description}
                    </p>
                  </div>
                </div>

                <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5">
                  <span
                    title={metaLabel}
                    className="min-w-0 flex-1 truncate font-mono-num text-[10px] text-zinc-500"
                  >
                    {metaLabel}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleExport(skill)}
                    title="生成免密钥 .island 分享口令"
                    className="flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg bg-white/[0.06] px-2 py-1 text-[10.5px] text-zinc-300 hover:bg-white/[0.13] hover:text-zinc-100"
                  >
                    <Share2 className="h-3 w-3 shrink-0" />
                    <span>分享口令</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
