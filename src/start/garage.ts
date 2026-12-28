import { Color } from 'three';
import { prefersReducedMotion } from '../core/reducedMotion';
import { CAR_MODELS, type CarChoice, type CarModel, DESIGNS, MAX_NUMBER, PAINTS, saveCar } from '../game/garage';
import { element } from '../game/hudDom';
import { ALL_STYLES } from '../gfx/carStyles';
import { Showroom } from './showroom';

/** 比赛里实测的数,各车一样(见 `game/garage.ts`)。 */
const SHARED: readonly (readonly [string, string])[] = [
  ['Top speed', '248 km/h'],
  ['0–100 km/h', '3.6 s'],
  ['Weight', '1,200 kg'],
];

/** 启动界面的第一步:挑车型、车漆、拉花、车号。 */
export class Garage {
  readonly root = element('section', 'garage');
  private readonly name = element('h2', '');
  private readonly body = element('p', 'garage-body');
  private readonly note = element('p', 'garage-note');
  private readonly height = element('dd', '');
  private readonly paintName = element('span', 'garage-value');
  private readonly digits = element('span', 'garage-number');
  private readonly cars: HTMLButtonElement[] = [];
  private readonly paints: HTMLButtonElement[] = [];
  private readonly designs: HTMLButtonElement[] = [];
  private readonly next = element('button', 'start-race garage-next', 'Choose a circuit');
  private room: Showroom | null = null;
  private open = false;
  private gone = false;
  private timer = 0;
  private pointer = -1;
  private x = 0;
  private y = 0;

  constructor(
    private picked: CarChoice,
    /** 车身套件的模型到了没有。先造的话是简化版。 */
    private readonly ready: Promise<unknown>,
    private readonly onDone: () => void,
  ) {
    const panel = element('div', 'garage-panel');
    panel.append(element('p', 'garage-step', 'Your car'), this.name, this.body, this.note);

    const stats = element('dl', 'start-stats garage-stats');
    const stat = (label: string, value: HTMLElement): void => {
      const cell = element('div', '');
      cell.append(element('dt', '', label), value);
      stats.append(cell);
    };
    stat('Height', this.height);
    for (const [label, value] of SHARED) stat(label, element('dd', '', value));
    panel.append(stats, element('p', 'garage-note', 'All cars are balanced to the same performance.'));

    const paintRow = element('div', 'garage-paints');
    PAINTS.forEach((paint, i) => {
      const chip = element('button', 'garage-chip');
      chip.type = 'button';
      chip.setAttribute('aria-label', paint.name);
      chip.title = paint.name;
      const [h, s, l] = paint.hsl;
      // 漆在棚灯下比色卡亮,色块照着看到的样子提一档。
      chip.style.background = `#${new Color().setHSL(h, s, Math.min(0.92, l * 1.35)).getHexString()}`;
      chip.addEventListener('click', () => this.pick({ paint: i }));
      this.paints.push(chip);
      paintRow.append(chip);
    });
    panel.append(this.field('Paint', this.paintName), paintRow);

    const designRow = element('div', 'start-time garage-designs');
    designRow.setAttribute('role', 'group');
    designRow.setAttribute('aria-label', 'Livery');
    for (const design of DESIGNS) {
      const button = element('button', '', design);
      button.type = 'button';
      button.addEventListener('click', () => this.pick({ design }));
      this.designs.push(button);
      designRow.append(button);
    }
    panel.append(this.field('Livery'), designRow);

    const numberRow = element('div', 'garage-numbers');
    const step = (delta: number, label: string, glyph: string): HTMLButtonElement => {
      const button = element('button', 'start-step', glyph);
      button.type = 'button';
      button.setAttribute('aria-label', label);
      holdToRepeat(button, () => this.pick({ number: ((this.picked.number - 1 + delta + MAX_NUMBER) % MAX_NUMBER) + 1 }));
      return button;
    };
    this.digits.setAttribute('aria-live', 'polite');
    numberRow.append(step(-1, 'Lower number', '−'), this.digits, step(1, 'Higher number', '+'));
    panel.append(this.field('Race number'), numberRow);

    this.next.type = 'button';
    this.next.addEventListener('click', () => this.onDone());
    const foot = element('div', 'garage-foot');
    foot.append(this.next);
    panel.append(foot);

    const strip = element('div', 'garage-cars');
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', 'Cars');
    for (const model of CAR_MODELS) {
      const button = element('button', 'garage-car');
      button.type = 'button';
      button.append(element('span', 'garage-car-name', model.name), element('span', 'garage-car-body', model.body));
      button.addEventListener('click', () => this.pick({ car: model.id }));
      this.cars.push(button);
      strip.append(button);
    }
    this.root.append(panel, strip);
    this.root.addEventListener('pointerdown', this.onDown);
    this.root.addEventListener('pointermove', this.onMove);
    this.root.addEventListener('pointerup', this.onUp);
    this.root.addEventListener('pointercancel', this.onUp);
    this.fill();
  }

