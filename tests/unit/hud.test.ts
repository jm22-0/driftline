import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Rng } from '../../src/core/rng';
import { Hud, type HudFrame, formatClock, formatDelta, formatLap } from '../../src/game/hud';
import { damageStep } from '../../src/game/hudCluster';
import { GlyphText } from '../../src/game/hudGlyphs';
import { RaceSession } from '../../src/game/raceSession';
import { Standings } from '../../src/game/standings';
import { Race } from '../../src/game/race';
import type { Weather } from '../../src/game/weather';
import { type PitLane, createPitLane } from '../../src/game/pitLane';
import { type TrackLayout, generateTrack } from '../../src/game/trackLayout';
import { HUD_TUNING, MINIMAP_TUNING, RACE_FORMAT, TRACK } from '../../src/game/tuning';
import { DRIVERS } from '../../src/game/drivers';

const RIVAL_NAMES = DRIVERS.map((d) => d.name);

// 确保在 Node.js 环境下拥有完备的轻量级 DOM 模拟
class MockNode {
  id = '';
  className = '';
  textContent = '';
  hidden = false;
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  children: MockNode[] = [];
  parent: MockNode | null = null;
  tagName: string;

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  append(...nodes: (MockNode | string)[]): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        const textNode = new MockNode('#text');
        textNode.textContent = node;
        textNode.parent = this;
        this.children.push(textNode);
      } else {
        node.parent = this;
        this.children.push(node);
      }
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'class') this.className = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  remove(): void {
    if (this.parent !== null) {
      const idx = this.parent.children.indexOf(this);
      if (idx !== -1) {
        this.parent.children.splice(idx, 1);
      }
      this.parent = null;
    }
  }

  replaceChildren(): void {
    this.children.length = 0;
  }

  querySelector(selector: string): MockNode | null {
    return querySelectorImpl(this, selector);
  }
}

