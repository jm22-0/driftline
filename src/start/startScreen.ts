import { prefersReducedMotion } from '../core/reducedMotion';
import { type CuratedTrack, CURATED_TRACKS } from '../game/curatedTracks';
import { formatLap } from '../game/hud';
import { element } from '../game/hudDom';
import { loadRecord } from '../game/records';
import { LESSONS } from '../game/school';
import { SCHOOL } from '../game/tuning';
import { EVENT_NAME, EVENTS, isSolo, type RaceEvent } from '../game/raceEvent';
import { loadNumber, saveNumber } from '../core/preferences';
import { CAR_MODELS, type CarChoice } from '../game/garage';
import { Garage } from './garage';
import { Globe, type GlobeCommand, type GlobeOptions, type GlobeReport, type Pose } from './globe';
import type { GlobeWorkerMessage } from './globe.worker';
import { placeOf } from './places';
import { CALENDAR, isOver, loadSeason, newSeason, roundOf, saveSeason, type Season } from '../game/season';
import { SavePanel } from './savePanel';
import { SettingsPanel } from './settingsPanel';
import { loadSetup, saveSetup } from '../game/setup';
import { outline } from './outline';
import { CareerPanel } from './careerPanel';
import { type Campaign, bonusText, buyRallyCar, goalText, loadCampaign, money, paceKey, newCampaign, saveCampaign, type Task, taskFor } from '../game/campaign';
import type { CareerEvent } from '../game/campaignEvents';
import { type Sky, skyOf } from '../game/rallyStages';
import { RallyPanel } from './rallyPanel';
import { SeasonPanel } from './seasonPanel';
import { openingDue, Title } from './title';
import { MenuMusic } from '../audio/menuMusic';
import { type TrackInfo, trackInfo } from './trackInfo';
import { FIRST_CAR, firstDriveDue, markFirstDrive } from '../game/firstDrive';
import { FIRST_DRIVE } from '../game/tuning';
import './start.css';

/** 选好的一场。 */
export interface Choice {
  readonly seed: number;
  readonly night: boolean;
  readonly car: CarChoice;
  /** 赛季里的一站;单场是 null。 */
  readonly season: Season | null;
  readonly event: RaceEvent;
  /** 生涯里的一场;别的时候是 null。 */
  readonly task: Task | null;
  /** 第一次打开的那一圈。 */
  readonly first: boolean;
}

export interface StartCallbacks {
  /** 停在某个赛场的明细上了。可以开始在后面悄悄造这条赛道。 */
  readonly onSelect: (choice: Choice) => void;
  /** 从明细退回列表。 */
  readonly onBack: () => void;
  /** 挑了一条拉力赛段。 */
  readonly onRally: (seed: number, sky: Sky, career: string | null) => void;
}

export interface StartOptions {
  readonly car: CarChoice;
  /** 车身套件的模型下载。 */
  readonly carReady: Promise<unknown>;
  /** 跳过车库,直接到选赛场(从比赛里点「换赛场」出来的)。 */
  readonly skipGarage: boolean;
  /** 直接翻到赛季那一页(跑完一站出来的)。 */
  readonly openSeason: boolean;
  /** 直接翻到拉力赛那一页(跑完赛段出来的)。 */
  readonly openRally: boolean;
}

export interface Landing {
  readonly pose: Pose;
  readonly speed: number;
}

type Mode = 'garage' | 'browse' | 'focus' | 'dive';

const PAGES = ['career', 'single', 'season', 'rally'] as const;
type Page = (typeof PAGES)[number];

/** 面板占左边多宽时,地球往右让多少(单位是半屏)。 */
const SHIFT_WIDE = 0.34;
const SHIFT_TALL = 0.36;

/**
 * 启动界面:转着的地球 → 选赛场 → 镜头落到那个地方、画出赛道、看明细 → 确认 → 一路推下去。
 *
 * 地球在 `Globe` 里,这个类只管 DOM 和流程。按钮和列表都是真的 HTML,键盘能走完全程,
 * 地球画不出来(没有 WebGL2)时照样能选。
 */
export class StartScreen {
  /** 玩家确认了哪条赛道。 */
  readonly chosen: Promise<Choice>;

