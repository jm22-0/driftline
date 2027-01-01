import { clamp, lerp, smoothstep } from '../core/mathx';
import type { Rng } from '../core/rng';
import { type Vec3, resampleByArcLength } from './spline';
import { type TrackValidation, validateTrack } from './trackValidator';
import { JUMP, TRACK, VEHICLE } from './tuning';

/** 中心线上的一个采样点,附带条带生成和地面查询需要的全部信息。 */
export interface TrackSample {
  x: number;
  y: number;
  z: number;
  /** 水平切线(单位向量)。 */
  tangentX: number;
  tangentZ: number;
  /** 侧倾角(弧度)。**正值表示赛道右侧更高。** */
  bank: number;
  /** 从起跑线算起的累计弧长(米)。 */
  arc: number;
}

/** 生成一条路要的全部数字。赛道用 `TRACK`,拉力赛段用 `RALLY_ROAD`。 */
export type TrackShape = { readonly [K in keyof typeof TRACK]: (typeof TRACK)[K] extends number ? number : readonly number[] };

export interface TrackLayout {
  samples: TrackSample[];
  totalLength: number;
  spacing: number;
  halfWidth: number;
  /** 没有就是 `TRACK`。 */
  shape?: TrackShape;
  /** 多边形的顶点(倒圆角之前)。0 → 1 是主直道。 */
  control: Vec3[];
  /** 试了几次才生成出合格的赛道。1 表示第一次就过了。 */
  attempts: number;
  validation: TrackValidation;
}

/**
 * 由 seed 生成一条合格的闭环赛道。
 *
 * ## 直道 + 圆弧,不是「一圈抖动的样条」
 *
 * 原来是在圆周上撒控制点再穿样条:处处都是半径一两百米的缓弯,没有一段真正的直道,
 * 最急的弯也有 62 米,再加 28 度的侧倾 —— 全程不松油门就能跑完(人类试玩的原话)。
 * 真实赛道是「直道接一个半径确定的弯」:先摆一个多边形(每条边是直道),插进减速弯,
 * 再把每个角倒成圆弧。难度来自直道末端的速度和弯心半径之差。
 *
 * **一定会返回结果。** 每失败一次就把形状往规整处收一档,极限是半圆加一条直道,
 * 必然通过校验。把「生成不出来」甩给调用方,就是玩家点开白屏。
 */
export function generateTrack(rng: Rng, shape: TrackShape = TRACK): TrackLayout {
  let lastValidation: TrackValidation | null = null;

  for (let attempt = 1; attempt <= shape.maxAttempts; attempt++) {
    const tameness = 1 - (attempt - 1) / (shape.maxAttempts - 1);
    const fork = rng.fork();
    const control = buildCircuit(fork, tameness, shape);
    // 随机数全在这里取完:取用次数不能跟着「倒角倒没倒成」变。
    const relief = drawRelief(fork, tameness, shape);
    const openness = control.map(
      () => 1 + (shape.cornerRadiusVariety - 1) * Math.pow(fork.next(), 2) * tameness,
    );
    const outline = filletPolygon(control, openness, shape);
    if (outline === null) {
      continue;
    }
    const plan = resampleByArcLength(outline, shape.outlineStep);
    const { points, totalLength, spacing } = resampleByArcLength(
      blurClosed(plan.points, shape.transitionPasses),
      shape.spacing,
    );
    applyRelief(points, relief, control, shape);
    if (shape.gravel > 0) easeRelief(points, spacing, shape.maxGrade * 0.97);
    if (tooClose(points, spacing, shape)) {
      continue;
    }
    const validation = validateTrack(points, {
      halfWidth: shape.halfWidth,
      minCurvatureRadius: shape.minCurvatureRadius,
      maxGrade: shape.maxGrade,
    });
    lastValidation = validation;
    if (!validation.ok || totalLength < shape.minLength || totalLength > shape.maxLength) {
      continue;
    }

    if (shape.jumps > 0) addJumps(points, spacing, shape.jumps);
    const samples = buildSamples(points, spacing, shape);
    return {
      samples: rotateStart(samples, startRow(samples, control, shape), spacing),
      totalLength,
      spacing,
      halfWidth: shape.halfWidth,
      shape,
      control,
      attempts: attempt,
      validation,
    };
  }

  // 走到这里说明收敛策略失效了,是我们的 bug 而不是运气问题,应该炸得明显。
  throw new Error(
    `试了 ${shape.maxAttempts} 组控制点仍未生成出合格赛道,` +
      `最后一次校验:${JSON.stringify(lastValidation?.problems.slice(0, 3) ?? null)}`,
  );
}

