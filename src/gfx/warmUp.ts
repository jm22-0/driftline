import { Light, Material, Mesh, type Object3D, type PerspectiveCamera, Points, type Scene, Sprite, Texture, type WebGLRenderer } from 'three';

/** 预热专用的图层:只有当前这一小批在里面。 */
const LAYER = 31;
/** 一批最多占主线程多久(毫秒)、送多少顶点数据(字节)。 */
const SLICE_MS = 6;
const SLICE_BYTES = 3_000_000;
/** 两批之间留给浏览器和启动界面画一帧。 */
const PAUSE_MS = 16;

export interface WarmUpOptions {
  /** 返回 false 就中途停下(玩家换了赛道)。 */
  readonly alive: () => boolean;
  /** 玩家已经点了出发:不再让路,一口气做完。 */
  readonly hurried: () => boolean;
}

/**
 * 把一个场景的贴图和网格**分批**送进显存。
 *
 * three 是第一次画到才上传。整条赛道第一帧全画一遍,上百兆一次塞给显卡,同一块显卡
 * 正在画的启动界面就跟着停住。这里每次只画几个物体,画完歇一帧。调用方要先绑好一个
 * 很小的渲染目标 —— 要的是上传,不是画面。
 *
 * 返回是否做完了(false 是中途没人要了)。
 */
export async function warmUp(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera, options: WarmUpOptions): Promise<boolean> {
  const drawn: (Mesh | Points | Sprite)[] = [];
  const lights: Light[] = [];
  scene.traverseVisible((object: Object3D) => {
    if (object instanceof Light) lights.push(object);
    else if (object instanceof Mesh || object instanceof Points || object instanceof Sprite) drawn.push(object);
  });
  // 先挂出队列再让出主线程,中途不会和别的渲染抢图层。
  const eye = camera.clone();
  eye.layers.set(LAYER);
  const target = renderer.getRenderTarget();
  const known = new Set<Texture>();
  let started = performance.now();
  let bytes = 0;

  const rest = async (): Promise<boolean> => {
    if (!options.hurried()) await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
    started = performance.now();
    bytes = 0;
    return options.alive();
  };
  const spent = (): boolean => performance.now() - started > SLICE_MS || bytes > SLICE_BYTES;

  for (const object of drawn) {
    for (const material of [object.material].flat() as Material[]) {
      for (const value of Object.values(material)) {
        if (!(value instanceof Texture) || value.isRenderTargetTexture || value.image === null || known.has(value)) continue;
        known.add(value);
        renderer.initTexture(value);
        if (spent() && !(await rest())) return false;
      }
    }
  }

  const batch: (Mesh | Points | Sprite)[] = [];
  const flush = (): void => {
    const culled = batch.map((object) => object.frustumCulled);
    for (const object of batch) {
      object.layers.enable(LAYER);
      object.frustumCulled = false;
    }
    // 灯也按图层挑;少了它们,着色器会编成另一套。
    for (const light of lights) light.layers.enable(LAYER);
    renderer.setRenderTarget(target);
    renderer.render(scene, eye);
    renderer.setRenderTarget(null);
    for (const light of lights) light.layers.disable(LAYER);
    batch.forEach((object, i) => {
      object.layers.disable(LAYER);
      object.frustumCulled = culled[i] as boolean;
    });
    batch.length = 0;
  };
  for (const object of drawn) {
    batch.push(object);
    for (const attribute of Object.values(object.geometry.attributes)) bytes += attribute.array.byteLength;
    bytes += object.geometry.index?.array.byteLength ?? 0;
    if (bytes < SLICE_BYTES && batch.length < 12) continue;
    flush();
    if (!(await rest())) return false;
  }
  if (batch.length > 0) flush();
  return options.alive();
}