  private readonly root = element('div', 'start');
  private readonly rows: HTMLButtonElement[] = [];
  private readonly marks: HTMLElement[] = [];
  private readonly tabs: HTMLButtonElement[] = [];
  private readonly labels: HTMLButtonElement[] = [];
  private readonly pinsShown: string[] = [];
  private readonly list = element('section', 'start-list');
  private readonly detail = element('section', 'start-detail');
  private readonly infos: (TrackInfo | null)[] = CURATED_TRACKS.map(() => null);
  private readonly wait = element('div', 'start-wait', 'Preparing the circuit');
  private race!: HTMLButtonElement;
  private send: (command: GlobeCommand) => void = () => {};
  private choose!: (choice: Choice) => void;
  private landed: ((from: Landing | null) => void) | null = null;
  private flat = prefersReducedMotion();
  private mode: Mode = 'browse';
  private readonly garage: Garage;
  private readonly heading = element('h2', '');
  private readonly carLine = element('span', 'start-car-name');
  private night = false;
  private schooling = false;
  private readonly first = openingDue() && firstDriveDue();
  private event: RaceEvent = EVENTS[loadNumber('event', 0)] ?? 'race';
  private season: Season | null = loadSeason();
  /** 列表翻在赛季那一页。 */
  private inSeason = false;
  private inRally = false;
  private inCareer = false;
  private campaign: Campaign = loadCampaign();
  private task: Task | null = null;
  /** 每次打开抽一次:同一场生涯赛事停在明细上时,阵容不能变来变去。 */
  private readonly luck = Date.now();
  private readonly career = new CareerPanel({
    onRace: (event) => this.openEvent(event),
    onRallyCar: () => this.keep(buyRallyCar(this.campaign), true),
    onNew: () => this.keep(newCampaign(), true),
  });
  private readonly rally = new RallyPanel((seed, sky) => this.toRally(seed, sky));
  private readonly saves = new SavePanel();
  private readonly music = new MenuMusic();
  private readonly settings = new SettingsPanel(() => this.music.refresh());
  /** 开场那一层;看过了、或者直接进后面几页时没有。 */
  private title: Title | null = null;
  private readonly table = new SeasonPanel({
    onRace: () => this.openRound(),
    onNew: () => this.startSeason(),
  });
  private gone = false;
  private touring = false;
  private index = 0;
  private pointed = -1;
  private dragX = 0;
  private dragY = 0;
  private dragging = false;
  private waitTimer = 0;

  constructor(
    parent: HTMLElement,
    private readonly callbacks: StartCallbacks,
    options: StartOptions,
  ) {
    this.garage = new Garage(options.car, options.carReady, () => this.toCircuits(), (c) => this.keep(c, false));
    this.chosen = new Promise((resolve) => (this.choose = resolve));

    const brand = element('header', 'start-brand');
    brand.append(element('h1', '', 'DRIFTLINE'));
    this.buildList();
    this.detail.inert = true;
    const pins = element('div', 'start-pins');
    for (const [i, track] of CURATED_TRACKS.entries()) {
      const label = element('button', 'start-pin', track.name);
      label.type = 'button';
      // 列表里已经有同样的按钮,键盘不用走两遍。
      label.tabIndex = -1;
      label.setAttribute('aria-hidden', 'true');
      this.wireHover(label, i);
      label.addEventListener('click', () => this.open(i));
      this.labels.push(label);
      pins.append(label);
    }
    this.root.append(pins, element('div', 'start-shade'), brand, this.list, this.career.root, this.table.root, this.rally.root, this.detail, this.wait, this.garage.root, this.saves.root, this.settings.root);
    const page = options.openSeason && this.season !== null ? 'season' : options.openRally ? 'rally' : (PAGES[loadNumber('page', 0)] ?? 'career');
    this.turnTo(page);
    // 生涯先看接下来跑哪场,车是现成的;别的几页先挑车。
    this.setMode(options.skipGarage || page === 'career' ? 'browse' : 'garage');
    parent.append(this.root);

    this.startGlobe();
    this.send({ type: 'rest', on: this.mode === 'garage' });
    this.resize();
    window.addEventListener('resize', this.resize);
    window.addEventListener('keydown', this.onKey);
    this.root.addEventListener('pointerdown', this.onDown);
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    window.addEventListener('pointercancel', this.onUp);
    if (this.mode === 'garage') this.garage.enter();
    if (!options.skipGarage && openingDue()) this.openTitle();
    if (this.first) this.callbacks.onSelect(this.choiceAt(FIRST_DRIVE.seed));
    requestAnimationFrame(() => this.root.classList.add('is-in'));
    void this.saves.syncQuietly().then((replaced) => {
      // 已经进场了就别打断,下次打开再换。
      if (replaced && this.mode !== 'dive') window.location.reload();
    });
  }

