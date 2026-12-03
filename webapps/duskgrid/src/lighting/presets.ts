/** Mood presets: built-ins plus user presets persisted to localStorage. */

export interface MoodSettings {
  time: number; // 0 late afternoon .. 0.5 dusk .. 1 night
  sunAzimuth: number; // degrees
  skyTint: string;
  fog: number; // density multiplier
  exposure: number; // multiplier
  lampTint: string;
  lampIntensity: number; // multiplier
  windowLit: number; // multiplier on lit-window ratio
  windowWarmth: number; // 0 cool .. 1 warm
  neon: number; // 0..1
  wetness: number; // 0..1
  rain: number; // 0..1
  clouds: number; // 0..1
  bloom: number; // bloom strength
}

export interface MoodPreset {
  name: string;
  mood: MoodSettings;
  builtin?: boolean;
}

export const DEFAULT_MOOD: MoodSettings = {
  time: 0.42,
  sunAzimuth: 250,
  skyTint: '#ffe6cc',
  fog: 1.1,
  exposure: 1,
  lampTint: '#ffc78a',
  lampIntensity: 1,
  windowLit: 1,
  windowWarmth: 0.85,
  neon: 0.35,
  wetness: 0,
  rain: 0,
  clouds: 0.45,
  bloom: 0.28,
};

export const BUILTIN_PRESETS: MoodPreset[] = [
  {
    name: 'Late Afternoon',
    builtin: true,
    mood: { time: 0.06, sunAzimuth: 225, skyTint: '#ffffff', fog: 0.9, exposure: 1, lampTint: '#ffd8a8', lampIntensity: 1, windowLit: 1, windowWarmth: 0.6, neon: 0.1, wetness: 0, rain: 0, clouds: 0.35, bloom: 0.15 },
  },
  {
    name: 'Golden Dusk',
    builtin: true,
    mood: { ...DEFAULT_MOOD },
  },
  {
    name: 'Cobalt Twilight',
    builtin: true,
    mood: { time: 0.66, sunAzimuth: 262, skyTint: '#b4c6ff', fog: 1.25, exposure: 1.05, lampTint: '#ffd6aa', lampIntensity: 1.05, windowLit: 1.05, windowWarmth: 0.55, neon: 0.5, wetness: 0.2, rain: 0, clouds: 0.22, bloom: 0.34 },
  },
  {
    name: 'Rainy Neon Night',
    builtin: true,
    mood: { time: 0.94, sunAzimuth: 250, skyTint: '#c4a8ff', fog: 2.1, exposure: 1.1, lampTint: '#ffb070', lampIntensity: 1.2, windowLit: 1.15, windowWarmth: 0.45, neon: 1, wetness: 1, rain: 0.85, clouds: 0.92, bloom: 0.48 },
  },
  {
    name: 'Midnight Noir',
    builtin: true,
    mood: { time: 1, sunAzimuth: 250, skyTint: '#c8d0e0', fog: 1.5, exposure: 1, lampTint: '#fff1da', lampIntensity: 0.9, windowLit: 0.6, windowWarmth: 0.3, neon: 0.12, wetness: 0.45, rain: 0, clouds: 0.6, bloom: 0.36 },
  },
];

const STORAGE_KEY = 'duskgrid.presets.v1';

export class PresetStore {
  private custom: MoodPreset[] = [];

  constructor() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) this.custom = sanitize(JSON.parse(raw));
    } catch {
      this.custom = [];
    }
  }

  all(): MoodPreset[] {
    return [...BUILTIN_PRESETS, ...this.custom];
  }

  customPresets(): MoodPreset[] {
    return [...this.custom];
  }

  find(name: string): MoodPreset | undefined {
    return this.all().find((p) => p.name === name);
  }

  save(name: string, mood: MoodSettings): void {
    name = name.trim().slice(0, 40) || 'Custom';
    const existing = this.custom.findIndex((p) => p.name === name);
    const preset = { name, mood: { ...mood } };
    if (existing >= 0) this.custom[existing] = preset;
    else this.custom.push(preset);
    this.persist();
  }

  remove(name: string): void {
    this.custom = this.custom.filter((p) => p.name !== name);
    this.persist();
  }

  exportJSON(): string {
    return JSON.stringify(this.custom, null, 2);
  }

  importJSON(text: string): number {
    const list = sanitize(JSON.parse(text));
    for (const p of list) this.save(p.name, p.mood);
    return list.length;
  }

  private persist(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.custom));
    } catch {
      /* storage unavailable (private mode) */
    }
  }
}

function sanitize(input: unknown): MoodPreset[] {
  if (!Array.isArray(input)) return [];
  const out: MoodPreset[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { name?: unknown; mood?: unknown };
    if (typeof rec.name !== 'string' || !rec.mood || typeof rec.mood !== 'object') continue;
    const mood = { ...DEFAULT_MOOD } as unknown as Record<string, number | string>;
    const src = rec.mood as Record<string, unknown>;
    for (const key of Object.keys(DEFAULT_MOOD)) {
      const v = src[key];
      if (typeof v === typeof mood[key]) mood[key] = v as number | string;
    }
    out.push({ name: rec.name.slice(0, 40), mood: mood as unknown as MoodSettings });
  }
  return out;
}
