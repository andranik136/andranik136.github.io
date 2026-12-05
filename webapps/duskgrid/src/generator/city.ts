import {
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  CircleGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Material,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  SRGBColorSpace,
  Texture,
  Vector3,
} from 'three';
import { CitySettings, CURB_HEIGHT } from '../config';
import { RNG } from '../core/rng';
import { clamp } from '../core/math';
import { createBillboardTextures } from './billboards';
import { BuildingData, generateBuildings } from './buildings';
import { cityUniforms, patchCityMaterial } from './cityMaterials';
import { mergeColored } from './geometry';
import { blockIndexAt, CityLayout, createLayout, Rect } from './layout';
import { bakeLightMaps, buildBikeLaneSigns, buildMarkings, buildParkedCars, buildPlinthGeometry, buildSignals, buildStreetProps, SignalProps } from './streets';
import { buildTerrainMesh, TerrainField } from './terrain';

/** Lighting values the city needs each frame (supplied by the atmosphere). */
export interface CityLightingState {
  lampHeads: number;
  lampColor: Color;
  neon: number;
  night: number;
}

const _m = new Matrix4();
const _q = new Quaternion();
const _p = new Vector3();
const _s = new Vector3();
const _yAxis = new Vector3(0, 1, 0);

/** A fully generated, renderable city plus spatial queries used by cameras & simulation. */
export class City {
  readonly group = new Group();
  readonly layout: CityLayout;
  readonly terrain: TerrainField;
  readonly buildings: BuildingData;
  readonly signals: SignalProps;
  readonly stats: { buildings: number; instances: number; lamps: number; trees: number };

  private readonly lampHeadMat: MeshBasicMaterial;
  private readonly neonMat: MeshBasicMaterial;
  private readonly beaconMat: MeshBasicMaterial;
  private readonly billboardMats: MeshBasicMaterial[] = [];
  private clockFaceMat: MeshBasicMaterial | null = null;
  private readonly textures: Texture[] = [];

  constructor(readonly settings: CitySettings) {
    const rng = new RNG(`${settings.seed}:city`);
    this.layout = createLayout(settings, rng);
    this.terrain = new TerrainField(settings.seed, settings.hills, this.layout.edge);
    this.group.name = 'city';

    // Terrain (also the road surface).
    this.group.add(buildTerrainMesh(this.terrain, this.layout.edge, settings.seed));

    // Raised blocks: sidewalks, curbs, lots, parks.
    const plinthMat = patchCityMaterial(new MeshStandardMaterial({ vertexColors: true, roughness: 0.88 }), {
      key: 'plinth',
      wet: true,
      surface: 'plinth',
    });
    const plinth = new Mesh(buildPlinthGeometry(this.layout, this.terrain, new RNG(`${settings.seed}:plinth`)), plinthMat);
    plinth.receiveShadow = true;
    plinth.name = 'plinths';
    this.group.add(plinth);

    this.group.add(buildMarkings(this.layout, this.terrain));
    const bikeSigns = buildBikeLaneSigns(this.layout, this.terrain);
    this.textures.push(bikeSigns.texture);
    this.group.add(bikeSigns.mesh);

    // Buildings (boxes + DTLA cylinders, pyramids, sail/sawtooth wedges & helipads).
    this.buildings = generateBuildings(this.layout, this.terrain, new RNG(`${settings.seed}:buildings`), settings.heightScale);
    this.group.add(this.buildBuildingMesh());
    this.buildCylinderMeshes();
    this.buildPyramidMesh();
    this.buildWedgeMeshes();
    this.buildHelipadMesh();
    this.group.add(this.buildTankMesh());

    const beaconGeo = new SphereGeometry(0.32, 8, 6);
    this.beaconMat = new MeshBasicMaterial({ color: 0xff2200 });
    const beacons = new InstancedMesh(beaconGeo, this.beaconMat, Math.max(1, this.buildings.beacons.length));
    beacons.count = this.buildings.beacons.length;
    this.buildings.beacons.forEach((b, i) => {
      _m.makeTranslation(b.x, b.y, b.z);
      beacons.setMatrixAt(i, _m);
    });
    beacons.computeBoundingSphere();
    this.group.add(beacons);

    // Neon signage.
    const signs = this.buildings.signs;
    this.neonMat = new MeshBasicMaterial({ color: 0xffffff });
    const neon = new InstancedMesh(new BoxGeometry(1, 1, 1), this.neonMat, Math.max(1, signs.length));
    neon.count = signs.length;
    signs.forEach((s, i) => {
      _m.compose(_p.set(s.x, s.y, s.z), _q.identity(), _s.set(s.sx, s.sy, s.sz));
      neon.setMatrixAt(i, _m);
      neon.setColorAt(i, s.color);
    });
    neon.computeBoundingSphere();
    this.group.add(neon);

    // Glowing rooftop & facade billboards + Big Ben clock faces.
    this.buildBillboards();
    this.buildClockFaces();

    // Street furniture.
    const props = buildStreetProps(this.layout, this.terrain, new RNG(`${settings.seed}:props`));
    this.lampHeadMat = props.lampHeadMat;
    this.group.add(
      props.lampPoles,
      props.lampHeads,
      ...props.treeMeshes,
      props.benches,
      props.hydrants,
      props.bins,
    );

    this.signals = buildSignals(this.layout, this.terrain);
    this.group.add(
      this.signals.poles,
      this.signals.redHeads,
      this.signals.yellowHeads,
      this.signals.greenHeads,
    );

    this.group.add(buildParkedCars(this.layout, this.terrain, new RNG(`${settings.seed}:parked`)));

    // Bake the street-light / neon spill maps and hand them to the shared uniforms.
    const maps = bakeLightMaps(
      this.layout,
      props.lampPoints,
      signs.filter((s) => !s.noSpill),
    );
    this.textures.push(maps.lamp, maps.neon);
    cityUniforms.uLampMap.value = maps.lamp;
    cityUniforms.uNeonMap.value = maps.neon;
    cityUniforms.uCityEdge.value = this.layout.edge;
    cityUniforms.uMapBounds.value.copy(maps.bounds);

    this.stats = {
      buildings: this.buildings.buildingCount,
      instances:
        this.buildings.boxes.length +
        this.buildings.cylinders.length +
        this.buildings.pyramids.length +
        this.buildings.wedges.length +
        this.buildings.helipads.length,
      lamps: props.lampPoints.length,
      trees: props.treeCount,
    };
  }

