import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Euler,
  Group,
  InstancedMesh,
  Material,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Vector3,
} from 'three';
import { BIKE_LANE_OFFSET, JUNCTION_CLEAR } from '../config';
import { CullVolume, ZERO_MATRIX } from '../core/culling';
import { damp } from '../core/math';
import { RNG } from '../core/rng';
import { City } from '../generator/city';
import { patchCityMaterial } from '../generator/cityMaterials';
import { mergeColored } from '../generator/geometry';
import { AtmosphereState } from '../lighting/atmosphere';
import type { Pedestrians } from './pedestrians';
import { RoadGraph, SignalSystem } from './roadGraph';
import type { Traffic } from './traffic';

interface Cyclist {
  leg: 'edge' | 'turn';
  a: number;
  b: number;
  c: number;
  axis: 'x' | 'z';
  p0x: number;
  p0z: number;
  p1x: number;
  p1z: number;
  p2x: number;
  p2z: number;
  len: number;
  t: number;
  speed: number;
  cruise: number;
  x: number;
  y: number;
  z: number;
  fx: number;
  fz: number;
  yaw: number;
  pitch: number;
  lean: number;
  wheelAngle: number;
  steerAngle: number;
  crankPhase: number;
  frameColor: Color;
  jacketColor: Color;
  helmetColor: Color;
}

const WHEEL_R = 0.34;
const FRONT_Z = 0.54;
const REAR_Z = -0.54;
const CELL = 14;

const FRAME_PALETTE = ['#e63946', '#219ebc', '#f4a261', '#2a9d8f', '#e9c46a', '#dde2e8', '#22262d', '#8338ec'];
const JACKET_PALETTE = ['#2b6cb0', '#d97706', '#2f855a', '#c53030', '#4a5568', '#1a202c', '#dd6b20', '#7c3aed'];
const HELMET_PALETTE = ['#f8fafc', '#181a20', '#ef4444', '#facc15', '#38bdf8', '#22c55e'];
const SKIN_PALETTE = ['#f2d2bd', '#e5b899', '#d4a07a', '#b87e58', '#8f5c3e'];
const PANTS_COLOR = '#1d212b';

const _root = new Matrix4();
const _local = new Matrix4();
const _part = new Matrix4();
const _q = new Quaternion();
const _ql = new Quaternion();
const _e = new Euler(0, 0, 0, 'YXZ');
const _el = new Euler(0, 0, 0, 'YXZ');
const _p = new Vector3();
const _s = new Vector3(1, 1, 1);

