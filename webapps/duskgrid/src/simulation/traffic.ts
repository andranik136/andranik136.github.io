import {
  AdditiveBlending,
  Color,
  Euler,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  Raycaster,
  TorusGeometry,
  Vector3,
} from 'three';
import { JUNCTION_CLEAR, LANE_OFFSET } from '../config';
import { CullVolume, ZERO_MATRIX } from '../core/culling';
import { RNG } from '../core/rng';
import { City } from '../generator/city';
import { patchCityMaterial } from '../generator/cityMaterials';
import { surfaceQuaternion } from '../generator/geometry';
import { AtmosphereState } from '../lighting/atmosphere';
import { RoadGraph, SignalSystem } from './roadGraph';
import type { Pedestrians } from './pedestrians';
import {
  createBeamTexture,
  createVehicleBundles,
  getVehicleTextures,
  VehicleKind,
} from './vehicleGeometry';

interface VehicleType {
  name: string;
  mesh: VehicleKind;
  w: number;
  h: number;
  l: number;
  speed: number;
  weight: number;
  color?: string;
}

const TYPES: VehicleType[] = [
  { name: 'Sedan', mesh: 0, w: 1.84, h: 1.44, l: 4.66, speed: 11.2, weight: 0.27 },
  { name: 'Taxi', mesh: 1, w: 1.86, h: 1.50, l: 4.72, speed: 11.8, weight: 0.14, color: '#f0b414' },
  { name: 'SUV', mesh: 2, w: 1.98, h: 1.74, l: 4.84, speed: 10.6, weight: 0.17 },
  { name: 'Pickup', mesh: 3, w: 2.02, h: 1.84, l: 5.52, speed: 10.2, weight: 0.11 },
  { name: 'Delivery Van', mesh: 4, w: 2.08, h: 2.40, l: 5.48, speed: 9.4, weight: 0.10 },
  { name: 'City Bus', mesh: 5, w: 2.55, h: 3.12, l: 11.4, speed: 8.2, weight: 0.06, color: '#2b66cc' },
  { name: 'Police Cruiser', mesh: 6, w: 1.88, h: 1.54, l: 4.78, speed: 12.2, weight: 0.07, color: '#edf0f4' },
  { name: 'Pizza Delivery', mesh: 7, w: 1.78, h: 1.52, l: 4.28, speed: 11.4, weight: 0.08, color: '#d43124' },
];

