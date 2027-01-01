import {
  CLOUD_FRAGMENT,
  EARTH_FRAGMENT,
  GLOW_SPAN,
  LINE_FRAGMENT,
  LINE_VERTEX,
  PIN_FRAGMENT,
  PIN_VERTEX,
  SCREEN_VERTEX,
} from './globeShaders';
import { EARTH_RADIUS } from './land';
import { CLOSE_KM, type Place } from './places';
import { type TrackInfo, trackInfo } from './trackInfo';

/** 主线程 → 地球。 */
export type GlobeCommand =
  | { readonly type: 'resize'; readonly width: number; readonly height: number; readonly ratio: number }
  /** 地球在画面上往哪边让:面板占了左边(横屏)或下边(竖屏)。单位是半屏。 */
  | { readonly type: 'layout'; readonly x: number; readonly y: number }
  | { readonly type: 'hover'; readonly index: number }
  | { readonly type: 'focus'; readonly index: number }
  | { readonly type: 'browse' }
  /** 确认了:镜头开始往下推,等 `land`。 */
  | { readonly type: 'dive' }
  /** 夜赛:太阳绕到背后,看到的是夜面和城市灯火。 */
  | { readonly type: 'night'; readonly on: boolean }
  /** 真赛道画好了。把现在的机位报回来(`pose`),之后每帧由主线程发机位。 */
  | { readonly type: 'land' }
  | { readonly type: 'pose'; readonly pose: Pose }
  | { readonly type: 'drag'; readonly x: number; readonly y: number }
  | { readonly type: 'release' }
  /** 上面盖着车库,先别画。 */
  | { readonly type: 'rest'; readonly on: boolean }
  | { readonly type: 'stop' };

/** 镜头相对赛道的位置。地球和真赛道用同一套量,两边才叠得上。 */
export interface Pose {
  /** 离赛道中心多远,单位是赛道半径(中心到最远处)。 */
  readonly distance: number;
  /** 从正上方往后仰多少(弧度)。 */
  readonly tilt: number;
  /** 画面朝上的方向:从正北往东转多少(弧度)。 */
  readonly turn: number;
  /** 赛道中心在画面上偏多少(半屏)。 */
  readonly x: number;
  readonly y: number;
}

export interface GlobeOptions {
  /** 贴图目录,带结尾的斜杠,必须是绝对地址(后台线程里相对地址的基准不一样)。 */
  readonly assets: string;
  readonly circuits: readonly Place[];
  /** 系统开了「减少动态效果」:镜头直接到位,不飞。 */
  readonly still: boolean;
  /** 手机:贴图都缩小一半,不拿 8k 的。 */
  readonly frugal: boolean;
}

/** 地球 → 主线程。 */
export type GlobeReport =
  | { readonly type: 'info'; readonly index: number; readonly info: TrackInfo }
  /** 每个赛场 [x, y, 可见度],x/y 是 0~1 的屏幕位置。 */
  | { readonly type: 'pins'; readonly pins: Float32Array }
  /** 答 `land`。`speed` 是 ln(distance) 每秒变多少,`at` 是报的那一刻(Unix 毫秒)。 */
  | { readonly type: 'pose'; readonly pose: Pose; readonly speed: number; readonly at: number }
  | { readonly type: 'failed'; readonly reason: string };

type Vec = [number, number, number];

const RAD = Math.PI / 180;
/** 竖直视野的一半的正切。 */
export const LENS = Math.tan(17 * RAD);
/** 窄屏要把视野拉宽多少,赛道才放得下。 */
export const widenFor = (aspect: number): number => Math.max(1, 1.05 / aspect);
const FAR = 4.15;
/** 看明细时离赛道中心多远(赛道半径的倍数)。每条画的大小不一样,这样在画面上才一样大。 */
const NEAR = 11.5;
/** 确认之后推到多近停着等。再近照片就糊了,后面交给真赛道和它周围那一片(`region.ts`)。 */
const HOLD = 8;
/** 赛场上空的云散开多大一片(弧度)。 */
const CLEARING = 0.12;

const add = (a: Vec, b: Vec, k: number): Vec => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec): Vec => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const onGlobe = (lat: number, lon: number): Vec => [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)];
const northAt = (lat: number, lon: number): Vec => [-Math.sin(lat) * Math.sin(lon), Math.cos(lat), -Math.sin(lat) * Math.cos(lon)];
const eastAt = (lon: number): Vec => [Math.cos(lon), 0, -Math.sin(lon)];