  private buildBuildingMesh(): InstancedMesh {
    const boxes = this.buildings.boxes;
    const geo = new BoxGeometry(1, 1, 1);
    const count = Math.max(1, boxes.length);
    const aWin = new Float32Array(count * 4);
    const aWin2 = new Float32Array(count * 4);
    const aBoxScale = new Float32Array(count * 3);
    const mat = patchCityMaterial(new MeshStandardMaterial({ roughness: 0.82, metalness: 0.02 }), { key: 'building', windows: true });
    const mesh = new InstancedMesh(geo, mat, count);
    mesh.count = boxes.length;
    boxes.forEach((b, i) => {
      _m.compose(_p.set(b.x, b.y, b.z), _q.identity(), _s.set(b.sx, b.sy, b.sz));
      mesh.setMatrixAt(i, _m);
      mesh.setColorAt(i, b.color);
      aWin.set([b.groundY, b.floorH, b.style, b.seed], i * 4);
      aWin2.set([b.cellW, b.occupancy, b.store, 0], i * 4);
      aBoxScale.set([b.sx, b.sy, b.sz], i * 3);
    });
    geo.setAttribute('aWin', new InstancedBufferAttribute(aWin, 4));
    geo.setAttribute('aWin2', new InstancedBufferAttribute(aWin2, 4));
    geo.setAttribute('aBoxScale', new InstancedBufferAttribute(aBoxScale, 3));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    mesh.name = 'buildings';
    return mesh;
  }

