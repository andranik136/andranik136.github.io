import { BoxGeometry, BufferGeometry, CanvasTexture, ClampToEdgeWrapping, CylinderGeometry, ExtrudeGeometry, Shape, SRGBColorSpace, TorusGeometry } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mergeColored } from '../generator/geometry';

/*
 * True-scale (metric) procedural vehicle models:
 *   +Z forward, +Y up, ground contact at y = 0, centered on X = 0 and Z = 0.
 *
 * Every archetype carves real semicircular wheel-arch cutouts into its lower
 * body profile and narrows internal chassis cores strictly between tire tracks
 * so tires and 5-spoke alloys never clip body panels or cladding.
 */

export type VehicleKind = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface VehicleModelBundle {
  body: BufferGeometry;
  details: BufferGeometry;
  glass: BufferGeometry;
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

interface ColoredPart {
  geo: BufferGeometry;
  color: string;
}

const GLASS = '#11161f';
const TYRE = '#131417';
const WHEEL_WELL = '#0a0b0e';
const ALLOY = '#c5ccd4';
const HUB = '#7b838e';
const CHROME = '#d2d7de';
const TRIM = '#1b1d22';
const BUMPER_DARK = '#202329';
const PLATE = '#e2e5ea';
const BEDLINER = '#181a1e';
const BUS_ROOF = '#dfe2e6';
const HVAC = '#aeb4bc';

/**
 * Extrude a closed 2D longitudinal side profile (x = Z from rear to front, y = height)
 * centered across `width` along X.
 */
function extrudeSideProfile(
  points: [number, number][],
  width: number,
  bevelThickness = 0.04,
  bevelSize = 0.03,
): BufferGeometry {
  const innerW = Math.max(0.05, width - bevelThickness * 2);
  const shape = new Shape();
  shape.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) {
    shape.lineTo(points[i][0], points[i][1]);
  }
  shape.closePath();

  const geo = new ExtrudeGeometry(shape, {
    depth: innerW,
    bevelEnabled: bevelThickness > 0 && bevelSize > 0,
    bevelThickness,
    bevelSize,
    bevelSegments: 2,
    curveSegments: 1,
  });
  geo.translate(0, 0, -innerW / 2);
  geo.rotateY(-Math.PI / 2);
  return geo;
}

/**
 * Extrude a lower vehicle body from rear-to-front upper contour points and carve
 * semicircular wheel-arch cutouts along the bottom edge around each axle.
 */
function extrudeLowerBodyWithArches(
  upperPoints: [number, number][],
  bottomY: number,
  axleZs: number[],
  wheelRadius: number,
  width: number,
  bevelThickness = 0.04,
  bevelSize = 0.03,
): BufferGeometry {
  const archR = wheelRadius + 0.07 + bevelSize;
  const sortedAxles = [...axleZs].sort((a, b) => b - a);
  const pts: [number, number][] = [...upperPoints];

  for (const az of sortedAxles) {
    pts.push([az + archR, bottomY]);
    for (let k = 0; k <= 8; k++) {
      const ang = (k / 8) * Math.PI;
      const pz = az + Math.cos(ang) * archR;
      const py = Math.max(bottomY, wheelRadius + Math.sin(ang) * (archR * 0.92));
      pts.push([pz, py]);
    }
    pts.push([az - archR, bottomY]);
  }

  return extrudeSideProfile(pts, width, bevelThickness, bevelSize);
}

function buildWheelParts(x: number, y: number, z: number, radius: number, width: number, dual = false): ColoredPart[] {
  const parts: ColoredPart[] = [];
  const sign = x >= 0 ? 1 : -1;
  const offsets = dual ? [x - sign * (width * 0.56), x + sign * (width * 0.02)] : [x];
  for (const wx of offsets) {
    parts.push({
      geo: new CylinderGeometry(radius, radius, width, 18).rotateZ(Math.PI / 2).translate(wx, y, z),
      color: TYRE,
    });
  }
  const faceX = x + sign * (dual ? width * 0.52 : width * 0.5 + 0.008);
  parts.push(
    // Outer alloy rim lip (hollow torus so the dark dish & 5 spokes pop cleanly)
    {
      geo: new TorusGeometry(radius * 0.56, radius * 0.065, 8, 18).rotateY(Math.PI / 2).translate(faceX, y, z),
      color: ALLOY,
    },
    // Inner dark dish / brake rotor backing behind spokes
    {
      geo: new CylinderGeometry(radius * 0.54, radius * 0.54, 0.022, 14).rotateZ(Math.PI / 2).translate(faceX - sign * 0.01, y, z),
      color: '#16181d',
    },
    // Center hubcap
    {
      geo: new CylinderGeometry(radius * 0.21, radius * 0.21, 0.036, 10).rotateZ(Math.PI / 2).translate(faceX + sign * 0.006, y, z),
      color: HUB,
    },
  );
  // 5 radial alloy spokes
  for (let s = 0; s < 5; s++) {
    const a = (s * Math.PI * 2) / 5;
    parts.push({
      geo: new BoxGeometry(0.024, radius * 0.56, radius * 0.14)
        .rotateX(a)
        .translate(faceX + sign * 0.004, y + Math.cos(a) * radius * 0.28, z + Math.sin(a) * radius * 0.28),
      color: ALLOY,
    });
  }
  return parts;
}

function makeWheelLiner(x: number, y: number, z: number, radius: number, width: number, dual = false): ColoredPart {
  const sign = x >= 0 ? 1 : -1;
  const linerX = dual ? x - sign * (width * 0.88) : x - sign * (width * 0.56);
  return {
    geo: new CylinderGeometry(radius * 1.14, radius * 1.14, 0.05, 14).rotateZ(Math.PI / 2).translate(linerX, y + 0.02, z),
    color: WHEEL_WELL,
  };
}