/** 临界阻尼弹簧:目标随时可以换,速度接得上,镜头不会顿一下。 */
class Spring {
  speed = 0;
  constructor(public value: number) {}

  to(target: number, time: number, dt: number): void {
    const omega = 2 / time;
    const x = omega * dt;
    const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const change = this.value - target;
    const temp = (this.speed + omega * change) * dt;
    this.speed = (this.speed - omega * temp) * decay;
    this.value = target + (change + temp) * decay;
  }

  snap(target: number): void {
    this.value = target;
    this.speed = 0;
  }
}

interface Program {
  readonly program: WebGLProgram;
  readonly at: Record<string, WebGLUniformLocation>;
}

interface Track {
  readonly ribbon: WebGLVertexArrayObject;
  readonly count: number;
  readonly glow: WebGLTexture;
  readonly outline: Float32Array;
}

/**
 * 启动界面的地球:画面、镜头、点位都在这里,不碰 DOM。
 *
 * 平时跑在后台线程(`globe.worker.ts`):选好赛场之后主线程要造赛道、编译着色器,一卡就是
 * 一两秒,地球和云海放在主线程上就会跟着停住。浏览器不支持时同一个类直接在主线程上跑。
 */
export class Globe {
  private readonly gl: WebGL2RenderingContext;
  private readonly earth: Program;
  private readonly line: Program;
  private readonly pin: Program;
  private readonly screen: WebGLVertexArrayObject;
  private readonly pinArray: WebGLVertexArrayObject;
  private readonly pinState: WebGLBuffer;
  private readonly pinData: Float32Array<ArrayBuffer>;
  private readonly places: readonly { lat: number; lon: number; point: Vec; seed: number; size: number; patch: Place['patch'] }[];
  private readonly tracks: (Track | null)[];
  private readonly dayMap: WebGLTexture;
  private readonly dataMap: WebGLTexture;
  private readonly cloudMap: WebGLTexture;
  private detailMap: WebGLTexture | null = null;
  private detailReady = false;

  private mode: 'browse' | 'focus' | 'dive' = 'browse';
  private focused = -1;
  private hovered = -1;
  private readonly lat = new Spring(12 * RAD);
  private readonly lon = new Spring(-70 * RAD);
  private readonly far = new Spring(Math.log(7));
  private readonly tilt = new Spring(0);
  private readonly shiftX = new Spring(0);
  private readonly shiftY = new Spring(0);
  private readonly near = new Spring(0);
  private readonly sunLon = new Spring(62 * RAD);
  private readonly sunLat = new Spring(16 * RAD);
  private night = false;
  private readonly highlight: Spring[];
  private goalLat = 14 * RAD;
  private goalLon = -8 * RAD;
  private layoutX = 0;
  private layoutY = 0;
  private spin = 0;
  private dragging = false;
  private heading = 0;
  private reveal = 0;
  private diving = 0;
  private driven: Pose | null = null;
  /** 选中那个赛场的高清地表:是谁的、淡进来几成。 */
  private patchOf = -1;
  private patchShown = 0;
  private readonly patchMap: WebGLTexture;
  /** 当地的卫星照片,同上。 */
  private closeOf = -1;
  private closeShown = 0;
  private readonly closeMap: WebGLTexture;
  private dawn = 0;
  private time = 0;
  private last = 0;
  private handle = 0;
  private stopped = false;
  private pending: WebGLSync | null = null;

