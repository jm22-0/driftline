import { type BufferAttribute, BoxGeometry, Color, DataTexture, InstancedMesh, LinearFilter, LinearMipmapLinearFilter, Matrix4, MeshStandardMaterial, RepeatWrapping, RGBAFormat, SRGBColorSpace } from 'three';
import { plantHash } from '../core/hash';
import type { Course } from '../game/course';
import { STAGE_CROWD } from '../game/tuning';

/*
 * 观众前面码的一排大草捆。挡车的就是它:看得见、离路有一段、撞上去是软的。
 * 以前挡车的是那条细警戒带,离路一米,玩家撞上的是一道看不见的墙。
 */

export interface Bale {
  x: number;
  z: number;
  /** 长边的方向(单位向量)。 */
  tx: number;
  tz: number;
  seed: number;
}

/** 方草捆:长、高、厚(米)。 */
export const BALE = { length: 2.3, height: 0.9, depth: 0.85 } as const;

export function planBales(course: Course, galleries: readonly { readonly row: number; readonly side: -1 | 1 }[]): Bale[] {
  const { samples, spacing } = course.layout;
  const n = samples.length;
  const half = Math.round(STAGE_CROWD.half / spacing);
  const out: Bale[] = [];
  for (const { row, side } of galleries) {
    const d = side * (course.outerHalfWidth + STAGE_CROWD.bales);
    let px = 0;
    let pz = 0;
    let from = true;
    let left = 0;
    for (let k = -half; k <= half; k++) {
      const s = samples[(row + k + n) % n];
      if (s === undefined) continue;
      const x = s.x - s.tangentZ * d;
      const z = s.z + s.tangentX * d;
      const step = Math.hypot(x - px, z - pz);
      if (!from && step > 0) {
        const [tx, tz] = [(x - px) / step, (z - pz) / step];
        for (; left <= step; left += BALE.length + 0.06) {
          const seed = out.length;
          const nudge = (plantHash(row, k * 8 + side, 481) - 0.5) * 0.18;
          const bx = px + tx * left - tz * nudge;
          const bz = pz + tz * left + tx * nudge;
          // 路会拐回来:别码到另一段路边上。
          if (course.surfaceEdgeDistance(bx, bz) > STAGE_CROWD.bales - 1.5) out.push({ x: bx, z: bz, tx, tz, seed });
        }
        left -= step;
      }
      [px, pz, from] = [x, z, false];
    }
  }
  return out;
}

/** 压紧的麦秆:横着的细条,长短深浅不一,两道捆绳勒进去。 */
function strawPixels(size: number): Uint8Array {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let light = 0.62;
      for (const [long, k] of [[26, 1], [11, 2], [5, 3]] as const) {
        const shift = plantHash(y, k, 482) * size;
        light += (plantHash(Math.floor(((x + shift) % size) / long), y * 4 + k, 483) - 0.5) * 0.26;
      }
      light *= 0.95 + 0.1 * plantHash(x >> 4, y >> 4, 484);
      const rope = Math.min(Math.abs(y - size * 0.28), Math.abs(y - size * 0.72));
      if (rope < 2) light *= 0.45;
      else if (rope < 6) light *= 0.7 + 0.05 * rope;
      data.set([Math.min(255, 204 * light), Math.min(255, 180 * light), Math.min(255, 126 * light), 255], (y * size + x) * 4);
    }
  }
  return data;
}

/** 草捆的边是鼓的、毛的,不能是一块方砖。 */
function baleGeometry(): BoxGeometry {
  const box = new BoxGeometry(BALE.length, BALE.height, BALE.depth, 12, 6, 5);
  const at = box.attributes['position'] as BufferAttribute;
  for (let i = 0; i < at.count; i++) {
    const [x, y, z] = [at.getX(i), at.getY(i), at.getZ(i)];
    const [u, v, w] = [(2 * x) / BALE.length, (2 * y) / BALE.height, (2 * z) / BALE.depth];
    const edge = (a: number, b: number): number => 1 - 0.085 * (a ** 6 + b ** 6);
    const rough = (k: number): number => (plantHash(Math.round(x * 50) + k * 977, Math.round(y * 50) * 131 + Math.round(z * 50), 485) - 0.5) * 0.045;
    at.setXYZ(i, x * (1 - 0.025 * (v ** 6 + w ** 6)) + rough(1), y * edge(u, w) + rough(2), z * edge(u, v) + rough(3));
  }
  box.computeVertexNormals();
  return box;
}

export function createBales(course: Course, bales: readonly Bale[]): InstancedMesh {
  const map = new DataTexture(strawPixels(256), 256, 256, RGBAFormat);
  map.colorSpace = SRGBColorSpace;
  map.wrapS = map.wrapT = RepeatWrapping;
  map.generateMipmaps = true;
  map.minFilter = LinearMipmapLinearFilter;
  map.magFilter = LinearFilter;
  map.anisotropy = 4;
  map.needsUpdate = true;
  const material = new MeshStandardMaterial({ map, bumpMap: map, bumpScale: 1.4, roughness: 1 });
  const mesh = new InstancedMesh(baleGeometry(), material, Math.max(1, bales.length));
  mesh.name = 'straw-bales';
  mesh.count = bales.length;
  const m = new Matrix4();
  const tint = new Color();
  bales.forEach((b, i) => {
    const half = BALE.length * 0.45;
    const ahead = course.groundHeightAt(b.x + b.tx * half, b.z + b.tz * half);
    const behind = course.groundHeightAt(b.x - b.tx * half, b.z - b.tz * half);
    const slope = (ahead - behind) / (half * 2);
    const flat = 1 / Math.hypot(1, slope);
    const [ax, ay, az] = [b.tx * flat, slope * flat, b.tz * flat];
    const y = (ahead + behind) / 2 + BALE.height / 2 - 0.06;
    m.set(ax, -b.tx * ay, -b.tz, b.x, ay, flat, 0, y, az, -b.tz * ay, b.tx, b.z, 0, 0, 0, 1);
    mesh.setMatrixAt(i, m);
    const old = plantHash(b.seed, 1, 486);
    mesh.setColorAt(i, tint.setRGB(1.05 - 0.3 * old, 1.02 - 0.26 * old, 1 - 0.1 * old));
  });
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}
