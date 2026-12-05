/** Global, shared constants and settings types for DuskGrid. */

export const ROAD_WIDTH = 18;
/** Lateral offset of a moving vehicle lane centre from the road centreline (right-hand traffic). */
export const LANE_OFFSET = 2.15;
/** Lateral offset of green bike lane centre from the road centreline. */
export const BIKE_LANE_OFFSET = 5.25;
/** Lateral offset of curbside parking lane centre from the road centreline. */
export const PARKING_OFFSET = 7.65;
export const SIDEWALK_WIDTH = 3.2;
export const CURB_HEIGHT = 0.18;
/** Distance from an intersection centre where vehicles stop / leave the junction. */
export const JUNCTION_CLEAR = ROAD_WIDTH / 2 + 4;

export interface CitySettings {
  gridSize: number; // blocks per side (6..24)
  blockSize: number; // metres (24..64)
  hills: number; // 0..1 elevation / slope intensity
  heightScale: number; // skyline height multiplier
  seed: string;
}

export interface SimSettings {
  trafficDensity: number; // 0..1
  pedestrianDensity: number; // 0..1
  simSpeed: number; // 0..3
  paused: boolean;
  audioEnabled: boolean;
  audioVolume: number; // 0..1
}

export interface RenderSettings {
  bloom: boolean;
  shadows: boolean;
  crt: boolean;
  motionBlur: number; // 0..1 (0 = off)
  fpsCap: number; // 0 = Unlimited, otherwise target FPS (e.g. 24, 30, 60)
  ambientMode: boolean;
  pixelRatio: number;
}

export const STANDARD_BENCHMARK = {
  name: 'Standard Stress Test',
  subtitle: '20×20 city · 42m blocks · Shadows & Bloom · Steps up cars & peds until < 29 FPS',
  fpsThreshold: 29,
  city: {
    gridSize: 20,
    blockSize: 42,
    hills: 0.45,
    heightScale: 1.15,
    seed: 'duskgrid-bench',
  } as CitySettings,
  render: {
    bloom: true,
    shadows: true,
    crt: false,
    motionBlur: 0,
    fpsCap: 0,
    ambientMode: false,
    pixelRatio: Math.min(window.devicePixelRatio || 1, 1.5),
  } as RenderSettings,
};

export type CameraMode = 'cinematic' | 'dashcam' | 'drone' | 'fly';
export type DroneAltitudeMode = 'low' | 'dynamic' | 'high';

export const DEFAULT_CITY: CitySettings = {
  gridSize: 12,
  blockSize: 40,
  hills: 0.45,
  heightScale: 1,
  seed: 'duskgrid',
};

export const DEFAULT_SIM: SimSettings = {
  trafficDensity: 0.55,
  pedestrianDensity: 0.55,
  simSpeed: 1,
  paused: false,
  audioEnabled: true,
  audioVolume: 0.72,
};

export const DEFAULT_RENDER: RenderSettings = {
  bloom: true,
  shadows: true,
  crt: false,
  motionBlur: 1,
  fpsCap: 24,
  ambientMode: false,
  pixelRatio: Math.min(window.devicePixelRatio || 1, 1.5),
};

export const LIMITS = {
  gridMin: 6,
  gridMax: 24,
  blockMin: 24,
  blockMax: 64,
};
