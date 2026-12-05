import {
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  ClampToEdgeWrapping,
  CylinderGeometry,
  Float32BufferAttribute,
  SRGBColorSpace,
  Texture,
  TextureLoader,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

import sedanUvUrl from '../assets/textures/vehicles/sedan-uv.png';
import taxiUvUrl from '../assets/textures/vehicles/taxi-uv.png';
import suvUvUrl from '../assets/textures/vehicles/suv-uv.png';
import pickupUvUrl from '../assets/textures/vehicles/pickup-uv.png';
import vanUvUrl from '../assets/textures/vehicles/van-uv.png';
import busUvUrl from '../assets/textures/vehicles/bus-uv.png';
import policeUvUrl from '../assets/textures/vehicles/police-uv.png';
import pizzaUvUrl from '../assets/textures/vehicles/pizza-uv.png';
import wheelUvUrl from '../assets/textures/vehicles/wheel-uv.png';

/*
 * GTA 3 / PS2-style simplified low-poly vehicle models:
 *   +Z forward, +Y up, ground contact at y = 0, centered on X = 0 and Z = 0.
 *
 * Each archetype is ONE single lofted low-poly body shell (~120-160 tris) with
 * exact 4-quadrant UV wrap coordinates (Side, Top, Front, Rear) + ONE low-poly
 * 12-sided UV-mapped rotating wheel cylinder (~48 tris) + minimal emissive overlays
 * for glowing headlights, taillights, taxi/pizza signs, and police lightbars.
 */

export type VehicleKind = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface VehicleModelBundle {
  body: BufferGeometry;
  headlights: BufferGeometry;
  taillights: BufferGeometry;
  sign?: BufferGeometry;
  lightbarRed?: BufferGeometry;
  lightbarBlue?: BufferGeometry;
  wheel: BufferGeometry;
  wheelDual?: BufferGeometry;
  wheelRadius: number;
  wheelWidth: number;
  halfTrack: number;
  axleZs: [number, number];
  dualRear: boolean;
}

export interface VehicleTextureSet {
  wraps: Texture[];
  wheel: Texture;
}

const WRAP_URLS: string[] = [
  sedanUvUrl,
  taxiUvUrl,
  suvUvUrl,
  pickupUvUrl,
  vanUvUrl,
  busUvUrl,
  policeUvUrl,
  pizzaUvUrl,
];

let cachedTextures: VehicleTextureSet | null = null;

/** Load (and cache) the 8 GTA 3-style vehicle UV wrap PNGs plus the shared rotating wheel texture. */
export function getVehicleTextures(): VehicleTextureSet {
  if (cachedTextures) return cachedTextures;
  const loader = new TextureLoader();
  const load = (url: string): Texture => {
    const tex = loader.load(url);
    tex.colorSpace = SRGBColorSpace;
    tex.wrapS = ClampToEdgeWrapping;
    tex.wrapT = ClampToEdgeWrapping;
    tex.premultiplyAlpha = false;
    tex.anisotropy = 4;
    return tex;
  };
  cachedTextures = {
    wraps: WRAP_URLS.map(load),
    wheel: load(wheelUvUrl),
  };
  return cachedTextures;
}

interface CrossSection {
  /** Longitudinal position from rear (-L/2) to front (+L/2). */
  z: number;
  /** Lower sill / bumper bottom Y. */
  yBot: number;
  /** Beltline / fender / hood edge Y. */
  yBelt: number;
  /** Roof / upper deck Y (equals yBelt outside cabin). */
  yTop: number;
  /** Half-width at sill. */
  wBot: number;
  /** Half-width at beltline. */
  wBelt: number;
  /** Half-width at roof / top edge. */
  wTop: number;
}

type V3 = [number, number, number];
type V2 = [number, number];

/**
 * Build a single low-poly lofted automotive shell with exact 4-quadrant UV mapping:
 *   Top-Left     (u: 0.02..0.48, v: 0.52..0.98) -> Side Profile (rear -> front, bottom -> roof)
 *   Bottom-Left  (u: 0.02..0.48, v: 0.02..0.48) -> Top Plan     (rear -> front, left -> right)
 *   Top-Right    (u: 0.52..0.98, v: 0.52..0.98) -> Front Fascia (left -> right, bottom -> front belt)
 *   Bottom-Right (u: 0.52..0.98, v: 0.02..0.48) -> Rear Fascia  (left -> right, bottom -> rear belt)
 */
function buildLoftedBody(sections: CrossSection[], W: number, L: number): BufferGeometry {
  const pos: number[] = [];
  const uvs: number[] = [];

  const zMin = -L * 0.5;
  const zSpan = Math.max(0.01, L);
  const xHalf = Math.max(0.01, W * 0.5);

  let yMin = Infinity;
  let yMax = -Infinity;
  for (const s of sections) {
    if (s.yBot < yMin) yMin = s.yBot;
    if (s.yTop > yMax) yMax = s.yTop;
  }
  const ySpan = Math.max(0.01, yMax - yMin);
  const first = sections[0];
  const last = sections[sections.length - 1];
  const yRearSpan = Math.max(0.01, first.yBelt - first.yBot);
  const yFrontSpan = Math.max(0.01, last.yBelt - last.yBot);

  const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

  const uvSide = (v: V3): V2 => [
    0.02 + 0.46 * clamp01((v[2] - zMin) / zSpan),
    0.52 + 0.46 * clamp01((v[1] - yMin) / ySpan),
  ];
  const uvTop = (v: V3): V2 => [
    0.02 + 0.46 * clamp01((v[2] - zMin) / zSpan),
    0.02 + 0.46 * clamp01((v[0] + xHalf) / (2 * xHalf)),
  ];
  const uvFront = (v: V3): V2 => [
    0.52 + 0.46 * clamp01((v[0] + xHalf) / (2 * xHalf)),
    0.52 + 0.46 * clamp01((v[1] - last.yBot) / yFrontSpan),
  ];
  const uvRear = (v: V3): V2 => [
    0.52 + 0.46 * clamp01((v[0] + xHalf) / (2 * xHalf)),
    0.02 + 0.46 * clamp01((v[1] - first.yBot) / yRearSpan),
  ];
  const uvUnder = (): V2 => [0.05, 0.53];

  const pushQuad = (a: V3, b: V3, c: V3, d: V3, uvFn: (v: V3) => V2) => {
    const ua = uvFn(a);
    const ub = uvFn(b);
    const uc = uvFn(c);
    const ud = uvFn(d);
    pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    uvs.push(...ua, ...ub, ...uc, ...ua, ...uc, ...ud);
  };

  const ring = (s: CrossSection): [V3, V3, V3, V3, V3, V3] => [
    [-s.wBot, s.yBot, s.z], // 0: bottom-left (-X)
    [-s.wBelt, s.yBelt, s.z], // 1: belt-left (-X)
    [-s.wTop, s.yTop, s.z], // 2: top-left (-X)
    [s.wTop, s.yTop, s.z], // 3: top-right (+X)
    [s.wBelt, s.yBelt, s.z], // 4: belt-right (+X)
    [s.wBot, s.yBot, s.z], // 5: bottom-right (+X)
  ];

  const rings = sections.map(ring);

  for (let i = 0; i < rings.length - 1; i++) {
    const r0 = rings[i];
    const r1 = rings[i + 1];
    // Outward CCW winding verified for +Z forward, +Y up, +X right:
    // Left lower (-X outward)
    pushQuad(r0[0], r1[0], r1[1], r0[1], uvSide);
    // Left upper cabin (-X outward, only when above beltline)
    if (sections[i].yTop > sections[i].yBelt + 0.01 || sections[i + 1].yTop > sections[i + 1].yBelt + 0.01) {
      pushQuad(r0[1], r1[1], r1[2], r0[2], uvSide);
    }
    // Top surface (+Y outward: hood, windshield, roof, rear glass, trunk)
    pushQuad(r0[2], r1[2], r1[3], r0[3], uvTop);
    // Right upper cabin (+X outward)
    if (sections[i].yTop > sections[i].yBelt + 0.01 || sections[i + 1].yTop > sections[i + 1].yBelt + 0.01) {
      pushQuad(r0[3], r1[3], r1[4], r0[4], uvSide);
    }
    // Right lower (+X outward)
    pushQuad(r0[4], r1[4], r1[5], r0[5], uvSide);
    // Flat dark underside (-Y outward)
    pushQuad(r0[5], r1[5], r1[0], r0[0], uvUnder);
  }

  // Rear fascia cap (-Z outward)
  const rFirst = rings[0];
  pushQuad(rFirst[0], rFirst[1], rFirst[4], rFirst[5], uvRear);
  if (first.yTop > first.yBelt + 0.01) {
    pushQuad(rFirst[1], rFirst[2], rFirst[3], rFirst[4], uvTop);
  }

  // Front fascia cap (+Z outward)
  const rLast = rings[rings.length - 1];
  pushQuad(rLast[5], rLast[4], rLast[1], rLast[0], uvFront);
  if (last.yTop > last.yBelt + 0.01) {
    pushQuad(rLast[4], rLast[3], rLast[2], rLast[1], uvTop);
  }

  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Single low-poly 12-sided UV-mapped wheel cylinder (~48 tris).
 * End caps map directly to the circular GTA 3 alloy rim + tire sidewall in wheel-uv.png;
 * tread barrel maps to the matte dark rubber outer border.
 */
function buildUVWheelGeometry(radius: number, width: number, dual = false): BufferGeometry {
  const makeSingle = (xOffset: number): BufferGeometry => {
    const raw = new CylinderGeometry(radius, radius, width, 12, 1, false);
    raw.rotateZ(Math.PI / 2);
    const geo = raw.toNonIndexed();
    raw.dispose();
    geo.computeVertexNormals();

    const p = geo.getAttribute('position');
    const n = geo.getAttribute('normal');
    const uvAttr = geo.getAttribute('uv');
    for (let i = 0; i < p.count; i++) {
      const nx = Math.abs(n.getX(i));
      if (nx > 0.7) {
        // Circular rim + sidewall end cap
        const u = 0.5 + (p.getZ(i) / radius) * 0.49;
        const v = 0.5 + (p.getY(i) / radius) * 0.49;
        uvAttr.setXY(i, u, v);
      } else {
        // Matte dark rubber tread barrel
        uvAttr.setXY(i, 0.04, 0.5);
      }
    }
    uvAttr.needsUpdate = true;
    if (xOffset !== 0) geo.translate(xOffset, 0, 0);
    return geo;
  };

  if (!dual) return makeSingle(0);
  const inner = makeSingle(-width * 0.56);
  const outer = makeSingle(width * 0.02);
  const merged = mergeGeometries([inner, outer]) as BufferGeometry;
  inner.dispose();
  outer.dispose();
  return merged;
}

function mergeLights(boxes: [number, number, number, number, number, number][]): BufferGeometry {
  const list = boxes.map(([w, h, d, x, y, z]) => new BoxGeometry(w, h, d).translate(x, y, z));
  const merged = mergeGeometries(list) as BufferGeometry;
  list.forEach((g) => g.dispose());
  return merged;
}

/** Helper for building standard front/rear light overlays flush with the nose & tail caps. */
function makeStandardLights(W: number, L: number, frontY: number, rearY: number): {
  headlights: BufferGeometry;
  taillights: BufferGeometry;
} {
  const lx = W * 0.35;
  const lw = W * 0.19;
  return {
    headlights: mergeLights([
      [lw, 0.14, 0.04, -lx, frontY, L * 0.5 + 0.015],
      [lw, 0.14, 0.04, lx, frontY, L * 0.5 + 0.015],
    ]),
    taillights: mergeLights([
      [lw * 1.12, 0.14, 0.04, -lx, rearY, -L * 0.5 - 0.015],
      [lw * 1.12, 0.14, 0.04, lx, rearY, -L * 0.5 - 0.015],
    ]),
  };
}

/* ---------------------------------------------------------- 0: Sedan (4.66m) */

function buildSedan(): VehicleModelBundle {
  const W = 1.84;
  const L = 4.66;
  const hw = W * 0.5;
  const sections: CrossSection[] = [
    { z: -2.33, yBot: 0.30, yBelt: 0.90, yTop: 0.90, wBot: hw * 0.90, wBelt: hw * 0.95, wTop: hw * 0.92 },
    { z: -1.80, yBot: 0.25, yBelt: 0.94, yTop: 0.94, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.96 },
    { z: -1.10, yBot: 0.25, yBelt: 0.95, yTop: 1.44, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.78 },
    { z: 0.36, yBot: 0.25, yBelt: 0.95, yTop: 1.44, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.78 },
    { z: 1.05, yBot: 0.25, yBelt: 0.93, yTop: 0.93, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.95 },
    { z: 2.05, yBot: 0.26, yBelt: 0.84, yTop: 0.84, wBot: hw * 0.94, wBelt: hw * 0.96, wTop: hw * 0.91 },
    { z: 2.33, yBot: 0.30, yBelt: 0.76, yTop: 0.76, wBot: hw * 0.88, wBelt: hw * 0.92, wTop: hw * 0.88 },
  ];
  const wheelR = 0.33;
  const wheelW = 0.22;
  const lights = makeStandardLights(W, L, 0.58, 0.68);
  return {
    body: buildLoftedBody(sections, W, L),
    ...lights,
    wheel: buildUVWheelGeometry(wheelR, wheelW),
    wheelRadius: wheelR,
    wheelWidth: wheelW,
    halfTrack: 0.83,
    axleZs: [-1.38, 1.38],
    dualRear: false,
  };
}

/* ---------------------------------------------------------- 1: Taxi (4.72m) */

function buildTaxi(): VehicleModelBundle {
  const W = 1.86;
  const L = 4.72;
  const hw = W * 0.5;
  const sections: CrossSection[] = [
    { z: -2.36, yBot: 0.30, yBelt: 0.92, yTop: 0.92, wBot: hw * 0.90, wBelt: hw * 0.95, wTop: hw * 0.92 },
    { z: -1.80, yBot: 0.25, yBelt: 0.96, yTop: 0.96, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.96 },
    { z: -1.12, yBot: 0.25, yBelt: 0.96, yTop: 1.48, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.79 },
    { z: 0.38, yBot: 0.25, yBelt: 0.96, yTop: 1.48, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.79 },
    { z: 1.06, yBot: 0.25, yBelt: 0.94, yTop: 0.94, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.95 },
    { z: 2.08, yBot: 0.26, yBelt: 0.86, yTop: 0.86, wBot: hw * 0.94, wBelt: hw * 0.96, wTop: hw * 0.91 },
    { z: 2.36, yBot: 0.30, yBelt: 0.78, yTop: 0.78, wBot: hw * 0.88, wBelt: hw * 0.92, wTop: hw * 0.88 },
  ];
  const wheelR = 0.34;
  const wheelW = 0.22;
  const lights = makeStandardLights(W, L, 0.60, 0.70);
  return {
    body: buildLoftedBody(sections, W, L),
    ...lights,
    sign: new BoxGeometry(0.56, 0.16, 0.22).translate(0, 1.56, -0.18),
    wheel: buildUVWheelGeometry(wheelR, wheelW),
    wheelRadius: wheelR,
    wheelWidth: wheelW,
    halfTrack: 0.84,
    axleZs: [-1.40, 1.40],
    dualRear: false,
  };
}

/* ---------------------------------------------------------- 2: SUV (4.84m) */

function buildSUV(): VehicleModelBundle {
  const W = 1.98;
  const L = 4.84;
  const hw = W * 0.5;
  const sections: CrossSection[] = [
    { z: -2.42, yBot: 0.36, yBelt: 1.04, yTop: 1.62, wBot: hw * 0.92, wBelt: hw * 0.97, wTop: hw * 0.84 },
    { z: -2.18, yBot: 0.32, yBelt: 1.06, yTop: 1.74, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.84 },
    { z: 0.56, yBot: 0.32, yBelt: 1.06, yTop: 1.74, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.84 },
    { z: 1.18, yBot: 0.32, yBelt: 1.05, yTop: 1.05, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.95 },
    { z: 2.15, yBot: 0.33, yBelt: 1.00, yTop: 1.00, wBot: hw * 0.94, wBelt: hw * 0.97, wTop: hw * 0.92 },
    { z: 2.42, yBot: 0.36, yBelt: 0.92, yTop: 0.92, wBot: hw * 0.90, wBelt: hw * 0.94, wTop: hw * 0.89 },
  ];
  const wheelR = 0.39;
  const wheelW = 0.25;
  const lights = makeStandardLights(W, L, 0.72, 0.82);
  return {
    body: buildLoftedBody(sections, W, L),
    ...lights,
    wheel: buildUVWheelGeometry(wheelR, wheelW),
    wheelRadius: wheelR,
    wheelWidth: wheelW,
    halfTrack: 0.88,
    axleZs: [-1.44, 1.44],
    dualRear: false,
  };
}

/* ---------------------------------------------------------- 3: Pickup (5.52m) */

function buildPickup(): VehicleModelBundle {
  const W = 2.02;
  const L = 5.52;
  const hw = W * 0.5;
  const sections: CrossSection[] = [
    { z: -2.76, yBot: 0.38, yBelt: 1.12, yTop: 1.12, wBot: hw * 0.92, wBelt: hw * 0.97, wTop: hw * 0.95 },
    { z: -0.58, yBot: 0.35, yBelt: 1.12, yTop: 1.12, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.96 },
    { z: -0.44, yBot: 0.35, yBelt: 1.12, yTop: 1.84, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.83 },
    { z: 0.72, yBot: 0.35, yBelt: 1.12, yTop: 1.84, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.83 },
    { z: 1.32, yBot: 0.35, yBelt: 1.12, yTop: 1.12, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.96 },
    { z: 2.48, yBot: 0.36, yBelt: 1.08, yTop: 1.08, wBot: hw * 0.94, wBelt: hw * 0.97, wTop: hw * 0.93 },
    { z: 2.76, yBot: 0.40, yBelt: 1.00, yTop: 1.00, wBot: hw * 0.90, wBelt: hw * 0.94, wTop: hw * 0.90 },
  ];
  const wheelR = 0.42;
  const wheelW = 0.26;
  const lights = makeStandardLights(W, L, 0.78, 0.84);
  return {
    body: buildLoftedBody(sections, W, L),
    ...lights,
    wheel: buildUVWheelGeometry(wheelR, wheelW),
    wheelRadius: wheelR,
    wheelWidth: wheelW,
    halfTrack: 0.89,
    axleZs: [-1.66, 1.72],
    dualRear: false,
  };
}

/* ---------------------------------------------------------- 4: Delivery Van (5.48m) */

function buildVan(): VehicleModelBundle {
  const W = 2.08;
  const L = 5.48;
  const hw = W * 0.5;
  const sections: CrossSection[] = [
    { z: -2.74, yBot: 0.36, yBelt: 1.24, yTop: 2.34, wBot: hw * 0.94, wBelt: hw * 0.98, wTop: hw * 0.90 },
    { z: -2.55, yBot: 0.34, yBelt: 1.24, yTop: 2.40, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.90 },
    { z: 1.35, yBot: 0.34, yBelt: 1.24, yTop: 2.40, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.88 },
    { z: 2.10, yBot: 0.34, yBelt: 1.22, yTop: 1.22, wBot: hw * 0.96, wBelt: hw * 0.98, wTop: hw * 0.93 },
    { z: 2.74, yBot: 0.36, yBelt: 1.08, yTop: 1.08, wBot: hw * 0.90, wBelt: hw * 0.94, wTop: hw * 0.88 },
  ];
  const wheelR = 0.38;
  const wheelW = 0.24;
  const lights = makeStandardLights(W, L, 0.80, 0.88);
  return {
    body: buildLoftedBody(sections, W, L),
    ...lights,
    wheel: buildUVWheelGeometry(wheelR, wheelW),
    wheelRadius: wheelR,
    wheelWidth: wheelW,
    halfTrack: 0.92,
    axleZs: [-1.64, 1.64],
    dualRear: false,
  };
}

/* ---------------------------------------------------------- 5: City Bus (11.4m) */

function buildBus(): VehicleModelBundle {
  const W = 2.55;
  const L = 11.4;
  const hw = W * 0.5;
  const sections: CrossSection[] = [
    { z: -5.70, yBot: 0.42, yBelt: 1.48, yTop: 3.04, wBot: hw * 0.96, wBelt: hw * 0.98, wTop: hw * 0.94 },
    { z: -5.45, yBot: 0.40, yBelt: 1.48, yTop: 3.12, wBot: hw * 0.98, wBelt: hw, wTop: hw * 0.95 },
    { z: 5.10, yBot: 0.40, yBelt: 1.48, yTop: 3.12, wBot: hw * 0.98, wBelt: hw, wTop: hw * 0.95 },
    { z: 5.55, yBot: 0.40, yBelt: 1.46, yTop: 2.98, wBot: hw * 0.96, wBelt: hw * 0.98, wTop: hw * 0.92 },
    { z: 5.70, yBot: 0.42, yBelt: 1.42, yTop: 2.86, wBot: hw * 0.94, wBelt: hw * 0.96, wTop: hw * 0.90 },
  ];
  const wheelR = 0.50;
  const wheelW = 0.28;
  const lights = makeStandardLights(W, L, 0.96, 1.06);
  return {
    body: buildLoftedBody(sections, W, L),
    ...lights,
    wheel: buildUVWheelGeometry(wheelR, wheelW, false),
    wheelDual: buildUVWheelGeometry(wheelR, wheelW, true),
    wheelRadius: wheelR,
    wheelWidth: wheelW,
    halfTrack: 1.14,
    axleZs: [-3.20, 3.65],
    dualRear: true,
  };
}

/* ---------------------------------------------------------- 6: Police Cruiser (4.78m) */

function buildPolice(): VehicleModelBundle {
  const W = 1.88;
  const L = 4.78;
  const hw = W * 0.5;
  const sections: CrossSection[] = [
    { z: -2.39, yBot: 0.30, yBelt: 0.92, yTop: 0.92, wBot: hw * 0.90, wBelt: hw * 0.95, wTop: hw * 0.92 },
    { z: -1.82, yBot: 0.25, yBelt: 0.96, yTop: 0.96, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.96 },
    { z: -1.14, yBot: 0.25, yBelt: 0.96, yTop: 1.48, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.79 },
    { z: 0.38, yBot: 0.25, yBelt: 0.96, yTop: 1.48, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.79 },
    { z: 1.08, yBot: 0.25, yBelt: 0.94, yTop: 0.94, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.95 },
    { z: 2.12, yBot: 0.26, yBelt: 0.86, yTop: 0.86, wBot: hw * 0.94, wBelt: hw * 0.96, wTop: hw * 0.91 },
    { z: 2.39, yBot: 0.30, yBelt: 0.78, yTop: 0.78, wBot: hw * 0.88, wBelt: hw * 0.92, wTop: hw * 0.88 },
  ];
  const wheelR = 0.34;
  const wheelW = 0.23;
  const lights = makeStandardLights(W, L, 0.60, 0.70);
  return {
    body: buildLoftedBody(sections, W, L),
    ...lights,
    lightbarRed: new BoxGeometry(0.46, 0.11, 0.22).translate(-0.26, 1.54, -0.18),
    lightbarBlue: new BoxGeometry(0.46, 0.11, 0.22).translate(0.26, 1.54, -0.18),
    wheel: buildUVWheelGeometry(wheelR, wheelW),
    wheelRadius: wheelR,
    wheelWidth: wheelW,
    halfTrack: 0.85,
    axleZs: [-1.42, 1.42],
    dualRear: false,
  };
}

/* ---------------------------------------------------------- 7: Pizza Delivery (4.28m) */

function buildPizzaCar(): VehicleModelBundle {
  const W = 1.78;
  const L = 4.28;
  const hw = W * 0.5;
  const sections: CrossSection[] = [
    { z: -2.14, yBot: 0.28, yBelt: 0.90, yTop: 1.32, wBot: hw * 0.90, wBelt: hw * 0.95, wTop: hw * 0.82 },
    { z: -1.78, yBot: 0.24, yBelt: 0.92, yTop: 1.48, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.80 },
    { z: 0.34, yBot: 0.24, yBelt: 0.92, yTop: 1.48, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.80 },
    { z: 0.98, yBot: 0.24, yBelt: 0.90, yTop: 0.90, wBot: hw * 0.96, wBelt: hw, wTop: hw * 0.95 },
    { z: 1.90, yBot: 0.25, yBelt: 0.82, yTop: 0.82, wBot: hw * 0.94, wBelt: hw * 0.96, wTop: hw * 0.91 },
    { z: 2.14, yBot: 0.28, yBelt: 0.74, yTop: 0.74, wBot: hw * 0.88, wBelt: hw * 0.92, wTop: hw * 0.88 },
  ];
  const wheelR = 0.32;
  const wheelW = 0.20;
  const lights = makeStandardLights(W, L, 0.56, 0.68);
  return {
    body: buildLoftedBody(sections, W, L),
    ...lights,
    sign: new BoxGeometry(0.58, 0.22, 0.32).translate(0, 1.59, -0.22),
    wheel: buildUVWheelGeometry(wheelR, wheelW),
    wheelRadius: wheelR,
    wheelWidth: wheelW,
    halfTrack: 0.80,
    axleZs: [-1.28, 1.28],
    dualRear: false,
  };
}

export function createVehicleBundles(): VehicleModelBundle[] {
  return [
    buildSedan(),
    buildTaxi(),
    buildSUV(),
    buildPickup(),
    buildVan(),
    buildBus(),
    buildPolice(),
    buildPizzaCar(),
  ];
}

/** Smooth C1 Hermite interpolation for analytical light falloff. */
function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Realistic dual-lamp feathered headlight pool texture with zero hard cutoffs on any border. */
export function createBeamTexture(): CanvasTexture {
  const w = 256;
  const h = 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d') as CanvasRenderingContext2D;
  const img = ctx.createImageData(w, h);
  const data = img.data;

  for (let py = 0; py < h; py++) {
    // t = 0 near bumper (-Z), t = 1 far down the road (+Z)
    const t = (py + 0.5) / h;
    const d = Math.max(0, t - 0.06);
    const nearFade = smoothstep(0.02, 0.20, t);

    // Asymmetric dual headlight beams: right/curbside (-X) projects slightly wider & farther
    const cxCurb = -0.095 - d * 0.11;
    const cxDriver = 0.095 + d * 0.07;
    const sigmaX = 0.068 + d * 0.22;
    const sigmaInv = 1 / sigmaX;
    const haloSigmaInv = 1 / (0.16 + d * 0.28);

    // Cubic-power longitudinal decay + gentle far feather so intensity vanishes smoothly well before t = 1
    const tailFade = smoothstep(1.0, 0.52, t);
    const longFadeCurb = Math.pow(Math.max(0, 1 - Math.max(0, t - 0.06) / 0.88), 2.8) * tailFade;
    const longFadeDriver = Math.pow(Math.max(0, 1 - Math.max(0, t - 0.06) / 0.78), 2.8) * tailFade;
    const haloLong = Math.pow(Math.max(0, 1 - t / 0.88), 2.6) * smoothstep(0.03, 0.22, t) * tailFade;

    for (let px = 0; px < w; px++) {
      const u = (px + 0.5) / w;
      const x = (u - 0.5) * 2;
      const edgeX = smoothstep(0.0, 0.20, u) * smoothstep(1.0, 0.80, u);

      const dxCurb = (x - cxCurb) * sigmaInv;
      const dxDriver = (x - cxDriver) * sigmaInv;
      const gCurb = Math.exp(-0.5 * dxCurb * dxCurb) * longFadeCurb;
      const gDriver = Math.exp(-0.5 * dxDriver * dxDriver) * longFadeDriver;
      const hx = x * haloSigmaInv;
      const gHalo = 0.22 * Math.exp(-0.5 * hx * hx) * haloLong;

      const raw = nearFade * (gCurb + gDriver) + gHalo;
      // Apply perceptual gamma curve on alpha so linear-to-sRGB display never shows an outer cutoff ring
      const linearFade = (1 - Math.exp(-raw * 1.65)) * edgeX;
      const intensity = Math.pow(Math.max(0, linearFade), 1.45);

      const coreMix = Math.min(1, linearFade * 1.4);
      const r = 255;
      const g = Math.round(210 + (248 - 210) * coreMix);
      const b = Math.round(148 + (230 - 148) * coreMix);
      const a = Math.max(0, Math.min(255, Math.round(intensity * 255)));

      const idx = (py * w + px) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = a;
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new CanvasTexture(c);
  tex.wrapS = ClampToEdgeWrapping;
  tex.wrapT = ClampToEdgeWrapping;
  tex.colorSpace = SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}
