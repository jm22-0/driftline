import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/core/rng';
import { CURATED_TRACKS } from '../../src/game/curatedTracks';
import { Stage } from '../../src/game/stage';
import { PLACES, placeOf } from '../../src/start/places';
import { placement } from '../../src/start/flyIn';
import { trackInfo } from '../../src/start/trackInfo';

describe('启动界面上的赛道信息', () => {
  it('和真正跑的那条是同一条赛道', () => {
    // 两边各自从种子生成。随机数的取用次序哪天变了,地球上画的就不是要跑的那条。
    const { seed } = CURATED_TRACKS[0] as (typeof CURATED_TRACKS)[number];
    const real = new Stage(new Rng(seed)).track;
    const info = trackInfo(seed);
    expect(real).not.toBeNull();
    expect(info.length).toBeCloseTo(real?.totalLength ?? 0, 6);
    expect(info.outline.length / 3).toBe(real?.samples.length);

    // 起点朝向可能为了避开逆光整条转过,所以比的是和朝向无关的量:逐点到中心的距离之比。
    const samples = real?.samples ?? [];
    const step = (i: number, j: number): number => Math.hypot((samples[i]?.x ?? 0) - (samples[j]?.x ?? 0), (samples[i]?.z ?? 0) - (samples[j]?.z ?? 0));
    const drawn = (i: number, j: number): number => Math.hypot((info.outline[i * 3] ?? 0) - (info.outline[j * 3] ?? 0), (info.outline[i * 3 + 1] ?? 0) - (info.outline[j * 3 + 1] ?? 0));
    const n = samples.length;
    const ratio = drawn(0, Math.floor(n / 2)) / step(0, Math.floor(n / 2));
    for (const [i, j] of [[0, 40], [20, Math.floor(n / 3)], [Math.floor(n / 4), Math.floor((n * 3) / 4)]] as const) {
      expect(drawn(i, j)).toBeCloseTo(step(i, j) * ratio, 4);
    }
  });

  it.each(CURATED_TRACKS.map((t) => [t.name, t] as const))('%s 的数都在合理范围里', (_, track) => {
    const info = trackInfo(track.seed);
    expect(info.length).toBeGreaterThan(2000);
    expect(info.corners).toBeGreaterThan(5);
    expect(info.corners).toBeLessThan(30);
    expect(info.straight).toBeGreaterThan(200);
    expect(info.straight).toBeLessThan(info.length / 2);
    for (const v of info.outline) expect(Math.abs(v)).toBeLessThanOrEqual(1.001);
  });

  it('**算出来的摆法能把画的那条线逐点叠到真赛道上**', () => {
    // 地球淡成真赛道的时候两边用同一个机位,差一点就看得见重影。
    for (const { seed } of CURATED_TRACKS) {
      const layout = new Stage(new Rng(seed)).track;
      if (layout === null) throw new Error('没有赛道');
      const { outline } = trackInfo(seed);
      const { x, z, reach, turned } = placement(layout, outline);
      // 真的多大就画多大。
      expect(Math.abs(placeOf(seed).reach - reach)).toBeLessThan(2);
      layout.samples.forEach((sample, i) => {
        const [east, north] = [outline[i * 3] ?? 0, outline[i * 3 + 1] ?? 0];
        const [c, s] = [Math.cos(turned), Math.sin(turned)];
        expect(Math.hypot(x - (east * c - north * s) * reach - sample.x, z + (east * s + north * c) * reach - sample.z)).toBeLessThan(1);
      });
    }
  });

  it('每个赛场都摆在地球上的不同地方,画出来不会叠在一起', () => {
    expect(PLACES.map((p) => p.seed)).toEqual(CURATED_TRACKS.map((t) => t.seed));
    for (const a of PLACES) {
      expect(Math.abs(a.at[0])).toBeLessThan(80);
      expect(Math.abs(a.at[1])).toBeLessThanOrEqual(180);
      for (const b of PLACES) {
        if (a !== b) expect(Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1])).toBeGreaterThan(5);
      }
    }
  });
});
