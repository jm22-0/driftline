/**
 * 存档的导出与导入。只认 localStorage 里 `driftline` 开头的键,别的站点或工具写的不碰。
 *
 * 导入是「先全部校验、再一次性写入」:文件哪里不对就一个字节都不动。写入中途失败(配额满)
 * 时把导入前的内容原样恢复,玩家不会因为一次失败的导入丢掉存档。
 */

const PREFIX = 'driftline:';
/** 这台机器自己的事,跟着存档搬走就错了:线上同步记到哪一版、画质、音量。 */
const LOCAL_ONLY: ReadonlySet<string> = new Set(['driftline:sync', 'driftline:quality', 'driftline:picture', 'driftline:pad-speaker', 'driftline:rays', 'driftline:audio']);
const SAVE_APP = 'driftline';
const SAVE_VERSION = 1;

/** 整个存档文件(UTF-8 字节)的上限。正常存档远小于这个数。 */
export const SAVE_SIZE_LIMIT = 5 * 1024 * 1024;

export type ImportFailure = 'not-json' | 'not-driftline' | 'too-new' | 'too-big' | 'write-failed';

export type ImportResult = { ok: true; count: number } | { ok: false; reason: ImportFailure };

function fail(reason: ImportFailure): ImportResult {
  return { ok: false, reason };
}

const carried = (key: string): boolean => key.startsWith(PREFIX) && !LOCAL_ONLY.has(key);

function driftlineKeys(storage: Storage): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key !== null && carried(key)) keys.push(key);
  }
  return keys;
}

/** `light` 不带幽灵的录像:那几十 KB 压成文字没法复制粘贴。圈速照带。 */
export function exportSave(storage: Storage, light = false): string {
  const entries: Record<string, string> = {};
  for (const key of driftlineKeys(storage).sort()) {
    const value = storage.getItem(key);
    if (value !== null) entries[key] = light ? withoutGhost(key, value) : value;
  }
  return JSON.stringify({ app: SAVE_APP, version: SAVE_VERSION, entries });
}

function withoutGhost(key: string, value: string): string {
  if (!key.startsWith('driftline:record:')) return value;
  try {
    const { ghostInput: _input, ghostTrace: _trace, ...rest } = JSON.parse(value) as Record<string, unknown>;
    return JSON.stringify(rest);
  } catch {
    return value;
  }
}

export function importSave(text: string, storage: Storage): ImportResult {
  // 先量大小再解析:超大的文件不值得花时间去 parse。
  if (new TextEncoder().encode(text).byteLength > SAVE_SIZE_LIMIT) return fail('too-big');

  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    return fail('not-json');
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return fail('not-driftline');
  const file = data as Record<string, unknown>;

  if (file.app !== SAVE_APP) return fail('not-driftline');
  if (typeof file.version !== 'number' || !Number.isInteger(file.version) || file.version < 1) {
    return fail('not-driftline');
  }
  // 更新版本写的存档,这一版不认得里面的内容,硬写进去只会坏掉。
  if (file.version > SAVE_VERSION) return fail('too-new');

  const raw = file.entries;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('not-driftline');
  const entries = new Map<string, string>();
  for (const key of Object.keys(raw)) {
    const value = (raw as Record<string, unknown>)[key];
    // 键不是 driftline 开头(包括 `__proto__` 这类)或者值不是字符串,整个文件都不要。
    if (!key.startsWith(PREFIX) || typeof value !== 'string') return fail('not-driftline');
    if (carried(key)) entries.set(key, value);
  }

  const previous = new Map<string, string>();
  for (const key of driftlineKeys(storage)) {
    const value = storage.getItem(key);
    if (value !== null) previous.set(key, value);
  }

  try {
    // 导入是整体替换:存档里没有的 driftline 键要删掉,否则旧的圈速会和新存档混在一起。
    for (const key of previous.keys()) {
      if (!entries.has(key)) storage.removeItem(key);
    }
    for (const [key, value] of entries) {
      storage.setItem(key, value);
    }
  } catch {
    restore(storage, previous);
    return fail('write-failed');
  }
  return { ok: true, count: entries.size };
}

function restore(storage: Storage, previous: ReadonlyMap<string, string>): void {
  try {
    for (const key of driftlineKeys(storage)) storage.removeItem(key);
    for (const [key, value] of previous) storage.setItem(key, value);
  } catch {
    // 连恢复都写不进去就没有更好的办法了;导入前的内容大概率还在,只是不保证。
  }
}
