import { type DepthTexture, HalfFloatType, LinearFilter, type PerspectiveCamera, ShaderMaterial, Vector2, type WebGLRenderer, WebGLRenderTarget } from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { FOCUS } from '../game/tuning';

/**
 * 弥散圆直径占画面高度的几成,薄透镜公式:全画幅机身(感光面高 24 毫米)、焦距由视场角推出来。
 * 焦距越长、对得越近,前后虚得越快;广角拍十几米外的车,前后都是清楚的。
 */
export function blurShare(fovDegrees: number, focus: number, distance: number, stop: number): number {
  return Math.abs(aperture(fovDegrees, focus, stop) * (1 - focus / distance));
}

/** 无穷远处的那个值。别的距离乘 (1 − 对焦距离 / 距离)。 */
function aperture(fovDegrees: number, focus: number, stop: number): number {
  const sensor = 0.024;
  const f = sensor / (2 * Math.tan((fovDegrees * Math.PI) / 360));
  return (f * f) / stop / Math.max(focus - f, f) / sensor;
}

/*
 * 景深。只在看录像和拍照时开:开车时人眼自己会对焦,画面替你虚掉反而看不清路。
 *
 * 分两步。深度图只在叠帧那一级手里还有,所以先在那时候把「每一点虚几个像素、离多远」抄进
 * 一张半尺寸的图;等辉光也做完、色调映射之前再虚 —— 在线性亮度上虚,高光才会化成亮的圆斑。
 */
export class FocusPass extends Pass {
  private readonly blur = new WebGLRenderTarget(1, 1, { type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false });
  private readonly measure = new ShaderMaterial({
    name: 'focus-measure', depthTest: false, depthWrite: false, vertexShader: VERTEX, fragmentShader: MEASURE,
    uniforms: { tDepth: { value: null }, range: { value: new Vector2() }, focus: { value: 1 }, strength: { value: 0 }, most: { value: 1 } },
  });
  private readonly gather = new ShaderMaterial({
    name: 'focus', depthTest: false, depthWrite: false, vertexShader: VERTEX, fragmentShader: GATHER,
    uniforms: { tDiffuse: { value: null }, tBlur: { value: this.blur.texture }, texel: { value: new Vector2() }, most: { value: 1 } },
  });
  private readonly quad = new FullScreenQuad(this.gather);
  private distance: number | null = null;
  private stop: number = FOCUS.stop;
  private height = 1;

  constructor() {
    super();
    this.enabled = false;
  }

  /** 对在多远(米)。`null` 关掉。 */
  aim(distance: number | null, stop: number = FOCUS.stop): void {
    this.distance = distance;
    this.stop = stop;
    this.enabled = distance !== null;
  }

  override setSize(width: number, height: number): void {
    this.height = height;
    this.blur.setSize(Math.max(1, width >> 1), Math.max(1, height >> 1));
    (this.gather.uniforms['texel'] as { value: Vector2 }).value.set(1 / width, 1 / height);
  }

  /** 趁深度图还在,量每一点虚多少。 */
  look(renderer: WebGLRenderer, camera: PerspectiveCamera, depth: DepthTexture): void {
    if (this.distance === null || !this.enabled) return;
    const u = this.measure.uniforms as Record<'tDepth' | 'range' | 'focus' | 'strength' | 'most', { value: unknown }>;
    const most = FOCUS.most * this.height;
    u.tDepth.value = depth;
    (u.range.value as Vector2).set(camera.near, camera.far);
    u.focus.value = this.distance;
    // 半径,像素。
    u.strength.value = (aperture(camera.fov, this.distance, this.stop) * this.height) / 2;
    u.most.value = most;
    (this.gather.uniforms['most'] as { value: number }).value = most;
    this.quad.material = this.measure;
    renderer.setRenderTarget(this.blur);
    this.quad.render(renderer);
  }

  override render(renderer: WebGLRenderer, writeBuffer: WebGLRenderTarget, readBuffer: WebGLRenderTarget): void {
    (this.gather.uniforms['tDiffuse'] as { value: unknown }).value = readBuffer.texture;
    this.quad.material = this.gather;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  override dispose(): void {
    this.blur.dispose();
    this.measure.dispose();
    this.gather.dispose();
    this.quad.dispose();
  }
}

const VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/** R:虚化半径(像素,对焦点前面是负的)。G:离镜头多远。 */
const MEASURE = /* glsl */ `
  uniform sampler2D tDepth;
  uniform vec2 range;
  uniform float focus;
  uniform float strength;
  uniform float most;
  varying vec2 vUv;
  void main() {
    float d = texture2D(tDepth, vUv).r;
    float z = range.x * range.y / (range.y - d * (range.y - range.x));
    gl_FragColor = vec4(clamp(strength * (1.0 - focus / z), -most, most), min(z, 20000.0), 0.0, 1.0);
  }`;

/*
 * 以这一点为心绕一圈圈往外取样。取到的那一点自己虚得够大、能漫到这里才算它的份;
 * 在后面的东西不许漫到清楚的车身上来,所以它的圈按这一点自己的大小封顶。
 */
const GATHER = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform sampler2D tBlur;
  uniform vec2 texel;
  uniform float most;
  varying vec2 vUv;
  void main() {
    vec4 own = texture2D(tDiffuse, vUv);
    vec2 here = texture2D(tBlur, vUv).rg;
    float size = abs(here.r);
    vec3 sum = own.rgb;
    float count = 1.0;
    float turn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
    for (int i = 0; i < ${FOCUS.taps}; i++) {
      float radius = most * sqrt((float(i) + 0.5) / ${FOCUS.taps.toFixed(1)});
      float angle = turn + float(i) * 2.39996323;
      vec2 at = vUv + vec2(cos(angle), sin(angle)) * radius * texel;
      vec2 there = texture2D(tBlur, at).rg;
      float reach = abs(there.r);
      if (there.g > here.g) reach = min(reach, size * 2.0);
      float share = smoothstep(radius - 0.7, radius + 0.7, reach);
      // 一个亮得离谱的像素会糊成一大块,先收一收。
      sum += mix(sum / count, min(texture2D(tDiffuse, at).rgb, vec3(24.0)), share);
      count += 1.0;
    }
    gl_FragColor = vec4(mix(own.rgb, sum / count, 1.0), own.a);
  }`;
