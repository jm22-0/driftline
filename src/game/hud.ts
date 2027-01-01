import type { CuratedTrack } from './curatedTracks';
import { prefersReducedMotion } from '../core/reducedMotion';
import { roundTitle, type RoundSummary, type SeasonRace } from './seasonRace';
import { driverName, PLAYER } from './season';
import type { CareerRace, CareerResult } from './campaignRace';
import { formatClock } from './hudTime';

export { formatClock };
import type { LapTimes } from './lapTimes';
import { SESSION_NAME, type SessionKind } from './raceEvent';
import { HudBoard, racerName } from './hudBoard';
import { type ClusterReadings, HudCluster } from './hudCluster';
import { HudLesson } from './hudLesson';
import type { School } from './school';
import type { Coach } from './firstDrive';
import { element } from './hudDom';
import { HudFlag, HudSectors } from './hudControl';
import { HudCorner } from './hudCorner';
import { type Sky, stageTargetOf } from './rallyStages';
import { HudPace } from './hudPace';
import { writePaceNotes } from './paceNotes';
import { GlyphText, svg } from './hudGlyphs';
import type { RaceControl } from './raceControl';
import { findTurns } from './turns';
import { Minimap } from './hudMap';
import { type HudTag, HudTags } from './hudTags';
import type { PitLane } from './pitLane';
import { HUD_TUNING, PIT } from './tuning';
import type { Race } from './race';
import type { TrackLayout } from './trackLayout';
import type { Standings } from './standings';
import type { RaceSession } from './raceSession';
import { type Weather, rainOf } from './weather';

/** HUD 要显示的进站状态。用一个窄接口而不是整个 `PitStop`,HUD 不该知道状态机。 */
export interface PitStatus {
  /** 现在装的胎、下一套、要不要提示改胎。 */
  readonly tyre?: 'dry' | 'wet';
  readonly nextTyre?: 'dry' | 'wet';
  readonly offerTyre?: boolean;
  readonly phase: 'idle' | 'servicing' | 'released';
  readonly remaining: number;
  /** 停在车位里(可以开始作业)。 */
  readonly inside: boolean;
  /** 压在维修道路面上(限速区)。 */
  readonly inLane: boolean;
  /** 限速器正在切油 —— 车比限速快。 */
  readonly limited: boolean;
}

/** 小地图和排名表要的一辆车。`Vehicle` 直接满足。 */
export interface HudCar {
  readonly position: { readonly x: number; readonly z: number };
  readonly yaw: number;
  readonly groundSpeed: number;
}

/**
 * 一帧的全部读数。调用方持有一份、每帧就地改写,不要每帧新建。
 *
 * `cars` 与 `standings.rows` 同序,第 0 辆是玩家。
 */
export interface HudFrame {
  readonly car: ClusterReadings;
  readonly cars: readonly HudCar[];
  readonly race: Race | null;
  readonly standings: Standings | null;
  readonly session: RaceSession | null;
  readonly pit: PitStatus | null;
  /** 车在屏幕上的位置,给名牌用。与 `cars` 同序。 */
  readonly tags?: readonly HudTag[];
  readonly control: RaceControl | null;
  /** 现在是哪一节,和练习、排位的成绩表。 */
  readonly format?: SessionKind;
  readonly times?: LapTimes | null;
  readonly school?: School | null;
  /** 自己的车在赛道上的位置(弧长,米)。 */
  readonly arc: number;
}

/** 圈时列表留几行(含正在跑的这一圈)。 */
const LAP_ROWS = 4;

interface LapRow {
  readonly root: HTMLDivElement;
  readonly lap: HTMLSpanElement;
  readonly time: HTMLSpanElement;
}

/**
 * HUD(HANDOFF 第一百一十三节)。版式照真实赛车游戏的转播图:左上名次与排名表
 * (`HudBoard`),右上赛道图与圈时,左下本圈时间,正中下方仪表组(`HudCluster`)。
 *
 * - DOM / SVG 叠加层,不往 WebGL canvas 里排文字。
 * - **没有卡片底板。** 信息直接浮在画面上,靠阴影保证可读。
 * - 界面文字一律英文(人类定的)。
 * - 每个读数先比整数键,没变就不碰 DOM。
 */
