import { HalfFloatType, LinearFilter, type Material, Mesh, type Object3D, PerspectiveCamera, type Scene, Vector3, type WebGLRenderer, WebGLRenderTarget } from 'three';
import { TRACK_TV } from '../game/tuning';
import type { RayMirror } from './rayMirror';

/** `venue.ts` 的大屏材质从这里取转播画面。 */
export interface TvUniforms {
  readonly tvShot: { value: WebGLRenderTarget['texture'] | null };
  readonly tvOn: { value: number };
}

/**
 * 赛道边大屏幕上的实时画面:拿一台小摄像机对着领先的那台车拍。
 *
 * 原来屏幕上是画上去的色块,近看是一团红椭圆。只在附近有屏幕朝着镜头时才拍,隔几帧拍一张,
 * 开销比车身倒影每帧拍的那一面还小。
 */
export class TrackTv {
  private readonly uniforms: TvUniforms[] = [];
  private readonly screens: Vector3[] = [];
  private target: WebGLRenderTarget | null = null;
  private readonly camera = new PerspectiveCamera(TRACK_TV.fov, TRACK_TV.width / TRACK_TV.height, 0.5, 2500);
  private wait = 0;
  private readonly look = new Vector3();
  private readonly to = new Vector3();

  constructor(scene: Scene) {
    scene.traverse((child) => {
      const at = child.userData['screens'] as readonly Vector3[] | undefined;
      if (at !== undefined) this.screens.push(...at);
      if (!(child instanceof Mesh)) return;
      const tv = (child.material as Material).userData?.['tv'] as TvUniforms | undefined;
      if (tv !== undefined && !this.uniforms.includes(tv)) this.uniforms.push(tv);
    });
  }

  /** 附近有没有一块屏幕在镜头前面。 */
  private watched(eye: PerspectiveCamera): boolean {
    eye.getWorldDirection(this.look);
    for (const at of this.screens) {
      this.to.subVectors(at, eye.position);
      const away = this.to.length();
      if (away < TRACK_TV.within && this.to.dot(this.look) > away * 0.3) return true;
    }
    return false;
  }

  /** @param sparse 截图模式:软件渲染多拍一张要一秒上下,隔得久一点。 */
  update(renderer: WebGLRenderer, scene: Scene, eye: PerspectiveCamera, star: Object3D, rays: RayMirror | null, sparse: boolean): void {
    if (this.screens.length === 0 || !this.watched(eye)) return;
    if (this.wait-- > 0) return;
    this.wait = TRACK_TV.every * (sparse ? 10 : 1) - 1;
    this.target ??= new WebGLRenderTarget(TRACK_TV.width, TRACK_TV.height, { type: HalfFloatType, magFilter: LinearFilter, minFilter: LinearFilter });

    this.camera.position.set(TRACK_TV.side, TRACK_TV.up, TRACK_TV.ahead).applyQuaternion(star.quaternion).add(star.position);
    // 车在坡上、翻了的时候机位不能钻到地里。
    this.camera.position.y = Math.max(this.camera.position.y, star.position.y + TRACK_TV.up * 0.7);
    this.camera.lookAt(star.position);
    this.camera.updateMatrixWorld();

    const before = renderer.getRenderTarget();
    const shadows = renderer.shadowMap.autoUpdate;
    const traced = rays?.on === true;
    if (rays !== null) rays.on = false;
    renderer.shadowMap.autoUpdate = false;
    // 屏幕自己不能在拍摄途中采样正在写的那张图。
    for (const tv of this.uniforms) tv.tvShot.value = null;
    for (const tv of this.uniforms) tv.tvOn.value = 0;
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(scene, this.camera);
    renderer.setRenderTarget(before);
    renderer.shadowMap.autoUpdate = shadows;
    if (rays !== null) rays.on = traced;
    for (const tv of this.uniforms) {
      tv.tvShot.value = this.target.texture;
      tv.tvOn.value = 1;
    }
  }

  dispose(): void {
    this.target?.dispose();
  }
}
