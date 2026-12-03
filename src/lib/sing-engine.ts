/**
 * Pure frontend audio/beat driving engine for the "Sing Along" companion feature:
 * 1. SingMicAnalyzer: Real-time Web Audio microphone RMS + noise gate + hysteresis mouth state.
 * 2. playSingPraiseSound: Pure Web Audio gentle chime triad (no external audio assets).
 * 3. computeAutoSingFrame: Deterministic lyric/playback cadence pseudo-mouth & energy driver.
 */

export interface SingMicReading {
  /** Normalized RMS level in [0, 1] */
  level: number;
  /** Hysteresis-smoothed mouth-open boolean */
  speaking: boolean;
}

export type SingMicLevelListener = (reading: SingMicReading) => void;

export interface SingMicAnalyzerOptions {
  /** Noise gate open threshold in [0, 1] (default: 0.035) */
  noiseGate?: number;
  /** Hysteresis close threshold in [0, 1] (default: 0.022) */
  closeThreshold?: number;
  /** Sampling throttle interval in ms (default: 60) */
  throttleMs?: number;
  /** Minimum hold duration after voice drops below closeThreshold (default: 140ms) */
  holdMs?: number;
}

export interface AutoSingFrame {
  autoMouthOpen: boolean;
  /** Beat/singing energy in [0, 1] */
  autoEnergy: number;
}

const DEFAULT_NOISE_GATE = 0.035;
const DEFAULT_CLOSE_THRESHOLD = 0.022;
const DEFAULT_THROTTLE_MS = 60;
const DEFAULT_HOLD_MS = 140;

function createAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    return new AudioCtx();
  } catch {
    return null;
  }
}

function formatMicPermissionError(err: unknown): string {
  if (err && typeof err === 'object' && 'name' in err) {
    const name = String((err as { name?: unknown }).name ?? '');
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return '麦克风权限被拒绝，请在系统或应用设置中允许访问麦克风';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return '未检测到可用的麦克风输入设备';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return '麦克风正被其他程序占用，暂时无法采集声音';
    }
    if (name === 'OverconstrainedError') {
      return '当前麦克风不支持所需的音频采集参数';
    }
    if (name === 'SecurityError') {
      return '当前运行环境受安全策略限制，无法访问麦克风';
    }
  }
  if (err instanceof Error && err.message.trim()) {
    return `无法开启麦克风：${err.message}`;
  }
  return '无法开启麦克风采集，请检查设备与权限设置';
}

export class SingMicAnalyzer {
  private readonly noiseGate: number;
  private readonly closeThreshold: number;
  private readonly throttleMs: number;
  private readonly holdMs: number;

  private listeners = new Set<SingMicLevelListener>();
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private floatBuffer: Float32Array<ArrayBuffer> | null = null;
  private byteBuffer: Uint8Array<ArrayBuffer> | null = null;

  private rafId: number | null = null;
  private running = false;
  private startSeq = 0;
  private pendingStart: Promise<void> | null = null;
  private lastSampleAt = 0;
  private smoothedLevel = 0;
  private speaking = false;
  private lastVoiceAt = 0;

  constructor(options: SingMicAnalyzerOptions = {}) {
    this.noiseGate = options.noiseGate ?? DEFAULT_NOISE_GATE;
    this.closeThreshold = Math.min(
      this.noiseGate,
      options.closeThreshold ?? DEFAULT_CLOSE_THRESHOLD,
    );
    this.throttleMs = Math.max(16, options.throttleMs ?? DEFAULT_THROTTLE_MS);
    this.holdMs = Math.max(0, options.holdMs ?? DEFAULT_HOLD_MS);
  }

  isRunning(): boolean {
    return this.running;
  }

