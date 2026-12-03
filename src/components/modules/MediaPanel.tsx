import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity,
  CloudRain,
  Coffee,
  Disc3,
  EyeOff,
  Mic,
  Music2,
  Pause,
  Play,
  Radio,
  RotateCcw,
  SkipBack,
  SkipForward,
  Sparkles,
  Timer,
  VolumeX,
  Waves,
} from 'lucide-react';
import type {
  BuiltinCompanionPreset,
  CompanionPreset,
  MediaSnapshot,
} from '@contracts/ipc';
import { useMediaStore } from '@/stores/media-store';
import { useSystemStore } from '@/stores/system-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useTeleprompterStore } from '@/stores/teleprompter-store';
import { useMeetingStore } from '@/stores/meeting-store';
import { deriveCompanionMood, useCompanionStore } from '@/stores/companion-store';
import { formatDuration, safeAccentColor } from '@/lib/format';
import type { AmbientPreset } from '@/lib/ambient-noise';
import {
  computeWorkLifeSnapshot,
  DEFAULT_WORKLIFE_SETTINGS,
  formatCountdownHMS,
  formatCurrency,
} from '@/lib/worklife';
import { AudioSpectrum } from '@/components/island/AudioSpectrum';
import {
  BUILTIN_COMPANION_ITEMS,
  CompanionSprite,
} from '@/components/island/CompanionSprite';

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

const SHORT_COMPANION_LABELS: Partial<Record<BuiltinCompanionPreset, string>> = {
  cat: '赛博猫',
  shiba: '柴犬',
  panda: '熊猫',
  orb: '光球',
  bot: '机甲',
};

const STAGE_BUILTIN_COMPANIONS = BUILTIN_COMPANION_ITEMS.filter(
  (item) => item.id !== 'none',
);

