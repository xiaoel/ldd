import type { WorkLifeSettings } from '@contracts/ipc';

export type WorkLifePhase = 'before_work' | 'working' | 'after_work' | 'rest_day';

export interface WorkLifeSnapshot {
  phase: WorkLifePhase;
  isLunchBreak: boolean;
  todayEarned: number;
  dailySalary: number;
  perSecondSalary: number;
  /** 0..1 work completion ratio for today */
  progressRatio: number;
  /** Seconds remaining until workEnd (0 when after_work or rest_day) */
  remainingSec: number;
  /** Seconds until workStart when phase === 'before_work' */
  untilWorkSec: number;
  /** Seconds elapsed after workEnd when phase === 'after_work' */
  overtimeSec: number;
  /** Effective worked seconds accumulated today */
  elapsedWorkSec: number;
  /** Total effective working seconds for a full workday */
  effectiveWorkSec: number;
  /** Actual number of workdays in the current calendar month matching workDays */
  workDaysInMonth: number;
}

export const DEFAULT_WORKLIFE_SETTINGS: WorkLifeSettings = {
  enabled: true,
  workStart: '09:00',
  workEnd: '18:00',
  lunchBreakEnabled: true,
  lunchStart: '12:00',
  lunchEnd: '13:30',
  workDays: [1, 2, 3, 4, 5],
  monthlySalary: 10000,
  showEarnings: true,
  hideInMeetingOrShare: true,
  woodenFishSound: true,
  woodenFishShortcut: 'Alt+Shift+M',
  woodenFishCount: 0,
};

/**
 * Parse an "HH:mm" string into seconds since midnight.
 */
export function parseHHMM(hhmm: string, fallbackSec: number): number {
  const trimmed = (hhmm ?? '').trim();
  const match = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
  if (!match) return fallbackSec;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh === 24 && mm === 0) return 86400;
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return fallbackSec;
  }
  return hh * 3600 + mm * 60;
}

/**
 * Check whether a JS Date weekday (0=Sun .. 6=Sat) belongs to `workDays`.
 * Supports both 0 and 7 for Sunday.
 */
export function isWorkDay(jsDay: number, workDays: number[]): boolean {
  if (!Array.isArray(workDays) || workDays.length === 0) return false;
  return workDays.includes(jsDay) || (jsDay === 0 && workDays.includes(7));
}

/**
 * Count how many calendar days in `(year, monthIndex0)` match `workDays`.
 */
export function countWorkDaysInMonth(
  year: number,
  monthIndex0: number,
  workDays: number[],
): number {
  const daysInMonth = new Date(year, monthIndex0 + 1, 0).getDate();
  let count = 0;
  for (let day = 1; day <= daysInMonth; day += 1) {
    const weekday = new Date(year, monthIndex0, day).getDay();
    if (isWorkDay(weekday, workDays)) {
      count += 1;
    }
  }
  return count;
}

/**
 * Pure computation of today's countdown, progress ratio, and real-time earnings.
 */