/**
 * 摆多边形。0 → 1 这条边是主直道,起跑线、维修道、看台都在它上面,所以先把它钉死,
 * 其余顶点绕着剩下的方向一圈摆开,远近交替得越厉害,弯就越急。
 */
function buildCircuit(rng: Rng, tameness: number, shape: TrackShape): Vec3[] {
  const straight = lerp(shape.mainStraightMin, shape.mainStraightMax, rng.next());
  const depth = lerp(shape.mainStraightDepthMin, shape.mainStraightDepthMax, rng.next());
  const count =
    shape.minControlPoints + rng.int(shape.maxControlPoints - shape.minControlPoints + 1);
  const mid = (shape.minRadius + shape.maxRadius) / 2;
  const spread = ((shape.maxRadius - shape.minRadius) / 2) * tameness;

  // 绕行方向固定:维修道在行进方向的右手边,这个方向下它落在赛道里侧。
  const corners: Vec3[] = [
    { x: depth, y: 0, z: -straight / 2 },
    { x: depth, y: 0, z: straight / 2 },
  ];
  const from = Math.atan2(straight / 2, depth);
  const sweep = Math.PI * 2 - from * 2;
  let far = rng.next() < 0.5;
  for (let i = 1; i <= count; i++) {
    const jitter = rng.range(-shape.angleJitter, shape.angleJitter) * tameness;
    const angle = from + (sweep * (i + jitter)) / (count + 1);
    const reach = rng.range(shape.radiusSwingMin, 1) * spread;
    const radius = mid + (far ? reach : -reach);
    // 偶尔连着两个同向:一直严格交替的话每条赛道都是同一颗星星。
    far = rng.next() < shape.radiusAlternate ? !far : far;
    corners.push({ x: Math.cos(angle) * radius, y: 0, z: Math.sin(angle) * radius });
  }

  const out: Vec3[] = [];
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % corners.length];
    if (a === undefined || b === undefined) {
      continue;
    }
    out.push(a);
    // 三个随机数无论用不用都取,免得「这条边够不够长」改变后面的序列。
    const roll = rng.next();
    const side = rng.next() < 0.5 ? -1 : 1;
    const where = rng.range(0.42, 0.62);
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (i === 0 || length < shape.chicaneMinStraight || roll > shape.chicaneChance * tameness) {
      continue;
    }
    // 减速弯:直道走到一半横着错开一条路宽多,左右连打两把方向。
    const ux = (b.x - a.x) / length;
    const uz = (b.z - a.z) / length;
    const enter = length * where;
    const leave = enter + shape.chicaneLength;
    const shift = side * shape.chicaneShift;
    out.push({ x: a.x + ux * enter, y: 0, z: a.z + uz * enter });
    out.push({ x: a.x + ux * leave - uz * shift, y: 0, z: a.z + uz * leave + ux * shift });
  }
  return out;
}

/**
 * 把多边形的每个角倒成圆弧。角越尖半径越小:掉头弯最急,小折角给大半径的快弯;
 * `openness` 再给每个弯一个自己的放大倍数,同样 90 度的弯也有紧有松。
 * 某个角的两条边放不下最小半径就返回 null,换一组形状。
 */
