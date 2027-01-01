import {
  Color, CylinderGeometry, DataTexture, InstancedMesh, LinearFilter, LinearMipmapLinearFilter, Group, Matrix4, MeshStandardMaterial, type Object3D, Quaternion, RepeatWrapping,
  RGBAFormat, SRGBColorSpace, TextureLoader, Vector3,
} from 'three';
import { plantHash } from '../core/hash';
import type { Course } from '../game/course';
import { rowCurvature } from '../game/corners';
import { STAGE_LOOK } from '../game/tuning';
import { vanish } from './detail';

/*
 * 林道边码着的原木:采伐道改的赛段(威尔士、芬兰)隔一段就有一垛,等着车来拉。
 * 码在坎外头,车碰不到。
 */

export interface LogPile {
  x: number;
  z: number;
  row: number;
  /** 顺着路的方向(单位向量)。 */
  tx: number;
  tz: number;
  seed: number;
}

/** 木头多长(米);一垛最底下几根、码几层。 */
const LENGTH = 4.6;
const BASE = 9;
const LAYERS = 6;

/** 码在哪儿。纯函数,给单测。 */
export function planTimber(course: Course, theme: string, zones: readonly { x: number; z: number; r: number }[]): LogPile[] {
  if (theme === '荒漠') return [];
  const { samples, spacing } = course.layout;
  const piles: LogPile[] = [];
  const step = Math.round(STAGE_LOOK.timberEvery / spacing);
  for (let slot = 1; slot * step < samples.length - step / 2; slot++) {
    const row = slot * step + Math.floor((plantHash(slot, 1, 461) - 0.5) * step * 0.7);
    const s = samples[row];
    // 弯里不码:挡视线,车也停不下来装。
    if (s === undefined || rowCurvature(course, row) > 1 / 90) continue;
    const side = plantHash(slot, 2, 461) < 0.5 ? -1 : 1;
    const d = side * (course.outerHalfWidth + STAGE_LOOK.timberOut);
    const x = s.x - s.tangentZ * d;
    const z = s.z + s.tangentX * d;
    if (course.surfaceEdgeDistance(x, z) < STAGE_LOOK.timberOut - 1 || zones.some((o) => (o.x - x) ** 2 + (o.z - z) ** 2 < (o.r + 4) ** 2)) continue;
    piles.push({ x, z, row, tx: s.tangentX, tz: s.tangentZ, seed: slot });
  }
  return piles;
}

/** 锯开的那一头:年轮、心材偏红、边上一圈树皮。 */
function ringPixels(side: number): Uint8Array {
  const data = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const [dx, dy] = [(x + 0.5) / side * 2 - 1.05, (y + 0.5) / side * 2 - 0.97];
      const wobble = 0.03 * Math.sin(Math.atan2(dy, dx) * 5) + 0.02 * Math.sin(Math.atan2(dy, dx) * 11 + 1);
      const r = Math.hypot(dx, dy) * (1 + wobble);
      const ring = 0.5 + 0.5 * Math.sin(r * 62 + 3 * Math.sin(r * 9));
      const grain = plantHash(x, y, 462);
      const heart = r < 0.5 ? 1 : 0;
      const v = (0.8 + 0.16 * ring) * (0.9 + 0.2 * grain);
      const bark = r > 0.95 ? 0.3 : 1;
      data.set([Math.round((206 - 18 * heart) * v * bark), Math.round((164 - 34 * heart) * v * bark), Math.round((108 - 30 * heart) * v * bark), 255], (y * side + x) * 4);
    }
  }
  return data;
}

export function createTimber(course: Course, piles: readonly LogPile[]): Group {
  const group = new Group();
  group.name = 'timber';
  if (piles.length === 0) return group;
  const bark = new MeshStandardMaterial({ color: new Color(0.2, 0.14, 0.09), roughness: 1 });
  bark.name = 'timber-bark';
  const rings = new DataTexture(ringPixels(64), 64, 64, RGBAFormat);
  rings.colorSpace = SRGBColorSpace;
  rings.generateMipmaps = true;
  rings.minFilter = LinearMipmapLinearFilter;
  rings.magFilter = LinearFilter;
  rings.needsUpdate = true;
  const cut = new MeshStandardMaterial({ map: rings, roughness: 0.9 });
  const shape = new CylinderGeometry(0.94, 1, LENGTH, 14, 1).rotateX(Math.PI / 2);
  const m = new Matrix4();
  const q = new Quaternion();
  const roll = new Quaternion();
  const ahead = new Vector3();
  const across = new Vector3();
  const up = new Vector3();
  const at = new Vector3();
  const scale = new Vector3();
  const tint = new Color();
  const forward = new Vector3(0, 0, 1);
  for (const pile of piles) {
    const total = Array.from({ length: LAYERS }, (_, l) => BASE - l).reduce((a, b) => a + b, 0);
    const mesh = new InstancedMesh(shape, [bark, cut, cut], total);
    const y0 = course.groundHeightAt(pile.x - pile.tx * 2, pile.z - pile.tz * 2);
    const y1 = course.groundHeightAt(pile.x + pile.tx * 2, pile.z + pile.tz * 2);
    ahead.set(pile.tx * 4, y1 - y0, pile.tz * 4).normalize();
    across.set(-pile.tz, 0, pile.tx);
    up.crossVectors(ahead, across);
    if (up.y < 0) up.negate();
    const low = Math.min(...[-1.6, 0, 1.6].map((d) => course.groundHeightAt(pile.x + across.x * d, pile.z + across.z * d)));
    let i = 0;
    for (let l = 0; l < LAYERS; l++) {
      for (let k = 0; k < BASE - l; k++) {
        const h = (salt: number): number => plantHash(pile.seed * 97 + l * 11 + k, salt, 463);
        const r = 0.17 + 0.05 * h(1);
        at.set(pile.x, low + 0.14, pile.z)
          .addScaledVector(across, (k - (BASE - l - 1) / 2) * 0.395 + (h(2) - 0.5) * 0.04)
          .addScaledVector(up, l * 0.345 + (h(3) - 0.5) * 0.03)
          .addScaledVector(ahead, (h(4) - 0.5) * 0.5);
        q.setFromUnitVectors(forward, ahead).multiply(roll.setFromAxisAngle(forward, h(5) * 6.28));
        mesh.setMatrixAt(i, m.compose(at, q, scale.set(r, r, 0.94 + 0.12 * h(6))));
        const v = 0.75 + 0.5 * h(7);
        mesh.setColorAt(i, tint.setRGB(v, v * (0.96 + 0.06 * h(8)), v * (0.9 + 0.12 * h(9))));
        i++;
      }
    }
    mesh.name = 'timber';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    vanish(mesh, STAGE_LOOK.boulderReach, true);
    group.add(mesh);
  }
  return group;
}

/** 树皮换成实拍的。 */
export async function barkTimber(scene: Object3D, baseUrl: string): Promise<void> {
  const mesh = scene.getObjectByName('timber')?.children[0];
  const bark = mesh instanceof InstancedMesh && Array.isArray(mesh.material) ? mesh.material[0] : undefined;
  if (!(bark instanceof MeshStandardMaterial)) return;
  try {
    const map = await new TextureLoader().loadAsync(`${baseUrl}models/trees/fir-bark.webp`);
    map.colorSpace = SRGBColorSpace;
    map.wrapS = map.wrapT = RepeatWrapping;
    map.repeat.set(1, 3);
    map.anisotropy = 4;
    bark.map = map;
    bark.color.setRGB(1, 1, 1);
    bark.needsUpdate = true;
  } catch (error) {
    console.warn('树皮没加载上:', error);
  }
}