export class Hud {
  private readonly root: HTMLDivElement;
  private readonly cluster = new HudCluster();
  private readonly board: HudBoard;
  private readonly tags = new HudTags();
  private readonly lesson = new HudLesson();

  private readonly currentTime: GlyphText;
  private readonly help: HTMLParagraphElement;
  private readonly deltaBadge: HTMLDivElement;
  private readonly lapPanel: HTMLDivElement;
  private readonly lapPanelTime: GlyphText;
  private readonly lapPanelDelta: HTMLDivElement;
  private readonly lapList: HTMLDivElement;
  private readonly lapRows: LapRow[] = [];
  /** 本场已经跑完的圈时。 */
  private readonly lapTimes: number[] = [];
  private readonly bestTimeVal: HTMLSpanElement;
  private readonly trackState: HTMLParagraphElement;
  private readonly pitBanner: HTMLDivElement;
  private readonly tyreMarker: HTMLDivElement;
  private readonly countdownEl: HTMLDivElement;
  private readonly resultsEl: HTMLDivElement;
  private readonly resultsBody: HTMLDivElement;
  private readonly resultsTitle: HTMLDivElement;
  /** 刚记下的这一站。颁奖那边也看它。 */
  summary: RoundSummary | null = null;
  /** 生涯里的一场:结算时记账。 */
  career: CareerRace | null = null;
  /** 第一圈左上角说什么;undefined 是不在第一圈。 */
  coach: Coach | null | undefined;
  /** 第一圈跑完,只有一个去处。 */
  onContinue: (() => void) | null = null;

  private readonly flag: HudFlag | null;
  private readonly sectors = new HudSectors();
  private readonly corner: HudCorner;
  private readonly pace: HudPace | null;
  private readonly map: Minimap | null;
  private readonly speedOf: (index: number) => number;
  private readonly placeOf: (index: number) => number;
  private frame: HudFrame | null = null;

  private lastShownLapTime = -1;
  private lastShownBest = -1;
  private lastShownLaps = -1;
  private seenLaps = 0;
  private lapPanelHideAt = 0;
  /** delta 的整型脏检查键(百分之一秒)。NaN = 没在显示。 */
  private lastShownDelta = Number.NaN;
  private lastPitText = '';
  private lastShownCountdown = -1;
  private countdownHideAt = 0;
  private resultsShown = false;
  /** 拉力赛段的目标时间(秒);赛道上是 null。 */
  /** 赛段多长(米),赛道上是 0。 */
  private readonly stageLength: number;
  private shownTenths = -1;
  private readonly stageTarget: number | null;
  private lastUpdateAt = 0;
  private drivenMs = 0;
  private counting = false;
  private introTick = false;
  private readonly still = prefersReducedMotion();