function buildWheelGeometry(radius: number, width: number, dual = false): BufferGeometry {
  return mergeColored(buildWheelParts(0, 0, 0, radius, width, dual));
}

function makeAxles(
  halfTrack: number,
  axleZs: [number, number],
  radius: number,
  width: number,
  dualRear = false,
  includeStaticWheels = true,
): ColoredPart[] {
  const out: ColoredPart[] = [];
  axleZs.forEach((z, idx) => {
    const dual = dualRear && idx === 0;
    out.push(makeWheelLiner(-halfTrack, radius, z, radius, width, dual));
    out.push(makeWheelLiner(halfTrack, radius, z, radius, width, dual));
    if (includeStaticWheels) {
      out.push(...buildWheelParts(-halfTrack, radius, z, radius, width, dual));
      out.push(...buildWheelParts(halfTrack, radius, z, radius, width, dual));
    }
  });
  return out;
}

function makeMirrors(halfWidth: number, y: number, z: number, tall = false): ColoredPart[] {
  const mh = tall ? 0.24 : 0.10;
  const mw = tall ? 0.11 : 0.14;
  const md = tall ? 0.09 : 0.09;
  const out: ColoredPart[] = [];
  for (const s of [-1, 1]) {
    out.push(
      { geo: new BoxGeometry(0.08, 0.035, 0.04).translate(s * (halfWidth + 0.03), y - 0.01, z), color: TRIM },
      { geo: new BoxGeometry(mw, mh, md).translate(s * (halfWidth + 0.08), y + (tall ? 0.05 : 0.01), z - 0.01), color: TRIM },
    );
  }
  return out;
}

function makeDoorHandles(halfWidth: number, y: number, zs: number[]): ColoredPart[] {
  const out: ColoredPart[] = [];
  for (const z of zs) {
    for (const s of [-1, 1]) {
      out.push({
        geo: new BoxGeometry(0.025, 0.032, 0.16).translate(s * (halfWidth + 0.005), y, z),
        color: TRIM,
      });
    }
  }
  return out;
}

function makeSharkFin(y: number, z: number): ColoredPart {
  return {
    geo: new BoxGeometry(0.045, 0.075, 0.16).rotateX(-0.22).translate(0, y, z),
    color: TRIM,
  };
}

function makePlates(yFront: number, zFront: number, yRear: number, zRear: number): ColoredPart[] {
  return [
    { geo: new BoxGeometry(0.42, 0.11, 0.02).translate(0, yFront, zFront), color: PLATE },
    { geo: new BoxGeometry(0.42, 0.11, 0.02).translate(0, yRear, zRear), color: PLATE },
  ];
}

function mergeLights(boxes: [number, number, number, number, number, number][]): BufferGeometry {
  const list = boxes.map(([w, h, d, x, y, z]) => new BoxGeometry(w, h, d).translate(x, y, z));
  return mergeGeometries(list) as BufferGeometry;
}

const GLASS_BASE = '#4f7191';

/** Partition exterior trim parts from window glass geometry so glass receives its own sky-reflecting shader. */
function splitDetailsAndGlass(parts: ColoredPart[]): { details: BufferGeometry; glass: BufferGeometry } {
  const detailParts: ColoredPart[] = [];
  const glassParts: ColoredPart[] = [];
  for (const p of parts) {
    if (p.color === GLASS) glassParts.push({ geo: p.geo, color: GLASS_BASE });
    else detailParts.push(p);
  }
  return {
    details: mergeColored(detailParts),
    glass: glassParts.length ? mergeColored(glassParts) : new BoxGeometry(0, 0, 0),
  };
}

/* ---------------------------------------------------------- 0: Sedan (4.66m) */

function buildSedan(includeStaticWheels: boolean): VehicleModelBundle {
  const W = 1.84;
  const wheelR = 0.33;
  const wheelW = 0.22;
  const halfTrack = 0.79;
  const axles: [number, number] = [-1.38, 1.38];
  const body = mergeColored([
    {
      geo: extrudeLowerBodyWithArches(
        [
          [-2.24, 0.24],
          [-2.28, 0.88],
          [-1.56, 0.94],
          [0.92, 0.92],
          [2.16, 0.72],
          [2.29, 0.50],
          [2.26, 0.22],
        ],
        0.23,
        axles,
        wheelR,
        W - 0.02,
      ),
      color: '#ffffff',
    },
    {
      geo: extrudeSideProfile(
        [
          [-1.52, 0.90],
          [-0.96, 1.40],
          [0.34, 1.40],
          [0.94, 0.90],
        ],
        W * 0.82,
        0.035,
        0.025,
      ),
      color: '#ffffff',
    },
  ]);

  const { details, glass } = splitDetailsAndGlass([
    {
      geo: extrudeSideProfile(
        [
          [-1.34, 0.95],
          [-0.92, 1.33],
          [0.30, 1.33],
          [0.80, 0.95],
        ],
        W * 0.835,
        0.0,
        0.0,
      ),
      color: GLASS,
    },
    { geo: new BoxGeometry(W * 0.845, 0.36, 0.09).translate(0, 1.14, -0.18), color: TRIM },
    { geo: new BoxGeometry(W * 0.76, 0.03, 0.78).rotateX(0.68).translate(0, 1.17, 0.62), color: GLASS },
    { geo: new BoxGeometry(W * 0.74, 0.03, 0.72).rotateX(-0.67).translate(0, 1.17, -1.22), color: GLASS },
    // Narrow central underbody pan (strictly between tire tracks) + mid rocker sill
    { geo: new BoxGeometry(1.18, 0.08, 4.30).translate(0, 0.20, 0), color: TRIM },
    { geo: new BoxGeometry(W - 0.02, 0.06, 1.80).translate(0, 0.23, 0), color: TRIM },
    // Front grille + chrome accent + lower intake
    { geo: new BoxGeometry(0.92, 0.20, 0.04).translate(0, 0.53, 2.31), color: TRIM },
    { geo: new BoxGeometry(0.86, 0.035, 0.05).translate(0, 0.56, 2.315), color: CHROME },
    { geo: new BoxGeometry(1.16, 0.11, 0.04).translate(0, 0.30, 2.30), color: BUMPER_DARK },
    // Rear bumper lower diffuser + exhaust tips
    { geo: new BoxGeometry(1.66, 0.13, 0.05).translate(0, 0.28, -2.30), color: BUMPER_DARK },
    { geo: new CylinderGeometry(0.04, 0.04, 0.08, 8).rotateX(Math.PI / 2).translate(-0.56, 0.24, -2.33), color: CHROME },
    { geo: new CylinderGeometry(0.04, 0.04, 0.08, 8).rotateX(Math.PI / 2).translate(0.56, 0.24, -2.33), color: CHROME },
    makeSharkFin(1.45, -0.78),
    ...makeDoorHandles(W * 0.49, 0.84, [0.15, -0.72]),
    ...makeMirrors(W * 0.44, 0.96, 0.60),
    ...makePlates(0.36, 2.325, 0.54, -2.32),
    ...makeAxles(halfTrack, axles, wheelR, wheelW, false, includeStaticWheels),
  ]);

  const headlights = mergeLights([
    [0.32, 0.11, 0.05, -0.64, 0.60, 2.29],
    [0.32, 0.11, 0.05, 0.64, 0.60, 2.29],
  ]);

  const taillights = mergeLights([
    [0.40, 0.12, 0.05, -0.62, 0.74, -2.30],
    [0.40, 0.12, 0.05, 0.62, 0.74, -2.30],
    [0.24, 0.035, 0.04, 0, 0.95, -1.56],
  ]);

  return {
    body,
    details,
    glass,
    headlights,
    taillights,
    wheel: buildWheelGeometry(wheelR, wheelW, false),
    wheelRadius: wheelR,
    wheelWidth: wheelW,
    halfTrack,
    axleZs: axles,
    dualRear: false,
  };
}