  private width = 1;
  private height = 1;
  private ratio = 1;
  private scale = 1;
  private slow = 0;
  private frames = 0;
  private resting = false;
  private drawn = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement | OffscreenCanvas,
    private readonly options: GlobeOptions,
    private readonly report: (message: GlobeReport) => void,
  ) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: true, powerPreference: 'high-performance' }) as WebGL2RenderingContext | null;
    if (gl === null) throw new Error('WebGL2 不可用');
    this.gl = gl;
    this.earth = this.compile(SCREEN_VERTEX, EARTH_FRAGMENT);
    this.line = this.compile(LINE_VERTEX, LINE_FRAGMENT);
    this.pin = this.compile(PIN_VERTEX, PIN_FRAGMENT);
    this.places = options.circuits.map(({ at, seed, reach, patch }) => ({ seed, size: reach / EARTH_RADIUS, patch, lat: at[0] * RAD, lon: at[1] * RAD, point: onGlobe(at[0] * RAD, at[1] * RAD) }));
    this.highlight = this.places.map(() => new Spring(0));
    this.tracks = this.places.map(() => null);

    this.screen = this.vertices(this.earth.program, new Float32Array([-1, -1, 3, -1, -1, 3]), [['corner', 2]]);
    const pins = new Float32Array(this.places.flatMap((p) => p.point.map((v) => v * 1.006)));
    this.pinArray = this.vertices(this.pin.program, pins, [['position', 3]]);
    this.pinState = gl.createBuffer();
    this.pinData = new Float32Array(this.places.length * 2);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pinState);
    gl.bufferData(gl.ARRAY_BUFFER, this.pinData.byteLength, gl.DYNAMIC_DRAW);
    const state = gl.getAttribLocation(this.pin.program, 'state');
    gl.enableVertexAttribArray(state);
    gl.vertexAttribPointer(state, 2, gl.FLOAT, false, 0, 0);

    this.dayMap = this.blank([5, 14, 30, 255]);
    this.dataMap = this.blank([0, 0, 0, 255]);
    this.cloudMap = this.blank([0, 0, 0, 255]);
    this.patchMap = this.blank([0, 0, 0, 255]);
    this.closeMap = this.blank([0, 0, 0, 255]);
    this.paintClouds();
    if (options.still) this.dawn = 1;
    void this.load();
    // 轮廓一次算一条,别把头几帧堵住。
    this.places.forEach((_, i) => setTimeout(() => this.lay(i), 60 + i * 90));
    this.handle = requestAnimationFrame(this.frame);
  }

  command(message: GlobeCommand): void {
    switch (message.type) {
      case 'resize':
        this.width = message.width;
        this.height = message.height;
        this.ratio = message.ratio;
        this.fit();
        break;
      case 'layout':
        this.layoutX = message.x;
        this.layoutY = message.y;
        if (this.time < 0.1) {
          this.shiftX.snap(message.x);
          this.shiftY.snap(message.y);
        }
        break;
      case 'hover': {
        this.hovered = message.index;
        const place = this.places[message.index];
        if (this.mode === 'browse' && place !== undefined) {
          this.goalLat = place.lat * 0.6;
          this.goalLon = place.lon;
          this.spin = 0;
        }
        break;
      }
      case 'focus':
        if (message.index !== this.focused || this.mode !== 'focus') this.reveal = 0;
        this.mode = 'focus';
        this.diving = 0;
        this.focused = message.index;
        this.heading = -0.5;
        void this.loadPatch(message.index);
        void this.loadClose(message.index);
        break;
      case 'browse':
        this.mode = 'browse';
        this.goalLat = this.lat.value * 0.6;
        this.goalLon = this.lon.value;
        break;
      case 'dive':
        this.mode = 'dive';
        break;
      case 'night':
        this.night = message.on;
        break;
      case 'land': {
        const size = this.places[this.focused]?.size ?? 1;
        const pose: Pose = {
          distance: Math.exp(this.far.value) / size,
          tilt: this.tilt.value,
          turn: this.heading * this.near.value,
          x: this.shiftX.value,
          y: this.shiftY.value,
        };
        this.report({ type: 'pose', pose, speed: this.far.speed, at: Date.now() });
        break;
      }
      case 'pose':
        this.driven = message.pose;
        break;
      case 'drag':
        if (this.mode === 'dive') break;
        this.dragging = true;
        if (this.mode === 'focus') {
          this.heading += message.x * 2.2;
        } else {
          this.goalLon -= message.x * 1.5;
          this.goalLat = Math.max(-1.1, Math.min(1.1, this.goalLat + message.y * 1.1));
          this.spin = -message.x * 40;
        }
        break;
      case 'release':
        this.dragging = false;
        break;
      case 'rest':
        this.resting = message.on;
        break;
      case 'stop':
        this.stopped = true;
        cancelAnimationFrame(this.handle);
        this.gl.getExtension('WEBGL_lose_context')?.loseContext();
        break;
    }
  }

  private fit(): void {
    this.canvas.width = Math.max(1, Math.round(this.width * this.ratio * this.scale));
    this.canvas.height = Math.max(1, Math.round(this.height * this.ratio * this.scale));
  }

  private readonly frame = (now: number): void => {
    if (this.stopped) return;
    // 画过几帧再停:着色器和贴图先备好,从车库出来时地球已经在那儿了。
    if (this.resting && this.drawn > 3) {
      this.last = 0;
      this.handle = requestAnimationFrame(this.frame);
      return;
    }
    /*
     * 上一帧显卡还没画完就不再往里塞。造赛道用的是同一条队列,这边一帧接一帧地堆,那边就
     * 永远排不上;而且堆着的时候帧间隔看着正常,下面降分辨率的判断也不会动。
     */
    if (this.pending !== null) {
      if (this.gl.getSyncParameter(this.pending, this.gl.SYNC_STATUS) !== this.gl.SIGNALED) {
        this.handle = requestAnimationFrame(this.frame);
        return;
      }
      this.gl.deleteSync(this.pending);
      this.pending = null;
    }
    const gap = this.last === 0 ? 16 : now - this.last;
    // 推到跟前之后只剩等赛道造好。分辨率降到底还画不动的机器,把时间让给造赛道。
    if (this.diving > 2.5 && this.scale <= 0.3 && gap > 100) setTimeout(() => (this.handle = requestAnimationFrame(this.frame)), 1500);
    else this.handle = requestAnimationFrame(this.frame);
    this.last = now;
    this.drawn++;
    this.pace(gap);
    // 卡了一大下之后别让镜头瞬移过去。
    this.step(Math.min(gap / 1000, 0.05));
    this.draw();
    this.pending = this.gl.fenceSync(this.gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    this.gl.flush();
  };

  /** 画不动就降分辨率:地球糊一点无所谓,一顿一顿的不行。 */
  private pace(gap: number): void {
    // 几分之一秒才出一帧的,等不到凑满一轮再降。单独一次大停顿(切走标签页)不算数。
    const weight = gap > 250 ? 5 : 1;
    this.frames += weight;
    if (gap > 24) this.slow += weight;
    if (this.frames < 14) return;
    if (this.slow > 9 && this.scale > 0.3) {
      this.scale = Math.max(0.3, this.scale * 0.75);
      this.fit();
    }
    this.frames = 0;
    this.slow = 0;
  }

  private step(dt: number): void {
    this.time += dt;
    this.dawn = Math.min(1, this.dawn + dt / 2.6);
    const place = this.places[this.focused];
    const focus = this.mode !== 'browse' && place !== undefined;
    let far = Math.log(FAR - 1);
    const near = place?.size ?? 1;
    let tilt = 0;
    if (focus) {
      this.goalLat = place.lat;
      this.goalLon = place.lon;
      if (!this.dragging && this.mode === 'focus') this.heading += dt * 0.055;
      tilt = 0.72;
    } else if (!this.dragging) {
      // 松手之后靠惯性再转一会儿,没人管的时候慢慢自转。
      const idle = this.hovered < 0 ? 0.045 : 0;
      this.spin += (idle - this.spin) * (1 - Math.exp(-dt * 1.6));
      this.goalLon += this.spin * dt;
    }
    // 走近路:日期变更线两边只差几度,不能绕地球一整圈。
    this.goalLon -= Math.round((this.goalLon - this.lon.value) / (2 * Math.PI)) * 2 * Math.PI;
    if (focus) {
      // 离得远先拔高再落下去,贴着地面平移会晕。
      const away = Math.hypot(this.goalLon - this.lon.value, this.goalLat - this.lat.value);
      far = Math.log(near * NEAR + Math.min(2.4, away * 1.7));
      tilt *= Math.max(0, 1 - away * 2.5);
    }
    const pace = this.mode === 'browse' ? (this.dragging ? 0.12 : 0.75) : 0.62;
    if (this.mode === 'dive') {
      // 赛道还没造好也不停下来,一直慢慢往前推;造好了由主线程接过去(`pose`)。
      this.diving += dt;
      far = Math.log(near * (HOLD + 1.6 * Math.exp(-this.diving / 6)));
      tilt = 0.5;
    }
    const layoutX = this.mode === 'dive' ? 0 : this.layoutX;
    const layoutY = this.mode === 'dive' ? 0 : this.layoutY;
    if (this.options.still) {
      for (const [spring, goal] of [[this.lat, this.goalLat], [this.lon, this.goalLon], [this.far, far], [this.tilt, tilt], [this.shiftX, layoutX], [this.shiftY, layoutY], [this.near, focus ? 1 : 0]] as const) spring.snap(goal);
    }
    this.lat.to(this.goalLat, pace, dt);
    this.lon.to(this.goalLon, pace, dt);
    this.far.to(far, this.time < 3 ? 1.5 : this.mode === 'browse' ? 0.8 : this.mode === 'dive' ? 0.95 : 0.72, dt);
    this.tilt.to(tilt, 0.9, dt);
    this.shiftX.to(layoutX, 0.8, dt);
    this.shiftY.to(layoutY, 0.8, dt);
    this.near.to(focus ? 1 : 0, 0.8, dt);
    this.sunLon.to((focus ? (this.night ? 128 : 38) : 64) * RAD, 1.4, dt);
    // 夏天高纬度的地方半夜太阳也不落;选了 Night 就得是黑的。
    this.sunLat.to((focus && this.night ? -40 : 16) * RAD, 1.4, dt);
    // 镜头快到了才开始画赛道。
    if (focus && this.near.value > 0.8) this.reveal = Math.min(1, this.reveal + dt / (this.options.still ? 0.01 : 1.9));
    if (this.driven !== null) {
      const { distance, tilt: lean, turn, x, y } = this.driven;
      this.far.snap(Math.log(distance * near));
      this.tilt.snap(lean);
      this.heading = turn;
      this.near.snap(1);
      this.shiftX.snap(x);
      this.shiftY.snap(y);
    }
    if (this.patchOf === this.focused && focus) this.patchShown = Math.min(1, this.patchShown + dt / 0.7);
    if (this.closeOf === this.focused && focus) this.closeShown = Math.min(1, this.closeShown + dt / 0.7);
    this.highlight.forEach((spring, i) => spring.to(i === this.hovered || (focus && i === this.focused) ? 1 : 0, 0.25, dt));
  }

  private draw(): void {
    const { gl } = this;
    const [lat, lon] = [this.lat.value, this.lon.value];
    const n = onGlobe(lat, lon);
    const north = northAt(lat, lon);
    const east = eastAt(lon);
    const turn = this.heading * this.near.value;
    const ahead = unit(add(add([0, 0, 0], north, Math.cos(turn)), east, Math.sin(turn)));
    const tilt = this.tilt.value;
    const back = Math.exp(this.far.value);
    const eye = add(add(n, n, Math.cos(tilt) * back), ahead, -Math.sin(tilt) * back);
    const fwd = unit(add(n, eye, -1));
    const right = unit(cross(fwd, ahead));
    const up = cross(right, fwd);
    const aspect = this.canvas.width / this.canvas.height;
    // 竖屏按宽度取景,不然地球两边都出画。
    const widen = widenFor(aspect) ** (1 - 0.5 * this.near.value);
    const lens: [number, number] = [LENS * aspect * widen, LENS * widen];
    const shift: [number, number] = [this.shiftX.value, this.shiftY.value];
    const sun = onGlobe(lat * 0.4 + this.sunLat.value, lon + this.sunLon.value);

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    const view = (p: Program): void => {
      gl.useProgram(p.program);
      gl.uniform3fv(p.at['eye'] ?? null, eye);
      gl.uniform3fv(p.at['right'] ?? null, right);
      gl.uniform3fv(p.at['up'] ?? null, up);
      gl.uniform3fv(p.at['fwd'] ?? null, fwd);
      gl.uniform2fv(p.at['lens'] ?? null, lens);
      gl.uniform2fv(p.at['shift'] ?? null, shift);
      gl.uniform1f(p.at['time'] ?? null, this.time);
    };

    view(this.earth);
    const at = this.earth.at;
    gl.uniform3fv(at['sun'] ?? null, sun);
    gl.uniform3fv(at['spot'] ?? null, this.places[this.focused]?.point ?? n);
    const patch = this.places[this.patchOf]?.patch ?? [0, 1, 0, 1];
    gl.uniform4f(at['patchBox'] ?? null, patch[0] / 360 + 0.5, 0.5 - patch[3] / 180, 360 / (patch[1] - patch[0]), 180 / (patch[3] - patch[2]));
    gl.uniform1f(at['patchAmount'] ?? null, this.patchShown);
    gl.uniform1f(at['clearing'] ?? null, CLEARING);
    gl.uniform1f(at['closeHalf'] ?? null, (CLOSE_KM * 500) / EARTH_RADIUS / (this.options.frugal ? 2 : 1));
    gl.uniform1f(at['closeAmount'] ?? null, this.closeOf === this.focused ? this.closeShown : 0);
    gl.uniform1f(at['focusAmount'] ?? null, Math.max(0, Math.min(1, this.near.value)));
    gl.uniform1f(at['dawn'] ?? null, this.dawn * this.dawn * (3 - 2 * this.dawn));
    gl.uniform1f(at['cloudReady'] ?? null, 1);
    [this.detailReady ? (this.detailMap as WebGLTexture) : this.dayMap, this.dataMap, this.cloudMap, this.patchMap].forEach((map, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, map);
    });
    gl.uniform1i(at['dayMap'] ?? null, 0);
    gl.uniform1i(at['dataMap'] ?? null, 1);
    gl.uniform1i(at['cloudMap'] ?? null, 2);
    gl.uniform1i(at['patchMap'] ?? null, 3);
    const chosen = this.places[this.focused];
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.closeMap);
    gl.uniform1i(at['closeMap'] ?? null, 5);
    if (chosen !== undefined) {
      gl.uniform3fv(at['glowEast'] ?? null, eastAt(chosen.lon));
      gl.uniform3fv(at['glowNorth'] ?? null, northAt(chosen.lat, chosen.lon));
    }
    const track = this.tracks[this.focused] ?? null;
    if (chosen !== undefined && track !== null) {
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, track.glow);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1f(at['glowSize'] ?? null, chosen.size);
      const lap = ((this.time * 0.09) % 1) * (track.outline.length / 3);
      const [row, part] = [Math.floor(lap), lap % 1];
      const next = (row + 1) % (track.outline.length / 3);
      const between = (c: number): number => (track.outline[row * 3 + c] ?? 0) * (1 - part) + (track.outline[next * 3 + c] ?? 0) * part;
      gl.uniform2f(at['runner'] ?? null, between(0), between(1));
    }
    gl.uniform1i(at['glowMap'] ?? null, 4);
    // 往下推的时候收掉:化成真赛道那一刻,地面得是本来的亮度。
    const height = Math.exp(this.far.value) / (chosen?.size ?? 1);
    gl.uniform1f(at['glowAmount'] ?? null, track === null ? 0 : Math.max(0, this.near.value * 3 - 2) * this.reveal * Math.max(0, Math.min(1, (height - 7) / 2.5)));
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.screen);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (track !== null && this.reveal > 0) this.drawTrack(view, track, back, Math.max(0, this.near.value * 3 - 2));

    // 球背面的点不画,标签也收起来。
    const pins = new Float32Array(this.places.length * 3);
    const shown = this.dawn >= 1 ? 1 : 0;
    this.places.forEach((place, i) => {
      const p = add([0, 0, 0], place.point, 1.006);
      const d = add(p, eye, -1);
      const facing = dot(place.point, unit([-d[0], -d[1], -d[2]]));
      const z = dot(d, fwd);
      const seen = Math.max(0, Math.min(1, (facing - 0.06) / 0.16)) * shown * (1 - Math.min(1, this.near.value * 1.6));
      this.pinData[i * 2] = seen;
      this.pinData[i * 2 + 1] = this.highlight[i]?.value ?? 0;
      pins[i * 3] = 0.5 + 0.5 * (dot(d, right) / lens[0] / z + shift[0]);
      pins[i * 3 + 1] = 0.5 - 0.5 * (dot(d, up) / lens[1] / z + shift[1]);
      pins[i * 3 + 2] = seen;
    });
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pinState);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.pinData);
    view(this.pin);
    gl.uniform1f(this.pin.at['size'] ?? null, 54 * this.ratio * this.scale);
    gl.bindVertexArray(this.pinArray);
    gl.drawArrays(gl.POINTS, 0, this.places.length);
    this.report({ type: 'pins', pins });
  }

  private drawTrack(view: (p: Program) => void, track: Track, back: number, alpha: number): void {
    const { gl } = this;
    const at = this.line.at;
    view(this.line);
    gl.uniform1f(at['reveal'] ?? null, this.reveal >= 1 ? 1 : 1 - (1 - this.reveal) ** 2);
    gl.uniform1f(at['alpha'] ?? null, Math.min(1, alpha));
    // 先压一道软的暗边再画线:贴着地面的东西边上会暗下去,浮着的不会。
    // 细到不足一个像素会断成虚线。
    const pixel = (2 * LENS) / this.canvas.height;
    for (const [width, shade] of [[0.0062, 1], [0.0031, 0]] as const) {
      gl.uniform1f(at['width'] ?? null, Math.max(width, pixel * 1.2) * back);
      gl.uniform1f(at['shade'] ?? null, shade);
      gl.bindVertexArray(track.ribbon);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, track.count);
    }
  }

  /** 把一条赛道摆到它的地点上。 */
  private lay(index: number): void {
    const circuit = this.options.circuits[index];
    const place = this.places[index];
    if (this.stopped || circuit === undefined || place === undefined) return;
    const info = trackInfo(circuit.seed);
    this.report({ type: 'info', index, info });

    const count = info.outline.length / 3;
    const east = eastAt(place.lon);
    const north = northAt(place.lat, place.lon);
    const points: Vec[] = [];
    for (let i = 0; i < count; i++) {
      const [x, y] = [info.outline[i * 3] ?? 0, info.outline[i * 3 + 1] ?? 0];
      const down = unit(add(add(place.point, east, x * place.size), north, y * place.size));
      points.push(add([0, 0, 0], down, 1));
    }
    const ribbon: number[] = [];
    for (let i = 0; i <= count; i++) {
      const p = points[i % count] as Vec;
      const along = unit(add(points[(i + 1) % count] as Vec, points[(i + count - 1) % count] as Vec, -1));
      const down = unit(p);
      const side = unit(cross(down, along));
      const f = i / count;
      for (const s of [-1, 1]) ribbon.push(...p, side[0] * s, side[1] * s, side[2] * s, f, 1, s);
    }
    const layout = [['position', 3], ['side', 3], ['extra', 3]] as const;
    this.tracks[index] = {
      ribbon: this.vertices(this.line.program, new Float32Array(ribbon), layout),
      count: (count + 1) * 2,
      glow: this.paintGlow(info.outline),
      outline: info.outline,
    };
  }

  /** 打在地面上的那束光,俯视画成一张小图:红 = 离赛道多近,绿 = 圈里圈外(边缘是软的)。 */
  private paintGlow(outline: Float32Array): WebGLTexture {
    const { gl } = this;
    const size = 192;
    const count = outline.length / 3;
    const step = Math.max(1, Math.floor(count / 160));
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < count; i += step) {
      xs.push(outline[i * 3] ?? 0);
      ys.push(outline[i * 3 + 1] ?? 0);
    }
    const data = new Uint8Array(size * size * 4);
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        const x = ((col + 0.5) / size - 0.5) * 2 * GLOW_SPAN;
        const y = ((row + 0.5) / size - 0.5) * 2 * GLOW_SPAN;
        let nearest = Infinity;
        let inside = false;
        for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
          const [ax, ay, bx, by] = [xs[j] as number, ys[j] as number, xs[i] as number, ys[i] as number];
          const [dx, dy] = [bx - ax, by - ay];
          const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
          nearest = Math.min(nearest, (x - ax - dx * t) ** 2 + (y - ay - dy * t) ** 2);
          if (ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * dx) inside = !inside;
        }
        const d = Math.sqrt(nearest);
        const rim = Math.max(0, Math.min(1, (GLOW_SPAN - Math.hypot(x, y)) / 0.4));
        const o = (row * size + col) * 4;
        data[o] = 255 * rim * (0.6 * Math.exp(-d / 0.035) + 0.4 * Math.exp(-d / 0.16));
        data[o + 1] = 255 * rim * (inside ? 1 : Math.exp(-((d / 0.2) ** 2)));
        data[o + 3] = 255;
      }
    }
    const map = this.blank([0, 0, 0, 255]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return map;
  }

  private paintClouds(): void {
    const { gl } = this;
    const [w, h] = [2048, 1024];
    const painter = this.compile(SCREEN_VERTEX, CLOUD_FRAGMENT);
    gl.bindTexture(gl.TEXTURE_2D, this.cloudMap);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    const target = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.cloudMap, 0);
    gl.viewport(0, 0, w, h);
    gl.useProgram(painter.program);
    gl.bindVertexArray(this.screen);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(target);
    gl.deleteProgram(painter.program);
    this.smooth(this.cloudMap);
  }

  /** 选中的赛场换上高清地表。没拿到就还是整张的那一份,只是糊一点。 */
  private async loadPatch(index: number): Promise<void> {
    const place = this.places[index];
    if (place === undefined || this.patchOf === index) return;
    const image = await this.fetchImage(`near-${place.seed}.jpg`);
    if (image === null) return;
    // 等的工夫玩家可能已经换了一个。
    if (this.stopped || this.focused !== index || this.patchOf === index) {
      image.close();
      return;
    }
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, this.patchMap);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    this.smooth(this.patchMap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    image.close();
    this.patchOf = index;
    this.patchShown = this.options.still ? 1 : 0;
  }

  /** 当地的卫星照片。没拿到就停在上一级的清晰度。 */
  private async loadClose(index: number): Promise<void> {
    const place = this.places[index];
    if (place === undefined || this.closeOf === index) return;
    let image = await this.fetchImage(`close-${place.seed}.jpg`, true);
    if (image === null) return;
    if (this.options.frugal) {
      // 手机上只留正中那一半,不缩小:缩小了镜头一落下来就是糊的。
      const whole = image;
      image = await createImageBitmap(whole, whole.width >> 2, whole.height >> 2, whole.width >> 1, whole.height >> 1);
      whole.close();
    }
    if (this.stopped || this.focused !== index || this.closeOf === index) {
      image.close();
      return;
    }
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, this.closeMap);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    this.smooth(this.closeMap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    image.close();
    this.closeOf = index;
    this.closeShown = this.options.still ? 1 : 0;
  }

  private async fetchImage(name: string, whole = false): Promise<ImageBitmap | null> {
    try {
      const response = await fetch(this.options.assets + name);
      if (!response.ok) throw new Error(String(response.status));
      const image = await createImageBitmap(await response.blob());
      if (whole || !this.options.frugal || image.width <= 1536) return image;
      const small = await createImageBitmap(image, { resizeWidth: image.width >> 1, resizeHeight: image.height >> 1, resizeQuality: 'high' });
      image.close();
      return small;
    } catch (error) {
      console.warn(`地球贴图 ${name} 没拿到:`, error);
      return null;
    }
  }

  private async load(): Promise<void> {
    const { gl } = this;
    const put = (map: WebGLTexture, image: ImageBitmap): void => {
      gl.bindTexture(gl.TEXTURE_2D, map);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      this.smooth(map);
      image.close();
    };
    await Promise.all([
      this.fetchImage('day-2k.jpg').then((image) => image !== null && !this.stopped && put(this.dayMap, image)),
      this.fetchImage('data.jpg').then((image) => image !== null && !this.stopped && put(this.dataMap, image)),
    ]);
    // 手机上不拿 8k 的:显存吃不消,屏幕也看不出来。
    if (this.options.frugal || this.width < 900 || (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) < 8192) return;
    const image = await this.fetchImage('day-8k.jpg');
    if (image === null || this.stopped) return;
    // 一口气上传会顿一下,切成条,一帧一条。
    const map = this.blank([0, 0, 0, 255]);
    gl.bindTexture(gl.TEXTURE_2D, map);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, image.width, image.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const strip = 256;
    for (let y = 0; y < image.height; y += strip) {
      const part = await createImageBitmap(image, 0, y, image.width, strip);
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (this.stopped) return;
      gl.bindTexture(gl.TEXTURE_2D, map);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, gl.RGBA, gl.UNSIGNED_BYTE, part);
      part.close();
    }
    image.close();
    gl.bindTexture(gl.TEXTURE_2D, map);
    this.smooth(map);
    this.detailMap = map;
    this.detailReady = true;
  }

  private blank(color: readonly number[]): WebGLTexture {
    const { gl } = this;
    const map = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, map);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(color));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    return map;
  }

  /** 当前绑着的那张:打开各级缩小图和各向异性。球边上是斜着看的,不开会糊成一片。 */
  private smooth(map: WebGLTexture): void {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, map);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fine = gl.getExtension('EXT_texture_filter_anisotropic');
    if (fine !== null) gl.texParameterf(gl.TEXTURE_2D, fine.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  }

  private vertices(program: WebGLProgram, data: Float32Array<ArrayBuffer>, layout: readonly (readonly [string, number])[]): WebGLVertexArrayObject {
    const { gl } = this;
    const array = gl.createVertexArray();
    gl.bindVertexArray(array);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const stride = layout.reduce((sum, [, size]) => sum + size, 0) * 4;
    let offset = 0;
    for (const [name, size] of layout) {
      const at = gl.getAttribLocation(program, name);
      if (at >= 0) {
        gl.enableVertexAttribArray(at);
        gl.vertexAttribPointer(at, size, gl.FLOAT, false, stride, offset);
      }
      offset += size * 4;
    }
    return array;
  }

  private compile(vertex: string, fragment: string): Program {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(kind) as WebGLShader;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (gl.getShaderParameter(shader, gl.COMPILE_STATUS) !== true) throw new Error(gl.getShaderInfoLog(shader) ?? '着色器编译失败');
      gl.attachShader(program, shader);
    }
    // 云图和地球共用一个全屏三角,顶点位置要对得上。
    gl.bindAttribLocation(program, 0, vertex === SCREEN_VERTEX ? 'corner' : 'position');
    gl.linkProgram(program);
    if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) throw new Error(gl.getProgramInfoLog(program) ?? '着色器链接失败');
    const at: Record<string, WebGLUniformLocation> = {};
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < count; i++) {
      const name = gl.getActiveUniform(program, i)?.name ?? '';
      const location = gl.getUniformLocation(program, name);
      if (location !== null) at[name] = location;
    }
    return { program, at };
  }
}
