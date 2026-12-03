import { PerspectiveCamera, Vector3 } from 'three';
import { clamp, damp } from '../core/math';
import { City } from '../generator/city';

const EYE_HEIGHT = 1.72;
const WALK_SPEED = 4.6;
const SPRINT_SPEED = 9.2;
const LOOK_SENSITIVITY = 0.0024;

/** Street-level first-person pedestrian camera with building collision sliding. */
export class PedestrianCamera {
  readonly pos = new Vector3(0, EYE_HEIGHT, 0);
  yaw = 0;
  pitch = 0;
  private smoothY = EYE_HEIGHT;
  private bobPhase = 0;

  activate(fromPos: Vector3, yaw: number, pitch: number, city: City): void {
    const safe = city.nearestFreePoint(fromPos.x, fromPos.z);
    this.pos.x = safe.x;
    this.pos.z = safe.z;
    this.smoothY = city.groundHeight(safe.x, safe.z) + EYE_HEIGHT;
    this.pos.y = this.smoothY;
    this.yaw = yaw;
    this.pitch = clamp(pitch, -1.25, 1.35);
    this.bobPhase = 0;
  }

  onLook(dx: number, dy: number): void {
    this.yaw -= dx * LOOK_SENSITIVITY;
    this.pitch = clamp(this.pitch - dy * LOOK_SENSITIVITY, -1.25, 1.35);
  }

  update(dt: number, keys: ReadonlySet<string>, city: City, camera: PerspectiveCamera): void {
    let fwd = 0;
    let strafe = 0;
    if (keys.has('KeyW') || keys.has('ArrowUp')) fwd += 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) fwd -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) strafe += 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) strafe -= 1;

    const moving = fwd !== 0 || strafe !== 0;
    if (moving) {
      const mag = Math.hypot(fwd, strafe);
      fwd /= mag;
      strafe /= mag;

      // In Three.js YXZ Euler, camera forward is (-sin(yaw), 0, -cos(yaw)), right is (cos(yaw), 0, -sin(yaw)).
      const sinY = Math.sin(this.yaw);
      const cosY = Math.cos(this.yaw);
      const moveX = (-sinY * fwd + cosY * strafe);
      const moveZ = (-cosY * fwd - sinY * strafe);

      const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
      const speed = sprint ? SPRINT_SPEED : WALK_SPEED;
      const step = speed * dt;

      const nx = this.pos.x + moveX * step;
      if (!city.isBlocked(nx, this.pos.z, 0.45)) this.pos.x = nx;

      const nz = this.pos.z + moveZ * step;
      if (!city.isBlocked(this.pos.x, nz, 0.45)) this.pos.z = nz;

      this.bobPhase += dt * (sprint ? 12.5 : 8.5);
    }

    const targetY = city.groundHeight(this.pos.x, this.pos.z) + EYE_HEIGHT;
    this.smoothY = damp(this.smoothY, targetY, 14, dt);
    const bob = moving ? Math.sin(this.bobPhase) * 0.045 : 0;
    this.pos.y = this.smoothY + bob;

    camera.position.copy(this.pos);
    camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
  }
}
