import { markFirstDrive } from '../game/firstDrive';
import { prefersReducedMotion } from '../core/reducedMotion';
import { askTour } from './tour';
import { forgetOpening } from './title';
import { loadMix, saveMix } from '../audio/context';
import { findPadSpeaker, padSpeakerSupported } from '../audio/padSpeaker';
import { type DriveAction, keyName, keyOf, rebind, resetKeys, saveKeys } from '../core/keyBindings';
import { loadNumber, loadSwitch, saveNumber, saveSwitch } from '../core/preferences';
import { element } from '../game/hudDom';
import { aboutSection } from './aboutSection';
import { DAMAGE, LAPS, loadSetup, RIVALS, saveSetup, type Setup } from '../game/setup';

const CONTROLS: readonly (readonly [DriveAction, string])[] = [
  ['throttle', 'Throttle'],
  ['reverse', 'Brake, reverse'],
  ['steerLeft', 'Steer left'],
  ['steerRight', 'Steer right'],
  ['airBrake', 'Brake'],
];

const NAMES: Readonly<Record<string, string>> = { easy: 'Easy', normal: 'Normal', hard: 'Hard', off: 'Off', reduced: 'Reduced', full: 'Full' };
/** 画质:−1 自动,其余是 `PERF.levels` 里的第几档。 */
const PICTURE: readonly (readonly [number, string])[] = [[-1, 'Automatic'], [0, 'High'], [2, 'Medium'], [4, 'Low']];

/** 设置。改一项存一项,下一场生效。 */
export class SettingsPanel {
  readonly root = element('dialog', 'save');
  private readonly body = element('div', '');
  private setup: Setup = loadSetup();
  /** 正在等人按键的那一项。 */
  private waiting: DriveAction | null = null;

  /** `onMix`:音量改了,菜单音乐马上跟着变。 */
  constructor(private readonly onMix: () => void) {
    this.root.setAttribute('aria-labelledby', 'settings-title');
    const title = element('h2', '', 'Settings');
    title.id = 'settings-title';
    const close = element('button', 'save-button', 'Close');
    close.type = 'button';
    close.addEventListener('click', () => this.root.close());
    this.root.append(title, this.body, close);
    this.root.addEventListener('click', (event) => {
      if (event.target === this.root) this.root.close();
    });
    this.root.addEventListener('close', () => (this.waiting = null));
    this.root.addEventListener('keydown', (event) => this.onKey(event), true);
  }

  open(): void {
    this.setup = loadSetup();
    this.fill();
    this.root.showModal();
  }

  private change(part: Partial<Setup>): void {
    this.setup = { ...this.setup, ...part };
    saveSetup(this.setup);
  }

  private fill(): void {
    const { setup } = this;
    const mix = loadMix();
    const reset = element('button', 'save-button', 'Restore default keys');
    reset.type = 'button';
    reset.addEventListener('click', () => {
      resetKeys();
      saveKeys();
      this.refill(null);
    });
    const mixed = (change: Parameters<typeof saveMix>[0]): void => {
      saveMix(change);
      this.onMix();
    };
    const onOff = (name: string, hint: string, on: boolean, set: (on: boolean) => void): HTMLElement =>
      this.choice(name, hint, [[false, 'Off'], [true, 'On']], on, set);
    this.body.replaceChildren(
      element('h3', '', 'Race'),
      this.choice('Laps', '', LAPS.map((n) => [n, String(n)] as const), setup.laps, (laps) => this.change({ laps })),
      this.choice('Rivals', '', RIVALS.map((one) => [one, NAMES[one] as string] as const), setup.rivals, (rivals) => this.change({ rivals })),
      this.choice('Damage', 'How much a crash hurts your own car', DAMAGE.map((one) => [one, NAMES[one] as string] as const), setup.damage, (damage) => this.change({ damage })),
      onOff('Safety car', 'Comes out after a big crash, no overtaking behind it', setup.safetyCar, (safetyCar) => this.change({ safetyCar })),
      element('h3', '', 'Driving aids'),
      onOff('Anti-lock brakes', 'Keeps the wheels turning under full braking', setup.abs, (abs) => this.change({ abs })),
      onOff('Traction control', 'Limits wheelspin out of corners', setup.traction, (traction) => this.change({ traction })),
      element('h3', '', 'Sound'),
      this.slider('Overall', mix.volume, (volume) => mixed({ volume, muted: false })),
      this.slider('Cars and track', mix.track, (track) => saveMix({ track })),
      this.slider('Commentary', mix.voice, (voice) => saveMix({ voice })),
      this.slider('Menu music', mix.music, (music) => mixed({ music })),
      this.padSpeaker(),
      element('h3', '', 'Picture'),
      this.choice('Quality', 'Automatic lowers detail when the frame rate drops', PICTURE, loadNumber('picture', -1), (level) => saveNumber('picture', level)),
      element('h3', '', 'Keyboard'),
      ...CONTROLS.map(([action, name]) => this.key(action, name)),
      reset,
      element('h3', '', 'Opening'),
      this.openingAgain(),
      ...(prefersReducedMotion() ? [] : [this.introAgain()]),
      ...aboutSection((name, hint) => this.line(name, hint)),
    );
  }