const PAINT = [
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
const VAN_PAINT = ['#eceef0', '#eceef0', '#d6dae0', '#233b60', '#48505a'];

export type TurnKind = 'straight' | 'right' | 'left' | 'uturn';

export interface Vehicle {
  id: number;
  type: VehicleType;
  color: Color;
  kind: VehicleKind;
  slot: number;
  leg: 'edge' | 'turn';
  turnKind: TurnKind;
  nextTurnKind: TurnKind;
  nextC: number;
  inDx: number;
  inDz: number;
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
  wheelAngle: number;
  steerAngle: number;
  braking: boolean;
  stuck: number;
  ghost: number;
}

interface WheelMeta {
  radius: number;
  halfTrack: number;
  axleZs: [number, number];
  dualRear: boolean;
}

const _m = new Matrix4();
const _wLocal = new Matrix4();
const _wWorld = new Matrix4();
const _q = new Quaternion();
const _wq = new Quaternion();
const _e = new Euler(0, 0, 0, 'YXZ');
const _we = new Euler(0, 0, 0, 'YXZ');
const _p = new Vector3();
const _wp = new Vector3();
const _s = new Vector3();
const _ws = new Vector3(1, 1, 1);
const _c = new Color();
const CELL = 14;

/** Instanced traffic: lane following, junction turns, signals, car-following and lights. */
export class Traffic {
  readonly group = new Group();
  readonly vehicles: Vehicle[] = [];
  readonly signals: SignalSystem;
  selected = -1;
  hiddenVehicle = -1;
  showMarker = true;

  private readonly graph: RoadGraph;
  private readonly rng: RNG;
  private readonly bodies: InstancedMesh[];
  private readonly wheels: InstancedMesh[];
  private readonly rearDualWheels: (InstancedMesh | null)[];
  private readonly wheelMeta: WheelMeta[] = [];
  private readonly heads: InstancedMesh[];
  private readonly tails: InstancedMesh[];
  private readonly signs: (InstancedMesh | null)[];
  private readonly lightbarReds: (InstancedMesh | null)[];
  private readonly lightbarBlues: (InstancedMesh | null)[];
  private readonly slotToVehicle: number[][] = [[], [], [], [], [], [], [], []];
  private readonly beams: InstancedMesh;
  private readonly headMat: MeshBasicMaterial;
  private readonly tailMat: MeshBasicMaterial;
  private readonly signMat: MeshBasicMaterial;
  private readonly policeRedMat: MeshBasicMaterial;
  private readonly policeBlueMat: MeshBasicMaterial;
  private readonly beamMat: MeshBasicMaterial;
  private readonly marker: Mesh;
  private readonly brakeOn = new Color(2.4, 0.12, 0.05);
  private readonly brakeOff = new Color(0.85, 0.04, 0.02);

  // spatial hash
  private readonly gridMin: number;
  private readonly gridDim: number;
  private readonly cellHead: Int32Array;
  private readonly cellNext: Int32Array;

  constructor(private readonly city: City, density: number, seed: string, explicitCount?: number) {
    this.group.name = 'traffic';
    this.graph = new RoadGraph(city.layout);
    this.rng = new RNG(`${seed}:traffic`);
    this.signals = new SignalSystem(this.graph, new RNG(`${seed}:signals`));

    const layout = city.layout;
    const dirEdges = 4 * layout.n * (layout.n + 1);
    const segLen = layout.blockSize + layout.road - 2 * JUNCTION_CLEAR;
    const count =
      explicitCount !== undefined
        ? Math.max(0, explicitCount)
        : Math.min(900, Math.round(density * dirEdges * Math.max(0.6, segLen / 30)));
    this.spawn(count, segLen);

    // Simplified GTA 3-style UV-wrapped single body mesh + separate rotating UV-mapped wheels + emissive light overlays.
    const bundles = createVehicleBundles();
    const vehTex = getVehicleTextures();
    const wheelMat = patchCityMaterial(
      new MeshStandardMaterial({ map: vehTex.wheel, roughness: 0.62, metalness: 0.28 }),
      { key: 'veh-wheel' },
    );
    this.headMat = new MeshBasicMaterial({ color: 0xffffff });
    this.tailMat = new MeshBasicMaterial({ color: 0xffffff });
    this.signMat = new MeshBasicMaterial({ color: 0xffb838 });
    this.policeRedMat = new MeshBasicMaterial({ color: 0xff2222 });
    this.policeBlueMat = new MeshBasicMaterial({ color: 0x2288ff });

    const counts = [0, 0, 0, 0, 0, 0, 0, 0];
    for (const v of this.vehicles) counts[v.kind]++;

    this.bodies = [];
    this.wheels = [];
    this.rearDualWheels = [];
    this.heads = [];
    this.tails = [];
    this.signs = [];
    this.lightbarReds = [];
    this.lightbarBlues = [];

    bundles.forEach((bundle, k) => {
      this.wheelMeta.push({
        radius: bundle.wheelRadius,
        halfTrack: bundle.halfTrack,
        axleZs: bundle.axleZs,
        dualRear: bundle.dualRear,
      });

      const cap = Math.max(1, counts[k]);
      const bodyMat = patchCityMaterial(
        new MeshStandardMaterial({ color: 0xffffff, roughness: 0.28, metalness: 0.42 }),
        { key: `veh-wrap-${k}`, vehicleWrap: vehTex.wraps[k] },
      );
      const body = new InstancedMesh(bundle.body, bodyMat, cap);
      const wheelPerVeh = bundle.dualRear ? 2 : 4;
      const wheelMesh = new InstancedMesh(bundle.wheel, wheelMat, Math.max(1, counts[k] * wheelPerVeh));
      const head = new InstancedMesh(bundle.headlights, this.headMat, cap);
      const tail = new InstancedMesh(bundle.taillights, this.tailMat, cap);
      body.count = counts[k];
      body.castShadow = true;
      body.receiveShadow = true;
      body.frustumCulled = false;
      wheelMesh.count = counts[k] * wheelPerVeh;
      wheelMesh.castShadow = true;
      wheelMesh.receiveShadow = true;
      wheelMesh.frustumCulled = false;
      for (const m of [head, tail]) {
        m.count = counts[k];
        m.frustumCulled = false;
      }
      this.bodies.push(body);
      this.wheels.push(wheelMesh);
      this.heads.push(head);
      this.tails.push(tail);
      this.group.add(body, wheelMesh, head, tail);

      if (bundle.dualRear && bundle.wheelDual) {
        const dualMesh = new InstancedMesh(bundle.wheelDual, wheelMat, Math.max(1, counts[k] * 2));
        dualMesh.count = counts[k] * 2;
        dualMesh.castShadow = true;
        dualMesh.receiveShadow = true;
        dualMesh.frustumCulled = false;
        this.rearDualWheels.push(dualMesh);
        this.group.add(dualMesh);
      } else {
        this.rearDualWheels.push(null);
      }

      if (bundle.sign) {
        const sign = new InstancedMesh(bundle.sign, this.signMat, cap);
        sign.count = counts[k];
        sign.frustumCulled = false;
        this.signs.push(sign);
        this.group.add(sign);
      } else {
        this.signs.push(null);
      }

      if (bundle.lightbarRed) {
        const redBar = new InstancedMesh(bundle.lightbarRed, this.policeRedMat, cap);
        redBar.count = counts[k];
        redBar.frustumCulled = false;
        this.lightbarReds.push(redBar);
        this.group.add(redBar);
      } else {
        this.lightbarReds.push(null);
      }

      if (bundle.lightbarBlue) {
        const blueBar = new InstancedMesh(bundle.lightbarBlue, this.policeBlueMat, cap);
        blueBar.count = counts[k];
        blueBar.frustumCulled = false;
        this.lightbarBlues.push(blueBar);
        this.group.add(blueBar);
      } else {
        this.lightbarBlues.push(null);
      }
    });

    for (const v of this.vehicles) {
      this.bodies[v.kind].setColorAt(v.slot, v.color);
      this.tails[v.kind].setColorAt(v.slot, this.brakeOff);
    }
    for (const b of this.bodies) if (b.count > 0 && b.instanceColor) b.instanceColor.needsUpdate = true;
    for (const t of this.tails) if (t.count > 0 && t.instanceColor) t.instanceColor.needsUpdate = true;

    const n = Math.max(1, this.vehicles.length);
    this.beamMat = new MeshBasicMaterial({
      map: createBeamTexture(),
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -8,
      color: 0xffffff,
    });
    this.beams = new InstancedMesh(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.beamMat, n);
    this.beams.count = this.vehicles.length;
    this.beams.frustumCulled = false;
    this.beams.renderOrder = 5;

    this.marker = new Mesh(
      new TorusGeometry(1.0, 0.04, 6, 32).rotateX(Math.PI / 2),
      new MeshBasicMaterial({ color: new Color(0.35, 1.15, 1.45), transparent: true, opacity: 0.85 }),
    );
    this.marker.renderOrder = 6;
    this.marker.visible = false;

    this.group.add(this.beams, this.marker);

    // Spatial hash covering the paved city.
    this.gridMin = -layout.edge - 30;
    this.gridDim = Math.ceil((2 * (layout.edge + 30)) / CELL);
    this.cellHead = new Int32Array(this.gridDim * this.gridDim);
    this.cellNext = new Int32Array(Math.max(1, this.vehicles.length));

    this.writeInstances({ headlights: 0, lampHeads: 0, lampColor: new Color(), neon: 0, night: 0, bloom: 0 });
  }

  /* --------------------------------------------------------------- spawn */

  private spawn(count: number, segLen: number): void {
    const directedEdges: { a: number; b: number }[] = [];
    const slots: { a: number; b: number; t: number }[] = [];
    const spacing = count > 3000 ? 6.5 : count > 1800 ? 8.5 : 13.5;
    for (const node of this.graph.nodes) {
      for (const nb of node.neighbors) {
        directedEdges.push({ a: node.id, b: nb });
        for (let s = 4; s < segLen - 4; s += spacing) slots.push({ a: node.id, b: nb, t: s / segLen });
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
    const kindCounts = [0, 0, 0, 0, 0, 0, 0, 0];
    for (let k = 0; k < total; k++) {
      const type = this.rng.weighted(TYPES, TYPES.map((t) => t.weight));
      const baseHex = type.color ?? this.rng.pick(type.mesh === 4 ? VAN_PAINT : PAINT);
      const color =
        type.mesh === 6
          ? new Color(baseHex)
          : new Color(baseHex).offsetHSL(0, 0, this.rng.range(-0.025, 0.025));
      const v: Vehicle = {
        id: k,
        type,
        color,
        kind: type.mesh,
        slot: kindCounts[type.mesh]++,
        leg: 'edge',
        turnKind: 'straight',
        nextTurnKind: 'straight',
        nextC: 0,
        inDx: 0,
        inDz: 0,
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
        t: slots[k].t,
        speed: 0,
        cruise: type.speed * this.rng.range(0.85, 1.15),
        x: 0,
        y: 0,
        z: 0,
        fx: 0,
        fz: 1,
        yaw: 0,
        pitch: 0,
        wheelAngle: this.rng.range(0, Math.PI * 2),
        steerAngle: 0,
        braking: false,
        stuck: 0,
        ghost: 0,
      };
      this.setEdgeLeg(v, slots[k].a, slots[k].b);
      v.speed = v.cruise * 0.6;
      this.slotToVehicle[v.kind][v.slot] = k;
      this.vehicles.push(v);
      this.evaluate(v);
    }
  }

  /* ---------------------------------------------------------------- legs */

  private pickNextExit(a: number, b: number, excludeNode = -1): { c: number; kind: TurnKind } {
    const A = this.graph.nodes[a];
    const B = this.graph.nodes[b];
    const d1x = Math.sign(B.x - A.x);
    const d1z = Math.sign(B.z - A.z);
    let options = B.neighbors.filter((nb) => nb !== a && nb !== excludeNode);
    if (!options.length) options = B.neighbors.filter((nb) => nb !== a);
    let c = a;
    if (options.length) {
      const weights = options.map((nb) => {
        const N = this.graph.nodes[nb];
        const ex = Math.sign(N.x - B.x);
        const ez = Math.sign(N.z - B.z);
        if (ex === d1x && ez === d1z) return 0.58;
        const cross = d1x * ez - d1z * ex; // >0: right turn in this coordinate system
        return cross > 0 ? 0.24 : 0.18;
      });
      c = this.rng.weighted(options, weights);
    }
    const C = this.graph.nodes[c];
    const d2x = Math.sign(C.x - B.x);
    const d2z = Math.sign(C.z - B.z);
    let kind: TurnKind;
    if (d1x === d2x && d1z === d2z) kind = 'straight';
    else if (d1x === -d2x && d1z === -d2z) kind = 'uturn';
    else kind = d1x * d2z - d1z * d2x > 0 ? 'right' : 'left';
    return { c, kind };
  }

  private setEdgeLeg(v: Vehicle, a: number, b: number): void {
    const A = this.graph.nodes[a];
    const B = this.graph.nodes[b];
    const dx = Math.sign(B.x - A.x);
    const dz = Math.sign(B.z - A.z);
    const rx = -dz;
    const rz = dx;
    const next = this.pickNextExit(a, b);
    v.leg = 'edge';
    v.turnKind = 'straight';
    v.nextC = next.c;
    v.nextTurnKind = next.kind;
    v.inDx = dx;
    v.inDz = dz;
    v.a = a;
    v.b = b;
    v.axis = dx !== 0 ? 'x' : 'z';
    v.p0x = A.x + dx * JUNCTION_CLEAR + rx * LANE_OFFSET;
    v.p0z = A.z + dz * JUNCTION_CLEAR + rz * LANE_OFFSET;
    v.p2x = B.x - dx * JUNCTION_CLEAR + rx * LANE_OFFSET;
    v.p2z = B.z - dz * JUNCTION_CLEAR + rz * LANE_OFFSET;
    v.p1x = (v.p0x + v.p2x) / 2;
    v.p1z = (v.p0z + v.p2z) / 2;
    v.len = Math.hypot(v.p2x - v.p0x, v.p2z - v.p0z);
  }

  private setTurnLeg(v: Vehicle): void {
    const A = this.graph.nodes[v.a];
    const B = this.graph.nodes[v.b];
    const d1x = Math.sign(B.x - A.x);
    const d1z = Math.sign(B.z - A.z);
    const validNext = B.neighbors.includes(v.nextC) && v.nextC !== v.b;
    const next = validNext ? { c: v.nextC, kind: v.nextTurnKind } : this.pickNextExit(v.a, v.b);
    const c = next.c;
    const C = this.graph.nodes[c];
    const d2x = Math.sign(C.x - B.x);
    const d2z = Math.sign(C.z - B.z);
    const ex0 = B.x - d1x * JUNCTION_CLEAR - d1z * LANE_OFFSET;
    const ez0 = B.z - d1z * JUNCTION_CLEAR + d1x * LANE_OFFSET;
    const ex1 = B.x + d2x * JUNCTION_CLEAR - d2z * LANE_OFFSET;
    const ez1 = B.z + d2z * JUNCTION_CLEAR + d2x * LANE_OFFSET;
    v.leg = 'turn';
    v.inDx = d1x;
    v.inDz = d1z;
    v.turnKind = next.kind;
    v.c = c;
    v.p0x = ex0;
    v.p0z = ez0;
    v.p2x = ex1;
    v.p2z = ez1;
    if (d1x === d2x && d1z === d2z) {
      v.p1x = (ex0 + ex1) / 2;
      v.p1z = (ez0 + ez1) / 2;
    } else if (d1x === -d2x && d1z === -d2z) {
      // forced U-turn: bulge through the junction centre
      v.p1x = B.x + d1x * JUNCTION_CLEAR;
      v.p1z = B.z + d1z * JUNCTION_CLEAR;
    } else {
      const k = (ex1 - ex0) * d1x + (ez1 - ez0) * d1z;
      v.p1x = ex0 + d1x * k;
      v.p1z = ez0 + d1z * k;
    }
    // approximate arc length
    let len = 0;
    let px = v.p0x;
    let pz = v.p0z;
    for (let s = 1; s <= 8; s++) {
      const t = s / 8;
      const u = 1 - t;
      const x = u * u * v.p0x + 2 * u * t * v.p1x + t * t * v.p2x;
      const z = u * u * v.p0z + 2 * u * t * v.p1z + t * t * v.p2z;
      len += Math.hypot(x - px, z - pz);
      px = x;
      pz = z;
    }
    v.len = Math.max(0.5, len);
  }

  private evaluate(v: Vehicle): void {
    const t = v.t;
    const u = 1 - t;
    v.x = u * u * v.p0x + 2 * u * t * v.p1x + t * t * v.p2x;
    v.z = u * u * v.p0z + 2 * u * t * v.p1z + t * t * v.p2z;
    let tx = 2 * u * (v.p1x - v.p0x) + 2 * t * (v.p2x - v.p1x);
    let tz = 2 * u * (v.p1z - v.p0z) + 2 * t * (v.p2z - v.p1z);
    const tl = Math.hypot(tx, tz);
    if (tl > 1e-5) {
      tx /= tl;
      tz /= tl;
      v.fx = tx;
      v.fz = tz;
    }
    v.yaw = Math.atan2(v.fx, v.fz);
    const half = v.type.l * 0.4;
    const terrain = this.city.terrain;
    const hf = terrain.height(v.x + v.fx * half, v.z + v.fz * half);
    const hb = terrain.height(v.x - v.fx * half, v.z - v.fz * half);
    v.y = (hf + hb) / 2 + 0.02;
    v.pitch = -Math.atan2(hf - hb, half * 2);
  }

  /* -------------------------------------------------------------- update */

  setAmbientMode(enabled: boolean): void {
    for (const w of this.wheels) w.castShadow = !enabled;
    for (const dw of this.rearDualWheels) {
      if (dw) dw.castShadow = !enabled;
    }
  }

  update(dt: number, time: number, atmo: AtmosphereState, pedestrians?: Pedestrians, cull?: CullVolume): void {
    const vs = this.vehicles;
    if (dt > 0) {
      this.buildHash();
      for (let i = 0; i < vs.length; i++) this.step(vs[i], i, dt, time, pedestrians);
    }
    this.signals.updateVisuals(this.city.signals, time, dt > 0 ? dt : 0.05);
    this.writeInstances(atmo, time, cull);
  }

  hasVehicleNear(x: number, z: number, radius: number): boolean {
    const vs = this.vehicles;
    const d = this.gridDim;
    const ccx = Math.min(d - 1, Math.max(0, Math.floor((x - this.gridMin) / CELL)));
    const ccz = Math.min(d - 1, Math.max(0, Math.floor((z - this.gridMin) / CELL)));
    for (let oz = -1; oz <= 1; oz++) {
      const cz = ccz + oz;
      if (cz < 0 || cz >= d) continue;
      for (let ox = -1; ox <= 1; ox++) {
        const cx = ccx + ox;
        if (cx < 0 || cx >= d) continue;
        for (let j = this.cellHead[cz * d + cx]; j !== -1; j = this.cellNext[j]) {
          const o = vs[j];
          if (o.speed <= 0.8) continue;
          const rx = x - o.x;
          const rz = z - o.z;
          const along = rx * o.fx + rz * o.fz;
          const lat = Math.abs(rz * o.fx - rx * o.fz);
          if (along > -o.type.l * 0.5 && along < o.type.l * 0.5 + radius && lat < o.type.w * 0.5 + 1.8) {
            return true;
          }
        }
      }
    }
    return false;
  }

  hasVehicleBlocking(x: number, z: number, pad: number): boolean {
    const vs = this.vehicles;
    const d = this.gridDim;
    const ccx = Math.min(d - 1, Math.max(0, Math.floor((x - this.gridMin) / CELL)));
    const ccz = Math.min(d - 1, Math.max(0, Math.floor((z - this.gridMin) / CELL)));
    for (let oz = -1; oz <= 1; oz++) {
      const cz = ccz + oz;
      if (cz < 0 || cz >= d) continue;
      for (let ox = -1; ox <= 1; ox++) {
        const cx = ccx + ox;
        if (cx < 0 || cx >= d) continue;
        for (let j = this.cellHead[cz * d + cx]; j !== -1; j = this.cellNext[j]) {
          const o = vs[j];
          const rx = x - o.x;
          const rz = z - o.z;
          const along = Math.abs(rx * o.fx + rz * o.fz);
          const lat = Math.abs(rz * o.fx - rx * o.fz);
          // Only stop for a moving vehicle in front, or a stationary vehicle's actual chassis footprint.
          const extra = o.speed > 0.9 ? pad : 0.35;
          if (along < o.type.l * 0.5 + extra && lat < o.type.w * 0.5 + extra) {
            return true;
          }
        }
      }
    }
    return false;
  }

  hasFastVehicleBlocking(x: number, z: number, pad: number): boolean {
    const vs = this.vehicles;
    const d = this.gridDim;
    const ccx = Math.min(d - 1, Math.max(0, Math.floor((x - this.gridMin) / CELL)));
    const ccz = Math.min(d - 1, Math.max(0, Math.floor((z - this.gridMin) / CELL)));
    for (let oz = -1; oz <= 1; oz++) {
      const cz = ccz + oz;
      if (cz < 0 || cz >= d) continue;
      for (let ox = -1; ox <= 1; ox++) {
        const cx = ccx + ox;
        if (cx < 0 || cx >= d) continue;
        for (let j = this.cellHead[cz * d + cx]; j !== -1; j = this.cellNext[j]) {
          const o = vs[j];
          if (o.speed <= 2.2) continue;
          const rx = x - o.x;
          const rz = z - o.z;
          const along = Math.abs(rx * o.fx + rz * o.fz);
          const lat = Math.abs(rz * o.fx - rx * o.fz);
          if (along < o.type.l * 0.5 + pad && lat < o.type.w * 0.5 + pad) {
            return true;
          }
        }
      }
    }
    return false;
  }

  private buildHash(): void {
    this.cellHead.fill(-1);
    const vs = this.vehicles;
    for (let i = 0; i < vs.length; i++) {
      const c = this.cellOf(vs[i].x, vs[i].z);
      this.cellNext[i] = this.cellHead[c];
      this.cellHead[c] = i;
    }
  }

  private cellOf(x: number, z: number): number {
    const d = this.gridDim;
    const cx = Math.min(d - 1, Math.max(0, Math.floor((x - this.gridMin) / CELL)));
    const cz = Math.min(d - 1, Math.max(0, Math.floor((z - this.gridMin) / CELL)));
    return cz * d + cx;
  }

  private step(v: Vehicle, idx: number, dt: number, time: number, pedestrians?: Pedestrians): void {
    let target = v.cruise;
    let atRed = false;
    let yielding = false;
    let rerouting = false;

    // Signals: stop cleanly behind the crosswalk bar on red / late yellow.
    if (v.leg === 'edge') {
      const remaining = (1 - v.t) * v.len;
      const noseOffset = Math.max(0.4, v.type.l * 0.5 - 1.15);
      const sig = this.signals.state(v.b, v.axis, time);
      const shouldStopForSignal =
        sig === 'red'
          ? remaining > noseOffset - 1.2 || v.speed < 2.0
          : sig === 'yellow' && remaining > noseOffset + 3.2;
      if (shouldStopForSignal) {
        const dist = Math.max(0, remaining - noseOffset);
        target = Math.min(target, Math.sqrt(2 * 6.0 * dist));
        if (remaining < noseOffset + 8) atRed = true;
      } else if (remaining < noseOffset + 9.0 && v.ghost <= 0) {
        // Pre-entry "don't block the box" & oncoming left-turn yield while still behind stop bar.
        const entry = this.checkIntersectionEntry(v, idx, time);
        if (entry !== 'clear') {
          const dist = Math.max(0, remaining - noseOffset);
          target = Math.min(target, dist < 0.35 ? 0 : Math.sqrt(2 * 7.5 * dist));
          yielding = true;
          if (entry === 'exitBlocked' && v.speed < 0.3) {
            rerouting = true;
            v.stuck += dt;
            if (v.stuck > 1.6) {
              const alt = this.pickNextExit(v.a, v.b, v.nextC);
              v.nextC = alt.c;
              v.nextTurnKind = alt.kind;
              v.stuck = 0;
            }
          }
        }
      }
      // slow slightly before turning at the junction
      if (remaining < noseOffset + 10) target = Math.min(target, 7 + Math.max(0, remaining - noseOffset) * 0.4);
    } else {
      target = Math.min(target, v.turnKind === 'straight' ? v.cruise : 6.5);
      // Emergency left/U-turn oncoming safety check only at early box entry (never stop mid-box for exit congestion).
      if (v.t < 0.14 && v.ghost <= 0 && this.mustYieldTurn(v, idx, time)) {
        const yieldDist = Math.max(0, (0.14 - v.t) * v.len);
        target = v.t >= 0.12 ? 0 : Math.min(target, Math.sqrt(2 * 7.5 * yieldDist));
      }
    }

    // Pedestrian yielding: brake smoothly for pedestrians actually ahead in this lane.
    if (pedestrians) {
      const pedDist = pedestrians.queryRoadAhead(v.x, v.z, v.fx, v.fz, v.type.l * 0.5 + 12, v.type.w * 0.5 + 0.45);
      if (pedDist < Infinity) {
        const pedGap = pedDist - v.type.l * 0.5;
        target = Math.min(target, pedGap < 2.2 ? 0 : Math.sqrt(2 * 9.5 * Math.max(0, pedGap - 1.6)));
      }
    }

    // Same-direction car following (always active) & crossing/turning conflict yield.
    const { sameGap, crossGap } = this.leaderGap(v, idx);
    if (sameGap < Infinity) {
      target = Math.min(target, Math.sqrt(2 * 8.5 * Math.max(0, sameGap - 2.0)));
    }
    if (v.ghost <= 0) {
      if (crossGap < Infinity) {
        target = Math.min(target, Math.sqrt(2 * 8.5 * Math.max(0, crossGap - 2.0)));
      }
    } else {
      v.ghost -= dt;
    }

    if (target > v.speed) v.speed = Math.min(target, v.speed + 3.2 * dt);
    else v.speed = Math.max(target, v.speed - 11 * dt);

    // Hard anti-penetration clamp so fast closing bumpers never clip into leaders or cross-traffic.
    if (sameGap < 0.9 || (v.ghost <= 0 && crossGap < 0.7)) {
      v.speed = 0;
      target = 0;
    }
    v.braking = target < v.speed - 0.2 || v.speed < 0.4;

    if (!rerouting) {
      const stalledInTurn = v.leg === 'turn' && v.speed < 0.1;
      const stalledOnEdge = v.leg === 'edge' && v.speed < 0.08 && !atRed && !yielding;
      if (stalledInTurn || stalledOnEdge) {
        v.stuck += dt;
        if (v.stuck > 2.8 + (idx % 5) * 0.35) {
          v.ghost = 3.0;
          v.stuck = 0;
        }
      } else {
        v.stuck = 0;
      }
    }

    const prevYaw = v.yaw;
    v.t += (v.speed * dt) / v.len;
    let guard = 0;
    while (v.t >= 1 && guard++ < 4) {
      const carry = (v.t - 1) * v.len;
      if (v.leg === 'edge') this.setTurnLeg(v);
      else this.setEdgeLeg(v, v.b, v.c);
      v.t = carry / v.len;
    }
    this.evaluate(v);

    const radius = this.wheelMeta[v.kind].radius;
    v.wheelAngle = (v.wheelAngle + (v.speed * dt) / radius) % (Math.PI * 2000);
    const dyaw = Math.atan2(Math.sin(v.yaw - prevYaw), Math.cos(v.yaw - prevYaw));
    const targetSteer = v.speed > 0.2 ? Math.max(-0.42, Math.min(0.42, (dyaw / Math.max(dt, 0.001)) * 0.35)) : 0;
    v.steerAngle += (targetSteer - v.steerAngle) * Math.min(1, 10 * dt);
  }

  /** Pre-entry check behind the stop bar: prevents box spillback and yields left/U-turns to oncoming traffic. */
  private checkIntersectionEntry(v: Vehicle, idx: number, time: number): 'clear' | 'exitBlocked' | 'yield' {
    const vs = this.vehicles;
    const B = this.graph.nodes[v.b];
    const d = this.gridDim;
    const bccx = Math.floor((B.x - this.gridMin) / CELL);
    const bccz = Math.floor((B.z - this.gridMin) / CELL);
    const isLeftOrU = v.nextTurnKind === 'left' || v.nextTurnKind === 'uturn';
    let shouldYield = false;

    for (let oz = -2; oz <= 2; oz++) {
      const cz = bccz + oz;
      if (cz < 0 || cz >= d) continue;
      for (let ox = -2; ox <= 2; ox++) {
        const cx = bccx + ox;
        if (cx < 0 || cx >= d) continue;
        for (let j = this.cellHead[cz * d + cx]; j !== -1; j = this.cellNext[j]) {
          if (j === idx) continue;
          const o = vs[j];
          const inDot = o.inDx * v.inDx + o.inDz * v.inDz;

          // 1. "Don't Block the Box": if the downstream exit lane is backed up near its mouth, hold outside.
          if (
            (o.leg === 'edge' && o.a === v.b && o.b === v.nextC && o.t * o.len < v.type.l + 5.0 && o.speed < 2.5) ||
            (o.leg === 'turn' && o.b === v.b && o.c === v.nextC && o.t > 0.3 && o.speed < 2.2)
          ) {
            return 'exitBlocked';
          }

          // 2. Yield to cross-street vehicles clearing the box or another vehicle already merging into our exit.
          if (o.leg === 'turn' && o.b === v.b) {
            if (Math.abs(inDot) < 0.5 && o.t > 0.05 && o.t < 0.9) shouldYield = true;
            if (o.c === v.nextC && o.a !== v.a && o.t > 0.08 && o.t < 0.92) shouldYield = true;
          }

          // 3. Left / U-turns yield to oncoming straight & right-turning traffic (never mutually stall opposite lefts).
          if (isLeftOrU && o.b === v.b && inDot < -0.5) {
            if (o.leg === 'turn') {
              if ((o.turnKind === 'straight' || o.turnKind === 'right') && o.t < 0.88) shouldYield = true;
              if ((o.turnKind === 'left' || o.turnKind === 'uturn') && o.t > 0.12 && o.t < 0.85) shouldYield = true;
            } else if (o.nextTurnKind === 'straight' || o.nextTurnKind === 'right') {
              const oRem = (1 - o.t) * o.len;
              const oSig = this.signals.state(o.b, o.axis, time);
              const oWillEnter =
                oSig === 'green' ||
                (oSig === 'yellow' && (oRem < 6.0 || o.speed > 5.0)) ||
                (oSig === 'red' && oRem < 1.5 && o.speed > 3.5);
              const ttc = oRem / Math.max(o.speed, 4.5);
              if (oWillEnter && (oRem < 24 || ttc < 3.4)) shouldYield = true;
            }
          }
        }
      }
    }
    return shouldYield ? 'yield' : 'clear';
  }

  /** Lightweight oncoming safety check right at early left/U-turn entry (t < 0.14). */
  private mustYieldTurn(v: Vehicle, idx: number, time: number): boolean {
    if (v.turnKind !== 'left' && v.turnKind !== 'uturn') return false;
    const vs = this.vehicles;
    const B = this.graph.nodes[v.b];
    const d = this.gridDim;
    const bccx = Math.floor((B.x - this.gridMin) / CELL);
    const bccz = Math.floor((B.z - this.gridMin) / CELL);

    for (let oz = -2; oz <= 2; oz++) {
      const cz = bccz + oz;
      if (cz < 0 || cz >= d) continue;
      for (let ox = -2; ox <= 2; ox++) {
        const cx = bccx + ox;
        if (cx < 0 || cx >= d) continue;
        for (let j = this.cellHead[cz * d + cx]; j !== -1; j = this.cellNext[j]) {
          if (j === idx) continue;
          const o = vs[j];
          const inDot = o.inDx * v.inDx + o.inDz * v.inDz;
          if (o.b !== v.b || inDot >= -0.5) continue;
          if (o.leg === 'turn') {
            if ((o.turnKind === 'straight' || o.turnKind === 'right') && o.t < 0.86) return true;
          } else if (o.nextTurnKind === 'straight' || o.nextTurnKind === 'right') {
            const oRem = (1 - o.t) * o.len;
            const oSig = this.signals.state(o.b, o.axis, time);
            const oWillEnter = oSig === 'green' || (oSig === 'yellow' && (oRem < 6.0 || o.speed > 5.0));
            const ttc = oRem / Math.max(o.speed, 4.5);
            if (oWillEnter && (oRem < 22 || ttc < 3.2)) return true;
          }
        }
      }
    }
    return false;
  }

  private leaderGap(v: Vehicle, idx: number): { sameGap: number; crossGap: number } {
    const vs = this.vehicles;
    const qx = v.x + v.fx * 8;
    const qz = v.z + v.fz * 8;
    const d = this.gridDim;
    const ccx = Math.floor((qx - this.gridMin) / CELL);
    const ccz = Math.floor((qz - this.gridMin) / CELL);
    const vIsStraightOrRight = v.leg === 'edge' || v.turnKind === 'straight' || v.turnKind === 'right';
    let sameGap = Infinity;
    let crossGap = Infinity;
    for (let oz = -1; oz <= 1; oz++) {
      const cz = ccz + oz;
      if (cz < 0 || cz >= d) continue;
      for (let ox = -1; ox <= 1; ox++) {
        const cx = ccx + ox;
        if (cx < 0 || cx >= d) continue;
        for (let j = this.cellHead[cz * d + cx]; j !== -1; j = this.cellNext[j]) {
          if (j === idx) continue;
          const o = vs[j];
          const rx = o.x - v.x;
          const rz = o.z - v.z;
          const along = rx * v.fx + rz * v.fz;
          const dot = o.fx * v.fx + o.fz * v.fz;
          if (dot >= 0.35) {
            if (along <= 0.05 || along > 22) continue;
            const lat = Math.abs(rz * v.fx - rx * v.fz);
            if (lat > Math.max(1.85, (v.type.w + o.type.w) * 0.48)) continue;
            const gap = along - (v.type.l + o.type.l) * 0.5;
            if (gap < sameGap) sameGap = gap;
          } else {
            // Opposite straight lanes never collide; stationary cross-street red-light queues don't block.
            if (v.leg === 'edge' && o.leg === 'edge' && (dot < -0.75 || o.speed < 0.5)) continue;
            const inDot = o.inDx * v.inDx + o.inDz * v.inDz;
            // Straight & right-turning traffic never yields to an oncoming staged left/U-turner waiting before the lane.
            if (
              vIsStraightOrRight &&
              o.leg === 'turn' &&
              (o.turnKind === 'left' || o.turnKind === 'uturn') &&
              o.t < 0.24 &&
              o.b === v.b &&
              inDot < -0.5
            ) {
              continue;
            }
            const absDot = Math.abs(dot);
            const absCross = Math.abs(-o.fx * v.fz + o.fz * v.fx);
            const oHalfAlong = absDot * (o.type.l * 0.5) + absCross * (o.type.w * 0.5);
            const oHalfLat = absCross * (o.type.l * 0.5) + absDot * (o.type.w * 0.5);
            if (along <= 0.1 || along > v.type.l * 0.5 + oHalfAlong + 7.5) continue;
            const lat = Math.abs(rz * v.fx - rx * v.fz);
            if (lat > v.type.w * 0.5 + oHalfLat + 0.45) continue;
            const oAlong = -rx * o.fx - rz * o.fz;
            const oLat = Math.abs(-rz * o.fx + rx * o.fz);
            const oBlocking =
              (o.speed > 0.35 && oAlong >= -o.type.l * 0.5 - 0.3 && oAlong < o.type.l * 0.5 + 1.2) ||
              (Math.abs(oAlong) < o.type.l * 0.5 + 0.3 && oLat < o.type.w * 0.5 + 0.35);
            const oLeftMustYield =
              v.leg === 'turn' &&
              o.leg === 'turn' &&
              v.b === o.b &&
              inDot < -0.5 &&
              (v.turnKind === 'left' || v.turnKind === 'uturn') &&
              (o.turnKind === 'straight' || o.turnKind === 'right');
            const oHasPriority =
              oBlocking ||
              oLeftMustYield ||
              (o.leg === 'turn' && v.leg === 'edge') ||
              (o.leg === 'turn' &&
                v.leg === 'turn' &&
                (o.t > v.t + 0.04 || (Math.abs(o.t - v.t) <= 0.04 && o.id < v.id)));
            if (!oHasPriority) continue;
            const conflictGap = along - v.type.l * 0.5 - oHalfAlong - 0.5;
            if (conflictGap < crossGap) crossGap = conflictGap;
          }
        }
      }
    }
    return { sameGap, crossGap };
  }

  /* ----------------------------------------------------------- rendering */

  private writeInstances(atmo: AtmosphereState, simTime = 0, cull?: CullVolume): void {
    const lights = atmo.headlights;
    this.headMat.color.setRGB(1, 0.94, 0.82).multiplyScalar(0.35 + lights * 1.45);
    this.tailMat.color.setScalar(0.55 + lights * 0.45);
    this.signMat.color.setRGB(1.0, 0.72, 0.22).multiplyScalar(0.45 + atmo.night * 1.35);
    this.beamMat.color.setRGB(1.0, 0.93, 0.78).multiplyScalar(Math.max(0, lights - 0.35) * 0.36);
    this.beams.visible = lights > 0.38;

    // Alternating red/blue police emergency double-strobe
    const strobePhase = (simTime * 3.8) % 1;
    const redOn = strobePhase < 0.16 || (strobePhase >= 0.24 && strobePhase < 0.40);
    const blueOn = (strobePhase >= 0.50 && strobePhase < 0.66) || (strobePhase >= 0.74 && strobePhase < 0.90);
    const strobeHi = 1.65 + atmo.night * 1.1;
    const strobeLo = 0.20;
    this.policeRedMat.color.setRGB(redOn ? strobeHi : strobeLo, redOn ? 0.08 : 0.02, redOn ? 0.06 : 0.02);
    this.policeBlueMat.color.setRGB(blueOn ? 0.08 : 0.02, blueOn ? 0.35 : 0.04, blueOn ? strobeHi : strobeLo);

    const terrain = this.city.terrain;

    const maxDistSq = 240 * 240;

    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      const hidden = i === this.hiddenVehicle;
      const culled = !hidden && cull !== undefined && !cull.isVisible(v.x, v.y + 1.2, v.z, 9.0, maxDistSq);
      if (hidden || culled) {
        this.bodies[v.kind].setMatrixAt(v.slot, ZERO_MATRIX);
        this.heads[v.kind].setMatrixAt(v.slot, ZERO_MATRIX);
        this.tails[v.kind].setMatrixAt(v.slot, ZERO_MATRIX);
        const signMesh = this.signs[v.kind];
        if (signMesh) signMesh.setMatrixAt(v.slot, ZERO_MATRIX);
        const redBar = this.lightbarReds[v.kind];
        if (redBar) redBar.setMatrixAt(v.slot, ZERO_MATRIX);
        const blueBar = this.lightbarBlues[v.kind];
        if (blueBar) blueBar.setMatrixAt(v.slot, ZERO_MATRIX);
        const wm = this.wheelMeta[v.kind];
        const wheelMesh = this.wheels[v.kind];
        const dualMesh = this.rearDualWheels[v.kind];
        const singleCount = wm.dualRear ? 2 : 4;
        const singleBase = v.slot * singleCount;
        for (let wi = 0; wi < singleCount; wi++) wheelMesh.setMatrixAt(singleBase + wi, ZERO_MATRIX);
        if (dualMesh) {
          dualMesh.setMatrixAt(v.slot * 2, ZERO_MATRIX);
          dualMesh.setMatrixAt(v.slot * 2 + 1, ZERO_MATRIX);
        }
        if (this.beams.visible) this.beams.setMatrixAt(i, ZERO_MATRIX);
        continue;
      }

      _e.set(v.pitch, v.yaw, 0, 'YXZ');
      _q.setFromEuler(_e);
      _p.set(v.x, v.y, v.z);
      _s.set(1, 1, 1);
      _m.compose(_p, _q, _s);
      this.bodies[v.kind].setMatrixAt(v.slot, _m);
      this.heads[v.kind].setMatrixAt(v.slot, _m);
      this.tails[v.kind].setMatrixAt(v.slot, _m);
      this.tails[v.kind].setColorAt(v.slot, v.braking ? this.brakeOn : this.brakeOff);
      const signMesh = this.signs[v.kind];
      if (signMesh) signMesh.setMatrixAt(v.slot, _m);
      const redBar = this.lightbarReds[v.kind];
      if (redBar) redBar.setMatrixAt(v.slot, _m);
      const blueBar = this.lightbarBlues[v.kind];
      if (blueBar) blueBar.setMatrixAt(v.slot, _m);

      // Rotating & steering wheel instances (2 or 4 single + optional 2 dual rear)
      const wm = this.wheelMeta[v.kind];
      const wheelMesh = this.wheels[v.kind];
      const dualMesh = this.rearDualWheels[v.kind];
      const singleBase = v.slot * (wm.dualRear ? 2 : 4);
      let singleIdx = 0;
      for (let ai = 0; ai < 2; ai++) {
        const az = wm.axleZs[ai];
        const steer = ai === 1 ? v.steerAngle : 0;
        const isDual = wm.dualRear && ai === 0 && dualMesh !== null;
        for (let s = 0; s < 2; s++) {
          const sx = s === 0 ? 1 : -1;
          _wp.set(sx * wm.halfTrack, wm.radius, az);
          if (sx > 0) _we.set(v.wheelAngle, steer, 0, 'YXZ');
          else _we.set(-v.wheelAngle, Math.PI + steer, 0, 'YXZ');
          _wq.setFromEuler(_we);
          _wLocal.compose(_wp, _wq, _ws);
          _wWorld.multiplyMatrices(_m, _wLocal);
          if (isDual) dualMesh.setMatrixAt(v.slot * 2 + s, _wWorld);
          else wheelMesh.setMatrixAt(singleBase + singleIdx++, _wWorld);
        }
      }

      if (this.beams.visible) {
        const beamL = 22.0;
        const beamW = v.type.w * 4.6;
        const reach = v.type.l * 0.5 + 9.2;
        const bx = v.x + v.fx * reach;
        const bz = v.z + v.fz * reach;
        surfaceQuaternion(terrain, bx, bz, v.yaw, _q);
        const hMid = terrain.height(bx, bz);
        const hEnds = (terrain.height(v.x, v.z) + terrain.height(v.x + v.fx * 18, v.z + v.fz * 18)) * 0.5;
        _p.set(bx, Math.max(hMid, hEnds) + 0.10, bz);
        _s.set(beamW, 1, beamL);
        _m.compose(_p, _q, _s);
        this.beams.setMatrixAt(i, _m);
      }
    }
    for (let k = 0; k < this.bodies.length; k++) {
      if (this.bodies[k].count === 0) continue;
      this.bodies[k].instanceMatrix.needsUpdate = true;
      this.wheels[k].instanceMatrix.needsUpdate = true;
      const dualMesh = this.rearDualWheels[k];
      if (dualMesh) dualMesh.instanceMatrix.needsUpdate = true;
      this.heads[k].instanceMatrix.needsUpdate = true;
      this.tails[k].instanceMatrix.needsUpdate = true;
      if (this.tails[k].instanceColor) this.tails[k].instanceColor!.needsUpdate = true;
      const signMesh = this.signs[k];
      if (signMesh) signMesh.instanceMatrix.needsUpdate = true;
      const redBar = this.lightbarReds[k];
      if (redBar) redBar.instanceMatrix.needsUpdate = true;
      const blueBar = this.lightbarBlues[k];
      if (blueBar) blueBar.instanceMatrix.needsUpdate = true;
    }
    if (this.beams.count > 0) this.beams.instanceMatrix.needsUpdate = true;

    if (this.showMarker && this.selected >= 0 && this.selected !== this.hiddenVehicle && this.selected < this.vehicles.length) {
      const v = this.vehicles[this.selected];
      this.marker.visible = true;
      this.marker.position.set(v.x, v.y + 0.09, v.z);
      this.marker.rotation.y = v.yaw;
      this.marker.scale.set(v.type.w * 0.72, 1, v.type.l * 0.56);
    } else {
      this.marker.visible = false;
    }
  }

  /* ------------------------------------------------------------- queries */

  pick(raycaster: Raycaster): number {
    let best = -1;
    let bestDist = Infinity;
    for (const meshes of [this.bodies]) {
      meshes.forEach((mesh, kind) => {
        if (mesh.count === 0) return;
        mesh.computeBoundingSphere();
        const hits = raycaster.intersectObject(mesh, false);
        if (hits.length && hits[0].distance < bestDist && hits[0].instanceId !== undefined) {
          bestDist = hits[0].distance;
          best = this.slotToVehicle[kind][hits[0].instanceId];
        }
      });
    }
    return best;
  }

  randomVehicle(): number {
    if (!this.vehicles.length) return -1;
    const moving = this.vehicles.filter((v) => v.speed > 1.5);
    if (moving.length > 0) return moving[Math.floor(Math.random() * moving.length)].id;
    return Math.floor(Math.random() * this.vehicles.length);
  }

  /** Writes position, road pitch, and forward vector of vehicle i. */
  getPose(i: number, pos: Vector3, fwd: Vector3): boolean {
    const v = this.vehicles[i];
    if (!v) return false;
    pos.set(v.x, v.y, v.z);
    fwd.set(v.fx, -Math.sin(v.pitch), v.fz).normalize();
    return true;
  }

  describe(i: number): { name: string; speedKmh: number; id: number; color: string; height: number; length: number; kind: VehicleKind } | null {
    const v = this.vehicles[i];
    if (!v) return null;
    return {
      name: v.type.name,
      speedKmh: v.speed * 3.6,
      id: v.id,
      color: `#${_c.copy(v.color).getHexString()}`,
      height: v.type.h,
      length: v.type.l,
      kind: v.kind,
    };
  }

  dispose(): void {
    this.beamMat.map?.dispose();
    this.group.traverse((o) => {
      const mesh = o as Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material as MeshBasicMaterial | undefined;
      if (mat) mat.dispose();
      if ((o as InstancedMesh).isInstancedMesh) (o as InstancedMesh).dispose();
    });
  }
}
