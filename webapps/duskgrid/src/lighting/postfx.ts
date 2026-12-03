import { PerspectiveCamera, Scene } from 'three';
import { PostProcessing, WebGPURenderer } from 'three/webgpu';
import { pass } from 'three/tsl';
import BloomNode, { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';

/** Node-based HDR scene pass -> selective bloom -> tone mapping / sRGB output (WebGPU / WebGL). */
export class PostFX {
  private readonly postProcessing: PostProcessing;
  private readonly bloomPass: BloomNode;

  constructor(private readonly renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera) {
    renderer.info.autoReset = false;
    this.postProcessing = new PostProcessing(renderer);
    const scenePass = pass(scene, camera);
    const scenePassColor = scenePass.getTextureNode('output');
    this.bloomPass = bloom(scenePassColor, 0.28, 0.32, 1.35);
    this.postProcessing.outputNode = scenePassColor.add(this.bloomPass);
  }

  setSize(_w: number, _h: number, _pixelRatio: number): void {
    // PostProcessing & PassNode size tracks renderer drawing buffer automatically on resize.
  }

  setBloom(enabled: boolean, strength: number): void {
    this.bloomPass.strength.value = enabled && strength > 0.01 ? strength : 0;
  }

  render(_dt: number): void {
    this.renderer.info.reset();
    this.postProcessing.render();
  }
}