  private openingAgain(): HTMLElement {
    const row = this.line('Opening drive', 'The lap you get the first time you start the game');
    const play = element('button', 'save-button', 'Play again');
    play.type = 'button';
    play.addEventListener('click', () => {
      markFirstDrive('again');
      forgetOpening();
      window.location.reload();
    });
    row.append(play);
    return row;
  }

  private introAgain(): HTMLElement {
    const row = this.line('Introduction', 'A short look at the circuits, the weather and the rally stages');
    const play = element('button', 'save-button', 'Watch');
    play.type = 'button';
    play.addEventListener('click', () => {
      askTour();
      window.location.reload();
    });
    row.append(play);
    return row;
  }

  private line(name: string, hint: string): HTMLElement {
    const row = element('div', 'set-row');
    const label = element('span', 'set-name', name);
    if (hint !== '') label.append(element('small', '', hint));
    row.append(label);
    return row;
  }

  private choice<T>(name: string, hint: string, options: readonly (readonly [T, string])[], now: T, set: (value: T) => void): HTMLElement {
    const row = this.line(name, hint);
    const group = element('div', 'set-options');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', name);
    const buttons = options.map(([value, text]) => {
      const button = element('button', 'set-option', text);
      button.type = 'button';
      button.setAttribute('role', 'radio');
      button.addEventListener('click', () => {
        mark(value);
        set(value);
      });
      return button;
    });
    const mark = (chosen: T): void => buttons.forEach((button, i) => button.setAttribute('aria-checked', String(options[i]?.[0] === chosen)));
    mark(now);
    group.append(...buttons);
    row.append(group);
    return row;
  }

  private slider(name: string, now: number, set: (value: number) => void): HTMLElement {
    const row = this.line(name, '');
    row.classList.add('is-slider');
    const input = element('input', 'menu-volume-input');
    input.type = 'range';
    input.min = '0';
    input.max = '1';
    input.step = '0.05';
    input.value = String(now);
    input.setAttribute('aria-label', name);
    const text = element('span', 'set-value');
    const show = (): void => {
      const percent = `${Math.round(input.valueAsNumber * 100)}%`;
      text.textContent = percent;
      input.style.setProperty('--filled', percent);
    };
    show();
    input.addEventListener('input', () => {
      show();
      set(input.valueAsNumber);
    });
    row.append(input, text);
    return row;
  }

  /** 解说从哪儿出来。开的时候当场找一遍,找不到就说清楚为什么。 */
  private padSpeaker(): HTMLElement {
    const usual = 'PlayStation controller, connected by USB cable';
    const row = this.choice('Commentary from', usual, [[false, 'Computer'], [true, 'Controller']], padSpeakerSupported() && loadSwitch('pad-speaker', false), (on) => {
      saveSwitch('pad-speaker', on);
      const hint = row.querySelector('small');
      if (hint === null) return;
      hint.textContent = usual;
      if (!on) return;
      hint.textContent = 'Looking for the controller speaker';
      void findPadSpeaker(true).then((id) => {
        hint.textContent = id !== null ? 'Controller speaker found. If the commentary goes silent, choose Computer.' : padSpeakerSupported() ? 'No controller speaker found. Connect it by USB cable. Until then you will hear it here.' : 'This browser cannot choose a speaker. You will hear it here.';
      });
    });
    return row;
  }

  private key(action: DriveAction, name: string): HTMLElement {
    const row = this.line(name, '');
    const button = element('button', 'set-option set-key', this.waiting === action ? 'Press a key' : keyName(keyOf(action)));
    button.type = 'button';
    button.dataset['action'] = action;
    button.setAttribute('aria-label', `${name}: ${keyName(keyOf(action))}. Change`);
    button.addEventListener('click', () => this.refill(action));
    row.append(button);
    return row;
  }

  /** 重画按键那几行,焦点留在原来那一项上。 */
  private refill(waiting: DriveAction | null): void {
    const at = waiting ?? this.waiting;
    this.waiting = waiting;
    const top = this.root.scrollTop;
    this.fill();
    this.root.scrollTop = top;
    if (at !== null) this.body.querySelector<HTMLElement>(`[data-action=${at}]`)?.focus({ preventScroll: true });
  }

  private onKey(event: KeyboardEvent): void {
    if (this.waiting === null) return;
    // Esc 是放弃改键,不是关掉整个面板。
    event.preventDefault();
    event.stopPropagation();
    if (event.code !== 'Escape') {
      if (!rebind(this.waiting, event.code)) {
        const button = this.body.querySelector(`[data-action=${this.waiting}]`);
        if (button !== null) button.textContent = `${keyName(event.code)} is in use`;
        return;
      }
      saveKeys();
    }
    this.refill(null);
  }
}

