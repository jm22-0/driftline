import { CAR, CAR_HIT } from './tuning';

/*
 * 车碰车。不用引擎的接触:那边两个盒子是硬的,80 km/h 对撞的 25 m/s 在 1/60 秒里就没了,像两块
 * 砖头;尖角对尖角的法线还会一步一变。这里当成两块会压溃的钣金:陷进去多深就顶多大的力,一次撞击
 * 摊在几步到十来步里,压溃之后几乎不往回弹。
 *
 * 只看俯视的轮廓。没有跨步的记忆,所以倒带不用管它。
 */

/** 一辆车这一步的样子和挨撞的结果。`x…wz` 每步从刚体读,`d…` 是算出来要加给刚体的。 */
export interface Hull {
  /** 质量和三个轴的惯量;带队的安全车推不动,质量是 Infinity。 */
  mass: number;
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  vx: number;
  vy: number;
  vz: number;
  wy: number;
  /** 俯视的轮廓:朝向(单位向量)、半长、半宽。 */
  fx: number;
  fz: number;
  halfLength: number;
  halfWidth: number;
  /** 这一步合起来的冲量,和它作用在哪(多处碰到时按大小平均)。 */
  jx: number;
  jz: number;
  /** 绕竖轴的冲量矩。 */
  spin: number;
  /** 顶在质心以下多少(米,按冲量加权的和)。 */
  low: number;
  /** 正在碰着的那一下,折算成「速度会变多少」(m/s),和它从哪个方向来(世界系,没归一化)。 */
  hit: number;
  fromX: number;
  fromZ: number;
}

export function createHull(): Hull {
  return {
    mass: Infinity,
    x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, vx: 0, vy: 0, vz: 0, wy: 0,
    fx: 0, fz: 1, halfLength: CAR.bodyLength / 2, halfWidth: CAR.bodyWidth / 2,
    jx: 0, jz: 0, spin: 0, low: 0, hit: 0, fromX: 0, fromZ: 0,
  };
}

/** 从姿态算俯视轮廓:翻着、侧着的车影子不一样大。 */
export function outline(h: Hull): void {
  const { qx, qy, qz, qw } = h;
  const forwardX = 2 * (qx * qz + qw * qy);
  const forwardZ = 1 - 2 * (qx * qx + qy * qy);
  const upX = 2 * (qx * qy - qw * qz);
  const upZ = 2 * (qy * qz + qw * qx);
  const leftX = 1 - 2 * (qy * qy + qz * qz);
  const leftZ = 2 * (qx * qz - qw * qy);
  const flat = Math.hypot(forwardX, forwardZ);
  if (flat > 0.1) {
    h.fx = forwardX / flat;
    h.fz = forwardZ / flat;
  }
  const { fx, fz } = h;
  const long = CAR.bodyLength / 2;
  const wide = CAR.bodyWidth / 2;
  const tall = CAR.bodyHeight / 2;
  // 正着的时候恰好是车长车宽:颠一下、点个头不该让轮廓变大。
  const lying = 1 - Math.min(1, Math.abs(1 - 2 * (qx * qx + qz * qz)) / 0.9);
  h.halfLength = long * flat + tall * lying * Math.abs(upX * fx + upZ * fz);
  h.halfWidth = wide * Math.abs(leftX * fz - leftZ * fx) + tall * lying * Math.abs(upX * fz - upZ * fx);
}

/** 一处接触:法线从 a 指向 b。 */
export interface Touch {
  depth: number;
  nx: number;
  nz: number;
  /** 顶在哪(世界坐标)。 */
  x: number;
  z: number;
}

const poly = new Float64Array(32);
const next = new Float64Array(32);

