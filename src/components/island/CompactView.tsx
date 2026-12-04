import { useEffect, useState, type MouseEvent } from 'react';
import { motion } from 'framer-motion';
import {
  AlertCircle,
  BatteryCharging,
  BatteryLow,
  Bluetooth,
  CheckCircle2,
  Disc3,
  Droplets,
  Info,
  Layers,
  Loader2,
  Shield,
  Sun,
  Timer,
  TriangleAlert,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  AgentTaskState,
  AiToolId,
  AiToolQuotaStatus,
  CustomCompanionItem,
  HudEvent,
  IslandLayoutSettings,
  IslandNotificationPayload,
  MediaSnapshot,
  NotificationTone,
  WorkLifeSettings,
} from '@contracts/ipc';
import { useCompanionStore, type CompanionMood } from '@/stores/companion-store';
import type { PomodoroPhase } from '@/stores/system-store';
import { formatClock, formatDuration, formatTokens, safeAccentColor } from '@/lib/format';
import {
  computeWorkLifeSnapshot,
  formatCountdownHMS,
  formatCurrency,
} from '@/lib/worklife';
import { AudioSpectrum } from './AudioSpectrum';
import { CompanionSprite } from './CompanionSprite';

interface CompactViewProps {
  media: MediaSnapshot | null;
  primaryAgent: AgentTaskState | null;
  pomoActive: { remainingSec: number; phase: PomodoroPhase } | null;
  meetingRecording?: {
    isRecording: boolean;
    isPaused: boolean;
    elapsedSec: number;
    audioLevel: number;
  } | null;
  notification: IslandNotificationPayload | null;
  hud: HudEvent | null;
  shelfCount: number;
  unreadFoldedCount: number;
  isSkillRunning: boolean;
  isSplit: boolean;
  companionPreset: IslandLayoutSettings['companionPreset'];
  companionMood: CompanionMood;
  hydrateSuggested: boolean;
  onPetCompanion: () => void;
  singMouthOpen?: boolean;
  singEnergy?: number;
  customCompanions?: CustomCompanionItem[];
  worklife?: WorkLifeSettings;
  worklifePrivacyHidden?: boolean;
  quotas?: AiToolQuotaStatus[];
}

const TOOL_INITIAL_MAP: Record<AiToolId, string> = {
  'claude-code': 'C',
  codex: 'X',
  cursor: 'U',
  antigravity: 'A',
  workbuddy: 'W',
};