  constructor(
    parent: HTMLElement,
    seed: number,
    track: TrackLayout | null,
    race: Race | null,
    curated: CuratedTrack | null = null,
    /** 维修道。传进来就在小地图上标出入口,不传就只画赛道。 */
    pitLane: PitLane | null = null,
    /** 每辆车的代表色(CSS 颜色),与 `HudFrame.cars` 同序。 */
    colors: readonly string[] = [],
    /** 结算画面上的「Replay」。不给就没有这个按钮。 */
    onReplay: (() => void) | null = null,
    /** 赛季里的一站:结算时记分,再给一个去下一站的按钮。 */
    private readonly season: SeasonRace | null = null,
    /** 比赛周末里去下一节。 */
    private readonly onNext: (() => void) | null = null,
    /** 拉力赛段是哪种跑法,目标时间跟着它。 */
    sky: Sky = 'day',
  ) {
    this.stageTarget = (track?.shape?.gravel ?? 0) > 0 ? stageTargetOf(seed, sky) : null;
    this.root = element('div', this.rootClass());
    this.root.id = 'readout';
    this.board = new HudBoard(colors);
    this.speedOf = (index) => this.frame?.cars[index]?.groundSpeed ?? 0;
    this.placeOf = (index) => this.board.placeOf(index);

    // 绑定赛道 seed 到 race 实例以加载历史成绩
    if (race !== null) {
      race.setSeed(seed);
      this.seenLaps = race.laps;
    }

    // ── 右上:赛道图、圈时列表、路面与目标 ──
    const right = element('div', 'hud-right');
    const mapBox = element('div', 'hud-minimap-card');
    if (track !== null && track.samples.length > 0) {
      this.map = new Minimap(track, pitLane, colors);
      mapBox.append(this.map.element);
    } else {
      this.map = null;
      mapBox.style.display = 'none';
    }
    this.lapList = element('div', 'hud-laps');
    for (let i = 0; i < LAP_ROWS; i++) {
      const row = element('div', 'hud-lap-row');
      const lap = element('span', 'hud-lap-no');
      const time = element('span', 'hud-lap-time');
      row.append(lap, time);
      row.hidden = true;
      this.lapList.append(row);
      this.lapRows.push({ root: row, lap, time });
    }
    const records = element('div', 'hud-records');
    if (curated !== null) {
      records.append(record('TARGET', 'hud-target-val', formatLap(curated.targetLapTime)).row);
    }
    const best = record('BEST', 'hud-best-val', formatLap(race?.bestLapTime ?? 0));
    this.bestTimeVal = best.value;
    records.append(best.row);
    this.trackState = element('p', 'hud-track-state');
    records.append(this.trackState);
    right.append(mapBox, this.lapList, records);

    // ── 左下:操作提示、本圈时间、构建号 ──
    const info = element('div', 'hud-info-card');
    const clock = svg('svg', { viewBox: '-2 -2 200 20', class: 'hud-current-time' });
    this.currentTime = new GlyphText(0, 0, 16, 'start', 10);
    this.currentTime.element.setAttribute('class', 'hud-digits');
    clock.append(this.currentTime.element);
    this.currentTime.set(formatClock(0));
    this.help = element('p', 'readout-help', HUD_TUNING.controlsHelp);
    info.append(
      this.help,
      ...(track === null ? [] : [this.sectors.element]),
      clock,
      // 试玩反馈靠构建号识别版本,必须保留在左下角
      element('p', 'readout-build', __BUILD_ID__),
    );

    // ── 正中 ──
    // 分段差:过计时点时闪几秒,放在视线正前方偏上。
    const turns = track === null ? [] : findTurns(track.samples, track.spacing).turns;
    this.flag = track === null ? null : new HudFlag(turns, track.spacing, track.totalLength);
    // 赛段上听路书,不再另外提示大弯。
    const rally = (track?.shape?.gravel ?? 0) > 0;
    this.stageLength = rally ? (track?.totalLength ?? 0) : 0;
    if (rally) this.board.lapLabel.textContent = 'TO GO';
    this.pace = rally && track !== null ? new HudPace(writePaceNotes(track)) : null;
    this.corner = new HudCorner(rally ? null : track, turns);
    this.deltaBadge = element('div', 'hud-delta-badge');
    this.deltaBadge.hidden = true;
    this.lapPanel = element('div', 'hud-lap-panel');
    const panelClock = svg('svg', { viewBox: '-100 -2 200 20', class: 'hud-lap-panel-time' });
    this.lapPanelTime = new GlyphText(0, 0, 16, 'middle', 10);
    this.lapPanelTime.element.setAttribute('class', 'hud-digits');
    panelClock.append(this.lapPanelTime.element);
    this.lapPanelDelta = element('div', 'hud-lap-panel-delta');
    this.lapPanel.append(panelClock, this.lapPanelDelta);
    this.lapPanel.hidden = true;
    this.pitBanner = element('div', 'hud-pit-banner');
    this.pitBanner.hidden = true;
    this.pitBanner.onclick = () => this.onTyre?.();
    this.tyreMarker = element('div', 'hud-tyre');
    this.countdownEl = element('div', 'hud-countdown');
    this.countdownEl.hidden = true;
    this.resultsEl = element('div', 'hud-results');
    this.resultsEl.hidden = true;
    this.resultsBody = element('div', 'hud-results-body');
    this.resultsTitle = element('div', 'hud-results-title', 'RACE RESULTS');
    this.resultsEl.append(
      this.resultsTitle,
      this.resultsBody,
      element('div', 'hud-results-hint', 'Press Esc for the menu'),
    );
    if (onReplay !== null) {
      const replay = element('button', 'hud-results-replay', 'Replay');
      replay.type = 'button';
      replay.addEventListener('click', () => {
        // 不留焦点:看录像时空格是暂停,别又点一次。
        replay.blur();
        onReplay();
      });
      this.resultsEl.append(replay);
    }

    this.root.append(
      this.tags.element,
      this.board.head,
      this.board.list,
      right,
      info,
      this.cluster.element,
      this.corner.element,
      this.lesson.root,
      ...(this.pace === null ? [] : [this.pace.element]),
      ...(this.flag === null ? [] : [this.flag.element]),
      this.deltaBadge,
      this.lapPanel,
      this.pitBanner,
      this.tyreMarker,
      this.countdownEl,
      this.resultsEl,
    );
    parent.append(this.root);
    this.updateLapList(0);
  }

