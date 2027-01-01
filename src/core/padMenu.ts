import type { GamepadButtonName, GamepadInput } from './gamepad';

/** 开车时的键:直接发一个键盘事件,走和键盘同一条路。 */
const KEYS: Partial<Record<GamepadButtonName, string>> = {
  rewind: 'KeyR',
  camera: 'KeyC',
  line: 'KeyL',
  horn: 'KeyH',
  pause: 'Escape',
  confirm: 'Enter',
};

const ARROWS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] } as const;

function press(code: string, down = true): void {
  window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, key: code, bubbles: true, cancelable: true }));
}

/** 手柄现在该操作哪块界面。null:没有界面开着,按键归比赛。 */
function panel(): HTMLElement | null {
  const overlay = document.querySelector<HTMLElement>('dialog[open], #menu-overlay:not([hidden])');
  if (overlay !== null) return overlay;
  const start = document.querySelector<HTMLElement>('.start');
  if (start !== null) return start;
  const results = document.querySelector<HTMLElement>('.hud-results');
  return results !== null && results.querySelector('button') !== null && results.checkVisibility() ? results : null;
}

const reachable = (node: HTMLElement): boolean =>
  !node.matches(':disabled') && node.checkVisibility({ opacityProperty: true, visibilityProperty: true });

/** 顺着方向最近的那个:偏得越多越不要。 */
export function nearest(from: DOMRect, boxes: readonly DOMRect[], [dx, dy]: readonly [number, number]): number {
  const centre = (r: DOMRect): [number, number] => [r.left + r.width / 2, r.top + r.height / 2];
  const [x, y] = centre(from);
  let best = -1;
  let least = Infinity;
  boxes.forEach((box, i) => {
    const [u, v] = centre(box);
    const ahead = (u - x) * dx + (v - y) * dy;
    if (ahead < 4) return;
    // 上下走的时候,左边沿对齐的一列算正对着。
    const aside = dx === 0 ? Math.min(Math.abs(u - x), Math.abs(box.left - from.left)) : Math.abs(v - y);
    const cost = ahead + aside * 2.5;
    if (cost < least) {
      least = cost;
      best = i;
    }
  });
  return best;
}

/** 手柄按钮 → 界面操作或者游戏按键。 */
export function steerMenus(pad: GamepadInput): void {
  const focusOptions: FocusOptions & { focusVisible: boolean } = { preventScroll: false, focusVisible: true };
  pad.onButton = (name, pressed) => {
    const root = panel();
    if (root === null) {
      const key = KEYS[name];
      if (key !== undefined) press(key, pressed);
      return;
    }
    if (!pressed) {
      // 按着倒带的时候弹出界面,松手照样要送到。
      if (name === 'rewind') press('KeyR', false);
      return;
    }
    const active = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) && reachable(document.activeElement) ? document.activeElement : null;
    if (name === 'confirm') {
      if (active !== null) active.click();
      else focusFirst(root);
    } else if (name === 'back' || name === 'pause') {
      if (root instanceof HTMLDialogElement) root.close();
      else press('Escape');
    } else if (name in ARROWS) {
      const way = ARROWS[name as keyof typeof ARROWS];
      if (active instanceof HTMLInputElement && active.type === 'range' && way[0] !== 0) {
        active.valueAsNumber += way[0] * (Number(active.max || 100) - Number(active.min || 0)) * 0.05;
        active.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
      if (active === null) return focusFirst(root);
      const others = controls(root).filter((node) => node !== active);
      others[nearest(active.getBoundingClientRect(), others.map((node) => node.getBoundingClientRect()), way)]?.focus(focusOptions);
    }
  };

  function controls(root: HTMLElement): HTMLElement[] {
    return [...root.querySelectorAll<HTMLElement>('button, input:not([type=file]), textarea')].filter(reachable);
  }

  function focusFirst(root: HTMLElement): void {
    const all = controls(root);
    (all.find((node) => node.matches('.is-main, .start-race, .start-row')) ?? all[0])?.focus(focusOptions);
  }

  const poll = (): void => {
    pad.poll();
    requestAnimationFrame(poll);
  };
  requestAnimationFrame(poll);
}
