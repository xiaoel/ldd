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
import { formatClock, safeAccentColor } from '@/lib/format';
import { computeWorkLifeSnapshot } from '@/lib/worklife';
import { AudioSpectrum } from './AudioSpectrum';
import { CompanionSprite } from './CompanionSprite';

interface SideCompactViewProps {
  retracted: boolean;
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
  companionPreset: IslandLayoutSettings['companionPreset'];
  companionMood: CompanionMood;
  hydrateSuggested: boolean;
  onPetCompanion: () => void;
  singMouthOpen?: boolean;
  singEnergy?: number;
  customCompanions?: CustomCompanionItem[];
  worklife?: WorkLifeSettings;
  worklifePrivacyHidden?: boolean;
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

function formatSideShortSeconds(totalSec: number): [string, string] {
  const safe = Math.max(0, Math.floor(totalSec));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return [`${hours}h`, `${String(mins).padStart(2, '0')}m`];
  }
  return [`${String(mins).padStart(2, '0')}m`, `${String(secs).padStart(2, '0')}s`];
}

export function SideCompactView({
  retracted,
  media,
  primaryAgent,
  pomoActive,
  meetingRecording,
  notification,
  hud,
  shelfCount,
  unreadFoldedCount,
  isSkillRunning,
  companionPreset,
  companionMood,
  hydrateSuggested,
  onPetCompanion,
  singMouthOpen,
  singEnergy,
  customCompanions,
  worklife,
  worklifePrivacyHidden = false,
}: SideCompactViewProps) {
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
  const [clockHour = '00', clockMin = '00'] = clock.split(':');
  const worklifeSnap =
    worklifeActive && worklife ? computeWorkLifeSnapshot(worklife, now) : null;

  const hasCompanion = companionPreset !== 'none';

  const handleCompanionClick = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onPetCompanion();
  };

  if (retracted) {
    const stripClass =
      meetingRecording?.isRecording || primaryAgent?.stage === 'waiting_approval'
        ? 'bg-red-400 shadow-[0_0_8px_rgba(248,113,113,0.85)] animate-pulse'
        : isSkillRunning || primaryAgent
          ? 'bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.85)] animate-pulse'
          : hydrateSuggested || pomoActive
            ? 'bg-amber-300 shadow-[0_0_8px_rgba(252,211,77,0.8)]'
            : media?.isPlaying
              ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]'
              : 'bg-zinc-200/75 shadow-[0_0_6px_rgba(255,255,255,0.45)]';

    return (
      <div
        className="flex h-full w-full items-center justify-center"
        title="移入鼠标展开侧边灵动岛"
      >
        <span className={`h-10 w-[3px] rounded-full ${stripClass}`} />
      </div>
    );
  }

  // P3: Vertical System HUD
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
      <div className="flex h-full w-full flex-col items-center justify-between py-2.5 px-1">
        <HudGlyph kind={hud.kind} value={pct} />
        <div className="my-1.5 flex w-[5px] flex-1 flex-col justify-end overflow-hidden rounded-full bg-white/12">
          <motion.div
            initial={{ height: 0 }}
            animate={{ height: `${pct}%` }}
            transition={{ type: 'spring', stiffness: 400, damping: 32 }}
            className="w-full rounded-full"
            style={{ backgroundColor: barColor }}
          />
        </div>
        <span className="font-mono-num text-[9.5px] font-medium text-zinc-200">
          {pct}%
        </span>
      </div>
    );
  }

  // P4: Transient Notification Bubble
  if (notification) {
    return (
      <div
        className="flex h-full w-full flex-col items-center justify-center gap-1.5 px-1 py-2.5 text-center"
        title={notification.body ? `${notification.title} · ${notification.body}` : notification.title}
      >
        <NotificationIcon tone={notification.tone} />
        <span className="line-clamp-4 break-all text-[9.5px] font-medium leading-[1.15] text-zinc-100">
          {notification.title}
        </span>
      </div>
    );
  }

  // Active Meeting Recording
  if (meetingRecording?.isRecording) {
    const safeSec = Math.max(0, Math.floor(meetingRecording.elapsedSec || 0));
    const mm = String(Math.floor(safeSec / 60)).padStart(2, '0');
    const ss = String(safeSec % 60).padStart(2, '0');
    const level = meetingRecording.isPaused
      ? 0.14
      : Math.max(0.2, Math.min(1, meetingRecording.audioLevel || 0.35));

    return (
      <div
        className="flex h-full w-full flex-col items-center justify-between py-3 px-1"
        title={meetingRecording.isPaused ? '会议录音已暂停' : '会议录音中'}
      >
        <span className="relative flex h-2.5 w-2.5 items-center justify-center">
          {!meetingRecording.isPaused && (
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-75" />
          )}
          <span
            className={`relative inline-flex h-2 w-2 rounded-full ${
              meetingRecording.isPaused ? 'bg-amber-400' : 'bg-red-500'
            }`}
          />
        </span>

        <div className="flex h-4 items-center gap-[2px]" aria-hidden>
          {[0.6, 1, 0.72].map((w, i) => (
            <span
              key={i}
              className={`w-[2.5px] rounded-full transition-all duration-150 ${
                meetingRecording.isPaused ? 'bg-amber-300/60' : 'bg-red-400'
              }`}
              style={{ height: `${Math.max(24, Math.round(level * w * 100))}%` }}
            />
          ))}
        </div>

        <div
          className={`font-mono-num flex flex-col items-center text-[10.5px] font-semibold leading-[1.15] ${
            meetingRecording.isPaused ? 'text-amber-300' : 'text-red-300'
          }`}
        >
          <span>{mm}</span>
          <span>{ss}</span>
        </div>
      </div>
    );
  }

  // Skill Running
  if (isSkillRunning) {
    return (
      <div
        className="flex h-full w-full flex-col items-center justify-between py-3 px-1"
        title="Magic Slot 运算中"
      >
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
          <Loader2 className="h-4 w-4 animate-spin text-sky-300" />
        )}
        <span className="h-1.5 w-1.5 rounded-full bg-sky-300/90 animate-pulse" />
        <span className="text-[9.5px] font-medium text-sky-200">AI</span>
      </div>
    );
  }

  // Media Active
  if (media) {
    const accent = safeAccentColor(media.accentHex, '#D4D4D8');
    return (
      <div
        className="relative flex h-full w-full flex-col items-center justify-between overflow-hidden py-2.5 px-1"
        title={`${media.title}${media.artist ? ` · ${media.artist}` : ''}`}
      >
        <div
          className="pointer-events-none absolute -top-3 left-0 h-16 w-full opacity-25 blur-md"
          style={{ background: accent }}
        />
        {media.coverBase64 ? (
          <img
            src={media.coverBase64}
            alt={media.title}
            className="relative h-[26px] w-[26px] shrink-0 rounded-[7px] object-cover ring-1 ring-white/15"
            draggable={false}
          />
        ) : (
          <div className="relative flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[7px] bg-zinc-900 ring-1 ring-white/12">
            <Disc3
              className={`h-4 w-4 text-zinc-300 ${
                media.isPlaying ? 'animate-spin' : ''
              }`}
              style={{ animationDuration: '4s' }}
            />
          </div>
        )}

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
            className="relative flex cursor-pointer items-center justify-center rounded-full transition-transform hover:scale-110 active:scale-90 focus:outline-none"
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

        <div className="relative flex items-center justify-center pb-0.5">
          <AudioSpectrum isPlaying={media.isPlaying} accentHex={media.accentHex} />
        </div>
      </div>
    );
  }

  // Active Agent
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
      <div
        className="flex h-full w-full flex-col items-center justify-between py-3 px-1"
        title={`${primaryAgent.source} · ${primaryAgent.title}`}
      >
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
          <span className="relative mt-1 flex h-2.5 w-2.5 shrink-0">
            <span
              className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 ${dotColor}`}
            />
            <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${dotColor}`} />
          </span>
        )}

        <span className="font-mono-num text-[10px] font-semibold text-zinc-200">
          {progress !== null ? `${progress}%` : primaryAgent.stage === 'thinking' ? '思考' : '运行'}
        </span>
      </div>
    );
  }

  // Active Pomodoro
  if (pomoActive) {
    const safeSec = Math.max(0, Math.floor(pomoActive.remainingSec));
    const mm = String(Math.floor(safeSec / 60)).padStart(2, '0');
    const ss = String(safeSec % 60).padStart(2, '0');

    return (
      <div
        className="flex h-full w-full flex-col items-center justify-between py-2.5 px-1"
        title={pomoActive.phase === 'focus' ? '番茄专注心流' : '番茄短暂休息'}
      >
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
            className={`mt-1 h-4 w-4 ${
              pomoActive.phase === 'focus' ? 'text-amber-300' : 'text-emerald-300'
            }`}
          />
        )}

        <div
          className={`font-mono-num flex flex-col items-center text-[11px] font-semibold leading-[1.15] ${
            pomoActive.phase === 'focus' ? 'text-amber-200' : 'text-emerald-300'
          }`}
        >
          <span>{mm}</span>
          <span>{ss}</span>
        </div>
      </div>
    );
  }

  // Idle Silent Vertical Pill
  let bottomPrimary = clockHour;
  let bottomSecondary = clockMin;
  let bottomTone = 'text-zinc-200/95';
  let tooltipText = `${clock} · 点击展开灵动岛，按住拖动可换边`;

  if (worklifeSnap) {
    if (worklifeSnap.phase === 'rest_day') {
      bottomPrimary = '休';
      bottomSecondary = `${clockHour}:${clockMin}`;
      bottomTone = 'text-emerald-300/95';
      tooltipText = '双休充电中 · 点击展开';
    } else if (worklifeSnap.phase === 'after_work') {
      bottomPrimary = '下班';
      bottomSecondary = '🎉';
      bottomTone = 'text-amber-300';
      tooltipText = '已下班 🎉 · 点击展开';
    } else if (worklifeSnap.phase === 'before_work') {
      const [a, b] = formatSideShortSeconds(worklifeSnap.untilWorkSec);
      bottomPrimary = a;
      bottomSecondary = b;
      bottomTone = 'text-zinc-300';
      tooltipText = `距离上班还有 ${a}${b}`;
    } else {
      const [a, b] = formatSideShortSeconds(worklifeSnap.remainingSec);
      bottomPrimary = a;
      bottomSecondary = b;
      bottomTone = worklifeSnap.isLunchBreak ? 'text-sky-200' : 'text-emerald-200';
      tooltipText = `${worklifeSnap.isLunchBreak ? '午休' : '下班'}倒计时 ${a}${b}`;
    }
  }

  return (
    <div
      className="flex h-full w-full flex-col items-center justify-between py-2.5 px-1"
      title={tooltipText}
    >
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
        <span className="animate-idle-breathe mt-1 h-[7px] w-[7px] shrink-0 rounded-full bg-zinc-200/85 shadow-[0_0_8px_rgba(255,255,255,0.45)]" />
      )}

      <div className="h-[1px] w-4 bg-white/[0.1]" />

      {hydrateSuggested ? (
        <button
          type="button"
          onClick={handleCompanionClick}
          className="flex cursor-pointer flex-col items-center gap-0.5 rounded-xl bg-sky-500/18 px-1 py-1 text-[9.5px] font-medium text-sky-200 ring-1 ring-sky-400/35"
        >
          <Droplets className="h-3 w-3 text-sky-300" />
          <span>喝水</span>
        </button>
      ) : (
        <div
          className={`font-mono-num flex flex-col items-center text-[10.5px] font-semibold leading-[1.15] ${bottomTone}`}
        >
          <span>{bottomPrimary}</span>
          <span className="text-[10px] opacity-85">{bottomSecondary}</span>
        </div>
      )}

      {(unreadFoldedCount > 0 || shelfCount > 0) && (
        <div className="flex items-center justify-center gap-0.5 rounded-full bg-white/[0.08] px-1.5 py-[1px] text-[9px] text-zinc-300">
          {unreadFoldedCount > 0 ? (
            <>
              <Shield className="h-2.5 w-2.5 text-zinc-400" />
              <span className="font-mono-num">{unreadFoldedCount}</span>
            </>
          ) : (
            <>
              <Layers className="h-2.5 w-2.5 text-zinc-400" />
              <span className="font-mono-num">{shelfCount}</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
