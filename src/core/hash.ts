/**
 * 整数哈希 → [0, 1)。给「看着随机、但不许动世界生成那条随机序列」的地方用:树、草、楼、烟。
 *
 * 几个函数的系数不一样,**别合并**:换一个系数,所有树和楼的位置就都变了。
 */

export function hash(a: number, b: number): number {
  let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 植被用。 */
export function plantHash(a: number, b: number, c: number): number {
  return finish((a * 374761393 + b * 668265263 + c * 1442695041) | 0);
}

/** 房子和发车区用。 */
export function buildingHash(a: number, b: number, c: number): number {
  return finish((a * 374761393 + b * 668265263 + c * 2147483647) | 0);
}

function finish(seed: number): number {
  let h = Math.imul(seed ^ (seed >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
