import type { Tint } from './pile';
import { PIT_TEAMS } from './pitPlan';
import { SignCanvas, textWidth } from './signText';

const BOARD_WIDTH = 512;
const BOARD_HEIGHT = 64;
const PLATE = 64;
const PLATES_PER_ROW = BOARD_WIDTH / PLATE;
const PLATE_COUNT = 48;
/** 最底下一行是几块纯色:素牌子、卷帘门。 */
const PLAIN_ROW = 16;
export const PIT_SIGNS_WIDTH = BOARD_WIDTH;
export const PIT_SIGNS_HEIGHT = PLAIN_ROW + PIT_TEAMS.length * BOARD_HEIGHT + (PLATE_COUNT / PLATES_PER_ROW) * PLATE;

/** 车队名牌和车库号码牌,拼在一张图上。 */
export function pitSignPixels(): Uint8Array {
  const w = PIT_SIGNS_WIDTH;
  const data = new Uint8Array(w * PIT_SIGNS_HEIGHT * 4);
  const block = (x0: number, y0: number, width: number, height: number, [r, g, b]: Tint): void => {
    for (let y = y0; y < y0 + height; y++) {
      for (let x = x0; x < x0 + width; x++) {
        const o = (y * w + x) * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = 255;
      }
    }
  };
  block(0, 0, w, PLAIN_ROW, [206, 206, 202]);
  PIT_TEAMS.forEach((team, i) => {
    const y = PLAIN_ROW + i * BOARD_HEIGHT;
    block(0, y, w, BOARD_HEIGHT, team.paint);
    // 下沿一道细条,字和条同色。
    block(0, y + 5, w, 3, team.ink);
    const canvas = new SignCanvas(data, w, 0, y, w, BOARD_HEIGHT);
    const size = 34;
    canvas.text(team.name, (w - textWidth(team.name, size)) / 2, 18, size, 0.19, team.ink);
  });
  const plates = PLAIN_ROW + PIT_TEAMS.length * BOARD_HEIGHT;
  for (let n = 0; n < PLATE_COUNT; n++) {
    const x = (n % PLATES_PER_ROW) * PLATE;
    const y = plates + Math.floor(n / PLATES_PER_ROW) * PLATE;
    block(x, y, PLATE, PLATE, [24, 26, 30]);
    const text = String(n + 1);
    const size = 38;
    new SignCanvas(data, w, x, y, PLATE, PLATE).text(text, (PLATE - textWidth(text, size, 0)) / 2, 13, size, 0.18, [236, 236, 232], 0);
  }
  return data;
}

/** 往里收半个多像素,缩小之后也不会混进隔壁那块牌子的颜色。 */
const INSET = 1.5;
type Uv = readonly [number, number, number, number];
/** 车队名牌在贴图上的位置,八比一。 */
export const boardUv = (team: number): Uv => [INSET / BOARD_WIDTH, (PLAIN_ROW + team * BOARD_HEIGHT + INSET) / PIT_SIGNS_HEIGHT, 1 - INSET / BOARD_WIDTH, (PLAIN_ROW + (team + 1) * BOARD_HEIGHT - INSET) / PIT_SIGNS_HEIGHT];
/** 车库号码牌。 */
export const plateUv = (n: number): Uv => {
  const k = n % PLATE_COUNT;
  const u = (k % PLATES_PER_ROW) / PLATES_PER_ROW;
  const v = (PLAIN_ROW + PIT_TEAMS.length * BOARD_HEIGHT + Math.floor(k / PLATES_PER_ROW) * PLATE) / PIT_SIGNS_HEIGHT;
  const du = INSET / BOARD_WIDTH;
  const dv = INSET / PIT_SIGNS_HEIGHT;
  return [u + du, v + dv, u + 1 / PLATES_PER_ROW - du, v + PLATE / PIT_SIGNS_HEIGHT - dv];
};
