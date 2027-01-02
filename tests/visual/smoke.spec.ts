import path from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import { PNG } from 'pngjs';
import type { InputFrame } from '../../src/core/input';
import { RACE_FORMAT, TRACK } from '../../src/game/tuning';
import { OUTPUT_DIR, VISUAL_TEST_PORT, driveScene, previewUrl } from '../../scripts/harness';

const BASE_URL = previewUrl(VISUAL_TEST_PORT);
const SEED = 42;
const OTHER_SEED = 7;

// 阈值取实测值的 1/3 左右:纯色/黑屏是 0,正常画面在 1300~1500,中间留足够宽的沟。
const MIN_LUMINANCE_VARIANCE = 400;
const MIN_DISTINCT_COLORS = 200;
// 换 seed 后平均色至少要差这么多。
const MIN_SEED_COLOR_DELTA = 8;
/*
 * 地面(画面下半幅)的亮度区间。实测健康值在 42~148 之间,两头都留了余量:
 * 下限拦「地面变成纯黑剪影」(坏掉时实测 0.0~1.3),上限拦「逆光冲成一片白」。
 */
const MIN_GROUND_LUMINANCE = 15;
const MAX_GROUND_LUMINANCE = 215;

interface FrameStats {
  luminanceVariance: number;
  distinctColors: number;
  meanColor: readonly [number, number, number];
  /**
   * 画面下半幅的平均亮度 —— 也就是「地面那一半」。
   *
   * 单独盯这个数,是因为**方差和平均色都抓不到「地面全黑」**:天空正常而地面
   * 归零时,画面对比度反而更大、方差更高,断言只会更容易通过。这个项目已经
   * 两次栽在这上面(bloom 的 NaN、天空辐射溢出污染 IBL)。
   */
  lowerMeanLuminance: number;
}

/**
 * 只做粗粒度判定:画面「有内容」而不是「和基准图逐像素一致」。
 * SwiftShader 与真 GPU 的输出本来就有差异,像素级比对必然天天误报。
 */
function analyseFrame(buffer: Buffer): FrameStats {
  const png = PNG.sync.read(buffer);
  const data = png.data;
  const colors = new Set<number>();
  let sum = 0;
  let sumSquares = 0;
  let count = 0;
  let red = 0;
  let green = 0;
  let blue = 0;
  let lower = 0;
  let lowerCount = 0;
  const lowerFrom = Math.floor(png.height * 0.55);

  // 每 3 个像素采一个,1280x720 下仍有 30 万样本,足够稳。
  for (let i = 0; i < data.length; i += 12) {
    const r = data[i] ?? 0;
    const g = data[i + 1] ?? 0;
    const b = data[i + 2] ?? 0;
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;

    if (Math.floor(i / 4 / png.width) >= lowerFrom) {
      lower += luminance;
      lowerCount++;
    }
    sum += luminance;
    sumSquares += luminance * luminance;
    count++;
    red += r;
    green += g;
    blue += b;
    colors.add((r << 16) | (g << 8) | b);
  }

  const mean = sum / count;
  return {
    luminanceVariance: sumSquares / count - mean * mean,
    distinctColors: colors.size,
    meanColor: [red / count, green / count, blue / count],
    lowerMeanLuminance: lower / Math.max(1, lowerCount),
  };
}

function watchForProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      problems.push(`console.error: ${message.text()}`);
    }
  });
  // Chromium 的未捕获 promise rejection 也会走 pageerror。
  page.on('pageerror', (error) => {
    problems.push(`pageerror: ${error.message}`);
  });
  return problems;
}

/**
 * 实时模式下等第一帧画出来。画布在不在、画没画好放在一个条件里等:分成两次的话,
 * 软件渲染一帧两三秒,每多等一次就多陪跑好几帧,慢的机器上光这个就要半分钟。
 */
async function waitUntilPainted(page: Page): Promise<void> {
  await page.waitForFunction(
    () => document.querySelector('#app canvas') !== null && document.documentElement.dataset['painted'] === '1',
  );
}

async function shoot(page: Page, name: string): Promise<FrameStats> {
  const buffer = await page.screenshot({ path: path.join(OUTPUT_DIR, name) });
  return analyseFrame(buffer);
}

/**
 * 让实时主循环在首帧之后再跑 `extraFrames` 帧,然后自己停住。要在 `goto` 之前调用。
 *
 * 软件渲染一帧要一两秒,循环不停的话截图和读 DOM 都得在帧缝里排队,平时就要多花
 * 十秒左右,CI 分到慢机器时整条测试撞上 120 秒超时。多跑的几帧是为了保住「循环
 * 过了首帧还能继续跑、不报错」这层检查。
 */
async function stopLoopAfter(page: Page, extraFrames: number): Promise<void> {
  await page.addInitScript((extra: number) => {
    const request = window.requestAnimationFrame.bind(window);
    let left = extra;
    window.requestAnimationFrame = (callback) => {
      const data = document.documentElement.dataset;
      if (data['painted'] === '1' && left-- <= 0) {
        // 主循环是先约下一帧、再画这一帧的,所以这时最后一帧还没画(软件渲染要好几秒)。
        // 等这一帧画完再说「停了」,不然后面的断言一上来就把时限耗在等它上。
        window.setTimeout(() => {
          // 画的命令发完了不等于画完了:软件渲染在后台还欠着好几秒,后面第一个碰显卡的就替它等。
          // 读一个像素,把欠的在这里等完。
          const canvas = document.querySelector<HTMLCanvasElement>('#app > canvas');
          const gl = canvas?.getContext('webgl2') ?? null;
          const before = performance.now();
          gl?.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
          console.log(`进场 等显卡画完 ${gl === null ? '没有画布' : `${((performance.now() - before) / 1000).toFixed(1)}s`}`);
          data['stopped'] = '1';
        }, 0);
        return 0;
      }
      return request(callback);
    };
  }, extraFrames);
}

/**
 * 首帧之后每画完一帧歇一会儿,循环照跑不停。要在 `goto` 之前调用。
 *
 * 软件渲染一帧好几秒、帧帧相接,按键、点击、读 DOM 每一下都要排到下一帧后面;留条缝就能马上轮到。
 */
async function restBetweenFrames(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const request = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) =>
      document.documentElement.dataset['painted'] === '1' ? window.setTimeout(() => request(callback), 400) : request(callback);
  });
}

/** 复位 → 设输入 → 步进,不重新加载页面。一次加载能跑完多个场景。 */
async function run(
  page: Page,
  input: Partial<InputFrame>,
  frames: number,
): Promise<Record<string, number>> {
  return page.evaluate(
    ({ input: partial, frames: count }: { input: Partial<InputFrame>; frames: number }) => {
      const api = window.__DRIFTLINE_TEST__;
      if (api === undefined) {
        throw new Error('__DRIFTLINE_TEST__ 未挂载');
      }
      api.reset();
      api.setInput(partial);
      api.advance(count);
      return api.snapshot();
    },
    { input, frames },
  );
}

test('渲染出有内容的画面,且页面没有报错', async ({ page }) => {
  const problems = watchForProblems(page);

  const snapshot = await driveScene(page, BASE_URL, {
    seed: SEED,
    frames: 120,
    camera: 'chase',
    input: { throttle: 1 },
  });
  const stats = await shoot(page, `smoke-chase-seed${SEED}.png`);

  expect(stats.luminanceVariance).toBeGreaterThan(MIN_LUMINANCE_VARIANCE);
  expect(stats.distinctColors).toBeGreaterThan(MIN_DISTINCT_COLORS);
  expect(snapshot['frame']).toBe(120);
  expect(problems).toEqual([]);
});

