/**
 * 暂停菜单。DOM overlay,和 `Hud` 一样不往 canvas 里排文字。
 *
 * 版式和启动界面(`start/startScreen.ts`)是一家:左下一列大字的操作,底是停住的那一帧
 * (虚化压暗)。右边是比赛停在什么状态、和几个马上生效的设置。
 *
 * 选赛道不在这里:「Change circuit」回到启动界面,那边有地球和明细。
 */
import { keyName, keyOf } from '../core/keyBindings';
import { clamp } from '../core/mathx';
import { element } from './hudDom';
import { SESSION_NAME, type SessionKind } from './raceEvent';

export interface MenuAudioState {
  volume: number;
  muted: boolean;
  commentary: boolean;
  captions: boolean;
  /** 不给:这一局没有光追,不显示这个开关。 */
  rays?: boolean | null;
}

/** 抬头那几行。没有对应赛场(自己填的种子)就不显示名字。 */
export interface MenuCircuit {
  readonly name: string;
  readonly place: string;
  readonly flag: string;
  /** 赛道图,由外面画好。 */
  readonly map: Element | null;
}

/** 停下来那一刻的比赛状态:[说明, 数值]。 */
export type MenuStatus = readonly (readonly [label: string, value: string])[];

type KeyRows = readonly (readonly [keys: readonly string[], what: string])[];

/** 开车那几个键能改,每次打开菜单都按现在的写。 */
const keyRows = (): KeyRows => [
  [[keyName(keyOf('throttle'))], 'Throttle'],
  [[keyName(keyOf('reverse'))], 'Brake, reverse'],
  [[keyName(keyOf('steerLeft')), keyName(keyOf('steerRight'))], 'Steer'],
  [[keyName(keyOf('airBrake'))], 'Brake'],
  [['R'], 'Rewind'],
  [['C'], 'Camera'],
  [['H'], 'Horn'],
  [['L'], 'Driving line'],
  [['Esc'], 'Resume'],
];

const PAD_KEYS: KeyRows = [
  [['RT'], 'Throttle'],
  [['LT'], 'Brake, reverse'],
  [['Left stick'], 'Steer'],
  [['A'], 'Brake'],
  [['X'], 'Rewind'],
  [['Y'], 'Camera'],
  [['L3'], 'Horn'],
  [['View'], 'Driving line'],
  [['Menu'], 'Resume'],
];

/** `caps` 收下每个键帽,改了键之后只改字。 */
function keyList(rows: KeyRows, caps: HTMLElement[] = []): HTMLDivElement {
  const list = element('div', 'menu-keys');
  for (const [keys, what] of rows) {
    const item = element('span', 'menu-key');
    const made = keys.map((key) => element('kbd', '', key));
    caps.push(...made);
    item.append(...made, element('span', '', what));
    list.append(item);
  }
  return list;
}

/** 两选一的开关:两块并排,选中的那块是白的。 */
class Choice {
  readonly root = element('div', 'menu-setting');
  private readonly options: readonly HTMLButtonElement[];
  private chosen = -1;

  constructor(label: string, names: readonly [string, string], onToggle: () => void) {
    const group = element('div', 'menu-choice');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', label);
    this.options = names.map((name, i) => {
      const button = element('button', 'menu-option', name);
      button.type = 'button';
      button.setAttribute('role', 'radio');
      button.addEventListener('click', () => {
        if (i !== this.chosen) onToggle();
      });
      return button;
    });
    group.append(...this.options);
    this.root.append(element('span', 'menu-label', label), group);
  }

  set(chosen: number): void {
    this.chosen = chosen;
    this.options.forEach((button, i) => {
      button.className = i === chosen ? 'menu-option is-on' : 'menu-option';
      button.setAttribute('aria-checked', String(i === chosen));
    });
  }
}

export class Menu {
  private readonly root: HTMLDivElement;
  private readonly actions: readonly HTMLButtonElement[];
  private readonly next: HTMLButtonElement;
  private readonly restart: HTMLButtonElement;
  private readonly volumeInput: HTMLInputElement;
  private readonly volumeText: HTMLSpanElement;
  private readonly muteButton: HTMLButtonElement;
  private readonly line: Choice;
  private readonly view: Choice;
  private readonly commentary: Choice;
  private readonly captions: Choice;
  private readonly rays: Choice;
  private readonly vibration: Choice;
  private readonly keyCaps: HTMLElement[] = [];
  private readonly keys = keyList(keyRows(), this.keyCaps);
  private readonly padKeys = keyList(PAD_KEYS);
  private readonly statusValues = new Map<string, HTMLElement>();
  private readonly statusList = element('dl', 'menu-status');
  private open = false;