  private buildCylinderMeshes(): void {
    const all = this.buildings.cylinders;
    if (all.length === 0) return;

    const winCyls = all.filter((c) => c.style > 0);
    if (winCyls.length > 0) {
      const geo = new CylinderGeometry(1, 1, 1, 28);
      const aWin = new Float32Array(winCyls.length * 4);
      const aWin2 = new Float32Array(winCyls.length * 4);
      const mat = patchCityMaterial(new MeshStandardMaterial({ roughness: 0.56, metalness: 0.08 }), {
        key: 'building-cyl',
        cylWindows: true,
      });
      const mesh = new InstancedMesh(geo, mat, winCyls.length);
      winCyls.forEach((c, i) => {
        _m.compose(_p.set(c.x, c.y, c.z), _q.identity(), _s.set(c.r, c.h, c.r));
        mesh.setMatrixAt(i, _m);
        mesh.setColorAt(i, c.color);
        aWin.set([c.groundY, c.floorH, c.style, c.seed], i * 4);
        aWin2.set([c.cellW, c.occupancy, c.r, 0], i * 4);
      });
      geo.setAttribute('aWin', new InstancedBufferAttribute(aWin, 4));
      geo.setAttribute('aWin2', new InstancedBufferAttribute(aWin2, 4));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      mesh.name = 'buildings-cyl';
      this.group.add(mesh);
    }

    const solidCyls = all.filter((c) => c.style === 0);
    if (solidCyls.length > 0) {
      const geo = new CylinderGeometry(1, 1, 1, 24);
      const mat = patchCityMaterial(new MeshStandardMaterial({ roughness: 0.78, metalness: 0.1 }), {
        key: 'building-cyl-solid',
      });
      const mesh = new InstancedMesh(geo, mat, solidCyls.length);
      solidCyls.forEach((c, i) => {
        _m.compose(_p.set(c.x, c.y, c.z), _q.identity(), _s.set(c.r, c.h, c.r));
        mesh.setMatrixAt(i, _m);
        mesh.setColorAt(i, c.color);
      });
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      mesh.name = 'buildings-cyl-solid';
      this.group.add(mesh);
    }
  }

  private buildPyramidMesh(): void {
    const pyramids = this.buildings.pyramids;
    if (pyramids.length === 0) return;

    const geo = new ConeGeometry(Math.SQRT1_2, 1, 4).rotateY(Math.PI / 4).toNonIndexed();
    geo.computeVertexNormals();
    const mat = patchCityMaterial(new MeshStandardMaterial({ roughness: 0.76, metalness: 0.08 }), {
      key: 'building-pyramid',
    });
    const mesh = new InstancedMesh(geo, mat, pyramids.length);
    pyramids.forEach((p, i) => {
      _m.compose(_p.set(p.x, p.y, p.z), _q.identity(), _s.set(p.sx, p.sy, p.sz));
      mesh.setMatrixAt(i, _m);
      mesh.setColorAt(i, p.color);
    });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    mesh.name = 'buildings-pyramid';
    this.group.add(mesh);
  }

  private buildWedgeMeshes(): void {
    const all = this.buildings.wedges;
    if (all.length === 0) return;

    const populate = (list: typeof all, key: string, glass: boolean): void => {
      if (list.length === 0) return;
      const geo = createUnitWedgeGeometry();
      const mat = patchCityMaterial(
        new MeshStandardMaterial({ roughness: glass ? 0.08 : 0.72, metalness: glass ? 0.22 : 0.12 }),
        { key, glass },
      );
      const mesh = new InstancedMesh(geo, mat, list.length);
      list.forEach((w, i) => {
        _q.setFromAxisAngle(_yAxis, w.yaw);
        _m.compose(_p.set(w.x, w.y, w.z), _q, _s.set(w.sx, w.sy, w.sz));
        mesh.setMatrixAt(i, _m);
        mesh.setColorAt(i, w.color);
      });
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      mesh.name = key;
      this.group.add(mesh);
    };

    populate(all.filter((w) => w.glass), 'building-wedge-glass', true);
    populate(all.filter((w) => !w.glass), 'building-wedge-solid', false);
  }

