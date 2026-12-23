/**
 * 暂停/设置菜单。DOM overlay,和 `Hud` 一样不往 canvas 里排文字。
 *
 * 选赛道不在这里:「Change circuit」回到启动界面(`start/startScreen.ts`),那边有地球和明细。
 * 原来的种子输入框和精选赛道按钮由人类要求去掉(「不需要写什么 seed 多少多少」)。
 */
import { HUD_TUNING } from './tuning';

export interface MenuAudioState {
  volume: number;
  muted: boolean;
}

export class Menu {
  private readonly root: HTMLDivElement;
  private readonly volumeInput: HTMLInputElement;
  private readonly lineButton: HTMLButtonElement;
  private readonly muteButton: HTMLButtonElement;
  private readonly viewButton: HTMLButtonElement;
  private open = false;

  constructor(
    parent: HTMLElement,
    audio: MenuAudioState,
    callbacks: {
      onResume: () => void;
      onRestart: () => void;
      onChangeCircuit: () => void;
      onVolumeChange: (volume: number) => void;
      onToggleMute: () => void;
      onToggleDrivingLine: () => void;
      onToggleView: () => void;
    },
  ) {
    this.root = document.createElement('div');
    this.root.id = 'menu-overlay';
    this.root.className = 'menu-overlay';
    this.root.hidden = true;

    const card = document.createElement('div');
    card.className = 'menu-card';

    const title = document.createElement('h1');
    title.className = 'menu-title';
    title.textContent = 'PAUSED';

    const resumeButton = document.createElement('button');
    resumeButton.type = 'button';
    resumeButton.className = 'menu-button menu-button-primary';
    resumeButton.textContent = 'Resume (Esc)';
    resumeButton.addEventListener('click', () => callbacks.onResume());

    const restartButton = document.createElement('button');
    restartButton.type = 'button';
    restartButton.className = 'menu-button';
    restartButton.textContent = 'Restart race';
    restartButton.addEventListener('click', () => callbacks.onRestart());

    const circuitButton = document.createElement('button');
    circuitButton.type = 'button';
    circuitButton.className = 'menu-button menu-circuit-button';
    circuitButton.textContent = 'Change circuit';
    circuitButton.addEventListener('click', () => callbacks.onChangeCircuit());

    const volumeRow = document.createElement('div');
    volumeRow.className = 'menu-volume-row';

    const volumeLabel = document.createElement('label');
    volumeLabel.className = 'menu-label';
    volumeLabel.textContent = 'VOLUME';
    volumeLabel.htmlFor = 'menu-volume-input';

    this.volumeInput = document.createElement('input');
    this.volumeInput.id = 'menu-volume-input';
    this.volumeInput.type = 'range';
    this.volumeInput.className = 'menu-volume-input';
    this.volumeInput.min = '0';
    this.volumeInput.max = '1';
    this.volumeInput.step = '0.01';
    this.volumeInput.value = String(audio.volume);
    this.volumeInput.addEventListener('input', () => {
      const volume = Number.parseFloat(this.volumeInput.value);
      if (Number.isFinite(volume)) {
        callbacks.onVolumeChange(volume);
      }
    });

    this.muteButton = document.createElement('button');
    this.muteButton.type = 'button';
    this.muteButton.className = 'menu-button menu-button-small';
    this.muteButton.textContent = audio.muted ? 'Unmute' : 'Mute';
    this.muteButton.addEventListener('click', () => callbacks.onToggleMute());

    this.lineButton = document.createElement('button');
    this.lineButton.type = 'button';
    this.lineButton.className = 'menu-button menu-button-small menu-line-button';
    this.lineButton.addEventListener('click', () => callbacks.onToggleDrivingLine());
    this.setDrivingLine(true);

    this.viewButton = document.createElement('button');
    this.viewButton.type = 'button';
    this.viewButton.className = 'menu-button menu-button-small menu-line-button';
    this.viewButton.addEventListener('click', () => callbacks.onToggleView());
    this.setCockpitView(false);

    volumeRow.append(volumeLabel, this.volumeInput, this.muteButton);

    const help = document.createElement('p');
    help.className = 'menu-help';
    help.textContent = HUD_TUNING.controlsHelp;

    card.append(title, resumeButton, restartButton, circuitButton, volumeRow, this.viewButton, this.lineButton, help);
    this.root.append(card);
    parent.append(this.root);
  }

  show(): void {
    this.open = true;
    this.root.hidden = false;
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

  setDrivingLine(on: boolean): void {
    this.lineButton.textContent = `Driving Line: ${on ? 'On' : 'Off'}`;
  }

  setCockpitView(on: boolean): void {
    this.viewButton.textContent = `Camera: ${on ? 'Cockpit' : 'Chase'}`;
  }

  dispose(): void {
    this.root.remove();
  }
}
