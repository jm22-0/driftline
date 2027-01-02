import {
  type DepthTexture, type DirectionalLight, HalfFloatType, NearestFilter, type PerspectiveCamera, ShaderMaterial, Vector2, Vector3, Vector4,
  type WebGLRenderer, WebGLRenderTarget,
} from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { CAMERA, LENS } from '../game/tuning';
import { nightBeams } from './nightLight';
import { SCENE_MOTION } from './sceneMotion';

/** 最多几盏会晃眼的灯:白天只有太阳,夜里是八辆车的大灯。 */
const LAMPS = 8;
/** 大灯离车中线多远(米),和 `nightLight.ts` 里照路面的那一对对得上。 */
const HALF_TRACK = 0.62;

/*
 * 镜头:自动曝光和光晕,色调映射之前的最后一步。
 *
 * 曝光照着眼睛来:量整幅画面平均多亮,钻进树荫慢慢提亮,出来慢慢压暗。跟谁比?跟这场比赛
 * 最近几十秒的平均比,不跟一个写死的数比 —— 各条赛道本来的明暗差一倍,那是人类看过、定过的
 * 基调(`SKY.exposure`),这里只对变化起反应,而且只补一部分。
 *
 * 光晕是强光在镜片之间来回弹出来的几个淡圈,所以一定排在「光源过画面中心」那条线上。
 * 光源有没有被挡住看深度图:在它周围问一圈点,露出几成就有几成亮,树叶扫过会一闪一闪。
 *
 * 两个量都存在显卡上一两个像素大的图里,用半透明画上去就等于慢慢跟过去,不用读回来等显卡。
 */
export class LensPass extends Pass {
  private readonly level = small(1);
  private readonly usual = small(1);
  private readonly seen = small(LAMPS);
  private readonly meter: ShaderMaterial;
  private readonly probe: ShaderMaterial;
  private readonly finish: ShaderMaterial;
  private readonly quad: FullScreenQuad;
  /** 每盏灯在画面上的位置(-1..1)、有多晃眼、离镜头的深度。 */
  private readonly lamps = Array.from({ length: LAMPS }, () => new Vector4());
  /** 一对大灯各自离中间多远(画面上)。太阳是 0。 */
  private readonly apart = Array.from({ length: LAMPS }, () => new Vector2());
  private readonly at = new Vector3();
  private readonly eye = new Vector3();
  private time = 0;
  private stale = true;
  private stepped = 0;
  private watched = 0;

  constructor(private readonly sun: DirectionalLight, private readonly night: boolean, private readonly rain: number) {
    super();
    this.meter = fullscreen('lens-meter', METER, { tDiffuse: { value: null }, rate: { value: 1 } }, true);
    this.probe = fullscreen('lens-probe', PROBE, { tDepth: { value: null }, lamps: { value: this.lamps }, aspect: { value: 1 }, rate: { value: 1 } }, true);
    this.finish = fullscreen('lens', FINISH, {
      tDiffuse: { value: null },
      tLevel: { value: this.level.texture },
      tSeen: { value: this.seen.texture },
      lamps: { value: this.lamps },
      apart: { value: this.apart },
      ghosts: { value: night ? 0.3 : rain > 0 ? 0 : 1 },
      misty: { value: !night && rain > 0 ? 1 : 0 },
      aspect: { value: 1 },
      tUsual: { value: this.usual.texture },
      tint: { value: night || rain > 0 ? new Vector3(0.95, 0.98, 1) : new Vector3(1, 0.9, 0.72) },
    }, false, FINISH_VERTEX);
    this.quad = new FullScreenQuad(this.finish);
  }

  /** 画面跳过一段,亮度直接到位,不慢慢爬。 */
  forget(): void {
    this.stale = true;
  }

