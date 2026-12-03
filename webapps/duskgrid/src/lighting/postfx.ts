import { PerspectiveCamera, Scene, Vector2 } from 'three';
import { PostProcessing, WebGPURenderer } from 'three/webgpu';
import {
  clamp,
  dot,
  float,
  floor,
  Fn,
  fract,
  max,
  mix,
  pass,
  ShaderNodeObject,
  sin,
  TextureNode,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import BloomNode, { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';

/** Node-based HDR scene pass -> selective bloom -> frameless PS2 Vice City NTSC CRT effect (WebGPU / WebGL). */
export class PostFX {
  private readonly postProcessing: PostProcessing;
  private readonly bloomPass: BloomNode;
  private readonly uCrtAmount = uniform(0);
  private readonly uTime = uniform(0);
  private readonly uResolution = uniform(new Vector2(1280, 720));

  constructor(private readonly renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera) {
    renderer.info.autoReset = false;
    this.postProcessing = new PostProcessing(renderer);
    const scenePass = pass(scene, camera);
    const scenePassColor = scenePass.getTextureNode('output') as unknown as ShaderNodeObject<TextureNode>;
    this.bloomPass = bloom(scenePassColor, 0.28, 0.32, 1.35);
    const bloomTex = (this.bloomPass as unknown as { getTextureNode(): ShaderNodeObject<TextureNode> }).getTextureNode();

    const crtEffect = Fn(() => {
      const baseUv = uv();
      const crtAmt = this.uCrtAmount;
      const cCenter = scenePassColor.uv(baseUv).rgb;
      const bloomRgb = bloomTex.uv(baseUv).rgb;
      const cleanRgb = cCenter.add(bloomRgb);

      // Subtle PS2 NTSC composite horizontal chroma bleed & dreamy golden/magenta halation ("Trails")
      const off = vec2(0.0020, 0.0004).mul(crtAmt);
      const cLeft = scenePassColor.uv(clamp(baseUv.sub(off), vec2(0.0), vec2(1.0))).rgb;
      const cRight = scenePassColor.uv(clamp(baseUv.add(off), vec2(0.0), vec2(1.0))).rgb;
      const ntscRgb = vec3(mix(cCenter.r, cRight.r, 0.45), cCenter.g, mix(cCenter.b, cLeft.b, 0.45));
      const ps2Bloom = bloomRgb.mul(vec3(1.22, 0.98, 1.12)).mul(1.45);
      const baseCrt = mix(ntscRgb, cLeft.add(cRight).mul(0.5), 0.14).add(ps2Bloom);

      // Vice City 80s pastel sunset grade + lifted warm-violet shadows
      const luma = dot(baseCrt, vec3(0.299, 0.587, 0.114));
      const saturated = mix(vec3(luma), baseCrt, 1.24);
      const graded = saturated.mul(vec3(1.06, 0.99, 0.95)).add(vec3(0.018, 0.009, 0.024));

      // Subtle 480i interlaced scanlines + fine aperture grille + clean low-noise analog grain
      const fieldShift = floor(fract(this.uTime.mul(30.0)).mul(2.0)).mul(Math.PI);
      const scanWave = sin(baseUv.y.mul(440.0 * Math.PI * 2.0).add(fieldShift)).mul(0.5).add(0.5);
      const scanMask = float(0.90).add(scanWave.mul(0.10));

      const grille = sin(baseUv.x.mul(this.uResolution.x).mul(Math.PI)).mul(0.5).add(0.5);
      const phosphor = float(0.96).add(grille.mul(0.04));

      const noiseSeed = floor(baseUv.mul(vec2(640.0, 448.0))).add(fract(this.uTime.mul(19.3)).mul(173.0));
      const grain = fract(sin(dot(noiseSeed, vec2(12.9898, 78.233))).mul(43758.5453)).sub(0.5).mul(0.016);

      // Gentle optical vignette only (full-bleed, zero black tube bezel)
      const centered = baseUv.mul(2.0).sub(1.0);
      const r2 = dot(centered, centered);
      const vig = clamp(float(1.0).sub(r2.mul(0.10)), 0.82, 1.0);

      const crtRgb = max(graded.mul(scanMask).mul(phosphor).mul(vig).add(vec3(grain)), vec3(0.0));
      return vec4(mix(cleanRgb, crtRgb, crtAmt), 1.0);
    });

    this.postProcessing.outputNode = crtEffect();
  }

  setSize(w: number, h: number, pixelRatio: number): void {
    this.uResolution.value.set(Math.max(1, w * pixelRatio), Math.max(1, h * pixelRatio));
  }

  setBloom(enabled: boolean, strength: number): void {
    this.bloomPass.strength.value = enabled && strength > 0.01 ? strength : 0;
  }

  setCRT(enabled: boolean): void {
    this.uCrtAmount.value = enabled ? 1 : 0;
  }

  render(dt: number): void {
    this.uTime.value += dt;
    this.renderer.info.reset();
    this.postProcessing.render();
  }
}
