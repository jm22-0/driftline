/** 存在本机的开关。隐私模式下 localStorage 会抛异常,那就当没存过。 */
export function loadSwitch(name: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(`driftline:${name}`);
    return raw === null ? fallback : raw === '1';
  } catch {
    return fallback;
  }
}

export function saveSwitch(name: string, on: boolean): void {
  try {
    window.localStorage.setItem(`driftline:${name}`, on ? '1' : '0');
  } catch {
    // 存不下就只管这一局。
  }
}

export function loadNumber(name: string, fallback: number): number {
  try {
    const raw = window.localStorage.getItem(`driftline:${name}`);
    const value = raw === null ? Number.NaN : Number(raw);
    return Number.isFinite(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

export function saveNumber(name: string, value: number): void {
  try {
    window.localStorage.setItem(`driftline:${name}`, String(value));
  } catch {
    // 存不下就只管这一局。
  }
}