function querySelectorImpl(root: MockNode, selector: string): MockNode | null {
  for (const child of root.children) {
    if (matchesSelector(child, selector)) {
      return child;
    }
    const found = querySelectorImpl(child, selector);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

function matchesSelector(node: MockNode, selector: string): boolean {
  if (selector.startsWith('#')) {
    return node.id === selector.slice(1) || node.attributes.get('id') === selector.slice(1);
  }
  if (selector.startsWith('.')) {
    const cls = selector.slice(1);
    const classes = (node.className || node.attributes.get('class') || '').split(/\s+/);
    return classes.includes(cls);
  }
  return node.tagName.toLowerCase() === selector.toLowerCase();
}

/** 一帧读数,只写这条测试关心的那几项。 */
function makeFrame(over: Partial<Omit<HudFrame, 'car'>> & { car?: Partial<HudFrame['car']> } = {}): HudFrame {
  const { car, ...rest } = over;
  return {
    cars: [],
    race: null,
    standings: null,
    session: null,
    control: null,
    pit: null,
    arc: 0,
    ...rest,
    car: {
      speed: 0,
      rpm: 0,
      gear: 0,
      throttle: 0,
      airBrake: 0,
      reverse: 0,
      fuel: 1,
      tireWear: 0,
      brakeHeat: 0,
      damage: { front: 0, rear: 0, left: 0, right: 0 },
      damageTotal: 0,
      steerPull: 0,
      wheelSlip: 0,
      offTrack: false,
      tripMetres: 0,
      ...car,
    },
  };
}

/** 四辆车依次排开,`distances[i]` 是第 i 辆跑了多远(第 0 辆是玩家)。 */
function makeStandings(distances: readonly number[]): Standings {
  const ids = distances.map((_, i) => (i === 0 ? 'player' : `rival${i - 1}`));
  const standings = new Standings(ids, 10000);
  standings.reset(ids.map(() => 0));
  // 一步跨太大会被当成倒车绕圈,分小步走。
  for (let step = 1; step <= 10; step++) {
    distances.forEach((d, i) => standings.setArc(i, (d * step) / 10));
    standings.update();
  }
  return standings;
}

/** 仪表数字画的是路径,文字在 `aria-label` 上。 */
function digits(root: ParentNode, selector: string): string | null {
  return root.querySelector(selector)?.getAttribute('aria-label') ?? null;
}

beforeAll(() => {
  // 注入 __BUILD_ID__ 全局定义
  (globalThis as unknown as { __BUILD_ID__: string }).__BUILD_ID__ = '#test-build 123456';

  const mockDoc = {
    createElement: (tag: string) => new MockNode(tag) as unknown as HTMLElement,
    createElementNS: (_ns: string, tag: string) => new MockNode(tag) as unknown as SVGElement,
    createTextNode: (text: string) => {
      const n = new MockNode('#text');
      n.textContent = text;
      return n as unknown as Text;
    },
  };

  Object.defineProperty(globalThis, 'document', {
    value: mockDoc,
    writable: true,
    configurable: true,
  });
});

describe('HUD 与小地图 UI 逻辑', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = (globalThis.document as unknown as { createElement: (t: string) => MockNode }).createElement('div') as unknown as HTMLDivElement;
  });

  it('时间格式化:走着的表从 0 开始,没有成绩的显示横线', () => {
    expect(formatClock(0)).toBe("0'00.000");
    expect(formatClock(-1)).toBe("0'00.000");
    expect(formatClock(5.32)).toBe("0'05.320");
    expect(formatLap(65.04)).toBe("1'05.040");
    expect(formatLap(125.89)).toBe("2'05.890");
    expect(formatLap(0)).toBe("-'--.---");
    expect(formatLap(-1)).toBe("-'--.---");
  });

  it('Delta 格式化 formatDelta 正确输出带符号秒数', () => {
    expect(formatDelta(-0.35)).toBe('−0.35');
    expect(formatDelta(0.42)).toBe('+0.42');
    expect(formatDelta(-1.05)).toBe('−1.05');
    expect(formatDelta(0)).toBe('±0.00');
  });

  it('Hud 初始化创建所有必要节点且包含构建号', () => {
    const rng = new Rng(42);
    const layout = generateTrack(rng.fork());
    const race = new Race(layout);

    const hud = new Hud(container, 42, layout, race);

    const root = container.querySelector('#readout');
    expect(root).not.toBeNull();

    // 速度显示节点
    const speed = container.querySelector('.readout-speed');
    expect(speed).not.toBeNull();

    // 圈数、本圈时间、分段差
    expect(container.querySelector('.hud-lap-badge')?.textContent).toBe('1');
    expect(
      container.querySelector('.hud-current-time')?.querySelector('.hud-digits')?.getAttribute('aria-label'),
    ).toBe("0'00.000");
    expect((container.querySelector('.hud-delta-badge') as HTMLElement | null)?.hidden).toBe(true);

    // 小地图 SVG
    const minimapCard = container.querySelector('.hud-minimap-card');
    expect(minimapCard).not.toBeNull();
    const svg = minimapCard?.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg?.querySelector('.hud-map-path-line')).not.toBeNull();
    expect(svg?.querySelector('.hud-map-player')).not.toBeNull();

    // 构建号与操作说明 (必须保留在左下角)
    const build = container.querySelector('.readout-build');
    expect(build).not.toBeNull();
    expect(build?.textContent).toBe('#test-build 123456');

    const help = container.querySelector('.readout-help');
    expect(help).not.toBeNull();
    expect(help?.textContent).toContain('S Brake');

    hud.dispose();
    expect(container.querySelector('#readout')).toBeNull();
  });

  it('Hud.update 能够无报错地更新速度、圈时、Delta 与玩家光标', () => {
    const rng = new Rng(42);
    const layout = generateTrack(rng.fork());
    const race = new Race(layout);

    const hud = new Hud(container, 42, layout, race);

    // 模拟推进状态
    race.lapTime = 14.28;
    race.delta = -0.45;
    race.deltaTimer = 2.0;

    hud.update(
      makeFrame({
        race,
        car: { speed: 25 },
        cars: [{ position: { x: 10, z: 20 }, yaw: 0.5, groundSpeed: 25 }],
      }),
    );

    expect(digits(container, '.hud-speed-num')).toBe('90'); // 25 m/s * 3.6 = 90 km/h
    expect(
      container.querySelector('.hud-current-time')?.querySelector('.hud-digits')?.getAttribute('aria-label'),
    ).toBe("0'14.280");
    expect(container.querySelector('.hud-map-player')?.getAttribute('transform')).toContain('rotate');

    const deltaBadge = container.querySelector('.hud-delta-badge');
    expect(deltaBadge?.textContent).toBe('−0.45');
    expect(deltaBadge?.className).toContain('hud-delta-ahead');

    hud.dispose();
  });

  it('传入精选赛道数据时渲染 TARGET 行,没传时不渲染', () => {
    const rng = new Rng(42);
    const layout = generateTrack(rng.fork());
    const race = new Race(layout);

    const hudWithout = new Hud(container, 42, layout, race);
    expect(container.querySelector('.hud-target-val')).toBeNull();
    hudWithout.dispose();

    const hudWith = new Hud(container, 135, layout, race, {
      seed: 135,
      name: 'Atlas Circuit',
      place: 'High Atlas',
      country: 'Morocco',
      flag: 'ma',
      terrain: 'Desert',
      theme: '荒漠',
      targetLapTime: 67.06,
    });
    const targetVal = container.querySelector('.hud-target-val');
    expect(targetVal?.textContent).toBe(formatLap(67.06));
    hudWith.dispose();
  });

  it('平地场景(track 为 null)下小地图安全隐藏且不报错', () => {
    const hud = new Hud(container, 1, null, null);
    const minimapCard = container.querySelector<HTMLDivElement>('.hud-minimap-card');
    expect(minimapCard?.style.display).toBe('none');

    // update 正常执行不崩溃
    expect(() => {
      hud.update(
        makeFrame({
          car: { speed: 10 },
          cars: [{ position: { x: 0, z: 0 }, yaw: 0, groundSpeed: 10 }],
        }),
      );
    }).not.toThrow();

    hud.dispose();
  });
});