function AiQuotaMiniRings({ quotas }: { quotas: AiToolQuotaStatus[] }) {
  const r = 5.2;
  const c = 2 * Math.PI * r;
  return (
    <div className="flex shrink-0 items-center gap-1">
      {quotas.slice(0, 4).map((q) => {
        const accent = safeAccentColor(q.accentHex, '#38BDF8');
        const pct =
          typeof q.usedPercent === 'number'
            ? Math.max(8, Math.min(100, q.usedPercent))
            : q.activeSessions > 0
              ? 100
              : 24;
        const offset = c * (1 - pct / 100);
        const tooltip = `${q.name} · ${q.statusLabel}${
          q.todayTokens ? ` · 今日 ${formatTokens(q.todayTokens)} tok` : ''
        }`;
        return (
          <div
            key={q.toolId}
            title={tooltip}
            className="relative flex h-[14px] w-[14px] shrink-0 items-center justify-center"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 14 14"
              className="-rotate-90"
              aria-hidden="true"
            >
              <circle
                cx="7"
                cy="7"
                r={r}
                fill="none"
                stroke="rgba(255,255,255,0.14)"
                strokeWidth="1.6"
              />
              <circle
                cx="7"
                cy="7"
                r={r}
                fill="none"
                stroke={accent}
                strokeWidth="1.6"
                strokeDasharray={c}
                strokeDashoffset={offset}
                strokeLinecap="round"
              />
            </svg>
            {q.activeSessions > 0 ? (
              <span
                className="absolute h-[4px] w-[4px] rounded-full animate-pulse"
                style={{ backgroundColor: accent }}
              />
            ) : (
              <span className="absolute text-[7px] font-semibold leading-none text-zinc-200/90">
                {TOOL_INITIAL_MAP[q.toolId]}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function NotificationIcon({ tone }: { tone: NotificationTone }) {
  switch (tone) {
    case 'good':
      return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />;
    case 'warn':
      return <TriangleAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />;
    case 'bad':
      return <AlertCircle className="h-3.5 w-3.5 shrink-0 text-red-400" />;
    default:
      return <Info className="h-3.5 w-3.5 shrink-0 text-sky-400" />;
  }
}

function HudGlyph({ kind, value }: { kind: HudEvent['kind']; value: number }) {
  switch (kind) {
    case 'volume':
      return value <= 0 ? (
        <VolumeX className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
      ) : (
        <Volume2 className="h-3.5 w-3.5 shrink-0 text-zinc-100" />
      );
    case 'brightness':
      return <Sun className="h-3.5 w-3.5 shrink-0 text-amber-200" />;
    case 'bluetooth':
      return <Bluetooth className="h-3.5 w-3.5 shrink-0 text-sky-400" />;
    case 'battery':
      return value <= 20 ? (
        <BatteryLow className="h-3.5 w-3.5 shrink-0 text-red-400" />
      ) : (
        <BatteryCharging className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
      );
  }
}

export function CompactView({
  media,
  primaryAgent,
  pomoActive,
  meetingRecording,
  notification,
  hud,
  shelfCount,
  unreadFoldedCount,
  isSkillRunning,
  isSplit,
  companionPreset,
  companionMood,
  hydrateSuggested,
  onPetCompanion,
  singMouthOpen,
  singEnergy,
  customCompanions,
  worklife,
  worklifePrivacyHidden = false,
  quotas,
}: CompactViewProps) {
  const storeSingMouthOpen = useCompanionStore((s) => s.singMouthOpen);
  const storeSingEnergy = useCompanionStore((s) => s.singEnergy);
  const storeCustomCompanions = useCompanionStore((s) => s.customCompanions);

  const resolvedSingMouthOpen = singMouthOpen ?? storeSingMouthOpen;
  const resolvedSingEnergy = singEnergy ?? storeSingEnergy;
  const resolvedCustomCompanions = customCompanions ?? storeCustomCompanions;
  const worklifeActive = Boolean(worklife?.enabled && !worklifePrivacyHidden);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    setNow(new Date());
    const intervalMs = worklifeActive ? 1000 : 10_000;
    const id = window.setInterval(() => {
      setNow(new Date());
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [worklifeActive]);

  const clock = formatClock(now);
  const worklifeSnap =
    worklifeActive && worklife ? computeWorkLifeSnapshot(worklife, now) : null;

  const hasCompanion = companionPreset !== 'none';

  const handleCompanionClick = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onPetCompanion();
  };

  // P3: Elegant Transient System HUD (1.8s smooth spring bar)
  if (hud) {
    const pct = Math.max(0, Math.min(100, Math.round(hud.value)));
    const barColor =
      hud.kind === 'battery'
        ? pct <= 20
          ? '#F87171'
          : '#34D399'
        : hud.kind === 'brightness'
          ? '#FDE68A'
          : hud.kind === 'bluetooth'
            ? '#38BDF8'
            : pct <= 0
              ? '#71717A'
              : '#F4F4F5';

    return (
      <div className="flex h-full w-full items-center gap-2.5 px-3.5">
        <HudGlyph kind={hud.kind} value={pct} />
        <span className="max-w-[74px] truncate text-[11px] font-medium text-zinc-200">
          {hud.label ??
            (hud.kind === 'volume'
              ? '音量'
              : hud.kind === 'brightness'
                ? '亮度'
                : hud.kind === 'bluetooth'
                  ? '蓝牙'
                  : '电量')}
        </span>
        <div className="h-[5px] flex-1 overflow-hidden rounded-full bg-white/12">
          <motion.div
            initial={{ width: 0 }}
            animate={{ width: `${pct}%` }}
            transition={{ type: 'spring', stiffness: 400, damping: 32 }}
            className="h-full rounded-full"
            style={{ backgroundColor: barColor }}
          />
        </div>
        <span className="font-mono-num w-8 text-right text-[11px] font-medium text-zinc-200">
          {pct}%
        </span>
      </div>
    );
  }

  // P4: Transient Notification Bubble (3s)
  if (notification) {
    return (
      <div className="flex h-full w-full items-center gap-2 px-3.5">
        <NotificationIcon tone={notification.tone} />
        <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="truncate text-[11.5px] font-medium text-zinc-100">
            {notification.title}
          </span>
          {notification.body && (
            <span className="truncate text-[10.5px] text-zinc-400">
              {notification.body}
            </span>
          )}
        </div>
      </div>
    );
  }

  // Active Meeting Recording (high visibility pulsing dot + live MM:SS timer)
  if (meetingRecording?.isRecording) {
    const safeSec = Math.max(0, Math.floor(meetingRecording.elapsedSec || 0));
    const mm = String(Math.floor(safeSec / 60)).padStart(2, '0');
    const ss = String(safeSec % 60).padStart(2, '0');
    const level = meetingRecording.isPaused
      ? 0.12
      : Math.max(0.18, Math.min(1, meetingRecording.audioLevel || 0.35));

    return (
      <div className="flex h-full w-full items-center justify-between gap-2 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="relative flex h-2.5 w-2.5 shrink-0 items-center justify-center">
            {!meetingRecording.isPaused && (
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-75" />
            )}
            <span
              className={`relative inline-flex h-2 w-2 rounded-full ${
                meetingRecording.isPaused ? 'bg-amber-400' : 'bg-red-500'
              }`}
            />
          </span>
          <span className="truncate text-[11.5px] font-medium text-zinc-100">
            {meetingRecording.isPaused ? '会议录音已暂停' : '会议录音中'}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div className="flex h-3 items-center gap-[2px]" aria-hidden>
            {[0.6, 1, 0.72].map((w, i) => (
              <span
                key={i}
                className={`w-[2px] rounded-full transition-all duration-150 ${
                  meetingRecording.isPaused ? 'bg-amber-300/60' : 'bg-red-400'
                }`}
                style={{ height: `${Math.max(22, Math.round(level * w * 100))}%` }}
              />
            ))}
          </div>
          <span
            className={`font-mono-num text-[11.5px] font-semibold ${
              meetingRecording.isPaused ? 'text-amber-300' : 'text-red-300'
            }`}
          >
            {mm}:{ss}
          </span>
        </div>
      </div>
    );
  }

  // Skill actively streaming while collapsed
  if (isSkillRunning) {
    return (
      <div className="flex h-full w-full items-center justify-between px-3">
        <div className="flex items-center gap-2">
          {hasCompanion ? (
            <button
              type="button"
              onClick={handleCompanionClick}
              title="点我摸头互动"
              className="flex cursor-pointer items-center justify-center rounded-full focus:outline-none"
            >
              <CompanionSprite
                preset={companionPreset}
                mood={companionMood}
                size="sm"
                mouthOpen={resolvedSingMouthOpen}
                singEnergy={resolvedSingEnergy}
                customCompanions={resolvedCustomCompanions}
              />
            </button>
          ) : (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-300" />
          )}
          <span className="text-[11.5px] font-medium text-zinc-100">
            Magic Slot 运算中
          </span>
        </div>
        <span className="h-1.5 w-1.5 rounded-full bg-sky-300/90 animate-pulse" />
      </div>
    );
  }

  // P7: Media active (if Agent or Pomodoro also active, secondary renders in SplitSatellite)
  if (media) {
    const accent = safeAccentColor(media.accentHex, '#D4D4D8');
    return (
      <div className="relative flex h-full w-full items-center justify-between gap-2 overflow-hidden px-2.5">
        <div
          className="pointer-events-none absolute -left-4 top-0 h-full w-20 opacity-20 blur-md"
          style={{ background: accent }}
        />
        <div className="relative flex min-w-0 items-center gap-2">
          {media.coverBase64 ? (
            <img
              src={media.coverBase64}
              alt={media.title}
              className="h-[22px] w-[22px] shrink-0 rounded-[6px] object-cover ring-1 ring-white/15"
              draggable={false}
            />
          ) : (
            <div className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[6px] bg-zinc-900 ring-1 ring-white/12">
              <Disc3
                className={`h-3.5 w-3.5 text-zinc-300 ${
                  media.isPlaying ? 'animate-spin' : ''
                }`}
                style={{ animationDuration: '4s' }}
              />
            </div>
          )}
          <span className="max-w-[116px] truncate text-[11.5px] font-medium tracking-[-0.01em] text-zinc-100/95">
            {media.title}
          </span>
        </div>
        <div className="relative flex shrink-0 items-center gap-1.5 pr-0.5">
          {hasCompanion && (
            <button
              type="button"
              onClick={handleCompanionClick}
              title={
                hydrateSuggested
                  ? '点击打卡喝水'
                  : companionMood === 'singing'
                    ? '正在合唱中 · 点击摸头互动'
                    : '点我摸头互动'
              }
              className="flex cursor-pointer items-center justify-center rounded-full transition-transform hover:scale-110 active:scale-90 focus:outline-none"
            >
              <CompanionSprite
                preset={companionPreset}
                mood={companionMood}
                size="sm"
                accentHex={media.accentHex}
                mouthOpen={resolvedSingMouthOpen}
                singEnergy={resolvedSingEnergy}
                customCompanions={resolvedCustomCompanions}
              />
            </button>
          )}
          {!isSplit && !hasCompanion && shelfCount > 0 && (
            <span className="font-mono-num rounded-full bg-white/10 px-1.5 py-[1px] text-[10px] text-zinc-300">
              {shelfCount}
            </span>
          )}
          <AudioSpectrum isPlaying={media.isPlaying} accentHex={media.accentHex} />
        </div>
      </div>
    );
  }

  // P7: Single Active Agent (no media playing)
  if (primaryAgent) {
    const progress =
      typeof primaryAgent.progress === 'number'
        ? Math.max(0, Math.min(100, Math.round(primaryAgent.progress)))
        : null;
    const isWaiting = primaryAgent.stage === 'waiting_approval';
    const dotColor = isWaiting
      ? 'bg-red-400'
      : primaryAgent.stage === 'running_tool'
        ? 'bg-amber-300'
        : 'bg-sky-400';

    return (
      <div className="flex h-full w-full items-center justify-between gap-2 px-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {hasCompanion ? (
            <button
              type="button"
              onClick={handleCompanionClick}
              title="点我摸头鼓励"
              className="flex cursor-pointer items-center justify-center rounded-full transition-transform hover:scale-110 active:scale-90 focus:outline-none"
            >
              <CompanionSprite
                preset={companionPreset}
                mood={companionMood}
                size="sm"
                mouthOpen={resolvedSingMouthOpen}
                singEnergy={resolvedSingEnergy}
                customCompanions={resolvedCustomCompanions}
              />
            </button>
          ) : (
            <span className="relative flex h-2 w-2 shrink-0">
              <span
                className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 ${dotColor}`}
              />
              <span className={`relative inline-flex h-2 w-2 rounded-full ${dotColor}`} />
            </span>
          )}
          <span className="truncate text-[11.5px] font-medium text-zinc-100">
            {primaryAgent.title}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 pr-0.5">
          <span className="font-mono-num text-[11px] text-zinc-400">
            {progress !== null ? `${progress}%` : primaryAgent.stage === 'thinking' ? '思考' : '运行'}
          </span>
        </div>
      </div>
    );
  }

  // P7: Single Active Pomodoro (no media & no active agent)
  if (pomoActive) {
    return (
      <div className="flex h-full w-full items-center justify-between px-2.5">
        <div className="flex items-center gap-2">
          {hasCompanion ? (
            <button
              type="button"
              onClick={handleCompanionClick}
              title="专注中 · 点我摸头"
              className="flex cursor-pointer items-center justify-center rounded-full transition-transform hover:scale-110 active:scale-90 focus:outline-none"
            >
              <CompanionSprite
                preset={companionPreset}
                mood={companionMood}
                size="sm"
                mouthOpen={resolvedSingMouthOpen}
                singEnergy={resolvedSingEnergy}
                customCompanions={resolvedCustomCompanions}
              />
            </button>
          ) : (
            <Timer
              className={`ml-0.5 h-3.5 w-3.5 ${
                pomoActive.phase === 'focus' ? 'text-amber-300' : 'text-emerald-300'
              }`}
            />
          )}
          <span className="text-[11px] font-medium text-zinc-300">
            {pomoActive.phase === 'focus' ? '专注心流' : '短暂休息'}
          </span>
        </div>
        <span
          className={`font-mono-num pr-1 text-[12px] font-semibold ${
            pomoActive.phase === 'focus' ? 'text-amber-200' : 'text-emerald-300'
          }`}
        >
          {formatDuration(pomoActive.remainingSec)}
        </span>
      </div>
    );
  }

  // P8: Idle Silent Capsule — Cyber Companion protagonist + WorkLife countdown/earnings or minimal clock
  const detectedQuotas = (quotas ?? []).filter((q) => q.detected).slice(0, 4);

  return (
    <div className="flex h-full w-full items-center justify-between gap-2 px-2.5">
      <div className="flex min-w-0 items-center gap-2">
        {hasCompanion ? (
          <button
            type="button"
            onClick={handleCompanionClick}
            title={hydrateSuggested ? '久坐提醒：点击打卡喝水' : '点我摸头互动'}
            className="flex shrink-0 cursor-pointer items-center justify-center rounded-full transition-transform hover:scale-110 active:scale-90 focus:outline-none"
          >
            <CompanionSprite
              preset={companionPreset}
              mood={companionMood}
              size="sm"
              mouthOpen={resolvedSingMouthOpen}
              singEnergy={resolvedSingEnergy}
              customCompanions={resolvedCustomCompanions}
            />
          </button>
        ) : (
          <span className="animate-idle-breathe ml-1 h-[6px] w-[6px] shrink-0 rounded-full bg-zinc-200/85 shadow-[0_0_8px_rgba(255,255,255,0.45)]" />
        )}

        {hydrateSuggested ? (
          <button
            type="button"
            onClick={handleCompanionClick}
            className="flex shrink-0 cursor-pointer items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[10.5px] font-medium text-sky-200 ring-1 ring-sky-400/30 transition hover:bg-sky-500/25"
          >
            <Droplets className="h-2.5 w-2.5 text-sky-300" />
            <span>喝口水</span>
          </button>
        ) : worklifeSnap ? (
          worklifeSnap.phase === 'rest_day' ? (
            <span className="truncate text-[11px] font-medium text-emerald-300/95">
              双休充电中
            </span>
          ) : worklifeSnap.phase === 'after_work' ? (
            <span className="truncate text-[11px] font-semibold text-amber-300">
              已下班 🎉
            </span>
          ) : worklifeSnap.phase === 'before_work' ? (
            <span className="truncate text-[11px] text-zinc-400">
              上班{' '}
              <span className="font-mono-num font-medium text-zinc-200">
                {formatCountdownHMS(worklifeSnap.untilWorkSec)}
              </span>
            </span>
          ) : (
            <span className="truncate text-[11px] text-zinc-400">
              {worklifeSnap.isLunchBreak ? '午休' : '下班'}{' '}
              <span className="font-mono-num font-medium text-zinc-100">
                {formatCountdownHMS(worklifeSnap.remainingSec)}
              </span>
            </span>
          )
        ) : (
          <span className="text-[11px] font-medium tracking-[0.02em] text-zinc-400">
            {companionMood === 'flow' ? '心流中' : 'IslandAI'}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5 pr-1">
        {unreadFoldedCount > 0 && (
          <span
            title={`AI 降噪门卫已静默折叠 ${unreadFoldedCount} 条未读消息`}
            className="flex items-center gap-0.5 rounded-full bg-white/[0.07] px-1.5 py-[1px] text-[10px] text-zinc-300"
          >
            <Shield className="h-2.5 w-2.5 text-zinc-400" />
            <span className="font-mono-num">{unreadFoldedCount}</span>
          </span>
        )}
        {detectedQuotas.length > 0 && unreadFoldedCount === 0 && (
          <AiQuotaMiniRings quotas={detectedQuotas} />
        )}
        {shelfCount > 0 && unreadFoldedCount === 0 && detectedQuotas.length === 0 && (
          <span className="flex items-center gap-1 rounded-full bg-white/[0.07] px-1.5 py-[1px] text-[10px] text-zinc-300">
            <Layers className="h-2.5 w-2.5 text-zinc-400" />
            <span className="font-mono-num">{shelfCount}</span>
          </span>
        )}
        {worklifeSnap && worklife?.showEarnings && worklifeSnap.phase !== 'rest_day' ? (
          <span
            className={`font-mono-num text-[11.5px] font-semibold ${
              worklifeSnap.phase === 'after_work'
                ? 'text-amber-300'
                : 'text-emerald-300/95'
            }`}
          >
            {formatCurrency(worklifeSnap.todayEarned, 2)}
          </span>
        ) : (
          <span className="font-mono-num text-[11.5px] font-medium text-zinc-200/90">
            {clock}
          </span>
        )}
      </div>
    </div>
  );
}
