import {
  type MeshDepthMaterial,
  BoxGeometry,
  BufferGeometry,
  Color,
  Group,
  BufferAttribute,
  InstancedBufferAttribute,
  InstancedMesh,
  LatheGeometry,
  LOD,
  type Camera,
  PerspectiveCamera,
  Vector2,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
  Quaternion,
  SphereGeometry,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Course } from '../game/course';
import type { PitLane } from '../game/pitLane';
import { clamp } from '../core/mathx';
import { CAMERA, CROWD_DETAIL } from '../game/tuning';
import { castWith } from './detail';
import { type CrowdSpot, hash01, limb, personGeometry, pick, zoned } from './crowd';
import { type FigureName, figure } from './figures';
import type { Bleacher } from './venue';
import { movingShadow, SCENE_MOTION } from './sceneMotion';
import { pitCrew } from './pitCrew';
import { type Seating, STAND_TIER_RISE, STAND_TIER_RUN } from './startFacilities';

/*
 * 看台和围栏边的人,精细版:近处是自建的人物模型,远处是简模;主看台从一张贴图换成一排排
 * 椅子和坐着的人。沿赛道分段,每段一个 LOD。
 *
 * 只在真显卡上用(`fillStands`):几百万个三角形,软件渲染吃不消。那边还是 `crowd.ts` 的老样子。
 */

/** 怎么动。`neck`:脖子多高,以上跟着车转头;`hop`:蹦多高;`clap`:手拍开多远;`arms`:举着的手晃多远;`whole`:整个人跟着转。 */
interface Pose {
  readonly figure: FigureName;
  readonly seated: boolean;
  readonly armsUp: boolean;
  readonly neck: number;
  readonly hop: number;
  readonly clap: number;
  readonly arms: number;
  readonly whole: number;
}

const POSES = {
  stand: { figure: 'fan_stand', seated: false, armsUp: false, neck: 1.42, hop: 0.03, clap: 0, arms: 0, whole: 0.35 },
  cheer: { figure: 'fan_cheer', seated: false, armsUp: true, neck: 1.42, hop: 0.17, clap: 0, arms: 0.13, whole: 0.35 },
  clap: { figure: 'fan_clap', seated: false, armsUp: false, neck: 1.42, hop: 0.05, clap: 0.1, arms: 0, whole: 0.35 },
  phone: { figure: 'fan_phone', seated: false, armsUp: false, neck: 1.42, hop: 0, clap: 0, arms: 0, whole: 1 },
  folded: { figure: 'fan_folded', seated: false, armsUp: false, neck: 1.42, hop: 0, clap: 0, arms: 0, whole: 0.3 },
  sit: { figure: 'fan_sit', seated: true, armsUp: false, neck: 1.0, hop: 0, clap: 0, arms: 0, whole: 0.12 },
  sitClap: { figure: 'fan_sit_clap', seated: true, armsUp: false, neck: 1.0, hop: 0.02, clap: 0.09, arms: 0, whole: 0.15 },
  sitCheer: { figure: 'fan_sit_cheer', seated: true, armsUp: true, neck: 1.0, hop: 0.05, clap: 0, arms: 0.12, whole: 0.15 },
} as const satisfies Record<string, Pose>;
export type FanPose = keyof typeof POSES;

export interface Fan {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly height: number;
  readonly pose: FanPose;
  readonly shirt: number;
  /** 队服的颜色(线性);不给就按 `shirt` 从观众的衣服里挑。 */
  readonly colour?: readonly [number, number, number];
  /** 0..1,肤色、发色、动作节奏都从它来,远近两套模型才是同一个人。 */
  readonly who: number;
}

export interface Seat {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  /** 哪个颜色的区。 */
  readonly block: number;
}

/** 按比例挑姿势。`shares` 是累计概率。 */
function draw(shares: readonly (readonly [FanPose, number])[], t: number): FanPose {
  for (const [pose, upTo] of shares) if (t < upTo) return pose;
  return shares[0]?.[0] ?? 'stand';
}

