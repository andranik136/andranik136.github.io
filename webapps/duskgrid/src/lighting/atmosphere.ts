import {
  Color,
  DirectionalLight,
  FogExp2,
  HemisphereLight,
  MathUtils,
  PerspectiveCamera,
  RenderTarget,
  Scene,
  Vector3,
} from 'three';
import { PMREMGenerator, WebGPURenderer } from 'three/webgpu';
import { cityUniforms } from '../generator/cityMaterials';
import { createDuskFrame, DuskFrame, evaluateDusk } from './keyframes';
import { DEFAULT_MOOD, MoodSettings } from './presets';
import { Rain } from './rain';
import { Sky } from './sky';

/** Derived per-frame values that other systems (vehicles, city props) consume. */
export interface AtmosphereState {
  headlights: number;
  lampHeads: number;
  lampColor: Color;
  neon: number;
  night: number;
  bloom: number;
}

const _v = new Vector3();
const _tint = new Color();

/**
 * Owns the sun/moon light, hemisphere fill, sky dome, fog, exposure, rain and
 * the environment map, and drives the shared city shader uniforms from the
 * time-of-day scrubber + mood settings.
 */
export class Atmosphere {
  readonly sun: DirectionalLight;
  readonly hemi: HemisphereLight;
  readonly sky = new Sky();
  readonly rain = new Rain();
  readonly fog: FogExp2;
  readonly state: AtmosphereState = { headlights: 0, lampHeads: 0, lampColor: new Color(), neon: 0, night: 0, bloom: 0.8 };
  mood: MoodSettings = { ...DEFAULT_MOOD };

  private readonly frame: DuskFrame = createDuskFrame();
  private readonly pmrem: PMREMGenerator;
  private readonly envScene = new Scene();
  private envTarget: RenderTarget | null = null;
  private envDirty = true;
  private envTimer = 0;
  private ready = false;
  private readonly sunDir = new Vector3();
  private readonly moonDir = new Vector3();
  private shadowExtent = 150;
  private ambientMode = false;