function tubeBetween(
  r: number,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
): BufferGeometry {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dz = z1 - z0;
  const len = Math.max(0.02, Math.hypot(dx, dy, dz));
  const geo = new CylinderGeometry(r, r, len, 6);
  const up = new Vector3(0, 1, 0);
  const dir = new Vector3(dx / len, dy / len, dz / len);
  const q = new Quaternion().setFromUnitVectors(up, dir);
  geo.applyQuaternion(q);
  geo.translate((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5);
  return geo;
}

function buildBikeFrameGeo(): BufferGeometry {
  const DARK = '#1b1d22';
  const SILVER = '#c8cfd6';
  const PAINT = '#ffffff';
  return mergeColored([
    // Diamond main frame (white-tinted by per-instance frameColor)
    { geo: tubeBetween(0.018, 0, 0.31, -0.05, 0, 0.85, -0.22), color: PAINT }, // seat tube
    { geo: tubeBetween(0.020, 0, 0.31, -0.05, 0, 0.80, 0.38), color: PAINT }, // down tube
    { geo: tubeBetween(0.018, 0, 0.85, -0.22, 0, 0.82, 0.38), color: PAINT }, // top tube
    { geo: tubeBetween(0.013, 0, 0.31, -0.05, 0, 0.34, REAR_Z), color: PAINT }, // chainstay
    { geo: tubeBetween(0.012, 0, 0.83, -0.22, 0, 0.34, REAR_Z), color: PAINT }, // seatstay
    // Head tube, stem & saddle
    { geo: tubeBetween(0.022, 0, 0.77, 0.38, 0, 0.88, 0.39), color: DARK },
    { geo: tubeBetween(0.016, 0, 0.88, 0.39, 0, 0.96, 0.43), color: SILVER },
    { geo: new BoxGeometry(0.46, 0.028, 0.032).translate(0, 0.97, 0.44), color: DARK }, // handlebars
    { geo: new BoxGeometry(0.04, 0.04, 0.11).translate(-0.22, 0.97, 0.44), color: DARK },
    { geo: new BoxGeometry(0.04, 0.04, 0.11).translate(0.22, 0.97, 0.44), color: DARK },
    { geo: new BoxGeometry(0.13, 0.05, 0.25).translate(0, 0.93, -0.23), color: DARK }, // saddle
    { geo: new CylinderGeometry(0.09, 0.09, 0.02, 10).rotateZ(Math.PI / 2).translate(0, 0.31, -0.05), color: SILVER },
  ]);
}

function buildBikeWheelGeo(): BufferGeometry {
  const TIRE = '#141519';
  const RIM = '#c8cfd6';
  const parts: { geo: BufferGeometry; color: string }[] = [
    { geo: new TorusGeometry(WHEEL_R - 0.024, 0.024, 8, 20).rotateY(Math.PI / 2), color: TIRE },
    { geo: new TorusGeometry(WHEEL_R - 0.045, 0.011, 6, 20).rotateY(Math.PI / 2), color: RIM },
    { geo: new CylinderGeometry(0.025, 0.025, 0.055, 8).rotateZ(Math.PI / 2), color: RIM },
  ];
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 4;
    parts.push({
      geo: new BoxGeometry(0.008, (WHEEL_R - 0.05) * 2, 0.010).rotateX(a),
      color: RIM,
    });
  }
  return mergeColored(parts);
}

function buildRiderBodyGeo(skin: string): BufferGeometry {
  const JACKET = '#ffffff';
  return mergeColored([
    // Pelvis + forward-leaning jacketed torso
    { geo: new BoxGeometry(0.28, 0.12, 0.20).translate(0, 0.98, -0.21), color: PANTS_COLOR },
    { geo: new BoxGeometry(0.32, 0.48, 0.19).rotateX(0.50).translate(0, 1.21, -0.09), color: JACKET },
    // Neck + head
    { geo: new CylinderGeometry(0.05, 0.06, 0.10, 8).translate(0, 1.46, 0.06), color: skin },
    { geo: new SphereGeometry(0.105, 10, 8).translate(0, 1.56, 0.09), color: skin },
    // Left & right arms reaching forward to handlebar grips
    { geo: tubeBetween(0.042, -0.17, 1.37, -0.01, -0.22, 0.99, 0.43), color: JACKET },
    { geo: tubeBetween(0.042, 0.17, 1.37, -0.01, 0.22, 0.99, 0.43), color: JACKET },
    { geo: new SphereGeometry(0.036, 6, 6).translate(-0.22, 0.98, 0.43), color: skin },
    { geo: new SphereGeometry(0.036, 6, 6).translate(0.22, 0.98, 0.43), color: skin },
  ]);
}

function buildHelmetGeo(): BufferGeometry {
  return new SphereGeometry(0.122, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.58)
    .scale(0.95, 0.92, 1.15)
    .translate(0, 1.58, 0.09);
}

function buildCyclistLegGeo(): BufferGeometry {
  return mergeColored([
    { geo: new BoxGeometry(0.11, 0.54, 0.12).translate(0, -0.27, 0), color: PANTS_COLOR },
    { geo: new BoxGeometry(0.10, 0.07, 0.18).translate(0, -0.57, 0.03), color: '#141518' },
  ]);
}

/** Instanced bicyclists riding in protected green bike lanes, obeying signals and yielding to crosswalk pedestrians. */
export class Bicyclists {
  readonly group = new Group();
  readonly count: number;

  private readonly graph: RoadGraph;
  private readonly rng: RNG;
  private readonly cyclists: Cyclist[] = [];

