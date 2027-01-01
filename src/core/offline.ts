/**
 * 离线支持的页面侧入口。Service worker 本体是 tools/offlineWorker.js,
 * 由 tools/offlinePlugin.ts 在 build 时拼成 dist/sw.js。
 *
 * 不在 `?test=1` 和 dev 下注册:无头截图要的是每次都从磁盘真实加载,
 * 缓存只会掩盖问题;dev 下热更新更会被旧 worker 的缓存拦住。
 */

export interface OfflineStatus {
  readonly supported: boolean;
  /** 有没有已激活的 worker。没有的话下面的计数都是 0。 */
  readonly active: boolean;
  readonly cachedFiles: number;
  readonly totalFiles: number;
  readonly cachedBytes: number;
  readonly totalBytes: number;
}

export interface DownloadProgress {
  readonly done: number;
  readonly total: number;
  readonly bytes: number;
}

type WorkerMessage =
  | { readonly type: 'progress'; readonly done: number; readonly total: number; readonly bytes: number }
  | { readonly type: 'error'; readonly message: string };

function supported(): boolean {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/**
 * 注册 sw.js。`base` 传 `import.meta.env.BASE_URL`(生产环境是 `/driftline/`),
 * scope 跟着 base 走,不能放到站点根上。
 */
export function registerOffline(base: string): void {
  if (!supported() || import.meta.env.DEV) return;
  if (new URLSearchParams(location.search).get('test') === '1') return;

  const root = new URL(base, location.href);
  const register = (): void => {
    navigator.serviceWorker
      .register(new URL('sw.js', root).href, { scope: root.pathname })
      .catch((err: unknown) => {
        console.warn('offline: service worker registration failed', err);
      });
  };
  // 等 load 之后再注册,免得和首屏资源抢带宽。
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

/**
 * 把剩下的文件全部拉进缓存。`onProgress` 每完成一个文件调用一次,
 * 全部完成时 `done === total` 并且 resolve。不支持 SW 时直接 resolve(no-op)。
 */
export function downloadAll(onProgress: (p: DownloadProgress) => void): Promise<void> {
  if (!supported()) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    navigator.serviceWorker.ready
      .then((reg) => {
        const worker = reg.active;
        if (!worker) {
          reject(new Error('offline: no active service worker'));
          return;
        }
        const onMessage = (ev: MessageEvent): void => {
          const msg = ev.data as unknown;
          if (!isRecord(msg)) return;
          const m = msg as WorkerMessage;
          if (m.type === 'progress') {
            onProgress({ done: m.done, total: m.total, bytes: m.bytes });
            if (m.done >= m.total) {
              navigator.serviceWorker.removeEventListener('message', onMessage);
              resolve();
            }
          } else if (m.type === 'error') {
            navigator.serviceWorker.removeEventListener('message', onMessage);
            reject(new Error(m.message));
          }
        };
        navigator.serviceWorker.addEventListener('message', onMessage);
        worker.postMessage({ type: 'download-all' });
      })
      .catch(reject);
  });
}

/** 查询缓存状态。worker 没回话(例如它刚被回收)时按「未就绪」处理,不挂起。 */
export function offlineStatus(): Promise<OfflineStatus> {
  const empty: OfflineStatus = {
    supported: supported(),
    active: false,
    cachedFiles: 0,
    totalFiles: 0,
    cachedBytes: 0,
    totalBytes: 0,
  };
  if (!supported()) return Promise.resolve(empty);

  return navigator.serviceWorker.getRegistration().then((reg) => {
    const worker = reg?.active;
    if (!worker) return empty;
    return new Promise<OfflineStatus>((resolve) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => resolve(empty), 3000);
      channel.port1.onmessage = (ev: MessageEvent): void => {
        clearTimeout(timer);
        const d = ev.data as Partial<Record<keyof OfflineStatus, unknown>> | undefined;
        if (!d || typeof d.cachedFiles !== 'number') {
          resolve(empty);
          return;
        }
        resolve({
          supported: true,
          active: true,
          cachedFiles: d.cachedFiles,
          totalFiles: Number(d.totalFiles),
          cachedBytes: Number(d.cachedBytes),
          totalBytes: Number(d.totalBytes),
        });
      };
      worker.postMessage({ type: 'status' }, [channel.port2]);
    });
  });
}