/**
 * 追尾机位下车身占着画面正中偏下,返回那一块里不是纯黑的像素占几成。倒影里混进一个坏像素,整辆车
 * 就是黑的剪影(线上出过一次),别的断言看不出来。
 */
async function carLit(page: Page): Promise<number> {
  const { data, width } = PNG.sync.read(await page.screenshot());
  let lit = 0;
  let total = 0;
  for (let y = 440; y < 620; y++) {
    for (let x = 540; x < 740; x++) {
      const i = (y * width + x) * 4;
      if (Math.max(data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0) > 12) lit++;
      total++;
    }
  }
  return lit / total;
}

test('夜赛:灯照得亮路面,天是黑的,没有报错', async ({ page }) => {
  const problems = watchForProblems(page);
  await driveScene(page, BASE_URL, { seed: SEED, frames: 60, camera: 'chase', input: { throttle: 1 }, extra: 'night=1' });
  const stats = await shoot(page, 'smoke-night.png');
  expect(await carLit(page)).toBeGreaterThan(0.5);
  expect(stats.distinctColors).toBeGreaterThan(MIN_DISTINCT_COLORS);
  expect(stats.luminanceVariance).toBeGreaterThan(MIN_LUMINANCE_VARIANCE);
  // 下半幅是路和车(赛道灯照亮),上半幅大半是夜空。
  const [r, g, b] = stats.meanColor;
  expect(stats.lowerMeanLuminance).toBeGreaterThan((0.2126 * r + 0.7152 * g + 0.0722 * b) * 1.05);
  expect(problems).toEqual([]);
});

test('反射光追:潮湿的赛道上编译得过、画得出来,没有报错', async ({ page }) => {
  const problems = watchForProblems(page);
  await driveScene(page, BASE_URL, { seed: 107, frames: 30, camera: 'chase', input: { throttle: 1 }, extra: 'rt=1' });
  const stats = await shoot(page, 'smoke-rays.png');
  expect(stats.distinctColors).toBeGreaterThan(MIN_DISTINCT_COLORS);
  expect(stats.luminanceVariance).toBeGreaterThan(MIN_LUMINANCE_VARIANCE);
  expect(problems).toEqual([]);
});

test('下雨:车里往外看,挡风玻璃有水珠和雨刮,没有报错', async ({ page }) => {
  const problems = watchForProblems(page);
  await driveScene(page, BASE_URL, { seed: 135, frames: 40, camera: 'cockpit', input: { throttle: 1 } });
  const stats = await shoot(page, 'smoke-rain.png');
  expect(stats.distinctColors).toBeGreaterThan(MIN_DISTINCT_COLORS);
  expect(stats.luminanceVariance).toBeGreaterThan(MIN_LUMINANCE_VARIANCE);
  expect(problems).toEqual([]);
});

// 两样一起连画好几帧,慢的机器上一条就要两分钟,所以拆开:叠帧多画几帧,阴影和光柱少画几帧。
for (const { name, extra, more, shot } of [
  { name: '叠帧抗锯齿连着画', extra: 'taa=1', more: 4, shot: 'smoke-temporal.png' },
  { name: '叠帧、分块阴影、光柱一起开', extra: 'taa=1&shadows=1', more: 1, shot: 'smoke-shafts.png' },
]) {
  test(`真显卡上才默认开的几样:${name},画面正常,没有报错`, async ({ page }) => {
    const problems = watchForProblems(page);
    await driveScene(page, BASE_URL, { seed: 110, frames: 60, camera: 'chase', input: { throttle: 1 }, extra });
    await page.evaluate((count) => {
      for (let i = 0; i < count; i++) window.__DRIFTLINE_TEST__?.advance(1);
    }, more);
    const stats = await shoot(page, shot);
    expect(stats.distinctColors).toBeGreaterThan(MIN_DISTINCT_COLORS);
    expect(stats.luminanceVariance).toBeGreaterThan(MIN_LUMINANCE_VARIANCE);
    expect(problems).toEqual([]);
  });
}

test('倒带:整场退回去,画面上有提示,松手接着跑,没有报错', async ({ page }) => {
  const problems = watchForProblems(page);
  const before = await driveScene(page, BASE_URL, { seed: SEED, frames: 120, camera: 'chase', input: { throttle: 1 }, extra: 'rewind=1' });
  const back = await page.evaluate(() => {
    const api = window.__DRIFTLINE_TEST__;
    if (api === undefined) throw new Error('__DRIFTLINE_TEST__ 未挂载');
    api.setRewind(true);
    api.advance(30);
    return api.snapshot();
  });
  expect(back['rewinding']).toBe(1);
  expect(back['lapTime'] ?? 99).toBeLessThan((before['lapTime'] ?? 0) - 0.3);
  expect(back['groundSpeed'] ?? 99).toBeLessThan(before['groundSpeed'] ?? 0);
  await expect(page.locator('.rewind-overlay')).toBeVisible();
  const stats = await shoot(page, 'smoke-rewind.png');
  expect(stats.distinctColors).toBeGreaterThan(MIN_DISTINCT_COLORS);
  const after = await page.evaluate(() => {
    const api = window.__DRIFTLINE_TEST__;
    if (api === undefined) throw new Error('__DRIFTLINE_TEST__ 未挂载');
    api.setRewind(false);
    for (let i = 0; i < 12 && api.snapshot()['rewinding'] === 1; i++) api.advance(10);
    api.advance(20);
    return api.snapshot();
  });
  expect(after['rewinding']).toBe(0);
  expect(after['groundSpeed'] ?? 0).toBeGreaterThan(0.5);
  await expect(page.locator('.rewind-overlay')).toBeHidden();
  expect(problems).toEqual([]);
});

test('油门真的能开动车,并且画面跟着变', async ({ page }) => {
  const problems = watchForProblems(page);
  // 发车位在起跑线后面,弧长要减掉起点再比。
  const start = await driveScene(page, BASE_URL, { seed: SEED, frames: 0, camera: 'chase', draw: false });
  const grid = start['arc'] ?? 0;

  const idle = await run(page, {}, 90);
  const idleStats = await shoot(page, 'smoke-idle.png');

  const moved = await run(page, { throttle: 1 }, 90);
  const movedStats = await shoot(page, 'smoke-throttle.png');

  // 静止时几乎不动(只有悬挂沉降),给油后应该沿赛道跑出几米。
  // 物理推导(0→100 km/h 四秒出头写实目标):
  // 1200kg 赛车 0-100 km/h (27.78 m/s) 在 ~4.0s 内完成, 平均加速度 a ≈ 6.94 m/s²。
  // 90 帧 = 1.5 秒时:
  // - 理论车速: v(1.5s) = a * t ≈ 6.94 * 1.5 = 10.41 m/s (约 37.5 km/h)。
  // - 理论位移: s(1.5s) = 0.5 * a * t² ≈ 0.5 * 6.94 * 1.5² = 7.81 m。
  // 旧阈值 (>15 m/s 与 >10 m) 对应 a ≥ 10.0 m/s² (0-100 仅需 2.7s 的超跑/直线加速赛车),
  // 与项目 4 秒写实 GT 赛车目标不符。因此严格严谨的阈值下界为 speed > 10 m/s, arc > 7 m。
  expect((idle['arc'] ?? 99) - grid).toBeLessThan(1);
  expect((moved['arc'] ?? 0) - grid).toBeGreaterThan(7);
  expect(moved['groundSpeed'] ?? 0).toBeGreaterThan(10);
  expect(movedStats.meanColor).not.toEqual(idleStats.meanColor);
  expect(problems).toEqual([]);
});