  private readonly frames: InstancedMesh;
  private readonly riders: InstancedMesh;
  private readonly helmets: InstancedMesh;
  private readonly wheels: InstancedMesh;
  private readonly legs: InstancedMesh;
  private readonly heads: InstancedMesh;
  private readonly tails: InstancedMesh;

  private readonly headMat: MeshBasicMaterial;
  private readonly tailMat: MeshBasicMaterial;

  private readonly gridMin: number;
  private readonly gridDim: number;
  private readonly cellHead: Int32Array;
  private readonly cellNext: Int32Array;

  constructor(private readonly city: City, density: number, seed: string, explicitCount?: number) {
    this.group.name = 'bicyclists';
    this.graph = new RoadGraph(city.layout);
    this.rng = new RNG(`${seed}:bikes`);

    const layout = city.layout;
    const segLen = layout.blockSize + layout.road - 2 * JUNCTION_CLEAR;
    const target =
      explicitCount !== undefined
        ? Math.max(0, explicitCount)
        : Math.min(260, Math.round(density * layout.blocks.length * 1.8));

    this.spawn(target, segLen);
    this.count = this.cyclists.length;

    const cap = Math.max(1, this.count);
    const baseMat = patchCityMaterial(new MeshStandardMaterial({ vertexColors: true, roughness: 0.58, metalness: 0.25 }), {
      key: 'bike-body',
    });
    const clothMat = patchCityMaterial(new MeshStandardMaterial({ vertexColors: true, roughness: 0.84, metalness: 0.04 }), {
      key: 'bike-rider',
    });
    const helmetMat = patchCityMaterial(new MeshStandardMaterial({ roughness: 0.36, metalness: 0.18 }), {
      key: 'bike-helmet',
    });
    this.headMat = new MeshBasicMaterial({ color: 0xffffff });
    this.tailMat = new MeshBasicMaterial({ color: 0xff2218 });

    const makeInst = (geo: BufferGeometry, mat: Material, instCount: number, shadows = true) => {
      const m = new InstancedMesh(geo, mat, Math.max(1, instCount));
      m.count = instCount;
      m.castShadow = shadows;
      m.receiveShadow = shadows;
      m.frustumCulled = false;
      return m;
    };

    this.frames = makeInst(buildBikeFrameGeo(), baseMat, cap);
    this.riders = makeInst(buildRiderBodyGeo(SKIN_PALETTE[1]), clothMat, cap);
    this.helmets = makeInst(buildHelmetGeo(), helmetMat, cap);
    this.wheels = makeInst(buildBikeWheelGeo(), baseMat, this.count * 2);
    this.legs = makeInst(buildCyclistLegGeo(), clothMat, this.count * 2);
    this.heads = makeInst(new BoxGeometry(0.06, 0.05, 0.06).translate(0, 0.93, 0.47), this.headMat, this.count, false);
    this.tails = makeInst(new BoxGeometry(0.05, 0.06, 0.04).translate(0, 0.89, -0.35), this.tailMat, this.count, false);

    for (let i = 0; i < this.cyclists.length; i++) {
      const c = this.cyclists[i];
      this.frames.setColorAt(i, c.frameColor);
      this.riders.setColorAt(i, c.jacketColor);
      this.helmets.setColorAt(i, c.helmetColor);
    }
    for (const m of [this.frames, this.riders, this.helmets]) {
      if (m.count > 0 && m.instanceColor) m.instanceColor.needsUpdate = true;
    }

    this.group.add(this.frames, this.riders, this.helmets, this.wheels, this.legs, this.heads, this.tails);

    this.gridMin = -layout.edge - 30;
    this.gridDim = Math.ceil((2 * (layout.edge + 30)) / CELL);
    this.cellHead = new Int32Array(this.gridDim * this.gridDim);
    this.cellNext = new Int32Array(cap);

    this.writeInstances({ headlights: 0, lampHeads: 0, lampColor: new Color(), neon: 0, night: 0, bloom: 0 });
  }

