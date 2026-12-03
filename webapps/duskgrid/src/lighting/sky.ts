import { BackSide, Color, Mesh, SphereGeometry, Vector3 } from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  attribute,
  dot,
  exp,
  float,
  floor,
  Fn,
  fract,
  length,
  max,
  mix,
  normalize,
  positionLocal,
  pow,
  sin,
  smoothstep,
  step,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';

const h12 = Fn(([p]: [ReturnType<typeof vec2>]) => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031));
  const shifted = p3.add(dot(p3, p3.yzx.add(33.33)));
  return fract(shifted.x.add(shifted.y).mul(shifted.z));
});

const h13 = Fn(([p3_in]: [ReturnType<typeof vec3>]) => {
  const p3 = fract(p3_in.mul(0.1031));
  const shifted = p3.add(dot(p3, p3.zyx.add(31.32)));
  return fract(shifted.x.add(shifted.y).mul(shifted.z));
});

const vnoise = Fn(([p]: [ReturnType<typeof vec2>]) => {
  const i = floor(p);
  const f = fract(p);
  const s = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  return mix(
    mix(h12(i), h12(i.add(vec2(1.0, 0.0))), s.x),
    mix(h12(i.add(vec2(0.0, 1.0))), h12(i.add(vec2(1.0, 1.0))), s.x),
    s.y,
  );
});

const fbm = Fn(([p_in]: [ReturnType<typeof vec2>]) => {
  let p = p_in;
  let sum = vnoise(p).mul(0.5);
  let amp = 0.25;
  for (let i = 1; i < 5; i++) {
    p = p.mul(2.03).add(11.7);
    sum = sum.add(vnoise(p).mul(amp));
    amp *= 0.5;
  }
  return sum;
});

/** Procedural TSL dusk sky dome (runs on WebGPU WGSL / WebGL 2 GLSL). */
export class Sky {
  readonly uniforms = {
    uZenith: uniform(new Color()),
    uHorizon: uniform(new Color()),
    uGround: uniform(new Color()),
    uSunDir: uniform(new Vector3(0, 1, 0)),
    uSunColor: uniform(new Color()),
    uMoonDir: uniform(new Vector3(0, 1, 0)),
    uCloudColor: uniform(new Color()),
    uSunVisible: uniform(1),
    uHorizonGlow: uniform(0),
    uStars: uniform(0),
    uClouds: uniform(0.4),
    uMoon: uniform(0),
    uTime: uniform(0),
  };

  readonly material: MeshBasicNodeMaterial;
  readonly mesh: Mesh;

  constructor() {
    const u = this.uniforms;
    const d = normalize(attribute('position', 'vec3').varying('vSkyDir'));
    const h = d.y;

    const skyGrad = pow(max(smoothstep(0.0, 1.0, max(h, 0.0)), 1e-5), 0.5);
    const belowGround = float(1.0).sub(smoothstep(-0.18, 0.0, h));
    const baseSky = mix(mix(u.uHorizon, u.uZenith, skyGrad), u.uGround, belowGround);

    const sd = max(dot(d, u.uSunDir), 0.0);
    const hz = normalize(d.xz.add(1e-5));
    const sz = normalize(u.uSunDir.xz.add(1e-5));
    const az = max(dot(hz, sz), 0.0);

    const glowTerm = u.uSunColor
      .mul(pow(max(az, 1e-5), 4.0))
      .mul(exp(max(h, 0.0).mul(-7.0)))
      .mul(u.uHorizonGlow)
      .mul(smoothstep(-0.2, 0.02, h));
    const haloTerm = u.uSunColor
      .mul(pow(max(sd, 1e-5), 10.0).mul(0.45).add(pow(max(sd, 1e-5), 90.0).mul(0.8)))
      .mul(u.uSunVisible);
    const discTerm = u.uSunColor
      .mul(smoothstep(0.9993, 0.9997, sd))
      .mul(8.0)
      .mul(u.uSunVisible)
      .mul(smoothstep(-0.02, 0.01, h));
    const sunlitSky = baseSky.add(glowTerm).add(haloTerm).add(discTerm);

    // 5-octave procedural dusk clouds above the horizon
    const upMask = step(0.0, h);
    const cp = d.xz.div(max(h, 0.0).add(0.1)).mul(0.9).add(vec2(u.uTime.mul(0.004), u.uTime.mul(0.0015)));
    const cloudN = fbm(cp);
    const cloudMask = smoothstep(float(1.0).sub(u.uClouds.mul(0.85)), float(1.15).sub(u.uClouds.mul(0.6)), cloudN.add(0.2))
      .mul(smoothstep(0.0, 0.18, h))
      .mul(upMask);
    const cc = u.uCloudColor.add(u.uSunColor.mul(pow(max(sd, 1e-5), 3.0)).mul(0.6).mul(u.uSunVisible));
    const cloudySky = mix(sunlitSky, cc, cloudMask.mul(0.9));

    // Twinkling twilight starfield
    const sp = d.mul(260.0);
    const r = h13(floor(sp));
    const starDot = float(1.0).sub(smoothstep(0.0, 0.45, length(fract(sp).sub(0.5))));
    const star = step(0.9965, r).mul(starDot);
    const tw = float(0.65).add(sin(u.uTime.mul(2.5).add(r.mul(200.0))).mul(0.35));
    const starsTerm = vec3(0.9, 0.95, 1.0)
      .mul(star)
      .mul(tw)
      .mul(u.uStars)
      .mul(smoothstep(0.02, 0.25, h))
      .mul(float(1.0).sub(cloudMask))
      .mul(upMask)
      .mul(2.0);

    // Subtle moon disc & halo
    const md = max(dot(d, u.uMoonDir), 0.0);
    const moonTerm = vec3(0.75, 0.82, 1.0)
      .mul(smoothstep(0.99955, 0.9998, md).mul(3.0).add(pow(max(md, 1e-5), 60.0).mul(0.15)))
      .mul(u.uMoon)
      .mul(float(1.0).sub(cloudMask.mul(0.8)));

    this.material = new MeshBasicNodeMaterial({
      side: BackSide,
      depthWrite: false,
      fog: false,
    });
    this.material.colorNode = cloudySky.add(starsTerm).add(moonTerm);

    // Make sure unused local position import stays cleanly bound in vertex stage
    void positionLocal;

    this.mesh = new Mesh(new SphereGeometry(3000, 48, 24), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1000;
    this.mesh.name = 'sky';
  }

  /** A second mesh sharing the material, used for environment-map capture. */
  createProxy(): Mesh {
    const m = new Mesh(this.mesh.geometry, this.material);
    m.frustumCulled = false;
    return m;
  }
}