/* ----------------------------------------------------------- 1: Taxi (4.72m) */

function buildTaxi(includeStaticWheels: boolean): VehicleModelBundle {
  const W = 1.86;
  const wheelR = 0.33;
  const wheelW = 0.22;
  const halfTrack = 0.80;
  const axles: [number, number] = [-1.40, 1.40];
  const body = mergeColored([
    {
      geo: extrudeLowerBodyWithArches(
        [
          [-2.27, 0.25],
          [-2.31, 0.92],
          [-1.58, 0.97],
          [0.94, 0.94],
          [2.19, 0.74],
          [2.32, 0.50],
          [2.28, 0.23],
        ],
        0.24,
        axles,
        wheelR,
        W - 0.02,
      ),
      color: '#ffffff',
    },
    {
      geo: extrudeSideProfile(
        [
          [-1.54, 0.92],
          [-0.98, 1.44],
          [0.36, 1.44],
          [0.96, 0.92],
        ],
        W * 0.83,
        0.035,
        0.025,
      ),
      color: '#ffffff',
    },
  ]);

  const { details, glass } = splitDetailsAndGlass([
    {
      geo: extrudeSideProfile(
        [
          [-1.36, 0.97],
          [-0.93, 1.37],
          [0.32, 1.37],
          [0.82, 0.97],
        ],
        W * 0.845,
        0.0,
        0.0,
      ),
      color: GLASS,
    },
    { geo: new BoxGeometry(W * 0.855, 0.37, 0.10).translate(0, 1.17, -0.18), color: TRIM },
    { geo: new BoxGeometry(W * 0.77, 0.03, 0.78).rotateX(0.68).translate(0, 1.20, 0.64), color: GLASS },
    { geo: new BoxGeometry(W * 0.75, 0.03, 0.72).rotateX(-0.67).translate(0, 1.20, -1.24), color: GLASS },
    // Checkered black/white taxi side stripe between wheel arches + narrow central underbody
    ...Array.from({ length: 12 }, (_, idx) => {
      const cz = -0.77 + idx * 0.14;
      const parts: ColoredPart[] = [];
      for (const s of [-1, 1]) {
        parts.push(
          { geo: new BoxGeometry(0.02, 0.06, 0.135).translate(s * (W * 0.495), 0.61, cz), color: idx % 2 === 0 ? '#121316' : '#f2f4f7' },
          { geo: new BoxGeometry(0.02, 0.06, 0.135).translate(s * (W * 0.495), 0.67, cz), color: idx % 2 === 0 ? '#f2f4f7' : '#121316' },
        );
      }
      return parts;
    }).flat(),
    { geo: new BoxGeometry(W + 0.01, 0.05, 1.84).translate(0, 0.51, 0), color: TRIM },
    { geo: new BoxGeometry(1.20, 0.08, 4.38).translate(0, 0.21, 0), color: TRIM },
    { geo: new BoxGeometry(0.96, 0.21, 0.04).translate(0, 0.54, 2.34), color: TRIM },
    { geo: new BoxGeometry(0.90, 0.04, 0.05).translate(0, 0.56, 2.345), color: CHROME },
    { geo: new BoxGeometry(1.70, 0.14, 0.05).translate(0, 0.29, -2.33), color: BUMPER_DARK },
    { geo: new BoxGeometry(0.56, 0.045, 0.22).translate(0, 1.485, -0.15), color: TRIM },
    ...makeDoorHandles(W * 0.49, 0.86, [0.16, -0.72]),
    ...makeMirrors(W * 0.44, 0.99, 0.62),
    ...makePlates(0.36, 2.355, 0.56, -2.35),
    ...makeAxles(halfTrack, axles, wheelR, wheelW, false, includeStaticWheels),
  ]);

  const headlights = mergeLights([
    [0.32, 0.11, 0.05, -0.65, 0.61, 2.32],
    [0.32, 0.11, 0.05, 0.65, 0.61, 2.32],
  ]);

  const taillights = mergeLights([
    [0.40, 0.13, 0.05, -0.63, 0.76, -2.33],
    [0.40, 0.13, 0.05, 0.63, 0.76, -2.33],
    [0.24, 0.035, 0.04, 0, 0.98, -1.58],
  ]);

  const sign = new BoxGeometry(0.48, 0.11, 0.16).translate(0, 1.56, -0.15);

  return {
    body,
    details,
    glass,
    headlights,
    taillights,
    sign,
    wheel: buildWheelGeometry(wheelR, wheelW, false),
    wheelRadius: wheelR,
    wheelWidth: wheelW,
    halfTrack,
    axleZs: axles,
    dualRear: false,
  };
}

