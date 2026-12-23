import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { CrowdMood, CrowdSound, renderCrowdLoop } from '../../src/audio/crowd';
import type { AudioBus } from '../../src/audio/context';
import { RivalEngines, renderRivalLoop, rivalLevel, type RivalCar } from '../../src/audio/rivals';
import { Rng } from '../../src/core/rng';
import { FIXED_DT } from '../../src/core/loop';
import { Course } from '../../src/game/course';
import { createPitLane } from '../../src/game/pitLane';
import { generateTrack } from '../../src/game/trackLayout';
import { CROWD_SOUND, RIVAL_SOUND, TRACK } from '../../src/game/tuning';
import { planCrowd } from '../../src/gfx/crowd';
import { crowdSources } from '../../src/gfx/crowdSources';
import { planSurroundings } from '../../src/gfx/surroundings';

class Param {
  constructor(public value = 0) {}
  setTargetAtTime(target: number): void {
    this.value = target;
  }
}

class Node {
  buffer: unknown = null;
  loop = false;
  type = '';
  readonly gain = new Param();
  readonly pan = new Param();
  readonly frequency = new Param();
  readonly Q = new Param();
  readonly playbackRate = new Param(1);
  connect(): void {}
  disconnect(): void {}
  start(): void {}
  stop(): void {}
}

function fakeBus(): AudioBus {
  const make = (): Node => new Node();
  const context = {
    sampleRate: 8000,
    currentTime: 0,
    createGain: make,
    createBiquadFilter: make,
    createBufferSource: make,
    createStereoPanner: make,
    createBuffer: (_c: number, length: number) => {
      const data = new Float32Array(length);
      return { getChannelData: () => data };
    },
  };
  return { context, master: make() } as unknown as AudioBus;
}

interface Voice {
  car: number;
  gain: Node;
  panner: Node;
  source: Node;
}

function car(x: number, z: number, vz = 0): RivalCar {
  return { position: { x, y: 0, z }, velocity: { x: 0, y: 0, z: vz }, gearbox: { rpm: 4000 } };
}

const still = { position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, yaw: 0 };

function rivals(): { step: (cars: RivalCar[], yaw?: number, frames?: number) => void; voices: Voice[] } {
  const bus = fakeBus();
  const engines = new RivalEngines(bus, new Rng(3));
  return {
    voices: (engines as unknown as { voices: Voice[] }).voices,
    step: (cars, yaw = 0, frames = 1) => {
      const controls = cars.map(() => ({ throttle: 1 }));
      for (let i = 0; i < frames; i++) engines.update({ ...still, yaw }, cars, controls, bus.context);
    },
  };
}

describe('对手引擎声', () => {
  it('远处不出声,并排最响,超过可闻距离是零', () => {
    const { step, voices } = rivals();
    step([car(0, 500), car(300, 0)]);
    expect(voices.every((v) => v.gain.gain.value === 0)).toBe(true);
    expect(rivalLevel(3)).toBeGreaterThan(rivalLevel(20) * 2);
    expect(rivalLevel(20)).toBeGreaterThan(rivalLevel(80));
    expect(rivalLevel(RIVAL_SOUND.range)).toBe(0);
  });

  it('声像和画面左右一致:相机看过去在右边的车 pan 为正', () => {
    for (const yaw of [0, 1.1, Math.PI / 2, 2.8, -2]) {
      const camera = new PerspectiveCamera();
      camera.lookAt(new Vector3(Math.sin(yaw), 0, Math.cos(yaw)));
      camera.updateMatrixWorld();
      for (const turn of [0.5, -0.5]) {
        const x = Math.sin(yaw + turn) * 10;
        const z = Math.cos(yaw + turn) * 10;
        const screen = new Vector3(x, 0, z).project(camera).x;
        const { step, voices } = rivals();
        step([car(x, z)], yaw);
        expect(Math.sign(voices[0]!.panner.pan.value)).toBe(Math.sign(screen));
      }
    }
  });

  it('靠近时音高偏高,远离时偏低', () => {
    const rate = (vz: number): number => {
      const { step, voices } = rivals();
      step([car(0, 20, vz)]);
      return voices[0]!.source.playbackRate.value;
    };
    expect(rate(-30)).toBeGreaterThan(rate(0));
    expect(rate(30)).toBeLessThan(rate(0));
  });

  it('距离在边界上抖动时声部不换车;明显更近才换,而且先淡出', () => {
    const { step, voices } = rivals();
    const field = (fourth: number): RivalCar[] => [car(0, 10), car(0, 20), car(0, 30), car(0, fourth)];
    step(field(31), 0, 60);
    const before = voices.map((v) => v.car);
    expect([...before].sort()).toEqual([0, 1, 2]);
    for (let i = 0; i < 240; i++) {
      step(field(i % 2 === 0 ? 27 : 33));
      expect(voices.map((v) => v.car)).toEqual(before);
    }
    const loser = voices.find((v) => v.car === 2)!;
    step(field(5));
    expect(loser.car).toBe(2);
    expect(loser.gain.gain.value).toBe(0);
    step(field(5), 0, Math.ceil(RIVAL_SOUND.releaseSeconds / FIXED_DT) + 1);
    expect(loser.car).toBe(3);
    expect(loser.gain.gain.value).toBeGreaterThan(0);
  });

  it('循环首尾相接、不削波', () => {
    const loop = renderRivalLoop(22050, new Rng(1));
    checkLoop(loop);
  });
});