/** 围栏边站着的人。 */
export function standingFans(course: Course, people: readonly CrowdSpot[]): Fan[] {
  return people.map((s, i) => ({
    x: s.x,
    y: course.groundHeightAt(s.x, s.z) + s.lift,
    z: s.z,
    yaw: s.yaw,
    height: s.height,
    pose: draw(CROWD_DETAIL.standing, hash01(i, 3, 301)),
    shirt: s.tint,
    who: hash01(i, 4, 301),
  }));
}

/** 这个座位上有没有人、是什么样的人。 */
function sitDown(fans: Fan[], x: number, y: number, z: number, yaw: number, k: number, tier: number, salt: number): void {
  if (hash01(k, tier, salt) >= CROWD_DETAIL.taken) return;
  const pose = draw(CROWD_DETAIL.seated, hash01(k, tier, salt + 1));
  // 站起来的人在椅子前面,不能站在椅子里。
  const step = POSES[pose].seated ? 0 : 0.2;
  fans.push({
    x: x + Math.sin(yaw) * step,
    y,
    z: z + Math.cos(yaw) * step,
    yaw: yaw + (hash01(k, tier, salt + 2) - 0.5) * 0.3,
    height: 0.93 + 0.13 * hash01(k, tier, salt + 3),
    pose,
    shirt: hash01(k, tier, salt + 4),
    who: hash01(k, tier, salt + 5),
  });
}

/** 弯外独立的临时看台:不跟着赛道拐,一整座是直的。 */
export function fillBleacher(stand: Bleacher, salt: number): { seats: Seat[]; fans: Fan[] } {
  const seats: Seat[] = [];
  const fans: Fan[] = [];
  const c = Math.cos(stand.yaw);
  const s = Math.sin(stand.yaw);
  const yaw = stand.yaw + Math.PI;
  const across = Math.floor((stand.w - 0.4) / CROWD_DETAIL.seatPitch);
  for (let k = 0; k < across; k++) {
    if (k % CROWD_DETAIL.aisleEvery === CROWD_DETAIL.aisleEvery - 1) continue;
    const lx = (k + 0.5 - across / 2) * CROWD_DETAIL.seatPitch;
    for (let tier = 0; tier < stand.tiers; tier++) {
      const lz = -stand.half + (tier + 0.5) * STAND_TIER_RUN;
      const x = stand.x + lx * c + lz * s;
      const y = stand.y + stand.front + tier * STAND_TIER_RISE;
      const z = stand.z - lx * s + lz * c;
      seats.push({ x, y, z, yaw, block: salt + Math.floor(k / CROWD_DETAIL.aisleEvery) });
      sitDown(fans, x, y, z, yaw, k, tier, salt);
    }
  }
  return { seats, fans };
}

/** 一段看台的椅子,和坐在上面的人。 */
export function fillSeats(course: Course, seating: Seating, salt: number): { seats: Seat[]; fans: Fan[] } {
  const { samples, spacing } = course.layout;
  const n = samples.length;
  const { rows, side, tiers, front, out = 0 } = seating;
  const seats: Seat[] = [];
  const fans: Fan[] = [];
  const across = Math.floor(((rows.length - 1) * spacing - 0.4) / CROWD_DETAIL.seatPitch);
  for (let k = 0; k < across; k++) {
    // 每隔一段留一条上下走的过道。
    if (k % CROWD_DETAIL.aisleEvery === CROWD_DETAIL.aisleEvery - 1) continue;
    const t = (0.2 + (k + 0.5) * CROWD_DETAIL.seatPitch) / spacing;
    const i = Math.floor(t);
    const f = t - i;
    const [rowA, rowB] = [rows[i] ?? 0, rows[i + 1] ?? 0];
    const a = samples[((rowA % n) + n) % n];
    const b = samples[((rowB % n) + n) % n];
    if (a === undefined || b === undefined) continue;
    // 台阶是在两行采样之间拉直的,椅子也得按同样的直线摆。
    const baseOf = (row: number): number => (typeof seating.base === 'number' ? seating.base : seating.base(row));
    const [baseA, baseB] = [baseOf(rowA), baseOf(rowB)];
    // `extra`:从看台的基线再往外多远。基线跟着护墙走,两行可能不一样。
    const point = (extra: number): readonly [number, number] => [
      (a.x - a.tangentZ * side * (baseA + extra)) * (1 - f) + (b.x - b.tangentZ * side * (baseB + extra)) * f,
      (a.z + a.tangentX * side * (baseA + extra)) * (1 - f) + (b.z + b.tangentX * side * (baseB + extra)) * f,
    ];
    const foot = (s: typeof a, base: number): number => course.groundHeightAt(s.x - s.tangentZ * side * base, s.z + s.tangentX * side * base);
    const ground = foot(a, baseA) * (1 - f) + foot(b, baseB) * f;
    const tx = a.tangentX * (1 - f) + b.tangentX * f;
    const tz = a.tangentZ * (1 - f) + b.tangentZ * f;
    const yaw = Math.atan2(side * tz, -side * tx);
    for (let tier = 0; tier < tiers; tier++) {
      const [x, z] = point(out + (tier + 0.5) * STAND_TIER_RUN);
      const y = ground + front + tier * STAND_TIER_RISE;
      seats.push({ x, y, z, yaw, block: Math.floor(k / CROWD_DETAIL.aisleEvery) });
      sitDown(fans, x, y, z, yaw, k, tier, salt);
    }
  }
  return { seats, fans };
}

