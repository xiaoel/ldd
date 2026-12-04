import { useEffect, useMemo, useRef, useState, type FormEvent, type PointerEvent } from 'react';
import {
  Check,
  ClipboardPaste,
  Copy,
  FileDown,
  FileText,
  GripVertical,
  Headphones,
  Loader2,
  Mic,
  MicOff,
  Minus,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  X,
  Zap,
} from 'lucide-react';
import { useTeleprompterStore } from '@/stores/teleprompter-store';
import { useMeetingStore } from '@/stores/meeting-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useShelfStore } from '@/stores/shelf-store';
import { useIslandStore } from '@/stores/island-store';
import { copyToClipboard, formatBytes, readFromClipboard } from '@/lib/format';
import { advanceScriptCursor, extractRecentQuestion, tokenizeScript } from '@/lib/script-aligner';
import { openSettingsWindow } from '@/lib/tauri-bridge';
import {
  POPUP_RESIZE_LIMITS,
  RESIZE_STORAGE_KEYS,
  ResizeHandle,
} from '@/components/common/ResizeHandle';

interface ScriptTemplate {
  id: string;
  label: string;
  script: string;
  contextNotes: string;
}

const SCRIPT_TEMPLATES: ScriptTemplate[] = [
  {
    id: 'pitch',
    label: '产品路演',
    script:
      '各位评委好，今天展示的是 IslandAI —— 专为 AI 时代打造的跨平台桌面灵动岛中枢。\n\n' +
      '我们在日常高频工作流中发现三个核心痛点：跨软件传文件太割裂、后台 Agent 像黑盒不敢放权、线上汇报看稿眼神飘忽。\n\n' +
      'IslandAI 用一颗常驻屏幕顶部、零焦点抢占的极简胶囊一次解决：拖拽即收纳或触发 AI 魔法槽，本地 MCP 守护进程提供 P0 红色安全审批闸门，并配备系统级防录屏隐形提词器。',
    contextNotes:
      '产品路演场景：重点强调技术底座轻量化（空闲内存<60MB）、零 Resize 60fps 动效与安全隐私（仅绑 127.0.0.1 + 系统钥匙串）。',
  },
  {
    id: 'interview',
    label: '面试自我介绍',
    script:
      '面试官您好，我是一名专注桌面端与 AI 工程落地的全栈工程师，过去三年主导过多个高并发客户端与智能体工作流产品。\n\n' +
      '我非常看重性能与交互细节的平衡：在最近主导的 IslandAI 项目中，我们采用 Rust + Tauri v2 与 React 19 架构，解决了透明窗口精准点击穿透、不抢前台焦点与 MCP 人工审批闭环。\n\n' +
      '期待今天能结合贵司业务场景，深入交流架构取舍与工程实践。',
    contextNotes:
      '技术面试背景：熟悉 Rust / TypeScript / React / Tauri / MCP 协议与 AI Agent 编排。',
  },
  {
    id: 'xhs',
    label: '小红书口播',
    script:
      '家人们谁懂啊！我把 iPhone 的灵动岛搬到 Windows 和 Mac 电脑顶部了，而且塞进了真正能干活的 AI！\n\n' +
      '看好了：随便拖一张图甩到屏幕最上面，左边直接暂存随时拖进微信和 PS，右边丢进魔法槽两秒反推出高奢提示词。\n\n' +
      '更绝的是你现在听我一气呵成讲完这段，其实屏幕摄像头正下方正挂着隐形提词器 —— 录屏和开会共享屏幕完全隐身，只有我自己看得见！',
    contextNotes:
      '短视频口播风格：节奏明快、前 3 秒给视觉反差、突出 15 秒一镜到底演示。',
  },
];

