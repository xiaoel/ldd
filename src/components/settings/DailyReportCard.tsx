import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  RefreshCw,
  Shield,
  ShieldCheck,
  Sparkles,
  Timer,
} from 'lucide-react';
import { COMMANDS, type DailyStatsSummary } from '@contracts/ipc';
import { invokeCommand } from '@/lib/tauri-bridge';
import { resolveCompanionDisplayName } from '@/components/island/CompanionSprite';
import { useCompanionStore } from '@/stores/companion-store';
import { useSettingsStore } from '@/stores/settings-store';
import { copyToClipboard } from '@/lib/format';

interface DailyReportCardProps {
  onToast: (msg: string, isError?: boolean) => void;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function renderReportCanvas(params: {
  stats: DailyStatsSummary;
  focusMins: number;
  companionName: string;
  dateStr: string;
}): HTMLCanvasElement {
  // 2x HiDPI 4:5 vertical obsidian report card (960x1200) ideal for Xiaohongshu
  const canvas = document.createElement('canvas');
  canvas.width = 960;
  canvas.height = 1200;
  const ctx = canvas.getContext('2d')!;

  // Background deep obsidian gradient
  const bg = ctx.createLinearGradient(0, 0, 0, 1200);
  bg.addColorStop(0, '#0E1014');
  bg.addColorStop(0.45, '#09090B');
  bg.addColorStop(1, '#050507');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 960, 1200);

  // Subtle cold-silver top reflection (strictly no purple/neon slop)
  const glow = ctx.createRadialGradient(480, 90, 20, 480, 120, 460);
  glow.addColorStop(0, 'rgba(226, 232, 240, 0.12)');
  glow.addColorStop(0.55, 'rgba(56, 189, 248, 0.045)');
  glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 960, 620);

  // Outer precision border frame
  drawRoundedRect(ctx, 40, 40, 880, 1120, 42);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.11)';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Top Dynamic Island Capsule Emblem
  drawRoundedRect(ctx, 350, 92, 260, 46, 23);
  ctx.fillStyle = '#040405';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(386, 115, 6, 0, Math.PI * 2);
  ctx.fillStyle = '#34D399';
  ctx.fill();

  ctx.fillStyle = '#F4F4F5';
  ctx.font = '600 20px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('IslandAI · 算力战报', 494, 122);

  // Title & Date
  ctx.textAlign = 'left';
  ctx.fillStyle = '#FAFAFA';
  ctx.font = '700 46px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif';
  ctx.fillText('今日专注 & AI 协同', 84, 236);

  ctx.fillStyle = '#A1A1AA';
  ctx.font = '500 22px ui-monospace, "SF Mono", Consolas, monospace';
  ctx.fillText(`${params.dateStr}  ·  搭子：${params.companionName}`, 84, 280);

  // 4 Hero Stat Cards (2x2 grid)
  const cards = [
    {
      label: 'AI SKILL 运算',
      value: `${params.stats.skillRunsToday}`,
      unit: '次',
      accent: '#38BDF8',
      sub: 'Magic Slot 流式管道',
    },
    {
      label: 'MCP 安全审批',
      value: `${params.stats.approvalsHandledToday}`,
      unit: '次',
      accent: '#F87171',
      sub: '高危指令人工护航',
    },
    {
      label: '门卫静默降噪',
      value: `${params.stats.foldedMessagesToday}`,
      unit: '条',
      accent: '#FBBF24',
      sub: `透传紧急 ${params.stats.urgentAlertsToday} 条`,
    },
    {
      label: '连续专注时长',
      value: `${params.focusMins}`,
      unit: 'min',
      accent: '#34D399',
      sub: '无打扰深度心流',
    },
  ];

  cards.forEach((card, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = 84 + col * 408;
    const y = 340 + row * 256;
    const w = 384;
    const h = 232;

    drawRoundedRect(ctx, x, y, w, h, 28);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.038)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.095)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Accent indicator dot
    ctx.beginPath();
    ctx.arc(x + 34, y + 40, 6, 0, Math.PI * 2);
    ctx.fillStyle = card.accent;
    ctx.fill();

    ctx.fillStyle = '#A1A1AA';
    ctx.font = '600 20px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif';
    ctx.fillText(card.label, x + 52, y + 47);

    ctx.fillStyle = '#FAFAFA';
    ctx.font = '700 72px ui-monospace, "SF Mono", Consolas, monospace';
    ctx.fillText(card.value, x + 32, y + 144);
    const valWidth = ctx.measureText(card.value).width;

    ctx.fillStyle = '#71717A';
    ctx.font = '500 24px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif';
    ctx.fillText(card.unit, x + 42 + valWidth, y + 140);

    ctx.fillStyle = '#71717A';
    ctx.font = '400 18px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif';
    ctx.fillText(card.sub, x + 32, y + 194);
  });

  // Ecosystem Summary Strip
  drawRoundedRect(ctx, 84, 876, 792, 128, 24);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const ecoItems = [
    ['自定义配方胶囊', `${params.stats.customSkillCount} 个`],
    ['AirShelf 暂存素材', `${params.stats.shelfItemCount} 项`],
    ['剪贴板历史沉淀', `${params.stats.clipboardItemCount} 条`],
  ];
  ecoItems.forEach(([title, val], idx) => {
    const cx = 216 + idx * 264;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#71717A';
    ctx.font = '500 18px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif';
    ctx.fillText(title, cx, 926);
    ctx.fillStyle = '#F4F4F5';
    ctx.font = '700 28px ui-monospace, "SF Mono", Consolas, monospace';
    ctx.fillText(val, cx, 970);
  });

  // Footer Watermark
  ctx.textAlign = 'left';
  ctx.fillStyle = '#52525B';
  ctx.font = '500 18px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif';
  ctx.fillText('把复杂留在幕后，把克制留在屏幕顶缘。', 84, 1106);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#A1A1AA';
  ctx.font = '600 19px ui-monospace, "SF Mono", Consolas, monospace';
  ctx.fillText('IslandAI v1.0', 876, 1106);

  return canvas;
}

