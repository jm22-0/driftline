import type { Quaternion, Vector3 } from 'three';
import { GHOST } from './tuning';
import type { Vehicle } from './vehicle';

/** 每一格存什么:位置 3、朝向 4、前轮转角 1。 */
const WIDTH = 8;

/**
 * 一圈跑过的轨迹:每 `GHOST.traceEvery` 步记一格位置和朝向,给幽灵照着走。
 *
 * 原来幽灵只存输入、靠重算还原。那要求起跑时的状态一模一样,可第二圈起是带着速度冲线的,
 * 一路上还有别的车的碰撞和尾流 —— 重算出来是另一条线,而且总是从静止起步。
 */
export class LapTrace {
  private readonly data: number[] = [];
  /** 录了几步。 */
  length = 0;

  record(vehicle: Vehicle): void {
    if (this.length % GHOST.traceEvery === 0) {
      const { position: p, orientation: q } = vehicle;
      this.data.push(p.x, p.y, p.z, q.x, q.y, q.z, q.w, vehicle.steerAngle);
    }
    this.length++;
  }

  /** 倒带:只留前 `length` 步。 */
  truncate(length: number): void {
    this.length = Math.min(this.length, length);
    this.data.length = Math.ceil(this.length / GHOST.traceEvery) * WIDTH;
  }

  clear(): void {
    this.length = 0;
    this.data.length = 0;
  }

  toArray(): Float32Array {
    return Float32Array.from(this.data);
  }
}

/** 轨迹在第 `step` 步(可以是小数)的位置和朝向。返回前轮转角;放完了返回 null。 */
export function readTrace(data: Float32Array, step: number, position: Vector3, orientation: Quaternion): number | null {
  const at = step / GHOST.traceEvery;
  const i = Math.floor(at);
  if (i < 0 || (i + 1) * WIDTH >= data.length) return null;
  const t = at - i;
  const a = i * WIDTH;
  const b = a + WIDTH;
  const v = (k: number): number => data[k] ?? 0;
  position.set(v(a) + (v(b) - v(a)) * t, v(a + 1) + (v(b + 1) - v(a + 1)) * t, v(a + 2) + (v(b + 2) - v(a + 2)) * t);
  // 相邻两格转不了多少,逐分量插再归一就够;q 和 -q 是同一个朝向,先翻到同一边。
  const dot = v(a + 3) * v(b + 3) + v(a + 4) * v(b + 4) + v(a + 5) * v(b + 5) + v(a + 6) * v(b + 6);
  const s = dot < 0 ? -t : t;
  orientation
    .set(
      v(a + 3) * (1 - t) + v(b + 3) * s,
      v(a + 4) * (1 - t) + v(b + 4) * s,
      v(a + 5) * (1 - t) + v(b + 5) * s,
      v(a + 6) * (1 - t) + v(b + 6) * s,
    )
    .normalize();
  return v(a + 7) + (v(b + 7) - v(a + 7)) * t;
}

/** 坏数据返回 null。 */
export function decodeTrace(base64: string): Float32Array | null {
  try {
    const binary = atob(base64);
    if (binary.length === 0 || binary.length % (WIDTH * 4) !== 0) return null;
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const data = new Float32Array(bytes.buffer);
    return data.every(Number.isFinite) ? data : null;
  } catch {
    return null;
  }
}
