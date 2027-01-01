import { existsSync, readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { type InputFrame, createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import { RALLY_SPEC } from '../../src/game/carSpec';
import { gravelBump } from '../../src/game/gravelBump';
import type { GroundHit, GroundQuery } from '../../src/game/groundQuery';
import { PACE_CLIPS, PaceReader, spoken, writePaceNotes } from '../../src/game/paceNotes';
import { Physics, initPhysics } from '../../src/game/physics';
import { RacingPilot } from '../../src/game/racingPilot';
import { RALLY_STAGES } from '../../src/game/rallyStages';
import { generateTrack } from '../../src/game/trackLayout';
import { RALLY_ROAD } from '../../src/game/tuning';
import { Vehicle } from '../../src/game/vehicle';
import { World } from '../../src/game/world';
import { planGalleries } from '../../src/gfx/rallyStage';
import { Banks } from '../../src/gfx/stageBank';
import { type TreeKit, twigGeometry } from '../../src/gfx/nearTrees';
import { planTimber } from '../../src/gfx/stageTimber';
import { planCliffs, planRocks } from '../../src/gfx/stageRocks';
import { Course } from '../../src/game/course';

const layoutOf = (seed: number): ReturnType<typeof generateTrack> => {
  const rng = new Rng(seed);
  rng.fork();
  rng.fork();
  return generateTrack(rng.fork(), RALLY_ROAD);
};

beforeAll(() => initPhysics());

describe('拉力赛段', () => {
  it.each(RALLY_STAGES)('$name:一台车跑完一趟就结算,时间和目标对得上', ({ seed, target }) => {
    const world = new World(new Rng(seed), 'rally', { skipCountdown: true });
    const { track, vehicle, session } = world;
    if (track === null || session === null) throw new Error('没有赛段');
    expect(world.pitLane).toBeNull();
    expect(track.totalLength).toBeGreaterThan(4500);
    const pilot = new RacingPilot(track, 1);
    const input = createInputFrame();
    let bumps = 0;
    for (let i = 0; i < 60 * target * 1.1 && session.phase !== 'finished'; i++) {
      pilot.drive(vehicle, input, []);
      world.update(input, 1 / 60);
      if (vehicle.wallNormalSpeed > 1) bumps++;
    }
    expect(session.phase).toBe('finished');
    expect(session.results).toHaveLength(1);
    const time = session.results[0]?.time ?? 0;
    expect(time).toBeGreaterThan(target * 0.88);
    expect(time).toBeLessThan(target);
    expect(bumps).toBe(0);
    expect(world.race?.bestLapTime ?? 0).toBeGreaterThan(0);
  });

  it('整条路是砂石:滑,但不拖车;路外才是松土', () => {
    const world = new World(new Rng(5), 'rally', { skipCountdown: true });
    // 第一帧悬挂还没压实,可能有一个轮子不吃重。
    for (let i = 0; i < 30; i++) world.update(createInputFrame(), 1 / 60);
    expect(world.vehicle.onTrack).toBe(true);
    expect(world.vehicle.looseShare).toBe(0);
    expect(world.vehicle.wheelViews.every((w) => w.dusty === 1)).toBe(true);
  });
});

describe('路书', () => {
  it.each(RALLY_STAGES)('$name:按顺序、不重叠,慢弯和快弯都有,录音都在', ({ seed }) => {
    const notes = writePaceNotes(layoutOf(seed));
    expect(notes.length).toBeGreaterThan(35);
    notes.forEach((note, i) => i > 0 && expect(note.start).toBeGreaterThan(notes[i - 1]!.end));
    expect(new Set(notes.map(({ grade }) => grade)).size).toBeGreaterThanOrEqual(5);
    expect(notes.at(-1)?.then).toBeNull();
    for (const note of notes) for (const clip of spoken(note)) expect(PACE_CLIPS).toContain(clip);
  });

  it('录音文件齐', () => {
    for (const name of PACE_CLIPS) expect(existsSync(`public/sounds/codriver/${name}.mp3`), name).toBe(true);
  });

  it('每条只念一次、都在进弯前;重开之后从头念', () => {
    const layout = layoutOf(5);
    const notes = writePaceNotes(layout);
    const reader = new PaceReader(notes);
    const run = (): number => {
      let said = 0;
      let quiet = 0;
      for (let t = 0; t * 22 < layout.totalLength; t += 1 / 60) {
        const arc = t * 22;
        const note = reader.update(arc, 22, t < quiet);
        if (note === null) continue;
        expect(note.start).toBeGreaterThan(arc);
        said++;
        quiet = t + 1.9;
      }
      return said;
    };
    expect(run()).toBeGreaterThan(notes.length * 0.9);
    expect(run()).toBeGreaterThan(notes.length * 0.9);
  });
});

it('观众不站在路上,也不只在起点', () => {
  const world = new World(new Rng(20), 'rally', { skipCountdown: true });
  const course = (world as unknown as { course: Parameters<typeof planGalleries>[0] }).course;
  expect(planGalleries(course).length).toBeGreaterThan(8);
});

describe('路边没有看不见的墙', () => {
  it.each([5, 55, 20])('赛段 %i:挡车的东西离路肩都有一段,观众前面是软的草捆', (seed) => {
    const world = new World(new Rng(seed), 'rally', { skipCountdown: true });
    const { course } = world as unknown as { course: Course };
    const solid = course.obstacles!.items;
    // 龙门的两条腿本来就立在路边,看得见。
    const close = solid.filter((o) => o.top - course.groundHeightAt(o.x, o.z) < 4.5 && course.surfaceEdgeDistance(o.x, o.z) - o.r < 2.2);
    expect(close).toEqual([]);
    expect(solid.filter((o) => o.soft).length).toBeGreaterThan(200);
  });
});

describe('赛段两边的坎和石头', () => {
  const course = new Course(layoutOf(55), new Rng(55), null);

  it('靠山一侧起坎,另一侧是草沟或平肩,压得过去;外沿回到地面,起终点接得上', () => {
    const banks = new Banks(course, '荒漠');
    const n = course.layout.samples.length;
    let walled = 0;
    let open = 0;
    let both = 0;
    for (let row = 0; row < n; row += 7) {
      const tops = ([-1, 1] as const).map((side) => {
        expect(Math.abs(banks.rise(row, side, 0))).toBeLessThan(0.2);
        return Math.max(...[0.8, 1.2, 1.8, 2.6, 3.4].map((out) => banks.rise(row, side, out)));
      });
      for (const top of tops) {
        expect(top).toBeLessThan(5);
        if (top > 0.5) walled++;
        if (top < 0.15) open++;
      }
      if (Math.min(...tops) > 0.5) both++;
    }
    expect(walled).toBeGreaterThan(20);
    expect(open).toBeGreaterThan(walled);
    expect(both).toBeLessThan(walled * 0.1);
    expect(banks.rise(n - 0.01, 1, 1)).toBeCloseTo(banks.rise(0, 1, 1), 1);
    const g = banks.geometry(1, 0, 40);
    // 正面朝上:反了的话整条坎会被剔除掉。
    const normal = g.getAttribute('normal');
    let up = 0;
    for (let i = 0; i < normal.count; i++) up += normal.getY(i);
    expect(up / normal.count).toBeGreaterThan(0.3);
  });

  it.each(['荒漠', '高原岩地', '火山'])('%s:大石头和崖壁都不碰路面', (theme) => {
    const banks = new Banks(course, theme);
    const cliffs = planCliffs(course, theme, banks, []);
    expect(cliffs.length).toBeGreaterThan(20);
    for (const c of cliffs) expect(course.surfaceEdgeDistance(c.x, c.z)).toBeGreaterThan(c.size * 0.5);
    const rocks = planRocks(course, theme, banks);
    expect(rocks.length).toBeGreaterThan(1000);
    // 路边的碎石只有拳头大,压得过去。
    for (const r of rocks) if (course.surfaceEdgeDistance(r.x, r.z) < 0) expect(r.size).toBeLessThan(0.2);
  });

  it('素材齐', () => {
    expect(existsSync('public/models/rocks.glb')).toBe(true);
    for (const name of ['sandy_gravel_02', 'rocky_trail', 'brown_mud_dry', 'rock_face_03']) {
      for (const kind of ['color', 'normal', 'height']) expect(existsSync(`public/textures/stage/${name}-${kind}.webp`)).toBe(true);
    }
  });
});

describe('砂石路上的悬挂和轮胎', () => {
  const drive = (car: Vehicle, seconds: number, set: Partial<InputFrame>): void => {
    const input = { ...createInputFrame(), ...set };
    for (let i = 0; i < seconds * 60; i++) car.update(input, 1 / 60);
  };
  /** 平的砂石场。`packed` 给 0 就是柏油场。 */
  const pad = (packed: number): GroundQuery => ({
    sample(_x: number, z: number, out: GroundHit) {
      Object.assign(out, { height: 0, normalX: 0, normalY: 1, normalZ: 0, lateral: 0.5, arc: z + 4000, onTrack: true, loose: 0, packed, inPit: false, tangentX: 0, tangentZ: 1, wallLeft: -Infinity, wallRight: Infinity });
    },
  });
  const at80 = (packed: number): Vehicle => {
    const car = new Vehicle(pad(packed), new Physics(), undefined, RALLY_SPEC);
    car.reset(0, 0, 0);
    for (let i = 0; i < 1200 && car.groundSpeed < 80 / 3.6; i++) drive(car, 1 / 60, { throttle: 1 });
    return car;
  };
  const slip = (car: Vehicle): number => (Math.abs(Math.atan2(car.lateralSpeed, car.groundSpeed)) * 180) / Math.PI;

  it('满油满舵甩得起来,松手两秒半收得回来', () => {
    const car = at80(1);
    drive(car, 1, { throttle: 1, steer: 1 });
    expect(slip(car)).toBeGreaterThan(10);
    drive(car, 2.5, { throttle: 0.5 });
    expect(slip(car)).toBeLessThan(4);
    expect(car.groundSpeed).toBeGreaterThan(12);
  });

  it('路面的坑洼只在砂石上:柏油上四个轮子不动', () => {
    const travel = (packed: number): number => {
      const car = at80(packed);
      // 先等松油门那一下的俯仰过去。
      drive(car, 1.5, { throttle: 0.3 });
      let low = Infinity;
      let high = 0;
      for (let i = 0; i < 120; i++) {
        drive(car, 1 / 60, { throttle: 0.3 });
        for (const wheel of car.wheelViews) {
          low = Math.min(low, wheel.length);
          high = Math.max(high, wheel.length);
        }
      }
      return high - low;
    };
    expect(travel(1)).toBeGreaterThan(0.04);
    expect(travel(0)).toBeLessThan(0.03);
  });

  it('坑洼有界,左右两侧不一样', () => {
    let most = 0;
    let differ = 0;
    for (let arc = 0; arc < 3000; arc += 0.37) {
      const left = gravelBump(arc, -0.9, 0);
      const right = gravelBump(arc, 0.9, 0);
      most = Math.max(most, Math.abs(left), Math.abs(right));
      differ = Math.max(differ, Math.abs(left - right));
    }
    expect(most).toBeLessThan(0.12);
    expect(differ).toBeGreaterThan(0.03);
  });

  it.each(RALLY_STAGES)('$name 有飞坡', ({ seed }) => {
    const { samples, spacing } = layoutOf(seed);
    const k = Math.round(9 / spacing);
    let crests = 0;
    for (let i = k; i < samples.length - k; i++) {
      const drop = samples[i]!.y - (samples[i - k]!.y + samples[i + k]!.y) / 2;
      const near = samples[i]!.y * 2 - samples[i - 1]!.y - samples[i + 1]!.y;
      if (drop > 0.35 && near > 0 && drop >= samples[i - 1]!.y - (samples[i - k - 1]?.y ?? 0) / 2 - samples[i + k - 1]!.y / 2 && drop > samples[i + 1]!.y - samples[i - k + 1]!.y / 2 - (samples[i + k + 1]?.y ?? 0) / 2) crests++;
    }
    expect(crests).toBeGreaterThanOrEqual(3);
  });
});

it('木头垛只在林区、不碰路面;荒漠没有', () => {
  const woods = new Course(layoutOf(5), new Rng(5), null);
  const piles = planTimber(woods, '高原岩地', []);
  expect(piles.length).toBeGreaterThan(5);
  for (const p of piles) expect(woods.surfaceEdgeDistance(p.x, p.z)).toBeGreaterThan(2.5);
  expect(planTimber(woods, '荒漠', [])).toHaveLength(0);
});

it('近处立体的树:素材齐,枝条都在图集里、在树的范围里', () => {
  const kits = JSON.parse(readFileSync('public/models/trees/near.json', 'utf8')) as Record<string, TreeKit>;
  expect(Object.keys(kits).sort()).toEqual(['ash', 'fir', 'jacaranda', 'olive', 'spruce']);
  expect(existsSync('public/models/trees/wood.glb')).toBe(true);
  for (const [name, kit] of Object.entries(kits)) {
    for (const kind of ['near-color', 'near-mask', 'near-normal', 'bark']) expect(existsSync(`public/models/trees/${name}-${kind}.webp`), `${name}-${kind}`).toBe(true);
    for (const cell of kit.cells) for (const v of cell) expect(v >= 0 && v <= 1).toBe(true);
    const shape = twigGeometry(kit, 16);
    expect(shape.index?.count).toBe(kit.twigs.length * 12);
    shape.computeBoundingBox();
    const box = shape.boundingBox!;
    expect(box.min.y).toBeGreaterThan(-1.5);
    expect(box.max.y).toBeLessThan(30);
    expect(box.max.x - box.min.x).toBeGreaterThan(1.5);
  }
});