  private buildHelipadMesh(): void {
    const pads = this.buildings.helipads;
    if (pads.length === 0) return;

    const baseGeo = new CylinderGeometry(1, 1.03, 0.22, 24);
    const baseMat = patchCityMaterial(new MeshStandardMaterial({ color: '#2b3038', roughness: 0.85, metalness: 0.15 }), {
      key: 'helipad-base',
    });
    const baseMesh = new InstancedMesh(baseGeo, baseMat, pads.length);

    const tex = createHelipadTexture();
    this.textures.push(tex);
    const topGeo = new CircleGeometry(0.95, 24).rotateX(-Math.PI / 2);
    const topMat = patchCityMaterial(
      new MeshStandardMaterial({
        map: tex,
        roughness: 0.78,
        metalness: 0.06,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
      { key: 'helipad-top' },
    );
    const topMesh = new InstancedMesh(topGeo, topMat, pads.length);

    pads.forEach((h, i) => {
      _m.compose(_p.set(h.x, h.y + 0.11, h.z), _q.identity(), _s.set(h.r, 1, h.r));
      baseMesh.setMatrixAt(i, _m);
      _m.compose(_p.set(h.x, h.y + 0.23, h.z), _q.identity(), _s.set(h.r, 1, h.r));
      topMesh.setMatrixAt(i, _m);
    });
    baseMesh.castShadow = true;
    baseMesh.receiveShadow = true;
    topMesh.receiveShadow = true;
    baseMesh.computeBoundingSphere();
    topMesh.computeBoundingSphere();
    this.group.add(baseMesh, topMesh);
  }

  private buildTankMesh(): InstancedMesh {
    const tanks = this.buildings.tanks;
    const steel = '#24272c';
    const wood = '#755339';
    const roof = '#3e3935';
    const legPos: [number, number][] = [
      [-0.58, -0.58],
      [0.58, -0.58],
      [-0.58, 0.58],
      [0.58, 0.58],
    ];
    const parts: { geo: BoxGeometry | CylinderGeometry | ConeGeometry; color: string }[] = [
      // Base platform beams under the wooden barrel
      { geo: new BoxGeometry(1.55, 0.045, 1.55).translate(0, 0.34, 0), color: steel },
      // Wooden stave barrel
      { geo: new CylinderGeometry(0.92, 0.96, 0.50, 14).translate(0, 0.61, 0), color: wood },
      // 3 dark steel tension hoops around barrel
      { geo: new CylinderGeometry(0.965, 0.965, 0.024, 14).translate(0, 0.43, 0), color: steel },
      { geo: new CylinderGeometry(0.955, 0.955, 0.024, 14).translate(0, 0.60, 0), color: steel },
      { geo: new CylinderGeometry(0.94, 0.94, 0.024, 14).translate(0, 0.77, 0), color: steel },
      // Conical shingle roof + finial spire
      { geo: new ConeGeometry(1.04, 0.22, 14).translate(0, 0.97, 0), color: roof },
      { geo: new CylinderGeometry(0.025, 0.04, 0.14, 6).translate(0, 1.12, 0), color: steel },
    ];
    for (const [lx, lz] of legPos) {
      parts.push({ geo: new BoxGeometry(0.08, 0.35, 0.08).translate(lx, 0.175, lz), color: steel });
    }
    // Cross-braces on trestle
    parts.push(
      { geo: new BoxGeometry(1.20, 0.035, 0.04).rotateZ(0.24).translate(0, 0.17, 0.58), color: steel },
      { geo: new BoxGeometry(1.20, 0.035, 0.04).rotateZ(-0.24).translate(0, 0.17, -0.58), color: steel },
    );

    const geo = mergeColored(parts);
    const mat = patchCityMaterial(new MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.12 }), { key: 'prop-tank' });
    const mesh = new InstancedMesh(geo, mat, Math.max(1, tanks.length));
    mesh.count = tanks.length;
    tanks.forEach((t, i) => {
      _m.compose(_p.set(t.x, t.y, t.z), _q.identity(), _s.set(t.r, t.h, t.r));
      mesh.setMatrixAt(i, _m);
    });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    return mesh;
  }

