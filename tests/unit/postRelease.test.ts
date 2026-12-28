import { Object3D, PerspectiveCamera, Scene, Texture, Vector2, type WebGLRenderer } from 'three';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { describe, expect, it, vi } from 'vitest';
import { PERF } from '../../src/game/tuning';
import { PerfGovernor } from '../../src/core/perfGovernor';
import { SkidMarks } from '../../src/gfx/effectParticles';
import { Postprocess } from '../../src/gfx/postprocess';
import { TemporalPass } from '../../src/gfx/temporal';

describe('画面这一层的收尾', () => {
  it('扔掉后处理链时,每一级自己的渲染目标也放掉', () => {
    const temporal = vi.spyOn(TemporalPass.prototype, 'dispose');
    const bloom = vi.spyOn(UnrealBloomPass.prototype, 'dispose');
    const renderer = { getPixelRatio: () => 1, getSize: (v: Vector2) => v.set(8, 8) } as unknown as WebGLRenderer;
    new Postprocess(renderer, new Scene(), new PerspectiveCamera(), ['bloom'], true).dispose();
    expect(temporal).toHaveBeenCalledTimes(1);
    expect(bloom).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it('倒带擦掉的胎印,同一帧里又印了新的,擦掉的那几段照样重传', () => {
    const marks = new SkidMarks(1, 16);
    for (let i = 0; i < 6; i++) marks.mark(0, 0, 0, i, 1, 0, 0.1, 1);
    const ink = marks.mesh.geometry.getAttribute('ink') as unknown as { updateRanges: { start: number; count: number }[]; clearUpdateRanges(): void };
    ink.clearUpdateRanges();
    marks.laid = 2;
    marks.wipe();
    marks.mark(0, 0, 0, 7, 1, 0, 0.1, 1);
    // 第 4 段(下标 3)擦掉了,也没有被新的盖住。
    expect(ink.updateRanges.some((r) => r.start <= 3 * 8 && r.start + r.count >= 4 * 8)).toBe(true);
  });

  it('画质天花板一档一档放开,最后回得到最高档', () => {
    const governor = new PerfGovernor([0, 1, 2, 3].map((i) => ({ scale: 1 - i * 0.1, post: true })));
    const run = (ms: number, frames: number): void => {
      for (let i = 0; i < frames; i++) governor.sample(ms);
    };
    const until = (ms: number, level: number): void => {
      for (let i = 0; i < 20000 && governor.levelIndex !== level; i++) governor.sample(ms);
      expect(governor.levelIndex).toBe(level);
    };
    run(16.7, PERF.warmupFrames + PERF.periodMinSamples);
    until(33.3, 2);
    // 升一档就掉帧:天花板钉在 2。
    until(16.7, 1);
    until(33.3, 2);
    run(16.7, PERF.maxCeilingHoldFrames * 4);
    expect(governor.levelIndex).toBe(0);
  });
});

describe('叠帧之后补画的那一遍', () => {
  it('没有可见的烟和雨时,不把场景再画一遍', () => {
    const scene = new Scene();
    const smoke = new Object3D();
    scene.add(smoke);
    const camera = new PerspectiveCamera();
    const pass = new TemporalPass(scene, new Texture());
    pass.drawLate([smoke]);
    let drawn = 0;
    const renderer = {
      autoClear: true,
      setRenderTarget: () => {},
      render: (what: unknown) => {
        if (what === scene) drawn++;
      },
    } as unknown as WebGLRenderer;
    const target = TemporalPass.depthTarget();
    const frame = (visible: boolean): void => {
      smoke.visible = visible;
      pass.begin(camera);
      pass.render(renderer, target, target);
      expect(renderer.autoClear).toBe(true);
    };
    frame(false);
    expect(drawn).toBe(0);
    frame(true);
    expect(drawn).toBe(1);
  });
});
