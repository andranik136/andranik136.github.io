import { PerspectiveCamera, Vector3 } from 'three';
import { clamp, dampFactor } from '../core/math';
import { City } from '../generator/city';
import { Traffic } from '../simulation/traffic';

const MIN_DIST = 5;
const MAX_DIST = 28;
const LOOK_SENSITIVITY = 0.003;

const _vPos = new Vector3();
const _vFwd = new Vector3();
const _desiredCam = new Vector3();
const _desiredLook = new Vector3();
const _up = new Vector3(0, 1, 0);

/** Dynamic chase camera following a selected (or random) vehicle through the street grid. */
export class ChaseCamera {
  readonly camPos = new Vector3();
  readonly lookTarget = new Vector3();
  private readonly smoothFwd = new Vector3(0, 0, 1);
  orbitYaw = 0;
  orbitPitch = 0.22;
  distance = 11;
  private initialized = false;

  activate(fromPos: Vector3, traffic: Traffic): void {
    this.camPos.copy(fromPos);
    this.initialized = true;
    if (traffic.selected < 0 || traffic.selected >= traffic.vehicles.length) {
      traffic.selected = traffic.randomVehicle();
    }
    if (traffic.selected >= 0 && traffic.getPose(traffic.selected, _vPos, _vFwd)) {
      this.smoothFwd.copy(_vFwd);
      this.lookTarget.copy(_vPos).add(new Vector3(0, 1.5, 0));
    }
  }

  onLook(dx: number, dy: number): void {
    this.orbitYaw -= dx * LOOK_SENSITIVITY;
    this.orbitPitch = clamp(this.orbitPitch + dy * LOOK_SENSITIVITY, 0.04, 1.25);
  }

  onWheel(deltaY: number): void {
    this.distance = clamp(this.distance * (deltaY > 0 ? 1.08 : 1 / 1.08), MIN_DIST, MAX_DIST);
  }

  cycleVehicle(traffic: Traffic, step = 1): number {
    const n = traffic.vehicles.length;
    if (n === 0) {
      traffic.selected = -1;
      return -1;
    }
    if (step === 0 || traffic.selected < 0) {
      traffic.selected = traffic.randomVehicle();
    } else {
      traffic.selected = (traffic.selected + step + n) % n;
    }
    this.orbitYaw = 0;
    if (traffic.getPose(traffic.selected, _vPos, _vFwd)) {
      this.smoothFwd.copy(_vFwd);
    }
    return traffic.selected;
  }

  update(dt: number, city: City, traffic: Traffic, camera: PerspectiveCamera): void {
    if (traffic.selected < 0 || traffic.selected >= traffic.vehicles.length) {
      traffic.selected = traffic.randomVehicle();
    }
    if (traffic.selected < 0 || !traffic.getPose(traffic.selected, _vPos, _vFwd)) {
      return;
    }

    const info = traffic.describe(traffic.selected);
    const vh = info ? info.height : 1.5;

    this.smoothFwd.lerp(_vFwd, dampFactor(4.5, dt));
    if (this.smoothFwd.lengthSq() > 1e-6) this.smoothFwd.normalize();

    const baseAngle = Math.atan2(this.smoothFwd.x, this.smoothFwd.z);
    const camAngle = baseAngle + this.orbitYaw;
    const dist = this.distance + Math.max(0, vh - 1.7) * 2.2;
    const horiz = Math.cos(this.orbitPitch) * dist;
    const vert = Math.sin(this.orbitPitch) * dist + vh * 0.85;

    _desiredCam.set(
      _vPos.x - Math.sin(camAngle) * horiz,
      _vPos.y + vert,
      _vPos.z - Math.cos(camAngle) * horiz,
    );
    const minY = city.terrain.height(_desiredCam.x, _desiredCam.z) + 1.4;
    if (_desiredCam.y < minY) _desiredCam.y = minY;

    _desiredLook.set(
      _vPos.x + _vFwd.x * 3.0,
      _vPos.y + vh * 0.78,
      _vPos.z + _vFwd.z * 3.0,
    );

    if (!this.initialized) {
      this.camPos.copy(_desiredCam);
      this.lookTarget.copy(_desiredLook);
      this.initialized = true;
    } else {
      this.camPos.lerp(_desiredCam, dampFactor(7.5, dt));
      this.lookTarget.lerp(_desiredLook, dampFactor(11, dt));
    }

    camera.position.copy(this.camPos);
    camera.up.copy(_up);
    camera.lookAt(this.lookTarget);
  }
}
