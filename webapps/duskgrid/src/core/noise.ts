import { RNG } from './rng';

const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Seeded 2D value noise with fractal Brownian motion helper. Output roughly in [-1, 1]. */
export class ValueNoise2D {
  private readonly perm = new Uint16Array(512);
  private readonly vals = new Float32Array(256);

  constructor(rng: RNG) {
    const p: number[] = [];
    for (let i = 0; i < 256; i++) {
      p.push(i);
      this.vals[i] = rng.next() * 2 - 1;
    }
    rng.shuffle(p);
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
  }

  private lattice(ix: number, iy: number): number {
    return this.vals[this.perm[(ix & 255) + this.perm[iy & 255]]];
  }

  noise(x: number, y: number): number {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const u = fade(x - x0);
    const v = fade(y - y0);
    const a = this.lattice(x0, y0);
    const b = this.lattice(x0 + 1, y0);
    const c = this.lattice(x0, y0 + 1);
    const d = this.lattice(x0 + 1, y0 + 1);
    return mix(mix(a, b, u), mix(c, d, u), v);
  }

  fbm(x: number, y: number, octaves = 3, lacunarity = 2, gain = 0.5): number {
    let amp = 1;
    let freq = 1;
    let sum = 0;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += amp * this.noise(x * freq + i * 17.31, y * freq - i * 9.17);
      norm += amp;
      amp *= gain;
      freq *= lacunarity;
    }
    return sum / norm;
  }
}