  /** 趁深度图还在(后面几级会把它盖掉),看每盏灯露出来几成。 */
  look(renderer: WebGLRenderer, camera: PerspectiveCamera, depth: DepthTexture): void {
    const now = SCENE_MOTION.time.value;
    this.stepped = this.stale ? 1e3 : Math.min(Math.abs(now - this.time), 0.25);
    this.time = now;
    this.watched = this.stale ? 0 : this.watched + this.stepped;
    this.stale = false;
    // 雨天没有太阳,赛车都开着大灯:水雾里先看见的就是那两点光。
    if (this.night || this.rain > 0) this.aimHeadlights(camera, this.night ? LENS.headlight : LENS.rainHeadlight);
    else this.aimSun(camera);
    set(this.probe, 'tDepth', depth);
    set(this.probe, 'aspect', camera.aspect);
    set(this.finish, 'aspect', camera.aspect);
    // 拍照时画面上的钟停着,慢慢跟就永远跟不上:直接到位。
    this.draw(renderer, this.probe, this.seen, this.stepped === 0 ? 1 : 1 - Math.exp(-this.stepped / LENS.blink));
  }

  override render(renderer: WebGLRenderer, writeBuffer: WebGLRenderTarget, readBuffer: WebGLRenderTarget): void {
    set(this.meter, 'tDiffuse', readBuffer.texture);
    this.draw(renderer, this.meter, this.level, 1 - Math.exp(-this.stepped / LENS.settle));
    // 刚开始看得少,平均值要跟得快;看久了才稳下来。
    this.draw(renderer, this.meter, this.usual, 1 - Math.exp(-this.stepped / Math.min(LENS.memory, 1 + this.watched)));
    set(this.finish, 'tDiffuse', readBuffer.texture);
    this.quad.material = this.finish;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  private draw(renderer: WebGLRenderer, material: ShaderMaterial, target: WebGLRenderTarget, rate: number): void {
    set(material, 'rate', rate);
    const autoClear = renderer.autoClear;
    // 清掉就没有「之前的亮度」可以跟了。
    renderer.autoClear = false;
    this.quad.material = material;
    renderer.setRenderTarget(target);
    this.quad.render(renderer);
    renderer.autoClear = autoClear;
  }

  private aimSun(camera: PerspectiveCamera): void {
    this.at.copy(this.sun.position).sub(this.sun.target.position).normalize().transformDirection(camera.matrixWorldInverse);
    const ahead = this.at.z < 0;
    this.at.applyMatrix4(camera.projectionMatrix);
    // 阴天没有太阳。
    (this.lamps[0] as Vector4).set(this.at.x, this.at.y, ahead && this.rain === 0 ? LENS.sun * onScreen(this.at) : 0, 1);
  }

  private aimHeadlights(camera: PerspectiveCamera, strength: number = LENS.headlight): void {
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    const zoom = Math.tan((CAMERA.fovBase * Math.PI) / 360) * (camera.projectionMatrix.elements[5] ?? 1);
    for (let i = 0; i < LAMPS; i++) {
      const o = i * 8;
      const x = nightBeams[o] ?? 0;
      const y = nightBeams[o + 1] ?? 0;
      const z = nightBeams[o + 2] ?? 0;
      const power = nightBeams[o + 3] ?? 0;
      const ax = nightBeams[o + 4] ?? 0;
      const ay = nightBeams[o + 5] ?? 0;
      const az = nightBeams[o + 6] ?? 0;
      const dx = this.eye.x - x;
      const dy = this.eye.y - y;
      const dz = this.eye.z - z;
      const away = Math.max(1, Math.hypot(dx, dy, dz));
      // 长焦把灯拉近了,晃眼的程度也跟着近。
      const looks = away / Math.max(1, zoom);
      // 正对着灯才晃眼,偏开十几度就弱下去了。
      const facing = Math.max(0, (dx * ax + dy * ay + dz * az) / away);
      const glare = power > 0 ? strength * facing ** 12 * Math.min(1, LENS.headlightReach / looks) : 0;
      this.at.set(x, y, z).applyMatrix4(camera.matrixWorldInverse);
      const ahead = this.at.z < -camera.near;
      this.at.applyMatrix4(camera.projectionMatrix);
      // 灯自己的壳也在深度图里,往镜头这边让一点。
      (this.lamps[i] as Vector4).set(this.at.x, this.at.y, ahead ? glare * onScreen(this.at) : 0, this.at.z * 0.5 + 0.5 - (0.5 * camera.near) / (away * away));
      const cx = this.at.x;
      const cy = this.at.y;
      this.at.set(x + az * HALF_TRACK, y, z - ax * HALF_TRACK).applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
      (this.apart[i] as Vector2).set(this.at.x - cx, this.at.y - cy);
    }
  }

  override dispose(): void {
    for (const one of [this.level, this.usual, this.seen, this.meter, this.probe, this.finish, this.quad]) one.dispose();
  }
}

/** 光源快出画面时淡掉:画面外没有深度可看。 */
function onScreen(p: Vector3): number {
  const edge = Math.max(Math.abs(p.x), Math.abs(p.y));
  return Math.min(1, Math.max(0, (1.02 - edge) / 0.12));
}

function small(width: number): WebGLRenderTarget {
  return new WebGLRenderTarget(width, 1, { type: HalfFloatType, minFilter: NearestFilter, magFilter: NearestFilter, depthBuffer: false });
}

function set(material: ShaderMaterial, name: string, value: unknown): void {
  const uniform = material.uniforms[name];
  if (uniform !== undefined) uniform.value = value;
}

const VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

function fullscreen(name: string, fragmentShader: string, uniforms: ShaderMaterial['uniforms'], transparent: boolean, vertexShader = VERTEX): ShaderMaterial {
  return new ShaderMaterial({ name, depthTest: false, depthWrite: false, transparent, uniforms, vertexShader, fragmentShader });
}

/** 平均亮度。先取对数再平均:一小块太阳不会把整幅画面都压黑。中间算得重,和测光表一样。 */
const METER = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform float rate;
  void main() {
    float sum = 0.0, all = 0.0;
    for (int y = 0; y < 9; y++) for (int x = 0; x < 16; x++) {
      vec2 uv = (vec2(float(x), float(y)) + 0.5) / vec2(16.0, 9.0);
      vec3 c = texture2D(tDiffuse, uv).rgb;
      // 一个坏像素就能让平均亮度变成坏值,而它是一帧帧接着算的,整屏会一直黑下去。
      c = mix(vec3(0.0), min(c, vec3(50.0)), lessThanEqual(c, vec3(1e10)));
      vec2 d = uv - 0.5;
      float w = exp(-dot(d, d) * 4.0);
      sum += log2(max(dot(c, vec3(0.2126, 0.7152, 0.0722)), 0.002)) * w;
      all += w;
    }
    gl_FragColor = vec4(vec3(sum / all), rate);
  }`;

const PROBE = /* glsl */ `
  uniform sampler2D tDepth;
  uniform vec4 lamps[${LAMPS}];
  uniform float aspect;
  uniform float rate;
  void main() {
    vec4 lamp = lamps[int(gl_FragCoord.x)];
    float open = 0.0;
    if (lamp.z > 0.0) for (int i = 0; i < 24; i++) {
      float a = float(i) * 2.39996;
      vec2 off = vec2(cos(a) / aspect, sin(a)) * sqrt((float(i) + 0.5) / 24.0) * ${LENS.disc.toFixed(4)};
      open += step(lamp.w - 1e-5, texture2D(tDepth, lamp.xy * 0.5 + 0.5 + off).r);
    }
    gl_FragColor = vec4(vec3(open / 24.0), rate);
  }`;

/** 每盏灯露出几成、该提亮多少,在顶点里查一次就够,不用每个像素都查。 */
const FINISH_VERTEX = /* glsl */ `
  uniform sampler2D tLevel;
  uniform sampler2D tSeen;
  uniform vec4 lamps[${LAMPS}];
  uniform sampler2D tUsual;
  varying vec2 vUv;
  flat varying float gain;
  flat varying float glare[${LAMPS}];
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
    gain = exp2(clamp((texture2D(tUsual, vec2(0.5)).r - texture2D(tLevel, vec2(0.5)).r) * ${LENS.follow.toFixed(2)}, ${Math.log2(LENS.darkest).toFixed(4)}, ${Math.log2(LENS.brightest).toFixed(4)}));
    for (int i = 0; i < ${LAMPS}; i++) glare[i] = lamps[i].z * texture2D(tSeen, vec2((float(i) + 0.5) / ${LAMPS.toFixed(1)}, 0.5)).r;
  }`;

const FINISH = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform vec4 lamps[${LAMPS}];
  uniform float aspect;
  uniform vec2 apart[${LAMPS}];
  uniform float ghosts;
  uniform float misty;
  uniform vec3 tint;
  varying vec2 vUv;
  flat varying float gain;
  flat varying float glare[${LAMPS}];

  // 光圈的形状:八边形,边角磨圆。边上亮、中间淡。
  float iris(vec2 p, float r) {
    float d = max(max(abs(p.x), abs(p.y)), (abs(p.x) + abs(p.y)) * 0.7071);
    d = mix(length(p), d, 0.6) / r;
    return (1.0 - smoothstep(0.9, 1.0, d)) * (0.35 + 0.65 * d * d * d);
  }

  vec3 star(vec2 d) {
    float r = length(d);
    // 水汽把灯散成紧紧的一小团,没有星芒。
    if (misty > 0.5) return tint * (exp(-r * 34.0) * 0.9 + exp(-r * 12.0) * 0.16);
    float a = atan(d.y, d.x);
    // 星芒:光圈有几条边就有几道,长短略有不同。
    float spikes = pow(abs(cos(a * 4.0 + 0.3)), 90.0) * (0.6 + 0.4 * sin(a * 3.0 + 1.0));
    return tint * (exp(-r * 9.0) * 0.55 + spikes * exp(-r * 5.5) * 0.5);
  }

  vec3 flare(vec2 p, vec2 lamp) {
    vec3 light = vec3(0.0);
    // 镀膜各反一种颜色,所以每个圈颜色不同;红绿蓝弹出来的位置也差一点。
    light += vec3(0.10, 0.16, 0.10) * iris(p + lamp * 0.32, 0.055);
    light += vec3(0.05, 0.10, 0.16) * iris(p + lamp * 0.55, 0.030);
    light += vec3(0.05, 0.13, 0.08) * iris(p + lamp * 0.95, 0.115);
    light += vec3(0.13, 0.07, 0.11) * iris(p + lamp * 1.25, 0.065);
    light += vec3(iris(p + lamp * 1.62, 0.23), iris(p + lamp * 1.66, 0.23), iris(p + lamp * 1.70, 0.23)) * vec3(0.07, 0.075, 0.09);
    light += vec3(0.14, 0.09, 0.05) * iris(p - lamp * 0.45, 0.022);
    return light * ghosts;
  }

  void main() {
    vec3 c = texture2D(tDiffuse, vUv).rgb * gain;
    vec2 stretch = vec2(aspect, 1.0);
    vec2 p = (vUv * 2.0 - 1.0) * stretch;
    for (int i = 0; i < ${LAMPS}; i++) {
      if (glare[i] < 0.002) continue;
      vec2 lamp = lamps[i].xy * stretch, half2 = apart[i] * stretch;
      c += (flare(p, lamp) + 0.5 * (star(p - lamp - half2) + star(p - lamp + half2))) * glare[i];
    }
    gl_FragColor = vec4(c, 1.0);
  }`;
