import { DynamicDrawUsage, type InstancedMesh, Matrix4, Quaternion, Vector3 } from 'three';
import { clamp } from '../core/mathx';
import type { Course } from '../game/course';
import { createGroundHit } from '../game/groundQuery';
import { CAR, TIRE_MOTION } from '../game/tuning';
import type { Vehicle } from '../game/vehicle';
import { STACK, TIRE_HEIGHT, TIRE_OUTER, planStacks, restPose, scatter } from './tireWalls';

/*
 * 撞得动的轮胎墙。车陷进去的地方胎往护墙那边挤、一层层歪掉,撞得狠时上面几条飞出来。
 *
 * 只管画面:车受的力在 `Vehicle.resolveWall()`,那边只认墙面和 `tireDepth`,不认哪一条胎。所以飞到
 * 路上的胎车碰到了会被踢开,但车没有感觉。
 *
 * 没动过的胎一律不算,每步只走醒着的那几十条。
 */

const REST = 0;
/** 还在墙里,被车顶着或者正在慢慢回弹。 */
const SHOVED = 1;
/** 离开了墙,在飞、在滚。 */
const FREE = 2;
/** 离开了墙,停住了。 */
const LYING = 3;

/** 每条胎的状态:位置 3、速度 3、朝向 4、自转 3、回弹到哪儿 2、哪种状态 1。 */
const FIELDS = 16;
const MODE = 15;
/** 倒带的账本一格:第几步、哪条胎、改之前的状态。 */
const ENTRY = FIELDS + 2;

const hit = createGroundHit();
const position = new Vector3();
const rotation = new Quaternion();
const turn = new Quaternion();
const axis = new Vector3();
const face = new Vector3();
const up = new Vector3(0, 1, 0);
const one = new Vector3(1, 1, 1);
const matrix = new Matrix4();

export class LooseTires {
  private readonly stacks;
  private readonly ground: Float32Array;
  private readonly state: Float32Array;
  /** 第 `row` 行的第一摞是第几摞,多一格收尾。 */
  private readonly rows: Int32Array;
  private readonly awake = new Set<number>();
  private readonly strewn = new Set<number>();
  private readonly touched = new Set<number>();
  private readonly ledger: Float32Array;
  private written = 0;
  private erased = 0;
  private step = 0;

  /** @param rewindable 要不要记账,倒带用。 */
  constructor(private readonly mesh: InstancedMesh, private readonly course: Course, rewindable = false) {
    this.stacks = planStacks(course);
    this.ground = Float32Array.from(this.stacks, ({ x, z }) => course.groundHeightAt(x, z));
    this.state = new Float32Array(this.stacks.length * STACK * FIELDS);
    const count = course.layout.samples.length;
    this.rows = new Int32Array(count + 1);
    for (const { row } of this.stacks) this.rows[row + 1] = (this.rows[row + 1] as number) + 1;
    for (let i = 0; i < count; i++) this.rows[i + 1] = (this.rows[i + 1] as number) + (this.rows[i] as number);
    this.ledger = new Float32Array(rewindable ? TIRE_MOTION.ledger * ENTRY : 0);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.clear();
  }

  /** 动过、还没停的有几条。 */
  get moving(): number {
    return this.awake.size;
  }