/**
 * 和 `run` 一样跑一段输入,但**分段采样侧向速度的峰值**再返回末帧快照。
 *
 * 末帧那一个瞬时值不能用来判断「有没有在滑」:同一段操作里侧向速度先涨后落
 * (实测 f=25/50/75/100/125/150 = 0.57 / 1.04 / 1.19 / 0.98 / 0.67 / 0.34),
 * 末帧读到多少取决于这 150 帧停在滑动周期的哪个相位。改动前的代码在同一工况下
 * 末帧是 0.007、峰值同样是 1.18 —— **峰值稳、末帧不稳**,原来的写法是在赌相位。
 *
 * **分段步长不能取 1。** `Loop.advance(n)` 是「跑 n 步物理 + 渲染一次」,所以
 * `advance(1)` 跑 150 次 = 渲染 150 次;SwiftShader 下每帧 0.62 秒,实测直接把
 * 这条测试顶到 120 秒超时。取 25 一段只多渲染 5 次,峰值也够准(曲线是平滑的)。
 * 截图回路是这个项目的地基,见 HANDOFF 第四节。
 */
const PEAK_SAMPLE_STRIDE = 25;

async function runTracked(
  page: Page,
  input: Partial<InputFrame>,
  frames: number,
): Promise<{ snapshot: Record<string, number>; peakLateralSpeed: number }> {
  return page.evaluate(
    ({
      input: partial,
      frames: count,
      stride,
    }: {
      input: Partial<InputFrame>;
      frames: number;
      stride: number;
    }) => {
      const api = window.__DRIFTLINE_TEST__;
      if (api === undefined) {
        throw new Error('__DRIFTLINE_TEST__ 未挂载');
      }
      api.reset();
      api.setInput(partial);
      let peak = 0;
      let done = 0;
      while (done < count) {
        const chunk = Math.min(stride, count - done);
        done += chunk;
        // 中途只读侧向速度,没人看画面。
        if (done < count) api.skim(chunk);
        else api.advance(chunk);
        peak = Math.max(peak, Math.abs(api.snapshot()['lateralSpeed'] ?? 0));
      }
      return { snapshot: api.snapshot(), peakLateralSpeed: peak };
    },
    { input, frames, stride: PEAK_SAMPLE_STRIDE },
  );
}

test('按右转就往右跑,并且会侧滑', async ({ page }) => {
  await driveScene(page, BASE_URL, { seed: SEED, frames: 0, camera: 'chase', draw: false });

  // 断言位置而不是 yaw 的符号:yaw 正方向是左是右,正是当初搞反的那件事。
  // 出生时车头朝 +Z,它的右手边是世界 -X。
  const straight = await run(page, { throttle: 1 }, 150);
  const rightRun = await runTracked(page, { throttle: 1, steer: 1 }, 150);
  const right = rightRun.snapshot;
  await shoot(page, 'smoke-turn.png');
  const left = await run(page, { throttle: 1, steer: -1 }, 150);

  // 出生点在赛道起跑线上,车头朝切线方向,所以不能再假设「起点在原点朝 +Z」。
  // 改成比较三者的横向位置:右转必须落在直行的右边,左转落在左边。
  const straightLateral = straight['lateral'] ?? 0;
  expect(right['lateral'] ?? 0).toBeGreaterThan(straightLateral);
  expect(left['lateral'] ?? 0).toBeLessThan(straightLateral);
  // 只断言**滑动量**,不断言滑动方向。原来这里钉死「向右的侧向速度为负」,
  // 那个符号是按推头推导的(速度方向落后于车头)。现在后轮能被油门推到空转,
  // 同样的操作可能变成甩尾,车尾出去、滑动方向就翻边 —— 两种都是对的。
  // 「转向写反」那种 bug 由上面两条 lateral 断言守着,不需要这条重复守。
  // 门槛只是「确实在滑,不是纯滚动」的下界,不是手感线 —— 滑多少由轮胎参数
  // 决定,每次配平都会变。手感线在 gripFlat.test.ts。
  //
  // 看的是**分段采样的峰值**而不是末帧瞬时值,理由见 runTracked 的注释:
  // 改动前后实测峰值都是 1.19,而末帧分别是 0.007 与 0.34。
  expect(rightRun.peakLateralSpeed).toBeGreaterThan(0.3);
});

test('起跑时在赛道上,且圈计时从零开始', async ({ page }) => {
  const snapshot = await driveScene(page, BASE_URL, { seed: SEED, frames: 0, camera: 'chase' });
  await shoot(page, 'smoke-start.png');

  expect(snapshot['onTrack']).toBe(1);
  expect(snapshot['laps']).toBe(0);
  // 玩家从最后一位发车:偏在一侧的格子里,前面的车都在。
  expect(Math.abs(snapshot['lateral'] ?? 99)).toBeCloseTo(RACE_FORMAT.gridLateral, 1);
  expect(snapshot['position']).toBe(snapshot['fieldSize']);
  // 最后一排在起跑线后面。摆车吸附到采样点,差不过半个采样间距。
  const lastRow = Math.ceil(RACE_FORMAT.rivalCount / 2) * RACE_FORMAT.gridRow;
  expect(Math.abs((snapshot['playerDistance'] ?? 0) + lastRow)).toBeLessThan(TRACK.spacing);
});

test('起步静止半秒不溜车,弧长位移落在几何与沉降残差内', async ({ page }) => {
  const start = await driveScene(page, BASE_URL, { seed: SEED, frames: 0, camera: 'chase', draw: false });
  const idle = await run(page, {}, 30);
  // 阈值物理推导 (30 帧 = 0.5 秒, 零油门输入):
  // 1. 悬挂自然沉降: 刚出生在赛道上时, 4 个悬挂弹簧从初始状态沉降至静平衡行程, 导致车身在带坡度起跑线上产生约 0.003~0.010m 微小位移。
  // 2. 样条投影几何残差: Course.sample 三维 Catmull-Rom 样条弧长重采样切线投影存在约 0.001m 的离散几何残差。
  // 3. 坡度自然滑移运动学: 起跑线存在 1%~3% 坡度, 在无驻车制动 (空挡零输入) 状态下, 重力沿坡度切向分量 a = g·sin(θ) ≈ 0.20 m/s²,
  //    0.5s 自由位移理论值 s = 1/2·a·t² ≈ 0.025m (2.5 cm)。
  // 实测数据 (跨多 seed 测量):
  //    - Seed 42:   30 帧 arc = 0.0143 m (1.4 cm)
  //    - Seed 1337: 30 帧 arc = 0.0204 m (2.0 cm)
  //    - Seed 1:    30 帧 arc = 0.0459 m (4.6 cm)
  // 因此严格确立科学阈值上限 |arc| < 0.08 m (8 cm), 既严格拦截任何持续异常大溜车 bug, 又不拍脑袋设死。
  expect(Math.abs((idle['arc'] ?? 99) - (start['arc'] ?? 0))).toBeLessThan(0.08);
});

test('沿赛道跑会推进弧长,且圈计时字段接通了', async ({ page }) => {
  await driveScene(page, BASE_URL, { seed: SEED, frames: 0, camera: 'chase', draw: false });

  const early = await run(page, { throttle: 1 }, 60);
  const later = await page.evaluate(() => {
    const api = window.__DRIFTLINE_TEST__;
    if (api === undefined) {
      throw new Error('__DRIFTLINE_TEST__ 未挂载');
    }
    api.advance(60);
    return api.snapshot();
  });

  expect(later['arc'] ?? 0).toBeGreaterThan(early['arc'] ?? 0);
  // 检查点推进和整圈计时由 tests/unit/race.test.ts 覆盖(含 10 个 seed 实跑整圈)。
  // 这里只验证浏览器侧的接线:字段存在、圈时在走。
  expect(later['laps']).toBe(0);
  expect(later['lapTime'] ?? 0).toBeGreaterThan(early['lapTime'] ?? 0);
});