function filletPolygon(corners: readonly Vec3[], openness: readonly number[], shape: TrackShape): Vec3[] | null {
  const count = corners.length;
  const arcs: Vec3[][] = [];
  for (let i = 0; i < count; i++) {
    const p = corners[(i - 1 + count) % count];
    const c = corners[i];
    const n = corners[(i + 1) % count];
    if (p === undefined || c === undefined || n === undefined) {
      return null;
    }
    const inLen = Math.hypot(c.x - p.x, c.z - p.z);
    const outLen = Math.hypot(n.x - c.x, n.z - c.z);
    const ix = (c.x - p.x) / inLen;
    const iz = (c.z - p.z) / inLen;
    const ox = (n.x - c.x) / outLen;
    const oz = (n.z - c.z) / outLen;
    const cross = ix * oz - iz * ox;
    const turn = Math.atan2(Math.abs(cross), ix * ox + iz * oz);
    if (turn < 1e-3) {
      arcs.push([{ ...c }]);
      continue;
    }
    const half = Math.tan(turn / 2);
    const wanted = clamp(
      ((openness[i] ?? 1) * shape.cornerRadiusScale) / Math.pow(turn, shape.cornerRadiusPower),
      shape.cornerRadiusMin,
      shape.cornerRadiusMax,
    );
    const radius = Math.min(wanted, (Math.min(inLen, outLen) * shape.cornerEdgeShare) / half);
    if (radius < shape.cornerRadiusMin) {
      return null;
    }
    const tangent = radius * half;
    const side = Math.sign(cross);
    const sx = c.x - ix * tangent;
    const sz = c.z - iz * tangent;
    const cx = sx - iz * side * radius;
    const cz = sz + ix * side * radius;
    const steps = Math.max(2, Math.ceil((radius * turn) / shape.outlineStep));
    const arc: Vec3[] = [];
    for (let k = 0; k <= steps; k++) {
      const a = (turn * k) / steps;
      const cos = Math.cos(a);
      const sin = Math.sin(a) * side;
      const rx = sx - cx;
      const rz = sz - cz;
      arc.push({ x: cx + rx * cos - rz * sin, y: 0, z: cz + rx * sin + rz * cos });
    }
    arcs.push(arc);
  }

  // 直道上也按同样的间距补点:样条穿过疏密突变的点会甩出一个结。
  const outline: Vec3[] = [];
  for (let i = 0; i < count; i++) {
    const arc = arcs[i];
    const next = arcs[(i + 1) % count]?.[0];
    const last = arc?.[arc.length - 1];
    if (arc === undefined || last === undefined || next === undefined) {
      return null;
    }
    outline.push(...arc);
    const gap = Math.hypot(next.x - last.x, next.z - last.z);
    const fill = Math.max(1, Math.round(gap / shape.outlineStep));
    for (let k = 1; k < fill; k++) {
      outline.push({ x: lerp(last.x, next.x, k / fill), y: 0, z: lerp(last.z, next.z, k / fill) });
    }
  }
  return outline;
}

/**
 * 闭合折线上的重复三点平均。直道直接接圆弧时曲率是跳变的,方向盘要瞬间打到位;
 * 真实赛道在中间有一段缓和曲线,模糊一下就有了。
 */
function blurClosed(points: readonly Vec3[], passes: number): Vec3[] {
  const count = points.length;
  let current = points.map((p) => ({ ...p }));
  for (let pass = 0; pass < passes; pass++) {
    const source = current;
    current = source.map((p, i) => {
      const a = source[(i - 1 + count) % count] ?? p;
      const b = source[(i + 1) % count] ?? p;
      return {
        x: (a.x + b.x) * 0.25 + p.x * 0.5,
        y: 0,
        z: (a.z + b.z) * 0.25 + p.z * 0.5,
      };
    });
  }
  return current;
}

interface Relief {
  /** 每个谐波一对:幅度(米)与相位。第 k 项绕一圈 k + 1 个周期。 */
  waves: { amplitude: number; phase: number }[];
}

function drawRelief(rng: Rng, tameness: number, shape: TrackShape): Relief {
  return {
    waves: shape.reliefAmplitudes.map((amplitude) => ({
      amplitude: amplitude * tameness * rng.range(0.5, 1),
      phase: rng.range(0, Math.PI * 2),
    })),
  };
}