  update(cars: readonly Vehicle[], dt: number): void {
    this.touched.clear();
    for (const car of cars) {
      if (car.tireDepth > 0) this.shove(car);
      if (this.strewn.size > 0) this.kick(car);
    }
    if (this.awake.size === 0) return;
    for (const i of this.awake) {
      const o = i * FIELDS;
      if (this.state[o + MODE] === FREE) this.fly(i, dt);
      else if (!this.touched.has(i)) this.relax(i, dt);
      this.place(i);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** 车占着的地方,胎往护墙那边让。 */
  private shove(car: Vehicle): void {
    const { samples, totalLength } = this.course.layout;
    const count = samples.length;
    const middle = Math.floor((car.arc / totalLength) * count);
    const sin = Math.sin(car.yaw);
    const cos = Math.cos(car.yaw);
    const reach = TIRE_OUTER * 0.85;
    const s = this.state;
    const blow = car.wallNormalSpeed;
    for (let r = -TIRE_MOTION.rows; r <= TIRE_MOTION.rows; r++) {
      const row = (((middle + r) % count) + count) % count;
      const end = this.rows[row + 1] as number;
      for (let k = this.rows[row] as number; k < end; k++) {
        const stack = this.stacks[k];
        if (stack === undefined) continue;
        for (let layer = 0; layer < STACK; layer++) {
          const i = k * STACK + layer;
          const o = i * FIELDS;
          if ((s[o + MODE] as number) >= FREE) continue;
          const dx = (s[o] as number) - car.position.x;
          const dz = (s[o + 2] as number) - car.position.z;
          // 车身坐标:前 (sin, cos),左 (cos, -sin)。
          const ahead = dx * sin + dz * cos;
          const aside = dx * cos - dz * sin;
          const long = CAR.bodyLength / 2 + reach;
          const wide = CAR.bodyWidth / 2 + reach;
          if (Math.abs(ahead) >= long || Math.abs(aside) >= wide) continue;
          const na = stack.nx * sin + stack.nz * cos;
          const ns = stack.nx * cos - stack.nz * sin;
          // 沿着朝墙的方向走多远才出车身。
          const outAhead = Math.abs(na) < 1e-3 ? Infinity : (Math.sign(na) * long - ahead) / na;
          const outAside = Math.abs(ns) < 1e-3 ? Infinity : (Math.sign(ns) * wide - aside) / ns;
          const already = ((s[o] as number) - stack.x) * stack.nx + ((s[o + 2] as number) - stack.z) * stack.nz;
          const room = Math.max(0, stack.inset - TIRE_MOTION.squeezed - already);
          // 最底下那条蹭着地,挪得少;越往上越跟着车走,一摞就歪了。
          const go = Math.min(outAhead, outAside, room) * (layer === 0 ? 0.8 : 1);
          this.wake(i);
          this.touched.add(i);
          // 挤的时候往两边让一点,胎和胎叠起来。
          const spill = (scatter(i, 7) - 0.5) * 0.5 * go;
          s[o] = (s[o] as number) + stack.nx * go - stack.nz * spill;
          s[o + 2] = (s[o + 2] as number) + stack.nz * go + stack.nx * spill;
          const shift = Math.hypot((s[o] as number) - stack.x, (s[o + 2] as number) - stack.z);
          s[o + 1] = (this.ground[k] as number) + (layer + 0.5) * TIRE_HEIGHT + Math.min(0.12, shift * 0.16) * (layer / 2);
          this.lean(i, stack.nx, stack.nz, shift);
          s[o + 13] = stack.x + ((s[o] as number) - stack.x) * TIRE_MOTION.stays;
          s[o + 14] = stack.z + ((s[o + 2] as number) - stack.z) * TIRE_MOTION.stays;
          if (blow > TIRE_MOTION.throwFrom && layer >= STACK - (blow > TIRE_MOTION.throwFrom * 2 ? 2 : 1) && scatter(i, 8) < 0.75) {
            this.launch(i, car, stack.nx, stack.nz, blow);
          }
        }
      }
    }
  }

  /** 从墙顶飞出去:往上、往赛道这边、顺着车走的方向。 */
  private launch(i: number, car: Vehicle, nx: number, nz: number, blow: number): void {
    const s = this.state;
    const o = i * FIELDS;
    const back = Math.min(4.5, 0.8 + blow * 0.12 * (0.5 + scatter(i, 9)));
    s[o + 3] = car.velocity.x * 0.35 - nx * back;
    s[o + 4] = Math.min(6, 1.5 + blow * 0.14 * (0.6 + 0.8 * scatter(i, 10)));
    s[o + 5] = car.velocity.z * 0.35 - nz * back;
    const spin = 2 + blow * 0.25;
    s[o + 10] = (scatter(i, 11) - 0.5) * 2 * spin;
    s[o + 11] = (scatter(i, 12) - 0.5) * 2 * spin;
    s[o + 12] = (scatter(i, 13) - 0.5) * 2 * spin;
    s[o + MODE] = FREE;
    this.strewn.add(i);
  }

  /** 躺在路上的胎,车碰到就踢开。 */
  private kick(car: Vehicle): void {
    const s = this.state;
    const sin = Math.sin(car.yaw);
    const cos = Math.cos(car.yaw);
    const speed = Math.hypot(car.velocity.x, car.velocity.z);
    if (speed < 1) return;
    for (const i of this.strewn) {
      const o = i * FIELDS;
      const dx = (s[o] as number) - car.position.x;
      const dz = (s[o + 2] as number) - car.position.z;
      if ((s[o + 1] as number) - car.position.y > 0.7) continue;
      const ahead = dx * sin + dz * cos;
      const aside = dx * cos - dz * sin;
      if (Math.abs(ahead) > CAR.bodyLength / 2 + 0.2 || Math.abs(aside) > CAR.bodyWidth / 2 + 0.2) continue;
      // 还在跟着车走、比车快的不再踢。
      if ((s[o + 3] as number) * car.velocity.x + (s[o + 5] as number) * car.velocity.z > speed * speed * 0.9) continue;
      this.wake(i);
      const side = Math.sign(aside) || 1;
      const out = (0.15 + 0.2 * scatter(i, 14)) * speed;
      s[o + 3] = car.velocity.x * 1.1 + cos * side * out;
      s[o + 4] = Math.min(5, 0.8 + speed * 0.1);
      s[o + 5] = car.velocity.z * 1.1 - sin * side * out;
      s[o + 10] = cos * speed * 0.5;
      s[o + 11] = side * speed * 0.2;
      s[o + 12] = -sin * speed * 0.5;
      s[o + MODE] = FREE;
    }
  }

  /** 车走了,胎慢慢鼓回来一截,回不到原位。 */
  private relax(i: number, dt: number): void {
    const s = this.state;
    const o = i * FIELDS;
    const stack = this.stacks[Math.floor(i / STACK)];
    if (stack === undefined) return;
    this.note(i);
    const share = 1 - Math.exp(-dt * TIRE_MOTION.recover);
    const gx = (s[o + 13] as number) - (s[o] as number);
    const gz = (s[o + 14] as number) - (s[o + 2] as number);
    s[o] = (s[o] as number) + gx * share;
    s[o + 2] = (s[o + 2] as number) + gz * share;
    this.lean(i, stack.nx, stack.nz, Math.hypot((s[o] as number) - stack.x, (s[o + 2] as number) - stack.z));
    if (Math.hypot(gx, gz) < 0.004) this.awake.delete(i);
  }

  private fly(i: number, dt: number): void {
    const s = this.state;
    const o = i * FIELDS;
    this.note(i);
    let vx = s[o + 3] as number;
    let vy = (s[o + 4] as number) - 9.81 * dt;
    let vz = s[o + 5] as number;
    let x = (s[o] as number) + vx * dt;
    let z = (s[o + 2] as number) + vz * dt;
    this.course.sample(x, z, hit);
    const { lateral, tangentX, tangentZ } = hit;
    // 护墙是混凝土那一道,不是胎面。
    const limit = (Number.isFinite(lateral) ? this.course.edgeAt(hit.segment, lateral) : 0) - TIRE_OUTER * 0.7;
    const over = hit.inPit ? 0 : lateral - clamp(lateral, -limit, limit);
    if (over !== 0 && Number.isFinite(over)) {
      x += tangentZ * over;
      z -= tangentX * over;
      const outward = vz * tangentX - vx * tangentZ;
      if (outward * over > 0) {
        vx += tangentZ * outward * 1.45;
        vz -= tangentX * outward * 1.45;
      }
    }
    axis.set(s[o + 10] as number, s[o + 11] as number, s[o + 12] as number);
    const rate = axis.length();
    rotation.fromArray(s, o + 6);
    if (rate > 1e-3) rotation.premultiply(turn.setFromAxisAngle(axis.divideScalar(rate), rate * dt));
    face.copy(up).applyQuaternion(rotation);
    const flat = Math.abs(face.y);
    // 胎是个扁圆柱:躺着时最低点在半个厚度,立着时在半径。
    const low = (TIRE_HEIGHT / 2) * flat + TIRE_OUTER * Math.sqrt(Math.max(0, 1 - flat * flat));
    let y = (s[o + 1] as number) + vy * dt;
    if (y - low < hit.height) {
      y = hit.height + low;
      // 橡胶弹得高,但一圈胎里是空的,几下就没劲了。
      const bounce = vy < -0.6 ? -vy * 0.45 : 0;
      const grip = Math.exp(-dt * (flat > 0.8 ? 5 : 1.4));
      vy = bounce;
      vx *= grip;
      vz *= grip;
      const calm = Math.exp(-dt * 4);
      for (let k = 10; k < 13; k++) s[o + k] = (s[o + k] as number) * calm;
      if (face.y < 0) face.negate();
      rotation.premultiply(turn.setFromUnitVectors(face, up).slerp(still, 1 - clamp(dt * 3.5, 0, 1)));
      if (bounce === 0 && flat > 0.995 && Math.hypot(vx, vz) < 0.12) {
        s[o + MODE] = LYING;
        this.awake.delete(i);
      }
    }
    s[o] = x;
    s[o + 1] = y;
    s[o + 2] = z;
    s[o + 3] = vx;
    s[o + 4] = vy;
    s[o + 5] = vz;
    rotation.normalize().toArray(s, o + 6);
  }

  /** 被挤开多少就歪多少,每条歪得不一样。 */
  private lean(i: number, nx: number, nz: number, shift: number): void {
    const stack = this.stacks[Math.floor(i / STACK)];
    if (stack === undefined) return;
    restPose(stack, i, 0, position, rotation);
    const layer = i % STACK;
    const angle = layer === 0 ? 0 : Math.min(0.45, shift * (0.25 + 0.5 * scatter(i, 6)));
    const skew = (scatter(i, 4) - 0.5) * 1.6;
    // 朝护墙翻:绕着和墙平行的轴。
    axis.set(nz + nx * skew, 0, -nx + nz * skew).normalize();
    rotation.premultiply(turn.setFromAxisAngle(axis, angle)).toArray(this.state, i * FIELDS + 6);
  }

  private wake(i: number): void {
    this.note(i);
    this.awake.add(i);
    const at = i * FIELDS + MODE;
    if (this.state[at] === REST) this.state[at] = SHOVED;
  }

  /** 改之前先记账。 */
  private note(i: number): void {
    if (this.ledger.length === 0) return;
    const o = (this.written % TIRE_MOTION.ledger) * ENTRY;
    this.ledger[o] = this.step;
    this.ledger[o + 1] = i;
    this.ledger.set(this.state.subarray(i * FIELDS, (i + 1) * FIELDS), o + 2);
    this.written++;
    this.erased = Math.max(this.erased, this.written - TIRE_MOTION.ledger);
  }

  /** 倒带:录到第 `step` 步了。 */
  record(step: number): void {
    this.step = step + 1;
  }

  /** 倒带:照着账本往回改,退到第 `step` 步。只会越退越早。 */
  load(step: number): void {
    let changed = false;
    while (this.written > this.erased) {
      const o = ((this.written - 1) % TIRE_MOTION.ledger) * ENTRY;
      if ((this.ledger[o] as number) <= step) break;
      const i = this.ledger[o + 1] as number;
      this.state.set(this.ledger.subarray(o + 2, o + ENTRY), i * FIELDS);
      this.written--;
      this.sort(i);
      this.place(i);
      changed = true;
    }
    if (changed) this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** 状态被改回去之后,重新归到醒着的 / 散在外面的那两堆里。 */
  private sort(i: number): void {
    const mode = this.state[i * FIELDS + MODE] as number;
    if (mode === SHOVED || mode === FREE) this.awake.add(i);
    else this.awake.delete(i);
    if (mode >= FREE) this.strewn.add(i);
    else this.strewn.delete(i);
  }

  /** 重开一局:重新码好。 */
  clear(): void {
    this.awake.clear();
    this.strewn.clear();
    this.written = 0;
    this.erased = 0;
    this.step = 0;
    this.stacks.forEach((stack, k) => {
      for (let i = k * STACK; i < (k + 1) * STACK; i++) {
        const o = i * FIELDS;
        restPose(stack, i, this.ground[k] as number, position, rotation);
        this.state.fill(0, o, o + FIELDS);
        position.toArray(this.state, o);
        rotation.toArray(this.state, o + 6);
        this.state[o + 13] = stack.x;
        this.state[o + 14] = stack.z;
        this.place(i);
      }
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  private place(i: number): void {
    const o = i * FIELDS;
    position.fromArray(this.state, o);
    rotation.fromArray(this.state, o + 6);
    this.mesh.setMatrixAt(i, matrix.compose(position, rotation, one));
  }
}

const still = new Quaternion();
