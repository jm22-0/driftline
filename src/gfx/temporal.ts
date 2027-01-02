import {
  DepthTexture,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  type Object3D,
  type PerspectiveCamera,
  type Scene,
  ShaderMaterial,
  type Texture,
  Vector2,
  type WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import type { FocusPass } from './depthOfField';
import type { LensPass } from './lens';
import type { LightShafts } from './lightShafts';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { TEMPORAL } from '../game/tuning';

/** 「最后才画」的东西所在的渲染层:烟、火花、雨。它们同时还在第 0 层,后视镜和倒影照常看得见。 */
const LATE_LAYER = 2;

/*
 * 时域抗锯齿:每帧把镜头挪不到一个像素,再和前面几帧叠起来。
 *
 * SMAA 只能把已经画出来的锯齿抹圆,比一个像素还细的东西(栏杆、电线、远处的树叶)在它看来
 * 就是一会儿有一会儿没有,车一动就闪。叠很多帧等于每个像素采了很多个点,这种闪才治得掉。
 *
 * 这一刻的某个点上一帧在屏幕哪里:世界按深度和两帧的镜头算,车按速度缓冲查。旧颜色再夹到
 * 周围一圈现在的颜色范围里,被挡住又露出来的地方就不会留残影。
 *
 * 雨丝、烟、火花没有「上一帧在哪」,叠起来会被抹没,所以先藏起来,叠完再照着同一份深度画上去。
 */
export class TemporalPass extends Pass {
  private readonly resolve: ShaderMaterial;
  private readonly show: ShaderMaterial;
  private readonly quad: FullScreenQuad;
  private read: WebGLRenderTarget;
  private write: WebGLRenderTarget;
  private readonly late: Object3D[] = [];
  private readonly shown: boolean[] = [];
  private readonly previous = new Matrix4();
  private readonly plain = new Matrix4();
  private readonly inverse = new Matrix4();
  private readonly texel = new Vector2(1, 1);
  private camera: PerspectiveCamera | null = null;
  private lastCamera: PerspectiveCamera | null = null;
  private stale = true;
  private shafts: LightShafts | null = null;
  shaftsOn = true;
  private lens: LensPass | null = null;
  focus: FocusPass | null = null;
  private index = 0;

  constructor(private readonly scene: Scene, velocity: Texture) {
    super();
    // 结果写回原来那张图:它带着深度,后面补画的烟和雨才挡得住。
    this.needsSwap = false;
    const make = (): WebGLRenderTarget =>
      new WebGLRenderTarget(1, 1, { type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false });
    this.read = make();
    this.write = make();
    const vertexShader = /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
    this.resolve = new ShaderMaterial({
      name: 'temporal-resolve',
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tNow: { value: null },
        tDepth: { value: null },
        tOld: { value: null },
        tVelocity: { value: velocity },
        back: { value: new Matrix4() },
        texel: { value: this.texel },
        keep: { value: 0 },
        tAir: { value: null },
        air: { value: 0 },
      },
      vertexShader,
      fragmentShader: RESOLVE,
    });
    this.show = new ShaderMaterial({
      name: 'temporal-show',
      depthTest: false,
      depthWrite: false,
      uniforms: { tNow: { value: null }, texel: { value: this.texel } },
      vertexShader,
      fragmentShader: SHOW,
    });
    this.quad = new FullScreenQuad(this.resolve);
  }

  /** 主画面的渲染目标要带一张能读的深度图。 */
  static depthTarget(): WebGLRenderTarget {
    return new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthTexture: new DepthTexture(1, 1) });
  }

  /** 这些东西不参与叠帧,叠完再画。 */
  drawLate(roots: readonly Object3D[]): void {
    for (const root of roots) {
      root.traverse((child) => child.layers.enable(LATE_LAYER));
      if (!this.late.includes(root)) this.late.push(root);
    }
  }

  /** 空气里的光柱加在这一帧上,一起叠平。 */
  useShafts(shafts: LightShafts): void {
    this.shafts = shafts;
    shafts.setSize(this.read.width, this.read.height);
  }

  /** 镜头光晕要看光源被挡住没有,深度图只有这一级读得到。 */
  useLens(lens: LensPass): void {
    this.lens = lens;
  }

  /** 前面攒的画面作废:隔了很多步才画下一帧时,旧画面对不上。 */
  forget(): void {
    this.stale = true;
  }

  override setSize(width: number, height: number): void {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    if (w === this.read.width && h === this.read.height) return;
    this.read.setSize(w, h);
    this.write.setSize(w, h);
    this.shafts?.setSize(w, h);
    this.texel.set(1 / w, 1 / h);
    this.stale = true;
  }

  /** 主画面开画之前:挪镜头,藏起最后才画的。 */
  begin(camera: PerspectiveCamera): void {
    if (this.lastCamera !== camera) this.stale = true;
    this.camera = camera;
    this.lastCamera = camera;
    this.plain.copy(camera.projectionMatrix);
    this.index = (this.index % TEMPORAL.samples) + 1;
    const e = camera.projectionMatrix.elements;
    e[8] = (e[8] ?? 0) + (halton(this.index, 2) - 0.5) * 2 * this.texel.x;
    e[9] = (e[9] ?? 0) + (halton(this.index, 3) - 0.5) * 2 * this.texel.y;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    for (let i = 0; i < this.late.length; i++) {
      const root = this.late[i] as Object3D;
      this.shown[i] = root.visible;
      root.visible = false;
    }
  }

  override render(renderer: WebGLRenderer, _writeBuffer: WebGLRenderTarget, readBuffer: WebGLRenderTarget): void {
    const { camera, scene } = this;
    if (camera === null) return;
    camera.projectionMatrix.copy(this.plain);
    camera.projectionMatrixInverse.copy(this.plain).invert();
    for (let i = 0; i < this.late.length; i++) (this.late[i] as Object3D).visible = this.shown[i] === true;

    // 两个矩阵先在这边乘好:世界坐标上千米,拿到着色器里用单精度乘,远处的东西会抖。
    this.inverse.copy(camera.projectionMatrixInverse).premultiply(camera.matrixWorld);
    const u = this.resolve.uniforms as Record<'tNow' | 'tDepth' | 'tOld' | 'back' | 'keep' | 'tAir' | 'air', { value: unknown }>;
    (u.back.value as Matrix4).multiplyMatrices(this.previous, this.inverse);
    u.tNow.value = readBuffer.texture;
    u.tDepth.value = readBuffer.depthTexture;
    u.tOld.value = this.read.texture;
    u.keep.value = this.stale ? 0 : 1;
    this.stale = false;
    this.previous.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);

    // 每画一个全屏面片默认会先清一遍,连主画面的深度一起清掉,补画的烟就挡不住了。
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    const depth = readBuffer.depthTexture;
    const air = this.shafts === null || !this.shaftsOn || depth === null ? null : this.shafts.render(renderer, camera, depth);
    if (depth !== null) {
      this.lens?.look(renderer, camera, depth);
      this.focus?.look(renderer, camera, depth);
    }
    u.tAir.value = air;
    u.air.value = air === null ? 0 : 1;
    renderer.setRenderTarget(this.write);
    this.quad.material = this.resolve;
    this.quad.render(renderer);
    renderer.setRenderTarget(readBuffer);
    (this.show.uniforms['tNow'] as { value: unknown }).value = this.write.texture;
    this.quad.material = this.show;
    this.quad.render(renderer);
    const swap = this.read;
    this.read = this.write;
    this.write = swap;

    // 没有要补画的东西(晴天、没烟没火花)就不用把整个场景再过一遍。
    let any = false;
    for (let i = 0; i < this.late.length && !any; i++) any = (this.late[i] as Object3D).visible;
    if (!any) {
      renderer.autoClear = autoClear;
      return;
    }
    const mask = camera.layers.mask;
    const background = scene.background;
    camera.layers.set(LATE_LAYER);
    scene.background = null;
    // 位置刚才画主画面时已经算过了。
    scene.matrixWorldAutoUpdate = false;
    renderer.render(scene, camera);
    scene.matrixWorldAutoUpdate = true;
    renderer.autoClear = autoClear;
    scene.background = background;
    camera.layers.mask = mask;
  }

  override dispose(): void {
    this.shafts?.dispose();
    this.read.dispose();
    this.write.dispose();
    this.resolve.dispose();
    this.show.dispose();
    this.quad.dispose();
  }
}

