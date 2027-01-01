// Service worker 运行时。tools/offlinePlugin.ts 在它前面拼上两样东西:
//   CONFIG         版本号、base、文件清单(hash / size / 是否外壳)
//   chooseStrategy 与单测共用的分流函数(tools/offlineManifest.ts)
// 这里是经典脚本,不能写 import / export。

const ROOT = new URL(CONFIG.base, self.location.href).href;
const CACHE = 'driftline-' + CONFIG.version;
const INDEX_KEY = ROOT + 'index.html';
const REL_PATHS = Object.keys(CONFIG.files);
const PARALLEL = 4;

// 缓存键带内容哈希:同一路径换了内容,键就变了,旧缓存不会被误用。
// index.html 例外,它按路径存,每次网络成功就覆盖。
function keyOf(rel) {
  if (rel === 'index.html') return INDEX_KEY;
  return ROOT + rel + '?h=' + CONFIG.files[rel].hash;
}

function relOf(url) {
  return new URL(url).pathname.slice(CONFIG.base.length);
}

// 并发上限:一次性发几百个请求会把移动端网络挤满,进度也会失去意义。
async function mapLimit(items, limit, fn) {
  let next = 0;
  let failure = null;
  async function runner() {
    while (failure === null && next < items.length) {
      const item = items[next++];
      try {
        await fn(item);
      } catch (err) {
        if (failure === null) failure = err;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runner));
  if (failure !== null) throw failure;
}

async function fetchInto(cache, rel) {
  const key = keyOf(rel);
  if (await cache.match(key)) return;
  const res = await fetch(ROOT + rel, { cache: 'no-cache' });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + rel);
  await cache.put(key, res);
}

self.addEventListener('install', (event) => {
  // 马上接手:停在 waiting 的话,旧 worker 会拿旧贴图配新代码。旧页面要的旧文件清单里没有,照常走网络。
  self.skipWaiting();
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const shell = REL_PATHS.filter((rel) => CONFIG.files[rel].shell);
      await mapLimit(shell, PARALLEL, (rel) => fetchInto(cache, rel));
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const wanted = new Set(REL_PATHS.filter((rel) => rel !== 'index.html').map(keyOf));
      for (const name of await caches.keys()) {
        if (!name.startsWith('driftline-') || name === CACHE) continue;
        // 内容没变的搬过来:更新一次不用再下几十兆。
        const old = await caches.open(name);
        for (const request of await old.keys()) {
          if (!wanted.has(request.url)) continue;
          const kept = await old.match(request);
          if (kept) await cache.put(request.url, kept);
        }
        await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

async function answerIndex(url) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(url, { cache: 'no-cache' });
    if (res.ok) {
      await cache.put(INDEX_KEY, res.clone());
      return res;
    }
    return (await cache.match(INDEX_KEY)) || res;
  } catch (err) {
    const hit = await cache.match(INDEX_KEY);
    if (hit) return hit;
    throw err;
  }
}

async function answerAsset(url, rel) {
  const cache = await caches.open(CACHE);
  const key = keyOf(rel);
  const hit = await cache.match(key);
  if (hit) return hit;
  const res = await fetch(url, { cache: 'no-cache' });
  if (res.ok) await cache.put(key, res.clone());
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const kind = chooseStrategy({
    method: req.method,
    url: req.url,
    origin: self.location.origin,
    base: CONFIG.base,
    hasRange: req.headers.has('range'),
    known: CONFIG.files,
  });
  if (kind === 'bypass') return;
  event.respondWith(kind === 'index' ? answerIndex(req.url) : answerAsset(req.url, relOf(req.url)));
});

async function downloadAll(client) {
  const cache = await caches.open(CACHE);
  const total = REL_PATHS.length;
  let done = 0;
  let bytes = 0;
  const post = () => client.postMessage({ type: 'progress', done, total, bytes });
  post();
  await mapLimit(REL_PATHS, PARALLEL, async (rel) => {
    await fetchInto(cache, rel);
    done++;
    bytes += CONFIG.files[rel].size;
    post();
  });
}

async function status() {
  const cache = await caches.open(CACHE);
  const have = new Set((await cache.keys()).map((r) => r.url));
  let cachedFiles = 0;
  let cachedBytes = 0;
  let totalBytes = 0;
  for (const rel of REL_PATHS) {
    const size = CONFIG.files[rel].size;
    totalBytes += size;
    if (have.has(new URL(keyOf(rel), ROOT).href)) {
      cachedFiles++;
      cachedBytes += size;
    }
  }
  return {
    type: 'status',
    version: CONFIG.version,
    cachedFiles,
    totalFiles: REL_PATHS.length,
    cachedBytes,
    totalBytes,
  };
}

self.addEventListener('message', (event) => {
  const msg = event.data;
  const client = event.source;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'download-all' && client) {
    event.waitUntil(
      downloadAll(client).catch((err) =>
        client.postMessage({ type: 'error', message: String((err && err.message) || err) }),
      ),
    );
  } else if (msg.type === 'status' && event.ports && event.ports[0]) {
    const port = event.ports[0];
    event.waitUntil(status().then((s) => port.postMessage(s)));
  }
});
