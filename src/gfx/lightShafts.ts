import { type DepthTexture, type DirectionalLight, HalfFloatType, LinearFilter, Matrix4, type PerspectiveCamera, ShaderMaterial, type Texture, Vector2, Vector3, type WebGLRenderer, WebGLRenderTarget } from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { SHAFTS } from '../game/tuning';
import { BEAM_GLSL, beamBlocks, nightBeams } from './nightLight';
import { TILE_UNIFORMS, tileUniforms } from './shadowTiles';

/*
 * 空气里看得见的光:白天太阳从树缝、顶棚、龙门架之间漏下来的光柱,夜里大灯照亮的那一片空气。
 *
 * 从镜头往每个像素走一条线,沿途每一小段问阴影图「太阳照得到这里吗」,照得到就往镜头里散一点光。
 * 所以光柱和地上的影子是同一份东西,车开过去会真的把光挡断。半分辨率算,每个像素的起步
 * 错开一点、每帧换一次,粗糙的颗粒交给时域抗锯齿叠平 —— 没有它就不开这一级。
 */
export class LightShafts {
  private readonly target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false });
  private readonly smooth = new WebGLRenderTarget(1, 1, { type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false });
  private readonly material: ShaderMaterial;
  private readonly blur: ShaderMaterial;
  private readonly texel = new Vector2(1, 1);
  private readonly quad: FullScreenQuad;
  private readonly unproject = new Matrix4();
  private readonly eye = new Vector3();
  private readonly toSun = new Vector3();
  private frame = 0;

  /** `rain` 0..1:雨里大灯的光更显。 */
  constructor(private readonly sun: DirectionalLight, private readonly night: boolean, rain: number) {
    const haze = night ? SHAFTS.night * (1 + rain * SHAFTS.rainy) : rain > 0 ? 0 : SHAFTS.day;
    this.material = new ShaderMaterial({
      name: 'light-shafts',
      depthTest: false,
      depthWrite: false,
      defines: night ? { NIGHT: '' } : {},
      uniforms: {
        tDepth: { value: null },
        sunMap: { value: null },
        unproject: { value: this.unproject },
        eye: { value: this.eye },
        toSun: { value: this.toSun },
        glow: { value: new Vector3(sun.color.r, sun.color.g, sun.color.b).multiplyScalar(sun.intensity * haze) },
        haze: { value: haze },
        frame: { value: 0 },
        nightBeams: { value: nightBeams },
        beamBlocks: { value: beamBlocks },
        ...tileUniforms,
      },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
    });
    this.blur = new ShaderMaterial({
      name: 'light-shafts-smooth',
      depthTest: false,
      depthWrite: false,
      uniforms: { tAir: { value: this.target.texture }, texel: { value: this.texel } },
      vertexShader: VERTEX,
      fragmentShader: SMOOTH,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  setSize(width: number, height: number): void {
    const w = Math.max(1, Math.ceil(width / 2));
    const h = Math.max(1, Math.ceil(height / 2));
    this.target.setSize(w, h);
    this.smooth.setSize(w, h);
    this.texel.set(1 / w, 1 / h);
  }

  /** 算这一帧的光,返回要加到画面上的那张图。阴影图还没画过、或者雨天没有太阳时返回 null。 */
  render(renderer: WebGLRenderer, camera: PerspectiveCamera, depth: DepthTexture): Texture | null {
    const map = this.sun.shadow.map;
    if (map === null || (this.material.uniforms['haze'] as { value: number }).value <= 0) return null;
    const u = this.material.uniforms as Record<'tDepth' | 'sunMap' | 'frame', { value: unknown }>;
    u.tDepth.value = depth;
    u.sunMap.value = map.depthTexture;
    this.frame = (this.frame + 1) % 64;
    u.frame.value = this.frame;
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    // 只转方向、不带位置:世界坐标上千米,带着位置反算会丢精度。
    this.unproject.copy(camera.matrixWorld).setPosition(0, 0, 0).multiply(camera.projectionMatrixInverse);
    if (!this.night) this.toSun.copy(this.sun.position).sub(this.sun.target.position).normalize();
    renderer.setRenderTarget(this.target);
    this.quad.material = this.material;
    this.quad.render(renderer);
    renderer.setRenderTarget(this.smooth);
    this.quad.material = this.blur;
    this.quad.render(renderer);
    return this.smooth.texture;
  }

  dispose(): void {
    this.target.dispose();
    this.smooth.dispose();
    this.blur.dispose();
    this.material.dispose();
    this.quad.dispose();
  }
}

const VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/** 起步错开的规律是每 3×3 个像素正好凑齐一轮,平均一圈颗粒就基本没了。 */
const SMOOTH = /* glsl */ `
  uniform sampler2D tAir;
  uniform vec2 texel;
  varying vec2 vUv;
  void main() {
    vec4 sum = vec4(0.0);
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) sum += texture2D(tAir, vUv + vec2(float(x), float(y)) * texel);
    gl_FragColor = sum / 9.0;
  }`;

const FRAGMENT = /* glsl */ `
  precision highp sampler2DShadow;
  uniform sampler2D tDepth;
  uniform sampler2DShadow sunMap;
  uniform mat4 unproject;
  uniform vec3 eye;
  uniform vec3 toSun;
  uniform vec3 glow;
  uniform float haze;
  uniform float frame;
  varying vec2 vUv;
  ${TILE_UNIFORMS}
  ${BEAM_GLSL}

  #ifdef NIGHT
    // 车灯就在镜头前面这一段,均匀地问。
    #define REACH ${SHAFTS.nightReach.toFixed(1)}
    #define SPREAD(s) (s)
  #else
    // 越近越密:近处的光柱最窄。
    #define REACH ${SHAFTS.reach.toFixed(1)}
    #define SPREAD(s) ((s) * (s))
  #endif

  // 查一下就够:颗粒由叠帧抹平。不在这一块里返回 -1。
  float lit(int i, vec3 at) {
    vec4 c = shadowTiles[i] * vec4(at, 1.0);
    if (c.w <= 0.0) return -1.0;
    vec3 p = c.xyz / c.w;
    vec4 rect = shadowRects[i];
    if (p.x <= rect.x || p.y <= rect.y || p.x >= rect.z || p.y >= rect.w || p.z >= 1.0) return -1.0;
    return texture(sunMap, p);
  }

  void main() {
    vec4 far = unproject * vec4(vec3(vUv, texture2D(tDepth, vUv).r) * 2.0 - 1.0, 1.0);
    vec3 to = far.xyz / far.w;
    float whole = length(to);
    vec3 dir = to / whole;
    float reach = min(whole, REACH);
    float start = fract(52.9829189 * fract(dot(gl_FragCoord.xy + 5.588238 * frame, vec2(0.06711056, 0.00583715))));
    vec3 sum = vec3(0.0);
    float before = 0.0;
    for (int k = 0; k < ${SHAFTS.steps}; k++) {
      float s = (float(k) + start) / ${SHAFTS.steps.toFixed(1)};
      float t = reach * SPREAD(s);
      float after = float(k + 1) / ${SHAFTS.steps.toFixed(1)};
      after = reach * SPREAD(after);
      float width = after - before;
      before = after;
      vec3 at = eye + dir * t;
      // 潮气贴着地面,越高越淡。
      float thick = exp(-max(at.y - eye.y, 0.0) * ${(1 / SHAFTS.height).toFixed(4)}) * exp(-t * ${(1 / SHAFTS.fade).toFixed(4)});
      #ifdef NIGHT
        vec3 light = vec3(0.0);
        for (int i = 0; i < 8; i++) {
          vec4 lamp = nightBeams[i * 2];
          vec3 away = at - lamp.xyz;
          float ahead;
          float power = beamPower(lamp, nightBeams[i * 2 + 1], away, ahead);
          if (power < 0.0005) continue;
          int tile = int(beamTiles[i]);
          power *= tile >= 0 ? abs(lit(tile, at)) : beamLeft(i, at);
          // 迎着灯看最亮,顺着灯看也有一点。
          float c = dot(dir, normalize(away));
          light += beamColour * power * (0.25 + 1.4 * pow(max(-c, 0.0), 6.0) + 0.35 * max(c, 0.0));
        }
        sum += light * (thick * width);
      #else
        float open = -1.0;
        for (int i = 0; i < int(shadowState.x) && open < 0.0; i++) open = lit(i, at);
        // 雾已经按「空气全被照亮」算过一遍,这里只补差别:被挡住的地方比它暗,漏光的地方比它亮一点。
        sum += glow * ((abs(open) - ${SHAFTS.already.toFixed(2)}) * thick * width);
      #endif
    }
    #ifdef NIGHT
      sum *= haze;
    #else
      // 空气里的水汽主要往前散:朝着太阳看才显。
      float c = dot(dir, toSun);
      const float g = ${SHAFTS.forward.toFixed(2)};
      sum *= (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * c, 1.5) * 0.0796;
    #endif
    gl_FragColor = vec4(sum, 1.0);
  }`;
