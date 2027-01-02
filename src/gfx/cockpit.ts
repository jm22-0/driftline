import {
  BackSide,
  Box3,
  BufferAttribute,
  type BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  HalfFloatType,
  LinearMipmapLinearFilter,
  MathUtils,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  type Material,
  type MeshStandardMaterial,
  type Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Quaternion,
  RepeatWrapping,
  type Scene,
  Shape,
  ShapeGeometry,
  type Texture,
  TextureLoader,
  Vector2,
  Vector3,
  WebGLRenderTarget,
  type WebGLRenderer,
} from 'three';
import { COCKPIT, DAMAGE_LOOK } from '../game/tuning';
import type { CabinShift } from './carStyles';
import { CockpitScreens } from './cockpitScreens';
import { hash2 } from './craft';

/*
 * 第一人称看到的座舱。模型由 `tools/blender/cockpit.py` 生成(自己建的,不是现成素材),
 * 照 Alpine A110 的内饰照片做;皮纹、碳纤维这些贴图仍然在这里用代码画,按材质名接上去。
 *
 * 从车外隔着玻璃看的那一套(`carInterior.ts`)只做轮廓,进第一人称才换成这一套,所以追尾
 * 视角和对手车一次绘制都不多花。加载失败就留在原来那套里,照样能开。
 *
 * 坐标都是车体坐标:+X 是车左,+Z 是车头,驾驶位在左。
 */

const X = 0.3;
/** 轮心和轮面后仰角,同建模脚本。 */
const HUB = new Vector3(X, 0.335, 0.27);
const TILT = 0.36;
/** 袖口在方向盘局部坐标里的位置,右手的 x 取反。 */
const WRIST = new Vector3(0.2335, -0.0625, -0.115);
/** 上臂、前臂长度(米)。 */
const UPPER = 0.32;
const FORE = 0.31;

export interface CockpitModel {
  readonly scene: Object3D;
  readonly occlusion: Texture;
  /** 实拍的皮革和麂皮(CC0);缺哪张就用代码画的。 */
  readonly leather: Scan | null;
  readonly suede: Scan | null;
}

interface Scan {
  readonly normal: Texture;
  readonly rough: Texture | null;
  /** 贴图一张对应实物多少米。 */
  readonly metres: number;
}

export interface MirrorOutline {
  /** 镜片中心(左侧,车体坐标)和轮廓。 */
  readonly centre: Vector3;
  readonly points: readonly Vector2[];
  readonly halfWidth: number;
  readonly halfHeight: number;
}

async function loadScan(baseUrl: string, name: string, metres: number): Promise<Scan | null> {
  try {
    const loader = new TextureLoader();
    const [normal, rough] = await Promise.all(['nor_gl', 'rough'].map((kind) => loader.loadAsync(`${baseUrl}textures/${name}_${kind}.jpg`)));
    if (normal === undefined || rough === undefined) return null;
    for (const t of [normal, rough]) {
      t.wrapS = RepeatWrapping;
      t.wrapT = RepeatWrapping;
      t.anisotropy = 8;
    }
    return { normal, rough, metres };
  } catch (error) {
    console.warn('座舱贴图加载失败,退回程序化:', name, error);
    return null;
  }
}

/** 异步加载;拿不到就返回 null,第一人称退回原来的内饰。 */
export async function loadCockpit(baseUrl: string): Promise<CockpitModel | null> {
  if (typeof document === 'undefined') return null;
  try {
    // 解码器只有这里用,拆成单独的包,不拖慢首屏。
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
      import('three/examples/jsm/loaders/GLTFLoader.js'),
      import('three/examples/jsm/libs/meshopt_decoder.module.js'),
    ]);
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const [gltf, occlusion, leather, suede] = await Promise.all([
      loader.loadAsync(`${baseUrl}models/cockpit.glb`),
      new TextureLoader().loadAsync(`${baseUrl}models/cockpit-ao.webp`),
      loadScan(baseUrl, 'brown_leather', COCKPIT.leatherTile),
      loadScan(baseUrl, 'scuba_suede', COCKPIT.suedeTile),
    ]);
    occlusion.flipY = false;
    occlusion.channel = 1;
    occlusion.anisotropy = 4;
    return { scene: gltf.scene, occlusion, leather, suede };
  } catch (error) {
    console.warn('精细座舱加载失败,第一人称用简单内饰:', error);
    return null;
  }
}