  private openTitle(): void {
    const title = new Title(() => {
      this.title = null;
      if (this.first) {
        this.driveOff();
        return;
      }
      this.root.classList.remove('is-title');
      this.garage.root.inert = this.mode !== 'garage';
      if (this.mode === 'garage') this.garage.focus();
      else this.focusPage();
    });
    this.title = title;
    this.root.classList.add('is-title');
    this.garage.root.inert = true;
    this.root.append(title.root);
    title.focus();
  }

  /** 第一次打开:不进菜单,镜头落到赛道上,直接开。 */
  private driveOff(): void {
    markFirstDrive('done');
    this.index = CURATED_TRACKS.findIndex(({ seed }) => seed === FIRST_DRIVE.seed);
    this.root.classList.add('is-first');
    this.root.classList.remove('is-title');
    this.fillDetail(this.index);
    this.setMode('focus');
    this.send({ type: 'focus', index: this.index });
    // 让地球先转到那儿再推下去。
    window.setTimeout(() => this.go(), this.flat ? 0 : 1500);
  }

  /** 介绍镜头开始:只留地球,面板都收起来。 */
  enterTour(): void {
    this.root.classList.add('is-tour');
    this.setMode('dive');
    this.touring = true;
    this.resize();
  }

  /** 飞到一个赛场;拉力赛段不在地球上,退回去看整个地球。 */
  travel(seed: number | null, night: boolean): void {
    this.index = Math.max(0, CURATED_TRACKS.findIndex((track) => track.seed === seed));
    this.night = night;
    this.send({ type: 'night', on: night });
    this.send(seed === null ? { type: 'browse' } : { type: 'focus', index: this.index });
  }

  /** 地球化开露出底下的比赛,或者化回来。 */
  uncover(on: boolean): void {
    this.root.classList.toggle('is-through', on);
  }

  exitTour(): void {
    this.touring = false;
    this.root.classList.remove('is-tour', 'is-through');
    if (this.night) this.send({ type: 'night', on: false });
    this.night = false;
    this.setMode('browse');
    this.send({ type: 'browse' });
    this.resize();
    this.focusPage();
  }

  /** 淡出并拆掉。底下的画面这时必须已经画好。 */
  leave(): void {
    window.clearTimeout(this.waitTimer);
    this.root.classList.add('is-out');
    window.setTimeout(() => this.dispose(), 700);
  }

  /** 真赛道画好了,问地球镜头现在在哪。没有地球、或者系统要求少动时是 null,直接淡过去就好。 */
  land(): Promise<Landing | null> {
    window.clearTimeout(this.waitTimer);
    this.root.classList.remove('is-waiting');
    if (this.flat) return Promise.resolve(null);
    return new Promise((resolve) => {
      this.landed = resolve;
      this.send({ type: 'land' });
      // 后台线程没了回音也不能把人拦在外面。
      window.setTimeout(() => resolve(null), 4000);
    });
  }

  /** 镜头归主线程管之后,每帧摆一次地球。淡完了就停掉,别和比赛抢显卡。 */
  follow(pose: Pose, opacity: number): void {
    if (this.gone) return;
    if (opacity <= 0) {
      this.gone = true;
      this.dispose();
      return;
    }
    // 每帧直接给值;留着过渡会一直慢半秒。
    this.root.style.transition = 'none';
    this.root.style.opacity = opacity.toFixed(3);
    this.send({ type: 'pose', pose });
  }

  /** 选中的那条赛道的轮廓。 */
  get outline(): Float32Array {
    const track = CURATED_TRACKS[this.index] as CuratedTrack;
    return (this.infos[this.index] ?? trackInfo(track.seed)).outline;
  }

  private dispose(): void {
    window.removeEventListener('resize', this.resize);
    this.send({ type: 'stop' });
    this.root.remove();
    this.garage.dispose();
  }

  /** 按键和指针都撒手,之后归游戏管。 */
  private unhook(): void {
    this.music.stop();
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    window.removeEventListener('pointercancel', this.onUp);
  }

