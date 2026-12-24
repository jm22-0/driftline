import {
  BoxGeometry,
  Color,
  DataTexture,
  Group,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
  PlaneGeometry,
  Quaternion,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
  DoubleSide,
  Vector3,
} from 'three';
import { PODIUM } from '../game/tuning';
import { type FigureName, paintFigure } from './figures';
import { SignCanvas, textWidth } from './signText';

/*
 * 颁奖台:一座矮台、三级台阶、一面背景墙,三个车手,漫天彩纸。跑完才造,摆在起跑线前面的
 * 赛道上,背对行车方向。原点在台前地面中央,+Z 朝观众。
 */

const DARK: readonly [number, number, number] = [16, 18, 24];
const LIGHT: readonly [number, number, number] = [244, 245, 247];
const RED: readonly [number, number, number] = [206, 32, 36];

/** 台阶:名次、横向位置、高。中间最高,冠军的右手边是亚军。 */
const STEPS = [
  { x: 0, height: 0.62 },
  { x: -1.5, height: 0.4 },
  { x: 1.5, height: 0.26 },
] as const;
const STEP_WIDTH = 1.44;
const POSES: readonly FigureName[] = ['first', 'second', 'third'];

function sign(width: number, height: number, draw: (canvas: SignCanvas) => void): DataTexture {
  const data = new Uint8Array(width * height * 4);
  draw(new SignCanvas(data, width, 0, 0, width, height));
  const texture = new DataTexture(data, width, height, RGBAFormat, UnsignedByteType);
  texture.colorSpace = SRGBColorSpace;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

/** 背景墙:错行重复的字样,像采访背板。 */
function backdrop(): DataTexture {
  return sign(1024, 512, (c) => {
    c.fill(DARK, () => 1);
    c.fill(RED, (_x, y) => (y < 26 ? 1 : 0));
    const words = ['DRIFTLINE', 'GRAND PRIX'];
    for (let row = 0; row < 5; row++) {
      const word = words[row % 2] as string;
      const size = 34;
      const pitch = textWidth(word, size) + 90;
      for (let x = row % 2 === 0 ? 40 : -120; x < 1024; x += pitch) {
        c.text(word, x, 58 + row * 92, size, 0.17, row % 2 === 0 ? LIGHT : [128, 134, 146]);
      }
    }
  });
}

export interface Podium {
  readonly group: Group;
  /** 彩纸跟着时间落。`t` 从颁奖开始算(秒)。 */
  update(t: number): void;
  dispose(): void;
}

/** @param colours 冠亚季军各自的车漆色。 */
export function createPodium(colours: readonly Color[], night: boolean): Podium {
  const P = PODIUM;
  const group = new Group();
  group.name = 'podium';
  const owned: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(x: T): T => {
    owned.push(x);
    return x;
  };
  const add = (geometry: BoxGeometry | PlaneGeometry, material: MeshStandardMaterial, x: number, y: number, z: number): Mesh => {
    const mesh = new Mesh(own(geometry), material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  const glow = night ? 0.35 : 0;
  const carpet = own(new MeshStandardMaterial({ color: 0x23262d, roughness: 0.95 }));
  const white = own(new MeshStandardMaterial({ color: 0xe9ebee, roughness: 0.45 }));
  const steel = own(new MeshStandardMaterial({ color: 0x8c9198, roughness: 0.4, metalness: 0.8 }));

  // 台子往下多伸一截:赛道有坡,不能一头悬空。
  add(new BoxGeometry(P.width, P.deck + 0.6, P.depth), carpet, 0, (P.deck - 0.6) / 2, -P.depth / 2);
  add(new BoxGeometry(P.width + 0.04, 0.09, 0.03), white, 0, P.deck - 0.05, 0.005);
  const wall = own(backdrop());
  const board = own(new MeshStandardMaterial({ map: wall, roughness: 0.7, emissive: 0xffffff, emissiveMap: wall, emissiveIntensity: glow }));
  add(new PlaneGeometry(P.width, P.width / 2), board, 0, P.deck + P.width / 4, -P.depth + 0.1);
  add(new BoxGeometry(P.width, P.width / 2 + 0.1, 0.06), carpet, 0, P.deck + P.width / 4, -P.depth + 0.05);
  for (const side of [-1, 1]) {
    add(new BoxGeometry(0.12, P.width / 2 + P.deck + 0.6, 0.12), steel, side * (P.width / 2), (P.width / 2 + P.deck - 0.6) / 2, -P.depth + 0.06);
  }

  const cloth = own(new MeshStandardMaterial({ vertexColors: true, roughness: 0.72 }));
  STEPS.forEach(({ x, height }, i) => {
    const z = -P.depth * 0.42;
    add(new BoxGeometry(STEP_WIDTH, height, 1.1), white, x, P.deck + height / 2, z);
    const wide = Math.round((128 * STEP_WIDTH) / height);
    const face = own(
      sign(wide, 128, (c) => {
        c.fill(LIGHT, () => 1);
        const text = String(i + 1);
        c.text(text, (wide - textWidth(text, 84)) / 2, 22, 84, 0.2, RED);
      }),
    );
    const label = own(new MeshStandardMaterial({ map: face, roughness: 0.45, emissive: 0xffffff, emissiveMap: face, emissiveIntensity: glow }));
    add(new PlaneGeometry(STEP_WIDTH, height), label, x, P.deck + height / 2, z + 0.556);

    const suit = (colours[i] ?? new Color(0x888888)).clone();
    // 黑车手的衣服不能全黑,看不出褶子。
    const hsl = { h: 0, s: 0, l: 0 };
    suit.getHSL(hsl);
    suit.setHSL(hsl.h, hsl.s, Math.min(0.5, Math.max(0.07, hsl.l)));
    const geometry = paintFigure(POSES[i] as FigureName, [
      new Color(0xb98265),
      suit,
      suit,
      new Color(0x20150d),
      new Color(0x15161a),
      new Color(0xdfe2e6),
      new Color(0xe8eaec),
      new Color(0x07090c),
      new Color(0xc9942c),
    ]);
    if (geometry === null) return;
    own(geometry);
    const driver = new Mesh(geometry, cloth);
    driver.position.set(x, P.deck + height, z + 0.05);
    driver.rotation.y = -x * 0.12;
    driver.castShadow = true;
    driver.receiveShadow = true;
    group.add(driver);
  });

  const paper = own(new PlaneGeometry(0.045, 0.07));
  const shreds = own(new MeshBasicMaterial({ side: DoubleSide, color: night ? 0xb0b0b0 : 0xffffff }));
  const confetti = new InstancedMesh(paper, shreds, P.confetti);
  confetti.frustumCulled = false;
  const tints = [0xd22428, 0xf0f0f0, 0xe0b030, 0x2f6fd0].map((c) => new Color(c));
  for (let i = 0; i < P.confetti; i++) confetti.setColorAt(i, tints[i % tints.length] as Color);
  group.add(confetti);
  const matrix = new Matrix4();
  const at = new Vector3();
  const turn = new Quaternion();
  const axis = new Vector3();
  const one = new Vector3(1, 1, 1);
  const none = new Vector3(0, 0, 0);
  /** 0..1,低差异序列,撒得匀。 */
  const spot = (i: number, k: number): number => (i * k + 0.5) % 1;

  return {
    group,
    update(t) {
      for (let i = 0; i < P.confetti; i++) {
        const born = P.confettiFrom + spot(i, 0.7548777) * P.confettiFor;
        const age = t - born;
        const fall = 0.9 + spot(i, 0.3247179) * 0.5;
        const top = 5.5 + spot(i, 0.2451223) * 2;
        const phase = spot(i, 0.6180339) * 40;
        // 落到台面高度就停着不动。
        const y = Math.max(0.03, top - age * fall);
        const down = (top - y) / fall;
        at.set(
          (spot(i, 0.5698403) - 0.5) * 11 + Math.sin(down * 1.7 + phase) * 0.35,
          y,
          -P.depth + 0.6 + spot(i, 0.8191725) * 8 + Math.cos(down * 1.3 + phase) * 0.3,
        );
        if (at.z < 0 && Math.abs(at.x) < P.width / 2) at.y = Math.max(at.y, P.deck + 0.02);
        axis.set(Math.sin(phase), 0.4, Math.cos(phase)).normalize();
        turn.setFromAxisAngle(axis, down * 6 + phase);
        confetti.setMatrixAt(i, matrix.compose(at, turn, age < 0 ? none : one));
      }
      confetti.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      confetti.dispose();
      for (const x of owned) x.dispose();
      (group.parent as Object3D | null)?.remove(group);
    },
  };
}
