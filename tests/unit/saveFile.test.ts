import { describe, expect, it } from 'vitest';
import { SAVE_SIZE_LIMIT, exportSave, importSave } from '../../src/game/saveFile';

/** 内存里的 Storage。`failOnSet` 指定的键写入时抛错,模拟配额满。 */
function memoryStorage(failOnSet?: string): { storage: Storage; data: Map<string, string> } {
  const data = new Map<string, string>();
  const storage: Storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, val: string) => {
      if (key === failOnSet) throw new DOMException('quota', 'QuotaExceededError');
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

function snapshot(data: Map<string, string>): Record<string, string> {
  return Object.fromEntries([...data.entries()].sort());
}

describe('存档导出与导入', () => {
  it('导出只包含 driftline 开头的键', () => {
    const { storage } = memoryStorage();
    storage.setItem('driftline:car', '{"car":"MID"}');
    storage.setItem('driftline:record:7', '{"bestLapTime":60}');
    storage.setItem('other-site:token', 'secret');

    const parsed = JSON.parse(exportSave(storage)) as { app: string; version: number; entries: Record<string, string> };
    expect(parsed.app).toBe('driftline');
    expect(parsed.version).toBe(1);
    expect(parsed.entries).toEqual({
      'driftline:car': '{"car":"MID"}',
      'driftline:record:7': '{"bestLapTime":60}',
    });
  });

  it('导出后再导入到空存储,内容完全一致', () => {
    const source = memoryStorage();
    source.storage.setItem('driftline:captions', '{"volume":0.5}');
    source.storage.setItem('driftline:commentary', '0');

    const text = exportSave(source.storage);
    const target = memoryStorage();
    const result = importSave(text, target.storage);

    expect(result).toEqual({ ok: true, count: 2 });
    expect(snapshot(target.data)).toEqual(snapshot(source.data));
  });

  it('导入是整体替换:存档里没有的 driftline 键被删掉,别的站点的键不动', () => {
    const { storage, data } = memoryStorage();
    storage.setItem('driftline:record:99', 'old');
    storage.setItem('foreign', 'keep');

    const text = JSON.stringify({ app: 'driftline', version: 1, entries: { 'driftline:car': '{}' } });
    expect(importSave(text, storage)).toEqual({ ok: true, count: 1 });
    expect(snapshot(data)).toEqual({ 'driftline:car': '{}', foreign: 'keep' });
  });

  it('非 JSON 返回 not-json', () => {
    const { storage, data } = memoryStorage();
    expect(importSave('{oops', storage)).toEqual({ ok: false, reason: 'not-json' });
    expect(data.size).toBe(0);
  });

  it('不是 driftline 存档返回 not-driftline', () => {
    const cases = [
      '[]',
      'null',
      '{"app":"other","version":1,"entries":{}}',
      '{"version":1,"entries":{}}',
      '{"app":"driftline","version":1}',
      '{"app":"driftline","version":1,"entries":[]}',
      '{"app":"driftline","version":1.5,"entries":{}}',
      '{"app":"driftline","version":1,"entries":{"other:key":"x"}}',
      '{"app":"driftline","version":1,"entries":{"driftline:car":42}}',
      '{"app":"driftline","version":1,"entries":{"driftline:car":null}}',
      '{"app":"driftline","version":1,"entries":{"driftline:car":{"a":1}}}',
      '{"app":"driftline","version":1,"entries":{"__proto__":"x"}}',
    ];
    for (const text of cases) {
      const { storage, data } = memoryStorage();
      storage.setItem('driftline:car', 'keep');
      expect(importSave(text, storage), text).toEqual({ ok: false, reason: 'not-driftline' });
      expect(snapshot(data), text).toEqual({ 'driftline:car': 'keep' });
    }
  });

  it('版本更新的存档返回 too-new,不写入', () => {
    const { storage, data } = memoryStorage();
    storage.setItem('driftline:car', 'keep');
    const text = JSON.stringify({ app: 'driftline', version: 2, entries: { 'driftline:car': 'x' } });
    expect(importSave(text, storage)).toEqual({ ok: false, reason: 'too-new' });
    expect(snapshot(data)).toEqual({ 'driftline:car': 'keep' });
  });

  it('超过 5 MB 返回 too-big,不解析也不写入', () => {
    const { storage, data } = memoryStorage();
    const big = 'x'.repeat(SAVE_SIZE_LIMIT);
    const text = JSON.stringify({ app: 'driftline', version: 1, entries: { 'driftline:big': big } });
    expect(importSave(text, storage)).toEqual({ ok: false, reason: 'too-big' });
    expect(data.size).toBe(0);
  });

  it('校验失败时不写入任何东西,即使前面的键是合法的', () => {
    const { storage, data } = memoryStorage();
    storage.setItem('driftline:car', 'keep');
    const text = JSON.stringify({
      app: 'driftline',
      version: 1,
      entries: { 'driftline:car': 'new', 'driftline:captions': 7 },
    });
    expect(importSave(text, storage)).toEqual({ ok: false, reason: 'not-driftline' });
    expect(snapshot(data)).toEqual({ 'driftline:car': 'keep' });
  });

  it('写入中途配额满:恢复导入前的全部内容,返回 write-failed', () => {
    const { storage, data } = memoryStorage('driftline:record:1');
    storage.setItem('driftline:car', 'old-car');
    storage.setItem('driftline:captions', 'old-audio');
    storage.setItem('foreign', 'keep');

    const text = JSON.stringify({
      app: 'driftline',
      version: 1,
      entries: {
        'driftline:car': 'new-car',
        'driftline:record:1': 'new-record',
        'driftline:record:2': 'new-record-2',
      },
    });

    expect(importSave(text, storage)).toEqual({ ok: false, reason: 'write-failed' });
    expect(snapshot(data)).toEqual({
      'driftline:car': 'old-car',
      'driftline:captions': 'old-audio',
      foreign: 'keep',
    });
  });
});
