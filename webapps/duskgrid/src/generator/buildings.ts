import { Color } from 'three';
import { CURB_HEIGHT } from '../config';
import { RNG } from '../core/rng';
import { BILLBOARD_VARIANT_COUNT } from './billboards';
import { CityLayout, Rect } from './layout';
import { TerrainField } from './terrain';

/** One axis-aligned box instance in the building InstancedMesh. */
export interface BoxSpec {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  color: Color;
  groundY: number;
  floorH: number;
  style: number; // 0 none, 1 punched, 2 curtain, 3 ribbon
  seed: number;
  cellW: number;
  occupancy: number;
  store: number;
}

export interface TankSpec {
  x: number;
  y: number;
  z: number;
  r: number;
  h: number;
}

export interface SignSpec {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  color: Color;
  /** Ground point that receives the neon spill. */
  gx: number;
  gz: number;
}

export interface BillboardSpec {
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  yaw: number;
  variant: number;
  rooftop: boolean;
}

export interface BuildingData {
  boxes: BoxSpec[];
  tanks: TankSpec[];
  beacons: { x: number; y: number; z: number }[];
  signs: SignSpec[];
  billboards: BillboardSpec[];
  footprints: Rect[][];
  buildingCount: number;
}

interface Palette {
  colors: string[];
  trim: string[];
  style: number;
}

const PALETTES: Record<string, Palette> = {
  brick: { colors: ['#8b4a3a', '#7b3f31', '#9c5b45', '#6f4636', '#a0644d', '#5e3a30'], trim: ['#cfc3ae', '#b9ab95', '#3a3330'], style: 1 },
  stone: { colors: ['#b9ac95', '#a99b85', '#c4b8a2', '#958a78', '#d1c6b0'], trim: ['#e2d9c8', '#857a69'], style: 1 },
  concrete: { colors: ['#9b9b97', '#80838a', '#b1afa9', '#6d7074', '#8e8a84'], trim: ['#c9c7c1', '#55585c'], style: 3 },
  glass: { colors: ['#3b4a57', '#2d3b48', '#4a5662', '#28343d', '#3d4f5c', '#30404a'], trim: ['#8fa0ad', '#1e262c'], style: 2 },
  modern: { colors: ['#d8d6d0', '#e6e2da', '#c9ccd0', '#bfc4c8'], trim: ['#5f6b75', '#9aa3aa'], style: 2 },
};

const NEON = ['#ff2bd6', '#20e3ff', '#ff3b3b', '#ffb21a', '#8a5cff', '#39ff88', '#ff6a1f', '#00a2ff'];

interface Sides {
  n: boolean;
  s: boolean;
  w: boolean;
  e: boolean;
}

function splitLot(r: Rect, rng: RNG, minSize: number, depth: number, maxDepth: number, out: Rect[]): void {
  const w = r.x1 - r.x0;
  const d = r.z1 - r.z0;
  const canX = w >= minSize * 2;
  const canZ = d >= minSize * 2;
  if (depth >= maxDepth || (!canX && !canZ) || (depth > 0 && rng.chance(0.16))) {
    out.push(r);
    return;
  }
  const splitX = canX && (!canZ || (w >= d ? rng.chance(0.85) : rng.chance(0.15)));
  if (splitX) {
    const at = Math.min(Math.max(r.x0 + w * rng.range(0.35, 0.65), r.x0 + minSize), r.x1 - minSize);
    splitLot({ x0: r.x0, z0: r.z0, x1: at, z1: r.z1 }, rng, minSize, depth + 1, maxDepth, out);
    splitLot({ x0: at, z0: r.z0, x1: r.x1, z1: r.z1 }, rng, minSize, depth + 1, maxDepth, out);
  } else {
    const at = Math.min(Math.max(r.z0 + d * rng.range(0.35, 0.65), r.z0 + minSize), r.z1 - minSize);
    splitLot({ x0: r.x0, z0: r.z0, x1: r.x1, z1: at }, rng, minSize, depth + 1, maxDepth, out);
    splitLot({ x0: r.x0, z0: at, x1: r.x1, z1: r.z1 }, rng, minSize, depth + 1, maxDepth, out);
  }
}

