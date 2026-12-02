export type AmbientPreset = 'off' | 'rain' | 'cafe' | 'brown';

type ActiveAmbientPreset = Exclude<AmbientPreset, 'off'>;

interface CachedSamples {
  sampleRate: number;
  channels: [Float32Array, Float32Array];
}

class AmbientNoiseEngine {
  private ctx: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private gainNode: GainNode | null = null;
  private currentPreset: AmbientPreset = 'off';
  private volume = 0.42;
  private closeTimer: number | null = null;
  private sampleCache = new Map<ActiveAmbientPreset, CachedSamples>();

  private getOrCreateChannels(
    preset: ActiveAmbientPreset,
    sampleRate: number,
  ): [Float32Array, Float32Array] {
    const cached = this.sampleCache.get(preset);
    if (cached && cached.sampleRate === sampleRate) {
      return cached.channels;
    }

    const durationSec = 6;
    const length = sampleRate * durationSec;
    const left = new Float32Array(length);
    const right = new Float32Array(length);
    const channels: [Float32Array, Float32Array] = [left, right];

    for (let ch = 0; ch < 2; ch += 1) {
      const data = channels[ch];
      if (preset === 'brown') {
        let lastOut = 0;
        for (let i = 0; i < length; i += 1) {
          const white = Math.random() * 2 - 1;
          lastOut = (lastOut + 0.02 * white) / 1.02;
          data[i] = lastOut * 2.8;
        }
      } else {
        // Paul Kellet pink noise generator (rain / cafe base)
        let b0 = 0;
        let b1 = 0;
        let b2 = 0;
        let b3 = 0;
        let b4 = 0;
        let b5 = 0;
        let b6 = 0;
        const scale = preset === 'rain' ? 0.048 : 0.04;
        for (let i = 0; i < length; i += 1) {
          const white = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + white * 0.0555179;
          b1 = 0.99332 * b1 + white * 0.0750759;
          b2 = 0.969 * b2 + white * 0.153852;
          b3 = 0.8665 * b3 + white * 0.3104856;
          b4 = 0.55 * b4 + white * 0.5329522;
          b5 = -0.7616 * b5 - white * 0.016898;
          const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
          b6 = white * 0.115926;
          data[i] = pink * scale;
        }
      }

      // Crossfade loop seam (first/last 2048 samples) for seamless playback
      const fadeSamples = Math.min(2048, Math.floor(length / 8));
      for (let i = 0; i < fadeSamples; i += 1) {
        const t = i / fadeSamples;
        const endIdx = length - fadeSamples + i;
        data[endIdx] = data[endIdx] * (1 - t) + data[i] * t;
      }
    }

    this.sampleCache.set(preset, { sampleRate, channels });
    return channels;
  }

  private buildNoiseBuffer(ctx: AudioContext, preset: ActiveAmbientPreset): AudioBuffer {
    const [left, right] = this.getOrCreateChannels(preset, ctx.sampleRate);
    const buffer = ctx.createBuffer(2, left.length, ctx.sampleRate);
    buffer.getChannelData(0).set(left);
    buffer.getChannelData(1).set(right);
    return buffer;
  }

  private tearDownImmediate(): void {
    if (this.closeTimer !== null) {
      window.clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
    if (this.source) {
      try {
        this.source.stop();
        this.source.disconnect();
      } catch {
        // Already stopped
      }
      this.source = null;
    }
    if (this.gainNode) {
      try {
        this.gainNode.disconnect();
      } catch {
        // Ignore
      }
      this.gainNode = null;
    }
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      void ctx.close().catch(() => {});
    }
  }

  setPreset(preset: AmbientPreset, volume?: number): void {
    if (typeof volume === 'number') {
      this.volume = Math.max(0, Math.min(1, volume));
    }

    if (preset === 'off') {
      this.currentPreset = 'off';
      if (this.ctx && this.gainNode) {
        const now = this.ctx.currentTime;
        this.gainNode.gain.cancelScheduledValues(now);
        this.gainNode.gain.setValueAtTime(this.gainNode.gain.value, now);
        this.gainNode.gain.linearRampToValueAtTime(0.0001, now + 0.25);
        if (this.closeTimer !== null) window.clearTimeout(this.closeTimer);
        this.closeTimer = window.setTimeout(() => {
          this.tearDownImmediate();
        }, 280);
      } else {
        this.tearDownImmediate();
      }
      return;
    }

    if (this.currentPreset === preset && this.ctx && this.gainNode) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      this.setVolume(this.volume);
      return;
    }

    this.tearDownImmediate();
    this.currentPreset = preset;

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }

      const source = ctx.createBufferSource();
      source.buffer = this.buildNoiseBuffer(ctx, preset);
      source.loop = true;

      const filter = ctx.createBiquadFilter();
      if (preset === 'rain') {
        filter.type = 'bandpass';
        filter.frequency.value = 1150;
        filter.Q.value = 0.55;
      } else if (preset === 'cafe') {
        filter.type = 'lowpass';
        filter.frequency.value = 680;
        filter.Q.value = 0.9;
      } else {
        filter.type = 'lowpass';
        filter.frequency.value = 260;
        filter.Q.value = 0.7;
      }

      const gainNode = ctx.createGain();
      const targetGain = Math.max(0.001, this.volume * 0.45);
      gainNode.gain.setValueAtTime(0.001, ctx.currentTime);
      gainNode.gain.linearRampToValueAtTime(targetGain, ctx.currentTime + 0.35);

      source.connect(filter);
      filter.connect(gainNode);
      gainNode.connect(ctx.destination);
      source.start();

      this.ctx = ctx;
      this.source = source;
      this.gainNode = gainNode;
    } catch {
      this.tearDownImmediate();
      this.currentPreset = 'off';
    }
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.ctx && this.gainNode && this.currentPreset !== 'off') {
      const now = this.ctx.currentTime;
      this.gainNode.gain.cancelScheduledValues(now);
      this.gainNode.gain.setValueAtTime(this.gainNode.gain.value, now);
      this.gainNode.gain.linearRampToValueAtTime(
        Math.max(0.001, this.volume * 0.45),
        now + 0.12,
      );
    }
  }

  dispose(): void {
    this.currentPreset = 'off';
    this.tearDownImmediate();
  }
}

export const ambientNoiseEngine = new AmbientNoiseEngine();