function CompanionSingStage({ media }: { media: MediaSnapshot | null }) {
  const companionPreset = useSettingsStore((s) => s.settings.layout.companionPreset);
  const customCompanions = useCompanionStore((s) => s.customCompanions);
  const singAutoEnabled = useCompanionStore((s) => s.singAutoEnabled);
  const setSingAutoEnabled = useCompanionStore((s) => s.setSingAutoEnabled);
  const singAutoActive = useCompanionStore((s) => s.singAutoActive);
  const singMicEnabled = useCompanionStore((s) => s.singMicEnabled);
  const singMicStarting = useCompanionStore((s) => s.singMicStarting);
  const toggleSingMic = useCompanionStore((s) => s.toggleSingMic);
  const singMicLevel = useCompanionStore((s) => s.singMicLevel);
  const singMicError = useCompanionStore((s) => s.singMicError);
  const singMouthOpen = useCompanionStore((s) => s.singMouthOpen);
  const singEnergy = useCompanionStore((s) => s.singEnergy);
  const activityLevel = useCompanionStore((s) => s.activityLevel);
  const hydrateSuggested = useCompanionStore((s) => s.hydrateSuggested);
  const pettingActive = useCompanionStore((s) => s.pettingActive);
  const petCompanion = useCompanionStore((s) => s.petCompanion);
  const pomoRunning = useSystemStore((s) => s.pomoRunning);

  const isSinging = singAutoActive || singMicEnabled;
  const companionMood = deriveCompanionMood({
    hasPendingApproval: false,
    hasErrorAgent: false,
    isSkillRunning: false,
    hasActiveAgent: false,
    hydrateSuggested,
    pettingActive,
    isSinging,
    activityLevel: pomoRunning && activityLevel === 'idle' ? 'flow' : activityLevel,
    isMediaPlaying: Boolean(media?.isPlaying),
  });

  const accent = safeAccentColor(media?.accentHex, '#38BDF8');
  const haloEnergy = isSinging
    ? Math.max(singEnergy, singMicEnabled ? singMicLevel : 0)
    : 0;
  const ringScale = 0.94 + haloEnergy * 0.24;
  const micBarPct = Math.max(6, Math.min(100, Math.round(singMicLevel * 100)));

  const stageHint =
    companionPreset === 'none'
      ? '当前未选萌宠 · 点击下方快速选一只陪唱'
      : singMicEnabled && singMicLevel > 0.04
        ? '麦克风收音合唱中 ♪'
        : singMicEnabled
          ? '收音已就绪 · 开口即可一起唱'
          : singAutoActive
            ? '歌词节奏跟唱中 ♪'
            : media?.isPlaying
              ? '听歌待命中 · 可随时开麦合唱'
              : '可点击开麦试唱，或播放音乐自动跟唱';

  const switchCompanion = (presetId: CompanionPreset) => {
    void useSettingsStore
      .getState()
      .updateSettings({ layout: { companionPreset: presetId } })
      .catch(() => {});
  };

  return (
    <div className="relative mt-1.5 flex items-center gap-3 rounded-2xl bg-white/[0.04] px-2.5 py-2 ring-1 ring-white/[0.08]">
      {/* Stage Left: 72px XL Companion + Reactive Soundwave Halo */}
      <div className="relative flex h-[76px] w-[76px] shrink-0 items-center justify-center rounded-2xl bg-black/40 ring-1 ring-white/[0.07]">
        {/* Outer reactive acoustic glow */}
        <div
          className="pointer-events-none absolute inset-0 rounded-2xl blur-md transition-all duration-100"
          style={{
            background: singMicEnabled ? '#34D399' : accent,
            opacity: isSinging ? 0.14 + haloEnergy * 0.28 : 0.03,
            transform: `scale(${ringScale})`,
          }}
        />
        {/* Crisp outer acoustic pulse ring */}
        <div
          className="pointer-events-none absolute inset-[3px] rounded-xl border transition-transform duration-100"
          style={{
            borderColor: singMicEnabled
              ? 'rgba(52, 211, 153, 0.65)'
              : isSinging
                ? accent
                : 'rgba(255, 255, 255, 0.08)',
            opacity: isSinging ? 0.45 + haloEnergy * 0.5 : 0.35,
            transform: `scale(${0.95 + haloEnergy * 0.14})`,
          }}
        />

        {companionPreset === 'none' ? (
          <div className="relative flex h-12 w-12 flex-col items-center justify-center rounded-full border border-dashed border-white/20 text-zinc-500">
            <Sparkles className="h-4 w-4 text-zinc-400" />
            <span className="mt-0.5 text-[8.5px]">选宠</span>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => void petCompanion(companionMood)}
            title="点我摸摸头互动"
            className="relative flex cursor-pointer items-center justify-center rounded-full transition-transform hover:scale-105 active:scale-95 focus:outline-none"
          >
            <CompanionSprite
              preset={companionPreset}
              mood={companionMood}
              size="xl"
              accentHex={media?.accentHex}
              mouthOpen={singMouthOpen}
              singEnergy={singEnergy}
              customCompanions={customCompanions}
            />
          </button>
        )}

        {isSinging && companionPreset !== 'none' && (
          <motion.span
            initial={{ scale: 0.7, opacity: 0 }}
            animate={{ scale: 1, opacity: 1, y: [0, -2, 0] }}
            transition={{ y: { duration: 1.1, repeat: Infinity, ease: 'easeInOut' } }}
            className={`pointer-events-none absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full text-[10px] shadow-md ring-1 ${
              singMicEnabled
                ? 'bg-emerald-500/90 text-zinc-950 ring-emerald-300/60'
                : 'bg-zinc-100/90 text-zinc-950 ring-white/50'
            }`}
          >
            ♪
          </motion.span>
        )}
      </div>

      {/* Stage Right: Mic Sing Button + Auto-Sing Capsule + Quick Pet Switcher */}
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        {/* Top Row: Stage Hint + Primary Controls */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                singMicEnabled
                  ? 'bg-emerald-400 animate-pulse'
                  : singAutoActive
                    ? 'bg-sky-400 animate-pulse'
                    : 'bg-zinc-500'
              }`}
            />
            <span
              className={`truncate text-[10.5px] font-medium ${
                companionPreset === 'none' ? 'text-amber-300/95' : 'text-zinc-300'
              }`}
            >
              {stageHint}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {/* One-Click Mic Sing-Along Button */}
            <button
              type="button"
              disabled={singMicStarting}
              onClick={() => void toggleSingMic()}
              title={
                singMicStarting
                  ? '正在连接麦克风…'
                  : singMicEnabled
                    ? '关闭麦克风合唱'
                    : '开启麦克风实时收音合唱'
              }
              className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10.5px] font-medium ring-1 transition ${
                singMicStarting
                  ? 'cursor-wait bg-emerald-500/12 text-emerald-200/80 ring-emerald-400/30 opacity-75'
                  : singMicEnabled
                    ? 'cursor-pointer bg-emerald-500/20 text-emerald-200 ring-emerald-400/45 hover:bg-emerald-500/30 active:scale-95'
                    : 'cursor-pointer bg-white/[0.08] text-zinc-200 ring-white/[0.12] hover:bg-white/[0.14] hover:text-white active:scale-95'
              }`}
            >
              <Mic
                className={`h-3 w-3 shrink-0 ${
                  singMicStarting
                    ? 'animate-pulse text-emerald-300/80'
                    : singMicEnabled
                      ? 'text-emerald-300'
                      : 'text-zinc-300'
                }`}
              />
              <span>
                {singMicStarting ? '连接中…' : singMicEnabled ? '收音中' : '麦克风合唱'}
              </span>
              {singMicEnabled && !singMicStarting && (
                <span className="h-1.5 w-8 overflow-hidden rounded-full bg-black/50 ring-1 ring-white/10">
                  <span
                    className="block h-full rounded-full bg-emerald-400 transition-[width] duration-75"
                    style={{ width: `${micBarPct}%` }}
                  />
                </span>
              )}
            </button>

            {/* Auto Lyric Sing-Along Toggle Capsule */}
            <button
              type="button"
              onClick={() => setSingAutoEnabled(!singAutoEnabled)}
              title="开启或关闭根据歌词节奏自动张嘴跟唱"
              className={`flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[10.5px] font-medium ring-1 transition active:scale-95 ${
                singAutoEnabled
                  ? 'bg-sky-500/18 text-sky-200 ring-sky-400/40 hover:bg-sky-500/26'
                  : 'bg-white/[0.04] text-zinc-400 ring-white/[0.08] hover:bg-white/[0.09] hover:text-zinc-200'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  singAutoEnabled ? 'bg-sky-300' : 'bg-zinc-600'
                }`}
              />
              <span>歌词跟唱</span>
            </button>
          </div>
        </div>

        {/* Compact Mic Error Message */}
        {singMicError && (
          <p className="truncate text-[10px] text-red-400" title={singMicError}>
            {singMicError}
          </p>
        )}

        {/* Quick Pet Switcher Bar */}
        <div className="flex items-center gap-1 overflow-x-auto pt-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {STAGE_BUILTIN_COMPANIONS.map((item) => {
            const active = companionPreset === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => switchCompanion(item.id)}
                title={`${item.label} · ${item.desc}`}
                className={`flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ring-1 transition ${
                  active
                    ? 'bg-white/16 text-zinc-50 ring-white/30 shadow-sm'
                    : 'bg-black/25 text-zinc-400 ring-white/[0.07] hover:bg-white/[0.08] hover:text-zinc-200'
                }`}
              >
                <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center overflow-hidden">
                  <span className="scale-[0.58]">
                    <CompanionSprite
                      preset={item.id}
                      mood={active && isSinging ? 'singing' : active ? 'happy' : 'idle'}
                      size="sm"
                      customCompanions={customCompanions}
                    />
                  </span>
                </span>
                <span>{SHORT_COMPANION_LABELS[item.id] ?? item.label}</span>
              </button>
            );
          })}

          {customCompanions.map((item) => {
            const presetId: CompanionPreset = item.id.startsWith('custom:')
              ? (item.id as CompanionPreset)
              : `custom:${item.id}`;
            const active = companionPreset === presetId;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => switchCompanion(presetId)}
                title={item.name}
                className={`flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ring-1 transition ${
                  active
                    ? 'bg-white/16 text-zinc-50 ring-white/30 shadow-sm'
                    : 'bg-black/25 text-zinc-400 ring-white/[0.07] hover:bg-white/[0.08] hover:text-zinc-200'
                }`}
              >
                <img
                  src={item.idleImageDataUrl}
                  alt={item.name}
                  className="h-3.5 w-3.5 shrink-0 rounded-full object-cover ring-1 ring-white/20"
                  draggable={false}
                />
                <span className="max-w-[56px] truncate">{item.name}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function WorkLifeStrip() {
  const worklife = useSettingsStore((s) => s.settings.worklife ?? DEFAULT_WORKLIFE_SETTINGS);
  const avState = useTeleprompterStore((s) => s.avState);
  const isTeleprompterOpen = useTeleprompterStore((s) => s.isOpen);
  const captureProtected = useTeleprompterStore((s) => s.captureProtected);
  const isMeetingRecording = useMeetingStore((s) => s.recorder.isRecording);
  const singMicEnabled = useCompanionStore((s) => s.singMicEnabled);
  const tapWoodenFish = useSystemStore((s) => s.tapWoodenFish);

  const [now, setNow] = useState(() => new Date());
  const [tapBounce, setTapBounce] = useState(0);

  useEffect(() => {
    if (!worklife.enabled) return;
    setNow(new Date());
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, [worklife.enabled]);

  const effectiveMicActive = avState.micActive && !singMicEnabled;
  const isPrivacyHidden = Boolean(
    worklife.hideInMeetingOrShare &&
      (avState.cameraActive ||
        effectiveMicActive ||
        isTeleprompterOpen ||
        captureProtected === true ||
        isMeetingRecording),
  );

  const snap = computeWorkLifeSnapshot(worklife, now);
  const pct = Math.round(snap.progressRatio * 100);

  const handleTapFish = () => {
    setTapBounce((v) => v + 1);
    void tapWoodenFish();
  };

  return (
    <div className="mt-1.5 flex items-center justify-between gap-2.5 rounded-xl bg-white/[0.035] px-2.5 py-1.5 ring-1 ring-white/[0.06]">
      {!worklife.enabled ? (
        <div className="flex min-w-0 flex-1 items-center gap-2 text-[10.5px] text-zinc-500">
          <span>打工人下班计时已暂停</span>
        </div>
      ) : isPrivacyHidden ? (
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[10.5px] text-zinc-400">
          <EyeOff className="h-3 w-3 shrink-0 text-amber-300/80" />
          <span className="truncate">会议 / 共享屏幕防社死隐身中</span>
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center justify-between gap-2 text-[10.5px]">
              <span className="flex items-center gap-1.5 truncate">
                {snap.phase === 'rest_day' ? (
                  <span className="font-medium text-emerald-300">双休充电中</span>
                ) : snap.phase === 'after_work' ? (
                  <>
                    <span className="font-semibold text-amber-300">已下班 🎉</span>
                    <span className="font-mono-num text-[10px] text-zinc-400">
                      +{formatCountdownHMS(snap.overtimeSec)}
                    </span>
                  </>
                ) : snap.phase === 'before_work' ? (
                  <>
                    <span className="text-zinc-400">距上班</span>
                    <span className="font-mono-num font-medium text-zinc-200">
                      {formatCountdownHMS(snap.untilWorkSec)}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="text-zinc-400">
                      {snap.isLunchBreak ? '午休中 · 距下班' : '距下班'}
                    </span>
                    <span className="font-mono-num font-semibold text-zinc-100">
                      {formatCountdownHMS(snap.remainingSec)}
                    </span>
                  </>
                )}
              </span>

              {worklife.showEarnings && snap.phase !== 'rest_day' && (
                <span
                  className={`font-mono-num shrink-0 font-semibold ${
                    snap.phase === 'after_work' ? 'text-amber-300' : 'text-emerald-300'
                  }`}
                >
                  今日已赚 {formatCurrency(snap.todayEarned, 2)}
                </span>
              )}
            </div>

            <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/10">
              <div
                className={`h-full rounded-full transition-[width] duration-500 ${
                  snap.phase === 'after_work'
                    ? 'bg-amber-400'
                    : snap.isLunchBreak
                      ? 'bg-sky-400/80'
                      : 'bg-emerald-400/90'
                }`}
                style={{ width: `${snap.phase === 'rest_day' ? 100 : Math.max(2, pct)}%` }}
              />
            </div>
          </div>
        </div>
      )}

      <motion.button
        key={tapBounce > 0 ? 'fish-tapped' : 'fish-idle'}
        type="button"
        whileTap={{ scale: 0.9 }}
        animate={tapBounce > 0 ? { scale: [0.92, 1.06, 1] } : undefined}
        transition={{ duration: 0.18 }}
        onClick={handleTapFish}
        title={`敲赛博木鱼（快捷键 ${worklife.woodenFishShortcut || 'Alt+Shift+M'}）`}
        className="flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg bg-amber-500/12 px-2 py-1 text-[10.5px] font-medium text-amber-200 ring-1 ring-amber-400/25 transition hover:bg-amber-500/22"
      >
        <span>🪵</span>
        <span>木鱼</span>
        <span className="font-mono-num text-[10px] text-amber-300/90">
          (功德 {worklife.woodenFishCount ?? 0})
        </span>
      </motion.button>
    </div>
  );
}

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
    <div className="mt-1.5 flex items-center justify-between gap-2 rounded-xl bg-white/[0.035] px-2.5 py-1.5 ring-1 ring-white/[0.06]">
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
      <div className="flex h-full w-full flex-col justify-between px-4 py-2">
        <div>
          <div className="flex items-center gap-3 rounded-xl bg-white/[0.03] px-2.5 py-1.5 ring-1 ring-white/[0.06]">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white/[0.05] ring-1 ring-white/[0.08]">
              <Disc3 className="h-4 w-4 text-zinc-500" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h3 className="truncate text-[12.5px] font-semibold tracking-[-0.01em] text-zinc-100">
                  当前暂无播放中的音视频
                </h3>
                <span className="shrink-0 rounded-full bg-white/[0.05] px-1.5 py-0.5 text-[9.5px] text-zinc-400">
                  媒体与专注中心
                </span>
              </div>
              <p className="truncate text-[10.5px] text-zinc-400">
                打开 Spotify / 网易云 / QQ 音乐自动同步歌词；随时可在下方开麦试唱或开启番茄专注
              </p>
            </div>
          </div>

          <CompanionSingStage media={null} />
        </div>

        <div>
          <WorkLifeStrip />
          <SystemFocusStrip />
        </div>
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
    <div className="relative flex h-full w-full flex-col justify-between overflow-hidden px-4 py-2">
      {/* Subtle low-saturation ambient cover glow */}
      <div
        className="pointer-events-none absolute -left-8 -top-8 h-36 w-36 rounded-full opacity-[0.16] blur-3xl transition-colors duration-500"
        style={{ background: accent }}
      />

      {/* Top row: Artwork + Metadata + Compact Transport */}
      <div className="relative flex items-center gap-3.5">
        <div className="relative h-[62px] w-[62px] shrink-0 overflow-hidden rounded-[14px] bg-zinc-900 ring-1 ring-white/14 shadow-[0_6px_18px_rgba(0,0,0,0.55)]">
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

      {/* Companion Sing-Along Stage */}
      <CompanionSingStage media={media} />

      {/* WorkLife Status + Live System Telemetry + Pomodoro + White Noise Strip */}
      <div>
        <WorkLifeStrip />
        <SystemFocusStrip />
      </div>
    </div>
  );
}