/** 主直道是平的(起步不溜车、维修道不歪),离它越远起伏越完整。 */
function applyRelief(points: Vec3[], relief: Relief, control: readonly Vec3[], shape: TrackShape): void {
  const a = control[0];
  const b = control[1];
  if (a === undefined || b === undefined) {
    return;
  }
  const count = points.length;
  for (let i = 0; i < count; i++) {
    const p = points[i];
    if (p === undefined) {
      continue;
    }
    const u = (i / count) * Math.PI * 2;
    let y = 0;
    relief.waves.forEach((wave, k) => {
      y += wave.amplitude * Math.sin(u * (k + 1) + wave.phase);
    });
    const along = clamp((p.z - a.z) / (b.z - a.z), 0, 1);
    const away = Math.hypot(p.x - a.x, p.z - (a.z + (b.z - a.z) * along));
    p.y = y * smoothstep(shape.reliefFlatNear, shape.reliefFlatFar, away);
  }
}

/** 山路起伏大,一处太陡就把整条路按比例放缓;重抽控制点的话会连弯一起抽平(见 `tameness`)。 */
function easeRelief(points: Vec3[], spacing: number, most: number): void {
  let steepest = 0;
  points.forEach((p, i) => {
    steepest = Math.max(steepest, Math.abs((points[(i + 1) % points.length] as Vec3).y - p.y) / spacing);
  });
  if (steepest > most) for (const p of points) p.y *= most / steepest;
}

/**
 * 飞坡:直一点、平一点的地方鼓起一道坎,开到九十以上四个轮子会离地。位置按路形挑,不取随机数;
 * 两道之间至少隔 `JUMP.every` 米,起终点附近不放。
 */
function addJumps(points: Vec3[], spacing: number, most: number): void {
  const n = points.length;
  const at = (i: number): Vec3 => points[((i % n) + n) % n] as Vec3;
  const reach = Math.round(JUMP.clear / spacing);
  const turn = (i: number): number => {
    const [a, b, c] = [at(i - 3), at(i), at(i + 3)];
    const cross = (b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x);
    return Math.abs(cross) / (Math.hypot(b.x - a.x, b.z - a.z) * Math.hypot(c.x - b.x, c.z - b.z)) / (3 * spacing);
  };
  const spots: { row: number; bend: number }[] = [];
  for (let i = Math.round(JUMP.fromStart / spacing); i < n - Math.round(JUMP.fromStart / spacing); i++) {
    let bend = 0;
    for (let k = -Math.round(reach * 0.6); k <= reach; k++) bend = Math.max(bend, turn(i + k));
    const grade = Math.abs(at(i + 8).y - at(i - 8).y) / (16 * spacing);
    if (bend < JUMP.bend && grade < JUMP.grade) spots.push({ row: i, bend });
  }
  spots.sort((a, b) => a.bend - b.bend || a.row - b.row);
  const chosen: number[] = [];
  for (const { row } of spots) {
    if (chosen.length >= most) break;
    if (chosen.every((other) => Math.abs(other - row) * spacing > JUMP.every)) chosen.push(row);
  }
  const before = points.map((p) => p.y);
  chosen.forEach((row, j) => {
    const height = lerp(JUMP.low, JUMP.high, (j * 0.618) % 1);
    const half = Math.round(JUMP.half / spacing);
    for (let k = -half; k <= half; k++) {
      const p = at(row + k);
      p.y = (before[(row + k + n) % n] as number) + height * Math.cos((k / half) * (Math.PI / 2)) ** 2;
    }
  });
}

/** 两段不相邻的赛道是不是挨得太近,近到护墙和场边设施会叠在一起。 */
function tooClose(points: readonly Vec3[], spacing: number, shape: TrackShape): boolean {
  const count = points.length;
  const skip = Math.ceil(shape.separationArc / spacing);
  const limit = shape.minSeparation * shape.minSeparation;
  for (let i = 0; i < count; i++) {
    const a = points[i];
    for (let j = i + skip; j < count; j++) {
      if (count - (j - i) < skip) {
        break;
      }
      const b = points[j];
      if (a === undefined || b === undefined) {
        continue;
      }
      const dx = a.x - b.x;
      const dz = a.z - b.z;
      if (dx * dx + dz * dz < limit) {
        return true;
      }
    }
  }
  return false;
}