  constructor(
    parent: HTMLElement,
    audio: MenuAudioState,
    callbacks: {
      onResume: () => void;
      onRestart: () => void;
      /** 比赛周末:去下一节。 */
      onNextSession?: () => void;
      /** 不给就不出现这一项(测试和其它入口可以不带拍照)。 */
      onPhotoMode?: () => void;
      onChangeCircuit: () => void;
      onVolumeChange: (volume: number) => void;
      onToggleMute: () => void;
      onToggleCommentary: () => void;
      onToggleCaptions: () => void;
      onToggleRays: () => void;
      onToggleDrivingLine: () => void;
      onToggleView: () => void;
      onToggleVibration?: () => void;
    },
    circuit: MenuCircuit | null = null,
  ) {
    this.root = element('div', 'menu-overlay');
    this.root.id = 'menu-overlay';
    this.root.hidden = true;
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-label', 'Paused');

    const action = (extra: string, text: string, run: () => void): HTMLButtonElement => {
      const button = element('button', `menu-button${extra}`, text);
      button.type = 'button';
      button.addEventListener('click', run);
      return button;
    };
    this.next = action(' menu-next-button', '', () => callbacks.onNextSession?.());
    this.next.hidden = true;
    this.restart = action('', 'Restart race', () => callbacks.onRestart());
    const resume = action(' menu-button-primary', 'Resume', () => callbacks.onResume());
    this.actions = [
      resume,
      this.next,
      this.restart,
      action('', 'Photo mode', () => callbacks.onPhotoMode?.()),
      action(' menu-circuit-button', 'Change circuit', () => callbacks.onChangeCircuit()),
    ];

    const main = element('div', 'menu-main');
    if (circuit !== null) {
      const where = element('p', 'menu-where');
      where.append(element('span', `menu-flag flag-${circuit.flag}`), element('span', '', `${circuit.name}, ${circuit.place}`));
      main.append(where);
    }
    main.append(element('h1', 'menu-title', 'Paused'), ...this.actions);

    this.commentary = new Choice('Commentary', ['Off', 'On'], () => callbacks.onToggleCommentary());
    this.commentary.set(audio.commentary ? 1 : 0);
    this.captions = new Choice('Captions', ['Off', 'On'], () => callbacks.onToggleCaptions());
    this.captions.set(audio.captions ? 1 : 0);
    this.rays = new Choice('Ray tracing', ['Off', 'On'], () => callbacks.onToggleRays());
    this.rays.set(audio.rays === true ? 1 : 0);
    this.rays.root.hidden = typeof audio.rays !== 'boolean';
    this.vibration = new Choice('Vibration', ['Off', 'On'], () => callbacks.onToggleVibration?.());
    this.view = new Choice('Camera', ['Chase', 'Cockpit'], () => callbacks.onToggleView());
    this.line = new Choice('Driving line', ['Off', 'On'], () => callbacks.onToggleDrivingLine());

    this.volumeInput = element('input', 'menu-volume-input');
    this.volumeInput.id = 'menu-volume-input';
    this.volumeInput.type = 'range';
    this.volumeInput.min = '0';
    this.volumeInput.max = '1';
    this.volumeInput.step = '0.01';
    this.volumeInput.value = String(audio.volume);
    this.volumeText = element('span', 'menu-volume-value');
    this.volumeInput.addEventListener('input', () => {
      const volume = Number.parseFloat(this.volumeInput.value);
      if (Number.isFinite(volume)) {
        this.showVolume(volume);
        callbacks.onVolumeChange(volume);
      }
    });
    this.showVolume(audio.volume);
    this.muteButton = element('button', 'menu-mute');
    this.muteButton.type = 'button';
    this.muteButton.addEventListener('click', () => callbacks.onToggleMute());
    const volumeLabel = element('label', 'menu-label', 'Volume');
    volumeLabel.htmlFor = this.volumeInput.id;
    const volumeRow = element('div', 'menu-setting menu-volume-row');
    volumeRow.append(volumeLabel, this.volumeInput, this.volumeText, this.muteButton);

    const side = element('div', 'menu-side');
    const race = element('div', 'menu-race');
    if (circuit !== null && circuit.map !== null) race.append(circuit.map);
    race.append(this.statusList);
    const settings = element('div', 'menu-settings');
    settings.append(this.view.root, this.line.root, this.commentary.root, this.captions.root, this.rays.root, this.vibration.root, volumeRow);
    this.setPad(false, true);
    side.append(race, settings, this.keys, this.padKeys);

    this.root.append(main, side);
    this.root.addEventListener('keydown', (event) => this.navigate(event));
    parent.append(this.root);
    this.setMuted(audio.muted);
    this.setDrivingLine(true);
    this.setCockpitView(false);
  }

