/*
 * 状态磁带:每一步把一批对象里所有会变的数原样记下来,能退回到任何一步。
 *
 * 不让每个类自己写「存哪些字段」:八辆车加计时、名次、对手、镜头有几千个数,漏一个就是
 * 倒带之后才冒出来的怪事。这里照着对象的字段自动走一遍,新加的字段自动进来;
 * 少数不该跟着退的(最佳圈、物理引擎的句柄、网格)由调用方点名跳过。
 */

const NUMBER = 0;
const TRUE = 1;
const FALSE = 2;
const NULL = 3;
const UNDEFINED = 4;
/** 字符串和对象引用:值是登记表里的号。 */
const REFERENCE = 5;

type Bag = Record<string, unknown>;
type Bulk = Float32Array | Float64Array | Uint8Array;

/** three 的对象和贴图数据:画面是由状态摆出来的,不进磁带。 */
function drawn(value: object): boolean {
  const o = value as Bag;
  return (
    o['isObject3D'] === true || o['isMaterial'] === true || o['isBufferGeometry'] === true || o['isBufferAttribute'] === true || o['isTexture'] === true
  );
}

export class StateTape {
  private readonly owners: Bag[] = [];
  private readonly keys: string[] = [];
  /** 只会变长的数组:退回去就是截短。 */
  private readonly lists: unknown[][] = [];
  private readonly bulks: Bulk[] = [];
  private readonly seen = new Set<object>();
  private values = new Float64Array(0);
  private tags = new Uint8Array(0);
  private lengths = new Uint32Array(0);
  private reels: Bulk[] = [];
  private readonly references: unknown[] = [];
  private readonly numbers = new Map<unknown, number>();
  private sealed = false;
  /** 磁带上最早和最新的一格。`last < first` 是空的。 */
  first = 0;
  last = -1;

  constructor(readonly capacity: number) {}

  /** 把 `root` 里的状态都记上,`skip` 里点名的字段除外。只能在第一次 `record()` 之前加。 */
  add(root: object, skip: readonly string[] = []): this {
    if (this.sealed) throw new Error('磁带已经开始录了,不能再加东西');
    this.walk(root, new Set(skip), null);
    return this;
  }

  /** 只记点到名的字段。 */
  pick(root: object, keys: readonly string[]): this {
    this.walk(root, new Set(), new Set(keys));
    return this;
  }

  /** 一格里有几个数。单测用它盯着别把整条赛道卷进来。 */
  get width(): number {
    return this.owners.length + this.bulks.reduce((sum, b) => sum + b.length, 0);
  }

  private walk(root: object, skip: ReadonlySet<string>, only: ReadonlySet<string> | null): void {
    if (only === null) {
      if (this.seen.has(root)) return;
      this.seen.add(root);
    }
    if (root instanceof Map || root instanceof Set) throw new Error('Map 和 Set 要由它的主人自己存');
    const bag = root as Bag;
    if (Array.isArray(root)) this.lists.push(root as unknown[]);
    for (const key of Object.keys(bag)) {
      if (skip.has(key) || (only !== null && !only.has(key))) continue;
      const value = bag[key];
      if (typeof value === 'function') continue;
      if (value instanceof Float32Array || value instanceof Float64Array || value instanceof Uint8Array) {
        if (!this.bulks.includes(value)) this.bulks.push(value);
      } else if (typeof value === 'object' && value !== null) {
        if (!drawn(value)) this.walk(value, skip, null);
      } else {
        this.owners.push(bag);
        this.keys.push(key);
      }
    }
  }

  private seal(): void {
    this.sealed = true;
    this.values = new Float64Array(this.owners.length * this.capacity);
    this.tags = new Uint8Array(this.owners.length * this.capacity);
    this.lengths = new Uint32Array(this.lists.length * this.capacity);
    this.reels = this.bulks.map((b) => new (b.constructor as new (n: number) => Bulk)(b.length * this.capacity));
  }

  private number(value: unknown): number {
    let id = this.numbers.get(value);
    if (id === undefined) {
      id = this.references.length;
      this.references.push(value);
      this.numbers.set(value, id);
    }
    return id;
  }

  /** 录一格,返回它的号。满了就盖掉最早的。 */
  record(): number {
    if (!this.sealed) this.seal();
    const step = ++this.last;
    if (this.last - this.first >= this.capacity) this.first = this.last - this.capacity + 1;
    const slot = step % this.capacity;
    const count = this.owners.length;
    const base = slot * count;
    for (let i = 0; i < count; i++) {
      const value = (this.owners[i] as Bag)[this.keys[i] as string];
      const o = base + i;
      if (typeof value === 'number') {
        this.values[o] = value;
        this.tags[o] = NUMBER;
      } else if (value === true) this.tags[o] = TRUE;
      else if (value === false) this.tags[o] = FALSE;
      else if (value === null) this.tags[o] = NULL;
      else if (value === undefined) this.tags[o] = UNDEFINED;
      else {
        this.tags[o] = REFERENCE;
        this.values[o] = this.number(value);
      }
    }
    for (let i = 0; i < this.lists.length; i++) this.lengths[slot * this.lists.length + i] = (this.lists[i] as unknown[]).length;
    for (let i = 0; i < this.bulks.length; i++) {
      const bulk = this.bulks[i] as Bulk;
      (this.reels[i] as Bulk).set(bulk, slot * bulk.length);
    }
    return step;
  }

  /** 把所有对象摆回第 `step` 格的样子。磁带本身不动。 */
  load(step: number): void {
    if (step < this.first || step > this.last) throw new RangeError(`磁带上没有第 ${step} 格`);
    const slot = step % this.capacity;
    const count = this.owners.length;
    const base = slot * count;
    for (let i = 0; i < this.lists.length; i++) {
      const list = this.lists[i] as unknown[];
      list.length = Math.min(list.length, this.lengths[slot * this.lists.length + i] as number);
    }
    for (let i = 0; i < count; i++) {
      const o = base + i;
      const tag = this.tags[o] as number;
      (this.owners[i] as Bag)[this.keys[i] as string] =
        tag === NUMBER ? this.values[o] : tag === TRUE ? true : tag === FALSE ? false : tag === NULL ? null : tag === UNDEFINED ? undefined : this.references[this.values[o] as number];
    }
    for (let i = 0; i < this.bulks.length; i++) {
      const bulk = this.bulks[i] as Bulk;
      const reel = this.reels[i] as Bulk;
      const from = slot * bulk.length;
      for (let k = 0; k < bulk.length; k++) bulk[k] = reel[from + k] as number;
    }
  }

  /** 第 `step` 格之后的都不要了,从那儿接着录。 */
  cut(step: number): void {
    this.last = Math.min(this.last, step);
  }

  clear(): void {
    this.first = 0;
    this.last = -1;
  }
}
