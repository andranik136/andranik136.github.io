import {
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Euler,
  Group,
  InstancedMesh,
  LinearFilter,
  Matrix4,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  SRGBColorSpace,
  Vector3,
  Vector4,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BIKE_LANE_OFFSET, CURB_HEIGHT, JUNCTION_CLEAR, PARKING_OFFSET } from '../config';
import { RNG } from '../core/rng';
import { createVehicleBundles, getVehicleTextures, VehicleKind } from '../simulation/vehicleGeometry';
import { DrapeBuilder, mergeColored, surfaceQuaternion } from './geometry';
import { CityLayout } from './layout';
import { TerrainField } from './terrain';
import { patchCityMaterial } from './cityMaterials';
import { SignSpec } from './buildings';
import { buildTrees, TreePlacement, TreeSpecies } from './trees';

const _m = new Matrix4();
const _q = new Quaternion();
const _e = new Euler(0, 0, 0, 'YXZ');
const _p = new Vector3();
const _s = new Vector3();
const _c = new Color();

/* ------------------------------------------------------------------ plinths */

export function buildPlinthGeometry(layout: CityLayout, terrain: TerrainField, rng: RNG) {
  const b = new DrapeBuilder(terrain, 4);
  const sw = layout.sidewalk;
  const top = CURB_HEIGHT;
  const curb = new Color('#9d9a93');
  for (const blk of layout.blocks) {
    const walk = new Color('#7d7a74').offsetHSL(0, 0, rng.range(-0.03, 0.03));
    let inner: Color;
    if (blk.kind === 'park') inner = new Color('#3d5a2c').offsetHSL(rng.range(-0.02, 0.02), 0, rng.range(-0.03, 0.03));
    else if (blk.kind === 'plaza') inner = new Color('#8e8a82');
    else inner = new Color('#55534f');
    const { x0, z0, x1, z1 } = blk;
    b.rect(x0, z0, x1, z0 + sw, top, walk);
    b.rect(x0, z1 - sw, x1, z1, top, walk);
    b.rect(x0, z0 + sw, x0 + sw, z1 - sw, top, walk);
    b.rect(x1 - sw, z0 + sw, x1, z1 - sw, top, walk);
    b.rect(x0 + sw, z0 + sw, x1 - sw, z1 - sw, top + (blk.kind === 'park' ? 0.04 : 0), inner);
    b.skirt(x0, z0, x1, z0, 0, -1, top, curb);
    b.skirt(x1, z1, x0, z1, 0, 1, top, curb);
    b.skirt(x0, z1, x0, z0, -1, 0, top, curb);
    b.skirt(x1, z0, x1, z1, 1, 0, top, curb);
  }
  return b.build();
}

/* --------------------------------------------------------------- markings */

interface Decal {
  x: number;
  z: number;
  yaw: number;
  w: number;
  l: number;
  color: Color;
}

export function buildMarkings(layout: CityLayout, terrain: TerrainField): InstancedMesh {
  const decals: Decal[] = [];
  const { lines, n, road } = layout;
  const yellow = new Color('#d6a93e');
  const white = new Color('#d9d9d4');
  const bikeGreen = new Color('#26704c');
  const segStart = JUNCTION_CLEAR - 0.2;

  // Road segment markings: double yellow centerline, white lane dividers, green bike lanes, and parking ticks.
  for (let a = 0; a <= n; a++) {
    for (let k = 0; k < n; k++) {
      const s0 = lines[k] + segStart;
      const s1 = lines[k + 1] - segStart;
      const len = s1 - s0;
      if (len <= 0.5) continue;

      const tiles = Math.max(1, Math.ceil(len / 5.5));
      const tileLen = len / tiles;
      for (let t = 0; t < tiles; t++) {
        const c = s0 + (t + 0.5) * tileLen;
        // Double yellow centerlines
        for (const sgn of [-1, 1]) {
          decals.push({ x: c, z: lines[a] + sgn * 0.14, yaw: Math.PI / 2, w: 0.13, l: tileLen + 0.04, color: yellow });
          decals.push({ x: lines[a] + sgn * 0.14, z: c, yaw: 0, w: 0.13, l: tileLen + 0.04, color: yellow });
        }
        // Green bike lanes + white buffer lines on both sides
        for (const sgn of [-1, 1]) {
          decals.push({ x: c, z: lines[a] + sgn * BIKE_LANE_OFFSET, yaw: Math.PI / 2, w: 1.85, l: tileLen + 0.04, color: bikeGreen });
          decals.push({ x: lines[a] + sgn * BIKE_LANE_OFFSET, z: c, yaw: 0, w: 1.85, l: tileLen + 0.04, color: bikeGreen });

          decals.push({ x: c, z: lines[a] + sgn * 4.22, yaw: Math.PI / 2, w: 0.14, l: tileLen + 0.04, color: white });
          decals.push({ x: lines[a] + sgn * 4.22, z: c, yaw: 0, w: 0.14, l: tileLen + 0.04, color: white });

          decals.push({ x: c, z: lines[a] + sgn * 6.26, yaw: Math.PI / 2, w: 0.14, l: tileLen + 0.04, color: white });
          decals.push({ x: lines[a] + sgn * 6.26, z: c, yaw: 0, w: 0.14, l: tileLen + 0.04, color: white });
        }
      }

      // Curbside parking stall ticks (bike lane signs replace the old white center dashes)
      const count = Math.max(1, Math.floor((len + 3) / 7.5));
      const off = (len - (count * 7.5 - 3)) / 2;
      for (let d = 0; d < count; d++) {
        const c = s0 + off + d * 7.5 + 1.5;
        for (const sgn of [-1, 1]) {
          decals.push({ x: c - 1.5, z: lines[a] + sgn * PARKING_OFFSET, yaw: Math.PI / 2, w: 1.4, l: 0.14, color: white });
          decals.push({ x: lines[a] + sgn * PARKING_OFFSET, z: c - 1.5, yaw: 0, w: 1.4, l: 0.14, color: white });
        }
      }
    }
  }

  // Zebra crossings + stop lines on each junction arm.
  const arms = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const stripeCount = Math.floor((road - 1.4) / 1.15);
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      const nx = lines[i];
      const nz = lines[j];
      for (const [ax, az] of arms) {
        const ti = i + ax;
        const tj = j + az;
        if (ti < 0 || tj < 0 || ti > n || tj > n) continue;
        const yaw = Math.atan2(ax, az);
        const px = -az;
        const pz = ax;
        const dist = road / 2 + 1.8;
        for (let s = 0; s < stripeCount; s++) {
          const o = -road / 2 + 0.7 + 0.3 + s * 1.15;
          decals.push({ x: nx + ax * dist + px * o, z: nz + az * dist + pz * o, yaw, w: 0.55, l: 2.8, color: white });
        }
        // Stop line across the approaching traffic + bike lane
        const dx = -ax;
        const dz = -az;
        const rx = -dz;
        const rz = dx;
        const sd = JUNCTION_CLEAR - 0.3;
        decals.push({
          x: nx + ax * sd + rx * 3.15,
          z: nz + az * sd + rz * 3.15,
          yaw: yaw + Math.PI / 2,
          w: 0.45,
          l: 5.7,
          color: white,
        });
      }
    }
  }

  const geo = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const mat = patchCityMaterial(
    new MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }),
    { key: 'marking' },
  );
  const mesh = new InstancedMesh(geo, mat, decals.length);
  decals.forEach((d, idx) => {
    surfaceQuaternion(terrain, d.x, d.z, d.yaw, _q);
    _p.set(d.x, terrain.height(d.x, d.z) + 0.06, d.z);
    _s.set(d.w, 1, d.l);
    _m.compose(_p, _q, _s);
    mesh.setMatrixAt(idx, _m);
    mesh.setColorAt(idx, d.color);
  });
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  mesh.name = 'markings';
  return mesh;
}