  private spawn(count: number, segLen: number): void {
    const slots: { a: number; b: number; t: number }[] = [];
    const directedEdges: { a: number; b: number }[] = [];
    const spacing = count > 600 ? 3.5 : 6.0;
    for (const node of this.graph.nodes) {
      for (const nb of node.neighbors) {
        directedEdges.push({ a: node.id, b: nb });
        for (let s = 3; s < segLen - 3; s += spacing) slots.push({ a: node.id, b: nb, t: s / segLen });
      }
    }
    this.rng.shuffle(slots);
    if (directedEdges.length > 0) {
      while (slots.length < count) {
        const edge = directedEdges[Math.floor(this.rng.next() * directedEdges.length)];
        slots.push({ a: edge.a, b: edge.b, t: this.rng.range(0.05, 0.95) });
      }
    }
    const total = Math.min(count, slots.length);
    for (let i = 0; i < total; i++) {
      const c: Cyclist = {
        leg: 'edge',
        a: 0,
        b: 0,
        c: 0,
        axis: 'x',
        p0x: 0,
        p0z: 0,
        p1x: 0,
        p1z: 0,
        p2x: 0,
        p2z: 0,
        len: 1,
        t: slots[i].t,
        speed: 0,
        cruise: this.rng.range(4.6, 6.6),
        x: 0,
        y: 0,
        z: 0,
        fx: 0,
        fz: 1,
        yaw: 0,
        pitch: 0,
        lean: 0,
        wheelAngle: this.rng.range(0, Math.PI * 2),
        steerAngle: 0,
        crankPhase: this.rng.range(0, Math.PI * 2),
        frameColor: new Color(this.rng.pick(FRAME_PALETTE)),
        jacketColor: new Color(this.rng.pick(JACKET_PALETTE)).offsetHSL(0, 0, this.rng.range(-0.04, 0.04)),
        helmetColor: new Color(this.rng.pick(HELMET_PALETTE)),
      };
      this.setEdgeLeg(c, slots[i].a, slots[i].b);
      c.speed = c.cruise * 0.7;
      this.cyclists.push(c);
      this.evaluate(c);
    }
  }

  private setEdgeLeg(c: Cyclist, a: number, b: number): void {
    const A = this.graph.nodes[a];
    const B = this.graph.nodes[b];
    const dx = Math.sign(B.x - A.x);
    const dz = Math.sign(B.z - A.z);
    const rx = -dz;
    const rz = dx;
    c.leg = 'edge';
    c.a = a;
    c.b = b;
    c.axis = dx !== 0 ? 'x' : 'z';
    c.p0x = A.x + dx * JUNCTION_CLEAR + rx * BIKE_LANE_OFFSET;
    c.p0z = A.z + dz * JUNCTION_CLEAR + rz * BIKE_LANE_OFFSET;
    c.p2x = B.x - dx * JUNCTION_CLEAR + rx * BIKE_LANE_OFFSET;
    c.p2z = B.z - dz * JUNCTION_CLEAR + rz * BIKE_LANE_OFFSET;
    c.p1x = (c.p0x + c.p2x) * 0.5;
    c.p1z = (c.p0z + c.p2z) * 0.5;
    c.len = Math.max(0.5, Math.hypot(c.p2x - c.p0x, c.p2z - c.p0z));
  }