describe('名次与排名表', () => {
  const cars = [50, 50, 50, 50].map((groundSpeed) => ({ position: { x: 0, z: 0 }, yaw: 0, groundSpeed }));
  /** 行跟着车走,不在 DOM 里重排;按行上写的名次取。 */
  const ranked = (board: Element | null): MockNode[] =>
    [...(board as unknown as MockNode).children].sort(
      (a, b) => Number(a.children[0]?.textContent) - Number(b.children[0]?.textContent),
    );
  const names = (board: Element | null): string[] => ranked(board).map((r) => r.children[1]?.textContent ?? '');
  const part = (root: Element, selector: string): MockNode =>
    root.querySelector(selector) as unknown as MockNode;

  it('有对手时显示名次,领跑时挂上高亮类', () => {
    const container = document.createElement('div');
    const hud = new Hud(container, 1, null, null, null);
    hud.update(makeFrame({ cars, standings: makeStandings([400, 300]) }));

    const badge = container.querySelector('.hud-pos-badge') as HTMLElement | null;
    expect(badge?.hidden).toBe(false);
    expect(badge?.textContent).toBe('1');
    expect(container.querySelector('.hud-pos-total')?.textContent).toBe('/ 2');
    expect(badge?.className).toContain('hud-pos-lead');

    hud.update(makeFrame({ cars, standings: makeStandings([300, 400]) }));
    expect(badge?.textContent).toBe('2');
    expect(badge?.className).not.toContain('hud-pos-lead');
    hud.dispose();
  });

  it('排名表按名次排,自己那行高亮,旁边红格是到前车的秒数,下面小字是到后车的', () => {
    const container = document.createElement('div');
    const hud = new Hud(container, 1, null, null, null);
    // 50 m/s:到前车 100 m = 2 秒,到后车 100 m = 2 秒。
    hud.update(makeFrame({ cars, standings: makeStandings([300, 400, 200, 100]) }));

    const board = container.querySelector('.hud-board');
    expect(names(board)).toEqual([RIVAL_NAMES[0], 'YOU', RIVAL_NAMES[1], RIVAL_NAMES[2]]);
    expect(ranked(board).map((r) => r.className.includes('is-player'))).toEqual([false, true, false, false]);
    expect(part(container, '.hud-board-gap').textContent).toBe('+ 2.00');
    expect(part(container, '.hud-board-gap').className).not.toContain('is-lead');
    expect(part(container, '.hud-board-behind').textContent).toBe('− 2.00');
    hud.dispose();
  });

  it('领跑时那一格变绿,换成领后车多少', () => {
    const container = document.createElement('div');
    const hud = new Hud(container, 1, null, null, null);
    hud.update(makeFrame({ cars, standings: makeStandings([400, 300]) }));
    expect(part(container, '.hud-board-gap').textContent).toBe('− 2.00');
    expect(part(container, '.hud-board-gap').className).toContain('is-lead');
    expect(part(container, '.hud-board-behind').textContent).toBe('');
    hud.dispose();
  });

  it('停着的车时间差不会变成几百秒', () => {
    const container = document.createElement('div');
    const hud = new Hud(container, 1, null, null, null);
    const parked = cars.map((c) => ({ ...c, groundSpeed: 0 }));
    hud.update(makeFrame({ cars: parked, standings: makeStandings([376, 400]) }));
    expect(part(container, '.hud-board-gap').textContent).toBe(
      `+ ${(24 / HUD_TUNING.gapMinSpeed).toFixed(2)}`,
    );
    hud.dispose();
  });

  it('换位时超车那行闪绿、被超的闪红,名次数字翻一下;顺序没变不重复触发', () => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    const hud = new Hud(container, 1, null, null, null);
    hud.update(makeFrame({ cars, standings: makeStandings([300, 400]) }));
    const rows = (container.querySelector('.hud-board') as unknown as MockNode).children;
    const flash = (name: string): string =>
      rows.find((r) => r.children[1]?.textContent === name)?.children[3]?.className ?? '';
    const badge = part(container, '.hud-pos-badge');
    // 第一次摆放不是超车。
    expect(flash('YOU')).toBe('hud-flash');
    expect(badge.className).not.toContain('roll');

    const before = rows.find((r) => r.children[1]?.textContent === 'YOU')?.style['transform'];
    hud.update(makeFrame({ cars, standings: makeStandings([400, 300]) }));
    expect(flash('YOU')).toContain('is-up');
    expect(flash(RIVAL_NAMES[0] ?? '')).toContain('is-down');
    expect(badge.className).toContain('roll-up');
    expect(rows.find((r) => r.children[1]?.textContent === 'YOU')?.style['transform']).not.toBe(before);

    const once = [flash('YOU'), badge.className];
    vi.advanceTimersByTime(HUD_TUNING.board.holdMs * 2);
    hud.update(makeFrame({ cars, standings: makeStandings([400, 300]) }));
    expect([flash('YOU'), badge.className]).toEqual(once);
    hud.dispose();
    vi.useRealTimers();
  });

  it('并排缠斗来回互换不会让排名表闪', () => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    const hud = new Hud(container, 1, null, null, null);
    const badge = (): string => part(container, '.hud-pos-badge').textContent;
    const at = (player: number, rival: number): void =>
      hud.update(makeFrame({ cars, standings: makeStandings([player, rival]) }));
    at(300, 310);
    // 差距在门槛以内:真实名次换了,表不动。
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(100);
      at(300 + (i % 2), 300 + ((i + 1) % 2));
      expect(badge()).toBe('2');
    }
    // 明确超过去了才换;紧接着又被超回来,要等上一次滑完。
    at(320, 300);
    expect(badge()).toBe('1');
    at(300, 320);
    expect(badge()).toBe('1');
    vi.advanceTimersByTime(HUD_TUNING.board.holdMs);
    at(300, 320);
    expect(badge()).toBe('2');
    hud.dispose();
    vi.useRealTimers();
  });

  it('每个对手都有名字', () => {
    expect(RIVAL_NAMES.length).toBeGreaterThanOrEqual(RACE_FORMAT.rivalCount);
    expect(new Set(RIVAL_NAMES).size).toBe(RIVAL_NAMES.length);
  });

  it('没有对手(flat 场地)时名次与排名表整个隐藏,不占位', () => {
    const container = document.createElement('div');
    const hud = new Hud(container, 1, null, null, null);
    hud.update(makeFrame());
    expect((container.querySelector('.hud-pos-badge') as HTMLElement | null)?.hidden).toBe(true);
    expect((container.querySelector('.hud-board') as unknown as MockNode).children).toHaveLength(0);
    hud.dispose();
  });
});

