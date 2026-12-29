import { type BufferGeometry, Mesh, type Object3D } from 'three';
import { clamp, lerp, smoothstep } from '../core/mathx';
import type { Course } from '../game/course';
import { createGroundHit } from '../game/groundQuery';
import { RAIL } from '../game/tuning';
import type { Vehicle } from '../game/vehicle';
import { type Foot, type RailRun, steelChunk } from './barriers';

/*
 * 撞弯的钢护栏。车撞上去的地方往外鼓出去一段,立柱跟着往后倒,弯了就一直弯着,到重开一局。
 *
 * 只管画面:车陷进去多深在 `Vehicle.resolveWall()`,这里照着 `railGive` 弯。护栏对车来说还是原来
 * 那条线,后来的车不会掉进前面撞出来的坑里。
 */

interface Dent {
  readonly side: -1 | 1;
  /** 中心的弧长、最深多少、最深那一段的半长(米)。 */
  readonly at: number;
  readonly depth: number;
  readonly half: number;
  /** 哪一步撞的,倒带用。 */
  readonly step: number;
}

interface Rail extends RailRun {
  readonly mesh: Mesh;
  readonly whole: BufferGeometry;
}

/** 立柱间隔(米),同 `barriers.ts`。 */
const POSTS = 2;
const hit = createGroundHit();

export class BentRails {
  private readonly rails: Rail[] = [];
  private dents: Dent[] = [];
  private step = 0;
  private readonly around: number;

  constructor(group: Object3D, private readonly course: Course) {
    this.around = course.layout.totalLength;
    for (const mesh of group.children) {
      const run = mesh.userData['run'] as RailRun | undefined;
      if (mesh instanceof Mesh && run !== undefined) this.rails.push({ ...run, mesh, whole: mesh.geometry as BufferGeometry });
    }
  }

  /** 弯了几处。 */
  get count(): number {
    return this.dents.length;
  }

  update(cars: readonly Vehicle[]): void {
    for (const car of cars) if (car.railGive > 0) this.hit(car);
  }

  private hit(car: Vehicle): void {
    this.course.sample(car.position.x, car.position.z, hit);
    const sin = Math.sin(car.yaw);
    const cos = Math.cos(car.yaw);
    const x = sin * car.wallAtForward + cos * car.wallAtLeft;
    const z = cos * car.wallAtForward - sin * car.wallAtLeft;
    const end = car.wallFromForward ** 2;
    const dent: Dent = {
      side: hit.lateral > 0 ? 1 : -1,
      at: hit.arc + x * hit.tangentX + z * hit.tangentZ,
      depth: car.railGive * lerp(RAIL.dentSide, RAIL.dentEnd, end),
      half: lerp(RAIL.halfSide, RAIL.halfEnd, end),
      step: this.step,
    };
    // 已经弯得更深的地方再蹭一下看不出来,不用重做。
    if (this.depthAt(dent.side, dent.at) >= dent.depth * 0.95) return;
    this.dents.push(dent);
    const forgotten = this.dents.length > RAIL.dents ? this.dents.shift() : undefined;
    this.rebuild(forgotten === undefined ? [dent] : [dent, forgotten]);
  }

  /** 到弯折中心的距离;绕过起跑线也算得对。 */
  private away(dent: Dent, arc: number): number {
    const d = Math.abs(arc - dent.at) % this.around;
    return Math.min(d, this.around - d);
  }

  private depthAt(side: -1 | 1, arc: number): number {
    let most = 0;
    for (const dent of this.dents) {
      if (dent.side !== side) continue;
      const d = this.away(dent, arc);
      if (d < dent.half + RAIL.taper) most = Math.max(most, dent.depth * (1 - 0.12 * Math.min(1, d / dent.half) ** 2) * (1 - smoothstep(dent.half, dent.half + RAIL.taper, d)));
    }
    if (most === 0) return 0;
    const post = Math.abs(arc / POSTS - Math.round(arc / POSTS)) * POSTS;
    return most * (1 - RAIL.held * Math.exp(-((post / 0.35) ** 2)));
  }

  private touches(rail: Rail, dent: Dent): boolean {
    const from = (rail.feet[0] as Foot).arc;
    const to = (rail.feet[rail.feet.length - 1] as Foot).arc;
    const reach = dent.half + RAIL.taper;
    return rail.side === dent.side && (this.away(dent, clamp(dent.at, from, to)) < reach || this.away(dent, from) < reach || this.away(dent, to) < reach);
  }

  /** 把这几处碰到的护栏重做一遍。 */
  private rebuild(changed: readonly Dent[]): void {
    for (const rail of this.rails) {
      if (!changed.some((dent) => this.touches(rail, dent))) continue;
      this.restore(rail);
      const mine = this.dents.filter((dent) => this.touches(rail, dent));
      if (mine.length === 0) continue;
      rail.mesh.geometry = steelChunk(this.refine(rail.feet, mine), rail.side, (arc) => this.depthAt(rail.side, arc));
    }
  }

  private restore(rail: Rail): void {
    if (rail.mesh.geometry !== rail.whole) rail.mesh.geometry.dispose();
    rail.mesh.geometry = rail.whole;
  }

  /** 弯折的那几段切细。 */
  private refine(feet: readonly Foot[], dents: readonly Dent[]): Foot[] {
    const out: Foot[] = [];
    feet.forEach((a, i) => {
      out.push(a);
      const b = feet[i + 1];
      if (b === undefined) return;
      const length = b.arc - a.arc;
      const middle = a.arc + length / 2;
      if (!dents.some((dent) => this.away(dent, middle) < dent.half + RAIL.taper + length / 2)) return;
      const pieces = Math.ceil(length / RAIL.step);
      for (let k = 1; k < pieces; k++) {
        const t = k / pieces;
        const outX = lerp(a.outX, b.outX, t);
        const outZ = lerp(a.outZ, b.outZ, t);
        out.push({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t), outX, outZ, arc: a.arc + length * t });
      }
    });
    return out;
  }

  /** 倒带:录到第 `step` 步了。 */
  record(step: number): void {
    this.step = step + 1;
  }

  /** 倒带:第 `step` 步之后撞的都没发生过。 */
  load(step: number): void {
    const undone = this.dents.filter((dent) => dent.step > step);
    if (undone.length === 0) return;
    this.dents = this.dents.filter((dent) => dent.step <= step);
    this.rebuild(undone);
  }

  /** 重开一局:换新的。 */
  clear(): void {
    this.dents = [];
    this.step = 0;
    for (const rail of this.rails) this.restore(rail);
  }
}