/** 均匀铺开的小数序列:头几个点就已经散得很匀。 */
export function halton(index: number, base: number): number {
  let out = 0;
  let step = 1;
  for (let i = index; i > 0; i = Math.floor(i / base)) {
    step /= base;
    out += step * (i % base);
  }
  return out;
}

const RESOLVE = /* glsl */ `
  uniform sampler2D tNow;
  uniform sampler2D tDepth;
  uniform sampler2D tOld;
  uniform sampler2D tVelocity;
  uniform mat4 back;
  uniform vec2 texel;
  uniform float keep;
  uniform sampler2D tAir;
  uniform float air;
  varying vec2 vUv;

  // 先压暗部以外的亮度再叠,不然一个很亮的点会把整圈边都染亮。NaN 和无穷也在这里挡掉。
  vec3 pack(vec3 c) {
    // 要用布尔的 mix 挑:拿 0 和 1 当比例去混,坏值乘 0 还是坏值。
    c = mix(vec3(0.0), min(c, vec3(${TEMPORAL.ceiling.toFixed(1)})), lessThanEqual(c, vec3(1e10)));
    c /= 1.0 + max(c.r, max(c.g, c.b));
    return vec3(dot(c, vec3(0.25, 0.5, 0.25)), dot(c, vec3(0.5, 0.0, -0.5)), dot(c, vec3(-0.25, 0.5, -0.25)));
  }
  vec3 unpack(vec3 c) {
    c = max(vec3(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z), 0.0);
    return c / max(1.0 - max(c.r, max(c.g, c.b)), 1e-4);
  }
  vec3 seen(vec2 uv) {
    vec3 c = texture2D(tNow, uv).rgb;
    // 没有光柱时(雨天白天、低画质)那张图整个不读。
    vec3 lit = air > 0.0 ? c + texture2D(tAir, uv).rgb * air : c;
    return pack(max(lit, c * 0.35));
  }
  // 双三次取样:旧画面每帧都要重采一次,用普通的双线性会越叠越糊。
  vec3 old(vec2 uv) {
    vec2 at = uv / texel;
    vec2 mid = floor(at - 0.5) + 0.5;
    vec2 f = at - mid;
    vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
    vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
    vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
    vec2 w3 = f * f * (-0.5 + 0.5 * f);
    vec2 w12 = w1 + w2;
    vec2 p0 = (mid - 1.0) * texel, p3 = (mid + 2.0) * texel, p12 = (mid + w2 / w12) * texel;
    vec4 sum = vec4(texture2D(tOld, vec2(p12.x, p0.y)).rgb, 1.0) * w12.x * w0.y
      + vec4(texture2D(tOld, vec2(p0.x, p12.y)).rgb, 1.0) * w0.x * w12.y
      + vec4(texture2D(tOld, p12).rgb, 1.0) * w12.x * w12.y
      + vec4(texture2D(tOld, vec2(p3.x, p12.y)).rgb, 1.0) * w3.x * w12.y
      + vec4(texture2D(tOld, vec2(p12.x, p3.y)).rgb, 1.0) * w12.x * w3.y;
    return max(sum.rgb / sum.a, 0.0);
  }

  void main() {
    vec3 now = seen(vUv);
    vec3 mean = now, square = now * now;
    // 周围一圈里离镜头最近的那一点说了算:物体的边要跟着物体走,不跟着背景走。
    float depth = texture2D(tDepth, vUv).r;
    vec2 near = vUv;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      if (x == 0 && y == 0) continue;
      vec2 uv = vUv + vec2(float(x), float(y)) * texel;
      vec3 c = seen(uv);
      mean += c; square += c * c;
      float d = texture2D(tDepth, uv).r;
      if (d < depth) { depth = d; near = uv; }
    }
    mean /= 9.0;
    vec3 spread = sqrt(max(square / 9.0 - mean * mean, 0.0)) * ${TEMPORAL.tolerance.toFixed(2)};

    vec4 moved = texture2D(tVelocity, near);
    vec2 shift;
    // 速度缓冲里只有车,被树挡住的车也画了进去:深度对不上就不是它。
    if (moved.a > 0.5 && abs(moved.z - depth) < (1.0 - depth) * 0.06 + 1e-6) {
      shift = moved.xy;
    } else {
      vec4 was = back * vec4(vec3(near, depth) * 2.0 - 1.0, 1.0);
      shift = near - (was.xy / was.w * 0.5 + 0.5);
    }
    vec2 from = vUv - shift;
    vec2 edge = step(vec2(0.0), from) * step(from, vec2(1.0));
    float speed = length(shift / texel);
    float fresh = mix(${TEMPORAL.fresh.toFixed(3)}, ${TEMPORAL.freshMoving.toFixed(3)}, smoothstep(2.0, 40.0, speed));
    fresh = mix(1.0, fresh, edge.x * edge.y * keep);

    vec3 was = pack(old(from));
    // 往平均色的方向收,一直收到范围里面;各通道分别夹会变色。
    vec3 away = (was - mean) / max(spread, vec3(1e-4));
    float far = max(abs(away.x), max(abs(away.y), abs(away.z)));
    if (far > 1.0) was = mean + (was - mean) / far;
    gl_FragColor = vec4(unpack(mix(was, now, fresh)), 1.0);
  }`;

/** 叠帧总会软一点点,给屏幕看的这一份轻轻锐化回来。攒着的那份不锐化,否则会越叠越硬。 */
const SHOW = /* glsl */ `
  uniform sampler2D tNow;
  uniform vec2 texel;
  varying vec2 vUv;
  void main() {
    vec3 c = texture2D(tNow, vUv).rgb;
    vec3 n = texture2D(tNow, vUv + vec2(0.0, texel.y)).rgb, s = texture2D(tNow, vUv - vec2(0.0, texel.y)).rgb;
    vec3 e = texture2D(tNow, vUv + vec2(texel.x, 0.0)).rgb, w = texture2D(tNow, vUv - vec2(texel.x, 0.0)).rgb;
    vec3 low = min(c, min(min(n, s), min(e, w))), high = max(c, max(max(n, s), max(e, w)));
    // 夹在四邻的范围里,不会在亮边旁边描出黑线。
    gl_FragColor = vec4(clamp(c + (c - (n + s + e + w) * 0.25) * ${TEMPORAL.sharpen.toFixed(2)}, low, high), 1.0);
  }`;
