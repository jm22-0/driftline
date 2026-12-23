import type { CuratedTrack } from './curatedTracks';
import { type ClusterReadings, HudCluster } from './hudCluster';
import { GlyphText, svg } from './hudGlyphs';
import type { PitLane } from './pitLane';
import { HUD_TUNING, MINIMAP_TUNING, PIT, RIVAL_NAMES } from './tuning';
import type { Race } from './race';
import type { TrackLayout, TrackSample } from './trackLayout';
import type { StandingRow, Standings } from './standings';
import type { RaceSession } from './raceSession';
import type { Weather } from './weather';

/** HUD 要显示的进站状态。用一个窄接口而不是整个 `PitStop`,HUD 不该知道状态机。 */
export interface PitStatus {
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
}

/** 排名表的一行。 */
interface BoardRow {
  readonly root: HTMLDivElement;
  readonly position: HTMLSpanElement;
  readonly name: HTMLSpanElement;
  readonly swatch: HTMLSpanElement;
  readonly gap: HTMLSpanElement;
  id: string;
  gapKey: number;
}

/** 时间差隔多少帧刷新一次:每帧都跳的小数没人读得清。 */
const GAP_INTERVAL = 15;

/**
 * HUD(HANDOFF 第一百一十三节)。版式参照真实赛车游戏的转播图:左上名次与排名表,
 * 右上赛道图,左下圈时,正中下方仪表组(`HudCluster`)。
 *
 * - DOM / SVG 叠加层,不往 WebGL canvas 里排文字。
 * - **没有卡片底板。** 信息直接浮在画面上,靠阴影保证可读。
 * - 界面文字一律英文(人类定的)。
 * - 每个读数先比整数键,没变就不碰 DOM。
 */
export class Hud {
  private readonly root: HTMLDivElement;
  private readonly cluster = new HudCluster();

  private readonly raceBox: HTMLDivElement;
  private readonly posBadge: HTMLDivElement;
  private readonly posInfo: HTMLDivElement;
  private readonly posTotal: HTMLSpanElement;
  private readonly lapBadge: HTMLSpanElement;
  private readonly board: HTMLDivElement;
  private readonly rows: BoardRow[] = [];
  private readonly colors: readonly string[];

  private readonly currentTime: GlyphText;
  private readonly deltaBadge: HTMLDivElement;
  private readonly bestTimeVal: HTMLSpanElement;
  private readonly lastTimeVal: HTMLSpanElement;
  private readonly trackState: HTMLParagraphElement;
  private readonly pitBanner: HTMLDivElement;
  private readonly countdownEl: HTMLDivElement;
  private readonly resultsEl: HTMLDivElement;
  private readonly resultsBody: HTMLDivElement;

  private readonly map: Minimap | null;

