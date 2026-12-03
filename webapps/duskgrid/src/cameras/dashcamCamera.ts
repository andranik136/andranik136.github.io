import { PerspectiveCamera, Vector3 } from 'three';
import { clamp, damp, dampFactor } from '../core/math';
import { City } from '../generator/city';
import { Traffic } from '../simulation/traffic';

const _vPos = new Vector3();
const _vFwd = new Vector3();
const _right = new Vector3();
const _up = new Vector3(0, 1, 0);
const _look = new Vector3();

/** Wide-angle windshield dashcam POV mounted on a moving vehicle (host vehicle hidden). */
export class DashcamCamera {
  fov = 84;
  private readonly smoothFwd = new Vector3(0, 0, 1);
  private glanceYaw = 0;
  private glancePitch = 0;
  private initialized = false;

  activate(traffic: Traffic, camera: PerspectiveCamera): void {
    this.initialized = false;
    this.glanceYaw = 0;
    this.glancePitch = 0;
    if (traffic.selected < 0 || traffic.selected >= traffic.vehicles.length) {
      traffic.selected = traffic.randomVehicle();
    }
    traffic.hiddenVehicle = traffic.selected;
    if (Math.abs(camera.fov - this.fov) > 0.1) {
      camera.fov = this.fov;
      camera.updateProjectionMatrix();
    }
  }

  setFov(next: number, camera?: PerspectiveCamera): number {
    this.fov = clamp(next, 72, 105);
    if (camera) {
      camera.fov = this.fov;
      camera.updateProjectionMatrix();
    }
    return this.fov;
  }

  onLook(dx: number, dy: number): void {
    this.glanceYaw = clamp(this.glanceYaw - dx * 0.0028, -1.15, 1.15);
    this.glancePitch = clamp(this.glancePitch - dy * 0.0022, -0.35, 0.35);
  }

  cycleVehicle(traffic: Traffic, step = 1): number {
    const n = traffic.vehicles.length;
    if (n === 0) {
      traffic.selected = -1;
      traffic.hiddenVehicle = -1;
      return -1;
    }
    if (step === 0 || traffic.selected < 0) {
      traffic.selected = traffic.randomVehicle();
    } else {
      traffic.selected = (traffic.selected + step + n) % n;
    }
    traffic.hiddenVehicle = traffic.selected;
    this.glanceYaw = 0;
    this.glancePitch = 0;
    this.initialized = false;
    return traffic.selected;
  }

  update(dt: number, _city: City, traffic: Traffic, camera: PerspectiveCamera): void {
    if (traffic.selected < 0 || traffic.selected >= traffic.vehicles.length) {
      traffic.selected = traffic.randomVehicle();
      this.initialized = false;
    }
    traffic.hiddenVehicle = traffic.selected;
    if (traffic.selected < 0 || !traffic.getPose(traffic.selected, _vPos, _vFwd)) {
      return;
    }

    const info = traffic.describe(traffic.selected);
    const vh = info ? info.height : 1.5;
    const vl = info ? info.length : 4.7;

    if (Math.abs(camera.fov - this.fov) > 0.1) {
      camera.fov = this.fov;
      camera.updateProjectionMatrix();
    }

    if (!this.initialized) {
      this.smoothFwd.copy(_vFwd);
      this.initialized = true;
    } else {
      this.smoothFwd.lerp(_vFwd, dampFactor(14, dt));
      if (this.smoothFwd.lengthSq() > 1e-6) this.smoothFwd.normalize();
      this.glanceYaw = damp(this.glanceYaw, 0, 1.5, dt);
      this.glancePitch = damp(this.glancePitch, 0, 1.5, dt);
    }

    const fwdDist = vl * 0.22;
    const height = Math.max(1.22, vh * 0.8);
    camera.position.set(
      _vPos.x + _vFwd.x * fwdDist,
      _vPos.y + height + _vFwd.y * fwdDist,
      _vPos.z + _vFwd.z * fwdDist,
    );

    _right.crossVectors(this.smoothFwd, _up);
    if (_right.lengthSq() > 1e-6) _right.normalize();
    else _right.set(1, 0, 0);

    const lookDist = 20;
    _look
      .copy(camera.position)
      .addScaledVector(this.smoothFwd, lookDist * Math.cos(this.glanceYaw))
      .addScaledVector(_right, lookDist * Math.sin(this.glanceYaw));
    _look.y += lookDist * Math.sin(this.glancePitch) - 0.25;

    camera.up.copy(_up);
    camera.lookAt(_look);
  }
}