class BuildingWriter {
  boxes: BoxSpec[] = [];
  tanks: TankSpec[] = [];
  beacons: { x: number; y: number; z: number }[] = [];
  signs: SignSpec[] = [];
  billboards: BillboardSpec[] = [];
  count = 0;

  constructor(private readonly terrain: TerrainField, private readonly heightScale: number) {}

  private box(
    r: Rect,
    y0: number,
    y1: number,
    color: Color,
    groundY: number,
    floorH: number,
    style: number,
    seed: number,
    cellW: number,
    occupancy: number,
    store: number,
  ): void {
    this.boxes.push({
      x: (r.x0 + r.x1) / 2,
      y: (y0 + y1) / 2,
      z: (r.z0 + r.z1) / 2,
      sx: r.x1 - r.x0,
      sy: y1 - y0,
      sz: r.z1 - r.z0,
      color,
      groundY,
      floorH,
      style,
      seed,
      cellW,
      occupancy,
      store,
    });
  }

  private plain(r: Rect, y0: number, y1: number, color: Color): void {
    this.box(r, y0, y1, color, -1000, 3.5, 0, 0, 3, 0, 0);
  }

  /** Generate one building on a parcel. */
  building(p: Rect, sides: Sides, density: number, rng: RNG): Rect {
    this.count++;
    const w = p.x1 - p.x0;
    const d = p.z1 - p.z0;
    const roll = rng.next();
    let floors = Math.round(2 + rng.next() * 4 + Math.pow(density, 1.5) * (3 + Math.pow(roll, 1.7) * 50) * this.heightScale);
    floors = Math.max(1, Math.min(floors, Math.round(Math.min(w, d) * 2.8 * Math.max(1, this.heightScale))));

    let paletteKey: string;
    if (floors >= 22) paletteKey = rng.weighted(['glass', 'modern', 'concrete', 'stone'], [0.5, 0.2, 0.18, 0.12]);
    else if (floors >= 9) paletteKey = rng.weighted(['brick', 'stone', 'concrete', 'glass', 'modern'], [0.25, 0.22, 0.25, 0.18, 0.1]);
    else paletteKey = rng.weighted(['brick', 'stone', 'concrete', 'modern'], [0.45, 0.25, 0.22, 0.08]);
    const pal = PALETTES[paletteKey];
    const style = pal.style;
    const color = new Color(rng.pick(pal.colors)).offsetHSL(0, rng.range(-0.03, 0.03), rng.range(-0.04, 0.04));
    const trim = new Color(rng.pick(pal.trim));
    const floorH = style === 2 ? rng.range(3.7, 4.2) : rng.range(3.15, 3.6);
    const cellW = style === 2 ? rng.range(1.5, 2.1) : style === 1 ? rng.range(2.7, 3.5) : rng.range(2.6, 3.4);
    const occupancy = rng.range(0.55, 1.25);
    const seed = rng.range(0, 1000);
    const hasStreet = sides.n || sides.s || sides.e || sides.w;
    const store = hasStreet && (density > 0.25 || rng.chance(0.4)) ? 1 : 0;

    const t = this.terrain;
    const hs = [t.height(p.x0, p.z0), t.height(p.x1, p.z0), t.height(p.x0, p.z1), t.height(p.x1, p.z1)];
    const gMax = Math.max(...hs) + CURB_HEIGHT;
    const gMin = Math.min(...hs) + CURB_HEIGHT;
    const groundY = gMax;
    const baseBottom = gMin - 1.2;

    // ---- tier plan
    let tiers = floors >= 26 ? rng.int(2, 4) : floors >= 10 ? rng.int(1, 3) : rng.chance(0.25) ? 2 : 1;
    tiers = Math.min(tiers, floors);
    const podium = floors >= 14 && rng.chance(0.45);
    const tierFloors: number[] = [];
    if (podium) {
      const pf = Math.min(floors - 1, rng.int(2, 5));
      tierFloors.push(pf);
      const rest = floors - pf;
      const extra = Math.max(1, tiers - 1);
      splitFloors(rest, extra, rng, tierFloors);
    } else {
      splitFloors(floors, tiers, rng, tierFloors);
    }

    let rect: Rect = { ...p };
    let bottom = baseBottom;
    let floorTop = 0;
    let top = groundY;
    for (let k = 0; k < tierFloors.length; k++) {
      floorTop += tierFloors[k];
      const last = k === tierFloors.length - 1;
      top = groundY + floorTop * floorH + (last ? 0.7 : 0.25);
      this.box(rect, bottom, top, color, groundY, floorH, style, seed + k * 0.37, cellW, occupancy, k === 0 ? store : 0);
      if (!last) {
        this.plain(expand(rect, 0.28), top - 0.05, top + 0.38, trim);
        const sb = podium && k === 0 ? rng.range(2.5, 6) : rng.range(1.0, 3.6);
        const next: Rect = {
          x0: rect.x0 + sb * rng.range(0.3, 1.2),
          x1: rect.x1 - sb * rng.range(0.3, 1.2),
          z0: rect.z0 + sb * rng.range(0.3, 1.2),
          z1: rect.z1 - sb * rng.range(0.3, 1.2),
        };
        if (next.x1 - next.x0 < 5 || next.z1 - next.z0 < 5) {
          // Too slender: cap here.
          top += 0.38;
          break;
        }
        rect = next;
        bottom = top + 0.3;
      }
    }

    // ---- roof details
    const roofY = top;
    const rw = rect.x1 - rect.x0;
    const rd = rect.z1 - rect.z0;
    if (style !== 2 && rng.chance(0.75)) {
      const th = 0.32;
      const ph = rng.range(0.7, 1.1);
      this.plain({ x0: rect.x0, z0: rect.z0, x1: rect.x1, z1: rect.z0 + th }, roofY, roofY + ph, trim);
      this.plain({ x0: rect.x0, z0: rect.z1 - th, x1: rect.x1, z1: rect.z1 }, roofY, roofY + ph, trim);
      this.plain({ x0: rect.x0, z0: rect.z0 + th, x1: rect.x0 + th, z1: rect.z1 - th }, roofY, roofY + ph, trim);
      this.plain({ x0: rect.x1 - th, z0: rect.z0 + th, x1: rect.x1, z1: rect.z1 - th }, roofY, roofY + ph, trim);
    } else {
      this.plain(expand(rect, 0.22), roofY - 0.1, roofY + 0.45, trim);
    }
    const mech = new Color('#5d6064').offsetHSL(0, 0, rng.range(-0.05, 0.05));
    if (floors > 8 && rw > 7 && rd > 7) {
      const ix = rw * rng.range(0.18, 0.32);
      const iz = rd * rng.range(0.18, 0.32);
      const ph = rng.range(2.4, 4.6);
      const pr = { x0: rect.x0 + ix, x1: rect.x1 - ix, z0: rect.z0 + iz, z1: rect.z1 - iz };
      this.plain(pr, roofY, roofY + ph, style === 2 ? new Color('#22292f') : mech);
      if (floors >= 28 && rng.chance(0.6)) {
        const ah = rng.range(7, 20);
        const cx = (pr.x0 + pr.x1) / 2;
        const cz = (pr.z0 + pr.z1) / 2;
        this.plain({ x0: cx - 0.18, x1: cx + 0.18, z0: cz - 0.18, z1: cz + 0.18 }, roofY + ph, roofY + ph + ah, new Color('#3a3d42'));
        this.beacons.push({ x: cx, y: roofY + ph + ah + 0.2, z: cz });
      } else if (floors >= 20) {
        this.beacons.push({ x: (pr.x0 + pr.x1) / 2, y: roofY + ph + 0.4, z: (pr.z0 + pr.z1) / 2 });
      }
    }
    const nBoxes = rng.int(0, Math.min(5, Math.floor((rw * rd) / 40)));
    for (let b = 0; b < nBoxes; b++) {
      const bw = rng.range(1.2, 3.6);
      const bd = rng.range(1.2, 3.6);
      if (rw < bw + 2.4 || rd < bd + 2.4) continue;
      const bx = rng.range(rect.x0 + 1.2, rect.x1 - 1.2 - bw);
      const bz = rng.range(rect.z0 + 1.2, rect.z1 - 1.2 - bd);
      this.plain({ x0: bx, x1: bx + bw, z0: bz, z1: bz + bd }, roofY, roofY + rng.range(0.7, 2.1), mech);
    }
    if (floors >= 4 && floors <= 22 && style !== 2 && rng.chance(0.38) && rw > 6 && rd > 6) {
      const r = rng.range(1.15, 1.75);
      const tx = rng.range(rect.x0 + r + 0.8, rect.x1 - r - 0.8);
      const tz = rng.range(rect.z0 + r + 0.8, rect.z1 - r - 0.8);
      this.tanks.push({ x: tx, y: roofY, z: tz, r, h: rng.range(3.8, 4.9) });
    }

    // ---- neon signage on street-facing facades
    if (store && rng.chance(0.18 + density * 0.32)) {
      const opts: (keyof Sides)[] = (['n', 's', 'e', 'w'] as (keyof Sides)[]).filter((s) => sides[s]);
      const side = rng.pick(opts);
      const col = new Color(rng.pick(NEON));
      const vertical = rng.chance(0.55) && floors >= 3;
      const along = side === 'n' || side === 's' ? 'x' : 'z';
      const len = along === 'x' ? w : d;
      const outward = side === 'n' ? -1 : side === 's' ? 1 : side === 'w' ? -1 : 1;
      const facade = side === 'n' ? p.z0 : side === 's' ? p.z1 : side === 'w' ? p.x0 : p.x1;
      const startAlong = along === 'x' ? p.x0 : p.z0;
      if (vertical) {
        const sh = rng.range(2.8, 6);
        const sd = rng.range(0.9, 1.4);
        const pos = startAlong + rng.range(1.2, Math.max(1.3, len - 1.2));
        const sy = groundY + floorH * 1.15 + sh / 2;
        const off = facade + outward * (sd / 2 + 0.05);
        if (along === 'x') this.pushSign(pos, sy, off, 0.22, sh, sd, col, pos, facade + outward * 3);
        else this.pushSign(off, sy, pos, sd, sh, 0.22, col, facade + outward * 3, pos);
      } else {
        const sl = Math.min(len * 0.7, rng.range(3, 10));
        const pos = startAlong + len / 2 + rng.range(-1, 1) * (len - sl) * 0.4;
        const sy = groundY + floorH * 0.93;
        const off = facade + outward * 0.12;
        if (along === 'x') this.pushSign(pos, sy, off, sl, 0.65, 0.14, col, pos, facade + outward * 3);
        else this.pushSign(off, sy, pos, 0.14, 0.65, sl, col, facade + outward * 3, pos);
      }
    }
    // ---- glowing street-facing billboards (rooftop + lower/upper facades)
    if (hasStreet) {
      const streetSides: (keyof Sides)[] = (['n', 's', 'e', 'w'] as (keyof Sides)[]).filter((s) => sides[s]);
      const sideYaw = (s: keyof Sides): number =>
        s === 's' ? 0 : s === 'e' ? Math.PI / 2 : s === 'n' ? Math.PI : -Math.PI / 2;

      if (floors >= 2 && floors <= 14 && rng.chance(0.38)) {
        const side = rng.pick(streetSides);
        const along = side === 'n' || side === 's' ? 'x' : 'z';
        const edgeLen = along === 'x' ? rw : rd;
        if (edgeLen >= 6.5) {
          const bw = Math.min(edgeLen * 0.72, rng.range(5.4, 9.6));
          const bh = bw * 0.48;
          const pos = (along === 'x' ? (rect.x0 + rect.x1) : (rect.z0 + rect.z1)) * 0.5;
          const inset = 0.65;
          const bx = along === 'x' ? pos : side === 'w' ? rect.x0 + inset : rect.x1 - inset;
          const bz = along === 'z' ? pos : side === 'n' ? rect.z0 + inset : rect.z1 - inset;
          this.billboards.push({
            x: bx,
            y: roofY + 1.45 + bh * 0.5,
            z: bz,
            w: bw,
            h: bh,
            yaw: sideYaw(side),
            variant: rng.int(0, BILLBOARD_VARIANT_COUNT - 1),
            rooftop: true,
          });
        }
      }

      const tier0Top = groundY + tierFloors[0] * floorH;
      let lowerFacadeSide: keyof Sides | null = null;
      let lowerFacadeTopY = 0;

      if (floors >= 4 && tierFloors[0] >= 3 && rng.chance(0.36)) {
        const side = rng.pick(streetSides);
        const along = side === 'n' || side === 's' ? 'x' : 'z';
        const edgeLen = along === 'x' ? w : d;
        if (edgeLen >= 7.2) {
          const bw = Math.min(edgeLen * 0.64, rng.range(5.2, 8.8));
          const bh = bw * 0.48;
          const pos = (along === 'x' ? (p.x0 + p.x1) : (p.z0 + p.z1)) * 0.5;
          const maxY = tier0Top - bh * 0.5 - 0.6;
          const minY = groundY + floorH * 1.65 + bh * 0.5;
          if (maxY >= minY) {
            const by = rng.range(minY, Math.min(maxY, groundY + floorH * 3.8));
            const outward = side === 'n' || side === 'w' ? -1 : 1;
            const facade = side === 'n' ? p.z0 : side === 's' ? p.z1 : side === 'w' ? p.x0 : p.x1;
            const bx = along === 'x' ? pos : facade + outward * 0.25;
            const bz = along === 'z' ? pos : facade + outward * 0.25;
            this.billboards.push({
              x: bx,
              y: by,
              z: bz,
              w: bw,
              h: bh,
              yaw: sideYaw(side),
              variant: rng.int(0, BILLBOARD_VARIANT_COUNT - 1),
              rooftop: false,
            });
            lowerFacadeSide = side;
            lowerFacadeTopY = by + bh * 0.5;
          }
        }
      }

      // Extra upper-facade billboard on tall wide downtown towers
      if (floors >= 9 && tierFloors[0] >= 6 && rng.chance(0.28)) {
        const altSides = streetSides.filter((s) => s !== lowerFacadeSide);
        const side = rng.pick(altSides.length > 0 ? altSides : streetSides);
        const along = side === 'n' || side === 's' ? 'x' : 'z';
        const edgeLen = along === 'x' ? w : d;
        if (edgeLen >= 7.5) {
          const bw = Math.min(edgeLen * 0.64, rng.range(5.6, 9.4));
          const bh = bw * 0.48;
          const pos = (along === 'x' ? (p.x0 + p.x1) : (p.z0 + p.z1)) * 0.5;
          const maxY = tier0Top - bh * 0.5 - 0.5;
          const baseMinY = groundY + floorH * 4.2 + bh * 0.5;
          const minY = side === lowerFacadeSide ? Math.max(baseMinY, lowerFacadeTopY + bh * 0.5 + 1.2) : baseMinY;
          if (maxY >= minY) {
            const by = rng.range(minY, maxY);
            const outward = side === 'n' || side === 'w' ? -1 : 1;
            const facade = side === 'n' ? p.z0 : side === 's' ? p.z1 : side === 'w' ? p.x0 : p.x1;
            const bx = along === 'x' ? pos : facade + outward * 0.25;
            const bz = along === 'z' ? pos : facade + outward * 0.25;
            this.billboards.push({
              x: bx,
              y: by,
              z: bz,
              w: bw,
              h: bh,
              yaw: sideYaw(side),
              variant: rng.int(0, BILLBOARD_VARIANT_COUNT - 1),
              rooftop: false,
            });
          }
        }
      }
    }
    return p;
  }

