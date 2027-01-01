import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { CURATED_TRACKS } from '../../src/game/curatedTracks';
import { Course } from '../../src/game/course';
import { createPitLane, pitRowIndex } from '../../src/game/pitLane';
import { generateTrack } from '../../src/game/trackLayout';
import { cornerRowMask } from '../../src/gfx/corners';
import { createPitEntry, PIT_LIMIT_TEXT } from '../../src/gfx/pitEntry';
import { missingGlyphs } from '../../src/gfx/signText';
import { bridgeRow, createTrackBridge } from '../../src/gfx/trackBridge';
import { Box3, Vector3 } from 'three';

const courseOf = (seed: number): Course => {
  const rng = new Rng(seed);
  rng.fork();
  rng.fork();
  return new Course(generateTrack(rng.fork()), rng.fork());
};

describe('天桥和维修区入口', () => {
  for (const { seed, name } of CURATED_TRACKS) {
    it(`${name}:天桥在直道上,桥底高过车,腿在护墙外`, () => {
      const course = courseOf(seed);
      const pit = createPitLane(course.layout, course.outerHalfWidth);
      const row = bridgeRow(course, pit);
      expect(row).not.toBeNull();
      if (row === null) return;
      expect(cornerRowMask(course)[row]).toBe(0);
      expect(pitRowIndex(pit, row)).toBeLessThan(0);
      const s = course.layout.samples[row]!;
      const bridge = createTrackBridge(course, pit);
      bridge.updateMatrixWorld(true);
      const p = new Vector3();
      let lowest = Infinity;
      bridge.traverse((node) => {
        const position = (node as { geometry?: { getAttribute(name: string): { count: number } } }).geometry?.getAttribute('position');
        if (position === undefined) return;
        for (let i = 0; i < position.count; i++) {
          p.fromBufferAttribute(position as never, i).applyMatrix4(node.matrixWorld);
          const lateral = -(p.x - s.x) * s.tangentZ + (p.z - s.z) * s.tangentX;
          if (Math.abs(lateral) < course.outerHalfWidth + 0.6) lowest = Math.min(lowest, p.y - course.groundHeightAt(p.x, p.z));
        }
      });
      expect(lowest).toBeGreaterThan(5);
    });
  }

  it('防撞垫不往车道里多占半米以上', () => {
    const course = courseOf(110);
    const pit = createPitLane(course.layout, course.outerHalfWidth);
    const cushion = createPitEntry(course, pit).getObjectByName('pit-wall-cushion')!;
    const size = new Box3().setFromObject(cushion).getSize(new Vector3());
    expect(size.y).toBeLessThan(1.3);
    expect(missingGlyphs(`PIT ENTRY${PIT_LIMIT_TEXT}`)).toEqual([]);
  });
});