  private trackShown = NaN;

  /**
   * 每帧都能调,变了才写。`raining`:这会儿下不下;不给就按湿度猜。
   *
   * 显示的是路温不是气温:真实转播里念的也是路温,因为抓地挂在它上面(见 `weather.ts`)。
   */
  setTrackState(weather: Weather, raining = rainOf(weather.damp) > 0): void {
    const state = (Math.round(weather.trackTempC) * 2 + (raining ? 1 : 0)) * 2 + (weather.damp > 0.02 ? 1 : 0);
    if (state === this.trackShown) return;
    this.trackShown = state;
    const temp = `TRACK ${Math.round(weather.trackTempC)}°C`;
    this.trackState.textContent = raining || weather.damp > 0.02 ? `${temp} · ${raining ? 'RAIN' : 'DAMP'}` : temp;
    this.trackState.className = raining || weather.damp > 0.02 ? 'hud-track-state is-damp' : 'hud-track-state';
  }

  update(frame: HudFrame): void {
    this.frame = frame;
    this.cluster.update(frame.car, frame.pit);
    this.fadeHint(frame.car.speed);
    if (frame.pit !== null) {
      this.updatePit(frame.pit);
    }
    this.showFormat(frame.format ?? 'race');
    if (this.coach === undefined) this.lesson.update(frame.school ?? null);
    else this.lesson.say(this.coach);
    if (frame.race !== null) {
      const total = frame.session?.totalLaps ?? 0;
      this.updateTiming(frame.race, Number.isFinite(total) ? total : 0);
    }
    const racing = frame.session === null || frame.session.phase === 'running';
    this.pace?.update(frame.arc, racing);
    if (this.stageLength > 0) this.showDistance(frame.arc, (frame.race?.laps ?? 0) > 0);
    this.corner.update(frame.arc, frame.car.speed, racing && frame.pit?.inLane !== true);
    if (frame.control !== null) {
      this.flag?.update(frame.control);
      this.sectors.update(frame.control);
      this.map?.showTrouble(frame.control.trouble);
    }
    if (this.format !== 'race' && frame.times != null) this.board.updateTimed(frame.times);
    else this.board.update(frame.standings, this.speedOf);
    if (frame.tags !== undefined) {
      this.tags.update(frame.tags, this.placeOf);
    }
    if (frame.session !== null) {
      this.updateRaceSession(frame.session);
    }
    this.map?.update(frame.cars);
    if (this.lapPanelHideAt > 0 && Date.now() > this.lapPanelHideAt) {
      this.lapPanelHideAt = 0;
      this.lapPanel.hidden = true;
    }
  }

