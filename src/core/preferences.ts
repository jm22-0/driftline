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
