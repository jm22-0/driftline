import { FogExp2, Matrix4, PerspectiveCamera, Quaternion, type Scene, Vector3 } from 'three';
import { clamp, lerp, smoothstep } from '../core/mathx';
import type { TrackLayout } from '../game/trackLayout';
import { LENS, type Pose, widenFor } from './globe';
import type { Region } from './region';

/** 从接手到停在车后面多久(秒)。 */
const SECONDS = 7;
/** 地球在这两个距离(赛道半径的倍数)之间化成真赛道和它周围那一片。再近,地球上的照片就糊了。 */
const FADE_FROM = 7.6;
const FADE_TO = 5;
/** 没有周围那一片时(照片没下到)只能等低一点再换,不然看得见地形的边。 */
const BARE_FROM = 3.9;
const BARE_TO = 1.6;
/** 看得见多远的地(米),和落到多低开始往回收(离地米数的倍数)。 */
const REGION_FAR = 42_000;
/** 雾是给地面视角调的,从高处往下看整张图都是灰的:按离地多远调淡,镜头到地面最多这么厚。晴天雨天一样。 */
const FOG_DEPTH = 0.33;

/** 太阳低,从正上方看地面比刚才的地球暗一截:高处把曝光抬这么多倍,落下来时还回去。 */
const HIGH_EXPOSURE = 1.9;
/** 大白天曝光本来就开得大(超过 `BRIGHT`),太阳也高,只要再抬一点。 */
const BRIGHT = 0.5;
const NOON_EXPOSURE = 1.2;

/** 真赛道和地球上画的那条怎么对应。 */
export interface Placement {
  readonly x: number;
  readonly z: number;
  /** 中心到最远处(米)。 */
  readonly reach: number;
  /** 真赛道比画的那条多转了多少(弧度,从上往下看逆时针)。为了避开逆光,进场时整条转过。 */
  readonly turned: number;
}

export function placement(layout: TrackLayout, outline: Float32Array): Placement {
  const { samples } = layout;
  let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
  // 转过之后外接矩形的中心会挪,所以中心要从画的那条反推:画的那条中心就是原点。
  const far = Math.floor(samples.length / 2);
  const [a, b] = [samples[0], samples[far]];
  if (a === undefined || b === undefined) throw new Error('赛道是空的');
  const drawn = (i: number): readonly [number, number] => [outline[i * 3] ?? 0, outline[i * 3 + 1] ?? 0];
  const [p, q] = [drawn(0), drawn(far)];
  const reach = Math.hypot(b.x - a.x, b.z - a.z) / Math.hypot(q[0] - p[0], q[1] - p[1]);
  // 从上往下看、北在上,x 正方向是西(见 `trackInfo`)。
  const turned = Math.atan2(b.z - a.z, a.x - b.x) - Math.atan2(q[1] - p[1], q[0] - p[0]);
  const [c, s] = [Math.cos(turned), Math.sin(turned)];
  const x = a.x + (p[0] * c - p[1] * s) * reach;
  const z = a.z - (p[0] * s + p[1] * c) * reach;
  for (const at of samples) {
    x0 = Math.min(x0, at.x);
    x1 = Math.max(x1, at.x);
    z0 = Math.min(z0, at.z);
    z1 = Math.max(z1, at.z);
  }
  return { x: clamp(x, x0, x1), z: clamp(z, z0, z1), reach, turned };
}

export interface Flight {
  readonly scene: Scene;
  /** 停在哪个机位上。 */
  readonly goal: PerspectiveCamera;
  readonly car: Vector3;
  readonly where: Placement;
  readonly from: { readonly pose: Pose; readonly speed: number };
  readonly renderer: { toneMappingExposure: number };
  /** 赛道周围那一片,飞完就拆。 */
  readonly region: Region | null;
  readonly draw: (camera: PerspectiveCamera) => void;
  /** 每帧:地球该摆在哪、还剩几成不透明。 */
  readonly globe: (pose: Pose, opacity: number) => void;
}

/**
 * 从地球一路推到车后面,一个镜头到底。
 *
 * 地球上的那条赛道和真赛道用同一个机位(`Pose`:离赛道几个半径、仰多少、朝哪),所以地球
 * 淡掉的时候底下的真赛道正好叠在画的那条线上。距离按对数走:每秒近几成,而不是每秒近几米,
 * 从几千公里到几米才是匀的。
 *
 * 比赛这时还没开始走(主循环没启动),倒计时等镜头到位。按任意键或点一下就快进。
 */
