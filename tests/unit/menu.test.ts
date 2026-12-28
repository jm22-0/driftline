import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Menu } from '../../src/game/menu';

/**
 * 轻量级 DOM 模拟,补足 `Menu` 需要的那部分(创建节点、事件监听、
 * 属性/文本读写)。和 `hud.test.ts` 的 `MockNode` 同一类思路,但 `Hud`
 * 不挂事件监听,`Menu` 挂了(按钮点击、表单提交),所以这里多补了
 * `addEventListener` / `dispatch`。
 */
class MockNode {
  id = '';
  className = '';
  textContent = '';
  hidden = false;
  value = '';
  type = '';
  min = '';
  step = '';
  htmlFor = '';
  attributes = new Map<string, string>();
  children: MockNode[] = [];
  parent: MockNode | null = null;
  tagName: string;
  private readonly listeners = new Map<string, ((event: { preventDefault(): void }) => void)[]>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  append(...nodes: (MockNode | string)[]): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        continue;
      }
      node.parent = this;
      this.children.push(node);
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'class') this.className = value;
  }

  addEventListener(type: string, handler: (event: { preventDefault(): void }) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(handler);
    this.listeners.set(type, list);
  }

  /** 测试用:模拟一次事件触发。 */
  dispatch(type: string): void {
    let prevented = false;
    const event = { preventDefault: () => { prevented = true; } };
    for (const handler of this.listeners.get(type) ?? []) {
      handler(event);
    }
    void prevented;
  }

  focus(): void {}

  /** 测试用:模拟在这个节点上按下一个键。 */
  press(code: string): void {
    const event = { code, preventDefault: () => {} };
    for (const handler of this.listeners.get('keydown') ?? []) handler(event);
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
    return node.id === selector.slice(1);
  }
  if (selector.startsWith('.')) {
    const cls = selector.slice(1);
    return node.className.split(/\s+/).includes(cls);
  }
  return node.tagName.toLowerCase() === selector.toLowerCase();
}

beforeAll(() => {
  const mockDoc = {
    createElement: (tag: string) => new MockNode(tag) as unknown as HTMLElement,
  };
  Object.defineProperty(globalThis, 'document', {
    value: mockDoc,
    writable: true,
    configurable: true,
  });
});

const NOOP_CALLBACKS = {
  onResume: () => {},
  onRestart: () => {},
  onChangeCircuit: () => {},
  onVolumeChange: (_volume: number) => {},
  onToggleMute: () => {},
  onToggleCommentary: () => {},
  onToggleCaptions: () => {},
  onToggleRays: () => {},
  onToggleDrivingLine: () => {},
      onToggleView: () => {},
};

