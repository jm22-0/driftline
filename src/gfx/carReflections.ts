import {
  type BufferGeometry,
  CubeCamera,
  HalfFloatType,
  InstancedMesh,
  type Material,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
  PMREMGenerator,
  type PerspectiveCamera,
  type Scene,
  type Sphere,
  Vector3,
  type WebGLCubeRenderTarget as CubeTarget,
  WebGLCubeRenderTarget,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from 'three';
import { REFLECTIONS } from '../game/tuning';
import type { RayMirror } from './rayMirror';

const FACES = 6;

/**
 * 车身上的倒影:在玩家的车旁边拍一圈周围(看台、护墙、树、路面),滤成反射图给所有的车用。
 *
 * 场景自带的环境贴图只有天空,车漆照着一片均匀的灰白,看上去就是塑料。真车漆好认,
 * 是因为护墙的边、树线、地平线都压在上面,车一动它们就跟着流过去。
 *
 * 对手离玩家不远,共用这一份:每台车各拍一圈要八倍的开销,多出来的差别看不出来。
 */
export class CarReflections {
  private readonly cube: CubeTarget;
  private readonly probe: CubeCamera;
  private readonly materials: MeshStandardMaterial[] = [];
  private maker: PMREMGenerator | null = null;
  private filtered: WebGLRenderTarget | null = null;
  private face = 0;
  /** 远了可以不拍的东西;`reach` 为 null 的从来不拍。第一次拍的时候才收集。 */
  private details: { readonly mesh: Mesh; readonly reach: Sphere | null }[] | null = null;
  private readonly hidden: Mesh[] = [];
  /** 拍之前每辆车看不看得见,每帧复用。 */
  private readonly shown: boolean[] = [];
  private readonly takenAt = new Vector3(Infinity, 0, 0);

  /** @param rays 开着光追时别的车由它画,倒影里就不拍车了,免得一辆车出现两次。 */
  constructor(private readonly cars: readonly Object3D[], private readonly rays: RayMirror | null = null) {
    this.cube = new WebGLCubeRenderTarget(REFLECTIONS.size, { type: HalfFloatType });
    this.probe = new CubeCamera(REFLECTIONS.near, REFLECTIONS.far, this.cube);
    const seen = new Set<Material>();
    for (const car of cars) {
      car.traverse((child) => {
        if (!(child instanceof Mesh)) return;
        const own: readonly Material[] = Array.isArray(child.material) ? child.material : [child.material];
        for (const m of own) {
          if (seen.has(m) || !(m instanceof MeshStandardMaterial)) continue;
          seen.add(m);
          this.materials.push(m);
        }
      });
    }
    // 换赛道时上一个世界只走一遍「扫场景、逐个释放材质」,渲染目标不在场景里,跟着第一份车漆一起放。
    const [first] = this.materials;
    const release = (): void => {
      first?.removeEventListener('dispose', release);
      this.dispose();
    };
    first?.addEventListener('dispose', release);
  }

  /**
   * 每帧拍 `REFLECTIONS.facesPerFrame` 面,六面齐了滤一次。
   *
   * @param whole 一次拍齐,离上次拍的地方不远就不拍。测试是跳着渲染的,分帧拍会留下半张旧图。
   */
  update(renderer: WebGLRenderer, scene: Scene, at: Vector3, whole: boolean): void {
    const first = this.maker === null;
    if (whole && !first && at.distanceToSquared(this.takenAt) < REFLECTIONS.stillWithin ** 2) return;
    this.maker ??= new PMREMGenerator(renderer);

    if (this.probe.coordinateSystem !== renderer.coordinateSystem) {
      this.probe.coordinateSystem = renderer.coordinateSystem;
      this.probe.updateCoordinateSystem();
    }
    this.probe.position.copy(at);
    this.probe.position.y += REFLECTIONS.height;
    this.probe.updateMatrixWorld();
    this.takenAt.copy(at);

    const shadows = renderer.shadowMap.autoUpdate;
    const before = renderer.getRenderTarget();
    // 第一次拍的时候阴影图可能还没画过,照常更新;之后沿用主画面的。
    renderer.shadowMap.autoUpdate = first;
    // 车自己不进倒影:探头就在车里,拍到的会是自己的内壁。
    const traced = this.rays?.on === true;
    const away = traced ? this.cars.length : Math.min(1, this.cars.length);
    for (let i = 0; i < away; i++) {
      const car = this.cars[i] as Object3D;
      this.shown[i] = car.visible;
      car.visible = false;
    }
    this.rays?.setProbe(null, null);
    if (this.rays !== null) this.rays.on = false;
    const hidden = this.hideFar(scene);
    const count = first || whole ? FACES : REFLECTIONS.facesPerFrame;
    for (let i = 0; i < count; i++) {
      renderer.setRenderTarget(this.cube, this.face);
      renderer.clear();
      renderer.render(scene, this.probe.children[this.face] as PerspectiveCamera);
      this.face = (this.face + 1) % FACES;
      // 六面看的是同一个太阳,阴影图画一次就够。
      renderer.shadowMap.autoUpdate = false;
    }
    for (let i = 0; i < away; i++) (this.cars[i] as Object3D).visible = this.shown[i] as boolean;
    if (this.rays !== null) this.rays.on = traced;
    this.rays?.setProbe(this.cube.texture, this.probe.position);
    for (const mesh of hidden) mesh.visible = true;
    renderer.shadowMap.autoUpdate = shadows;
    if (this.face === 0) this.filter();
    renderer.setRenderTarget(before);
  }

  /** 藏掉远处的景物和轮胎墙,返回藏了哪些。 */
  private hideFar(scene: Scene): readonly Mesh[] {
    if (this.details === null) {
      this.details = [];
      scene.getObjectByName('landscape')?.traverse((child) => {
        if (!(child instanceof Mesh)) return;
        const own = child instanceof InstancedMesh ? child : (child.geometry as BufferGeometry);
        if (own.boundingSphere === null) own.computeBoundingSphere();
        if (own.boundingSphere === null) return;
        child.updateWorldMatrix(true, false);
        this.details?.push({ mesh: child, reach: own.boundingSphere.clone().applyMatrix4(child.matrixWorld) });
      });
      const walls = scene.getObjectByName('tire-walls');
      // 上千条轮胎,倒影里只是矮矮一条深色的边。
      if (walls instanceof Mesh) this.details.push({ mesh: walls, reach: null });
    }
    this.hidden.length = 0;
    for (const { mesh, reach } of this.details) {
      if (!mesh.visible) continue;
      if (reach !== null && reach.distanceToPoint(this.probe.position) < REFLECTIONS.detailRange) continue;
      mesh.visible = false;
      this.hidden.push(mesh);
    }
    return this.hidden;
  }

  private filter(): void {
    if (this.maker === null) return;
    const first = this.filtered === null;
    this.filtered = this.maker.fromCubemap(this.cube.texture, this.filtered);
    if (!first) return;
    for (const m of this.materials) {
      m.envMap = this.filtered.texture;
      m.envMapIntensity = REFLECTIONS.strength;
      m.needsUpdate = true;
    }
  }

  dispose(): void {
    this.maker?.dispose();
    this.filtered?.dispose();
    this.cube.dispose();
  }
}
