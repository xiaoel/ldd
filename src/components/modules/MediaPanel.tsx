import { useRef, type MouseEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity,
  CloudRain,
  Coffee,
  Disc3,
  Music2,
  Pause,
  Play,
  Radio,
  RotateCcw,
  SkipBack,
  SkipForward,
  Timer,
  VolumeX,
  Waves,
} from 'lucide-react';
import { useMediaStore } from '@/stores/media-store';
import { useSystemStore } from '@/stores/system-store';
import { formatDuration, safeAccentColor } from '@/lib/format';
import type { AmbientPreset } from '@/lib/ambient-noise';
import { AudioSpectrum } from '@/components/island/AudioSpectrum';

function formatKbps(kbps: number): string {
  if (!Number.isFinite(kbps) || kbps < 1) return '0K';
  if (kbps >= 1024) return `${(kbps / 1024).toFixed(1)}M`;
  return `${Math.round(kbps)}K`;
}

const AMBIENT_META: Record<AmbientPreset, { label: string; icon: typeof CloudRain }> = {
  off: { label: '白噪音', icon: VolumeX },
  rain: { label: '细雨', icon: CloudRain },
  cafe: { label: '咖啡馆', icon: Coffee },
  brown: { label: '深海', icon: Waves },
};

function SystemFocusStrip() {
  const metrics = useSystemStore((s) => s.metrics);
  const pomoRunning = useSystemStore((s) => s.pomoRunning);
  const pomoPhase = useSystemStore((s) => s.pomoPhase);
  const pomoRemainingSec = useSystemStore((s) => s.pomoRemainingSec);
  const togglePomodoro = useSystemStore((s) => s.togglePomodoro);
  const resetPomodoro = useSystemStore((s) => s.resetPomodoro);
  const ambientPreset = useSystemStore((s) => s.ambientPreset);
  const cycleAmbientPreset = useSystemStore((s) => s.cycleAmbientPreset);

  const amb = AMBIENT_META[ambientPreset];
  const AmbIcon = amb.icon;

  return (
    <div className="mt-2 flex items-center justify-between gap-2 rounded-xl bg-white/[0.035] px-2.5 py-1.5 ring-1 ring-white/[0.06]">
      {/* Live CPU / MEM / Net Telemetry */}
      <div className="flex items-center gap-2.5 font-mono-num text-[10px] text-zinc-400">
        <span className="inline-flex items-center gap-1 text-zinc-300">
          <Activity className="h-3 w-3 text-sky-400" />
          <span>CPU {metrics ? `${Math.round(metrics.cpuPercent)}%` : '--'}</span>
        </span>
        <span>MEM {metrics ? `${Math.round(metrics.memPercent)}%` : '--'}</span>
        <span className="text-zinc-500">
          ↓{metrics ? formatKbps(metrics.netDownKbps) : '--'} ↑
          {metrics ? formatKbps(metrics.netUpKbps) : '--'}
        </span>
      </div>

      {/* Pomodoro + Ambient White Noise Mini Controls */}
      <div className="flex items-center gap-1.5">
        <div className="flex items-center rounded-lg bg-black/40 p-0.5 ring-1 ring-white/[0.07]">
          <button
            type="button"
            onClick={togglePomodoro}
            title={pomoRunning ? '暂停番茄钟' : '启动专注番茄钟'}
            className={`flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 font-mono-num text-[10px] font-medium transition ${
              pomoRunning
                ? pomoPhase === 'focus'
                  ? 'bg-amber-400/20 text-amber-200'
                  : 'bg-emerald-400/20 text-emerald-200'
                : 'text-zinc-300 hover:bg-white/[0.08]'
            }`}
          >
            <Timer className="h-3 w-3" />
            <span>{formatDuration(pomoRemainingSec)}</span>
          </button>
          <button
            type="button"
            onClick={resetPomodoro}
            title="重置番茄钟"
            className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-md text-zinc-500 hover:text-zinc-200"
          >
            <RotateCcw className="h-2.5 w-2.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={cycleAmbientPreset}
          title="切换沉浸白噪音（关闭 / 细雨 / 咖啡馆 / 深海）"
          className={`flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-medium ring-1 transition ${
            ambientPreset !== 'off'
              ? 'bg-sky-500/15 text-sky-200 ring-sky-400/30 hover:bg-sky-500/25'
              : 'bg-white/[0.04] text-zinc-400 ring-white/[0.07] hover:bg-white/[0.09] hover:text-zinc-200'
          }`}
        >
          <AmbIcon className="h-3 w-3" />
          <span>{amb.label}</span>
        </button>
      </div>
    </div>
  );
}

