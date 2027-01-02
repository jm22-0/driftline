import { Color } from 'three';
import { prefersReducedMotion } from '../core/reducedMotion';
import { buildKey, offered, PART_IDS, PART_OPTIONS, type PartId, specOf, STOCK_BUILD } from '../game/carBuild';
import { type CarSpec, type Performance, performanceOf, STOCK_SPEC } from '../game/carSpec';
import { CAR_MODELS, type CarChoice, type CarModel, DESIGNS, MAX_NUMBER, PAINTS, saveCar } from '../game/garage';
import { element } from '../game/hudDom';
import { FINISH_SWATCHES } from '../gfx/carStyles';
import {
  buyCar, type Campaign, carOf, carRefusal, careerSpec, classOf, dress, fitPart, money, ownsPart, partPrice, partTier, partRefusal, type Refusal, tierName,
} from '../game/campaign';
import { CAMPAIGN } from '../game/tuning';
import { Showroom } from './showroom';
import type { ViewName } from './workshop';
import { closeHornDemo, tryHorn } from '../audio/horn';
import { loadMix } from '../audio/context';

interface Figure {
  readonly label: string;
  readonly of: (spec: CarSpec, now: Performance) => number;
  readonly show: (value: number) => string;
  /** 变大是好事还是坏事。 */
  readonly better: 1 | -1;
}

/** 车型只换样子,这几项只跟着换件变。 */
const FIGURES: readonly Figure[] = [
  { label: 'Top speed', of: (_, now) => now.topSpeed, show: (v) => `${Math.round(v)} km/h`, better: 1 },
  { label: '0–100 km/h', of: (_, now) => now.sprint, show: (v) => `${v.toFixed(1)} s`, better: -1 },
  { label: '0–200 km/h', of: (_, now) => now.pull, show: (v) => `${v.toFixed(1)} s`, better: -1 },
  { label: '100–0 km/h', of: (_, now) => now.braking, show: (v) => `${v.toFixed(1)} m`, better: -1 },
  { label: 'Cornering', of: (_, now) => now.cornering, show: (v) => `${v.toFixed(2)} g`, better: 1 },
  { label: 'Weight', of: (spec) => spec.mass, show: (v) => `${Math.round(v).toLocaleString('en-US')} kg`, better: -1 },
];

const TABS = ['Style', 'Body', 'Tuning', 'Extras'] as const;
type Tab = (typeof TABS)[number];

const PART_LABELS: readonly (readonly [Tab, PartId, string])[] = [
  ['Body', 'wing', 'Rear wing'],
  ['Body', 'front', 'Front'],
  ['Body', 'rims', 'Wheels'],
  ['Tuning', 'engine', 'Engine'],
  ['Tuning', 'exhaust', 'Exhaust'],
  ['Tuning', 'tyres', 'Tyres'],
  ['Tuning', 'brakes', 'Brakes'],
  ['Tuning', 'suspension', 'Suspension'],
  ['Tuning', 'weight', 'Weight'],
  ['Tuning', 'rivals', 'Rivals'],
  ['Extras', 'glow', 'Underglow'],
  ['Extras', 'lamps', 'Headlights'],
  ['Extras', 'tint', 'Glass'],
  ['Extras', 'smoke', 'Tyre smoke'],
  ['Extras', 'horn', 'Horn'],
];

/** 换哪个件就走近看哪儿。没写的(对手、喇叭)看整台车。 */
const LOOK_AT: Partial<Record<PartId, ViewName>> = {
  wing: 'wing', front: 'front', rims: 'wheel', finish: 'wheel', engine: 'engine', exhaust: 'exhaust', tyres: 'wheel', brakes: 'wheel', suspension: 'wheel',
  weight: 'cabin', glow: 'side', lamps: 'lamps', tint: 'cabin', smoke: 'tail', horn: 'front',
};