/* ------------------------------------------------------------ 2: SUV (4.84m) */

function buildSUV(includeStaticWheels: boolean): VehicleModelBundle {
  const W = 1.98;
  const wheelR = 0.39;
  const wheelW = 0.25;
  const halfTrack = 0.84;
  const axles: [number, number] = [-1.43, 1.43];
  const body = mergeColored([
    {
      geo: extrudeLowerBodyWithArches(
        [
          [-2.31, 0.30],
          [-2.35, 1.06],
          [1.06, 1.04],
          [2.26, 0.92],
          [2.37, 0.62],
          [2.33, 0.30],
        ],
        0.30,
        axles,
        wheelR,
        W - 0.02,
        0.045,
        0.03,
      ),
      color: '#ffffff',
    },
    {
      geo: extrudeSideProfile(
        [
          [-2.16, 1.04],
          [-1.96, 1.69],
          [0.42, 1.69],
          [1.08, 1.02],
        ],
        W * 0.85,
        0.04,
        0.03,
      ),
      color: '#ffffff',
    },
    { geo: new BoxGeometry(W * 0.76, 0.06, 0.18).translate(0, 1.70, -2.06), color: '#ffffff' },
  ]);

  const { details, glass } = splitDetailsAndGlass([
    {
      geo: extrudeSideProfile(
        [
          [-1.98, 1.10],
          [-1.84, 1.59],
          [0.37, 1.59],
          [0.92, 1.10],
        ],
        W * 0.865,
        0.0,
        0.0,
      ),
      color: GLASS,
    },
    { geo: new BoxGeometry(W * 0.875, 0.48, 0.10).translate(0, 1.35, -0.15), color: TRIM },
    { geo: new BoxGeometry(W * 0.875, 0.48, 0.12).translate(0, 1.35, -1.25), color: TRIM },
    { geo: new BoxGeometry(W * 0.78, 0.03, 0.90).rotateX(0.75).translate(0, 1.38, 0.74), color: GLASS },
    { geo: new BoxGeometry(W * 0.76, 0.03, 0.58).rotateX(-0.30).translate(0, 1.39, -2.07), color: GLASS },
    // Narrow central underbody + mid-wheelbase rocker cladding (never overlaps wheel arches)
    { geo: new BoxGeometry(1.24, 0.10, 4.54).translate(0, 0.27, 0), color: BUMPER_DARK },
    { geo: new BoxGeometry(W + 0.01, 0.12, 1.82).translate(0, 0.31, 0), color: BUMPER_DARK },
    { geo: new BoxGeometry(1.16, 0.12, 0.05).translate(0, 0.33, 2.38), color: HVAC },
    { geo: new BoxGeometry(1.22, 0.12, 0.05).translate(0, 0.33, -2.37), color: HVAC },
    // Bold SUV grille
    { geo: new BoxGeometry(1.06, 0.28, 0.04).translate(0, 0.68, 2.38), color: TRIM },
    { geo: new BoxGeometry(1.00, 0.04, 0.05).translate(0, 0.72, 2.385), color: CHROME },
    // Twin roof rails
    { geo: new BoxGeometry(0.055, 0.055, 2.10).translate(-0.62, 1.74, -0.78), color: TRIM },
    { geo: new BoxGeometry(0.055, 0.055, 2.10).translate(0.62, 1.74, -0.78), color: TRIM },
    makeSharkFin(1.74, -1.68),
    ...makeDoorHandles(W * 0.49, 0.96, [0.20, -0.74]),
    ...makeMirrors(W * 0.45, 1.12, 0.72),
    ...makePlates(0.46, 2.40, 0.72, -2.39),
    ...makeAxles(halfTrack, axles, wheelR, wheelW, false, includeStaticWheels),
  ]);

  const headlights = mergeLights([
    [0.34, 0.12, 0.05, -0.70, 0.76, 2.36],
    [0.34, 0.12, 0.05, 0.70, 0.76, 2.36],
  ]);

  const taillights = mergeLights([
    [0.36, 0.18, 0.05, -0.72, 0.90, -2.37],
    [0.36, 0.18, 0.05, 0.72, 0.90, -2.37],
    [0.30, 0.04, 0.04, 0, 1.66, -2.14],
  ]);

  return {
    body,
    details,
    glass,
    headlights,
    taillights,
    wheel: buildWheelGeometry(wheelR, wheelW, false),
    wheelRadius: wheelR,
    wheelWidth: wheelW,
    halfTrack,
    axleZs: axles,
    dualRear: false,
  };
}

/* --------------------------------------------------- 3: Pickup Truck (5.52m) */