  private format: SessionKind = 'race';

  /** 换了一节:圈数那格上写着现在是哪一节。 */
  private showFormat(format: SessionKind): void {
    if (format === this.format) return;
    this.format = format;
    this.board.lapLabel.textContent = format === 'race' ? 'LAP' : SESSION_NAME[format].toUpperCase();
    this.help.textContent = format === 'practice' ? 'Drive as long as you like. When you are ready, press Esc and start qualifying.' : HUD_TUNING.controlsHelp;
    this.help.className = 'readout-help';
    this.drivenMs = 0;
    this.lastShownLaps = -1;
    this.seenLaps = 0;
    this.lapTimes.length = 0;
    this.lapPanel.hidden = true;
  }

  private rootClass(): string {
    return `hud-root intro-${this.introTick ? 'b' : 'a'}${this.still ? ' is-still' : ''}`;
  }

  /** 点了换胎那条提示:平板上没有 T 键。 */
  onTyre: (() => void) | null = null;

  /** 按键提示只在刚上手时有用。按实际开动的时间算,停在发车线上不计。 */
  private fadeHint(speed: number): void {
    const now = Date.now();
    const elapsed = Math.min(100, now - this.lastUpdateAt);
    this.lastUpdateAt = now;
    const limit = HUD_TUNING.hintFadeSeconds * 1000;
    if (this.format !== 'practice' && this.drivenMs < limit && speed > 1) {
      this.drivenMs += elapsed;
      if (this.drivenMs >= limit) {
        this.help.className = 'readout-help is-faded';
      }
    }
  }

  /**
   * 「限速」必须在「停车」**之前**判:进了维修道但还没减到限速的时候,玩家要看到的
   * 是"你太快了",不是"可以停了"。
   */
  private updatePit(pit: PitStatus): void {
    const next = pit.offerTyre === true && pit.phase !== 'servicing' ? (pit.nextTyre === 'wet' ? 'NEXT WET [T]' : 'NEXT DRY [T]') : '';
    const marker = pit.tyre === 'wet' ? 'WET' : 'DRY';
    if (marker !== this.tyreMarker.textContent) this.tyreMarker.textContent = marker;
    const status =
      pit.phase === 'servicing'
        ? `SERVICING ${Math.ceil(pit.remaining)}s`
        : pit.limited
          ? `PIT LIMIT ${Math.round(PIT.speedLimit * 3.6)}`
          : pit.inside && pit.phase === 'idle'
            ? 'STOP FOR SERVICE'
            : pit.inLane
              ? 'PIT LANE'
              : '';
    const text = next === '' ? status : status === '' ? `PIT ${next}` : `${status} · ${next}`;
    if (text !== this.lastPitText) {
      this.lastPitText = text;
      this.pitBanner.textContent = text;
      this.pitBanner.hidden = text === '';
      this.pitBanner.className =
        pit.phase === 'servicing' ? 'hud-pit-banner is-working' : next === '' ? 'hud-pit-banner' : 'hud-pit-banner is-choice';
    }
  }

  /** 赛段上没有圈数,显示离终点还有多远。 */
  private showDistance(arc: number, finished: boolean): void {
    const done = arc / this.stageLength;
    // 发车位在起点线后面一点,弧长还在上一圈的末尾。
    const left = finished ? 0 : done > 0.98 ? this.stageLength : this.stageLength - arc;
    const tenths = Math.ceil(left / 100);
    if (tenths === this.shownTenths) return;
    this.shownTenths = tenths;
    this.board.lapBadge.textContent = `${(tenths / 10).toFixed(1)} KM`;
  }

