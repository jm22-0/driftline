import { readFileSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import process from 'node:process';
import { chromium } from '@playwright/test';
import { build, preview } from 'vite';
import { CHROMIUM_ARGS, PREVIEW_HOST, VIEWPORT, previewUrl } from './harness';

const PORT = 4176;

/**
 * 首屏加载耗时与字节数(M6「首屏加载 < 3s」)。
 *
 * **量的是网络那一段,不是渲染那一段。** B1(第八十四节)之后首屏分两段:
 * `data-staged` 是赛道画出来、物理还在后台下载的时刻,是首屏指标;
 * `data-booted` 是物理到货、车造好、能开车的时刻。`data-painted`
 * 还包含第一帧的渲染,而无头环境走 SwiftShader,编译着色器就要一秒多,
 * 混在一起会把优化效果整个淹掉。
 *
 * 网络按档位限速,默认跑一遍常见的几档。**限速是靠 CDP 的
 * `Network.emulateNetworkConditions`**,不是靠估算。
 */
interface Profile {
  readonly name: string;
  /** 下行 bit/s。0 = 不限速。 */
  readonly downloadBps: number;
  readonly latencyMs: number;
}

const PROFILES: readonly Profile[] = [
  { name: '不限速', downloadBps: 0, latencyMs: 0 },
  { name: '4G     ', downloadBps: 9_000_000, latencyMs: 60 },
  { name: '慢 4G  ', downloadBps: 4_000_000, latencyMs: 120 },
  { name: '3G     ', downloadBps: 1_600_000, latencyMs: 300 },
];

interface Measurement {
  readonly profile: Profile;
  /** 赛道画出来(物理还在下)的时刻。B1 之后这是首屏指标。 */
  readonly stagedMs: number;
  readonly bytesBeforeStage: number;
  readonly bootedMs: number;
  readonly craftMs: number | null;
  readonly bytesBeforeBoot: number;
  readonly bytesTotal: number;
}

async function measure(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  url: string,
  profile: Profile,
): Promise<Measurement> {
  const context = await browser.newContext({ viewport: { ...VIEWPORT }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const session = await context.newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.emulateNetworkConditions', {
    offline: false,
    downloadThroughput: profile.downloadBps === 0 ? -1 : profile.downloadBps / 8,
    uploadThroughput: profile.downloadBps === 0 ? -1 : profile.downloadBps / 8,
    latency: profile.latencyMs,
  });

  await page.goto(url, { waitUntil: 'commit' });
  await page.waitForFunction(() => document.documentElement.dataset['staged'] !== undefined, null, {
    timeout: 180_000,
  });
  const stagedMs = Number(await page.getAttribute('html', 'data-staged'));
  const bytesBeforeStage = await transferred(page);
  await page.waitForFunction(() => document.documentElement.dataset['booted'] !== undefined, null, {
    timeout: 180_000,
  });
  const bootedMs = Number(await page.getAttribute('html', 'data-booted'));
  /*
   * 用 Resource Timing 的 `transferSize`,**不是 `response.body().byteLength`**:
   * 后者拿到的是解压之后的字节,而真正决定慢网上要等多久的是**压缩后**在线
   * 上传的量。两者在这个项目里差三倍(3.7 MB vs 1.3 MB),用错的话结论会
   * 整个反过来。
   */
  const bytesBeforeBoot = await transferred(page);

  let craftMs: number | null = null;
  try {
    await page.waitForFunction(
      () => document.documentElement.dataset['craft'] !== undefined,
      null,
      { timeout: 180_000 },
    );
    craftMs = await page.evaluate(() => Math.round(performance.now()));
  } catch {
    craftMs = null;
  }

  const bytesTotal = await transferred(page);
  await context.close();
  return { profile, stagedMs, bytesBeforeStage, bootedMs, craftMs, bytesBeforeBoot, bytesTotal };
}

async function main(): Promise<void> {
  await build({ logLevel: 'warn' });
  const server = await preview({
    logLevel: 'warn',
    preview: { host: PREVIEW_HOST, port: PORT, strictPort: true },
  });
  const browser = await chromium.launch({ args: CHROMIUM_ARGS });
  try {
    const url = previewUrl(PORT);
    const rows: Measurement[] = [];
    for (const profile of PROFILES) {
      rows.push(await measure(browser, url, profile));
    }

    console.log('\n首屏(B1 之后分两段,都不含渲染第一帧)');
    console.log('  看到赛道 = data-staged:下载主包 + 解析 + 造场景,物理还在后台下');
    console.log('  能开车   = data-booted:再加上物理引擎到货 + 造车\n');
    console.log('网络      看到赛道   能开车     车模到位   赛道前字节  能开车前字节  全部字节');
    for (const row of rows) {
      const craft = row.craftMs === null ? '   ——   ' : `${String(row.craftMs).padStart(6)} ms`;
      console.log(
        `${row.profile.name}  ${String(row.stagedMs).padStart(6)} ms  ${String(row.bootedMs).padStart(6)} ms  ${craft}  ` +
          `${mib(row.bytesBeforeStage).padStart(9)}  ${mib(row.bytesBeforeBoot).padStart(11)}  ${mib(row.bytesTotal).padStart(9)}`,
      );
    }
    console.log('\n目标:3G 一档的「看到赛道」进 3000 ms 以内(PLAN M6)。');

    console.log('\nJS 块(gzip):');
    for (const chunk of bundleSplit()) {
      const role = chunk.name.startsWith('rapier') ? '物理引擎,后台下载' : '首屏';
      console.log(`  ${chunk.name.padEnd(28)} ${String(chunk.kb).padStart(5)} KB  ${role}`);
    }
    console.log('');
  } finally {
    await browser.close();
    await server.close();
  }
}

async function transferred(page: { evaluate: <T>(fn: () => T) => Promise<T> }): Promise<number> {
  return page.evaluate(() => {
    let total = 0;
    for (const entry of performance.getEntriesByType('resource')) {
      total += (entry as PerformanceResourceTiming).transferSize;
    }
    const nav = performance.getEntriesByType('navigation')[0] as
      | PerformanceNavigationTiming
      | undefined;
    return total + (nav?.transferSize ?? 0);
  });
}

/**
 * 每个 JS 块 gzip 后多大。B1 之前物理引擎(wasm 以 base64 内联)和游戏代码在
 * 同一个块里,要靠找最长 base64 串去称;现在动态 import 让打包器把它拆成了
 * 名字带 `rapier` 的单独块,直接按文件称。
 */
function bundleSplit(): { name: string; kb: number }[] {
  const dir = 'dist/assets';
  return readdirSync(dir)
    .filter((name) => name.endsWith('.js'))
    .map((name) => ({
      name,
      kb: Math.round(gzipSync(readFileSync(`${dir}/${name}`)).length / 1024),
    }));
}

function mib(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
