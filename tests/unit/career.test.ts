import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CAREER_KEY,
  addDriving,
  addRace,
  addTitle,
  emptyCareer,
  favouriteCar,
  loadCareer,
  saveCareer,
} from '../../src/game/career';
import { setStorageEnabled } from '../../src/game/records';

function memoryStorage(): { storage: Storage; data: Map<string, string> } {
  const data = new Map<string, string>();
  const storage: Storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, val: string) => {
      data.set(key, val);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => {
      data.clear();
    },
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    get length() {
      return data.size;
    },
  };
  return { storage, data };
}

describe('生涯统计', () => {
  let data: Map<string, string>;

  beforeEach(() => {
    setStorageEnabled(true);
    const mem = memoryStorage();
    data = mem.data;
    Object.defineProperty(globalThis, 'localStorage', { value: mem.storage, writable: true, configurable: true });
  });

  afterEach(() => {
    setStorageEnabled(true);
  });

  describe('addRace', () => {
    it('完赛的胜场、领奖台和赛道最好名次都记下来', () => {
      let c = addRace(emptyCareer(), { circuit: 7, position: 2, finished: true });
      c = addRace(c, { circuit: 7, position: 1, finished: true });
      c = addRace(c, { circuit: 7, position: 5, finished: true });

      expect(c.races).toBe(3);
      expect(c.wins).toBe(1);
      expect(c.podiums).toBe(2);
      expect(c.circuits['7']).toEqual({ races: 3, wins: 1, bestFinish: 1 });
    });

    it('没完赛只算跑过,不影响胜场和最好名次', () => {
      const c = addRace(emptyCareer(), { circuit: 3, position: 1, finished: false });

      expect(c.races).toBe(1);
      expect(c.wins).toBe(0);
      expect(c.podiums).toBe(0);
      expect(c.circuits['3']).toEqual({ races: 1, wins: 0, bestFinish: 0 });
    });

    it('非法名次当没完赛处理', () => {
      const c = addRace(emptyCareer(), { circuit: 3, position: Number.NaN, finished: true });
      expect(c.wins).toBe(0);
      expect(c.circuits['3']?.bestFinish).toBe(0);
    });

    it('返回新对象,不改原来的', () => {
      const before = emptyCareer();
      const after = addRace(before, { circuit: 1, position: 1, finished: true });
      expect(after).not.toBe(before);
      expect(before.races).toBe(0);
      expect(before.circuits).toEqual({});
    });
  });

  describe('addDriving / addTitle / favouriteCar', () => {
    it('里程、时长、圈数累加,里程记到车型上', () => {
      let c = addDriving(emptyCareer(), { car: 'MID', metres: 1000, seconds: 60, laps: 2 });
      c = addDriving(c, { car: 'GT', metres: 500, seconds: 30, laps: 1 });
      c = addDriving(c, { car: 'MID', metres: 250, seconds: 15, laps: 0 });

      expect(c.metres).toBe(1750);
      expect(c.seconds).toBe(105);
      expect(c.laps).toBe(3);
      expect(c.cars).toEqual({ MID: 1250, GT: 500 });
    });

    it('addTitle 加一个冠军', () => {
      expect(addTitle(addTitle(emptyCareer())).titles).toBe(2);
    });

    it('favouriteCar 取里程最多的车,没开过车时为 null', () => {
      expect(favouriteCar(emptyCareer())).toBeNull();
      const c = addDriving(addDriving(emptyCareer(), { car: 'GT', metres: 10, seconds: 1, laps: 0 }), {
        car: 'MID',
        metres: 20,
        seconds: 1,
        laps: 0,
      });
      expect(favouriteCar(c)).toBe('MID');
    });

    it('favouriteCar 并列时按 id 字典序,与插入顺序无关', () => {
      const a = addDriving(addDriving(emptyCareer(), { car: 'Z', metres: 5, seconds: 0, laps: 0 }), {
        car: 'A',
        metres: 5,
        seconds: 0,
        laps: 0,
      });
      const b = addDriving(addDriving(emptyCareer(), { car: 'A', metres: 5, seconds: 0, laps: 0 }), {
        car: 'Z',
        metres: 5,
        seconds: 0,
        laps: 0,
      });
      expect(favouriteCar(a)).toBe('A');
      expect(favouriteCar(b)).toBe('A');
    });
  });

  describe('存取', () => {
    it('存了再读,结果一致', () => {
      let c = addRace(emptyCareer(), { circuit: 42, position: 1, finished: true });
      c = addDriving(c, { car: 'MID_TRACK', metres: 3000, seconds: 200, laps: 4 });
      c = addTitle(c);

      expect(saveCareer(c)).toBe(true);
      expect(loadCareer()).toEqual(c);
    });

    it('没存过读出空生涯', () => {
      expect(loadCareer()).toEqual(emptyCareer());
    });

    it('JSON 坏掉、类型错、负数、NaN 字符串都只丢掉坏的那一项', () => {
      data.set(
        CAREER_KEY,
        JSON.stringify({
          version: 1,
          races: 'lots',
          wins: -3,
          podiums: 2,
          laps: null,
          metres: Number.NaN,
          seconds: 'NaN',
          titles: 1,
          cars: { MID: 100, GT: -5, WEDGE: 'x', CLASSIC: 50 },
          circuits: {
            '12': { races: 4, wins: 9, bestFinish: 2 },
            notASeed: { races: 1, wins: 0, bestFinish: 0 },
            '13': 'oops',
            '14': { races: 0, wins: 0, bestFinish: 0 },
          },
        }),
      );

      const c = loadCareer();
      expect(c.races).toBe(0);
      expect(c.wins).toBe(0);
      expect(c.podiums).toBe(2);
      expect(c.laps).toBe(0);
      expect(c.metres).toBe(0);
      expect(c.seconds).toBe(0);
      expect(c.titles).toBe(1);
      expect(c.cars).toEqual({ MID: 100, CLASSIC: 50 });
      expect(c.circuits).toEqual({ '12': { races: 4, wins: 4, bestFinish: 2 } });
    });

    it('`__proto__` 键不会污染原型,也不会出现在结果里', () => {
      data.set(
        CAREER_KEY,
        '{"version":1,"cars":{"__proto__":{"polluted":1},"constructor":5,"MID":10},"circuits":{"__proto__":{"races":1}}}',
      );

      const c = loadCareer();
      expect(Object.getPrototypeOf(c.cars)).toBe(Object.prototype);
      expect(c.cars).toEqual({ MID: 10 });
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(Object.keys(c.circuits)).toEqual([]);
    });

    it('addDriving 传入 `__proto__` 车型名时不写入', () => {
      const c = addDriving(emptyCareer(), { car: '__proto__', metres: 10, seconds: 1, laps: 0 });
      expect(Object.keys(c.cars)).toEqual([]);
      expect(c.metres).toBe(10);
    });

    it('版本不对、非对象、超长、深层嵌套的数据都给空生涯,不抛错', () => {
      const bad = [
        '{"version":2,"races":5}',
        '[1,2,3]',
        '"text"',
        'null',
        '{bad json',
        '['.repeat(100000),
        JSON.stringify({ version: 1, races: 1, junk: 'x'.repeat(300_000) }),
      ];
      for (const raw of bad) {
        data.set(CAREER_KEY, raw);
        expect(loadCareer()).toEqual(emptyCareer());
      }
    });

    it('存储关闭(测试模式)时读出空生涯,写入返回 false 且不落盘', () => {
      setStorageEnabled(false);
      expect(saveCareer(addTitle(emptyCareer()))).toBe(false);
      expect(data.has(CAREER_KEY)).toBe(false);
      expect(loadCareer()).toEqual(emptyCareer());
    });
  });
});
