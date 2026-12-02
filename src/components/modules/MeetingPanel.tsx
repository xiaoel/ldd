import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  AudioLines,
  Check,
  Cloud,
  Copy,
  Cpu,
  Download,
  FileDown,
  FileText,
  History,
  Loader2,
  Mic,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
  Volume2,
} from 'lucide-react';
import {
  COMMANDS,
  type MeetingAudioSource,
  type MeetingNote,
  type MeetingNoteStatus,
  type SttMode,
} from '@contracts/ipc';
import { useMeetingStore } from '@/stores/meeting-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useIslandStore } from '@/stores/island-store';
import { invokeCommand, openSettingsWindow } from '@/lib/tauri-bridge';
import { copyToClipboard, formatBytes, formatDuration } from '@/lib/format';
import { getOfflineSttModelMeta } from '@/lib/stt-models';
import { generateWeeklyWorkReport } from '@/lib/work-report';
import { MarkdownContent } from '@/components/common/MarkdownContent';

function formatMeetingClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds || 0));
  const mm = String(Math.floor(safe / 60)).padStart(2, '0');
  const ss = String(safe % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function formatDateShort(ts: number): string {
  const d = new Date(ts);
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${mo}-${da} ${hh}:${mm}`;
}

function StatusBadge({ status }: { status: MeetingNoteStatus }) {
  switch (status) {
    case 'recording':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-red-500/18 px-1.5 py-0.5 text-[9.5px] font-medium text-red-300">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-400" />
          录音中
        </span>
      );
    case 'transcribing':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[9.5px] font-medium text-sky-300">
          <Loader2 className="h-2.5 w-2.5 animate-spin" />
          转写中
        </span>
      );
    case 'summarizing':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[9.5px] font-medium text-sky-300">
          <Loader2 className="h-2.5 w-2.5 animate-spin" />
          生成纪要
        </span>
      );
    case 'failed':
      return (
        <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[9.5px] font-medium text-amber-300">
          失败
        </span>
      );
    default:
      return (
        <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-300">
          已完成
        </span>
      );
  }
}

function AudioLevelBars({ level, active, paused }: { level: number; active: boolean; paused: boolean }) {
  const clamped = active && !paused ? Math.max(0.08, Math.min(1, level)) : 0.08;
  const weights = [0.55, 0.9, 1, 0.78, 0.62, 0.85, 0.45];

  return (
    <div className="flex h-4 items-center gap-[2px]" aria-hidden>
      {weights.map((w, idx) => {
        const pct = Math.max(18, Math.min(100, Math.round(clamped * w * 100)));
        return (
          <span
            key={idx}
            className={`w-[2.5px] rounded-full transition-all duration-150 ${
              active
                ? paused
                  ? 'bg-amber-300/60'
                  : 'bg-red-400'
                : 'bg-zinc-600/60'
            }`}
            style={{ height: `${pct}%` }}
          />
        );
      })}
    </div>
  );
}

export function MeetingPanel() {
  const recorder = useMeetingStore((s) => s.recorder);
  const notes = useMeetingStore((s) => s.notes);
  const selectedNoteId = useMeetingStore((s) => s.selectedNoteId);
  const activeNote = useMeetingStore((s) => s.activeNote);
  const offlineModel = useMeetingStore((s) => s.offlineModel);
  const streamingSummaries = useMeetingStore((s) => s.streamingSummaries);
  const summaryErrors = useMeetingStore((s) => s.summaryErrors);
  const starting = useMeetingStore((s) => s.starting);
  const stopping = useMeetingStore((s) => s.stopping);
  const exportingNoteId = useMeetingStore((s) => s.exportingNoteId);
  const actionError = useMeetingStore((s) => s.actionError);

  const loadRecorderState = useMeetingStore((s) => s.loadRecorderState);
  const loadNotes = useMeetingStore((s) => s.loadNotes);
  const loadOfflineModelStatus = useMeetingStore((s) => s.loadOfflineModelStatus);
  const selectNote = useMeetingStore((s) => s.selectNote);
  const startRecording = useMeetingStore((s) => s.startRecording);
  const pauseRecording = useMeetingStore((s) => s.pauseRecording);
  const stopRecording = useMeetingStore((s) => s.stopRecording);
  const deleteNote = useMeetingStore((s) => s.deleteNote);
  const summarizeNote = useMeetingStore((s) => s.summarizeNote);
  const exportNoteToShelf = useMeetingStore((s) => s.exportNoteToShelf);
  const downloadOfflineModel = useMeetingStore((s) => s.downloadOfflineModel);
  const clearActionError = useMeetingStore((s) => s.clearActionError);

  const sttSettings = useSettingsStore((s) => s.settings.stt);
  const pushNotification = useIslandStore((s) => s.pushNotification);

  const [subTab, setSubTab] = useState<'live' | 'history'>('live');
  const [liveContentTab, setLiveContentTab] = useState<'transcript' | 'summary'>('transcript');
  const [historyDetailTab, setHistoryDetailTab] = useState<'summary' | 'transcript'>('summary');
  const [titleInput, setTitleInput] = useState('');
  const [audioSource, setAudioSource] = useState<MeetingAudioSource>(
    recorder.isRecording ? recorder.audioSource : (sttSettings?.audioSource ?? 'system_and_mic'),
  );
  const [sttMode, setSttMode] = useState<SttMode>(
    recorder.isRecording ? recorder.sttMode : (sttSettings?.mode ?? 'cloud'),
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [mergeMemosInReport, setMergeMemosInReport] = useState(true);
  const [generatingReport, setGeneratingReport] = useState(false);

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    void loadRecorderState();
    void loadNotes();
    void loadOfflineModelStatus();
    return () => {
      mountedRef.current = false;
      useIslandStore.getState().setInputFocused(false);
    };
  }, [loadRecorderState, loadNotes, loadOfflineModelStatus]);

  useEffect(() => {
    void loadOfflineModelStatus();
  }, [sttSettings?.localModelId, loadOfflineModelStatus]);

  useEffect(() => {
    if (recorder.isRecording) {
      setAudioSource(recorder.audioSource);
      setSttMode(recorder.sttMode);
    }
  }, [recorder.isRecording, recorder.audioSource, recorder.sttMode]);

  useEffect(() => {
    if (recorder.isRecording && liveContentTab === 'transcript' && transcriptEndRef.current) {
      transcriptEndRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [recorder.isRecording, recorder.liveTranscript, liveContentTab]);

  const activateInput = async (el?: HTMLElement | null) => {
    useIslandStore.getState().setInputFocused(true);
    try {
      await invokeCommand(COMMANDS.SET_ISLAND_FOCUSABLE, { focusable: true });
    } catch {
      // Ignore in browser preview
    }
    if (mountedRef.current && el) {
      el.focus();
    }
  };

  // Current note to show in Live view (active recording note, or most recently stopped note)
  const liveNote: MeetingNote | null = recorder.isRecording
    ? notes.find((n) => n.id === recorder.activeNoteId) ?? null
    : activeNote ?? notes[0] ?? null;

  const liveNoteId = liveNote?.id ?? null;
  const liveStreamingSummary = liveNoteId ? streamingSummaries[liveNoteId] : undefined;
  const liveSummaryMarkdown =
    liveStreamingSummary ?? liveNote?.summaryMarkdown ?? '';
  const isLiveSummarizing =
    Boolean(liveStreamingSummary) || liveNote?.status === 'summarizing';
  const liveSummaryError = liveNoteId ? summaryErrors[liveNoteId] : undefined;
  const liveTranscriptText = recorder.isRecording
    ? recorder.liveTranscript
    : liveNote?.transcript ?? '';

  const offlineModelMeta = getOfflineSttModelMeta(
    offlineModel?.modelId ?? sttSettings?.localModelId,
  );
  const offlineModelSizeMb = offlineModel?.sizeMb || offlineModelMeta.sizeMb;
  const isTinyOfflineModel = offlineModelMeta.id === 'whisper-tiny';

  const needsOfflineDownload =
    !recorder.isRecording &&
    sttMode === 'local' &&
    offlineModel !== null &&
    !offlineModel.installed;

  const handleStart = async () => {
    clearActionError();
    if (needsOfflineDownload) {
      pushNotification({
        id: `stt_need_model_${Date.now()}`,
        title: '离线语音模型尚未下载',
        body: `请先一键下载 ${offlineModelMeta.label}（约 ${offlineModelSizeMb}MB）离线模型，或切换为云端 API 模式`,
        tone: 'warn',
        createdAt: Date.now(),
      });
      return;
    }
    try {
      await startRecording({
        title: titleInput.trim() || undefined,
        audioSource,
        sttMode,
      });
      setLiveContentTab('transcript');
    } catch {
      // Error surfaced via actionError
    }
  };

  const handleStop = async () => {
    const finished = await stopRecording();
    if (finished) {
      setLiveContentTab('summary');
      pushNotification({
        id: `meeting_stop_${Date.now()}`,
        title: '录音已结束，正在整理 AI 纪要',
        body: finished.title,
        tone: 'info',
        createdAt: Date.now(),
      });
    }
  };

  const handleCopyMarkdown = async (note: MeetingNote, overrideSummary?: string) => {
    const summary = overrideSummary || note.summaryMarkdown;
    const text = summary.trim()
      ? summary
      : `# ${note.title}\n\n${note.transcript || '（暂无转写内容）'}`;
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedId(note.id);
      pushNotification({
        id: `meeting_copy_${Date.now()}`,
        title: '已复制会议纪要 Markdown',
        body: note.title,
        tone: 'good',
        createdAt: Date.now(),
      });
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === note.id ? null : cur));
      }, 1600);
    }
  };

  const handleExportShelf = async (note: MeetingNote) => {
    try {
      const shelfItem = await exportNoteToShelf(note.id);
      pushNotification({
        id: `meeting_export_${Date.now()}`,
        title: '已导出至 AirShelf 暂存架',
        body: shelfItem.name,
        tone: 'good',
        createdAt: Date.now(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '导出失败');
      pushNotification({
        id: `meeting_export_err_${Date.now()}`,
        title: '导出到暂存架失败',
        body: msg,
        tone: 'warn',
        createdAt: Date.now(),
      });
    }
  };

  const handleWeeklyReport = async () => {
    if (generatingReport) return;
    setGeneratingReport(true);
    try {
      await generateWeeklyWorkReport({
        source: 'meeting',
        includeMemos: mergeMemosInReport,
        includeMeetings: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '生成周报失败');
      pushNotification({
        id: `meeting_report_err_${Date.now()}`,
        title: '生成本周周报失败',
        body: msg,
        tone: 'warn',
        createdAt: Date.now(),
      });
    } finally {
      if (mountedRef.current) {
        setGeneratingReport(false);
      }
    }
  };

  const detailNote: MeetingNote | null = selectedNoteId
    ? activeNote?.id === selectedNoteId
      ? activeNote
      : notes.find((n) => n.id === selectedNoteId) ?? null
    : null;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden px-3.5 pb-2 pt-2">
      {/* Sub-navigation: Live Recording vs History */}
      <div className="mb-2 flex shrink-0 items-center justify-between gap-2">
        <div className="flex items-center gap-1 rounded-xl bg-white/[0.04] p-0.5 ring-1 ring-white/[0.06]">
          <button
            type="button"
            onClick={() => setSubTab('live')}
            className={`flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-[10.5px] font-medium transition ${
              subTab === 'live'
                ? 'bg-white/[0.12] text-zinc-50 ring-1 ring-white/[0.08]'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Mic className={`h-3 w-3 ${recorder.isRecording ? 'text-red-400' : ''}`} />
            <span>实时录音</span>
            {recorder.isRecording && (
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" />
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setSubTab('history');
              void loadNotes();
            }}
            className={`flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-[10.5px] font-medium transition ${
              subTab === 'history'
                ? 'bg-white/[0.12] text-zinc-50 ring-1 ring-white/[0.08]'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <History className="h-3 w-3" />
            <span>历史纪要</span>
            {notes.length > 0 && (
              <span className="font-mono-num rounded-full bg-white/10 px-1.5 text-[9px] text-zinc-300">
                {notes.length}
              </span>
            )}
          </button>
        </div>

        {/* History Weekly Report Shortcut */}
        {subTab === 'history' && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setMergeMemosInReport((v) => !v)}
              title="切换是否在生成周报时一并合并本周备忘录"
              className={`flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-[10px] font-medium ring-1 transition ${
                mergeMemosInReport
                  ? 'bg-white/[0.1] text-zinc-200 ring-white/15'
                  : 'bg-black/35 text-zinc-500 ring-white/[0.06] hover:text-zinc-300'
              }`}
            >
              {mergeMemosInReport && <Check className="h-2.5 w-2.5 text-emerald-400" />}
              <span>含备忘</span>
            </button>

            <button
              type="button"
              disabled={generatingReport}
              onClick={() => void handleWeeklyReport()}
              title="一键汇总本周会议纪要（及备忘录）生成 Markdown 周报"
              className="flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg bg-amber-400/15 px-2.5 py-1 text-[10.5px] font-medium text-amber-200 ring-1 ring-amber-400/30 transition hover:bg-amber-400/25 disabled:cursor-wait disabled:opacity-55"
            >
              {generatingReport ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Sparkles className="h-3 w-3" />
              )}
              <span>本周转周报</span>
            </button>
          </div>
        )}

        {/* Mode Quick Toggles (Audio Source + STT Engine) */}
        {subTab === 'live' && (
          <div className="flex items-center gap-1.5">
            <div className="flex items-center rounded-lg bg-black/40 p-0.5 ring-1 ring-white/[0.07]">
              <button
                type="button"
                disabled={recorder.isRecording}
                onClick={() => setAudioSource('system_and_mic')}
                title="同时采集系统声音（会议对方）与麦克风"
                className={`flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[9.5px] font-medium transition disabled:cursor-not-allowed ${
                  audioSource === 'system_and_mic'
                    ? 'bg-white/[0.14] text-zinc-100'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                <Volume2 className="h-2.5 w-2.5" />
                <span>系统+麦</span>
              </button>
              <button
                type="button"
                disabled={recorder.isRecording}
                onClick={() => setAudioSource('mic_only')}
                title="仅录制麦克风声音"
                className={`flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[9.5px] font-medium transition disabled:cursor-not-allowed ${
                  audioSource === 'mic_only'
                    ? 'bg-white/[0.14] text-zinc-100'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                <Mic className="h-2.5 w-2.5" />
                <span>仅麦</span>
              </button>
            </div>

            <div className="flex items-center rounded-lg bg-black/40 p-0.5 ring-1 ring-white/[0.07]">
              <button
                type="button"
                disabled={recorder.isRecording}
                onClick={() => setSttMode('cloud')}
                title="云端 Whisper 兼容 API 语音转写"
                className={`flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[9.5px] font-medium transition disabled:cursor-not-allowed ${
                  sttMode === 'cloud'
                    ? 'bg-sky-500/20 text-sky-200'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                <Cloud className="h-2.5 w-2.5" />
                <span>云端 API</span>
              </button>
              <button
                type="button"
                disabled={recorder.isRecording}
                onClick={() => {
                  setSttMode('local');
                  void loadOfflineModelStatus();
                }}
                title={`本地离线语音模型转写（${offlineModelMeta.label} · 约 ${offlineModelSizeMb}MB，零上传更隐私）`}
                className={`flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[9.5px] font-medium transition disabled:cursor-not-allowed ${
                  sttMode === 'local'
                    ? 'bg-emerald-500/20 text-emerald-200'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                <Cpu className="h-2.5 w-2.5" />
                <span>离线 ~{offlineModelSizeMb}MB</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Live Recording Tab */}
      {subTab === 'live' && (
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden">
          {/* Recorder Control Strip */}
          <div className="flex shrink-0 items-center gap-2 rounded-xl bg-white/[0.04] px-2.5 py-1.5 ring-1 ring-white/[0.07]">
            <input
              ref={titleInputRef}
              type="text"
              disabled={recorder.isRecording}
              value={recorder.isRecording ? (liveNote?.title ?? titleInput) : titleInput}
              onPointerDown={() => {
                if (!recorder.isRecording) void activateInput(titleInputRef.current);
              }}
              onFocus={() => useIslandStore.getState().setInputFocused(true)}
              onBlur={() => useIslandStore.getState().setInputFocused(false)}
              onChange={(e) => setTitleInput(e.target.value)}
              placeholder="输入会议标题（留空将自动按时间命名）..."
              className="min-w-0 flex-1 bg-transparent text-[11.5px] font-medium text-zinc-100 placeholder-zinc-500 focus:outline-none disabled:text-zinc-300 select-text"
            />

            <AudioLevelBars
              level={recorder.audioLevel}
              active={recorder.isRecording}
              paused={recorder.isPaused}
            />

            <span
              className={`font-mono-num shrink-0 text-[11.5px] font-semibold ${
                recorder.isRecording
                  ? recorder.isPaused
                    ? 'text-amber-300'
                    : 'text-red-300'
                  : 'text-zinc-400'
              }`}
            >
              {formatMeetingClock(recorder.elapsedSec)}
            </span>

            {!recorder.isRecording ? (
              <button
                type="button"
                disabled={starting || needsOfflineDownload}
                onClick={() => void handleStart()}
                className="flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-red-500 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-red-400 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {starting ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Mic className="h-3 w-3" />
                )}
                <span>开始录音</span>
              </button>
            ) : (
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => void pauseRecording(!recorder.isPaused)}
                  title={recorder.isPaused ? '继续录音' : '暂停录音'}
                  className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg bg-white/[0.1] text-zinc-100 transition hover:bg-white/[0.18]"
                >
                  {recorder.isPaused ? (
                    <Play className="ml-0.5 h-3 w-3 fill-current text-emerald-300" />
                  ) : (
                    <Pause className="h-3 w-3 fill-current text-amber-300" />
                  )}
                </button>
                <button
                  type="button"
                  disabled={stopping}
                  onClick={() => void handleStop()}
                  title="停止录音并自动生成 AI 纪要"
                  className="flex cursor-pointer items-center gap-1 rounded-lg bg-zinc-100 px-2 py-1 text-[10.5px] font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
                >
                  {stopping ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Square className="h-2.5 w-2.5 fill-current text-red-500" />
                  )}
                  <span>结束纪要</span>
                </button>
              </div>
            )}
          </div>

          {/* Local Offline Model Prompt / Info Strip */}
          {!recorder.isRecording && sttMode === 'local' && (
            needsOfflineDownload && offlineModel ? (
              <div className="flex shrink-0 flex-col gap-1.5 rounded-xl bg-emerald-500/[0.08] px-3 py-2 ring-1 ring-emerald-400/25">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-emerald-100">
                    <Cpu className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
                    <span className="truncate" title={offlineModel.name}>
                      {offlineModel.downloading
                        ? `正在下载 ${offlineModelMeta.label}（~${offlineModelSizeMb}MB）`
                        : `需下载 ${offlineModelMeta.label}（~${offlineModelSizeMb}MB）离线语音模型`}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {!offlineModel.downloading && (
                      <button
                        type="button"
                        onClick={() => void downloadOfflineModel()}
                        className="flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg bg-emerald-400 px-2 py-0.5 text-[10.5px] font-semibold text-zinc-950 transition hover:bg-emerald-300"
                      >
                        <Download className="h-3 w-3 shrink-0" />
                        <span>一键下载</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setSttMode('cloud')}
                      className="shrink-0 cursor-pointer whitespace-nowrap rounded-lg bg-white/[0.08] px-2 py-0.5 text-[10.5px] text-zinc-200 transition hover:bg-white/[0.15]"
                    >
                      切回云端
                    </button>
                  </div>
                </div>

                {isTinyOfflineModel && (
                  <div className="flex items-center justify-between gap-2 text-[10px] text-amber-200/90">
                    <span className="min-w-0 truncate">
                      当前为 Tiny 档位；可切至 Base / Small 提升中文识别准确率
                    </span>
                    <button
                      type="button"
                      onClick={() => void openSettingsWindow()}
                      className="shrink-0 cursor-pointer whitespace-nowrap rounded-md bg-amber-400/15 px-1.5 py-0.5 text-[9.5px] font-medium text-amber-200 ring-1 ring-amber-400/30 transition hover:bg-amber-400/25"
                    >
                      去设置切换
                    </button>
                  </div>
                )}

                {offlineModel.downloading && (
                  <div className="flex items-center gap-2">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-black/45">
                      <div
                        className="h-full rounded-full bg-emerald-400 transition-all duration-200"
                        style={{ width: `${Math.max(2, Math.min(100, offlineModel.progress))}%` }}
                      />
                    </div>
                    <span className="font-mono-num shrink-0 text-[10px] text-emerald-200">
                      {Math.round(offlineModel.progress)}% · {formatBytes(offlineModel.downloadedBytes)} /{' '}
                      {formatBytes(offlineModel.totalBytes || offlineModelSizeMb * 1024 * 1024)}
                    </span>
                  </div>
                )}

                {offlineModel.error && (
                  <p className="text-[10.5px] text-amber-200">{offlineModel.error}</p>
                )}
              </div>
            ) : (
              <div className="flex shrink-0 items-center justify-between gap-2 rounded-xl bg-emerald-500/[0.06] px-2.5 py-1.5 ring-1 ring-emerald-400/18">
                <div className="flex min-w-0 items-center gap-1.5 text-[10.5px] text-emerald-100/90">
                  <Cpu className="h-3 w-3 shrink-0 text-emerald-300" />
                  <span
                    className="truncate"
                    title={`${offlineModel?.name ?? offlineModelMeta.label} (~${offlineModelSizeMb}MB)`}
                  >
                    {offlineModelMeta.label} · ~{offlineModelSizeMb}MB
                    {isTinyOfflineModel
                      ? '（Tiny 适合草稿，可切至 Base / Small 提升中文识别准确率）'
                      : ` · ${offlineModelMeta.badge}已就绪`}
                  </span>
                </div>
                {isTinyOfflineModel && (
                  <button
                    type="button"
                    onClick={() => void openSettingsWindow()}
                    className="shrink-0 cursor-pointer whitespace-nowrap rounded-md bg-white/[0.08] px-1.5 py-0.5 text-[9.5px] font-medium text-zinc-200 transition hover:bg-white/[0.15]"
                  >
                    切换模型
                  </button>
                )}
              </div>
            )
          )}

          {/* Action Error Banner */}
          {actionError && (
            <div className="flex shrink-0 items-center justify-between gap-2 rounded-xl bg-amber-500/10 px-2.5 py-1.5 text-[10.5px] text-amber-200 ring-1 ring-amber-400/25">
              <div className="flex min-w-0 items-center gap-1.5">
                <AlertTriangle className="h-3 w-3 shrink-0" />
                <span className="truncate">{actionError}</span>
              </div>
              <button
                type="button"
                onClick={clearActionError}
                className="shrink-0 cursor-pointer text-[10px] text-amber-300 hover:text-white"
              >
                关闭
              </button>
            </div>
          )}

          {/* Live Transcript / AI Summary Area */}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-white/[0.03] ring-1 ring-white/[0.07]">
            {/* Content Header Toolbar */}
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] px-2.5 py-1.5">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setLiveContentTab('transcript')}
                  className={`flex cursor-pointer items-center gap-1 rounded-lg px-2 py-0.5 text-[10.5px] font-medium transition ${
                    liveContentTab === 'transcript'
                      ? 'bg-white/[0.11] text-zinc-100'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <AudioLines className="h-3 w-3" />
                  <span>实时逐字稿</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLiveContentTab('summary')}
                  className={`flex cursor-pointer items-center gap-1 rounded-lg px-2 py-0.5 text-[10.5px] font-medium transition ${
                    liveContentTab === 'summary'
                      ? 'bg-white/[0.11] text-zinc-100'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Sparkles className="h-3 w-3 text-sky-300" />
                  <span>AI 结构化纪要</span>
                  {isLiveSummarizing && (
                    <Loader2 className="h-2.5 w-2.5 animate-spin text-sky-300" />
                  )}
                </button>
              </div>

              {liveNote && !recorder.isRecording && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={isLiveSummarizing}
                    onClick={() => {
                      setLiveContentTab('summary');
                      void summarizeNote(liveNote.id);
                    }}
                    title="重新生成 AI 会议纪要"
                    className="flex cursor-pointer items-center gap-1 rounded-lg bg-white/[0.06] px-2 py-0.5 text-[10px] font-medium text-zinc-200 transition hover:bg-white/[0.13] disabled:opacity-40"
                  >
                    <RefreshCw className={`h-2.5 w-2.5 ${isLiveSummarizing ? 'animate-spin' : ''}`} />
                    <span>重新生成</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleCopyMarkdown(liveNote, liveSummaryMarkdown)}
                    title="复制 Markdown 纪要"
                    className="flex cursor-pointer items-center gap-1 rounded-lg bg-white/[0.06] px-2 py-0.5 text-[10px] font-medium text-zinc-200 transition hover:bg-white/[0.13]"
                  >
                    {copiedId === liveNote.id ? (
                      <>
                        <Check className="h-2.5 w-2.5 text-emerald-400" />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-2.5 w-2.5" />
                        <span>复制 MD</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={exportingNoteId === liveNote.id}
                    onClick={() => void handleExportShelf(liveNote)}
                    title="导出为 .md 文件到 AirShelf 暂存架"
                    className="flex cursor-pointer items-center gap-1 rounded-lg bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-200 ring-1 ring-sky-400/25 transition hover:bg-sky-500/25 disabled:opacity-45"
                  >
                    {exportingNoteId === liveNote.id ? (
                      <Loader2 className="h-2.5 w-2.5 animate-spin" />
                    ) : (
                      <FileDown className="h-2.5 w-2.5" />
                    )}
                    <span>导出暂存架</span>
                  </button>
                </div>
              )}
            </div>

            {/* Content Body */}
            <div className="island-scroll flex-1 overflow-y-auto px-3 py-2">
              {liveContentTab === 'transcript' ? (
                liveTranscriptText ? (
                  <div className="whitespace-pre-wrap text-[11px] leading-[1.65] text-zinc-200 select-text">
                    {liveTranscriptText}
                    {recorder.isRecording && !recorder.isPaused && (
                      <span className="ml-1 inline-block h-3 w-1.5 animate-pulse rounded-[1px] bg-red-400 align-middle" />
                    )}
                    <div ref={transcriptEndRef} />
                  </div>
                ) : (
                  <div className="flex h-full flex-col items-center justify-center text-center">
                    <p className="text-[11px] font-medium text-zinc-300">
                      {recorder.isRecording
                        ? recorder.statusText || '正在聆听并实时转写语音...'
                        : '点击「开始录音」记录会议并实时转写'}
                    </p>
                    <p className="mt-0.5 text-[10px] text-zinc-500">
                      支持系统声音+麦克风同步采集，结束后自动提炼结构化纪要与待办
                    </p>
                  </div>
                )
              ) : liveSummaryError ? (
                <div className="rounded-lg bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-200 ring-1 ring-amber-400/25">
                  {liveSummaryError}
                </div>
              ) : liveSummaryMarkdown ? (
                <MarkdownContent
                  content={liveSummaryMarkdown}
                  streaming={isLiveSummarizing}
                  compact
                />
              ) : (
                <div className="flex h-full flex-col items-center justify-center text-center">
                  <p className="text-[11px] font-medium text-zinc-300">
                    {recorder.isRecording
                      ? '录音结束后将自动流式生成 AI 结构化纪要'
                      : '暂无 AI 纪要'}
                  </p>
                  {liveNote && !recorder.isRecording && (
                    <button
                      type="button"
                      onClick={() => void summarizeNote(liveNote.id)}
                      className="mt-2 flex cursor-pointer items-center gap-1 rounded-lg bg-zinc-100 px-2.5 py-1 text-[10.5px] font-semibold text-zinc-950 hover:bg-white"
                    >
                      <Sparkles className="h-3 w-3" />
                      <span>立即生成 AI 纪要</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* History Tab */}
      {subTab === 'history' && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {detailNote ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-white/[0.03] ring-1 ring-white/[0.07]">
              {/* Detail Header */}
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] px-2.5 py-1.5">
                <div className="flex min-w-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void selectNote(null)}
                    className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
                    title="返回历史列表"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                  </button>
                  <span className="truncate text-[11.5px] font-semibold text-zinc-100">
                    {detailNote.title}
                  </span>
                  <span className="font-mono-num shrink-0 text-[10px] text-zinc-500">
                    {formatDuration(detailNote.durationSec)}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      setHistoryDetailTab(
                        historyDetailTab === 'summary' ? 'transcript' : 'summary',
                      )
                    }
                    className="cursor-pointer rounded-lg bg-white/[0.07] px-2 py-0.5 text-[10px] font-medium text-zinc-200 hover:bg-white/[0.14]"
                  >
                    {historyDetailTab === 'summary' ? '看逐字稿' : '看 AI 纪要'}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setHistoryDetailTab('summary');
                      void summarizeNote(detailNote.id);
                    }}
                    title="重新总结"
                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-sky-300"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${
                        streamingSummaries[detailNote.id] || detailNote.status === 'summarizing'
                          ? 'animate-spin text-sky-300'
                          : ''
                      }`}
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      void handleCopyMarkdown(
                        detailNote,
                        streamingSummaries[detailNote.id] ?? detailNote.summaryMarkdown,
                      )
                    }
                    title="复制 Markdown"
                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
                  >
                    {copiedId === detailNote.id ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={exportingNoteId === detailNote.id}
                    onClick={() => void handleExportShelf(detailNote)}
                    title="导出 .md 到 AirShelf 暂存架"
                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-400 hover:bg-sky-500/15 hover:text-sky-300"
                  >
                    {exportingNoteId === detailNote.id ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <FileDown className="h-3 w-3" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => void deleteNote(detailNote.id)}
                    title="删除纪要"
                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-500 hover:bg-red-500/15 hover:text-red-300"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>

              {/* Detail Content */}
              <div className="island-scroll flex-1 overflow-y-auto px-3 py-2">
                {historyDetailTab === 'summary' ? (
                  <MarkdownContent
                    content={
                      streamingSummaries[detailNote.id] ||
                      detailNote.summaryMarkdown ||
                      '暂无 AI 纪要，可点击上方刷新图标立即总结。'
                    }
                    streaming={
                      Boolean(streamingSummaries[detailNote.id]) ||
                      detailNote.status === 'summarizing'
                    }
                    compact
                  />
                ) : (
                  <div className="whitespace-pre-wrap text-[11px] leading-[1.65] text-zinc-200 select-text">
                    {detailNote.transcript || '（暂无原始逐字稿）'}
                  </div>
                )}
              </div>
            </div>
          ) : notes.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 text-center">
              <FileText className="h-5 w-5 text-zinc-600" />
              <p className="mt-1.5 text-[11.5px] font-medium text-zinc-300">暂无历史会议纪要</p>
              <p className="mt-0.5 text-[10.5px] text-zinc-500">
                完成一次会议录音后，转写逐字稿与 AI 结构化纪要会自动归档至此
              </p>
            </div>
          ) : (
            <div className="island-scroll flex flex-1 flex-col gap-1.5 overflow-y-auto pr-0.5">
              {notes.map((note) => (
                <div
                  key={note.id}
                  onClick={() => {
                    setHistoryDetailTab('summary');
                    void selectNote(note.id);
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      setHistoryDetailTab('summary');
                      void selectNote(note.id);
                    }
                  }}
                  className="group flex cursor-pointer items-center justify-between gap-2.5 rounded-xl bg-white/[0.035] px-3 py-2 ring-1 ring-white/[0.06] transition hover:bg-white/[0.075]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[11.5px] font-semibold text-zinc-100">
                        {note.title}
                      </span>
                      <StatusBadge status={note.status} />
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-[10px] text-zinc-500">
                      <span className="font-mono-num">{formatDateShort(note.createdAt)}</span>
                      <span className="font-mono-num">{formatDuration(note.durationSec)}</span>
                      <span>{note.sttMode === 'local' ? '离线模型' : '云端 API'}</span>
                    </div>
                  </div>

                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="flex shrink-0 items-center gap-0.5"
                  >
                    <button
                      type="button"
                      disabled={exportingNoteId === note.id}
                      onClick={() => void handleExportShelf(note)}
                      title="导出 .md 到 AirShelf"
                      className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-500 transition hover:bg-sky-500/15 hover:text-sky-300"
                    >
                      <FileDown className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteNote(note.id)}
                      title="删除会议纪要"
                      className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-zinc-500 transition hover:bg-red-500/15 hover:text-red-300"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
