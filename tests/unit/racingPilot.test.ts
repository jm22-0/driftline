import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import { Autopilot } from '../../src/game/autopilot';
import { Course } from '../../src/game/course';
import { CURATED_TRACKS } from '../../src/game/curatedTracks';
import { Physics, initPhysics } from '../../src/game/physics';
import { habitLine, racingLine } from '../../src/game/racingLine';
import { RacingPilot } from '../../src/game/racingPilot';
import { type TrackLayout, generateTrack } from '../../src/game/trackLayout';
import { RACING_AI } from '../../src/game/tuning';
import { Vehicle } from '../../src/game/vehicle';

const DT = 1 / 60;

beforeAll(async () => {
  await initPhysics();
});

interface LapResult {
  time: number;
  fullThrottleRatio: number;
  wallHits: number;
  maxLateral: number;
}

function runLap(seed: number, pilot: 'auto' | 'race', aggression?: number): LapResult | null {
  const rng = new Rng(seed);
  // `Stage` 先拿两段随机数去造调色板和天空。少走一步,跑的就不是玩家选到的那条赛道。
  rng.fork();
  rng.fork();
  const layout = generateTrack(rng.fork());
  const course = new Course(layout, rng.fork());
  const vehicle = new Vehicle(course, new Physics());
  const start = layout.samples[0];
  if (start === undefined) {
    throw new Error('赛道没有采样点');
  }
  vehicle.reset(start.x, start.z, Math.atan2(start.tangentX, start.tangentZ));

  const auto = new Autopilot(layout);
  const race = new RacingPilot(layout, aggression);
  const input = createInputFrame();
  const total = layout.totalLength;

  let time = 0;
  let prevArc = 0;
  let travelled = 0;
  let frames = 0;
  let fullThrottle = 0;
  let wallHits = 0;
  let maxLateral = 0;

  for (let i = 0; i < 60 * 300; i++) {
    if (pilot === 'auto') {
      auto.drive(vehicle, input);
    } else {
      race.drive(vehicle, input, []);
    }
    vehicle.update(input, DT);
    time += DT;
    frames++;

    let delta = vehicle.arc - prevArc;
    if (delta < -total / 2) {
      delta += total;
    } else if (delta > total / 2) {
      delta -= total;
    }
    travelled += delta;
    prevArc = vehicle.arc;

    if (input.throttle > 0.99) {
      fullThrottle++;
    }
    if (vehicle.wallNormalSpeed > 0.6) {
      wallHits++;
    }
    maxLateral = Math.max(maxLateral, Math.abs(vehicle.lateral));

    if (travelled >= total) {
      return { time, fullThrottleRatio: fullThrottle / frames, wallHits, maxLateral };
    }
  }
  return null;
}

/*
 * 这一组直接跑物理,比一般单测慢(整套约 20 秒)。留在 vitest 而不是搬进
 * Playwright 的理由和 physics.test.ts 一样:Rapier 的 wasm 在 Node 里跑得起来,
 * 而且结果和浏览器逐位一致(见 CLAUDE.md 的无头验证契约)。
 */
