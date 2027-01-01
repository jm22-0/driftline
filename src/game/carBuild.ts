import type { CarId } from './garage';
import { type CarSpec, STOCK_SPEC } from './carSpec';
import { UPGRADES } from './tuning';

/*
 * 改装件。每一栏选第几档,0 永远是原厂件;全是 0 的车和没有改装这回事时逐位一样。
 *
 * 没有金币也没有解锁:每一件都能直接装。
 */

/** 每一栏有哪几档。第一档是原厂件。 */
export const PART_OPTIONS = {
  wing: ['Factory', 'Ducktail', 'Street', 'GT wing'],
  front: ['Factory', 'Lip', 'Race kit'],
  rims: ['Factory', 'Twin five', 'Ten spoke', 'Five spoke', 'Split Y', 'Forged fork', 'Mesh', 'Turbine'],
  finish: ['Factory', 'Silver', 'Gunmetal', 'Satin black', 'Bronze', 'Gold', 'White', 'Red'],
  engine: ['Stock', 'Stage 1', 'Stage 2', 'Stage 3'],
  exhaust: ['Stock', 'Sport', 'Titanium'],
  tyres: ['Stock', 'Semi-slick', 'Slick'],
  brakes: ['Stock', 'Sport', 'Carbon'],
  suspension: ['Stock', 'Sport', 'Race'],
  weight: ['Stock', 'Light', 'Stripped'],
  /** 对手用原厂车,还是装和玩家同样的性能件。 */
  rivals: ['Same upgrades', 'Stock cars'],
  /** 只图好看好玩的,不影响圈速。 */
  glow: ['None', 'Ice', 'Blue', 'Violet', 'Pink', 'Red', 'Orange', 'Green', 'Colour cycle'],
  lamps: ['White', 'Ice', 'Yellow', 'Violet', 'Green', 'Red'],
  tint: ['Factory', 'Clear', 'Dark', 'Limo', 'Bronze', 'Blue'],
  smoke: ['Plain', 'Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Violet', 'Pink', 'Black'],
  horn: ['Standard', 'Sport', 'Twin air', 'Truck', 'Train', 'Scale', 'Fanfare', 'Charge'],
} as const;

export type PartId = keyof typeof PART_OPTIONS;
export type CarBuild = Readonly<Record<PartId, number>>;
export const PART_IDS = Object.keys(PART_OPTIONS) as PartId[];

/** 会改变圈速的那几栏。 */
const FAST_PARTS = ['wing', 'front', 'engine', 'exhaust', 'tyres', 'brakes', 'suspension', 'weight'] as const satisfies readonly PartId[];

export const STOCK_BUILD: CarBuild = Object.fromEntries(PART_IDS.map((id) => [id, 0])) as Record<PartId, number>;

/** 存的是对象,网址里写的是 `wing.3-engine.2`。哪一栏不对就当原厂。 */
export function parseBuild(raw: unknown): CarBuild {
  const given: Record<string, unknown> =
    typeof raw === 'string'
      ? Object.fromEntries(raw.split('-').map((pair) => pair.split('.') as [string, string]))
      : typeof raw === 'object' && raw !== null
        ? (raw as Record<string, unknown>)
        : {};
  const build = { ...STOCK_BUILD } as Record<PartId, number>;
  for (const id of PART_IDS) {
    const level = Number(given[id] ?? 0);
    if (Number.isInteger(level) && level > 0 && level < PART_OPTIONS[id].length) build[id] = level;
  }
  return build;
}

/** `wing.3-engine.2`;全原厂是空串。 */
export function buildKey(build: CarBuild, ids: readonly PartId[] = PART_IDS): string {
  return ids.filter((id) => build[id] > 0).map((id) => `${id}.${build[id]}`).join('-');
}

/** 成绩按性能件分开记:改过的车跑出来的圈速,原厂车永远破不了。 */
export function pace(build: CarBuild): string {
  return buildKey(build, FAST_PARTS);
}

/** 掀背车没有尾箱盖,鸭尾和尾箱翼没地方装。 */
export function offered(car: CarId, id: PartId): readonly number[] {
  const all = PART_OPTIONS[id].map((_, i) => i);
  return car === 'HATCH' && id === 'wing' ? [0, 3] : all;
}

const specs = new Map<string, CarSpec>();

export function specOf(build: CarBuild): CarSpec {
  const key = pace(build);
  if (key === '') return STOCK_SPEC;
  let spec = specs.get(key);
  if (spec === undefined) {
    const at = <T>(list: readonly T[], id: PartId): T => (list[build[id]] ?? list[0]) as T;
    const engine = at(UPGRADES.engine, 'engine');
    const exhaust = at(UPGRADES.exhaust, 'exhaust');
    const wing = at(UPGRADES.wing, 'wing');
    const front = at(UPGRADES.front, 'front');
    spec = {
      ...STOCK_SPEC,
      ...at(UPGRADES.suspension, 'suspension'),
      mass: STOCK_SPEC.mass - at(UPGRADES.weight, 'weight') - exhaust.saves,
      driveTorque: STOCK_SPEC.driveTorque * engine.torque * exhaust.torque,
      topSpeed: STOCK_SPEC.topSpeed + engine.limit,
      brakeTorque: STOCK_SPEC.brakeTorque * at(UPGRADES.brakes, 'brakes'),
      grip: at(UPGRADES.tyres, 'tyres'),
      downforce: STOCK_SPEC.downforce * (1 + wing.down + front.down),
      dragArea: STOCK_SPEC.dragArea * (1 + wing.drag + front.drag),
    };
    specs.set(key, spec);
  }
  return spec;
}