/** 两块轮廓碰到没有。写进 `out`,没碰到返回 false。 */
export function touch(a: Hull, b: Hull, out: Touch): boolean {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  let least = Infinity;
  let nx = 0;
  let nz = 0;
  for (let k = 0; k < 4; k++) {
    const owner = k < 2 ? a : b;
    const ax = k % 2 === 0 ? owner.fx : owner.fz;
    const az = k % 2 === 0 ? owner.fz : -owner.fx;
    const apart = dx * ax + dz * az;
    const depth = reach(a, ax, az) + reach(b, ax, az) - Math.abs(apart);
    if (depth <= 0) return false;
    least = Math.min(least, depth);
    // 陷得浅的那一面说了算,角碰角时两面差不多深,法线就落在中间:蹭到角是滑开,不是撞停。
    const weight = 1 / (depth * depth + 1e-6);
    const side = apart < 0 ? -weight : weight;
    nx += ax * side;
    nz += az * side;
  }
  const length = Math.hypot(nx, nz) || 1;
  out.nx = nx / length;
  out.nz = nz / length;
  out.depth = least;
  overlapCentre(a, b, out);
  return true;
}

function reach(h: Hull, ax: number, az: number): number {
  return h.halfLength * Math.abs(h.fx * ax + h.fz * az) + h.halfWidth * Math.abs(h.fz * ax - h.fx * az);
}

/** 两块矩形重叠部分的形心:正面顶上是那一面的中间,角碰上是那个角。 */
function overlapCentre(a: Hull, b: Hull, out: Touch): void {
  let n = 4;
  for (let i = 0; i < 4; i++) {
    const l = i === 0 || i === 3 ? a.halfLength : -a.halfLength;
    const w = i < 2 ? a.halfWidth : -a.halfWidth;
    poly[i * 2] = a.x + a.fx * l + a.fz * w - b.x;
    poly[i * 2 + 1] = a.z + a.fz * l - a.fx * w - b.z;
  }
  for (let side = 0; side < 4; side++) {
    const ax = side < 2 ? b.fx : b.fz;
    const az = side < 2 ? b.fz : -b.fx;
    const sign = side % 2 === 0 ? 1 : -1;
    const limit = side < 2 ? b.halfLength : b.halfWidth;
    let m = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const px = poly[i * 2] as number;
      const pz = poly[i * 2 + 1] as number;
      const qx = poly[j * 2] as number;
      const qz = poly[j * 2 + 1] as number;
      const p = limit - sign * (px * ax + pz * az);
      const q = limit - sign * (qx * ax + qz * az);
      if (p >= 0) {
        next[m * 2] = px;
        next[m * 2 + 1] = pz;
        m++;
      }
      if (p >= 0 !== q >= 0) {
        const t = p / (p - q);
        next[m * 2] = px + (qx - px) * t;
        next[m * 2 + 1] = pz + (qz - pz) * t;
        m++;
      }
    }
    n = m;
    for (let i = 0; i < n * 2; i++) poly[i] = next[i] as number;
  }
  let area = 0;
  let cx = 0;
  let cz = 0;
  const ox = poly[0] as number;
  const oz = poly[1] as number;
  for (let i = 1; i + 1 < n; i++) {
    const px = (poly[i * 2] as number) - ox;
    const pz = (poly[i * 2 + 1] as number) - oz;
    const qx = (poly[i * 2 + 2] as number) - ox;
    const qz = (poly[i * 2 + 3] as number) - oz;
    const part = px * qz - pz * qx;
    area += part;
    cx += part * (px + qx);
    cz += part * (pz + qz);
  }
  if (n < 3 || Math.abs(area) < 1e-9) {
    out.x = n > 0 ? b.x + ox : (a.x + b.x) / 2;
    out.z = n > 0 ? b.z + oz : (a.z + b.z) / 2;
    return;
  }
  out.x = b.x + ox + cx / (3 * area);
  out.z = b.z + oz + cz / (3 * area);
}

const contact: Touch = { depth: 0, nx: 0, nz: 1, x: 0, z: 0 };

