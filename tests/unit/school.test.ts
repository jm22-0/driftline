import { beforeAll, describe, expect, it } from 'vitest';
import { createInputFrame } from '../../src/core/input';
import { FIXED_DT } from '../../src/core/loop';
import { Rng } from '../../src/core/rng';
import { type PitLane, pitBoxCentre } from '../../src/game/pitLane';
import { initPhysics } from '../../src/game/physics';
import { RacingPilot } from '../../src/game/racingPilot';
import { School } from '../../src/game/school';
import { SCHOOL } from '../../src/game/tuning';
import { World } from '../../src/game/world';

const DT = FIXED_DT;

describe('新手教学', () => {
  beforeAll(initPhysics);

  it('照着行车线开一圈就能过前三课;在车位上停下真的有活可干', () => {
    const world = new World(new Rng(SCHOOL.seed), 'race', { skipCountdown: true, alone: true });
    world.startEvent('school');
    const school = world.school as School;
    expect(school.lesson).toBe('launch');
    const { vehicle, track } = world;
    if (track === null) throw new Error('没有赛道');
    const pilot = new RacingPilot(track, 1);
    const input = createInputFrame();
    for (let i = 0; i < 180 * 60 && school.lesson !== 'pit'; i++) {
      pilot.drive(vehicle, input);
      world.update(input, DT);
    }
    expect(school.lesson).toBe('pit');

    for (let i = 0; i < SCHOOL.remark / DT + 2; i++) world.update(createInputFrame(), DT);
    const box = pitBoxCentre(world.pitLane as PitLane);
    const at = track.samples[Math.floor(box.arc / track.spacing)] as (typeof track.samples)[number];
    vehicle.reset(at.x - at.tangentZ * box.lateral, at.z + at.tangentX * box.lateral, Math.atan2(at.tangentX, at.tangentZ));
    for (let i = 0; i < 120 && world.pitStatus.phase !== 'servicing'; i++) world.update(createInputFrame(), DT);
    expect(world.pitStatus.phase).toBe('servicing');
  });

  const fake = (school: School, arc: number, speed: number, lateral = 0, more: object = {}): void =>
    school.update({ arc, speed, lateral, grip: 1, onTrack: true, inPit: false, servicing: false, ...more }, DT);

  it('冲得太快、出了赛道都不算数,还说得出是哪一样;进站要停满再开出来', () => {
    const world = new World(new Rng(SCHOOL.seed), 'race', { skipCountdown: true, alone: true });
    const layout = world.track;
    if (layout === null) throw new Error('没有赛道');
    const school = new School(layout);
    const lap = (speed: number, more: object, done: () => boolean): void => {
      for (let arc = 0; arc < layout.totalLength && !done(); arc += 1) fake(school, arc, speed, 0, more);
    };
    lap(40, {}, () => school.lesson === 'braking');
    lap(80, {}, () => school.remark !== null);
    expect(school.remark).toBe('fast');
    expect(school.count).toBe(0);
    for (let i = 0; i < SCHOOL.remark / DT + 2; i++) fake(school, 0, 0);
    lap(5, { onTrack: false }, () => school.remark !== null);
    expect(school.remark).toBe('wide');

    school.reset();
    school.step = 3;
    fake(school, 0, 20, 0, { inPit: true });
    expect(school.remark).toBeNull();
    fake(school, 0, 0, 0, { inPit: true, servicing: true });
    fake(school, 0, 0, 0, { inPit: true });
    expect(school.remark).toBeNull();
    fake(school, 0, 20);
    expect(school.remark).toBe('good');
    for (let i = 0; i < SCHOOL.remark / DT + 2; i++) fake(school, 0, 20);
    expect(school.lesson).toBe('done');
  });
});