function createBikeLaneSignTexture(): CanvasTexture {
  const w = 256;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  ctx.clearRect(0, 0, w, h);

  const paint = '#eceee8';
  ctx.fillStyle = paint;
  ctx.strokeStyle = paint;

  // Forward travel arrow (top half pointing up)
  ctx.beginPath();
  ctx.moveTo(128, 34);
  ctx.lineTo(198, 120);
  ctx.lineTo(154, 120);
  ctx.lineTo(154, 206);
  ctx.lineTo(102, 206);
  ctx.lineTo(102, 120);
  ctx.lineTo(58, 120);
  ctx.closePath();
  ctx.fill();

  // Iconic MUTCD bicycle pavement stencil (lower half)
  const wheelY = 406;
  const rearX = 64;
  const frontX = 192;
  const wheelR = 40;

  ctx.lineWidth = 11;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Rear & front wheels
  for (const wx of [rearX, frontX]) {
    ctx.beginPath();
    ctx.arc(wx, wheelY, wheelR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(wx, wheelY, 6, 0, Math.PI * 2);
    ctx.fill();
  }

  // Diamond bicycle frame + fork
  const crankX = 116;
  const seatTopX = 96;
  const seatTopY = 330;
  const frameRearTopX = 101;
  const frameRearTopY = 348;
  const headTopX = 169;
  const headTopY = 344;
  const steerX = 160;
  const steerY = 312;

  ctx.lineWidth = 10;
  ctx.beginPath();
  // Chainstay + seatstay
  ctx.moveTo(rearX, wheelY);
  ctx.lineTo(crankX, wheelY);
  ctx.lineTo(frameRearTopX, frameRearTopY);
  ctx.closePath();
  // Main frame + fork
  ctx.moveTo(crankX, wheelY);
  ctx.lineTo(headTopX, headTopY);
  ctx.lineTo(frameRearTopX, frameRearTopY);
  ctx.moveTo(crankX, wheelY);
  ctx.lineTo(seatTopX, seatTopY);
  ctx.moveTo(frontX, wheelY);
  ctx.lineTo(steerX, steerY);
  ctx.stroke();

  // Saddle
  ctx.lineWidth = 12;
  ctx.beginPath();
  ctx.moveTo(76, 326);
  ctx.lineTo(114, 326);
  ctx.stroke();

  // Handlebars
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.moveTo(steerX, steerY);
  ctx.quadraticCurveTo(176, 304, 188, 316);
  ctx.stroke();

  // Subtle realistic road-paint wear speckles
  ctx.globalCompositeOperation = 'destination-out';
  let s = 1337;
  const nextRand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
  for (let i = 0; i < 420; i++) {
    ctx.fillStyle = `rgba(0,0,0,${0.18 + nextRand() * 0.35})`;
    ctx.fillRect(nextRand() * w, nextRand() * h, 1.5 + nextRand() * 2.5, 1.5 + nextRand() * 2.5);
  }
  ctx.globalCompositeOperation = 'source-over';

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** Painted bicycle + directional arrow road stencil decals inside each protected bike lane. */
export function buildBikeLaneSigns(
  layout: CityLayout,
  terrain: TerrainField,
): { mesh: InstancedMesh; texture: CanvasTexture } {
  const tex = createBikeLaneSignTexture();
  const placements: { x: number; z: number; yaw: number }[] = [];
  const { lines, n } = layout;
  const segStart = JUNCTION_CLEAR + 3.2;

  for (let a = 0; a <= n; a++) {
    for (let k = 0; k < n; k++) {
      const s0 = lines[k] + segStart;
      const s1 = lines[k + 1] - segStart;
      const len = s1 - s0;
      if (len < 3.0) continue;

      const signCount = Math.max(1, Math.round(len / 18));
      const step = len / signCount;
      for (let i = 0; i < signCount; i++) {
        const c = s0 + (i + 0.5) * step;
        for (const sgn of [-1, 1]) {
          // X-road: bike lane at z = lines[a] + sgn * BIKE_LANE_OFFSET rides in +sgn X direction
          placements.push({
            x: c,
            z: lines[a] + sgn * BIKE_LANE_OFFSET,
            yaw: sgn > 0 ? Math.PI / 2 : -Math.PI / 2,
          });
          // Z-road: bike lane at x = lines[a] + sgn * BIKE_LANE_OFFSET rides in -sgn Z direction
          placements.push({
            x: lines[a] + sgn * BIKE_LANE_OFFSET,
            z: c,
            yaw: sgn < 0 ? 0 : Math.PI,
          });
        }
      }
    }
  }

  const geo = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2).rotateY(Math.PI);
  const mat = patchCityMaterial(
    new MeshStandardMaterial({
      map: tex,
      transparent: true,
      alphaTest: 0.12,
      roughness: 0.72,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -8,
    }),
    { key: 'bike-sign' },
  );
  const mesh = new InstancedMesh(geo, mat, Math.max(1, placements.length));
  mesh.count = placements.length;
  placements.forEach((p, idx) => {
    surfaceQuaternion(terrain, p.x, p.z, p.yaw, _q);
    _p.set(p.x, terrain.height(p.x, p.z) + 0.085, p.z);
    _s.set(1.28, 1, 2.65);
    _m.compose(_p, _q, _s);
    mesh.setMatrixAt(idx, _m);
  });
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  mesh.name = 'bike-signs';
  return { mesh, texture: tex };
}

/* ------------------------------------------------------- lamps and trees */

export interface StreetProps {
  lampPoles: InstancedMesh;
  lampHeads: InstancedMesh;
  lampHeadMat: MeshBasicMaterial;
  treeMeshes: InstancedMesh[];
  treeCount: number;
  benches: InstancedMesh;
  hydrants: InstancedMesh;
  bins: InstancedMesh;
  lampPoints: { x: number; z: number }[];
}

const STREET_SPECIES: TreeSpecies[] = [0, 1, 2, 3, 4];
const SIDEWALK_WEIGHTS = [0.38, 0.08, 0.22, 0.22, 0.10];
const PARK_WEIGHTS = [0.32, 0.28, 0.16, 0.14, 0.10];

export function buildStreetProps(layout: CityLayout, terrain: TerrainField, rng: RNG): StreetProps {
  const lamps: { x: number; z: number; yaw: number }[] = [];
  const trees: TreePlacement[] = [];
  const benchList: { x: number; z: number; yaw: number }[] = [];
  const hydrantList: { x: number; z: number; yaw: number }[] = [];
  const binList: { x: number; z: number }[] = [];
  const spacing = 22;

  for (const blk of layout.blocks) {
    const sides = [
      { ax: blk.x0, az: blk.z0, bx: blk.x1, bz: blk.z0, nx: 0, nz: -1, stagger: 0 },
      { ax: blk.x0, az: blk.z1, bx: blk.x1, bz: blk.z1, nx: 0, nz: 1, stagger: 0.5 },
      { ax: blk.x0, az: blk.z0, bx: blk.x0, bz: blk.z1, nx: -1, nz: 0, stagger: 0 },
      { ax: blk.x1, az: blk.z0, bx: blk.x1, bz: blk.z1, nx: 1, nz: 0, stagger: 0.5 },
    ];
    const treeP = blk.kind === 'park' ? 0.9 : blk.density > 0.7 ? 0.35 : 0.72;
    const blockBoulevardSp = rng.weighted(STREET_SPECIES, SIDEWALK_WEIGHTS);
    for (const sd of sides) {
      const len = Math.hypot(sd.bx - sd.ax, sd.bz - sd.az);
      const dx = (sd.bx - sd.ax) / len;
      const dz = (sd.bz - sd.az) / len;
      const yaw = Math.atan2(sd.nx, sd.nz);
      for (let s = 5 + sd.stagger * spacing; s < len - 4; s += spacing) {
        const x = sd.ax + dx * s - sd.nx * 0.6;
        const z = sd.az + dz * s - sd.nz * 0.6;
        lamps.push({ x, z, yaw });
        if (rng.chance(0.45)) {
          binList.push({ x: x + dx * 1.15 - sd.nx * 0.15, z: z + dz * 1.15 - sd.nz * 0.15 });
        }
      }
      for (let s = 5 + (sd.stagger + 0.5) * spacing - spacing * 0.5 + 5.5; s < len - 4; s += spacing / 2) {
        if (!rng.chance(treeP)) continue;
        // Keep clear of lamp positions.
        const rel = (s - 5 - sd.stagger * spacing) / spacing;
        if (Math.abs(rel - Math.round(rel)) < 0.15) continue;
        // Cohesion along block boulevards with organic species mixing
        const sp = rng.chance(0.55) ? blockBoulevardSp : rng.weighted(STREET_SPECIES, SIDEWALK_WEIGHTS);
        const scale =
          sp === 3
            ? rng.range(0.68, 1.18)
            : sp === 4
              ? rng.range(0.85, 1.40)
              : rng.range(0.74, 1.32);
        trees.push({
          x: sd.ax + dx * s - sd.nx * 1.9,
          z: sd.az + dz * s - sd.nz * 1.9,
          scale,
          species: sp,
          inPark: false,
        });
      }
      if ((blk.kind === 'park' || blk.kind === 'plaza' || rng.chance(0.45)) && len > 18) {
        const mid = len * 0.5 + rng.range(-3, 3);
        benchList.push({ x: sd.ax + dx * mid - sd.nx * 2.1, z: sd.az + dz * mid - sd.nz * 2.1, yaw });
      }
    }
    if (rng.chance(0.65)) {
      const cSide = rng.pick(sides);
      hydrantList.push({
        x: cSide.ax + (cSide.bx - cSide.ax) * 0.08 - cSide.nx * 0.72,
        z: cSide.az + (cSide.bz - cSide.az) * 0.08 - cSide.nz * 0.72,
        yaw: Math.atan2(cSide.nx, cSide.nz),
      });
    }
    if (blk.kind === 'park' || blk.kind === 'plaza') {
      const sw = layout.sidewalk + 1.5;
      const area = (blk.x1 - blk.x0 - 2 * sw) * (blk.z1 - blk.z0 - 2 * sw);
      const count = Math.floor(area * (blk.kind === 'park' ? 0.017 : 0.0045));
      for (let t = 0; t < count; t++) {
        const x = rng.range(blk.x0 + sw, blk.x1 - sw);
        const z = rng.range(blk.z0 + sw, blk.z1 - sw);
        if (blk.kind === 'plaza' && Math.abs(x - blk.cx) < (blk.x1 - blk.x0) * 0.3 && Math.abs(z - blk.cz) < (blk.z1 - blk.z0) * 0.3) continue;
        const sp = rng.weighted(STREET_SPECIES, PARK_WEIGHTS);
        const scale = blk.kind === 'park' ? rng.range(0.85, 1.90) : rng.range(0.80, 1.35);
        trees.push({ x, z, scale, species: sp, inPark: blk.kind === 'park' });
      }
    }
  }

  // Architectural tapered streetlamp with cast-iron plinth, collars, angled arm, strut & cobra-head cowl.
  const poleGeo = mergeColored([
    { geo: new CylinderGeometry(0.19, 0.25, 0.48, 8).translate(0, 0.24, 0), color: '#1b1e23' },
    { geo: new CylinderGeometry(0.13, 0.18, 0.65, 8).translate(0, 0.80, 0), color: '#24282f' },
    { geo: new CylinderGeometry(0.075, 0.125, 5.45, 8).translate(0, 3.85, 0), color: '#2b3038' },
    { geo: new CylinderGeometry(0.105, 0.105, 0.09, 8).translate(0, 4.4, 0), color: '#1b1e23' },
    // Angled luminaire neck + support brace strut
    { geo: new BoxGeometry(0.085, 0.085, 1.72).rotateX(-0.18).translate(0, 6.58, 0.82), color: '#2b3038' },
    { geo: new BoxGeometry(0.045, 0.045, 1.15).rotateX(-0.62).translate(0, 6.18, 0.50), color: '#22262d' },
    // Cobra-head luminaire housing
    { geo: new BoxGeometry(0.56, 0.14, 0.88).translate(0, 6.72, 1.62), color: '#24282f' },
  ]);
  const poleMat = patchCityMaterial(new MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.62 }), { key: 'prop' });
  const headGeo = new BoxGeometry(0.42, 0.07, 0.66).translate(0, 6.63, 1.64);
  const lampHeadMat = new MeshBasicMaterial({ color: 0xffffff });
  const lampPoles = new InstancedMesh(poleGeo, poleMat, Math.max(1, lamps.length));
  const lampHeads = new InstancedMesh(headGeo, lampHeadMat, Math.max(1, lamps.length));
  lampPoles.count = lampHeads.count = lamps.length;
  const lampPoints: { x: number; z: number }[] = [];
  lamps.forEach((l, i) => {
    _q.setFromAxisAngle(new Vector3(0, 1, 0), l.yaw);
    _p.set(l.x, terrain.height(l.x, l.z) + CURB_HEIGHT, l.z);
    _m.compose(_p, _q, _s.set(1, 1, 1));
    lampPoles.setMatrixAt(i, _m);
    lampHeads.setMatrixAt(i, _m);
    lampPoints.push({ x: l.x + Math.sin(l.yaw) * 1.64, z: l.z + Math.cos(l.yaw) * 1.64 });
  });
  lampPoles.castShadow = true;
  lampPoles.computeBoundingSphere();
  lampHeads.computeBoundingSphere();

  // Multi-species trees (Oak/Maple, Conifer, Silver Birch, Cherry Blossom, Cypress) + sidewalk grates
  const { meshes: treeMeshes, count: treeCount } = buildTrees(trees, terrain, rng);

  // Sidewalk & park benches
  const benchGeo = mergeColored([
    { geo: new BoxGeometry(1.55, 0.06, 0.44).translate(0, 0.46, 0), color: '#7a5233' },
    { geo: new BoxGeometry(1.55, 0.36, 0.05).rotateX(-0.16).translate(0, 0.70, -0.19), color: '#7a5233' },
    { geo: new BoxGeometry(0.06, 0.46, 0.42).translate(-0.68, 0.23, 0), color: '#1f2328' },
    { geo: new BoxGeometry(0.06, 0.46, 0.42).translate(0.68, 0.23, 0), color: '#1f2328' },
    { geo: new BoxGeometry(0.05, 0.16, 0.42).translate(-0.68, 0.56, 0), color: '#1f2328' },
    { geo: new BoxGeometry(0.05, 0.16, 0.42).translate(0.68, 0.56, 0), color: '#1f2328' },
  ]);
  const benches = new InstancedMesh(benchGeo, poleMat, Math.max(1, benchList.length));
  benches.count = benchList.length;
  benchList.forEach((b, i) => {
    _q.setFromAxisAngle(new Vector3(0, 1, 0), b.yaw);
    _p.set(b.x, terrain.height(b.x, b.z) + CURB_HEIGHT, b.z);
    _m.compose(_p, _q, _s.set(1, 1, 1));
    benches.setMatrixAt(i, _m);
  });
  benches.castShadow = benches.receiveShadow = true;
  benches.computeBoundingSphere();

  // Fire hydrants
  const hydrantGeo = mergeColored([
    { geo: new CylinderGeometry(0.14, 0.17, 0.12, 8).translate(0, 0.06, 0), color: '#9c2020' },
    { geo: new CylinderGeometry(0.11, 0.12, 0.48, 8).translate(0, 0.36, 0), color: '#c42b2b' },
    { geo: new ConeGeometry(0.13, 0.14, 8).translate(0, 0.66, 0), color: '#b32424' },
    { geo: new CylinderGeometry(0.045, 0.045, 0.32, 6).rotateZ(Math.PI / 2).translate(0, 0.46, 0), color: '#c8cdd4' },
    { geo: new CylinderGeometry(0.05, 0.05, 0.08, 6).rotateX(Math.PI / 2).translate(0, 0.44, 0.12), color: '#c8cdd4' },
  ]);
  const hydrants = new InstancedMesh(hydrantGeo, poleMat, Math.max(1, hydrantList.length));
  hydrants.count = hydrantList.length;
  hydrantList.forEach((h, i) => {
    _q.setFromAxisAngle(new Vector3(0, 1, 0), h.yaw);
    _p.set(h.x, terrain.height(h.x, h.z) + CURB_HEIGHT, h.z);
    _m.compose(_p, _q, _s.set(1, 1, 1));
    hydrants.setMatrixAt(i, _m);
  });
  hydrants.castShadow = true;
  hydrants.computeBoundingSphere();

  // Sidewalk waste bins
  const binGeo = mergeColored([
    { geo: new CylinderGeometry(0.22, 0.20, 0.82, 8).translate(0, 0.41, 0), color: '#262b33' },
    { geo: new CylinderGeometry(0.24, 0.24, 0.08, 8).translate(0, 0.84, 0), color: '#1b1f25' },
  ]);
  const bins = new InstancedMesh(binGeo, poleMat, Math.max(1, binList.length));
  bins.count = binList.length;
  binList.forEach((b, i) => {
    _p.set(b.x, terrain.height(b.x, b.z) + CURB_HEIGHT, b.z);
    _m.compose(_p, _q.identity(), _s.set(1, 1, 1));
    bins.setMatrixAt(i, _m);
  });
  bins.castShadow = true;
  bins.computeBoundingSphere();

  return { lampPoles, lampHeads, lampHeadMat, treeMeshes, treeCount, benches, hydrants, bins, lampPoints };
}

