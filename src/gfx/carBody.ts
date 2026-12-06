import { BufferAttribute, BufferGeometry, Color, LatheGeometry, Vector2 } from 'three';
import { CAR } from '../game/tuning';

/*
 * 车身造型(程序化,替代原先的 glTF 车模)。
 *
 * 思路和真车油泥模型一样:**先定几条特征线,再让面从线上长出来**。
 *
 *   - 侧视:底线(含轮拱开口)、腰线 / 翼子板顶线、中线(机盖 → 风挡 → 车顶 → 尾)。
 *   - 俯视:每个 Z 站位的最大半宽。
 *   - 截面:用这几条线在当前站位的值,拼出一条半截面控制折线,再用 Catmull-Rom
 *     细分成平滑曲线;左右镜像成一圈。
 *
 * 所有站位共用同一套截面拓扑(同样多的点),所以整个车壳是**一张规则网格**:
 * 法线天然连续,面朝向由网格方向决定,不用逐面判断。
 *
 * 不同材质(车漆 / 黑色饰件 / 灯)不是另造零件,而是**同一张网格按面分组**
 * (`BufferGeometry.addGroup`)。分组边界落在网格线上,所以边缘是干净的,
 * 而且饰件和车漆之间没有缝 —— 外挂零件那种「贴上去」的感觉正是原来那版
 * 像玩具的主要原因之一。
 *
 * 局部坐标:+Z 车头,+X 车左,y = 0 是悬挂安装点,地面在 y = −suspensionRest。
 * 尺寸只借轻量中置跑车那一档的比例,不复制任何具体车型的造型特征或标识。
 */

/** 地面高度(车身局部坐标)。 */
export const GROUND_Y = -CAR.suspensionRest;
/** 静止时的轮心高度。 */
/**
 * 画出来的轮胎半径,**比物理的 `CAR.wheelRadius`(0.34)小**。
 *
 * 0.68 m 的轮胎直径配 1.15 m 的车高,轮子占了车高的六成 —— 这正是玩具车
 * (Hot Wheels 一类)的比例:轮子夸大。参照车 A110 的轮胎是 205/40R18 前、
 * 235/40R18 后,直径约 0.62–0.65 m。物理半径是验收过的手感参数,不动;只把
 * 画出来的轮子缩到真车尺寸,轮心按「接地点 + 画面半径」摆,轮子照样贴地。
 */
export const VISUAL_WHEEL_R = 0.315;
export const WHEEL_Y = VISUAL_WHEEL_R - CAR.suspensionRest;
const HALF_BASE = CAR.wheelBase / 2;
/** 轮拱开口半径:比轮胎大一圈,悬挂压到底时轮胎也不顶进车身。 */
const ARCH_R = VISUAL_WHEEL_R + 0.045;

/** 材质分组。顺序就是 `addGroup` 的 materialIndex。 */
export const enum Part {
  Paint = 0,
  Trim = 1,
  Lamp = 2,
  TailLamp = 3,
  Glass = 4,
}

/** 单调三次插值(Fritsch–Carlson):过控制点、不过冲。特征线不能有波纹。 */
function curve(points: readonly (readonly [number, number])[]): (x: number) => number {
  const n = points.length;
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const d: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    d.push(((ys[i + 1] as number) - (ys[i] as number)) / ((xs[i + 1] as number) - (xs[i] as number)));
  }
  m.push(d[0] as number);
  for (let i = 1; i < n - 1; i++) {
    const a = d[i - 1] as number;
    const b = d[i] as number;
    m.push(a * b <= 0 ? 0 : (2 * a * b) / (a + b));
  }
  m.push(d[n - 2] as number);
  return (x: number): number => {
    if (x <= (xs[0] as number)) return ys[0] as number;
    if (x >= (xs[n - 1] as number)) return ys[n - 1] as number;
    let i = 0;
    while (x > (xs[i + 1] as number)) i++;
    const x0 = xs[i] as number;
    const h = (xs[i + 1] as number) - x0;
    const t = (x - x0) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * (ys[i] as number) +
      (t3 - 2 * t2 + t) * h * (m[i] as number) +
      (-2 * t3 + 3 * t2) * (ys[i + 1] as number) +
      (t3 - t2) * h * (m[i + 1] as number)
    );
  };
}

const FRONT = CAR.bodyLength / 2;
const REAR = -CAR.bodyLength / 2;

/** 底板高度(不含轮拱)。离地约 0.13 m,头尾翘起才有接近角/离去角。 */
const floorLine = curve([
  [REAR, GROUND_Y + 0.26],
  [REAR + 0.25, GROUND_Y + 0.18],
  [REAR + 0.7, GROUND_Y + 0.14],
  [FRONT - 0.6, GROUND_Y + 0.13],
  [FRONT - 0.15, GROUND_Y + 0.16],
  [FRONT, GROUND_Y + 0.25],
]);

/** 中线高度:机盖压得很低(中置发动机,前面没东西),风挡根部之后让给座舱。 */
const crownLine = curve([
  [REAR, 0.36],
  [REAR + 0.1, 0.41],
  [REAR + 0.45, 0.43],
  [-1.3, 0.43],
  [0.85, 0.33],
  [1.5, 0.23],
  [FRONT - 0.2, 0.12],
  [FRONT, 0.0],
]);

