import { Euler, PerspectiveCamera, Vector2 } from 'three';
import { CameraMode, DroneAltitudeMode } from '../config';
import { City } from '../generator/city';
import { Traffic } from '../simulation/traffic';
import { CinematicCamera } from './cinematicCamera';
import { DashcamCamera } from './dashcamCamera';
import { FPVDroneCamera } from './droneCamera';
import { FreeFlyCamera } from './freeFlyCamera';

const _euler = new Euler(0, 0, 0, 'YXZ');

export interface CameraEvents {
  onModeChange?: (mode: CameraMode) => void;
  onFlySpeedChange?: (speed: number) => void;
  onCinematicShotChange?: (label: string) => void;
  onCanvasClick?: (ndc: Vector2) => void;
}

/** Coordinates Cinematic, Dashcam, FPV Drone and Free-Fly POVs with seamless pose handoff. */
export class CameraManager {
  readonly camera: PerspectiveCamera;
  readonly cinematic = new CinematicCamera();
  readonly dashcam = new DashcamCamera();
  readonly drone = new FPVDroneCamera();
  readonly fly = new FreeFlyCamera();
  mode: CameraMode = 'cinematic';

  private readonly keys = new Set<string>();
  private dragging = false;
  private activePointerId: number | null = null;
  private lastX = 0;
  private lastY = 0;
  private dragDist = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private city: City,
    private traffic: Traffic,
    private readonly events: CameraEvents = {},
  ) {
    const w = Math.max(1, canvas.clientWidth);
    const h = Math.max(1, canvas.clientHeight);
    this.camera = new PerspectiveCamera(50, w / h, 0.25, 4500);
    this.camera.rotation.order = 'YXZ';

    this.cinematic.onCityChanged(city);
    this.drone.onCityChanged(city);
    this.cinematic.activate(city, this.camera);

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    canvas.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
  }

  setMode(next: CameraMode): void {
    if (this.mode === next) return;
    if (this.mode === 'dashcam') {
      this.traffic.selected = -1;
      this.traffic.hiddenVehicle = -1;
    }
    _euler.setFromQuaternion(this.camera.quaternion, 'YXZ');
    const prevPos = this.camera.position.clone();
    const prevYaw = _euler.y;
    const prevPitch = _euler.x;

    this.mode = next;
    if (next === 'cinematic') {
      this.cinematic.activate(this.city, this.camera);
      this.events.onCinematicShotChange?.(this.cinematic.getShotLabel());
    } else if (next === 'dashcam') {
      this.dashcam.activate(this.traffic, this.camera);
      this.dashcam.update(0, this.city, this.traffic, this.camera);
    } else if (next === 'drone') {
      this.drone.activate(this.city, this.camera);
    } else {
      if (Math.abs(this.camera.fov - 58) > 0.1) {
        this.camera.fov = 58;
        this.camera.updateProjectionMatrix();
      }
      if (prevPos.y < this.city.terrain.height(prevPos.x, prevPos.z) + 4) {
        prevPos.y += 6;
      }
      this.fly.activate(prevPos, prevYaw, prevPitch);
      this.fly.update(0, this.keys, this.city, this.camera);
    }
    this.events.onModeChange?.(next);
  }

  onWorldChanged(city: City, traffic: Traffic, resetHero = false): void {
    this.city = city;
    this.traffic = traffic;
    this.cinematic.onCityChanged(city);
    this.drone.onCityChanged(city);
    if (resetHero) {
      this.traffic.hiddenVehicle = -1;
      this.mode = 'cinematic';
      this.cinematic.activate(city, this.camera);
      this.events.onModeChange?.('cinematic');
      this.events.onCinematicShotChange?.(this.cinematic.getShotLabel());
      return;
    }
    if (this.mode === 'dashcam') {
      this.dashcam.activate(traffic, this.camera);
    } else if (this.mode === 'drone') {
      this.drone.activate(city, this.camera);
    }
  }

  onTrafficChanged(traffic: Traffic): void {
    this.traffic = traffic;
    if (this.mode === 'dashcam') {
      this.dashcam.activate(traffic, this.camera);
    }
  }

  setHeroViewForBenchmark(): void {
    this.camera.fov = 58;
    this.camera.updateProjectionMatrix();
    this.fly.setHeroView(this.city, this.camera);
  }

  nextCinematicShot(step = 1): string {
    const label = this.cinematic.nextShot(step);
    this.cinematic.update(0, this.city, this.camera);
    this.events.onCinematicShotChange?.(label);
    return label;
  }

  setCinematicAuto(enabled: boolean): void {
    this.cinematic.setAutoCycle(enabled);
  }

  getCinematicLabel(): string {
    return this.cinematic.getShotLabel();
  }

  setDashcamFov(fov: number): number {
    return this.dashcam.setFov(fov, this.mode === 'dashcam' ? this.camera : undefined);
  }

  cycleDashcamVehicle(step = 1): number {
    return this.dashcam.cycleVehicle(this.traffic, step);
  }

  pickRandomDashcamVehicle(): number {
    return this.dashcam.cycleVehicle(this.traffic, 0);
  }

  setDroneSpeed(speed: number): number {
    return this.drone.setSpeed(speed);
  }

  setDroneAltitude(mode: DroneAltitudeMode): void {
    this.drone.setAltitudeMode(mode);
  }

  resetDroneRoute(): void {
    this.drone.resetRoute(this.city);
  }

  triggerDroneSkyscraper(): void {
    this.drone.triggerSkyscraperShot(this.city);
  }

  getFlySpeed(): number {
    return this.fly.speed;
  }

  setFlySpeed(speed: number): void {
    const updated = this.fly.setSpeed(speed);
    this.events.onFlySpeedChange?.(updated);
  }

  resize(width: number, height: number): void {
    this.camera.aspect = Math.max(1, width) / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  update(dt: number): void {
    if (this.mode === 'cinematic') {
      const switched = this.cinematic.update(dt, this.city, this.camera);
      if (switched) this.events.onCinematicShotChange?.(this.cinematic.getShotLabel());
    } else if (this.mode === 'dashcam') {
      this.dashcam.update(dt, this.city, this.traffic, this.camera);
    } else if (this.mode === 'drone') {
      this.drone.update(dt, this.city, this.camera);
    } else {
      this.fly.update(dt, this.keys, this.city, this.camera);
    }
  }

  private isTyping(): boolean {
    const el = document.activeElement;
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (this.isTyping()) return;
    this.keys.add(e.code);
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private readonly onBlur = (): void => {
    this.keys.clear();
    this.dragging = false;
    this.activePointerId = null;
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    this.dragging = true;
    this.activePointerId = e.pointerId;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.dragDist = 0;
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.dragging || e.pointerId !== this.activePointerId) return;
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.dragDist += Math.hypot(dx, dy);

    if (this.mode === 'cinematic') this.cinematic.onLook(dx, dy);
    else if (this.mode === 'dashcam') this.dashcam.onLook(dx, dy);
    else if (this.mode === 'drone') this.drone.onLook(dx, dy);
    else this.fly.onLook(dx, dy);
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (!this.dragging || e.pointerId !== this.activePointerId) return;
    this.dragging = false;
    this.activePointerId = null;
    if (this.dragDist <= 5 && e.type === 'pointerup') {
      const rect = this.canvas.getBoundingClientRect();
      const ndc = new Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      this.events.onCanvasClick?.(ndc);
    }
  };

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    if (this.mode === 'fly') {
      const speed = this.fly.onWheel(e.deltaY);
      this.events.onFlySpeedChange?.(speed);
    }
  };

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.removeEventListener('wheel', this.onWheel);
  }
}