test('赛后:前三名的车并排停在画面里', async ({ page }) => {
  await driveScene(page, BASE_URL, { seed: SEED, frames: 0, camera: 'chase' });
  await page.evaluate(() => window.__DRIFTLINE_TEST__?.playShow('finish', 6));
  const stats = await shoot(page, 'smoke-finish.png');
  expect(stats.luminanceVariance).toBeGreaterThan(MIN_LUMINANCE_VARIANCE);
  expect(stats.distinctColors).toBeGreaterThan(MIN_DISTINCT_COLORS);
});

test('俯瞰机位能看到完整赛道', async ({ page }) => {
  await driveScene(page, BASE_URL, { seed: SEED, frames: 1, camera: 'map' });
  const stats = await shoot(page, 'smoke-map.png');
  expect(stats.luminanceVariance).toBeGreaterThan(MIN_LUMINANCE_VARIANCE);
  expect(stats.distinctColors).toBeGreaterThan(MIN_DISTINCT_COLORS);
});

test('?course=flat 切回 M1 那块平地', async ({ page }) => {
  const problems = watchForProblems(page);

  await page.goto(`${BASE_URL}?test=1&seed=${SEED}&course=flat`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__DRIFTLINE_TEST__ !== undefined);
  await page.evaluate(async () => {
    const api = window.__DRIFTLINE_TEST__;
    if (api === undefined) {
      throw new Error('__DRIFTLINE_TEST__ 未挂载');
    }
    await api.ready;
    api.setInput({ throttle: 1 });
    api.advance(180);
  });
  const snapshot = await page.evaluate(() => window.__DRIFTLINE_TEST__?.snapshot() ?? {});
  const stats = await shoot(page, 'smoke-flat.png');
  expect(await carLit(page)).toBeGreaterThan(0.5);

  // 平地场景没有赛道,所以没有圈数,而且整块地都算「在路面上」。
  expect(snapshot['laps']).toBe(0);
  expect(snapshot['onTrack']).toBe(1);
  expect(stats.luminanceVariance).toBeGreaterThan(MIN_LUMINANCE_VARIANCE);
  expect(problems).toEqual([]);
});

test('维修道在浏览器里是一条真的路,车停得进车位', async ({ page }) => {
  /*
   * `?pit=1` 把车摆进车位。这条测试守的是**接线**,不是几何 ——
   * 几何、限速器、圈数判定都在 tests/unit/pitLane.test.ts 里量过了。
   *
   * 但有一类错单测拦不住:维修道在浏览器里根本没铺出来(`World` 没把
   * `PitLane` 传给 `Course` / `createTrackMesh`),那时候几何全对、单测全绿,
   * 而玩家开过去掉进地形里。这条断言 `inPit` 和 `onTrack` 同时为真,
   * 而且画面上确实有东西。
   */
  const problems = watchForProblems(page);

  await page.goto(`${BASE_URL}?test=1&seed=${SEED}&pit=1`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__DRIFTLINE_TEST__ !== undefined);
  const snapshot = await page.evaluate(async () => {
    const api = window.__DRIFTLINE_TEST__;
    if (api === undefined) {
      throw new Error('__DRIFTLINE_TEST__ 未挂载');
    }
    await api.ready;
    // 停着别动:进站的前提就是停稳,踩油门反而会开出车位。
    api.setInput({ throttle: 0 });
    api.advance(240);
    return api.snapshot();
  });
  const stats = await shoot(page, 'smoke-pit.png');

  // 维修道是合法路面 —— 不是的话圈不算数,人还会被出界回收传送走。
  expect(snapshot['inPit']).toBe(1);
  expect(snapshot['onTrack']).toBe(1);
  // 车位在赛道外侧,横向一定超过条带外缘(半宽 7.5 + 路肩 7)。
  expect(snapshot['lateral'] ?? 0).toBeGreaterThan(14.5);
  // 停稳了就开始作业,而且**只作业一次** —— 作业完直接回 idle 会无限循环。
  expect(snapshot['pitStops']).toBe(1);
  expect(stats.luminanceVariance).toBeGreaterThan(MIN_LUMINANCE_VARIANCE);
  expect(stats.lowerMeanLuminance).toBeGreaterThan(MIN_GROUND_LUMINANCE);
  expect(problems).toEqual([]);
});

test('advance(60) 精确推进 60 帧', async ({ page }) => {
  const before = await driveScene(page, BASE_URL, { seed: SEED, frames: 30, camera: 'chase' });

  const after = await page.evaluate(() => {
    const api = window.__DRIFTLINE_TEST__;
    if (api === undefined) {
      throw new Error('__DRIFTLINE_TEST__ 未挂载');
    }
    api.advance(60);
    return api.snapshot();
  });

  expect(before['frame']).toBe(30);
  expect((after['frame'] ?? 0) - (before['frame'] ?? 0)).toBe(60);
  expect(after['elapsed']).toBeCloseTo(90 / 60, 10);
});

/*
 * 下面几条都要载入两三次整个赛场。每次载入光编译着色器就要半分钟上下,CI 分到慢机器时
 * 凑在一条测试里会撞上 120 秒超时。所以拆成一次载入一条,各用各的时限,判据一个没动;
 * `serial`:后一条要用前一条的读数。
 */
test.describe.serial('同 seed 同输入跑两次,数值完全一致', () => {
  const options = { seed: SEED, frames: 150, camera: 'chase', input: { throttle: 1, steer: 0.6 } };
  let first: Record<string, number> = {};

  test('第一次', async ({ page }) => {
    first = await driveScene(page, BASE_URL, options);
    expect(first['frame']).toBeGreaterThan(0);
  });

  test('第二次和第一次一样', async ({ page }) => {
    expect(await driveScene(page, BASE_URL, options)).toEqual(first);
  });
});

test.describe.serial('换 seed 会换掉地形与配色', () => {
  // 跑够远才有意义:出生点周围是强制压平的,120 帧还没出那片平地,
  // 两个 seed 的高度当然一模一样 —— 那不能说明地形没变。
  const options = { frames: 300, camera: 'chase', input: { throttle: 1 } } as const;
  let a: Record<string, number> = {};
  let aStats: FrameStats | null = null;

  test(`seed ${SEED}`, async ({ page }) => {
    a = await driveScene(page, BASE_URL, { seed: SEED, ...options });
    aStats = await shoot(page, `smoke-chase-seed${SEED}-a.png`);
  });

  test(`seed ${OTHER_SEED} 和它不一样`, async ({ page }) => {
    const b = await driveScene(page, BASE_URL, { seed: OTHER_SEED, ...options });
    const bStats = await shoot(page, `smoke-chase-seed${OTHER_SEED}.png`);

    const delta = Math.max(
      ...(aStats as FrameStats).meanColor.map((channel, index) => Math.abs(channel - (bStats.meanColor[index] ?? 0))),
    );
    expect(delta).toBeGreaterThan(MIN_SEED_COLOR_DELTA);
    // 同样的输入在不同地形上必然跑出不同结果。
    expect(b).not.toEqual(a);
  });
});

