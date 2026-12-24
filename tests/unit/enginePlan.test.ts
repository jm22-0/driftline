import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ENGINE_LOOPS, findMark, mixEngine } from '../../src/audio/enginePlan';
import { GEARBOX } from '../../src/game/tuning';

/** 每一圈的音量除掉补齐用的 `level`,看到的就是占几成。 */
function shares(rpm: number, load: number): number[] {
  const out = new Float32Array(ENGINE_LOOPS.length);
  mixEngine(rpm, load, out);
  return ENGINE_LOOPS.map(({ level }, i) => (out[i] as number) / level);
}

describe('引擎实录的分工', () => {
  it('录音在,踩油和收油都盖住大半个转速范围', () => {
    expect(existsSync('public/sounds/engine.mp3')).toBe(true);
    for (const kind of ['load', 'coast']) {
      const rpms = ENGINE_LOOPS.filter((l) => l.kind === kind).map((l) => l.rpm);
      expect(Math.max(...rpms)).toBeGreaterThan(GEARBOX.redlineRpm * 0.8);
      expect(Math.min(...rpms)).toBeLessThan(2500);
    }
  });

  it('任何转速和油门下各圈加起来正好一份,变速不超过三成', () => {
    for (let rpm = GEARBOX.idleRpm; rpm <= GEARBOX.redlineRpm; rpm += 50) {
      for (const load of [0, 0.3, 1]) {
        const mix = shares(rpm, load);
        expect(mix.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 4);
        // 两头圈各出一份的时候,主要的那一圈离实际转速不远。
        const centre = ENGINE_LOOPS.reduce((sum, l, i) => sum + Math.log(l.rpm) * (mix[i] as number), 0);
        expect(Math.abs(centre - Math.log(rpm))).toBeLessThan(Math.log(1.32));
      }
    }
  });

  it('转速一点点往上走,音量不跳', () => {
    let before = shares(GEARBOX.idleRpm, 1);
    for (let rpm = GEARBOX.idleRpm; rpm <= GEARBOX.redlineRpm; rpm += 10) {
      const now = shares(rpm, 1);
      now.forEach((v, i) => expect(Math.abs(v - (before[i] as number))).toBeLessThan(0.05));
      before = now;
    }
  });

  it('找得到对齐用的尖刺', () => {
    const data = new Float32Array(44100).map((_, i) => 0.1 * Math.sin(i));
    data[2205] = -0.8;
    data[30000] = 1;
    expect(findMark(data, 44100)).toBe(2205);
  });
});
