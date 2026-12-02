/**
 * Pure Web Audio API synthesizer for a warm, gentle cyber wooden fish ("咚~") sound.
 * Uses a pitched-drop sine fundamental + soft woody overtone through a low-pass filter
 * with ~140ms natural decay and restrained volume so it never sounds harsh.
 */
class WoodenFishAudioEngine {
  private ctx: AudioContext | null = null;

  private getContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx || this.ctx.state === 'closed') {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      try {
        this.ctx = new AudioCtx();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  playTap(): void {
    const ctx = this.getContext();
    if (!ctx) return;

    try {
      const now = ctx.currentTime;

      // Warm low-pass filter + restrained master volume
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(920, now);
      filter.Q.setValueAtTime(1.1, now);

      const master = ctx.createGain();
      master.gain.setValueAtTime(0.24, now);

      filter.connect(master);
      master.connect(ctx.destination);

      // 1. Hollow wooden fundamental: gentle pitch drop 420Hz -> 165Hz (~140ms)
      const bodyOsc = ctx.createOscillator();
      const bodyGain = ctx.createGain();
      bodyOsc.type = 'sine';
      bodyOsc.frequency.setValueAtTime(420, now);
      bodyOsc.frequency.exponentialRampToValueAtTime(165, now + 0.068);

      bodyGain.gain.setValueAtTime(0.001, now);
      bodyGain.gain.linearRampToValueAtTime(0.72, now + 0.006);
      bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.145);

      bodyOsc.connect(bodyGain);
      bodyGain.connect(filter);
      bodyOsc.onended = () => {
        try {
          bodyOsc.disconnect();
          bodyGain.disconnect();
        } catch {
          // Ignore
        }
      };

      // 2. Soft woody overtone knock (~75ms)
      const knockOsc = ctx.createOscillator();
      const knockGain = ctx.createGain();
      knockOsc.type = 'triangle';
      knockOsc.frequency.setValueAtTime(640, now);
      knockOsc.frequency.exponentialRampToValueAtTime(295, now + 0.038);

      knockGain.gain.setValueAtTime(0.001, now);
      knockGain.gain.linearRampToValueAtTime(0.22, now + 0.004);
      knockGain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);

      knockOsc.connect(knockGain);
      knockGain.connect(filter);
      knockOsc.onended = () => {
        try {
          knockOsc.disconnect();
          knockGain.disconnect();
          filter.disconnect();
          master.disconnect();
        } catch {
          // Ignore
        }
      };

      bodyOsc.start(now);
      bodyOsc.stop(now + 0.155);
      knockOsc.start(now);
      knockOsc.stop(now + 0.085);
    } catch {
      // Never crash UI on Web Audio errors
    }
  }

  dispose(): void {
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      void ctx.close().catch(() => {});
    }
  }
}

export const woodenFishAudio = new WoodenFishAudioEngine();