  private setTurnLeg(c: Cyclist): void {
    const A = this.graph.nodes[c.a];
    const B = this.graph.nodes[c.b];
    const d1x = Math.sign(B.x - A.x);
    const d1z = Math.sign(B.z - A.z);
    const options = B.neighbors.filter((nb) => nb !== c.a);
    let nextNode = c.a;
    if (options.length) {
      const weights = options.map((nb) => {
        const N = this.graph.nodes[nb];
        const ex = Math.sign(N.x - B.x);
        const ez = Math.sign(N.z - B.z);
        if (ex === d1x && ez === d1z) return 0.65;
        const cross = d1x * ez - d1z * ex;
        return cross > 0 ? 0.25 : 0.10;
      });
      nextNode = this.rng.weighted(options, weights);
    }
    const C = this.graph.nodes[nextNode];
    const d2x = Math.sign(C.x - B.x);
    const d2z = Math.sign(C.z - B.z);
    const ex0 = B.x - d1x * JUNCTION_CLEAR - d1z * BIKE_LANE_OFFSET;
    const ez0 = B.z - d1z * JUNCTION_CLEAR + d1x * BIKE_LANE_OFFSET;
    const ex1 = B.x + d2x * JUNCTION_CLEAR - d2z * BIKE_LANE_OFFSET;
    const ez1 = B.z + d2z * JUNCTION_CLEAR + d2x * BIKE_LANE_OFFSET;

    c.leg = 'turn';
    c.c = nextNode;
    c.p0x = ex0;
    c.p0z = ez0;
    c.p2x = ex1;
    c.p2z = ez1;
    if (d1x === d2x && d1z === d2z) {
      c.p1x = (ex0 + ex1) * 0.5;
      c.p1z = (ez0 + ez1) * 0.5;
    } else if (d1x === -d2x && d1z === -d2z) {
      c.p1x = B.x + d1x * JUNCTION_CLEAR;
      c.p1z = B.z + d1z * JUNCTION_CLEAR;
    } else {
      const k = (ex1 - ex0) * d1x + (ez1 - ez0) * d1z;
      c.p1x = ex0 + d1x * k;
      c.p1z = ez0 + d1z * k;
    }

    let len = 0;
    let px = c.p0x;
    let pz = c.p0z;
    for (let s = 1; s <= 8; s++) {
      const t = s / 8;
      const u = 1 - t;
      const x = u * u * c.p0x + 2 * u * t * c.p1x + t * t * c.p2x;
      const z = u * u * c.p0z + 2 * u * t * c.p1z + t * t * c.p2z;
      len += Math.hypot(x - px, z - pz);
      px = x;
      pz = z;
    }
    c.len = Math.max(0.5, len);
  }

  private evaluate(c: Cyclist): void {
    const t = c.t;
    const u = 1 - t;
    c.x = u * u * c.p0x + 2 * u * t * c.p1x + t * t * c.p2x;
    c.z = u * u * c.p0z + 2 * u * t * c.p1z + t * t * c.p2z;
    let tx = 2 * u * (c.p1x - c.p0x) + 2 * t * (c.p2x - c.p1x);
    let tz = 2 * u * (c.p1z - c.p0z) + 2 * t * (c.p2z - c.p1z);
    const tl = Math.hypot(tx, tz);
    if (tl > 1e-5) {
      tx /= tl;
      tz /= tl;
      c.fx = tx;
      c.fz = tz;
    }
    c.yaw = Math.atan2(c.fx, c.fz);
    const terrain = this.city.terrain;
    const hf = terrain.height(c.x + c.fx * 0.6, c.z + c.fz * 0.6);
    const hb = terrain.height(c.x - c.fx * 0.6, c.z - c.fz * 0.6);
    c.y = (hf + hb) * 0.5 + 0.01;
    c.pitch = -Math.atan2(hf - hb, 1.2);
  }

  private buildHash(): void {
    this.cellHead.fill(-1);
    const d = this.gridDim;
    for (let i = 0; i < this.cyclists.length; i++) {
      const c = this.cyclists[i];
      const cx = Math.min(d - 1, Math.max(0, Math.floor((c.x - this.gridMin) / CELL)));
      const cz = Math.min(d - 1, Math.max(0, Math.floor((c.z - this.gridMin) / CELL)));
      const cell = cz * d + cx;
      this.cellNext[i] = this.cellHead[cell];
      this.cellHead[cell] = i;
    }
  }

