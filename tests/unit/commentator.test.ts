import { existsSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CLIPS, Commentator, type LineGroup, type Mouth, callFor } from '../../src/audio/commentator';
import banter from '../../src/audio/banter.json';
import lines from '../../src/audio/commentary.json';
import { Rng } from '../../src/core/rng';
import { CROWD_SOUND, RACE_CALL, RIVAL_NAMES } from '../../src/game/tuning';

function booth(night = false) {
  const said: string[] = [];
  const mouth = { talking: false, say: (name: string) => (said.push(name.replace(/^voice\/|-\d+$/g, '')), 3), stop: () => said.push('(stop)') } satisfies Mouth;
  const man = new Commentator(mouth, new Rng(4), night);
  const run = (seconds: number, position = 4): void => {
    for (let i = 0; i < Math.round(seconds * 60); i++) man.update(position, true, 1 / 60);
  };
  return { said, man, run };
}

describe('解说员', () => {
  it('每一句都有录音,没有多余的;观众和环境声也齐', () => {
    const want = CLIPS.map((name) => `${name}.mp3`);
    expect(readdirSync('public/sounds/voice').sort()).toEqual(want.sort());
    for (const name of [...CROWD_SOUND.shots, 'crowd-bed', 'crowd-roar', 'night', 'birds']) expect(existsSync(`public/sounds/${name}.mp3`)).toBe(true);
  });

  it('叫得出每个对手的名字', () => {
    RIVAL_NAMES.forEach((name, i) => {
      const group = callFor({ kind: 'rivalCrash', car: i, hard: 1 })?.group as LineGroup;
      expect(lines[group][0]?.[0]).toContain(name.split(' ')[1]);
    });
  });

  it('一次只说一句:说着的时候来的事排队,过了气就不说', () => {
    const { said, man, run } = booth();
    man.hear({ kind: 'lap', lap: 2, last: false });
    man.hear({ kind: 'place', position: 5, by: 1 });
    expect(said).toEqual(['lap']);
    run(3 + RACE_CALL.breath + 0.1);
    expect(said).toEqual(['lap', 'gain']);
    man.hear({ kind: 'battle', ahead: true });
    run(0.1);
    expect(said).toHaveLength(2);
  });

  it('大事故打断闲话,完赛之后不再没话找话', () => {
    const { said, man, run } = booth();
    run(RACE_CALL.idleAfter + 0.1);
    expect(said).toEqual(['idle']);
    man.hear({ kind: 'crash', hard: 1 });
    expect(said).toEqual(['idle', '(stop)', 'crash']);
    man.hear({ kind: 'finish', position: 1 });
    run(4);
    expect(said.at(-1)).toBe('finish1');
    run(60);
    expect(said.at(-1)).toBe('finish1');
  });

  it('丢了第一和丢了别的名次不是一句话;夜里会聊到夜里', () => {
    expect(callFor({ kind: 'place', position: 2, by: -1 })?.group).toBe('lostLead');
    expect(callFor({ kind: 'place', position: 5, by: -1 })?.group).toBe('lost');
    const { said, run } = booth(true);
    run(400);
    expect(said).toContain('night');
    expect(booth().said).not.toContain('night');
  });

  it('同一组不连着说同一句', () => {
    const names: string[] = [];
    const man = new Commentator({ talking: false, say: (n) => (names.push(n), 0), stop: () => {} }, new Rng(1), false);
    for (let i = 0; i < 30; i++) man.hear({ kind: 'crash', hard: 1 });
    for (let i = 1; i < names.length; i++) expect(names[i]).not.toBe(names[i - 1]);
  });
});

describe('两个人一起解说', () => {
  function pair(place = 110, night = false, seed = 4) {
    const said: string[] = [];
    const mouth = (who: string): Mouth => ({
      talking: false,
      say: (name) => (said.push(`${who} ${name.replace('voice/', '')}`), 2),
      stop: () => {},
    });
    const box = new Commentator(mouth('G'), new Rng(seed), night, mouth('K'), place);
    const run = (seconds: number, position = 4, running = true): void => {
      for (let i = 0; i < Math.round(seconds * 60); i++) box.update(position, running, 1 / 60);
    };
    return { said, box, run };
  }

  it('开场:先打招呼,发车打断,空下来介绍车手,再介绍赛道', () => {
    const { said, box, run } = pair();
    box.welcome();
    run(5, 8, false);
    expect(said[0]).toBe('G w110-0');
    expect(said[1]).toMatch(/^K helloDay-/);
    box.hear({ kind: 'start' });
    expect(said[2]).toMatch(/^G start-/);
    run(90);
    const talks = said.filter((s) => s.includes('talk-')).map((s) => s.replace(/^. talk-|-\d+$/g, ''));
    expect(talks[0]).toMatch(/^open/);
    expect([...new Set(talks)][1]).toBe('t110');
  });

  it('没写过词的赛道也有招呼;重开换一句话', () => {
    const { said, box, run } = pair(42);
    box.welcome();
    run(1, 8, false);
    expect(said).toEqual(['G w-0']);
    box.again();
    run(1, 8, false);
    expect(said[1]).toMatch(/^G again-/);
  });

  it('热闹:一分钟没出事也说个不停,两个人都开口,聊天的句子按顺序', () => {
    const { said, run } = pair();
    run(60);
    expect(said.length).toBeGreaterThan(12);
    expect(said.some((s) => s.startsWith('K '))).toBe(true);
    const steps = said.filter((s) => s.includes('talk-')).map((s) => Number(s.split('-').at(-1)));
    steps.forEach((k, i) => expect(k === 0 || k === (steps[i - 1] ?? 0) + 1).toBe(true));
  });

  it('聊到一半撞车:马上改口,话头断在那儿', () => {
    const { said, box, run } = pair();
    while (!said.at(-1)?.includes('talk-')) run(0.5);
    box.hear({ kind: 'crash', hard: 1 });
    const at = said.length;
    expect(said[at - 1]).toMatch(/^G crash-/);
    run(3);
    expect(said.slice(at).some((s) => s.includes('talk-'))).toBe(false);
  });

  it('接的话都接在真有的那一组后面,每段对话两个人都说话', () => {
    for (const group of Object.keys(banter.replies)) expect(Object.keys(lines)).toContain(group);
    for (const { lines: turns } of Object.values(banter.talks)) expect(new Set(turns.map((t) => t[0]))).toEqual(new Set(['lead', 'partner']));
  });
});