  private pushSign(x: number, y: number, z: number, sx: number, sy: number, sz: number, color: Color, gx: number, gz: number): void {
    this.signs.push({ x, y, z, sx, sy, sz, color, gx, gz });
  }
}

function splitFloors(total: number, parts: number, rng: RNG, out: number[]): void {
  parts = Math.max(1, Math.min(parts, total));
  const weights: number[] = [];
  let sum = 0;
  for (let k = 0; k < parts; k++) {
    const w = rng.range(0.6, 1.0) * Math.pow(0.72, k);
    weights.push(w);
    sum += w;
  }
  let used = 0;
  for (let k = 0; k < parts; k++) {
    const f = k === parts - 1 ? total - used : Math.max(1, Math.round((weights[k] / sum) * total));
    const capped = Math.max(1, Math.min(f, total - used - (parts - 1 - k)));
    out.push(capped);
    used += capped;
  }
}

function expand(r: Rect, e: number): Rect {
  return { x0: r.x0 - e, z0: r.z0 - e, x1: r.x1 + e, z1: r.z1 + e };
}

/** Lay out parcels and generate buildings for every block. */
export function generateBuildings(layout: CityLayout, terrain: TerrainField, rng: RNG, heightScale: number): BuildingData {
  const writer = new BuildingWriter(terrain, heightScale);
  const footprints: Rect[][] = layout.blocks.map(() => []);
  const sw = layout.sidewalk;

  for (const block of layout.blocks) {
    if (block.kind === 'park') continue;
    const lot: Rect = { x0: block.x0 + sw + 0.4, z0: block.z0 + sw + 0.4, x1: block.x1 - sw - 0.4, z1: block.z1 - sw - 0.4 };
    if (block.kind === 'plaza') {
      // One signature tower set back on a public plaza.
      const lw = lot.x1 - lot.x0;
      const ld = lot.z1 - lot.z0;
      const tw = lw * rng.range(0.38, 0.55);
      const td = ld * rng.range(0.38, 0.55);
      const cx = lot.x0 + lw / 2 + rng.range(-0.1, 0.1) * lw;
      const cz = lot.z0 + ld / 2 + rng.range(-0.1, 0.1) * ld;
      const p = { x0: cx - tw / 2, x1: cx + tw / 2, z0: cz - td / 2, z1: cz + td / 2 };
      footprints[block.index].push(writer.building(p, { n: false, s: false, e: false, w: false }, Math.min(1, block.density + 0.25), rng));
      continue;
    }
    const parcels: Rect[] = [];
    const minSize = 8 + block.density * 6 + rng.range(0, 3);
    const maxDepth = block.density > 0.7 ? rng.int(1, 2) : block.density > 0.35 ? rng.int(2, 3) : rng.int(2, 4);
    splitLot(lot, rng, minSize, 0, maxDepth, parcels);
    for (const parcel of parcels) {
      const sides: Sides = {
        n: Math.abs(parcel.z0 - lot.z0) < 0.01,
        s: Math.abs(parcel.z1 - lot.z1) < 0.01,
        w: Math.abs(parcel.x0 - lot.x0) < 0.01,
        e: Math.abs(parcel.x1 - lot.x1) < 0.01,
      };
      // Low-density blocks leave some parcels empty (courtyards / lots).
      if (block.density < 0.3 && rng.chance(0.12)) continue;
      const inset = (edge: boolean): number => (edge ? rng.range(0, 0.4) : rng.range(0.35, 1.3));
      const p: Rect = {
        x0: parcel.x0 + inset(sides.w),
        x1: parcel.x1 - inset(sides.e),
        z0: parcel.z0 + inset(sides.n),
        z1: parcel.z1 - inset(sides.s),
      };
      if (p.x1 - p.x0 < 4 || p.z1 - p.z0 < 4) continue;
      footprints[block.index].push(writer.building(p, sides, block.density, rng));
    }
  }

  return {
    boxes: writer.boxes,
    tanks: writer.tanks,
    beacons: writer.beacons,
    signs: writer.signs,
    billboards: writer.billboards,
    footprints,
    buildingCount: writer.count,
  };
}