/** 翼子板顶高度:高过机盖,前后轮上方各鼓一个包 —— 跑车的「肩」。 */
const shoulderLine = curve([
  [REAR, 0.36],
  [REAR + 0.12, 0.43],
  [-HALF_BASE - 0.1, 0.48],
  [-HALF_BASE + 0.45, 0.46],
  [0.1, 0.37],
  [HALF_BASE - 0.15, 0.39],
  [HALF_BASE + 0.35, 0.29],
  [FRONT - 0.15, 0.14],
  [FRONT, 0.02],
]);

/** 半宽:轮拱处最宽(和轮胎外沿齐平),门槛处收腰,头尾收圆。 */
const widthLine = curve([
  [REAR, 0.82],
  [REAR + 0.14, 0.92],
  [-HALF_BASE, CAR.bodyWidth / 2 + 0.03],
  [-0.55, 0.85],
  [0.2, 0.84],
  [HALF_BASE, CAR.bodyWidth / 2 + 0.02],
  [FRONT - 0.3, 0.8],
  [FRONT, 0.55],
]);

/** 轮拱开口在 z 处的上沿高度;不在轮拱范围内返回 −∞。 */
function archTop(z: number): number {
  let top = Number.NEGATIVE_INFINITY;
  for (const wz of [HALF_BASE, -HALF_BASE]) {
    const dz = z - wz;
    if (Math.abs(dz) < ARCH_R) {
      top = Math.max(top, WHEEL_Y + Math.sqrt(ARCH_R * ARCH_R - dz * dz));
    }
  }
  return top;
}