  private updateTiming(race: Race, total: number): void {
    // 冲线之后圈数停在总圈数上,不要显示 "4/3";减速圈也不记进列表。
    const done = total > 0 ? Math.min(race.laps, total) : race.laps;
    const lap = total > 0 ? Math.min(done + 1, total) : done + 1;
    // 键里要有跑完的圈数:最后一圈冲线时显示的还是 3/3。
    const lapKey = (done * 100 + total) * 2 + (race.outLap ? 1 : 0);
    if (lapKey !== this.lastShownLaps) {
      this.lastShownLaps = lapKey;
      if (this.stageLength === 0) this.board.lapBadge.textContent = race.outLap ? 'OUT' : total > 0 ? `${lap}/${total}` : String(lap);
      if (done < this.seenLaps) {
        // 重开了一场,或者倒带倒过了线。
        this.seenLaps = done;
        this.lapTimes.length = Math.min(this.lapTimes.length, done);
        this.lapPanel.hidden = true;
        this.lapPanelHideAt = 0;
      } else if (done > this.seenLaps) {
        this.seenLaps = done;
        this.lapTimes.push(race.lastLapTime);
        // 结算面板已经在正中了,不再盖一块上去。
        if (!this.resultsShown) this.showLapPanel(race);
      }
      this.updateLapList(total);
    }

    const now = Math.floor(race.lapTime * 1000);
    if (now !== this.lastShownLapTime) {
      this.lastShownLapTime = now;
      this.currentTime.set(formatClock(race.lapTime));
    }
    const best = Math.floor(race.bestLapTime * 1000);
    if (best !== this.lastShownBest) {
      this.lastShownBest = best;
      this.bestTimeVal.textContent = formatLap(race.bestLapTime);
    }
    // 过线的那个差值归圈时面板,不重复挂两块(面板收起后它还在计时,也不能再冒出来)。
    const atLine = race.deltaCheckpoint === 0 && this.seenLaps > 0;
    if (race.delta !== null && race.deltaTimer > 0 && !atLine) {
      const key = Math.round(race.delta * 100);
      if (key !== this.lastShownDelta) {
        this.lastShownDelta = key;
        this.deltaBadge.textContent = formatDelta(race.delta);
        this.deltaBadge.className = `hud-delta-badge ${
          key === 0 ? 'hud-delta-equal' : key < 0 ? 'hud-delta-ahead' : 'hud-delta-behind'
        }`;
        this.deltaBadge.hidden = false;
      }
    } else if (!Number.isNaN(this.lastShownDelta)) {
      this.lastShownDelta = Number.NaN;
      this.deltaBadge.hidden = true;
    }
  }

  private showLapPanel(race: Race): void {
    this.lapPanelTime.set(formatClock(race.lastLapTime));
    const delta = race.delta;
    const parts: string[] = [];
    if (race.isNewBestLap) {
      parts.push('NEW BEST');
    }
    if (delta !== null) {
      parts.push(formatDelta(delta));
    }
    this.lapPanelDelta.textContent = parts.join('  ');
    this.lapPanelDelta.hidden = parts.length === 0;
    this.lapPanelDelta.className = `hud-lap-panel-delta ${
      race.isNewBestLap ? 'is-best' : (delta ?? 0) > 0 ? 'is-behind' : 'is-ahead'
    }`;
    this.lapPanel.hidden = false;
    this.lapPanelHideAt = Date.now() + HUD_TUNING.lapPanelMs;
  }

  /** 跑完的最近几圈,加上正在跑的这一圈;本场最快的那一行高亮。 */
  private updateLapList(total: number): void {
    const done = this.lapTimes.length;
    const running = total === 0 || this.seenLaps < total;
    const count = done + (running ? 1 : 0);
    const first = Math.max(0, count - LAP_ROWS);
    let best = Infinity;
    for (const time of this.lapTimes) {
      best = Math.min(best, time);
    }
    for (let i = 0; i < LAP_ROWS; i++) {
      const row = this.lapRows[i] as LapRow;
      const index = first + i;
      const shown = index < count;
      row.root.hidden = !shown;
      if (!shown) {
        continue;
      }
      const time = this.lapTimes[index] ?? 0;
      row.lap.textContent = String(index < done ? this.seenLaps - done + index + 1 : this.seenLaps + 1);
      row.time.textContent = formatLap(time);
      row.root.className = time === best ? 'hud-lap-row is-best' : 'hud-lap-row';
    }
  }