/* -------------------------------------------------------- traffic signals */

export interface SignalEntry {
  node: number;
  axis: 'x' | 'z';
}

export interface SignalProps {
  poles: InstancedMesh;
  redHeads: InstancedMesh;
  yellowHeads: InstancedMesh;
  greenHeads: InstancedMesh;
  headMat: MeshBasicMaterial;
  entries: SignalEntry[];
}

function pushSignalHousingParts(
  parts: { geo: BufferGeometry; color: string }[],
  cx: number,
  cy: number,
  w: number,
  h: number,
  d: number,
  visorLen: number,
  lensR: number,
  lensYs: [number, number, number],
): void {
  const zBack = -d * 0.5 + 0.04;
  const zBody = 0.04;
  const zFront = zBody + d * 0.5;
  // Yellow retroreflective border + matte-black backplate
  parts.push(
    { geo: new BoxGeometry(w + 0.22, h + 0.22, 0.035).translate(cx, cy, zBack - 0.025), color: '#d9a91e' },
    { geo: new BoxGeometry(w + 0.14, h + 0.14, 0.045).translate(cx, cy, zBack), color: '#111317' },
    // Main 3-compartment housing body
    { geo: new BoxGeometry(w, h, d).translate(cx, cy, zBody), color: '#1a1e24' },
  );
  // Dark unlit recess sockets + hooded top visor + side glare shields around each lens
  for (const ly of lensYs) {
    parts.push(
      { geo: new CylinderGeometry(lensR + 0.015, lensR + 0.015, 0.02, 12).rotateX(Math.PI / 2).translate(cx, ly, zFront + 0.005), color: '#090a0d' },
      { geo: new BoxGeometry(w - 0.06, 0.035, visorLen).translate(cx, ly + lensR + 0.025, zFront + visorLen * 0.5), color: '#16191f' },
      { geo: new BoxGeometry(0.03, lensR * 1.4, visorLen * 0.85).translate(cx - lensR - 0.025, ly + 0.02, zFront + visorLen * 0.42), color: '#16191f' },
      { geo: new BoxGeometry(0.03, lensR * 1.4, visorLen * 0.85).translate(cx + lensR + 0.025, ly + 0.02, zFront + visorLen * 0.42), color: '#16191f' },
    );
  }
}