describe('仪表组', () => {
  function mount(car: Partial<HudFrame['car']>): HTMLElement {
    const container = document.createElement('div');
    new Hud(container, 1, null, null, null).update(makeFrame({ car }));
    return container;
  }
  const lit = (root: HTMLElement): number => {
    let count = 0;
    const walk = (node: MockNode): void => {
      count += node.className.includes('is-lit') ? 1 : 0;
      node.children.forEach(walk);
    };
    walk(root as unknown as MockNode);
    return count;
  };

  it('挡位、踏板、转速条跟着读数走', () => {
    const root = mount({ gear: 3, throttle: 1, airBrake: 0.5, rpm: 3600 });
    expect(digits(root, '.hud-gear')).toBe('4');
    const throttle = Number(root.querySelector('.hud-pedal-throttle')?.getAttribute('height'));
    const brake = Number(root.querySelector('.hud-pedal-brake')?.getAttribute('height'));
    expect(brake).toBeCloseTo(throttle / 2, 0);
    // 3600 / 7200 转 = 亮一半。
    expect(lit(root)).toBe(HUD_TUNING.cluster.revSegments / 2);
    expect(digits(mount({ reverse: 1 }), '.hud-gear')).toBe('R');
  });

  it('该换挡时整条变红,转速落回去就恢复', () => {
    const container = document.createElement('div');
    const hud = new Hud(container, 1, null, null, null);
    hud.update(makeFrame({ car: { rpm: 6800 } }));
    const cluster = container.querySelector('.hud-cluster');
    expect(cluster?.getAttribute('class')).toContain('is-shifting');
    const high = lit(container);
    hud.update(makeFrame({ car: { rpm: 4000 } }));
    expect(cluster?.getAttribute('class')).not.toContain('is-shifting');
    expect(lit(container)).toBeLessThan(high);
  });

  it('车身哪边坏了就哪边变色', () => {
    const root = mount({ damage: { front: 0.9, rear: 0, left: 0.1, right: 0.4, roof: 0.7 } });
    const level = (zone: string): string =>
      root.querySelector(`.hud-zone-${zone}`)?.getAttribute('class') ?? '';
    expect(level('front')).toContain('is-level-3');
    expect(level('rear')).toContain('is-level-0');
    expect(level('left')).toContain('is-level-1');
    expect(level('right')).toContain('is-level-2');
    expect(level('roof')).toContain('is-level-3');
    expect([0, 0.04, 0.05, 0.3, 0.6, 1].map(damageStep)).toEqual([0, 0, 1, 2, 3, 3]);
  });

  it('车身和轮胎各写各的百分比', () => {
    const root = mount({ damageTotal: 0.37, tireWear: 0.1 });
    expect(root.querySelector('.hud-body')?.textContent).toBe('BODY 63%');
    expect(root.querySelector('.hud-body')?.getAttribute('class')).toContain('is-level-2');
    expect(root.querySelector('.hud-tyre-life')?.textContent).toBe('TYRE 90%');
  });

  it('油快没了变红', () => {
    expect(mount({ fuel: 0.5 }).querySelector('.hud-fuel')?.getAttribute('class')).toBe('hud-fuel');
    expect(mount({ fuel: 0.1 }).querySelector('.hud-fuel')?.getAttribute('class')).toContain('is-low');
  });

  it('数字变短时多出来的那几位清空', () => {
    const text = new GlyphText(0, 0, 16, 'end', 3);
    const inner = (text.element as unknown as MockNode).children[0];
    text.set('100');
    text.set('99');
    expect(inner?.children.map((c) => c.getAttribute('d') !== '')).toEqual([true, true, false]);
  });
});

