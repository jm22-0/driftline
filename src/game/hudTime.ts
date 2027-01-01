/** 正在走的圈时:M'SS.mmm。 */
export function formatClock(seconds: number): string {
  const total = Math.floor(Math.max(0, seconds) * 1000 + 1e-6);
  const minutes = Math.floor(total / 60000);
  const rest = total % 60000;
  const whole = String(Math.floor(rest / 1000)).padStart(2, '0');
  return `${minutes}'${whole}.${String(rest % 1000).padStart(3, '0')}`;
}