/** 每一对车算一遍,冲量累在各自的 `Hull` 上。 */
export function collide(hulls: readonly Hull[], dt: number): void {
  for (const h of hulls) {
    h.jx = 0;
    h.jz = 0;
    h.spin = 0;
    h.low = 0;
    h.hit = 0;
    h.fromX = 0;
    h.fromZ = 0;
  }
  const far = CAR.bodyLength + CAR.bodyWidth;
  for (let i = 0; i < hulls.length; i++) {
    for (let j = i + 1; j < hulls.length; j++) {
      const a = hulls[i] as Hull;
      const b = hulls[j] as Hull;
      if (a.mass === Infinity && b.mass === Infinity) continue;
      if (Math.abs(a.x - b.x) > far || Math.abs(a.z - b.z) > far || Math.abs(a.y - b.y) > CAR.bodyHeight) continue;
      if (touch(a, b, contact)) press(a, b, contact, dt);
    }
  }
}

function press(a: Hull, b: Hull, at: Touch, dt: number): void {
  const H = CAR_HIT;
  const { nx, nz, depth } = at;
  const ma = 1 / a.mass;
  const mb = 1 / b.mass;
  const inertia = (CAR.bodyWidth ** 2 + CAR.bodyLength ** 2) / 12;
  // 钣金压溃之后受力中心往车身中间挪,和撞墙同一条道理(`WALL_HIT.spreadSpeed`)。
  const closing = (a.vx - b.vx) * nx + (a.vz - b.vz) * nz;
  const spread = 1 / (1 + Math.max(0, closing) / H.spreadSpeed);
  const tx = nz;
  const tz = -nx;
  const rax = at.x - a.x;
  const raz = at.z - a.z;
  const rbx = at.x - b.x;
  const rbz = at.z - b.z;
  // 绕 Y 转:点 r 的速度是 v + ω(r_z, −r_x)。
  const an = (raz * nx - rax * nz) * spread;
  const bn = (rbz * nx - rbx * nz) * spread;
  const at_ = raz * tx - rax * tz;
  const bt = rbz * tx - rbx * tz;
  const into = closing + a.wy * an - b.wy * bn;
  const inverse = ma + mb + (an * an * ma + bn * bn * mb) / inertia;

  // 正在压:越深越硬,再加一份和速度成正比的(钣金吃掉的)。压完往外推得很慢。
  const leave = Math.min(H.reboundMax, H.rebound * depth);
  if (into > -leave) {
    const force = H.stiffness * depth * (1 + depth / H.packed) + H.damping * Math.max(0, into);
    const push = Math.min((into + leave) / inverse, force * dt);
    // 摩擦:最多把接触处的滑动刹停。擦得越快越滑,不会一碰就咬住打转。
    const sliding = (a.vx - b.vx) * tx + (a.vz - b.vz) * tz + a.wy * at_ - b.wy * bt;
    const stop = Math.abs(sliding) / (ma + mb + (at_ * at_ * ma + bt * bt * mb) / inertia);
    const grip = H.friction / (1 + Math.abs(sliding) / H.slideSpeed);
    const drag = -Math.sign(sliding) * Math.min(grip * push, stop);
    const jx = -push * nx + drag * tx;
    const jz = -push * nz + drag * tz;
    a.jx += jx;
    a.jz += jz;
    b.jx -= jx;
    b.jz -= jz;
    a.spin += -push * an + drag * at_;
    b.spin -= -push * bn + drag * bt;
    // 陷得越深,前车头越往下钻,顶得就越低。
    const low = H.low + H.lowPerDepth * Math.min(1, depth);
    a.low += low * push;
    b.low += low * push;
  }

  const hit = (Math.max(0, into) * (1 + CAR.collisionRestitution)) / (inverse * Math.min(a.mass, b.mass));
  if (hit > a.hit) {
    a.hit = hit;
    a.fromX = nx;
    a.fromZ = nz;
  }
  if (hit > b.hit) {
    b.hit = hit;
    b.fromX = -nx;
    b.fromZ = -nz;
  }
}