describe('指示灯只反映真实状态', () => {
  const on = (root: HTMLElement, name: string): boolean =>
    (root.querySelector(`.hud-lamp-${name}`)?.getAttribute('class') ?? '').includes('is-on');
  const NAMES = ['fuel', 'brake', 'tyre', 'pit', 'tc', 'steer', 'track', 'damage'];

  function mount(over: Parameters<typeof makeFrame>[0]): HTMLElement {
    const container = document.createElement('div');
    new Hud(container, 1, null, null, null).update(makeFrame(over));
    return container;
  }

  it('一切正常时全灭', () => {
    const root = mount({});
    expect(NAMES.filter((name) => on(root, name))).toEqual([]);
  });

  it.each([
    ['fuel', { car: { fuel: 0.1 } }],
    ['brake', { car: { brakeHeat: 0.8 } }],
    ['tyre', { car: { tireWear: 0.7 } }],
    ['pit', { pit: { phase: 'idle', remaining: 0, inside: false, inLane: true, limited: false } }],
    ['tc', { car: { wheelSlip: 0.1, throttle: 1 } }],
    ['steer', { car: { steerPull: -0.02 } }],
    ['track', { car: { offTrack: true } }],
    ['damage', { car: { damageTotal: 0.3 } }],
  ] as const)('%s 灯只在对应状态下亮', (name, over) => {
    const root = mount(over);
    expect(NAMES.filter((lamp) => on(root, lamp))).toEqual([name]);
  });

  it('瞬时信号至少亮一小会儿,然后灭', () => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    const hud = new Hud(container, 1, null, null, null);
    hud.update(makeFrame({ car: { offTrack: true } }));
    hud.update(makeFrame());
    expect(on(container, 'track')).toBe(true);
    vi.advanceTimersByTime(HUD_TUNING.lamps.latchMs + 1);
    hud.update(makeFrame());
    expect(on(container, 'track')).toBe(false);
    hud.dispose();
    vi.useRealTimers();
  });

  it('损伤加重时那一块跳一下,没变或修好不跳', () => {
    const container = document.createElement('div');
    const hud = new Hud(container, 1, null, null, null);
    const front = (value: number): string => {
      hud.update(makeFrame({ car: { damage: { front: value, rear: 0, left: 0, right: 0 } } }));
      return container.querySelector('.hud-zone-front')?.getAttribute('class') ?? '';
    };
    expect(front(0)).not.toContain('is-hit');
    const hit = front(0.4);
    expect(hit).toContain('is-hit');
    expect(front(0.4)).toBe(hit);
    expect(front(0)).not.toContain('is-hit');
    hud.dispose();
  });
});

