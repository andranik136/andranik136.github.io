import { Color } from 'three';
import { CURB_HEIGHT } from '../config';
import { clamp } from '../core/math';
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
  style: number; // 0 none, 1 punched, 2 curtain, 3 ribbon, 4 artdeco, 5 loft
  seed: number;
  cellW: number;
  occupancy: number;
  store: number;
}

export interface CylinderSpec {
  x: number;
  y: number;
  z: number;
  r: number;
  h: number;
  color: Color;
  groundY: number;
  floorH: number;
  style: number; // 0 solid trim/drum, 2 glass curtain cylinder, 4 artdeco ribbed drum
  seed: number;
  cellW: number;
  occupancy: number;
}

export interface PyramidSpec {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  color: Color;
}

export interface WedgeSpec {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  yaw: number;
  color: Color;
  glass: boolean;
}

export interface HelipadSpec {
  x: number;
  y: number;
  z: number;
  r: number;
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
  /** True for high-rise crown light accents so they don't bake street puddles. */
  noSpill?: boolean;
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

export interface ClockFaceSpec {
  x: number;
  y: number;
  z: number;
  size: number;
  yaw: number;
}

export interface BuildingData {
  boxes: BoxSpec[];
  cylinders: CylinderSpec[];
  pyramids: PyramidSpec[];
  wedges: WedgeSpec[];
  helipads: HelipadSpec[];
  tanks: TankSpec[];
  beacons: { x: number; y: number; z: number }[];
  signs: SignSpec[];
  billboards: BillboardSpec[];
  clockFaces: ClockFaceSpec[];
  footprints: Rect[][];
  buildingCount: number;
}

interface Palette {
  colors: string[];
  trim: string[];
  style: number;
}

/** Architectural palettes inspired by Downtown Los Angeles districts. */
const PALETTES: Record<string, Palette> = {
  decoTurquoise: {
    colors: ['#2a8c8a', '#359c96', '#24787a', '#318f8a'],
    trim: ['#deb13c', '#cfa13a', '#e8c45e'],
    style: 4,
  },
  civicIvory: {
    colors: ['#e4ded0', '#d8d0be', '#ede8dc', '#cbc2ae'],
    trim: ['#a38c67', '#efeae0', '#8d7a5b'],
    style: 4,
  },
  sunsetStucco: {
    colors: ['#d49b6a', '#c87952', '#d8c2a0', '#b85d47', '#dfc9a8', '#c98862'],
    trim: ['#efe6d6', '#7a4434', '#d8c3a5'],
    style: 1,
  },
  bronzeGlass: {
    colors: ['#4d3e35', '#5c4a3e', '#3e332c', '#665344'],
    trim: ['#241d19', '#9f8872'],
    style: 2,
  },
  blueGlass: {
    colors: ['#355068', '#42627c', '#2b4458', '#375c6c'],
    trim: ['#b8c5cf', '#1c2630'],
    style: 2,
  },
  darkMirror: {
    colors: ['#24313f', '#1d2835', '#2c3a48', '#202b36'],
    trim: ['#8d9aa6', '#151c24'],
    style: 2,
  },
  brickLoft: {
    colors: ['#8f4837', '#7d3e30', '#a15a43', '#6e4434', '#96543e'],
    trim: ['#2c2a2a', '#d2c5b0', '#484340'],
    style: 5,
  },
  graniteModern: {
    colors: ['#9e938c', '#b7aba3', '#867e79', '#a8988e'],
    trim: ['#3c393c', '#d2cac3'],
    style: 3,
  },
  whiteModern: {
    colors: ['#e6e3dc', '#d8dade', '#edeae2', '#c9cfd4'],
    trim: ['#363e47', '#8f99a3'],
    style: 2,
  },
};

const NEON = ['#ff2bd6', '#20e3ff', '#ff3b3b', '#ffb21a', '#8a5cff', '#39ff88', '#ff6a1f', '#00a2ff'];
const AWNING_COLORS = ['#9e2a2b', '#1e5f50', '#26466d', '#c47b27', '#4a325c', '#b54534'];

interface Sides {
  n: boolean;
  s: boolean;
  w: boolean;
  e: boolean;
}

type CardDir = 'n' | 's' | 'w' | 'e';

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
  cylinders: CylinderSpec[] = [];
  pyramids: PyramidSpec[] = [];
  wedges: WedgeSpec[] = [];
  helipads: HelipadSpec[] = [];
  tanks: TankSpec[] = [];
  beacons: { x: number; y: number; z: number }[] = [];
  signs: SignSpec[] = [];
  billboards: BillboardSpec[] = [];
  clockFaces: ClockFaceSpec[] = [];
  count = 0;

  private landmarks = {
    usbank: 0,
    wilshire: 0,
    bonaventure: 0,
    cityhall: 0,
    eastern: 0,
  };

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

  private cylinder(
    cx: number,
    cz: number,
    r: number,
    y0: number,
    y1: number,
    color: Color,
    groundY: number,
    floorH: number,
    style: number,
    seed: number,
    cellW: number,
    occupancy: number,
  ): void {
    this.cylinders.push({
      x: cx,
      y: (y0 + y1) * 0.5,
      z: cz,
      r,
      h: y1 - y0,
      color,
      groundY,
      floorH,
      style,
      seed,
      cellW,
      occupancy,
    });
  }

  private plainCylinder(cx: number, cz: number, r: number, y0: number, y1: number, color: Color): void {
    this.cylinder(cx, cz, r, y0, y1, color, -1000, 3.5, 0, 0, 2, 0);
  }

  private pyramid(r: Rect, y0: number, y1: number, color: Color): void {
    this.pyramids.push({
      x: (r.x0 + r.x1) * 0.5,
      y: (y0 + y1) * 0.5,
      z: (r.z0 + r.z1) * 0.5,
      sx: r.x1 - r.x0,
      sy: y1 - y0,
      sz: r.z1 - r.z0,
      color,
    });
  }

  /** Place a sloped wedge spanning rect `r` from `y0` up to `y1`, with high peak along `highEdge`. */
  private wedgeFit(r: Rect, y0: number, y1: number, highEdge: CardDir, color: Color, glass: boolean): void {
    const rw = r.x1 - r.x0;
    const rd = r.z1 - r.z0;
    const cx = (r.x0 + r.x1) * 0.5;
    const cz = (r.z0 + r.z1) * 0.5;
    const yaw = highEdge === 'n' ? 0 : highEdge === 's' ? Math.PI : highEdge === 'w' ? Math.PI / 2 : -Math.PI / 2;
    const swapXZ = highEdge === 'w' || highEdge === 'e';
    this.wedges.push({
      x: cx,
      y: (y0 + y1) * 0.5,
      z: cz,
      sx: swapXZ ? rd : rw,
      sy: y1 - y0,
      sz: swapXZ ? rw : rd,
      yaw,
      color,
      glass,
    });
  }

  private addParapet(r: Rect, roofY: number, height: number, trim: Color): void {
    const th = 0.34;
    this.plain({ x0: r.x0, z0: r.z0, x1: r.x1, z1: r.z0 + th }, roofY, roofY + height, trim);
    this.plain({ x0: r.x0, z0: r.z1 - th, x1: r.x1, z1: r.z1 }, roofY, roofY + height, trim);
    this.plain({ x0: r.x0, z0: r.z0 + th, x1: r.x0 + th, z1: r.z1 - th }, roofY, roofY + height, trim);
    this.plain({ x0: r.x1 - th, z0: r.z0 + th, x1: r.x1, z1: r.z1 - th }, roofY, roofY + height, trim);
  }

  private addHelipad(cx: number, cz: number, roofY: number, maxHalfExtent: number): void {
    const r = clamp(maxHalfExtent * 0.64, 2.7, 5.6);
    this.helipads.push({ x: cx, y: roofY, z: cz, r });
  }

  /** Four glowing strip accents wrapping a rectangular skyscraper crown. */
  private addCrownLightRing(r: Rect, y: number, color: Color, thickness = 0.36): void {
    const rw = r.x1 - r.x0;
    const rd = r.z1 - r.z0;
    const cx = (r.x0 + r.x1) * 0.5;
    const cz = (r.z0 + r.z1) * 0.5;
    const d = 0.16;
    this.pushSign(cx, y, r.z0 - d * 0.4, rw + d, thickness, d, color, cx, cz, true);
    this.pushSign(cx, y, r.z1 + d * 0.4, rw + d, thickness, d, color, cx, cz, true);
    this.pushSign(r.x0 - d * 0.4, y, cz, d, thickness, rd + d, color, cx, cz, true);
    this.pushSign(r.x1 + d * 0.4, y, cz, d, thickness, rd + d, color, cx, cz, true);
  }