  constructor(private readonly scene: Scene, private readonly renderer: WebGPURenderer) {
    this.sun = new DirectionalLight(0xffffff, 2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.06;
    const cam = this.sun.shadow.camera;
    cam.near = 1;
    cam.far = 1600;
    this.setShadowExtent(150);
    scene.add(this.sun, this.sun.target);

    this.hemi = new HemisphereLight(0xffffff, 0x222222, 1);
    scene.add(this.hemi);

    this.fog = new FogExp2(0x888888, 0.002);
    scene.fog = this.fog;
    scene.add(this.sky.mesh, this.rain.mesh);

    this.pmrem = new PMREMGenerator(renderer);
    this.envScene.add(this.sky.createProxy());
  }

  markReady(): void {
    this.ready = true;
    this.envDirty = true;
    this.envTimer = 0;
  }

  setAmbientMode(enabled: boolean): void {
    this.ambientMode = enabled;
    // Scale sky dome so it stays safely inside the tightened Ambient Mode camera.far (900m).
    this.sky.mesh.scale.setScalar(enabled ? 0.24 : 1.0);
  }

  setShadowExtent(e: number): void {
    this.shadowExtent = e;
    const cam = this.sun.shadow.camera;
    cam.left = -e;
    cam.right = e;
    cam.top = e;
    cam.bottom = -e;
    cam.updateProjectionMatrix();
  }

  setMood(partial: Partial<MoodSettings>): void {
    const prev = this.mood;
    this.mood = { ...this.mood, ...partial };
    if (
      prev.time !== this.mood.time ||
      prev.skyTint !== this.mood.skyTint ||
      prev.clouds !== this.mood.clouds ||
      prev.sunAzimuth !== this.mood.sunAzimuth
    ) {
      this.envDirty = true;
    }
  }

  update(dt: number, time: number, camera: PerspectiveCamera): void {
    const m = this.mood;
    const f = evaluateDusk(m.time, this.frame);
    _tint.set(m.skyTint);

    // --- sun / moon directions
    const az = MathUtils.degToRad(m.sunAzimuth);
    const sunEl = MathUtils.degToRad(f.sunElev);
    this.sunDir.set(Math.cos(sunEl) * Math.sin(az), Math.sin(sunEl), Math.cos(sunEl) * Math.cos(az)).normalize();
    const moonAz = az + MathUtils.degToRad(150);
    const moonEl = MathUtils.degToRad(34);
    this.moonDir.set(Math.cos(moonEl) * Math.sin(moonAz), Math.sin(moonEl), Math.cos(moonEl) * Math.cos(moonAz));

    // --- key light (sun clamped just above horizon, or moon)
    const useSun = f.sunI >= f.moonI;
    if (useSun) {
      const el = Math.max(sunEl, MathUtils.degToRad(2.5));
      _v.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
      this.sun.color.copy(f.sunColor);
      this.sun.intensity = f.sunI * (1 - m.rain * 0.6);
    } else {
      _v.copy(this.moonDir);
      this.sun.color.setRGB(0.55, 0.65, 1.0);
      this.sun.intensity = f.moonI * (1 - m.clouds * 0.5);
    }
    // Shadow frustum follows a point in front of the camera, snapped to texels.
    camera.getWorldDirection(this.sun.target.position);
    this.sun.target.position.y = 0;
    this.sun.target.position.normalize().multiplyScalar(this.shadowExtent * 0.45).add(camera.position);
    const texel = (this.shadowExtent * 2) / this.sun.shadow.mapSize.x;
    this.sun.target.position.x = Math.round(this.sun.target.position.x / texel) * texel;
    this.sun.target.position.z = Math.round(this.sun.target.position.z / texel) * texel;
    this.sun.target.position.y = Math.max(0, camera.position.y - 30);
    this.sun.position.copy(this.sun.target.position).addScaledVector(_v, 700);

    // --- hemisphere fill
    this.hemi.color.copy(f.hemiSky).multiply(_tint);
    this.hemi.groundColor.copy(f.hemiGround);
    this.hemi.intensity = f.hemiI * (1 - m.rain * 0.15);

    // --- sky
    const u = this.sky.uniforms;
    u.uZenith.value.copy(f.zenith).multiply(_tint);
    u.uHorizon.value.copy(f.horizon).multiply(_tint).lerp(f.fog, m.rain * 0.5);
    u.uGround.value.copy(f.ground);
    u.uSunDir.value.copy(this.sunDir);
    u.uSunColor.value.copy(f.sunColor);
    u.uMoonDir.value.copy(this.moonDir);
    u.uCloudColor.value.copy(f.cloud).multiply(_tint);
    u.uSunVisible.value = MathUtils.clamp((f.sunElev + 4) / 6, 0, 1) * (1 - m.clouds * 0.6);
    u.uHorizonGlow.value = f.horizonGlow * (1 - m.rain * 0.7);
    u.uStars.value = f.stars * (1 - m.clouds * 0.85);
    u.uClouds.value = m.clouds;
    u.uMoon.value = MathUtils.clamp(f.moonI * 6, 0, 1);
    u.uTime.value = time;
    this.sky.mesh.position.copy(camera.position);

    // --- fog & exposure
    this.fog.color.copy(f.fog).multiply(_tint).lerp(f.horizon, 0.15);
    const baseFog = f.fogDensity * m.fog * (1 + m.rain * 0.6);
    this.fog.density = this.ambientMode ? Math.max(0.0028, baseFog * 1.9) : baseFog;
    this.renderer.toneMappingExposure = f.exposure * m.exposure;
    this.scene.environmentIntensity = Math.max(0.32, f.env * 1.15);

    // --- shared city uniforms
    const night = MathUtils.clamp((m.time - 0.35) / 0.4, 0, 1);
    cityUniforms.uSkyZenith.value.copy(u.uZenith.value);
    cityUniforms.uSkyHorizon.value.copy(u.uHorizon.value);
    cityUniforms.uSunDir.value.copy(this.sunDir);
    cityUniforms.uSunColor.value.copy(f.sunColor).multiplyScalar(MathUtils.clamp(f.sunI * 0.45, 0.06, 1.35));
    cityUniforms.uLampColor.value.set(m.lampTint);
    cityUniforms.uLampIntensity.value = f.lamps * m.lampIntensity * 2.6;
    cityUniforms.uNeonIntensity.value = m.neon * night * 3.2;
    cityUniforms.uWetness.value = m.wetness;
    cityUniforms.uWinLit.value = MathUtils.clamp(f.winLit * m.windowLit, 0, 1);
    cityUniforms.uWinGlow.value = f.winGlow;
    cityUniforms.uWinWarmth.value = m.windowWarmth;
    cityUniforms.uTime.value = time;

    // --- state for other systems
    this.state.headlights = f.headlights;
    this.state.lampHeads = MathUtils.clamp(f.lamps / 2, 0, 1) * m.lampIntensity;
    this.state.lampColor.set(m.lampTint);
    this.state.neon = m.neon * (0.15 + 0.85 * night);
    this.state.night = night;
    this.state.bloom = m.bloom;

    // --- rain
    const rainCol = new Color(0.32, 0.36, 0.45).multiplyScalar(0.4 + (1 - night) * 0.6).lerp(this.state.lampColor, night * 0.25);
    this.rain.update(time, camera.position, m.rain, rainCol);

    // --- environment map (throttled re-capture of the sky once renderer initialized)
    this.envTimer -= dt;
    if (this.ready && this.envDirty && this.envTimer <= 0) {
      this.envDirty = false;
      this.envTimer = 0.25;
      const target = this.pmrem.fromScene(this.envScene, 0, 0.1, 5000);
      this.scene.environment = target.texture;
      if (this.envTarget) this.envTarget.dispose();
      this.envTarget = target;
    }
  }
}
