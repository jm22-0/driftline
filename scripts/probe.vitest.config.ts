import { defineConfig } from 'vitest/config';

// 探针不是测试:不进 `npm run test`,单独用这份配置跑。
export default defineConfig({
  test: { include: ['scripts/crowd-probe.ts'], environment: 'node' },
});
