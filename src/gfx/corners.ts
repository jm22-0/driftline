// 搬到了 game 层(轮胎墙要参与碰撞,见 `game/corners.ts`)。gfx 侧照旧从这里取。
export { cornerOutsideSide, cornerRowMask, rowCurvature } from '../game/corners';