  private updateRaceSession(session: RaceSession): void {
    // 新一场开始时 HUD 重新滑进来一次。
    if (session.phase === 'countdown' && !this.counting) {
      this.introTick = !this.introTick;
      this.root.className = this.rootClass();
    }
    this.counting = session.phase === 'countdown';
    // 计时的几节没有倒计时,上一场留下的「GO」也不该亮。
    if (session.open && session.phase === 'running') this.lastShownCountdown = 0;

    // 倒计时:剩余秒数向上取整,最后显示 GO。
    if (session.phase === 'countdown') {
      // 上一场「GO」还没到点就重开的话,别让它把新的读数收掉。
      this.countdownHideAt = 0;
      const shown = Math.ceil(session.countdown);
      if (shown !== this.lastShownCountdown) {
        this.lastShownCountdown = shown;
        this.countdownEl.hidden = false;
        this.countdownEl.textContent = String(Math.max(1, shown));
      }
    } else if (session.phase === 'formation') {
      this.lastShownCountdown = 0;
      if (!this.countdownEl.hidden) this.countdownEl.hidden = true;
    } else if (this.lastShownCountdown !== 0) {
      this.lastShownCountdown = 0;
      this.countdownEl.textContent = 'GO';
      this.countdownEl.hidden = false;
      this.countdownHideAt = Date.now() + 700;
    }
    if (this.countdownHideAt > 0 && Date.now() > this.countdownHideAt) {
      this.countdownHideAt = 0;
      this.countdownEl.hidden = true;
    }

    // 结算面板:只在 finished 那一刻建一次,之后不再动 DOM。
    if (session.phase === 'finished' && !this.resultsShown) {
      this.resultsShown = true;
      this.resultsEl.hidden = false;
      // 两块都在画面中央。
      this.lapPanel.hidden = true;
      const winner = session.results[0]?.time ?? 0;
      this.summary = session.open ? null : (this.season?.record(session.results) ?? null);
      this.resultsTitle.textContent = session.open ? 'QUALIFYING RESULTS' : 'RACE RESULTS';
      if (this.summary !== null) this.resultsTitle.textContent = roundTitle(this.summary.round);
      if (this.stageTarget !== null) this.resultsTitle.textContent = winner > 0 && winner <= this.stageTarget ? 'TARGET BEATEN' : 'STAGE COMPLETE';
      const settled = session.open ? null : (this.career?.settle(session.results) ?? null);
      if (settled !== null) this.resultsTitle.textContent = settled.title;
      for (const [i, result] of session.results.entries()) {
        const row = element(
          'div',
          result.id === 'player' ? 'hud-results-row is-player' : 'hud-results-row',
        );
        // time 为 0 = 没冲线就被强制结算(见 raceSession.ts 的 finish())。
        const time = result.time > 0 ? formatLap(result.time) : session.open ? 'No time' : 'DNF';
        const gap =
          result.time > 0 && this.stageTarget !== null
            ? `${result.time > this.stageTarget ? '+' : '−'}${Math.abs(result.time - this.stageTarget).toFixed(3)} to target`
            : result.time > 0 && result.position > 1 ? `+${(result.time - winner).toFixed(3)}` : '';
        row.append(
          element('span', 'hud-results-pos', String(result.position)),
          element('span', 'hud-results-who', racerName(result.id)),
          element('span', 'hud-results-time', time),
          element('span', 'hud-results-gap', this.summary === null ? gap : `+${this.summary.gained[i] ?? 0} pts`),
        );
        this.resultsBody.append(row);
      }
      if (this.summary !== null) this.offerTable(this.summary);
      if (settled !== null) this.showPurse(settled);
      if (this.onContinue !== null) {
        const button = element('button', 'hud-results-replay is-main', 'Continue');
        button.type = 'button';
        button.addEventListener('click', () => this.onContinue?.());
        this.resultsBody.append(button);
      }
      if (session.open && this.onNext !== null) {
        const button = element('button', 'hud-results-replay is-main', 'Go to the grid');
        button.type = 'button';
        button.addEventListener('click', () => this.onNext?.());
        this.resultsBody.append(button);
      }
    } else if (session.phase !== 'finished' && this.resultsShown) {
      this.resultsShown = false;
      this.resultsEl.hidden = true;
      this.resultsBody.replaceChildren();
      this.summary = null;
    }
  }