  private leaderGap(c: Cyclist, idx: number): number {
    const d = this.gridDim;
    const qx = c.x + c.fx * 5;
    const qz = c.z + c.fz * 5;
    const ccx = Math.floor((qx - this.gridMin) / CELL);
    const ccz = Math.floor((qz - this.gridMin) / CELL);
    let best = Infinity;
    for (let oz = -1; oz <= 1; oz++) {
      const cz = ccz + oz;
      if (cz < 0 || cz >= d) continue;
      for (let ox = -1; ox <= 1; ox++) {
        const cx = ccx + ox;
        if (cx < 0 || cx >= d) continue;
        for (let j = this.cellHead[cz * d + cx]; j !== -1; j = this.cellNext[j]) {
          if (j === idx) continue;
          const o = this.cyclists[j];
          const rx = o.x - c.x;
          const rz = o.z - c.z;
          const along = rx * c.fx + rz * c.fz;
          if (along <= 0 || along > 14) continue;
          const lat = Math.abs(rz * c.fx - rx * c.fz);
          if (lat > 1.1) continue;
          if (o.fx * c.fx + o.fz * c.fz < 0.35) continue;
          const gap = along - 1.9;
          if (gap < best) best = gap;
        }
      }
    }
    return best;
  }

  setAmbientMode(enabled: boolean): void {
    const cast = !enabled;
    this.frames.castShadow = cast;
    this.riders.castShadow = cast;
    this.helmets.castShadow = cast;
    this.wheels.castShadow = cast;
    this.legs.castShadow = cast;
  }

  update(
    dt: number,
    time: number,
    atmo: AtmosphereState,
    signals: SignalSystem,
    traffic?: Traffic,
    pedestrians?: Pedestrians,
    cull?: CullVolume,
  ): void {
    if (this.count === 0) return;

    if (dt > 0) {
      this.buildHash();
      for (let i = 0; i < this.cyclists.length; i++) {
        const c = this.cyclists[i];
        let target = c.cruise;

        if (c.leg === 'edge') {
          const remaining = (1 - c.t) * c.len;
          const sig = signals.state(c.b, c.axis, time);
          if (sig === 'red' ? remaining > 0.2 || c.speed < 1.5 : sig === 'yellow' && remaining > 2.4) {
            target = Math.min(target, Math.sqrt(2 * 5.0 * Math.max(0, remaining - 0.6)));
          }
          if (remaining < 7) target = Math.min(target, 4.4 + Math.max(0, remaining) * 0.25);
        } else {
          target = Math.min(target, 4.6);
        }

        if (pedestrians) {
          const pedDist = pedestrians.queryRoadAhead(c.x, c.z, c.fx, c.fz, 7.5, 0.85);
          if (pedDist < Infinity) {
            const pGap = pedDist - 0.9;
            target = Math.min(target, pGap < 1.5 ? 0 : Math.sqrt(2 * 7.5 * Math.max(0, pGap - 0.9)));
          }
        }

        if (traffic && traffic.hasVehicleBlocking(c.x + c.fx * 2.2, c.z + c.fz * 2.2, 0.95)) {
          target = 0;
        }

        const gap = this.leaderGap(c, i);
        if (gap < Infinity) target = Math.min(target, Math.sqrt(2 * 6.5 * Math.max(0, gap - 1.1)));

        if (target > c.speed) c.speed = Math.min(target, c.speed + 2.8 * dt);
        else c.speed = Math.max(target, c.speed - 9.0 * dt);
        if (gap < 0.5) c.speed = 0;

        const prevYaw = c.yaw;
        c.t += (c.speed * dt) / c.len;
        let guard = 0;
        while (c.t >= 1 && guard++ < 4) {
          const carry = (c.t - 1) * c.len;
          if (c.leg === 'edge') this.setTurnLeg(c);
          else this.setEdgeLeg(c, c.b, c.c);
          c.t = carry / c.len;
        }
        this.evaluate(c);

        c.wheelAngle = (c.wheelAngle + (c.speed * dt) / WHEEL_R) % (Math.PI * 2000);
        c.crankPhase = (c.crankPhase + (c.speed * dt) / (WHEEL_R * 1.35)) % (Math.PI * 2000);
        const dyaw = Math.atan2(Math.sin(c.yaw - prevYaw), Math.cos(c.yaw - prevYaw));
        const yawRate = dyaw / Math.max(dt, 0.001);
        const targetSteer = c.speed > 0.2 ? Math.max(-0.42, Math.min(0.42, yawRate * 0.35)) : 0;
        c.steerAngle = damp(c.steerAngle, targetSteer, 10, dt);
        c.lean = damp(c.lean, Math.max(-0.18, Math.min(0.18, -yawRate * 0.14)), 8, dt);
      }
    }

    this.writeInstances(atmo, cull);
  }

