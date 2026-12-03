import { Color, DataTexture, Material, MeshStandardMaterial, Texture, Vector4 } from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  abs,
  attribute,
  clamp,
  diffuseColor,
  dot,
  exp,
  float,
  floor,
  Fn,
  fract,
  fwidth,
  materialColor,
  materialMetalness,
  materialRoughness,
  max,
  mix,
  positionWorld,
  select,
  smoothstep,
  step,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';

/**
 * Shared TSL uniforms for every "city" material. Updating `.value` drives both
 * the WebGPU (Vulkan/WGSL) backend and the WebGL 2 fallback transparently.
 */
function blackTexture(): DataTexture {
  const t = new DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  t.needsUpdate = true;
  return t;
}

export const cityUniforms = {
  uLampMap: texture(blackTexture() as Texture),
  uNeonMap: texture(blackTexture() as Texture),
  uMapBounds: uniform(new Vector4(0, 0, 1, 1)),
  uLampColor: uniform(new Color(1, 0.75, 0.5)),
  uLampIntensity: uniform(0),
  uNeonIntensity: uniform(0),
  uWetness: uniform(0),
  uWinLit: uniform(0),
  uWinGlow: uniform(0),
  uWinWarmth: uniform(0.7),
  uTime: uniform(0),
};

export interface PatchOptions {
  /** Unique program cache key. */
  key: string;
  /** Procedural emissive window grids (requires aWin / aWin2 / aBoxScale instanced attributes). */
  windows?: boolean;
  /** Wet asphalt / puddle response & aggregate grain. */
  wet?: boolean;
}

const dgHash13 = Fn(([p3_in]: [ReturnType<typeof vec3>]) => {
  const p3 = fract(p3_in.mul(0.1031));
  const shifted = p3.add(dot(p3, p3.zyx.add(31.32)));
  return fract(shifted.x.add(shifted.y).mul(shifted.z));
});

const dgHash12 = Fn(([p]: [ReturnType<typeof vec2>]) => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031));
  const shifted = p3.add(dot(p3, p3.yzx.add(33.33)));
  return fract(shifted.x.add(shifted.y).mul(shifted.z));
});

const dgNoise = Fn(([p]: [ReturnType<typeof vec2>]) => {
  const i = floor(p);
  const f = fract(p);
  const s = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  return mix(
    mix(dgHash12(i), dgHash12(i.add(vec2(1.0, 0.0))), s.x),
    mix(dgHash12(i.add(vec2(0.0, 1.0))), dgHash12(i.add(vec2(1.0, 1.0))), s.x),
    s.y,
  );
});

