import { Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { CAREER_EVENTS } from '../../src/game/campaignEvents';
import { initPhysics } from '../../src/game/physics';
import { RALLY_STAGES, skyKey, stageTargetOf } from '../../src/game/rallyStages';
import { Stage } from '../../src/game/stage';
import { suitedTyre } from '../../src/game/tyres';
import { RALLY_WET, VILLAGE } from '../../src/game/tuning';
import { villageSpans } from '../../src/game/villages';
import { World } from '../../src/game/world';
import { planVillage } from '../../src/gfx/villagePlan';

beforeAll(() => initPhysics());

const corner = new Vector3();

describe('赛段上的村子', () => {
  it.each(RALLY_STAGES)('$name:两处村子,房子和石墙都不在路上,路不陡不急', ({ seed }) => {
    const { course, palette } = new Stage(new Rng(seed), 'rally');
    if (course === null) throw new Error('没有赛段');
    const spans = villageSpans(course.layout);
    expect(spans).toHaveLength(2);
    for (const { from, to } of spans) expect((to - from) * course.layout.spacing).toBeGreaterThan(VILLAGE.length * 0.9);
    const plan = planVillage(course, palette.themeName);
    expect(plan.houses.length).toBeGreaterThan(16);
    expect(plan.houses.some(({ kind }) => kind === 'church')).toBe(true);
    expect(plan.lamps.length).toBeGreaterThan(4);
    for (const house of plan.houses) {
      // 正面墙脚的两头和中间:离路肩外沿至少还有一个车身。
      for (const x of [-house.w / 2, 0, house.w / 2]) {
        corner.set(x, 0, 0).applyMatrix4(house.frame);
        expect(course.surfaceEdgeDistance(corner.x, corner.z)).toBeGreaterThan(2);
      }
    }
    expect(plan.solid).toHaveLength(plan.heights.length);
    for (const o of plan.solid) expect(course.surfaceEdgeDistance(o.x, o.z) - o.r).toBeGreaterThan(1);
  });
});

describe('夜里和雨里的赛段', () => {
  it('夜里只有村里的路灯;雨里用雨胎,路是湿的', () => {
    const night = new Stage(new Rng(5), 'rally', true);
    expect(night.night).toBe(true);
    expect(night.scene.getObjectByName('lamp-masts')).toBeUndefined();
    const village = night.scene.getObjectByName('village');
    expect(village).toBeDefined();
    const wet = new World(new Rng(5), 'rally', { skipCountdown: true }, new Stage(new Rng(5), 'rally', false, RALLY_WET.rain));
    expect(wet.sky).toBe('rain');
    expect(wet.weather.damp).toBe(RALLY_WET.damp);
    expect(wet.vehicle.tyre).toBe(suitedTyre(RALLY_WET.damp));
    expect(wet.paceKey).toBe(skyKey('', 'rain'));
  });

  it('三种跑法各有目标时间,白天的成绩键没变', () => {
    for (const { seed } of RALLY_STAGES) {
      const [day, night, rain] = (['day', 'night', 'rain'] as const).map((sky) => stageTargetOf(seed, sky) ?? 0) as [number, number, number];
      expect(night).toBeGreaterThan(day);
      expect(rain).toBeGreaterThan(day);
      expect(rain).toBeLessThan(day * 1.2);
    }
    expect(skyKey('', 'day')).toBe('');
    const legs = CAREER_EVENTS.filter(({ kind }) => kind === 'rally').flatMap((event) => event.legs);
    expect(legs.some(({ night }) => night === true) && legs.some(({ rain }) => rain === true)).toBe(true);
  });
});