function buildPickup(includeStaticWheels: boolean): VehicleModelBundle {
  const W = 2.02;
  const wheelR = 0.42;
  const wheelW = 0.27;
  const halfTrack = 0.85;
  const axles: [number, number] = [-1.65, 1.72];
  const body = mergeColored([
    {
      geo: extrudeLowerBodyWithArches(
        [
          [-2.68, 0.34],
          [-2.71, 1.18],
          [1.22, 1.18],
          [2.56, 1.10],
          [2.70, 0.78],
          [2.67, 0.34],
        ],
        0.34,
        axles,
        wheelR,
        W - 0.02,
      ),
      color: '#ffffff',
    },
    {
      geo: extrudeSideProfile(
        [
          [-0.62, 1.16],
          [-0.54, 1.81],
          [0.72, 1.81],
          [1.24, 1.16],
        ],
        W * 0.87,
        0.035,
        0.025,
      ),
      color: '#ffffff',
    },
  ]);

  const { details, glass } = splitDetailsAndGlass([
    {
      geo: extrudeSideProfile(
        [
          [-0.50, 1.22],
          [-0.46, 1.71],
          [0.66, 1.71],
          [1.10, 1.22],
        ],
        W * 0.885,
        0.0,
        0.0,
      ),
      color: GLASS,
    },
    { geo: new BoxGeometry(W * 0.895, 0.46, 0.10).translate(0, 1.46, 0.18), color: TRIM },
    { geo: new BoxGeometry(W * 0.80, 0.03, 0.76).rotateX(0.66).translate(0, 1.50, 0.96), color: GLASS },
    { geo: new BoxGeometry(W * 0.76, 0.42, 0.04).translate(0, 1.47, -0.58), color: GLASS },
    { geo: new BoxGeometry(W - 0.34, 0.10, 1.88).translate(0, 1.17, -1.64), color: BEDLINER },
    { geo: new BoxGeometry(W - 0.18, 0.04, 1.94).translate(0, 1.22, -1.64), color: TRIM },
    // Heavy truck bumpers, mid-wheelbase side steps & narrow central frame rails
    { geo: new BoxGeometry(W + 0.04, 0.18, 0.12).translate(0, 0.42, 2.70), color: BUMPER_DARK },
    { geo: new BoxGeometry(W + 0.04, 0.18, 0.12).translate(0, 0.42, -2.69), color: BUMPER_DARK },
    { geo: new BoxGeometry(W + 0.06, 0.05, 1.95).translate(0, 0.34, 0.06), color: TRIM },
    { geo: new BoxGeometry(1.22, 0.12, 5.10).translate(0, 0.30, 0), color: TRIM },
    // Bold pickup grille with horizontal slats
    { geo: new BoxGeometry(1.18, 0.38, 0.05).translate(0, 0.80, 2.71), color: TRIM },
    { geo: new BoxGeometry(1.10, 0.05, 0.06).translate(0, 0.88, 2.715), color: CHROME },
    { geo: new BoxGeometry(1.10, 0.05, 0.06).translate(0, 0.74, 2.715), color: CHROME },
    makeSharkFin(1.85, -0.35),
    ...makeDoorHandles(W * 0.495, 1.08, [0.55, -0.18]),
    ...makeMirrors(W * 0.46, 1.26, 0.90, true),
    ...makePlates(0.45, 2.765, 0.50, -2.755),
    ...makeAxles(halfTrack, axles, wheelR, wheelW, false, includeStaticWheels),
  ]);

  const headlights = mergeLights([
    [0.32, 0.18, 0.05, -0.78, 0.86, 2.69],
    [0.32, 0.18, 0.05, 0.78, 0.86, 2.69],
  ]);

  const taillights = mergeLights([
    [0.16, 0.30, 0.05, -0.88, 0.94, -2.72],
    [0.16, 0.30, 0.05, 0.88, 0.94, -2.72],
    [0.28, 0.045, 0.04, 0, 1.80, -0.60],
  ]);

  return {
    body,
    details,
    glass,
    headlights,
    taillights,
    wheel: buildWheelGeometry(wheelR, wheelW, false),
    wheelRadius: wheelR,
    wheelWidth: wheelW,
    halfTrack,
    axleZs: axles,
    dualRear: false,
  };
}

/* --------------------------------------------------- 4: Delivery Van (5.48m) */

function buildVan(includeStaticWheels: boolean): VehicleModelBundle {
  const W = 2.08;
  const wheelR = 0.38;
  const wheelW = 0.25;
  const halfTrack = 0.87;
  const axles: [number, number] = [-1.64, 1.68];
  const body = mergeColored([
    {
      geo: extrudeLowerBodyWithArches(
        [
          [-2.66, 0.28],
          [-2.69, 2.26],
          [-2.52, 2.36],
          [1.06, 2.36],
          [1.42, 2.26],
          [1.96, 1.32],
          [2.56, 1.12],
          [2.68, 0.68],
          [2.64, 0.28],
        ],
        0.28,
        axles,
        wheelR,
        W - 0.02,
      ),
      color: '#ffffff',
    },
  ]);

  const { details, glass } = splitDetailsAndGlass([
    { geo: new BoxGeometry(W * 0.84, 0.03, 1.06).rotateX(0.95).translate(0, 1.82, 1.66), color: GLASS },
    {
      geo: extrudeSideProfile(
        [
          [0.98, 1.28],
          [1.02, 2.02],
          [1.44, 2.02],
          [1.82, 1.28],
        ],
        W + 0.01,
        0.0,
        0.0,
      ),
      color: GLASS,
    },
    // Narrow central underbody + mid-wheelbase side molding (never clips wheels)
    { geo: new BoxGeometry(1.26, 0.12, 5.18).translate(0, 0.28, 0), color: BUMPER_DARK },
    { geo: new BoxGeometry(W + 0.01, 0.12, 2.20).translate(0, 0.33, 0.02), color: BUMPER_DARK },
    { geo: new BoxGeometry(W + 0.015, 0.07, 3.60).translate(0, 0.86, -0.82), color: TRIM },
    { geo: new BoxGeometry(0.03, 1.65, 0.03).translate(0, 1.42, -2.725), color: TRIM },
    { geo: new BoxGeometry(1.18, 0.30, 0.04).translate(0, 0.72, 2.69), color: TRIM },
    { geo: new BoxGeometry(W - 0.02, 0.18, 0.08).translate(0, 0.36, 2.67), color: BUMPER_DARK },
    { geo: new BoxGeometry(W - 0.02, 0.18, 0.08).translate(0, 0.36, -2.70), color: BUMPER_DARK },
    ...makeDoorHandles(W * 0.495, 1.18, [1.22]),
    ...makeMirrors(W * 0.49, 1.38, 1.56, true),
    ...makePlates(0.46, 2.715, 0.56, -2.745),
    ...makeAxles(halfTrack, axles, wheelR, wheelW, false, includeStaticWheels),
  ]);

  const headlights = mergeLights([
    [0.28, 0.18, 0.05, -0.78, 0.78, 2.67],
    [0.28, 0.18, 0.05, 0.78, 0.78, 2.67],
  ]);

  const taillights = mergeLights([
    [0.14, 0.44, 0.05, -0.92, 0.92, -2.72],
    [0.14, 0.44, 0.05, 0.92, 0.92, -2.72],
    [0.32, 0.05, 0.04, 0, 2.28, -2.70],
  ]);

  return {
    body,
    details,
    glass,
    headlights,
    taillights,
    wheel: buildWheelGeometry(wheelR, wheelW, false),
    wheelRadius: wheelR,
    wheelWidth: wheelW,
    halfTrack,
    axleZs: axles,
    dualRear: false,
  };
}

