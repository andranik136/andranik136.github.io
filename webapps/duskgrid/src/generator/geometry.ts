import { BufferGeometry, Color, Float32BufferAttribute, Quaternion, Vector3 } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { TerrainField } from './terrain';

/** Merge primitive geometries, baking a flat vertex colour into each part. */
export function mergeColored(parts: { geo: BufferGeometry; color: string | Color }[]): BufferGeometry {
  const prepared = parts.map(({ geo, color }) => {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();
    const c = color instanceof Color ? color : new Color(color);
    const count = g.attributes.position.count;
    const arr = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      arr[i * 3] = c.r;
      arr[i * 3 + 1] = c.g;
      arr[i * 3 + 2] = c.b;
    }
    g.setAttribute('color', new Float32BufferAttribute(arr, 3));
    if (!g.attributes.uv) g.setAttribute('uv', new Float32BufferAttribute(new Float32Array(count * 2), 2));
    return g;
  });
  const merged = mergeGeometries(prepared, false);
  prepared.forEach((g) => g.dispose());
  if (!merged) throw new Error('mergeColored: failed to merge geometries');
  return merged;
}

const _up = new Vector3(0, 1, 0);
const _n = new Vector3();
const _qa = new Quaternion();
const _qb = new Quaternion();

/** Orientation that lays a decal on the terrain surface, rotated by yaw around the normal. */
export function surfaceQuaternion(terrain: TerrainField, x: number, z: number, yaw: number, out: Quaternion): Quaternion {
  terrain.normal(x, z, _n);
  _qa.setFromUnitVectors(_up, _n);
  _qb.setFromAxisAngle(_up, yaw);
  return out.multiplyQuaternions(_qa, _qb);
}

/** Incremental builder for terrain-draped indexed geometry (block plinths, curbs). */
export class DrapeBuilder {
  private positions: number[] = [];
  private normals: number[] = [];
  private colors: number[] = [];
  private indices: number[] = [];
  private readonly tmpN = new Vector3();

  constructor(private readonly terrain: TerrainField, private readonly step = 4) {}

  rect(x0: number, z0: number, x1: number, z1: number, yOff: number, color: Color): void {
    if (x1 - x0 < 1e-3 || z1 - z0 < 1e-3) return;
    const nx = Math.max(1, Math.ceil((x1 - x0) / this.step));
    const nz = Math.max(1, Math.ceil((z1 - z0) / this.step));
    const base = this.positions.length / 3;
    for (let j = 0; j <= nz; j++) {
      const z = z0 + ((z1 - z0) * j) / nz;
      for (let i = 0; i <= nx; i++) {
        const x = x0 + ((x1 - x0) * i) / nx;
        this.positions.push(x, this.terrain.height(x, z) + yOff, z);
        this.terrain.normal(x, z, this.tmpN);
        this.normals.push(this.tmpN.x, this.tmpN.y, this.tmpN.z);
        this.colors.push(color.r, color.g, color.b);
      }
    }
    const row = nx + 1;
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const a = base + j * row + i;
        const b = a + row;
        const c = a + 1;
        const d = b + 1;
        this.indices.push(a, b, c, c, b, d);
      }
    }
  }

  /** Vertical skirt from terrain+top down below the surface, facing (nx, nz). */
  skirt(xa: number, za: number, xb: number, zb: number, nx: number, nz: number, top: number, color: Color): void {
    const len = Math.hypot(xb - xa, zb - za);
    const segs = Math.max(1, Math.ceil(len / this.step));
    const base = this.positions.length / 3;
    for (let k = 0; k <= segs; k++) {
      const t = k / segs;
      const x = xa + (xb - xa) * t;
      const z = za + (zb - za) * t;
      const h = this.terrain.height(x, z);
      this.positions.push(x, h + top, z, x, h - 0.6, z);
      this.normals.push(nx, 0, nz, nx, 0, nz);
      this.colors.push(color.r, color.g, color.b, color.r * 0.8, color.g * 0.8, color.b * 0.8);
    }
    // Determine winding so the front face looks along (nx, nz).
    const ex = xb - xa;
    const ez = zb - za;
    const flip = -ez * nx + ex * nz < 0;
    for (let k = 0; k < segs; k++) {
      const t0 = base + k * 2;
      const b0 = t0 + 1;
      const t1 = t0 + 2;
      const b1 = t0 + 3;
      if (!flip) this.indices.push(t0, b0, t1, t1, b0, b1);
      else this.indices.push(t0, t1, b0, t1, b1, b0);
    }
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.positions, 3));
    g.setAttribute('normal', new Float32BufferAttribute(this.normals, 3));
    g.setAttribute('color', new Float32BufferAttribute(this.colors, 3));
    g.setIndex(this.indices);
    g.computeBoundingSphere();
    return g;
  }
}
