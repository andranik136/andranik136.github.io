import {
  Color,
  DoubleSide,
  Euler,
  Group,
  InstancedMesh,
  Material,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three';
import { CullVolume, ZERO_MATRIX } from '../core/culling';
import { damp, lerp } from '../core/math';
import { RNG } from '../core/rng';
import { City } from '../generator/city';
import { patchCityMaterial } from '../generator/cityMaterials';
import type { SignalSystem } from './roadGraph';
import type { Traffic } from './traffic';
import {
  createArmGeo,
  createBackpackGeo,
  createBeanieGeo,
  createBlazerCoatGeo,
  createBriefcaseGeo,
  createBrimmedHatGeo,
  createHeadGeo,
  createJacketTorsoGeo,
  createLegGeo,
  createLongHairGeo,
  createPufferTorsoGeo,
  createScarfGeo,
  createShortHairGeo,
  createTrenchTorsoGeo,
  createUmbrellaGeo,
} from './pedestrianGeometry';

interface SidewalkNode {
  x: number;
  z: number;
  neighbors: number[];
}

interface PedestrianAgent {
  from: number;
  to: number;
  t: number;
  lat: number;
  speed: number;
  phase: number;
  heightScale: number;
  widthScale: number;
  smoothY: number;
  len: number;
  dx: number;
  dz: number;
  px: number;
  pz: number;
  x: number;
  z: number;
  onRoad: boolean;
  isCrosswalk: boolean;
  crossNode: number;
  crossAxis: 'x' | 'z';
  waiting: boolean;
  walkBlend: number;
  yaw: number;
  outfit: 0 | 1 | 2 | 3;
  outfitSlot: number;
  hair: 0 | 1 | 2 | 3;
  hairSlot: number;
  backpackSlot: number;
  briefcaseSlot: number;
  scarfSlot: number;
  umbrellaSlot: number;
}

const COAT_PALETTE = [
  '#232730',
  '#1b2a42',
  '#5e252e',
  '#9c7d56',
  '#384836',
  '#a67c2e',
  '#45505e',
  '#c9c2b5',
  '#7d3d28',
  '#244e54',
  '#332d3b',
  '#7a8491',
  '#543b2a',
  '#6e2230',
];

const PANTS_PALETTE = ['#1b1e26', '#262930', '#1c2638', '#4a4339', '#2e2a27', '#2f3830', '#383d47'];
const SKIN_PALETTE = ['#f2d2bd', '#e5b899', '#d4a07a', '#b87e58', '#8f5c3e', '#5c3a27'];
const HAIR_PALETTE = ['#191716', '#33241b', '#523421', '#754124', '#b89456', '#9ea3ab'];
const HAT_PALETTE = ['#22252b', '#1b283b', '#57242c', '#8f724d', '#344232', '#9e7529', '#c2bbb0', '#6e3623'];
const SCARF_PALETTE = ['#9e2a2b', '#c99332', '#d9d3c7', '#276b73', '#b85028', '#35568f', '#3d5e3a'];
const BAG_PALETTE = ['#1d1e22', '#5c3822', '#382419', '#384534', '#1d293d', '#474a52'];
const UMBRELLA_PALETTE = ['#1d2026', '#1e3557', '#8c222a', '#c99628', '#226b6e', '#59233c', '#4b5b73', '#d4cec3'];

const _root = new Matrix4();
const _local = new Matrix4();
const _part = new Matrix4();
const _m = new Matrix4();
const _q = new Quaternion();
const _qLocal = new Quaternion();
const _e = new Euler(0, 0, 0, 'YXZ');
const _p = new Vector3();
const _s = new Vector3();
const _hand = new Vector3();
const _xAxis = new Vector3(1, 0, 0);
const _c = new Color();
const PED_CELL = 14;

/** Instanced sidewalk pedestrians with varied outfits, hairstyles, accessories, stride & umbrellas. */
export class Pedestrians {
  readonly group = new Group();
  readonly count: number;

  private readonly nodes: SidewalkNode[] = [];
  private readonly agents: PedestrianAgent[] = [];

  private readonly torsos: InstancedMesh[];
  private readonly hairs: InstancedMesh[];
  private readonly legs: InstancedMesh;
  private readonly arms: InstancedMesh;
  private readonly heads: InstancedMesh;
  private readonly backpacks: InstancedMesh;
  private readonly briefcases: InstancedMesh;
  private readonly scarves: InstancedMesh;
  private readonly umbrellas: InstancedMesh;

  private readonly gridMin: number;
  private readonly gridDim: number;
  private readonly cellHead: Int32Array;
  private readonly cellNext: Int32Array;

  private umbrellaOpen = 0;

  constructor(private readonly city: City, density: number, seed: string, explicitCount?: number) {
    this.group.name = 'pedestrians';
    const rng = new RNG(`${seed}:peds`);
    this.buildGraph();

    const target =
      explicitCount !== undefined
        ? Math.max(0, explicitCount)
        : Math.min(1000, Math.round(density * city.layout.blocks.length * 6));
    this.count = this.nodes.length > 0 ? target : 0;

    // Pre-roll agent traits so each InstancedMesh bucket is allocated at exact capacity.
    const outfitCounts = [0, 0, 0, 0];
    const hairCounts = [0, 0, 0, 0];
    let backpackCount = 0;
    let briefcaseCount = 0;
    let scarfCount = 0;
    let umbrellaCount = 0;

    const specs: {
      outfit: 0 | 1 | 2 | 3;
      outfitSlot: number;
      hair: 0 | 1 | 2 | 3;
      hairSlot: number;
      backpackSlot: number;
      briefcaseSlot: number;
      scarfSlot: number;
      umbrellaSlot: number;
    }[] = [];

    for (let k = 0; k < this.count; k++) {
      const outfit = rng.int(0, 3) as 0 | 1 | 2 | 3;
      const hair = rng.weighted([0, 1, 2, 3], [0.42, 0.28, 0.16, 0.14]) as 0 | 1 | 2 | 3;
      const hasBackpack = rng.chance(0.24);
      const hasBriefcase = !hasBackpack && rng.chance(0.26);
      const hasScarf = rng.chance(0.28);
      const hasUmbrella = rng.chance(0.68);
      specs.push({
        outfit,
        outfitSlot: outfitCounts[outfit]++,
        hair,
        hairSlot: hairCounts[hair]++,
        backpackSlot: hasBackpack ? backpackCount++ : -1,
        briefcaseSlot: hasBriefcase ? briefcaseCount++ : -1,
        scarfSlot: hasScarf ? scarfCount++ : -1,
        umbrellaSlot: hasUmbrella ? umbrellaCount++ : -1,
      });
    }

    const baseMat = patchCityMaterial(
      new MeshStandardMaterial({ vertexColors: true, roughness: 0.84, metalness: 0.04 }),
      { key: 'ped-v2' },
    );
    const umbrellaMat = patchCityMaterial(
      new MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.1, side: DoubleSide }),
      { key: 'ped-umbrella' },
    );

    const makeInst = (geo: ReturnType<typeof createLegGeo>, cap: number, mat: Material = baseMat) => {
      const mesh = new InstancedMesh(geo, mat, Math.max(1, cap));
      mesh.count = cap;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      return mesh;
    };

    this.torsos = [
      makeInst(createTrenchTorsoGeo(), outfitCounts[0]),
      makeInst(createJacketTorsoGeo(), outfitCounts[1]),
      makeInst(createPufferTorsoGeo(), outfitCounts[2]),
      makeInst(createBlazerCoatGeo(), outfitCounts[3]),
    ];
    this.hairs = [
      makeInst(createShortHairGeo(), hairCounts[0]),
      makeInst(createLongHairGeo(), hairCounts[1]),
      makeInst(createBeanieGeo(), hairCounts[2]),
      makeInst(createBrimmedHatGeo(), hairCounts[3]),
    ];
    this.legs = makeInst(createLegGeo(), this.count * 2);
    this.arms = makeInst(createArmGeo(), this.count * 2);
    this.heads = makeInst(createHeadGeo(), this.count);
    this.backpacks = makeInst(createBackpackGeo(), backpackCount);
    this.briefcases = makeInst(createBriefcaseGeo(), briefcaseCount);
    this.scarves = makeInst(createScarfGeo(), scarfCount);
    this.umbrellas = makeInst(createUmbrellaGeo(), umbrellaCount, umbrellaMat);
    this.umbrellas.visible = false;

    const edge = city.layout.edge;
    this.gridMin = -edge - 30;
    this.gridDim = Math.ceil((2 * (edge + 30)) / PED_CELL);
    this.cellHead = new Int32Array(this.gridDim * this.gridDim);
    this.cellNext = new Int32Array(Math.max(1, this.count));

    this.spawn(rng, specs);
    this.rebuildRoadHash();
    this.group.add(
      ...this.torsos,
      ...this.hairs,
      this.legs,
      this.arms,
      this.heads,
      this.backpacks,
      this.briefcases,
      this.scarves,
      this.umbrellas,
    );
    this.writeInstances();
  }

  private buildGraph(): void {
    const { blocks, n, sidewalk } = this.city.layout;
    const inset = sidewalk * 0.5;
    const addEdge = (a: number, b: number) => {
      if (!this.nodes[a].neighbors.includes(b)) this.nodes[a].neighbors.push(b);
      if (!this.nodes[b].neighbors.includes(a)) this.nodes[b].neighbors.push(a);
    };

    for (const blk of blocks) {
      this.nodes.push(
        { x: blk.x0 + inset, z: blk.z0 + inset, neighbors: [] },
        { x: blk.x1 - inset, z: blk.z0 + inset, neighbors: [] },
        { x: blk.x1 - inset, z: blk.z1 - inset, neighbors: [] },
        { x: blk.x0 + inset, z: blk.z1 - inset, neighbors: [] },
      );
    }

    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const base = (j * n + i) * 4;
        addEdge(base + 0, base + 1);
        addEdge(base + 1, base + 2);
        addEdge(base + 2, base + 3);
        addEdge(base + 3, base + 0);

        if (i + 1 < n) {
          const east = (j * n + (i + 1)) * 4;
          addEdge(base + 1, east + 0);
          addEdge(base + 2, east + 3);
        }
        if (j + 1 < n) {
          const south = ((j + 1) * n + i) * 4;
          addEdge(base + 3, south + 0);
          addEdge(base + 2, south + 1);
        }
      }
    }
  }

  private spawn(
    rng: RNG,
    specs: {
      outfit: 0 | 1 | 2 | 3;
      outfitSlot: number;
      hair: 0 | 1 | 2 | 3;
      hairSlot: number;
      backpackSlot: number;
      briefcaseSlot: number;
      scarfSlot: number;
      umbrellaSlot: number;
    }[],
  ): void {
    for (let k = 0; k < this.count; k++) {
      const from = rng.int(0, this.nodes.length - 1);
      const nbs = this.nodes[from].neighbors;
      const to = nbs.length ? rng.pick(nbs) : from;
      const sp = specs[k];
      const agent: PedestrianAgent = {
        from,
        to,
        t: rng.next(),
        lat: rng.range(-0.85, 0.85),
        speed: rng.range(1.12, 1.78),
        phase: rng.range(0, Math.PI * 2),
        heightScale: rng.range(0.89, 1.11),
        widthScale: rng.range(0.90, 1.12),
        smoothY: 0,
        len: 1,
        dx: 0,
        dz: 1,
        px: 1,
        pz: 0,
        x: 0,
        z: 0,
        onRoad: false,
        isCrosswalk: false,
        crossNode: 0,
        crossAxis: 'x',
        waiting: false,
        walkBlend: 1,
        yaw: 0,
        ...sp,
      };
      this.configureLeg(agent);
      if (agent.isCrosswalk) agent.t = rng.range(0, 0.05);
      this.syncAgentPosition(agent);
      agent.smoothY = this.city.groundHeight(agent.x, agent.z);
      this.agents.push(agent);

      // Coat + matching sleeves
      _c.set(rng.pick(COAT_PALETTE)).offsetHSL(rng.range(-0.02, 0.02), rng.range(-0.05, 0.05), rng.range(-0.04, 0.04));
      this.torsos[sp.outfit].setColorAt(sp.outfitSlot, _c);
      this.arms.setColorAt(k * 2, _c);
      this.arms.setColorAt(k * 2 + 1, _c);

      // Trousers (both legs match)
      _c.set(rng.pick(PANTS_PALETTE)).offsetHSL(0, 0, rng.range(-0.03, 0.03));
      this.legs.setColorAt(k * 2, _c);
      this.legs.setColorAt(k * 2 + 1, _c);

      // Skin tone
      _c.set(rng.pick(SKIN_PALETTE)).offsetHSL(rng.range(-0.01, 0.01), 0, rng.range(-0.02, 0.02));
      this.heads.setColorAt(k, _c);

      // Hair or hat tint
      const headPal = sp.hair >= 2 ? HAT_PALETTE : HAIR_PALETTE;
      _c.set(rng.pick(headPal)).offsetHSL(rng.range(-0.015, 0.015), 0, rng.range(-0.03, 0.03));
      this.hairs[sp.hair].setColorAt(sp.hairSlot, _c);

      if (sp.backpackSlot >= 0) {
        _c.set(rng.pick(BAG_PALETTE)).offsetHSL(0, 0, rng.range(-0.03, 0.03));
        this.backpacks.setColorAt(sp.backpackSlot, _c);
      }
      if (sp.briefcaseSlot >= 0) {
        _c.set(rng.pick(BAG_PALETTE)).offsetHSL(0, 0, rng.range(-0.03, 0.03));
        this.briefcases.setColorAt(sp.briefcaseSlot, _c);
      }
      if (sp.scarfSlot >= 0) {
        _c.set(rng.pick(SCARF_PALETTE)).offsetHSL(rng.range(-0.02, 0.02), 0, rng.range(-0.03, 0.03));
        this.scarves.setColorAt(sp.scarfSlot, _c);
      }
      if (sp.umbrellaSlot >= 0) {
        _c.set(rng.pick(UMBRELLA_PALETTE)).offsetHSL(rng.range(-0.015, 0.015), 0, rng.range(-0.02, 0.02));
        this.umbrellas.setColorAt(sp.umbrellaSlot, _c);
      }
    }

    const markColor = (mesh: InstancedMesh) => {
      if (mesh.count > 0 && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    };
    this.torsos.forEach(markColor);
    this.hairs.forEach(markColor);
    markColor(this.legs);
    markColor(this.arms);
    markColor(this.heads);
    markColor(this.backpacks);
    markColor(this.briefcases);
    markColor(this.scarves);
    markColor(this.umbrellas);
  }

  private configureLeg(a: PedestrianAgent): void {
    const A = this.nodes[a.from];
    const B = this.nodes[a.to];
    const vx = B.x - A.x;
    const vz = B.z - A.z;
    const len = Math.max(0.5, Math.hypot(vx, vz));
    a.len = len;
    a.dx = vx / len;
    a.dz = vz / len;
    a.px = -a.dz;
    a.pz = a.dx;
    a.yaw = Math.atan2(a.dx, a.dz);

    a.isCrosswalk = Math.floor(a.from / 4) !== Math.floor(a.to / 4);
    if (a.isCrosswalk) {
      const { lines, n } = this.city.layout;
      a.crossAxis = Math.abs(vx) > Math.abs(vz) ? 'x' : 'z';
      const mx = (A.x + B.x) * 0.5;
      const mz = (A.z + B.z) * 0.5;
      let bestI = 0;
      let bestDx = Infinity;
      for (let i = 0; i <= n; i++) {
        const d = Math.abs(lines[i] - mx);
        if (d < bestDx) {
          bestDx = d;
          bestI = i;
        }
      }
      let bestJ = 0;
      let bestDz = Infinity;
      for (let j = 0; j <= n; j++) {
        const d = Math.abs(lines[j] - mz);
        if (d < bestDz) {
          bestDz = d;
          bestJ = j;
        }
      }
      a.crossNode = bestJ * (n + 1) + bestI;
    } else {
      a.crossAxis = 'x';
      a.crossNode = 0;
    }
  }

  private syncAgentPosition(a: PedestrianAgent): void {
    const A = this.nodes[a.from];
    const B = this.nodes[a.to];
    a.x = A.x + (B.x - A.x) * a.t + a.px * a.lat;
    a.z = A.z + (B.z - A.z) * a.t + a.pz * a.lat;
    a.onRoad = a.isCrosswalk && a.t >= 0.11 && a.t <= 0.89;
  }

  private rebuildRoadHash(): void {
    this.cellHead.fill(-1);
    const d = this.gridDim;
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      if (!a.onRoad) continue;
      const cx = Math.min(d - 1, Math.max(0, Math.floor((a.x - this.gridMin) / PED_CELL)));
      const cz = Math.min(d - 1, Math.max(0, Math.floor((a.z - this.gridMin) / PED_CELL)));
      const c = cz * d + cx;
      this.cellNext[i] = this.cellHead[c];
      this.cellHead[c] = i;
    }
  }

  queryRoadAhead(x: number, z: number, fx: number, fz: number, maxDist: number, halfWidth: number): number {
    if (this.agents.length === 0) return Infinity;
    const qx = x + fx * (maxDist * 0.5);
    const qz = z + fz * (maxDist * 0.5);
    const d = this.gridDim;
    const ccx = Math.floor((qx - this.gridMin) / PED_CELL);
    const ccz = Math.floor((qz - this.gridMin) / PED_CELL);
    let best = Infinity;
    for (let oz = -1; oz <= 1; oz++) {
      const cz = ccz + oz;
      if (cz < 0 || cz >= d) continue;
      for (let ox = -1; ox <= 1; ox++) {
        const cx = ccx + ox;
        if (cx < 0 || cx >= d) continue;
        for (let i = this.cellHead[cz * d + cx]; i !== -1; i = this.cellNext[i]) {
          const a = this.agents[i];
          const rx = a.x - x;
          const rz = a.z - z;
          const along = rx * fx + rz * fz;
          if (along <= 0 || along > maxDist) continue;
          const lat = Math.abs(rz * fx - rx * fz);
          if (lat > halfWidth) continue;
          if (along < best) best = along;
        }
      }
    }
    return best;
  }

  setAmbientMode(enabled: boolean): void {
    const cast = !enabled;
    for (const m of this.torsos) m.castShadow = cast;
    for (const m of this.hairs) m.castShadow = cast;
    this.legs.castShadow = cast;
    this.arms.castShadow = cast;
    this.heads.castShadow = cast;
    this.backpacks.castShadow = cast;
    this.briefcases.castShadow = cast;
    this.scarves.castShadow = cast;
    this.umbrellas.castShadow = cast;
  }

  update(dt: number, rain = 0, signals?: SignalSystem, simTime = 0, traffic?: Traffic, cull?: CullVolume): void {
    if (this.count === 0) return;

    const targetUmbrella = rain > 0.15 ? 1 : 0;
    this.umbrellaOpen = dt > 0 ? damp(this.umbrellaOpen, targetUmbrella, 5, dt) : targetUmbrella;
    this.umbrellas.visible = this.umbrellaOpen > 0.02 && this.umbrellas.count > 0;

    if (dt > 0) {
      for (let i = 0; i < this.agents.length; i++) {
        const a = this.agents[i];
        let shouldWait = false;
        if (a.isCrosswalk) {
          if (a.t >= 0.015 && a.t <= 0.068) {
            // Pause strictly on the raised sidewalk curb if signal is Don't Walk or a vehicle approaches.
            if (signals && signals.state(a.crossNode, a.crossAxis, simTime) !== 'green') {
              shouldWait = true;
            } else if (traffic && traffic.hasVehicleNear(a.x, a.z, 12)) {
              shouldWait = true;
            }
          } else if (a.t > 0.068 && a.t < 0.91) {
            // Already off the curb: pause only for fast moving traffic; never freeze for stopped yielding cars.
            if (traffic && traffic.hasFastVehicleBlocking(a.x + a.dx * 0.9, a.z + a.dz * 0.9, 0.95)) {
              shouldWait = true;
            }
          }
        }
        a.waiting = shouldWait;
        a.walkBlend = damp(a.walkBlend, shouldWait ? 0 : 1, 10, dt);

        if (!shouldWait) {
          const moveSpeed = a.isCrosswalk && a.t > 0.068 ? a.speed * 1.32 : a.speed;
          a.t += (moveSpeed * dt) / a.len;
          a.phase += moveSpeed * dt * 5.0;
          if (a.t >= 1) {
            const carry = (a.t - 1) * a.len;
            const prev = a.from;
            a.from = a.to;
            const nbs = this.nodes[a.from].neighbors;
            const forward = nbs.filter((nb) => nb !== prev);
            const pool = forward.length ? forward : nbs;
            a.to = pool[Math.floor(Math.random() * pool.length)];
            this.configureLeg(a);
            a.t = Math.min(0.95, carry / a.len);
          }
          this.syncAgentPosition(a);
        }
      }
      this.rebuildRoadHash();
    }

    this.writeInstances(dt, cull);
  }

  private writeInstances(dt = 0, cull?: CullVolume): void {
    const showUmbrella = this.umbrellas.visible;
    const uScale = this.umbrellaOpen;
    const maxDistSq = 110 * 110;

    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      const x = a.x;
      const z = a.z;

      if (cull && !cull.isVisible(x, a.smoothY + 0.9, z, 3.5, maxDistSq)) {
        this.torsos[a.outfit].setMatrixAt(a.outfitSlot, ZERO_MATRIX);
        this.heads.setMatrixAt(i, ZERO_MATRIX);
        this.hairs[a.hair].setMatrixAt(a.hairSlot, ZERO_MATRIX);
        if (a.backpackSlot >= 0) this.backpacks.setMatrixAt(a.backpackSlot, ZERO_MATRIX);
        if (a.scarfSlot >= 0) this.scarves.setMatrixAt(a.scarfSlot, ZERO_MATRIX);
        this.legs.setMatrixAt(i * 2, ZERO_MATRIX);
        this.legs.setMatrixAt(i * 2 + 1, ZERO_MATRIX);
        this.arms.setMatrixAt(i * 2, ZERO_MATRIX);
        this.arms.setMatrixAt(i * 2 + 1, ZERO_MATRIX);
        if (a.briefcaseSlot >= 0) this.briefcases.setMatrixAt(a.briefcaseSlot, ZERO_MATRIX);
        if (showUmbrella && a.umbrellaSlot >= 0) this.umbrellas.setMatrixAt(a.umbrellaSlot, ZERO_MATRIX);
        continue;
      }

      const groundY = this.city.groundHeight(x, z);
      a.smoothY = dt > 0 ? damp(a.smoothY, groundY, 16, dt) : groundY;

      const walk = a.walkBlend;
      const s = Math.sin(a.phase);
      const bob = Math.abs(s) * 0.042 * walk;
      const lean = (0.035 + (a.speed - 1.1) * 0.03) * walk;
      const twist = s * 0.055 * walk;

      _e.set(lean, a.yaw + twist, 0, 'YXZ');
      _q.setFromEuler(_e);
      _p.set(x, a.smoothY + bob, z);
      _s.set(a.widthScale, a.heightScale, a.widthScale);
      _root.compose(_p, _q, _s);

      // Core silhouette parts
      this.torsos[a.outfit].setMatrixAt(a.outfitSlot, _root);
      this.heads.setMatrixAt(i, _root);
      this.hairs[a.hair].setMatrixAt(a.hairSlot, _root);
      if (a.backpackSlot >= 0) this.backpacks.setMatrixAt(a.backpackSlot, _root);
      if (a.scarfSlot >= 0) this.scarves.setMatrixAt(a.scarfSlot, _root);

      // Articulated legs (+X left, -X right)
      const legSwing = s * 0.48 * walk;
      _s.set(1, 1, 1);

      _qLocal.setFromAxisAngle(_xAxis, legSwing);
      _local.compose(_p.set(0.105, 0.78, 0), _qLocal, _s);
      _part.multiplyMatrices(_root, _local);
      this.legs.setMatrixAt(i * 2, _part);

      _qLocal.setFromAxisAngle(_xAxis, -legSwing);
      _local.compose(_p.set(-0.105, 0.78, 0), _qLocal, _s);
      _part.multiplyMatrices(_root, _local);
      this.legs.setMatrixAt(i * 2 + 1, _part);

      // Articulated arms (left counter-swings; right swings, carries briefcase, or holds umbrella)
      const leftArmAngle = -s * 0.36 * walk;
      _qLocal.setFromAxisAngle(_xAxis, leftArmAngle);
      _local.compose(_p.set(0.255, 1.37, 0), _qLocal, _s);
      _part.multiplyMatrices(_root, _local);
      this.arms.setMatrixAt(i * 2, _part);

      const swingRight = (a.briefcaseSlot >= 0 ? s * 0.14 : s * 0.36) * walk;
      const rightArmAngle = a.umbrellaSlot >= 0 && uScale > 0.01 ? lerp(swingRight, -1.05, uScale) : swingRight;
      _qLocal.setFromAxisAngle(_xAxis, rightArmAngle);
      _local.compose(_p.set(-0.255, 1.37, 0), _qLocal, _s);
      _part.multiplyMatrices(_root, _local);
      this.arms.setMatrixAt(i * 2 + 1, _part);

      if (a.briefcaseSlot >= 0 || (showUmbrella && a.umbrellaSlot >= 0)) {
        _hand.set(0, -0.53, 0).applyMatrix4(_part);

        if (a.briefcaseSlot >= 0) {
          _e.set(swingRight * 0.4, a.yaw, 0, 'YXZ');
          _q.setFromEuler(_e);
          _s.set(a.widthScale, a.heightScale, a.widthScale);
          _m.compose(_hand, _q, _s);
          this.briefcases.setMatrixAt(a.briefcaseSlot, _m);
        }

        if (showUmbrella && a.umbrellaSlot >= 0) {
          _e.set(-0.10, a.yaw, 0, 'YXZ');
          _q.setFromEuler(_e);
          _s.setScalar(a.heightScale * uScale);
          _m.compose(_hand, _q, _s);
          this.umbrellas.setMatrixAt(a.umbrellaSlot, _m);
        }
      }
    }

    const markMatrix = (mesh: InstancedMesh) => {
      if (mesh.count > 0) mesh.instanceMatrix.needsUpdate = true;
    };
    this.torsos.forEach(markMatrix);
    this.hairs.forEach(markMatrix);
    markMatrix(this.legs);
    markMatrix(this.arms);
    markMatrix(this.heads);
    markMatrix(this.backpacks);
    markMatrix(this.briefcases);
    markMatrix(this.scarves);
    if (showUmbrella) markMatrix(this.umbrellas);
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
