import { clamp } from '../core/mathx';
import { KERB } from './tuning';

/**
 * 路缘的剖面:离白线外沿 `beyond` 米处抬起多少(米)。朝赛道那面是缓坡,背面陡着落回地面。
 * 画面(`gfx/kerbMesh.ts`)和物理(`Course.sample()`)都用它,看着是坡,压上去就是坡。
 */
export function kerbProfile(beyond: number): number {
  if (beyond <= 0 || beyond >= KERB.foot) return 0;
  if (beyond < KERB.top) return (KERB.height * beyond) / KERB.top;
  if (beyond <= KERB.back) return KERB.height;
  return (KERB.height * (KERB.foot - beyond)) / (KERB.foot - KERB.back);
}

/** 这一处抬到几成:`share` 是逐行的路缘表插值出来的,和着色器里红白条在 0.5 处收尾对齐。 */
export function kerbShare(share: number): number {
  return clamp(share * 2 - 1, 0, 1);
}

/** 横着的一道道棱,轮胎吃掉大半之后剩下的起伏(米)。 */
export function kerbRib(arc: number): number {
  return KERB.ribFelt * Math.cos((arc * Math.PI * 2) / KERB.ribPitch);
}
