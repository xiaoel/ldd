import { forwardRef } from 'react';
import { motion } from 'framer-motion';
import { AlertTriangle, Check, Cpu } from 'lucide-react';
import type { AgentTaskState } from '@contracts/ipc';
import type { PomodoroPhase } from '@/stores/system-store';
import { formatCountdown, useCalendarStore } from '@/stores/calendar-store';

interface SplitSatelliteProps {
  task?: AgentTaskState | null;
  pomodoro?: {
    remainingSec: number;
    totalSec: number;
    phase: PomodoroPhase;
  } | null;
  meeting?: {
    title: string;
    startAt: number;
    endAt?: number;
    joinUrl?: string;
  } | null;
  onClick: () => void;
  onLayoutSync: () => void;
}

const SPRING = { type: 'spring' as const, stiffness: 420, damping: 32, mass: 0.85 };

export const SplitSatellite = forwardRef<HTMLButtonElement, SplitSatelliteProps>(
  function SplitSatellite({ task, pomodoro, meeting, onClick, onLayoutSync }, ref) {
    const now = useCalendarStore((s) => s.now);
    const radius = 11.5;
    const circumference = 2 * Math.PI * radius;

    // Mode 0: Imminent calendar meeting takes priority over agent / pomodoro
    if (meeting) {
      const target =
        meeting.endAt !== undefined && now >= meeting.startAt
          ? meeting.endAt
          : meeting.startAt;
      const remainingSec = Math.max(0, Math.ceil((target - now) / 1000));
      const countdown = formatCountdown(remainingSec);

      return (
        <motion.button
          ref={ref}
          type="button"
          onClick={onClick}
          initial={{ opacity: 0, scale: 0.55, x: -16 }}
          animate={{ opacity: 1, scale: 1, x: 0 }}
          exit={{ opacity: 0, scale: 0.55, x: -14 }}
          whileHover={{ scale: 1.06 }}
          whileTap={{ scale: 0.94 }}
          transition={SPRING}
          onUpdate={onLayoutSync}
          onAnimationComplete={onLayoutSync}
          title={`${meeting.title} · ${countdown}`}
          className="island-shell relative flex h-[36px] w-[36px] shrink-0 cursor-pointer items-center justify-center rounded-full ring-1 ring-sky-400/35 focus:outline-none"
        >
          <svg className="h-[28px] w-[28px] -rotate-90" viewBox="0 0 28 28">
            <circle
              cx="14"
              cy="14"
              r={radius}
              fill="none"
              stroke="rgba(56,189,248,0.18)"
              strokeWidth="2"
            />
            <circle
              cx="14"
              cy="14"
              r={radius}
              fill="none"
              stroke="#38BDF8"
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={circumference * 0.25}
              className="animate-pulse"
            />
          </svg>
          <span className="font-mono-num absolute inset-0 flex items-center justify-center text-[8.5px] font-semibold text-sky-100">
            {countdown}
          </span>
        </motion.button>
      );
    }

    // Mode A: Active Agent Progress Ring
    if (task) {
      const progress =
        typeof task.progress === 'number'
          ? Math.max(0, Math.min(100, Math.round(task.progress)))
          : null;
      const dashOffset =
        progress !== null
          ? circumference * (1 - progress / 100)
          : circumference * 0.65;

      const strokeColor =
        task.stage === 'error'
          ? '#F87171'
          : task.stage === 'waiting_approval'
            ? '#EF4444'
            : task.stage === 'done'
              ? '#34D399'
              : task.stage === 'running_tool'
                ? '#FBBF24'
                : '#60A5FA';

      return (
        <motion.button
          ref={ref}
          type="button"
          onClick={onClick}
          initial={{ opacity: 0, scale: 0.55, x: -16 }}
          animate={{ opacity: 1, scale: 1, x: 0 }}
          exit={{ opacity: 0, scale: 0.55, x: -14 }}
          whileHover={{ scale: 1.06 }}
          whileTap={{ scale: 0.94 }}
          transition={SPRING}
          onUpdate={onLayoutSync}
          onAnimationComplete={onLayoutSync}
          title={`${task.source} · ${task.title}`}
          className="island-shell relative flex h-[36px] w-[36px] shrink-0 cursor-pointer items-center justify-center rounded-full focus:outline-none"
        >
          <svg
            className={`h-[28px] w-[28px] -rotate-90 ${
              progress === null && (task.stage === 'thinking' || task.stage === 'running_tool')
                ? 'animate-spin'
                : ''
            }`}
            style={{ animationDuration: '2.2s' }}
            viewBox="0 0 28 28"
          >
            <circle
              cx="14"
              cy="14"
              r={radius}
              fill="none"
              stroke="rgba(255,255,255,0.10)"
              strokeWidth="2"
            />
            <circle
              cx="14"
              cy="14"
              r={radius}
              fill="none"
              stroke={strokeColor}
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              className="transition-[stroke-dashoffset] duration-300"
            />
          </svg>

          <span className="absolute inset-0 flex items-center justify-center">
            {task.stage === 'error' ? (
              <AlertTriangle className="h-3 w-3 text-red-400" />
            ) : task.stage === 'done' ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : progress !== null ? (
              <span className="font-mono-num text-[9px] font-semibold text-zinc-200">
                {progress}
              </span>
            ) : (
              <Cpu className="h-3 w-3 text-zinc-200" />
            )}
          </span>
        </motion.button>
      );
    }

    // Mode B: Pomodoro Countdown Ring Satellite
    if (pomodoro) {
      const ratio =
        pomodoro.totalSec > 0
          ? Math.max(0, Math.min(1, pomodoro.remainingSec / pomodoro.totalSec))
          : 0;
      const dashOffset = circumference * (1 - ratio);
      const minsLeft = Math.ceil(pomodoro.remainingSec / 60);
      const strokeColor = pomodoro.phase === 'focus' ? '#FBBF24' : '#34D399';

      return (
        <motion.button
          ref={ref}
          type="button"
          onClick={onClick}
          initial={{ opacity: 0, scale: 0.55, x: -16 }}
          animate={{ opacity: 1, scale: 1, x: 0 }}
          exit={{ opacity: 0, scale: 0.55, x: -14 }}
          whileHover={{ scale: 1.06 }}
          whileTap={{ scale: 0.94 }}
          transition={SPRING}
          onUpdate={onLayoutSync}
          onAnimationComplete={onLayoutSync}
          title={
            pomodoro.phase === 'focus'
              ? `番茄专注中 · 剩余 ${minsLeft} 分钟`
              : `番茄休息中 · 剩余 ${minsLeft} 分钟`
          }
          className="island-shell relative flex h-[36px] w-[36px] shrink-0 cursor-pointer items-center justify-center rounded-full focus:outline-none"
        >
          <svg className="h-[28px] w-[28px] -rotate-90" viewBox="0 0 28 28">
            <circle
              cx="14"
              cy="14"
              r={radius}
              fill="none"
              stroke="rgba(255,255,255,0.10)"
              strokeWidth="2"
            />
            <circle
              cx="14"
              cy="14"
              r={radius}
              fill="none"
              stroke={strokeColor}
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              className="transition-[stroke-dashoffset] duration-500"
            />
          </svg>
          <span className="font-mono-num absolute inset-0 flex items-center justify-center text-[9.5px] font-semibold text-zinc-100">
            {minsLeft}m
          </span>
        </motion.button>
      );
    }

    return null;
  },
);
