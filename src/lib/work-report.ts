import { useIslandStore } from '@/stores/island-store';
import { useMeetingStore } from '@/stores/meeting-store';
import { useMemoStore } from '@/stores/memo-store';
import { useShelfStore } from '@/stores/shelf-store';
import { useSkillStore } from '@/stores/skill-store';

export const WORK_REPORT_SKILL_ID = 'builtin.work.report';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function formatShortDate(ts: number): string {
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${min}`;
}

export interface GenerateWorkReportOptions {
  source: 'memo' | 'meeting';
  includeMemos?: boolean;
  includeMeetings?: boolean;
}

/**
 * Aggregate recent 7-day memos and meeting notes into AirShelf,
 * then execute `builtin.work.report` to stream a formatted weekly/daily report card.
 */
export async function generateWeeklyWorkReport(
  options: GenerateWorkReportOptions,
): Promise<{ started: boolean }> {
  const memoStore = useMemoStore.getState();
  const meetingStore = useMeetingStore.getState();
  const islandStore = useIslandStore.getState();

  await Promise.all([
    memoStore.items.length === 0 ? memoStore.loadMemos().catch(() => {}) : Promise.resolve(),
    meetingStore.notes.length === 0 ? meetingStore.loadNotes().catch(() => {}) : Promise.resolve(),
  ]);

  const now = Date.now();
  const cutoff = now - SEVEN_DAYS_MS;

  const includeMemos = options.includeMemos ?? true;
  const includeMeetings = options.includeMeetings ?? true;

  const recentMemos = includeMemos
    ? useMemoStore
        .getState()
        .items.filter((m) => !m.completed || m.updatedAt >= cutoff || m.createdAt >= cutoff)
        .slice(0, 20)
    : [];

  const recentMeetings = includeMeetings
    ? useMeetingStore
        .getState()
        .notes.filter(
          (n) =>
            n.status !== 'recording' &&
            (n.createdAt >= cutoff || n.updatedAt >= cutoff) &&
            Boolean(n.summaryMarkdown.trim() || n.transcript.trim()),
        )
        .slice(0, 12)
    : [];

  if (recentMemos.length === 0 && recentMeetings.length === 0) {
    islandStore.pushNotification({
      id: `work_report_empty_${now}`,
      title: '暂无可汇总的本周工作素材',
      body:
        options.source === 'memo'
          ? '请先记录备忘录、完成会议纪要，或从剪贴板/暂存架粘贴内容后拖入 Magic Slot'
          : '本周暂无已完成的会议纪要或备忘录，可先录音或记一笔后再一键生成周报',
      tone: 'warn',
      createdAt: now,
    });
    return { started: false };
  }

  const sections: string[] = [
    `# 本周工作素材汇总（${formatShortDate(cutoff)} ~ ${formatShortDate(now)}）`,
  ];

  if (recentMemos.length > 0) {
    sections.push(
      '## 备忘录与待办事项\n' +
        recentMemos
          .map((m) => {
            const flag = m.completed ? '[已完成]' : '[进行中]';
            const body =
              m.content && m.content.trim() !== m.title.trim()
                ? `\n  ${m.content.trim().replace(/\n+/g, '\n  ')}`
                : '';
            return `- ${flag} **${m.title}**（${formatShortDate(m.updatedAt)}）${body}`;
          })
          .join('\n'),
    );
  }

  if (recentMeetings.length > 0) {
    sections.push(
      '## 会议纪要与讨论记录\n' +
        recentMeetings
          .map((n) => {
            const body = (n.summaryMarkdown || n.transcript).trim().slice(0, 1600);
            return `### ${n.title}（${formatShortDate(n.createdAt)}）\n${body}`;
          })
          .join('\n\n'),
    );
  }

  const compiledText = sections.join('\n\n');
  const added = await useShelfStore.getState().addItems({ text: compiledText });
  const inputItem = added[0];

  if (!inputItem) {
    islandStore.pushNotification({
      id: `work_report_shelf_err_${Date.now()}`,
      title: '生成周报素材暂存失败',
      body: '请稍后重试或检查 AirShelf 状态',
      tone: 'warn',
      createdAt: Date.now(),
    });
    return { started: false };
  }

  await useSkillStore.getState().executeSkill(WORK_REPORT_SKILL_ID, [inputItem]);
  return { started: true };
}
