import {
  BackSide,
  type BufferGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
  PlaneGeometry,
  Quaternion,
  Vector3,
} from 'three';
import { clamp } from '../core/mathx';
import { createGroundHit, type GroundQuery } from '../game/groundQuery';
import { DEBRIS } from '../game/tuning';
import type { Vehicle } from '../game/vehicle';
import type { CarPart } from './carParts';

/*
 * 撞下来的东西:整块的零件,和一把碎片(漆片、黑塑料、玻璃碴)。
 *
 * 只管画面:飞出去、弹几下、躺在路上,**不进 Rapier**,车压过去没有感觉。放进物理会改掉
 * 同一段输入的结果。随机数用计数器散列,不碰世界的随机数。
 */

interface Chunk {
  readonly root: Object3D;
  readonly half: Vector3;
  readonly velocity: Vector3;
  readonly spin: Vector3;
  moving: boolean;
  /** 倒带用:每步的位置、朝向、速度、自转、还在不在动。`stamps` 记着那一格是第几步的,-1 是还没掉。 */
  readonly path: Float32Array;
  readonly stamps: Int32Array;
}

const PATH = 14;

const ground = createGroundHit();
const up = new Vector3(0, 1, 0);
const axis = new Vector3();
const push = new Vector3();
const spot = new Vector3();
const face = new Vector3();
const turn = new Quaternion();
const matrix = new Matrix4();
const size = new Vector3();
const tint = new Color();

