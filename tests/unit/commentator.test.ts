import { existsSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CAR_MODELS } from '../../src/game/garage';
import { CLIPS, Commentator, type LineGroup, type Mouth, callFor, prepareVoices } from '../../src/audio/commentator';
import banter from '../../src/audio/banter.json';
import lines from '../../src/audio/commentary.json';
import type { Moment } from '../../src/audio/raceMoments';
import { Rng } from '../../src/core/rng';
import { CROWD_SOUND, RACE_CALL } from '../../src/game/tuning';
import { DRIVERS } from '../../src/game/drivers';

const RIVAL_NAMES = DRIVERS.map((d) => d.name);

function booth(night = false, length = 3) {
  const said: string[] = [];
  const mouth = { talking: false, say: (name: string) => (said.push(name.replace(/^voice\/|-\d+$/g, '')), length), stop: () => said.push('(stop)') } satisfies Mouth;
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

  it('平时的事也叫得出名字:超车、被超、咬住、被追、并排、进站、冲出去、翻车', () => {
    const at = (moment: Parameters<typeof callFor>[0], driver: number): LineGroup => callFor(moment, [driver])?.named as LineGroup;
    RIVAL_NAMES.forEach((name, i) => {
      const surname = name.slice(3).toLowerCase();
      for (const moment of [
        { kind: 'place', position: 5, by: 1, car: 0 }, { kind: 'place', position: 5, by: -1, car: 0 },
        { kind: 'battle', ahead: true, car: 0 }, { kind: 'battle', ahead: false, car: 0 },
        { kind: 'side', car: 0 }, { kind: 'rivalPit', car: 0 }, { kind: 'unforced', car: 0 }, { kind: 'rivalRoll', car: 0 },
      ] as const) for (const [text] of lines[at(moment, i)]) expect(String(text).toLowerCase()).toContain(surname);
    });
    // 不知道是谁就用不带名字的那几句。
    expect(callFor({ kind: 'side' })?.named).toBeUndefined();
  });

  it('玩家的号码是自己选的:1 到 99 都叫得出,词里不写死任何一个', () => {
    for (let n = 1; n <= 99; n++) expect(CLIPS).toContain(`number${n}-0`);
    for (const { id } of CAR_MODELS) expect(CLIPS).toContain(`car${id}-0`);
    for (const [group, list] of Object.entries(lines)) if (!/^number\d/.test(group)) for (const [text] of list) expect(String(text)).not.toMatch(/sixty four/i);
  });

  it('录音先下带名字的,只下这一场的对手和玩家自己的号码、车型', async () => {
    const got: string[] = [];
    const take = (name: string): Promise<null> => (got.push(name.replace('voice/', '')), Promise.resolve(null));
    prepareVoices({ load: take, fetch: take }, [0, 3], { number: 7, car: 'GT' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const names = got.flatMap((name, i) => (/^(hunt|beside|stop|passed)\d/.test(name) ? [i] : []));
    expect(names.length).toBeGreaterThan(0);
    expect(Math.max(...names)).toBeLessThan(got.findIndex((name) => /^(idle|talk)-/.test(name)));
    expect(got.filter((name) => /^(number|hunt)\d/.test(name)).every((name) => /^(number7|hunt0|hunt3)-/.test(name))).toBe(true);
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
    // 一个种子只抽到五六段对谈,加几段词就换一批,所以看平均。
    const counts = Array.from({ length: 40 }, (_, seed) => {
      const { said, run } = pair(110, false, seed + 1);
      run(60);
      expect(said.some((s) => s.startsWith('K '))).toBe(true);
      const steps = said.filter((s) => s.includes('talk-')).map((s) => Number(s.split('-').at(-1)));
      steps.forEach((k, i) => expect(k === 0 || k === (steps[i - 1] ?? 0) + 1).toBe(true));
      return said.length;
    });
    expect(counts.reduce((sum, n) => sum + n, 0) / counts.length).toBeGreaterThan(12);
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

describe('先说哪件、晚了还说不说', () => {
  const GAIN: Moment = { kind: 'place', position: 5, by: 1 };
  const LOST: Moment = { kind: 'place', position: 5, by: -1 };

  /** 正说着一句 `length` 秒的话,这中间来了这些事:说完之后报了哪几件。 */
  function queue(length: number, ...events: readonly (readonly [at: number, moment: Moment])[]): string[] {
    const { said, man, run } = booth(false, length);
    man.hear({ kind: 'lap', lap: 2, last: false });
    let now = 0;
    for (const [at, moment] of events) {
      run(at - now);
      now = at;
      man.hear(moment);
    }
    run(length + RACE_CALL.breath + 0.1 - now);
    return said.slice(1);
  }

  it('一样急的,锦上添花的挤不掉正事,正事挤得掉它们', () => {
    expect(queue(3, [1.5, GAIN], [2.5, { kind: 'insidePass' }])).toEqual(['gain']);
    expect(queue(3, [1.5, GAIN], [2.5, { kind: 'wetTyres' }])).toEqual(['gain']);
    expect(queue(3, [2, LOST], [2.5, { kind: 'darkSection' }])).toEqual(['lost']);
    expect(queue(3, [2, { kind: 'leader', car: 0 }], [2.5, { kind: 'coldTyres' }])).toEqual(['leader0']);
    expect(queue(3, [2, { kind: 'insidePass' }], [2.5, GAIN])).toEqual(['gain']);
    expect(queue(3, [2, { kind: 'darkSection' }], [2.5, LOST])).toEqual(['lost']);
  });

  it('「插进去了」还没轮到、已经没超成了:只说没成', () => {
    expect(queue(3, [1.6, { kind: 'insidePass' }], [2.4, { kind: 'failedPass' }])).toEqual(['failedPass']);
  });

  it('一眨眼的事晚了就不说;胎还烫着、车还歪着,晚几秒照说;翻着滑等得到「翻了」那句说完', () => {
    expect(queue(3, [0.5, { kind: 'insidePass' }])).toEqual([]);
    expect(queue(3, [0.5, { kind: 'aquaplane' }])).toEqual([]);
    expect(queue(6, [0.5, { kind: 'rivalPit' }])).toEqual([]);
    expect(queue(6, [0.5, { kind: 'overheat' }])).toEqual(['overheat']);
    expect(queue(6, [0.5, { kind: 'damagePull' }])).toEqual(['damagePull']);
    expect(queue(3, [1.2, { kind: 'roofRun' }])).toEqual(['roofRun']);
  });

  it('过了气的不占位子:后来的事不急也说得上', () => {
    expect(queue(3, [0.2, { kind: 'insidePass' }], [2.6, { kind: 'battle', ahead: true }])).toEqual(['chasing']);
  });

  it('刚说完那口气里来的事,等喘完再说;大事不等', () => {
    const { said, man, run } = booth();
    man.hear({ kind: 'lap', lap: 2, last: false });
    run(3.1);
    man.hear(GAIN);
    expect(said).toEqual(['lap']);
    run(RACE_CALL.breath);
    expect(said).toEqual(['lap', 'gain']);
    run(3.1);
    man.hear({ kind: 'crash', hard: 1 });
    expect(said).toEqual(['lap', 'gain', 'crash']);
  });
});

describe('一来一回不能只剩一半', () => {
  /** 每句两秒;`absent` 里的句子没有录音,说到一半也能往里加。 */
  function desk(seed: number) {
    const said: string[] = [];
    const absent = new Set<string>();
    const mouth = (who: string): Mouth => ({
      talking: false,
      lacks: (n) => absent.has(n.replace('voice/', '')),
      say: (n) => (said.push(`${who} ${n.replace('voice/', '')}`), 2),
      stop: () => {},
    });
    const box = new Commentator(mouth('G'), new Rng(seed), false, mouth('K'), 107);
    const run = (seconds: number): void => {
      for (let i = 0; i < Math.round(seconds * 60); i++) box.update(4, true, 1 / 60);
    };
    return { said, absent, box, run };
  }
  const SEEDS = Array.from({ length: 40 }, (_, k) => k + 1);

  it('搭档叫了一声,是什么事一定报得出来:叫的时候又来了别的事,排在后面', () => {
    let shouts = 0;
    for (const seed of SEEDS) {
      const { said, box, run } = desk(seed);
      box.hear({ kind: 'crash', hard: 1 });
      if (!said[0]?.startsWith('K ')) continue;
      shouts++;
      run(1);
      box.hear(seed % 2 === 0 ? { kind: 'place', position: 4, by: 1 } : { kind: 'lap', lap: 3, last: true });
      run(4);
      expect(said[1]).toMatch(/^G crash-/);
      expect(said[2]).toMatch(seed % 2 === 0 ? /^G gain-/ : /^G last-/);
    }
    expect(shouts).toBeGreaterThan(8);
  });

  it('叫声刚落、下一步还没轮到的那一刻来的事,也插不到前面', () => {
    let shouts = 0;
    for (const seed of SEEDS) {
      const said: string[] = [];
      const make = (who: string) => ({ talking: false, say(n: string): number { said.push(`${who} ${n.replace('voice/', '')}`); this.talking = true; return 0; }, stop: () => {} });
      const [lead, partner] = [make('G'), make('K')];
      const box = new Commentator(lead, new Rng(seed), false, partner, 107);
      box.hear({ kind: 'crash', hard: 1 });
      if (!said[0]?.startsWith('K ')) continue;
      shouts++;
      box.update(4, true, 1 / 60);
      partner.talking = false;
      box.hear({ kind: 'place', position: 4, by: 1 });
      box.update(4, true, 1 / 60);
      expect(said[1]).toMatch(/^G crash-/);
    }
    expect(shouts).toBeGreaterThan(8);
  });

  /** 聊到正说着一句、后面还剩 `left` 句的时候。 */
  function chatting(seed: number, left: number) {
    const d = desk(seed);
    const talks = banter.talks as Record<string, { readonly lines: readonly unknown[] }>;
    for (let i = 0; i < 9000; i++) {
      const before = d.said.length;
      d.run(0.1);
      const [, topic = '', k = ''] = /^. talk-(\w+)-(\d+)$/.exec(d.said.at(-1) ?? '') ?? [];
      if (d.said.length > before && talks[topic]?.lines.length === Number(k) + 1 + left) return { ...d, answer: `talk-${topic}-${Number(k) + 1}` };
    }
    throw new Error('没聊到这种时候');
  }

  it('聊天只剩最后一句答话:一般的事等它说完,大事才打断;还剩得多就照旧打断', () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const calm = chatting(seed, 1);
      const at = calm.said.length;
      calm.box.hear({ kind: 'place', position: 4, by: 1 });
      calm.run(6);
      expect(calm.said[at]).toContain(calm.answer);
      expect(calm.said[at + 1]).toMatch(/^G gain-/);

      const big = chatting(seed, 1);
      big.box.hear({ kind: 'crash', hard: 1 });
      big.run(3);
      expect(big.said[at]).toMatch(/^(G crash|K shouts)-/);

      const long = chatting(seed, 2);
      const from = long.said.length;
      long.box.hear({ kind: 'place', position: 4, by: 1 });
      long.run(3);
      expect(long.said[from]).toMatch(/^G gain-/);
    }
  });

  it('开口才发现这句没录音:接它的话不单独冒出来;没录上的是叫声,事照样报', () => {
    let shouts = 0;
    for (const seed of SEEDS) {
      const { said, absent, box, run } = desk(seed);
      box.hear({ kind: 'crash', hard: 1 });
      absent.add((said[0] ?? '').slice(2));
      run(3.2);
      if (said[0]?.startsWith('K ')) {
        shouts++;
        expect(said[1]).toMatch(/^G crash-/);
      } else expect(said).toHaveLength(1);
    }
    expect(shouts).toBeGreaterThan(8);
    const { said, absent, answer, run } = chatting(3, 1);
    absent.add((said.at(-1) ?? '').slice(2));
    run(3);
    expect(said.at(-1)).not.toContain(answer);
  });

  it('没录音的只带走接它的话:自己立得住的照说,领奖台照样宣布冠军,开场照样报杆位', () => {
    const last = desk(1);
    for (let k = 0; k < banter.replies.finish.length; k++) last.absent.add(`re-finish-${k}`);
    for (let k = 0; k < lines.podium.length; k++) last.absent.add(`podium-${k}`);
    last.box.hear({ kind: 'finish', position: 6 });
    last.box.podium(2);
    last.run(20);
    expect(last.said.filter((n) => /winner|podiumRe/.test(n)).map((n) => n.replace(/\d*-\d+$/, ''))).toEqual(['G winner', 'K podiumRe']);

    const { said, absent, box, run } = desk(1);
    box.welcome();
    run(1);
    absent.add((said[0] ?? '').slice(2));
    run(15);
    expect(said.map((n) => n.replace(/\d*-\d+$/, '')).slice(0, 4)).toEqual(['G w', 'K helloDay', 'G pole', 'K gridRe']);
  });

  it('轮到了才知道接的那句没录音:后面回的那句也不说', () => {
    for (const seed of SEEDS) {
      const { said, absent, box, run } = desk(seed);
      box.hear({ kind: 'crash', hard: 1 });
      for (let k = 0; k < banter.replies.crash.length; k++) absent.add(`re-crash-${k}`);
      run(5);
      expect(said.some((n) => n.includes('acks-'))).toBe(false);
    }
  });
});

describe('每一步都跑的地方不留垃圾', () => {
  it('正说着的时候,十万步里堆不长', () => {
    const absent = new Set(['voice/nothing-0']);
    const mouth = { talking: false, lacks: (n: string) => absent.has(n), say: () => 0, stop: () => {} };
    const box = new Commentator(mouth, new Rng(1), false);
    box.hear({ kind: 'lap', lap: 2, last: false });
    mouth.talking = true;
    const moved = Array.from({ length: 8 }, () => {
      const before = process.memoryUsage().heapUsed;
      for (let i = 0; i < 100_000; i++) box.update(4, true, 1 / 60);
      return Math.abs(process.memoryUsage().heapUsed - before);
    });
    // 头两轮是引擎自己在编译。每步拼一个名字的话,往后每一轮都要长三兆,或者被回收掉五兆。
    expect(moved.slice(2).filter((bytes) => bytes > 1e6).length).toBeLessThan(3);
  });
});

describe('整场的节制:最近说得太满就歇一歇', () => {
  /** 两个人,每句 `length` 秒;记下什么时候开口说了什么。 */
  function pair(seed: number, length: number) {
    const said: { readonly name: string; readonly at: number }[] = [];
    const state = { now: 0, length };
    const mouth: Mouth = { talking: false, say: (n) => (said.push({ name: n.replace('voice/', ''), at: state.now }), state.length), stop: () => {} };
    const run = (box: Commentator, seconds: number, running = true, each?: () => void): void => {
      for (let i = 0; i < Math.round(seconds * 60); i++) {
        each?.();
        box.update(4, running, 1 / 60);
        state.now += 1 / 60;
      }
    };
    return { said, state, mouth, run, rng: new Rng(seed) };
  }

  it('一件接一件地来事:开头只喘口气,说满了就每件说完多歇一会儿;大事照样不等', () => {
    const { said, state, mouth, run, rng } = pair(1, 3);
    const box = new Commentator(mouth, rng, false);
    run(box, 40, true, () => box.hear({ kind: 'place', position: 5, by: 1 }));
    const gaps = said.slice(1).map(({ at }, i) => at - (said[i]?.at ?? 0) - 3);
    expect(gaps[0]).toBeLessThan(RACE_CALL.breath + 0.1);
    for (const gap of gaps.slice(4)) expect(gap).toBeGreaterThan(RACE_CALL.recover - 0.1);
    // 正好说完一句、才歇了一小会儿。
    while (box.speaking) run(box, 1 / 60);
    run(box, RACE_CALL.breath + 0.2);
    box.hear({ kind: 'crash', hard: 1 });
    expect(said.at(-1)).toMatchObject({ name: expect.stringMatching(/^crash-/), at: state.now });
  });

  it('聊完一大段,等满了才又起话头;也不会一直闷着', () => {
    let long = 0;
    for (const seed of [1, 2, 3, 4]) {
      const { said, mouth, run, rng } = pair(seed, 4);
      run(new Commentator(mouth, rng, false, mouth, 107), 400);
      let lines = 1;
      said.slice(1).forEach(({ at }, i) => {
        const gap = at - (said[i]?.at ?? 0) - 4;
        if (gap > 1 && lines >= 5) {
          long++;
          expect(gap).toBeGreaterThan(RACE_CALL.chatAfter[1]);
          expect(gap).toBeLessThan(RACE_CALL.chatAfter[1] + 1);
        }
        lines = gap > 1 ? 1 : lines + 1;
      });
    }
    expect(long).toBeGreaterThan(20);
  });

  it('最近一直在说,搭档就不接话;缓过来、倒带重来,又接', () => {
    const answered = (quiet: number, rewound = false): number =>
      Array.from({ length: 40 }, (_, k) => k + 1).filter((seed) => {
        const { said, state, mouth, run, rng } = pair(seed, 40);
        const box = new Commentator(mouth, rng, false, mouth, 107);
        box.hear({ kind: 'lap', lap: 2, last: false });
        // 接话之间最多停半秒,停过这么久就是说完了。
        for (let still = 0; still < 0.7; still = box.speaking ? 0 : still + 1 / 60) run(box, 1 / 60, false);
        run(box, quiet, false);
        if (rewound) box.hush();
        state.length = 2;
        box.hear({ kind: 'crash', hard: 1 });
        run(box, 10, false);
        return said.some(({ name }) => name.startsWith('re-crash-'));
      }).length;
    expect(answered(0)).toBe(0);
    expect(answered(30)).toBeGreaterThan(10);
    expect(answered(0, true)).toBeGreaterThan(10);
  });
});