describe('过线圈时面板', () => {
  function finishLap(race: Race, time: number, delta: number | null, best: boolean): void {
    Object.assign(race, { laps: race.laps + 1, lastLapTime: time, delta, deltaTimer: 3, isNewBestLap: best });
  }

  it('过线时弹出上一圈用时和差值,几秒后收起;圈时列表高亮最快圈', () => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    const race = new Race(generateTrack(new Rng(1)));
    const hud = new Hud(container, 1, null, race, null);
    const panel = (): MockNode => container.querySelector('.hud-lap-panel') as unknown as MockNode;
    const delta = (): MockNode => container.querySelector('.hud-lap-panel-delta') as unknown as MockNode;
    hud.update(makeFrame({ race }));
    expect(panel().hidden).toBe(true);

    finishLap(race, 74.083, null, true);
    hud.update(makeFrame({ race }));
    expect(panel().hidden).toBe(false);
    expect(panel().children[0]?.children[0]?.getAttribute('aria-label')).toBe("1'14.083");
    expect(delta().textContent).toBe('NEW BEST');
    expect(delta().className).toContain('is-best');
    // 同一个差值不再另挂一块分段牌子。
    expect((container.querySelector('.hud-delta-badge') as HTMLElement).hidden).toBe(true);

    vi.advanceTimersByTime(HUD_TUNING.lapPanelMs + 1);
    Object.assign(race, { deltaTimer: 0 });
    hud.update(makeFrame({ race }));
    expect(panel().hidden).toBe(true);
    // 过线差值还没过期,面板收起后也不能再冒出一块分段牌子。
    Object.assign(race, { delta: 0.4, deltaTimer: 0.4 });
    hud.update(makeFrame({ race }));
    expect((container.querySelector('.hud-delta-badge') as HTMLElement).hidden).toBe(true);

    finishLap(race, 75, 0.92, false);
    hud.update(makeFrame({ race }));
    expect(delta().textContent).toBe('+0.92');
    expect(delta().className).toContain('is-behind');

    const rows = (container.querySelector('.hud-laps') as unknown as MockNode).children.filter((r) => !r.hidden);
    expect(rows.map((r) => [r.children[0]?.textContent, r.children[1]?.textContent])).toEqual([
      ['1', "1'14.083"],
      ['2', "1'15.000"],
      ['3', "-'--.---"],
    ]);
    expect(rows.map((r) => r.className.includes('is-best'))).toEqual([true, false, false]);

    // 重开:面板和列表都清掉。
    Object.assign(race, { laps: 0, lastLapTime: 0 });
    hud.update(makeFrame({ race }));
    expect(panel().hidden).toBe(true);
    expect((container.querySelector('.hud-laps') as unknown as MockNode).children.filter((r) => !r.hidden)).toHaveLength(1);
    hud.dispose();
    vi.useRealTimers();
  });
});

describe('赛制下的最后一圈', () => {
  it('冲线那一圈照样弹面板、记进列表;之后的减速圈不再记', () => {
    const container = document.createElement('div');
    const race = new Race(generateTrack(new Rng(1)));
    const session = new RaceSession(3);
    session.begin({ skipCountdown: true });
    const hud = new Hud(container, 1, null, race, null);
    const panel = (): MockNode => container.querySelector('.hud-lap-panel') as unknown as MockNode;
    const times = (): (string | undefined)[] =>
      (container.querySelector('.hud-laps') as unknown as MockNode).children.filter((r) => !r.hidden).map((r) => r.children[1]?.textContent);

    for (const [laps, time] of [[1, 80], [2, 79]] as const) {
      Object.assign(race, { laps, lastLapTime: time });
      hud.update(makeFrame({ race, session }));
    }
    panel().hidden = true;
    Object.assign(race, { laps: 3, lastLapTime: 78 });
    hud.update(makeFrame({ race, session }));
    expect(panel().hidden).toBe(false);
    expect(times()).toEqual(["1'20.000", "1'19.000", "1'18.000"]);

    Object.assign(race, { laps: 4, lastLapTime: 120 });
    hud.update(makeFrame({ race, session }));
    expect(times()).toEqual(["1'20.000", "1'19.000", "1'18.000"]);
    hud.dispose();
  });
});