  private lastShownLapTime = -1;
  private lastShownBest = -1;
  private lastShownLast = -1;
  private lastShownLaps = -1;
  /** delta 的整型脏检查键(百分之一秒)。NaN = 没在显示。 */
  private lastShownDelta = Number.NaN;
  private lastShownPosKey = -1;
  private lastPitText = '';
  private lastShownCountdown = -1;
  private countdownHideAt = 0;
  private resultsShown = false;
  private frames = 0;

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
  ) {
    this.colors = colors;
    this.root = element('div', 'hud-root');
    this.root.id = 'readout';

    // 绑定赛道 seed 到 race 实例以加载历史成绩
    if (race !== null) {
      race.setSeed(seed);
    }

    // ── 左上:名次、圈数、排名表 ──
    this.raceBox = element('div', 'hud-race');
    this.posBadge = element('div', 'hud-pos-badge', '1');
    const posInfo = element('div', 'hud-stat');
    this.posTotal = element('span', 'hud-stat-value hud-pos-total', '/ 1');
    posInfo.append(element('span', 'hud-stat-label', 'POSITION'), this.posTotal);
    const lapInfo = element('div', 'hud-stat');
    this.lapBadge = element('span', 'hud-stat-value hud-lap-badge', '1');
    lapInfo.append(element('span', 'hud-stat-label', 'LAP'), this.lapBadge);
    this.board = element('div', 'hud-board');
    // 没有对手车(flat 场地)时名次整个隐藏,不占位。
    this.posBadge.hidden = true;
    posInfo.hidden = true;
    this.posInfo = posInfo;
    this.raceBox.append(this.posBadge, posInfo, lapInfo);

    // ── 右上:赛道图、路面、圈速记录 ──
    const right = element('div', 'hud-right');
    const mapBox = element('div', 'hud-minimap-card');
    if (track !== null && track.samples.length > 0) {
      this.map = new Minimap(track.samples, pitLane, colors);
      mapBox.append(this.map.element);
    } else {
      this.map = null;
      mapBox.style.display = 'none';
    }
    this.trackState = element('p', 'hud-track-state');
    const records = element('div', 'hud-records');
    if (curated !== null) {
      records.append(record('TARGET', 'hud-target-val', formatLap(curated.targetLapTime)).row);
    }
    const best = record('BEST', 'hud-best-val', formatLap(race?.bestLapTime ?? 0));
    const last = record('LAST', 'hud-last-val', formatLap(race?.lastLapTime ?? 0));
    this.bestTimeVal = best.value;
    this.lastTimeVal = last.value;
    records.append(best.row, last.row);
    right.append(mapBox, this.trackState, records);

    // ── 左下:本圈时间、操作提示、构建号 ──
    const info = element('div', 'hud-info-card');
    const clock = svg('svg', { viewBox: '-2 -4 236 26', class: 'hud-current-time' });
    this.currentTime = new GlyphText(0, 0, 16, 'start', 10);
    this.currentTime.element.setAttribute('class', 'hud-digits');
    clock.append(this.currentTime.element);
    this.currentTime.set(formatClock(0));
    info.append(
      clock,
      element('p', 'readout-help', HUD_TUNING.controlsHelp),
      // 试玩反馈靠构建号识别版本,必须保留在左下角
      element('p', 'readout-build', __BUILD_ID__),
    );

    // ── 正中 ──
    // 分段差:过计时点时闪几秒,放在视线正前方偏上。
    this.deltaBadge = element('div', 'hud-delta-badge');
    this.deltaBadge.hidden = true;
    this.pitBanner = element('div', 'hud-pit-banner');
    this.pitBanner.hidden = true;
    this.countdownEl = element('div', 'hud-countdown');
    this.countdownEl.hidden = true;
    this.resultsEl = element('div', 'hud-results');
    this.resultsEl.hidden = true;
    this.resultsBody = element('div', 'hud-results-body');
    this.resultsEl.append(
      element('div', 'hud-results-title', 'RACE RESULTS'),
      this.resultsBody,
      element('div', 'hud-results-hint', 'Press Esc for the menu'),
    );

    this.root.append(
      this.raceBox,
      this.board,
      right,
      info,
      this.cluster.element,
      this.deltaBadge,
      this.pitBanner,
      this.countdownEl,
      this.resultsEl,
    );
    parent.append(this.root);
  }

  /**
   * 写一次路面状态。**不在每帧路径上** —— 它一局之内不变,由 `main.ts` 在开局调一次。
   *
   * 显示的是路温不是气温:真实转播里念的也是路温,因为抓地挂在它上面(见 `weather.ts`)。
   */
  setTrackState(weather: Weather): void {
    const temp = `TRACK ${Math.round(weather.trackTempC)}°C`;
    this.trackState.textContent = weather.damp > 0 ? `${temp} · DAMP` : temp;
    this.trackState.className = weather.damp > 0 ? 'hud-track-state is-damp' : 'hud-track-state';
  }

  update(frame: HudFrame): void {
    this.cluster.update(frame.car);
    if (frame.pit !== null) {
      this.updatePit(frame.pit);
    }
    if (frame.race !== null) {
      this.updateTiming(frame.race, frame.session?.totalLaps ?? 0);
    }
    this.updateStandings(frame);
    if (frame.session !== null) {
      this.updateRaceSession(frame.session);
    }
    this.map?.update(frame.cars);
    this.frames++;
  }

  /**
   * 「限速」必须在「停车」**之前**判:进了维修道但还没减到限速的时候,玩家要看到的
   * 是"你太快了",不是"可以停了"。
   */
  private updatePit(pit: PitStatus): void {
    const text =
      pit.phase === 'servicing'
        ? `SERVICING ${Math.ceil(pit.remaining)}s`
        : pit.limited
          ? `PIT LIMIT ${Math.round(PIT.speedLimit * 3.6)}`
          : pit.inside && pit.phase === 'idle'
            ? 'STOP FOR SERVICE'
            : pit.inLane
              ? 'PIT LANE'
              : '';
    if (text !== this.lastPitText) {
      this.lastPitText = text;
      this.pitBanner.textContent = text;
      this.pitBanner.hidden = text === '';
      this.pitBanner.className =
        pit.phase === 'servicing' ? 'hud-pit-banner is-working' : 'hud-pit-banner';
    }
  }

  private updateTiming(race: Race, total: number): void {
    // 冲线之后圈数停在总圈数上,不要显示 "4/3"。
    const raw = race.laps + 1;
    const lap = total > 0 ? Math.min(raw, total) : raw;
    const lapKey = lap * 100 + total;
    if (lapKey !== this.lastShownLaps) {
      this.lastShownLaps = lapKey;
      this.lapBadge.textContent = total > 0 ? `${lap}/${total}` : String(lap);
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
    const last = Math.floor(race.lastLapTime * 1000);
    if (last !== this.lastShownLast) {
      this.lastShownLast = last;
      this.lastTimeVal.textContent = formatLap(race.lastLapTime);
    }

    if (race.delta !== null && race.deltaTimer > 0) {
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

  private updateStandings(frame: HudFrame): void {
    const standings = frame.standings;
    const size = standings?.rows.length ?? 0;
    const player = standings?.rows[0];
    if (standings === null || player === undefined || size < 2) {
      if (!this.posBadge.hidden) {
        this.posBadge.hidden = true;
        this.posInfo.hidden = true;
        this.board.hidden = true;
      }
      return;
    }

    const posKey = player.position * 100 + size;
    if (posKey !== this.lastShownPosKey) {
      this.lastShownPosKey = posKey;
      this.posBadge.hidden = false;
      this.posInfo.hidden = false;
      this.board.hidden = false;
      this.posBadge.textContent = String(player.position);
      this.posBadge.className =
        player.position === 1 ? 'hud-pos-badge hud-pos-lead' : 'hud-pos-badge';
      this.posTotal.textContent = `/ ${size}`;
    }

    const refresh = this.frames % GAP_INTERVAL === 0;
    for (let i = 0; i < standings.order.length; i++) {
      const row = standings.order[i];
      if (row === undefined) {
        continue;
      }
      const shown = this.boardRow(i);
      const moved = row.id !== shown.id;
      if (moved) {
        shown.id = row.id;
        const index = racerIndex(row.id);
        shown.name.textContent = racerName(row.id);
        shown.swatch.style.background = this.colors[index] ?? 'transparent';
        shown.root.className = index === 0 ? 'hud-board-row is-player' : 'hud-board-row';
      }
      if (moved || refresh) {
        const speed = frame.cars[racerIndex(row.id)]?.groundSpeed ?? 0;
        const gap = i === 0 ? 0 : gapSeconds(row, speed);
        const key = Math.round(gap * 10);
        if (key !== shown.gapKey) {
          shown.gapKey = key;
          shown.gap.textContent = i === 0 ? '' : `+${(key / 10).toFixed(1)}`;
        }
      }
    }
  }

  /** 第 `index` 名那一行,没有就建。 */
  private boardRow(index: number): BoardRow {
    const existing = this.rows[index];
    if (existing !== undefined) {
      return existing;
    }
    const row: BoardRow = {
      root: element('div', 'hud-board-row'),
      position: element('span', 'hud-board-pos', String(index + 1)),
      swatch: element('span', 'hud-board-swatch'),
      name: element('span', 'hud-board-name'),
      gap: element('span', 'hud-board-gap'),
      id: '',
      gapKey: Number.NaN,
    };
    row.root.append(row.position, row.swatch, row.name, row.gap);
    this.board.append(row.root);
    this.rows[index] = row;
    return row;
  }

  private updateRaceSession(session: RaceSession): void {
    // 倒计时:剩余秒数向上取整,最后显示 GO。
    if (session.phase === 'countdown') {
      const shown = Math.ceil(session.countdown);
      if (shown !== this.lastShownCountdown) {
        this.lastShownCountdown = shown;
        this.countdownEl.hidden = false;
        this.countdownEl.textContent = String(Math.max(1, shown));
      }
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
      const winner = session.results[0]?.time ?? 0;
      for (const result of session.results) {
        const row = element(
          'div',
          result.id === 'player' ? 'hud-results-row is-player' : 'hud-results-row',
        );
        // time 为 0 = 没冲线就被强制结算(见 raceSession.ts 的 finish())。
        const time = result.time > 0 ? formatLap(result.time) : 'DNF';
        const gap =
          result.time > 0 && result.position > 1 ? `+${(result.time - winner).toFixed(3)}` : '';
        row.append(
          element('span', 'hud-results-pos', String(result.position)),
          element('span', 'hud-results-who', racerName(result.id)),
          element('span', 'hud-results-time', time),
          element('span', 'hud-results-gap', gap),
        );
        this.resultsBody.append(row);
      }
    } else if (session.phase !== 'finished' && this.resultsShown) {
      this.resultsShown = false;
      this.resultsEl.hidden = true;
      this.resultsBody.replaceChildren();
    }
  }

  dispose(): void {
    this.root.remove();
  }
}

/** `player` → 0,`rival0` → 1 ……,与 `HudFrame.cars` 同序。 */
function racerIndex(id: string): number {
  return id === 'player' ? 0 : Number(id.replace('rival', '')) + 1;
}

export function racerName(id: string): string {
  const index = racerIndex(id);
  return index === 0 ? 'YOU' : (RIVAL_NAMES[index - 1] ?? `RIVAL ${index}`);
}

/**
 * 落后第一名多少秒:距离除以自己的车速。慢下来时有下限 —— 停着的车按这个算法落后无穷久。
 */
function gapSeconds(row: StandingRow, speed: number): number {
  return Math.min(99.9, row.gapToLeader / Math.max(HUD_TUNING.gapMinSpeed, speed));
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text = '',
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== '') {
    node.textContent = text;
  }
  return node;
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

/** 正在走的圈时:M'SS.mmm。 */
export function formatClock(seconds: number): string {
  const total = Math.floor(Math.max(0, seconds) * 1000 + 1e-6);
  const minutes = Math.floor(total / 60000);
  const rest = total % 60000;
  const whole = String(Math.floor(rest / 1000)).padStart(2, '0');
  return `${minutes}'${whole}.${String(rest % 1000).padStart(3, '0')}`;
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

/** 右上角的赛道图:一条细白线,每辆车一个点,玩家是箭头。 */
class Minimap {
  readonly element: SVGSVGElement;
  private readonly markers: SVGElement[] = [];
  private readonly shownX: number[] = [];
  private readonly shownZ: number[] = [];
  private shownYaw = Number.NaN;
  private readonly centerX: number;
  private readonly centerZ: number;
  private readonly scale: number;

  constructor(samples: readonly TrackSample[], pit: PitLane | null, colors: readonly string[]) {
    const M = MINIMAP_TUNING;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const s of samples) {
      minX = Math.min(minX, s.x);
      maxX = Math.max(maxX, s.x);
      minZ = Math.min(minZ, s.z);
      maxZ = Math.max(maxZ, s.z);
    }
    this.centerX = (minX + maxX) / 2;
    this.centerZ = (minZ + maxZ) / 2;
    const span = Math.max(maxX - minX, maxZ - minZ, 1);
    this.scale = (M.viewBoxSize * (1 - M.paddingRatio * 2)) / span;

    let d = '';
    for (const s of samples) {
      d += `${d === '' ? 'M' : 'L'}${this.u(s.x).toFixed(1)},${this.v(s.z).toFixed(1)}`;
    }
    d += 'Z';

    this.element = svg('svg', {
      viewBox: `0 0 ${M.viewBoxSize} ${M.viewBoxSize}`,
      class: 'hud-minimap-svg',
    });
    const line = (className: string, color: string, width: number): SVGPathElement =>
      svg('path', {
        d,
        class: className,
        fill: 'none',
        stroke: color,
        'stroke-width': String(width),
        'stroke-linejoin': 'round',
      });
    this.element.append(
      line('hud-map-path-bg', M.trackBgColor, M.trackBgWidth),
      line('hud-map-path-line', M.trackLineColor, M.trackLineWidth),
    );

    /*
     * 维修道入口标一个点,不画岔路:比例尺约 0.18 单位/米,维修道离中心线只有 2.6~4.7
     * 个单位,画出来整个压在赛道的线里面。玩家真正需要的只有一条:入口在哪儿。
     */
    const entry = pit === null ? undefined : samples[pit.entryRow % samples.length];
    const pitMark = svg('circle', { class: 'hud-map-pit-entry' });
    if (entry !== undefined) {
      pitMark.setAttribute('cx', this.u(entry.x).toFixed(1));
      pitMark.setAttribute('cy', this.v(entry.z).toFixed(1));
      pitMark.setAttribute('r', String(M.pitEntryRadius));
      pitMark.setAttribute('fill', M.pitEntryColor);
    }
    this.element.append(pitMark);
    if (entry !== undefined) {
      // 光一个色点会被认成一辆车。
      const letter = svg('text', {
        class: 'hud-map-pit-letter',
        x: this.u(entry.x).toFixed(1),
        y: (this.v(entry.z) + 3.4).toFixed(1),
        'text-anchor': 'middle',
      });
      letter.textContent = 'P';
      this.element.append(letter);
    }

    // 起跑线:横切赛道的一短划。
    const start = samples[0];
    if (start !== undefined) {
      const x = this.u(start.x);
      const y = this.v(start.z);
      const nx = -start.tangentZ * M.startLineLength;
      const ny = start.tangentX * M.startLineLength;
      this.element.append(
        svg('path', {
          class: 'hud-map-start-node',
          cx: x.toFixed(1),
          cy: y.toFixed(1),
          d: `M${(x - nx).toFixed(1)},${(y - ny).toFixed(1)} L${(x + nx).toFixed(1)},${(y + ny).toFixed(1)}`,
          stroke: M.startLineColor,
          'stroke-width': '3',
        }),
      );
    }

    // 对手先画、玩家最后画,重叠时自己的箭头永远在最上面。
    for (let i = colors.length - 1; i >= 1; i--) {
      const dot = svg('circle', {
        class: 'hud-map-rival',
        r: String(M.rivalDotRadius),
        fill: colors[i] ?? M.playerColor,
      });
      this.markers[i] = dot;
      this.element.append(dot);
    }
    const player = svg('path', {
      class: 'hud-map-player',
      // 朝向前方是 SVG 的 −Y。
      d: 'M0,-10 L7,7 L0,3.5 L-7,7 Z',
      fill: M.playerColor,
    });
    this.markers[0] = player;
    this.element.append(player);
  }

  update(cars: readonly HudCar[]): void {
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      const marker = this.markers[i];
      if (car === undefined || marker === undefined) {
        continue;
      }
      const dx = car.position.x - (this.shownX[i] ?? Infinity);
      const dz = car.position.z - (this.shownZ[i] ?? Infinity);
      const turned = i === 0 && !(Math.abs(car.yaw - this.shownYaw) < 0.03);
      // 挪了不到半米在图上不到十分之一个单位,看不出来。
      if (dx * dx + dz * dz < 0.25 && !turned) {
        continue;
      }
      this.shownX[i] = car.position.x;
      this.shownZ[i] = car.position.z;
      const at = `translate(${this.u(car.position.x).toFixed(1)} ${this.v(car.position.z).toFixed(1)})`;
      if (i === 0) {
        this.shownYaw = car.yaw;
        const degrees = Math.atan2(Math.sin(car.yaw), -Math.cos(car.yaw)) * (180 / Math.PI);
        marker.setAttribute('transform', `${at} rotate(${degrees.toFixed(1)})`);
      } else {
        marker.setAttribute('transform', at);
      }
    }
  }

  private u(x: number): number {
    return MINIMAP_TUNING.viewBoxSize / 2 + (x - this.centerX) * this.scale;
  }

  private v(z: number): number {
    return MINIMAP_TUNING.viewBoxSize / 2 + (z - this.centerZ) * this.scale;
  }
}
