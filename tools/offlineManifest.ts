import { createHash } from 'node:crypto';

/**
 * 离线清单的纯逻辑:文件登记、内容哈希、版本号、请求分流。
 *
 * 同一份逻辑有两处用:构建插件(Node,见 offlinePlugin.ts)和运行在浏览器里的 Service Worker。
 * `chooseStrategy` 会被 `toString()` 原样拼进 dist/sw.js,所以它必须自包含:
 * 不引用模块顶层的任何名字,类型只写在参数上(编译后会被擦掉)。单测里有一条守卫它这一点。
 */

export interface OfflineEntry {
  /** 相对于 base 的路径,用 `/` 分隔,如 `assets/index-3f2a.js`。 */
  readonly path: string;
  /** 内容哈希(sha256 前 16 位十六进制)。缓存键带上它,部署后内容变了键就失配。 */
  readonly hash: string;
  readonly size: number;
  /** 首次安装时就预缓存的应用外壳;其余文件在第一次请求或「全部下载」时才进缓存。 */
  readonly shell: boolean;
}

export interface FileInput {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export type Strategy = 'bypass' | 'index' | 'asset';

export function contentHash(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 16);
}

/** sw.js 自己不能缓存自己;source map 和来源清单只在开发时有用,离线包里不带。 */
export function isExcludedPath(path: string): boolean {
  return path === 'sw.js' || path.endsWith('.map') || path.endsWith('SOURCES.md');
}

export function isShellPath(path: string): boolean {
  if (path === 'index.html' || path === 'manifest.webmanifest' || path === 'icon.svg') return true;
  if (path.endsWith('.js') || path.endsWith('.css')) return true;
  return path.startsWith('fonts/') && path.endsWith('.woff2');
}

function byPath(a: { readonly path: string }, b: { readonly path: string }): number {
  // 不用 localeCompare:它随运行环境的 ICU 变,会让同一份输入生成不同的 sw.js。
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

export function buildEntries(files: readonly FileInput[]): OfflineEntry[] {
  const seen = new Set<string>();
  const out: OfflineEntry[] = [];
  for (const f of files) {
    if (isExcludedPath(f.path)) continue;
    if (seen.has(f.path)) throw new Error(`offline: duplicate path ${f.path}`);
    // 运行时用 URL.pathname 比对,路径里有需要编码的字符就对不上,构建期直接报错。
    if (encodeURI(f.path) !== f.path) throw new Error(`offline: path needs URL encoding ${f.path}`);
    seen.add(f.path);
    out.push({
      path: f.path,
      hash: contentHash(f.bytes),
      size: f.bytes.byteLength,
      shell: isShellPath(f.path),
    });
  }
  return out.sort(byPath);
}

/** 版本号只由「路径 + 内容哈希」决定:输入顺序无关,不掺时间戳,同一份产物永远得到同一个版本。 */
export function offlineVersion(entries: readonly OfflineEntry[]): string {
  const h = createHash('sha256');
  for (const e of [...entries].sort(byPath)) h.update(`${e.path}\t${e.hash}\n`);
  return h.digest('hex').slice(0, 12);
}

/**
 * 决定一个请求怎么走。返回值:
 * - `bypass`:直接走网络,SW 不碰(非 GET、Range、跨域、不在清单里的路径)。
 * - `index`:网络优先,离线时用缓存的 index.html 兜底(保证发版后在线时一定看到新版)。
 * - `asset`:缓存优先,缓存键带内容哈希,旧部署的缓存永远不会被当成新内容返回。
 */
export function chooseStrategy(input: {
  readonly method: string;
  readonly url: string;
  readonly origin: string;
  readonly base: string;
  readonly hasRange: boolean;
  readonly known: Readonly<Record<string, { readonly hash: string }>>;
}): Strategy {
  if (input.method !== 'GET' || input.hasRange) return 'bypass';
  const u = new URL(input.url);
  if (u.origin !== input.origin) return 'bypass';
  if (!u.pathname.startsWith(input.base)) return 'bypass';
  const rel = u.pathname.slice(input.base.length);
  if (rel === '' || rel === 'index.html') return 'index';
  if (Object.prototype.hasOwnProperty.call(input.known, rel)) return 'asset';
  return 'bypass';
}
