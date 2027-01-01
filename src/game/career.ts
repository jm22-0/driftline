/**
 * 生涯统计:跑了多少场、赢了几场、开了多远。只记数,不参与任何玩法判断。
 *
 * 存在 localStorage 的 `driftline:career` 里。读的时候当成不可信输入逐项校验:
 * 坏掉的那一项归零或丢掉,别的项照常保留,绝不抛错。
 */

import { browserStorage } from '../core/storage';
import { getStorageEnabled } from './records';

export const CAREER_KEY = 'driftline:career';
const CAREER_VERSION = 1;

/** 正常的生涯数据只有几百字节;超过这个长度的直接当没有,不去解析。 */
const MAX_RAW_LENGTH = 200_000;
const MAX_CARS = 64;
const MAX_CIRCUITS = 512;
const MAX_ID_LENGTH = 64;

/** 赛道 seed 的十进制文本,和 `records.ts` 的 seed 一致。 */
const CIRCUIT_KEY = /^\d{1,15}$/;

/** 这些名字会改写对象原型或被当成内置方法读到,不能作为数据的键。 */
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export interface CircuitStats {
  readonly races: number;
  readonly wins: number;
  /** 这条赛道上最好的完赛名次(从 1 起);0 表示还没有完赛过。 */
  readonly bestFinish: number;
}

export interface Career {
  readonly races: number;
  readonly wins: number;
  readonly podiums: number;
  readonly laps: number;
  /** 开过的总里程(米)。 */
  readonly metres: number;
  /** 驾驶总时长(秒)。 */
  readonly seconds: number;
  /** 拿到的赛季总冠军次数。 */
  readonly titles: number;
  /** 每个车型开过的里程(米),键是车型 id。 */
  readonly cars: Readonly<Record<string, number>>;
  /** 每条赛道的战绩,键是赛道 seed 的十进制文本。 */
  readonly circuits: Readonly<Record<string, CircuitStats>>;
}

export interface RaceResult {
  readonly circuit: number;
  /** 完赛名次,从 1 起。没完赛时不参与名次统计。 */
  readonly position: number;
  readonly finished: boolean;
}

export interface DrivingSession {
  readonly car: string;
  readonly metres: number;
  readonly seconds: number;
  readonly laps: number;
}

export function emptyCareer(): Career {
  return {
    races: 0,
    wins: 0,
    podiums: 0,
    laps: 0,
    metres: 0,
    seconds: 0,
    titles: 0,
    cars: {},
    circuits: {},
  };
}

function hasOwn(record: object, key: string): boolean {
  return Object.hasOwn(record, key);
}