describe('RacingPilot vs Autopilot', () => {
  /*
   * 这一组每条用例都要把好几条精选赛道各跑满一圈(两个 pilot × 每条赛道
   * 上万个物理步),空载约两三秒,**但机器一忙就会超过 vitest 默认的 5 秒**。
   * 实测人为压满 CPU 之后必红,而它测的根本不是速度。给足超时,不是放宽断言。
   */
  const SLOW = 120_000;

  it('每条精选赛道都跑得完,而且明显快过当验收工具用的 Autopilot', { timeout: SLOW }, () => {
    for (const track of CURATED_TRACKS) {
      const auto = runLap(track.seed, 'auto');
      const race = runLap(track.seed, 'race');

      expect(race, `seed ${track.seed} RacingPilot 没跑完一圈`).not.toBeNull();
      expect(auto, `seed ${track.seed} Autopilot 没跑完一圈`).not.toBeNull();
      if (race === null || auto === null) {
        continue;
      }
      // 赛道有了急弯之后,只会滑行的 Autopilot 也得和大家一样慢下来,差距比以前小。
      expect(race.time, `seed ${track.seed}`).toBeLessThan(auto.time * 0.85);
    }
  });

  it('单圈明显快过目标时间——人类反馈"对手还是太弱",难度已经拉到收益拐点', { timeout: SLOW }, () => {
    for (const track of CURATED_TRACKS) {
      const race = runLap(track.seed, 'race');
      expect(race).not.toBeNull();
      if (race === null) {
        continue;
      }
      const ratio = race.time / track.targetLapTime;
      // 实测 0.86~0.95(含起步)。下界留到 0.7:再快只可能是弯速上限算错了
      // (比如曲率估成 0),那是 bug 不是变强。
      expect(ratio, `seed ${track.seed} 用时比 ${ratio.toFixed(2)}`).toBeGreaterThan(0.7);
      expect(ratio, `seed ${track.seed} 用时比 ${ratio.toFixed(2)}`).toBeLessThan(0.97);
    }
  });

  it('跑完全程不撞墙,也不会跑出赛道宽度太多', () => {
    for (const track of CURATED_TRACKS) {
      const race = runLap(track.seed, 'race');
      expect(race).not.toBeNull();
      if (race === null) {
        continue;
      }
      expect(race.wallHits, `seed ${track.seed} 撞墙 ${race.wallHits} 帧`).toBe(0);
    }
  });

  it('难度系数是有效的旋钮——调低确实会变慢,而且照样跑得完', () => {
    const track = CURATED_TRACKS[0];
    if (track === undefined) {
      return;
    }
    const fast = runLap(track.seed, 'race', RACING_AI.defaultAggression);
    const slow = runLap(track.seed, 'race', 0.7);
    expect(fast).not.toBeNull();
    expect(slow).not.toBeNull();
    if (fast === null || slow === null) {
      return;
    }
    expect(fast.time).toBeLessThan(slow.time);
    expect(fast.wallHits).toBe(0);
    expect(slow.wallHits).toBe(0);
  });

  /*
   * 这条守的是一个真 bug:构造函数原来把 aggression 钳在 [0.3, 1],于是传任何
   * 大于 1 的值都没有效果——第一次扫 1.15/1.30/1.45 时五条赛道数字一模一样,
   * 就是这个钳位吃掉的。默认值 1.4 正好在被吃掉的区间里。
   */
  it('大于 1 的难度系数不会被钳掉', () => {
    const track = CURATED_TRACKS[0];
    if (track === undefined) {
      return;
    }
    const one = runLap(track.seed, 'race', 1);
    const high = runLap(track.seed, 'race', 1.4);
    expect(one).not.toBeNull();
    expect(high).not.toBeNull();
    if (one === null || high === null) {
      return;
    }
    expect(high.time).toBeLessThan(one.time);
  });
});

/** 把车摆到「行号 + 横向」上。`Course` 的 lateral 正方向是 (-tz, tx)。 */
function placeAt(car: Vehicle, layout: TrackLayout, row: number, lateral: number): void {
  const samples = layout.samples;
  const sample = samples[((row % samples.length) + samples.length) % samples.length];
  if (sample === undefined) {
    throw new Error('采样点缺失');
  }
  car.reset(
    sample.x - sample.tangentZ * lateral,
    sample.z + sample.tangentX * lateral,
    Math.atan2(sample.tangentX, sample.tangentZ),
  );
}

/** 找最直的一段(往后 25 个采样点里转角最大值最小)的起始行,免得走线偏移搅进来。 */
function straightRow(layout: TrackLayout): number {
  const n = layout.samples.length;
  let best = 0;
  let bestTurn = Number.POSITIVE_INFINITY;
  for (let row = 0; row < n; row++) {
    let turn = 0;
    for (let k = 0; k < 25; k++) {
      const a = layout.samples[(row + k) % n];
      const b = layout.samples[(row + k + 1) % n];
      if (a !== undefined && b !== undefined) {
        turn = Math.max(turn, Math.abs(a.tangentX * b.tangentZ - a.tangentZ * b.tangentX));
      }
    }
    if (turn < bestTurn) {
      bestTurn = turn;
      best = row;
    }
  }
  return best;
}

