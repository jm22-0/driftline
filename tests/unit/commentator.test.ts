import { existsSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Commentator, LINE_COUNTS, type LineGroup, type Mouth, callFor } from '../../src/audio/commentator';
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
    const want = Object.entries(LINE_COUNTS).flatMap(([group, n]) => Array.from({ length: n }, (_, k) => `${group}-${k}.mp3`));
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