function tiled(data: Uint8Array<ArrayBuffer>, n: number): DataTexture {
  const texture = new DataTexture(data, n, n);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

/** 高度场 → 可平铺的法线贴图。 */
function normalMap(n: number, strength: number, height: (x: number, y: number) => number): DataTexture {
  const field = new Float32Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) field[y * n + x] = height(x, y);
  const at = (x: number, y: number): number => field[((y + n) % n) * n + ((x + n) % n)] as number;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = (at(x - 1, y) - at(x + 1, y)) * strength;
      const dy = (at(x, y - 1) - at(x, y + 1)) * strength;
      const l = Math.hypot(dx, dy, 1);
      const o = (y * n + x) * 4;
      data[o] = Math.round((dx / l) * 127.5 + 127.5);
      data[o + 1] = Math.round((dy / l) * 127.5 + 127.5);
      data[o + 2] = Math.round((1 / l) * 127.5 + 127.5);
      data[o + 3] = 255;
    }
  }
  return tiled(data, n);
}

/** 皮纹:不规则的小格子,格子之间是细沟。 */
function leatherGrain(): DataTexture {
  const n = 128;
  const cell = 8;
  const wrap = n / cell;
  return normalMap(n, 0.8, (x, y) => {
    const cx = Math.floor(x / cell);
    const cy = Math.floor(y / cell);
    let best = 9;
    let second = 9;
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        const gx = (cx + i + wrap) % wrap;
        const gy = (cy + j + wrap) % wrap;
        const d = Math.hypot((cx + i + hash2(gx, gy, 11)) * cell - x, (cy + j + hash2(gx, gy, 12)) * cell - y) / cell;
        if (d < best) {
          second = best;
          best = d;
        } else if (d < second) second = d;
      }
    }
    return Math.min(1, (second - best) * 2.6);
  });
}

/** 斜纹碳纤维:2×2 斜纹,一格是一束丝。颜色和法线各一张。 */
export function carbonWeave(): { readonly map: DataTexture; readonly normal: DataTexture } {
  const n = 64;
  const tow = n / 4;
  const warp = (x: number, y: number): boolean => (((Math.floor(x / tow) + Math.floor(y / tow)) % 4) + 4) % 4 < 2;
  const across = (x: number, y: number): number => ((warp(x, y) ? x : y) % tow) / tow;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const along = Math.floor(warp(x, y) ? x : y);
      const v = (warp(x, y) ? 1 : 0.42) * (0.82 + 0.18 * hash2(along, warp(x, y) ? 1 : 2, 5)) * (0.75 + 0.25 * Math.sin(across(x, y) * Math.PI));
      const o = (y * n + x) * 4;
      data.fill(Math.round(v * 255), o, o + 3);
      data[o + 3] = 255;
    }
  }
  return { map: tiled(data, n), normal: normalMap(n, 1.6, (x, y) => Math.sin(across(x, y) * Math.PI)) };
}

/** 盒式投影的 uv,单位是米:模型里只带遮蔽贴图那套 uv。 */
export function detailUv(g: BufferGeometry, scale = 1): void {
  const p = g.getAttribute('position');
  const n = g.getAttribute('normal');
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i));
    const ay = Math.abs(n.getY(i));
    const az = Math.abs(n.getZ(i));
    const sideways = ax > ay && ax > az;
    const upward = !sideways && ay > az;
    uv[i * 2] = (sideways ? p.getZ(i) : p.getX(i)) * scale;
    uv[i * 2 + 1] = (upward ? p.getZ(i) : p.getY(i)) * scale;
  }
  const baked = g.getAttribute('uv');
  if (baked !== undefined) g.setAttribute('uv1', baked);
  g.setAttribute('uv', new BufferAttribute(uv, 2));
}

/** 手套上每个点在方向盘坐标里的位置(米)。模型里的坐标是压缩过的,要乘回来。 */
function gloveAt(g: BufferGeometry, mesh: Mesh): void {
  const p = g.getAttribute('position');
  const at = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    at[i * 3] = Math.abs(p.getX(i) * mesh.scale.x + mesh.position.x);
    at[i * 3 + 1] = p.getY(i) * mesh.scale.y + mesh.position.y;
    at[i * 3 + 2] = p.getZ(i) * mesh.scale.z + mesh.position.z;
  }
  g.setAttribute('gloveAt', new BufferAttribute(at, 3));
}