export function buildSignals(layout: CityLayout, terrain: TerrainField): SignalProps {
  const { n, lines, road } = layout;
  const items: { x: number; z: number; yaw: number; e: SignalEntry }[] = [];
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      let deg = 0;
      if (i > 0) deg++;
      if (i < n) deg++;
      if (j > 0) deg++;
      if (j < n) deg++;
      if (deg < 3) continue;
      const node = j * (n + 1) + i;
      // quadrant (sx, sz): (+,+)&(-,-) serve z-axis traffic, (-,+)&(+,-) serve x-axis.
      const quads: [number, number, 'x' | 'z'][] = [
        [1, 1, 'z'],
        [-1, -1, 'z'],
        [-1, 1, 'x'],
        [1, -1, 'x'],
      ];
      for (const [sx, sz, axis] of quads) {
        const bi = sx > 0 ? i : i - 1;
        const bj = sz > 0 ? j : j - 1;
        if (bi < 0 || bj < 0 || bi >= n || bj >= n) continue;
        const x = lines[i] + sx * (road / 2 + 0.7);
        const z = lines[j] + sz * (road / 2 + 0.7);
        // face oncoming traffic
        const yaw = axis === 'z' ? (sz > 0 ? 0 : Math.PI) : sx > 0 ? Math.PI / 2 : -Math.PI / 2;
        items.push({ x, z, yaw, e: { node, axis } });
      }
    }
  }

  const overheadX = -6.7;
  const overheadLensYs: [number, number, number] = [5.40, 5.02, 4.64];
  const poleX = -0.34;
  const poleLensYs: [number, number, number] = [3.73, 3.42, 3.11];

  const poleParts: { geo: BufferGeometry; color: string }[] = [
    // Octagonal cast-iron base plinth + vertical tapered steel mast + finial cap
    { geo: new CylinderGeometry(0.24, 0.28, 0.10, 8).translate(0, 0.05, 0), color: '#171a1f' },
    { geo: new CylinderGeometry(0.18, 0.23, 0.30, 8).translate(0, 0.24, 0), color: '#1e2228' },
    { geo: new CylinderGeometry(0.095, 0.135, 5.75, 10).translate(0, 2.88, 0), color: '#2b3038' },
    { geo: new CylinderGeometry(0.11, 0.11, 0.08, 10).translate(0, 5.78, 0), color: '#1e2228' },
    // Mast electrical cabinet + pedestrian crosswalk box
    { geo: new BoxGeometry(0.22, 0.56, 0.28).translate(0.16, 1.45, -0.02), color: '#3b424d' },
    { geo: new BoxGeometry(0.26, 0.36, 0.22).translate(0, 2.38, 0.16), color: '#15181c' },
    { geo: new BoxGeometry(0.22, 0.26, 0.02).translate(0, 2.38, 0.275), color: '#2b241d' },
    { geo: new BoxGeometry(0.24, 0.04, 0.14).translate(0, 2.54, 0.31), color: '#181b20' },
    // Cantilevered tapered mast arm tilted slightly upward (-X over lanes) + mounting gusset
    { geo: new CylinderGeometry(0.062, 0.095, 7.45, 8).rotateZ(Math.PI / 2 - 0.055).translate(-3.68, 5.65, 0), color: '#2b3038' },
    { geo: new CylinderGeometry(0.14, 0.14, 0.28, 8).translate(0, 5.45, 0), color: '#1f2329' },
    { geo: new BoxGeometry(1.05, 0.07, 0.08).rotateZ(-0.42).translate(-0.46, 5.26, 0), color: '#242930' },
    // Highway green street-name sign blade mounted along the mast arm
    { geo: new BoxGeometry(2.22, 0.48, 0.03).translate(-3.45, 5.64, 0.07), color: '#dbe2ea' },
    { geo: new BoxGeometry(2.14, 0.41, 0.04).translate(-3.45, 5.64, 0.08), color: '#145c38' },
    // Overhead head hanger bracket + pole-side mounting brackets
    { geo: new CylinderGeometry(0.04, 0.04, 0.26, 6).translate(overheadX, 5.74, 0), color: '#1e2228' },
    { geo: new BoxGeometry(0.32, 0.05, 0.06).translate(-0.18, 3.88, 0), color: '#232830' },
    { geo: new BoxGeometry(0.32, 0.05, 0.06).translate(-0.18, 2.96, 0), color: '#232830' },
  ];

  // Primary overhead 3-lens signal head + secondary lower pole-side 3-lens signal head
  pushSignalHousingParts(poleParts, overheadX, 5.02, 0.46, 1.24, 0.28, 0.24, 0.135, overheadLensYs);
  pushSignalHousingParts(poleParts, poleX, 3.42, 0.36, 0.98, 0.24, 0.20, 0.105, poleLensYs);

  const poleGeo = mergeColored(poleParts);
  const poleMat = patchCityMaterial(new MeshStandardMaterial({ vertexColors: true, roughness: 0.52, metalness: 0.48 }), { key: 'prop' });

  const makeLensGeo = (idx: 0 | 1 | 2): BufferGeometry => {
    const g1 = new CylinderGeometry(0.135, 0.135, 0.045, 12).rotateX(Math.PI / 2).translate(overheadX, overheadLensYs[idx], 0.205);
    const g2 = new CylinderGeometry(0.105, 0.105, 0.04, 12).rotateX(Math.PI / 2).translate(poleX, poleLensYs[idx], 0.18);
    const merged = mergeGeometries([g1, g2], false);
    g1.dispose();
    g2.dispose();
    if (!merged) throw new Error('buildSignals: failed to merge lens geometry');
    return merged;
  };

  const headMat = new MeshBasicMaterial({ color: 0xffffff });
  const count = Math.max(1, items.length);
  const poles = new InstancedMesh(poleGeo, poleMat, count);
  const redHeads = new InstancedMesh(makeLensGeo(0), headMat, count);
  const yellowHeads = new InstancedMesh(makeLensGeo(1), headMat, count);
  const greenHeads = new InstancedMesh(makeLensGeo(2), headMat, count);
  poles.count = redHeads.count = yellowHeads.count = greenHeads.count = items.length;

  items.forEach((it, idx) => {
    _q.setFromAxisAngle(new Vector3(0, 1, 0), it.yaw);
    _p.set(it.x, terrain.height(it.x, it.z) + CURB_HEIGHT, it.z);
    _m.compose(_p, _q, _s.set(1, 1, 1));
    poles.setMatrixAt(idx, _m);
    redHeads.setMatrixAt(idx, _m);
    yellowHeads.setMatrixAt(idx, _m);
    greenHeads.setMatrixAt(idx, _m);
    redHeads.setColorAt(idx, _c.setRGB(1, 0.07, 0.04));
    yellowHeads.setColorAt(idx, _c.setRGB(0.07, 0.052, 0.008));
    greenHeads.setColorAt(idx, _c.setRGB(0.012, 0.055, 0.025));
  });
  poles.castShadow = true;
  poles.computeBoundingSphere();
  redHeads.computeBoundingSphere();
  yellowHeads.computeBoundingSphere();
  greenHeads.computeBoundingSphere();
  return { poles, redHeads, yellowHeads, greenHeads, headMat, entries: items.map((i) => i.e) };
}