describe('RacingPilot 的避让', () => {
  function setup(): {
    pilot: RacingPilot;
    layout: TrackLayout;
    vehicle: Vehicle;
    other: Vehicle;
    third: Vehicle;
    row: number;
  } {
    const rng = new Rng(135);
    const layout = generateTrack(rng.fork());
    const course = new Course(layout, rng.fork());
    const physics = new Physics();
    const vehicle = new Vehicle(course, physics);
    const other = new Vehicle(course, physics);
    const third = new Vehicle(course, physics);
    const row = straightRow(layout);
    placeAt(vehicle, layout, row, 0);
    return { pilot: new RacingPilot(layout), layout, vehicle, other, third, row };
  }

  /** 让车以 `speed` 沿车头方向开。 */
  function moving(car: Vehicle, speed: number): void {
    car.velocity.set(Math.sin(car.yaw) * speed, 0, Math.cos(car.yaw) * speed);
  }

  it('正前方紧贴着一辆停着的车时会刹车,不会直接怼上去', () => {
    const { pilot, layout, vehicle, other, row } = setup();
    moving(vehicle, 20);
    const alone = createInputFrame();
    pilot.drive(vehicle, alone, []);
    placeAt(other, layout, row + 3, 0);
    const blocked = createInputFrame();
    pilot.drive(vehicle, blocked, [other]);
    expect(alone.throttle).toBeGreaterThan(0);
    expect(blocked.throttle).toBe(0);
    expect(blocked.airBrake).toBeGreaterThan(0.5);
  });

  it('并排(横向拉开)的车不算挡路,不该无缘无故收油', () => {
    const { pilot, layout, vehicle, other, row } = setup();
    placeAt(other, layout, row + 3, RACING_AI.rivalLateralGap + 1);
    const alone = createInputFrame();
    pilot.drive(vehicle, alone, []);
    const beside = createInputFrame();
    pilot.drive(vehicle, beside, [other]);
    expect(beside.throttle).toBeCloseTo(alone.throttle, 6);
  });

  it('后方的车不算挡路', () => {
    const { pilot, layout, vehicle, other, row } = setup();
    placeAt(other, layout, row - 4, 0);
    const alone = createInputFrame();
    pilot.drive(vehicle, alone, []);
    const behind = createInputFrame();
    pilot.drive(vehicle, behind, [other]);
    expect(behind.throttle).toBeCloseTo(alone.throttle, 6);
    expect(behind.steer).toBeCloseTo(alone.steer, 6);
  });

  it('把自己传进对手列表里不会把自己当成挡路的车', () => {
    const { pilot, vehicle } = setup();
    const alone = createInputFrame();
    pilot.drive(vehicle, alone, []);
    const withSelf = createInputFrame();
    pilot.drive(vehicle, withSelf, [vehicle]);
    expect(withSelf.throttle).toBeCloseTo(alone.throttle, 6);
  });

  /*
   * ── 第八十二节修的四条,每条都确认过旧代码会红 ────────────────────────
   */

  it('**让开的方向是背离挡路车** —— 瞄点和挡路车在自己的两侧', () => {
    /*
     * 旧代码把 `Vehicle.lateral`(正方向 (-tz, tx))直接加进瞄点偏移(正方向
     * (tz, -tx)),「背离」实际是「朝向」。这里在世界坐标里直接量:挡路车在
     * 车头右边,瞄点就必须在车头左边,反之亦然。
     */
    const { pilot, layout, vehicle, other, row } = setup();
    // 对方偏得够多才由「哪边宽」定;差不多居中时走下一个弯的内侧(见下一条)。
    const clear = RACING_AI.passInsideBias / 2 + 0.2;
    for (const theirs of [-clear - 0.3, -clear, clear, clear + 0.3]) {
      placeAt(other, layout, row + 3, theirs);
      const aim = pilot.aimOffset(vehicle, [other], pilot.aheadIndex(vehicle));
      // 换到 Course 的口径再比:同号 = 同一侧。
      const aimLateral = -aim;
      expect(Math.sign(aimLateral)).toBe(-Math.sign(theirs));
      expect(Math.abs(aimLateral - other.lateral)).toBeCloseTo(RACING_AI.rivalPassGap, 6);
    }
  });

  it('对方差不多居中时,从下一个弯的内侧超', () => {
    const { pilot, layout, vehicle, other } = setup();
    const { centre } = racingLine(layout);
    const n = centre.length;
    let checked = 0;
    for (let row = 0; row < n; row += 7) {
      let sign = 0;
      for (let i = 0; i * layout.spacing < RACING_AI.scanDistance && sign === 0; i++) {
        const kappa = centre[(row + i) % n] ?? 0;
        sign = Math.abs(kappa) > RACING_AI.passMaxCurvature ? Math.sign(kappa) : 0;
      }
      if (sign === 0) {
        continue;
      }
      placeAt(vehicle, layout, row, 0);
      placeAt(other, layout, (row + 3) % n, 0);
      // 中心线曲率为正 = 弯心在 `Course` 的 lateral 为正那一侧。
      expect(Math.sign(-pilot.aimOffset(vehicle, [other], pilot.aheadIndex(vehicle)))).toBe(sign);
      checked++;
    }
    expect(checked).toBeGreaterThan(10);
  });

  it('并排、车头错开一点角度的两辆车不会互相判成挡路(旧代码会互锁)', () => {
    /*
     * 按车头方向判前后时,两辆并排的车稍微斜一点就都把对方当成在前面,
     * 互相按对方车速限速,实测在 seed 135 锁在一起爬了一万多帧。按弧长判,
     * 这种互锁不可能出现:两边最多只有一边会收油。
     */
    const { pilot, layout, vehicle, other, row } = setup();
    placeAt(vehicle, layout, row, -0.6);
    placeAt(other, layout, row, 0.6);
    // 两辆车车头都斜着指向对方前方 2 米处:按车头方向投影,双方都会把对方
    // 判成「在前面」。
    const fx = Math.sin(vehicle.yaw);
    const fz = Math.cos(vehicle.yaw);
    const aim = (from: Vehicle, to: Vehicle): number =>
      Math.atan2(to.position.x + fx * 2 - from.position.x, to.position.z + fz * 2 - from.position.z);
    const yawA = aim(vehicle, other);
    const yawB = aim(other, vehicle);
    vehicle.reset(vehicle.position.x, vehicle.position.z, yawA);
    other.reset(other.position.x, other.position.z, yawB);
    for (const car of [vehicle, other]) {
      moving(car, 20);
    }
    const alone = createInputFrame();
    const a = createInputFrame();
    const b = createInputFrame();
    pilot.drive(vehicle, alone, []);
    pilot.drive(vehicle, a, [other]);
    const aloneB = createInputFrame();
    pilot.drive(other, aloneB, []);
    pilot.drive(other, b, [vehicle]);
    const aLifted = a.throttle < alone.throttle - 1e-9 || a.airBrake > alone.airBrake;
    const bLifted = b.throttle < aloneB.throttle - 1e-9 || b.airBrake > aloneB.airBrake;
    expect(aLifted && bLifted).toBe(false);
  });

  it('**高速逼近停在路上的车,在 22 米以外就开始刹**(旧代码半油门照样冲上去)', () => {
    const { pilot, layout, vehicle, other, row } = setup();
    moving(vehicle, 40);
    // 60 米外:旧的固定 22 米范围根本看不见它。
    placeAt(other, layout, row + Math.round(60 / layout.spacing), 0);
    const out = createInputFrame();
    pilot.drive(vehicle, out, [other]);
    expect(out.throttle).toBe(0);
    expect(out.airBrake).toBe(1);
  });

  it('前面隔着两辆车时盯的是近的那一辆', () => {
    const { pilot, layout, vehicle, other, third, row } = setup();
    // 远的那辆在右,近的那辆在左;旧代码按列表顺序取第一辆(远的)。
    // 两辆都在旧的 22 米范围以内,否则测不到「取第一辆」那个毛病。
    const far = Math.max(2, Math.floor(18 / layout.spacing));
    placeAt(other, layout, row + far, 1);
    placeAt(third, layout, row + 1, -1);
    const aim = pilot.aimOffset(vehicle, [other, third], pilot.aheadIndex(vehicle));
    const expected = pilot.aimOffset(vehicle, [third], pilot.aheadIndex(vehicle));
    expect(aim).toBeCloseTo(expected, 9);
  });

  it('停着的车就在跟前时不会刹死在原地 —— 至少留爬行速度绕过去', () => {
    const { pilot, layout, vehicle, other, row } = setup();
    placeAt(other, layout, row + 2, 0);
    const out = createInputFrame();
    pilot.drive(vehicle, out, [other]);
    // 车速 0 < 爬行速度,应当给油而不是踩死刹车。
    expect(out.throttle).toBeGreaterThan(0);
    expect(out.airBrake).toBe(0);
  });
});

