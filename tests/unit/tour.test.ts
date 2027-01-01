import { beforeAll, describe, expect, it } from 'vitest';
import { type Campaign, newCampaign } from '../../src/game/campaign';
import { CAREER_EVENTS } from '../../src/game/campaignEvents';
import { getCuratedTrack } from '../../src/game/curatedTracks';
import { createGroundHit } from '../../src/game/groundQuery';
import { initPhysics } from '../../src/game/physics';
import { getRallyStage } from '../../src/game/rallyStages';
import { TOUR } from '../../src/game/tuning';
import { World } from '../../src/game/world';
import { Rng } from '../../src/core/rng';
import { FIXED_DT } from '../../src/core/loop';
import { takeUnlock, TOURS, TourShot, unlocked } from '../../src/start/tour';

const hit = createGroundHit();
const store = (): Pick<Storage, 'getItem' | 'setItem'> => {
  const items = new Map<string, string>();
  return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => void items.set(key, value) };
};
const after = (...ids: readonly string[]): Campaign => ({ ...newCampaign(), done: Object.fromEntries(ids.map((id) => [id, { passed: true, bonus: false, best: 1 }])) });
const tier = (n: number): string[] => CAREER_EVENTS.filter((event) => event.tier === n).map(({ id }) => id);

describe('介绍镜头', () => {
  beforeAll(() => initPhysics());

  it('每一幕都是真有的赛场,字都写了', () => {
    for (const stop of Object.values(TOURS).flat()) {
      expect(stop.kind === 'rally' ? getRallyStage(stop.seed) : getCuratedTrack(stop.seed)).not.toBeNull();
      expect(stop.name.length * stop.line.length).toBeGreaterThan(0);
    }
  });

  it('解锁一样放一次,放过不再放;刚开始什么都没有', () => {
    const storage = store();
    expect(takeUnlock(newCampaign(), storage)).toBeNull();
    expect(takeUnlock(after('c1'), storage)).toBe('rally');
    expect(takeUnlock(after('c1'), storage)).toBeNull();
    expect(takeUnlock(after(...tier(0)), storage)).toBe('national');
    expect(takeUnlock(after(...tier(0), ...tier(1)), storage)).toBe('international');
    expect(takeUnlock(after(...tier(0), ...tier(1)), storage)).toBeNull();
    expect(takeUnlock(after(...tier(0)), null)).toBeNull();
  });

  it('老存档一下子有好几样:只放最新的,不连着放', () => {
    const storage = store();
    const campaign = after(...tier(0), ...tier(1));
    expect(unlocked(campaign)).toEqual(['international', 'national', 'rally']);
    expect(takeUnlock(campaign, storage)).toBe('international');
    expect(takeUnlock(campaign, storage)).toBeNull();
  });

  it.each(Object.entries(TOURS).flatMap(([id, stops]) => stops.map((stop) => [`${id} ${stop.name}`, stop] as const)))('%s:车一直在路上跑,镜头不钻进地里、不被别的车挡住', (_, stop) => {
    const world = new World(new Rng(stop.seed), stop.kind, { skipCountdown: true, safety: false });
    const shot = new TourShot(world, stop);
    for (let i = 0; i < stop.warm / FIXED_DT; i++) shot.step();
    world.lookThrough(shot.camera);
    const frames = Math.round(TOUR.shot * 30);
    for (let i = 0; i <= frames; i++) {
      shot.advance(1 / 30, i / frames, 16 / 9);
      expect(world.vehicle.onTrack).toBe(true);
      expect(world.vehicle.groundSpeed).toBeGreaterThan(8);
      const { x, y, z } = shot.camera.position;
      world.field.sample(x, z, hit);
      expect(y - hit.height).toBeGreaterThan(0.15);
      // 一辆对手车从镜头跟前过,整张画面就是它的黑车身。
      for (const rival of world.rivals) expect(rival.position.distanceTo(shot.camera.position)).toBeGreaterThan(3.2);
    }
    expect(world.vehicle.condition.damage).toBe(0);
    world.dispose();
  });
});
