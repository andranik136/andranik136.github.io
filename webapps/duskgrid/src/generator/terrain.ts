import { BufferGeometry, Color, Float32BufferAttribute, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { ValueNoise2D } from '../core/noise';
import { RNG } from '../core/rng';
import { smoothstep } from '../core/math';
import { patchCityMaterial } from './cityMaterials';

/** Deterministic height field: gentle rolling hills inside the city, rising rim hills outside. */
export class TerrainField {
  private readonly noise: ValueNoise2D;
  private readonly ox: number;
  private readonly oz: number;

  constructor(seed: string, readonly hills: number, readonly cityHalf: number) {
    const rng = new RNG(`${seed}:terrain`);
    this.noise = new ValueNoise2D(rng);
    this.ox = rng.range(-500, 500);
    this.oz = rng.range(-500, 500);
  }

  height(x: number, z: number): number {
    const n = this.noise.fbm((x + this.ox) / 280, (z + this.oz) / 280, 3, 2, 0.42);
    let h = n * 34 * this.hills;
    const d = Math.max(Math.abs(x), Math.abs(z)) - (this.cityHalf + 40);
    if (d > 0) {
      const rNear = Math.min(1, d / 380);
      const sNear = rNear * rNear * (3 - 2 * rNear);
      const nearHills =
        44 +
        58 * this.noise.fbm((x - this.oz) / 210, (z + this.ox) / 210, 3) +
        18 * this.noise.fbm((x + this.ox * 0.5) / 105, (z - this.oz * 0.5) / 105, 2);

      const rFar = Math.min(1, Math.max(0, d - 220) / 760);
      const sFar = rFar * rFar * (3 - 2 * rFar);
      const farRidges = 52 + 86 * this.noise.fbm((x + this.oz * 0.7) / 340, (z - this.ox * 0.7) / 340, 3);

      h += sNear * nearHills + sFar * farRidges;
    }
    return h;
  }

  normal(x: number, z: number, out: Vector3): Vector3 {
    const e = 0.75;
    const hx = this.height(x + e, z) - this.height(x - e, z);
    const hz = this.height(x, z + e) - this.height(x, z - e);
    return out.set(-hx / (2 * e), 1, -hz / (2 * e)).normalize();
  }
}

function axisCoords(inner: number, outer: number, fine: number, coarse: number): number[] {
  const out: number[] = [];
  const nCoarse = Math.max(1, Math.ceil((outer - inner) / coarse));
  for (let k = 0; k < nCoarse; k++) out.push(-outer + (k * (outer - inner)) / nCoarse);
  const nFine = Math.ceil((2 * inner) / fine);
  for (let k = 0; k <= nFine; k++) out.push(-inner + (k * 2 * inner) / nFine);
  for (let k = 1; k <= nCoarse; k++) out.push(inner + (k * (outer - inner)) / nCoarse);
  return out;
}

/**
 * Terrain mesh with variable resolution: fine inside the city (roads are the
 * terrain surface itself) and coarse for the distant rim hills.
 */
export function buildTerrainMesh(field: TerrainField, cityEdge: number, seed: string): Mesh {
  const inner = cityEdge + 70;
  const outer = cityEdge + 1100;
  const fine = Math.max(2.5, (2 * inner) / 460);
  const xs = axisCoords(inner, outer, fine, 34);
  const nx = xs.length;
  const positions = new Float32Array(nx * nx * 3);
  const colors = new Float32Array(nx * nx * 3);
  const rng = new RNG(`${seed}:terrain-color`);
  const noise = new ValueNoise2D(rng);

  const asphalt = new Color('#1c1d21');
  const verge = new Color('#44473b');
  const grassA = new Color('#3f822b');
  const grassB = new Color('#64a83b');
  const hillLush = new Color('#4b9232');
  const hillDark = new Color('#295c21');
  const tmp = new Color();
  const tmp2 = new Color();

  let p = 0;
  for (let j = 0; j < nx; j++) {
    for (let i = 0; i < nx; i++) {
      const x = xs[i];
      const z = xs[j];
      const y = field.height(x, z);
      positions[p] = x;
      positions[p + 1] = y;
      positions[p + 2] = z;
      const cheb = Math.max(Math.abs(x), Math.abs(z));
      const n = noise.noise(x / 9, z / 9) * 0.5 + 0.5;
      // asphalt -> verge -> lush meadow -> rolling green hills
      tmp.copy(asphalt).multiplyScalar(0.85 + n * 0.3);
      const tv = smoothstep(cityEdge - 0.5, cityEdge + 1.5, cheb);
      tmp.lerp(verge, tv);
      const tg = smoothstep(cityEdge + 3, cityEdge + 12, cheb);
      const meadowMix = noise.noise(x / 55 + 3, z / 55) * 0.5 + 0.5;
      const ridgeShade = noise.noise(x / 140 - 7, z / 140 + 4) * 0.5 + 0.5;
      tmp2.copy(grassA).lerp(grassB, meadowMix);
      tmp2.lerp(hillLush, smoothstep(cityEdge + 60, cityEdge + 260, cheb) * 0.55);
      // Darker forest-green folds in valleys & distant slopes, brighter meadow on sunlit crests
      const crestBoost = smoothstep(30, 145, y);
      tmp2.lerp(hillDark, smoothstep(cityEdge + 120, cityEdge + 680, cheb) * (0.45 - crestBoost * 0.25) * (1 - ridgeShade * 0.45));
      tmp.lerp(tmp2, tg);
      colors[p] = tmp.r;
      colors[p + 1] = tmp.g;
      colors[p + 2] = tmp.b;
      p += 3;
    }
  }

  const indices: number[] = [];
  for (let j = 0; j < nx - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i;
      const b = a + nx;
      const c = a + 1;
      const d = b + 1;
      indices.push(a, b, c, c, b, d);
    }
  }

  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  const mat = patchCityMaterial(new MeshStandardMaterial({ vertexColors: true, roughness: 0.93, metalness: 0 }), {
    key: 'road',
    wet: true,
    surface: 'road',
  });
  const mesh = new Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'terrain';
  return mesh;
}
