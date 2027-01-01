import { element } from '../game/hudDom';

const SEEN = 'driftline:opened';

/** 这次打开看过开场没有。从比赛里出来、刷新页面都不再来一遍。 */
export function openingDue(): boolean {
  try {
    return window.sessionStorage.getItem(SEEN) !== '1';
  } catch {
    return false;
  }
}

/** 下次载入当成刚打开。 */
export function forgetOpening(): void {
  try {
    window.sessionStorage.removeItem(SEEN);
  } catch {
    // 读不到存储时本来就没有开场。
  }
}

/** 开场:只有名字,按任意键进来(人类看过带车的一版,不要)。顺便让浏览器肯放音乐。 */
export class Title {
  readonly root = element('div', 'title');
  private done = false;

  constructor(private readonly onDone: () => void) {
    const go = element('button', 'title-go', 'Press any key');
    go.type = 'button';
    this.root.append(element('h1', '', 'DRIFTLINE'), go);
    this.root.addEventListener('click', this.pass);
    window.addEventListener('keydown', this.onKey, true);
  }

  focus(): void {
    this.root.querySelector('button')?.focus({ preventScroll: true });
  }

  private readonly onKey = (event: KeyboardEvent): void => {
    // 系统快捷键和读屏的 Tab 不算「任意键」。
    if (event.metaKey || event.ctrlKey || event.altKey || event.code === 'Tab' || event.key === 'Shift') return;
    event.preventDefault();
    event.stopPropagation();
    this.pass();
  };

  private readonly pass = (): void => {
    if (this.done) return;
    this.done = true;
    window.removeEventListener('keydown', this.onKey, true);
    try {
      window.sessionStorage.setItem(SEEN, '1');
    } catch {
      // 存不了就每次都看一遍。
    }
    this.root.classList.add('is-out');
    window.setTimeout(() => this.root.remove(), 700);
    this.onDone();
  };
}