describe('车头名牌', () => {
  const cars = [0, 0, 0, 0, 0].map(() => ({ position: { x: 0, z: 0 }, yaw: 0, groundSpeed: 0 }));
  const tag = (distance: number, x: number, visible = true): { x: number; y: number; distance: number; visible: boolean } => ({
    x,
    y: 200,
    distance,
    visible,
  });

  it('只挂最近的几辆,背后和太远的不挂,越远越淡', () => {
    const container = document.createElement('div');
    const hud = new Hud(container, 1, null, null, null);
    hud.update(
      makeFrame({
        cars,
        standings: makeStandings([100, 200, 300, 400, 500]),
        tags: [tag(0, 0), tag(20, 100), tag(70, 500), tag(10, 900, false), tag(200, 1300)],
      }),
    );
    const nodes = (container.querySelector('.hud-tags') as unknown as MockNode).children;
    const shown = nodes.filter((n) => !n.hidden);
    expect(shown.map((n) => n.children[1]?.textContent)).toEqual([RIVAL_NAMES[0], RIVAL_NAMES[1]]);
    expect(shown.map((n) => n.children[0]?.textContent)).toEqual(['4', '3']);
    expect(Number(shown[0]?.style['opacity'])).toBeGreaterThan(Number(shown[1]?.style['opacity']));
    hud.dispose();
  });

  it('名牌上的名次和排名表一致,并排互换时也不打架', () => {
    const container = document.createElement('div');
    const hud = new Hud(container, 1, null, null, null);
    const tags = [tag(0, 0), tag(20, 100), tag(30, 500)];
    const places = (): string[] =>
      (container.querySelector('.hud-tags') as unknown as MockNode).children
        .filter((n) => !n.hidden)
        .map((n) => n.children[0]?.textContent ?? '');
    hud.update(makeFrame({ cars: cars.slice(0, 3), standings: makeStandings([100, 300, 299]), tags }));
    expect(places()).toEqual(['1', '2']);
    // 差距在门槛以内:表还没换,名牌也不能先换。
    hud.update(makeFrame({ cars: cars.slice(0, 3), standings: makeStandings([100, 300, 300.5]), tags }));
    expect(places()).toEqual(['1', '2']);
    hud.dispose();
  });
});

describe('赛制显示(M7)', () => {
  it('倒计时期间在画面中央显示剩余秒数', () => {
    const container = document.createElement('div');
    const hud = new Hud(container, 1, null, null, null);
    const session = new RaceSession();
    session.begin();

    hud.update(makeFrame({ session }));
    const el = container.querySelector('.hud-countdown') as HTMLElement | null;
    expect(el).not.toBeNull();
    expect(el?.hidden).toBe(false);
    expect(el?.textContent).toBe('3');
    hud.dispose();
  });

  it('圈数显示 n/N,冲线后不会变成 4/3', () => {
    const container = document.createElement('div');
    const race = new Race(generateTrack(new Rng(1)));
    const hud = new Hud(container, 1, null, race, null);
    const session = new RaceSession(3);
    session.begin({ skipCountdown: true });

    hud.update(makeFrame({ race, session }));
    const badge = container.querySelector('.hud-lap-badge') as HTMLElement | null;
    expect(badge?.textContent).toBe('1/3');

    // 跑完 3 圈之后 race.laps 会到 3,显示要停在 3/3。
    (race as unknown as { laps: number }).laps = 3;
    hud.update(makeFrame({ race, session }));
    expect(badge?.textContent).toBe('3/3');
    hud.dispose();
  });

  it('比赛结束后弹出结算面板,冠军在最上面,没冲线的显示 DNF', () => {
    const container = document.createElement('div');
    const hud = new Hud(container, 1, null, null, null);
    const session = new RaceSession(1);
    session.begin({ skipCountdown: true });

    // 让玩家冲线,对手原地不动,然后等过宽限期强制结算。
    const standings = new Standings(['player', 'rival'], 1000);
    standings.reset([0, 0]);
    for (const arc of [250, 500, 750, 990, 20]) {
      standings.setArc(0, arc);
      standings.setArc(1, 10);
      standings.update();
      session.update(1 / 60, standings);
    }
    for (let t = 0; t < 25; t += 1 / 60) {
      session.update(1 / 60, standings);
    }
    expect(session.phase).toBe('finished');

    hud.update(makeFrame({ session }));
    const panel = container.querySelector('.hud-results') as HTMLElement | null;
    expect(panel?.hidden).toBe(false);
    const rows = container.querySelector('.hud-results-body');
    expect(rows?.children.length).toBe(2);
    // 假 DOM 的 textContent 不聚合子节点,直接看子 span。
    const cells = (row: unknown): string[] =>
      ((row as { children?: { textContent?: string }[] }).children ?? []).map(
        (c) => c.textContent ?? '',
      );
    const first = cells(rows?.children[0]);
    expect(first[0]).toBe('1');
    expect(first[1]).toBe('YOU');
    // 没冲线的那辆记 DNF。
    expect(cells(rows?.children[1])[2]).toBe('DNF');
    hud.dispose();
  });

  it('没有赛制(flat 场地)时倒计时与结算都不出现', () => {
    const container = document.createElement('div');
    const hud = new Hud(container, 1, null, null, null);
    hud.update(makeFrame());
    expect((container.querySelector('.hud-countdown') as HTMLElement | null)?.hidden).toBe(true);
    expect((container.querySelector('.hud-results') as HTMLElement | null)?.hidden).toBe(true);
    hud.dispose();
  });
});

