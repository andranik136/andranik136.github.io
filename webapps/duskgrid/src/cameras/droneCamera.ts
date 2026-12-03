import { PerspectiveCamera, Vector3 } from 'three';
import { DroneAltitudeMode, JUNCTION_CLEAR } from '../config';
import { clamp, damp, dampFactor } from '../core/math';
import { City } from '../generator/city';
import { RoadGraph } from '../simulation/roadGraph';

interface SkyscraperTarget {
  x: number;
  z: number;
  radius: number;
  topY: number;
  safeOrbitY: number;
}

type DronePhase = 'cruise' | 'climb' | 'orbit' | 'dive';

const _targetPos = new Vector3();
const _targetLook = new Vector3();
const _up = new Vector3(0, 1, 0);

function easeInOut(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/** Smooth autonomous FPV drone with long avenue cruises, gentle turns, and skyscraper climb-and-orbit shots. */
export class FPVDroneCamera {
  speed = 14;
  altitudeMode: DroneAltitudeMode = 'dynamic';
  fov = 78;

  private graph: RoadGraph | null = null;
  private towers: SkyscraperTarget[] = [];
  private phase: DronePhase = 'cruise';

  // RoadGraph corridor state
  private leg: 'edge' | 'turn' = 'edge';
  private isCornerTurn = false;
  private a = 0;
  private b = 0;
  private c = 0;
  private p0x = 0;
  private p0z = 0;
  private p1x = 0;
  private p1z = 0;
  private p2x = 0;
  private p2z = 0;
  private len = 10;
  private t = 0;
  private blocksUntilTurn = 3;
  private blocksUntilTower = 3;

  // Skyscraper climb / orbit / dive state
  private activeTower: SkyscraperTarget | null = null;
  private lastTowerIndex = -1;
  private phaseT = 0;
  private phaseDur = 4.2;
  private orbitAngle0 = 0;
  private orbitDir = 1;
  private orbitArc = Math.PI * 1.45;
  private orbitRadius = 24;
  private manP0 = new Vector3();
  private manP1 = new Vector3();
  private manP2 = new Vector3();
  private readonly climbStartLook = new Vector3();
  private resumeEdgeA = 0;
  private resumeEdgeB = 0;

  // Continuous smoothed drone state (eliminates harsh snap/whip on transitions & corners)
  private x = 0;
  private z = 0;
  private y = 16;
  private fx = 0;
  private fz = 1;
  private yaw = 0;
  private roll = 0;
  private curSpeed = 14;
  private flightClock = 0;
  private lookYawTrim = 0;
  private lookPitchTrim = 0;
  private readonly smoothPos = new Vector3();
  private readonly smoothLook = new Vector3();
  private camInitialized = false;

  onCityChanged(city: City): void {
    this.graph = new RoadGraph(city.layout);
    this.indexSkyscrapers(city);
    this.resetRoute(city);
  }

  private indexSkyscrapers(city: City): void {
    const boxes = city.buildings.boxes;
    const raw: { x: number; z: number; radius: number; topY: number; h: number }[] = [];
    for (const b of boxes) {
      const topY = b.y + b.sy * 0.5;
      const h = topY - b.groundY;
      if (h < 28) continue;
      raw.push({
        x: b.x,
        z: b.z,
        radius: Math.hypot(b.sx * 0.5, b.sz * 0.5),
        topY,
        h,
      });
    }
    raw.sort((u, v) => v.topY - u.topY);

    // Group tiered boxes belonging to the same skyscraper footprint
    const towers: { x: number; z: number; crownR: number; topY: number }[] = [];
    for (const cand of raw) {
      let merged = false;
      for (const t of towers) {
        if (Math.hypot(cand.x - t.x, cand.z - t.z) < 18) {
          merged = true;
          break;
        }
      }
      if (!merged && cand.h >= 38) {
        towers.push({ x: cand.x, z: cand.z, crownR: cand.radius, topY: cand.topY });
      }
    }
    if (towers.length === 0 && raw.length > 0) {
      towers.push({ x: raw[0].x, z: raw[0].z, crownR: raw[0].radius, topY: raw[0].topY });
    }

    this.towers = towers.slice(0, 24).map((t) => {
      const orbitR = clamp(t.crownR + 15, 22, 34);
      let safeOrbitY = t.topY + 8;
      // Guarantee orbit clears every neighboring roof within the orbit corridor + margin
      for (const b of boxes) {
        const dx = b.x - t.x;
        const dz = b.z - t.z;
        const dist = Math.hypot(dx, dz) - Math.hypot(b.sx * 0.5, b.sz * 0.5);
        if (dist < orbitR + 10) {
          const bTop = b.y + b.sy * 0.5;
          if (bTop + 7 > safeOrbitY) safeOrbitY = bTop + 7;
        }
      }
      return {
        x: t.x,
        z: t.z,
        radius: orbitR,
        topY: t.topY,
        safeOrbitY,
      };
    });
    this.lastTowerIndex = -1;
  }

  resetRoute(city: City): void {
    if (!this.graph) this.graph = new RoadGraph(city.layout);
    const n1 = this.graph.n1;
    const mid = Math.floor(n1 / 2);
    const startId = Math.max(0, Math.min(this.graph.nodes.length - 1, mid * n1 + Math.max(0, mid - 1)));
    const startNode = this.graph.nodes[startId];
    const nb = startNode.neighbors[0] ?? 0;
    this.phase = 'cruise';
    this.setEdgeLeg(startId, nb);
    this.t = 0.12;
    this.blocksUntilTurn = 3;
    this.blocksUntilTower = 3;
    this.evaluateRoad();
    this.y = city.terrain.height(this.x, this.z) + this.targetAltitude();
    this.roll = 0;
    this.curSpeed = this.speed;
    this.lookYawTrim = 0;
    this.lookPitchTrim = 0;
    this.smoothPos.set(this.x, this.y, this.z);
    this.smoothLook.set(this.x + this.fx * 32, this.y - 2, this.z + this.fz * 32);
    this.climbStartLook.copy(this.smoothLook);
    this.camInitialized = false;
  }

  activate(city: City, camera: PerspectiveCamera): void {
    if (!this.graph) this.onCityChanged(city);
    if (Math.abs(camera.fov - this.fov) > 0.1) {
      camera.fov = this.fov;
      camera.updateProjectionMatrix();
    }
    this.camInitialized = false;
    this.update(0, city, camera);
  }

  setSpeed(next: number): number {
    this.speed = clamp(Math.round(next), 6, 36);
    return this.speed;
  }

  setAltitudeMode(mode: DroneAltitudeMode): void {
    this.altitudeMode = mode;
  }

  triggerSkyscraperShot(city: City): boolean {
    if (!this.graph) this.onCityChanged(city);
    if (this.towers.length === 0) return false;
    const picked = this.pickTowerNear(this.x, this.z, true);
    if (!picked) return false;
    this.beginClimb(city, picked, this.smoothPos.x, this.smoothPos.y, this.smoothPos.z);
    return true;
  }

  onLook(dx: number, dy: number): void {
    this.lookYawTrim = clamp(this.lookYawTrim - dx * 0.002, -0.65, 0.65);
    this.lookPitchTrim = clamp(this.lookPitchTrim - dy * 0.002, -0.45, 0.45);
  }

  private pickTowerNear(x: number, z: number, anyRange = false): SkyscraperTarget | null {
    if (this.towers.length === 0) return null;
    let bestIdx = -1;
    let bestScore = Infinity;
    for (let i = 0; i < this.towers.length; i++) {
      if (this.towers.length > 1 && i === this.lastTowerIndex) continue;
      const t = this.towers[i];
      const d = Math.hypot(t.x - x, t.z - z);
      if (!anyRange && d > 95) continue;
      // Balance proximity and skyline stature
      const score = d - t.topY * 0.25;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) return null;
    this.lastTowerIndex = bestIdx;
    return this.towers[bestIdx];
  }

  private nearestIntersectionEdge(tx: number, tz: number): { a: number; b: number } {
    const graph = this.graph!;
    let bestId = 0;
    let bestDist = Infinity;
    for (const node of graph.nodes) {
      const d = Math.hypot(node.x - tx, node.z - tz);
      if (d < bestDist) {
        bestDist = d;
        bestId = node.id;
      }
    }
    const nbs = graph.nodes[bestId].neighbors;
    const b = nbs[Math.floor(Math.random() * nbs.length)] ?? 0;
    return { a: bestId, b };
  }

  private beginClimb(city: City, tower: SkyscraperTarget, fromX: number, fromY: number, fromZ: number): void {
    this.activeTower = tower;
    this.phase = 'climb';
    this.phaseT = 0;
    this.orbitRadius = tower.radius;
    this.orbitAngle0 = Math.atan2(fromX - tower.x, fromZ - tower.z);
    this.orbitDir = Math.random() < 0.5 ? 1 : -1;
    this.orbitArc = Math.PI * 1.45; // sweeping ~260° orbit

    const ox = tower.x + Math.sin(this.orbitAngle0) * this.orbitRadius;
    const oz = tower.z + Math.cos(this.orbitAngle0) * this.orbitRadius;
    const climbHeight = Math.max(12, tower.safeOrbitY - fromY);
    this.phaseDur = clamp(5.2 + climbHeight / 18, 5.8, 8.8);
    this.climbStartLook.copy(this.smoothLook);

    // Quadratic climb: carry gentle forward momentum into the intersection as altitude rises, then arch out to orbit
    this.manP0.set(fromX, fromY, fromZ);
    this.manP1.set(fromX + this.fx * 5, tower.safeOrbitY, fromZ + this.fz * 5);
    this.manP2.set(ox, tower.safeOrbitY, oz);

    const edge = this.nearestIntersectionEdge(tower.x, tower.z);
    this.resumeEdgeA = edge.a;
    this.resumeEdgeB = edge.b;
    void city;
  }

  private beginOrbit(): void {
    this.phase = 'orbit';
    this.phaseT = 0;
    this.phaseDur = 8.5;
  }

  private beginDive(city: City): void {
    const tower = this.activeTower!;
    const endAngle = this.orbitAngle0 + this.orbitDir * this.orbitArc;
    const startX = tower.x + Math.sin(endAngle) * this.orbitRadius;
    const startZ = tower.z + Math.cos(endAngle) * this.orbitRadius;

    this.setEdgeLeg(this.resumeEdgeA, this.resumeEdgeB);
    this.t = 0.08;
    this.evaluateRoad();
    const resumeY = city.terrain.height(this.x, this.z) + this.targetAltitude();

    this.phase = 'dive';
    this.phaseT = 0;
    this.phaseDur = 5.6;
    // Stay above buildings horizontally over the open avenue, then dive smoothly down onto the street axis
    this.manP0.set(startX, tower.safeOrbitY, startZ);
    this.manP1.set(this.x, tower.safeOrbitY, this.z);
    this.manP2.set(this.x, resumeY, this.z);
  }

  private setEdgeLeg(a: number, b: number): void {
    if (!this.graph) return;
    const A = this.graph.nodes[a];
    const B = this.graph.nodes[b];
    const dx = Math.sign(B.x - A.x);
    const dz = Math.sign(B.z - A.z);
    const pad = JUNCTION_CLEAR + 3.5;
    this.leg = 'edge';
    this.isCornerTurn = false;
    this.a = a;
    this.b = b;
    this.p0x = A.x + dx * pad;
    this.p0z = A.z + dz * pad;
    this.p2x = B.x - dx * pad;
    this.p2z = B.z - dz * pad;
    this.p1x = (this.p0x + this.p2x) * 0.5;
    this.p1z = (this.p0z + this.p2z) * 0.5;
    this.len = Math.max(1, Math.hypot(this.p2x - this.p0x, this.p2z - this.p0z));
  }

  private setTurnLeg(): void {
    if (!this.graph) return;
    const A = this.graph.nodes[this.a];
    const B = this.graph.nodes[this.b];
    const d1x = Math.sign(B.x - A.x);
    const d1z = Math.sign(B.z - A.z);
    const options = B.neighbors.filter((nb) => nb !== this.a);
    let nextNode = this.a;

    if (options.length) {
      const straight = options.find((nb) => {
        const N = this.graph!.nodes[nb];
        return Math.sign(N.x - B.x) === d1x && Math.sign(N.z - B.z) === d1z;
      });
      const turns = options.filter((nb) => nb !== straight);

      if (this.blocksUntilTurn > 0 && straight !== undefined) {
        nextNode = straight;
        this.blocksUntilTurn--;
      } else if (turns.length > 0 && (straight === undefined || Math.random() < 0.72)) {
        nextNode = turns[Math.floor(Math.random() * turns.length)];
        this.blocksUntilTurn = 3 + Math.floor(Math.random() * 3); // 3–5 straight blocks before next turn
      } else if (straight !== undefined) {
        nextNode = straight;
      } else {
        nextNode = options[Math.floor(Math.random() * options.length)];
      }
    }

    const C = this.graph.nodes[nextNode];
    const d2x = Math.sign(C.x - B.x);
    const d2z = Math.sign(C.z - B.z);
    const pad = JUNCTION_CLEAR + 3.5;
    const ex0 = B.x - d1x * pad;
    const ez0 = B.z - d1z * pad;
    const ex1 = B.x + d2x * pad;
    const ez1 = B.z + d2z * pad;

    this.leg = 'turn';
    this.c = nextNode;
    this.isCornerTurn = d1x !== d2x || d1z !== d2z;
    this.p0x = ex0;
    this.p0z = ez0;
    this.p2x = ex1;
    this.p2z = ez1;
    if (!this.isCornerTurn) {
      this.p1x = (ex0 + ex1) * 0.5;
      this.p1z = (ez0 + ez1) * 0.5;
    } else {
      this.p1x = B.x;
      this.p1z = B.z;
    }

    let len = 0;
    let px = this.p0x;
    let pz = this.p0z;
    for (let s = 1; s <= 10; s++) {
      const t = s / 10;
      const u = 1 - t;
      const x = u * u * this.p0x + 2 * u * t * this.p1x + t * t * this.p2x;
      const z = u * u * this.p0z + 2 * u * t * this.p1z + t * t * this.p2z;
      len += Math.hypot(x - px, z - pz);
      px = x;
      pz = z;
    }
    this.len = Math.max(1, len);
  }

  private evaluateRoad(): void {
    const t = this.t;
    const u = 1 - t;
    this.x = u * u * this.p0x + 2 * u * t * this.p1x + t * t * this.p2x;
    this.z = u * u * this.p0z + 2 * u * t * this.p1z + t * t * this.p2z;
    let tx = 2 * u * (this.p1x - this.p0x) + 2 * t * (this.p2x - this.p1x);
    let tz = 2 * u * (this.p1z - this.p0z) + 2 * t * (this.p2z - this.p1z);
    const tl = Math.hypot(tx, tz);
    if (tl > 1e-5) {
      tx /= tl;
      tz /= tl;
      this.fx = tx;
      this.fz = tz;
    }
    this.yaw = Math.atan2(this.fx, this.fz);
  }

  private evalQuadMan(u: number, out: Vector3): void {
    const inv = 1 - u;
    out.set(
      inv * inv * this.manP0.x + 2 * inv * u * this.manP1.x + u * u * this.manP2.x,
      inv * inv * this.manP0.y + 2 * inv * u * this.manP1.y + u * u * this.manP2.y,
      inv * inv * this.manP0.z + 2 * inv * u * this.manP1.z + u * u * this.manP2.z,
    );
  }

  private targetAltitude(): number {
    if (this.altitudeMode === 'low') {
      return 8.0 + Math.sin(this.flightClock * 0.45) * 2.2;
    }
    if (this.altitudeMode === 'high') {
      return 38 + Math.sin(this.flightClock * 0.28) * 10;
    }
    const wave = Math.sin(this.flightClock * 0.22) * 0.5 + 0.5;
    return 7.5 + wave * wave * 28;
  }

  update(dt: number, city: City, camera: PerspectiveCamera): void {
    if (!this.graph) this.onCityChanged(city);

    if (Math.abs(camera.fov - this.fov) > 0.1) {
      camera.fov = this.fov;
      camera.updateProjectionMatrix();
    }

    if (dt > 0) {
      this.flightClock += dt;
      this.lookYawTrim = damp(this.lookYawTrim, 0, 1.4, dt);
      this.lookPitchTrim = damp(this.lookPitchTrim, 0, 1.4, dt);
    }

    let targetRoll = 0;

    if (this.phase === 'cruise') {
      if (dt > 0) {
        const prevYaw = this.yaw;
        const desiredSpeed = this.isCornerTurn ? this.speed * 0.56 : this.speed;
        this.curSpeed = damp(this.curSpeed, desiredSpeed, 3.2, dt);
        this.t += (this.curSpeed * dt) / this.len;

        let guard = 0;
        while (this.t >= 1 && guard++ < 4) {
          const carry = (this.t - 1) * this.len;
          if (this.leg === 'edge') {
            this.blocksUntilTower--;
            if (this.blocksUntilTower <= 0) {
              const B = this.graph!.nodes[this.b];
              const tower = this.pickTowerNear(B.x, B.z, false);
              if (tower) {
                this.blocksUntilTower = 3 + Math.floor(Math.random() * 3);
                this.evaluateRoad();
                this.beginClimb(city, tower, this.smoothPos.x, this.smoothPos.y, this.smoothPos.z);
                break;
              }
            }
            this.setTurnLeg();
          } else {
            this.setEdgeLeg(this.b, this.c);
          }
          this.t = carry / this.len;
        }
        if (this.phase === 'cruise') {
          this.evaluateRoad();
          const dyaw = Math.atan2(Math.sin(this.yaw - prevYaw), Math.cos(this.yaw - prevYaw));
          const yawRate = clamp(dyaw / Math.max(dt, 0.001), -1.5, 1.5);
          targetRoll = clamp(-yawRate * 0.16, -0.18, 0.18);
        }
      }

      if (this.phase === 'cruise') {
        const desiredY = city.terrain.height(this.x, this.z) + this.targetAltitude();
        this.y = dt > 0 ? damp(this.y, desiredY, 1.8, dt) : desiredY;
        const rx = -this.fz;
        const rz = this.fx;
        const sway = Math.sin(this.flightClock * 0.48) * 1.1;
        _targetPos.set(this.x + rx * sway, this.y, this.z + rz * sway);

        const lookDist = 30;
        const lfx = this.fx * Math.cos(this.lookYawTrim) - this.fz * Math.sin(this.lookYawTrim);
        const lfz = this.fx * Math.sin(this.lookYawTrim) + this.fz * Math.cos(this.lookYawTrim);
        const drop = clamp((this.y - city.terrain.height(_targetPos.x, _targetPos.z)) * 0.10, 0.8, 5.0);
        _targetLook.set(
          _targetPos.x + lfx * lookDist,
          this.y - drop + Math.sin(this.lookPitchTrim) * lookDist,
          _targetPos.z + lfz * lookDist,
        );
      }
    }

    if (this.phase === 'climb' && this.activeTower) {
      if (dt > 0) this.phaseT += dt / this.phaseDur;
      const u = easeInOut(this.phaseT);
      this.evalQuadMan(u, _targetPos);
      // Gradually tilt look from street horizon smoothly up to the skyscraper crown (zero snap)
      const crownFocusY = this.activeTower.topY - 12;
      const lookBlend = smoothBlend(u, 0.0, 0.65);
      _targetLook.set(
        this.climbStartLook.x + (this.activeTower.x - this.climbStartLook.x) * lookBlend,
        this.climbStartLook.y + (crownFocusY - this.climbStartLook.y) * lookBlend,
        this.climbStartLook.z + (this.activeTower.z - this.climbStartLook.z) * lookBlend,
      );
      targetRoll = 0.04 * this.orbitDir * Math.sin(u * Math.PI);
      if (this.phaseT >= 1) this.beginOrbit();
    } else if (this.phase === 'orbit' && this.activeTower) {
      if (dt > 0) this.phaseT += dt / this.phaseDur;
      const u = easeInOut(this.phaseT);
      const ang = this.orbitAngle0 + this.orbitDir * this.orbitArc * u;
      const t = this.activeTower;
      _targetPos.set(
        t.x + Math.sin(ang) * this.orbitRadius,
        t.safeOrbitY + Math.sin(u * Math.PI) * 3.5,
        t.z + Math.cos(ang) * this.orbitRadius,
      );
      _targetLook.set(t.x, t.topY - 12, t.z);
      targetRoll = -0.10 * this.orbitDir * Math.sin(u * Math.PI);
      if (this.phaseT >= 1) this.beginDive(city);
    } else if (this.phase === 'dive' && this.activeTower) {
      if (dt > 0) this.phaseT += dt / this.phaseDur;
      const u = easeInOut(this.phaseT);
      this.evalQuadMan(u, _targetPos);
      // Blend focus from skyscraper penthouse smoothly back onto the street corridor ahead
      const t = this.activeTower;
      const blend = smoothBlend(u, 0.20, 0.88);
      const streetLookX = this.x + this.fx * 32;
      const streetLookZ = this.z + this.fz * 32;
      const streetLookY = this.manP2.y - 2.0;
      _targetLook.set(
        t.x + (streetLookX - t.x) * blend,
        t.topY - 12 + (streetLookY - (t.topY - 12)) * blend,
        t.z + (streetLookZ - t.z) * blend,
      );
      targetRoll = 0;
      if (this.phaseT >= 1) {
        this.phase = 'cruise';
        this.y = this.manP2.y;
        this.curSpeed = this.speed * 0.72;
      }
    }

    if (!this.camInitialized || dt <= 0) {
      this.smoothPos.copy(_targetPos);
      this.smoothLook.copy(_targetLook);
      this.roll = targetRoll;
      this.camInitialized = true;
    } else {
      const posRate = this.phase === 'cruise' ? 5.5 : 3.2;
      const lookRate = this.phase === 'cruise' ? 2.0 : 1.8;
      this.smoothPos.lerp(_targetPos, dampFactor(posRate, dt));
      this.smoothLook.lerp(_targetLook, dampFactor(lookRate, dt));
      this.roll = damp(this.roll, targetRoll, 1.8, dt);
    }

    camera.position.copy(this.smoothPos);
    camera.up.copy(_up);
    camera.lookAt(this.smoothLook);
    camera.rotateZ(this.roll);
  }
}

function smoothBlend(x: number, edge0: number, edge1: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}
