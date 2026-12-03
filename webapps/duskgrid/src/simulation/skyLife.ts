import {
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DoubleSide,
  Euler,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  LatheGeometry,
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
  Vector2,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clamp } from '../core/math';
import { RNG } from '../core/rng';
import { City } from '../generator/city';
import { patchCityMaterial } from '../generator/cityMaterials';
import { mergeColored } from '../generator/geometry';
import { TerrainField } from '../generator/terrain';
import { AtmosphereState } from '../lighting/atmosphere';

interface BuildingObstacle {
  id: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  cx: number;
  cz: number;
  topY: number;
}

interface Flock {
  cx: number;
  cz: number;
  rx: number;
  rz: number;
  alt: number;
  omega: number;
  phase: number;
  figure8: boolean;
  bankSign: number;
  birdStart: number;
  birdEnd: number;
}

interface Bird {
  flock: number;
  offRight: number;
  offBack: number;
  offUp: number;
  cruiseSpeed: number;
  scale: number;
  flapPhase: number;
  flapFreq: number;
  glidePeriod: number;
  glidePhase: number;
  pos: Vector3;
  vel: Vector3;
  yaw: number;
  pitch: number;
  roll: number;
}

const _m = new Matrix4();
const _mWing = new Matrix4();
const _q = new Quaternion();
const _qWing = new Quaternion();
const _e = new Euler(0, 0, 0, 'YXZ');
const _eWing = new Euler(0, 0, 0, 'YXZ');
const _s = new Vector3();
const _c = new Color();

/** Envelope radius along local Z (-20 tail .. +20 nose) for our 40 m airship. */
function blimpRadiusAtZ(z: number): number {
  const t = Math.max(0, Math.min(1, (z + 20) / 40)); // 0 = tail, 1 = nose
  // Asymmetric aerodynamic profile peaking near t = 0.60 (+4 m ahead of midship)
  return 5.45 * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.72)), 0.78);
}

