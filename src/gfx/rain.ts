import {
  type Color,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Float32BufferAttribute,
  Mesh,
  type PerspectiveCamera,
  ShaderMaterial,
  Vector3,
} from 'three';
import { type GroundQuery, createGroundHit } from '../game/groundQuery';
import { RAIN } from '../game/tuning';
import { hash } from '../core/hash';
import { nightPuff } from './nightLight';
import { setRain } from './rainSurface';

/*
 * 天上的雨。镜头周围一近一远两个盒子,雨丝在盒子里循环:从一边出去就从另一边进来,世界里
 * 看是一直在往下落的。全在顶点着色器里算,每帧只改两个平移量。
 *
 * 雨丝往哪边斜由「雨的速度减镜头的速度」定:停着是直的,跑起来迎面扑过来。
 *
 * 地上的水花离镜头近的地方才放,落点高度在处理器上查,一帧几十次。
 */

const BOXES = [RAIN.nearBox, RAIN.farBox] as const;

/** 四个角,x 是左右、y 是头尾。 */
function quads(count: number): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.instanceCount = count;
  return geometry;
}

/** AO 那一级会把网格当实体画进法线缓冲,只放过点和线;认的是这个标记。 */
function ethereal(mesh: Mesh): void {
  mesh.frustumCulled = false;
  Object.assign(mesh, { isLine2: true });
}

const STREAKS = {
  vertexShader: /* glsl */ `
    ${nightPuff.declare}
    attribute vec4 seed;
    uniform vec3 shift[2];
    uniform vec3 fall;
    uniform float thin;
    varying vec2 vAt;
    varying float vShow;
    varying vec3 vLit;
    void main() {
      bool near = seed.w >= 0.0;
      vec3 box = near ? vec3(${BOXES[0].map((v) => v.toFixed(1)).join(', ')}) : vec3(${BOXES[1].map((v) => v.toFixed(1)).join(', ')});
      vec3 cell = fract(seed.xyz + (near ? shift[0] : shift[1])) - 0.5;
      vec3 at = cameraPosition + cell * box;
      vec3 rush = fall * ${RAIN.shutter.toFixed(4)};
      float reach = length(rush);
      vec3 along = rush / max(reach, 1e-4);
      reach = min(reach, near ? ${RAIN.longest.toFixed(2)} : ${(RAIN.longest * 1.6).toFixed(2)});
      vec3 to = at - cameraPosition;
      float away = length(to);
      vec3 side = normalize(cross(along, to) + vec3(1e-5, 0.0, 0.0));
      // 比一个像素细就按一个像素画,少掉的宽度从透明度里扣。
      float real = near ? ${RAIN.dropWidth.toFixed(4)} : ${(RAIN.dropWidth * 3).toFixed(4)};
      float wide = max(real, away * thin);
      vec3 p = at + along * reach * (position.y - 0.5) + side * position.x * wide * 0.5;
      vec3 edge = abs(cell) * 2.0;
      vShow = smoothstep(1.0, 2.6, away) * (1.0 - smoothstep(0.75, 1.0, max(edge.x, max(edge.y, edge.z))));
      vShow *= min(1.0, real / wide * 1.5) * (0.5 + 0.5 * fract(abs(seed.w) * 7.3));
      vAt = position.xy;
      vLit = puffLight(at);
      gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform vec3 tint;
    uniform float alpha;
    varying vec2 vAt;
    varying float vShow;
    varying vec3 vLit;
    void main() {
      float a = (1.0 - vAt.x * vAt.x) * smoothstep(0.0, 0.25, vAt.y) * smoothstep(1.0, 0.6, vAt.y);
      gl_FragColor = vec4(tint * vLit, a * vShow * alpha);
    }`,
};

const SPLASHES = {
  vertexShader: /* glsl */ `
    ${nightPuff.declare}
    attribute vec4 spot;
    uniform float time;
    varying vec2 vAt;
    varying float vAge;
    varying float vShow;
    varying vec3 vLit;
    void main() {
      vAge = (time - spot.w) / ${RAIN.splashLife.toFixed(3)};
      float size = ${RAIN.splashSize.toFixed(3)} * (0.6 + 0.8 * fract(spot.x * 13.7));
      vec3 to = spot.xyz - cameraPosition;
      vec3 side = normalize(vec3(-to.z, 0.0, to.x));
      vec3 p = spot.xyz + side * position.x * size + vec3(0.0, position.y * size * 1.3, 0.0);
      vAt = position.xy;
      vShow = vAge >= 0.0 && vAge < 1.0 ? 1.0 - smoothstep(${(RAIN.splashRange * 0.5).toFixed(1)}, ${RAIN.splashRange.toFixed(1)}, length(to)) : 0.0;
      vLit = puffLight(spot.xyz);
      gl_Position = vShow > 0.0 ? projectionMatrix * viewMatrix * vec4(p, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform vec3 tint;
    varying vec2 vAt;
    varying float vAge;
    varying float vShow;
    varying vec3 vLit;
    void main() {
      // 皇冠:几颗水珠沿抛物线往外飞,中间一小截水柱。
      float a = 0.0;
      for (int i = 0; i < 5; i++) {
        float out_ = (float(i) - 2.0) * 0.42;
        vec2 at = vec2(out_ * vAge, (2.6 - abs(out_)) * vAge * (1.0 - vAge) + 0.03);
        a += 0.7 * smoothstep(0.16, 0.0, length((vAt - at) * vec2(1.0, 0.7)));
      }
      a += smoothstep(0.35, 0.0, length((vAt - vec2(0.0, 0.05)) * vec2(1.0, 3.0))) * (1.0 - vAge) * 0.8;
      gl_FragColor = vec4(tint * vLit, min(a, 1.0) * (1.0 - vAge) * vShow * 0.3);
    }`,
};