  private buildBillboards(): void {
    const bbs = this.buildings.billboards;
    if (bbs.length === 0) return;

    const frameMat = patchCityMaterial(new MeshStandardMaterial({ color: '#1b1f26', roughness: 0.72, metalness: 0.45 }), {
      key: 'prop-billboard-frame',
    });
    const frameGeo = new BoxGeometry(1.04, 1.06, 0.18).translate(0, 0, -0.10);
    const frameMesh = new InstancedMesh(frameGeo, frameMat, bbs.length);
    frameMesh.castShadow = true;
    frameMesh.receiveShadow = true;

    const legGeo = new CylinderGeometry(0.09, 0.11, 1, 6);
    const rooftopBbs = bbs.filter((b) => b.rooftop);
    const legCount = rooftopBbs.length * 2;
    const legMesh = legCount > 0 ? new InstancedMesh(legGeo, frameMat, legCount) : null;

    const adTextures = createBillboardTextures();
    this.textures.push(...adTextures);
    const variantLists: typeof bbs[] = Array.from({ length: adTextures.length }, () => []);
    bbs.forEach((b, idx) => {
      _q.setFromAxisAngle(_yAxis, b.yaw);
      _m.compose(_p.set(b.x, b.y, b.z), _q, _s.set(b.w, b.h, 1));
      frameMesh.setMatrixAt(idx, _m);
      variantLists[b.variant % adTextures.length].push(b);
    });
    frameMesh.computeBoundingSphere();
    this.group.add(frameMesh);

    if (legMesh) {
      let li = 0;
      for (const b of rooftopBbs) {
        const legH = 1.65;
        const cos = Math.cos(b.yaw);
        const sin = Math.sin(b.yaw);
        _q.setFromAxisAngle(_yAxis, b.yaw);
        for (const sx of [-1, 1]) {
          const lx = sx * b.w * 0.32;
          const lz = -0.12;
          const wx = b.x + lx * cos + lz * sin;
          const wz = b.z - lx * sin + lz * cos;
          const wy = b.y - b.h * 0.5 - legH * 0.5 + 0.1;
          _m.compose(_p.set(wx, wy, wz), _q, _s.set(1, legH, 1));
          legMesh.setMatrixAt(li++, _m);
        }
      }
      legMesh.castShadow = true;
      legMesh.computeBoundingSphere();
      this.group.add(legMesh);
    } else {
      legGeo.dispose();
    }

    const faceGeo = new PlaneGeometry(1, 1);
    let usedFaces = false;
    adTextures.forEach((tex, vIdx) => {
      const list = variantLists[vIdx];
      if (list.length === 0) return;
      usedFaces = true;
      const mat = new MeshBasicMaterial({ map: tex, color: 0xffffff });
      this.billboardMats.push(mat);
      const mesh = new InstancedMesh(faceGeo, mat, list.length);
      list.forEach((b, i) => {
        _q.setFromAxisAngle(_yAxis, b.yaw);
        _m.compose(_p.set(b.x, b.y, b.z), _q, _s.set(b.w, b.h, 1));
        mesh.setMatrixAt(i, _m);
      });
      mesh.computeBoundingSphere();
      this.group.add(mesh);
    });
    if (!usedFaces) faceGeo.dispose();
  }

  private buildClockFaces(): void {
    const faces = this.buildings.clockFaces;
    if (faces.length === 0) return;
    const tex = createClockFaceTexture();
    this.textures.push(tex);
    const mat = new MeshBasicMaterial({ map: tex, color: 0xffffff });
    this.clockFaceMat = mat;
    const geo = new PlaneGeometry(1, 1);
    const mesh = new InstancedMesh(geo, mat, faces.length);
    faces.forEach((f, i) => {
      _q.setFromAxisAngle(_yAxis, f.yaw);
      _m.compose(_p.set(f.x, f.y, f.z), _q, _s.set(f.size, f.size, 1));
      mesh.setMatrixAt(i, _m);
    });
    mesh.computeBoundingSphere();
    this.group.add(mesh);
  }

  /* ---------------------------------------------------------- per frame */

  applyLighting(state: CityLightingState, time: number): void {
    const lamp = state.lampHeads;
    this.lampHeadMat.color.copy(state.lampColor).multiplyScalar(0.25 + lamp * 3.2);
    this.lampHeadMat.color.r = Math.max(this.lampHeadMat.color.r, 0.25);
    this.lampHeadMat.color.g = Math.max(this.lampHeadMat.color.g, 0.25);
    this.lampHeadMat.color.b = Math.max(this.lampHeadMat.color.b, 0.25);
    this.neonMat.color.setScalar(0.35 + state.neon * 4.5);
    const bbGlow = 0.72 + state.night * 0.48;
    for (const bm of this.billboardMats) bm.color.setScalar(bbGlow);
    if (this.clockFaceMat) {
      this.clockFaceMat.color.setRGB(
        0.92 + state.night * 0.55,
        0.90 + state.night * 0.36,
        0.84 + state.night * 0.08,
      );
    }
    const blink = Math.sin(time * 2.4) > 0.55 ? 1 : 0.06;
    this.beaconMat.color.setRGB(blink * (1 + state.night * 5), blink * 0.08, blink * 0.03);
    this.signals.headMat.color.setScalar(0.95 + state.night * 2.0);
  }

  /* ------------------------------------------------------------ queries */

  blockAt(x: number, z: number): number {
    return blockIndexAt(this.layout, x, z);
  }

  /** Walkable surface height (sidewalks are raised by the curb height). */
  groundHeight(x: number, z: number): number {
    const h = this.terrain.height(x, z);
    return this.blockAt(x, z) >= 0 ? h + CURB_HEIGHT : h;
  }

