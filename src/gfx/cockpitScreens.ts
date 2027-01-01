import { CanvasTexture, LinearMipmapLinearFilter, SRGBColorSpace } from 'three';
import { COCKPIT, GEARBOX } from '../game/tuning';

/** 座舱两块屏幕要的读数,由 `World` 就地改写。 */
export interface CockpitReadings {
  /** 车速(m/s)。 */
  speed: number;
  rpm: number;
  /** 挡位下标,0 = 一挡;倒车是 −1。 */
  gear: number;
  /** 剩余油量 0..1。 */
  fuel: number;
  lap: number;
  laps: number;
  position: number;
  racers: number;
  lapTime: number;
  trackTemp: number;
  /** 离终点还有多远(米),拉力赛段用。 */
  toGo: number;
  x: number;
  z: number;
}

export function createCockpitReadings(): CockpitReadings {
  return { speed: 0, rpm: 0, gear: 0, fuel: 1, lap: 1, laps: 0, position: 1, racers: 1, lapTime: 0, trackTemp: 20, toGo: 0, x: 0, z: 0 };
}

const FONT = "'Saira Semi Condensed', 'Helvetica Neue', Arial, sans-serif";
const W = 1024;
const H = 460;
/** 两个大表的圆心和半径(像素),和模型里两个圆并在一起的仪表框对齐。 */
const DIAL = { left: 239, right: 785, y: 220, radius: 207, inner: 122 } as const;
/** 指针扫过的角度:从左下到右下,顺时针。 */
const SWEEP_START = (Math.PI * 7) / 9;
const SWEEP = (Math.PI * 13) / 9;
const MAX_KMH = 300;
const MAX_RPM = 8000;

const MAP_W = 640;
const MAP_H = 376;

interface Surface {
  readonly canvas: HTMLCanvasElement;
  readonly context: CanvasRenderingContext2D;
}

function surface(width: number, height: number): Surface {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('拿不到 2D 画布');
  return { canvas, context };
}

function screenTexture(canvas: HTMLCanvasElement): CanvasTexture {
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  // 屏幕在画面里比画布小得多,没有 mipmap 刻度会闪。
  texture.generateMipmaps = true;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.anisotropy = 8;
  return texture;
}

function text(c: CanvasRenderingContext2D, value: string, x: number, y: number, size: number, color = '#f2f5fa', weight = 600): void {
  c.font = `${weight} ${size}px ${FONT}`;
  c.fillStyle = color;
  c.fillText(value, x, y);
}

function ring(c: CanvasRenderingContext2D, x: number, y: number, r: number, width: number, color: string | CanvasGradient): void {
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.lineWidth = width;
  c.strokeStyle = color;
  c.stroke();
}

/** 一个大表的刻度盘:外圈、刻度、数字、内圈。 */
function dial(c: CanvasRenderingContext2D, x: number, max: number, major: number, minor: number, label: (v: number) => string, redFrom: number): void {
  const { y, radius, inner } = DIAL;
  const at = (v: number): number => SWEEP_START + (v / max) * SWEEP;
  if (redFrom < max) {
    c.beginPath();
    c.arc(x, y, radius - 8, at(redFrom), at(max));
    c.arc(x, y, inner, at(max), at(redFrom), true);
    c.closePath();
    c.fillStyle = '#8f0f12';
    c.fill();
  }
  const bezel = c.createLinearGradient(x - radius, y - radius, x + radius, y + radius);
  bezel.addColorStop(0, '#aeb8bf');
  bezel.addColorStop(0.5, '#5d676e');
  bezel.addColorStop(1, '#2c3237');
  ring(c, x, y, radius - 4, 9, bezel);
  c.lineCap = 'butt';
  for (let v = 0; v <= max + 1e-6; v += minor) {
    const whole = Math.abs(v / major - Math.round(v / major)) < 1e-6;
    const a = at(v);
    const r0 = radius - 14;
    const r1 = r0 - (whole ? 20 : 11);
    c.beginPath();
    c.moveTo(x + Math.cos(a) * r0, y + Math.sin(a) * r0);
    c.lineTo(x + Math.cos(a) * r1, y + Math.sin(a) * r1);
    c.lineWidth = whole ? 4 : 2.2;
    c.strokeStyle = v >= redFrom ? '#ff6a62' : '#eef2f6';
    c.stroke();
    if (whole) text(c, label(v), x + Math.cos(a) * (radius - 56), y + Math.sin(a) * (radius - 56) + 1, max === MAX_RPM ? 32 : 25, v >= redFrom ? '#ff8078' : '#f2f5fa', 600);
  }
  ring(c, x, y, inner, 4, '#dfe5ea');
}

