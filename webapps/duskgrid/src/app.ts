import {
  ACESFilmicToneMapping,
  PCFSoftShadowMap,
  Raycaster,
  Scene,
  Vector2,
} from 'three';
import { WebGPURenderer } from 'three/webgpu';
import {
  CameraMode,
  CitySettings,
  DEFAULT_CITY,
  DEFAULT_RENDER,
  DEFAULT_SIM,
  RenderSettings,
  SimSettings,
  STANDARD_BENCHMARK,
} from './config';
import { BenchmarkRunner } from './benchmark';
import { AmbientAudio } from './audio/ambientAudio';
import { CullVolume } from './core/culling';
import { randomSeedString } from './core/rng';
import { CameraManager } from './cameras/cameraManager';
import { City } from './generator/city';
import { loadCityTextures } from './generator/textures';
import { Atmosphere } from './lighting/atmosphere';
import { PostFX } from './lighting/postfx';
import { DEFAULT_MOOD, MoodSettings, PresetStore } from './lighting/presets';
import { Bicyclists } from './simulation/bicyclists';
import { Pedestrians } from './simulation/pedestrians';
import { SkyLife } from './simulation/skyLife';
import { Traffic } from './simulation/traffic';
import { HUD } from './ui/hud';

/** Top-level orchestrator for DuskGrid: renderer, world, lighting, simulation, cameras and HUD. */
export class DuskGridApp {
  private readonly renderer: WebGPURenderer;
  private readonly scene = new Scene();
  private readonly atmosphere: Atmosphere;
  private postfx: PostFX | null = null;
  private readonly presets = new PresetStore();
  private readonly raycaster = new Raycaster();
  private readonly benchmark = new BenchmarkRunner();
  private readonly ambientAudio = new AmbientAudio();
  private readonly cullVolume = new CullVolume();

  private citySettings: CitySettings = { ...DEFAULT_CITY };
  private simSettings: SimSettings = { ...DEFAULT_SIM };
  private renderSettings: RenderSettings = { ...DEFAULT_RENDER };

  private city: City;
  private traffic: Traffic;
  private pedestrians: Pedestrians;
  private bicyclists: Bicyclists;
  private skyLife: SkyLife;
  private readonly cameras: CameraManager;
  private readonly hud: HUD;

  private rafId = 0;
  private lastTime = performance.now();
  private simTime = 0;
  private atmoTime = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private currentFps = 60;
  private readonly recentFrameMs: number[] = [];
  private vehicleHudTimer = 0;
  private dashcamCrtPref = true;
  private otherCrtPref = false;

