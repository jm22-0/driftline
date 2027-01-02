import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  type Material,
  Mesh,
  NormalBlending,
  Points,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
  Vector3,
  Vector4,
  type WebGLRenderer,
} from 'three';
import { hash } from '../core/hash';
import { nightPuff } from './nightLight';
import { puffTexture } from './carSmoke';

/*
 * 赛车特效用的三种「一次性」东西:烟团、火花、胎印。全场各一份,世界坐标,环形复用,
 * 每步只改数组,不分配对象。什么时候放、放多少由 `carEffects.ts` 决定。
 *
 * 烟和火花用 `Points`:AO 那一级会自动藏起点云,不会当成实体画进法线缓冲。
 */

const MAX_POINT_SIZE = 1000;
const viewport = new Vector4();

/** 点的大小按像素算,得知道画面多高(倒影、后视镜的画面小得多)。 */
function trackHeight(points: Points<BufferGeometry, ShaderMaterial>): void {
  points.onBeforeRender = (renderer: WebGLRenderer): void => {
    renderer.getCurrentViewport(viewport);
    (points.material.uniforms['halfHeight'] as { value: number }).value = viewport.w / 2;
  };
}

/** 就地写三个连续的数。`set([...])` 每次都会新建一个数组。 */
function put(array: Float32Array, o: number, a: number, b: number, c: number): void {
  array[o] = a;
  array[o + 1] = b;
  array[o + 2] = c;
}

function dynamic(geometry: BufferGeometry, name: string, array: Float32Array, size: number): BufferAttribute {
  const attribute = new BufferAttribute(array, size).setUsage(DynamicDrawUsage);
  geometry.setAttribute(name, attribute);
  return attribute;
}

/** 放一团烟要的全部参数。调用方复用同一个对象,每步不新建。 */
export interface Puff {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** 出来时 / 散尽时的直径(米)。 */
  from: number;
  to: number;
  life: number;
  alpha: number;
  r: number;
  g: number;
  b: number;
  /** 往上飘的加速度(米/秒²),负数是往下落。 */
  rise: number;
  /** 脚下地面的高度。烟贴着它淡掉,不会被路面切出一条直边。 */
  ground: number;
}

export function createPuff(): Puff {
  return { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, from: 0.3, to: 2, life: 1, alpha: 0.3, r: 1, g: 1, b: 1, rise: 0.4, ground: 0 };
}

/** 一池烟团。`glow` 的那一池是火:叠加发光,不受雾和天光影响。 */
export class PuffField {
  readonly points: Points<BufferGeometry, ShaderMaterial>;
  /** 这一刻有几团活着。 */
  alive = 0;

  private readonly position: Float32Array;
  private readonly velocity: Float32Array;
  private readonly look: Float32Array;
  private readonly tint: Float32Array;
  private readonly floor: Float32Array;
  /** 每团:年龄、寿命、起始大小、最终大小、浓度、上飘。 */
  private readonly state: Float32Array;
  private readonly attributes: readonly BufferAttribute[];
  private next = 0;