describe('Menu 暂停菜单', () => {
  let container: MockNode;

  beforeEach(() => {
    container = new MockNode('div');
  });

  it('初始隐藏,show/hide/toggle 正确切换', () => {
    const menu = new Menu(container as unknown as HTMLElement, { volume: 0.5, muted: false, commentary: true, captions: true }, {
      ...NOOP_CALLBACKS,
    });

    const overlay = container.querySelector('#menu-overlay');
    expect(overlay?.hidden).toBe(true);
    expect(menu.isOpen).toBe(false);

    menu.show();
    expect(overlay?.hidden).toBe(false);
    expect(menu.isOpen).toBe(true);

    menu.toggle();
    expect(overlay?.hidden).toBe(true);
    expect(menu.isOpen).toBe(false);

    menu.hide();
    expect(overlay?.hidden).toBe(true);
  });

  it('继续按钮触发 onResume', () => {
    let resumed = false;
    const menu = new Menu(container as unknown as HTMLElement, { volume: 0.5, muted: false, commentary: true, captions: true }, {
      ...NOOP_CALLBACKS,
      onResume: () => { resumed = true; },
    });
    menu.show();

    const button = container.querySelector('.menu-button-primary');
    expect(button?.textContent).toContain('Resume');
    button?.dispatch('click');

    expect(resumed).toBe(true);
  });

  it('重开按钮触发 onRestart', () => {
    let restarted = false;
    const menu = new Menu(container as unknown as HTMLElement, { volume: 0.5, muted: false, commentary: true, captions: true }, {
      ...NOOP_CALLBACKS,
      onRestart: () => { restarted = true; },
    });
    void menu;

    // 第二个 .menu-button(第一个是 primary 的继续按钮)。
    const restartButton = container.querySelector('#menu-overlay')?.children
      .flatMap((card) => card.children)
      .find((node) => node.className === 'menu-button');
    restartButton?.dispatch('click');

    expect(restarted).toBe(true);
  });

  it('换赛道按钮触发 onChangeCircuit', () => {
    let changed = false;
    const menu = new Menu(container as unknown as HTMLElement, { volume: 0.5, muted: false, commentary: true, captions: true }, {
      ...NOOP_CALLBACKS,
      onChangeCircuit: () => { changed = true; },
    });
    void menu;

    const button = container.querySelector('.menu-circuit-button');
    expect(button?.textContent).toBe('Change circuit');
    button?.dispatch('click');
    expect(changed).toBe(true);
  });

  it('音量滑块预填当前音量,拖动触发 onVolumeChange', () => {
    let received: number | null = null;
    const menu = new Menu(container as unknown as HTMLElement, { volume: 0.42, muted: false, commentary: true, captions: true }, {
      ...NOOP_CALLBACKS,
      onVolumeChange: (volume) => { received = volume; },
    });
    void menu;

    const slider = container.querySelector('.menu-volume-input');
    expect(slider?.value).toBe('0.42');
    if (slider !== null) {
      slider.value = '0.8';
    }
    slider?.dispatch('input');

    expect(received).toBe(0.8);
  });

  it('静音按钮文案随初始状态与外部 setMuted 同步', () => {
    let toggled = false;
    const menu = new Menu(container as unknown as HTMLElement, { volume: 0.5, muted: true, commentary: true, captions: true }, {
      ...NOOP_CALLBACKS,
      onToggleMute: () => { toggled = true; },
    });

    const button = container.querySelector('.menu-volume-row')?.children.find(
      (node) => node.tagName === 'BUTTON',
    );
    expect(button?.textContent).toBe('Unmute');
    button?.dispatch('click');
    expect(toggled).toBe(true);

    menu.setMuted(false);
    expect(button?.textContent).toBe('Mute');
  });

  it('dispose 移除挂载的节点', () => {
    const menu = new Menu(container as unknown as HTMLElement, { volume: 0.5, muted: false, commentary: true, captions: true }, {
      ...NOOP_CALLBACKS,
    });
    expect(container.querySelector('#menu-overlay')).not.toBeNull();
    menu.dispose();
    expect(container.querySelector('#menu-overlay')).toBeNull();
  });
});

describe('菜单的方向键', () => {
  it('藏起来的开关(没有光追)不挡住往下走', () => {
    const container = new MockNode('div');
    new Menu(container as unknown as HTMLElement, { volume: 0.5, muted: false, commentary: true, captions: true }, { ...NOOP_CALLBACKS });
    const overlay = container.querySelector('#menu-overlay') as MockNode;
    const all: MockNode[] = [];
    const walk = (node: MockNode): void => {
      if (node.tagName === 'BUTTON' || node.tagName === 'INPUT') all.push(node);
      node.children.forEach(walk);
    };
    walk(overlay);
    let focused: MockNode = all[0] as MockNode;
    for (const node of all) {
      const inHidden = (): boolean => {
        for (let at: MockNode | null = node; at !== null; at = at.parent) if (at !== overlay && at.hidden) return true;
        return false;
      };
      // 和浏览器一样:藏起来的聚不上焦。
      node.focus = () => {
        if (!inHidden()) focused = node;
      };
      Object.assign(node, { closest: () => (inHidden() ? node : null) });
    }
    Object.assign(overlay, { querySelectorAll: () => all });
    Object.defineProperty(document, 'activeElement', { get: () => focused, configurable: true });
    for (let i = 0; i < all.length; i++) overlay.press('ArrowDown');
    expect(focused.className).toBe('menu-mute');
  });
});