  constructor(private readonly canvas: HTMLCanvasElement, hudRoot: HTMLElement) {
    this.renderer = new WebGPURenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.shadowMap.enabled = this.renderSettings.shadows;
    this.renderer.shadowMap.type = PCFSoftShadowMap;
    this.renderer.setPixelRatio(this.renderSettings.pixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);

    this.atmosphere = new Atmosphere(this.scene, this.renderer);
    this.atmosphere.setMood(DEFAULT_MOOD);

    this.city = new City(this.citySettings);
    this.traffic = new Traffic(this.city, this.simSettings.trafficDensity, this.citySettings.seed);
    this.pedestrians = new Pedestrians(this.city, this.simSettings.pedestrianDensity, this.citySettings.seed);
    this.bicyclists = new Bicyclists(this.city, this.simSettings.trafficDensity, this.citySettings.seed);
    this.traffic.setAmbientMode(this.renderSettings.ambientMode);
    this.pedestrians.setAmbientMode(this.renderSettings.ambientMode);
    this.bicyclists.setAmbientMode(this.renderSettings.ambientMode);
    this.skyLife = new SkyLife(this.city, this.citySettings.seed);
    this.scene.add(this.city.group, this.traffic.group, this.pedestrians.group, this.bicyclists.group, this.skyLife.group);
    this.atmosphere.setShadowExtent(this.computeShadowExtent());

    this.cameras = new CameraManager(canvas, this.city, this.traffic, {
      onModeChange: (mode) => {
        const nextCrt = mode === 'dashcam' ? this.dashcamCrtPref : this.otherCrtPref;
        this.renderSettings = { ...this.renderSettings, crt: nextCrt };
        this.postfx?.setCRT(nextCrt);
        this.hud.syncRender(this.renderSettings);
        this.hud.syncCameraMode(mode);
        this.hud.syncCrtOverlay(nextCrt, mode);
        this.refreshVehicleHud();
      },
      onFlySpeedChange: (speed) => this.hud.syncFlySpeed(speed),
      onCinematicShotChange: (label) => this.hud.syncCinematicShot(label),
      onCanvasClick: (ndc) => this.handleCanvasClick(ndc),
    });

    this.hud = new HUD(
      hudRoot,
      this.citySettings,
      this.atmosphere.mood,
      this.simSettings,
      this.renderSettings,
      this.presets.all(),
      {
        onCityChange: (next) => {
          this.citySettings = { ...next };
          this.rebuildCity(true);
        },
        onRandomizeSeed: () => this.randomizeSeed(),
        onMoodChange: (partial) => this.applyMood(partial),
        onPresetSelect: (name) => this.selectPreset(name),
        onPresetSave: (name) => {
          this.presets.save(name, this.atmosphere.mood);
          this.hud.syncPresets(this.presets.all(), name);
          this.hud.showToast(`Saved preset "${name}"`);
        },
        onPresetDelete: (name) => {
          this.presets.remove(name);
          this.hud.syncPresets(this.presets.all(), null);
          this.hud.showToast(`Deleted preset "${name}"`);
        },
        onPresetExport: () => this.presets.exportJSON(),
        onPresetImport: (json) => {
          const count = this.presets.importJSON(json);
          this.hud.syncPresets(this.presets.all(), null);
          return count;
        },
        onSimChange: (partial) => this.applySim(partial),
        onRenderChange: (partial) => this.applyRender(partial),
        onCameraMode: (mode) => this.cameras.setMode(mode),
        onCinematicNext: (step) => this.hud.syncCinematicShot(this.cameras.nextCinematicShot(step)),
        onCinematicAuto: (enabled) => this.cameras.setCinematicAuto(enabled),
        onDashcamFov: (fov) => this.cameras.setDashcamFov(fov),
        onDroneSpeed: (speed) => this.cameras.setDroneSpeed(speed),
        onDroneAltitude: (mode) => {
          this.cameras.setDroneAltitude(mode);
          this.hud.syncDroneAltitude(mode);
        },
        onDroneNewRoute: () => this.cameras.resetDroneRoute(),
        onDroneSkyscraper: () => this.cameras.triggerDroneSkyscraper(),
        onFlySpeed: (speed) => this.cameras.setFlySpeed(speed),
        onCycleVehicle: (step) => {
          this.cameras.cycleDashcamVehicle(step);
          this.refreshVehicleHud();
        },
        onRandomVehicle: () => {
          this.cameras.pickRandomDashcamVehicle();
          this.refreshVehicleHud();
        },
        onClearSelection: () => {
          this.traffic.selected = -1;
          this.refreshVehicleHud();
        },
        onCapturePNG: () => this.capturePNG(),
        onToggleHUD: () => this.hud.setHidden(!this.hud.isHidden()),
        onStartBenchmark: () => this.startBenchmark(),
        onCancelBenchmark: () => this.cancelBenchmark(),
      },
    );

    this.syncStats();
    window.addEventListener('resize', this.onResize);
    window.addEventListener('keydown', this.onGlobalKeyDown);
  }