  /** True if a point is inside a building footprint (with a small margin). */
  isBlocked(x: number, z: number, margin = 0.35): boolean {
    const b = this.blockAt(x, z);
    if (b < 0) {
      const e = this.layout.edge + 260;
      return Math.abs(x) > e || Math.abs(z) > e;
    }
    for (const r of this.buildings.footprints[b]) {
      if (x > r.x0 - margin && x < r.x1 + margin && z > r.z0 - margin && z < r.z1 + margin) return true;
    }
    return false;
  }

  /** Nearest sidewalk point to (x,z) that is not inside a building. */
  nearestFreePoint(x: number, z: number): { x: number; z: number } {
    const e = this.layout.edge;
    x = clamp(x, -e - 200, e + 200);
    z = clamp(z, -e - 200, e + 200);
    if (!this.isBlocked(x, z)) return { x, z };
    const b = this.layout.blocks[this.blockAt(x, z)];
    const mid = this.layout.sidewalk / 2;
    const cands: Rect[] = [b];
    const r = cands[0];
    const opts = [
      { x, z: r.z0 + mid, d: Math.abs(z - r.z0) },
      { x, z: r.z1 - mid, d: Math.abs(z - r.z1) },
      { x: r.x0 + mid, z, d: Math.abs(x - r.x0) },
      { x: r.x1 - mid, z, d: Math.abs(x - r.x1) },
    ].sort((a, c) => a.d - c.d);
    return { x: opts[0].x, z: opts[0].z };
  }

  dispose(): void {
    this.group.traverse((o) => {
      const mesh = o as Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const m = mesh.material as Material | Material[] | undefined;
      if (m) (Array.isArray(m) ? m : [m]).forEach((x) => x.dispose());
      if ((o as InstancedMesh).isInstancedMesh) (o as InstancedMesh).dispose();
    });
    this.textures.forEach((t) => t.dispose());
  }
}

/** Unit right-triangle prism in [-0.5, 0.5]^3: high vertical wall at z = -0.5 sloping down to z = +0.5. */
function createUnitWedgeGeometry(): BufferGeometry {
  const verts = new Float32Array([
    // Back face (z = -0.5, normal -Z)
    -0.5, -0.5, -0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5,
    -0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, -0.5, -0.5,
    // Bottom face (y = -0.5, normal -Y)
    -0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, -0.5, 0.5,
    -0.5, -0.5, -0.5, 0.5, -0.5, 0.5, -0.5, -0.5, 0.5,
    // Sloped roof face (normal +(0, +1, +1))
    -0.5, 0.5, -0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5,
    -0.5, 0.5, -0.5, 0.5, -0.5, 0.5, 0.5, 0.5, -0.5,
    // Left triangle (x = -0.5, normal -X)
    -0.5, -0.5, -0.5, -0.5, -0.5, 0.5, -0.5, 0.5, -0.5,
    // Right triangle (x = +0.5, normal +X)
    0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, -0.5, 0.5,
  ]);
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  return geo;
}

