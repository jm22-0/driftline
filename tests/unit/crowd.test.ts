import { ShaderChunk, ShaderLib } from 'three';
import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { Course } from '../../src/game/course';
import { createPitLane } from '../../src/game/pitLane';
import { generateTrack } from '../../src/game/trackLayout';
import { TRACK } from '../../src/game/tuning';
import { planCrowd, personGeometry } from '../../src/gfx/crowd';
import { planSurroundings } from '../../src/gfx/surroundings';

function build(seed: number): { course: Course; pit: ReturnType<typeof createPitLane> } {
  const rng = new Rng(seed);
  const layout = generateTrack(rng.fork());
  const pit = createPitLane(layout, layout.halfWidth + TRACK.shoulderWidth);
  return { course: new Course(layout, rng.fork(), pit), pit };
}

function nearest(course: Course, x: number, z: number): number {
  let best = Infinity;
  for (const p of course.layout.samples) best = Math.min(best, Math.hypot(p.x - x, p.z - z));
  return best;
}

describe('赛道边观众与围挡', () => {
  it('弯道外侧有人、有围挡,站在路肩外缘之外,且同 seed 结果一致', () => {
    for (const seed of [42, 7, 1337]) {
      const { course, pit } = build(seed);
      const plan = planCrowd(course, pit, planSurroundings(course, pit));
      expect(plan.people.length).toBeGreaterThan(300);
      expect(plan.boards.length).toBeGreaterThan(40);
      for (const p of plan.people) {
        expect(nearest(course, p.x, p.z)).toBeGreaterThan(course.outerHalfWidth + 2);
      }
      expect(planCrowd(course, pit, planSurroundings(course, pit))).toEqual(plan);
    }
  });
});

describe('观众人形', () => {
  it('实例色只染衣服:着色器锚点还在,人形带身体分区', () => {
    // `onBeforeCompile` 是字符串替换,three 改了 chunk 名会静悄悄失效 —— 黑衣服的人脸又变黑。
    expect(ShaderLib.standard.vertexShader).toContain('#include <color_vertex>');
    expect(ShaderChunk.color_vertex).toContain('instanceColor');
    for (const cheer of [false, true]) {
      const g = personGeometry(cheer);
      const zone = g.getAttribute('zone');
      expect(new Set(Array.from(zone.array))).toEqual(new Set([0, 1, 2, 3]));
      // 几千个实例:顶点数直接决定这一批的成本。
      expect(zone.count).toBeLessThan(220);
      g.computeBoundingBox();
      expect(g.boundingBox?.min.y).toBeCloseTo(0, 1);
      expect(g.boundingBox?.max.y).toBeGreaterThan(1.65);
      expect(g.boundingBox?.max.y).toBeLessThan(2);
    }
  });
});