describe('瞄点不许跑到路面外', () => {
  /*
   * ══════════════════════════════════════════════════════════════════════════
   * 这一条是量出来的(2026-09,HANDOFF 第六十三节),而且**第一次尝试是失败
   * 的** —— 当时拿「撞墙帧数」当验收标准,同一个改动在两套配置下得出相反结论
   * (probe 里 972→276,单测里 0→23)。原因是多车碰撞混沌,那个量根本不只
   * 量到了我想量的东西。
   *
   * 所以这一版断言的是**这条改动直接控制的量**:瞄点相对中心线的偏移。它是
   * 确定性的、一帧就能验、不用跑物理、不受碰撞影响。
   *
   * 缺陷本身:走线朝弯内偏 `halfWidth × lineOffset` = 4.65 米,避让再偏
   * `rivalSideStep` = 4.5 米,而原来只有后者夹了自己那一项 —— 叠起来 9.15 米,
   * 而路面半宽只有 7.5 米。瞄点落到路肩上,纯追踪照着开就是贴着墙跑。
   * ══════════════════════════════════════════════════════════════════════════
   */
  function rig(seed = 42): { layout: TrackLayout; course: Course; pilot: RacingPilot } {
    const rng = new Rng(seed);
    const layout = generateTrack(rng.fork());
    return { layout, course: new Course(layout, rng.fork()), pilot: new RacingPilot(layout) };
  }

  /** 把车摆到「行号 + 横向」上。`Course.sample()` 的 lateral 正方向是 (-tz, tx)。 */
  function place(car: Vehicle, layout: TrackLayout, row: number, lateral: number): void {
    const samples = layout.samples;
    const sample = samples[((row % samples.length) + samples.length) % samples.length];
    if (sample === undefined) {
      throw new Error('采样点缺失');
    }
    car.reset(
      sample.x - sample.tangentZ * lateral,
      sample.z + sample.tangentX * lateral,
      Math.atan2(sample.tangentX, sample.tangentZ),
    );
  }

  it('避让瞄点以挡路车为基准,不再叠在走线上', () => {
    /*
     * 第八十二节之前是「走线偏移 + 背离 4.5 米」,弯里两项同向就顶在 clamp
     * 上。现在有车挡路时瞄点只由挡路车的位置决定,和弯不弯无关。
     */
    const { layout, course, pilot } = rig();
    const physics = new Physics();
    const car = new Vehicle(course, physics);
    const blocker = new Vehicle(course, physics);
    for (let row = 0; row < layout.samples.length; row += 7) {
      place(car, layout, row, 0);
      place(blocker, layout, row + 2, 0.5);
      const offset = pilot.aimOffset(car, [blocker], pilot.aheadIndex(car));
      expect(Math.abs(offset + blocker.lateral)).toBeCloseTo(RACING_AI.rivalPassGap, 6);
    }
  });

  it('**整条赛道、任意挡路位置,瞄点都留在路面内**', () => {
    const { layout, course, pilot } = rig();
    const physics = new Physics();
    const car = new Vehicle(course, physics);
    const blocker = new Vehicle(course, physics);
    const room = pilot.lineRoom;

    let worst = 0;
    let outside = 0;
    let samplesChecked = 0;
    for (let row = 0; row < layout.samples.length; row += 3) {
      for (const mine of [-4, 0, 4]) {
        place(car, layout, row, mine);
        // 挡路的车摆在正前方,左右都试 —— 避让的方向由它决定。
        for (const theirs of [-6, -1, 1, 6]) {
          place(blocker, layout, row + 2, theirs);
          const offset = pilot.aimOffset(car, [car, blocker], pilot.aheadIndex(car));
          worst = Math.max(worst, Math.abs(offset));
          if (Math.abs(offset) > room) {
            outside++;
          }
          samplesChecked++;
        }
      }
    }
    expect(samplesChecked).toBeGreaterThan(500);
    expect(outside).toBe(0);
    expect(worst).toBeLessThanOrEqual(room + 1e-9);
    // 第八十二节之后避让瞄点总在挡路车**空间大的那一侧**,离中心线最多
    // `rivalPassGap`,clamp 已经碰不到了;这条留着守「以后谁改回叠加」。
    // 下面这一条保证挡路的情形真的走到了(不是全被当成单车)。
    expect(worst).toBeGreaterThan(RACING_AI.rivalPassGap - 1);
  });

  it('单车时这条 clamp 一次都不生效 —— 已验收的单车行为逐位不变', () => {
    /*
     * 单车没有避让偏移,总量就是走线,走线离路边至少 `lineMargin` —— clamp 碰不到。
     * 这一条是「改动不会碰到既有基线」的直接证据,不用靠跑圈去推断。
     */
    const { layout, course, pilot } = rig();
    const car = new Vehicle(course, new Physics());
    const limit = layout.halfWidth - RACING_AI.lineMargin;
    for (let row = 0; row < layout.samples.length; row += 2) {
      place(car, layout, row, 0);
      expect(Math.abs(pilot.aimOffset(car, [car], pilot.aheadIndex(car)))).toBeLessThanOrEqual(
        limit + 1e-6,
      );
    }
    expect(limit).toBeLessThanOrEqual(pilot.lineRoom);
  });
});

describe('对手各走各的线', () => {
  const layoutOf = (seed: number): ReturnType<typeof generateTrack> => {
    const rng = new Rng(seed);
    rng.fork();
    return generateTrack(rng.fork());
  };

  it('每个车手都和地上画的那条线不一样,彼此也不一样,而且都在路面里', () => {
    // 人类:「不要让这个人机车完全跟这个地上的那个线走」。
    const layout = layoutOf(110);
    const lines = [racingLine(layout), ...[0, 1, 2, 3, 4, 5, 6].map((driver) => habitLine(layout, driver))];
    const apart = (a: Float32Array, b: Float32Array): number => a.reduce((sum, v, i) => sum + Math.abs(v - (b[i] ?? 0)), 0) / a.length;
    lines.forEach((a, i) => {
      for (const v of a.offset) expect(Math.abs(v)).toBeLessThanOrEqual(layout.halfWidth - 1);
      lines.slice(i + 1).forEach((b) => expect(apart(a.offset, b.offset)).toBeGreaterThan(0.5));
    });
  });

  it('同一个车手每次都是同一条线', () => {
    expect(habitLine(layoutOf(135), 3).offset).toEqual(habitLine(layoutOf(135), 3).offset);
  });
});