  constructor(private readonly count: number, glow: boolean, private readonly drag: number) {
    this.position = new Float32Array(count * 3);
    this.velocity = new Float32Array(count * 3);
    this.look = new Float32Array(count * 3);
    this.tint = new Float32Array(count * 3);
    this.floor = new Float32Array(count);
    this.state = new Float32Array(count * 6);
    const geometry = new BufferGeometry();
    this.attributes = [
      dynamic(geometry, 'position', this.position, 3),
      dynamic(geometry, 'velocity', this.velocity, 3),
      dynamic(geometry, 'look', this.look, 3),
      dynamic(geometry, 'tint', this.tint, 3),
      dynamic(geometry, 'floorY', this.floor, 1),
    ];
    const material = new ShaderMaterial({
      uniforms: UniformsUtils.merge([UniformsLib.fog, { map: { value: null }, halfHeight: { value: 300 }, lead: { value: 0 }, sun: { value: new Vector3(0, 1, 0) } }]),
      vertexShader: /* glsl */ `
        attribute vec3 velocity;
        attribute vec3 look;
        attribute vec3 tint;
        attribute float floorY;
        uniform vec3 sun;
        varying vec3 vSun;
        varying vec3 vFloor;
        uniform float halfHeight;
        uniform float lead;
        varying vec4 vColor;
        varying vec2 vTurn;
        #include <fog_pars_vertex>
        ${glow ? '' : nightPuff.declare}
        void main() {
          vec4 mvPosition = modelViewMatrix * vec4(position + velocity * lead, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          gl_PointSize = min(look.x * projectionMatrix[1][1] * halfHeight / max(0.1, -mvPosition.z), ${MAX_POINT_SIZE.toFixed(1)});
          // 贴到镜头上时淡掉,否则一团糊满整屏。
          vColor = vec4(tint${glow ? '' : ' * puffLight(position)'}, look.y * smoothstep(${glow ? '0.2, 0.6' : '0.8, 3.0'}, -mvPosition.z));
          vTurn = vec2(cos(look.z), sin(look.z));
          vSun = normalize((viewMatrix * vec4(sun, 0.0)).xyz);
          // 图案上一点离地多高 = 中心离地 + 往上偏的量。viewMatrix 第二行是镜头的「上」。
          vFloor = vec3(position.y - floorY, look.x * viewMatrix[1][1], look.x);
          #include <fog_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D map;
        varying vec4 vColor;
        varying vec2 vTurn;
        varying vec3 vSun;
        varying vec3 vFloor;
        #include <fog_pars_fragment>
        void main() {
          // 每团转一个角度,不然全场的烟是同一张图。
          vec2 p = gl_PointCoord - 0.5;
          float soft = smoothstep(0.0, 0.12 + 0.3 * vFloor.z, vFloor.x - p.y * vFloor.y);
          vec4 puff = texture2D(map, clamp(vec2(p.x * vTurn.x - p.y * vTurn.y, p.x * vTurn.y + p.y * vTurn.x) + 0.5, 0.0, 1.0));
          ${
            glow
              ? 'gl_FragColor = vec4(vColor.rgb * puff.a * (0.5 + puff.r) * soft, puff.a * vColor.a);'
              : `// 当成一团球来打光:朝太阳那边亮,背着的一边只剩天光。
          vec3 n = vec3(p.x * 2.0, -p.y * 2.0, 0.0);
          n.z = sqrt(max(0.0, 1.0 - dot(n, n)));
          float lit = 0.62 + 0.5 * dot(n, vSun) + 0.12 * n.y;
          gl_FragColor = vec4(vColor.rgb * (0.5 + 0.5 * puff.r) * max(0.3, lit), puff.a * vColor.a * soft);
          #include <fog_fragment>`
          }
        }`,
      transparent: true,
      depthWrite: false,
      fog: true,
      blending: glow ? AdditiveBlending : NormalBlending,
    });
    if (!glow) Object.assign(material.uniforms, nightPuff.uniforms);
    // `merge` 会克隆贴图,合并之后再赋值,全场才真的共用一张。
    (material.uniforms['map'] as { value: unknown }).value = puffTexture();
    this.points = new Points(geometry, material);
    this.points.name = glow ? 'effect-flames' : 'effect-smoke';
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.renderOrder = glow ? 4 : 3;
    trackHeight(this.points);
  }

  emit(puff: Readonly<Puff>, turn: number): void {
    const i = this.next;
    this.next = (this.next + 1) % this.count;
    const o = i * 3;
    put(this.position, o, puff.x, puff.y, puff.z);
    put(this.velocity, o, puff.vx, puff.vy, puff.vz);
    put(this.look, o, puff.from, 0, turn);
    put(this.tint, o, puff.r, puff.g, puff.b);
    this.floor[i] = puff.ground;
    put(this.state, i * 6, 0, puff.life, puff.from);
    put(this.state, i * 6 + 3, puff.to, puff.alpha, puff.rise);
    this.alive++;
    this.points.visible = true;
  }

  step(dt: number): void {
    if (!this.points.visible) return;
    const keep = Math.exp(-this.drag * dt);
    const { state, position, velocity, look } = this;
    this.alive = 0;
    for (let i = 0; i < this.count; i++) {
      const s = i * 6;
      const life = state[s + 1] as number;
      if (life <= 0) continue;
      const o = i * 3;
      const age = (state[s] as number) + dt;
      if (age >= life) {
        state[s + 1] = 0;
        look[o] = 0;
        look[o + 1] = 0;
        continue;
      }
      this.alive++;
      state[s] = age;
      velocity[o] = (velocity[o] as number) * keep;
      velocity[o + 1] = (velocity[o + 1] as number) * keep + (state[s + 5] as number) * dt;
      velocity[o + 2] = (velocity[o + 2] as number) * keep;
      for (let c = 0; c < 3; c++) position[o + c] = (position[o + c] as number) + (velocity[o + c] as number) * dt;
      const t = age / life;
      const from = state[s + 2] as number;
      look[o] = from + ((state[s + 3] as number) - from) * Math.sqrt(t);
      look[o + 1] = (state[s + 4] as number) * Math.min(1, t * 12) * (1 - t) * (1 - t * 0.4);
    }
    this.points.visible = this.alive > 0;
    for (const attribute of this.attributes) attribute.needsUpdate = true;
  }

  /** 太阳在哪边(世界坐标,指向太阳)。 */
  lightFrom(sun: Vector3): void {
    (this.points.material.uniforms['sun'] as { value: Vector3 }).value.copy(sun);
  }

  /** 把固定步的位置外推到渲染插值时刻,高刷屏上烟才不和车错位。 */
  present(lead: number): void {
    (this.points.material.uniforms['lead'] as { value: number }).value = lead;
  }

  /** 数组被倒带直接改写之后重新上传。 */
  refresh(): void {
    this.points.visible = this.alive > 0;
    for (const attribute of this.attributes) attribute.needsUpdate = true;
  }

  clear(): void {
    this.state.fill(0);
    this.look.fill(0);
    this.alive = 0;
    this.points.visible = false;
  }
}

const GRAVITY = 9.8;

/** 一颗颗飞起来的碎石和土块要的颜色(线性)。给了它,`SparkField` 画的就是石子:不发光、不拖长线。 */
export type StoneTint = readonly [number, number, number];

/**
 * 火花:一颗颗烧红的金属屑,拖着曝光时间那么长的亮线,落地会弹。
 *
 * 亮线长度按**相对镜头**的速度算:和车同速飞的火花在画面里是一个点,被甩在后面的才拉长。
 */
export class SparkField {
  readonly points: Points<BufferGeometry, ShaderMaterial>;
  alive = 0;

  private readonly position: Float32Array;
  private readonly velocity: Float32Array;
  /** 亮度、宽度(米)。 */
  private readonly look: Float32Array;
  /** 年龄、寿命、地面高度。 */
  private readonly state: Float32Array;
  private readonly attributes: readonly BufferAttribute[];
  private next = 0;

  constructor(private readonly count: number, private readonly stone: StoneTint | null = null) {
    this.position = new Float32Array(count * 3);
    this.velocity = new Float32Array(count * 3);
    this.look = new Float32Array(count * 2);
    this.state = new Float32Array(count * 3);
    const geometry = new BufferGeometry();
    this.attributes = [
      dynamic(geometry, 'position', this.position, 3),
      dynamic(geometry, 'velocity', this.velocity, 3),
      dynamic(geometry, 'look', this.look, 2),
    ];
    const material = new ShaderMaterial({
      uniforms: { halfHeight: { value: 300 }, lead: { value: 0 }, eyeVelocity: { value: [0, 0, 0] } },
      vertexShader: /* glsl */ `
        attribute vec3 velocity;
        attribute vec2 look;
        uniform float halfHeight;
        uniform float lead;
        uniform vec3 eyeVelocity;
        varying vec2 vDir;
        varying vec3 vShape;
        varying vec3 vLight;
        ${stone === null ? '' : nightPuff.declare}
        void main() {
          vLight = ${stone === null ? 'vec3(1.0)' : 'puffLight(position)'};
          vec3 at = position + velocity * lead;
          vec4 head = modelViewMatrix * vec4(at, 1.0);
          vec4 tail = modelViewMatrix * vec4(at - (velocity - eyeVelocity) * ${stone === null ? '0.026' : '0.0022'}, 1.0);
          // 尾巴伸到镜头背后时投影会翻面。
          tail.z = min(tail.z, -0.1);
          vec4 a = projectionMatrix * head;
          vec4 b = projectionMatrix * tail;
          float aspect = projectionMatrix[1][1] / projectionMatrix[0][0];
          vec2 pa = a.xy / a.w * vec2(aspect, 1.0) * halfHeight;
          vec2 pb = b.xy / b.w * vec2(aspect, 1.0) * halfHeight;
          vec2 span = pa - pb;
          float wide = max(1.1, look.y * projectionMatrix[1][1] * halfHeight / max(0.1, -head.z));
          float reach = min(length(span), ${(MAX_POINT_SIZE * 0.8).toFixed(1)});
          float size = reach + wide * 6.0;
          vDir = reach > 0.01 ? normalize(span) : vec2(1.0, 0.0);
          vShape = vec3(reach / size, wide / size, look.x);
          gl_Position = vec4((pa - vDir * reach * 0.5) / halfHeight / vec2(aspect, 1.0) * a.w, a.z, a.w);
          if (look.x <= 0.0 || head.z > -0.2) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          gl_PointSize = size;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vDir;
        varying vec3 vShape;
        varying vec3 vLight;
        void main() {
          vec2 p = vec2(gl_PointCoord.x - 0.5, 0.5 - gl_PointCoord.y);
          float along = dot(p, vDir);
          float across = dot(p, vec2(-vDir.y, vDir.x));
          float past = max(0.0, abs(along) - vShape.x * 0.5);
          float d = length(vec2(past, across)) / vShape.y;
          ${stone === null ? '' : `float body = 1.0 - smoothstep(0.55, 0.95, d);
          // 上半边见天,下半边是自己的影子。
          vec3 earth = vec3(${stone.map((c) => c.toFixed(4)).join(', ')}) * (0.75 + 0.5 * clamp(p.y / vShape.y, -1.0, 1.0));
          gl_FragColor = vec4(earth * vLight, body * min(1.0, vShape.z * 4.0));
          return;`}
          float hot = exp(-d * d * 2.2) * mix(0.25, 1.0, clamp(along / max(vShape.x, 0.001) + 0.5, 0.0, 1.0));
          // 刚蹦出来是黄白的,快灭的时候发红。
          vec3 color = mix(vec3(3.2, 0.5, 0.06), vec3(9.0, 5.2, 1.9), vShape.z);
          gl_FragColor = vec4(color * hot * min(1.0, vShape.z * 2.0), 1.0);
        }`,
      transparent: true,
      depthWrite: false,
      blending: stone === null ? AdditiveBlending : NormalBlending,
    });
    if (stone !== null) Object.assign(material.uniforms, nightPuff.uniforms);
    this.points = new Points(geometry, material);
    this.points.name = stone === null ? 'effect-sparks' : 'effect-stones';
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.renderOrder = 4;
    trackHeight(this.points);
  }

  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, ground: number, size = 0.007): void {
    const i = this.next;
    this.next = (this.next + 1) % this.count;
    put(this.position, i * 3, x, y, z);
    put(this.velocity, i * 3, vx, vy, vz);
    put(this.state, i * 3, 0, life, ground);
    this.look[i * 2] = 1;
    this.look[i * 2 + 1] = size;
    this.alive++;
    this.points.visible = true;
  }

  step(dt: number): void {
    if (!this.points.visible) return;
    const keep = Math.exp(-0.7 * dt);
    const { state, position, velocity, look } = this;
    this.alive = 0;
    for (let i = 0; i < this.count; i++) {
      const o = i * 3;
      const life = state[o + 1] as number;
      if (life <= 0) continue;
      const age = (state[o] as number) + dt;
      if (age >= life) {
        state[o + 1] = 0;
        look[i * 2] = 0;
        continue;
      }
      this.alive++;
      state[o] = age;
      let vy = (velocity[o + 1] as number) * keep - GRAVITY * dt;
      const ground = state[o + 2] as number;
      if ((position[o + 1] as number) + vy * dt < ground && vy < 0) {
        vy *= this.stone === null ? -0.38 : -0.25;
        velocity[o] = (velocity[o] as number) * 0.75;
        velocity[o + 2] = (velocity[o + 2] as number) * 0.75;
      }
      velocity[o] = (velocity[o] as number) * keep;
      velocity[o + 1] = vy;
      velocity[o + 2] = (velocity[o + 2] as number) * keep;
      for (let c = 0; c < 3; c++) position[o + c] = (position[o + c] as number) + (velocity[o + c] as number) * dt;
      look[i * 2] = 1 - age / life;
    }
    this.points.visible = this.alive > 0;
    for (const attribute of this.attributes) attribute.needsUpdate = true;
  }

  present(lead: number, eyeVelocity: Vector3): void {
    (this.points.material.uniforms['lead'] as { value: number }).value = lead;
    eyeVelocity.toArray((this.points.material.uniforms['eyeVelocity'] as { value: number[] }).value);
  }

  /** 数组被倒带直接改写之后重新上传。 */
  refresh(): void {
    this.points.visible = this.alive > 0;
    for (const attribute of this.attributes) attribute.needsUpdate = true;
  }

  clear(): void {
    this.state.fill(0);
    this.look.fill(0);
    this.alive = 0;
    this.points.visible = false;
  }
}

/** 相邻两段胎印的最短间距(米)。 */
const MARK_STEP = 0.4;
const TRAIL = 10;

/** 印子的横截面:(横向 -1..1, 多高)。压实的最高乘 `height` 米。 */
export interface TrackShape {
  readonly across: readonly (readonly [number, number])[];
  readonly height: number;
}
const FLAT: TrackShape = { across: [[-1, 0], [1, 0]], height: 0 };

/** 胎印:每个轮子一条,滑得狠就黑。环形复用,跑久了最早的先消失。 */
export class SkidMarks {
  readonly mesh: Mesh<BufferGeometry, Material>;
  /** 一共印过几段。 */
  laid = 0;
  /** 已经画进网格的段数。倒带把 `laid` 退回去之后靠它知道要擦掉哪些。 */
  private drawn = 0;

  private readonly position: Float32Array;
  /** 黑的程度、横向 -1..1、沿印子走了几米、是不是草地。 */
  private readonly ink: Float32Array;
  /** 每个轮子上一段的末端:左 xyz、右 xyz、黑的程度、有没有接着、是不是草地。 */
  private readonly trail: Float32Array;
  /** 每个轮子一共印了多长(米):胎纹要沿着它连续。 */
  private readonly run: Float32Array;
  private readonly faces: number;
  private readonly at: BufferAttribute;
  private readonly inkAt: BufferAttribute;

  constructor(wheels: number, private readonly capacity: number, dirt: Material | null = null, private readonly shape = FLAT) {
    this.position = new Float32Array(capacity * shape.across.length * 6);
    this.ink = new Float32Array(capacity * shape.across.length * 8);
    this.run = new Float32Array(wheels);
    this.trail = new Float32Array(wheels * TRAIL);
    const wide = shape.across.length;
    this.faces = (wide - 1) * 6;
    const index = new Uint32Array(capacity * this.faces);
    for (let i = 0; i < capacity; i++) {
      for (let k = 0; k < wide - 1; k++) {
        const a = i * wide * 2 + k;
        index.set([a, a + 1, a + wide, a + wide, a + 1, a + wide + 1], i * this.faces + k * 6);
      }
    }
    const geometry = new BufferGeometry();
    this.at = dynamic(geometry, 'position', this.position, 3);
    this.inkAt = dynamic(geometry, 'ink', this.ink, 4);
    geometry.setIndex(new BufferAttribute(index, 1));
    geometry.setDrawRange(0, 0);
    const material = dirt ?? new ShaderMaterial({
      uniforms: UniformsUtils.merge([UniformsLib.fog]),
      vertexShader: /* glsl */ `
        attribute vec4 ink;
        varying vec2 vInk;
        varying vec2 vAt;
        #include <fog_pars_vertex>
        void main() {
          vInk = ink.xy;
          vAt = position.xz;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vInk;
        varying vec2 vAt;
        #include <fog_pars_fragment>
        float grain(vec2 p) { return fract(sin(dot(floor(p), vec2(12.9898, 78.233))) * 43758.5453); }
        void main() {
          // 两边压得重、中间花纹沟断断续续,边上毛一点。
          float edge = 1.0 - smoothstep(0.78, 1.0, abs(vInk.y));
          float groove = mix(1.0, 0.72, smoothstep(0.14, 0.06, abs(abs(vInk.y) - 0.33)));
          float worn = 0.72 + 0.28 * grain(mod(vAt, 512.0) * 26.0);
          gl_FragColor = vec4(vec3(0.012, 0.012, 0.013), vInk.x * edge * groove * worn);
          #include <fog_fragment>
        }`,
      transparent: true,
      depthWrite: false,
      fog: true,
      // 贴着路面,远处深度精度不够会闪。
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -6,
    });
    this.mesh = new Mesh(geometry, material);
    this.mesh.name = 'effect-skids';
    this.mesh.receiveShadow = dirt !== null;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  /**
   * 第 `wheel` 个轮子这一步在 `(x, y, z)`,滑得有多狠(0..1)。
   * `(sx, sz)` 是印子宽度方向的单位向量,`half` 是半宽。
   */
  mark(wheel: number, x: number, y: number, z: number, sx: number, sz: number, half: number, ink: number, turf = 0): void {
    const { trail } = this;
    const t = wheel * TRAIL;
    const going = (trail[t + 7] as number) > 0;
    if (ink <= 0.02 && !going) return;
    const lx = x - sx * half;
    const lz = z - sz * half;
    const rx = x + sx * half;
    const rz = z + sz * half;
    if (going) {
      const dx = (lx + rx) / 2 - ((trail[t] as number) + (trail[t + 3] as number)) / 2;
      const dz = (lz + rz) / 2 - ((trail[t + 2] as number) + (trail[t + 5] as number)) / 2;
      const far = Math.hypot(dx, dz);
      if (far < MARK_STEP) return;
      // 车被挪走了(重开、出界回收),别拉一条横跨赛道的黑带。
      if (far < 6) {
        const i = this.laid++ % this.capacity;
        const before = trail[t + 6] as number;
        const start = this.run[wheel] as number;
        // 隔一段归零,免得数大了胎纹发抖;差的正好是整数个花纹。
        this.run[wheel] = start + far > 172 ? start + far - 172 : start + far;
        const wide = this.shape.across.length;
        for (let end = 0; end < 2; end++) {
          const old = end === 0;
          const press = old ? before : ink;
          const lump = old ? (trail[t + 9] as number) : this.laid;
          for (let k = 0; k < wide; k++) {
            const [side, high] = this.shape.across[k] as readonly [number, number];
            const u = (side + 1) / 2;
            const o = i * wide * 2 + end * wide + k;
            // 挤起来的土一坨一坨的,不是一道等高的棱。
            const lift = high * this.shape.height * press * (0.35 + 1.1 * hash(lump, k));
            const ax = old ? (trail[t] as number) : lx;
            const ay = old ? (trail[t + 1] as number) : y;
            const az = old ? (trail[t + 2] as number) : lz;
            const bx = old ? (trail[t + 3] as number) : rx;
            const bz = old ? (trail[t + 5] as number) : rz;
            put(this.position, o * 3, ax + (bx - ax) * u, ay + lift, az + (bz - az) * u);
            put(this.ink, o * 4, press, side, old ? start : start + far);
            this.ink[o * 4 + 3] = old ? (trail[t + 8] as number) : turf;
          }
        }
        trail[t + 9] = this.laid;
        this.at.addUpdateRange(i * wide * 6, wide * 6);
        this.inkAt.addUpdateRange(i * wide * 8, wide * 8);
        this.at.needsUpdate = true;
        this.inkAt.needsUpdate = true;
        this.drawn = this.laid;
        this.mesh.geometry.setDrawRange(0, Math.min(this.laid, this.capacity) * this.faces);
      }
    }
    put(trail, t, lx, y, lz);
    put(trail, t + 3, rx, y, rz);
    trail[t + 6] = ink;
    trail[t + 8] = turf;
    trail[t + 7] = ink > 0.02 ? 1 : 0;
  }

  /** 倒带:`laid` 之后画上去的胎印擦掉。 */
  wipe(): void {
    if (this.drawn <= this.laid) return;
    for (let k = this.laid; k < Math.min(this.drawn, this.laid + this.capacity); k++) {
      const i = k % this.capacity;
      this.ink.fill(0, i * this.shape.across.length * 8, (i + 1) * this.shape.across.length * 8);
    }
    this.drawn = this.laid;
    // 整张重传。要写成一段而不是清空:同一帧里接着印的新段会追加自己那一小段,清空的话就只传它。
    this.inkAt.clearUpdateRanges();
    this.inkAt.addUpdateRange(0, this.ink.length);
    this.inkAt.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0, Math.min(this.laid, this.capacity) * this.faces);
  }

  clear(): void {
    this.trail.fill(0);
    this.laid = 0;
    this.drawn = 0;
    this.mesh.geometry.setDrawRange(0, 0);
  }
}