  /** 生涯:过没过关、挣了多少、接下来去哪。 */
  private showPurse({ verdict, earned, balance, next }: CareerResult): void {
    const box = element('div', 'hud-results-purse');
    box.append(element('p', 'hud-results-verdict', verdict));
    for (const [what, sum] of earned) box.append(element('span', '', what), element('span', 'hud-results-sum', sum));
    box.append(element('span', '', 'Balance'), element('span', 'hud-results-sum is-total', balance));
    const button = element('button', 'hud-results-replay is-main', next);
    button.type = 'button';
    button.addEventListener('click', () => this.career?.next());
    this.resultsBody.append(box, button);
  }

  /** 赛季:先看这一站的名次,按一下换成总积分,再按去下一站。 */
  private offerTable(summary: RoundSummary): void {
    const button = element('button', 'hud-results-replay is-main', 'Championship standings');
    button.type = 'button';
    button.addEventListener('click', () => {
      if (button.dataset['next'] === '1') this.season?.next();
      else this.showTable(summary);
    });
    this.resultsBody.append(button);
    this.tableButton = button;
  }

  private tableButton: HTMLButtonElement | null = null;

  /** 结算面板换成车手总积分。 */
  showTable(summary: RoundSummary): void {
    const button = this.tableButton;
    if (button === null || button.dataset['next'] === '1') return;
    const champion = summary.table[0]?.driver;
    this.resultsTitle.textContent = !summary.over ? 'DRIVER STANDINGS' : champion === PLAYER ? 'YOU ARE THE CHAMPION' : 'FINAL STANDINGS';
    const top = summary.table[0]?.points ?? 0;
    button.dataset['next'] = '1';
    button.textContent = summary.over ? 'Finish the season' : `Go to round ${summary.round + 1}`;
    this.resultsBody.replaceChildren(
      ...summary.table.map(({ driver, points, before }, i) => {
        const row = element('div', driver === PLAYER ? 'hud-results-row is-player' : 'hud-results-row');
        const moved = before - (i + 1);
        row.append(
          element('span', 'hud-results-pos', String(i + 1)),
          element('span', 'hud-results-who', driverName(driver)),
          element('span', 'hud-results-time', `${points} pts`),
          element('span', 'hud-results-gap', moved > 0 ? `▲ ${moved}` : moved < 0 ? `▼ ${-moved}` : i > 0 ? `−${top - points}` : ''),
        );
        return row;
      }),
      button,
    );
  }

  dispose(): void {
    this.root.remove();
  }
}

function record(
  name: string,
  className: string,
  text: string,
): { row: HTMLDivElement; value: HTMLSpanElement } {
  const row = element('div', 'hud-record-row');
  const value = element('span', `hud-record-val ${className}`, text);
  row.append(element('span', 'hud-record-label', name), value);
  return { row, value };
}

/** 一个成绩:M'SS.mmm,还没有成绩时是横线。 */
export function formatLap(seconds: number): string {
  return seconds > 0 && Number.isFinite(seconds) ? formatClock(seconds) : "-'--.---";
}

/** 分段 Delta 格式化为 ±S.hh */
export function formatDelta(delta: number): string {
  const key = Math.round(delta * 100);
  const sign = key > 0 ? '+' : key < 0 ? '−' : '±';
  return `${sign}${(Math.abs(key) / 100).toFixed(2)}`;
}