export function DailyReportCard({ onToast }: DailyReportCardProps) {
  const continuousActiveMins = useCompanionStore((s) => s.continuousActiveMins);
  const customCompanions = useCompanionStore((s) => s.customCompanions);
  const companionPreset = useSettingsStore((s) => s.settings.layout.companionPreset);

  const [stats, setStats] = useState<DailyStatsSummary>({
    skillRunsToday: 0,
    approvalsHandledToday: 0,
    foldedMessagesToday: 0,
    urgentAlertsToday: 0,
    customSkillCount: 0,
    shelfItemCount: 0,
    clipboardItemCount: 0,
  });
  const [loading, setLoading] = useState(false);
  const [copiedCopy, setCopiedCopy] = useState(false);

  const loadStats = useCallback(async () => {
    setLoading(true);
    try {
      const data = await invokeCommand(COMMANDS.STATS_GET_DAILY);
      setStats(data);
    } catch {
      // Keep existing values
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  const dateStr = new Date().toISOString().slice(0, 10);
  const focusMins = Math.max(continuousActiveMins, 25);
  const companionName = resolveCompanionDisplayName(companionPreset, customCompanions);

  const handleDownloadPng = () => {
    try {
      const canvas = renderReportCanvas({
        stats,
        focusMins,
        companionName,
        dateStr,
      });
      const url = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url;
      a.download = `IslandAI_Report_${dateStr}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      onToast('2x 高清战报 PNG 已生成并开始下载');
    } catch {
      onToast('生成战报图片失败', true);
    }
  };

  const handleCopyXhsPost = async () => {
    const post =
      `今日桌面 AI 协同战报（${dateStr}）✨\n` +
      `把灵动岛装到电脑顶部后，今天一共：\n` +
      `• 拖拽 Magic Slot 跑完 ${stats.skillRunsToday} 次 AI 技能管道\n` +
      `• 顶部红色闸门人工把关 ${stats.approvalsHandledToday} 次 Agent 高危命令\n` +
      `• AI 降噪门卫帮我静默拦截了 ${stats.foldedMessagesToday} 条水群杂讯\n` +
      `• 跟着「${companionName}」稳稳专注了 ${focusMins} 分钟\n\n` +
      `不切窗口、不抢焦点，工作效率直接拉满。#IslandAI #桌面美学 #AI工作流`;

    const ok = await copyToClipboard(post);
    if (ok) {
      setCopiedCopy(true);
      onToast('小红书战报文案已复制到剪贴板');
      window.setTimeout(() => setCopiedCopy(false), 1800);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[12px] text-zinc-400">
          基于本地 SQLite 实时统计生成，支持导出 960×1200（2x 高清 4:5）暗黑拟物战报图直接分享。
        </p>
        <button
          type="button"
          disabled={loading}
          onClick={() => void loadStats()}
          className="flex shrink-0 cursor-pointer items-center gap-1 rounded-xl bg-white/[0.06] px-2.5 py-1.5 text-[11.5px] text-zinc-300 ring-1 ring-white/[0.08] hover:bg-white/[0.12]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>刷新数据</span>
        </button>
      </div>

      {/* Live Obsidian Report Card Preview */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-b from-[#111318] via-[#090A0D] to-[#060608] p-6 ring-1 ring-white/[0.11] shadow-[0_20px_50px_rgba(0,0,0,0.7)]">
        <div className="pointer-events-none absolute left-1/2 top-0 h-32 w-80 -translate-x-1/2 rounded-full bg-white/[0.06] blur-3xl" />

        <div className="relative flex items-center justify-between">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full bg-black/70 px-3 py-1 text-[11px] font-medium text-zinc-200 ring-1 ring-white/15">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              <span>IslandAI · 今日专注与算力战报</span>
            </div>
            <h3 className="mt-3 text-[20px] font-bold tracking-[-0.02em] text-zinc-50">
              {dateStr} 桌面协同成果
            </h3>
            <p className="mt-0.5 font-mono-num text-[11.5px] text-zinc-400">
              今日搭子：{companionName}
            </p>
          </div>
          <span className="font-mono-num rounded-xl bg-white/[0.05] px-2.5 py-1 text-[11px] text-zinc-400 ring-1 ring-white/[0.08]">
            960×1200 · 2x PNG
          </span>
        </div>

        <div className="relative mt-5 grid grid-cols-2 gap-3">
          <div className="rounded-2xl bg-white/[0.035] p-4 ring-1 ring-white/[0.08]">
            <div className="flex items-center gap-1.5 text-[11.5px] text-zinc-400">
              <Sparkles className="h-3.5 w-3.5 text-sky-400" />
              <span>AI Skill 运算</span>
            </div>
            <div className="mt-2 flex items-baseline gap-1">
              <span className="font-mono-num text-[32px] font-bold text-zinc-50">
                {stats.skillRunsToday}
              </span>
              <span className="text-[12px] text-zinc-500">次</span>
            </div>
          </div>

          <div className="rounded-2xl bg-white/[0.035] p-4 ring-1 ring-white/[0.08]">
            <div className="flex items-center gap-1.5 text-[11.5px] text-zinc-400">
              <ShieldCheck className="h-3.5 w-3.5 text-red-400" />
              <span>MCP 安全审批</span>
            </div>
            <div className="mt-2 flex items-baseline gap-1">
              <span className="font-mono-num text-[32px] font-bold text-zinc-50">
                {stats.approvalsHandledToday}
              </span>
              <span className="text-[12px] text-zinc-500">次</span>
            </div>
          </div>

          <div className="rounded-2xl bg-white/[0.035] p-4 ring-1 ring-white/[0.08]">
            <div className="flex items-center gap-1.5 text-[11.5px] text-zinc-400">
              <Shield className="h-3.5 w-3.5 text-amber-300" />
              <span>门卫静默降噪</span>
            </div>
            <div className="mt-2 flex items-baseline gap-1">
              <span className="font-mono-num text-[32px] font-bold text-zinc-50">
                {stats.foldedMessagesToday}
              </span>
              <span className="text-[12px] text-zinc-500">
                条（透传 {stats.urgentAlertsToday}）
              </span>
            </div>
          </div>

          <div className="rounded-2xl bg-white/[0.035] p-4 ring-1 ring-white/[0.08]">
            <div className="flex items-center gap-1.5 text-[11.5px] text-zinc-400">
              <Timer className="h-3.5 w-3.5 text-emerald-400" />
              <span>连续专注时长</span>
            </div>
            <div className="mt-2 flex items-baseline gap-1">
              <span className="font-mono-num text-[32px] font-bold text-zinc-50">
                {focusMins}
              </span>
              <span className="text-[12px] text-zinc-500">min</span>
            </div>
          </div>
        </div>

        <div className="relative mt-3 grid grid-cols-3 divide-x divide-white/[0.07] rounded-2xl bg-white/[0.025] py-3 text-center ring-1 ring-white/[0.07]">
          <div>
            <div className="text-[10.5px] text-zinc-500">自定义胶囊</div>
            <div className="mt-0.5 font-mono-num text-[14px] font-semibold text-zinc-100">
              {stats.customSkillCount}
            </div>
          </div>
          <div>
            <div className="text-[10.5px] text-zinc-500">AirShelf 暂存</div>
            <div className="mt-0.5 font-mono-num text-[14px] font-semibold text-zinc-100">
              {stats.shelfItemCount}
            </div>
          </div>
          <div>
            <div className="text-[10.5px] text-zinc-500">剪贴板沉淀</div>
            <div className="mt-0.5 font-mono-num text-[14px] font-semibold text-zinc-100">
              {stats.clipboardItemCount}
            </div>
          </div>
        </div>
      </div>

      {/* Export Actions */}
      <div className="flex items-center justify-end gap-2.5">
        <button
          type="button"
          onClick={() => void handleCopyXhsPost()}
          className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-white/[0.08] px-4 py-2 text-[12px] font-medium text-zinc-100 ring-1 ring-white/10 transition hover:bg-white/[0.15]"
        >
          {copiedCopy ? (
            <>
              <Check className="h-3.5 w-3.5 text-emerald-400" />
              <span>已复制文案</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" />
              <span>复制小红书战报文案</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={handleDownloadPng}
          className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-zinc-100 px-4 py-2 text-[12px] font-semibold text-zinc-950 transition hover:bg-white active:scale-97"
        >
          <Download className="h-3.5 w-3.5" />
          <span>下载 PNG 战报图</span>
        </button>
      </div>
    </div>
  );
}
