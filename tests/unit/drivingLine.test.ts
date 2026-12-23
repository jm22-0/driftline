import { describe, expect, it } from 'vitest';
import type { BufferAttribute } from 'three';
import { Rng } from '../../src/core/rng';
import { Course } from '../../src/game/course';
import { createGroundHit } from '../../src/game/groundQuery';
import { racingLine, speedProfile } from '../../src/game/racingLine';
import { generateTrack } from '../../src/game/trackLayout';
import { DRIVING_LINE, RACING_AI } from '../../src/game/tuning';
import { DrivingLine } from '../../src/gfx/drivingLine';
import { missingGlyphs } from '../../src/gfx/signText';

const SEEDS = [1, 42, 325];

describe('行车线', () => {
  it.each(SEEDS)('seed %i:每一行给的车速都刹得到下一行,首尾也接得上', (seed) => {
    const layout = generateTrack(new Rng(seed));
    const limits = speedProfile(layout, 1);
    const gain = 2 * RACING_AI.brakeAccel * layout.spacing;
    let braking = 0;
    for (let i = 0; i < limits.length; i++) {
      const now = limits[i] ?? 0;
      const next = limits[(i + 1) % limits.length] ?? 0;
      expect(now * now - next * next).toBeLessThanOrEqual(gain * 1.001 + 0.5);
      if (now * now - next * next > gain * 0.9) braking++;
    }
    // 真的有要刹车的地方,不是整圈一路蓝。
    expect(braking).toBeGreaterThan(20);
  });

  it.each(SEEDS)('seed %i:虚线贴着路面、压在走线上、全在白线以内', (seed) => {
    const layout = generateTrack(new Rng(seed));
    const course = new Course(layout, new Rng(seed + 1));
    const line = racingLine(layout);
    const position = new DrivingLine(course).mesh.geometry.getAttribute('position') as BufferAttribute;
    const hit = createGroundHit();
    for (let i = 0; i < position.count; i += 2) {
      course.sample(position.getX(i), position.getZ(i), hit);
      expect(position.getY(i) - hit.height).toBeCloseTo(DRIVING_LINE.lift, 4);
      expect(Math.abs(hit.lateral)).toBeLessThan(layout.halfWidth);
      // `Course` 的 lateral 和走线偏移符号相反。
      const offset = line.offset[hit.segment] ?? 0;
      expect(Math.abs(-hit.lateral - offset)).toBeLessThan(1);
    }
  });

  it('路面上刷的字每个字母都有字形', () => {
    expect(missingGlyphs('DRIFTLINE')).toEqual([]);
  });
});
