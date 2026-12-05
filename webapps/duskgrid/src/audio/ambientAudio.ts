import cityAmbienceUrl from '../assets/audio/city-ambience.mp3';
import rainAmbienceUrl from '../assets/audio/rain-ambience.mp3';
import skyWindUrl from '../assets/audio/sky-wind.mp3';

interface AudioLayer {
  readonly url: string;
  rawBytes: Promise<ArrayBuffer | null>;
  buffer: AudioBuffer | null;
  source: AudioBufferSourceNode | null;
  filter: BiquadFilterNode | null;
  gain: GainNode | null;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * 3-layer looping ambient audio engine:
 *  - City street ambience when close to the road (with air-absorption low-pass as distance increases)
 *  - Rain ambience scaled by weather rain intensity
 *  - High-altitude wind swelling smoothly as the camera climbs into the sky
 */
export class AmbientAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private initPromise: Promise<void> | null = null;

  private readonly city: AudioLayer;
  private readonly rain: AudioLayer;
  private readonly wind: AudioLayer;
  private readonly layers: AudioLayer[];

  private enabled = true;
  private volume = 0.72;
  private lastAltitude = 45;
  private lastRoadDist = 45;
  private lastRain = 0;
  private lastPaused = false;
  private disposed = false;

  constructor() {
    this.city = this.createLayer(cityAmbienceUrl);
    this.rain = this.createLayer(rainAmbienceUrl);
    this.wind = this.createLayer(skyWindUrl);
    this.layers = [this.city, this.rain, this.wind];

    window.addEventListener('pointerdown', this.onUserGesture, { passive: true });
    window.addEventListener('keydown', this.onUserGesture, { passive: true });
    window.addEventListener('touchstart', this.onUserGesture, { passive: true });
  }

  private createLayer(url: string): AudioLayer {
    return {
      url,
      rawBytes: fetch(url)
        .then((res) => (res.ok ? res.arrayBuffer() : null))
        .catch(() => null),
      buffer: null,
      source: null,
      filter: null,
      gain: null,
    };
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
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0;
      this.masterGain.connect(this.ctx.destination);

      for (const layer of this.layers) {
        const filter = this.ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 18000;
        filter.Q.value = 0.55;

        const gain = this.ctx.createGain();
        gain.gain.value = 0;

        filter.connect(gain);
        gain.connect(this.masterGain);
        layer.filter = filter;
        layer.gain = gain;
      }
    }

    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        return;
      }
    }

    if (this.ctx.state === 'running' && this.layers.every((l) => l.source !== null)) {
      this.removeGestureListeners();
      this.applyMix();
      return;
    }

    if (this.initPromise) {
      await this.initPromise;
      return;
    }

    this.initPromise = this.decodeAndStartAll();
    await this.initPromise;
  }

  private async decodeAndStartAll(): Promise<void> {
    if (this.disposed || !this.ctx) return;

    await Promise.all(this.layers.map((layer) => this.decodeAndStartLayer(layer)));

    if (!this.disposed && this.ctx && this.ctx.state === 'running') {
      this.removeGestureListeners();
    }
    this.applyMix();
  }

  private async decodeAndStartLayer(layer: AudioLayer): Promise<void> {
    if (this.disposed || !this.ctx || !layer.filter || layer.source) return;
    const bytes = await layer.rawBytes;
    if (!bytes || this.disposed || !this.ctx) return;

    try {
      layer.buffer = await this.ctx.decodeAudioData(bytes.slice(0));
    } catch {
      return;
    }

    if (this.disposed || !this.ctx || !layer.filter || layer.source) return;
    const src = this.ctx.createBufferSource();
    src.buffer = layer.buffer;
    src.loop = true;
    // Skip MP3 encoder padding at edges for a gapless loop wrap.
    const loopStart = Math.min(0.04, layer.buffer.duration * 0.1);
    const loopEnd = Math.max(loopStart + 0.1, layer.buffer.duration - 0.04);
    src.loopStart = loopStart;
    src.loopEnd = loopEnd;
    src.connect(layer.filter);
    src.start(0, loopStart);
    layer.source = src;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.applyMix();
  }

  setVolume(volume: number): void {
    this.volume = clamp01(volume);
    this.applyMix();
  }

  update(altitudeAboveGround: number, roadDistance: number, rainIntensity: number, paused: boolean): void {
    this.lastAltitude = Math.max(0, altitudeAboveGround);
    this.lastRoadDist = Math.max(0, roadDistance);
    this.lastRain = clamp01(rainIntensity);
    this.lastPaused = paused;
    this.applyMix();
  }

  private applyMix(): void {
    if (!this.ctx || !this.masterGain || this.disposed) return;

    const now = this.ctx.currentTime;
    const masterTarget = this.enabled && !this.lastPaused ? this.volume : 0;
    this.masterGain.gain.setTargetAtTime(masterTarget, now, 0.12);

    const alt = this.lastAltitude;
    const roadDist = this.lastRoadDist;
    const rain = this.lastRain;

    // 1. City ambience: strongest & brightest near the road, receding with 3D distance.
    // Slightly softened during heavy downpours so rain sits naturally on top.
    const cityProx = 1 / (1 + Math.pow(Math.max(0, roadDist - 2) / 26, 1.55));
    const cityGain = cityProx * (1 - rain * 0.25);
    const cityFreq = 850 + Math.pow(cityProx, 1.35) * 16500;
    if (this.city.gain && this.city.filter) {
      this.city.gain.gain.setTargetAtTime(cityGain, now, 0.14);
      this.city.filter.frequency.setTargetAtTime(cityFreq, now, 0.16);
    }

    // 2. Rain ambience: active only when raining, crisper near street splash & slightly airier up high.
    const rainAltFactor = 0.58 + 0.42 * (1 / (1 + alt / 65));
    const rainGain = rain > 0.005 ? Math.pow(rain, 0.72) * rainAltFactor : 0;
    const rainFreq = 4200 + 13800 * (1 / (1 + alt / 55));
    if (this.rain.gain && this.rain.filter) {
      this.rain.gain.gain.setTargetAtTime(rainGain, now, 0.16);
      this.rain.filter.frequency.setTargetAtTime(rainFreq, now, 0.18);
    }

    // 3. Sky wind: silent near the road, swelling smoothly as the camera climbs into the sky.
    const windLevel = smoothstep(16, 94, alt);
    const windGain = windLevel * 0.82;
    const windFreq = 1400 + windLevel * 12600;
    if (this.wind.gain && this.wind.filter) {
      this.wind.gain.gain.setTargetAtTime(windGain, now, 0.18);
      this.wind.filter.frequency.setTargetAtTime(windFreq, now, 0.2);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.removeGestureListeners();
    for (const layer of this.layers) {
      if (layer.source) {
        try {
          layer.source.stop();
          layer.source.disconnect();
        } catch {
          // Ignore already-stopped nodes.
        }
        layer.source = null;
      }
      layer.filter = null;
      layer.gain = null;
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.masterGain = null;
  }
}