  private startGlobe(): void {
    const options: GlobeOptions = {
      assets: new URL(`${import.meta.env.BASE_URL}earth/`, window.location.href).href,
      circuits: CURATED_TRACKS.map(({ seed }) => placeOf(seed)),
      still: prefersReducedMotion(),
      frugal: window.matchMedia('(pointer: coarse) and (hover: none)').matches,
    };
    const place = (): HTMLCanvasElement => {
      const canvas = element('canvas', 'start-globe');
      canvas.setAttribute('aria-hidden', 'true');
      this.root.querySelector('.start-globe')?.remove();
      this.root.prepend(canvas);
      return canvas;
    };
    const direct = (): void => {
      try {
        const globe = new Globe(place(), options, this.onReport);
        this.send = (command) => globe.command(command);
        this.resize();
      } catch (error) {
        this.onReport({ type: 'failed', reason: String(error) });
      }
    };
    const canvas = place();
    if (typeof canvas.transferControlToOffscreen !== 'function' || typeof Worker === 'undefined') {
      direct();
      return;
    }
    const worker = new Worker(new URL('./globe.worker.ts', import.meta.url), { type: 'module' });
    // 老一点的 Safari 有 OffscreenCanvas 但后台线程里拿不到 WebGL2,换回主线程再试一次。
    const retreat = (): void => {
      worker.terminate();
      direct();
      // 之前发给后台线程的状态跟着它一起没了。
      this.send({ type: 'rest', on: this.mode === 'garage' });
      if (this.mode === 'focus' || this.touring) this.send({ type: 'focus', index: this.index });
      this.send({ type: 'night', on: this.night });
    };
    worker.addEventListener('message', ({ data }: MessageEvent<GlobeReport>) => {
      if (data.type === 'failed') retreat();
      else this.onReport(data);
    });
    worker.addEventListener('error', retreat, { once: true });
    const offscreen = canvas.transferControlToOffscreen();
    const start: GlobeWorkerMessage = { type: 'start', canvas: offscreen, options };
    worker.postMessage(start, [offscreen]);
    this.send = (command) => {
      worker.postMessage(command);
      if (command.type === 'stop') window.setTimeout(() => worker.terminate(), 100);
    };
  }

  private readonly onReport = (message: GlobeReport): void => {
    switch (message.type) {
      case 'info':
        this.infos[message.index] = message.info;
        if (this.mode === 'focus' && this.index === message.index) this.fillDetail(message.index);
        break;
      case 'pins': {
        const [width, height] = [this.root.clientWidth, this.root.clientHeight];
        for (const [i, label] of this.labels.entries()) {
          const seen = message.pins[i * 3 + 2] ?? 0;
          const opacity = seen.toFixed(2);
          const visibility = seen < 0.05 ? 'hidden' : 'visible';
          const transform = `translate(${((message.pins[i * 3] ?? 0) * width).toFixed(1)}px, ${((message.pins[i * 3 + 1] ?? 0) * height).toFixed(1)}px)`;
          const shown = `${opacity} ${visibility} ${transform}`;
          // 停在明细上时这几个名字是藏着不动的,每帧照写是白写。
          if (shown === this.pinsShown[i]) continue;
          this.pinsShown[i] = shown;
          label.style.opacity = opacity;
          label.style.visibility = visibility;
          label.style.transform = transform;
        }
        break;
      }
      case 'pose': {
        // 报过来的路上镜头还在往前推,补上这一小段。
        const late = Math.min(0.2, Math.max(0, (Date.now() - message.at) / 1000));
        this.landed?.({ pose: { ...message.pose, distance: message.pose.distance * Math.exp(message.speed * late) }, speed: message.speed });
        break;
      }
      case 'failed':
        console.warn('地球画不出来,只留列表:', message.reason);
        this.root.classList.add('is-flat');
        this.flat = true;
        this.send = () => {};
        this.landed?.(null);
        break;
    }
  };

  private buildList(): void {
    this.list.append(this.pages(), this.heading, this.career.list);
    const items = element('ol', 'start-rows');
    for (const [i, track] of CURATED_TRACKS.entries()) {
      const row = element('button', 'start-row');
      row.type = 'button';
      const text = element('span', 'start-row-text');
      text.append(element('span', 'start-row-name', track.name), element('span', 'start-row-place', `${track.place}, ${track.country}`));
      row.append(element('span', `start-flag flag-${track.flag}`), text);
      row.addEventListener('focus', () => this.point(i));
      this.wireHover(row, i);
      row.addEventListener('click', () => {
        if (!this.inSeason) this.open(i);
        else if (i === this.round) this.openRound();
      });
      const item = element('li', '');
      item.style.setProperty('--i', String(i));
      item.append(row);
      const mark = element('span', 'start-row-mark');
      row.append(mark);
      this.marks.push(mark);
      this.rows.push(row);
      items.append(item);
    }
    const car = element('button', 'start-car');
    car.type = 'button';
    car.append(element('span', '', 'Your car'), this.carLine, element('span', 'start-car-change', 'Change'));
    car.addEventListener('click', () => this.toGarage());
    const school = element('button', 'start-career');
    school.type = 'button';
    school.append(element('span', '', 'Driving school'), element('span', 'start-car-change', 'Start'));
    school.addEventListener('click', () => this.toSchool());
    const career = element('button', 'start-career');
    career.type = 'button';
    career.append(element('span', '', 'Record and saves'), element('span', 'start-car-change', 'Open'));
    career.addEventListener('click', () => this.saves.open());
    const settings = element('button', 'start-career');
    settings.type = 'button';
    settings.append(element('span', '', 'Settings'), element('span', 'start-car-change', 'Open'));
    settings.addEventListener('click', () => this.settings.open());
    this.list.append(items, car, school, career, settings);
  }

