import { CitySettings, ROAD_WIDTH, SIDEWALK_WIDTH } from '../config';
import { clamp } from '../core/math';
import { RNG } from '../core/rng';

export type BlockKind = 'buildings' | 'park' | 'plaza';

export interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

export interface Block extends Rect {
  index: number;
  i: number;
  j: number;
  cx: number;
  cz: number;
  kind: BlockKind;
  /** 0 (suburban) .. 1 (downtown core) */
  density: number;
}

export interface CityLayout {
  n: number;
  blockSize: number;
  road: number;
  sidewalk: number;
  pitch: number;
  /** Half-extent measured on road centrelines. */
  half: number;
  /** Outer edge of the paved city (outermost road edge). */
  edge: number;
  /** Road centreline coordinates (identical for X and Z). */
  lines: number[];
  blocks: Block[];
}

export function createLayout(settings: CitySettings, rng: RNG): CityLayout {
  const n = settings.gridSize;
  const B = settings.blockSize;
  const R = ROAD_WIDTH;
  const pitch = B + R;
  const half = (n * pitch) / 2;
  const lines = Array.from({ length: n + 1 }, (_, k) => -half + k * pitch);

  // Two downtown centres give each seed its own skyline silhouette.
  const c1 = { x: rng.range(-0.22, 0.22) * half, z: rng.range(-0.22, 0.22) * half, r: 0.48 * half };
  const c2 = { x: rng.range(-0.6, 0.6) * half, z: rng.range(-0.6, 0.6) * half, r: 0.3 * half };

  const blocks: Block[] = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x0 = lines[i] + R / 2;
      const x1 = lines[i + 1] - R / 2;
      const z0 = lines[j] + R / 2;
      const z1 = lines[j + 1] - R / 2;
      const cx = (x0 + x1) / 2;
      const cz = (z0 + z1) / 2;
      const d1 = Math.hypot(cx - c1.x, cz - c1.z);
      const d2 = Math.hypot(cx - c2.x, cz - c2.z);
      let density = Math.max(Math.exp(-(d1 * d1) / (2 * c1.r * c1.r)), 0.7 * Math.exp(-(d2 * d2) / (2 * c2.r * c2.r)));
      density = clamp(density * 1.08 + rng.range(-0.08, 0.08), 0, 1);
      let kind: BlockKind = 'buildings';
      const r = rng.next();
      if (r < 0.04 + (1 - density) * 0.07) kind = 'park';
      else if (r < 0.1 && density > 0.45) kind = 'plaza';
      blocks.push({ index: j * n + i, i, j, x0, z0, x1, z1, cx, cz, kind, density });
    }
  }
  return { n, blockSize: B, road: R, sidewalk: SIDEWALK_WIDTH, pitch, half, edge: half + R / 2, lines, blocks };
}

/** Index of the block containing (x,z), or -1 when on a road / outside. */
export function blockIndexAt(layout: CityLayout, x: number, z: number): number {
  const { pitch, half, road, n } = layout;
  const fx = x + half;
  const fz = z + half;
  const i = Math.floor(fx / pitch);
  const j = Math.floor(fz / pitch);
  if (i < 0 || j < 0 || i >= n || j >= n) return -1;
  const lx = fx - i * pitch;
  const lz = fz - j * pitch;
  if (lx < road / 2 || lx > pitch - road / 2 || lz < road / 2 || lz > pitch - road / 2) return -1;
  return j * n + i;
}