/** Crisp 256x256 DTLA rooftop helipad texture with safety yellow ring and bold H marking. */
function createHelipadTexture(): CanvasTexture {
  const s = 256;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d') as CanvasRenderingContext2D;

  ctx.fillStyle = '#2d323a';
  ctx.fillRect(0, 0, s, s);

  const cx = s * 0.5;
  const cy = s * 0.5;

  // Yellow outer safety ring
  ctx.strokeStyle = '#f2c230';
  ctx.lineWidth = 12;
  ctx.beginPath();
  ctx.arc(cx, cy, 108, 0, Math.PI * 2);
  ctx.stroke();

  // Subtle dashed white inner ring
  ctx.strokeStyle = 'rgba(235, 240, 246, 0.65)';
  ctx.lineWidth = 4;
  ctx.setLineDash([14, 12]);
  ctx.beginPath();
  ctx.arc(cx, cy, 84, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Crisp centered white 'H'
  ctx.fillStyle = '#f4f7fa';
  ctx.fillRect(cx - 42, cy - 52, 20, 104);
  ctx.fillRect(cx + 22, cy - 52, 20, 104);
  ctx.fillRect(cx - 26, cy - 11, 52, 22);

  // Small perimeter heliport indicator lights
  ctx.fillStyle = '#48f094';
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * 119, cy + Math.sin(a) * 119, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** 512x512 ornate Big Ben illuminated clock face with gold tracery, Roman numerals & spade hands. */
function createClockFaceTexture(): CanvasTexture {
  const s = 512;
  const cx = s * 0.5;
  const cy = s * 0.5;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d');
  if (ctx) {
    // Dark Gothic stone & gilded spandrel surround
    ctx.fillStyle = '#2a241c';
    ctx.fillRect(0, 0, s, s);
    ctx.strokeStyle = '#d4af4c';
    ctx.lineWidth = 14;
    ctx.strokeRect(10, 10, s - 20, s - 20);

    // Ornate gilded corner trefoils
    ctx.fillStyle = '#d4af4c';
    for (const [ox, oy] of [
      [48, 48],
      [s - 48, 48],
      [48, s - 48],
      [s - 48, s - 48],
    ]) {
      ctx.beginPath();
      ctx.arc(ox, oy, 18, 0, Math.PI * 2);
      ctx.fill();
    }

    // Backlit opal cream dial
    const rad = s * 0.42;
    const grad = ctx.createRadialGradient(cx, cy, rad * 0.08, cx, cy, rad);
    grad.addColorStop(0, '#fff9e6');
    grad.addColorStop(0.78, '#f7e7be');
    grad.addColorStop(1, '#dec68f');
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();

    // Outer cast-iron & gold bezel rings
    ctx.lineWidth = 14;
    ctx.strokeStyle = '#1f2328';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, rad + 9, 0, Math.PI * 2);
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#e6c052';
    ctx.stroke();

    // Minute track & 60 ticks
    const minR = rad * 0.89;
    ctx.beginPath();
    ctx.arc(cx, cy, minR, 0, Math.PI * 2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#1f2328';
    ctx.stroke();
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * Math.PI * 2 - Math.PI / 2;
      const isHour = i % 5 === 0;
      const r0 = isHour ? minR - 14 : minR - 7;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * minR, cy + Math.sin(a) * minR);
      ctx.lineWidth = isHour ? 4.5 : 2;
      ctx.strokeStyle = '#1d2026';
      ctx.stroke();
    }

    // Inner Gothic compass rosette
    const innerR = rad * 0.58;
    ctx.beginPath();
    ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#c89e3c';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, innerR * 0.86, 0, Math.PI * 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#1f2328';
    ctx.stroke();
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (innerR * 0.22), cy + Math.sin(a) * (innerR * 0.22));
      ctx.lineTo(cx + Math.cos(a) * (innerR * 0.86), cy + Math.sin(a) * (innerR * 0.86));
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#b9933b';
      ctx.stroke();
    }

    // Roman numerals I..XII
    const numerals = ['XII', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI'];
    ctx.fillStyle = '#181a1f';
    ctx.font = 'bold 34px Georgia, "Times New Roman", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const numR = rad * 0.73;
    numerals.forEach((txt, idx) => {
      const a = (idx / 12) * Math.PI * 2 - Math.PI / 2;
      const nx = cx + Math.cos(a) * numR;
      const ny = cy + Math.sin(a) * numR;
      ctx.save();
      ctx.translate(nx, ny);
      ctx.rotate(a + Math.PI / 2);
      ctx.fillText(txt, 0, 0);
      ctx.restore();
    });

    // Classic Big Ben clock hands (set to 10:10 for maximum visual balance)
    const drawHand = (angleRad: number, len: number, width: number) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(angleRad);
      ctx.fillStyle = '#14171c';
      ctx.beginPath();
      ctx.moveTo(-width * 0.6, 22);
      ctx.lineTo(-width * 0.45, -len * 0.72);
      ctx.lineTo(-width * 1.1, -len * 0.80);
      ctx.lineTo(0, -len);
      ctx.lineTo(width * 1.1, -len * 0.80);
      ctx.lineTo(width * 0.45, -len * 0.72);
      ctx.lineTo(width * 0.6, 22);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };
    drawHand((10.17 / 12) * Math.PI * 2, rad * 0.56, 11);
    drawHand((10 / 60) * Math.PI * 2, rad * 0.82, 8);

    // Gilded center boss
    ctx.beginPath();
    ctx.arc(cx, cy, 14, 0, Math.PI * 2);
    ctx.fillStyle = '#e5be4f';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#181a1f';
    ctx.stroke();
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}