const forward = new Vector3();
const ground = createGroundHit();

export class Rain {
  readonly group = new Group();
  private readonly streaks: ShaderMaterial;
  private readonly splashes: ShaderMaterial;
  private readonly spots: InstancedBufferAttribute;
  private readonly shifts = [new Vector3(), new Vector3()];
  private readonly fall = new Vector3();
  private readonly alpha = { value: RAIN.alpha as number };
  private readonly lines: InstancedBufferGeometry;
  private readonly total: number;
  private share = 1;
  private last = 0;
  private count = 0;

  constructor(private readonly strength: number, private readonly field: GroundQuery, tint: Color) {
    this.group.name = 'rain';
    const n = Math.round(RAIN.streaks * (0.4 + 0.6 * strength));
    const seeds = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      // w 的正负分近盒、远盒。
      const w = hash(i, 4) + 0.01;
      seeds.set([hash(i, 1), hash(i, 2), hash(i, 3), i % 3 === 0 ? -w : w], i * 4);
    }
    const lines = quads(n);
    this.lines = lines;
    this.total = n;
    lines.setAttribute('seed', new InstancedBufferAttribute(seeds, 4));
    const shared = { ...nightPuff.uniforms, tint: { value: tint.clone().multiplyScalar(RAIN.brightness) } };
    const look = { transparent: true, depthWrite: false, side: DoubleSide } as const;
    this.streaks = new ShaderMaterial({
      ...STREAKS,
      ...look,
      uniforms: { ...shared, shift: { value: this.shifts }, fall: { value: this.fall }, thin: { value: 0.001 }, alpha: this.alpha },
    });
    const drops = quads(RAIN.splashes);
    this.spots = new InstancedBufferAttribute(new Float32Array(RAIN.splashes * 4).fill(-1e3), 4).setUsage(DynamicDrawUsage);
    drops.setAttribute('spot', this.spots);
    this.splashes = new ShaderMaterial({ ...SPLASHES, ...look, uniforms: { ...shared, time: { value: 0 } } });
    for (const mesh of [new Mesh(lines, this.streaks), new Mesh(drops, this.splashes)]) {
      ethereal(mesh);
      mesh.renderOrder = 5;
      this.group.add(mesh);
    }
  }

  /**
   * 每帧一次,镜头摆好之后。`speed` 是镜头跟着谁走的速度,固定机位给零。
   * `share` 是现在的雨有最大时的几分之几,`wetness` 是东西有多湿。`seconds` 倒着走也行:倒带时雨往天上飞。
   */
  update(seconds: number, camera: PerspectiveCamera, speed: Vector3, share = 1, wetness = this.strength): void {
    setRain(this.strength * share, seconds, wetness);
    this.share = share;
    // 小的时候又疏又淡:光淡不疏像隔了层雾,光疏不淡会一根根地冒出来。
    this.lines.instanceCount = Math.ceil(this.total * Math.min(1, share * 1.25));
    this.alpha.value = RAIN.alpha * Math.min(1, share * 1.6);
    this.fall.set(RAIN.wind[0] - speed.x, -RAIN.speed - speed.y, RAIN.wind[1] - speed.z);
    const eye = camera.position;
    for (let i = 0; i < BOXES.length; i++) {
      const box = BOXES[i] as (typeof BOXES)[number];
      const shift = this.shifts[i] as Vector3;
      // 先取小数再交给显卡:几分钟之后的大数在单精度里会一格一格地跳。
      shift.set(
        ((RAIN.wind[0] * seconds - eye.x) / box[0]) % 1,
        ((-RAIN.speed * seconds - eye.y) / box[1]) % 1,
        ((RAIN.wind[1] * seconds - eye.z) / box[2]) % 1,
      );
    }
    (this.streaks.uniforms['thin'] as { value: number }).value = (Math.tan((camera.fov * Math.PI) / 360) * 2) / RAIN.pixels;
    (this.splashes.uniforms['time'] as { value: number }).value = seconds;
    this.splash(seconds, camera);
  }

  private splash(seconds: number, camera: PerspectiveCamera): void {
    const step = seconds - this.last;
    this.last = seconds;
    // 雨停着:不用查地面高度、不用传数据,天上最后几朵自己落完。
    if (this.share <= 0) return;
    const every = RAIN.splashLife / RAIN.splashes;
    // 跳了一大段(倒带、跑测试)就只补一轮。
    const fresh = Math.min(RAIN.splashes, Math.floor(Math.abs(step) / every));
    if (fresh === 0) {
      this.last = seconds - step;
      return;
    }
    forward.set(0, 0, -1).applyQuaternion(camera.quaternion);
    const heading = Math.atan2(forward.x, forward.z);
    const to = this.spots.array as Float32Array;
    for (let k = 0; k < fresh; k++) {
      const n = this.count++;
      const o = (n % RAIN.splashes) * 4;
      const far = 1.5 + (RAIN.splashRange - 1.5) * hash(n, 11) ** 1.3;
      const turn = heading + (hash(n, 12) - 0.5) * 1.9;
      const x = camera.position.x + Math.sin(turn) * far;
      const z = camera.position.z + Math.cos(turn) * far;
      this.field.sample(x, z, ground);
      to[o] = x;
      to[o + 1] = ground.height;
      to[o + 2] = z;
      // 雨小就少溅几朵。
      to[o + 3] = hash(n, 13) > this.share ? -1e3 : seconds - Math.min(Math.abs(step), RAIN.splashLife) * (1 - k / fresh);
    }
    this.spots.needsUpdate = true;
  }

  dispose(): void {
    for (const child of this.group.children as Mesh[]) child.geometry.dispose();
    this.streaks.dispose();
    this.splashes.dispose();
  }
}
