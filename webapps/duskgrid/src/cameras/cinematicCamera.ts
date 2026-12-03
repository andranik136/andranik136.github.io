import { PerspectiveCamera, Vector3 } from 'three';
import { clamp, damp } from '../core/math';
import { City } from '../generator/city';

interface CinematicShot {
  name: string;
  fov: number;
  duration: number;
  p0: Vector3;
  p1: Vector3;
  l0: Vector3;
  l1: Vector3;
}

const _camPos = new Vector3();
const _lookPos = new Vector3();
const _fwd = new Vector3();
const _right = new Vector3();
const _up = new Vector3(0, 1, 0);

function smoothEase(t: number): number {
  const c = clamp(t, 0, 1);
  return 0.5 - 0.5 * Math.cos(Math.PI * c);
}

/** Curated dusk skyline and avenue panning shots along clear street corridors. */
export class CinematicCamera {
  autoCycle = true;
  private shots: CinematicShot[] = [];
  private index = 0;
  private elapsed = 0;
  private lookYawOffset = 0;
  private lookPitchOffset = 0;
  private currentFov = 50;

  onCityChanged(city: City): void {
    const lines = city.layout.lines;
    const terrain = city.terrain;
    const h = (x: number, z: number) => terrain.height(x, z);

    const midIdx = Math.floor(lines.length / 2);
    const prevIdx = Math.max(0, midIdx - 1);
    const nextIdx = Math.min(lines.length - 1, midIdx + 1);
    const farIdx = Math.min(lines.length - 1, midIdx + 2);
    const edge = city.layout.edge;

    const xMid = lines[midIdx] ?? 0;
    const zMid = lines[midIdx] ?? 0;
    const xPrev = lines[prevIdx] ?? xMid - 50;
    const zPrev = lines[prevIdx] ?? zMid - 50;
    const xNext = lines[nextIdx] ?? xMid + 50;
    const zNext = lines[nextIdx] ?? zMid + 50;
    const zFar = lines[farIdx] ?? zNext + 50;

    const yMid = h(xMid, zMid);
    const yPrev = h(xPrev, zPrev);
    const yNext = h(xNext, zNext);

    this.shots = [
      {
        name: 'Downtown Avenue Glide',
        fov: 50,
        duration: 11,
        p0: new Vector3(xMid, yPrev + 13, zPrev + 12),
        p1: new Vector3(xMid, yMid + 17, zMid + 8),
        l0: new Vector3(xMid + 6, yMid + 11, zNext + 16),
        l1: new Vector3(xMid - 4, yMid + 14, zFar + 18),
      },
      {
        name: 'Intersection Crane Sweep',
        fov: 48,
        duration: 10,
        p0: new Vector3(xMid - 14, yMid + 5.0, zMid - 12),
        p1: new Vector3(xMid + 14, yMid + 7.2, zMid - 10),
        l0: new Vector3(xMid + 4, yMid + 2.8, zMid + 22),
        l1: new Vector3(xMid - 6, yMid + 3.8, zMid + 24),
      },
      {
        name: 'Skyline Tilt-Up Reveal',
        fov: 46,
        duration: 11,
        p0: new Vector3(xNext, yNext + 6.5, zMid - 8),
        p1: new Vector3(xNext, yNext + 36, zMid + 10),
        l0: new Vector3(xMid, yMid + 18, zMid + 12),
        l1: new Vector3(xMid, yMid + 48, zMid + 4),
      },
      {
        name: 'Dusk Horizon Orbit',
        fov: 52,
        duration: 13,
        p0: new Vector3(-edge * 0.36, h(-edge * 0.36, edge * 0.36) + 68, edge * 0.36),
        p1: new Vector3(edge * 0.32, h(edge * 0.32, edge * 0.42) + 82, edge * 0.42),
        l0: new Vector3(0, yMid + 18, 0),
        l1: new Vector3(xMid * 0.5, yMid + 24, zMid * 0.5),
      },
      {
        name: 'Midtown Rooftop Pan',
        fov: 48,
        duration: 11,
        p0: new Vector3(xPrev - 10, yPrev + 24, zMid),
        p1: new Vector3(xNext + 10, yNext + 30, zMid),
        l0: new Vector3(xMid + 12, yMid + 16, zNext + 8),
        l1: new Vector3(xNext + 26, yNext + 20, zPrev - 8),
      },
      {
        name: 'Telephoto Street Rush',
        fov: 40,
        duration: 10,
        p0: new Vector3(xMid - 3.0, yPrev + 4.4, zPrev - 16),
        p1: new Vector3(xMid + 3.0, yPrev + 5.2, zPrev + 24),
        l0: new Vector3(xMid, yMid + 3.2, zNext + 25),
        l1: new Vector3(xMid, yMid + 4.0, zNext + 35),
      },
    ];
    this.index = this.index % this.shots.length;
    this.elapsed = 0;
    this.lookYawOffset = 0;
    this.lookPitchOffset = 0;
  }

