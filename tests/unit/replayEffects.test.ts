import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import type { PoseFrame } from '../../src/game/replay';
import type { GroundHit } from '../../src/game/groundQuery';
import { CarEffects } from '../../src/gfx/carEffects';
import { PLAYER_STYLE } from '../../src/gfx/carStyles';
import { ReplayEffects } from '../../src/gfx/replayEffects';

/** 一辆车以 `speed` 米/秒往 +Z 开,`drift` 是往侧面滑的速度。 */
function film(speed: number, damp: number, drift = 0): { show: ReplayEffects; puffs: () => number } {
  const effects = new CarEffects([PLAYER_STYLE], [0.3, 0.3, 0.3], damp, new Vector3(0, -1, 0), 3);
  let puffs = 0;
  const emit = effects.smoke.emit.bind(effects.smoke);
  effects.smoke.emit = (...args) => {
    puffs++;
    emit(...args);
  };
  const peek = (time: number, _car: number, out: PoseFrame): void => {
    out.position.set(drift * time, 0.4, speed * time);
    out.suspension.fill(0.4);
  };
  const ground = (_x: number, _z: number, hit: GroundHit): void => {
    hit.height = 0;
    hit.loose = 0;
    hit.packed = 0;
  };
  return { show: new ReplayEffects(effects, 1, peek, ground), puffs: () => puffs };
}

describe('看录像时的水雾和轮胎烟', () => {
  it('雨里跑着的车带起水雾,停着的、干路上直走的没有', () => {
    for (const [speed, damp, drift, smokes] of [[45, 1, 0, true], [0, 1, 0, false], [45, 0, 0, false], [20, 0, 10, true]] as const) {
      const { show, puffs } = film(speed, damp, drift);
      show.show(5, new Vector3(0, 2, speed * 5));
      expect(puffs() > 20, `${speed} m/s, damp ${damp}, drift ${drift}`).toBe(smokes);
    }
  });

  it('跳进度之后马上就有一条水雾,不是从零开始冒;停住时不再添', () => {
    const { show, puffs } = film(45, 1);
    const eye = new Vector3(0, 2, 45 * 30);
    show.show(30, eye);
    const first = puffs();
    show.show(30, eye);
    expect(puffs()).toBe(first);
    show.show(30.1, eye);
    expect(puffs() - first).toBeLessThan(first / 4);
  });
});