/** 手套的拼块:手背一块跟车色走,白包边,边上一圈明线;指节处一道道压缝。 */
function panelGlove(material: MeshPhysicalMaterial, paint: Color): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms['panelTone'] = { value: paint };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 gloveAt;\nvarying vec3 vGlove;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlove = gloveAt;');
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', 'uniform vec3 panelTone;\nvarying vec3 vGlove;\nvoid main() {')
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        {
          // 沿手背从腕到指根,往里是手心。
          float along = vGlove.z + 0.35 * (vGlove.y + 0.02);
          float back = vGlove.x - 0.218;
          float edge = min(min(along + 0.074, -0.014 - along), back);
          float aa = max(fwidth(edge), 1e-5);
          float panel = smoothstep(-aa, aa, edge);
          float piping = panel * (1.0 - smoothstep(0.0016 - aa, 0.0016 + aa, edge));
          float thread = panel * (1.0 - smoothstep(0.0004, 0.0004 + aa, abs(edge - 0.0038))) * step(0.35, fract((vGlove.y + vGlove.z + vGlove.x) * 260.0));
          diffuseColor.rgb = mix(diffuseColor.rgb, panelTone * 0.5, panel);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.2), max(piping, thread * 0.7));
          float crease = 1.0 - smoothstep(0.0005, 0.0014, abs(fract((vGlove.z + 0.004) / 0.011) - 0.5) * 0.011);
          diffuseColor.rgb *= 1.0 - 0.6 * crease * step(-0.008, vGlove.z);
        }`,
      );
  };
  material.customProgramCacheKey = () => 'glove-panel';
}

/** 一根手臂:布料模拟出来的静止形状,加上每个顶点归前臂多少。 */
interface Arm {
  readonly side: number;
  readonly shoulder: Vector3;
  readonly skins: readonly Skin[];
}

interface Skin {
  readonly restPosition: Float32Array;
  readonly restNormal: Float32Array;
  /** 0 = 全跟上臂,1 = 全跟前臂;肘部一段渐变,不会折出硬棱。 */
  readonly weight: Float32Array;
  readonly position: BufferAttribute;
  readonly normal: BufferAttribute;
}

const Z_AXIS = new Vector3(0, 0, 1);
const wrist = new Vector3();
const reach = new Vector3();
const pole = new Vector3();
const elbow = new Vector3();
const upperTurn = new Quaternion();
const foreTurn = new Quaternion();
const vertex = new Vector3();
const bent = new Vector3();
const wheelSpin = new Quaternion();
const wheelTilt = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), TILT);

/** 前轮转角 → 方向盘转角(弧度)。小角度按传动比,大角度收住,手不会拧成麻花。 */
export function wheelAngle(steerAngle: number): number {
  return COCKPIT.wheelMax * Math.tanh((steerAngle * COCKPIT.wheelRatio) / COCKPIT.wheelMax);
}

interface Mirror {
  readonly mesh: Mesh;
  readonly target: WebGLRenderTarget;
  readonly camera: PerspectiveCamera;
  /** 相机位置(车体坐标)和往外偏的角度。 */
  readonly eye: Vector3;
  readonly turn: Quaternion;
}

function flipWinding(geometry: BufferGeometry): void {
  const index = geometry.getIndex();
  if (index === null) return;
  const flipped = index.clone();
  for (let i = 0; i < index.count; i += 3) {
    flipped.setX(i, index.getX(i + 1));
    flipped.setX(i + 1, index.getX(i));
  }
  geometry.setIndex(flipped);
}

/** 按 `elbow`、`wrist` 把一根手臂的顶点摆到位。 */
function bendArm(arm: Arm): void {
  const mirror = arm.side;
  upperTurn.setFromUnitVectors(reach.set(REST_UPPER.x * mirror, REST_UPPER.y, REST_UPPER.z), pole.subVectors(elbow, arm.shoulder).normalize());
  pole.subVectors(wrist, elbow);
  // 够不着时把前臂拉长一点,总比手腕断开好。
  const stretch = pole.length() / FORE;
  foreTurn.setFromUnitVectors(reach.set(REST_FORE.x * mirror, REST_FORE.y, REST_FORE.z), pole.normalize());
  const ex = X + (REST_ELBOW.x - X) * mirror;
  for (const skin of arm.skins) {
    const { restPosition, restNormal, weight } = skin;
    const to = skin.position.array as Float32Array;
    const normals = skin.normal.array as Float32Array;
    for (let i = 0; i < weight.length; i++) {
      const o = i * 3;
      const w = weight[i] as number;
      // 两段都绕肘转:肘是两根骨头唯一的公共点。
      const x = (restPosition[o] as number) - ex;
      const y = (restPosition[o + 1] as number) - REST_ELBOW.y;
      const z = (restPosition[o + 2] as number) - REST_ELBOW.z;
      vertex.set(x, y, z).applyQuaternion(upperTurn);
      bent.set(x, y, z).applyQuaternion(foreTurn);
      bent.addScaledVector(pole, Math.max(0, bent.dot(pole)) * (stretch - 1));
      vertex.lerp(bent, w).add(elbow).toArray(to, o);
      vertex.fromArray(restNormal, o).applyQuaternion(upperTurn);
      bent.fromArray(restNormal, o).applyQuaternion(foreTurn);
      vertex.lerp(bent, w).normalize().toArray(normals, o);
    }
    skin.position.needsUpdate = true;
    skin.normal.needsUpdate = true;
  }
}

/** 两段骨骼解肘的位置:手肘往下、往外弯。 */
function solveElbow(shoulder: Vector3, hand: Vector3, side: number, out: Vector3): void {
  reach.subVectors(hand, shoulder);
  const span = Math.min(reach.length(), (UPPER + FORE) * 0.995);
  reach.normalize();
  const along = (UPPER * UPPER - FORE * FORE + span * span) / (2 * span);
  pole.set(side * 0.55, -1, 0);
  pole.addScaledVector(reach, -pole.dot(reach)).normalize();
  out.copy(shoulder).addScaledVector(reach, along).addScaledVector(pole, Math.sqrt(Math.max(0, UPPER * UPPER - along * along)));
}

/** 手臂的静止姿势(左臂,车体坐标),和建模脚本里是同一组数。 */
const REST_SHOULDER = new Vector3(X + 0.2, COCKPIT.eyeHeight - 0.2, COCKPIT.eyeZ + 0.01);
const REST_WRIST = WRIST.clone().applyAxisAngle(new Vector3(1, 0, 0), TILT).add(HUB);
const REST_ELBOW = new Vector3();
solveElbow(REST_SHOULDER, REST_WRIST, 1, REST_ELBOW);
const REST_UPPER = new Vector3().subVectors(REST_ELBOW, REST_SHOULDER).normalize();
const REST_FORE = new Vector3().subVectors(REST_WRIST, REST_ELBOW).normalize();

/** 车内镜吊杆的根部,和框住镜子的盒子(车体坐标)。 */
const MIRROR_ROOT = new Vector3(0, COCKPIT.mirrorHeight + 0.06, COCKPIT.mirrorZ + 0.02);
const MIRROR_BOX = new Box3(new Vector3(-0.13, COCKPIT.mirrorHeight - 0.06, COCKPIT.mirrorZ - 0.08), new Vector3(0.13, COCKPIT.mirrorHeight + 0.2, COCKPIT.mirrorZ + 0.12));

export class Cockpit {
  readonly group = new Group();
  readonly screens: CockpitScreens;

  private readonly wheel = new Group();
  private readonly arms: Arm[] = [];
  private readonly mirrors: Mirror[] = [];
  /** 车内镜连外壳,绕吊杆根部转。 */
  private readonly innerMirror = new Group();
  private readonly mirrorRain = { value: new Vector2() };
  private readonly materials: MeshPhysicalMaterial[] = [];
  private readonly surroundings = new Quaternion();
  private readonly turned = new Quaternion();
  /** 拍车内反射图的位置,车体坐标。 */
  private readonly inner = new Vector3();
  private reflection: WebGLRenderTarget | null = null;
  private posed = Number.NaN;
  private turnTaken = 1;

  /**
   * @param outside 从车外看的那套内饰和车手,进第一人称时藏掉。
   * @param liner 车顶和立柱的内衬:形状跟着车壳走,这里只换料子。
   * @param paint 车身颜色,门板框用。
   * @param outline 车外后视镜的镜片。
   */
  constructor(
    model: CockpitModel,
    private readonly outside: readonly Object3D[],
    liner: Mesh,
    paint: Color,
    track: readonly { readonly x: number; readonly z: number }[],
    outline: MirrorOutline,
    shift: CabinShift = { y: 0, z: 0, width: 1 },
    /** 这款车多出来的东西(防滚架、副驾),车体坐标。 */
    extra: Group | null = null,
    stage = false,
  ) {
    this.group.name = 'cockpit';
    this.group.position.set(0, shift.y, shift.z);
    this.group.scale.x = shift.width;
    this.inner.set(0, 0.6 + shift.y, -0.12 + shift.z);
    this.dress(model, paint);
    this.upholster(liner);

    const part = (name: string): Object3D => {
      const found = model.scene.getObjectByName(name);
      if (found === undefined) throw new Error(`座舱模型里没有 ${name}`);
      return found;
    };
    const still = part('still');
    this.group.add(still, part('seat'), part('seat_driver'));

    this.wheel.add(part('wheel'));
    this.wheel.name = 'steering';
    this.wheel.position.copy(HUB);
    this.group.add(this.wheel);

    this.group.add(part('body'));
    const sleeve = part('arm');
    for (const side of [1, -1]) this.arms.push(this.makeArm(sleeve, side));
    this.addMirrors(outline);
    this.hangMirror(still);

    if (extra !== null) {
      // 座舱挪过、收窄过,这些是按车壳量的,要还原。
      extra.position.set(0, -shift.y, -shift.z);
      extra.scale.x = 1 / shift.width;
      extra.traverse((child) => {
        if (child instanceof Mesh && child.material instanceof MeshPhysicalMaterial) this.materials.push(child.material);
      });
      this.group.add(extra);
    }

    this.screens = new CockpitScreens(track, stage);
    this.addScreen('cluster', this.screens.cluster, 0.3, 0.135, new Vector3(X, 0.4, 0.4522), 0);
    this.addScreen('centre', this.screens.centre, 0.184, 0.108, new Vector3(0, 0.405, 0.4512), 0.16);

    this.steer(0);
    this.show(false);
  }

  /** 进出第一人称:精细座舱和隔着玻璃看的那套二选一。 */
  show(on: boolean): void {
    this.group.visible = on;
    for (const part of this.outside) part.visible = !on;
  }

  /** 方向盘转角(弧度,正 = 左转)。手跟着圈走,手臂用两段骨骼现解。每帧调用,不分配对象。 */
  steer(angle: number): void {
    // 轮面朝 −z:从驾驶员看过去的逆时针,是绕局部 z 的负方向。
    wheelSpin.setFromAxisAngle(Z_AXIS, -angle);
    this.wheel.quaternion.copy(wheelTilt).multiply(wheelSpin);
    if (Math.abs(angle - this.posed) < 1e-4) return;
    this.posed = angle;
    for (const arm of this.arms) {
      wrist.set(WRIST.x * arm.side, WRIST.y, WRIST.z).applyQuaternion(this.wheel.quaternion).add(HUB);
      solveElbow(arm.shoulder, wrist, arm.side, elbow);
      bendArm(arm);
    }
  }

  /** 车顶塌了 `roof`(0..1)、往 `side` 那边歪:车内镜吊在顶棚上,跟着掉、跟着拧。 */
  crushRoof(roof: number, side: number): void {
    const { mirrorDrop, mirrorTwist } = DAMAGE_LOOK;
    this.innerMirror.position.set(0, MIRROR_ROOT.y - mirrorDrop * roof, MIRROR_ROOT.z);
    this.innerMirror.rotation.set(mirrorTwist * 0.35 * roof, mirrorTwist * 0.3 * side * roof, mirrorTwist * side * roof);
  }

  /** 把车内镜的外壳从固定件里拆出来,和镜片挂到同一个转轴上。模型里整车固定件是一个网格。 */
  private hangMirror(still: Object3D): void {
    this.innerMirror.name = 'inner-mirror';
    const hold = new Group();
    hold.position.copy(MIRROR_ROOT).negate();
    this.innerMirror.add(hold);
    const glass = this.mirrors[0]?.mesh;
    if (glass !== undefined) hold.add(glass);
    // 只要相对座舱的位置:这时候座舱整组已经按车型挪过了。
    this.group.updateMatrixWorld(true);
    const toCabin = this.group.matrixWorld.clone().invert();
    const meshes: Mesh[] = [];
    still.traverse((child) => {
      if (child instanceof Mesh) meshes.push(child);
    });
    for (const mesh of meshes) {
      const geometry = mesh.geometry as BufferGeometry;
      const index = geometry.getIndex();
      if (index === null) continue;
      const place = toCabin.clone().multiply(mesh.matrixWorld);
      const p = geometry.getAttribute('position');
      const mine: number[] = [];
      const rest: number[] = [];
      for (let i = 0; i < index.count; i += 3) {
        let inside = true;
        for (let k = 0; k < 3 && inside; k++) inside = MIRROR_BOX.containsPoint(vertex.fromBufferAttribute(p, index.getX(i + k)).applyMatrix4(place));
        (inside ? mine : rest).push(index.getX(i), index.getX(i + 1), index.getX(i + 2));
      }
      if (mine.length === 0) continue;
      const housing = geometry.clone();
      housing.setIndex(mine);
      const piece = new Mesh(housing, mesh.material as Material);
      piece.applyMatrix4(place);
      piece.receiveShadow = true;
      hold.add(piece);
      geometry.setIndex(rest);
    }
    this.group.add(this.innerMirror);
    this.crushRoof(0, 1);
  }

  /** 左臂直接用,右臂沿驾驶位中线镜像;顶点换成浮点数,每次摆姿势都从静止形状重新算。 */
  private makeArm(source: Object3D, side: number): Arm {
    source.updateMatrixWorld(true);
    const skins: Skin[] = [];
    source.traverse((child) => {
      if (!(child instanceof Mesh)) return;
      const geometry = (child.geometry as BufferGeometry).clone();
      const from = geometry.getAttribute('position');
      const facing = geometry.getAttribute('normal');
      const n = from.count;
      const restPosition = new Float32Array(n * 3);
      const restNormal = new Float32Array(n * 3);
      const weight = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        vertex.fromBufferAttribute(from, i).applyMatrix4(child.matrixWorld);
        vertex.x += X;
        // 沿骨头量到肘的有符号距离,上臂一侧为负。
        const past = bent.subVectors(vertex, REST_ELBOW).dot(pole.addVectors(REST_UPPER, REST_FORE).normalize());
        weight[i] = MathUtils.smoothstep(past, -0.055, 0.055);
        restPosition.set([X + (vertex.x - X) * side, vertex.y, vertex.z], i * 3);
        vertex.fromBufferAttribute(facing, i).normalize();
        restNormal.set([vertex.x * side, vertex.y, vertex.z], i * 3);
      }
      if (side < 0) flipWinding(geometry);
      const position = new BufferAttribute(restPosition.slice(), 3).setUsage(DynamicDrawUsage);
      const normal = new BufferAttribute(restNormal.slice(), 3).setUsage(DynamicDrawUsage);
      geometry.setAttribute('position', position);
      geometry.setAttribute('normal', normal);
      const mesh = new Mesh(geometry, child.material as MeshStandardMaterial);
      mesh.receiveShadow = true;
      // 顶点一直在动,包围球只按静止姿势算过一次。
      mesh.frustumCulled = false;
      this.group.add(mesh);
      skins.push({ restPosition, restNormal, weight, position, normal });
    });
    return { side, shoulder: new Vector3(X + side * 0.2, REST_SHOULDER.y, REST_SHOULDER.z), skins };
  }

  /** 车内镜和两边的后视镜:往后看的小相机画到贴图上。 */
  private addMirrors(outline: MirrorOutline): void {
    const lean = new Matrix4().makeTranslation(0, COCKPIT.mirrorHeight, COCKPIT.mirrorZ).multiply(new Matrix4().makeRotationY(-0.34)).multiply(new Matrix4().makeRotationX(0.14));
    const inner = new Shape();
    const [w, h, r] = [0.098, 0.0235, 0.019];
    for (const [sx, sy, a] of [[1, 1, 0], [-1, 1, 1], [-1, -1, 2], [1, -1, 3]] as const) inner.absarc(sx * (w - r), sy * (h - r), r, (a * Math.PI) / 2, ((a + 1) * Math.PI) / 2, false);
    this.mirrors.push(this.addMirror(inner, w, h, lean.multiply(new Matrix4().makeTranslation(0, 0, -0.0016)), 768, new Vector3(0, 0.72, -2.3), 0, 8.5));
    for (const side of [1, -1]) {
      const oval = new Shape(outline.points.map((p) => new Vector2(p.x * side, p.y)));
      const at = new Matrix4().makeTranslation((outline.centre.x * side) / this.group.scale.x, outline.centre.y - this.group.position.y, outline.centre.z - this.group.position.z);
      this.mirrors.push(this.addMirror(oval, outline.halfWidth, outline.halfHeight, at, 384, new Vector3(1.05 * side, 0.55, -0.9), side * 0.13, 17));
    }
  }

  private addMirror(shape: Shape, w: number, h: number, at: Matrix4, pixels: number, eye: Vector3, outward: number, fov: number): Mirror {
    const geometry = new ShapeGeometry(shape, 8);
    const p = geometry.getAttribute('position');
    const uv = geometry.getAttribute('uv');
    // 往后看的相机,画面右边是车的左边;按车体 x 贴上去,正好就是镜像。
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / (2 * w) + 0.5, p.getY(i) / (2 * h) + 0.5);
    const target = new WebGLRenderTarget(pixels, Math.round((pixels * h) / w), { type: HalfFloatType, samples: 4 });
    const material = new MeshBasicMaterial({ map: target.texture, side: DoubleSide });
    material.color.setScalar(COCKPIT.mirrorTint);
    if (outward !== 0) this.rainOnMirror(material, w, h);
    const mesh = new Mesh(geometry, material);
    mesh.applyMatrix4(at);
    this.group.add(mesh);
    const camera = new PerspectiveCamera(fov, w / h, 0.2, 700);
    return { mesh, target, camera, eye, turn: new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), outward) };
  }

  /** 外后视镜的镜片上挂水珠:每颗把倒影掰弯一点,边上一圈暗。车内镜淋不到。 */
  private rainOnMirror(material: MeshBasicMaterial, w: number, h: number): void {
    material.onBeforeCompile = (shader) => {
      shader.uniforms['mirrorRain'] = this.mirrorRain;
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `#include <common>
          // (雨多大, 秒)
          uniform vec2 mirrorRain;
          float dropHash(vec2 p) {
            vec3 q = fract(vec3(p.xyx) * 0.1031);
            q += dot(q, q.yzx + 33.33);
            return fract((q.x + q.y) * q.z);
          }
          // xy 是往哪边掰,z 是盖住没有。
          vec3 mirrorDrops(vec2 p, float size, float keep, float seed) {
            vec2 q = p / size;
            vec2 cell = floor(q);
            float slot = dropHash(cell + seed);
            if (slot > keep * min(1.0, mirrorRain.x * 1.6)) return vec3(0.0);
            float beat = floor(mirrorRain.y * 0.16 + slot * 9.0);
            vec2 mid = vec2(dropHash(cell + beat + seed), dropHash(cell - beat + seed + 5.0));
            vec2 d = (fract(q) - (0.4 + 0.2 * mid)) / (0.18 + 0.2 * mid.x);
            float l = length(d);
            return vec3(d, 1.0 - smoothstep(0.85, 1.0, l));
          }`,
        )
        .replace(
          '#include <map_fragment>',
          /* glsl */ `vec2 onGlass = (vMapUv - 0.5) * vec2(${(2 * w).toFixed(4)}, ${(2 * h).toFixed(4)});
          vec3 big = mirrorDrops(onGlass + vec2(0.0, mirrorRain.y * 0.0012), 0.0105, 0.4, 3.0);
          vec3 bead = big.z > 0.02 ? big : mirrorDrops(onGlass, 0.0052, 0.42, 37.0);
          vec2 bent = vMapUv - bead.xy * bead.z * vec2(0.16, 0.24);
          diffuseColor *= texture2D(map, clamp(bent, 0.01, 0.99));
          diffuseColor.rgb *= 1.0 - bead.z * 0.55 * smoothstep(0.45, 1.0, dot(bead.xy, bead.xy));`,
        );
    };
    material.customProgramCacheKey = () => `mirror-rain-${w.toFixed(4)}-${h.toFixed(4)}`;
  }

  wetMirrors(strength: number, seconds: number): void {
    this.mirrorRain.value.set(strength, seconds % 1000);
  }

  /** 外后视镜撞松了镜片就对不准、撞掉了就没有:都不画。 */
  showSideMirrors(left: boolean, right: boolean): void {
    const [, a, b] = this.mirrors;
    if (a !== undefined) a.mesh.visible = left;
    if (b !== undefined) b.mesh.visible = right;
  }

  /**
   * 重画后视镜。车内镜每帧画,两边的隔帧轮流 —— 它们小,慢一帧看不出来。
   * 画的时候藏掉自己的车:小相机就放在车尾后面。
   */
  renderMirrors(renderer: WebGLRenderer, scene: Scene, car: Object3D): void {
    if (!this.group.visible) return;
    this.turnTaken = 3 - this.turnTaken;
    const first = this.reflection === null;
    if (first) this.captureSurroundings(renderer, scene, car);
    // 反射图是按拍的那一刻的车头方向拍的,跟着车转才不会错位。
    this.turned.copy(car.quaternion).multiply(this.surroundings);
    for (const m of this.materials) m.envMapRotation.setFromQuaternion(this.turned);
    const shadows = renderer.shadowMap.autoUpdate;
    const before = renderer.getRenderTarget();
    renderer.shadowMap.autoUpdate = false;
    car.visible = false;
    for (let i = 0; i < this.mirrors.length; i++) {
      if (i !== 0 && i !== this.turnTaken && !first) continue;
      const m = this.mirrors[i] as Mirror;
      if (!m.mesh.visible) continue;
      m.camera.position.copy(m.eye).applyQuaternion(car.quaternion).add(car.position);
      m.camera.quaternion.copy(car.quaternion).multiply(m.turn);
      renderer.setRenderTarget(m.target);
      renderer.clear();
      renderer.render(scene, m.camera);
    }
    car.visible = true;
    renderer.setRenderTarget(before);
    renderer.shadowMap.autoUpdate = shadows;
  }

  /** 按材质名接上代码画的细节贴图和遮蔽贴图。 */
  private dress(model: CockpitModel, paint: Color): void {
    const weave = carbonWeave();
    const fuzz = normalMap(64, 0.9, (x, y) => hash2(x, y, 21));
    const leather = model.leather ?? { normal: leatherGrain(), rough: null, metres: 0.025 };
    const suede = model.suede ?? { normal: fuzz, rough: null, metres: 0.045 };
    const made = new Map<string, MeshPhysicalMaterial>();
    const repeated = (texture: Texture, metres: number): Texture => {
      const copy = texture.clone();
      copy.repeat.setScalar(1 / metres);
      copy.needsUpdate = true;
      return copy;
    };
    const cover = (m: MeshPhysicalMaterial, scan: Scan, metres: number, depth: number): void => {
      m.normalMap = repeated(scan.normal, metres);
      m.normalScale = new Vector2(depth, depth);
      if (scan.rough !== null) m.roughnessMap = repeated(scan.rough, metres);
    };
    const finish = (source: MeshStandardMaterial): MeshPhysicalMaterial => {
      const known = made.get(source.name);
      if (known !== undefined) return known;
      const name = source.name;
      const material = new MeshPhysicalMaterial();
      material.name = name;
      material.color.copy(name === 'paint' ? paint : source.color);
      material.roughness = source.roughness;
      material.metalness = source.metalness;
      // 菱格和针脚展开后是几千个小碎片,烘不出准的遮蔽,接上就是一块死黑。
      material.aoMap = name === 'quilt' || name === 'thread' ? null : model.occlusion;
      material.aoMapIntensity = COCKPIT.occlusion;
      if (name === 'leather' || name === 'quilt') {
        cover(material, leather, leather.metres, 1.8);
        material.roughness = 0.72;
      } else if (name === 'plastic') {
        cover(material, leather, leather.metres * 0.6, 1);
        material.roughness = 0.85;
      } else if (name === 'suede' || name === 'glove' || name === 'suit' || name === 'belt' || name === 'carpet') {
        cover(material, name === 'carpet' ? { normal: fuzz, rough: null, metres: 0.07 } : suede, name === 'carpet' ? 0.07 : suede.metres, name === 'suit' ? 2.4 : 1.8);
        // 绒面擦边的地方泛一层亮,这一层没有就是塑料。
        material.sheen = 1;
        material.sheenRoughness = 0.55;
        // 比赛服和手套是黑的:一整块蓝的手在黑方向盘上像充气玩具。
        if (name === 'glove' || name === 'suit') material.color.setRGB(0.014, 0.0145, 0.017);
        material.sheenColor.copy(material.color).lerp(new Color(1, 1, 1), name === 'glove' ? 0.03 : 0.07);
        if (name === 'glove') panelGlove(material, paint);
      } else if (name === 'carbon') {
        material.map = repeated(weave.map, 1 / 70);
        material.color.setScalar(0.07);
        material.normalMap = repeated(weave.normal, 1 / 70);
        material.normalScale = new Vector2(0.35, 0.35);
        material.metalness = 0.4;
      }
      if (name === 'carbon' || name === 'paint') {
        material.clearcoat = 1;
        material.clearcoatRoughness = 0.06;
      }
      made.set(name, material);
      this.materials.push(material);
      return material;
    };
    const seen = new Set<BufferGeometry>();
    model.scene.traverse((child) => {
      if (!(child instanceof Mesh)) return;
      const geometry = child.geometry as BufferGeometry;
      if (!seen.has(geometry)) {
        seen.add(geometry);
        detailUv(geometry, child.scale.x);
        if ((child.material as Material).name === 'glove') gloveAt(geometry, child);
      }
      child.material = finish(child.material as MeshStandardMaterial);
      child.receiveShadow = true;
    });
  }

  /**
   * 在驾驶舱里原地拍一张环境反射,只拍一次。全局那张反射图是空旷天空下的,拿来用的话
   * 车顶底下每样东西都反着一整片蓝天 —— 看着就是一屋子塑料。车里拍的这张自带车顶、立柱的
   * 遮挡,光只从车窗进来。
   */
  private captureSurroundings(renderer: WebGLRenderer, scene: Scene, car: Object3D): void {
    const maker = new PMREMGenerator(renderer);
    this.reflection = maker.fromScene(scene, 0, 0.03, 3000, { position: this.inner.applyQuaternion(car.quaternion).add(car.position) });
    maker.dispose();
    this.surroundings.copy(car.quaternion).invert();
    for (const m of this.materials) {
      m.envMap = this.reflection.texture;
      m.envMapIntensity = COCKPIT.envLight;
      m.needsUpdate = true;
    }
  }

  /** 顶棚和立柱包上和遮阳板一样的绒布。 */
  private upholster(liner: Mesh): void {
    const suede = this.materials.find((m) => m.name === 'suede');
    if (suede === undefined || !Array.isArray(liner.material)) return;
    const cloth = suede.clone();
    cloth.name = 'headliner';
    cloth.side = BackSide;
    cloth.aoMap = null;
    cloth.color.setScalar(0.035);
    this.materials.push(cloth);
    detailUv(liner.geometry);
    liner.material = liner.material.map((m: Material) => (m.visible ? cloth : m));
  }

  private addScreen(name: string, map: Texture, w: number, h: number, at: Vector3, tilt: number): void {
    const mesh = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ map }));
    mesh.material.color.setScalar(COCKPIT.screenGlow);
    mesh.name = name;
    // 先朝驾驶员(−z),再跟着屏幕外壳后仰。
    mesh.rotation.set(-tilt, Math.PI, 0, 'XYZ');
    mesh.position.copy(at);
    this.group.add(mesh);
  }
}