  get choice(): CarChoice {
    return this.picked;
  }

  enter(): void {
    this.open = true;
    this.next.focus({ preventScroll: true });
    void this.ready.then(() => {
      if (!this.open || this.gone) return;
      if (this.room === null) {
        const fresh = element('canvas', 'garage-canvas');
        fresh.setAttribute('aria-hidden', 'true');
        try {
          this.room = new Showroom(fresh, prefersReducedMotion());
        } catch (error) {
          // 画不出车照样能按名字选。
          console.warn('车库画不出来,只留列表:', error);
          return;
        }
      }
      const { canvas } = this.room;
      this.root.prepend(canvas);
      this.resize();
      this.room.show(this.picked);
      this.room.start();
      requestAnimationFrame(() => canvas.classList.add('is-in'));
    });
  }

  /** 去选赛场了。等淡出完再收。 */
  leave(): void {
    this.open = false;
    // 淡出时留着最后一帧就够了:地球这时要开始动,别和它抢显卡。
    this.room?.stop();
    window.clearTimeout(this.timer);
    window.setTimeout(() => {
      if (!this.open && !this.gone) this.room?.rest();
    }, 650);
  }

  /** 进比赛了,显存还回去。 */
  dispose(): void {
    this.gone = true;
    this.room?.dispose();
    this.room = null;
  }

  resize(): void {
    const width = this.root.clientWidth || window.innerWidth;
    const height = this.root.clientHeight || window.innerHeight;
    const tall = width < height * 1.05;
    this.room?.resize(width, height, Math.min(window.devicePixelRatio, 2), tall ? 0 : 0.3, tall ? 0.5 : 0.08);
  }

  /** 返回 true 表示这个键用掉了。 */
  key(code: string): boolean {
    const delta = { ArrowLeft: -1, ArrowRight: 1 }[code];
    if (delta === undefined) return false;
    const at = CAR_MODELS.findIndex((m) => m.id === this.picked.car);
    this.pick({ car: (CAR_MODELS[(at + delta + CAR_MODELS.length) % CAR_MODELS.length] as CarModel).id });
    return true;
  }

  private field(label: string, value?: HTMLElement): HTMLElement {
    const row = element('p', 'garage-field');
    row.append(element('span', '', label));
    if (value !== undefined) row.append(value);
    return row;
  }

  private pick(change: Partial<CarChoice>): void {
    this.picked = { ...this.picked, ...change };
    saveCar(this.picked);
    this.fill();
    // 造一台车要几十毫秒,连着调号码时等手停下来再换。
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.room?.show(this.picked), 140);
  }

  private fill(): void {
    const { car, paint, number, design } = this.picked;
    const model = CAR_MODELS.find((m) => m.id === car) as CarModel;
    this.name.textContent = model.name;
    this.body.textContent = model.body;
    this.note.textContent = model.note;
    this.height.textContent = `${Math.round(ALL_STYLES[car].reference.height * 1000).toLocaleString('en-US')} mm`;
    this.paintName.textContent = PAINTS[paint]?.name ?? '';
    this.digits.textContent = String(number);
    const mark = (buttons: readonly HTMLButtonElement[], on: number): void => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === on)));
    mark(this.cars, CAR_MODELS.indexOf(model));
    mark(this.paints, paint);
    mark(this.designs, DESIGNS.indexOf(design));
    this.cars[CAR_MODELS.indexOf(model)]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  private readonly onDown = (event: PointerEvent): void => {
    if (event.target instanceof Element && event.target.closest('button, .garage-panel, .garage-cars') !== null) return;
    this.pointer = event.pointerId;
    this.x = event.clientX;
    this.y = event.clientY;
    this.root.setPointerCapture(event.pointerId);
    this.room?.grab(true);
  };

  private readonly onMove = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointer) return;
    this.room?.drag(event.clientX - this.x, event.clientY - this.y);
    this.x = event.clientX;
    this.y = event.clientY;
  };

  private readonly onUp = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointer) return;
    this.pointer = -1;
    this.room?.grab(false);
  };
}

/** 点一下走一格,按住连着走:从 27 调到 90 不该点六十三下。 */
function holdToRepeat(button: HTMLButtonElement, act: () => void): void {
  let timer = 0;
  let held = false;
  const stop = (): void => window.clearTimeout(timer);
  button.addEventListener('pointerdown', (event) => {
    // 右键弹出菜单后收不到松手,号码会自己一直走下去。
    if (event.button !== 0) return;
    held = false;
    stop();
    const again = (): void => {
      held = true;
      act();
      timer = window.setTimeout(again, 110);
    };
    timer = window.setTimeout(again, 420);
  });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel'] as const) button.addEventListener(type, stop);
  button.addEventListener('click', (event) => {
    // detail 为 0 是键盘按的:上次按住后拖出按钮松手不会有 click,held 还挂着。
    if (!held || event.detail === 0) act();
    held = false;
  });
}
