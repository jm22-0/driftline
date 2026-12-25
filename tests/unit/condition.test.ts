import { describe, expect, it } from 'vitest';
import { CarCondition } from '../../src/game/condition';
import { CONDITION } from '../../src/game/tuning';

const DT = 1 / 60;

/** 四个区全部撞满。 */
function wreck(c: CarCondition): void {
  for (const [f, l] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    c.addImpact(CONDITION.damageRefSpeed, f, l);
  }
}

describe('CarCondition', () => {
  it('全新的车三个缩放系数都是 1 —— 加这套系统不影响第一圈的手感基线', () => {
    const c = new CarCondition();
    expect(c.tireGripScale).toBe(1);
    expect(c.brakeScale).toBe(1);
    expect(c.powerScale).toBe(1);
  });

  it('磨损跟滑移功率走:贴着极限开磨得比顺顺当当开快得多', () => {
    const hard = new CarCondition();
    const easy = new CarCondition();
    for (let i = 0; i < 60 * 30; i++) {
      hard.update(DT, 1, CONDITION.tireWearRefSpeed, 0);
      easy.update(DT, 0.2, CONDITION.tireWearRefSpeed, 0);
    }
    expect(hard.tireWear).toBeGreaterThan(easy.tireWear * 3);
    expect(hard.tireGripScale).toBeLessThan(1);
  });

  it('停着不动不磨胎 —— 磨损按滑移算,不按时间算', () => {
    const c = new CarCondition();
    for (let i = 0; i < 60 * 60; i++) {
      c.update(DT, 1, 0, 0);
    }
    expect(c.tireWear).toBe(0);
  });

  it('磨损与损伤都夹在 0..1,长时间跑不会越界', () => {
    const c = new CarCondition();
    for (let i = 0; i < 60 * 3000; i++) {
      c.update(DT, 1, CONDITION.tireWearRefSpeed, 1);
    }
    expect(c.tireWear).toBe(1);
    expect(c.brakeHeat).toBe(1);
    expect(c.tireGripScale).toBeCloseTo(1 - CONDITION.tireGripLoss, 6);

    wreck(c);
    expect(c.damage).toBe(1);
    expect(c.powerScale).toBeCloseTo(1 - CONDITION.damagePowerLoss, 6);
  });

  /*
   * 这条守的是一个实测出来的配平错误:第一版升温 0.09 / 冷却 0.055,而车手
   * 不是一直踩着刹车的(占空比撑死两成),0.09 × 0.2 完全抵不过 0.055 的冷却,
   * 跑完 3 圈刹车温度**恒为 0**,热衰等于没做。
   */
  it('升温速率必须远大于冷却速率,否则热衰永远触发不了', () => {
    expect(CONDITION.brakeHeatRate).toBeGreaterThan(CONDITION.brakeCoolRate * 4);
  });

  it('间歇重刹也能攒起温度,松开之后会冷却回去', () => {
    const c = new CarCondition();
    // 两成占空比的刹车,和 AI 实际用刹车的比例接近。
    for (let i = 0; i < 60 * 60; i++) {
      c.update(DT, 0.3, CONDITION.brakeHeatRefSpeed, i % 5 === 0 ? 1 : 0);
    }
    const hot = c.brakeHeat;
    expect(hot).toBeGreaterThan(0);
    expect(c.brakeScale).toBeLessThan(1);

    for (let i = 0; i < 60 * 60; i++) {
      c.update(DT, 0, 0, 0);
    }
    expect(c.brakeHeat).toBeLessThan(hot);
  });

  it('撞得越重掉的动力越多,而且损伤只增不减', () => {
    const light = new CarCondition();
    light.addImpact(CONDITION.damageRefSpeed * 0.3, 1, 0);
    const heavy = new CarCondition();
    heavy.addImpact(CONDITION.damageRefSpeed, 1, 0);
    expect(heavy.damage).toBeGreaterThan(light.damage);
    expect(heavy.powerScale).toBeLessThan(light.powerScale);

    // 之后一直平稳开,损伤不会自己好。
    const before = heavy.damage;
    for (let i = 0; i < 60 * 60; i++) {
      heavy.update(DT, 0, 30, 0);
    }
    expect(heavy.damage).toBe(before);
  });

  it('量级:法向 50 km/h 撞坏那一区约七成,65 km/h 以上全毁,小磕碰一成多,低速完全不算', () => {
    const front = (v: number, scale = 1): number => {
      const c = new CarCondition();
      c.addImpact(v, 1, 0, scale);
      return c.zones.front;
    };
    expect(front(14)).toBeGreaterThan(0.6);
    expect(front(14)).toBeLessThan(0.75);
    expect(front(18)).toBe(1);
    expect(front(55)).toBe(1);
    expect(front(5)).toBeGreaterThan(0.1);
    expect(front(5)).toBeLessThan(0.2);
    expect(front(CONDITION.damageMinSpeed - 0.01)).toBe(0);
    expect(front(0)).toBe(0);
    expect(front(-5)).toBe(0);
    expect(front(14, CONDITION.damageSoftScale)).toBeCloseTo(front(14) * 0.5, 9);
  });

  it('按方向分区:正向全给一个区,斜 45 度对半分,左右不串', () => {
    const hit = (f: number, l: number): CarCondition => {
      const c = new CarCondition();
      c.addImpact(20, f, l);
      return c;
    };
    const full = hit(1, 0).zones.front;
    expect(hit(1, 0).zones).toEqual({ front: full, rear: 0, left: 0, right: 0, roof: 0 });
    expect(hit(-1, 0).zones).toEqual({ front: 0, rear: full, left: 0, right: 0, roof: 0 });
    expect(hit(0, 1).zones).toEqual({ front: 0, rear: 0, left: full, right: 0, roof: 0 });
    expect(hit(0, -1).zones).toEqual({ front: 0, rear: 0, left: 0, right: full, roof: 0 });
    const diagonal = hit(Math.SQRT1_2, -Math.SQRT1_2).zones;
    expect(diagonal.front).toBeCloseTo(full / 2, 9);
    expect(diagonal.right).toBeCloseTo(full / 2, 9);
    expect(diagonal.rear + diagonal.left).toBe(0);
  });

  it('总损伤:任何一个区撞满就过半,四区全满才是 1', () => {
    for (const zone of ['front', 'rear', 'left', 'right'] as const) {
      const c = new CarCondition();
      c.zones[zone] = 1;
      expect(c.damage).toBeGreaterThanOrEqual(0.5);
      expect(c.damage).toBeLessThan(1);
    }
    const c = new CarCondition();
    wreck(c);
    expect(c.damage).toBe(1);
  });

  it('没撞过的车:每个系数恰好是 1 或 0,车逐位不变', () => {
    const c = new CarCondition();
    c.addImpact(CONDITION.damageMinSpeed - 0.01, 1, 0);
    expect(c.damage).toBe(0);
    expect(c.powerScale).toBe(1);
    expect(c.aeroDragScale).toBe(1);
    expect(c.downforceScale).toBe(1);
    expect(c.steerPull).toBe(0);
    expect(c.topSpeed).toBe(Number.POSITIVE_INFINITY);
  });

  it('车尾比车头更伤动力,动力永远不归零;跑偏朝坏得重的那一侧', () => {
    const nose = new CarCondition();
    nose.zones.front = 1;
    const tail = new CarCondition();
    tail.zones.rear = 1;
    expect(tail.powerScale).toBeLessThan(nose.powerScale);
    const c = new CarCondition();
    wreck(c);
    expect(c.powerScale).toBeGreaterThan(0.3);
    expect(c.steerPull).toBe(0);
    c.zones.right = 0;
    expect(c.steerPull).toBeCloseTo(CONDITION.damageSteerPull, 9);
    c.zones.right = 1;
    c.zones.left = 0;
    expect(c.steerPull).toBeCloseTo(-CONDITION.damageSteerPull, 9);
  });

  it('修车只清车身,reset 换新车', () => {
    const c = new CarCondition();
    for (let i = 0; i < 600; i++) {
      c.update(DT, 1, CONDITION.tireWearRefSpeed, 1);
    }
    wreck(c);
    c.repair();
    expect(c.damage).toBe(0);
    expect(c.tireWear).toBeGreaterThan(0);
    wreck(c);
    c.reset();
    expect(c.tireWear).toBe(0);
    expect(c.brakeHeat).toBe(0);
    expect(c.damage).toBe(0);
  });
});