  /** 插着手柄就改写按键说明,多一项震动。 */
  setPad(connected: boolean, vibrates: boolean): void {
    this.vibration.root.hidden = !connected;
    this.vibration.set(vibrates ? 1 : 0);
    this.keys.hidden = connected;
    this.padKeys.hidden = !connected;
  }

  /** 现在是哪一节、后面还有没有。 */
  setSession(now: SessionKind, next: SessionKind | null): void {
    this.restart.textContent = `Restart ${SESSION_NAME[now].toLowerCase()}`;
    this.next.hidden = next === null;
    if (next !== null) this.next.textContent = next === 'race' ? 'Go to the race' : `Start ${SESSION_NAME[next].toLowerCase()}`;
  }

  show(status: MenuStatus = []): void {
    // 换了一节,说的事也不一样。
    for (const [label, node] of this.statusValues) (node.parentElement as HTMLElement).hidden = !status.some(([name]) => name === label);
    keyRows().flatMap(([keys]) => keys).forEach((key, i) => ((this.keyCaps[i] as HTMLElement).textContent = key));
    this.open = true;
    for (const [label, value] of status) {
      let node = this.statusValues.get(label);
      if (node === undefined) {
        node = element('dd', '');
        this.statusValues.set(label, node);
        const cell = element('div', '');
        cell.append(element('dt', '', label), node);
        this.statusList.append(cell);
      }
      node.textContent = value;
    }
    this.root.hidden = false;
    // 键盘党按完 Esc 手还在键盘上:上下选、回车确认。
    this.actions[0]?.focus();
  }

  hide(): void {
    this.open = false;
    this.root.hidden = true;
  }

  toggle(): void {
    if (this.open) {
      this.hide();
    } else {
      this.show();
    }
  }

  get isOpen(): boolean {
    return this.open;
  }

  /** 静音按钮的文案是「取消静音」还是「静音」由外部状态决定,主循环切换后同步一次。 */
  setMuted(muted: boolean): void {
    this.muteButton.textContent = muted ? 'Unmute' : 'Mute';
  }

  setCommentary(on: boolean): void {
    this.commentary.set(on ? 1 : 0);
  }

  setCaptions(on: boolean): void {
    this.captions.set(on ? 1 : 0);
  }

  setRays(on: boolean): void {
    this.rays.set(on ? 1 : 0);
  }

  setDrivingLine(on: boolean): void {
    this.line.set(on ? 1 : 0);
  }

  setCockpitView(on: boolean): void {
    this.view.set(on ? 1 : 0);
  }

  dispose(): void {
    this.root.remove();
  }

  private showVolume(volume: number): void {
    const percent = Math.round(volume * 100);
    this.volumeText.textContent = String(percent);
    // Safari 的滑块没有「已经滑过的那段」,用渐变画。
    this.volumeInput.setAttribute('style', `--filled: ${percent}%`);
  }

  private navigate(event: KeyboardEvent): void {
    const step = event.code === 'ArrowDown' || event.code === 'KeyS' ? 1 : event.code === 'ArrowUp' || event.code === 'KeyW' ? -1 : 0;
    if (step === 0) return;
    // 藏起来的项(没有光追时那两个按钮)聚不上焦,留在表里方向键就卡在它前面。
    const stops = [...this.root.querySelectorAll<HTMLElement>('button, input')].filter((node) => node.closest('[hidden]') === null);
    const from = stops.findIndex((node) => node === document.activeElement);
    stops[clamp(from + step, 0, stops.length - 1)]?.focus();
    event.preventDefault();
  }
}