export function MediaPanel() {
  const media = useMediaStore((s) => s.media);
  const control = useMediaStore((s) => s.control);
  const barRef = useRef<HTMLDivElement | null>(null);

  if (!media) {
    return (
      <div className="flex h-full w-full flex-col justify-between px-4 py-3">
        <div className="flex flex-1 items-center gap-4">
          <div className="flex h-[78px] w-[78px] shrink-0 items-center justify-center rounded-2xl bg-white/[0.04] ring-1 ring-white/[0.08]">
            <Disc3 className="h-8 w-8 text-zinc-600" />
          </div>
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="h-1.5 w-1.5 rounded-full bg-zinc-500" />
              <span className="text-[10.5px] font-medium text-zinc-400">系统媒体与专注控制中心</span>
            </div>
            <h3 className="text-[14.5px] font-semibold tracking-[-0.01em] text-zinc-100">
              当前暂无播放中的音视频
            </h3>
            <p className="max-w-[380px] text-[11px] leading-relaxed text-zinc-400">
              打开 Spotify、网易云、QQ 音乐、酷狗音乐或浏览器播放时自动同步封面频谱；下方可随时开启专注番茄钟与白噪音。
            </p>
          </div>
        </div>

        <SystemFocusStrip />
      </div>
    );
  }

  const accent = safeAccentColor(media.accentHex, '#E4E4E7');
  const hasDuration = media.durationSec > 0;
  const progressRatio = hasDuration
    ? Math.max(0, Math.min(1, media.positionSec / media.durationSec))
    : 0;

  const handleSeekClick = (e: MouseEvent<HTMLDivElement>) => {
    const rect = barRef.current?.getBoundingClientRect();
    if (!rect || !hasDuration) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    void control('seek', Math.round(ratio * media.durationSec));
  };

  return (
    <div className="relative flex h-full w-full flex-col justify-between overflow-hidden px-4 py-2.5">
      {/* Subtle low-saturation ambient cover glow */}
      <div
        className="pointer-events-none absolute -left-8 -top-8 h-36 w-36 rounded-full opacity-[0.16] blur-3xl transition-colors duration-500"
        style={{ background: accent }}
      />

      {/* Top row: Artwork + Metadata + Compact Transport */}
      <div className="relative flex items-center gap-3.5">
        <div className="relative h-[68px] w-[68px] shrink-0 overflow-hidden rounded-[14px] bg-zinc-900 ring-1 ring-white/14 shadow-[0_6px_18px_rgba(0,0,0,0.55)]">
          {media.coverBase64 ? (
            <img
              src={media.coverBase64}
              alt={media.title}
              className="h-full w-full object-cover"
              draggable={false}
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-zinc-900">
              <Disc3
                className={`h-7 w-7 text-zinc-400 ${media.isPlaying ? 'animate-spin' : ''}`}
                style={{ animationDuration: '6s' }}
              />
            </div>
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-white/[0.06] px-2 py-0.5 text-[9.5px] font-medium text-zinc-300 ring-1 ring-white/[0.07]">
              <Radio className="h-2.5 w-2.5 text-zinc-400" />
              {media.appName}
            </span>
            <AudioSpectrum isPlaying={media.isPlaying} accentHex={media.accentHex} />
          </div>

          <h3 className="truncate text-[14.5px] font-semibold tracking-[-0.015em] text-zinc-50">
            {media.title}
          </h3>
          <p className="truncate text-[11.5px] text-zinc-400">
            {media.artist}
            {media.album ? ` · ${media.album}` : ''}
          </p>
        </div>

        {/* Transport Controls */}
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => void control('prev')}
            title="上一首"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-zinc-300 transition hover:bg-white/10 hover:text-white active:scale-90"
          >
            <SkipBack className="h-3.5 w-3.5 fill-current" />
          </button>

          <button
            type="button"
            onClick={() => void control('play_pause')}
            title={media.isPlaying ? '暂停' : '播放'}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-zinc-100 text-zinc-950 shadow-[0_4px_12px_rgba(0,0,0,0.4)] transition hover:bg-white active:scale-92"
          >
            {media.isPlaying ? (
              <Pause className="h-3.5 w-3.5 fill-current" />
            ) : (
              <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />
            )}
          </button>

          <button
            type="button"
            onClick={() => void control('next')}
            title="下一首"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-zinc-300 transition hover:bg-white/10 hover:text-white active:scale-90"
          >
            <SkipForward className="h-3.5 w-3.5 fill-current" />
          </button>
        </div>
      </div>

      {/* Synchronized Current Lyric Highlight Line (NetEase / Web / SMTC) */}
      {media.lyricLine && media.lyricLine.trim().length > 0 && (
        <div className="relative mt-1.5 flex h-[24px] items-center gap-1.5 overflow-hidden rounded-lg bg-white/[0.065] px-2.5 ring-1 ring-white/[0.10]">
          <Music2 className="h-3 w-3 shrink-0 opacity-90" style={{ color: accent }} />
          <div className="min-w-0 flex-1 overflow-hidden">
            <AnimatePresence mode="wait" initial={false}>
              <motion.p
                key={media.lyricLine}
                initial={{ opacity: 0.35, y: 3 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -3 }}
                transition={{ duration: 0.14, ease: 'easeOut' }}
                className="truncate text-[11px] font-medium tracking-[0.01em] text-white/95"
                style={{ textShadow: '0 1px 3px rgba(0, 0, 0, 0.65)' }}
              >
                {media.lyricLine}
              </motion.p>
            </AnimatePresence>
          </div>
        </div>
      )}

      {/* Scrubbable Progress Bar (or soft breathing/flowing indicator when duration <= 0) */}
      <div className="relative mt-1.5 flex items-center gap-2">
        <span className="font-mono-num w-8 text-right text-[10px] text-zinc-400">
          {formatDuration(media.positionSec)}
        </span>
        <div
          ref={barRef}
          onClick={hasDuration ? handleSeekClick : undefined}
          role={hasDuration ? 'slider' : undefined}
          aria-label="播放进度"
          aria-valuemin={hasDuration ? 0 : undefined}
          aria-valuemax={hasDuration ? Math.round(media.durationSec) : undefined}
          aria-valuenow={hasDuration ? Math.round(media.positionSec) : undefined}
          aria-disabled={!hasDuration}
          tabIndex={hasDuration ? 0 : -1}
          className={`group relative flex h-3.5 flex-1 items-center ${
            hasDuration ? 'cursor-pointer' : 'cursor-default'
          }`}
        >
          <div
            className={`h-[3.5px] w-full overflow-hidden rounded-full bg-white/12 ${
              hasDuration ? 'transition-[height] group-hover:h-[5px]' : ''
            }`}
          >
            {hasDuration ? (
              <div
                className="h-full rounded-full transition-[width] duration-200"
                style={{
                  width: `${progressRatio * 100}%`,
                  backgroundColor: accent,
                }}
              />
            ) : (
              <motion.div
                className="h-full w-[42%] rounded-full"
                style={{
                  background: `linear-gradient(90deg, transparent 0%, ${accent} 50%, transparent 100%)`,
                }}
                animate={
                  media.isPlaying
                    ? { x: ['-100%', '240%'], opacity: [0.45, 0.88, 0.45] }
                    : { x: '69%', opacity: [0.25, 0.52, 0.25] }
                }
                transition={{
                  duration: media.isPlaying ? 2.0 : 2.6,
                  repeat: Infinity,
                  ease: 'easeInOut',
                }}
              />
            )}
          </div>
          {hasDuration && (
            <span
              className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 rounded-full bg-white opacity-0 shadow transition-opacity group-hover:opacity-100"
              style={{ left: `${progressRatio * 100}%` }}
            />
          )}
        </div>
        <span className="font-mono-num w-8 text-[10px] text-zinc-500">
          {hasDuration ? formatDuration(media.durationSec) : '--:--'}
        </span>
      </div>

      {/* Live System Telemetry + Pomodoro + White Noise Strip */}
      <SystemFocusStrip />
    </div>
  );
}
