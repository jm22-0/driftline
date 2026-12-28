/**
 * 拿可用的 Storage。不能直接写 `window.localStorage`:单测跑在 Node 里没有 `window`,而那边会往
 * `globalThis` 上挂一个假的;隐私模式下光是读这个属性就会抛。
 */
export function browserStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') return window.localStorage;
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}
