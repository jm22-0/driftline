import { REWIND } from './tuning';

/** 倒带时盖在画面上的那一层:两个左箭头、退了几秒、还能退多少,四周压暗。 */
export class RewindOverlay {
  private readonly root = document.createElement('div');
  private readonly time = document.createElement('span');
  private readonly bar = document.createElement('i');
  private shown = -1;

  constructor(parent: HTMLElement) {
    this.root.className = 'rewind-overlay';
    this.root.hidden = true;
    const box = document.createElement('div');
    box.className = 'rewind-box';
    const head = document.createElement('div');
    head.className = 'rewind-head';
    const arrows = document.createElement('b');
    arrows.className = 'rewind-arrows';
    const label = document.createElement('strong');
    label.textContent = 'Rewind';
    head.append(arrows, label, this.time);
    const track = document.createElement('div');
    track.className = 'rewind-track';
    track.append(this.bar);
    const hint = document.createElement('p');
    hint.textContent = `Hold for up to ${REWIND.seconds} s · This lap won't set a best time`;
    box.append(head, track, hint);
    this.root.append(box);
    parent.append(this.root);
  }

  /** @param seconds 退了几秒;null 是没在倒。 */
  update(seconds: number | null): void {
    const key = seconds === null ? -1 : Math.round(seconds * 10);
    if (key === this.shown) return;
    this.shown = key;
    this.root.hidden = seconds === null;
    if (seconds === null) return;
    this.time.textContent = `−${seconds.toFixed(1)} s`;
    this.bar.style.transform = `scaleX(${Math.min(1, seconds / REWIND.seconds)})`;
  }

  dispose(): void {
    this.root.remove();
  }
}