function needle(c: CanvasRenderingContext2D, x: number, angle: number): void {
  const { y, radius, inner } = DIAL;
  const nx = Math.cos(angle);
  const ny = Math.sin(angle);
  c.beginPath();
  c.moveTo(x + nx * (inner + 1) - ny * 5, y + ny * (inner + 1) + nx * 5);
  c.lineTo(x + nx * (radius - 14) - ny * 1.5, y + ny * (radius - 14) + nx * 1.5);
  c.lineTo(x + nx * (radius - 14) + ny * 1.5, y + ny * (radius - 14) - nx * 1.5);
  c.lineTo(x + nx * (inner + 1) + ny * 5, y + ny * (inner + 1) - nx * 5);
  c.closePath();
  c.fillStyle = '#ffffff';
  c.fill();
}

function clock(seconds: number): string {
  const tenths = Math.floor(Math.max(0, seconds) * 10);
  const s = Math.floor(tenths / 10);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.${tenths % 10}`;
}

/**
 * 座舱里的两块屏:双圆仪表和中控地图。画在 canvas 上当贴图。
 *
 * 不变的部分(刻度、数字、赛道轮廓)先画好存成底图,每次只叠指针和读数;读数量化之后
 * 没变就不重画,也就不重新上传贴图。
 */
export class CockpitScreens {
  readonly cluster: CanvasTexture;
  readonly centre: CanvasTexture;

  private readonly front = surface(W, H);
  private readonly face = surface(W, H);
  private readonly map = surface(MAP_W, MAP_H);
  private readonly mapFace = surface(MAP_W, MAP_H);
  private scale = 1;
  private offsetX = 0;
  private offsetZ = 0;
  private clusterKey = -1;
  private clusterText = -1;
  private clusterRace = -1;
  private mapKey = -1;

  constructor(
    track: readonly { readonly x: number; readonly z: number }[],
    /** 拉力赛段:没有圈数和名次,换成还剩多远。 */
    private readonly stage = false,
  ) {
    this.cluster = screenTexture(this.front.canvas);
    this.centre = screenTexture(this.map.canvas);
    this.paintFace();
    this.paintMap(track);
    // 字体是异步到的:先用系统字体画一版,到了再重画底图。
    void document.fonts?.load(`600 40px ${FONT}`).then(() => {
      this.paintFace();
      this.paintMap(track);
      this.clusterKey = -1;
      this.mapKey = -1;
    });
  }

  update(r: CockpitReadings): void {
    const kmh = r.speed * 3.6;
    const key = Math.round(r.rpm / COCKPIT.gaugeRpmStep) * 4096 + Math.round(kmh * 2);
    const info = Math.floor(r.lapTime * 10) * 8 + (r.gear + 1);
    const race = ((r.lap * 100 + r.position) * 256 + Math.round(r.fuel * 200)) * 128 + Math.round(r.trackTemp) + (this.stage ? Math.round(r.toGo / 100) * 2 ** 32 : 0);
    if (key !== this.clusterKey || info !== this.clusterText || race !== this.clusterRace) {
      this.clusterKey = key;
      this.clusterText = info;
      this.clusterRace = race;
      this.paintCluster(r, kmh);
      this.cluster.needsUpdate = true;
    }
    const px = Math.round(this.offsetX - r.x * this.scale);
    const pz = Math.round(this.offsetZ - r.z * this.scale);
    const mapKey = px * 4096 + pz;
    if (mapKey !== this.mapKey) {
      this.mapKey = mapKey;
      this.paintCentre(r, px, pz);
      this.centre.needsUpdate = true;
    }
  }

  dispose(): void {
    this.cluster.dispose();
    this.centre.dispose();
  }

  private paintFace(): void {
    const c = this.face.context;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = '#020305';
    c.fillRect(0, 0, W, H);
    // 中间一片蓝色网格。
    const glow = c.createLinearGradient(0, 190, 0, 360);
    glow.addColorStop(0, 'rgb(20 70 170 / 0)');
    glow.addColorStop(0.55, 'rgb(24 88 205 / 0.85)');
    glow.addColorStop(1, 'rgb(12 40 110 / 0.2)');
    c.fillStyle = glow;
    c.fillRect(400, 190, 224, 170);
    c.fillStyle = 'rgb(2 6 16 / 0.55)';
    for (let i = 0; i < 38; i++) c.fillRect(400 + i * 6, 190, 1.5, 170);
    for (let i = 0; i < 28; i++) c.fillRect(400, 190 + i * 6, 224, 1.5);
    for (const x of [DIAL.left, DIAL.right]) {
      c.beginPath();
      c.arc(x, DIAL.y, DIAL.radius + 4, 0, Math.PI * 2);
      c.fillStyle = '#030406';
      c.fill();
    }
    dial(c, DIAL.left, MAX_RPM, 1000, 200, (v) => String(v / 1000), GEARBOX.redlineRpm - 200);
    dial(c, DIAL.right, MAX_KMH, 30, 6, String, MAX_KMH + 1);
    text(c, 'km/h', DIAL.right, DIAL.y - 50, 24, '#c9d2da', 500);
    text(c, 'x1000 rpm', DIAL.left, DIAL.y + 88, 17, '#8d98a2', 500);
    ring(c, 470, 62, 38, 4, '#dfe5ea');
    ring(c, 554, 62, 38, 4, '#dfe5ea');
  }

  private paintCluster(r: CockpitReadings, kmh: number): void {
    const c = this.front.context;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.drawImage(this.face.canvas, 0, 0);
    needle(c, DIAL.left, SWEEP_START + (Math.min(MAX_RPM, Math.max(0, r.rpm)) / MAX_RPM) * SWEEP);
    needle(c, DIAL.right, SWEEP_START + (Math.min(MAX_KMH, kmh) / MAX_KMH) * SWEEP);
    text(c, String(Math.round(kmh)), DIAL.right, DIAL.y + 14, 92, '#ffffff', 700);

    text(c, this.stage ? 'STAGE' : `LAP ${r.lap}/${r.laps}`, DIAL.left, DIAL.y - 52, 30);
    text(c, clock(r.lapTime), DIAL.left, DIAL.y - 4, 44, '#ffffff', 700);
    text(c, this.stage ? `${(r.toGo / 1000).toFixed(1)} KM` : `POS ${r.position}/${r.racers}`, DIAL.left, DIAL.y + 44, 30);

    text(c, `${Math.round(r.trackTemp)}°`, 470, 64, 30);
    // 油量:一段弧。
    c.beginPath();
    c.arc(554, 62, 27, Math.PI * 0.75, Math.PI * (0.75 + 1.5 * r.fuel));
    c.lineWidth = 7;
    c.strokeStyle = r.fuel < 0.15 ? '#ff4b3e' : '#5aa9ff';
    c.stroke();
    text(c, 'FUEL', 554, 64, 15, '#c9d2da', 600);

    const shift = r.rpm > GEARBOX.upshiftRpm - 250;
    text(c, r.gear < 0 ? 'R' : String(r.gear + 1), 512, 258, 128, shift ? '#ff5a4c' : '#ffffff', 700);
    for (const [i, name] of ['R', 'N', 'D'].entries()) {
      const on = name === (r.gear < 0 ? 'R' : 'D');
      text(c, name, 452 + i * 60, 388, 30, on ? '#ffffff' : '#59636c', 600);
    }
    const bar = c.createLinearGradient(430, 0, 594, 0);
    bar.addColorStop(0, '#3f8cff');
    bar.addColorStop(0.5, '#ffffff');
    bar.addColorStop(1, '#ff3b30');
    c.fillStyle = bar;
    c.fillRect(430, 410, 164, 3);
  }

  private paintMap(track: readonly { readonly x: number; readonly z: number }[]): void {
    const c = this.mapFace.context;
    const sky = c.createLinearGradient(0, 0, 0, MAP_H);
    sky.addColorStop(0, '#0b1626');
    sky.addColorStop(1, '#050a13');
    c.fillStyle = sky;
    c.fillRect(0, 0, MAP_W, MAP_H);
    c.fillStyle = 'rgb(255 255 255 / 0.06)';
    c.fillRect(0, 0, MAP_W, 52);
    c.fillStyle = '#2f7dff';
    c.fillRect(0, 50, MAP_W, 2);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const p of track) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z);
      maxZ = Math.max(maxZ, p.z);
    }
    if (track.length === 0) return;
    const room = 34;
    this.scale = Math.min((MAP_W - room * 2) / Math.max(1, maxX - minX), (MAP_H - 52 - room * 2) / Math.max(1, maxZ - minZ));
    // +X 是车左、+Z 是前:两个轴都翻过来,地图才是从上往下看的样子。
    this.offsetX = MAP_W / 2 + ((minX + maxX) / 2) * this.scale;
    this.offsetZ = (MAP_H + 52) / 2 + ((minZ + maxZ) / 2) * this.scale;
    c.beginPath();
    for (const [i, p] of track.entries()) {
      const x = this.offsetX - p.x * this.scale;
      const y = this.offsetZ - p.z * this.scale;
      if (i === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    c.closePath();
    c.lineJoin = 'round';
    c.lineWidth = 15;
    c.strokeStyle = '#1c3d6d';
    c.stroke();
    c.lineWidth = 7;
    c.strokeStyle = '#eef4fb';
    c.stroke();
  }

  private paintCentre(r: CockpitReadings, x: number, y: number): void {
    const c = this.map.context;
    c.textBaseline = 'middle';
    c.drawImage(this.mapFace.canvas, 0, 0);
    c.textAlign = 'left';
    text(c, this.stage ? 'STAGE' : 'CIRCUIT', 20, 27, 27);
    c.textAlign = 'right';
    text(c, `TRACK ${Math.round(r.trackTemp)}°C`, MAP_W - 20, 27, 27, '#b9c8d8', 500);
    c.beginPath();
    c.arc(x, y, 13, 0, Math.PI * 2);
    c.fillStyle = '#ff3b30';
    c.fill();
    ring(c, x, y, 13, 4, '#ffffff');
  }
}