  onLevel(cb: SingMicLevelListener): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private emit(reading: SingMicReading): void {
    for (const cb of this.listeners) {
      try {
        cb(reading);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  async start(): Promise<void> {
    if (this.running) return;
    if (this.pendingStart) return this.pendingStart;

    const seq = ++this.startSeq;
    const run = this.startInternal(seq).finally(() => {
      if (this.pendingStart === run) {
        this.pendingStart = null;
      }
    });
    this.pendingStart = run;
    return run;
  }

  private async startInternal(seq: number): Promise<void> {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      throw new Error('当前运行环境不支持麦克风音频采集');
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false,
      });
    } catch (err) {
      if (seq !== this.startSeq) return;
      throw new Error(formatMicPermissionError(err));
    }

    if (seq !== this.startSeq) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    const ctx = createAudioContext();
    if (!ctx) {
      for (const track of stream.getTracks()) track.stop();
      throw new Error('当前环境不支持 Web Audio API，无法分析麦克风音量');
    }

    try {
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      if (seq !== this.startSeq) {
        for (const track of stream.getTracks()) track.stop();
        void ctx.close().catch(() => {});
        return;
      }

      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.3;
      source.connect(analyser);

      this.stream = stream;
      this.ctx = ctx;
      this.source = source;
      this.analyser = analyser;
      this.floatBuffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      this.byteBuffer = new Uint8Array(new ArrayBuffer(analyser.fftSize));
      this.running = true;
      this.lastSampleAt = 0;
      this.smoothedLevel = 0;
      this.speaking = false;
      this.lastVoiceAt = 0;

      const tick = (now: number) => {
        if (!this.running) return;
        if (this.lastSampleAt === 0 || now - this.lastSampleAt >= this.throttleMs) {
          this.lastSampleAt = now;
          this.sampleFrame(now);
        }
        this.rafId = window.requestAnimationFrame(tick);
      };

      this.rafId = window.requestAnimationFrame(tick);
    } catch (err) {
      for (const track of stream.getTracks()) track.stop();
      void ctx.close().catch(() => {});
      if (seq !== this.startSeq) return;
      this.stream = null;
      this.ctx = null;
      throw new Error(formatMicPermissionError(err));
    }
  }

  private sampleFrame(now: number): void {
    const analyser = this.analyser;
    if (!analyser) return;

    let sumSquares = 0;
    let count = 0;

    if (typeof analyser.getFloatTimeDomainData === 'function' && this.floatBuffer) {
      analyser.getFloatTimeDomainData(this.floatBuffer);
      count = this.floatBuffer.length;
      for (let i = 0; i < count; i += 1) {
        const s = this.floatBuffer[i];
        sumSquares += s * s;
      }
    } else if (this.byteBuffer) {
      analyser.getByteTimeDomainData(this.byteBuffer);
      count = this.byteBuffer.length;
      for (let i = 0; i < count; i += 1) {
        const s = (this.byteBuffer[i] - 128) / 128;
        sumSquares += s * s;
      }
    }

    const rms = count > 0 ? Math.sqrt(sumSquares / count) : 0;
    const rawLevel = Math.min(1, Math.max(0, rms * 3.5));

    // Asymmetric EMA smoothing: fast attack, gentle release
    const alpha = rawLevel > this.smoothedLevel ? 0.65 : 0.35;
    this.smoothedLevel = this.smoothedLevel * (1 - alpha) + rawLevel * alpha;

    const gatedLevel =
      this.smoothedLevel < this.noiseGate * 0.35 ? 0 : Math.min(1, this.smoothedLevel);

    if (this.speaking) {
      if (this.smoothedLevel >= this.closeThreshold) {
        this.lastVoiceAt = now;
      } else if (now - this.lastVoiceAt >= this.holdMs) {
        this.speaking = false;
      }
    } else if (this.smoothedLevel >= this.noiseGate) {
      this.speaking = true;
      this.lastVoiceAt = now;
    }

    this.emit({
      level: gatedLevel,
      speaking: this.speaking,
    });
  }

  stop(): void {
    this.startSeq += 1;
    this.pendingStart = null;
    const wasRunning = this.running || this.stream !== null || this.ctx !== null;
    this.running = false;

    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    if (this.source) {
      try {
        this.source.disconnect();
      } catch {
        // Ignore
      }
      this.source = null;
    }

    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {
        // Ignore
      }
      this.analyser = null;
    }

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
      this.stream = null;
    }

    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      void ctx.close().catch(() => {});
    }

    this.floatBuffer = null;
    this.byteBuffer = null;
    this.smoothedLevel = 0;
    this.speaking = false;
    this.lastSampleAt = 0;
    this.lastVoiceAt = 0;

    if (wasRunning) {
      this.emit({ level: 0, speaking: false });
    }
  }
}

class SingPraiseAudioEngine {
  private ctx: AudioContext | null = null;