export function flyIn({ renderer, scene, goal, car, where, from, region, draw, globe }: Flight): Promise<void> {
  const camera = goal.clone();
  goal.updateMatrixWorld();
  const back = goal.position.clone().sub(car);
  const length = back.length();
  const low = Math.asin(back.y / length);
  const start = from.pose;
  const high = Math.PI / 2 - start.tilt;
  const begin = Math.PI - (start.turn - where.turned);
  const whole = Math.PI * 2;
  let sweep = (Math.atan2(back.x, back.z) - begin) % whole;
  if (sweep > Math.PI) sweep -= whole;
  if (sweep < -Math.PI) sweep += whole;
  const [l0, l1] = [Math.log(start.distance), Math.log(length / where.reach)];
  const wide = 2 * Math.atan(LENS * Math.sqrt(widenFor(goal.aspect)));
  const fog = scene.fog instanceof FogExp2 ? scene.fog : null;
  const density = fog?.density ?? 0;
  const exposure = renderer.toneMappingExposure;
  const lift = exposure > BRIGHT ? NOON_EXPOSURE : HIGH_EXPOSURE;
  const basis = new Matrix4();
  const [side, up, out, focus] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  const aim = new Quaternion();

  /** `t` 从 0 到 1。返回地球还剩几成不透明。 */
  const place = (t: number): number => {
    // 三次曲线:起步的速度接着地球那边正在推的速度,到头时停稳。
    const [t2, t3] = [t * t, t * t * t];
    const l = l0 * (2 * t3 - 3 * t2 + 1) + from.speed * SECONDS * (t3 - 2 * t2 + t) + l1 * (3 * t2 - 2 * t3);
    const near = clamp((l0 - l) / (l0 - l1), 0, 1);
    const distance = Math.exp(l);
    const r = distance * where.reach;
    const e = lerp(high, low, smoothstep(0.25, 1, near));
    const a = begin + sweep * smoothstep(0.12, 0.97, near);
    const flat = 1 - smoothstep(0, 0.35, near);
    const [x, y] = [start.x * flat, start.y * flat];

    out.set(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
    up.set(-Math.sin(a) * Math.sin(e), Math.cos(e), -Math.cos(a) * Math.sin(e));
    side.crossVectors(up, out);
    // 盯着的点从赛道中心挪到车上。按距离收:画面上看,车是一直往中间走的。
    const off = (1 - smoothstep(0.05, 0.85, near)) * Math.min(1, distance / start.distance);
    focus.set(where.x, car.y, where.z).lerp(car, 1 - off);
    camera.position.copy(focus).addScaledVector(out, r);
    aim.setFromRotationMatrix(basis.makeBasis(side, up, out));
    camera.quaternion.copy(aim).slerp(goal.quaternion, smoothstep(0.75, 1, near));
    camera.fov = lerp((wide * 180) / Math.PI, goal.fov, smoothstep(0.35, 1, near));
    camera.near = Math.max(goal.near, r * 0.02);
    camera.far = Math.max(goal.far, region === null ? r * 6 : Math.min(REGION_FAR, r * 60));
    region?.update(smoothstep(0.1, 0.5, near));
    camera.updateProjectionMatrix();
    // 地球偏在画面一边,真赛道也得偏同样多。
    camera.projectionMatrix.elements[8] = -x;
    camera.projectionMatrix.elements[9] = -y;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    camera.updateMatrixWorld();
    if (fog !== null) fog.density = Math.min(density, FOG_DEPTH / r);

    renderer.toneMappingExposure = exposure * lerp(lift, 1, smoothstep(0.35, 0.95, near));

    const opacity = region === null ? smoothstep(Math.log(BARE_TO), Math.log(BARE_FROM), l) : smoothstep(Math.log(FADE_TO), Math.log(FADE_FROM), l);
    // 中心往车那边挪了多少,地球上也跟着挪:换成画面上的偏移最省事。
    const shown = 1 / (distance * LENS * Math.sqrt(widenFor(goal.aspect)));
    const [dx, dz] = [(where.x - focus.x) / where.reach, (where.z - focus.z) / where.reach];
    const [right, forward] = [dx * side.x + dz * side.z, -(dx * Math.sin(a) + dz * Math.cos(a))];
    globe(
      {
        distance,
        tilt: Math.PI / 2 - e,
        turn: Math.PI - a + where.turned,
        x: x + (right * shown) / goal.aspect,
        y: y + forward * shown * Math.sin(e),
      },
      opacity,
    );
    return opacity;
  };

  return new Promise<void>((resolve) => {
    let time = 0;
    let last = 0;
    let skipped = false;
    const skip = (): void => {
      skipped = true;
    };
    window.addEventListener('keydown', skip);
    window.addEventListener('pointerdown', skip);
    const frame = (now: number): void => {
      // 头几帧上传贴图会卡;按墙钟走镜头就跳过去了。
      time += last === 0 ? 1 / 60 : Math.min((now - last) / 1000, 1 / 20) * (skipped ? 5 : 1);
      last = now;
      const t = Math.min(1, time / SECONDS);
      // 地球还盖着的时候底下不用画。
      if (place(t) < 1) draw(camera);
      if (t < 1) {
        requestAnimationFrame(frame);
        return;
      }
      window.removeEventListener('keydown', skip);
      window.removeEventListener('pointerdown', skip);
      if (fog !== null) fog.density = density;
      region?.dispose();
      resolve();
    };
    requestAnimationFrame(frame);
  });
}

/** 把画布现在这一帧留在上面再淡掉。换机位(追尾 → 座舱)时用,免得硬切。 */
export function dissolve(canvas: HTMLCanvasElement, parent: HTMLElement): void {
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  copy.className = 'view-dissolve';
  copy.getContext('2d')?.drawImage(canvas, 0, 0);
  parent.append(copy);
  copy.addEventListener('animationend', () => copy.remove());
}
