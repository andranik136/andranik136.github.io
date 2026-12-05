import { Color, DataTexture, Material, MeshStandardMaterial, RepeatWrapping, Texture, Vector3, Vector4 } from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  abs,
  attribute,
  cameraPosition,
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
  normalWorld,
  normalize,
  positionWorld,
  pow,
  reflect,
  select,
  smoothstep,
  step,
  texture,
  uniform,
  uv,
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

function neutralTexture(): DataTexture {
  const t = new DataTexture(new Uint8Array([200, 200, 200, 255]), 1, 1);
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

export const cityUniforms = {
  uLampMap: texture(blackTexture() as Texture),
  uNeonMap: texture(blackTexture() as Texture),
  uAsphaltTex: texture(neutralTexture() as Texture),
  uSidewalkTex: texture(neutralTexture() as Texture),
  uBrickTex: texture(neutralTexture() as Texture),
  uConcreteTex: texture(neutralTexture() as Texture),
  uCladdingTex: texture(neutralTexture() as Texture),
  uCityEdge: uniform(120),
  uMapBounds: uniform(new Vector4(0, 0, 1, 1)),
  uSkyZenith: uniform(new Color(0.2, 0.35, 0.65)),
  uSkyHorizon: uniform(new Color(0.95, 0.55, 0.3)),
  uSunDir: uniform(new Vector3(0.5, 0.3, 0.8)),
  uSunColor: uniform(new Color(1.0, 0.75, 0.45)),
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
  /** Procedural cylindrical tower window grids (requires aWin / aWin2 with radius in aWin2.z). */
  cylWindows?: boolean;
  /** Wet asphalt / puddle response & aggregate grain. */
  wet?: boolean;
  /** World-mapped seamless surface textures for roads or sidewalk plinths. */
  surface?: 'road' | 'plinth';
  /** Automotive or architectural reflective tinted glass shader. */
  glass?: boolean;
  /** GTA 3-style RGBA vehicle UV wrap texture (alpha > 0.75 = painted panels tinted by instanceColor). */
  vehicleWrap?: Texture;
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

/** Analytical sky-dome, drifting cloud & sunset glare reflection + Schlick Fresnel for building/vehicle glass. */
function sampleSkyReflection(
  N: ReturnType<typeof vec3>,
  V: ReturnType<typeof vec3>,
  paneBias: ReturnType<typeof float>,
) {
  const R = reflect(V.negate(), N);
  const ndotv = clamp(dot(N, V), 0.0, 1.0);
  const fresnel = float(0.24).add(float(0.76).mul(pow(max(float(1.0).sub(ndotv), 1e-4), 3.0)));

  const ry = R.y.add(paneBias);
  const aboveSky = mix(
    cityUniforms.uSkyHorizon,
    cityUniforms.uSkyZenith,
    pow(clamp(ry, 1e-4, 1.0), 0.55),
  );
  const belowSky = mix(
    cityUniforms.uSkyHorizon.mul(0.74),
    cityUniforms.uSkyZenith.mul(0.46),
    smoothstep(0.0, 0.65, abs(ry)),
  );
  const baseSky = select(ry.greaterThanEqual(0.0), aboveSky, belowSky);

  const cloudUv = R.xz.div(abs(ry).add(0.35)).mul(2.2).add(vec2(cityUniforms.uTime.mul(0.014), 0.0));
  const cloudWisp = smoothstep(0.42, 0.82, dgNoise(cloudUv)).mul(0.22);
  const sunDot = max(dot(R, cityUniforms.uSunDir), 1e-4);
  const sunGlint = pow(sunDot, 5.0).mul(0.24).add(pow(sunDot, 44.0).mul(1.25));
  const skyRefl = baseSky.add(cityUniforms.uSkyHorizon.mul(cloudWisp)).add(cityUniforms.uSunColor.mul(sunGlint));

  return { skyRefl, fresnel };
}

interface GlassPaneInputs {
  seed: ReturnType<typeof float>;
  cell: ReturnType<typeof vec2>;
  faceId: ReturnType<typeof float>;
  dgF: ReturnType<typeof vec2>;
  dgFar: ReturnType<typeof float>;
  occupancyScale: ReturnType<typeof float>;
  storefrontMask: ReturnType<typeof float>;
  dgGlass: ReturnType<typeof float>;
  dgFrame: ReturnType<typeof float>;
  litWallColor: ReturnType<typeof vec3>;
  wallRough: ReturnType<typeof float>;
  worldNormal: ReturnType<typeof vec3>;
  viewDir: ReturnType<typeof vec3>;
  baseMetal: ReturnType<typeof float>;
}

/** Shared DTLA architectural glass tint, Fresnel sky reflection & interior glow calculation. */
function computeGlassPaneLighting(inp: GlassPaneInputs) {
  const dgH1 = dgHash13(vec3(inp.cell.x, inp.cell.y, inp.faceId.add(inp.seed.mul(13.7))));
  const dgH2 = dgHash13(vec3(inp.cell.y.add(7.13), inp.cell.x.add(7.13), inp.faceId.mul(3.1).add(inp.seed)));
  const dgLitP = mix(
    clamp(cityUniforms.uWinLit.mul(inp.occupancyScale), 0.0, 1.0),
    clamp(cityUniforms.uWinLit.mul(2.6), 0.0, 0.95),
    inp.storefrontMask,
  );
  const dgLit = mix(step(dgH1, dgLitP), dgLitP, inp.dgFar);

  // DTLA glass palette: steel-blue (Wilshire Grand), turquoise curtain, warm Bunker Hill bronze, cool silver
  const glassPick = fract(inp.seed.mul(3.7));
  const glassTint = select(
    glassPick.lessThan(0.30),
    vec3(0.14, 0.25, 0.38),
    select(
      glassPick.lessThan(0.58),
      vec3(0.11, 0.27, 0.30),
      select(glassPick.lessThan(0.80), vec3(0.25, 0.20, 0.14), vec3(0.20, 0.23, 0.28)),
    ),
  );
  const paneBias = dgH2.sub(0.5).mul(0.22);
  const { skyRefl, fresnel } = sampleSkyReflection(inp.worldNormal, inp.viewDir, paneBias);
  const glassBase = mix(glassTint, glassTint.mul(0.52).add(skyRefl.mul(0.78)), fresnel.mul(0.75));

  let color = mix(inp.litWallColor, vec3(0.09, 0.10, 0.12), inp.dgFrame);
  color = mix(color, glassBase, inp.dgGlass);

  const dgWarm = vec3(1.0, 0.62, 0.32);
  const dgCool = vec3(0.62, 0.78, 1.0);
  const baseWc = select(dgH2.greaterThan(0.975), vec3(0.4, 0.5, 1.0), mix(dgCool, dgWarm, step(dgH2, cityUniforms.uWinWarmth)));
  const dgWc = baseWc.mul(float(0.4).add(fract(dgH1.mul(7.13)).mul(0.65)));

  const dgRoomGrad = mix(0.66, 1.12, inp.dgF.y);
  const dgBlind = select(dgH2.greaterThan(0.36).and(dgH2.lessThan(0.78)), step(0.66, inp.dgF.y).mul(0.42), float(0.0));
  const dgInterior = mix(max(0.28, dgRoomGrad.sub(dgBlind)), 0.9, inp.dgFar);
  const storeBoost = mix(float(1.0), float(1.2), inp.storefrontMask);

  const unlitMask = float(1.0).sub(dgLit.mul(0.85));
  const skyEmit = skyRefl.mul(fresnel).mul(0.65).mul(inp.dgGlass).mul(unlitMask);
  const emit = dgWc.mul(dgLit).mul(inp.dgGlass).mul(dgInterior).mul(cityUniforms.uWinGlow).mul(storeBoost).add(skyEmit);
  const rough = mix(inp.wallRough, 0.06, inp.dgGlass);
  const metal = mix(inp.baseMetal, 0.24, inp.dgGlass);
  return { color, emit, rough, metal };
}

/** Upgrade a MeshStandardMaterial descriptor into a TSL MeshStandardNodeMaterial. */
export function patchCityMaterial(mat: MeshStandardMaterial, opts: PatchOptions): MeshStandardNodeMaterial {
  const nodeMat = new MeshStandardNodeMaterial({
    color: mat.color.clone(),
    map: mat.map,
    alphaTest: mat.alphaTest,
    depthWrite: mat.depthWrite,
    polygonOffset: mat.polygonOffset,
    polygonOffsetFactor: mat.polygonOffsetFactor,
    polygonOffsetUnits: mat.polygonOffsetUnits,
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
  let dgWinEmitNode = vec3(0.0);
  let dgGroundNode = worldPos.y;
  let workingColor = materialColor.rgb;
  let roughNode = float(materialRoughness);
  let metalNode = float(materialMetalness);

  const worldNormal = normalize(normalWorld);
  const viewDir = normalize(cameraPosition.sub(worldPos));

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
      vec4(0.20, 0.80, 0.30, 0.82), // 1: classic punched
      select(
        dgStyle.lessThan(2.5),
        vec4(0.05, 0.95, 0.07, 0.95), // 2: full glass curtain
        select(
          dgStyle.lessThan(3.5),
          vec4(-0.20, 1.20, 0.32, 0.86), // 3: horizontal ribbon
          select(
            dgStyle.lessThan(4.5),
            vec4(0.27, 0.73, 0.05, 0.95), // 4: DTLA Art Deco vertical pier bays
            vec4(0.08, 0.92, 0.14, 0.90), // 5: Arts District multi-pane loft
          ),
        ),
      ),
    );
    const dgR = select(isStorefront, vec4(0.06, 0.94, 0.10, 0.80), baseRect);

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
    const centerMullion = smoothstep(0.032, 0.048, abs(dgF.x.sub(0.5)));
    const loftHBar = select(
      dgStyle.greaterThan(4.5),
      smoothstep(0.032, 0.050, abs(dgF.y.sub(0.52))),
      float(1.0),
    );
    const dgMullion = float(1.0).sub(
      float(1.0).sub(centerMullion.mul(loftHBar)).mul(step(1.5, dgStyle)),
    );
    const dgGlass = mix(dgGx.mul(dgGy).mul(dgMullion), dgCover.mul(0.86), dgFar).mul(dgValid);
    const dgFrame = max(0.0, dgM.sub(dgGlass));

    // Architectural seamless textures (brick / concrete / metallic cladding + roof concrete) & ground AO
    const dgSideMask = float(1.0).sub(step(0.5, dgAn.y)).mul(step(0.5, dgStyle));
    const wallUv = vec2(dgU, dgV).mul(0.22);
    const roofUv = worldPos.xz.mul(0.18);
    const brickSample = cityUniforms.uBrickTex.uv(wallUv).rgb;
    const concreteSample = cityUniforms.uConcreteTex.uv(wallUv).rgb;
    const claddingSample = cityUniforms.uCladdingTex.uv(wallUv).rgb;
    const roofSample = cityUniforms.uConcreteTex.uv(roofUv).rgb;

    const isBrick = fract(aWin.w.mul(7.31)).lessThan(0.62);
    const punchedSample = select(isBrick, brickSample, concreteSample);
    const sideTexRgb = select(
      dgStyle.lessThan(1.5),
      punchedSample,
      select(
        dgStyle.lessThan(2.5),
        claddingSample,
        select(dgStyle.lessThan(4.5), concreteSample, brickSample),
      ),
    );
    const isRoof = dgAn.y.greaterThan(0.5);
    const surfTexRgb = select(isRoof, roofSample, sideTexRgb);

    // Distance fade toward neutral 1.0 to suppress high-frequency moiré far away
    const texStrength = mix(float(0.86), float(0.28), dgFar);
    const texMod = mix(vec3(1.0), surfTexRgb.mul(1.75), texStrength);
    const dgSpandrel = mix(
      0.92,
      1.0,
      smoothstep(0.0, 0.08, dgF.y).mul(float(1.0).sub(smoothstep(0.92, 1.0, dgF.y))),
    );
    const dgBaseAO = mix(0.68, 1.0, smoothstep(0.0, 2.8, dgV));
    const wallMod = mix(
      texMod,
      texMod.mul(mix(1.0, dgSpandrel, float(1.0).sub(dgFar))).mul(dgBaseAO),
      dgSideMask,
    );

    const surfLuma = dot(surfTexRgb, vec3(0.299, 0.587, 0.114));
    const baseStyleRough = select(
      dgStyle.lessThan(1.5),
      select(isBrick, float(0.88), float(0.8)),
      select(
        dgStyle.lessThan(2.5),
        float(0.56),
        select(dgStyle.lessThan(4.5), float(0.78), float(0.86)),
      ),
    );
    const wallRough = clamp(
      select(isRoof, float(0.84), baseStyleRough).add(float(0.56).sub(surfLuma).mul(0.28)),
      0.4,
      0.96,
    );

    const pane = computeGlassPaneLighting({
      seed: aWin.w,
      cell: dgCell,
      faceId: dgFaceId,
      dgF,
      dgFar,
      occupancyScale: aWin2.y,
      storefrontMask: select(isStorefront, float(1.0), float(0.0)),
      dgGlass,
      dgFrame,
      litWallColor: workingColor.mul(wallMod),
      wallRough,
      worldNormal,
      viewDir,
      baseMetal: metalNode,
    });
    workingColor = pane.color;
    dgWinEmitNode = pane.emit;
    roughNode = pane.rough;
    metalNode = pane.metal;
  }

  if (opts.cylWindows) {
    const aWin = attribute('aWin', 'vec4');
    const aWin2 = attribute('aWin2', 'vec4');
    const geomNormal = attribute('normal', 'vec3');
    const geomUv = uv();
    dgGroundNode = aWin.x;

    const dgStyle = aWin.z;
    const isSide = float(1.0).sub(step(0.5, abs(geomNormal.y))).mul(step(0.5, dgStyle));
    const radius = max(aWin2.z, 1.0);
    const circumf = radius.mul(6.283185);
    const dgCols = max(8.0, floor(circumf.div(max(aWin2.x, 1.0)).add(0.5)));
    const dgV = worldPos.y.sub(aWin.x);
    const dgC = vec2(geomUv.x.mul(dgCols), dgV.div(max(aWin.y, 0.5)));
    const dgCell = floor(dgC);
    const dgF = fract(dgC);
    const dgFw = clamp(max(fwidth(dgC), vec2(1e-4, 1e-4)), vec2(1e-4, 1e-4), vec2(1.2, 1.2));

    // Curtain glass cylinder (style 2) vs Art Deco ribbed cylinder (style 4, US Bank upper drums)
    const dgR = select(
      dgStyle.lessThan(3.0),
      vec4(0.06, 0.94, 0.10, 0.92),
      vec4(0.26, 0.74, 0.08, 0.92),
    );
    const dgMx = smoothstep(dgR.x.sub(dgFw.x), dgR.x.add(dgFw.x), dgF.x).mul(
      float(1.0).sub(smoothstep(dgR.y.sub(dgFw.x), dgR.y.add(dgFw.x), dgF.x)),
    );
    const dgMy = smoothstep(dgR.z.sub(dgFw.y), dgR.z.add(dgFw.y), dgF.y).mul(
      float(1.0).sub(smoothstep(dgR.w.sub(dgFw.y), dgR.w.add(dgFw.y), dgF.y)),
    );
    const dgCover = clamp(dgR.y.sub(dgR.x), 0.0, 1.0).mul(dgR.w.sub(dgR.z));
    const dgFar = smoothstep(0.3, 0.95, max(dgFw.x, dgFw.y));
    const dgValid = isSide.mul(step(0.0, dgV));
    const dgM = mix(dgMx.mul(dgMy), dgCover, dgFar).mul(dgValid);

    const dgIg = dgR.add(vec4(0.045, -0.045, 0.055, -0.055));
    const dgGx = smoothstep(dgIg.x.sub(dgFw.x), dgIg.x.add(dgFw.x), dgF.x).mul(
      float(1.0).sub(smoothstep(dgIg.y.sub(dgFw.x), dgIg.y.add(dgFw.x), dgF.x)),
    );
    const dgGy = smoothstep(dgIg.z.sub(dgFw.y), dgIg.z.add(dgFw.y), dgF.y).mul(
      float(1.0).sub(smoothstep(dgIg.w.sub(dgFw.y), dgIg.w.add(dgFw.y), dgF.y)),
    );
    const dgGlass = mix(dgGx.mul(dgGy), dgCover.mul(0.86), dgFar).mul(dgValid);
    const dgFrame = max(0.0, dgM.sub(dgGlass));

    const sideTexRgb = select(
      dgStyle.lessThan(3.0),
      cityUniforms.uCladdingTex.uv(vec2(geomUv.x.mul(circumf), dgV).mul(0.22)).rgb,
      cityUniforms.uConcreteTex.uv(vec2(geomUv.x.mul(circumf), dgV).mul(0.22)).rgb,
    );
    const roofTexRgb = cityUniforms.uConcreteTex.uv(worldPos.xz.mul(0.18)).rgb;
    const surfTexRgb = select(isSide.greaterThan(0.5), sideTexRgb, roofTexRgb);
    const texStrength = mix(float(0.82), float(0.28), dgFar);
    const texMod = mix(vec3(1.0), surfTexRgb.mul(1.75), texStrength);
    const surfLuma = dot(surfTexRgb, vec3(0.299, 0.587, 0.114));
    const baseRough = select(isSide.greaterThan(0.5), select(dgStyle.lessThan(3.0), float(0.54), float(0.76)), float(0.84));
    const wallRough = clamp(baseRough.add(float(0.56).sub(surfLuma).mul(0.26)), 0.4, 0.96);

    const faceId = floor(geomUv.x.mul(4.0)).add(1.0);
    const pane = computeGlassPaneLighting({
      seed: aWin.w,
      cell: dgCell,
      faceId,
      dgF,
      dgFar,
      occupancyScale: aWin2.y,
      storefrontMask: float(0.0),
      dgGlass,
      dgFrame,
      litWallColor: workingColor.mul(texMod),
      wallRough,
      worldNormal,
      viewDir,
      baseMetal: metalNode,
    });
    workingColor = pane.color;
    dgWinEmitNode = pane.emit;
    roughNode = pane.rough;
    metalNode = pane.metal;
  }

  if (opts.vehicleWrap) {
    const wrapSample = texture(opts.vehicleWrap, uv());
    const paintMask = smoothstep(0.65, 0.88, wrapSample.a);
    const tintedPaint = wrapSample.rgb.mul(materialColor.rgb);
    workingColor = mix(wrapSample.rgb, tintedPaint, paintMask);
    // Subtle sky reflection: glossy clearcoat on painted metal, stronger reflection on dark blue window glass
    const isGlassHint = float(1.0)
      .sub(paintMask)
      .mul(smoothstep(0.02, 0.08, wrapSample.b.sub(wrapSample.r)));
    const { skyRefl, fresnel } = sampleSkyReflection(worldNormal, viewDir, float(0.05));
    const reflAmt = mix(paintMask.mul(0.24), float(0.68), isGlassHint);
    workingColor = mix(workingColor, skyRefl, fresnel.mul(reflAmt));
    dgWinEmitNode = dgWinEmitNode.add(skyRefl.mul(fresnel).mul(isGlassHint.mul(0.32)));
    roughNode = mix(mix(float(0.58), float(0.24), paintMask), float(0.07), isGlassHint);
    metalNode = mix(mix(float(0.15), float(0.45), paintMask), float(0.18), isGlassHint);
  }

  if (opts.glass) {
    const { skyRefl, fresnel } = sampleSkyReflection(worldNormal, viewDir, float(0.08));
    workingColor = mix(workingColor, skyRefl, fresnel.mul(0.82));
    dgWinEmitNode = dgWinEmitNode.add(skyRefl.mul(fresnel).mul(0.55));
    roughNode = float(0.05);
    metalNode = float(0.18);
  }

  if (opts.surface === 'road') {
    const cheb = max(abs(worldPos.x), abs(worldPos.z));
    const roadMask = float(1.0).sub(smoothstep(cityUniforms.uCityEdge.sub(0.5), cityUniforms.uCityEdge.add(2.0), cheb));
    const asphaltRgb = cityUniforms.uAsphaltTex.uv(worldPos.xz.mul(0.16)).rgb;
    const asphaltLuma = dot(asphaltRgb, vec3(0.299, 0.587, 0.114));
    const asphaltMod = mix(vec3(1.0), asphaltRgb.mul(2.15), roadMask.mul(0.88));
    workingColor = workingColor.mul(asphaltMod);
    roughNode = clamp(roughNode.add(float(0.43).sub(asphaltLuma).mul(0.3).mul(roadMask)), 0.35, 1.0);
  } else if (opts.surface === 'plinth') {
    // Keep green park turf untextured so concrete slab joints only appear on paved walkways & plazas
    const isGrass = smoothstep(0.03, 0.12, materialColor.g.sub(materialColor.r));
    const walkMask = float(1.0).sub(isGrass);
    const sidewalkRgb = cityUniforms.uSidewalkTex.uv(worldPos.xz.mul(0.26)).rgb;
    const sidewalkLuma = dot(sidewalkRgb, vec3(0.299, 0.587, 0.114));
    const sidewalkMod = mix(vec3(1.0), sidewalkRgb.mul(1.75), walkMask.mul(0.85));
    workingColor = workingColor.mul(sidewalkMod);
    roughNode = clamp(roughNode.add(float(0.56).sub(sidewalkLuma).mul(0.25).mul(walkMask)), 0.45, 1.0);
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

  if (opts.windows || opts.cylWindows || opts.wet || opts.surface || opts.glass || opts.vehicleWrap) {
    nodeMat.colorNode = vec4(workingColor, opts.vehicleWrap ? float(1.0) : materialColor.a);
  }

  if (opts.wet) {
    roughNode = mix(roughNode, 0.3, cityUniforms.uWetness);
    roughNode = mix(roughNode, 0.04, dgPuddleNode);
  }
  nodeMat.roughnessNode = roughNode;
  nodeMat.metalnessNode = metalNode;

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
