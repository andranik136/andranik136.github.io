import { AdditiveBlending, BufferGeometry, Color, Float32BufferAttribute, LineSegments, Vector3 } from 'three';
import { LineBasicNodeMaterial } from 'three/webgpu';
import {
  attribute,
  float,
  length,
  mod,
  positionLocal,
  select,
  smoothstep,
  step,
  uniform,
  vec3,
} from 'three/tsl';

/** GPU-animated TSL rain streaks that wrap around the camera. */
export class Rain {
  readonly mesh: LineSegments;
  readonly material: LineBasicNodeMaterial;

  private readonly uTime = uniform(0);
  private readonly uCam = uniform(new Vector3());
  private readonly uBox = uniform(60);
  private readonly uSpeed = uniform(26);
  private readonly uLen = uniform(0.9);
  private readonly uAmount = uniform(0);
  private readonly uColor = uniform(new Color(0.5, 0.55, 0.65));

  constructor(count = 9000) {
    const pos = new Float32Array(count * 6);
    const end = new Float32Array(count * 2);
    const rnd = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      const x = Math.random();
      const y = Math.random();
      const z = Math.random();
      const r = Math.random();
      pos.set([x, y, z, x, y, z], i * 6);
      end[i * 2] = 0;
      end[i * 2 + 1] = 1;
      rnd[i * 2] = r;
      rnd[i * 2 + 1] = r;
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
    geo.setAttribute('aEnd', new Float32BufferAttribute(end, 1));
    geo.setAttribute('aRand', new Float32BufferAttribute(rnd, 1));

    const aEnd = attribute('aEnd', 'float');
    const aRand = attribute('aRand', 'float');

    const base = this.uCam.sub(vec3(this.uBox.mul(0.5)));
    const moved = vec3(
      positionLocal.x.mul(this.uBox).sub(this.uTime.mul(2.5)),
      positionLocal.y.mul(this.uBox).sub(this.uTime.mul(this.uSpeed).mul(float(0.8).add(aRand.mul(0.4)))),
      positionLocal.z.mul(this.uBox),
    );
    const wrapped = mod(moved.sub(base), vec3(this.uBox)).add(base);
    const streak = vec3(wrapped.x.add(aEnd.mul(this.uLen).mul(0.1)), wrapped.y.add(aEnd.mul(this.uLen)), wrapped.z);
    const visible = step(aRand, this.uAmount);
    const radialFade = float(1.0).sub(smoothstep(this.uBox.mul(0.3), this.uBox.mul(0.5), length(streak.xz.sub(this.uCam.xz))));
    const vAlpha = visible.mul(float(0.35).add(aEnd.mul(0.65))).mul(radialFade).varying('vRainAlpha');

    this.material = new LineBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    });
    this.material.positionNode = select(visible.greaterThan(0.5), streak, this.uCam.sub(vec3(0, 500, 0)));
    this.material.colorNode = this.uColor.mul(vAlpha);
    this.material.opacityNode = vAlpha;

    this.mesh = new LineSegments(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.mesh.name = 'rain';
  }

  update(time: number, camPos: Vector3, amount: number, brightness: Color): void {
    this.uTime.value = time;
    this.uCam.value.copy(camPos);
    this.uAmount.value = amount;
    this.uColor.value.copy(brightness);
    this.mesh.visible = amount > 0.01;
  }
}
