import { Color } from 'three';
import { smoothstep } from '../core/math';

/**
 * Time-of-day keyframes. t: 0 = late afternoon, 0.5 = golden/blue dusk, 1 = night.
 * Colours are authored in sRGB hex and interpolated in linear space.
 */
interface RawKey {
  t: number;
  sunElev: number;
  sunColor: string;
  sunI: number;
  moonI: number;
  hemiSky: string;
  hemiGround: string;
  hemiI: number;
  zenith: string;
  horizon: string;
  ground: string;
  fog: string;
  fogDensity: number;
  exposure: number;
  winLit: number;
  winGlow: number;
  lamps: number;
  headlights: number;
  stars: number;
  env: number;
  horizonGlow: number;
  cloud: string;
}

const RAW: RawKey[] = [
  { t: 0.0, sunElev: 34, sunColor: '#fff2db', sunI: 3.3, moonI: 0, hemiSky: '#7abaff', hemiGround: '#5f6b4a', hemiI: 1.05, zenith: '#0d5ce6', horizon: '#7dc8ff', ground: '#3e5435', fog: '#8bc5f7', fogDensity: 0.0009, exposure: 0.86, winLit: 0.04, winGlow: 0.0, lamps: 0, headlights: 0.15, stars: 0, env: 1.05, horizonGlow: 0.12, cloud: '#ffffff' },
  { t: 0.25, sunElev: 16, sunColor: '#ffd496', sunI: 2.9, moonI: 0, hemiSky: '#9fc0f0', hemiGround: '#63533d', hemiI: 0.88, zenith: '#1c62d9', horizon: '#ffbf70', ground: '#474234', fog: '#e3be8e', fogDensity: 0.0011, exposure: 0.9, winLit: 0.08, winGlow: 0.15, lamps: 0, headlights: 0.25, stars: 0, env: 0.92, horizonGlow: 0.38, cloud: '#ffe5c2' },
  { t: 0.45, sunElev: 4, sunColor: '#ff9c55', sunI: 2.0, moonI: 0, hemiSky: '#b88a8a', hemiGround: '#4a3330', hemiI: 0.6, zenith: '#3c4f92', horizon: '#ff9a5e', ground: '#3a2a2a', fog: '#c98a6e', fogDensity: 0.0017, exposure: 1.0, winLit: 0.25, winGlow: 0.55, lamps: 0.35, headlights: 0.9, stars: 0, env: 0.65, horizonGlow: 0.9, cloud: '#ffb184' },
  { t: 0.55, sunElev: -2.5, sunColor: '#ff6440', sunI: 0.25, moonI: 0, hemiSky: '#6a5e92', hemiGround: '#26202c', hemiI: 0.45, zenith: '#26336e', horizon: '#d9737a', ground: '#241c26', fog: '#6e5a7a', fogDensity: 0.0021, exposure: 1.15, winLit: 0.45, winGlow: 0.95, lamps: 1.0, headlights: 1.6, stars: 0.05, env: 0.45, horizonGlow: 0.8, cloud: '#b47a8a' },
  { t: 0.72, sunElev: -10, sunColor: '#7a6cff', sunI: 0, moonI: 0.12, hemiSky: '#34427e', hemiGround: '#12121e', hemiI: 0.38, zenith: '#121c4a', horizon: '#4b5aa0', ground: '#111326', fog: '#2e3768', fogDensity: 0.0025, exposure: 1.3, winLit: 0.65, winGlow: 1.25, lamps: 1.6, headlights: 2.4, stars: 0.4, env: 0.3, horizonGlow: 0.25, cloud: '#3a4278' },
  { t: 1.0, sunElev: -28, sunColor: '#5a5cff', sunI: 0, moonI: 0.22, hemiSky: '#1a2244', hemiGround: '#07080e', hemiI: 0.3, zenith: '#04060f', horizon: '#141a36', ground: '#07080f', fog: '#0f1328', fogDensity: 0.0028, exposure: 1.45, winLit: 0.72, winGlow: 1.4, lamps: 2.0, headlights: 3.0, stars: 1.0, env: 0.18, horizonGlow: 0.05, cloud: '#1a1e33' },
];

type ColorKeys = 'sunColor' | 'hemiSky' | 'hemiGround' | 'zenith' | 'horizon' | 'ground' | 'fog' | 'cloud';
type NumKeys = Exclude<keyof RawKey, ColorKeys | 't'>;
const COLOR_KEYS: ColorKeys[] = ['sunColor', 'hemiSky', 'hemiGround', 'zenith', 'horizon', 'ground', 'fog', 'cloud'];
const NUM_KEYS: NumKeys[] = ['sunElev', 'sunI', 'moonI', 'hemiI', 'fogDensity', 'exposure', 'winLit', 'winGlow', 'lamps', 'headlights', 'stars', 'env', 'horizonGlow'];

export type DuskFrame = { [K in NumKeys]: number } & { [K in ColorKeys]: Color };

const KEYS = RAW.map((k) => {
  const out: Record<string, number | Color> = { t: k.t };
  for (const c of COLOR_KEYS) out[c] = new Color(k[c]);
  for (const n of NUM_KEYS) out[n] = k[n];
  return out as unknown as DuskFrame & { t: number };
});

export function createDuskFrame(): DuskFrame {
  const f: Record<string, number | Color> = {};
  for (const c of COLOR_KEYS) f[c] = new Color();
  for (const n of NUM_KEYS) f[n] = 0;
  return f as unknown as DuskFrame;
}

/** Evaluate the keyframe curve into `out`. */
export function evaluateDusk(t: number, out: DuskFrame): DuskFrame {
  t = Math.min(1, Math.max(0, t));
  let i = 0;
  while (i < KEYS.length - 2 && t > KEYS[i + 1].t) i++;
  const a = KEYS[i];
  const b = KEYS[i + 1];
  const u = smoothstep(0, 1, (t - a.t) / (b.t - a.t));
  for (const c of COLOR_KEYS) out[c].lerpColors(a[c], b[c], u);
  for (const n of NUM_KEYS) out[n] = a[n] + (b[n] - a[n]) * u;
  return out;
}