/** 按顺序把挨着的归成一段,每段不超过 `reach` 米。 */
export function chunk<T extends { readonly x: number; readonly z: number }>(items: readonly T[], reach: number): T[][] {
  const out: T[][] = [];
  let head: T | undefined;
  for (const item of items) {
    if (head === undefined || Math.hypot(item.x - head.x, item.z - head.z) > reach) {
      out.push([]);
      head = item;
    }
    out[out.length - 1]?.push(item);
  }
  return out;
}

/** 远处坐着的人。 */
function seatedGeometry(armsUp: boolean): BufferGeometry {
  const head = new SphereGeometry(0.1, 7, 5);
  head.scale(0.9, 1.15, 1);
  head.translate(0, 1.19, -0.12);
  const torso = limb([0, 0.48, -0.16], [0, 1.0, -0.14], 0.17, 0.19);
  torso.translate(0, 0, 0.14);
  torso.scale(1.05, 1, 0.7);
  torso.translate(0, 0, -0.14);
  const parts = [
    zoned(torso, () => 1),
    zoned(head, (_x, y, z) => (y > 1.24 || (z < -0.15 && y > 1.14) ? 3 : 0)),
  ];
  for (const s of [-1, 1]) {
    parts.push(zoned(limb([s * 0.09, 0.5, -0.14], [s * 0.14, 0.5, 0.28], 0.08, 0.065), () => 2));
    parts.push(zoned(limb([s * 0.14, 0.5, 0.26], [s * 0.14, 0, 0.18], 0.06, 0.05), () => 2));
    const elbow: [number, number, number] = armsUp ? [s * 0.32, 1.17, -0.1] : [s * 0.27, 0.73, -0.06];
    parts.push(zoned(limb([s * 0.2, 0.96, -0.13], elbow, 0.055, 0.045), () => 1));
    parts.push(zoned(limb(elbow, armsUp ? [s * 0.29, 1.46, -0.07] : [s * 0.12, 0.62, 0.14], 0.04, 0.032), () => 0));
  }
  return mergeGeometries(parts) ?? new BufferGeometry();
}