  /** 现在该跑第几站;没有赛季或者跑完了是 −1。 */
  private get round(): number {
    return this.season === null || isOver(this.season) ? -1 : roundOf(this.season);
  }

  private pages(): HTMLElement {
    const group = element('div', 'start-time start-pages');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Race format');
    for (const [i, name] of (['Career', 'Single', 'Season', 'Rally'] as const).entries()) {
      const button = element('button', '', name);
      button.type = 'button';
      button.addEventListener('click', () => this.turnTo(PAGES[i] ?? 'career'));
      this.tabs.push(button);
      group.append(button);
    }
    return group;
  }

  private toRally(seed: number, sky: Sky): void {
    if (this.mode !== 'browse') return;
    this.setMode('dive');
    this.unhook();
    this.root.classList.add('is-out');
    this.callbacks.onRally(seed, sky, this.task?.event.id ?? null);
  }

  /** 生涯存档变了。`redraw`:那一页也重画(车库里改的等回来再画)。 */
  private keep(campaign: Campaign, redraw: boolean): void {
    this.campaign = campaign;
    saveCampaign(campaign);
    if (!redraw) return;
    this.garage.setShop(campaign);
    this.career.show(campaign);
    this.nameCar();
  }

  /** 生涯里的一场:拉力赛直接出发,别的飞到赛道上看明细。 */
  private openEvent(event: CareerEvent): void {
    this.task = taskFor(this.campaign, event, this.luck);
    const leg = event.legs[this.task.leg];
    if (leg === undefined) return;
    if (event.kind === 'rally') {
      this.toRally(leg.seed, skyOf(leg.night === true, leg.rain === true));
      return;
    }
    this.night = leg.night === true;
    this.send({ type: 'night', on: this.night });
    this.open(CURATED_TRACKS.findIndex(({ seed }) => seed === leg.seed));
  }

  private focusPage(): void {
    if (this.inCareer) this.career.focus();
    else if (this.inSeason) this.table.focus();
    else if (this.inRally) this.rally.focus();
    else this.rows[this.index]?.focus({ preventScroll: true });
  }

  private turnTo(page: Page): void {
    const season = page === 'season';
    saveNumber('page', PAGES.indexOf(page));
    this.inCareer = page === 'career';
    this.task = null;
    this.root.classList.toggle('is-career', this.inCareer);
    this.garage.setShop(this.inCareer ? this.campaign : null);
    if (this.inCareer) this.career.show(this.campaign);
    this.nameCar();
    this.inSeason = season;
    this.inRally = page === 'rally';
    this.root.classList.toggle('is-rally', this.inRally);
    if (this.inRally) this.rally.show();
    // 赛季那一站可能在夜里,回到单场别留着黑夜。
    if (!season && this.night) {
      this.night = false;
      this.send({ type: 'night', on: false });
    }
    this.tabs.forEach((tab, i) => tab.setAttribute('aria-pressed', String(PAGES[i] === page)));
    this.root.classList.toggle('is-season', season);
    this.heading.textContent = season ? 'Championship' : this.inCareer ? 'Career' : 'Choose a circuit';
    for (const [i, row] of this.rows.entries()) {
      const next = season && i === this.round;
      row.classList.toggle('is-next', next);
      // 赛季里只能点该跑的那一站。
      row.disabled = season && !next;
      (this.marks[i] as HTMLElement).textContent = season ? this.table.mark(this.season, i) : '';
    }
    this.table.show(this.season);
  }

  private startSeason(): void {
    this.season = newSeason(Date.now());
    saveSeason(this.season);
    this.turnTo('season');
    this.table.focus();
  }

  private openRound(): void {
    const round = CALENDAR[this.round];
    if (round === undefined) return;
    this.night = round.night;
    this.send({ type: 'night', on: this.night });
    this.open(CURATED_TRACKS.findIndex(({ seed }) => seed === round.seed));
  }