/** Catmull-Rom 细分一条折线,每段 `per` 个点(含起点,末段另含终点)。 */
function smoothPolyline(ctrl: readonly Vector2[], per: number, out: Vector2[]): void {
  out.length = 0;
  for (let i = 0; i < ctrl.length - 1; i++) {
    const p0 = ctrl[Math.max(0, i - 1)] as Vector2;
    const p1 = ctrl[i] as Vector2;
    const p2 = ctrl[i + 1] as Vector2;
    const p3 = ctrl[Math.min(ctrl.length - 1, i + 2)] as Vector2;
    for (let s = 0; s < per; s++) {
      const t = s / per;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push(
        new Vector2(
          0.5 *
            (2 * p1.x +
              (-p0.x + p2.x) * t +
              (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
              (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
          0.5 *
            (2 * p1.y +
              (-p0.y + p2.y) * t +
              (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
              (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
        ),
      );
    }
  }
  out.push((ctrl[ctrl.length - 1] as Vector2).clone());
}

/**
 * 规则网格 → 带分组的 BufferGeometry。
 *
 * `rings[i]` 是第 i 个站位(Z 从后到前递增)的一圈点,圈内顺序从底部中线出发、
 * 先走 +X 侧再回来(从 +Z 看逆时针)。这个约定定死了面朝向:三角形
 * (i,k)→(i,k+1)→(i+1,k) 的法线 = 切向 × (+Z) = 朝外。
 *
 * `classify` 按面重心决定材质组。
 */
function gridGeometry(
  rings: readonly (readonly [number, number, number])[][],
  capEnds: boolean,
  classify: (cell: Cell) => Part,
): BufferGeometry {
  const ringSize = (rings[0] as readonly unknown[]).length;
  const halfLast = ringSize / 2;
  const positions: number[] = [];
  for (const ring of rings) {
    for (const p of ring) positions.push(p[0], p[1], p[2]);
  }
  const groups: number[][] = [[], [], [], [], []];
  const cell: Cell = { x: 0, y: 0, z: 0, ny: 0, h: 0 };
  const P = (v: number, c: number): number => positions[v * 3 + c] as number;
  /**
   * 按**四边形**分组,不按三角形:按三角形分,分组边界会沿对角线走成锯齿。
   * `h` 是这一格在半截面上的序号(镜像侧折回来),分组边界于是落在网格线上。
   */
  const quad = (a: number, b: number, c: number, d: number, h: number): void => {
    cell.x = (P(a, 0) + P(b, 0) + P(c, 0) + P(d, 0)) / 4;
    cell.y = (P(a, 1) + P(b, 1) + P(c, 1) + P(d, 1)) / 4;
    cell.z = (P(a, 2) + P(b, 2) + P(c, 2) + P(d, 2)) / 4;
    const ux = P(b, 0) - P(a, 0);
    const uy = P(b, 1) - P(a, 1);
    const uz = P(b, 2) - P(a, 2);
    const vx = P(c, 0) - P(a, 0);
    const vy = P(c, 1) - P(a, 1);
    const vz = P(c, 2) - P(a, 2);
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    cell.ny = ny / (Math.hypot(nx, ny, nz) || 1);
    cell.h = h;
    const g = groups[classify(cell)] as number[];
    g.push(a, b, c, b, d, c);
  };
  for (let i = 0; i + 1 < rings.length; i++) {
    for (let k = 0; k < ringSize; k++) {
      const k2 = (k + 1) % ringSize;
      const h = k < halfLast ? k + 0.5 : ringSize - k - 0.5;
      quad(i * ringSize + k, i * ringSize + k2, (i + 1) * ringSize + k, (i + 1) * ringSize + k2, h);
    }
  }
  if (capEnds) {
    for (const [ri, sign] of [
      [0, -1],
      [rings.length - 1, 1],
    ] as const) {
      const ring = rings[ri] as readonly (readonly [number, number, number])[];
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (const p of ring) {
        sx += p[0];
        sy += p[1];
        sz += p[2];
      }
      const center = positions.length / 3;
      positions.push(sx / ringSize, sy / ringSize, sz / ringSize);
      for (let k = 0; k < ringSize; k++) {
        const a = ri * ringSize + k;
        const b = ri * ringSize + ((k + 1) % ringSize);
        cell.x = P(a, 0);
        cell.y = (P(a, 1) + P(b, 1) + sy / ringSize) / 3;
        cell.z = P(a, 2);
        cell.ny = 0;
        cell.h = -1;
        const g = groups[classify(cell)] as number[];
        if (sign > 0) g.push(center, a, b);
        else g.push(center, b, a);
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  // uv 按米(沿车长,高度 + 横向):只给车漆颗粒、塑料皮纹这类各向同性的
  // 细节贴图用,不需要展开得精确。
  const uvs = new Float32Array((positions.length / 3) * 2);
  for (let i = 0; i < positions.length / 3; i++) {
    uvs[i * 2] = positions[i * 3 + 2] ?? 0;
    uvs[i * 2 + 1] = (positions[i * 3 + 1] ?? 0) + Math.abs(positions[i * 3] ?? 0);
  }
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
  const index: number[] = [];
  groups.forEach((g, material) => {
    if (g.length > 0) geometry.addGroup(index.length, g.length, material);
    for (const v of g) index.push(v);
  });
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

/** 分组判定拿到的一格:重心、面法线 y 分量、半截面序号(端盖为 −1)。 */
interface Cell {
  x: number;
  y: number;
  z: number;
  ny: number;
  h: number;
}

/** 半截面 → 整圈(镜像),去掉中线上重复的两个点。 */
function mirrorRing(half: readonly Vector2[], z: number): [number, number, number][] {
  const ring: [number, number, number][] = [];
  for (const p of half) ring.push([p.x, p.y, z]);
  for (let i = half.length - 2; i >= 1; i--) {
    const p = half[i] as Vector2;
    ring.push([-p.x, p.y, z]);
  }
  return ring;
}

// 144 站:96 站时肩棱和车头圆角上的高光会一段段折,近看是多边形。
const BODY_STATIONS = 144;
const SECTION_PER = 4;

/**
 * 下车身(腰线以下的整个钣金壳,含轮拱开口)。
 *
 * 轮拱开口的做法:轮拱范围内把截面底线抬到拱顶。于是那几个站位的截面只剩
 * 拱顶以上的一层翼子板,侧视就是一个干净的半圆开口。拱内用 `createArchLiners`
 * 的黑色内衬挡住,不会看穿车身。
 */
export function createBodyGeometry(): BufferGeometry {
  const rings: [number, number, number][][] = [];
  const half: Vector2[] = [];
  for (let i = 0; i <= BODY_STATIONS; i++) {
    // 头尾加密:曲率集中在两端。
    const u = i / BODY_STATIONS;
    const z = REAR + (FRONT - REAR) * (0.5 - 0.5 * Math.cos(Math.PI * u));
    bodyHalfSection(z, half);
    rings.push(mirrorRing(half, z));
  }
  return gridGeometry(rings, true, classifyBody);
}

const sectionCtrl: Vector2[] = [];

/** 下车身在 z 处的半截面(+X 一侧),从底部中线到顶部中线。 */
function bodyHalfSection(z: number, out: Vector2[]): void {
  const w = widthLine(z);
  const floor = floorLine(z);
  const bottom = Math.max(floor, archTop(z));
  const crown = crownLine(z);
  const shoulder = Math.max(shoulderLine(z), bottom + 0.05);
  const top = Math.min(crown, shoulder);
  // 门槛内收:真车的侧裙比翼子板窄一截,下半身才有体积感。
  const sill = w - 0.07;
  const belly = bottom + (shoulder - bottom) * 0.42;
  sectionCtrl.length = 0;
  sectionCtrl.push(
    new Vector2(0, bottom),
    new Vector2(sill * 0.55, bottom),
    new Vector2(sill - 0.02, bottom),
    new Vector2(sill, bottom + 0.035),
    new Vector2(w - 0.03, belly),
    new Vector2(w - 0.012, shoulder - 0.05),
    new Vector2(w - 0.04, shoulder - 0.01),
    new Vector2(w - 0.14, shoulder),
    new Vector2(w * 0.5, top + (shoulder - top) * 0.25),
    new Vector2(0, top),
  );
  smoothPolyline(sectionCtrl, SECTION_PER, out);
}

const surfHalf: Vector2[] = [];

/** 车身表面上 (z, h) 处的点(+X 一侧);h 是半截面序号,可以是小数。 */
export function bodySurfacePoint(z: number, h: number, out: [number, number, number]): void {
  bodyHalfSection(z, surfHalf);
  const i = Math.max(0, Math.min(surfHalf.length - 2, Math.floor(h)));
  const t = h - i;
  const a = surfHalf[i] as Vector2;
  const b = surfHalf[i + 1] as Vector2;
  out[0] = a.x + (b.x - a.x) * t;
  out[1] = a.y + (b.y - a.y) * t;
  out[2] = z;
}

/**
 * 贴着车身表面走的一条细带:缝线、日行灯、门把手都用它。
 *
 * 缝线做不成网格分组 —— 车身网格一格五六厘米,真车的缝是几毫米。所以单独
 * 造一条沿表面、离开 `lift` 的细带。`path` 是 (z, h) 点列;`side` 为 −1 时
 * 镜像到车右侧。
 */
export function bodyStrip(
  path: readonly (readonly [number, number])[],
  width: number,
  lift: number,
  sides: readonly (1 | -1)[] = [1, -1],
): BufferGeometry {
  const positions: number[] = [];
  const index: number[] = [];
  const p = [0, 0, 0] as [number, number, number];
  const pz = [0, 0, 0] as [number, number, number];
  const ph = [0, 0, 0] as [number, number, number];
  for (const sx of sides) {
    const base = positions.length / 3;
    for (let i = 0; i < path.length; i++) {
      const [z, h] = path[i] as readonly [number, number];
      bodySurfacePoint(z, h, p);
      bodySurfacePoint(z + 0.004, h, pz);
      bodySurfacePoint(z, h + 0.05, ph);
      // 表面法线 = 沿截面方向 × 沿 Z 方向(+X 侧朝外)。
      const ax = ph[0] - p[0];
      const ay = ph[1] - p[1];
      const az = ph[2] - p[2];
      const bx = pz[0] - p[0];
      const by = pz[1] - p[1];
      const bz = pz[2] - p[2];
      let nx = ay * bz - az * by;
      let ny = az * bx - ax * bz;
      let nz = ax * by - ay * bx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      // 沿路径的切向。
      const [z0, h0] = path[Math.max(0, i - 1)] as readonly [number, number];
      const [z1, h1] = path[Math.min(path.length - 1, i + 1)] as readonly [number, number];
      bodySurfacePoint(z0, h0, pz);
      bodySurfacePoint(z1, h1, ph);
      let tx = ph[0] - pz[0];
      let ty = ph[1] - pz[1];
      let tz = ph[2] - pz[2];
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl;
      ty /= tl;
      tz /= tl;
      // 带宽方向 = 法线 × 切向。
      const wx = ny * tz - nz * ty;
      const wy = nz * tx - nx * tz;
      const wz = nx * ty - ny * tx;
      for (const sgn of [-1, 1]) {
        const x = p[0] + nx * lift + wx * sgn * width * 0.5;
        positions.push(sx * x, p[1] + ny * lift + wy * sgn * width * 0.5, p[2] + nz * lift + wz * sgn * width * 0.5);
      }
    }
    for (let i = 0; i + 1 < path.length; i++) {
      const a = base + i * 2;
      // 两面都画:细带朝向随路径方向变,逐条核绕序不值。
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2, a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/**
 * 贴着车身表面的一块面片:z 从 z0 到 z1,每个 z 上 h 从 `lo(z)` 到 `hi(z)`,
 * 沿法线抬起 `lift`。灯组、进气格栅这类「镶在车身里」的零件用它 —— 和车身
 * 同一个曲面,只是抬高几毫米,没有外挂零件那种平板贴上去的感觉。
 *
 * uv 按米:u = 沿车长,v = 沿截面弧长,格栅贴图可以直接按物理尺寸铺。
 */
export function bodyPatch(
  z0: number,
  z1: number,
  lo: (z: number) => number,
  hi: (z: number) => number,
  lift: number,
  nz = 24,
  nh = 8,
  sides: readonly (1 | -1)[] = [1, -1],
): BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  const p = [0, 0, 0] as [number, number, number];
  const pz = [0, 0, 0] as [number, number, number];
  const ph = [0, 0, 0] as [number, number, number];
  for (const sx of sides) {
    const base = positions.length / 3;
    for (let i = 0; i <= nz; i++) {
      const z = z0 + ((z1 - z0) * i) / nz;
      const a = lo(z);
      const b = hi(z);
      let arc = 0;
      let px = 0;
      let py = 0;
      for (let j = 0; j <= nh; j++) {
        const h = a + ((b - a) * j) / nh;
        bodySurfacePoint(z, h, p);
        bodySurfacePoint(z + 0.004, h, pz);
        bodySurfacePoint(z, h + 0.05, ph);
        const ax = ph[0] - p[0];
        const ay = ph[1] - p[1];
        const az = ph[2] - p[2];
        const bx = pz[0] - p[0];
        const by = pz[1] - p[1];
        const bz = pz[2] - p[2];
        let nx = ay * bz - az * by;
        let ny = az * bx - ax * bz;
        let nzz = ax * by - ay * bx;
        const nl = Math.hypot(nx, ny, nzz) || 1;
        nx /= nl;
        ny /= nl;
        nzz /= nl;
        if (j > 0) arc += Math.hypot(p[0] - px, p[1] - py);
        px = p[0];
        py = p[1];
        positions.push(sx * (p[0] + nx * lift), p[1] + ny * lift, p[2] + nzz * lift);
        uvs.push(z, arc);
      }
    }
    const row = nh + 1;
    for (let i = 0; i < nz; i++) {
      for (let j = 0; j < nh; j++) {
        const a = base + i * row + j;
        const b = a + row;
        // +X 一侧 (a, b, a+1) 朝外;镜像到 −X 后绕序翻转。
        if (sx > 0) index.push(a, a + 1, b, a + 1, b + 1, b);
        else index.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/** 前灯组的 h 中线(随 z 斜向上走),和 `headlightPath` 同一条线。 */
export function headlightCentre(z: number): number {
  const t = (z - (FRONT - 0.5)) / 0.44;
  return 21 + t * 4 + 2;
}
export const HEADLIGHT_Z: readonly [number, number] = [FRONT - 0.5 + 0.44 * 0.03, FRONT - 0.5 + 0.44 * 0.97];

/** 车头端面的轮廓(整圈,车身局部 x/y),给前格栅板取形。 */
export function frontCapOutline(): Vector2[] {
  const half: Vector2[] = [];
  bodyHalfSection(FRONT, half);
  const out = half.map((p) => p.clone());
  for (let i = half.length - 2; i >= 1; i--) {
    const p = half[i] as Vector2;
    out.push(new Vector2(-p.x, p.y));
  }
  return out;
}

/**
 * 座舱内部的落位参照:座椅、仪表台都坐在腰线(crown)以下一点。
 * 玻璃改成半透明之后,看进去必须有东西,否则是车壳内壁和地面。
 */
export function cabinFloorY(z: number): number {
  // 跑车座舱地板几乎贴地(离地 ~0.2 m),腰线下 0.2 m 会让座椅从车顶戳出去。
  return Math.min(GROUND_Y + 0.22, crownLine(z) - 0.2);
}

/** 侧进气口的范围(和 `classifyBody` 的侧进气口分组同一块)。 */
export const SIDE_INTAKE = {
  z0: -HALF_BASE + ARCH_R + 0.1,
  z1: -0.52,
  hLo: 15.2,
  hHi: 19.8,
} as const;
/** 前进气口(车头下半部)。 */
export const FRONT_INTAKE = {
  z0: FRONT - 0.19,
  z1: FRONT - 0.015,
  hLo: 12.3,
  hHi: 18.7,
} as const;

/** 前灯带下沿的日行灯路径,跟 `classifyBody` 里的前灯分组同一条斜线。 */
export function daytimeLightPath(): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= 20; i++) {
    const t = 0.08 + 0.84 * (i / 20);
    out.push([FRONT - 0.5 + 0.44 * t, 21 + t * 4 + 0.7]);
  }
  return out;
}

/**
 * 前灯罩路径:车头两角肩棱上一条斜长的灯带。用细带而不是网格分组 ——
 * 分组的边界会沿网格走出台阶,灯是人眼最先看的地方,台阶藏不住。
 */
export function headlightPath(): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= 20; i++) {
    const t = 0.04 + 0.92 * (i / 20);
    out.push([FRONT - 0.5 + 0.44 * t, 21 + t * 4 + 2]);
  }
  return out;
}

/** 前灯里两颗透镜的位置 (z, h)。 */
export const HEADLIGHT_LENSES: readonly (readonly [number, number])[] = [
  [FRONT - 0.36, 21 + (0.14 / 0.44) * 4 + 2.3],
  [FRONT - 0.24, 21 + (0.26 / 0.44) * 4 + 2.3],
];

/** 门缝、机盖缝、发动机盖缝:一组 (z, h) 折线,细分后交给 `bodyStrip`。 */
export function panelSeamPaths(): (readonly [number, number])[][] {
  const line = (z0: number, h0: number, z1: number, h1: number, n = 24): [number, number][] => {
    const out: [number, number][] = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      out.push([z0 + (z1 - z0) * t, h0 + (h1 - h0) * t]);
    }
    return out;
  };
  const doorFront = HALF_BASE - ARCH_R - 0.06;
  const doorRear = -0.42;
  return [
    // 车门前后缝(微微后倾)和下缝。
    line(doorFront, 13.2, doorFront - 0.05, 27.5),
    line(doorRear, 13.2, doorRear + 0.04, 27.5),
    line(doorFront, 13.2, doorRear, 13.2, 32),
    // 前机盖:两条纵缝沿肩棱内侧,一条横缝在风挡根部前。
    line(FRONT - 0.12, 30.5, 0.98, 31.2),
    line(0.98, 31.2, 0.98, 36),
    // 发动机盖:座舱后、尾板前的一块。
    line(-1.6, 31.5, -2.0, 31.5),
    line(-2.0, 31.5, -2.0, 36),
  ];
}

/*
 * 下车身半截面的序号段(每段 SECTION_PER = 4 格,对应 createBodyGeometry 的控制点):
 *   0–8 底板,8–12 门槛下角,12–16 侧裙 → 腰,16–20 腰 → 肩下,
 *   20–28 肩棱,28–32 肩 → 机盖,32–36 机盖 / 尾盖中段。
 */
function classifyBody(c: Cell): Part {
  const { y, z, h } = c;
  if (h < 0) {
    // 端盖:车头那一小块是进气口;车尾是一整块平的尾板(Kamm 尾),
    // 尾灯和扩散器另做零件贴在上面(`createRearDetails`)。
    return z > 0 ? Part.Trim : Part.Paint;
  }
  // 底板和门槛下角。
  if (h < 12) return Part.Trim;
  // 前进气口:车头下半部。
  if (z > FRONT - 0.2 && h < 19) return Part.Trim;
  // 侧裙:门槛上一条黑色饰板,把车身视觉上抬高、压低重心感。
  if (h < 13 && z > -HALF_BASE + ARCH_R && z < HALF_BASE - ARCH_R) return Part.Trim;
  // 侧进气口:门后、后轮前,中置发动机车的标志。前缘斜、后缘直。
  if (h > 15 && h < 20 && z < -0.5 && z > -HALF_BASE + ARCH_R + 0.08) return Part.Trim;
  // 车尾下半部绕到侧面的扩散器边。
  if (z < REAR + 0.1 && h < 16) return Part.Trim;
  void y;
  return Part.Paint;
}

/** 座舱的站位范围:风挡根部 → 车尾溜背收尾。 */
const CABIN_FRONT = 0.95;
const CABIN_REAR = -1.55;
export const CABIN_SPAN = { front: CABIN_FRONT, rear: CABIN_REAR } as const;

/** 车顶高度:车高约 1.2 m(地面以上),最高点在轴距中点稍后。 */
const roofLine = curve([
  [CABIN_REAR, crownLine(CABIN_REAR) + 0.005],
  [-1.15, 0.65],
  [-0.65, 0.78],
  [-0.15, 0.81],
  [0.25, 0.75],
  [CABIN_FRONT, crownLine(CABIN_FRONT) + 0.005],
]);

/**
 * 座舱(玻璃 + 车顶 + 立柱),一张网格按面分组。
 *
 * 侧窗有明显的内倾(tumblehome):车顶比腰线窄 30 cm 以上。直上直下的座舱
 * 是「面包车」的感觉,跑车的座舱是收在肩膀里面的一个水滴。
 */
export function createCabinGeometry(): BufferGeometry {
  const rings: [number, number, number][][] = [];
  const ctrl: Vector2[] = [];
  const half: Vector2[] = [];
  const stations = 48;
  for (let i = 0; i <= stations; i++) {
    const u = i / stations;
    const z = CABIN_REAR + (CABIN_FRONT - CABIN_REAR) * u;
    const base = crownLine(z) - 0.02;
    const roof = Math.max(base + 0.01, roofLine(z));
    const h = roof - base;
    // 座舱半宽:中段最宽,两端收成水滴。
    const taper = Math.sin(Math.PI * Math.min(1, Math.max(0, u * 1.05)));
    const wBase = 0.42 + 0.3 * Math.pow(taper, 0.45);
    const wRoof = wBase - 0.05 - 0.17 * Math.min(1, h / 0.4);
    ctrl.length = 0;
    ctrl.push(
      new Vector2(0, base),
      new Vector2(wBase * 0.6, base),
      new Vector2(wBase, base),
      new Vector2(wBase - 0.05 * h, base + 0.45 * h),
      new Vector2(wRoof + 0.015, roof - 0.022 * Math.min(1, h * 6)),
      new Vector2(wRoof * 0.75, roof),
      new Vector2(0, roof),
    );
    smoothPolyline(ctrl, SECTION_PER, half);
    rings.push(mirrorRing(half, z));
  }
  /*
   * 座舱半截面序号:0–8 底(埋在车身里),8–12 侧窗下半,12–16 侧窗上半,
   * 16–20 车顶边,20–24 车顶。
   */
  return gridGeometry(rings, false, (c) => {
    const { z, h } = c;
    if (h < 8) return Part.Trim;
    /*
     * 每块玻璃四周留一圈黑色胶条/陶瓷黑边(Trim):真车玻璃和车漆之间从来
     * 不是直接相接,没有这圈黑边,玻璃读起来像贴在壳子上的一块深色贴纸。
     */
    // 风挡:前段整片,两侧留 A 柱。
    if (z > 0.28) {
      if (h <= 11.5) return Part.Paint;
      return h < 12.3 || z < 0.33 ? Part.Trim : Part.Glass;
    }
    // 侧窗:前后各留立柱。
    const sideLow = -1.0 + (h - 8) * 0.02;
    if (h > 8.5 && h < 16 && z < 0.2 && z > sideLow) {
      return h < 9.1 || h > 15.3 || z > 0.15 || z < sideLow + 0.05 ? Part.Trim : Part.Glass;
    }
    // 后窗:溜背上一块窄的。
    if (z < -0.95 && z > -1.42 && h > 18) {
      return z > -0.99 || z < -1.38 || h < 18.7 ? Part.Trim : Part.Glass;
    }
    return Part.Paint;
  });
}

/** 尾板(车身后端盖)的范围,尾灯和扩散器贴在上面。 */
export const REAR_PANEL = {
  z: REAR,
  halfWidth: 0.78,
  yBottom: GROUND_Y + 0.26,
  yTop: 0.36,
} as const;

/** 轮胎宽度(米)。 */
export const TIRE_WIDTH = 0.225;

/**
 * 轮胎:Lathe 出带圆角胎肩的截面。圆柱的直角胎肩在侧光下是一圈白边,
 * 一眼就是玩具。轴沿 X。
 */
export function createTireGeometry(): BufferGeometry {
  const r = VISUAL_WHEEL_R;
  const w = TIRE_WIDTH / 2;
  const rimR = r * 0.76;
  const pts: Vector2[] = [];
  // 从内侧轮辋边出发,沿胎侧 → 胎肩 → 胎面 → 另一侧,LatheGeometry 绕 Y 旋转。
  const profile: [number, number][] = [
    [rimR, -w * 0.86],
    [r * 0.86, -w * 0.98],
    [r * 0.95, -w * 0.96],
    [r * 0.99, -w * 0.82],
    [r, -w * 0.5],
    [r, w * 0.5],
    [r * 0.99, w * 0.82],
    [r * 0.95, w * 0.96],
    [r * 0.86, w * 0.98],
    [rimR, w * 0.86],
  ];
  for (const [px, py] of profile) pts.push(new Vector2(px, py));
  // 72 段:40 段时胎面侧影是看得出的多边形,轮胎是离镜头最近的圆。
  const g = new LatheGeometry(pts, 72);
  g.rotateZ(Math.PI / 2);
  return g;
}

/** 胎面贴图的 v 坐标:LatheGeometry 的 v 按剖面点序号均分(10 个点)。 */
const TIRE_V = (i: number): number => i / 9;

/**
 * 轮胎贴图(灰度,同时当颜色和凹凸用):x 绕一圈,y 沿剖面。
 *
 * 光面的黑橡胶圈是「玩具轮」的头号特征。真胎面有纵向主沟、胎肩横向花纹块,
 * 胎侧有一圈凸起的字样带。这些全部按剖面序号落位,和 `createTireGeometry`
 * 的点序对齐。
 */
export function tirePixels(width = 512, height = 64): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      let lum = 150;
      const onTread = v > TIRE_V(3.6) && v < TIRE_V(5.4);
      const onShoulder = (v > TIRE_V(2.8) && v <= TIRE_V(3.6)) || (v >= TIRE_V(5.4) && v < TIRE_V(6.2));
      if (onTread) {
        // 三条纵向主沟。
        const t = (v - TIRE_V(3.6)) / (TIRE_V(5.4) - TIRE_V(3.6));
        for (const g of [0.22, 0.5, 0.78]) if (Math.abs(t - g) < 0.035) lum = 40;
      } else if (onShoulder) {
        // 胎肩横向花纹块:每圈 64 块,斜切。
        const side = v < 0.5 ? -1 : 1;
        const phase = (u * 64 + side * (v - 0.5) * 6) % 1;
        if (phase < 0.18) lum = 50;
      } else {
        // 胎侧:靠胎肩的一圈凸起字样带,用断续的块模拟字母。
        const band = (v > TIRE_V(1.4) && v < TIRE_V(2.0)) || (v > TIRE_V(7.0) && v < TIRE_V(7.6));
        if (band) {
          const k = Math.floor(u * 180);
          const word = Math.floor(u * 6) % 2 === 0;
          const letter = ((k * 2654435761) >>> 0) % 7 > 1;
          if (word && letter) lum = 185;
        }
      }
      const o = (y * width + x) * 4;
      data[o] = lum;
      data[o + 1] = lum;
      data[o + 2] = lum;
      data[o + 3] = 255;
    }
  }
  return data;
}

/** 轮辋外圈(一圈浅碗),轴沿 X,外侧朝 +X。 */
export function createRimBarrelGeometry(): BufferGeometry {
  const r = VISUAL_WHEEL_R * 0.76;
  const w = TIRE_WIDTH / 2;
  const pts = [
    new Vector2(r * 0.9, w * 0.4),
    new Vector2(r, w * 0.82),
    new Vector2(r * 1.02, w * 0.9),
    new Vector2(r * 0.97, w * 0.92),
    new Vector2(r * 0.93, w * 0.6),
    new Vector2(r * 0.9, -w * 0.8),
  ];
  const g = new LatheGeometry(pts, 32);
  g.rotateZ(-Math.PI / 2);
  return g;
}

/**
 * 轮辐:5 根宽辐条 + 轮毂,外侧面略向内凹(真轮毂的「碗深」)。
 * 一个四棱柱一根辐条,手写顶点;外侧朝 +X。
 */
export function createSpokesGeometry(): BufferGeometry {
  const rOuter = VISUAL_WHEEL_R * 0.72;
  const rHub = 0.055;
  const positions: number[] = [];
  const index: number[] = [];
  const box = (corners: readonly (readonly [number, number, number])[]): void => {
    // corners: 8 个点,0-3 外侧面,4-7 内侧面,同序。
    const base = positions.length / 3;
    for (const c of corners) positions.push(c[0], c[1], c[2]);
    const quads = [
      [0, 1, 2, 3],
      [7, 6, 5, 4],
      [0, 4, 5, 1],
      [1, 5, 6, 2],
      [2, 6, 7, 3],
      [3, 7, 4, 0],
    ];
    for (const q of quads) {
      index.push(base + q[0]!, base + q[1]!, base + q[2]!, base + q[0]!, base + q[2]!, base + q[3]!);
    }
  };
  // 五根宽辐条:远处看双辐条会糊成一片,宽辐条和辐条间的暗缝才读得出「轮毂」。
  const spokes = 5;
  for (let s = 0; s < spokes; s++) {
    const angle = (s / spokes) * Math.PI * 2;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const pt = (r: number, t: number, x: number): [number, number, number] => [x, ca * r - sa * t, sa * r + ca * t];
    const tIn = 0.03;
    const tOut = 0.045;
    const xHubOut = 0.085;
    const xRimOut = 0.06;
    const depth = 0.03;
    box([
      pt(rHub, -tIn, xHubOut),
      pt(rOuter, -tOut, xRimOut),
      pt(rOuter, tOut, xRimOut),
      pt(rHub, tIn, xHubOut),
      pt(rHub, -tIn, xHubOut - depth),
      pt(rOuter, -tOut, xRimOut - depth),
      pt(rOuter, tOut, xRimOut - depth),
      pt(rHub, tIn, xHubOut - depth),
    ]);
  }
  // 轮毂盖:一个短八棱柱。
  const hub: [number, number, number][] = [];
  const n = 10;
  const hubBase = positions.length / 3;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    hub.push([0.095, Math.cos(a) * rHub, Math.sin(a) * rHub]);
    hub.push([0.045, Math.cos(a) * rHub * 1.15, Math.sin(a) * rHub * 1.15]);
  }
  for (const p of hub) positions.push(p[0], p[1], p[2]);
  const cOut = positions.length / 3;
  positions.push(0.1, 0, 0);
  for (let i = 0; i < n; i++) {
    const o0 = hubBase + i * 2;
    const o1 = hubBase + ((i + 1) % n) * 2;
    index.push(cOut, o0, o1);
    index.push(o0, o0 + 1, o1 + 1, o0, o1 + 1, o1);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  g.setIndex(index);
  const ng = g.toNonIndexed();
  fixOutward(ng);
  ng.computeVertexNormals();
  return ng;
}

/**
 * 小零件的绕序:每个三角形若法线背离 X 轴(轮子中心线)就翻过来。
 * 对辐条和轮毂这类「围着轴的凸件」够用,比逐个手排绕序可靠。
 */
function fixOutward(g: BufferGeometry): void {
  const p = g.getAttribute('position') as BufferAttribute;
  const arr = p.array as Float32Array;
  for (let i = 0; i < p.count; i += 3) {
    const o = i * 3;
    const ux = arr[o + 3]! - arr[o]!;
    const uy = arr[o + 4]! - arr[o + 1]!;
    const uz = arr[o + 5]! - arr[o + 2]!;
    const vx = arr[o + 6]! - arr[o]!;
    const vy = arr[o + 7]! - arr[o + 1]!;
    const vz = arr[o + 8]! - arr[o + 2]!;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const cx = (arr[o]! + arr[o + 3]! + arr[o + 6]!) / 3;
    const cy = (arr[o + 1]! + arr[o + 4]! + arr[o + 7]!) / 3;
    const cz = (arr[o + 2]! + arr[o + 5]! + arr[o + 8]!) / 3;
    // 参照点:轮轴上、零件中段。
    const dot = nx * (cx - 0.04) + ny * cy + nz * cz;
    if (dot < 0) {
      for (let k = 0; k < 3; k++) {
        const t = arr[o + 3 + k]!;
        arr[o + 3 + k] = arr[o + 6 + k]!;
        arr[o + 6 + k] = t;
      }
    }
  }
}

/** 轮拱内衬:半个开口圆柱,黑色,挡住从轮拱里看穿车身。 */
export function createArchLinerGeometry(): BufferGeometry {
  const r = ARCH_R - 0.005;
  const w = 0.19;
  const steps = 16;
  const positions: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = Math.PI * (i / steps);
    const y = Math.sin(a) * r;
    const z = Math.cos(a) * r;
    positions.push(-w, y, z, w, y, z);
  }
  for (let i = 0; i < steps; i++) {
    const a = i * 2;
    // 法线朝内(朝轮子):从轮拱外看进去看到的是内表面。
    index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/** 车身漆以外各部件的固定颜色(不随主题变)。 */
export const CAR_COLORS = {
  trim: new Color(0.018, 0.019, 0.021),
  lamp: new Color(0.55, 0.58, 0.62),
  glass: new Color(0.05, 0.06, 0.07),
  tire: new Color(0.04, 0.04, 0.045),
  seam: new Color(0.01, 0.01, 0.012),
  /** 日行灯(线性 HDR):压在 bloom 阈值下,白天读作亮白而不是发光棒。 */
  daytimeLight: new Color(2.2, 2.3, 2.5),
  rim: new Color(0.2, 0.205, 0.215),
  disc: new Color(0.25, 0.25, 0.26),
  caliper: new Color(0.6, 0.06, 0.04),
  /** 尾灯基色(线性),亮度由 `setThrust` 乘上去。真车尾灯是红的。 */
  tailLamp: new Color(1, 0.04, 0.02),
} as const;