  private getContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = createAudioContext();
      if (!this.ctx) return null;
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  playPraise(): void {
    const ctx = this.getContext();
    if (!ctx) return;

    try {
      const now = ctx.currentTime;

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(2800, now);
      filter.Q.setValueAtTime(0.8, now);

      const master = ctx.createGain();
      master.gain.setValueAtTime(0.18, now);

      filter.connect(master);
      master.connect(ctx.destination);

      // Gentle C-major triad chime arpeggio: C5 -> E5 -> G5
      const notes = [
        { freq: 523.25, delay: 0, duration: 0.17, gain: 0.52 },
        { freq: 659.25, delay: 0.068, duration: 0.18, gain: 0.56 },
        { freq: 783.99, delay: 0.136, duration: 0.25, gain: 0.62 },
      ];

      notes.forEach((note, idx) => {
        const startAt = now + note.delay;
        const stopAt = startAt + note.duration;

        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(note.freq, startAt);

        const shimmerOsc = ctx.createOscillator();
        const shimmerGain = ctx.createGain();
        shimmerOsc.type = 'triangle';
        shimmerOsc.frequency.setValueAtTime(note.freq * 2, startAt);

        gain.gain.setValueAtTime(0.001, startAt);
        gain.gain.linearRampToValueAtTime(note.gain, startAt + 0.014);
        gain.gain.exponentialRampToValueAtTime(0.001, stopAt);

        shimmerGain.gain.setValueAtTime(0.001, startAt);
        shimmerGain.gain.linearRampToValueAtTime(note.gain * 0.16, startAt + 0.01);
        shimmerGain.gain.exponentialRampToValueAtTime(
          0.001,
          startAt + note.duration * 0.96,
        );

        osc.connect(gain);
        gain.connect(filter);

        shimmerOsc.connect(shimmerGain);
        shimmerGain.connect(filter);

        osc.onended = () => {
          try {
            osc.disconnect();
            gain.disconnect();
            shimmerOsc.disconnect();
            shimmerGain.disconnect();
            if (idx === notes.length - 1) {
              filter.disconnect();
              master.disconnect();
            }
          } catch {
            // Ignore
          }
        };

        osc.start(startAt);
        osc.stop(stopAt + 0.01);
        shimmerOsc.start(startAt);
        shimmerOsc.stop(stopAt + 0.01);
      });
    } catch {
      // Never crash UI on Web Audio errors
    }
  }
}

const singPraiseAudio = new SingPraiseAudioEngine();

export function playSingPraiseSound(): void {
  singPraiseAudio.playPraise();
}

export function hasSingableLyric(lyricLine?: string): boolean {
  const trimmed = lyricLine?.trim() ?? '';
  if (!trimmed) return false;
  if (/^[♪♫🎵🎶•.\-~\s]+$/.test(trimmed)) return false;
  if (/^(纯音乐|间奏|instrumental|music)$/i.test(trimmed)) return false;
  return true;
}

function hashLyricSeed(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  }
  return hash;
}

export function computeAutoSingFrame(params: {
  isPlaying: boolean;
  lyricLine?: string;
  timestampMs?: number;
  positionSec?: number;
}): AutoSingFrame {
  if (!params.isPlaying || !hasSingableLyric(params.lyricLine)) {
    return { autoMouthOpen: false, autoEnergy: 0 };
  }

  const lyric = params.lyricLine!.trim();
  const seed = hashLyricSeed(lyric);
  const t = params.timestampMs ?? Date.now();

  // Derive natural syllable cadence (320-410ms cycle) and phrase envelope from lyric seed
  const syllableCycleMs = 320 + (seed % 90);
  const phase = ((seed % 360) * Math.PI) / 180;
  const posOffsetMs = typeof params.positionSec === 'number' ? params.positionSec * 120 : 0;

  const syllableWave = Math.sin(((t + posOffsetMs) / syllableCycleMs) * Math.PI * 2 + phase);
  const phraseEnvelope =
    0.5 + 0.5 * Math.sin(((t + posOffsetMs) / 1250) * Math.PI * 2 + phase * 0.5);

  // Brief breath pause on spaces/punctuation along the lyric line
  const charIndex = Math.floor(t / (syllableCycleMs * 0.85)) % lyric.length;
  const currentChar = lyric[charIndex] ?? '';
  const isPauseChar = /[\s,，.。!！?？;；、·\-—]/.test(currentChar);

  const autoMouthOpen = !isPauseChar && syllableWave > -0.18;
  const rawEnergy = isPauseChar
    ? 0.16
    : 0.24 + 0.48 * Math.max(0, (syllableWave + 1) * 0.5) + 0.28 * phraseEnvelope;

  return {
    autoMouthOpen,
    autoEnergy: Math.min(1, Math.max(0, Number(rawEnergy.toFixed(3)))),
  };
}