/** 不削波,且首尾那一跳不比循环内部相邻样本的跳变大。 */
function checkLoop(data: Float32Array): void {
  let step = 0;
  let peak = 0;
  for (let i = 1; i < data.length; i++) {
    step = Math.max(step, Math.abs(data[i]! - data[i - 1]!));
    peak = Math.max(peak, Math.abs(data[i]!));
  }
  expect(peak).toBeLessThan(0.99);
  expect(Math.abs(data[0]! - data[data.length - 1]!)).toBeLessThanOrEqual(step);
}

/** 一阶高通 + 低通串两遍之后剩下的能量占比。 */
function bandShare(data: Float32Array, rate: number, low: number, high: number): number {
  const out = Float32Array.from(data);
  for (const [corner, keepLow] of [[low, false], [low, false], [high, true], [high, true]] as const) {
    const k = 1 - Math.exp((-2 * Math.PI * corner) / rate);
    let s = 0;
    for (let i = 0; i < out.length; i++) {
      s += k * (out[i]! - s);
      out[i] = keepLow ? s : out[i]! - s;
    }
  }
  const energy = (d: Float32Array): number => d.reduce((sum, v) => sum + v * v, 0);
  return energy(out) / energy(data);
}

describe('观众声', () => {
  it('两段循环都无缝、不削波、能量主要在人声频段', () => {
    for (const kind of ['bed', 'cheer'] as const) {
      const data = renderCrowdLoop(CROWD_SOUND.sampleRate, new Rng(9), kind);
      checkLoop(data);
      expect(bandShare(data, CROWD_SOUND.sampleRate, 300, 3000)).toBeGreaterThan(0.35);
    }
  });

  it('离得远没声,过线和超车才起欢呼,之后落回去', () => {
    const mood = new CrowdMood([{ x: 0, z: 0, size: 1 }]);
    mood.update(1000, 0, 60, 3, 0, 3, FIXED_DT);
    expect(mood.closeness).toBe(0);
    expect(mood.excitement).toBe(0);
    mood.update(0, 0, 10, 3, 0, 3, FIXED_DT);
    const idle = mood.excitement;
    mood.update(0, 0, 10, 2, 0, 3, FIXED_DT);
    expect(mood.excitement).toBeGreaterThan(idle + 0.5);
    for (let i = 0; i < 600; i++) mood.update(0, 0, 10, 2, 0, 3, FIXED_DT);
    expect(mood.excitement).toBeLessThan(0.1);
    mood.update(0, 0, 10, 2, 3, 3, FIXED_DT);
    expect(mood.excitement).toBe(1);
  });

  it('高速掠过只欢呼一次,离开后重新上膛', () => {
    const mood = new CrowdMood([{ x: 0, z: 0, size: 1 }]);
    const drive = (x: number): number => {
      mood.update(x, 0, 60, 0, 0, 0, FIXED_DT);
      return mood.excitement;
    };
    const first = drive(0);
    expect(first).toBeGreaterThan(0.6);
    for (let i = 0; i < 300; i++) drive(0);
    expect(drive(0)).toBeLessThan(0.3);
    drive(500);
    expect(drive(0)).toBeGreaterThan(0.6);
  });

  it('音量跟着贴近度走', () => {
    const bus = fakeBus();
    const crowd = new CrowdSound(bus, new Rng(2));
    const nodes = crowd as unknown as { bedGain: Node; cheerGain: Node };
    crowd.update(0, 1, bus.context);
    expect(nodes.bedGain.gain.value + nodes.cheerGain.gain.value).toBe(0);
    crowd.update(1, 1, bus.context);
    expect(nodes.cheerGain.gain.value).toBeCloseTo(CROWD_SOUND.cheerGain, 6);
  });

  it('观众位置:起跑直道上有大声源,且不为空', () => {
    const rng = new Rng(1337);
    const layout = generateTrack(rng.fork());
    const pit = createPitLane(layout, layout.halfWidth + TRACK.shoulderWidth);
    const course = new Course(layout, rng.fork(), pit);
    const sources = crowdSources(course, pit, planCrowd(course, pit, planSurroundings(course, pit)));
    const start = layout.samples[0]!;
    const mood = new CrowdMood(sources);
    mood.update(start.x, start.z, 0, 1, 0, 3, FIXED_DT);
    expect(mood.closeness).toBeGreaterThan(0.95);
  });
});