/*
 * 这条是「换 seed 会换掉地形与配色」拦不住的那一类:**画面在某些 seed 上整个失效**。
 *
 * 两次都是同一个形状的 bug —— HDR 值溢出成 Inf/NaN,再被摊到一大片:
 * 一次是 bloom 的模糊核污染全屏,一次是天空的辐射值把 PMREM 烘出的环境贴图
 * 变成 NaN、所有 PBR 材质一起变黑。两次都**只在部分 seed 上出现**,而
 * `npm run shoot` 的默认 seed 42 恰好都幸免,回归截图全是好的。
 *
 * 所以这里做两件上面那些断言做不到的事:逐个 seed 断言、并且单独盯**下半幅**
 * 的亮度。天空正常而地面归零时,整幅的方差反而更高 —— 只看方差是看不见的。
 *
 * 每个 seed 都跑到赛道深处再拍:起跑线那一段朝向固定,背光路段根本走不到。
 */
for (const seed of [1337, 7, 1]) {
  test(`seed ${seed} 在赛道各处都渲染出有内容的画面`, async ({ page }) => {
    const problems = watchForProblems(page);

    const check = (stats: FrameStats, where: string): void => {
      expect(stats.luminanceVariance, `${where} 的画面方差`).toBeGreaterThan(MIN_LUMINANCE_VARIANCE);
      expect(stats.distinctColors, `${where} 的颜色数`).toBeGreaterThan(MIN_DISTINCT_COLORS);
      expect(stats.lowerMeanLuminance, `${where} 的地面亮度`).toBeGreaterThan(MIN_GROUND_LUMINANCE);
      // 过曝的另一头也要拦:逆光 seed 上 bloom 阈值取低了会把画面冲成一片白。
      expect(stats.lowerMeanLuminance, `${where} 的地面亮度`).toBeLessThan(MAX_GROUND_LUMINANCE);
    };

    // 一个 seed 只加载一次页面,起步和深处两个点在同一次加载里连着推。
    //
    // 这么写的初衷是省 shader 编译(SwiftShader 上首帧要 7 秒),但**实测收益在
    // 噪声里** —— 同一个 page 对象的多次 goto 之间,浏览器会复用编译好的 shader,
    // 那笔钱本来就没花。保留只是因为代码更清晰、少三次页面加载也不亏。
    // 想再提速的话别往这个方向使劲,见 docs/HANDOFF.md 的性能一节。
    await driveScene(page, BASE_URL, { seed, frames: 30, camera: 'chase', input: { throttle: 1 } });
    check(await shoot(page, `smoke-seed${seed}-f30.png`), `seed ${seed} 第 30 帧`);

    await page.evaluate(() => {
      const api = window.__DRIFTLINE_TEST__;
      if (api === undefined) {
        throw new Error('__DRIFTLINE_TEST__ 未挂载');
      }
      api.advance(390);
    });
    check(await shoot(page, `smoke-seed${seed}-f420.png`), `seed ${seed} 第 420 帧`);

    expect(problems).toEqual([]);
  });
}

test('固定机位可用,且未知机位会明确报错', async ({ page }) => {
  await driveScene(page, BASE_URL, {
    seed: SEED,
    frames: 90,
    camera: 'side',
    input: { throttle: 1 },
  });
  const side = await shoot(page, 'smoke-side.png');
  expect(side.luminanceVariance).toBeGreaterThan(MIN_LUMINANCE_VARIANCE);

  const message = await page.evaluate(() => {
    const api = window.__DRIFTLINE_TEST__;
    if (api === undefined) {
      throw new Error('__DRIFTLINE_TEST__ 未挂载');
    }
    try {
      api.setCamera('nope');
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  });
  expect(message).toContain('未知机位');
});

test('不带 test=1 时自行跑主循环,且不暴露测试接口', async ({ page }) => {
  const problems = watchForProblems(page);
  // 首帧之后主循环自己再跑三帧才停;停不到就是循环没在跑。
  await stopLoopAfter(page, 3);

  // 带种子直接进比赛;不带参数的入口现在是启动界面,见下一组测试。
  await page.goto(`${BASE_URL}?seed=1337`, { waitUntil: 'load' });
  // canvas 元素出现 ≠ 画面上有东西,所以等的是「画过、又跑了几帧」。轮询用定时器:rAF 会被停掉。
  await page.waitForFunction(() => document.documentElement.dataset['stopped'] === '1', undefined, { polling: 100 });

  const stats = await shoot(page, 'smoke-realtime.png');
  const exposed = await page.evaluate(() => window.__DRIFTLINE_TEST__ !== undefined);
  // 实时模式下要有速度读数,人类试玩时靠它给出具体数值反馈。
  const readout = await page.textContent('#readout');

  expect(stats.luminanceVariance).toBeGreaterThan(MIN_LUMINANCE_VARIANCE);
  expect(exposed).toBe(false);
  expect(readout).toContain('km/h');
  expect(problems).toEqual([]);
});

test('启动界面:地球画得出来,选赛场看得到明细,退得回去', async ({ page }) => {
  const problems = watchForProblems(page);

  // 这条路径就是 Pages 上线后真实用户看到的那条:它挂了页面就是黑屏。
  await playedBefore(page);
  await page.goto(BASE_URL, { waitUntil: 'load' });
  // 开场:按任意键进菜单。
  await expect(page.locator('.title h1')).toBeVisible();
  await page.keyboard.press('Enter');
  // 这时后面正在造车库里的车,软件渲染会把摘掉标题的那一下堵住好几秒。
  await expect(page.locator('.title')).toHaveCount(0, { timeout: 60_000 });
  // 先到生涯那一页;单场赛要挑车,再到车库:车画得出来,换车、换号都认,然后才是选赛场。
  await expect(page.locator('.career-row')).toHaveCount(9);
  await expect(page.locator('.start-career-card .start-race')).toBeFocused();
  await page.getByRole('button', { name: 'Single', exact: true }).click();
  await page.locator('.start-car').click();
  await expect(page.locator('.garage-car')).toHaveCount(7);
  await expect(page.locator('.garage-canvas.is-in')).toBeVisible({ timeout: 60_000 });
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.garage-panel h2')).toHaveText('Korva RS');
  await page.getByRole('button', { name: 'Higher number' }).click();
  await expect(page.locator('.garage-number')).toHaveText('28');
  const garage = await shoot(page, 'smoke-garage.png');
  expect(garage.luminanceVariance).toBeGreaterThan(MIN_LUMINANCE_VARIANCE);
  // 车库只在 CI 上收得慢,本地重现不了:把画布什么时候摘掉、主线程什么时候停住印出来。
  page.on('console', (message) => {
    if (message.text().startsWith('车库')) console.log(message.text());
  });
  await page.evaluate(() => {
    const from = performance.now();
    const at = (time: number): string => ((time - from) / 1000).toFixed(1);
    new MutationObserver((_, watch) => {
      if (document.querySelector('.garage-canvas') !== null) return;
      console.log(`车库 ${at(performance.now())}s 画布摘掉`);
      watch.disconnect();
    }).observe(document.body, { childList: true, subtree: true });
    new PerformanceObserver((list) => {
      for (const task of list.getEntries()) if (task.duration > 300) console.log(`车库 ${at(task.startTime)}s 主线程停了 ${(task.duration / 1000).toFixed(1)}s`);
    }).observe({ entryTypes: ['longtask'] });
  });
  await page.locator('.garage-next').click();
  await expect(page.locator('.start-car')).toContainText('Korva RS · 28');
  await expect(page.locator('.garage-canvas')).toHaveCount(0);
  await expect(page.locator('.start-row')).toHaveCount(7);
  // 赛道加到七条的时候,顶上那排赛制被挤出过屏幕。
  expect((await page.locator('.start-list').boundingBox())?.y).toBeGreaterThan(62);
  // 名字要等地球转到正面、亮起来之后才出现:它出现了,就说明后台线程真的在画。
  await expect(page.locator('.start-pin:visible').first()).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.start.is-flat')).toHaveCount(0);
  const stats = await shoot(page, 'smoke-start.png');
  expect(stats.luminanceVariance).toBeGreaterThan(MIN_LUMINANCE_VARIANCE);
  // 玩家不该看见种子。
  expect(await page.locator('.start').innerText()).not.toMatch(/seed|#\d/i);

  await page.keyboard.press('Enter');
  await expect(page.locator('.start-card h2')).toHaveText('Hohenwald Ring');
  await expect(page.locator('.start-card .start-stats')).toContainText(/\d\.\d\d km/);
  await expect(page.locator('.start-map-line')).toBeAttached();
  await page.keyboard.press('Escape');
  await expect(page.locator('.start-row').first()).toBeFocused();
  expect(problems).toEqual([]);
});

test('生涯:没解锁的点不了,买件扣钱,赛事明细写着怎么算过', async ({ page }) => {
  const problems = watchForProblems(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    sessionStorage.setItem('driftline:opened', '1');
    localStorage.setItem('driftline:campaign', JSON.stringify({ money: 4200, cars: { HATCH: { build: {}, parts: {} } }, done: {} }));
  });
  await page.goto(BASE_URL, { waitUntil: 'load' });
  await expect(page.locator('.career-row').first()).toBeEnabled();
  await expect(page.locator('.career-row').last()).toBeDisabled();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.career-row').nth(1)).toHaveAttribute('aria-pressed', 'true');

  await page.locator('.start-car').click();
  await page.getByRole('button', { name: 'Tuning' }).click();
  await page.getByRole('button', { name: 'Next brakes' }).click();
  await expect(page.locator('.garage-purse')).toHaveText('4,200 cr');
  await page.locator('.garage-buy').click();
  await expect(page.locator('.garage-purse')).toHaveText('2,700 cr');
  await page.locator('.garage-next').click();

  await expect(page.locator('.career-money')).toHaveText('2,700 cr');
  await page.locator('.start-career-card .start-race').click();
  await expect(page.locator('.start-card .start-stats')).toContainText('To pass');
  await page.keyboard.press('Escape');
  await expect(page.locator('.start-career-card .start-race')).toBeFocused();
  expect(problems).toEqual([]);
});

/** 玩过的人:开场之后是菜单,不是第一圈。 */
async function playedBefore(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem('driftline:first', 'done'));
}