/* ---------------------------------------------------- 5: City Bus (11.40m) */

function buildBus(includeStaticWheels: boolean): VehicleModelBundle {
  const W = 2.55;
  const wheelR = 0.50;
  const wheelW = 0.30;
  const halfTrack = 1.06;
  const axles: [number, number] = [-3.15, 3.25];
  const body = mergeColored([
    {
      geo: extrudeLowerBodyWithArches(
        [
          [-5.62, 0.26],
          [-5.66, 2.94],
          [-5.48, 3.04],
          [5.40, 3.04],
          [5.64, 2.86],
          [5.66, 0.36],
          [5.52, 0.24],
        ],
        0.26,
        axles,
        wheelR,
        W - 0.02,
        0.04,
        0.04,
      ),
      color: '#ffffff',
    },
  ]);

  const detailsParts: ColoredPart[] = [
    { geo: new BoxGeometry(W - 0.20, 0.05, 10.6).translate(0, 3.07, -0.05), color: BUS_ROOF },
    { geo: new BoxGeometry(1.70, 0.22, 2.30).translate(0, 3.16, 1.2), color: HVAC },
    { geo: new BoxGeometry(1.70, 0.22, 2.30).translate(0, 3.16, -2.3), color: HVAC },
    // Narrow underbody + mid-wheelbase dark skirt (never clips bus tires)
    { geo: new BoxGeometry(1.42, 0.16, 11.0).translate(0, 0.28, 0), color: BUMPER_DARK },
    { geo: new BoxGeometry(W + 0.01, 0.18, 5.00).translate(0, 0.30, 0.05), color: BUMPER_DARK },
    { geo: new BoxGeometry(W + 0.04, 0.22, 0.14).translate(0, 0.42, 5.66), color: BUMPER_DARK },
    { geo: new BoxGeometry(W + 0.04, 0.22, 0.14).translate(0, 0.42, -5.66), color: BUMPER_DARK },
    { geo: new BoxGeometry(2.26, 1.48, 0.04).translate(0, 1.72, 5.69), color: GLASS },
    { geo: new BoxGeometry(1.96, 0.90, 0.04).translate(0, 2.15, -5.69), color: GLASS },
    { geo: new BoxGeometry(W + 0.02, 1.05, 9.95).translate(0, 2.02, -0.10), color: GLASS },
    ...[-4.3, -2.55, -0.80, 0.95, 2.70, 4.35].map((z) => ({
      geo: new BoxGeometry(W + 0.03, 1.08, 0.13).translate(0, 2.02, z),
      color: TRIM,
    })),
    { geo: new BoxGeometry(0.05, 2.18, 1.15).translate(-W / 2 - 0.015, 1.42, 4.35), color: TRIM },
    { geo: new BoxGeometry(0.05, 2.02, 0.98).translate(-W / 2 - 0.015, 1.45, 4.35), color: GLASS },
    { geo: new BoxGeometry(0.05, 2.18, 1.15).translate(-W / 2 - 0.015, 1.42, -0.15), color: TRIM },
    { geo: new BoxGeometry(0.05, 2.02, 0.98).translate(-W / 2 - 0.015, 1.45, -0.15), color: GLASS },
    { geo: new BoxGeometry(1.30, 0.24, 0.04).translate(0, 0.70, 5.70), color: TRIM },
    ...makeMirrors(W * 0.49, 1.92, 5.72, true),
    ...makePlates(0.54, 5.735, 0.62, -5.735),
    ...makeAxles(halfTrack, axles, wheelR, wheelW, true, includeStaticWheels),
  ];

  const headlights = mergeLights([
    [0.34, 0.14, 0.05, -0.94, 0.72, 5.69],
    [0.34, 0.14, 0.05, 0.94, 0.72, 5.69],
  ]);

  const taillights = mergeLights([
    [0.18, 0.42, 0.05, -1.04, 0.92, -5.69],
    [0.18, 0.42, 0.05, 1.04, 0.92, -5.69],
    [0.44, 0.06, 0.04, 0, 2.86, -5.68],
  ]);

  const sign = new BoxGeometry(1.48, 0.22, 0.04).translate(0, 2.66, 5.68);

  const { details, glass } = splitDetailsAndGlass(detailsParts);

  return {
    body,
    details,
    glass,
    headlights,
    taillights,
    sign,
    wheel: buildWheelGeometry(wheelR, wheelW, false),
    wheelDual: buildWheelGeometry(wheelR, wheelW, true),
    wheelRadius: wheelR,
    wheelWidth: wheelW,
    halfTrack,
    axleZs: axles,
    dualRear: true,
  };
}

/* --------------------------------------------------- 6: Police Cruiser (4.78m) */