  /** Projecting vertical facade pilasters (Art Deco / exoskeleton ribs). */
  private addPilasters(r: Rect, y0: number, y1: number, color: Color, spacing = 3.2): void {
    const rw = r.x1 - r.x0;
    const rd = r.z1 - r.z0;
    const pw = 0.46;
    const pd = 0.28;
    const nx = Math.max(2, Math.round(rw / spacing));
    const nz = Math.max(2, Math.round(rd / spacing));
    for (let i = 0; i <= nx; i++) {
      const px = r.x0 + (rw * i) / nx;
      this.plain({ x0: px - pw * 0.5, x1: px + pw * 0.5, z0: r.z0 - pd, z1: r.z0 + 0.04 }, y0, y1, color);
      this.plain({ x0: px - pw * 0.5, x1: px + pw * 0.5, z0: r.z1 - 0.04, z1: r.z1 + pd }, y0, y1, color);
    }
    for (let j = 1; j < nz; j++) {
      const pz = r.z0 + (rd * j) / nz;
      this.plain({ x0: r.x0 - pd, x1: r.x0 + 0.04, z0: pz - pw * 0.5, z1: pz + pw * 0.5 }, y0, y1, color);
      this.plain({ x0: r.x1 - 0.04, x1: r.x1 + pd, z0: pz - pw * 0.5, z1: pz + pw * 0.5 }, y0, y1, color);
    }
  }

  /** Stacked projecting South Park residential balcony slabs every 2 floors. */
  private addBalconies(
    r: Rect,
    groundY: number,
    floorH: number,
    startFloor: number,
    endFloor: number,
    sides: Sides,
    color: Color,
  ): void {
    const overhang = 0.62;
    const slabH = 0.24;
    const margin = 0.8;
    const anyStreet = sides.n || sides.s || sides.e || sides.w;
    const doN = sides.n || !anyStreet;
    const doS = sides.s || !anyStreet;
    const doW = sides.w || !anyStreet;
    const doE = sides.e || !anyStreet;

    for (let f = startFloor; f <= endFloor; f += 2) {
      const sy = groundY + f * floorH;
      if (r.x1 - r.x0 > margin * 2 + 2) {
        if (doN) this.plain({ x0: r.x0 + margin, x1: r.x1 - margin, z0: r.z0 - overhang, z1: r.z0 + 0.05 }, sy, sy + slabH, color);
        if (doS) this.plain({ x0: r.x0 + margin, x1: r.x1 - margin, z0: r.z1 - 0.05, z1: r.z1 + overhang }, sy, sy + slabH, color);
      }
      if (r.z1 - r.z0 > margin * 2 + 2) {
        if (doW) this.plain({ x0: r.x0 - overhang, x1: r.x0 + 0.05, z0: r.z0 + margin, z1: r.z1 - margin }, sy, sy + slabH, color);
        if (doE) this.plain({ x0: r.x1 - 0.05, x1: r.x1 + overhang, z0: r.z0 + margin, z1: r.z1 - margin }, sy, sy + slabH, color);
      }
    }
  }

  /** Colorful ground-floor street retail canopies / awnings. */
  private addAwnings(r: Rect, groundY: number, floorH: number, sides: Sides, rng: RNG): void {
    const col = new Color(rng.pick(AWNING_COLORS)).offsetHSL(0, rng.range(-0.04, 0.04), rng.range(-0.04, 0.04));
    const y0 = groundY + floorH * 0.90;
    const y1 = y0 + 0.34;
    const depth = 0.95;
    const inset = 0.65;
    if (sides.n && r.x1 - r.x0 > 4) this.plain({ x0: r.x0 + inset, x1: r.x1 - inset, z0: r.z0 - depth, z1: r.z0 + 0.04 }, y0, y1, col);
    if (sides.s && r.x1 - r.x0 > 4) this.plain({ x0: r.x0 + inset, x1: r.x1 - inset, z0: r.z1 - 0.04, z1: r.z1 + depth }, y0, y1, col);
    if (sides.w && r.z1 - r.z0 > 4) this.plain({ x0: r.x0 - depth, x1: r.x0 + 0.04, z0: r.z0 + inset, z1: r.z1 - inset }, y0, y1, col);
    if (sides.e && r.z1 - r.z0 > 4) this.plain({ x0: r.x1 - 0.04, x1: r.x1 + depth, z0: r.z0 + inset, z1: r.z1 - inset }, y0, y1, col);
  }

  private addStandardRoofProps(
    rect: Rect,
    roofY: number,
    floors: number,
    style: number,
    rng: RNG,
    allowHelipad: boolean,
  ): { mechTop: number; hasTankOrHelipad: boolean } {
    const rw = rect.x1 - rect.x0;
    const rd = rect.z1 - rect.z0;
    const cx = (rect.x0 + rect.x1) * 0.5;
    const cz = (rect.z0 + rect.z1) * 0.5;
    const mech = new Color('#5d6064').offsetHSL(0, 0, rng.range(-0.05, 0.05));
    let mechTop = roofY;
    let hasTankOrHelipad = false;

    if (allowHelipad && floors >= 17 && rw >= 8.5 && rd >= 8.5 && rng.chance(0.55)) {
      this.addHelipad(cx, cz, roofY, Math.min(rw, rd) * 0.5 - 1.0);
      this.beacons.push({ x: rect.x0 + 0.7, y: roofY + 0.8, z: rect.z0 + 0.7 });
      hasTankOrHelipad = true;
    } else if (floors > 8 && rw > 7 && rd > 7) {
      const ix = rw * rng.range(0.18, 0.30);
      const iz = rd * rng.range(0.18, 0.30);
      const ph = rng.range(2.2, 4.4);
      const pr = { x0: rect.x0 + ix, x1: rect.x1 - ix, z0: rect.z0 + iz, z1: rect.z1 - iz };
      this.plain(pr, roofY, roofY + ph, style === 2 ? new Color('#22292f') : mech);
      mechTop = roofY + ph;
      if (floors >= 24 && rng.chance(0.45)) {
        const ah = rng.range(6, 15);
        this.plain({ x0: cx - 0.18, x1: cx + 0.18, z0: cz - 0.18, z1: cz + 0.18 }, mechTop, mechTop + ah, new Color('#3a3d42'));
        this.beacons.push({ x: cx, y: mechTop + ah + 0.25, z: cz });
      } else if (floors >= 18) {
        this.beacons.push({ x: cx, y: mechTop + 0.4, z: cz });
      }
    }

    if (!hasTankOrHelipad) {
      const nBoxes = rng.int(0, Math.min(4, Math.floor((rw * rd) / 42)));
      for (let b = 0; b < nBoxes; b++) {
        const bw = rng.range(1.2, 3.2);
        const bd = rng.range(1.2, 3.2);
        if (rw < bw + 2.4 || rd < bd + 2.4) continue;
        const bx = rng.range(rect.x0 + 1.2, rect.x1 - 1.2 - bw);
        const bz = rng.range(rect.z0 + 1.2, rect.z1 - 1.2 - bd);
        this.plain({ x0: bx, x1: bx + bw, z0: bz, z1: bz + bd }, roofY, roofY + rng.range(0.7, 2.0), mech);
      }
      if (floors >= 4 && floors <= 18 && style !== 2 && rng.chance(0.36) && rw > 6 && rd > 6) {
        const r = rng.range(1.15, 1.65);
        const tx = rng.range(rect.x0 + r + 0.9, rect.x1 - r - 0.9);
        const tz = rng.range(rect.z0 + r + 0.9, rect.z1 - r - 0.9);
        this.tanks.push({ x: tx, y: roofY, z: tz, r, h: rng.range(3.6, 4.7) });
        hasTankOrHelipad = true;
      }
    }
    return { mechTop, hasTankOrHelipad };
  }