  private writeInstances(atmo: AtmosphereState, cull?: CullVolume): void {
    this.headMat.color.setRGB(1, 0.96, 0.86).multiplyScalar(0.4 + atmo.headlights * 1.5);
    this.tailMat.color.setRGB(1.0, 0.08, 0.05).multiplyScalar(0.55 + atmo.night * 1.45);
    const maxDistSq = 135 * 135;

    for (let i = 0; i < this.cyclists.length; i++) {
      const c = this.cyclists[i];
      if (cull && !cull.isVisible(c.x, c.y + 0.9, c.z, 3.5, maxDistSq)) {
        this.frames.setMatrixAt(i, ZERO_MATRIX);
        this.riders.setMatrixAt(i, ZERO_MATRIX);
        this.helmets.setMatrixAt(i, ZERO_MATRIX);
        this.heads.setMatrixAt(i, ZERO_MATRIX);
        this.tails.setMatrixAt(i, ZERO_MATRIX);
        this.wheels.setMatrixAt(i * 2, ZERO_MATRIX);
        this.wheels.setMatrixAt(i * 2 + 1, ZERO_MATRIX);
        this.legs.setMatrixAt(i * 2, ZERO_MATRIX);
        this.legs.setMatrixAt(i * 2 + 1, ZERO_MATRIX);
        continue;
      }
      _e.set(c.pitch, c.yaw, c.lean, 'YXZ');
      _q.setFromEuler(_e);
      _p.set(c.x, c.y, c.z);
      _root.compose(_p, _q, _s);

      this.frames.setMatrixAt(i, _root);
      this.riders.setMatrixAt(i, _root);
      this.helmets.setMatrixAt(i, _root);
      this.heads.setMatrixAt(i, _root);
      this.tails.setMatrixAt(i, _root);

      // Rear & front wheels
      _el.set(c.wheelAngle, 0, 0, 'YXZ');
      _ql.setFromEuler(_el);
      _local.compose(_p.set(0, WHEEL_R, REAR_Z), _ql, _s);
      _part.multiplyMatrices(_root, _local);
      this.wheels.setMatrixAt(i * 2, _part);

      _el.set(c.wheelAngle, c.steerAngle, 0, 'YXZ');
      _ql.setFromEuler(_el);
      _local.compose(_p.set(0, WHEEL_R, FRONT_Z), _ql, _s);
      _part.multiplyMatrices(_root, _local);
      this.wheels.setMatrixAt(i * 2 + 1, _part);

      // Left & right pedaling legs pivoting from hip
      const lAngle = -0.18 + Math.sin(c.crankPhase) * 0.42;
      const rAngle = -0.18 + Math.sin(c.crankPhase + Math.PI) * 0.42;
      _el.set(lAngle, 0, 0, 'YXZ');
      _ql.setFromEuler(_el);
      _local.compose(_p.set(0.095, 0.94, -0.21), _ql, _s);
      _part.multiplyMatrices(_root, _local);
      this.legs.setMatrixAt(i * 2, _part);

      _el.set(rAngle, 0, 0, 'YXZ');
      _ql.setFromEuler(_el);
      _local.compose(_p.set(-0.095, 0.94, -0.21), _ql, _s);
      _part.multiplyMatrices(_root, _local);
      this.legs.setMatrixAt(i * 2 + 1, _part);
    }

    for (const m of [this.frames, this.riders, this.helmets, this.wheels, this.legs, this.heads, this.tails]) {
      if (m.count > 0) m.instanceMatrix.needsUpdate = true;
    }
  }

  dispose(): void {
    this.group.traverse((o) => {
      const mesh = o as Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material as Material | Material[] | undefined;
      if (mat) (Array.isArray(mat) ? mat : [mat]).forEach((x) => x.dispose());
      if ((o as InstancedMesh).isInstancedMesh) (o as InstancedMesh).dispose();
    });
  }
}