/** Upgrade a MeshStandardMaterial descriptor into a TSL MeshStandardNodeMaterial. */
export function patchCityMaterial(mat: MeshStandardMaterial, opts: PatchOptions): MeshStandardNodeMaterial {
  const nodeMat = new MeshStandardNodeMaterial({
    color: mat.color.clone(),
    vertexColors: mat.vertexColors,
    roughness: mat.roughness,
    metalness: mat.metalness,
    flatShading: mat.flatShading,
    side: mat.side,
    transparent: mat.transparent,
    opacity: mat.opacity,
    name: `duskgrid-${opts.key}`,
  });
  mat.dispose();

  const worldPos = positionWorld;
  const dgUv = worldPos.xz.sub(cityUniforms.uMapBounds.xy).div(cityUniforms.uMapBounds.zw);
  const dgIn = step(0.0, dgUv.x)
    .mul(step(dgUv.x, 1.0))
    .mul(step(0.0, dgUv.y))
    .mul(step(dgUv.y, 1.0));
  const dgLamp = cityUniforms.uLampMap.uv(dgUv).r.mul(dgIn);
  const dgNeon = cityUniforms.uNeonMap.uv(dgUv).rgb.mul(dgIn);

  let dgPuddleNode = float(0.0);
  let dgSheenNode = float(0.0);
  let dgWinMaskNode = float(0.0);
  let dgWinEmitNode = vec3(0.0);
  let dgGroundNode = worldPos.y;
  let workingColor = materialColor.rgb;

  if (opts.windows) {
    const aWin = attribute('aWin', 'vec4');
    const aWin2 = attribute('aWin2', 'vec4');
    const aBoxScale = attribute('aBoxScale', 'vec3');
    const geomPos = attribute('position', 'vec3');
    const geomNormal = attribute('normal', 'vec3');
    dgGroundNode = aWin.x;

    const dgAn = abs(geomNormal);
    const dgIsX = step(0.5, dgAn.x);
    const dgFaceW = mix(aBoxScale.x, aBoxScale.z, dgIsX);
    const dgLocal = geomPos.mul(aBoxScale);
    const dgU = mix(dgLocal.x, dgLocal.z, dgIsX).add(dgFaceW.mul(0.5));
    const dgFaceId = select(
      dgIsX.greaterThan(0.5),
      select(geomNormal.x.greaterThan(0.0), float(1.0), float(2.0)),
      select(geomNormal.z.greaterThan(0.0), float(3.0), float(4.0)),
    );
    const dgBoxY = dgLocal.y.add(aBoxScale.y.mul(0.5));
    const dgV = worldPos.y.sub(aWin.x);
    const dgCols = max(1.0, floor(dgFaceW.div(max(aWin2.x, 0.5)).add(0.5)));
    const dgC = vec2(dgU.div(dgFaceW).mul(dgCols), dgV.div(max(aWin.y, 0.5)));
    const dgCell = floor(dgC);
    const dgF = fract(dgC);
    const dgFw = max(fwidth(dgC), vec2(1e-4, 1e-4));
    const dgStyle = aWin.z;
    const isStorefront = aWin2.z.greaterThan(0.5).and(dgCell.y.lessThan(0.5));

    const baseRect = select(
      dgStyle.lessThan(1.5),
      vec4(0.2, 0.8, 0.3, 0.82),
      select(dgStyle.lessThan(2.5), vec4(0.05, 0.95, 0.07, 0.95), vec4(-0.2, 1.2, 0.32, 0.86)),
    );
    const dgR = select(isStorefront, vec4(0.06, 0.94, 0.1, 0.8), baseRect);

    const dgMx = smoothstep(dgR.x.sub(dgFw.x), dgR.x.add(dgFw.x), dgF.x).mul(
      float(1.0).sub(smoothstep(dgR.y.sub(dgFw.x), dgR.y.add(dgFw.x), dgF.x)),
    );
    const dgMy = smoothstep(dgR.z.sub(dgFw.y), dgR.z.add(dgFw.y), dgF.y).mul(
      float(1.0).sub(smoothstep(dgR.w.sub(dgFw.y), dgR.w.add(dgFw.y), dgF.y)),
    );
    const dgCover = clamp(dgR.y.sub(dgR.x), 0.0, 1.0).mul(dgR.w.sub(dgR.z));
    const dgFar = smoothstep(0.3, 0.95, max(dgFw.x, dgFw.y));
    const dgValid = step(0.5, dgStyle)
      .mul(float(1.0).sub(step(0.5, dgAn.y)))
      .mul(step(0.35, dgBoxY))
      .mul(step(dgBoxY, aBoxScale.y.sub(0.6)))
      .mul(step(0.0, dgV));
    const dgM = mix(dgMx.mul(dgMy), dgCover, dgFar).mul(dgValid);

    const dgIg = dgR.add(vec4(0.045, -0.045, 0.055, -0.055));
    const dgGx = smoothstep(dgIg.x.sub(dgFw.x), dgIg.x.add(dgFw.x), dgF.x).mul(
      float(1.0).sub(smoothstep(dgIg.y.sub(dgFw.x), dgIg.y.add(dgFw.x), dgF.x)),
    );
    const dgGy = smoothstep(dgIg.z.sub(dgFw.y), dgIg.z.add(dgFw.y), dgF.y).mul(
      float(1.0).sub(smoothstep(dgIg.w.sub(dgFw.y), dgIg.w.add(dgFw.y), dgF.y)),
    );
    const dgMullion = float(1.0).sub(
      float(1.0).sub(smoothstep(0.032, 0.048, abs(dgF.x.sub(0.5)))).mul(step(1.5, dgStyle)),
    );
    const dgGlass = mix(dgGx.mul(dgGy).mul(dgMullion), dgCover.mul(0.86), dgFar).mul(dgValid);
    const dgFrame = max(0.0, dgM.sub(dgGlass));

    // Architectural masonry grain, spandrel seams & ground-level AO on vertical facades
    const dgSideMask = float(1.0).sub(step(0.5, dgAn.y)).mul(step(0.5, dgStyle));
    const dgWallGrain = dgNoise(worldPos.xz.mul(1.3).add(worldPos.y.mul(0.85))).sub(0.5).mul(0.07);
    const dgSpandrel = mix(
      0.9,
      1.0,
      smoothstep(0.0, 0.08, dgF.y).mul(float(1.0).sub(smoothstep(0.92, 1.0, dgF.y))),
    );
    const dgBaseAO = mix(0.68, 1.0, smoothstep(0.0, 2.8, dgV));
    const wallMod = mix(
      float(1.0),
      float(1.0).add(dgWallGrain).mul(mix(1.0, dgSpandrel, float(1.0).sub(dgFar))).mul(dgBaseAO),
      dgSideMask,
    );

    workingColor = mix(workingColor.mul(wallMod), vec3(0.09, 0.1, 0.12), dgFrame);
    workingColor = mix(workingColor, vec3(0.18, 0.23, 0.31), dgGlass);

    const dgH1 = dgHash13(vec3(dgCell.x, dgCell.y, dgFaceId.add(aWin.w.mul(13.7))));
    const dgH2 = dgHash13(vec3(dgCell.y.add(7.13), dgCell.x.add(7.13), dgFaceId.mul(3.1).add(aWin.w)));
    const dgLitP = select(
      isStorefront,
      clamp(cityUniforms.uWinLit.mul(2.6), 0.0, 0.95),
      clamp(cityUniforms.uWinLit.mul(aWin2.y), 0.0, 1.0),
    );
    const dgLit = mix(step(dgH1, dgLitP), dgLitP, dgFar);

    const dgWarm = vec3(1.0, 0.62, 0.32);
    const dgCool = vec3(0.62, 0.78, 1.0);
    const baseWc = select(dgH2.greaterThan(0.975), vec3(0.4, 0.5, 1.0), mix(dgCool, dgWarm, step(dgH2, cityUniforms.uWinWarmth)));
    const dgWc = baseWc.mul(float(0.4).add(fract(dgH1.mul(7.13)).mul(0.65)));

    const dgRoomGrad = mix(0.66, 1.12, dgF.y);
    const dgBlind = select(dgH2.greaterThan(0.36).and(dgH2.lessThan(0.78)), step(0.66, dgF.y).mul(0.42), float(0.0));
    const dgInterior = mix(max(0.28, dgRoomGrad.sub(dgBlind)), 0.9, dgFar);
    const storeBoost = select(isStorefront, float(1.2), float(1.0));

    dgWinMaskNode = dgGlass;
    dgWinEmitNode = dgWc.mul(dgLit).mul(dgGlass).mul(dgInterior).mul(cityUniforms.uWinGlow).mul(storeBoost);
  }

  if (opts.wet) {
    const dgGrit = dgNoise(worldPos.xz.mul(2.6))
      .sub(0.5)
      .mul(0.075)
      .add(dgNoise(worldPos.xz.mul(0.55)).sub(0.5).mul(0.05));
    dgPuddleNode = smoothstep(
      0.58,
      0.78,
      dgNoise(worldPos.xz.mul(0.07)).mul(0.7).add(dgNoise(worldPos.xz.mul(0.31)).mul(0.3)),
    ).mul(cityUniforms.uWetness);
    const wetDarken = float(1.0).sub(cityUniforms.uWetness.mul(0.45)).sub(dgPuddleNode.mul(0.25));
    workingColor = workingColor.mul(float(1.0).add(dgGrit)).mul(wetDarken);
    dgSheenNode = cityUniforms.uWetness.mul(0.12).add(dgPuddleNode.mul(0.3));
  }

  if (opts.windows || opts.wet) {
    nodeMat.colorNode = vec4(workingColor, materialColor.a);
  }

  let roughNode = mix(materialRoughness, 0.09, dgWinMaskNode);
  if (opts.wet) {
    roughNode = mix(roughNode, 0.3, cityUniforms.uWetness);
    roughNode = mix(roughNode, 0.04, dgPuddleNode);
  }
  nodeMat.roughnessNode = roughNode;
  nodeMat.metalnessNode = mix(materialMetalness, 0.78, dgWinMaskNode);

  const dgHgt = max(0.0, worldPos.y.sub(dgGroundNode));
  const dgFall = exp(dgHgt.mul(-0.17));
  const dgStreet = cityUniforms.uLampColor
    .mul(dgLamp.mul(cityUniforms.uLampIntensity))
    .add(dgNeon.mul(cityUniforms.uNeonIntensity))
    .mul(dgFall);

  nodeMat.emissiveNode = diffuseColor.rgb.mul(dgStreet).add(dgStreet.mul(dgSheenNode)).add(dgWinEmitNode);
  return nodeMat;
}

/** Dispose every material in an array-or-single slot. */
export function disposeMaterial(m: Material | Material[]): void {
  if (Array.isArray(m)) m.forEach((x) => x.dispose());
  else m.dispose();
}