export function computeWorkLifeSnapshot(
  settings: WorkLifeSettings,
  now: Date = new Date(),
): WorkLifeSnapshot {
  const workStartSec = parseHHMM(settings.workStart, 9 * 3600);
  const rawWorkEndSec = parseHHMM(settings.workEnd, 18 * 3600);
  const workEndSec = rawWorkEndSec > workStartSec ? rawWorkEndSec : Math.min(86400, workStartSec + 60);

  const rawLunchStartSec = parseHHMM(settings.lunchStart, 12 * 3600);
  const rawLunchEndSec = parseHHMM(settings.lunchEnd, 13 * 3600 + 30 * 60);

  const effLunchStart = Math.max(workStartSec, Math.min(workEndSec, rawLunchStartSec));
  const effLunchEnd = Math.max(effLunchStart, Math.min(workEndSec, rawLunchEndSec));
  const lunchDurationSec = settings.lunchBreakEnabled ? effLunchEnd - effLunchStart : 0;

  const totalSpanSec = workEndSec - workStartSec;
  const effectiveWorkSec = Math.max(1, totalSpanSec - lunchDurationSec);

  const workDaysInMonth = countWorkDaysInMonth(
    now.getFullYear(),
    now.getMonth(),
    settings.workDays,
  );
  const safeSalary =
    Number.isFinite(settings.monthlySalary) && settings.monthlySalary > 0
      ? settings.monthlySalary
      : 0;
  const dailySalary = workDaysInMonth > 0 ? safeSalary / workDaysInMonth : 0;
  const perSecondSalary = dailySalary / effectiveWorkSec;

  if (!isWorkDay(now.getDay(), settings.workDays)) {
    return {
      phase: 'rest_day',
      isLunchBreak: false,
      todayEarned: 0,
      dailySalary,
      perSecondSalary,
      progressRatio: 0,
      remainingSec: 0,
      untilWorkSec: 0,
      overtimeSec: 0,
      elapsedWorkSec: 0,
      effectiveWorkSec,
      workDaysInMonth,
    };
  }

  const nowSec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();

  if (nowSec < workStartSec) {
    return {
      phase: 'before_work',
      isLunchBreak: false,
      todayEarned: 0,
      dailySalary,
      perSecondSalary,
      progressRatio: 0,
      remainingSec: effectiveWorkSec,
      untilWorkSec: workStartSec - nowSec,
      overtimeSec: 0,
      elapsedWorkSec: 0,
      effectiveWorkSec,
      workDaysInMonth,
    };
  }

  if (nowSec >= workEndSec) {
    return {
      phase: 'after_work',
      isLunchBreak: false,
      todayEarned: dailySalary,
      dailySalary,
      perSecondSalary,
      progressRatio: 1,
      remainingSec: 0,
      untilWorkSec: 0,
      overtimeSec: nowSec - workEndSec,
      elapsedWorkSec: effectiveWorkSec,
      effectiveWorkSec,
      workDaysInMonth,
    };
  }

  const isLunchBreak =
    settings.lunchBreakEnabled &&
    lunchDurationSec > 0 &&
    nowSec >= effLunchStart &&
    nowSec < effLunchEnd;

  let elapsedWorkSec: number;
  if (!settings.lunchBreakEnabled || lunchDurationSec <= 0 || nowSec <= effLunchStart) {
    elapsedWorkSec = nowSec - workStartSec;
  } else if (nowSec < effLunchEnd) {
    elapsedWorkSec = effLunchStart - workStartSec;
  } else {
    elapsedWorkSec = nowSec - workStartSec - lunchDurationSec;
  }

  elapsedWorkSec = Math.max(0, Math.min(effectiveWorkSec, elapsedWorkSec));
  const progressRatio = Math.max(0, Math.min(1, elapsedWorkSec / effectiveWorkSec));
  const todayEarned = dailySalary * progressRatio;

  return {
    phase: 'working',
    isLunchBreak,
    todayEarned,
    dailySalary,
    perSecondSalary,
    progressRatio,
    remainingSec: workEndSec - nowSec,
    untilWorkSec: 0,
    overtimeSec: 0,
    elapsedWorkSec,
    effectiveWorkSec,
    workDaysInMonth,
  };
}

/**
 * Format duration in seconds as `HH:MM:SS` (e.g. `02:18:45`).
 */
export function formatCountdownHMS(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '00:00:00';
  const total = Math.floor(sec);
  const hh = Math.floor(total / 3600);
  const mm = Math.floor((total % 3600) / 60);
  const ss = total % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

/**
 * Format RMB currency amount (e.g. `¥286.4` or `¥286.42`).
 */
export function formatCurrency(amount: number, decimals: 0 | 1 | 2 = 2): string {
  const safe = Number.isFinite(amount) && amount > 0 ? amount : 0;
  return `¥${safe.toFixed(decimals)}`;
}