/** 起跑线在主直道上的行号:前面留够冲到一号弯的距离,后面留够进站的引道。 */
function startRow(samples: readonly TrackSample[], control: readonly Vec3[], shape: TrackShape): number {
  const a = control[0];
  const b = control[1];
  if (a === undefined || b === undefined) {
    return 0;
  }
  const x = a.x + (b.x - a.x) * shape.startAlongStraight;
  const z = a.z + (b.z - a.z) * shape.startAlongStraight;
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  samples.forEach((s, i) => {
    const d = Math.hypot(s.x - x, s.z - z);
    if (d < bestDistance) {
      bestDistance = d;
      best = i;
    }
  });
  return best;
}

/**
 * 把整条赛道绕原点转一个角度,让发车时车头不冲着太阳。
 *
 * **逆光作为比赛过程中的一段是加分的,作为开局第一眼是劝退。** 人类试玩后的
 * 原话。所以这里不去动曝光和 bloom 把逆光整个抹掉 —— 那是全局的,会连带压掉
 * 别处的观感。
 *
 * 原来的做法是换一个起点。现在起跑线必须在主直道上(维修道、看台、发车格都要直),
 * 没有第二个地方可换,所以改成转动赛道:朝向本来就是任意的,形状一点不变。
 * 转最小的角度,已经合格就原样返回。
 */
export function alignStartAwayFromSun(
  layout: TrackLayout,
  sunX: number,
  sunZ: number,
): TrackLayout {
  const start = layout.samples[0];
  const horizontal = Math.hypot(sunX, sunZ);
  // 太阳接近正当头时水平分量退化,方位角没有意义,也没有逆光可言。
  if (start === undefined || horizontal < 1e-6) {
    return layout;
  }
  const limit = (TRACK.startSunAvoidance * Math.PI) / 180;
  const cross = sunZ * start.tangentX - sunX * start.tangentZ;
  const dot = sunX * start.tangentX + sunZ * start.tangentZ;
  /** 从太阳方位转到车头方位的有符号角度。 */
  const bearing = Math.atan2(cross, dot);
  if (Math.abs(bearing) >= limit) {
    return layout;
  }
  const turn = (bearing < 0 ? -limit : limit) - bearing;
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  return {
    ...layout,
    control: layout.control.map((p) => ({ x: p.x * cos + p.z * sin, y: p.y, z: p.z * cos - p.x * sin })),
    samples: layout.samples.map((s) => ({
      ...s,
      x: s.x * cos + s.z * sin,
      z: s.z * cos - s.x * sin,
      tangentX: s.tangentX * cos + s.tangentZ * sin,
      tangentZ: s.tangentZ * cos - s.tangentX * sin,
    })),
  };
}

function rotateStart(
  samples: readonly TrackSample[],
  startIndex: number,
  spacing: number,
): TrackSample[] {
  const count = samples.length;
  const rotated: TrackSample[] = [];
  for (let i = 0; i < count; i++) {
    const sample = samples[(startIndex + i) % count];
    if (sample === undefined) {
      throw new RangeError('起点旋转越界');
    }
    // 采样是等弧长的,所以重编 arc 就是重新按下标乘间距,不需要累加。
    rotated.push({ ...sample, arc: i * spacing });
  }
  return rotated;
}

function buildSamples(points: readonly Vec3[], spacing: number, shape: TrackShape): TrackSample[] {
  const count = points.length;
  const samples: TrackSample[] = [];

  for (let i = 0; i < count; i++) {
    const current = points[i];
    const next = points[(i + 1) % count];
    const prev = points[(i - 1 + count) % count];
    if (current === undefined || next === undefined || prev === undefined) {
      throw new RangeError('重采样点数不足');
    }

    // 用前后两点的中心差分求切线,比只看下一个点稳,弯道里不会抖。
    let tx = next.x - prev.x;
    let tz = next.z - prev.z;
    const length = Math.hypot(tx, tz) || 1;
    tx /= length;
    tz /= length;

    samples.push({
      x: current.x,
      y: current.y,
      z: current.z,
      tangentX: tx,
      tangentZ: tz,
      bank: 0,
      arc: i * spacing,
    });
  }

  applyBanking(samples, spacing, shape);
  return samples;
}

