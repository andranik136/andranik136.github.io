import { Camera, Frustum, Matrix4, Sphere, Vector3 } from 'three';

/** Degenerate zero-scale matrix used to hide off-screen/culled instanced entities with zero fragment cost. */
export const ZERO_MATRIX = new Matrix4().makeScale(0, 0, 0);

/** Allocation-free camera frustum + distance culling helper for Ambient Mode. */
export class CullVolume {
  readonly frustum = new Frustum();
  readonly camPos = new Vector3();
  private readonly projScreen = new Matrix4();
  private readonly sphere = new Sphere();

  update(camera: Camera): void {
    camera.updateMatrixWorld();
    this.camPos.setFromMatrixPosition(camera.matrixWorld);
    this.projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreen);
  }

  /** Returns true when a point with bounding radius `radius` is within `maxDist` AND inside the camera frustum. */
  isVisible(x: number, y: number, z: number, radius: number, maxDistSq: number): boolean {
    const dx = x - this.camPos.x;
    const dy = y - this.camPos.y;
    const dz = z - this.camPos.z;
    if (dx * dx + dy * dy + dz * dz > maxDistSq) return false;
    this.sphere.center.set(x, y, z);
    this.sphere.radius = radius;
    return this.frustum.intersectsSphere(this.sphere);
  }
}