  private choiceAt(seed: number): Choice {
    if (this.first) return { seed, night: false, car: FIRST_CAR, season: null, event: 'race', task: null, first: true };
    return { first: false, seed, night: this.night, car: this.garage.choice, season: this.inSeason ? this.season : null, event: this.format, task: this.schooling ? null : this.task };
  }

  /** 赛季的一站要记分,没有计时赛。 */
  private get format(): RaceEvent {
    if (this.schooling) return 'school';
    if (this.task !== null) return this.task.event.kind === 'weekend' ? 'weekend' : 'race';
    return this.inSeason && this.event === 'trial' ? 'race' : this.event;
  }

  private wireHover(node: HTMLElement, i: number): void {
    // 不用 pointerenter:名字跟着地球走,从停着的鼠标底下滑过也会触发,地球就自己转跑了。
    node.addEventListener('pointermove', (event) => {
      const moved = event.movementX !== 0 || event.movementY !== 0;
      if (moved && event.pointerType === 'mouse' && !this.dragging && this.pointed !== i) this.point(i);
    });
    node.addEventListener('pointerleave', (event) => {
      if (event.pointerType === 'mouse') this.point(-1);
    });
  }

  private point(i: number): void {
    this.pointed = i;
    if (this.mode !== 'browse') return;
    this.send({ type: 'hover', index: i });
    for (const [k, label] of this.labels.entries()) label.classList.toggle('is-on', k === i);
    for (const [k, row] of this.rows.entries()) row.classList.toggle('is-on', k === i);
  }

  /** 选好车了。 */
  private toCircuits(): void {
    this.garage.leave();
    this.setMode('browse');
    if (this.inCareer) this.career.show(this.campaign);
    this.focusPage();
  }

  private toGarage(): void {
    this.point(-1);
    this.setMode('garage');
    this.garage.enter();
  }

  private setMode(mode: Mode): void {
    this.mode = mode;
    this.root.dataset['mode'] = mode;
    this.list.inert = mode !== 'browse';
    this.career.root.inert = mode !== 'browse';
    this.table.root.inert = mode !== 'browse';
    this.rally.root.inert = mode !== 'browse';
    this.detail.inert = mode !== 'focus';
    this.garage.root.inert = mode !== 'garage';
    this.send({ type: 'rest', on: mode === 'garage' });
    this.nameCar();
  }

  private nameCar(): void {
    const { car, number } = this.garage.choice;
    this.carLine.textContent = `${CAR_MODELS.find((m) => m.id === car)?.name ?? ''} · ${number}`;
  }

  private open(i: number): void {
    const track = CURATED_TRACKS[i];
    if (track === undefined || this.mode === 'dive') return;
    this.point(-1);
    this.index = i;
    this.fillDetail(i);
    this.setMode('focus');
    this.send({ type: 'focus', index: i });
    this.race.focus({ preventScroll: true });
    this.callbacks.onSelect(this.choiceAt(track.seed));
  }

  /** 新手教学:固定一条晴天的赛道,白天。 */
  private toSchool(): void {
    this.task = null;
    this.schooling = true;
    if (this.night) this.send({ type: 'night', on: false });
    this.night = false;
    this.open(CURATED_TRACKS.findIndex(({ seed }) => seed === SCHOOL.seed));
  }

  private back(): void {
    this.schooling = false;
    this.task = null;
    if (this.inCareer && this.night) {
      this.night = false;
      this.send({ type: 'night', on: false });
    }
    this.setMode('browse');
    this.send({ type: 'browse' });
    this.focusPage();
    this.callbacks.onBack();
  }

  private go(): void {
    const track = CURATED_TRACKS[this.index];
    if (track === undefined || this.mode !== 'focus') return;
    this.setMode('dive');
    this.unhook();
    this.send({ type: 'dive' });
    // 赛道通常这时已经造好了。真没好才说一声,镜头一直在往前推,画面不会停。
    this.waitTimer = window.setTimeout(() => this.root.classList.add('is-waiting'), 2200);
    this.choose(this.choiceAt(track.seed));
  }