function motion(p: Pose): string {
  const f = (v: number): string => v.toFixed(3);
  return /* glsl */ `
#ifdef USE_INSTANCING
{
  vec3 at = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
  vec3 toCar = uCrowdFocus - at;
  float close = 1.0 - smoothstep(25.0, 85.0, length(toCar.xz));
  float seed = fract(who * 7.31);
  float mood = smoothstep(0.1, 0.8, seed) * (0.3 + 0.7 * close);
  float beat = uCrowdTime * (5.5 + 3.0 * who) + who * 40.0;
  float high = clamp(transformed.y / 1.6, 0.0, 1.2);
  // 眼睛跟着车走,身子跟着转一点。
  vec2 local = vec2(dot(toCar, normalize(instanceMatrix[0].xyz)), dot(toCar, normalize(instanceMatrix[2].xyz)));
  float look = clamp(atan(local.x, max(local.y, 0.5)), -1.15, 1.15) * (1.0 - smoothstep(60.0, 140.0, length(toCar.xz)));
  float head = smoothstep(${f(p.neck)}, ${f(p.neck + 0.08)}, transformed.y) * (1.0 - smoothstep(0.13, 0.18, abs(transformed.x)));
  float turn = look * mix(${f(p.whole)} * smoothstep(${f(p.seated ? 0.5 : 0.1)}, ${f(p.seated ? 0.8 : 1.0)}, transformed.y), 1.0, head);
  float pivot = ${f(p.seated ? -0.15 : 0)};
  float c = cos(turn);
  float s = sin(turn);
  vec2 xz = vec2(transformed.x, transformed.z - pivot);
  transformed.xz = vec2(xz.x * c + xz.y * s, xz.y * c - xz.x * s + pivot);
  ${p.clap > 0 ? `float palms = smoothstep(${f(p.seated ? -0.02 : 0.1)}, ${f(p.seated ? 0.14 : 0.27)}, position.z) * smoothstep(${f(p.neck - 0.36)}, ${f(p.neck - 0.24)}, position.y) * (1.0 - head);
  transformed.x += sign(position.x) * palms * ${f(p.clap)} * abs(sin(beat * 1.3)) * step(0.2, mood);` : ''}
  ${p.arms > 0 ? `float raised = smoothstep(${f(p.neck + 0.02)}, ${f(p.neck + 0.42)}, position.y) * smoothstep(0.16, 0.24, abs(position.x));
  transformed.x += sin(beat * 0.8) * ${f(p.arms)} * raised * (0.4 + mood);
  transformed.y -= abs(cos(beat * 0.8)) * 0.05 * raised;` : ''}
  transformed.y += abs(sin(beat)) * ${f(p.hop)} * mood;
  transformed.x += sin(beat * 0.5) * 0.03 * mood * high * high;
  transformed.z += sin(uCrowdTime * (0.7 + who) + who * 20.0) * 0.02 * high;
}
#endif`;
}

function fanMaterial(p: Pose, name: string): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ roughness: 0.82, metalness: 0 });
  const move = motion(p);
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uCrowdTime'] = SCENE_MOTION.time;
    shader.uniforms['uCrowdFocus'] = SCENE_MOTION.focus;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float zone;\nattribute float who;\nuniform float uCrowdTime;\nuniform vec3 uCrowdFocus;\nvarying vec3 vWear;\nvarying float vCloth;\nflat varying float vWho;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvWear = position;\nvCloth = abs(zone - 1.0) < 0.5 ? 1.0 : 0.0;\nvWho = who;${move}`)
      .replace(
        '#include <color_vertex>',
        /* glsl */ `#include <color_vertex>