function buildPolice(includeStaticWheels: boolean): VehicleModelBundle {
  const W = 1.88;
  const wheelR = 0.34;
  const wheelW = 0.23;
  const halfTrack = 0.81;
  const axles: [number, number] = [-1.42, 1.42];
  const CRUISER_DARK = '#151922';

  // Crisp two-tone patrol doors & roof cap (tinted pure/polar white on body material)
  const body = mergeColored([
    { geo: new BoxGeometry(W - 0.005, 0.56, 1.72).translate(0, 0.64, -0.02), color: '#ffffff' },
    { geo: new BoxGeometry(W * 0.78, 0.06, 1.18).translate(0, 1.42, -0.32), color: '#ffffff' },
  ]);

  const { details, glass } = splitDetailsAndGlass([
    {
      geo: extrudeLowerBodyWithArches(
        [
          [-2.30, 0.25],
          [-2.34, 0.90],
          [-1.60, 0.96],
          [0.95, 0.94],
          [2.22, 0.74],
          [2.35, 0.50],
          [2.31, 0.23],
        ],
        0.24,
        axles,
        wheelR,
        W - 0.04,
      ),
      color: CRUISER_DARK,
    },
    {
      geo: extrudeSideProfile(
        [
          [-1.56, 0.92],
          [-0.98, 1.42],
          [0.34, 1.42],
          [0.95, 0.92],
        ],
        W * 0.82,
        0.035,
        0.025,
      ),
      color: CRUISER_DARK,
    },
    {
      geo: extrudeSideProfile(
        [
          [-1.38, 0.97],
          [-0.94, 1.35],
          [0.30, 1.35],
          [0.82, 0.97],
        ],
        W * 0.84,
        0.0,
        0.0,
      ),
      color: GLASS,
    },
    { geo: new BoxGeometry(W * 0.85, 0.36, 0.09).translate(0, 1.15, -0.20), color: TRIM },
    { geo: new BoxGeometry(W * 0.77, 0.03, 0.78).rotateX(0.68).translate(0, 1.19, 0.63), color: GLASS },
    { geo: new BoxGeometry(W * 0.75, 0.03, 0.72).rotateX(-0.67).translate(0, 1.19, -1.25), color: GLASS },
    // Narrow underbody + mid sill
    { geo: new BoxGeometry(1.20, 0.08, 4.44).translate(0, 0.21, 0), color: TRIM },
    // Heavy front interceptor push-bar / bullbar
    { geo: new BoxGeometry(0.06, 0.42, 0.08).translate(-0.42, 0.50, 2.40), color: BUMPER_DARK },
    { geo: new BoxGeometry(0.06, 0.42, 0.08).translate(0.42, 0.50, 2.40), color: BUMPER_DARK },
    { geo: new BoxGeometry(0.92, 0.055, 0.06).translate(0, 0.64, 2.41), color: BUMPER_DARK },
    { geo: new BoxGeometry(0.92, 0.055, 0.06).translate(0, 0.46, 2.41), color: BUMPER_DARK },
    { geo: new BoxGeometry(0.94, 0.20, 0.04).translate(0, 0.54, 2.36), color: TRIM },
    // A-pillar patrol spotlights
    { geo: new CylinderGeometry(0.065, 0.055, 0.10, 10).rotateX(Math.PI / 2).translate(-0.78, 1.06, 0.68), color: TRIM },
    { geo: new CylinderGeometry(0.052, 0.052, 0.02, 10).rotateX(Math.PI / 2).translate(-0.78, 1.06, 0.735), color: '#f2f6ff' },
    { geo: new CylinderGeometry(0.065, 0.055, 0.10, 10).rotateX(Math.PI / 2).translate(0.78, 1.06, 0.68), color: TRIM },
    { geo: new CylinderGeometry(0.052, 0.052, 0.02, 10).rotateX(Math.PI / 2).translate(0.78, 1.06, 0.735), color: '#f2f6ff' },
    // Roof lightbar mounting bridge & center strobe core
    { geo: new BoxGeometry(1.16, 0.04, 0.22).translate(0, 1.465, -0.08), color: TRIM },
    { geo: new BoxGeometry(0.18, 0.09, 0.18).translate(0, 1.52, -0.08), color: '#d8dee6' },
    // Badge & patrol unit side accent
    { geo: new BoxGeometry(0.02, 0.14, 0.22).translate(-W * 0.502, 0.72, 0.12), color: '#d4a634' },
    { geo: new BoxGeometry(0.02, 0.14, 0.22).translate(W * 0.502, 0.72, 0.12), color: '#d4a634' },
    // Rear deck spoiler & exhausts
    { geo: new BoxGeometry(1.48, 0.05, 0.14).translate(0, 0.99, -2.24), color: TRIM },
    { geo: new BoxGeometry(1.72, 0.14, 0.05).translate(0, 0.29, -2.36), color: BUMPER_DARK },
    { geo: new CylinderGeometry(0.04, 0.04, 0.08, 8).rotateX(Math.PI / 2).translate(-0.56, 0.24, -2.38), color: CHROME },
    { geo: new CylinderGeometry(0.04, 0.04, 0.08, 8).rotateX(Math.PI / 2).translate(0.56, 0.24, -2.38), color: CHROME },
    makeSharkFin(1.47, -0.82),
    ...makeDoorHandles(W * 0.502, 0.85, [0.16, -0.72]),
    ...makeMirrors(W * 0.45, 0.98, 0.62),
    ...makePlates(0.35, 2.385, 0.56, -2.38),
    ...makeAxles(halfTrack, axles, wheelR, wheelW, false, includeStaticWheels),
  ]);

  const headlights = mergeLights([
    [0.32, 0.11, 0.05, -0.66, 0.62, 2.35],
    [0.32, 0.11, 0.05, 0.66, 0.62, 2.35],
  ]);

  const taillights = mergeLights([
    [0.42, 0.13, 0.05, -0.64, 0.76, -2.36],
    [0.42, 0.13, 0.05, 0.64, 0.76, -2.36],
    [0.24, 0.035, 0.04, 0, 0.98, -1.60],
  ]);

  const lightbarRed = mergeLights([
    [0.46, 0.095, 0.19, -0.34, 1.52, -0.08],
    [0.18, 0.05, 0.05, 0.28, 1.30, -1.04],
  ]);

  const lightbarBlue = mergeLights([
    [0.46, 0.095, 0.19, 0.34, 1.52, -0.08],
    [0.18, 0.05, 0.05, -0.28, 1.30, -1.04],
  ]);

  return {
    body,
    details,
    glass,
    headlights,
    taillights,
    lightbarRed,
    lightbarBlue,
    wheel: buildWheelGeometry(wheelR, wheelW, false),
    wheelRadius: wheelR,
    wheelWidth: wheelW,
    halfTrack,
    axleZs: axles,
    dualRear: false,
  };
}

