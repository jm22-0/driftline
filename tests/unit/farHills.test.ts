import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { reliefGeometry, type Relief } from '../../src/gfx/farHills';
import { PLACES } from '../../src/start/places';

const POINTS = 1024 * 56;

function read(seed: number): Relief {
  const raw = readFileSync(`public/earth/relief-${seed}.bin`);
  const buffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  return { up: new Int16Array(buffer, 0, POINTS), tone: new Uint8Array(buffer, POINTS * 2) };
}

describe('远山', () => {
  it.each(PLACES.map(({ seed }) => seed))('赛场 %i 的高程齐全、合理,一大半被挡住的不画', (seed) => {
    const relief = read(seed);
    expect(relief.tone.length).toBe(POINTS * 3);
    expect(Math.max(...relief.up)).toBeGreaterThan(200);
    expect(Math.max(...relief.up)).toBeLessThan(4500);
    const geometry = reliefGeometry(relief, 0, 1);
    const index = geometry.getIndex();
    expect(index?.count).toBeGreaterThan(1024 * 6);
    expect(index?.count).toBeLessThan(POINTS * 6);
    const normal = geometry.getAttribute('normal');
    // 面朝上:从赛场看过去不会被剔掉。
    for (let i = 1024 * 4; i < normal.count; i += 997) expect(normal.getY(i)).toBeGreaterThanOrEqual(0);
  });

  it('阿苏的中央火山在赛场南边,世界里 z 的负方向', () => {
    const geometry = reliefGeometry(read(154), 0, 1);
    const at = geometry.getAttribute('position');
    let best = 0;
    let most = -Infinity;
    for (let i = 0; i < at.count; i++) {
      const steep = at.getY(i) / Math.hypot(at.getX(i), at.getZ(i));
      if (steep > most) [best, most] = [i, steep];
    }
    expect(at.getZ(best)).toBeLessThan(0);
  });
});