  private fillDetail(i: number): void {
    const track = CURATED_TRACKS[i] as CuratedTrack;
    const info = this.infos[i] ?? null;
    const card = element('div', 'start-card');

    const back = element('button', 'start-back', this.inSeason ? 'Championship' : this.task !== null ? this.task.event.name : 'All circuits');
    back.type = 'button';
    back.addEventListener('click', () => this.back());

    const where = element('p', 'start-where');
    where.append(element('span', `start-flag flag-${track.flag}`), this.inSeason ? `Round ${this.round + 1} of ${CALENDAR.length}, ${track.place}` : `${track.place}, ${track.country}`);

    const stats = element('dl', 'start-stats');
    const stat = (name: string, value: string): void => {
      const cell = element('div', '');
      cell.append(element('dt', '', name), element('dd', '', value));
      stats.append(cell);
    };
    const { car, build } = this.garage.choice;
    const best = loadRecord(track.seed, paceKey(car, build, this.inCareer))?.bestLapTime ?? null;
    const task = this.schooling ? null : this.task;
    const laps = task?.event.laps ?? loadSetup().laps;
    stat('Length', info === null ? '–' : `${(info.length / 1000).toFixed(2)} km`);
    const trial = isSolo(this.format);
    if (!trial) stat('Race', info === null ? '–' : `${laps} ${laps === 1 ? 'lap' : 'laps'}, ${((info.length * laps) / 1000).toFixed(1)} km`);
    stat('Corners', info === null ? '–' : `${info.corners}, ${info.clockwise ? 'clockwise' : 'anticlockwise'}`);
    stat('Tightest corner', info === null || info.tightest === null ? '–' : `Turn ${info.tightest.number}, ${Math.round(info.tightest.radius)} m`);
    if (task === null) stat('Longest straight', info === null ? '–' : `${Math.round(info.straight / 10) * 10} m`);
    stat('Elevation change', info === null ? '–' : `${Math.round(info.climb)} m`);
    if (task === null) stat('Terrain', track.terrain);
    else stat('Start', this.night ? 'Night' : 'Day');
    stat('Target lap', formatLap(track.targetLapTime));
    if (best !== null) stat('Your best', formatLap(best));

    const actions = element('div', 'start-actions');
    this.race = element('button', 'start-race', this.schooling ? 'Start lesson 1' : trial ? 'Start the clock' : this.format === 'weekend' ? 'Go to practice' : 'Race');
    this.race.type = 'button';
    this.race.addEventListener('click', () => this.go());
    const step = (delta: number, name: string, glyph: string): HTMLButtonElement => {
      const button = element('button', 'start-step', glyph);
      button.type = 'button';
      button.setAttribute('aria-label', name);
      button.addEventListener('click', () => this.step(delta));
      return button;
    };
    actions.append(this.race);
    if (task !== null) {
      stat('To pass', goalText(task.event).replace('Finish in the top', 'Top'));
      stat('Top prize', money(task.event.prize));
      stat('Bonus', bonusText(task.event.bonus));
      if (task.event.legs.length > 1) stat('Round', `${task.leg + 1} of ${task.event.legs.length}`);
    } else if (this.schooling) stat('Lessons', String(LESSONS.length));
    else if (this.inSeason) stat('Start', this.night ? 'Night' : 'Day');
    else actions.append(step(-1, 'Previous circuit', '‹'), step(1, 'Next circuit', '›'));

    card.append(back, where, element('h2', '', this.schooling ? EVENT_NAME.school : track.name), ...(info === null ? [] : [outline(info)]), stats, ...(this.schooling || task !== null ? [] : [this.formats()]), ...(this.inSeason || this.schooling || task !== null ? [] : [this.timeOfDay()]), ...(trial || this.schooling ? [] : [this.safetyCar()]), actions);
    // 每一样依次滑进来。
    [...card.children].forEach((child, k) => (child as HTMLElement).style.setProperty('--i', String(k)));
    const hadFocus = this.detail.contains(document.activeElement);
    this.detail.replaceChildren(card);
    if (hadFocus) this.race.focus({ preventScroll: true });
  }

  /** 只跑正赛、整个周末,还是一个人刷圈速。 */
  private formats(): HTMLElement {
    const group = element('div', 'start-time');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Format');
    for (const event of EVENTS) {
      if (this.inSeason && event === 'trial') continue;
      const button = element('button', '', EVENT_NAME[event]);
      button.type = 'button';
      button.dataset['event'] = event;
      button.setAttribute('aria-pressed', String(event === this.format));
      button.addEventListener('click', () => {
        if (event === this.format || this.mode !== 'focus') return;
        this.event = event;
        saveNumber('event', EVENTS.indexOf(event));
        this.fillDetail(this.index);
        // 整张卡片重画了:不用再滑进来一遍,焦点留在刚按的那一格上。
        for (const child of this.detail.firstElementChild?.children ?? []) (child as HTMLElement).style.animation = 'none';
        this.detail.querySelector<HTMLButtonElement>(`[data-event='${event}']`)?.focus({ preventScroll: true });
        const track = CURATED_TRACKS[this.index];
        if (track !== undefined) this.callbacks.onSelect(this.choiceAt(track.seed));
      });
      group.append(button);
    }
    return group;
  }