/* ------------------------------------------------------------- light maps */

export interface LightMaps {
  lamp: CanvasTexture;
  neon: CanvasTexture;
  bounds: Vector4;
}

/** Bake top-down street-light and neon spill maps sampled by every city shader. */
export function bakeLightMaps(layout: CityLayout, lampPoints: { x: number; z: number }[], signs: SignSpec[]): LightMaps {
  const min = -layout.edge - 12;
  const size = (layout.edge + 12) * 2;
  const px = Math.min(4096, Math.max(1024, Math.ceil(size * 3)));
  const ppu = px / size;

  const make = (): [HTMLCanvasElement, CanvasRenderingContext2D] => {
    const c = document.createElement('canvas');
    c.width = c.height = px;
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, px, px);
    ctx.globalCompositeOperation = 'lighter';
    return [c, ctx];
  };

  const [lc, lctx] = make();
  const lr = 13.5 * ppu;
  for (const p of lampPoints) {
    const x = (p.x - min) * ppu;
    const y = (p.z - min) * ppu;
    const g = lctx.createRadialGradient(x, y, 0, x, y, lr);
    g.addColorStop(0, 'rgba(255,255,255,0.92)');
    g.addColorStop(0.22, 'rgba(255,255,255,0.52)');
    g.addColorStop(0.50, 'rgba(255,255,255,0.16)');
    g.addColorStop(0.76, 'rgba(255,255,255,0.04)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    lctx.fillStyle = g;
    lctx.fillRect(x - lr, y - lr, lr * 2, lr * 2);
  }

  const [nc, nctx] = make();
  const nr = 7.5 * ppu;
  for (const s of signs) {
    const x = (s.gx - min) * ppu;
    const y = (s.gz - min) * ppu;
    const r = Math.round(Math.min(1, s.color.r) * 255);
    const gg = Math.round(Math.min(1, s.color.g) * 255);
    const b = Math.round(Math.min(1, s.color.b) * 255);
    const g = nctx.createRadialGradient(x, y, 0, x, y, nr);
    g.addColorStop(0, `rgba(${r},${gg},${b},0.9)`);
    g.addColorStop(0.5, `rgba(${r},${gg},${b},0.3)`);
    g.addColorStop(1, `rgba(${r},${gg},${b},0)`);
    nctx.fillStyle = g;
    nctx.fillRect(x - nr, y - nr, nr * 2, nr * 2);
  }

  const toTex = (c: HTMLCanvasElement): CanvasTexture => {
    const t = new CanvasTexture(c);
    t.flipY = false;
    t.minFilter = LinearFilter;
    t.magFilter = LinearFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  };
  return { lamp: toTex(lc), neon: toTex(nc), bounds: new Vector4(min, min, size, size) };
}