/** 一小片翘起来的薄板。轮廓在像素里啃出来,每片不一样;背面是底漆。 */
function chipMaterial(): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ roughness: 0.42, metalness: 0.15, side: DoubleSide });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vChip;\nflat varying float vKind;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvChip = position.xz;\nvKind = fract(float(gl_InstanceID) * 0.6180339);');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vChip;\nflat varying float vKind;')
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        // 六条边各自离中心远近不一,围成一块碎片。
        float out6 = -1.0;
        for (int k = 0; k < 6; k++) {
          float h = fract(sin(float(k) * 12.9898 + vKind * 78.233) * 43758.5453);
          float a = (float(k) + 0.8 * h) * 1.0471976;
          out6 = max(out6, dot(vChip, vec2(cos(a), sin(a))) - (0.16 + 0.32 * fract(h * 7.7)));
        }
        if (out6 > 0.0) discard;
        if (!gl_FrontFacing) diffuseColor.rgb = mix(vec3(0.16), diffuseColor.rgb, 0.12);`,
      );
  };
  material.customProgramCacheKey = () => 'car-chips';
  return material;
}

function chipGeometry(): BufferGeometry {
  const g = new PlaneGeometry(1, 1, 3, 3);
  g.rotateX(-Math.PI / 2);
  const p = g.getAttribute('position');
  // 卷起一点,翻滚的时候高光才会一闪一闪。
  for (let i = 0; i < p.count; i++) p.setY(i, 0.35 * (p.getX(i) + 0.4 * p.getZ(i)) ** 2);
  g.computeVertexNormals();
  return g;
}

export class CarDebris {
  readonly group = new Group();
  private readonly chunks = new Map<CarPart, Chunk>();
  private readonly pieces: (readonly [CarPart, Group])[] = [];
  private readonly out: (readonly [CarPart, Group])[] = [];
  private readonly chips: InstancedMesh;
  private readonly at = new Float32Array(DEBRIS.chips * 3);
  private readonly speed = new Float32Array(DEBRIS.chips * 3);
  private readonly spin = new Float32Array(DEBRIS.chips * 4);
  private readonly scale = new Float32Array(DEBRIS.chips);
  private readonly live = new Uint8Array(DEBRIS.chips);
  private readonly inner = new MeshStandardMaterial({ color: 0x101011, roughness: 0.9, side: BackSide });
  private next = 0;
  private flying = 0;
  private n = 0;

  /** @param history 掉下来的零件记多少步的轨迹,倒带用。0 = 不记。 */
  constructor(private readonly field: GroundQuery, private readonly history = 0) {
    this.chips = new InstancedMesh(chipGeometry(), chipMaterial(), DEBRIS.chips);
    this.chips.instanceMatrix.setUsage(DynamicDrawUsage);
    this.chips.frustumCulled = false;
    this.chips.castShadow = false;
    this.chips.receiveShadow = true;
    this.chips.count = 0;
    this.group.add(this.chips);
  }

  /** 把一个零件从车上扔出去。 */
  drop(part: CarPart, car: Vehicle): void {
    let chunk = this.chunks.get(part);
    if (chunk === undefined) {
      const root = new Group();
      for (const mesh of part.meshes) {
        const copy = new Mesh(mesh.geometry, mesh.material);
        copy.castShadow = true;
        copy.receiveShadow = true;
        copy.position.copy(mesh.position).sub(part.centre);
        root.add(copy);
        // 车壳只有朝外的一面,掉在地上从里侧看是透明的。
        if (Array.isArray(mesh.material)) {
          const back = new Mesh(mesh.geometry, this.inner);
          back.position.copy(copy.position);
          root.add(back);
        }
      }
      chunk = { root, half: part.half, velocity: new Vector3(), spin: new Vector3(), moving: false, path: new Float32Array(this.history * PATH), stamps: new Int32Array(this.history).fill(-1) };
      this.chunks.set(part, chunk);
      this.pieces.push([part, root]);
    }
    this.n++;
    const { root, velocity, spin } = chunk;
    root.quaternion.copy(car.orientation);
    root.position.copy(part.centre).applyQuaternion(car.orientation).add(car.position);
    // 往外、往上弹,前进的速度丢掉一截。
    push.set(Math.sign(part.centre.x) * (Math.abs(part.centre.x) > 0.3 ? 1 : 0), 0, Math.sign(part.centre.z)).applyQuaternion(car.orientation);
    velocity.copy(car.velocity).multiplyScalar(0.45 + 0.3 * this.random(1)).addScaledVector(push, 2.2 + 2.6 * this.random(2));
    velocity.y += 1.6 + 2.6 * this.random(3);
    spin.set(this.random(4) - 0.5, this.random(5) - 0.5, this.random(6) - 0.5).multiplyScalar(5 + 0.35 * velocity.length());
    chunk.moving = true;
    this.group.add(root);
  }

  /** 撞击溅出来的碎片。`x`/`z` 是撞在车身哪儿(车身坐标),`share` 是玻璃占几成。 */
  burst(car: Vehicle, x: number, z: number, strength: number, paint: Color, share: number): void {
    const count = Math.min(DEBRIS.perBurst, Math.floor(strength * DEBRIS.perImpact));
    for (let k = 0; k < count; k++) {
      this.n++;
      const i = this.next;
      this.next = (this.next + 1) % DEBRIS.chips;
      if (this.live[i] !== 1) this.flying++;
      this.live[i] = 1;
      this.chips.count = Math.max(this.chips.count, i + 1);
      spot
        .set(x + (this.random(1) - 0.5) * 0.7, -0.1 + 0.4 * this.random(2), z + (this.random(3) - 0.5) * 0.6)
        .applyQuaternion(car.orientation)
        .add(car.position);
      push.set(x, 0, z).applyQuaternion(car.orientation).normalize();
      const kick = strength * (0.1 + 0.25 * this.random(4));
      spot.toArray(this.at, i * 3);
      this.speed[i * 3] = car.velocity.x * (0.3 + 0.6 * this.random(5)) + push.x * kick + (this.random(6) - 0.5) * 5;
      this.speed[i * 3 + 1] = 0.8 + 4.5 * this.random(7) ** 2;
      this.speed[i * 3 + 2] = car.velocity.z * (0.3 + 0.6 * this.random(8)) + push.z * kick + (this.random(9) - 0.5) * 5;
      axis.set(this.random(10) - 0.5, this.random(11) - 0.5, this.random(12) - 0.5).normalize();
      axis.toArray(this.spin, i * 4);
      this.spin[i * 4 + 3] = this.random(13) * 6.28;
      const kind = this.random(14);
      const glass = kind < share;
      // 大块少、小碴多。
      this.scale[i] = glass ? 0.012 + 0.022 * this.random(15) : 0.014 + 0.085 * this.random(15) ** 4;
      if (glass) tint.setRGB(0.55, 0.62, 0.62);
      else if (kind < share + (1 - share) * 0.45) tint.copy(paint);
      else tint.setScalar(0.015 + 0.03 * this.random(16));
      this.chips.setColorAt(i, tint);
      this.place(i);
    }
    if (this.chips.instanceColor !== null) this.chips.instanceColor.needsUpdate = true;
    this.chips.instanceMatrix.needsUpdate = true;
  }

  update(dt: number): void {
    for (const chunk of this.chunks.values()) if (chunk.moving) this.tumble(chunk, dt);
    if (this.flying === 0) return;
    for (let i = 0; i < this.chips.count; i++) {
      if (this.live[i] !== 1) continue;
      const o = i * 3;
      let vy = (this.speed[o + 1] as number) - 9.81 * dt;
      push.fromArray(this.speed, o);
      spot.fromArray(this.at, o).addScaledVector(push, dt);
      const level = this.settle(spot, push, 0.05);
      this.speed[o] = push.x;
      this.speed[o + 2] = push.z;
      const { x, z } = spot;
      let y = (this.at[o + 1] as number) + vy * dt;
      let pace = Math.hypot(this.speed[o] as number, this.speed[o + 2] as number);
      const floor = level + (this.scale[i] as number) * 0.12;
      if (y < floor) {
        y = floor;
        vy = Math.abs(vy) * 0.32;
        this.speed[o] = (this.speed[o] as number) * 0.62;
        this.speed[o + 2] = (this.speed[o + 2] as number) * 0.62;
        pace *= 0.62;
        if (vy < 0.35 && pace < 0.6) {
          this.live[i] = 2;
          this.flying--;
        }
      }
      this.speed[o + 1] = vy;
      this.at[o] = x;
      this.at[o + 1] = y;
      this.at[o + 2] = z;
      this.spin[i * 4 + 3] = (this.spin[i * 4 + 3] as number) + (4 + pace) * dt;
      if (this.live[i] === 2) {
        // 停下来的碎片是平躺着的。
        this.spin[i * 4] = 0;
        this.spin[i * 4 + 1] = 1;
        this.spin[i * 4 + 2] = 0;
      }
      this.place(i);
    }
    this.chips.instanceMatrix.needsUpdate = true;
  }

  /** 掉在外面的零件,离 `eye` 近的在前。返回的数组下次还用,别留着。 */
  near(eye: Vector3): readonly (readonly [part: CarPart, root: Group])[] {
    this.out.length = 0;
    for (const entry of this.pieces) if (entry[1].parent !== null) this.out.push(entry);
    return this.out.sort((a, b) => a[1].position.distanceToSquared(eye) - b[1].position.distanceToSquared(eye));
  }

  /** 倒带:记下第 `step` 步掉在外面的零件。 */
  record(step: number): void {
    if (this.history === 0) return;
    const slot = step % this.history;
    for (const { root, velocity, spin, moving, path, stamps } of this.chunks.values()) {
      stamps[slot] = root.parent === null ? -1 : step;
      if (root.parent === null) continue;
      const o = slot * PATH;
      root.position.toArray(path, o);
      root.quaternion.toArray(path, o + 3);
      velocity.toArray(path, o + 7);
      spin.toArray(path, o + 10);
      path[o + 13] = moving ? 1 : 0;
    }
  }

  /** 倒带:零件飞回第 `step` 步的位置,那时还没掉的收走。 */
  load(step: number): void {
    const slot = step % this.history;
    for (const chunk of this.chunks.values()) {
      const { root, velocity, spin, path, stamps } = chunk;
      if (stamps[slot] !== step) {
        chunk.moving = false;
        root.removeFromParent();
        continue;
      }
      const o = slot * PATH;
      root.position.fromArray(path, o);
      root.quaternion.fromArray(path, o + 3);
      velocity.fromArray(path, o + 7);
      spin.fromArray(path, o + 10);
      chunk.moving = path[o + 13] === 1;
      this.group.add(root);
    }
  }

  /** 倒带:第 `step` 步之后的轨迹作废。 */
  cut(step: number): void {
    for (const { stamps } of this.chunks.values()) {
      for (let i = 0; i < stamps.length; i++) if ((stamps[i] as number) > step) stamps[i] = -1;
    }
  }

  /** 碎屑的数组被倒带直接改写之后重新摆好。 */
  refresh(): void {
    let count = 0;
    for (let i = 0; i < DEBRIS.chips; i++) {
      if (this.live[i] !== 0) {
        this.place(i);
        count = i + 1;
      } else if (i < this.chips.count) this.chips.setMatrixAt(i, matrix.makeScale(0, 0, 0));
    }
    this.chips.count = count;
    this.chips.instanceMatrix.needsUpdate = true;
  }

  /** 重开一局:赛道扫干净。 */
  clear(): void {
    for (const chunk of this.chunks.values()) {
      chunk.stamps.fill(-1);
      chunk.moving = false;
      chunk.root.removeFromParent();
    }
    this.live.fill(0);
    this.chips.count = 0;
    this.next = 0;
    this.flying = 0;
    this.n = 0;
  }

  private tumble(chunk: Chunk, dt: number): void {
    const { root, half, velocity, spin } = chunk;
    velocity.y -= 9.81 * dt;
    // 尾翼、前唇这种薄板飘得住一点。
    velocity.multiplyScalar(1 - 0.12 * dt);
    root.position.addScaledVector(velocity, dt);
    const floor = this.settle(root.position, velocity, 0.3);
    const rate = spin.length();
    if (rate > 1e-3) root.quaternion.premultiply(turn.setFromAxisAngle(axis.copy(spin).divideScalar(rate), rate * dt));
    // 这个姿态下最低点离中心多远。
    let reach = 0;
    for (let c = 0; c < 3; c++) {
      reach += Math.abs(face.setFromMatrixColumn(matrix.makeRotationFromQuaternion(root.quaternion), c).y) * half.getComponent(c);
    }
    if (root.position.y - reach > floor) return;
    root.position.y = floor + reach;
    if (velocity.y < 0) velocity.y *= -0.28;
    const grip = Math.exp(-dt * 2.4);
    velocity.x *= grip;
    velocity.z *= grip;
    spin.multiplyScalar(Math.exp(-dt * 7));
    // 往最薄的那一面躺平。
    const thin = half.x < half.y && half.x < half.z ? 0 : half.y < half.z ? 1 : 2;
    face.setFromMatrixColumn(matrix, thin);
    if (face.y < 0) face.negate();
    root.quaternion.premultiply(turn.setFromUnitVectors(face, up).slerp(identity, 1 - clamp(dt * 6, 0, 1)));
    if (Math.hypot(velocity.x, velocity.z) < 0.15 && face.y > 0.995) chunk.moving = false;
  }

  private place(i: number): void {
    turn.setFromAxisAngle(axis.fromArray(this.spin, i * 4), this.spin[i * 4 + 3] as number);
    matrix.compose(spot.fromArray(this.at, i * 3), turn, size.setScalar(this.scale[i] as number));
    this.chips.setMatrixAt(i, matrix);
  }

  /**
   * 返回脚下的地面高度;出了护墙就按回墙内、弹回来。撞墙时碎片正是朝着墙飞的,
   * 不拦就全穿到观众席那边去了。
   */
  private settle(at: Vector3, velocity: Vector3, margin: number): number {
    this.field.sample(at.x, at.z, ground);
    const { lateral, wallLeft, wallRight, tangentX, tangentZ, height } = ground;
    const over = lateral > wallRight - margin ? lateral - wallRight + margin : lateral < wallLeft + margin ? lateral - wallLeft - margin : 0;
    if (over !== 0 && Number.isFinite(over)) {
      // 赛道右侧方向 = (−tz, tx)。
      at.x += tangentZ * over;
      at.z -= tangentX * over;
      const outward = velocity.z * tangentX - velocity.x * tangentZ;
      if (outward * over > 0) {
        velocity.x += tangentZ * outward * 1.35;
        velocity.z -= tangentX * outward * 1.35;
      }
    }
    return height;
  }

  private random(k: number): number {
    let h = (Math.imul(this.n, 374761393) + Math.imul(k, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
}

const identity = new Quaternion();