  async init(): Promise<void> {
    await Promise.all([this.renderer.init(), loadCityTextures()]);
    this.atmosphere.markReady();
    this.atmosphere.update(0, this.atmoTime, this.cameras.camera);
    this.postfx = new PostFX(this.renderer, this.scene, this.cameras.camera);
    this.postfx.setSize(window.innerWidth, window.innerHeight, this.renderSettings.pixelRatio);
    this.postfx.setBloom(this.renderSettings.bloom, this.atmosphere.mood.bloom);
    this.postfx.setCRT(this.renderSettings.crt);
    this.postfx.setMotionBlur(this.renderSettings.motionBlur);
    this.applyAmbientMode(this.renderSettings.ambientMode);
    this.hud.syncCrtOverlay(this.renderSettings.crt, this.cameras.mode);
    this.ambientAudio.setEnabled(this.simSettings.audioEnabled);
    this.ambientAudio.setVolume(this.simSettings.audioVolume);
    void this.ambientAudio.ensureStarted();

    const backend = this.renderer.backend as { isWebGPUBackend?: boolean } | undefined;
    this.hud.syncBackend(backend?.isWebGPUBackend ? 'WebGPU' : 'WebGL');
    this.syncStats();

    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  private computeShadowExtent(): number {
    const base = Math.min(260, Math.max(120, this.city.layout.edge * 0.45));
    return this.renderSettings.ambientMode ? Math.min(110, base * 0.55) : base;
  }

  private effectivePixelRatio(): number {
    return this.renderSettings.ambientMode
      ? Math.min(this.renderSettings.pixelRatio, 1.0)
      : this.renderSettings.pixelRatio;
  }

  private applyAmbientMode(enabled: boolean): void {
    // Tighten draw distance (sky dome scales to stay inside far plane) & boost smooth fog
    const targetFar = enabled ? 900 : 4500;
    if (this.cameras.camera.far !== targetFar) {
      this.cameras.camera.far = targetFar;
      this.cameras.camera.updateProjectionMatrix();
    }
    this.atmosphere.setAmbientMode(enabled);
    this.atmosphere.setShadowExtent(this.computeShadowExtent());
    this.traffic.setAmbientMode(enabled);
    this.pedestrians.setAmbientMode(enabled);
    this.bicyclists.setAmbientMode(enabled);
    // Cap pixel ratio to 1.0x in Ambient Mode & bypass extra motion-blur taps
    const pr = this.effectivePixelRatio();
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.postfx?.setSize(w, h, pr);
    this.postfx?.setMotionBlur(enabled ? 0 : this.renderSettings.motionBlur);
  }

  private applyMood(partial: Partial<MoodSettings>): void {
    this.atmosphere.setMood(partial);
    this.postfx?.setBloom(this.renderSettings.bloom, this.atmosphere.mood.bloom);
  }

  private selectPreset(name: string): void {
    const preset = this.presets.find(name);
    if (!preset) return;
    this.atmosphere.setMood(preset.mood);
    this.postfx?.setBloom(this.renderSettings.bloom, this.atmosphere.mood.bloom);
    this.hud.syncMood(this.atmosphere.mood, preset.name);
  }

  private applySim(partial: Partial<SimSettings>): void {
    const prevTraffic = this.simSettings.trafficDensity;
    const prevPeds = this.simSettings.pedestrianDensity;
    this.simSettings = { ...this.simSettings, ...partial };
    if (partial.audioEnabled !== undefined) {
      this.ambientAudio.setEnabled(this.simSettings.audioEnabled);
    }
    if (partial.audioVolume !== undefined) {
      this.ambientAudio.setVolume(this.simSettings.audioVolume);
    }

    if (partial.trafficDensity !== undefined && partial.trafficDensity !== prevTraffic) {
      this.scene.remove(this.traffic.group, this.bicyclists.group);
      this.traffic.dispose();
      this.bicyclists.dispose();
      this.traffic = new Traffic(this.city, this.simSettings.trafficDensity, this.citySettings.seed);
      this.bicyclists = new Bicyclists(this.city, this.simSettings.trafficDensity, this.citySettings.seed);
      this.traffic.setAmbientMode(this.renderSettings.ambientMode);
      this.bicyclists.setAmbientMode(this.renderSettings.ambientMode);
      this.scene.add(this.traffic.group, this.bicyclists.group);
      this.cameras.onTrafficChanged(this.traffic);
      this.refreshVehicleHud();
      this.syncStats();
    }

    if (partial.pedestrianDensity !== undefined && partial.pedestrianDensity !== prevPeds) {
      this.scene.remove(this.pedestrians.group);
      this.pedestrians.dispose();
      this.pedestrians = new Pedestrians(this.city, this.simSettings.pedestrianDensity, this.citySettings.seed);
      this.pedestrians.setAmbientMode(this.renderSettings.ambientMode);
      this.scene.add(this.pedestrians.group);
      this.syncStats();
    }
  }

  private applyRender(partial: Partial<RenderSettings>): void {
    this.renderSettings = { ...this.renderSettings, ...partial };
    if (partial.crt !== undefined) {
      if (this.cameras.mode === 'dashcam') this.dashcamCrtPref = partial.crt;
      else this.otherCrtPref = partial.crt;
      this.postfx?.setCRT(this.renderSettings.crt);
      this.hud.syncCrtOverlay(this.renderSettings.crt, this.cameras.mode);
    }
    if (partial.motionBlur !== undefined) {
      this.postfx?.setMotionBlur(this.renderSettings.ambientMode ? 0 : this.renderSettings.motionBlur);
    }
    if (partial.ambientMode !== undefined) {
      this.applyAmbientMode(this.renderSettings.ambientMode);
    }
    this.postfx?.setBloom(this.renderSettings.bloom, this.atmosphere.mood.bloom);
    this.renderer.shadowMap.enabled = this.renderSettings.shadows;
    this.atmosphere.sun.castShadow = this.renderSettings.shadows;
    if (partial.pixelRatio !== undefined) {
      const pr = this.effectivePixelRatio();
      const w = Math.max(1, window.innerWidth);
      const h = Math.max(1, window.innerHeight);
      this.renderer.setPixelRatio(pr);
      this.renderer.setSize(w, h, false);
      this.postfx?.setSize(w, h, pr);
    }
    this.hud.syncRender(this.renderSettings);
  }

  private spawnAgents(vehicleCount: number, pedCount: number): void {
    this.scene.remove(this.traffic.group, this.pedestrians.group, this.bicyclists.group);
    this.traffic.dispose();
    this.pedestrians.dispose();
    this.bicyclists.dispose();

    this.traffic = new Traffic(this.city, 1, this.citySettings.seed, vehicleCount);
    this.pedestrians = new Pedestrians(this.city, 1, this.citySettings.seed, pedCount);
    this.bicyclists = new Bicyclists(this.city, 1, this.citySettings.seed, Math.round(vehicleCount * 0.12));
    this.scene.add(this.traffic.group, this.pedestrians.group, this.bicyclists.group);
    this.cameras.onTrafficChanged(this.traffic);
    this.refreshVehicleHud();
    this.syncStats();
  }

  private startBenchmark(): void {
    this.citySettings = { ...STANDARD_BENCHMARK.city };
    this.simSettings = {
      ...DEFAULT_SIM,
      paused: false,
      audioEnabled: this.simSettings.audioEnabled,
      audioVolume: this.simSettings.audioVolume,
    };
    this.renderSettings = { ...STANDARD_BENCHMARK.render };
    this.atmosphere.setMood(DEFAULT_MOOD);

    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.renderer.shadowMap.enabled = this.renderSettings.shadows;
    this.atmosphere.sun.castShadow = this.renderSettings.shadows;
    this.renderer.setPixelRatio(this.renderSettings.pixelRatio);
    this.renderer.setSize(w, h, false);
    this.postfx?.setSize(w, h, this.renderSettings.pixelRatio);
    this.postfx?.setBloom(this.renderSettings.bloom, this.atmosphere.mood.bloom);
    this.otherCrtPref = false;
    this.postfx?.setCRT(this.renderSettings.crt);
    this.postfx?.setMotionBlur(this.renderSettings.motionBlur);
    this.applyAmbientMode(false);
    this.hud.syncCrtOverlay(this.renderSettings.crt, this.cameras.mode);

    this.hud.syncCity(this.citySettings);
    this.hud.syncSim(this.simSettings);
    this.hud.syncRender(this.renderSettings);
    this.hud.syncMood(this.atmosphere.mood, 'Golden Dusk');
    this.rebuildCity(true);
    this.cameras.setHeroViewForBenchmark();

    const first = this.benchmark.start();
    this.spawnAgents(first.vehicles, first.pedestrians);
    this.hud.setMenuOpen(false);
    this.hud.setHidden(false);
    this.simTime = 0;
    this.hud.showToast('Starting Standard Stress Benchmark (< 29 FPS cutoff)...');
  }

  private cancelBenchmark(): void {
    if (!this.benchmark.active) return;
    this.benchmark.cancel();
    this.hud.syncBenchmarkProgress(null);
    this.cameras.onWorldChanged(this.city, this.traffic, true);
    this.hud.showToast('Benchmark cancelled');
  }

  private randomizeSeed(): void {
    this.citySettings = { ...this.citySettings, seed: randomSeedString() };
    this.hud.syncCity(this.citySettings);
    this.rebuildCity(true);
    this.hud.showToast(`Seed: ${this.citySettings.seed}`);
  }

  private rebuildCity(resetHero: boolean): void {
    this.scene.remove(this.city.group, this.traffic.group, this.pedestrians.group, this.bicyclists.group, this.skyLife.group);
    this.traffic.dispose();
    this.pedestrians.dispose();
    this.bicyclists.dispose();
    this.skyLife.dispose();
    this.city.dispose();

    this.city = new City(this.citySettings);
    this.traffic = new Traffic(this.city, this.simSettings.trafficDensity, this.citySettings.seed);
    this.pedestrians = new Pedestrians(this.city, this.simSettings.pedestrianDensity, this.citySettings.seed);
    this.bicyclists = new Bicyclists(this.city, this.simSettings.trafficDensity, this.citySettings.seed);
    this.traffic.setAmbientMode(this.renderSettings.ambientMode);
    this.pedestrians.setAmbientMode(this.renderSettings.ambientMode);
    this.bicyclists.setAmbientMode(this.renderSettings.ambientMode);
    this.skyLife = new SkyLife(this.city, this.citySettings.seed);
    this.scene.add(this.city.group, this.traffic.group, this.pedestrians.group, this.bicyclists.group, this.skyLife.group);

    this.atmosphere.setShadowExtent(this.computeShadowExtent());
    this.cameras.onWorldChanged(this.city, this.traffic, resetHero);
    this.refreshVehicleHud();
    this.syncStats();
  }

  private handleCanvasClick(ndc: Vector2): void {
    this.raycaster.setFromCamera(ndc, this.cameras.camera);
    const hit = this.traffic.pick(this.raycaster);
    if (hit >= 0) {
      this.traffic.selected = hit;
      this.refreshVehicleHud();
    } else if (this.cameras.mode !== 'dashcam' && this.traffic.selected >= 0) {
      this.traffic.selected = -1;
      this.refreshVehicleHud();
    }
  }

  private refreshVehicleHud(): void {
    const info = this.traffic.selected >= 0 ? this.traffic.describe(this.traffic.selected) : null;
    this.hud.syncSelectedVehicle(info, this.cameras.mode);
  }

  private resolutionString(): string {
    const pr = this.effectivePixelRatio();
    const w = Math.round(window.innerWidth * pr);
    const h = Math.round(window.innerHeight * pr);
    return `${w}×${h}`;
  }

  private syncStats(): void {
    const samples = this.recentFrameMs;
    let avgFps = this.currentFps;
    let low1Fps = this.currentFps;
    if (samples.length > 0) {
      let sum = 0;
      for (const ms of samples) sum += ms;
      avgFps = 1000 / (sum / samples.length);
      const sorted = [...samples].sort((a, b) => b - a);
      const n1 = Math.max(1, Math.ceil(sorted.length * 0.01));
      let s1 = 0;
      for (let i = 0; i < n1; i++) s1 += sorted[i];
      low1Fps = 1000 / (s1 / n1);
    }
    const frameMs = samples.length ? samples[samples.length - 1] : 1000 / Math.max(1, this.currentFps);
    this.hud.syncPerf({
      fps: this.currentFps,
      frameMs,
      avgFps,
      low1Fps,
      drawCalls: this.renderer.info.render.drawCalls || this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      resolution: this.resolutionString(),
      ...this.city.stats,
      vehicles: this.traffic.vehicles.length,
      pedestrians: this.pedestrians.count,
    });
  }

  capturePNG(): void {
    this.renderFrame(0);
    const dataUrl = this.canvas.toDataURL('image/png');
    const a = document.createElement('a');
    const stamp = Math.round(this.atmosphere.mood.time * 100)
      .toString()
      .padStart(2, '0');
    a.href = dataUrl;
    a.download = `tiny-living-city-${this.citySettings.seed}-t${stamp}.png`;
    a.click();
    this.hud.showToast('Saved PNG screenshot');
  }

  private readonly onResize = (): void => {
    const pr = this.effectivePixelRatio();
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.cameras.resize(w, h);
    this.postfx?.setSize(w, h, pr);
  };

  private readonly onGlobalKeyDown = (e: KeyboardEvent): void => {
    const el = document.activeElement;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    let mode: CameraMode | null = null;
    if (e.code === 'Digit1') mode = 'cinematic';
    else if (e.code === 'Digit2') mode = 'dashcam';
    else if (e.code === 'Digit3') mode = 'drone';
    else if (e.code === 'Digit4') mode = 'fly';
    if (mode) {
      this.cameras.setMode(mode);
      return;
    }

    if (e.code === 'Escape') {
      if (this.benchmark.active) {
        this.cancelBenchmark();
      } else {
        this.hud.setMenuOpen(!this.hud.isMenuOpen());
      }
      return;
    }

    if (e.code === 'KeyM') {
      this.hud.setMenuOpen(!this.hud.isMenuOpen());
    } else if (e.code === 'KeyB') {
      if (this.benchmark.active) this.cancelBenchmark();
      else this.startBenchmark();
    } else if (e.code === 'KeyH') {
      this.hud.setHidden(!this.hud.isHidden());
    } else if (e.code === 'KeyP') {
      this.simSettings.paused = !this.simSettings.paused;
      this.hud.syncSim(this.simSettings);
      this.hud.showToast(this.simSettings.paused ? 'Simulation paused' : 'Simulation resumed');
    } else if (e.code === 'KeyU') {
      const next = !this.simSettings.audioEnabled;
      this.applySim({ audioEnabled: next });
      this.hud.syncSim(this.simSettings);
      this.hud.showToast(`City Audio: ${next ? 'ON' : 'OFF'}`);
    } else if (e.code === 'KeyV') {
      const next = !this.renderSettings.crt;
      this.applyRender({ crt: next });
      this.hud.showToast(`CRT Video: ${next ? 'ON' : 'OFF'}`);
    } else if (e.code === 'KeyO') {
      const next = !this.renderSettings.ambientMode;
      this.applyRender({ ambientMode: next });
      this.hud.showToast(`Ambient Mode: ${next ? 'ON (Optimized)' : 'OFF'}`);
    } else if (e.code === 'KeyR') {
      this.randomizeSeed();
    }
  };

  private renderFrame(dt: number, driveCamera = true, forcePaused = false): void {
    const paused = forcePaused || this.simSettings.paused;
    if (driveCamera && !forcePaused) this.cameras.update(dt);
    this.atmosphere.update(forcePaused ? 0 : dt, this.atmoTime, this.cameras.camera);
    this.city.applyLighting(this.atmosphere.state, this.atmoTime);
    const simDt = paused ? 0 : dt * this.simSettings.simSpeed;
    this.simTime += simDt;
    const cull = this.renderSettings.ambientMode ? this.cullVolume : undefined;
    if (cull) cull.update(this.cameras.camera);
    this.traffic.showMarker = this.cameras.mode !== 'dashcam';
    this.traffic.update(simDt, this.simTime, this.atmosphere.state, this.pedestrians, cull);
    this.pedestrians.update(simDt, this.atmosphere.mood.rain, this.traffic.signals, this.simTime, this.traffic, cull);
    this.bicyclists.update(simDt, this.simTime, this.atmosphere.state, this.traffic.signals, this.traffic, this.pedestrians, cull);
    this.skyLife.update(simDt, this.simTime, this.atmosphere.state);
    const camPos = this.cameras.camera.position;
    const camAlt = Math.max(0, camPos.y - this.city.groundHeight(camPos.x, camPos.z));
    const roadDist = this.computeRoadDistance(camPos.x, camPos.z, camAlt);
    this.ambientAudio.update(camAlt, roadDist, this.atmosphere.mood.rain, paused);
    this.postfx?.setBloom(this.renderSettings.bloom, this.atmosphere.state.bloom);
    this.postfx?.render(forcePaused ? 0 : dt);
  }

  /** Approximate 3D distance from the camera to the nearest city road surface. */
  private computeRoadDistance(x: number, z: number, alt: number): number {
    const { half, pitch, road, edge } = this.city.layout;
    const halfRoad = road * 0.5;
    const clampedX = Math.max(-half, Math.min(half, x));
    const clampedZ = Math.max(-half, Math.min(half, z));
    const nearestLineX = Math.round((clampedX + half) / pitch) * pitch - half;
    const nearestLineZ = Math.round((clampedZ + half) / pitch) * pitch - half;

    // Distance to nearest N-S road (runs along Z in [-edge, edge])
    const nsDx = Math.max(0, Math.abs(x - nearestLineX) - halfRoad);
    const nsDz = Math.max(0, Math.abs(z) - edge);
    const distNS = Math.hypot(nsDx, nsDz);

    // Distance to nearest E-W road (runs along X in [-edge, edge])
    const ewDz = Math.max(0, Math.abs(z - nearestLineZ) - halfRoad);
    const ewDx = Math.max(0, Math.abs(x) - edge);
    const distEW = Math.hypot(ewDx, ewDz);

    const horizRoadDist = Math.min(distNS, distEW);
    return Math.hypot(alt, horizRoadDist * 0.65);
  }

  private readonly loop = (now: number): void => {
    const cap = !this.benchmark.active ? this.renderSettings.fpsCap : 0;
    const rawMs = Math.max(0.1, now - this.lastTime);
    if (cap > 0) {
      const minIntervalMs = 1000 / cap;
      if (rawMs < minIntervalMs - 0.5) {
        this.rafId = requestAnimationFrame(this.loop);
        return;
      }
      // Keep steady phase alignment so 24/30/60 FPS stays rock-solid without drift.
      this.lastTime = rawMs > minIntervalMs * 2 ? now : now - (rawMs % minIntervalMs);
    } else {
      this.lastTime = now;
    }

    const menuPaused = this.hud.isMenuOpen() && !this.benchmark.active;
    const dt = Math.min(0.08, Math.max(0.0001, rawMs / 1000));
    if (!menuPaused) {
      this.atmoTime += dt;
    }

    this.recentFrameMs.push(rawMs);
    if (this.recentFrameMs.length > 120) this.recentFrameMs.shift();

    if (this.benchmark.active) {
      const { progress, nextStep, result } = this.benchmark.step(
        dt,
        rawMs,
        this.cameras.camera,
        this.city,
        this.traffic.vehicles.length,
        this.pedestrians.count,
        this.resolutionString(),
        this.renderer.info.render.drawCalls || this.renderer.info.render.calls,
        this.renderer.info.render.triangles,
      );
      this.renderFrame(dt, false, false);
      this.hud.syncBenchmarkProgress(progress);
      if (nextStep) {
        this.spawnAgents(nextStep.vehicles, nextStep.pedestrians);
      } else if (result) {
        this.hud.syncBenchmarkProgress(null);
        this.cameras.onWorldChanged(this.city, this.traffic, true);
        this.hud.showBenchmarkResult(result);
      }
    } else if (menuPaused) {
      this.renderFrame(0, false, true);
    } else {
      this.renderFrame(dt, true, false);
    }

    this.fpsAccum += dt;
    this.fpsFrames += 1;
    if (this.fpsAccum >= 0.2) {
      this.currentFps = this.fpsFrames / this.fpsAccum;
      this.fpsAccum = 0;
      this.fpsFrames = 0;
      this.syncStats();
      this.hud.tickDashcamClock();
    }

    if (this.traffic.selected >= 0) {
      this.vehicleHudTimer -= dt;
      if (this.vehicleHudTimer <= 0) {
        this.vehicleHudTimer = 0.2;
        this.refreshVehicleHud();
      }
    }

    this.rafId = requestAnimationFrame(this.loop);
  };

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('keydown', this.onGlobalKeyDown);
    this.cameras.dispose();
    this.ambientAudio.dispose();
    this.hud.dispose();
    this.traffic.dispose();
    this.pedestrians.dispose();
    this.bicyclists.dispose();
    this.skyLife.dispose();
    this.city.dispose();
    this.renderer.dispose();
  }
}
