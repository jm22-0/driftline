import { BoxGeometry, Vector3 } from 'three';
import { CAR } from '../game/tuning';
import { ARCH_R, type BodyShape, GROUND_Y, WHEEL_Y } from './carBody';
import { type Piece, prism, solid, span, sweep, type Vec2, wingSection } from './carRear';
import { HALF_BASE } from './carStyles';
import { skinAt } from './carWheels';

/*
 * 拉力车外面那一套:方轮眉、挡泥板、车顶进气斗、双层大尾翼。照 WRC 时代小两厢赛车的照片定的
 * 位置和大小:轮眉在轮子正上方是一道立起来的棱,尾翼和车顶齐高、端板贴着后窗两侧往下包。
 */

/** 轮眉比车身最宽处再外扩多少(米)。 */
const FLARE_OUT = 0.035;

function flare(shape: BodyShape, centre: number, side: number): Piece {
  const rings: Vector3[][] = [];
  const edge = CAR.bodyWidth / 2 + FLARE_OUT;
  const steps = 40;
  const from = -0.3;
  for (let i = 0; i <= steps; i++) {
    const a = from + (Math.PI - 2 * from) * (i / steps);
    // 两脚往下收薄,接回门槛。
    const full = Math.min(1, Math.max(0, (Math.sin(a) + 0.34) / 0.5));
    const at = (r: number, x: number): Vector3 => new Vector3(side * x, WHEEL_Y + Math.sin(a) * r, centre + Math.cos(a) * r);
    const skin = (r: number): number => skinAt(shape, centre + Math.cos(a) * r, WHEEL_Y + Math.sin(a) * r);
    const inner = ARCH_R - 0.002;
    const base = Math.min(skin(inner), edge - 0.02);
    const out = base + (edge - base) * full;
    const wide = inner + 0.03 + 0.075 * full;
    rings.push([at(inner, base - 0.03), at(inner, out), at(inner + 0.022, out + 0.002), at((inner + wide) / 2 + 0.014, (out + skin(wide)) / 2 + 0.01), at(wide, skin(wide) + 0.001), at(wide, skin(wide) - 0.03)]);
  }
  return { geometry: solid(rings), skin: 'paint', shadow: true };
}

function scoop(shape: BodyShape): Piece[] {
  const { roof } = shape;
  const half = 0.15;
  const mouth = shape.style.glass.screen - 0.1;
  const up = (x: number): number => 0.07 * (1 - Math.abs(x / half) ** 6);
  return [
    {
      skin: 'paint',
      shadow: true,
      geometry: sweep(span(-half, half, 16), (x) => {
        const h = up(x);
        return [
          [mouth, roof(mouth) + h * 0.86],
          [mouth - 0.05, roof(mouth - 0.05) + h],
          [mouth - 0.18, roof(mouth - 0.18) + h * 0.9],
          [mouth - 0.36, roof(mouth - 0.36) + 0.002],
          // 底面跟着车顶的弧走:拉直线的话中间会穿进车里,座舱顶棚上露出一块车漆。
          ...[0.36, 0.27, 0.18, 0.09, 0].map((back): Vec2 => [mouth - back, roof(mouth - back) + 0.001]),
        ];
      }),
    },
    {
      skin: 'trim',
      geometry: sweep(span(-half + 0.022, half - 0.022, 10), (x) => {
        const h = up(x) * 0.68;
        return [[mouth + 0.003, roof(mouth) + 0.008], [mouth + 0.003, roof(mouth) + Math.max(0.01, h)], [mouth - 0.02, roof(mouth) + Math.max(0.01, h)], [mouth - 0.02, roof(mouth) + 0.008]];
      }),
    },
  ];
}

function tallWing(shape: BodyShape): Piece[] {
  const { roof } = shape;
  const peak = shape.style.reference.height + GROUND_Y;
  const pieces: Piece[] = [];
  const half = 0.66;
  const top: Vec2 = [-1.54, peak + 0.01];
  const low: Vec2 = [-1.62, peak - 0.12];
  const add = (geometry: Piece['geometry'], skin: Piece['skin'] = 'carbon'): void => void pieces.push({ geometry, skin, shadow: true });
  add(sweep(span(-half, half, 16), () => wingSection(top, 0.3, 0.16)));
  add(sweep(span(-half, half, 16), () => wingSection(low, 0.24, 0.2)));
  for (const s of [-1, 1]) {
    add(
      prism([[-1.50, top[1] + 0.03], [-1.65, top[1] + 0.075], [-1.87, top[1] + 0.115], [-1.90, top[1] + 0.09], [-1.89, low[1] + 0.02], [-1.83, low[1] - 0.09], [-1.72, low[1] - 0.12], [-1.60, low[1] - 0.05], [-1.52, top[1] - 0.04]], s * half - 0.007, s * half + 0.007),
      'paint',
    );
  }
  // 竖片把上下两层撑住,前缘落在车顶后沿。
  for (const x of [-0.34, 0, 0.34]) {
    add(prism([[-1.5, roof(-1.5) - 0.012], [-1.56, top[1] + 0.006], [-1.76, top[1] + 0.03], [-1.80, low[1] + 0.03], [-1.66, low[1] - 0.012], [-1.62, roof(-1.62) - 0.012]], x - 0.006, x + 0.006));
  }
  return pieces;
}

function flaps(): Piece[] {
  const out: Piece[] = [];
  for (const centre of [HALF_BASE, -HALF_BASE]) {
    for (const s of [-1, 1]) {
      const z = centre - ARCH_R + 0.012;
      const geometry = new BoxGeometry(0.29, 0.36, 0.008).rotateX(-0.1).translate(s * 0.765, GROUND_Y + 0.255, z);
      out.push({ geometry, skin: 'trim', shadow: true });
    }
  }
  return out;
}

export function rallyKit(shape: BodyShape): Piece[] {
  return [
    ...[HALF_BASE, -HALF_BASE].flatMap((centre) => [-1, 1].map((side) => flare(shape, centre, side))),
    ...scoop(shape),
    ...tallWing(shape),
    ...flaps(),
  ];
}
