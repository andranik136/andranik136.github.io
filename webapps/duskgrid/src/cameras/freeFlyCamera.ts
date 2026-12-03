import { PerspectiveCamera, Vector3 } from 'three';
import { clamp, dampFactor } from '../core/math';
import { City } from '../generator/city';

const LOOK_SENSITIVITY = 0.0024;
const MIN_SPEED = 8;
const MAX_SPEED = 160;

const _forward = new Vector3();
const _right = new Vector3();
const _targetVel = new Vector3();

/** Free 3D architectural flight & inspection camera with adjustable flight speed. */
export class FreeFlyCamera {
  readonly pos = new Vector3(0, 55, 110);
  readonly vel = new Vector3();
  yaw = 0;
  pitch = -0.35;
  speed = 45;

  activate(fromPos: Vector3, yaw: number, pitch: number): void {
    this.pos.copy(fromPos);
    this.vel.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = clamp(pitch, -1.52, 1.52);
  }

  setHeroView(city: City, camera: PerspectiveCamera): void {
    const e = city.layout.edge;
    const vx = e * 0.62;
    const vz = e * 0.72;
    const ground = city.terrain.height(vx, vz);
    this.pos.set(vx, ground + Math.max(48, e * 0.22), vz);
    this.vel.set(0, 0, 0);
    camera.position.copy(this.pos);
    camera.lookAt(0, city.terrain.height(0, 0) + 18, 0);
    camera.rotation.order = 'YXZ';
    this.yaw = camera.rotation.y;
    this.pitch = clamp(camera.rotation.x, -1.52, 1.52);
  }

  setSpeed(value: number): number {
    this.speed = clamp(value, MIN_SPEED, MAX_SPEED);
    return this.speed;
  }

  onLook(dx: number, dy: number): void {
    this.yaw -= dx * LOOK_SENSITIVITY;
    this.pitch = clamp(this.pitch - dy * LOOK_SENSITIVITY, -1.52, 1.52);
  }

  onWheel(deltaY: number): number {
    const factor = deltaY < 0 ? 1.12 : 1 / 1.12;
    return this.setSpeed(this.speed * factor);
  }

  update(dt: number, keys: ReadonlySet<string>, city: City, camera: PerspectiveCamera): void {
    let fwd = 0;
    let strafe = 0;
    let lift = 0;
    if (keys.has('KeyW') || keys.has('ArrowUp')) fwd += 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) fwd -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) strafe += 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) strafe -= 1;
    if (keys.has('KeyE') || keys.has('Space')) lift += 1;
    if (keys.has('KeyQ') || keys.has('KeyC')) lift -= 1;

    _targetVel.set(0, 0, 0);
    if (fwd !== 0 || strafe !== 0 || lift !== 0) {
      camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
      camera.updateMatrixWorld();
      camera.getWorldDirection(_forward);
      _right.crossVectors(_forward, camera.up).normalize();

      _targetVel.addScaledVector(_forward, fwd);
      _targetVel.addScaledVector(_right, strafe);
      _targetVel.y += lift;
      if (_targetVel.lengthSq() > 1e-5) _targetVel.normalize();

      const boost = keys.has('ShiftLeft') || keys.has('ShiftRight') ? 2.4 : 1;
      _targetVel.multiplyScalar(this.speed * boost);
    }

    this.vel.lerp(_targetVel, dampFactor(10, dt));
    this.pos.addScaledVector(this.vel, dt);

    const bound = city.layout.edge + 550;
    this.pos.x = clamp(this.pos.x, -bound, bound);
    this.pos.z = clamp(this.pos.z, -bound, bound);
    const minY = city.terrain.height(this.pos.x, this.pos.z) + 1.5;
    this.pos.y = clamp(this.pos.y, minY, 650);

    camera.position.copy(this.pos);
    camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
  }
}