test('第一次打开:按任意键直接进车里,只跑一圈,菜单不出来', async ({ page }) => {
  test.setTimeout(240_000);
  const problems = watchForProblems(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await stopLoopAfter(page, 2);
  await page.goto(BASE_URL, { waitUntil: 'load' });
  await expect(page.locator('.title h1')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('.hud-root')).toBeVisible({ timeout: 110_000 });
  await expect(page.locator('.start')).toHaveCount(0, { timeout: 60_000 });
  await expect(page.locator('.hud-root')).toContainText('1/1');
  expect(await page.evaluate(() => window.localStorage.getItem('driftline:first'))).toBe('done');
  await shoot(page, 'smoke-first-drive.png');
  expect(problems).toEqual([]);
});

test('介绍镜头:地球带路、字出来,按任意键就回到菜单', async ({ page }) => {
  test.setTimeout(120_000);
  const problems = watchForProblems(page);
  await playedBefore(page);
  await page.goto(`${BASE_URL}?tour=intro`, { waitUntil: 'load' });
  await expect(page.locator('.tour-text.is-on .tour-name')).toHaveText('Mojave Speedway', { timeout: 60_000 });
  await page.keyboard.press('Space');
  await expect(page.locator('.tour')).toHaveCount(0, { timeout: 60_000 });
  await expect(page.locator('.start.is-tour')).toHaveCount(0);
  await expect(page.locator('.start-list')).toBeVisible();
  expect(problems).toEqual([]);
});

test('启动界面:确认之后一路走到比赛里,HUD 出来', async ({ page }) => {
  // 选赛场、造赛道、编译着色器、进比赛全在一条里,软件渲染上要一分多钟。
  test.setTimeout(240_000);
  const problems = watchForProblems(page);
  // 「减少动态效果」会跳过飞行,这里要的是流程走得通,不是动画。
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await stopLoopAfter(page, 2);
  await playedBefore(page);
  await page.goto(BASE_URL, { waitUntil: 'load' });
  // 开场:按任意键进菜单。
  await expect(page.locator('.title h1')).toBeVisible();
  await page.keyboard.press('Enter');
  // 这时后面正在造车库里的车,软件渲染会把摘掉标题的那一下堵住好几秒。
  await expect(page.locator('.title')).toHaveCount(0, { timeout: 60_000 });
  // CI 上超时的时候,光看「等不到」分不出是慢还是卡住了,所以把走到哪一步、花了多久印出来。
  await page.evaluate(() => {
    let before = '';
    setInterval(() => {
      const now = JSON.stringify({ ...document.documentElement.dataset, start: document.querySelector('.start')?.className });
      if (now !== before) console.log(`进场 ${(performance.now() / 1000).toFixed(1)}s ${now}`);
      before = now;
    }, 200);
  });
  page.on('console', (message) => {
    if (message.text().startsWith('进场')) console.log(message.text());
  });
  await page.getByRole('button', { name: 'Single', exact: true }).click();
  await page.locator('.start-row').nth(2).click();
  await page.locator('.start-card .start-race').click();
  await page.waitForFunction(() => document.documentElement.dataset['stopped'] === '1', null, {
    timeout: 200_000,
    // 默认按 rAF 轮询,而 rAF 正是要停掉的东西:循环停在前面的话就永远等不到了。
    polling: 100,
  });
  await expect(page.locator('.start')).toHaveCount(0);
  await expect(page.locator('#app.is-arriving')).toHaveCount(0);
  await expect(page.locator('#readout')).toContainText('km/h');
  const stats = await shoot(page, 'smoke-start-race.png');
  expect(stats.luminanceVariance).toBeGreaterThan(MIN_LUMINANCE_VARIANCE);
  expect(problems).toEqual([]);
});

/*
 * 「关」和「开」各要一次完整的页面启动加七八帧全尺寸渲染,放在一条测试里平时就要
 * 65~80 秒,CI 分到慢机器(慢六七成)时两次撞上 120 秒超时 —— 画面没错,只是没跑完。
 * 所以拆成两条,各用各的时限;量法和判据一个数没动。`serial`:后一条要用前一条的读数。
 */
test.describe.serial('逐物体运动模糊真的把轮辐糊平了', () => {
  /*
   * **量的是「轮辐对比度」,不是帧间差。**
   *
   * 第一版量的是轮子那一小块的帧间平均像素差 —— 想法是"频闪 = 每帧都在变"。
   * 那个度量被路面**污染**了:路面以 53 m/s 从旁边流过去,它的帧间差比轮子
   * 还大。轮子明明已经糊成一个圆盘,量出来的降幅只有一成,反而像是没生效。
   *
   * 现在直接量轮子那一块的**空间梯度**(相邻像素亮度差的平均)—— 有辐条就
   * 高对比,糊平了就低。它只看这一帧的画面内部,路面流不流过完全不影响。
   * 实测 37.4 → 20.2(降 46%)。
   *
   * 这条测试还兜住过一个**看起来是work的** bug:`overrideMaterial` 让全场
   * 共用一份材质,three 会跳过重复上传同一材质的 uniform,于是每个网格的
   * "上一帧矩阵"全是第一个网格的。画面上轮子照样糊,只是幅度不对。
   */
  const spokeContrast = async (page: Page, extra: string): Promise<number> => {
    // 空场地:赛道上有 7 台对手,起步的路线和高低一变,框就从轮辋滑到轮拱上去了。
    await page.goto(`${BASE_URL}?test=1&seed=42&course=flat${extra}`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__DRIFTLINE_TEST__ !== undefined);
    await page.evaluate(async () => {
      await window.__DRIFTLINE_TEST__!.ready;
    });
    return page.evaluate(() => {
      const api = window.__DRIFTLINE_TEST__!;
      api.setCamera('side');
      api.setInput({ throttle: 1, steer: 0, airBrake: 0 });
      api.advance(420);
      // 速度缓冲要有"上一帧"才算得出速度。`advance(n)` 现在会在最后一步之前
      // 补记历史(第七十一节),这一帧留着是为了和最初量的那组数对得上。
      api.advance(1);

      const source = document.querySelector('canvas') as HTMLCanvasElement;
      const scratch = document.createElement('canvas');
      // 只框住后轮那个圆盘,一点富余都不留 —— 框大了量到的是车身边缘和路面。
      // 坐标是拿局部放大截图量出来的;换车模(第八十六节)之后重量过一次,
      // 只框轮辋,不含轮拱边缘 —— 轮拱是静止的高对比边,框进来会淹掉轮辐。
      // 放在轮心靠车尾那一侧:另一侧是刹车卡钳,它不跟着转,框进来量到的是卡钳的亮度
      // (2027-01 环境光一提亮,它就把比值顶过了线)。
      const rx = 712;
      const ry = 368;
      const rw = 9;
      const rh = 13;
      scratch.width = rw;
      scratch.height = rh;
      const ctx = scratch.getContext('2d')!;
      // 多帧取平均,免得刚好抽到轮辐对齐的那一帧。
      let total = 0;
      const frames = 6;
      for (let f = 0; f < frames; f++) {
        ctx.clearRect(0, 0, rw, rh);
        ctx.drawImage(source, rx, ry, rw, rh, 0, 0, rw, rh);
        const d = ctx.getImageData(0, 0, rw, rh).data;
        let sum = 0;
        let n = 0;
        for (let y = 0; y < rh; y++) {
          for (let x = 0; x < rw - 1; x++) {
            const p = (y * rw + x) * 4;
            const q = p + 4;
            const a = (d[p] ?? 0) * 0.3 + (d[p + 1] ?? 0) * 0.6 + (d[p + 2] ?? 0) * 0.1;
            const b = (d[q] ?? 0) * 0.3 + (d[q + 1] ?? 0) * 0.6 + (d[q + 2] ?? 0) * 0.1;
            sum += Math.abs(a - b);
            n++;
          }
        }
        total += sum / n;
        if (f < frames - 1) {
          api.advance(1);
        }
      }
      return total / frames;
    });
  };

  let off = Number.NaN;

  test('基线:关掉这一级,轮辐是清楚的', async ({ page }) => {
    const problems = watchForProblems(page);
    // 只关这一级,其余后处理保持一致 —— 只有一个变量在动。
    off = await spokeContrast(page, '&post=motion,bloom,smaa,vignette');
    expect(off).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });

  test('打开之后轮辐对比度降下来', async ({ page }) => {
    const problems = watchForProblems(page);
    const on = await spokeContrast(page, '');
    // 实测 37.4 → 20.2。阈值留足余量:要拦的是"完全没生效"和"幅度被钉住",
    // 不是把某个具体数字钉死。
    console.log(`轮辐对比度 关 ${off.toFixed(2)} → 开 ${on.toFixed(2)}`);
    expect(on, `开=${on.toFixed(2)} 关=${off.toFixed(2)}`).toBeLessThan(off * 0.75);
    expect(problems).toEqual([]);
  });
});

test.describe.serial('advance(n) 拍出来的车和逐帧渲染时一样清楚 —— 截图不再把高速的车糊成一片', () => {
  /*
   * 逐物体运动模糊要「上一帧」才算得出速度。真人每帧都渲染,上一帧永远是
   * 1/60 秒前;测试模式的 `advance(n)` 走 n 步只渲染一次,原来最后那一帧拿到的
   * 历史是好几步之前的 —— 跟着相机走、画面上纹丝不动的车身被算出一大截位移,
   * **每一张高速截图里的车都是糊的**(HANDOFF 第七十一节)。人类看图验收看的
   * 就是这些截图。
   *
   * 所以断言:一口气 `advance(200)` 和 `advance(199)` + `advance(1)` 拍出来的车
   * 那一块应该一样。后者最后一帧的历史就是前一步,和真人看到的一致。
   */
  const carRegion = async (page: Page, split: boolean): Promise<number[]> => {
    await page.goto(`${BASE_URL}?test=1&seed=5`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__DRIFTLINE_TEST__ !== undefined);
    await page.evaluate(async () => {
      await window.__DRIFTLINE_TEST__!.ready;
    });
    return page.evaluate((splitRun: boolean) => {
      const api = window.__DRIFTLINE_TEST__!;
      api.setCamera('chase');
      api.setInput({ throttle: 1, steer: 0, airBrake: 0 });
      if (splitRun) {
        api.advance(199);
        api.advance(1);
      } else {
        api.advance(200);
      }
      const source = document.querySelector('canvas') as HTMLCanvasElement;
      const scratch = document.createElement('canvas');
      // 追尾机位下车身所在的那一块(1280×720)。
      const rx = 520;
      const ry = 370;
      const rw = 240;
      const rh = 160;
      scratch.width = rw;
      scratch.height = rh;
      const ctx = scratch.getContext('2d')!;
      ctx.drawImage(source, rx, ry, rw, rh, 0, 0, rw, rh);
      return Array.from(ctx.getImageData(0, 0, rw, rh).data);
    }, split);
  };

  let single: number[] = [];

  test('一口气 advance(200)', async ({ page }) => {
    const problems = watchForProblems(page);
    single = await carRegion(page, false);
    expect(problems).toEqual([]);
  });

  test('advance(199) + advance(1) 拍出来一样', async ({ page }) => {
    const problems = watchForProblems(page);
    const stepped = await carRegion(page, true);
    let diff = 0;
    for (let i = 0; i < single.length; i += 4) {
      diff +=
        Math.abs((single[i] ?? 0) - (stepped[i] ?? 0)) +
        Math.abs((single[i + 1] ?? 0) - (stepped[i + 1] ?? 0)) +
        Math.abs((single[i + 2] ?? 0) - (stepped[i + 2] ?? 0));
    }
    const meanDiff = diff / ((single.length / 4) * 3);
    expect(meanDiff, `车身那一块平均每通道差 ${meanDiff.toFixed(2)}/255`).toBeLessThan(1);
    expect(problems).toEqual([]);
  });
});

test.describe('触屏控件', () => {
  // 无头 Chromium 默认 maxTouchPoints=0,不开这个连 pointer 事件都不是触摸。
  test.use({ hasTouch: true });

  test('控件出得来,按住油门车就走', async ({ page }) => {
    const problems = watchForProblems(page);

    /*
     * 走 `?test=1` 而不是实时模式:SwiftShader 上一帧一秒多,实时等四秒连
     * 发车倒计时都走不完,根本看不出车动没动。测试模式下 `advance()` 确定性
     * 步进,几十帧就够。`?touch=1` 强制打开控件 —— 无头 Chromium 的
     * `maxTouchPoints` 是 0,所以其余回归截图不会多出这一层来。
     *
     * 这条测的是**接线**:控件画在哪、按下去有没有转成 `InputFrame`。判据
     * 细节(死区、多指、命中)在 tests/unit/touchInput.test.ts,那边跑纯逻辑。
     */
    await page.goto(`${BASE_URL}?test=1&touch=1&seed=42`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__DRIFTLINE_TEST__ !== undefined);
    await page.evaluate(async () => {
      await window.__DRIFTLINE_TEST__!.ready;
    });

    const throttle = page.locator('.touch-button', { hasText: 'GAS' });
    await expect(throttle).toBeVisible();
    await expect(page.locator('.touch-stick')).toBeVisible();

    const box = await throttle.boundingBox();
    expect(box).not.toBeNull();
    const cx = (box?.x ?? 0) + (box?.width ?? 0) / 2;
    const cy = (box?.y ?? 0) + (box?.height ?? 0) / 2;

    await page.mouse.move(cx, cy);
    await page.mouse.down();

    const moving = await page.evaluate(() => {
      const api = window.__DRIFTLINE_TEST__!;
      api.advance(180);
      return api.snapshot();
    });
    expect(moving['groundSpeed'] ?? 0).toBeGreaterThan(5);
    /*
     * 按钮高亮是在 `render()` 里刷的,所以这条断言必须排在 `advance()`
     * **之后** —— `?test=1` 下没有 rAF,不推帧就永远不刷。
     */
    await expect(throttle).toHaveClass(/is-held/);

    await page.mouse.up();
    // 松手之后再推同样多帧,车必须在减速,不能"油门粘住"。
    const coasting = await page.evaluate(() => {
      const api = window.__DRIFTLINE_TEST__!;
      api.advance(180);
      return api.snapshot();
    });
    expect(coasting['groundSpeed'] ?? 0).toBeLessThan(moving['groundSpeed'] ?? 0);
    await expect(throttle).not.toHaveClass(/is-held/);

    expect(problems).toEqual([]);
  });
});

for (const s of [1, 42, 1337]) {
  test(`实时模式下 seed ${s} 正常渲染 HUD 与小地图`, async ({ page }) => {
    const problems = watchForProblems(page);
    await stopLoopAfter(page, 2);
    await page.goto(`${BASE_URL}?seed=${s}`, { waitUntil: 'load' });
    await page.waitForSelector('#app canvas');
    // 默认按 rAF 轮询,而 rAF 正是要停掉的东西,所以改用定时轮询。
    await page.waitForFunction(() => document.documentElement.dataset['stopped'] === '1', undefined, {
      polling: 100,
    });

    const stats = await shoot(page, `smoke-realtime-seed${s}.png`);
    const readout = await page.textContent('#readout');

    expect(stats.luminanceVariance).toBeGreaterThan(MIN_LUMINANCE_VARIANCE);
    expect(readout).toContain('km/h');
    expect(problems).toEqual([]);
  });
}

/**
 * 按 `InputRecorder.record` 同样的量化规则(127 档、四字段)手搓一段幽灵
 * 录制,绕开 localStorage 直接走新增的 `setGhostInput` 测试接口 —— 那条接口
 * 存在的唯一理由就是让幽灵在无头截图里可验证(见 testApi.ts 的注释)。
 */
function encodeGhostInputForTest(
  frames: readonly Partial<InputFrame>[],
): string {
  const QUANTIZE = 127;
  const quantize = (v: number | undefined): number =>
    Math.round(Math.max(-1, Math.min(1, v ?? 0)) * QUANTIZE);
  const bytes = new Int8Array(frames.length * 4);
  frames.forEach((f, i) => {
    bytes[i * 4] = quantize(f.throttle);
    bytes[i * 4 + 1] = quantize(f.reverse);
    bytes[i * 4 + 2] = quantize(f.steer);
    bytes[i * 4 + 3] = quantize(f.airBrake);
  });
  const raw = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Buffer.from(raw).toString('base64');
}

test('幽灵回放:装载一段录制后,半透明幽灵车出现在画面里', async ({ page }) => {
  const problems = watchForProblems(page);
  // 幽灵录制里带一段转向,玩家全程直行:两车会在横向上分开,截图里才
  // 分得清「哪辆是幽灵」,而不是两车叠在同一个像素上看不出区别。
  const ghostInput = encodeGhostInputForTest([
    ...Array.from({ length: 40 }, () => ({ throttle: 1 })),
    ...Array.from({ length: 50 }, () => ({ throttle: 1, steer: 1 })),
  ]);

  await driveScene(page, BASE_URL, { seed: SEED, frames: 0, camera: 'chase', draw: false });
  await page.evaluate((base64) => {
    const api = window.__DRIFTLINE_TEST__;
    if (api === undefined) {
      throw new Error('__DRIFTLINE_TEST__ 未挂载');
    }
    api.setGhostInput(base64);
    api.setInput({ throttle: 1 });
    api.advance(90);
  }, ghostInput);

  const stats = await shoot(page, 'smoke-ghost.png');

  expect(stats.luminanceVariance).toBeGreaterThan(MIN_LUMINANCE_VARIANCE);
  expect(stats.distinctColors).toBeGreaterThan(MIN_DISTINCT_COLORS);
  expect(problems).toEqual([]);
});

test('实时模式下 Esc 打开/关闭暂停菜单,且暂停时物理不推进', async ({ page }) => {
  const problems = watchForProblems(page);
  await restBetweenFrames(page);
  await page.goto(`${BASE_URL}?touch=1&seed=${SEED}`, { waitUntil: 'load' });
  await waitUntilPainted(page);

  /*
   * 判定「菜单开没开」看的是**实际渲染出来的 display**,不是 `hidden` 这个
   * DOM 属性本身——两者曾经对不上:`.menu-overlay { display: grid }` 那条
   * 规则的选择器特异度和 UA 样式表的 `[hidden] { display: none }` 打平,
   * 源码顺序在后的赢,`hidden` 属性被设成 true 也压不住 `display: grid`,
   * 菜单从第一帧就盖在整个游戏上面。只断言 `.hidden` 这个属性的老版本测试
   * 完全测不出这个问题(属性确实是 true),这是又一次「测试因为错误的原因
   * 而绿」。见 `style.css` 里 `.menu-overlay[hidden]` 那条规则的注释。
   */
  const isMenuOpen = (): Promise<boolean> =>
    page.evaluate(() => {
      const overlay = document.getElementById('menu-overlay');
      if (overlay === null) {
        return false;
      }
      return getComputedStyle(overlay).display !== 'none';
    });

  expect(await isMenuOpen()).toBe(false);

  await page.keyboard.press('Escape');
  expect(await isMenuOpen()).toBe(true);
  // 菜单是淡入的,等它到位再拍。
  await page.evaluate(() =>
    Promise.all((document.getElementById('menu-overlay')?.getAnimations({ subtree: true }) ?? []).map((a) => a.finished)),
  );
  await shoot(page, 'smoke-pause-menu.png');

  // 换赛道走启动界面(人类要求界面上不出现种子),菜单里是一个按钮,不再是种子输入框。
  const menu = page.locator('#menu-overlay');
  await expect(menu.getByRole('button', { name: 'Change circuit' })).toBeVisible();
  expect(await menu.innerText()).not.toMatch(/seed/i);

  await page.keyboard.press('Escape');
  expect(await isMenuOpen()).toBe(false);

  // 手机没有 Esc:屏幕上的暂停键也要打得开同一个菜单,开着的时候触屏控件要收起来。
  await page.locator('.touch-pause').click();
  expect(await isMenuOpen()).toBe(true);
  await expect(page.locator('.touch-pause')).toBeHidden();
  expect(problems).toEqual([]);
});