/* ------------------------------------------------------------ parked cars */

const PARKED_KINDS: VehicleKind[] = [0, 2, 3, 4]; // Sedan, SUV, Pickup, Delivery Van
const PARKED_WEIGHTS = [0.46, 0.28, 0.16, 0.10];
const PARKED_LENGTHS: Record<number, number> = { 0: 4.66, 2: 4.84, 3: 5.52, 4: 5.48 };
const PARKED_PAINT = [
  '#eceef0',
  '#191c22',
  '#b4bac2',
  '#5c636e',
  '#1e385c',
  '#8c1d24',
  '#b8a88e',
  '#2c4736',
  '#4e334a',
  '#376282',
  '#45352b',
];
const PARKED_VAN_PAINT = ['#eceef0', '#d6dae0', '#233b60', '#48505a'];

interface ParkedPlacement {
  kindIdx: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  color: Color;
}

/** Instanced parked vehicles lining curbside parking bays along every city block. */
export function buildParkedCars(layout: CityLayout, terrain: TerrainField, rng: RNG): Group {
  const group = new Group();
  group.name = 'parked-cars';

  const curbClear = 9.5;
  const bayStep = 7.6;
  const curbDist = layout.road / 2 - PARKING_OFFSET; // 9.0 - 7.65 = 1.35m from curb into road
  const placements: ParkedPlacement[] = [];
  const counts = [0, 0, 0, 0];

  for (const blk of layout.blocks) {
    const sides = [
      { ax: blk.x0, az: blk.z0, bx: blk.x1, bz: blk.z0, nx: 0, nz: -1 },
      { ax: blk.x0, az: blk.z1, bx: blk.x1, bz: blk.z1, nx: 0, nz: 1 },
      { ax: blk.x0, az: blk.z0, bx: blk.x0, bz: blk.z1, nx: -1, nz: 0 },
      { ax: blk.x1, az: blk.z0, bx: blk.x1, bz: blk.z1, nx: 1, nz: 0 },
    ];
    const occProb = blk.density > 0.65 ? 0.65 : blk.kind === 'park' ? 0.42 : 0.54;

    for (const sd of sides) {
      const len = Math.hypot(sd.bx - sd.ax, sd.bz - sd.az);
      if (len < curbClear * 2 + 4) continue;
      const ux = (sd.bx - sd.ax) / len;
      const uz = (sd.bz - sd.az) / len;
      // Right-hand traffic direction along curb with outward normal (nx, nz): (-nz, nx)
      const fx = -sd.nz;
      const fz = sd.nx;
      const baseYaw = Math.atan2(fx, fz);

      for (let s = curbClear; s <= len - curbClear; s += bayStep) {
        if (!rng.chance(occProb)) continue;
        const kindIdx = rng.weighted([0, 1, 2, 3], PARKED_WEIGHTS);
        const kind = PARKED_KINDS[kindIdx];
        const latJitter = rng.range(-0.08, 0.08);
        const alongJitter = rng.range(-0.55, 0.55);
        const x = sd.ax + ux * (s + alongJitter) + sd.nx * (curbDist + latJitter);
        const z = sd.az + uz * (s + alongJitter) + sd.nz * (curbDist + latJitter);
        const yaw = baseYaw + rng.range(-0.025, 0.025);
        const half = (PARKED_LENGTHS[kind] ?? 4.7) * 0.4;
        const dirX = Math.sin(yaw);
        const dirZ = Math.cos(yaw);
        const hf = terrain.height(x + dirX * half, z + dirZ * half);
        const hb = terrain.height(x - dirX * half, z - dirZ * half);
        const y = (hf + hb) / 2 + 0.02;
        const pitch = -Math.atan2(hf - hb, half * 2);

        const hex = rng.pick(kind === 4 ? PARKED_VAN_PAINT : PARKED_PAINT);
        const color = new Color(hex).offsetHSL(0, 0, rng.range(-0.025, 0.025));
        counts[kindIdx]++;
        placements.push({ kindIdx, x, y, z, yaw, pitch, color });
      }
    }
  }

  const allBundles = createVehicleBundles();
  const vehTex = getVehicleTextures();
  const wheelMat = patchCityMaterial(
    new MeshStandardMaterial({ map: vehTex.wheel, roughness: 0.62, metalness: 0.28 }),
    { key: 'veh-wheel' },
  );

  const bodies: InstancedMesh[] = [];
  const wheels: InstancedMesh[] = [];
  const slots = [0, 0, 0, 0];

  PARKED_KINDS.forEach((kind, kIdx) => {
    const bundle = allBundles[kind];
    const cap = Math.max(1, counts[kIdx]);
    const bodyMat = patchCityMaterial(
      new MeshStandardMaterial({ color: 0xffffff, roughness: 0.28, metalness: 0.42 }),
      { key: `veh-wrap-${kind}`, vehicleWrap: vehTex.wraps[kind] },
    );
    const body = new InstancedMesh(bundle.body, bodyMat, cap);
    const wheelMesh = new InstancedMesh(bundle.wheel, wheelMat, Math.max(1, counts[kIdx] * 4));
    body.count = counts[kIdx];
    wheelMesh.count = counts[kIdx] * 4;
    for (const m of [body, wheelMesh]) {
      m.castShadow = true;
      m.receiveShadow = true;
      m.frustumCulled = false;
    }
    bodies.push(body);
    wheels.push(wheelMesh);
    group.add(body, wheelMesh);
  });

  // Dispose unused geometries from bundles not attached to parked meshes
  allBundles.forEach((bundle, idx) => {
    if (!PARKED_KINDS.includes(idx as VehicleKind)) {
      bundle.body.dispose();
      bundle.wheel.dispose();
    }
    bundle.headlights.dispose();
    bundle.taillights.dispose();
    bundle.sign?.dispose();
    bundle.lightbarRed?.dispose();
    bundle.lightbarBlue?.dispose();
    bundle.wheelDual?.dispose();
  });

  const wLocal = new Matrix4();
  const wWorld = new Matrix4();
  const wPos = new Vector3();
  const wQuat = new Quaternion();
  const wScale = new Vector3(1, 1, 1);

  for (const p of placements) {
    const slot = slots[p.kindIdx]++;
    const bundle = allBundles[PARKED_KINDS[p.kindIdx]];
    _e.set(p.pitch, p.yaw, 0, 'YXZ');
    _q.setFromEuler(_e);
    _p.set(p.x, p.y, p.z);
    _m.compose(_p, _q, _s.set(1, 1, 1));
    bodies[p.kindIdx].setMatrixAt(slot, _m);
    bodies[p.kindIdx].setColorAt(slot, p.color);

    let wi = slot * 4;
    for (const az of bundle.axleZs) {
      for (const side of [-1, 1]) {
        wLocal.compose(wPos.set(side * bundle.halfTrack, bundle.wheelRadius, az), wQuat, wScale);
        wWorld.multiplyMatrices(_m, wLocal);
        wheels[p.kindIdx].setMatrixAt(wi++, wWorld);
      }
    }
  }

  for (let k = 0; k < PARKED_KINDS.length; k++) {
    if (counts[k] === 0) continue;
    bodies[k].instanceMatrix.needsUpdate = true;
    if (bodies[k].instanceColor) bodies[k].instanceColor!.needsUpdate = true;
    wheels[k].instanceMatrix.needsUpdate = true;
  }

  return group;
}