  /** 白天还是夜里。换赛场时保留上一次的选择。 */
  private timeOfDay(): HTMLElement {
    const group = element('div', 'start-time');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Time of day');
    const buttons = (['Day', 'Night'] as const).map((name) => {
      const button = element('button', '', name);
      button.type = 'button';
      button.addEventListener('click', () => {
        const night = name === 'Night';
        if (night === this.night || this.mode !== 'focus') return;
        this.night = night;
        mark();
        this.send({ type: 'night', on: night });
        const track = CURATED_TRACKS[this.index];
        if (track !== undefined) this.callbacks.onSelect(this.choiceAt(track.seed));
      });
      return button;
    });
    const mark = (): void => buttons.forEach((button, k) => button.setAttribute('aria-pressed', String((k === 1) === this.night)));
    mark();
    group.append(...buttons);
    return group;
  }

  /** 这一场要不要安全车。和设置页里那一项是同一个。 */
  private safetyCar(): HTMLElement {
    const group = element('div', 'start-time');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Safety car');
    const buttons = ([true, false] as const).map((on) => {
      const button = element('button', '', on ? 'Safety car on' : 'Safety car off');
      button.type = 'button';
      button.addEventListener('click', () => {
        if (loadSetup().safetyCar === on || this.mode !== 'focus') return;
        saveSetup({ ...loadSetup(), safetyCar: on });
        mark();
        const track = CURATED_TRACKS[this.index];
        if (track !== undefined) this.callbacks.onSelect(this.choiceAt(track.seed));
      });
      return button;
    });
    const mark = (): void => buttons.forEach((button, k) => button.setAttribute('aria-pressed', String((k === 0) === loadSetup().safetyCar)));
    mark();
    group.append(...buttons);
    return group;
  }

  private step(delta: number): void {
    if (this.inSeason || this.inCareer || this.schooling) return;
    this.open((this.index + delta + CURATED_TRACKS.length) % CURATED_TRACKS.length);
  }

  private readonly resize = (): void => {
    const width = this.root.clientWidth || window.innerWidth;
    const height = this.root.clientHeight || window.innerHeight;
    const tall = width < height * 1.05;
    this.root.classList.toggle('is-tall', tall);
    this.garage.resize();
    this.send({ type: 'layout', x: tall || this.touring ? 0 : SHIFT_WIDE, y: tall && !this.touring ? SHIFT_TALL : 0 });
    this.send({ type: 'resize', width, height, ratio: Math.min(window.devicePixelRatio, 2) });
  };

  private readonly onKey = (event: KeyboardEvent): void => {
    if (this.title !== null || this.saves.root.open || this.settings.root.open) return;
    if (this.mode === 'garage') {
      if (!event.metaKey && !event.ctrlKey && !event.altKey && this.garage.key(event.code)) event.preventDefault();
      return;
    }
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
    const arrow = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.code];
    if (this.mode === 'browse') {
      if (arrow === undefined) return;
      if (this.inSeason) return;
      if (this.inCareer) {
        this.career.step(arrow);
        event.preventDefault();
        return;
      }
      const at = this.rows.indexOf(document.activeElement as HTMLButtonElement);
      const next = at < 0 ? (arrow > 0 ? 0 : this.rows.length - 1) : (at + arrow + this.rows.length) % this.rows.length;
      this.rows[next]?.focus({ preventScroll: true });
      event.preventDefault();
    } else if (this.mode === 'focus') {
      if (event.code === 'Escape') this.back();
      else if (event.code === 'ArrowLeft') this.step(-1);
      else if (event.code === 'ArrowRight') this.step(1);
      else return;
      event.preventDefault();
    }
  };

  private readonly onDown = (event: PointerEvent): void => {
    if (this.mode === 'garage') return;
    if (event.target instanceof Element && event.target.closest('button') !== null) return;
    this.dragging = true;
    this.dragX = event.clientX;
    this.dragY = event.clientY;
    this.root.classList.add('is-dragging');
  };

  private readonly onMove = (event: PointerEvent): void => {
    if (!this.dragging) return;
    const size = Math.max(1, this.root.clientHeight);
    this.send({ type: 'drag', x: (event.clientX - this.dragX) / size, y: (event.clientY - this.dragY) / size });
    this.dragX = event.clientX;
    this.dragY = event.clientY;
  };

  private readonly onUp = (): void => {
    if (!this.dragging) return;
    this.dragging = false;
    this.root.classList.remove('is-dragging');
    this.send({ type: 'release' });
  };
}
