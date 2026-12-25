import { existsSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CLIPS, Commentator, type LineGroup, type Mouth, callFor } from '../../src/audio/commentator';
import banter from '../../src/audio/banter.json';
import lines from '../../src/audio/commentary.json';
import type { Moment } from '../../src/audio/raceMoments';
import { Rng } from '../../src/core/rng';
import { CROWD_SOUND, RACE_CALL } from '../../src/game/tuning';
import { DRIVERS } from '../../src/game/drivers';

const RIVAL_NAMES = DRIVERS.map((d) => d.name);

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
      const group = callFor({ kind: 'rivalCrash', car: 0, hard: 1 }, [i])?.group as LineGroup;
      const lead = callFor({ kind: 'leader', car: 0 }, [i])?.group as LineGroup;
      const surname = name.slice(3).toLowerCase();
      for (const [text] of [...lines[group], ...lines[lead]]) expect(String(text).toLowerCase()).toContain(surname);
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

  it('大事故也等这句说完再报,完赛之后不再没话找话', () => {
    const { said, man, run } = booth();
    run(RACE_CALL.idleAfter + 0.1);
    expect(said).toEqual(['idle']);
    man.hear({ kind: 'crash', hard: 1 });
    expect(said).toEqual(['idle']);
    run(3 + RACE_CALL.breath + 0.1);
    expect(said).toEqual(['idle', 'crash']);
    man.hear({ kind: 'finish', position: 1 });
    run(8);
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
    for (let i = 0; i < 30; i++) {
      man.hear({ kind: 'crash', hard: 1 });
      for (let k = 0; k < 60; k++) man.update(4, true, 1 / 60);
    }
    expect(names.length).toBeGreaterThan(20);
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

  it('扫格被跳过:杆位那句说完就报发车,剩下的不补', () => {
    const { said, box, run } = pair();
    box.welcome();
    while (!said.at(-1)?.includes('pole')) run(0.1, 8, false);
    box.hear({ kind: 'start' });
    run(4);
    expect(said[3]).toMatch(/^G start-/);
    expect(said.some((s) => s.includes('gridRe'))).toBe(false);
  });

  it('领奖台:先报上台,再报冠军是谁,搭档接一句;比赛已经结束也照说', () => {
    const { said, box, run } = pair();
    box.hear({ kind: 'finish', position: 2 });
    run(12, 2, false);
    const before = said.length;
    box.podium(3);
    run(12, 2, false);
    expect(said.slice(before).map((s) => s.replace(/-\d+$/, ''))).toEqual(['G podium', 'G winner3', 'K podiumRe']);
  });

  it('开场:先打招呼,介绍杆位,发车打断,空下来介绍车手,再介绍赛道', () => {
    const { said, box, run } = pair();
    box.welcome();
    run(14, 8, false);
    expect(said[0]).toBe('G w110-0');
    expect(said[1]).toMatch(/^K helloDay-/);
    expect(said[2]).toBe('G pole0-0');
    expect(said[3]).toMatch(/^K gridRe-/);
    box.hear({ kind: 'start' });
    run(3);
    expect(said[4]).toMatch(/^G start-/);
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

  it('安全车带队时先聊安全车,放行之后不再聊', () => {
    const { said, box, run } = pair();
    const topics = (from: number): string[] => said.slice(from).filter((s) => s.includes('talk-')).map((s) => s.replace(/^. talk-|-\d+$/g, ''));
    const about = new Set(Object.entries(banter.talks).filter(([, talk]) => talk.when === 'safety').map(([topic]) => topic));
    box.hear({ kind: 'safety' });
    run(40);
    expect(topics(0).length).toBeGreaterThan(0);
    expect(topics(0).every((topic) => about.has(topic))).toBe(true);
    box.hear({ kind: 'restart' });
    run(5);
    const after = said.length;
    run(300);
    expect(topics(after).length).toBeGreaterThan(0);
    expect(topics(after).some((topic) => about.has(topic))).toBe(false);
  });

  it('聊到一半撞车:这句说完就去报,报完把话头捡回来', () => {
    const { said, box, run } = pair();
    while (!said.at(-1)?.includes('talk-')) run(0.5);
    box.hear({ kind: 'crash', hard: 1 });
    const at = said.length;
    const topic = said[at - 1]?.replace(/^. |-\d+$/g, '') ?? '';
    run(1);
    expect(said).toHaveLength(at);
    run(4);
    const report = said.findIndex((s) => s.startsWith('G crash-'));
    expect(report === at || (report === at + 1 && /^K (shouts|cheers)-/.test(said[at] ?? ''))).toBe(true);
    run(25);
    const back = said.findIndex((s) => /back(Lead|Partner)-/.test(s));
    expect(back).toBeGreaterThan(report);
    expect(said[back + 1]).toContain(topic);
  });

  it('不抢话:随便出什么事,从来没有两句叠在一起,也没有一句被掐断', () => {
    let speaking = 0;
    let time = 0;
    const cut: string[] = [];
    const mouth = (length: number): Mouth => ({
      talking: false,
      say: (name) => {
        if (time < speaking - 1e-6) cut.push(name);
        speaking = time + length;
        return length;
      },
      stop: () => cut.push('stop'),
    });
    const rng = new Rng(8);
    const box = new Commentator(mouth(3.1), new Rng(5), false, mouth(2.3), 110);
    const events: Moment[] = [{ kind: 'crash', hard: 1 }, { kind: 'place', position: 1, by: 1 }, { kind: 'lap', lap: 2, last: true }, { kind: 'battle', ahead: true }, { kind: 'slide' }];
    let captions = 0;
    for (let i = 0; i < 60 * 300; i++) {
      time += 1 / 60;
      if (rng.next() < 0.01) box.hear(events[rng.int(events.length)] as Moment);
      box.update(3, true, 1 / 60);
      if (box.caption !== null) captions++;
    }
    expect(cut).toEqual([]);
    expect(captions).toBeGreaterThan(60 * 300 * 0.4);
  });

  it('会喘气:没出事的时候,说话的时间占一半上下,一段聊完至少安静三秒半', () => {
    const mouth: Mouth = { talking: false, say: () => 2.6, stop: () => {} };
    const box = new Commentator(mouth, new Rng(5), false, mouth, 110);
    let talking = 0;
    let quiet = 0;
    let longest = 0;
    const pauses: number[] = [];
    for (let i = 0; i < 60 * 600; i++) {
      box.update(3, true, 1 / 60);
      if (box.speaking) {
        talking++;
        if (quiet > 0) pauses.push(quiet / 60);
        quiet = 0;
      } else quiet++;
      longest = Math.max(longest, quiet / 60);
    }
    const share = talking / (60 * 600);
    expect(share).toBeGreaterThan(0.35);
    expect(share).toBeLessThan(0.65);
    expect(pauses.every((p) => p >= RACE_CALL.beat[0] - 0.02)).toBe(true);
    expect(pauses.filter((p) => p >= RACE_CALL.chatAfter[0]).length).toBeGreaterThan(20);
    expect(longest).toBeLessThan(RACE_CALL.chatAfter[1] + 2);
  });

  it('每一句都有字幕', () => {
    let name = '';
    const mouth: Mouth = { talking: false, say: (n) => ((name = n), 1), stop: () => {} };
    const box = new Commentator(mouth, new Rng(2), true, mouth, 107);
    const missing: string[] = [];
    for (let i = 0; i < 60 * 900; i++) {
      name = '';
      if (i % 400 === 0) box.hear({ kind: 'crash', hard: 1 });
      box.update(i % 3000 < 1500 ? 1 : 6, true, 1 / 60);
      if (name !== '' && (box.caption?.text.length ?? 0) < 3) missing.push(name);
    }
    expect(missing).toEqual([]);
  });

  it('接话之前先把下一句备好,轮到了不用现解码', () => {
    const ready = new Set<string>();
    const late: string[] = [];
    let queued = false;
    const mouth: Mouth = {
      talking: false,
      prepare: (n) => void ready.add(n),
      say: (n) => {
        if (queued && !ready.has(n)) late.push(n);
        queued = true;
        return 1;
      },
      stop: () => {},
    };
    const box = new Commentator(mouth, new Rng(5), false, mouth, 107);
    box.welcome();
    // 招呼排了两句:第二句说之前必须已经备好。
    for (let i = 0; i < 180; i++) box.update(4, false, 1 / 60);
    expect(ready.size).toBeGreaterThanOrEqual(2);
    expect(late).toEqual([]);
  });

  it('接的话都接在真有的那一组后面,每段对话两个人都说话', () => {
    for (const group of Object.keys(banter.replies)) expect(Object.keys(lines)).toContain(group);
    for (const { lines: turns } of Object.values(banter.talks)) expect(new Set(turns.map((t) => t[0]))).toEqual(new Set(['lead', 'partner']));
  });
});

describe('还没录的句子', () => {
  const booth2 = (absent: (name: string) => boolean) => {
    const said: string[] = [];
    const mouth: Mouth = { talking: false, lacks: (n) => absent(n.replace('voice/', '')), say: (n) => (said.push(n.replace('voice/', '')), 2), stop: () => {} };
    const box = new Commentator(mouth, new Rng(5), false, mouth, 107);
    const run = (seconds: number): void => {
      for (let i = 0; i < Math.round(seconds * 60); i++) box.update(3, true, 1 / 60);
    };
    return { said, box, run };
  };

  it('整组没有录音的事当没发生:不出声、没字幕,也不挤掉排队的', () => {
    const said: string[] = [];
    const mouth: Mouth = { talking: false, lacks: (n) => n.startsWith('voice/aquaplane-'), say: (n) => (said.push(n.replace(/^voice\/|-\d+$/g, '')), 2), stop: () => {} };
    const box = new Commentator(mouth, new Rng(5), false);
    box.hear({ kind: 'aquaplane' });
    expect(said).toEqual([]);
    expect(box.caption).toBeNull();
    box.hear({ kind: 'lap', lap: 2, last: false });
    box.hear({ kind: 'crash', hard: 0.1 });
    box.hear({ kind: 'aquaplane' });
    for (let i = 0; i < 180; i++) box.update(3, true, 1 / 60);
    expect(said).toEqual(['lap', 'knock']);
  });

  it('聊天缺一句就整段不聊', () => {
    const { said, run } = booth2((n) => /^talk-.*-1$/.test(n));
    run(200);
    expect(said.length).toBeGreaterThan(0);
    expect(said.some((s) => s.startsWith('talk-'))).toBe(false);
  });
});

describe('新事件说哪一组', () => {
  it('每个新场面都接到自己那一组台词上', () => {
    for (const kind of ['rivalPit', 'playerPit', 'wetTyres', 'dryTyres', 'wrongTyres', 'insidePass', 'defendInside', 'failedPass', 'unforced', 'coldTyres', 'overheat', 'dryLine', 'aquaplane', 'damagePull', 'roofRun', 'darkSection'] as const) {
      expect(callFor({ kind })?.group).toBe(kind);
      expect(lines[kind].length).toBeGreaterThan(1);
    }
  });
});