describe('界面文字', () => {
  // 人类定的:游戏里一律英文。漏一句中文,只有切到那个状态的玩家才看得见。
  it('任何状态下都不出现中文', () => {
    const container = document.createElement('div');
    const layout = generateTrack(new Rng(42).fork());
    const race = new Race(layout);
    const hud = new Hud(container, 135, layout, race, null, null);
    hud.setTrackState({ damp: 0.5, trackTempC: 24 } as Weather);
    const session = new RaceSession(3);
    session.begin();
    const seen: string[] = [];
    const walk = (node: MockNode): void => {
      seen.push(node.textContent);
      node.children.forEach(walk);
    };
    const pits = [
      { phase: 'idle', remaining: 0, inside: false, inLane: true, limited: true },
      { phase: 'idle', remaining: 0, inside: false, inLane: true, limited: false },
      { phase: 'idle', remaining: 0, inside: true, inLane: true, limited: false },
      { phase: 'servicing', remaining: 5, inside: true, inLane: true, limited: false },
    ] as const;
    for (const pit of pits) {
      hud.update(makeFrame({ race, session, pit }));
      walk(container as unknown as MockNode);
    }
    expect(seen).toContain('PIT LANE');
    expect(seen.filter((text) => /[\u4e00-\u9fff]/.test(text))).toEqual([]);
    hud.dispose();
  });
});

describe('小地图上的维修道入口', () => {
  /*
   * **不标它,这条道基本等于不存在。** 赛道是按 seed 生成的,玩家没有"记住
   * 这条赛道"这回事;入口在起跑线前 220 米,开到跟前才看得见楔形张开。
   *
   * 标的是一个点而不是整条岔路 —— 那是量出来的:比例尺约 0.18 单位/米,
   * 维修道离中心线 14.5~26.5 米折算成 2.6~4.7 个单位,而赛道自己的描边就有
   * 8 个单位宽,岔路整条会被压在赛道的线里面。
   */
  function layoutWithPit(): { layout: TrackLayout; lane: PitLane } {
    const rng = new Rng(42);
    const layout = generateTrack(rng.fork());
    return { layout, lane: createPitLane(layout, layout.halfWidth + TRACK.shoulderWidth) };
  }

  it('传了维修道就标出入口,不传就没有', () => {
    const { layout, lane } = layoutWithPit();
    const race = new Race(layout);

    const without = document.createElement('div');
    new Hud(without, 42, layout, race);
    expect(without.querySelector('.hud-map-pit-entry')?.getAttribute('r') ?? '').toBe('');

    const withPit = document.createElement('div');
    new Hud(withPit, 42, layout, race, null, lane);
    const mark = withPit.querySelector('.hud-map-pit-entry');
    expect(mark?.getAttribute('r')).toBe(String(MINIMAP_TUNING.pitEntryRadius));
    expect(Number(mark?.getAttribute('cx'))).toBeGreaterThan(0);
  });

  it('入口标在入口那一行上,不是标在起跑线上', () => {
    const { layout, lane } = layoutWithPit();
    const container = document.createElement('div');
    new Hud(container, 42, layout, new Race(layout), null, lane);
    const pit = container.querySelector('.hud-map-pit-entry');
    const start = container.querySelector('.hud-map-start-node');
    const dx = Number(pit?.getAttribute('cx')) - Number(start?.getAttribute('cx'));
    const dy = Number(pit?.getAttribute('cy')) - Number(start?.getAttribute('cy'));
    /*
     * 入口在起跑线前 220 米,小地图比例尺约 0.18 单位/米 —— 直线距离会小于
     * 220 × 0.18(赛道是弯的),但一定不该是 0。**这一条防的是"标错成 0 号
     * 采样"**:那种错在图上就是两个点重合,一眼看不出来。
     */
    expect(Math.hypot(dx, dy)).toBeGreaterThan(5);
  });
});
