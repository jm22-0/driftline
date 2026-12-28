import { afterEach, describe, expect, it, vi } from 'vitest';
import { AudioBus } from '../../src/audio/context';
import { AudioDirector } from '../../src/audio/director';
import { createInputFrame } from '../../src/core/input';
import { Rng } from '../../src/core/rng';
import type { Vehicle } from '../../src/game/vehicle';

/** 假的音频节点:参数只记最后一次要去的值。 */
class Param {
  value = 0;
  setTargetAtTime(target: number): void {
    this.value = target;
  }
  setValueAtTime(): void {}
  linearRampToValueAtTime(): void {}
  exponentialRampToValueAtTime(): void {}
  cancelScheduledValues(): void {}
}

function fakeContext() {
  const gains: Param[] = [];
  const node = (): Record<string, unknown> => {
    const made: Record<string, unknown> = { connect: (next: unknown) => next, disconnect: () => {}, start: () => {}, stop: () => {}, addEventListener: () => {} };
    for (const name of ['gain', 'frequency', 'Q', 'pan', 'playbackRate', 'threshold', 'knee', 'ratio', 'attack', 'release']) made[name] = new Param();
    return made;
  };
  const context = {
    state: 'running',
    currentTime: 0,
    sampleRate: 8000,
    destination: {},
    createGain: () => {
      const made = node();
      gains.push(made['gain'] as Param);
      return made;
    },
    createBiquadFilter: node,
    createBufferSource: node,
    createConvolver: node,
    createDynamicsCompressor: node,
    createStereoPanner: node,
    createOscillator: node,
    createBuffer: (_: number, length: number) => {
      const data = new Float32Array(length);
      return { getChannelData: () => data };
    },
    suspend: vi.fn(() => {
      context.state = 'suspended';
      return Promise.resolve();
    }),
    resume: vi.fn(() => {
      context.state = 'running';
      return Promise.resolve();
    }),
    close: () => Promise.resolve(),
  };
  vi.stubGlobal('AudioContext', function AudioContext() {
    return context;
  });
  return { context, gains };
}

describe('画面停住的时候', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('切走标签页就挂起音频,回来接着响;没放行的话下一次点击再试', () => {
    const page = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal('document', page);
    const { context } = fakeContext();
    const bus = new AudioBus();
    page.hidden = true;
    page.dispatchEvent(new Event('visibilitychange'));
    expect(context.state).toBe('suspended');
    page.dispatchEvent(new Event('keydown'));
    expect(context.resume).not.toHaveBeenCalled();
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    expect(context.state).toBe('running');
    context.state = 'interrupted';
    page.dispatchEvent(new Event('pointerdown'));
    expect(context.state).toBe('running');
    bus.dispose();
    page.hidden = true;
    page.dispatchEvent(new Event('visibilitychange'));
    expect(context.suspend).toHaveBeenCalledTimes(1);
  });

  it('暂停时赛道上的声音整个收掉,接着跑又回来;菜单的点击声不受影响', () => {
    fakeContext();
    const bus = new AudioBus();
    const level = bus.master.gain;
    bus.hold(true);
    expect(level.value).toBe(0);
    // 暂停中解说收尾、倒带收尾都不能把它顶回来。
    bus.speech(true);
    bus.speech(false);
    expect(level.value).toBe(0);
    expect(bus.over.gain.value).toBeGreaterThan(0);
    bus.hold(false);
    expect(level.value).toBe(1);
    bus.dispose();
  });

  it('暂停时轮胎尖叫、刮墙、碾土石都收掉', () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
    const { gains } = fakeContext();
    const audio = new AudioDirector(new Rng(1), [], { night: false, base: '/', place: 0, player: { number: 7, car: 'x' } });
    const car = {
      groundSpeed: 40,
      gearbox: { rpm: 5000, gear: 2 },
      wallSoft: false,
      wallTangentSpeed: 12,
      wallNormalSpeed: 0,
      hullSlide: 0,
      bumpSpeed: 0,
      gripSaturation: 1,
      lateralSpeed: 12,
      onTrack: false,
      looseShare: 1,
      grounded: true,
      velocity: { y: 0 },
    } as unknown as Vehicle;
    const before = gains.map((gain) => gain.value);
    audio.update(car, createInputFrame());
    const driving = gains.map((gain) => gain.value);
    audio.pause();
    // 开着的时候响起来、暂停后回到零的那几路。
    const silenced = gains.filter((gain, i) => driving[i] !== before[i] && driving[i] !== 0 && gain.value === 0);
    expect(silenced).toHaveLength(3);
  });
});