/* ----------------------------------------------- 7: Pizza Delivery Car (4.28m) */

function buildPizzaCar(includeStaticWheels: boolean): VehicleModelBundle {
  const W = 1.78;
  const wheelR = 0.30;
  const wheelW = 0.21;
  const halfTrack = 0.77;
  const axles: [number, number] = [-1.28, 1.28];

  const body = mergeColored([
    {
      geo: extrudeLowerBodyWithArches(
        [
          [-2.04, 0.22],
          [-2.09, 0.88],
          [0.86, 0.88],
          [1.96, 0.68],
          [2.10, 0.46],
          [2.06, 0.21],
        ],
        0.22,
        axles,
        wheelR,
        W - 0.02,
      ),
      color: '#ffffff',
    },
    {
      geo: extrudeSideProfile(
        [
          [-1.96, 0.86],
          [-1.58, 1.40],
          [0.24, 1.40],
          [0.88, 0.86],
        ],
        W * 0.84,
        0.035,
        0.025,
      ),
      color: '#ffffff',
    },
  ]);

  const { details, glass } = splitDetailsAndGlass([
    {
      geo: extrudeSideProfile(
        [
          [-1.76, 0.92],
          [-1.48, 1.33],
          [0.18, 1.33],
          [0.74, 0.92],
        ],
        W * 0.855,
        0.0,
        0.0,
      ),
      color: GLASS,
    },
    { geo: new BoxGeometry(W * 0.865, 0.36, 0.09).translate(0, 1.13, -0.26), color: TRIM },
    { geo: new BoxGeometry(W * 0.76, 0.03, 0.72).rotateX(0.68).translate(0, 1.15, 0.56), color: GLASS },
    { geo: new BoxGeometry(W * 0.74, 0.03, 0.54).rotateX(-0.74).translate(0, 1.16, -1.78), color: GLASS },
    // Delivery cream-gold side stripe between wheel arches + narrow underbody
    { geo: new BoxGeometry(W + 0.01, 0.07, 1.66).translate(0, 0.56, 0), color: '#f3ebd8' },
    { geo: new BoxGeometry(W + 0.012, 0.03, 1.66).translate(0, 0.50, 0), color: '#2b7a3d' },
    { geo: new BoxGeometry(1.12, 0.08, 3.92).translate(0, 0.19, 0), color: TRIM },
    { geo: new BoxGeometry(W - 0.02, 0.06, 1.62).translate(0, 0.22, 0), color: TRIM },
    // Front grille + rear bumper + hatch spoiler
    { geo: new BoxGeometry(0.88, 0.18, 0.04).translate(0, 0.49, 2.11), color: TRIM },
    { geo: new BoxGeometry(1.56, 0.13, 0.05).translate(0, 0.27, -2.10), color: BUMPER_DARK },
    { geo: new BoxGeometry(1.38, 0.05, 0.18).translate(0, 1.42, -1.68), color: TRIM },
    // Magnetic black roof base for Pizza Topper
    { geo: new BoxGeometry(0.62, 0.045, 0.34).translate(0, 1.44, -0.08), color: TRIM },
    ...makeDoorHandles(W * 0.49, 0.80, [0.10, -0.68]),
    ...makeMirrors(W * 0.44, 0.93, 0.52),
    ...makePlates(0.33, 2.125, 0.50, -2.12),
    ...makeAxles(halfTrack, axles, wheelR, wheelW, false, includeStaticWheels),
  ]);

  const headlights = mergeLights([
    [0.28, 0.11, 0.05, -0.60, 0.56, 2.09],
    [0.28, 0.11, 0.05, 0.60, 0.56, 2.09],
  ]);

  const taillights = mergeLights([
    [0.34, 0.13, 0.05, -0.58, 0.72, -2.10],
    [0.34, 0.13, 0.05, 0.58, 0.72, -2.10],
    [0.22, 0.035, 0.04, 0, 1.40, -1.78],
  ]);

  // Glowing wedge-like Pizza Delivery Topper
  const sign = mergeLights([
    [0.54, 0.15, 0.26, 0, 1.535, -0.08],
    [0.44, 0.07, 0.16, 0, 1.63, -0.08],
  ]);

  return {
    body,
    details,
    glass,
    headlights,
    taillights,
    sign,
    wheel: buildWheelGeometry(wheelR, wheelW, false),
    wheelRadius: wheelR,
    wheelWidth: wheelW,
    halfTrack,
    axleZs: axles,
    dualRear: false,
  };
}

export function createVehicleBundles(includeStaticWheels = true): VehicleModelBundle[] {
  return [
    buildSedan(includeStaticWheels),
    buildTaxi(includeStaticWheels),
    buildSUV(includeStaticWheels),
    buildPickup(includeStaticWheels),
    buildVan(includeStaticWheels),
    buildBus(includeStaticWheels),
    buildPolice(includeStaticWheels),
    buildPizzaCar(includeStaticWheels),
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
