import cityAmbienceUrl from '../assets/audio/city-ambience.mp3';

/**
 * Looping city ambience audio engine with altitude-responsive volume & air-absorption filtering.
 * Gets fuller and brighter near street level, receding into a distant skyline hum up high.
 */
export class AmbientAudio {
  private ctx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private filterNode: BiquadFilterNode | null = null;
  private source: AudioBufferSourceNode | null = null;
  private buffer: AudioBuffer | null = null;
  private rawBytes: Promise<ArrayBuffer | null> | null = null;
  private initPromise: Promise<void> | null = null;

  private enabled = true;
  private volume = 0.72;
  private lastAltitude = 45;
  private lastPaused = false;
  private disposed = false;

  constructor() {
    this.rawBytes = fetch(cityAmbienceUrl)
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .catch(() => null);

    window.addEventListener('pointerdown', this.onUserGesture, { passive: true });
    window.addEventListener('keydown', this.onUserGesture, { passive: true });
    window.addEventListener('touchstart', this.onUserGesture, { passive: true });
  }

  private readonly onUserGesture = (): void => {
    void this.ensureStarted();
  };

  private removeGestureListeners(): void {
    window.removeEventListener('pointerdown', this.onUserGesture);
    window.removeEventListener('keydown', this.onUserGesture);
    window.removeEventListener('touchstart', this.onUserGesture);
  }

  /** Attempt to initialize / resume Web Audio immediately (or wait for first user gesture if blocked). */
  async ensureStarted(): Promise<void> {
    if (this.disposed) return;

    // Create & resume AudioContext synchronously inside user gesture call stack when possible.
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.filterNode = this.ctx.createBiquadFilter();
      this.filterNode.type = 'lowpass';
      this.filterNode.frequency.value = 2400;
      this.filterNode.Q.value = 0.55;

      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = 0;

      this.filterNode.connect(this.gainNode);
      this.gainNode.connect(this.ctx.destination);
    }

    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        return;
      }
    }

    if (this.ctx.state === 'running' && this.source) {
      this.removeGestureListeners();
      this.applyMix();
      return;
    }

    if (this.initPromise) {
      await this.initPromise;
      return;
    }

    this.initPromise = this.decodeAndStart();
    await this.initPromise;
  }

  private async decodeAndStart(): Promise<void> {
    if (this.disposed || !this.ctx || !this.filterNode || this.source) return;
    const bytes = this.rawBytes ? await this.rawBytes : null;
    if (!bytes || this.disposed || !this.ctx) return;

    try {
      this.buffer = await this.ctx.decodeAudioData(bytes.slice(0));
    } catch {
      return;
    }

    if (this.disposed || !this.ctx || !this.filterNode || this.source) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.loop = true;
    // Skip MP3 encoder padding at edges for a gapless loop wrap.
    const loopStart = Math.min(0.04, this.buffer.duration * 0.1);
    const loopEnd = Math.max(loopStart + 0.1, this.buffer.duration - 0.04);
    src.loopStart = loopStart;
    src.loopEnd = loopEnd;
    src.connect(this.filterNode);
    src.start(0, loopStart);
    this.source = src;

    if (this.ctx.state === 'running') {
      this.removeGestureListeners();
    }
    this.applyMix();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.applyMix();
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    this.applyMix();
  }

  update(altitudeAboveGround: number, paused: boolean): void {
    this.lastAltitude = Math.max(0, altitudeAboveGround);
    this.lastPaused = paused;
    this.applyMix();
  }

  private applyMix(): void {
    if (!this.ctx || !this.gainNode || !this.filterNode || this.disposed) return;

    // Proximity curve: 1.0 near street level (<= 2m), falling smoothly with camera altitude.
    const h = this.lastAltitude;
    const prox = 1 / (1 + Math.pow(Math.max(0, h - 2) / 34, 1.35));
    const targetGain = this.enabled && !this.lastPaused ? this.volume * prox : 0;
    const targetFreq = 900 + Math.pow(prox, 1.35) * 16500;

    const now = this.ctx.currentTime;
    this.gainNode.gain.setTargetAtTime(targetGain, now, 0.12);
    this.filterNode.frequency.setTargetAtTime(targetFreq, now, 0.15);
  }

  dispose(): void {
    this.disposed = true;
    this.removeGestureListeners();
    if (this.source) {
      try {
        this.source.stop();
        this.source.disconnect();
      } catch {
        // Ignore already-stopped nodes.
      }
      this.source = null;
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.gainNode = null;
    this.filterNode = null;
  }
}