/** 启动界面的第一步:挑车型、车漆、拉花、车号。 */
export class Garage {
  readonly root = element('section', 'garage');
  private readonly name = element('h2', '');
  private readonly body = element('p', 'garage-body');
  private readonly note = element('p', 'garage-note');
  private readonly paintName = element('span', 'garage-value');
  private readonly digits = element('span', 'garage-number');
  private readonly figures: HTMLElement[] = [];
  private readonly parts = new Map<PartId, HTMLElement>();
  private readonly finishes: HTMLButtonElement[] = [];
  private readonly finishName = element('span', 'garage-value');
  private readonly tabs: HTMLButtonElement[] = [];
  private readonly pages = new Map<Tab, HTMLElement>();
  private readonly stock = element('button', 'garage-stock', 'Back to factory parts');
  private readonly cars: HTMLButtonElement[] = [];
  private readonly paints: HTMLButtonElement[] = [];
  private readonly designName = element('span', 'garage-design');
  private readonly next = element('button', 'start-race garage-next', 'Choose a circuit');
  /** 生涯里才有:挑中的还没买,按它付钱。 */
  private readonly buy = element('button', 'garage-buy');
  private readonly purse = element('p', 'garage-purse');
  /** 生涯的账。null 是平时的车库,什么都能直接装。 */
  private shop: Campaign | null = null;
  /** 平时车库里的那台,逛生涯的时候先放一边。 */
  private free: CarChoice | null = null;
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
    private readonly onShop: (c: Campaign) => void = () => {},
  ) {
    const panel = element('div', 'garage-panel');
    panel.append(element('p', 'garage-step', 'Your car'), this.purse, this.name, this.body, this.note);

    const stats = element('dl', 'start-stats garage-stats');
    const stat = (label: string, value: HTMLElement): void => {
      const cell = element('div', '');
      cell.append(element('dt', '', label), value);
      stats.append(cell);
    };
    for (const { label } of FIGURES) {
      const value = element('dd', '');
      this.figures.push(value);
      stat(label, value);
    }
    panel.append(stats);

    const tabRow = element('div', 'start-time garage-tabs');
    tabRow.setAttribute('role', 'group');
    tabRow.setAttribute('aria-label', 'Garage section');
    for (const tab of TABS) {
      const button = element('button', '', tab);
      button.type = 'button';
      button.addEventListener('click', () => this.turnTo(tab));
      this.tabs.push(button);
      tabRow.append(button);
      this.pages.set(tab, element('div', 'garage-page'));
    }
    panel.append(tabRow, ...this.pages.values());
    const style = this.page('Style');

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
    style.append(this.field('Paint', this.paintName), paintRow);

    // 九款排成一排按钮,720 高的窗口里会把号码挤出去。
    const designRow = element('div', 'garage-designs');
    designRow.setAttribute('role', 'group');
    designRow.setAttribute('aria-label', 'Livery');
    const turn = (delta: number, label: string, glyph: string): HTMLButtonElement => {
      const button = element('button', 'start-step', glyph);
      button.type = 'button';
      button.setAttribute('aria-label', label);
      button.addEventListener('click', () => {
        const at = DESIGNS.indexOf(this.picked.design) + delta + DESIGNS.length;
        this.pick({ design: DESIGNS[at % DESIGNS.length] as (typeof DESIGNS)[number] });
      });
      return button;
    };
    this.designName.setAttribute('aria-live', 'polite');
    designRow.append(turn(-1, 'Previous livery', '‹'), this.designName, turn(1, 'Next livery', '›'));
    style.append(this.field('Livery'), designRow);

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
    style.append(this.field('Race number'), numberRow);

    for (const [tab, id, label] of PART_LABELS) this.page(tab).append(this.partRow(id, label));
    const finishRow = element('div', 'garage-paints garage-finishes');
    PART_OPTIONS.finish.forEach((name, i) => {
      const chip = element('button', 'garage-chip');
      chip.type = 'button';
      chip.setAttribute('aria-label', name);
      chip.title = name;
      const color = FINISH_SWATCHES[i];
      if (color === null || color === undefined) chip.classList.add('is-factory');
      else chip.style.background = `#${new Color(...color).multiplyScalar(1.5).getHexString()}`;
      chip.addEventListener('click', () => this.fit('finish', i));
      this.finishes.push(chip);
      finishRow.append(chip);
    });
    this.page('Body').append(this.field('Wheel colour', this.finishName), finishRow);
    this.stock.type = 'button';
    this.stock.addEventListener('click', () => this.pick({ build: this.shop === null ? STOCK_BUILD : { ...STOCK_BUILD, rivals: 1 } }));
    panel.append(this.stock);

    this.next.type = 'button';
    this.next.addEventListener('click', () => this.onDone());
    const foot = element('div', 'garage-foot');
    this.buy.type = 'button';
    this.buy.setAttribute('aria-live', 'polite');
    this.buy.addEventListener('click', () => this.pay());
    foot.append(this.buy, this.next);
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
    this.turnTo('Style');
    this.fill();
  }

  /** 生涯里只算买下的。 */
  get choice(): CarChoice {
    return this.shop === null ? this.picked : carOf(this.shop);
  }

  /** 进出生涯的车库。 */
  setShop(shop: Campaign | null): void {
    if (shop === null) {
      if (this.free !== null) this.picked = this.free;
      this.free = null;
    } else {
      this.free ??= this.picked;
      this.picked = carOf(shop);
    }
    this.shop = shop;
    this.root.classList.toggle('is-shop', shop !== null);
    this.next.textContent = shop === null ? 'Choose a circuit' : 'Back to career';
    this.fill();
    if (this.open) this.room?.show(this.picked);
  }

  focus(): void {
    this.next.focus({ preventScroll: true });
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
    // 看过没买的不带走。
    if (this.shop !== null) this.picked = carOf(this.shop);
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
    closeHornDemo();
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

  private page(tab: Tab): HTMLElement {
    return this.pages.get(tab) as HTMLElement;
  }

  private turnTo(tab: Tab): void {
    this.tabs.forEach((button, i) => button.setAttribute('aria-pressed', String(TABS[i] === tab)));
    for (const [name, page] of this.pages) page.hidden = name !== tab;
    this.room?.view(null);
  }

  /** 一件一行:左右箭头换档。 */
  private partRow(id: PartId, label: string): HTMLElement {
    const row = element('div', 'garage-part');
    const value = element('span', 'garage-part-value');
    value.setAttribute('aria-live', 'polite');
    this.parts.set(id, value);
    if (id === 'rivals') row.classList.add('is-rivals');
    const step = (delta: number, name: string, glyph: string): HTMLButtonElement => {
      const button = element('button', 'garage-part-step', glyph);
      button.type = 'button';
      button.setAttribute('aria-label', name);
      button.addEventListener('click', () => {
        const levels = offered(this.picked.car, id);
        const at = Math.max(0, levels.indexOf(this.picked.build[id]));
        this.fit(id, levels[(at + delta + levels.length) % levels.length] as number);
      });
      return button;
    };
    row.append(element('span', 'garage-part-name', label), step(-1, `Previous ${label.toLowerCase()}`, '‹'), value, step(1, `Next ${label.toLowerCase()}`, '›'));
    return row;
  }

  private fit(id: PartId, level: number): void {
    this.pick({ build: { ...this.picked.build, [id]: level } });
    this.room?.view(LOOK_AT[id] ?? null, (id === 'glow' || id === 'lamps') && level > 0);
    if (id === 'horn') tryHorn(level, loadMix().muted ? 0 : loadMix().volume * 0.5);
  }

  private pick(change: Partial<CarChoice>): void {
    const next = { ...this.picked, ...change };
    // 生涯里每台车各装各的件。
    if (this.shop !== null && change.car !== undefined) next.build = this.shop.cars[change.car]?.build ?? { ...STOCK_BUILD, rivals: 1 };
    // 换了车型,装不上的那件退回原厂。
    const build = { ...next.build };
    for (const id of PART_IDS) if (!offered(next.car, id).includes(build[id])) build[id] = 0;
    this.picked = { ...next, build };
    if (this.shop === null) saveCar(this.picked);
    else this.settle(this.picked);
    this.fill();
    // 造一台车要几十毫秒,连着调号码时等手停下来再换。
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.room?.show(this.picked), 140);
  }

  /** 已经买下的件换上、换漆换号都不要钱,随手就存。 */
  private settle({ car, build, ...look }: CarChoice): void {
    if (this.shop === null) return;
    let next = dress(this.shop, { ...look, car, build });
    if (next.cars[car] !== undefined) for (const id of PART_IDS) if (ownsPart(next, car, id, build[id])) next = fitPart(next, car, id, build[id]);
    this.shop = next;
    this.onShop(next);
  }

  /** 挑中了还没买的件。 */
  private wanted(shop: Campaign): readonly PartId[] {
    const { car, build } = this.picked;
    return PART_IDS.filter((id) => id !== 'rivals' && !ownsPart(shop, car, id, build[id]));
  }

  private pay(): void {
    if (this.shop === null) return;
    const { car, build } = this.picked;
    let next = this.shop;
    if (next.cars[car] === undefined) next = buyCar(next, car);
    else for (const id of this.wanted(next)) next = fitPart(next, car, id, build[id]);
    if (next === this.shop) return;
    this.shop = next;
    this.onShop(next);
    this.picked = { ...this.picked, build: next.cars[car]?.build ?? build };
    this.fill();
    this.next.focus({ preventScroll: true });
  }

  /** 付钱那个按钮:写清楚买什么、多少钱;买不了写为什么。 */
  private bill(): void {
    const { shop } = this;
    this.buy.hidden = true;
    this.purse.textContent = shop === null ? '' : money(shop.money);
    if (shop === null) return;
    const { car, build } = this.picked;
    const own = shop.cars[car] !== undefined;
    const parts = own ? this.wanted(shop) : [];
    if (own && parts.length === 0) return;
    const price = own ? parts.reduce((sum, id) => sum + partPrice(id, build[id]), 0) : CAMPAIGN.cars[car].price;
    const tier = own ? Math.max(...parts.map((id) => partTier(id, build[id]))) : classOf(car);
    const refused: Refusal = own ? (parts.some((id) => partRefusal(shop, id, build[id]) === 'tier') ? 'tier' : price > shop.money ? 'money' : null) : carRefusal(shop, car);
    const what = own ? (parts.length === 1 ? (PART_OPTIONS[parts[0] as PartId][build[parts[0] as PartId]] ?? '') : `${parts.length} parts`) : (CAR_MODELS.find((m) => m.id === car)?.name ?? '');
    this.buy.hidden = false;
    this.buy.disabled = refused !== null;
    const offer = `${what}, ${money(price)}`;
    this.buy.textContent =
      refused === 'tier' ? `${offer}. Sold from ${tierName(tier as 0 | 1 | 2)}` : refused === 'money' ? `${offer}. You need ${money(price - shop.money)} more` : `${own ? 'Buy and fit' : 'Buy'} ${offer}`;
  }

  private fill(): void {
    const { car, paint, number, design, build } = this.picked;
    const model = CAR_MODELS.find((m) => m.id === car) as CarModel;
    this.name.textContent = model.name;
    this.body.textContent = model.body;
    this.note.textContent = model.note;
    const spec = this.shop === null ? specOf(build) : careerSpec(car, build);
    const base = this.shop === null ? STOCK_SPEC : careerSpec(car, STOCK_BUILD);
    const now = performanceOf(spec);
    const factory = performanceOf(base);
    FIGURES.forEach(({ of, show, better }, i) => {
      const cell = this.figures[i] as HTMLElement;
      const [a, b] = [of(spec, now), of(base, factory)];
      cell.textContent = show(a);
      // 显示出来的数一样就不算变。
      cell.dataset['trend'] = show(a) === show(b) ? '' : (a - b) * better > 0 ? 'up' : 'down';
    });
    for (const [id, value] of this.parts) value.textContent = PART_OPTIONS[id][build[id]] ?? '';
    this.finishName.textContent = PART_OPTIONS.finish[build.finish] ?? '';
    this.stock.disabled = buildKey(this.shop === null ? build : { ...build, rivals: 0 }) === '';
    CAR_MODELS.forEach(({ id, body }, i) => {
      const line = this.cars[i]?.lastElementChild;
      if (line != null) line.textContent = this.shop === null ? body : this.shop.cars[id] === undefined ? `${money(CAMPAIGN.cars[id].price)}, ${tierName(classOf(id))}` : 'Yours';
    });
    this.bill();
    this.paintName.textContent = PAINTS[paint]?.name ?? '';
    this.digits.textContent = String(number);
    const mark = (buttons: readonly HTMLButtonElement[], on: number): void => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === on)));
    mark(this.cars, CAR_MODELS.indexOf(model));
    mark(this.paints, paint);
    mark(this.finishes, build.finish);
    this.designName.textContent = design;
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