  activate(city: City, camera: PerspectiveCamera): void {
    if (this.shots.length === 0) this.onCityChanged(city);
    this.update(0, city, camera);
  }

  getShotLabel(): string {
    const shot = this.shots[this.index];
    return shot ? `${this.index + 1}/${this.shots.length} · ${shot.name}` : 'Cinematic';
  }

  nextShot(step = 1): string {
    if (this.shots.length === 0) return 'Cinematic';
    this.index = (this.index + step + this.shots.length) % this.shots.length;
    this.elapsed = 0;
    this.lookYawOffset = 0;
    this.lookPitchOffset = 0;
    return this.getShotLabel();
  }

  setAutoCycle(enabled: boolean): void {
    this.autoCycle = enabled;
  }

  onLook(dx: number, dy: number): void {
    this.lookYawOffset = clamp(this.lookYawOffset - dx * 0.0025, -0.75, 0.75);
    this.lookPitchOffset = clamp(this.lookPitchOffset - dy * 0.0025, -0.45, 0.45);
  }

  update(dt: number, city: City, camera: PerspectiveCamera): boolean {
    if (this.shots.length === 0) this.onCityChanged(city);
    const shot = this.shots[this.index];
    if (!shot) return false;

    let switched = false;
    if (dt > 0) {
      this.elapsed += dt;
      if (this.elapsed >= shot.duration) {
        if (this.autoCycle) {
          this.index = (this.index + 1) % this.shots.length;
          this.elapsed = 0;
          this.lookYawOffset = 0;
          this.lookPitchOffset = 0;
          switched = true;
        } else {
          // Ping-pong gently if auto-cycle is paused
          this.elapsed = this.elapsed % (shot.duration * 2);
        }
      }
      this.lookYawOffset = damp(this.lookYawOffset, 0, 1.2, dt);
      this.lookPitchOffset = damp(this.lookPitchOffset, 0, 1.2, dt);
    }

    const active = this.shots[this.index];
    const rawT =
      this.elapsed <= active.duration
        ? this.elapsed / active.duration
        : 2 - this.elapsed / active.duration;
    const ease = smoothEase(rawT);

    _camPos.lerpVectors(active.p0, active.p1, ease);
    const minGround = city.terrain.height(_camPos.x, _camPos.z) + 2.2;
    if (_camPos.y < minGround) _camPos.y = minGround;
    _lookPos.lerpVectors(active.l0, active.l1, ease);

    if (Math.abs(this.lookYawOffset) > 1e-4 || Math.abs(this.lookPitchOffset) > 1e-4) {
      _fwd.subVectors(_lookPos, _camPos);
      const dist = Math.max(1, _fwd.length());
      _fwd.divideScalar(dist);
      _right.crossVectors(_fwd, _up).normalize();
      _lookPos
        .copy(_camPos)
        .addScaledVector(_fwd, dist)
        .addScaledVector(_right, Math.sin(this.lookYawOffset) * dist)
        .addScaledVector(_up, Math.sin(this.lookPitchOffset) * dist);
    }

    if (Math.abs(this.currentFov - active.fov) > 0.05) {
      this.currentFov = active.fov;
      camera.fov = active.fov;
      camera.updateProjectionMatrix();
    }

    camera.position.copy(_camPos);
    camera.up.copy(_up);
    camera.lookAt(_lookPos);
    return switched;
  }
}