#ifdef USE_INSTANCING_COLOR
{
  float h1 = fract(who * 61.803 + 0.13);
  float h2 = fract(who * 75.487 + 0.37);
  float h3 = fract(who * 56.984 + 0.71);
  if (zone < 0.5) vColor.rgb = mix(vec3(0.14, 0.075, 0.045), vec3(0.56, 0.36, 0.26), sqrt(h1));
  else if (zone > 6.5) vColor.rgb = vec3(0.01);
  else if (zone > 4.5) vColor.rgb = h1 < 0.4 ? vec3(0.5, 0.5, 0.48) : h1 < 0.7 ? vec3(0.03) : vec3(0.42, 0.03, 0.03);
  else if (zone > 3.5) vColor.rgb = h3 < 0.5 ? vec3(0.45) : vec3(0.03);
  else if (zone > 2.5) vColor.rgb = mix(vec3(0.015, 0.012, 0.01), vec3(0.22, 0.14, 0.07), h2 * h2);
  else if (zone > 1.5) vColor.rgb = h3 < 0.45 ? vec3(0.045, 0.065, 0.12) : mix(vec3(0.03), vec3(0.3, 0.26, 0.2), h3 * h3);
}
#endif`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWear;\nvarying float vCloth;\nflat varying float vWho;')
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        if (vCloth > 0.5) {
          // 衣服不全是素色:条纹、胸前印花、拼色袖子、敞着的外套。
          float cut = fract(vWho * 91.7);
          float chest = vWear.y - ${(p.neck - 0.2).toFixed(3)};
          vec3 second = fract(vWho * 37.1) < 0.6 ? vec3(0.62) : vec3(0.025);
          float fade = 1.0 - smoothstep(0.01, 0.04, fwidth(vWear.y));
          float print = 0.0;
          if (cut < 0.14) print = smoothstep(0.35, 0.5, abs(fract(vWear.y * 11.0) - 0.5)) * mix(0.5, 1.0, fade);
          else if (cut < 0.4) print = vWear.z > 0.0 ? step(max(abs(vWear.x) - 0.075, abs(chest) - 0.045), 0.0) : 0.0;
          else if (cut < 0.55) print = step(0.185, abs(vWear.x));
          else if (cut < 0.72) print = vWear.z > 0.0 ? step(abs(vWear.x), 0.05 + 0.12 * max(0.0, 0.1 - chest)) : 0.0;
          diffuseColor.rgb = mix(diffuseColor.rgb, second, print * 0.85);
        }`,
      );
  };
  material.customProgramCacheKey = () => `driftline-fan-${name}`;
  return material;
}

/** 一把折叠椅。 */
function seatGeometry(): BufferGeometry {
  const pan = new BoxGeometry(0.43, 0.04, 0.38);
  pan.translate(0, 0.41, -0.17);
  const back = new BoxGeometry(0.43, 0.36, 0.035);
  back.rotateX(-0.12);
  back.translate(0, 0.63, -0.375);
  const post = new BoxGeometry(0.05, 0.4, 0.05);
  post.translate(0, 0.2, -0.25);
  return mergeGeometries([pan, back, post]) ?? new BufferGeometry();
}

/**
 * 百米外的人:削了肩的身子、圆头、腿。原来是三个方盒子,一片观众像打翻的积木。
 * 顶点色是肤色、头发和裤子,衣服交给实例颜色。
 */
function speckGeometry(): BufferGeometry {
  const body = new LatheGeometry([new Vector2(0.15, 0.44), new Vector2(0.155, 0.6), new Vector2(0.215, 0.92), new Vector2(0.17, 1.02), new Vector2(0.05, 1.07)], 6).scale(1, 1, 0.62).translate(0, 0, -0.13);
  const parts: [BufferGeometry, (y: number) => readonly [number, number, number]][] = [[body, () => [1, 1, 1]]];
  for (const s of [-1, 1]) {
    parts.push([limb([s * 0.22, 0.95, -0.12], [s * 0.24, 0.6, 0.04], 0.05, 0.04), () => [0.9, 0.9, 0.9]]);
    parts.push([limb([s * 0.09, 0.47, -0.12], [s * 0.12, 0.46, 0.26], 0.075, 0.06), () => [0.06, 0.065, 0.08]]);
    parts.push([limb([s * 0.12, 0.46, 0.25], [s * 0.12, 0.05, 0.2], 0.055, 0.05), () => [0.05, 0.055, 0.07]]);
  }
  const head = new SphereGeometry(0.105, 6, 5).scale(0.9, 1.15, 1).translate(0, 1.18, -0.12);
  parts.push([head, (y) => (y > 1.2 ? [0.05, 0.035, 0.025] : [0.36, 0.24, 0.18])]);
  for (const [g, colour] of parts) {
    const at = g.getAttribute('position');
    const colours = new Float32Array(at.count * 3);
    for (let i = 0; i < at.count; i++) colours.set(colour(at.getY(i)), i * 3);
    g.setAttribute('color', new BufferAttribute(colours, 3));
  }
  return mergeGeometries(parts.map(([g]) => g)) ?? new BufferGeometry();
}

/** 按画面上有多大换模型,不是按离多远:长焦镜头里两百米外的人也有半个巴掌高。 */
class LensLod extends LOD {
  override update(camera: Camera): void {
    if (!(camera instanceof PerspectiveCamera)) return super.update(camera);
    const zoom = camera.zoom;
    camera.zoom = zoom * clamp(Math.tan((CAMERA.fovBase * Math.PI) / 360) / Math.tan((camera.fov * Math.PI) / 360), 1, CROWD_DETAIL.lens);
    super.update(camera);
    camera.zoom = zoom;
  }
}

const m = new Matrix4();
const q = new Quaternion();
const up = new Vector3(0, 1, 0);
const p = new Vector3();
const size = new Vector3();
const tint = new Color();

/** 共用顶点、各带各的实例属性。 */
function share(source: BufferGeometry): BufferGeometry {
  const g = new BufferGeometry();
  for (const name of ['position', 'normal', 'zone']) {
    const attribute = source.getAttribute(name);
    if (attribute !== undefined) g.setAttribute(name, attribute);
  }
  g.setIndex(source.getIndex());
  // 外框一起带上:不然几百份拷贝各自把几千个顶点再扫一遍。
  if (source.boundingSphere === null) source.computeBoundingSphere();
  g.boundingSphere = source.boundingSphere?.clone() ?? null;
  return g;
}

export function createFans(groups: readonly { readonly fans: readonly Fan[]; readonly seats: readonly Seat[] }[]): Group {
  const root = new Group();
  root.name = 'fans';
  const materials = new Map<FanPose, MeshStandardMaterial>();
  const shadows = new Map<FanPose, MeshDepthMaterial>();
  const low = { up: personGeometry(true), down: personGeometry(false), sitUp: seatedGeometry(true), sitDown: seatedGeometry(false) };
  const bench = seatGeometry();
  const block = new BoxGeometry(0.43, 0.42, 0.3).translate(0, 0.6, -0.28);
  const speck = speckGeometry();
  const cloth = new MeshStandardMaterial({ roughness: 0.9, vertexColors: true });
  const plastic = new MeshStandardMaterial({ roughness: 0.48, metalness: 0 });

  const crew = (fans: readonly Fan[], centre: Vector3, fine: boolean): Group => {
    const group = new Group();
    for (const name of Object.keys(POSES) as FanPose[]) {
      const here = fans.filter((fan) => fan.pose === name);
      if (here.length === 0) continue;
      const pose: Pose = POSES[name];
      const plain = pose.seated ? (pose.armsUp ? low.sitUp : low.sitDown) : pose.armsUp ? low.up : low.down;
      const geometry = share((fine ? figure(pose.figure) : null) ?? plain);
      geometry.setAttribute('who', new InstancedBufferAttribute(Float32Array.from(here, (fan) => fan.who), 1));
      let material = materials.get(name);
      if (material === undefined) materials.set(name, (material = fanMaterial(pose, name)));
      const mesh = new InstancedMesh(geometry, material, here.length);
      here.forEach((fan, i) => {
        const girth = 0.94 + 0.16 * hash01(Math.floor(fan.who * 1e6), 1, 78);
        p.set(fan.x, fan.y, fan.z).sub(centre);
        m.compose(p, q.setFromAxisAngle(up, fan.yaw + (hash01(Math.floor(fan.who * 1e6), 3, 80) - 0.5) * 0.7), size.set(girth, fan.height, girth));
        mesh.setMatrixAt(i, m);
        const c = fan.colour ?? pick<readonly [number, number, number]>(CROWD_DETAIL.shirts, fan.shirt);
        const fade = fan.colour === undefined ? 0.8 + 0.35 * hash01(Math.floor(fan.who * 1e6), 2, 79) : 1;
        mesh.setColorAt(i, tint.setRGB(c[0] * fade, c[1] * fade, c[2] * fade));
      });
      mesh.castShadow = true;
      // 坐在看台里的人,影子落在自己脚下的座位上,走远了就看不出来。
      const cast = share(plain);
      // 每个人的节拍跟着 `who` 走,影子那份网格也得有,不然全场影子同一个拍子。
      cast.setAttribute('who', geometry.getAttribute('who'));
      let shadow = shadows.get(name);
      if (shadow === undefined) shadows.set(name, (shadow = movingShadow(`fan-${name}`, 'attribute float who;', motion(pose))));
      mesh.customDepthMaterial = shadow;
      castWith(mesh, cast, 0);
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      group.add(mesh);
    }
    return group;
  };

  const specks = (fans: readonly Fan[], centre: Vector3): InstancedMesh => {
    const mesh = new InstancedMesh(speck, cloth, fans.length);
    fans.forEach((fan, i) => {
      const tall = POSES[fan.pose].seated ? 1 : 1.4;
      m.compose(p.set(fan.x, fan.y, fan.z).sub(centre), q.setFromAxisAngle(up, fan.yaw), size.set(1, fan.height * tall, 1));
      mesh.setMatrixAt(i, m);
      const c = fan.colour ?? pick<readonly [number, number, number]>(CROWD_DETAIL.shirts, fan.shirt);
      mesh.setColorAt(i, tint.setRGB(c[0], c[1], c[2]));
    });
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    return mesh;
  };

  for (const { fans, seats } of groups) {
    for (const part of chunk(fans, CROWD_DETAIL.chunk)) {
      const centre = new Vector3();
      for (const fan of part) centre.add(p.set(fan.x, fan.y, fan.z));
      centre.divideScalar(part.length);
      const lod = new LensLod();
      lod.position.copy(centre);
      lod.addLevel(crew(part, centre, true), 0);
      lod.addLevel(crew(part, centre, false), CROWD_DETAIL.near, 0.08);
      lod.addLevel(specks(part, centre), CROWD_DETAIL.far, 0.08);
      root.add(lod);
    }
    for (const part of chunk(seats, CROWD_DETAIL.chunk)) {
      const centre = new Vector3();
      for (const seat of part) centre.add(p.set(seat.x, seat.y, seat.z));
      centre.divideScalar(part.length);
      const lod = new LensLod();
      lod.position.copy(centre);
      for (const [shape, from] of [[bench, 0], [block, CROWD_DETAIL.near]] as const) {
        const mesh = new InstancedMesh(shape, plastic, part.length);
        part.forEach((seat, i) => {
          m.compose(p.set(seat.x, seat.y, seat.z).sub(centre), q.setFromAxisAngle(up, seat.yaw), size.set(1, 1, 1));
          mesh.setMatrixAt(i, m);
          const [r, g, b] = pick<readonly [number, number, number]>(CROWD_DETAIL.seatColours, hash01(seat.block, 6, 301));
          mesh.setColorAt(i, tint.setRGB(r, g, b));
        });
        mesh.receiveShadow = true;
        mesh.computeBoundingSphere();
        lod.addLevel(mesh, from, 0.08);
      }
      lod.name = 'stand-seats';
      root.add(lod);
    }
  }
  return root;
}

/** 把简版观众和看台贴图换成精细版。人物模型没加载上就什么都不换。 */
export function fillStands(scene: Object3D, course: Course | null, pit: PitLane | null): void {
  const crowd = scene.getObjectByName('crowd');
  if (course === null || crowd === undefined || figure('fan_sit') === null || scene.getObjectByName('fans') !== undefined) return;
  const groups: { fans: Fan[]; seats: Seat[] }[] = [
    { fans: standingFans(course, (crowd.userData['people'] ?? []) as CrowdSpot[]), seats: [] },
  ];
  for (const name of ['crowd-people', 'crowd-people-cheer']) {
    const plain = crowd.getObjectByName(name);
    if (plain !== undefined) plain.visible = false;
  }
  scene.traverse((child) => {
    const bleachers = child.userData['bleachers'] as readonly Bleacher[] | undefined;
    for (const stand of bleachers ?? []) groups.push(fillBleacher(stand, 400 + 10 * groups.length));
    const seating = child.userData['seating'] as readonly Seating[] | undefined;
    if (!(child instanceof Mesh) || (seating === undefined && child.name !== 'venue-seats')) return;
    for (const stand of seating ?? []) groups.push(fillSeats(course, stand, 400 + 10 * groups.length));
    // 台阶露出来了:贴图换成素水泥。
    const steps = child.material as MeshStandardMaterial;
    steps.map?.dispose();
    steps.map = null;
    steps.color.setRGB(0.3, 0.3, 0.29);
    steps.needsUpdate = true;
  });
  if (pit !== null) groups.push({ fans: pitCrew(course, pit), seats: [] });
  crowd.add(createFans(groups));
}