const VOICE_RMS_THRESHOLD = 0.022;
const VOICE_HOLD_MS = 650;

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionInstanceLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstanceLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function TeleprompterView() {
  const mode = useTeleprompterStore((s) => s.mode);
  const captureProtected = useTeleprompterStore((s) => s.captureProtected);
  const isScrolling = useTeleprompterStore((s) => s.isScrolling);
  const voiceFollowEnabled = useTeleprompterStore((s) => s.voiceFollowEnabled);
  const activeSpeakableIndex = useTeleprompterStore((s) => s.activeSpeakableIndex);
  const speechFollowStatus = useTeleprompterStore((s) => s.speechFollowStatus);
  const script = useTeleprompterStore((s) => s.script);
  const contextNotes = useTeleprompterStore((s) => s.contextNotes);
  const isEditingScript = useTeleprompterStore((s) => s.isEditingScript);
  const assistState = useTeleprompterStore((s) => s.assistState);

  const setMode = useTeleprompterStore((s) => s.setMode);
  const setIsScrolling = useTeleprompterStore((s) => s.setIsScrolling);
  const setVoiceFollowEnabled = useTeleprompterStore((s) => s.setVoiceFollowEnabled);
  const setActiveSpeakableIndex = useTeleprompterStore((s) => s.setActiveSpeakableIndex);
  const setSpeechFollowStatus = useTeleprompterStore((s) => s.setSpeechFollowStatus);
  const setLastCapturedQuestion = useTeleprompterStore((s) => s.setLastCapturedQuestion);
  const resetVoiceCursor = useTeleprompterStore((s) => s.resetVoiceCursor);
  const setEditingScript = useTeleprompterStore((s) => s.setEditingScript);
  const saveScript = useTeleprompterStore((s) => s.saveScript);
  const closeTeleprompter = useTeleprompterStore((s) => s.closeTeleprompter);
  const toggleCaptureProtection = useTeleprompterStore((s) => s.toggleCaptureProtection);
  const runAiAssist = useTeleprompterStore((s) => s.runAiAssist);

  const recorder = useMeetingStore((s) => s.recorder);
  const startMeetingRecording = useMeetingStore((s) => s.startRecording);
  const stopMeetingRecording = useMeetingStore((s) => s.stopRecording);

  const tpSettings = useSettingsStore((s) => s.settings.teleprompter);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const startNativeDrag = useShelfStore((s) => s.startNativeDrag);
  const setExpanded = useIslandStore((s) => s.setExpanded);
  const pushNotification = useIslandStore((s) => s.pushNotification);
  const setResizeHeight = useIslandStore((s) => s.setResizeHeight);

  const teleprompterResizeLimits = POPUP_RESIZE_LIMITS.teleprompter;

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const voiceHintTimerRef = useRef<number | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const cursorRef = useRef(activeSpeakableIndex);
  const tokenRefs = useRef<Map<number, HTMLSpanElement>>(new Map());
  const speechActiveRef = useRef(false);
  const [isHoverPaused, setIsHoverPaused] = useState(false);
  const [voiceActive, setVoiceActive] = useState(false);
  const [voiceHint, setVoiceHint] = useState<string | null>(null);
  const [localSpeed, setLocalSpeed] = useState(tpSettings.scrollSpeed || 1);
  const [startingStealthListen, setStartingStealthListen] = useState(false);

  const { tokens, speakableIndexByTokenIndex } = useMemo(() => {
    const nextTokens = tokenizeScript(script);
    const map = new Map<number, number>();
    let speakableIdx = 0;
    for (const token of nextTokens) {
      if (token.isSpeakable) {
        map.set(token.index, speakableIdx);
        speakableIdx += 1;
      }
    }
    return { tokens: nextTokens, speakableIndexByTokenIndex: map };
  }, [script]);

  useEffect(() => {
    cursorRef.current = activeSpeakableIndex;
  }, [activeSpeakableIndex]);

  // Script editor drafts
  const [draftScript, setDraftScript] = useState(script);
  const [draftNotes, setDraftNotes] = useState(contextNotes);
  const [savingScript, setSavingScript] = useState(false);

  // AI Assist input
  const [assistPrompt, setAssistPrompt] = useState('');
  const [copiedAssist, setCopiedAssist] = useState(false);

  useEffect(() => {
    setLocalSpeed(tpSettings.scrollSpeed || 1);
  }, [tpSettings.scrollSpeed]);

  useEffect(() => {
    if (isEditingScript) {
      setDraftScript(script);
      setDraftNotes(contextNotes);
    }
  }, [isEditingScript, script, contextNotes]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      if (voiceHintTimerRef.current !== null) {
        window.clearTimeout(voiceHintTimerRef.current);
        voiceHintTimerRef.current = null;
      }
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  // Optional Web Audio API microphone RMS voice-follow detector (graceful fallback)
  useEffect(() => {
    if (!voiceFollowEnabled || mode !== 'script' || isEditingScript) {
      setVoiceActive(false);
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    let audioCtx: AudioContext | null = null;
    let rafId: number | null = null;
    let lastVoiceAt = 0;
    let prevVoiceActive = false;

    const releaseAudio = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
        stream = null;
      }
      if (audioCtx) {
        const ctx = audioCtx;
        audioCtx = null;
        void ctx.close().catch(() => {});
      }
    };

    const startMic = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('当前环境不支持麦克风跟读');
        }
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        if (cancelled) {
          releaseAudio();
          return;
        }
        audioCtx = new AudioContext();
        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);
        const buffer = new Float32Array(analyser.fftSize);

        const sample = () => {
          if (cancelled) return;
          analyser.getFloatTimeDomainData(buffer);
          let sumSq = 0;
          for (let i = 0; i < buffer.length; i += 1) {
            sumSq += buffer[i] * buffer[i];
          }
          const rms = Math.sqrt(sumSq / buffer.length);
          const now = performance.now();
          let nextVoiceActive = prevVoiceActive;
          if (rms >= VOICE_RMS_THRESHOLD) {
            lastVoiceAt = now;
            nextVoiceActive = true;
          } else if (now - lastVoiceAt > VOICE_HOLD_MS) {
            nextVoiceActive = false;
          }
          if (nextVoiceActive !== prevVoiceActive) {
            prevVoiceActive = nextVoiceActive;
            setVoiceActive(nextVoiceActive);
          }
          rafId = window.requestAnimationFrame(sample);
        };
        rafId = window.requestAnimationFrame(sample);
      } catch {
        releaseAudio();
        if (!cancelled && !speechActiveRef.current) {
          setVoiceFollowEnabled(false);
          setVoiceActive(false);
          setSpeechFollowStatus('idle');
          setVoiceHint('未获取到麦克风权限，已回退匀速滚动');
          if (voiceHintTimerRef.current !== null) {
            window.clearTimeout(voiceHintTimerRef.current);
          }
          voiceHintTimerRef.current = window.setTimeout(() => {
            voiceHintTimerRef.current = null;
            setVoiceHint(null);
          }, 2600);
        }
      }
    };

    void startMic();

    return () => {
      cancelled = true;
      releaseAudio();
      setVoiceActive(false);
    };
  }, [voiceFollowEnabled, mode, isEditingScript, setVoiceFollowEnabled, setSpeechFollowStatus]);

  // Word-level Web Speech API follow alongside RMS detector (graceful fallback to rms_fallback)
  useEffect(() => {
    if (!voiceFollowEnabled || mode !== 'script' || isEditingScript) {
      speechActiveRef.current = false;
      setSpeechFollowStatus('idle');
      return;
    }

    const SpeechRecognitionCtor = getSpeechRecognitionCtor();
    if (!SpeechRecognitionCtor) {
      speechActiveRef.current = false;
      setSpeechFollowStatus('rms_fallback');
      return;
    }

    let cancelled = false;
    let recognition: SpeechRecognitionInstanceLike | null = null;
    let restartTimer: number | null = null;
    let fallbackToRms = false;

    const startRecognition = () => {
      if (cancelled || fallbackToRms) return;
      try {
        const rec = new SpeechRecognitionCtor();
        recognition = rec;
        rec.continuous = true;
        rec.interimResults = true;
        rec.lang = 'zh-CN';

        rec.onstart = () => {
          if (cancelled) return;
          speechActiveRef.current = true;
          setSpeechFollowStatus('listening_speech');
        };

        rec.onresult = (event) => {
          if (cancelled) return;
          const total = event.results.length;
          if (total === 0) return;
          const startIdx = Math.max(0, total - 4);
          let latestText = '';
          for (let i = startIdx; i < total; i += 1) {
            const alt = event.results[i]?.[0];
            if (alt?.transcript) {
              latestText += ` ${alt.transcript}`;
            }
          }
          if (!latestText.trim()) return;
          const nextPos = advanceScriptCursor(tokens, cursorRef.current, latestText);
          if (nextPos !== cursorRef.current) {
            cursorRef.current = nextPos;
            setActiveSpeakableIndex(nextPos);
          }
          setVoiceActive(true);
        };

        rec.onerror = () => {
          if (cancelled) return;
          fallbackToRms = true;
          speechActiveRef.current = false;
          setSpeechFollowStatus('rms_fallback');
        };

        rec.onend = () => {
          if (cancelled || fallbackToRms) return;
          restartTimer = window.setTimeout(() => {
            restartTimer = null;
            startRecognition();
          }, 250);
        };

        rec.start();
      } catch {
        fallbackToRms = true;
        speechActiveRef.current = false;
        if (!cancelled) {
          setSpeechFollowStatus('rms_fallback');
        }
      }
    };

    startRecognition();

    return () => {
      cancelled = true;
      speechActiveRef.current = false;
      if (restartTimer !== null) {
        window.clearTimeout(restartTimer);
        restartTimer = null;
      }
      try {
        recognition?.stop();
      } catch {
        // Ignore stop errors
      }
      recognition = null;
    };
  }, [
    voiceFollowEnabled,
    mode,
    isEditingScript,
    tokens,
    setActiveSpeakableIndex,
    setSpeechFollowStatus,
  ]);

  // Smoothly keep the active speakable token centered in the teleprompter viewport
  useEffect(() => {
    if (mode !== 'script' || isEditingScript || activeSpeakableIndex < 0) {
      return;
    }
    tokenRefs.current.get(activeSpeakableIndex)?.scrollIntoView({
      block: 'center',
      behavior: 'smooth',
    });
  }, [activeSpeakableIndex, mode, isEditingScript]);

  // 60fps requestAnimationFrame smooth teleprompter scrolling (zero per-frame store writes)
  useEffect(() => {
    if (mode !== 'script' || isEditingScript || !isScrolling || isHoverPaused) {
      return;
    }
    if (
      voiceFollowEnabled &&
      speechFollowStatus === 'listening_speech' &&
      activeSpeakableIndex >= 0
    ) {
      return;
    }
    if (voiceFollowEnabled && !voiceActive) {
      return;
    }

    let rafId: number | null = null;
    let lastTs = performance.now();

    const step = (now: number) => {
      const dt = Math.min(0.064, (now - lastTs) / 1000);
      lastTs = now;
      const el = scrollContainerRef.current;
      if (el) {
        const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
        if (maxScroll > 0) {
          // Base 26 px/sec * scrollSpeed
          const nextTop = el.scrollTop + 26 * localSpeed * dt;
          if (nextTop >= maxScroll - 0.5) {
            el.scrollTop = maxScroll;
            setIsScrolling(false);
            return;
          }
          el.scrollTop = nextTop;
        }
      }
      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [
    mode,
    isEditingScript,
    isScrolling,
    isHoverPaused,
    voiceFollowEnabled,
    speechFollowStatus,
    activeSpeakableIndex,
    voiceActive,
    localSpeed,
    setIsScrolling,
  ]);

  const handleAdjustSpeed = (delta: number) => {
    const next = Math.max(0.5, Math.min(2.5, Math.round((localSpeed + delta) * 10) / 10));
    setLocalSpeed(next);
    void updateSettings({ teleprompter: { scrollSpeed: next } }).catch(() => {});
  };

  const handleResetScroll = () => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
    resetVoiceCursor();
  };

  const handleStartStealthListen = async () => {
    setStartingStealthListen(true);
    try {
      await startMeetingRecording({
        title: '隐形听会实时助攻',
        audioSource: 'system_only',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '无法开启隐形听会');
      pushNotification({
        id: `tp_stealth_err_${Date.now()}`,
        title: `开启隐形听会失败：${msg}`,
        tone: 'bad',
        createdAt: Date.now(),
      });
    } finally {
      setStartingStealthListen(false);
    }
  };

  const handleCaptureAndAnswer = () => {
    const question = extractRecentQuestion(recorder.liveTranscript);
    if (!question) {
      pushNotification({
        id: `tp_capture_empty_${Date.now()}`,
        title: '暂未捕获到对方提问，请稍候或手动输入',
        tone: 'info',
        createdAt: Date.now(),
      });
      return;
    }
    setLastCapturedQuestion(question);
    setAssistPrompt(question);
    void runAiAssist(question, 'answer_points');
  };

  const handleSaveDraft = async () => {
    setSavingScript(true);
    try {
      await saveScript(draftScript, draftNotes);
      setEditingScript(false);
    } catch {
      pushNotification({
        id: `tp_save_err_${Date.now()}`,
        title: '保存提词稿失败',
        tone: 'bad',
        createdAt: Date.now(),
      });
    } finally {
      setSavingScript(false);
    }
  };

  const handleSubmitAssist = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = assistPrompt.trim();
    if (!trimmed) return;
    void runAiAssist(trimmed, 'answer_points');
  };

  const handlePasteAssistPrompt = async () => {
    const text = await readFromClipboard();
    if (text && text.trim()) {
      setAssistPrompt(text.trim());
    }
  };

  const handleGenerateSummary = () => {
    const seed = assistPrompt.trim() || assistState.outputText || script.slice(0, 4000);
    void runAiAssist(seed, 'meeting_summary');
  };

  const handleCopyAssist = async () => {
    if (!assistState.outputText) return;
    const ok = await copyToClipboard(assistState.outputText);
    if (ok) {
      setCopiedAssist(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedAssist(false);
      }, 1800);
    }
  };

  const handleShelfItemPointerDown = (fileId: string, e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    dragCleanupRef.current?.();
    const startX = e.clientX;
    const startY = e.clientY;
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
    };
    const onMove = (ev: globalThis.PointerEvent) => {
      if ((ev.buttons & 1) === 0) {
        cleanup();
        return;
      }
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 6) {
        cleanup();
        void startNativeDrag([fileId]);
      }
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const fontSizePx = Math.max(14, Math.min(26, tpSettings.fontSizePx || 16));
  const bgOpacity = Math.max(0.55, Math.min(0.95, tpSettings.opacity || 0.88));

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden text-zinc-100"
      style={{
        backgroundColor: `rgba(9, 10, 13, ${bgOpacity})`,
        backdropFilter: 'blur(20px)',
      }}
    >
      {/* Top Minimal Control Bar */}
      <div className="flex h-[36px] shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] px-3">
        {/* Mode Switch Pill */}
        <div className="flex items-center gap-0.5 rounded-lg bg-white/[0.05] p-0.5 ring-1 ring-white/[0.06]">
          <button
            type="button"
            onClick={() => setMode('script')}
            className={`cursor-pointer rounded-md px-2 py-0.5 text-[10.5px] font-medium transition ${
              mode === 'script'
                ? 'bg-white/[0.14] text-zinc-50'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            口播滚词
          </button>
          <button
            type="button"
            onClick={() => setMode('ai_assist')}
            className={`flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-medium transition ${
              mode === 'ai_assist'
                ? 'bg-white/[0.14] text-zinc-50'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Sparkles className="h-2.5 w-2.5 text-sky-300" />
            <span>AI 实时助攻</span>
          </button>
        </div>

        {/* Center Privacy Shield Badge (clickable to toggle real OS capture exclusion) */}
        <button
          type="button"
          onClick={() => void toggleCaptureProtection()}
          title="点击切换系统级防录屏/防共享屏幕状态"
          className={`flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-medium ring-1 transition ${
            captureProtected === null
              ? 'bg-white/[0.06] text-zinc-300 ring-white/15 hover:bg-white/[0.11]'
              : captureProtected === true
                ? 'bg-emerald-500/15 text-emerald-300 ring-emerald-400/30 hover:bg-emerald-500/22'
                : 'bg-amber-500/15 text-amber-200 ring-amber-400/35 hover:bg-amber-500/22'
          }`}
        >
          {captureProtected === null ? (
            <>
              <Loader2 className="h-3 w-3 shrink-0 animate-spin text-zinc-300" />
              <span>校验防录屏中…</span>
            </>
          ) : captureProtected === true ? (
            <>
              <ShieldCheck className="h-3 w-3 shrink-0 text-emerald-400" />
              <span>防录屏隐身中 · 共享屏幕不可见</span>
            </>
          ) : (
            <>
              <ShieldAlert className="h-3 w-3 shrink-0 text-amber-300" />
              <span>当前环境防录屏受限 / 已关闭</span>
            </>
          )}
        </button>

        {/* Right Compact Tools */}
        <div className="flex items-center gap-1">
          {mode === 'script' && !isEditingScript && (
            <>
              <button
                type="button"
                onClick={() => setIsScrolling(!isScrolling)}
                title={isScrolling ? '暂停滚动' : '开始滚动'}
                className={`flex h-6 w-6 cursor-pointer items-center justify-center rounded-md transition ${
                  isScrolling
                    ? 'bg-zinc-100 text-zinc-950'
                    : 'bg-white/[0.08] text-zinc-200 hover:bg-white/[0.15]'
                }`}
              >
                {isScrolling ? (
                  <Pause className="h-3 w-3 fill-current" />
                ) : (
                  <Play className="ml-0.5 h-3 w-3 fill-current" />
                )}
              </button>

              <div className="flex items-center rounded-md bg-white/[0.05] px-1 ring-1 ring-white/[0.06]">
                <button
                  type="button"
                  onClick={() => handleAdjustSpeed(-0.2)}
                  title="减速"
                  className="flex h-5 w-4 cursor-pointer items-center justify-center text-zinc-400 hover:text-zinc-100"
                >
                  <Minus className="h-2.5 w-2.5" />
                </button>
                <span className="font-mono-num px-1 text-[10px] text-zinc-300">
                  {localSpeed.toFixed(1)}×
                </span>
                <button
                  type="button"
                  onClick={() => handleAdjustSpeed(0.2)}
                  title="加速"
                  className="flex h-5 w-4 cursor-pointer items-center justify-center text-zinc-400 hover:text-zinc-100"
                >
                  <Plus className="h-2.5 w-2.5" />
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  const next = !voiceFollowEnabled;
                  setVoiceFollowEnabled(next);
                  if (next) setIsScrolling(true);
                }}
                title={voiceFollowEnabled ? '关闭语音跟读' : '开启语音跟读（说话滚屏、停顿暂缓）'}
                className={`flex h-6 w-6 cursor-pointer items-center justify-center rounded-md transition ${
                  voiceFollowEnabled
                    ? voiceActive
                      ? 'bg-emerald-500/25 text-emerald-300 ring-1 ring-emerald-400/40'
                      : 'bg-sky-500/20 text-sky-300 ring-1 ring-sky-400/35'
                    : 'text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200'
                }`}
              >
                {voiceFollowEnabled ? <Mic className="h-3 w-3" /> : <MicOff className="h-3 w-3" />}
              </button>

              <button
                type="button"
                onClick={handleResetScroll}
                title="回到开头"
                className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-100"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            </>
          )}

          {mode === 'script' && (
            <button
              type="button"
              onClick={() => setEditingScript(!isEditingScript)}
              title={isEditingScript ? '返回滚词视图' : '编辑演讲稿与背景知识'}
              className={`flex h-6 w-6 cursor-pointer items-center justify-center rounded-md transition ${
                isEditingScript
                  ? 'bg-white/15 text-zinc-50 ring-1 ring-white/15'
                  : 'text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100'
              }`}
            >
              <Pencil className="h-3 w-3" />
            </button>
          )}

          <button
            type="button"
            onClick={closeTeleprompter}
            title="关闭隐形提词器"
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.1] hover:text-zinc-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Mode 1: Script Reading View */}
      {mode === 'script' && !isEditingScript && (
        <div
          onMouseEnter={() => setIsHoverPaused(true)}
          onMouseLeave={() => setIsHoverPaused(false)}
          className="relative flex-1 overflow-hidden px-5"
        >
          {/* Reading sightline anchor marker directly under camera */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[9px] text-emerald-400/75"
          >
            ▸
          </span>

          {/* Subtle status hint pill */}
          {(voiceHint || (isScrolling && isHoverPaused) || (voiceFollowEnabled && isScrolling)) && (
            <div className="pointer-events-none absolute bottom-1.5 right-3 z-10 rounded-full bg-black/70 px-2 py-0.5 text-[9.5px] text-zinc-300 ring-1 ring-white/10">
              {voiceHint
                ? voiceHint
                : isHoverPaused
                  ? '悬停已暂缓 · 移开继续'
                  : speechFollowStatus === 'listening_speech'
                    ? '词级语音跟读中'
                    : voiceActive
                      ? '人声跟读滚动中'
                      : '等待说话自动续滚'}
            </div>
          )}

          <div
            ref={scrollContainerRef}
            className="island-scroll h-full overflow-y-auto py-5 text-center leading-[1.65] tracking-[0.01em] text-zinc-100 whitespace-pre-wrap"
            style={{
              fontSize: `${fontSizePx}px`,
              maskImage:
                'linear-gradient(to bottom, transparent 0%, black 18%, black 82%, transparent 100%)',
              WebkitMaskImage:
                'linear-gradient(to bottom, transparent 0%, black 18%, black 82%, transparent 100%)',
            }}
          >
            {!script.trim()
              ? '暂无提词稿，点击右上角铅笔图标编辑或套用示范模板。'
              : tokens.map((token) => {
                  if (!token.isSpeakable) {
                    return <span key={token.index}>{token.text}</span>;
                  }
                  const speakableIdx = speakableIndexByTokenIndex.get(token.index) ?? -1;
                  const isActive = activeSpeakableIndex >= 0 && speakableIdx === activeSpeakableIndex;
                  const isPassed = activeSpeakableIndex >= 0 && speakableIdx < activeSpeakableIndex;
                  return (
                    <span
                      key={token.index}
                      ref={(el) => {
                        if (speakableIdx < 0) return;
                        if (el) {
                          tokenRefs.current.set(speakableIdx, el);
                        } else {
                          tokenRefs.current.delete(speakableIdx);
                        }
                      }}
                      onClick={() => {
                        if (speakableIdx >= 0) {
                          cursorRef.current = speakableIdx;
                          setActiveSpeakableIndex(speakableIdx);
                        }
                      }}
                      className={`cursor-pointer transition-colors duration-150 ${
                        isActive
                          ? 'rounded bg-emerald-500/18 px-0.5 text-emerald-300'
                          : isPassed
                            ? 'text-zinc-500 hover:text-zinc-300'
                            : 'text-zinc-100 hover:text-emerald-200'
                      }`}
                    >
                      {token.text}
                    </span>
                  );
                })}
          </div>
        </div>
      )}

      {/* Mode 1B: Inline Script & Context Editor */}
      {mode === 'script' && isEditingScript && (
        <div className="relative flex flex-1 flex-col gap-2 overflow-hidden p-3">
          <ResizeHandle
            storageKey={RESIZE_STORAGE_KEYS.teleprompter}
            defaultSize={{ width: 620, height: teleprompterResizeLimits.defaultHeight }}
            minHeight={teleprompterResizeLimits.minHeight}
            maxHeight={teleprompterResizeLimits.maxHeight}
            onChange={(size) => setResizeHeight('teleprompter', size.height)}
            className="bottom-2 right-2"
          />
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-[10.5px] text-zinc-400">快捷示范模板：</span>
              {SCRIPT_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => {
                    setDraftScript(tpl.script);
                    setDraftNotes(tpl.contextNotes);
                  }}
                  className="cursor-pointer rounded-md bg-white/[0.06] px-2 py-0.5 text-[10.5px] font-medium text-zinc-200 ring-1 ring-white/[0.08] transition hover:bg-white/[0.13]"
                >
                  {tpl.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setEditingScript(false)}
                className="cursor-pointer rounded-lg px-2.5 py-1 text-[11px] text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200"
              >
                取消
              </button>
              <button
                type="button"
                disabled={savingScript}
                onClick={() => void handleSaveDraft()}
                className="flex cursor-pointer items-center gap-1 rounded-lg bg-zinc-100 px-3 py-1 text-[11px] font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
              >
                <Check className="h-3 w-3" />
                <span>保存稿件</span>
              </button>
            </div>
          </div>

          <textarea
            value={draftScript}
            onChange={(e) => setDraftScript(e.target.value)}
            placeholder="输入你的口播稿件或汇报提纲..."
            className="island-scroll min-h-[96px] max-h-[260px] flex-1 resize-y rounded-xl bg-black/55 px-3 py-2 text-[12px] leading-relaxed text-zinc-100 placeholder-zinc-500 ring-1 ring-white/10 focus:outline-none focus:ring-white/25 select-text"
          />

          <input
            type="text"
            value={draftNotes}
            onChange={(e) => setDraftNotes(e.target.value)}
            placeholder="可选背景知识/人设（供 AI 实时助攻参考，如项目亮点、岗位背景）"
            className="rounded-lg bg-black/45 px-3 py-1.5 text-[11px] text-zinc-200 placeholder-zinc-500 ring-1 ring-white/[0.08] focus:outline-none focus:ring-white/25 select-text"
          />
        </div>
      )}

      {/* Mode 2: Real-Time Meeting / Interview AI Assist */}
      {mode === 'ai_assist' && (
        <div className="relative flex flex-1 flex-col gap-2 overflow-hidden p-3">
          <ResizeHandle
            storageKey={RESIZE_STORAGE_KEYS.teleprompter}
            defaultSize={{ width: 620, height: teleprompterResizeLimits.defaultHeight }}
            minHeight={teleprompterResizeLimits.minHeight}
            maxHeight={teleprompterResizeLimits.maxHeight}
            onChange={(size) => setResizeHeight('teleprompter', size.height)}
            className="bottom-2 right-2"
          />
          {/* Stealth Meeting AI Copilot Bar */}
          <div className="flex items-center justify-between gap-2 rounded-xl bg-white/[0.04] px-2.5 py-1.5 ring-1 ring-white/[0.08]">
            {!recorder.isRecording ? (
              <>
                <div className="flex min-w-0 items-center gap-2">
                  <Headphones className="h-3.5 w-3.5 shrink-0 text-sky-300" />
                  <span className="text-[11px] font-medium text-zinc-200">
                    隐形听会副驾驶
                  </span>
                  <span className="truncate text-[10.5px] text-zinc-500">
                    仅采集系统音频，随时抓听对方提问
                  </span>
                </div>
                <button
                  type="button"
                  disabled={startingStealthListen}
                  onClick={() => void handleStartStealthListen()}
                  className="flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-sky-500/20 px-2.5 py-1 text-[11px] font-medium text-sky-200 ring-1 ring-sky-400/35 transition hover:bg-sky-500/30 disabled:opacity-50"
                >
                  {startingStealthListen ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Headphones className="h-3 w-3" />
                  )}
                  <span>开启隐形听会</span>
                </button>
              </>
            ) : (
              <>
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="relative flex h-2 w-2 shrink-0">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
                  </span>
                  <span className="shrink-0 text-[10.5px] font-medium text-emerald-300">
                    隐形听会中
                  </span>
                  <span className="line-clamp-1 min-w-0 flex-1 text-[11px] text-zinc-300">
                    {extractRecentQuestion(recorder.liveTranscript) ||
                      '正在实时监听对方发言，等待提问...'}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={assistState.status === 'running'}
                    onClick={handleCaptureAndAnswer}
                    title="抓取最近提问并立即生成 3 条回答要点"
                    className="flex cursor-pointer items-center gap-1 rounded-lg bg-emerald-500/22 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 ring-1 ring-emerald-400/40 transition hover:bg-emerald-500/32 disabled:opacity-40"
                  >
                    <Zap className="h-3 w-3" />
                    <span>抓听秒答</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void stopMeetingRecording()}
                    title="停止隐形听会"
                    className="flex cursor-pointer items-center gap-1 rounded-lg bg-white/[0.06] px-2 py-1 text-[10.5px] font-medium text-zinc-300 ring-1 ring-white/10 transition hover:bg-red-500/20 hover:text-red-200 hover:ring-red-400/30"
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                    <span>停止听会</span>
                  </button>
                </div>
              </>
            )}
          </div>

          <form onSubmit={handleSubmitAssist} className="flex items-center gap-1.5">
            <div className="flex flex-1 items-center gap-1.5 rounded-xl bg-black/55 px-2.5 py-1.5 ring-1 ring-white/12 focus-within:ring-white/30">
              <input
                type="text"
                value={assistPrompt}
                onChange={(e) => setAssistPrompt(e.target.value)}
                placeholder="输入对方提问或面试难题，回车即刻在镜头下方流式生成 3 条回答思路..."
                className="flex-1 bg-transparent text-[12px] text-zinc-100 placeholder-zinc-500 focus:outline-none select-text"
              />
              <button
                type="button"
                onClick={() => void handlePasteAssistPrompt()}
                title="粘贴剪贴板问题"
                className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
              >
                <ClipboardPaste className="h-3.5 w-3.5" />
              </button>
            </div>

            <button
              type="submit"
              disabled={assistState.status === 'running' || !assistPrompt.trim()}
              className="flex h-[32px] shrink-0 cursor-pointer items-center gap-1 rounded-xl bg-zinc-100 px-3 text-[11.5px] font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-40"
            >
              {assistState.status === 'running' && assistState.mode === 'answer_points' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3 w-3" />
              )}
              <span>秒答</span>
            </button>

            <button
              type="button"
              disabled={assistState.status === 'running'}
              onClick={handleGenerateSummary}
              title="一键生成结构化会议纪要并自动送入 AirShelf"
              className="flex h-[32px] shrink-0 cursor-pointer items-center gap-1 rounded-xl bg-white/[0.08] px-2.5 text-[11px] font-medium text-zinc-100 ring-1 ring-white/10 transition hover:bg-white/[0.15] disabled:opacity-40"
            >
              <FileText className="h-3.5 w-3.5 text-emerald-300" />
              <span>生成纪要入架</span>
            </button>
          </form>

          {/* Streaming Answer Points / Summary Output */}
          <div className="relative flex-1 overflow-hidden rounded-xl bg-black/40 ring-1 ring-white/[0.08]">
            {assistState.status === 'failed' ? (
              <div className="flex h-full items-center justify-between gap-3 px-3.5 py-2 text-[11.5px] text-amber-200">
                <span className="line-clamp-2 flex-1 leading-relaxed">
                  {assistState.error || 'AI 助攻调用失败，请检查模型配置或网络。'}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  {Boolean(
                    assistState.error && /key|api|配置|未设置/i.test(assistState.error),
                  ) && (
                    <button
                      type="button"
                      onClick={() => void openSettingsWindow()}
                      className="flex cursor-pointer items-center gap-1 rounded-lg bg-white/[0.1] px-2.5 py-1 text-[11px] font-medium text-zinc-100 ring-1 ring-white/15 hover:bg-white/[0.16]"
                    >
                      <Settings className="h-3 w-3" />
                      <span>去设置</span>
                    </button>
                  )}
                  {assistPrompt.trim() && (
                    <button
                      type="button"
                      onClick={() => void runAiAssist(assistPrompt.trim(), assistState.mode)}
                      className="cursor-pointer rounded-lg bg-amber-400/20 px-2.5 py-1 text-[11px] font-medium text-amber-100 ring-1 ring-amber-400/35 hover:bg-amber-400/30"
                    >
                      重试
                    </button>
                  )}
                </div>
              </div>
            ) : assistState.outputText ? (
              <>
                <div className="island-scroll h-full overflow-y-auto px-3.5 py-2.5 pr-16 text-[13px] leading-[1.62] text-zinc-100 whitespace-pre-wrap select-text">
                  {assistState.outputText}
                  {assistState.status === 'running' && (
                    <span className="ml-1 inline-block h-3 w-1.5 animate-pulse rounded-[1px] bg-sky-300 align-middle" />
                  )}
                </div>
                {assistState.status === 'completed' && (
                  <button
                    type="button"
                    onClick={() => void handleCopyAssist()}
                    className="absolute right-2 top-2 flex cursor-pointer items-center gap-1 rounded-lg bg-zinc-900/90 px-2 py-1 text-[10px] font-medium text-zinc-200 ring-1 ring-white/12 transition hover:bg-white/15"
                  >
                    {copiedAssist ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-400" />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>复制</span>
                      </>
                    )}
                  </button>
                )}
              </>
            ) : (
              <div className="flex h-full flex-col items-center justify-center px-4 text-center">
                <p className="text-[12px] font-medium text-zinc-300">
                  镜头正下方隐形 AI 实时助攻已就绪
                </p>
                <p className="mt-1 text-[11px] text-zinc-500">
                  输入或粘贴面试官/客户提问秒出 3 条口语化要点，会后一键生成结构化纪要直投 AirShelf
                </p>
              </div>
            )}
          </div>

          {/* Generated Meeting Summary Shelf Artifact Pill */}
          {assistState.shelfItem && (
            <div className="flex items-center justify-between gap-2 rounded-xl bg-emerald-500/10 px-3 py-1.5 ring-1 ring-emerald-400/25">
              <div
                role="button"
                tabIndex={0}
                onPointerDown={(e) =>
                  assistState.shelfItem &&
                  handleShelfItemPointerDown(assistState.shelfItem.id, e)
                }
                title="按住拖出纪要文件到任意软件"
                className="flex min-w-0 cursor-grab items-center gap-2 active:cursor-grabbing"
              >
                <FileDown className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
                <span className="truncate text-[11px] font-medium text-emerald-100">
                  {assistState.shelfItem.name}
                </span>
                <span className="font-mono-num text-[10px] text-emerald-200/75">
                  {formatBytes(assistState.shelfItem.sizeBytes)}
                </span>
                <GripVertical className="h-3 w-3 text-emerald-300/70" />
              </div>

              <button
                type="button"
                onClick={() => {
                  closeTeleprompter();
                  setExpanded(true, 'shelf');
                }}
                className="shrink-0 cursor-pointer rounded-lg bg-emerald-400/20 px-2 py-0.5 text-[10.5px] font-medium text-emerald-100 hover:bg-emerald-400/30"
              >
                去 AirShelf 查看
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
