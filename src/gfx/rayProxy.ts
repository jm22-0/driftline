import { BufferGeometry, CylinderGeometry, type Material, MeshPhysicalMaterial, type MeshStandardMaterial, Vector3 } from 'three';
import type { DamageZones } from '../game/condition';
import { CAR, RAYS } from '../game/tuning';
import { TIRE_WIDTH, VISUAL_WHEEL_R, WHEEL_Y } from './carBody';
import { bend } from './carDamage';
import type { CarPart, PartName } from './carParts';
import { Part } from './carShell';
import type { CarStyle } from './carStyles';
import { shellsOf } from './craft';
import { type Forest, packNormal, refit, simplify, type Triangles, unpackNormal } from './rayTree';

/*
 * 倒影里的车:一种车型一份减过面的替身。第 0 棵树是车壳和轮子,后面每个会掉的零件一棵,
 * 零件掉了只要把那棵树收起来。撞过的车在贴图里另有一份自己的,由 `bendProxy()` 弯好。
 */

export const KIND_TIRE = 10;
export const KIND_RIM = 11;
export const KIND_TRIM = 12;
/** 漆刮光的地方。 */
export const KIND_SCUFF = 13;

export interface Proxy {
  readonly trees: readonly Triangles[];
  readonly names: readonly PartName[];
}

const proxies = new WeakMap<CarStyle, Proxy>();

const kindOf = (material: Material): number => (material instanceof MeshPhysicalMaterial && material.clearcoat > 0 ? Part.Paint : KIND_TRIM);

/** `parts` 必须是还没撞过的车上的。同车型只减一次。 */
export function carProxy(style: CarStyle, parts: readonly CarPart[]): Proxy {
  const known = proxies.get(style);
  if (known !== undefined) return known;
  const body: Triangles = { corners: [], kinds: [] };
  for (const shell of shellsOf(style)) simplify(shell, RAYS.cell, body);
  for (const x of [-1, 1]) {
    for (const z of [-1, 1]) {
      const wheel = new CylinderGeometry(VISUAL_WHEEL_R, VISUAL_WHEEL_R, TIRE_WIDTH, 18);
      // three 的圆柱分三组:侧面、上盖、下盖。
      wheel.groups.forEach((group, i) => (group.materialIndex = i === 0 ? KIND_TIRE : KIND_RIM));
      wheel.rotateZ(Math.PI / 2).translate((x * CAR.trackWidth) / 2, WHEEL_Y, (z * CAR.wheelBase) / 2);
      simplify(wheel, 0.01, body);
      wheel.dispose();
    }
  }
  const trees = parts.map(({ meshes }) => {
    const tree: Triangles = { corners: [], kinds: [] };
    for (const mesh of meshes) {
      mesh.updateMatrix();
      const copy = new BufferGeometry().copy(mesh.geometry).applyMatrix4(mesh.matrix);
      const { material } = mesh;
      if (!Array.isArray(material)) {
        copy.clearGroups();
        copy.addGroup(0, copy.getIndex()?.count ?? copy.getAttribute('position').count, kindOf(material as MeshStandardMaterial));
      }
      simplify(copy, RAYS.partCell, tree);
      copy.dispose();
    }
    return tree;
  });
  const proxy = { trees: [body, ...trees], names: parts.map((part) => part.name) };
  proxies.set(style, proxy);
  return proxy;
}

/** 把 `forest` 从 `from` 抄到 `to`(格子号),节点里的格子号跟着挪。 */
export function copyForest(data: Float32Array, forest: Forest, to: number): Forest {
  const first = forest.cuts[0] as number;
  const root = forest.roots[0] as number;
  const end = forest.roots.at(-1) as number;
  const move = to - first;
  data.copyWithin(to * 4, first * 4, end * 4);
  for (let node = root + move; node < end + move; node += 2) {
    if ((data[node * 4 + 3] as number) >= 0) data[node * 4 + 3] = (data[node * 4 + 3] as number) + move * 8;
    data[node * 4 + 7] = (data[node * 4 + 7] as number) + move;
  }
  return { cuts: forest.cuts.map((v) => v + move), roots: forest.roots.map((v) => v + move) };
}

/** 三角形各有各的角,很多角其实是同一个点:弯一次,抄给所有用到它的角。 */
export function sharedCorners(data: Float32Array, { cuts }: Forest): Uint32Array {
  const first = cuts[0] as number;
  const last = cuts.at(-1) as number;
  const seen = new Map<string, number>();
  const same = new Uint32Array(last - first);
  for (let i = first; i < last; i++) {
    const key = data.subarray(i * 4, i * 4 + 4).join();
    const known = seen.get(key);
    if (known === undefined) seen.set(key, i - first);
    same[i - first] = known ?? i - first;
  }
  return same;
}

const at = new Vector3();
const facing = new Vector3();
const unpacked = [0, 0, 0];

/**
 * 把 `own` 弯成撞过的样子。每次都从没撞过的 `rest` 重新算起,损伤变小(修车、倒带)也对。
 * `parts` 与 `carProxy()` 的零件同序:松动的跟着歪,掉了的收起来。
 */
export function bendProxy(data: Float32Array, rest: Forest, own: Forest, same: Uint32Array, zones: DamageZones, spots: DamageZones, parts: readonly CarPart[]): void {
  const from = rest.cuts[0] as number;
  const to = own.cuts[0] as number;
  for (let tree = 0; tree + 1 < own.cuts.length; tree++) {
    const node = tree === 0 ? null : (parts[tree - 1]?.node ?? null);
    node?.updateMatrix();
    const start = (own.cuts[tree] as number) - to;
    const end = (own.cuts[tree + 1] as number) - to;
    for (let i = start; i < end; i++) {
      const o = (to + i) * 4;
      const twin = same[i] as number;
      // 同一个点先前已经弯过了。跨零件的不算,它们歪得不一样。
      if (twin < i && twin >= start) {
        data.copyWithin(o, (to + twin) * 4, (to + twin) * 4 + 4);
        continue;
      }
      const r = (from + i) * 4;
      const code = data[r + 3] as number;
      let kind = Math.floor(code / 1048576);
      if (kind === KIND_TIRE || kind === KIND_RIM) continue;
      at.fromArray(data, r);
      unpackNormal(code, unpacked);
      facing.fromArray(unpacked);
      if (bend(at, facing, zones, spots) > RAYS.scuff && kind === Part.Paint) kind = KIND_SCUFF;
      if (node !== null) {
        at.applyMatrix4(node.matrix);
        facing.transformDirection(node.matrix);
      }
      at.toArray(data, o);
      data[o + 3] = packNormal(facing.x, facing.y, facing.z, kind);
    }
  }
  refit(data, own.roots[0] as number, own.roots.at(-1) as number);
  parts.forEach((part, i) => {
    if (!part.gone) return;
    // 盒子搬到天边,谁也打不中,整棵树就跳过去了。
    const o = (own.roots[i + 1] as number) * 4;
    for (const c of [0, 1, 2, 4, 5, 6]) data[o + c] = 1e6;
  });
}