function createBlimpHullTexture(): CanvasTexture {
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;

  // Vertical gradient along lathe v: bottom tail -> top nose (hull rotatedX(+PI/2) maps v=0 tail -> v=1 nose)
  const bg = ctx.createLinearGradient(0, h, 0, 0);
  bg.addColorStop(0.0, '#183052');
  bg.addColorStop(0.26, '#23426e');
  bg.addColorStop(0.28, '#d4dde6');
  bg.addColorStop(0.72, '#e2e8ef');
  bg.addColorStop(0.74, '#23426e');
  bg.addColorStop(1.0, '#162947');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Gold accent pinstripes framing the silver midship band
  ctx.fillStyle = '#e4af3c';
  ctx.fillRect(0, Math.round(h * 0.255), w, 6);
  ctx.fillRect(0, Math.round(h * 0.725), w, 6);

  // Subtle vertical hull gore panel seams
  ctx.strokeStyle = 'rgba(18, 28, 44, 0.18)';
  ctx.lineWidth = 2;
  for (let x = 0; x < w; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 32; y < h; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function createBlimpBannerTexture(): CanvasTexture {
  const w = 512;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;

  // Deep LED matrix backing
  ctx.fillStyle = '#070b14';
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = '#3ad6ff';
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, w - 8, h - 8);

  // Glowing golden marquee title
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(255, 190, 60, 0.65)';
  ctx.shadowBlur = 10;
  ctx.fillStyle = '#ffd15c';
  ctx.font = '900 38px system-ui, sans-serif';
  ctx.fillText('★  TINY LIVING CITY  ★', w / 2, 48, w - 32);
  ctx.shadowBlur = 0;

  ctx.fillStyle = '#6fe7ff';
  ctx.font = '800 18px monospace';
  ctx.fillText('AIRSHIP SKYCAM  ·  DUSK TO NIGHT', w / 2, 92, w - 40);

  // Subtle LED dot grid overlay for authentic aerial signage texture
  ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
  for (let y = 0; y < h; y += 4) {
    ctx.fillRect(0, y, w, 1);
  }

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function buildCurvedBannerGeo(sideSign: 1 | -1): BufferGeometry {
  const geo = new PlaneGeometry(16.0, 3.4, 20, 4);
  geo.rotateY(sideSign > 0 ? Math.PI / 2 : -Math.PI / 2);
  const pos = geo.attributes.position as Float32BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const z = pos.getZ(i) + 1.5; // center banner forward near widest envelope beam
    const y = pos.getY(i);
    const r = Math.max(1.2, blimpRadiusAtZ(z));
    const xCurve = Math.sqrt(Math.max(0.5, r * r - y * y)) + 0.16;
    pos.setXYZ(i, sideSign * xCurve, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

function makeWingGeo(side: 1 | -1): BufferGeometry {
  // Two-segment gull-style wing extending outward from shoulder x = 0 along +X (side=1) or -X (side=-1)
  const inner = new BoxGeometry(0.46, 0.032, 0.24).translate(side * 0.23, 0.01, -0.02);
  const outer = new BoxGeometry(0.46, 0.024, 0.16).rotateY(side * -0.28).translate(side * 0.64, -0.01, -0.10);
  const g = mergeGeometries([inner, outer], false);
  inner.dispose();
  outer.dispose();
  if (!g) throw new Error('makeWingGeo failed');
  return g;
}

/**
 * Ambient aerial life: a detailed city airship orbiting in a wide circle over
 * downtown, plus multiple animated flocks of flapping & gliding birds.
 */
export class SkyLife {
  readonly group = new Group();

  // Blimp state
  private readonly blimpRoot = new Group();
  private readonly propLeft: Mesh;
  private readonly propRight: Mesh;
  private readonly bannerMat: MeshBasicMaterial;
  private readonly beaconMat: MeshBasicMaterial;
  private readonly textures: Texture[] = [];
  private readonly orbitRadius: number;
  private readonly blimpBaseAlt: number;
  private blimpAngle = 0.65;

  // Bird flocks + horizontal spatial building-obstacle grid
  private readonly terrain: TerrainField;
  private readonly birds: Bird[] = [];
  private readonly flocks: Flock[] = [];
  private readonly birdBodies: InstancedMesh;
  private readonly birdLeftWings: InstancedMesh;
  private readonly birdRightWings: InstancedMesh;
  private readonly obsGrid: BuildingObstacle[][];
  private readonly obsStamp: Int32Array;
  private obsVisitSeq = 0;
  private readonly obsGridDim = 24;
  private readonly obsGridMin: number;
  private readonly obsGridCell: number;

  constructor(city: City, seed: string) {
    this.group.name = 'skylife';
    this.terrain = city.terrain;
    const rng = new RNG(`${seed}:skylife`);

    // 1. Spatial 24x24 obstacle grid of major buildings for smooth horizontal steering around towers
    const edge = city.layout.edge;
    this.obsGridMin = -edge - 25;
    const span = (edge + 25) * 2;
    this.obsGridCell = span / this.obsGridDim;
    this.obsGrid = Array.from({ length: this.obsGridDim * this.obsGridDim }, () => []);

    const obstacles: BuildingObstacle[] = [];
    let maxRoofY = 48;
    const addObstacle = (minX: number, maxX: number, minZ: number, maxZ: number, topY: number): void => {
      if (topY > maxRoofY) maxRoofY = topY;
      const obs: BuildingObstacle = {
        id: obstacles.length,
        minX,
        maxX,
        minZ,
        maxZ,
        cx: (minX + maxX) * 0.5,
        cz: (minZ + maxZ) * 0.5,
        topY,
      };
      obstacles.push(obs);
      const pad = 18;
      const x0 = Math.max(0, Math.floor((minX - pad - this.obsGridMin) / this.obsGridCell));
      const x1 = Math.min(this.obsGridDim - 1, Math.floor((maxX + pad - this.obsGridMin) / this.obsGridCell));
      const z0 = Math.max(0, Math.floor((minZ - pad - this.obsGridMin) / this.obsGridCell));
      const z1 = Math.min(this.obsGridDim - 1, Math.floor((maxZ + pad - this.obsGridMin) / this.obsGridCell));
      for (let gz = z0; gz <= z1; gz++) {
        for (let gx = x0; gx <= x1; gx++) {
          this.obsGrid[gz * this.obsGridDim + gx].push(obs);
        }
      }
    };

    for (const box of city.buildings.boxes) {
      const topY = box.y + box.sy * 0.5;
      if (topY > maxRoofY) maxRoofY = topY;
      if (box.sx >= 2.8 && box.sz >= 2.8 && box.sy >= 3.0) {
        addObstacle(box.x - box.sx * 0.5, box.x + box.sx * 0.5, box.z - box.sz * 0.5, box.z + box.sz * 0.5, topY);
      }
    }
    for (const cyl of city.buildings.cylinders) {
      const topY = cyl.y + cyl.h * 0.5;
      if (topY > maxRoofY) maxRoofY = topY;
      if (cyl.r >= 1.5 && cyl.h >= 3.0) {
        addObstacle(cyl.x - cyl.r, cyl.x + cyl.r, cyl.z - cyl.r, cyl.z + cyl.r, topY);
      }
    }
    for (const pyr of city.buildings.pyramids) {
      const topY = pyr.y + pyr.sy * 0.5;
      if (topY > maxRoofY) maxRoofY = topY;
      if (pyr.sx >= 2.8 && pyr.sz >= 2.8 && pyr.sy >= 2.5) {
        addObstacle(pyr.x - pyr.sx * 0.5, pyr.x + pyr.sx * 0.5, pyr.z - pyr.sz * 0.5, pyr.z + pyr.sz * 0.5, topY);
      }
    }
    for (const wdg of city.buildings.wedges) {
      const topY = wdg.y + wdg.sy * 0.5;
      if (topY > maxRoofY) maxRoofY = topY;
      if (Math.max(wdg.sx, wdg.sz) >= 2.8 && wdg.sy >= 2.5) {
        const cos = Math.abs(Math.cos(wdg.yaw));
        const sin = Math.abs(Math.sin(wdg.yaw));
        const hx = (wdg.sx * cos + wdg.sz * sin) * 0.5;
        const hz = (wdg.sx * sin + wdg.sz * cos) * 0.5;
        addObstacle(wdg.x - hx, wdg.x + hx, wdg.z - hz, wdg.z + hz, topY);
      }
    }
    this.obsStamp = new Int32Array(obstacles.length);

    // 2. Build the Circularly Orbiting Illuminated Sky Blimp
    this.orbitRadius = Math.min(Math.max(edge * 0.48, 72), 140);
    this.blimpBaseAlt = Math.max(maxRoofY + 26, 94);
    this.blimpAngle = rng.range(0, Math.PI * 2);

    const lathePts: Vector2[] = [];
    const segs = 28;
    for (let i = 0; i <= segs; i++) {
      const z = -20 + (i / segs) * 40;
      const r = i === 0 || i === segs ? 0.02 : blimpRadiusAtZ(z);
      lathePts.push(new Vector2(r, z));
    }
    const hullGeo = new LatheGeometry(lathePts, 28).rotateX(Math.PI / 2);
    const hullTex = createBlimpHullTexture();
    this.textures.push(hullTex);
    const hullMat = patchCityMaterial(
      new MeshStandardMaterial({ map: hullTex, roughness: 0.44, metalness: 0.14 }),
      { key: 'blimp-hull' },
    );
    const hullMesh = new Mesh(hullGeo, hullMat);
    this.blimpRoot.add(hullMesh);

    // Metallic nose mooring cone + trim ring + 4 cruciform tail fins
    const trimGeo = mergeColored([
      { geo: new CylinderGeometry(0.18, 0.72, 1.35, 14).rotateX(Math.PI / 2).translate(0, 0, 19.65), color: '#c8d0da' },
      { geo: new BoxGeometry(0.18, 4.1, 6.2).translate(0, 4.1, -14.2), color: '#1a3256' },
      { geo: new BoxGeometry(0.18, 3.6, 5.8).translate(0, -3.85, -14.4), color: '#1a3256' },
      { geo: new BoxGeometry(4.1, 0.18, 6.2).translate(4.1, 0, -14.2), color: '#1a3256' },
      { geo: new BoxGeometry(4.1, 0.18, 6.2).translate(-4.1, 0, -14.2), color: '#1a3256' },
      // Gold fin leading-edge trim
      { geo: new BoxGeometry(0.21, 0.25, 6.25).translate(0, 6.08, -14.2), color: '#e4af3c' },
      { geo: new BoxGeometry(0.21, 0.25, 5.85).translate(0, -5.60, -14.4), color: '#e4af3c' },
      // Underslung passenger gondola chassis + suspension struts + twin engine pods
      { geo: new BoxGeometry(2.45, 1.35, 8.8).translate(0, -5.85, 2.2), color: '#dde3eb' },
      { geo: new BoxGeometry(2.55, 0.28, 9.0).translate(0, -6.52, 2.2), color: '#182b48' },
      { geo: new CylinderGeometry(0.10, 0.10, 1.6, 6).translate(-0.95, -5.0, 5.0), color: '#262d38' },
      { geo: new CylinderGeometry(0.10, 0.10, 1.6, 6).translate(0.95, -5.0, 5.0), color: '#262d38' },
      { geo: new CylinderGeometry(0.10, 0.10, 1.6, 6).translate(-0.95, -5.0, -0.6), color: '#262d38' },
      { geo: new CylinderGeometry(0.10, 0.10, 1.6, 6).translate(0.95, -5.0, -0.6), color: '#262d38' },
      // Engine nacelles & outrigger pylons
      { geo: new BoxGeometry(1.15, 0.16, 0.45).translate(-1.75, -5.65, 0.2), color: '#2c3340' },
      { geo: new BoxGeometry(1.15, 0.16, 0.45).translate(1.75, -5.65, 0.2), color: '#2c3340' },
      { geo: new CylinderGeometry(0.36, 0.28, 1.85, 10).rotateX(Math.PI / 2).translate(-2.25, -5.65, 0.2), color: '#242b36' },
      { geo: new CylinderGeometry(0.36, 0.28, 1.85, 10).rotateX(Math.PI / 2).translate(2.25, -5.65, 0.2), color: '#242b36' },
    ]);
    const trimMat = patchCityMaterial(
      new MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.35 }),
      { key: 'blimp-trim' },
    );
    this.blimpRoot.add(new Mesh(trimGeo, trimMat));

    // Reflective gondola wrap-around cabin glass
    const gondolaGlassGeo = new BoxGeometry(2.50, 0.68, 7.6).translate(0, -5.66, 2.35);
    const gondolaGlassMat = patchCityMaterial(
      new MeshStandardMaterial({ color: '#5c82a8', roughness: 0.05, metalness: 0.18 }),
      { key: 'blimp-glass', glass: true },
    );
    this.blimpRoot.add(new Mesh(gondolaGlassGeo, gondolaGlassMat));

    // Twin spinning pusher/tractor propellers on engine nacelles
    const propGeo = mergeColored([
      { geo: new BoxGeometry(1.85, 0.15, 0.04), color: '#1b1f26' },
      { geo: new BoxGeometry(0.15, 1.85, 0.04), color: '#1b1f26' },
      { geo: new CylinderGeometry(0.12, 0.12, 0.18, 8).rotateX(Math.PI / 2), color: '#cfd6df' },
    ]);
    this.propLeft = new Mesh(propGeo, trimMat);
    this.propRight = new Mesh(propGeo, trimMat);
    this.propLeft.position.set(-2.25, -5.65, -0.78);
    this.propRight.position.set(2.25, -5.65, -0.78);
    this.blimpRoot.add(this.propLeft, this.propRight);

    // Dual glowing curved side LED banners
    const bannerTex = createBlimpBannerTexture();
    this.textures.push(bannerTex);
    this.bannerMat = new MeshBasicMaterial({ map: bannerTex, color: 0xffffff });
    this.blimpRoot.add(
      new Mesh(buildCurvedBannerGeo(1), this.bannerMat),
      new Mesh(buildCurvedBannerGeo(-1), this.bannerMat),
    );

    // Aviation navigation lights (port red, starboard green, tail white) + blinking strobe
    const navLightsGeo = mergeColored([
      { geo: new SphereGeometry(0.24, 8, 6).translate(-6.2, 0, -14.2), color: '#ff2424' },
      { geo: new SphereGeometry(0.24, 8, 6).translate(6.2, 0, -14.2), color: '#24ff6a' },
      { geo: new SphereGeometry(0.24, 8, 6).translate(0, 0, -19.8), color: '#f4f8ff' },
    ]);
    this.blimpRoot.add(new Mesh(navLightsGeo, new MeshBasicMaterial({ vertexColors: true })));

    const beaconGeo = mergeGeometries([
      new SphereGeometry(0.30, 8, 6).translate(0, 6.25, -14.2),
      new SphereGeometry(0.28, 8, 6).translate(0, -6.72, 2.2),
    ]);
    this.beaconMat = new MeshBasicMaterial({ color: 0xff2218 });
    if (beaconGeo) this.blimpRoot.add(new Mesh(beaconGeo, this.beaconMat));

    this.group.add(this.blimpRoot);

    // 3. Build 7 Flocks of Animated Birds (~84 birds total)
    const flockCount = 7;
    for (let f = 0; f < flockCount; f++) {
      const alt = f < 3 ? rng.range(26, 52) : rng.range(52, 86);
      const rx = rng.range(Math.max(42, edge * 0.25), Math.max(78, edge * 0.62));
      const rz = rng.range(Math.max(42, edge * 0.25), Math.max(78, edge * 0.62));
      const dir = rng.chance(0.5) ? 1 : -1;
      const speed = rng.range(10.5, 14.5);
      const nBirds = rng.int(10, 14);
      const birdStart = this.birds.length;
      const birdEnd = birdStart + nBirds;
      const flock: Flock = {
        cx: rng.range(-edge * 0.3, edge * 0.3),
        cz: rng.range(-edge * 0.3, edge * 0.3),
        rx,
        rz,
        alt,
        omega: (dir * speed) / Math.max(rx, rz),
        phase: rng.range(0, Math.PI * 2),
        figure8: f % 3 === 2,
        bankSign: dir,
        birdStart,
        birdEnd,
      };
      this.flocks.push(flock);

      const isSeagull = f % 2 === 0;
      for (let b = 0; b < nBirds; b++) {
        // Loose V-wedge + organic cluster offset around flock center
        const rank = Math.floor((b + 1) / 2);
        const side = b === 0 ? 0 : b % 2 === 1 ? 1 : -1;
        this.birds.push({
          flock: f,
          offRight: side * rank * 2.1 + rng.range(-0.9, 0.9),
          offBack: rank * 1.9 + rng.range(-0.8, 0.8),
          offUp: rng.range(-2.2, 2.2),
          cruiseSpeed: speed * rng.range(0.95, 1.05),
          scale: isSeagull ? rng.range(1.05, 1.45) : rng.range(0.85, 1.22),
          flapPhase: rng.range(0, Math.PI * 2),
          flapFreq: rng.range(5.8, 7.6),
          glidePeriod: rng.range(2.6, 4.2),
          glidePhase: rng.range(0, 4),
          pos: new Vector3(),
          vel: new Vector3(0, 0, 1),
          yaw: 0,
          pitch: 0,
          roll: 0,
        });
      }
    }

    const bodyGeo = mergeColored([
      // Sleek tapered fuselage, head, beak & fanned tail
      { geo: new BoxGeometry(0.16, 0.14, 0.64).translate(0, 0, 0), color: '#ffffff' },
      { geo: new BoxGeometry(0.11, 0.11, 0.20).translate(0, 0.04, 0.34), color: '#ffffff' },
      { geo: new BoxGeometry(0.05, 0.04, 0.12).translate(0, 0.03, 0.48), color: '#e2a43b' },
      { geo: new BoxGeometry(0.28, 0.03, 0.24).translate(0, 0.01, -0.38), color: '#d0d6de' },
    ]);
    const leftWingGeo = makeWingGeo(-1);
    const rightWingGeo = makeWingGeo(1);

    const bodyMat = patchCityMaterial(
      new MeshStandardMaterial({ vertexColors: true, roughness: 0.72, flatShading: true }),
      { key: 'sky-bird-body' },
    );
    const wingMat = patchCityMaterial(
      new MeshStandardMaterial({ roughness: 0.72, flatShading: true, side: DoubleSide }),
      { key: 'sky-bird-wing' },
    );

    const birdCount = Math.max(1, this.birds.length);
    this.birdBodies = new InstancedMesh(bodyGeo, bodyMat, birdCount);
    this.birdLeftWings = new InstancedMesh(leftWingGeo, wingMat, birdCount);
    this.birdRightWings = new InstancedMesh(rightWingGeo, wingMat, birdCount);
    this.birdBodies.count = this.birdLeftWings.count = this.birdRightWings.count = this.birds.length;

    const gullColors = ['#e8edf2', '#d7dfe7', '#eef2f6'];
    const cityColors = ['#434b57', '#586270', '#363d47', '#6c7582'];
    this.birds.forEach((b, i) => {
      const hex = b.flock % 2 === 0 ? rng.pick(gullColors) : rng.pick(cityColors);
      _c.set(hex).offsetHSL(0, 0, rng.range(-0.04, 0.04));
      this.birdBodies.setColorAt(i, _c);
      this.birdLeftWings.setColorAt(i, _c);
      this.birdRightWings.setColorAt(i, _c);
      this.birdBodies.castShadow = false;
      this.birdBodies.frustumCulled = false;
      this.birdLeftWings.frustumCulled = false;
      this.birdRightWings.frustumCulled = false;
    });
    for (const m of [this.birdBodies, this.birdLeftWings, this.birdRightWings]) {
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }

    this.group.add(this.birdBodies, this.birdLeftWings, this.birdRightWings);
    this.update(0, 0, { headlights: 0, lampHeads: 0, lampColor: new Color(), neon: 0, night: 0, bloom: 0.8 });
  }

  private getObsBucket(x: number, z: number): BuildingObstacle[] {
    const d = this.obsGridDim;
    const gx = Math.min(d - 1, Math.max(0, Math.floor((x - this.obsGridMin) / this.obsGridCell)));
    const gz = Math.min(d - 1, Math.max(0, Math.floor((z - this.obsGridMin) / this.obsGridCell)));
    return this.obsGrid[gz * d + gx];
  }

  /** Horizontally push a bird outside any building volume at its altitude (zero vertical jumping). */
  private pushClearOfObstacles(pos: Vector3, vel: Vector3, margin: number): void {
    const bucket = this.getObsBucket(pos.x, pos.z);
    for (let k = 0; k < bucket.length; k++) {
      const obs = bucket[k];
      if (obs.topY <= pos.y - 2.5) continue;
      const minX = obs.minX - margin;
      const maxX = obs.maxX + margin;
      const minZ = obs.minZ - margin;
      const maxZ = obs.maxZ + margin;
      if (pos.x <= minX || pos.x >= maxX || pos.z <= minZ || pos.z >= maxZ) continue;

      const dl = pos.x - minX;
      const dr = maxX - pos.x;
      const df = pos.z - minZ;
      const db = maxZ - pos.z;
      const m = Math.min(dl, dr, df, db);
      if (m === dl) {
        pos.x = minX;
        if (vel.x > 0) vel.x = 0;
      } else if (m === dr) {
        pos.x = maxX;
        if (vel.x < 0) vel.x = 0;
      } else if (m === df) {
        pos.z = minZ;
        if (vel.z > 0) vel.z = 0;
      } else {
        pos.z = maxZ;
        if (vel.z < 0) vel.z = 0;
      }
    }
  }

  update(dt: number, simTime: number, atmo: AtmosphereState): void {
    // 1. Circularly orbiting blimp
    const omegaBlimp = 10.5 / this.orbitRadius;
    this.blimpAngle += omegaBlimp * dt;
    const ang = this.blimpAngle;
    const bx = Math.cos(ang) * this.orbitRadius;
    const bz = Math.sin(ang) * this.orbitRadius;
    const by = this.blimpBaseAlt + Math.sin(simTime * 0.38) * 2.8;

    // Velocity tangent vector along circle (dx/da = -sin, dz/da = +cos)
    const tx = -Math.sin(ang);
    const tz = Math.cos(ang);
    const blimpYaw = Math.atan2(tx, tz);
    const blimpPitch = -Math.cos(simTime * 0.38) * 0.032;
    const blimpRoll = 0.055; // gentle inward bank into the circular turn

    this.blimpRoot.position.set(bx, by, bz);
    this.blimpRoot.rotation.set(blimpPitch, blimpYaw, blimpRoll, 'YXZ');

    this.propLeft.rotation.z += dt * 28;
    this.propRight.rotation.z -= dt * 28;

    const bannerBright = 0.85 + atmo.night * 0.95;
    this.bannerMat.color.setScalar(bannerBright);

    const strobe = Math.sin(simTime * 3.8) > 0.72 ? 1.0 : 0.08;
    const strobeBoost = strobe * (1.4 + atmo.night * 4.5);
    this.beaconMat.color.setRGB(strobeBoost, strobe * 0.10, strobe * 0.05);

    // 2. Animated bird flocks smoothly steering horizontally around buildings with banking turns
    const stepDt = dt > 0 ? Math.min(dt, 0.05) : 0;
    for (let i = 0; i < this.birds.length; i++) {
      const b = this.birds[i];
      const f = this.flocks[b.flock];
      const a = f.phase + simTime * f.omega;

      // Flock guide center + instantaneous tangent velocity
      const cx = f.cx + Math.cos(a) * f.rx;
      const cz = f.cz + (f.figure8 ? Math.sin(a * 2) * f.rz * 0.65 : Math.sin(a) * f.rz);
      const vx = -Math.sin(a) * f.rx * f.omega;
      const vz = (f.figure8 ? 2 * Math.cos(a * 2) * f.rz * 0.65 : Math.cos(a) * f.rz) * f.omega;
      const vLen = Math.max(0.01, Math.hypot(vx, vz));
      const fx = vx / vLen;
      const fz = vz / vLen;
      const rx = -fz;
      const rz = fx;

      const weave = Math.sin(simTime * 0.9 + b.flapPhase) * 0.85;
      const targetX = cx + rx * (b.offRight + weave) - fx * b.offBack;
      const targetZ = cz + rz * (b.offRight + weave) - fz * b.offBack;
      const minGroundY = this.terrain.height(b.pos.x, b.pos.z) + 14;
      const targetY = Math.max(minGroundY, f.alt + b.offUp + Math.sin(simTime * 0.55 + b.flapPhase * 2) * 1.4);

      if (stepDt === 0) {
        const initMinY = this.terrain.height(targetX, targetZ) + 14;
        b.pos.set(targetX, Math.max(initMinY, f.alt + b.offUp), targetZ);
        b.vel.set(fx * b.cruiseSpeed, 0, fz * b.cruiseSpeed);
        this.pushClearOfObstacles(b.pos, b.vel, 3.2);
        this.pushClearOfObstacles(b.pos, b.vel, 3.2);
        if (Math.hypot(b.vel.x, b.vel.z) < 1) {
          b.vel.set(fx * b.cruiseSpeed, 0, fz * b.cruiseSpeed);
        }
        b.yaw = Math.atan2(b.vel.x, b.vel.z);
        b.pitch = 0;
        b.roll = f.bankSign * 0.12;
      } else {
        const hCur = Math.max(0.01, Math.hypot(b.vel.x, b.vel.z));
        const hx = b.vel.x / hCur;
        const hz = b.vel.z / hCur;

        // Desired velocity: flock tangent + gentle catch-up pull toward formation slot
        const dxG = targetX - b.pos.x;
        const dzG = targetZ - b.pos.z;
        const distG = Math.hypot(dxG, dzG);
        let desVx = vx + clamp(dxG * 0.55, -8.5, 8.5);
        let desVz = vz + clamp(dzG * 0.55, -8.5, 8.5);
        if (distG > 36) {
          desVx = vx * 0.4 + (dxG / distG) * b.cruiseSpeed * 1.25;
          desVz = vz * 0.4 + (dzG / distG) * b.cruiseSpeed * 1.25;
        }
        const desSpeed = Math.hypot(desVx, desVz);
        const maxDes = b.cruiseSpeed * 1.35;
        if (desSpeed > maxDes) {
          desVx = (desVx / desSpeed) * maxDes;
          desVz = (desVz / desSpeed) * maxDes;
        }

        // Steering acceleration starts with goal-tracking pull toward desired horizontal velocity
        let steerX = (desVx - b.vel.x) * 2.2;
        let steerZ = (desVz - b.vel.z) * 2.2;

        // Proactive horizontal avoidance around building footprints at bird's current altitude
        const lookX = b.pos.x + hx * 13.0;
        const lookZ = b.pos.z + hz * 13.0;
        const stamp = ++this.obsVisitSeq;
        const b0 = this.getObsBucket(b.pos.x, b.pos.z);
        const b1 = this.getObsBucket(b.pos.x + hx * 16.0, b.pos.z + hz * 16.0);

        for (let pass = 0; pass < 2; pass++) {
          const bucket = pass === 0 ? b0 : b1;
          for (let k = 0; k < bucket.length; k++) {
            const obs = bucket[k];
            if (this.obsStamp[obs.id] === stamp) continue;
            this.obsStamp[obs.id] = stamp;
            if (obs.topY <= b.pos.y - 3.0) continue;

            const qx = clamp(b.pos.x, obs.minX, obs.maxX);
            const qz = clamp(b.pos.z, obs.minZ, obs.maxZ);
            const lqx = clamp(lookX, obs.minX, obs.maxX);
            const lqz = clamp(lookZ, obs.minZ, obs.maxZ);
            const dNow = Math.hypot(b.pos.x - qx, b.pos.z - qz);
            const dAhead = Math.hypot(lookX - lqx, lookZ - lqz);

            if (dNow >= 10.0 && dAhead >= 11.5) continue;

            let nx = b.pos.x - qx;
            let nz = b.pos.z - qz;
            const nLen = Math.hypot(nx, nz);
            if (nLen > 0.05) {
              nx /= nLen;
              nz /= nLen;
            } else {
              const cxObs = b.pos.x - obs.cx;
              const czObs = b.pos.z - obs.cz;
              const cLen = Math.max(0.05, Math.hypot(cxObs, czObs));
              nx = cxObs / cLen;
              nz = czObs / cLen;
            }

            // Pick smooth tangent around obstacle; use flock bankSign tie-breaker when head-on
            const t1x = -nz;
            const t1z = nx;
            const dotT = hx * t1x + hz * t1z;
            const sideSign = Math.abs(dotT) < 0.24 ? f.bankSign : dotT >= 0 ? 1 : -1;
            const tangX = t1x * sideSign;
            const tangZ = t1z * sideSign;

            if (dAhead < 11.5) {
              const wAhead = (1 - dAhead / 11.5) ** 2;
              steerX += tangX * wAhead * 26.0;
              steerZ += tangZ * wAhead * 26.0;
            }
            if (dNow < 9.0) {
              const wClose = (1 - dNow / 9.0) ** 2;
              steerX += (nx * 32.0 + tangX * 14.0) * wClose;
              steerZ += (nz * 32.0 + tangZ * 14.0) * wClose;
            }
          }
        }

        // Gentle same-flock horizontal separation so birds fan smoothly around corners
        for (let j = f.birdStart; j < f.birdEnd; j++) {
          if (j === i) continue;
          const other = this.birds[j];
          if (Math.abs(other.pos.y - b.pos.y) > 3.0) continue;
          const sx = b.pos.x - other.pos.x;
          const sz = b.pos.z - other.pos.z;
          const distS = Math.hypot(sx, sz);
          if (distS > 0.05 && distS < 2.6) {
            const wSep = 1 - distS / 2.6;
            steerX += (sx / distS) * wSep * 10.0;
            steerZ += (sz / distS) * wSep * 10.0;
          }
        }

        b.vel.x += steerX * stepDt;
        b.vel.z += steerZ * stepDt;

        const newHSpeed = Math.hypot(b.vel.x, b.vel.z);
        const clampedH = clamp(newHSpeed, b.cruiseSpeed * 0.78, b.cruiseSpeed * 1.38);
        if (newHSpeed > 0.01) {
          b.vel.x = (b.vel.x / newHSpeed) * clampedH;
          b.vel.z = (b.vel.z / newHSpeed) * clampedH;
        }

        const wantVy = clamp((targetY - b.pos.y) * 1.15, -2.0, 2.0);
        b.vel.y += (wantVy - b.vel.y) * Math.min(1, stepDt * 3.0);

        b.pos.addScaledVector(b.vel, stepDt);
        this.pushClearOfObstacles(b.pos, b.vel, 2.5);

        const prevYaw = b.yaw;
        const newYaw = Math.atan2(b.vel.x, b.vel.z);
        const dYaw = Math.atan2(Math.sin(newYaw - prevYaw), Math.cos(newYaw - prevYaw));
        const turnRate = dYaw / stepDt;
        const targetRoll = clamp(-turnRate * 0.52, -0.62, 0.62);

        b.yaw = newYaw;
        b.pitch = -clamp(Math.atan2(b.vel.y, Math.max(1.0, clampedH)), -0.18, 0.18);
        b.roll += (targetRoll - b.roll) * Math.min(1, stepDt * 5.5);
      }

      _e.set(b.pitch, b.yaw, b.roll, 'YXZ');
      _q.setFromEuler(_e);
      _s.setScalar(b.scale);
      _m.compose(b.pos, _q, _s);
      this.birdBodies.setMatrixAt(i, _m);

      // Realistic intermittent wingbeats: 62% active flapping, 38% level thermal glide
      const burst = ((simTime + b.glidePhase) % b.glidePeriod) / b.glidePeriod;
      const flapAmp = burst < 0.62 ? 0.62 * Math.sin(burst * Math.PI / 0.62) + 0.14 : 0.05;
      const flapAngle = Math.sin(simTime * b.flapFreq * Math.PI * 2 + b.flapPhase) * flapAmp + (burst >= 0.62 ? 0.14 : 0.04);

      _eWing.set(0, 0, flapAngle, 'YXZ');
      _qWing.setFromEuler(_eWing);
      _mWing.makeRotationFromQuaternion(_qWing);
      _mWing.multiplyMatrices(_m, _mWing);
      this.birdRightWings.setMatrixAt(i, _mWing);

      _eWing.set(0, 0, -flapAngle, 'YXZ');
      _qWing.setFromEuler(_eWing);
      _mWing.makeRotationFromQuaternion(_qWing);
      _mWing.multiplyMatrices(_m, _mWing);
      this.birdLeftWings.setMatrixAt(i, _mWing);
    }

    if (this.birds.length > 0) {
      this.birdBodies.instanceMatrix.needsUpdate = true;
      this.birdLeftWings.instanceMatrix.needsUpdate = true;
      this.birdRightWings.instanceMatrix.needsUpdate = true;
    }
  }

  dispose(): void {
    this.group.traverse((o) => {
      const mesh = o as Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material as Material | Material[] | undefined;
      if (mat) (Array.isArray(mat) ? mat : [mat]).forEach((m) => m.dispose());
      if ((o as InstancedMesh).isInstancedMesh) (o as InstancedMesh).dispose();
    });
    this.textures.forEach((t) => t.dispose());
  }
}