/**
 * 由曲率推侧倾:半径越小倾得越狠,方向朝弯心。
 *
 * 形式借用「无侧向摩擦时刚好平衡」的理想侧倾角 `atan(v² / (r·g))`,但参考速度
 * 是造型参数而不是真实速度 —— 理由见 tuning.ts 里 bankReferenceSpeed 的注释。
 */
function applyBanking(samples: TrackSample[], spacing: number, shape: TrackShape): void {
  const count = samples.length;
  const designSpeed = shape.bankReferenceSpeed;

  for (let i = 0; i < count; i++) {
    const prev = samples[(i - 1 + count) % count];
    const current = samples[i];
    const next = samples[(i + 1) % count];
    if (prev === undefined || current === undefined || next === undefined) {
      continue;
    }

    const ax = current.x - prev.x;
    const az = current.z - prev.z;
    const bx = next.x - current.x;
    const bz = next.z - current.z;

    // 叉积的 y 分量给出转向方向:俯视逆时针(左转)为正。
    const cross = az * bx - ax * bz;
    const chord = Math.hypot(next.x - prev.x, next.z - prev.z);
    const a = Math.hypot(ax, az);
    const b = Math.hypot(bx, bz);
    const area = Math.abs(cross) / 2;

    // 外接圆半径 R = abc / (4A);近似直线时 area 趋零,半径趋无穷,侧倾也趋零。
    const radius = area > 1e-9 ? (a * b * chord) / (4 * area) : Number.POSITIVE_INFINITY;
    const ideal = Math.atan((designSpeed * designSpeed) / (radius * VEHICLE.gravity));

    // 左转时弯心在左,外侧是右侧,所以右侧要抬高 —— 与 bank 正方向一致。
    current.bank = Math.sign(cross) * Math.min(ideal, shape.maxBank);
  }

  smoothBanking(samples, shape);
  // 用重采样后的**实际**间距,不是 shape.spacing —— 两者差千分之一,
  // 而变化率上界是按间距推的,用错会让下游的保证差那么一点点。
  limitBankRate(samples, spacing, shape);
}

/**
 * 限制侧倾沿赛道的变化率。
 *
 * 前向和反向各扫一遍并夹住相邻差值,重复几轮让约束绕过闭环的接缝传播开。
 * 每一步只会把值往下压,所以单调收敛,不会来回震荡。
 */
function limitBankRate(samples: TrackSample[], spacing: number, shape: TrackShape): void {
  const count = samples.length;
  const maxDelta = shape.maxBankRatePerMeter * spacing;

  for (let round = 0; round < 6; round++) {
    for (let i = 0; i < count; i++) {
      clampAgainst(samples, i, (i - 1 + count) % count, maxDelta);
    }
    for (let i = count - 1; i >= 0; i--) {
      clampAgainst(samples, i, (i + 1) % count, maxDelta);
    }
  }
}

function clampAgainst(
  samples: TrackSample[],
  index: number,
  neighbourIndex: number,
  maxDelta: number,
): void {
  const current = samples[index];
  const neighbour = samples[neighbourIndex];
  if (current === undefined || neighbour === undefined) {
    return;
  }
  const low = neighbour.bank - maxDelta;
  const high = neighbour.bank + maxDelta;
  current.bank = current.bank < low ? low : current.bank > high ? high : current.bank;
}

/**
 * 沿赛道把侧倾抹平。
 *
 * 逐点算出来的理想侧倾在弯道进出口是阶跃的,车压上去会被直接弹起来。
 * 真实赛道的侧倾也是渐变的(过渡段),所以这一步不是美化而是必需。
 */
function smoothBanking(samples: TrackSample[], shape: TrackShape): void {
  const count = samples.length;
  const buffer = new Float64Array(count);

  for (let pass = 0; pass < shape.bankSmoothingPasses; pass++) {
    for (let i = 0; i < count; i++) {
      const prev = samples[(i - 1 + count) % count]?.bank ?? 0;
      const current = samples[i]?.bank ?? 0;
      const next = samples[(i + 1) % count]?.bank ?? 0;
      buffer[i] = prev * 0.25 + current * 0.5 + next * 0.25;
    }
    for (let i = 0; i < count; i++) {
      const sample = samples[i];
      if (sample !== undefined) {
        sample.bank = buffer[i] ?? 0;
      }
    }
  }
}
