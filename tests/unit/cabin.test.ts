import { describe, expect, it } from 'vitest';
import { type Alert, CabinAlerts, type CabinReadings } from '../../src/audio/cabin';
import { CABIN_SOUND, GEARBOX, HUD_TUNING } from '../../src/game/tuning';

const CALM: CabinReadings = {
  rpm: 3000, gear: 2, throttle: 1, fuel: 1, brakeHeat: 0, tyreWear: 0, damage: 0, inPit: false, pitPhase: 'idle', laps: 0, best: false, countdown: 0,
};

function dash() {
  const rang: Alert[] = [];
  const alerts = new CabinAlerts((a) => rang.push(a));
  const show = (change: Partial<CabinReadings>, steps = 1): Alert[] => {
    rang.length = 0;
    for (let i = 0; i < steps; i++) alerts.update({ ...CALM, ...change }, 1 / 60);
    return [...rang];
  };
  return { alerts, show };
}

describe('车内提示音', () => {
  it('每次拉到红线前响一声,一直停在那儿不连着响;最高挡不响', () => {
    const { show } = dash();
    expect(show({ rpm: GEARBOX.upshiftRpm }, 60)).toEqual(['shift']);
    show({ rpm: 3000 });
    expect(show({ rpm: GEARBOX.upshiftRpm })).toEqual(['shift']);
    show({ rpm: 3000 });
    expect(show({ rpm: GEARBOX.redlineRpm, gear: GEARBOX.ratios.length - 1 })).toEqual([]);
  });

  it('油量、刹车、胎、车损:过了仪表灯的门槛才响,各响各的次数', () => {
    const { show } = dash();
    const low = HUD_TUNING.cluster.fuelLowPercent / 100;
    expect(show({ fuel: low + 0.01 }, 5)).toEqual([]);
    expect(show({ fuel: low }, 5)).toEqual(['fuel']);
    expect(show({ fuel: low / 2 }, 5)).toEqual(['fuel']);
    const hot = HUD_TUNING.lamps.brakeHot;
    expect(show({ fuel: low / 2, brakeHeat: hot }, 5)).toEqual(['brake']);
    expect(show({ fuel: low / 2, brakeHeat: hot * 0.9 })).toEqual([]);
    expect(show({ fuel: low / 2, brakeHeat: hot })).toEqual([]);
    expect(show({ damage: CABIN_SOUND.damageEvery * 1.1 }, 5)).toEqual(['damage']);
  });

  it('倒计时三短一长;过线响一声,最佳圈不一样;维修道里隔一阵嘀一下', () => {
    const { show } = dash();
    expect([3, 2.5, 2, 1, 0].flatMap((countdown) => show({ countdown }))).toEqual(['count', 'count', 'count', 'go']);
    expect(show({ laps: 1 })).toEqual(['lap']);
    expect(show({ laps: 2, best: true })).toEqual(['best']);
    expect(show({ laps: 2, inPit: true }, 60)).toEqual(['pit', 'pit']);
    expect(show({ laps: 2, inPit: true, pitPhase: 'servicing' }, 60)).toEqual([]);
    expect(show({ laps: 2, inPit: false, pitPhase: 'released' })).toEqual(['released']);
  });

  it('倒带改掉的数不响', () => {
    const { alerts, show } = dash();
    show({});
    alerts.sync({ ...CALM, fuel: 0.01, laps: 2, damage: 0.8 });
    expect(show({ fuel: 0.01, laps: 2, damage: 0.8 }, 5)).toEqual([]);
  });
});
