import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DynamicDrawUsage,
  LinearFilter,
  LinearMipmapLinearFilter,
  Points,
  type Quaternion,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
  Vector3,
  Vector4,
  type WebGLRenderer,
} from 'three';
import { nightPuff } from './nightLight';
import { clamp } from '../core/mathx';
import type { DamageZones } from '../game/condition';
import { DAMAGE_LOOK } from '../game/tuning';

/*
 * 撞坏之后发动机盖/车尾冒的烟。
 *
 * 烟留在**世界坐标**里,不挂在车下面:出来之后就跟车没关系了,车开走、烟落在
 * 后面。用 `Points` 是因为 AO 那一级会自动把点云藏起来,不会被当成实体画进
 * 法线缓冲;它也不进动态模糊的标记表。
 */

const COUNT = DAMAGE_LOOK.smokeParticles;
const MAX_POINT_SIZE = 900;

export function hash(i: number, k: number): number {
  let h = (Math.imul(i, 374761393) + Math.imul(k, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

let shared: DataTexture | null = null;

/** 一团絮状的烟:径向衰减乘两层值噪声。全场共用一张。 */
export function puffTexture(): DataTexture {
  if (shared !== null) return shared;
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  const value = (x: number, y: number, cell: number): number => {
    const ix = Math.floor(x / cell);
    const iy = Math.floor(y / cell);
    const fx = x / cell - ix;
    const fy = y / cell - iy;
    const a = hash(ix, iy) * (1 - fx) + hash(ix + 1, iy) * fx;
    const b = hash(ix, iy + 1) * (1 - fx) + hash(ix + 1, iy + 1) * fx;
    return a * (1 - fy) + b * fy;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const puff = value(x, y, 16) * 0.65 + value(x + 71, y + 13, 7) * 0.35;
      const r = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2);
      const falloff = clamp(1 - r - (0.55 - puff) * 1.5, 0, 1);
      const o = (y * size + x) * 4;
      data[o] = data[o + 1] = data[o + 2] = Math.round(clamp(40 + 320 * puff, 0, 255));
      data[o + 3] = Math.round(255 * clamp(falloff * 1.7, 0, 1) * clamp((1 - r) * 4, 0, 1));
    }
  }
  shared = new DataTexture(data, size, size);
  shared.magFilter = LinearFilter;
  shared.minFilter = LinearMipmapLinearFilter;
  shared.generateMipmaps = true;
  shared.needsUpdate = true;
  return shared;
}

const viewport = new Vector4();
const spot = new Vector3();

export class CarSmoke {
  readonly points: Points<BufferGeometry, ShaderMaterial>;

  private readonly position = new Float32Array(COUNT * 3);
  private readonly velocity = new Float32Array(COUNT * 3);
  /** 大小(米)、不透明度、灰度。 */
  private readonly look = new Float32Array(COUNT * 3);
  private readonly age = new Float32Array(COUNT);
  private readonly life = new Float32Array(COUNT);
  private readonly shade = new Float32Array(COUNT);
  private readonly density = new Float32Array(COUNT);
  private next = 0;
  private emitted = 0;
  private alive = 0;
  private readonly budget = [0, 0];

  constructor() {
    const geometry = new BufferGeometry();
    const attribute = (array: Float32Array): BufferAttribute =>
      new BufferAttribute(array, 3).setUsage(DynamicDrawUsage);
    geometry.setAttribute('position', attribute(this.position));
    geometry.setAttribute('velocity', attribute(this.velocity));
    geometry.setAttribute('look', attribute(this.look));

    const material = new ShaderMaterial({
      uniforms: UniformsUtils.merge([
        UniformsLib.fog,
        { map: { value: null }, halfHeight: { value: 300 }, lead: { value: 0 } },
      ]),
      vertexShader: /* glsl */ `
        attribute vec3 velocity;
        attribute vec3 look;
        uniform float halfHeight;
        uniform float lead;
        varying vec2 vLook;
        varying vec3 vNight;
        #include <fog_pars_vertex>
        ${nightPuff.declare}
        void main() {
          // lead 把固定步的位置外推到渲染插值时刻,高刷屏上烟才不和车错位。
          vec4 mvPosition = modelViewMatrix * vec4(position + velocity * lead, 1.0);
          vNight = puffLight(position);
          gl_Position = projectionMatrix * mvPosition;
          float size = look.x * projectionMatrix[1][1] * halfHeight / max(0.1, -mvPosition.z);
          gl_PointSize = min(size, ${MAX_POINT_SIZE.toFixed(1)});
          // 贴到镜头上时淡掉,否则一团烟糊满整屏。
          vLook = vec2(look.y * smoothstep(0.6, 2.0, -mvPosition.z), look.z);
          #include <fog_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D map;
        varying vec2 vLook;
        varying vec3 vNight;
        #include <fog_pars_fragment>
        void main() {
          vec4 puff = texture2D(map, gl_PointCoord);
          // 上亮下暗,假装有来自天空的光。
          float lit = mix(1.15, 0.7, gl_PointCoord.y);
          gl_FragColor = vec4(vNight * vLook.y * puff.r * lit, puff.a * vLook.x);
          #include <fog_fragment>
        }`,
      transparent: true,
      depthWrite: false,
      fog: true,
    });
    Object.assign(material.uniforms, nightPuff.uniforms);
    // `merge` 会克隆贴图,合并之后再赋值,全场才真的共用一张。
    (material.uniforms['map'] as { value: DataTexture | null }).value = puffTexture();

    this.points = new Points(geometry, material);
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.renderOrder = 2;
    this.points.onBeforeRender = (renderer: WebGLRenderer): void => {
      renderer.getCurrentViewport(viewport);
      (material.uniforms['halfHeight'] as { value: number }).value = viewport.w / 2;
    };
  }

  /** 渲染插值:`alpha` 同 `World.present`,`dt` 是固定步长。 */
  present(alpha: number, dt: number): void {
    (this.points.material.uniforms['lead'] as { value: number }).value = (alpha - 1) * dt;
  }

  /** 每个固定步调一次。 */
  update(
    dt: number,
    zones: DamageZones,
    carPosition: Vector3,
    carOrientation: Quaternion,
    carVelocity: Vector3,
  ): void {
    const start = DAMAGE_LOOK.smokeStart;
    for (let end = 0; end < 2; end++) {
      const damage = end === 0 ? zones.front : zones.rear;
      if (damage <= start) {
        this.budget[end] = 0;
        continue;
      }
      const level = clamp((damage - start) / (1 - start), 0, 1);
      const [low, high] = DAMAGE_LOOK.smokeRate;
      this.budget[end] = (this.budget[end] as number) + (low + (high - low) * level) * dt;
      while ((this.budget[end] as number) >= 1) {
        this.budget[end] = (this.budget[end] as number) - 1;
        this.emit(end, level, carPosition, carOrientation, carVelocity);
      }
    }
    if (this.alive === 0 && !this.points.visible) return;

    const drag = Math.exp(-1.3 * dt);
    this.alive = 0;
    for (let i = 0; i < COUNT; i++) {
      const o = i * 3;
      const life = this.life[i] as number;
      const age = (this.age[i] as number) + dt;
      if (life <= 0 || age >= life) {
        this.life[i] = 0;
        this.look[o] = 0;
        this.look[o + 1] = 0;
        continue;
      }
      this.alive++;
      this.age[i] = age;
      this.velocity[o] = (this.velocity[o] as number) * drag;
      this.velocity[o + 1] = (this.velocity[o + 1] as number) * drag + 1.6 * dt;
      this.velocity[o + 2] = (this.velocity[o + 2] as number) * drag;
      for (let c = 0; c < 3; c++) {
        this.position[o + c] = (this.position[o + c] as number) + (this.velocity[o + c] as number) * dt;
      }
      const t = age / life;
      this.look[o] = 0.18 + 1.15 * Math.sqrt(t);
      this.look[o + 1] = (this.density[i] as number) * Math.min(1, age * 9) * (1 - t) * (1 - t * 0.3);
      // 浓黑的烟飘远了被空气稀释,颜色往灰里走。
      this.look[o + 2] = (this.shade[i] as number) + t * 0.08;
    }
    this.points.visible = this.alive > 0;
    for (const name of ['position', 'velocity', 'look']) {
      (this.points.geometry.getAttribute(name) as BufferAttribute).needsUpdate = true;
    }
  }

  private emit(end: number, level: number, at: Vector3, turn: Quaternion, speed: Vector3): void {
    const i = this.next;
    this.next = (this.next + 1) % COUNT;
    const n = this.emitted++;
    const o = i * 3;
    // 车头从机盖缝里冒,车尾从发动机盖后沿冒。
    spot
      .set((hash(n, 1) - 0.5) * 0.7, end === 0 ? 0.24 : 0.55, end === 0 ? 1.45 : -1.75)
      .applyQuaternion(turn)
      .add(at);
    spot.toArray(this.position, o);
    // 带走绝大部分车速,再慢慢被空气拖住。照真实阻力甩,高速时烟零点几秒就落到
    // 追尾镜头背后,玩家根本看不见自己在冒烟。
    this.velocity[o] = speed.x * 0.93 + (hash(n, 2) - 0.5) * 0.9;
    this.velocity[o + 1] = speed.y * 0.93 + 1.1 + hash(n, 3) * 0.9;
    this.velocity[o + 2] = speed.z * 0.93 + (hash(n, 4) - 0.5) * 0.9;
    this.age[i] = 0;
    this.life[i] = DAMAGE_LOOK.smokeLife * (0.75 + 0.25 * hash(n, 5));
    // 单团很淡,叠起来才浓:单团一实,几团就连成一块没有层次的黑斑。
    this.density[i] = 0.3 + 0.25 * level;
    // 灰白(水汽)→ 发黑(机油在烧)。
    this.shade[i] = 0.62 - 0.55 * level * level + (hash(n, 6) - 0.5) * 0.06;
    this.look[o] = 0.2;
    this.look[o + 1] = 0;
    this.alive++;
    this.points.visible = true;
  }

  /** 数组被倒带直接改写之后重新上传。 */
  refresh(): void {
    this.points.visible = this.alive > 0;
    for (const name of ['position', 'velocity', 'look']) {
      (this.points.geometry.getAttribute(name) as BufferAttribute).needsUpdate = true;
    }
  }

  clear(): void {
    this.life.fill(0);
    this.look.fill(0);
    this.budget[0] = 0;
    this.budget[1] = 0;
    this.alive = 0;
    this.points.visible = false;
    (this.points.geometry.getAttribute('look') as BufferAttribute).needsUpdate = true;
  }
}