function isSafeId(key: string): boolean {
  return key.length > 0 && key.length <= MAX_ID_LENGTH && !FORBIDDEN_KEYS.has(key);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 计数类:非负整数,其他一律当 0。 */
function count(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/** 里程、时长类:有限的非负数,其他一律当 0。 */
function amount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

/**
 * 按键读出一张表。超过上限、键不合法、值读不出来的项都丢掉,不影响其他项。
 * 只读 `Object.keys`(自有属性),所以 JSON 里写的 `"__proto__"` 只会是一个普通的键,被上面的检查挡掉。
 */
function readTable<T>(
  raw: unknown,
  max: number,
  keyOk: (key: string) => boolean,
  readValue: (value: unknown) => T | null,
): Record<string, T> {
  const out: Record<string, T> = {};
  if (!isPlainObject(raw)) return out;
  let taken = 0;
  for (const key of Object.keys(raw)) {
    if (taken >= max) break;
    if (!keyOk(key)) continue;
    const value = readValue(raw[key]);
    if (value === null) continue;
    out[key] = value;
    taken++;
  }
  return out;
}

function readCircuit(value: unknown): CircuitStats | null {
  if (!isPlainObject(value)) return null;
  const races = count(value.races);
  if (races === 0) return null;
  return {
    races,
    // 赢的场数不可能超过跑的场数,超出的是坏数据。
    wins: Math.min(count(value.wins), races),
    bestFinish: count(value.bestFinish),
  };
}

function parseCareer(raw: unknown): Career {
  if (!isPlainObject(raw) || raw.version !== CAREER_VERSION) return emptyCareer();
  return {
    races: count(raw.races),
    wins: count(raw.wins),
    podiums: count(raw.podiums),
    laps: count(raw.laps),
    metres: amount(raw.metres),
    seconds: amount(raw.seconds),
    titles: count(raw.titles),
    cars: readTable(raw.cars, MAX_CARS, isSafeId, (v) => {
      const metres = amount(v);
      return metres > 0 ? metres : null;
    }),
    circuits: readTable(raw.circuits, MAX_CIRCUITS, (k) => CIRCUIT_KEY.test(k), readCircuit),
  };
}

/** 存储的开关跟 `records.ts` 共用:测试模式下关掉,读出来是空的,写也不落盘。 */
function careerStorage(): Storage | null {
  return getStorageEnabled() ? browserStorage() : null;
}

export function loadCareer(): Career {
  const storage = careerStorage();
  if (storage === null) return emptyCareer();
  try {
    const raw = storage.getItem(CAREER_KEY);
    if (raw === null || raw.length > MAX_RAW_LENGTH) return emptyCareer();
    return parseCareer(JSON.parse(raw) as unknown);
  } catch {
    return emptyCareer();
  }
}

/** 返回是否真的写进去了。存不下(隐私模式、配额满)就只在这一局里有效。 */
export function saveCareer(career: Career): boolean {
  const storage = careerStorage();
  if (storage === null) return false;
  try {
    storage.setItem(CAREER_KEY, JSON.stringify({ version: CAREER_VERSION, ...career }));
    return true;
  } catch {
    return false;
  }
}

/**
 * 记一场比赛。没完赛(`finished: false`)只算跑过一场,不影响胜场、领奖台和最好名次。
 * 名次不是合法的正整数时,同样当没完赛处理。
 */
export function addRace(career: Career, race: RaceResult): Career {
  const validCircuit = Number.isSafeInteger(race.circuit) && race.circuit >= 0;
  const validPosition = Number.isSafeInteger(race.position) && race.position >= 1;
  const finished = race.finished && validPosition;
  const won = finished && race.position === 1 ? 1 : 0;
  const podium = finished && race.position <= 3 ? 1 : 0;

  let circuits = career.circuits;
  if (validCircuit) {
    const key = String(race.circuit);
    const known = hasOwn(career.circuits, key);
    if (known || Object.keys(career.circuits).length < MAX_CIRCUITS) {
      const base: CircuitStats = (known ? career.circuits[key] : undefined) ?? { races: 0, wins: 0, bestFinish: 0 };
      const bestFinish = finished
        ? base.bestFinish === 0
          ? race.position
          : Math.min(base.bestFinish, race.position)
        : base.bestFinish;
      circuits = {
        ...career.circuits,
        [key]: { races: base.races + 1, wins: base.wins + won, bestFinish },
      };
    }
  }

  return {
    ...career,
    races: career.races + 1,
    wins: career.wins + won,
    podiums: career.podiums + podium,
    circuits,
  };
}

/** 记一段驾驶:里程、时长、圈数都累加,里程同时记到对应车型上。 */
export function addDriving(career: Career, driving: DrivingSession): Career {
  const metres = amount(driving.metres);
  const seconds = amount(driving.seconds);
  const laps = count(driving.laps);

  let cars = career.cars;
  if (isSafeId(driving.car) && metres > 0) {
    const known = hasOwn(career.cars, driving.car);
    if (known || Object.keys(career.cars).length < MAX_CARS) {
      cars = { ...career.cars, [driving.car]: (known ? (career.cars[driving.car] ?? 0) : 0) + metres };
    }
  }

  return {
    ...career,
    laps: career.laps + laps,
    metres: career.metres + metres,
    seconds: career.seconds + seconds,
    cars,
  };
}

export function addTitle(career: Career): Career {
  return { ...career, titles: career.titles + 1 };
}

/**
 * 开得最远的车型。并列时取 id 字典序靠前的,结果不依赖对象的插入顺序。
 * 一米都没开过返回 null。
 */
export function favouriteCar(career: Career): string | null {
  let best: string | null = null;
  let bestMetres = 0;
  for (const id of Object.keys(career.cars).sort()) {
    const metres = career.cars[id] ?? 0;
    if (metres > bestMetres) {
      best = id;
      bestMetres = metres;
    }
  }
  return best;
}