  /** Generate one DTLA-inspired building on a parcel. */
  building(p: Rect, sides: Sides, density: number, rng: RNG): Rect {
    this.count++;
    const w = p.x1 - p.x0;
    const d = p.z1 - p.z0;
    const minSide = Math.min(w, d);
    const maxSide = Math.max(w, d);
    const cx = (p.x0 + p.x1) * 0.5;
    const cz = (p.z0 + p.z1) * 0.5;
    const roll = rng.next();

    let floors = Math.round(2 + rng.next() * 4 + Math.pow(density, 1.5) * (3 + Math.pow(roll, 1.7) * 50) * this.heightScale);
    floors = Math.max(1, Math.min(floors, Math.round(minSide * 2.8 * Math.max(1, this.heightScale))));

    const hasStreet = sides.n || sides.s || sides.e || sides.w;
    const store = hasStreet && (density > 0.25 || rng.chance(0.45)) ? 1 : 0;
    const t = this.terrain;
    const hs = [t.height(p.x0, p.z0), t.height(p.x1, p.z0), t.height(p.x0, p.z1), t.height(p.x1, p.z1)];
    const groundY = Math.max(...hs) + CURB_HEIGHT;
    const baseBottom = Math.min(...hs) - 1.2;

    const pickColors = (key: string) => {
      const pal = PALETTES[key];
      return {
        pal,
        color: new Color(rng.pick(pal.colors)).offsetHSL(0, rng.range(-0.03, 0.03), rng.range(-0.04, 0.04)),
        trim: new Color(rng.pick(pal.trim)),
      };
    };

    // Select Downtown LA architectural archetype based on floors, lot proportions & rarity
    type Archetype = 'usbank' | 'wilshire' | 'bonaventure' | 'artdeco' | 'bunkerhill' | 'southpark' | 'broadway' | 'artsdistrict';
    let archetype: Archetype;
    if (floors >= 21 && minSide >= 12) {
      if (this.landmarks.usbank === 0) archetype = 'usbank';
      else if (this.landmarks.wilshire === 0) archetype = 'wilshire';
      else if (this.landmarks.bonaventure === 0) archetype = 'bonaventure';
      else if (this.landmarks.cityhall === 0) archetype = 'artdeco';
      else archetype = rng.weighted(['wilshire', 'usbank', 'bonaventure', 'artdeco', 'bunkerhill'], [0.22, 0.16, 0.16, 0.18, 0.28]);
    } else if (floors >= 14 && minSide >= 10) {
      if (this.landmarks.eastern === 0) archetype = 'artdeco';
      else archetype = rng.weighted(['bunkerhill', 'artdeco', 'southpark', 'wilshire'], [0.40, 0.24, 0.24, 0.12]);
    } else if (floors >= 9) {
      archetype = rng.weighted(['bunkerhill', 'southpark', 'broadway', 'artdeco'], [0.34, 0.30, 0.24, 0.12]);
    } else if (floors >= 5) {
      archetype = rng.weighted(['southpark', 'broadway', 'artsdistrict'], [0.30, 0.42, 0.28]);
    } else {
      archetype = rng.weighted(['artsdistrict', 'broadway'], [0.64, 0.36]);
    }

    const seed = rng.range(0, 1000);
    const occupancy = rng.range(0.55, 1.25);

    // State used by street billboards/signage afterward
    let roofRect: Rect = { ...p };
    let roofY = groundY;
    let allowRoofBillboard = false;
    let facadeRect: Rect = { ...p };
    let facadeFloors = 0;
    let facadeFloorH = 3.5;

    if (archetype === 'usbank') {
      // ---- US BANK TOWER / LIBRARY TOWER: Cruciform stepped limestone tower + concentric cylindrical crown + helipad ----
      this.landmarks.usbank++;
      const { color, trim } = pickColors(rng.chance(0.6) ? 'civicIvory' : 'graniteModern');
      const floorH = rng.range(3.55, 3.85);
      const cellW = rng.range(2.2, 2.7);
      const baseFloors = Math.round(floors * 0.56);
      const midFloors = Math.round(floors * 0.22);
      const upperFloors = Math.max(4, floors - baseFloors - midFloors);

      // Stepped cruciform base shaft (non-overlapping arms so zero coplanar faces ever Z-fight)
      const notch = minSide * 0.12;
      const baseTop = groundY + baseFloors * floorH;
      const armX: Rect = { x0: p.x0, x1: p.x1, z0: p.z0 + notch, z1: p.z1 - notch };
      const armZN: Rect = { x0: p.x0 + notch, x1: p.x1 - notch, z0: p.z0, z1: armX.z0 };
      const armZS: Rect = { x0: p.x0 + notch, x1: p.x1 - notch, z0: armX.z1, z1: p.z1 };
      this.box(armX, baseBottom, baseTop, color, groundY, floorH, 4, seed, cellW, occupancy, store);
      this.box(armZN, baseBottom, baseTop, color, groundY, floorH, 4, seed + 0.19, cellW, occupancy, store);
      this.box(armZS, baseBottom, baseTop, color, groundY, floorH, 4, seed + 0.31, cellW, occupancy, store);
      this.plain(expand(armX, 0.2), baseTop - 0.1, baseTop + 0.4, trim);

      // Middle square setback
      const midInset = minSide * 0.16;
      const midRect: Rect = { x0: p.x0 + midInset, x1: p.x1 - midInset, z0: p.z0 + midInset, z1: p.z1 - midInset };
      const midTop = baseTop + midFloors * floorH;
      this.box(midRect, baseTop + 0.3, midTop, color, groundY, floorH, 4, seed + 0.41, cellW, occupancy, 0);
      this.plain(expand(midRect, 0.22), midTop - 0.1, midTop + 0.45, trim);

      // Two stepped cylindrical upper drums (signature US Bank crown!)
      const r1 = (minSide - midInset * 2) * 0.48;
      const drum1Floors = Math.max(2, Math.round(upperFloors * 0.6));
      const drum2Floors = Math.max(2, upperFloors - drum1Floors);
      const drum1Top = midTop + drum1Floors * floorH;
      this.cylinder(cx, cz, r1, midTop + 0.35, drum1Top, color, groundY, floorH, 4, seed + 0.7, cellW, occupancy);
      this.plainCylinder(cx, cz, r1 + 0.25, drum1Top - 0.1, drum1Top + 0.4, trim);

      const r2 = r1 * 0.76;
      const drum2Top = drum1Top + drum2Floors * floorH;
      const glassCrownCol = new Color('#7aa6be');
      this.cylinder(cx, cz, r2, drum1Top + 0.3, drum2Top, glassCrownCol, groundY, floorH, 2, seed + 1.1, 1.8, occupancy * 1.15);
      this.plainCylinder(cx, cz, r2 + 0.22, drum2Top - 0.1, drum2Top + 0.45, trim);

      // Glowing illuminated crown band + rooftop helipad
      const crownBox: Rect = { x0: cx - r2 * 0.72, x1: cx + r2 * 0.72, z0: cz - r2 * 0.72, z1: cz + r2 * 0.72 };
      this.addCrownLightRing(crownBox, drum2Top - 0.5, new Color('#dff6ff'), 0.45);
      this.addHelipad(cx, cz, drum2Top + 0.45, r2 * 0.92);
      this.beacons.push({ x: cx + r2 * 0.65, y: drum2Top + 0.9, z: cz + r2 * 0.65 });

      roofY = drum2Top + 0.45;
      facadeRect = armX;
      facadeFloors = baseFloors;
      facadeFloorH = floorH;
    } else if (archetype === 'wilshire') {
      // ---- WILSHIRE GRAND: Broad podium + sleek blue glass tower + slanted glass sail crown + glowing ridge + tall spire ----
      this.landmarks.wilshire++;
      const { color, trim } = pickColors('blueGlass');
      const floorH = rng.range(3.75, 4.15);
      const cellW = rng.range(1.6, 2.0);
      const podiumFloors = rng.int(3, 4);
      const podTop = groundY + podiumFloors * floorH;
      this.box(p, baseBottom, podTop, new Color('#293440'), groundY, floorH, 2, seed, 1.8, occupancy, store);
      this.plain(expand(p, 0.26), podTop - 0.05, podTop + 0.4, trim);
      if (store) this.addAwnings(p, groundY, floorH, sides, rng);

      const inset = minSide * 0.12;
      const shaft: Rect = { x0: p.x0 + inset, x1: p.x1 - inset, z0: p.z0 + inset * 0.85, z1: p.z1 - inset * 0.85 };
      const shaftFloors = Math.max(12, floors - podiumFloors);
      const shaftTop = podTop + shaftFloors * floorH;
      this.box(shaft, podTop + 0.3, shaftTop, color, groundY, floorH, 2, seed + 0.35, cellW, occupancy, 0);

      // Slanted architectural glass sail crown + vertical glowing spine + tall offset spire
      const sw = shaft.x1 - shaft.x0;
      const sd = shaft.z1 - shaft.z0;
      const longAlongX = sw >= sd;
      const highDir: CardDir = longAlongX ? (rng.chance(0.5) ? 'w' : 'e') : (rng.chance(0.5) ? 'n' : 's');
      const sailH = clamp(Math.max(sw, sd) * 0.72, 9.5, 17.5);
      const sailTop = shaftTop + sailH;
      this.wedgeFit(shaft, shaftTop, sailTop, highDir, new Color('#587e9e'), true);

      // Illuminated cyan LED ridge strip along the sail high-peak
      const ridgeCol = new Color('#5fe3ff');
      const ridgeX = highDir === 'w' ? shaft.x0 : highDir === 'e' ? shaft.x1 : (shaft.x0 + shaft.x1) * 0.5;
      const ridgeZ = highDir === 'n' ? shaft.z0 : highDir === 's' ? shaft.z1 : (shaft.z0 + shaft.z1) * 0.5;
      const ridgeSX = longAlongX ? 0.34 : sw * 0.86;
      const ridgeSZ = longAlongX ? sd * 0.86 : 0.34;
      this.pushSign(ridgeX, shaftTop + sailH * 0.5, ridgeZ, ridgeSX, sailH * 0.92, ridgeSZ, ridgeCol, cx, cz, true);
      this.addCrownLightRing(shaft, shaftTop + 0.1, ridgeCol, 0.35);

      // Slender offset architectural spire on the high side
      const spireBaseX = highDir === 'w' ? shaft.x0 + 1.1 : highDir === 'e' ? shaft.x1 - 1.1 : cx;
      const spireBaseZ = highDir === 'n' ? shaft.z0 + 1.1 : highDir === 's' ? shaft.z1 - 1.1 : cz;
      const spireH = rng.range(12, 19);
      this.plain(
        { x0: spireBaseX - 0.24, x1: spireBaseX + 0.24, z0: spireBaseZ - 0.24, z1: spireBaseZ + 0.24 },
        sailTop - 1.5,
        sailTop + spireH,
        new Color('#c8d4de'),
      );
      this.beacons.push({ x: spireBaseX, y: sailTop + spireH + 0.25, z: spireBaseZ });

      roofY = sailTop + spireH;
      facadeRect = p;
      facadeFloors = podiumFloors;
      facadeFloorH = floorH;
    } else if (archetype === 'bonaventure') {
      // ---- WESTIN BONAVENTURE: Broad dark podium + 1 central & 4 flanking reflective glass cylinders ----
      this.landmarks.bonaventure++;
      const { color, trim } = pickColors(rng.chance(0.55) ? 'darkMirror' : 'bronzeGlass');
      const floorH = rng.range(3.6, 4.0);
      const cellW = rng.range(1.5, 1.9);
      const podFloors = rng.int(3, 5);
      const podTop = groundY + podFloors * floorH;
      this.box(p, baseBottom, podTop, new Color('#2b2f36'), groundY, floorH, 2, seed, 2.0, occupancy, store);
      this.plain(expand(p, 0.25), podTop - 0.06, podTop + 0.42, trim);

      const towFloors = Math.max(12, floors - podFloors);
      const centerTop = podTop + towFloors * floorH;
      const centerR = clamp(minSide * 0.255, 3.2, 6.4);
      this.cylinder(cx, cz, centerR, podTop + 0.3, centerTop, color, groundY, floorH, 2, seed + 0.2, cellW, occupancy);
      this.plainCylinder(cx, cz, centerR + 0.18, centerTop - 0.1, centerTop + 0.5, trim);
      this.plainCylinder(cx, cz, centerR * 0.58, centerTop + 0.5, centerTop + 2.2, new Color('#222830'));
      this.beacons.push({ x: cx, y: centerTop + 2.45, z: cz });

      // 4 flanking corner cylinders
      const flankR = clamp(minSide * 0.205, 2.5, 5.1);
      const flankHScale = rng.range(0.74, 0.84);
      const flankTop = podTop + Math.round(towFloors * flankHScale) * floorH;
      const dx = w * 0.5 - flankR - 0.35;
      const dz = d * 0.5 - flankR - 0.35;
      const corners: [number, number][] = [
        [cx - dx, cz - dz],
        [cx + dx, cz - dz],
        [cx - dx, cz + dz],
        [cx + dx, cz + dz],
      ];
      corners.forEach(([fx, fz], idx) => {
        this.cylinder(fx, fz, flankR, podTop + 0.3, flankTop, color, groundY, floorH, 2, seed + 0.5 + idx * 0.17, cellW, occupancy);
        this.plainCylinder(fx, fz, flankR + 0.16, flankTop - 0.1, flankTop + 0.4, trim);
        this.plainCylinder(fx, fz, flankR * 0.52, flankTop + 0.4, flankTop + 1.5, new Color('#20252c'));
      });

      roofY = centerTop + 2.2;
      facadeRect = p;
      facadeFloors = podFloors;
      facadeFloorH = floorH;
    } else if (archetype === 'artdeco') {
      // ---- LA CITY HALL / EASTERN COLUMBIA ART DECO ZIGGURAT: Limestone or turquoise/gold stepped ziggurat + pilasters + pyramid crown ----
      const useTurquoise = this.landmarks.eastern === 0 || (this.landmarks.cityhall > 0 && rng.chance(0.45));
      if (useTurquoise) this.landmarks.eastern++;
      else this.landmarks.cityhall++;

      const { color, trim } = pickColors(useTurquoise ? 'decoTurquoise' : 'civicIvory');
      const floorH = rng.range(3.35, 3.7);
      const cellW = rng.range(2.2, 2.8);

      const podFloors = Math.min(floors - 3, rng.int(3, 5));
      const midFloors = Math.max(3, Math.round((floors - podFloors) * 0.42));
      const shaftFloors = Math.max(4, floors - podFloors - midFloors);

      // Ornate podium + cornice + street awnings
      const podTop = groundY + podFloors * floorH;
      this.box(p, baseBottom, podTop, color, groundY, floorH, 4, seed, cellW, occupancy, store);
      this.plain(expand(p, 0.32), podTop - 0.08, podTop + 0.48, trim);
      if (store) this.addAwnings(p, groundY, floorH, sides, rng);

      // Middle shoulder tier + vertical pilasters
      const sb1 = minSide * 0.13;
      const midR: Rect = { x0: p.x0 + sb1, x1: p.x1 - sb1, z0: p.z0 + sb1, z1: p.z1 - sb1 };
      const midTop = podTop + midFloors * floorH;
      this.box(midR, podTop + 0.35, midTop, color, groundY, floorH, 4, seed + 0.3, cellW, occupancy, 0);
      this.addPilasters(midR, podTop + 0.45, midTop, trim, 3.4);
      this.plain(expand(midR, 0.26), midTop - 0.06, midTop + 0.42, trim);

      // Upper slender tower + pilasters
      const sb2 = minSide * 0.12;
      const topR: Rect = { x0: midR.x0 + sb2, x1: midR.x1 - sb2, z0: midR.z0 + sb2, z1: midR.z1 - sb2 };
      const topTop = midTop + shaftFloors * floorH;
      this.box(topR, midTop + 0.35, topTop, color, groundY, floorH, 4, seed + 0.6, cellW, occupancy, 0);
      if (topR.x1 - topR.x0 >= 6 && topR.z1 - topR.z0 >= 6) {
        this.addPilasters(topR, midTop + 0.45, topTop, trim, 2.8);
      }
      this.plain(expand(topR, 0.24), topTop - 0.08, topTop + 0.45, trim);

      // Stepped ziggurat crown + warm gold Art Deco lantern & pyramid spire
      const tw = topR.x1 - topR.x0;
      const td = topR.z1 - topR.z0;
      const pyr1H = clamp(Math.min(tw, td) * 0.42, 3.2, 6.2);
      const stepR = expand(topR, -Math.min(tw, td) * 0.16);
      this.pyramid(topR, topTop + 0.4, topTop + 0.4 + pyr1H, color);

      const lanternY0 = topTop + 0.4 + pyr1H * 0.55;
      const lanternH = 2.6;
      const lanternR: Rect = {
        x0: cx - Math.max(1.2, tw * 0.16),
        x1: cx + Math.max(1.2, tw * 0.16),
        z0: cz - Math.max(1.2, td * 0.16),
        z1: cz + Math.max(1.2, td * 0.16),
      };
      this.plain(lanternR, lanternY0, lanternY0 + lanternH, trim);
      this.addCrownLightRing(lanternR, lanternY0 + lanternH * 0.5, new Color(useTurquoise ? '#ffd45e' : '#ffe3a6'), 0.42);
      const finialH = clamp(Math.min(tw, td) * 0.36, 2.4, 5.2);
      this.pyramid(lanternR, lanternY0 + lanternH, lanternY0 + lanternH + finialH, trim);
      this.pyramid(stepR, topTop + 0.4, topTop + 0.6, color);
      if (floors >= 18) this.beacons.push({ x: cx, y: lanternY0 + lanternH + finialH + 0.25, z: cz });

      roofY = lanternY0 + lanternH + finialH;
      facadeRect = p;
      facadeFloors = podFloors;
      facadeFloorH = floorH;
    } else if (archetype === 'bunkerhill') {
      // ---- BUNKER HILL FINANCIAL HIGH-RISE: Twin towers OR Exoskeleton/Slanted/Notched corporate tower + helipad ----
      const palKey = rng.weighted(['bronzeGlass', 'blueGlass', 'graniteModern', 'darkMirror'], [0.28, 0.26, 0.28, 0.18]);
      const { pal, color, trim } = pickColors(palKey);
      const style = pal.style;
      const floorH = style === 2 ? rng.range(3.7, 4.15) : rng.range(3.35, 3.7);
      const cellW = style === 2 ? rng.range(1.6, 2.1) : rng.range(2.4, 3.1);

      const doTwin = maxSide >= 15.5 && minSide >= 8.5 && rng.chance(0.45);
      if (doTwin) {
        // Shared podium + 2 offset towers separated by an urban plaza canyon
        const podFloors = rng.int(2, 4);
        const podTop = groundY + podFloors * floorH;
        this.box(p, baseBottom, podTop, trim, groundY, floorH, style === 2 ? 2 : 3, seed, cellW, occupancy, store);
        this.plain(expand(p, 0.24), podTop - 0.05, podTop + 0.38, trim);
        if (store) this.addAwnings(p, groundY, floorH, sides, rng);

        const splitX = w >= d;
        const span = splitX ? w : d;
        const gap = rng.range(2.6, 4.0);
        const halfInset = 0.7;
        const halfA = span * 0.5 - gap * 0.5;

        const rA: Rect = splitX
          ? { x0: p.x0 + halfInset, x1: p.x0 + halfA, z0: p.z0 + halfInset, z1: p.z1 - halfInset }
          : { x0: p.x0 + halfInset, x1: p.x1 - halfInset, z0: p.z0 + halfInset, z1: p.z0 + halfA };
        const rB: Rect = splitX
          ? { x0: p.x1 - halfA, x1: p.x1 - halfInset, z0: p.z0 + halfInset, z1: p.z1 - halfInset }
          : { x0: p.x0 + halfInset, x1: p.x1 - halfInset, z0: p.z1 - halfA, z1: p.z1 - halfInset };

        const remFloorsA = Math.max(6, floors - podFloors);
        const remFloorsB = Math.max(5, Math.round(remFloorsA * rng.range(0.76, 0.92)));
        const topA = podTop + remFloorsA * floorH;
        const topB = podTop + remFloorsB * floorH;
        const accentCol = new Color(rng.pick(['#ffe6b0', '#70e2ff', '#ffffff']));

        this.box(rA, podTop + 0.3, topA, color, groundY, floorH, style, seed + 0.2, cellW, occupancy, 0);
        this.box(rB, podTop + 0.3, topB, color, groundY, floorH, style, seed + 0.6, cellW, occupancy, 0);
        this.addParapet(rA, topA, 0.75, trim);
        this.addParapet(rB, topB, 0.75, trim);
        this.addCrownLightRing(rA, topA - 0.35, accentCol, 0.34);
        this.addCrownLightRing(rB, topB - 0.35, accentCol, 0.34);

        const infoA = this.addStandardRoofProps(rA, topA, floors, style, rng, true);
        this.addStandardRoofProps(rB, topB, Math.round(floors * 0.8), style, rng, false);
        roofRect = rA;
        roofY = Math.max(topA, infoA.mechTop);
        allowRoofBillboard = false;
        facadeRect = p;
        facadeFloors = podFloors;
        facadeFloorH = floorH;
      } else {
        // Exoskeleton pinstripe, chamfered/setback, or slanted-crown downtown tower
        const useSlant = floors >= 13 && rng.chance(0.42);
        const useRibs = !useSlant && rng.chance(0.55);
        const tiers = floors >= 22 ? rng.int(2, 3) : rng.int(1, 2);
        const tierFloors: number[] = [];
        splitFloors(floors, tiers, rng, tierFloors);

        let rect: Rect = { ...p };
        let bottom = baseBottom;
        let floorTop = 0;
        let top = groundY;
        for (let k = 0; k < tierFloors.length; k++) {
          floorTop += tierFloors[k];
          const last = k === tierFloors.length - 1;
          top = groundY + floorTop * floorH + (last ? 0.6 : 0.25);
          this.box(rect, bottom, top, color, groundY, floorH, style, seed + k * 0.37, cellW, occupancy, k === 0 ? store : 0);
          if (useRibs && (k === 0 || k === 1)) {
            this.addPilasters(rect, Math.max(groundY + floorH, bottom), top, trim, 3.1);
          }
          if (!last) {
            this.plain(expand(rect, 0.28), top - 0.05, top + 0.38, trim);
            const sb = rng.range(1.2, 3.0);
            const next: Rect = {
              x0: rect.x0 + sb * rng.range(0.4, 1.1),
              x1: rect.x1 - sb * rng.range(0.4, 1.1),
              z0: rect.z0 + sb * rng.range(0.4, 1.1),
              z1: rect.z1 - sb * rng.range(0.4, 1.1),
            };
            if (next.x1 - next.x0 < 5.5 || next.z1 - next.z0 < 5.5) {
              top += 0.38;
              break;
            }
            rect = next;
            bottom = top + 0.3;
          }
        }

        if (useSlant) {
          const dirs: CardDir[] = ['n', 's', 'e', 'w'];
          const dir = rng.pick(dirs);
          const crownH = rng.range(4.5, 9.0);
          this.wedgeFit(rect, top, top + crownH, dir, style === 2 ? color : trim, style === 2);
          if (floors >= 18) {
            const bx = dir === 'w' ? rect.x0 + 0.8 : dir === 'e' ? rect.x1 - 0.8 : (rect.x0 + rect.x1) * 0.5;
            const bz = dir === 'n' ? rect.z0 + 0.8 : dir === 's' ? rect.z1 - 0.8 : (rect.z0 + rect.z1) * 0.5;
            this.beacons.push({ x: bx, y: top + crownH + 0.3, z: bz });
          }
          roofY = top + crownH;
        } else {
          this.addParapet(rect, top, 0.8, trim);
          if (floors >= 14) {
            this.addCrownLightRing(rect, top - 0.45, new Color(rng.pick(['#ffe7a8', '#8ce8ff', '#ffd0e8'])), 0.36);
          }
          const info = this.addStandardRoofProps(rect, top, floors, style, rng, true);
          roofY = top;
          allowRoofBillboard = floors <= 13 && !info.hasTankOrHelipad;
        }

        roofRect = rect;
        facadeRect = p;
        facadeFloors = tierFloors[0];
        facadeFloorH = floorH;
      }
    } else if (archetype === 'southpark') {
      // ---- SOUTH PARK CONTEMPORARY RESIDENTIAL: Dark retail podium + L-shaped or rectangular tower + projecting balconies ----
      const { color, trim } = pickColors(rng.chance(0.72) ? 'whiteModern' : 'sunsetStucco');
      const style = rng.chance(0.65) ? 2 : 3;
      const floorH = rng.range(3.3, 3.65);
      const cellW = style === 2 ? rng.range(1.7, 2.2) : rng.range(2.4, 3.0);

      const podFloors = floors >= 10 ? rng.int(2, 3) : 1;
      const podTop = groundY + podFloors * floorH;
      this.box(p, baseBottom, podTop, new Color('#2d333b'), groundY, floorH, 2, seed, 2.0, occupancy, store);
      this.plain(expand(p, 0.25), podTop - 0.05, podTop + 0.35, trim);
      if (store) this.addAwnings(p, groundY, floorH, sides, rng);

      const remFloors = Math.max(4, floors - podFloors);
      const useLShape = minSide >= 11.5 && remFloors >= 5 && rng.chance(0.55);
      if (useLShape) {
        const wingFracW = rng.range(0.46, 0.58);
        const wingFracD = rng.range(0.46, 0.58);
        const flipX = rng.chance(0.5);
        const flipZ = rng.chance(0.5);
        const inset = 0.5;
        const inner: Rect = { x0: p.x0 + inset, x1: p.x1 - inset, z0: p.z0 + inset, z1: p.z1 - inset };
        const iw = inner.x1 - inner.x0;
        const id = inner.z1 - inner.z0;
        const mainTop = podTop + remFloors * floorH;
        const wingTop = podTop + Math.max(3, remFloors - rng.int(0, 2)) * floorH;

        // Non-overlapping L-shape: armA spans full Z, armB abuts armA cleanly along X (zero coplanar Z-fighting)
        const armA: Rect = flipX
          ? { x0: inner.x0, x1: inner.x0 + iw * wingFracW, z0: inner.z0, z1: inner.z1 }
          : { x0: inner.x1 - iw * wingFracW, x1: inner.x1, z0: inner.z0, z1: inner.z1 };
        const armB: Rect = {
          x0: flipX ? armA.x1 : inner.x0,
          x1: flipX ? inner.x1 : armA.x0,
          z0: flipZ ? inner.z0 : inner.z1 - id * wingFracD,
          z1: flipZ ? inner.z0 + id * wingFracD : inner.z1,
        };

        this.box(armA, podTop + 0.3, mainTop, color, groundY, floorH, style, seed + 0.2, cellW, occupancy, 0);
        this.box(armB, podTop + 0.3, wingTop, color, groundY, floorH, style, seed + 0.5, cellW, occupancy, 0);
        this.addParapet(armA, mainTop, 0.65, trim);
        this.addParapet(armB, wingTop, 0.65, trim);

        // Balconies only on exterior street-facing sides of armA (never projecting into armB)
        const balcCol = new Color('#e9ecee');
        const armASides: Sides = {
          n: sides.n,
          s: sides.s,
          w: flipX && sides.w,
          e: !flipX && sides.e,
        };
        this.addBalconies(armA, groundY, floorH, podFloors + 1, floors - 1, armASides, balcCol);
        this.addStandardRoofProps(armA, mainTop, floors, style, rng, false);

        roofRect = armA;
        roofY = mainTop;
      } else {
        const sb = minSide >= 10 ? 0.9 : 0.45;
        const shaft: Rect = { x0: p.x0 + sb, x1: p.x1 - sb, z0: p.z0 + sb, z1: p.z1 - sb };
        const towTop = podTop + remFloors * floorH;
        this.box(shaft, podTop + 0.3, towTop, color, groundY, floorH, style, seed + 0.25, cellW, occupancy, 0);
        this.addBalconies(shaft, groundY, floorH, podFloors + 1, floors - 1, sides, new Color('#eceef0'));
        this.addParapet(shaft, towTop, 0.65, trim);
        const info = this.addStandardRoofProps(shaft, towTop, floors, style, rng, true);
        roofRect = shaft;
        roofY = towTop;
        allowRoofBillboard = floors <= 12 && !info.hasTankOrHelipad;
      }
      facadeRect = p;
      facadeFloors = podFloors;
      facadeFloorH = floorH;
    } else if (archetype === 'broadway') {
      // ---- BROADWAY HISTORIC CORE: Art Deco / Beaux-Arts terracotta, limestone & turquoise + cornice + pilasters + awnings ----
      const palKey = rng.weighted(['sunsetStucco', 'civicIvory', 'decoTurquoise', 'brickLoft'], [0.42, 0.28, 0.14, 0.16]);
      const { pal, color, trim } = pickColors(palKey);
      const style = rng.chance(0.55) ? 4 : pal.style;
      const floorH = rng.range(3.25, 3.6);
      const cellW = rng.range(2.3, 3.0);

      const top = groundY + floors * floorH + 0.6;
      this.box(p, baseBottom, top, color, groundY, floorH, style, seed, cellW, occupancy, store);

      // Street-level belt course + decorative upper cornice + optional corner/vertical pilasters
      if (floors >= 4) {
        const beltY = groundY + floorH * 1.12;
        this.plain(expand(p, 0.24), beltY - 0.12, beltY + 0.22, trim);
      }
      this.plain(expand(p, 0.34), top - 0.14, top + 0.44, trim);
      this.addParapet(p, top + 0.44, rng.range(0.6, 1.0), trim);
      if (style === 4 && floors >= 5 && minSide >= 7) {
        this.addPilasters(p, groundY + floorH * 1.25, top, trim, 3.6);
      }
      if (store) this.addAwnings(p, groundY, floorH, sides, rng);

      const info = this.addStandardRoofProps(p, top + 0.44, floors, style, rng, false);
      roofRect = p;
      roofY = top + 0.44;
      allowRoofBillboard = !info.hasTankOrHelipad;
      facadeRect = p;
      facadeFloors = floors;
      facadeFloorH = floorH;
    } else {
      // ---- ARTS DISTRICT / FASHION DISTRICT LOFTS & SOCAL PAVILIONS ----
      const useSawtooth = maxSide >= 9.5 && floors <= 5 && rng.chance(0.56);
      const useHipped = !useSawtooth && floors <= 3 && rng.chance(0.45);
      const palKey = useHipped ? rng.pick(['sunsetStucco', 'civicIvory']) : rng.weighted(['brickLoft', 'graniteModern', 'sunsetStucco'], [0.58, 0.22, 0.2]);
      const { color, trim } = pickColors(palKey);
      const style = useHipped ? 1 : 5;
      const floorH = rng.range(3.35, 3.85);
      const cellW = style === 5 ? rng.range(2.7, 3.5) : rng.range(2.5, 3.1);
      const top = groundY + floors * floorH + 0.35;

      this.box(p, baseBottom, top, color, groundY, floorH, style, seed, cellW, occupancy, store);
      if (store) this.addAwnings(p, groundY, floorH, sides, rng);

      if (useSawtooth) {
        // 2-4 industrial sawtooth skylight roof bays
        const alongX = w >= d;
        const nBays = clamp(Math.floor((alongX ? w : d) / 4.2), 2, 4);
        const dir: CardDir = alongX ? 'e' : 's';
        const bayH = rng.range(1.8, 2.8);
        const roofCol = trim.clone().lerp(new Color('#3a3e44'), 0.45);
        for (let b = 0; b < nBays; b++) {
          const t0 = b / nBays;
          const t1 = (b + 1) / nBays;
          const bayR: Rect = alongX
            ? { x0: p.x0 + w * t0, x1: p.x0 + w * t1, z0: p.z0, z1: p.z1 }
            : { x0: p.x0, x1: p.x1, z0: p.z0 + d * t0, z1: p.z0 + d * t1 };
          this.wedgeFit(bayR, top, top + bayH, dir, roofCol, false);
        }
        roofY = top + bayH;
      } else if (useHipped) {
        // Spanish-Revival / bungalow low terracotta hipped pyramid roof
        const tileColor = new Color(rng.pick(['#9d4b37', '#b2593e', '#823f31']));
        const roofH = clamp(minSide * 0.22, 1.5, 2.7);
        this.plain(expand(p, 0.3), top - 0.1, top + 0.24, trim);
        this.pyramid(expand(p, 0.26), top + 0.24, top + 0.24 + roofH, tileColor);
        roofY = top + 0.24 + roofH;
      } else {
        this.addParapet(p, top, rng.range(0.55, 0.9), trim);
        const info = this.addStandardRoofProps(p, top, floors, style, rng, false);
        roofY = top;
        allowRoofBillboard = floors >= 2 && !info.hasTankOrHelipad;
      }

      roofRect = p;
      facadeRect = p;
      facadeFloors = floors;
      facadeFloorH = floorH;
    }

    // ---- ground-level neon signage on street-facing storefronts
    if (store && rng.chance(0.20 + density * 0.32)) {
      const opts: (keyof Sides)[] = (['n', 's', 'e', 'w'] as (keyof Sides)[]).filter((s) => sides[s]);
      const side = rng.pick(opts);
      const col = new Color(rng.pick(NEON));
      const vertical = rng.chance(0.52) && floors >= 3;
      const along = side === 'n' || side === 's' ? 'x' : 'z';
      const len = along === 'x' ? w : d;
      const outward = side === 'n' || side === 'w' ? -1 : 1;
      const facade = side === 'n' ? p.z0 : side === 's' ? p.z1 : side === 'w' ? p.x0 : p.x1;
      const startAlong = along === 'x' ? p.x0 : p.z0;
      if (vertical) {
        const sh = rng.range(2.8, 5.8);
        const sd = rng.range(0.9, 1.35);
        const pos = startAlong + rng.range(1.2, Math.max(1.3, len - 1.2));
        const sy = groundY + facadeFloorH * 1.15 + sh / 2;
        const off = facade + outward * (sd / 2 + 0.05);
        if (along === 'x') this.pushSign(pos, sy, off, 0.22, sh, sd, col, pos, facade + outward * 3);
        else this.pushSign(off, sy, pos, sd, sh, 0.22, col, facade + outward * 3, pos);
      } else {
        const sl = Math.min(len * 0.68, rng.range(3, 9.5));
        const pos = startAlong + len / 2 + rng.range(-1, 1) * (len - sl) * 0.4;
        const sy = groundY + facadeFloorH * 0.96;
        const off = facade + outward * 0.14;
        if (along === 'x') this.pushSign(pos, sy, off, sl, 0.62, 0.14, col, pos, facade + outward * 3);
        else this.pushSign(off, sy, pos, 0.14, 0.62, sl, col, facade + outward * 3, pos);
      }
    }

    // ---- glowing street-facing billboards (rooftop + lower/upper rectangular facades)
    if (hasStreet) {
      const streetSides: (keyof Sides)[] = (['n', 's', 'e', 'w'] as (keyof Sides)[]).filter((s) => sides[s]);
      const sideYaw = (s: keyof Sides): number =>
        s === 's' ? 0 : s === 'e' ? Math.PI / 2 : s === 'n' ? Math.PI : -Math.PI / 2;

      const rrw = roofRect.x1 - roofRect.x0;
      const rrd = roofRect.z1 - roofRect.z0;
      if (allowRoofBillboard && rng.chance(0.42)) {
        const side = rng.pick(streetSides);
        const along = side === 'n' || side === 's' ? 'x' : 'z';
        const edgeLen = along === 'x' ? rrw : rrd;
        if (edgeLen >= 6.5) {
          const bw = Math.min(edgeLen * 0.72, rng.range(5.4, 9.6));
          const bh = bw * 0.48;
          const pos = (along === 'x' ? roofRect.x0 + roofRect.x1 : roofRect.z0 + roofRect.z1) * 0.5;
          const inset = 0.65;
          const bx = along === 'x' ? pos : side === 'w' ? roofRect.x0 + inset : roofRect.x1 - inset;
          const bz = along === 'z' ? pos : side === 'n' ? roofRect.z0 + inset : roofRect.z1 - inset;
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

      const fW = facadeRect.x1 - facadeRect.x0;
      const fD = facadeRect.z1 - facadeRect.z0;
      const tier0Top = groundY + facadeFloors * facadeFloorH;
      let lowerFacadeSide: keyof Sides | null = null;
      let lowerFacadeTopY = 0;

      if (facadeFloors >= 3 && archetype !== 'southpark' && rng.chance(0.36)) {
        const side = rng.pick(streetSides);
        const along = side === 'n' || side === 's' ? 'x' : 'z';
        const edgeLen = along === 'x' ? fW : fD;
        if (edgeLen >= 7.2) {
          const bw = Math.min(edgeLen * 0.62, rng.range(5.0, 8.6));
          const bh = bw * 0.48;
          const pos = (along === 'x' ? facadeRect.x0 + facadeRect.x1 : facadeRect.z0 + facadeRect.z1) * 0.5;
          const maxY = tier0Top - bh * 0.5 - 0.6;
          const minY = groundY + facadeFloorH * 1.6 + bh * 0.5;
          if (maxY >= minY) {
            const by = rng.range(minY, Math.min(maxY, groundY + facadeFloorH * 3.8));
            const outward = side === 'n' || side === 'w' ? -1 : 1;
            const facade = side === 'n' ? facadeRect.z0 : side === 's' ? facadeRect.z1 : side === 'w' ? facadeRect.x0 : facadeRect.x1;
            const bx = along === 'x' ? pos : facade + outward * 0.34;
            const bz = along === 'z' ? pos : facade + outward * 0.34;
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

      if (facadeFloors >= 6 && archetype !== 'southpark' && rng.chance(0.28)) {
        const altSides = streetSides.filter((s) => s !== lowerFacadeSide);
        const side = rng.pick(altSides.length > 0 ? altSides : streetSides);
        const along = side === 'n' || side === 's' ? 'x' : 'z';
        const edgeLen = along === 'x' ? fW : fD;
        if (edgeLen >= 7.5) {
          const bw = Math.min(edgeLen * 0.62, rng.range(5.4, 9.0));
          const bh = bw * 0.48;
          const pos = (along === 'x' ? facadeRect.x0 + facadeRect.x1 : facadeRect.z0 + facadeRect.z1) * 0.5;
          const maxY = tier0Top - bh * 0.5 - 0.5;
          const baseMinY = groundY + facadeFloorH * 4.2 + bh * 0.5;
          const minY = side === lowerFacadeSide ? Math.max(baseMinY, lowerFacadeTopY + bh * 0.5 + 1.2) : baseMinY;
          if (maxY >= minY) {
            const by = rng.range(minY, maxY);
            const outward = side === 'n' || side === 'w' ? -1 : 1;
            const facade = side === 'n' ? facadeRect.z0 : side === 's' ? facadeRect.z1 : side === 'w' ? facadeRect.x0 : facadeRect.x1;
            const bx = along === 'x' ? pos : facade + outward * 0.34;
            const bz = along === 'z' ? pos : facade + outward * 0.34;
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

  private pushSign(
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    color: Color,
    gx: number,
    gz: number,
    noSpill = false,
  ): void {
    this.signs.push({ x, y, z, sx, sy, sz, color, gx, gz, noSpill });
  }

  /** Iconic Elizabeth Tower (Big Ben) Neo-Gothic clock tower — placed exactly once per city. */
  bigBenClockTower(lot: Rect, rng: RNG): Rect {
    this.count++;
    const lw = lot.x1 - lot.x0;
    const ld = lot.z1 - lot.z0;
    const cx = (lot.x0 + lot.x1) * 0.5;
    const cz = (lot.z0 + lot.z1) * 0.5;
    const baseSize = Math.min(13.6, Math.max(9.6, Math.min(lw, ld) * 0.86));
    const shaftSize = baseSize * 0.80;
    const hs = Math.max(0.85, Math.min(1.35, this.heightScale));

    const footprint: Rect = {
      x0: cx - baseSize * 0.5,
      x1: cx + baseSize * 0.5,
      z0: cz - baseSize * 0.5,
      z1: cz + baseSize * 0.5,
    };

    const gMin = Math.min(
      this.terrain.height(footprint.x0, footprint.z0),
      this.terrain.height(footprint.x1, footprint.z0),
      this.terrain.height(footprint.x0, footprint.z1),
      this.terrain.height(footprint.x1, footprint.z1),
    );
    const ground = this.terrain.height(cx, cz) + CURB_HEIGHT;
    const baseY = gMin - 3.5;

    const stoneMain = new Color('#d5be90');
    const stoneDark = new Color('#b59d6f');
    const stoneTrim = new Color('#eadcb8');
    const goldTrim = new Color('#e6be4c');
    const slateRoof = new Color('#29333e');
    const darkIron = new Color('#1c222a');

    // 1. Stepped Gothic stone podium / plinth
    const plinthTop = ground + 7.5 * hs;
    this.plain(footprint, baseY, ground + 2.4, stoneDark);
    this.plain(expand(footprint, -0.45), ground + 2.4, plinthTop, stoneMain);
    this.plain(expand(footprint, -0.25), plinthTop - 0.55, plinthTop + 0.35, stoneTrim);

    // 2. Tall slender square Neo-Gothic masonry shaft
    const shaftRect: Rect = {
      x0: cx - shaftSize * 0.5,
      x1: cx + shaftSize * 0.5,
      z0: cz - shaftSize * 0.5,
      z1: cz + shaftSize * 0.5,
    };
    const shaftTop = plinthTop + 48 * hs;
    const seed = rng.range(0, 100);
    this.box(shaftRect, plinthTop, shaftTop, stoneMain, ground, 4.2, 4, seed, 2.2, 0.35, 0);

    // 4 Corner buttresses + horizontal Gothic string-courses
    const buttW = shaftSize * 0.14;
    const corners: [number, number][] = [
      [shaftRect.x0, shaftRect.z0],
      [shaftRect.x1, shaftRect.z0],
      [shaftRect.x0, shaftRect.z1],
      [shaftRect.x1, shaftRect.z1],
    ];
    for (const [bx, bz] of corners) {
      this.plain(
        { x0: bx - buttW * 0.55, x1: bx + buttW * 0.55, z0: bz - buttW * 0.55, z1: bz + buttW * 0.55 },
        plinthTop,
        shaftTop + 1.2,
        stoneTrim,
      );
    }
    for (let k = 1; k <= 4; k++) {
      const bandY = plinthTop + ((shaftTop - plinthTop) * k) / 5;
      this.plain(expand(shaftRect, 0.22), bandY - 0.25, bandY + 0.25, stoneTrim);
    }

    // 3. Projecting corbelled stone collar & gilded gallery below clock chamber
    const collarTop = shaftTop + 2.6 * hs;
    this.plain(expand(shaftRect, 0.45), shaftTop, shaftTop + 1.3 * hs, stoneDark);
    this.plain(expand(shaftRect, 0.85), shaftTop + 1.3 * hs, collarTop, stoneTrim);
    this.plain(expand(shaftRect, 0.92), collarTop - 0.35, collarTop + 0.15, goldTrim);

    // 4. Flared 4-sided Clock Chamber housing the iconic illuminated dials
    const chamberSize = shaftSize + 1.4;
    const chamberRect: Rect = {
      x0: cx - chamberSize * 0.5,
      x1: cx + chamberSize * 0.5,
      z0: cz - chamberSize * 0.5,
      z1: cz + chamberSize * 0.5,
    };
    const chamberH = chamberSize * 0.96;
    const chamberTop = collarTop + chamberH;
    this.plain(chamberRect, collarTop, chamberTop, stoneMain);
    this.plain(expand(chamberRect, 0.24), collarTop, collarTop + 0.55, goldTrim);
    this.plain(expand(chamberRect, 0.28), chamberTop - 0.65, chamberTop + 0.25, stoneTrim);
    this.plain(expand(chamberRect, 0.34), chamberTop - 0.22, chamberTop + 0.18, goldTrim);

    // 4 Illuminated Big Ben Clock Faces (N, S, E, W)
    const dialSize = chamberSize * 0.76;
    const dialY = collarTop + chamberH * 0.5;
    const faceOff = chamberSize * 0.5 + 0.12;
    this.clockFaces.push(
      { x: cx, y: dialY, z: cz + faceOff, size: dialSize, yaw: 0 },
      { x: cx, y: dialY, z: cz - faceOff, size: dialSize, yaw: Math.PI },
      { x: cx + faceOff, y: dialY, z: cz, size: dialSize, yaw: Math.PI / 2 },
      { x: cx - faceOff, y: dialY, z: cz, size: dialSize, yaw: -Math.PI / 2 },
    );

    // 4 Corner Gothic pinnacles / spirelets framing the roof base
    const pinOff = chamberSize * 0.46;
    const pinW = chamberSize * 0.14;
    const pinTop = chamberTop + 4.4 * hs;
    for (const [sx, sz] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ] as const) {
      const px = cx + sx * pinOff;
      const pz = cz + sz * pinOff;
      const pr: Rect = { x0: px - pinW * 0.5, x1: px + pinW * 0.5, z0: pz - pinW * 0.5, z1: pz + pinW * 0.5 };
      this.plain(pr, collarTop, pinTop, stoneTrim);
      this.pyramid(pr, pinTop, pinTop + 3.6 * hs, slateRoof);
    }

    // 5. Lower steeply-pitched dark-slate pyramid skirt -> open Belfry Lantern -> upper Gothic Spire
    const lowerRoofTop = chamberTop + 7.2 * hs;
    const belfrySize = chamberSize * 0.64;
    const belfryRect: Rect = {
      x0: cx - belfrySize * 0.5,
      x1: cx + belfrySize * 0.5,
      z0: cz - belfrySize * 0.5,
      z1: cz + belfrySize * 0.5,
    };
    this.pyramid(expand(chamberRect, 0.15), chamberTop, lowerRoofTop + 4.5 * hs, slateRoof);
    const belfryTop = lowerRoofTop + 6.4 * hs;
    this.plain(belfryRect, lowerRoofTop, belfryTop, darkIron);
    this.pushSign(
      cx,
      lowerRoofTop + (belfryTop - lowerRoofTop) * 0.52,
      cz,
      belfrySize * 0.72,
      (belfryTop - lowerRoofTop) * 0.48,
      belfrySize * 0.72,
      new Color('#ffd978'),
      cx,
      cz,
      true,
    );
    const bpW = belfrySize * 0.16;
    for (const [sx, sz] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ] as const) {
      const px = cx + sx * (belfrySize * 0.46);
      const pz = cz + sz * (belfrySize * 0.46);
      this.plain({ x0: px - bpW * 0.5, x1: px + bpW * 0.5, z0: pz - bpW * 0.5, z1: pz + bpW * 0.5 }, lowerRoofTop, belfryTop + 0.5, stoneTrim);
    }
    this.plain(expand(belfryRect, 0.3), belfryTop - 0.35, belfryTop + 0.25, goldTrim);

    // Tall iconic steeply-pitched Gothic needle spire + gilded cresting + finial
    const spireTop = belfryTop + 17.5 * hs;
    this.pyramid(expand(belfryRect, 0.2), belfryTop, spireTop, slateRoof);
    this.plainCylinder(cx, cz, 0.38, spireTop - 1.2, spireTop + 2.8 * hs, goldTrim);
    this.plainCylinder(cx, cz, 0.65, spireTop + 0.6 * hs, spireTop + 1.4 * hs, goldTrim);
    this.plainCylinder(cx, cz, 0.12, spireTop + 2.8 * hs, spireTop + 6.5 * hs, goldTrim);
    this.beacons.push({ x: cx, y: spireTop + 6.7 * hs, z: cz });

    return footprint;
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

/** Lay out parcels and generate DTLA-inspired buildings for every block (with exactly 1 Big Ben clock tower). */
export function generateBuildings(layout: CityLayout, terrain: TerrainField, rng: RNG, heightScale: number): BuildingData {
  const writer = new BuildingWriter(terrain, heightScale);
  const footprints: Rect[][] = layout.blocks.map(() => []);
  const sw = layout.sidewalk;

  // Pick exactly one prominent downtown block for the Big Ben clock tower (min 1, max 1).
  let bigBenBlockIndex = -1;
  let bestBigBenScore = -Infinity;
  for (const block of layout.blocks) {
    if (block.kind === 'park') continue;
    const distFromCenter = Math.hypot(block.cx, block.cz) / Math.max(1, layout.half);
    const plazaBonus = block.kind === 'plaza' ? 1.5 : 0;
    const score = plazaBonus + block.density * 1.4 - distFromCenter * 0.9;
    if (score > bestBigBenScore) {
      bestBigBenScore = score;
      bigBenBlockIndex = block.index;
    }
  }

  for (const block of layout.blocks) {
    if (block.kind === 'park') continue;
    const lot: Rect = { x0: block.x0 + sw + 0.4, z0: block.z0 + sw + 0.4, x1: block.x1 - sw - 0.4, z1: block.z1 - sw - 0.4 };
    if (block.index === bigBenBlockIndex) {
      // Dedicated civic square framing the sole Big Ben clock tower.
      const lw = lot.x1 - lot.x0;
      const ld = lot.z1 - lot.z0;
      const cx = lot.x0 + lw * 0.5;
      const cz = lot.z0 + ld * 0.5;
      const span = Math.min(15.5, Math.min(lw, ld) * 0.58);
      const towerLot: Rect = { x0: cx - span * 0.5, x1: cx + span * 0.5, z0: cz - span * 0.5, z1: cz + span * 0.5 };
      footprints[block.index].push(writer.bigBenClockTower(towerLot, rng));
      continue;
    }
    if (block.kind === 'plaza') {
      // Signature DTLA tower set back on a public plaza.
      const lw = lot.x1 - lot.x0;
      const ld = lot.z1 - lot.z0;
      const tw = lw * rng.range(0.42, 0.58);
      const td = ld * rng.range(0.42, 0.58);
      const cx = lot.x0 + lw / 2 + rng.range(-0.08, 0.08) * lw;
      const cz = lot.z0 + ld / 2 + rng.range(-0.08, 0.08) * ld;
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
    cylinders: writer.cylinders,
    pyramids: writer.pyramids,
    wedges: writer.wedges,
    helipads: writer.helipads,
    tanks: writer.tanks,
    beacons: writer.beacons,
    signs: writer.signs,
    billboards: writer.billboards,
    clockFaces: writer.clockFaces,
    footprints,
    buildingCount: writer.count,
  };
}
