import { describe, expect, it } from 'vitest';
import {
  buildEntries,
  chooseStrategy,
  contentHash,
  isShellPath,
  offlineVersion,
  type FileInput,
} from '../../tools/offlineManifest';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

const FILES: FileInput[] = [
  { path: 'sw.js', bytes: enc('stale worker') },
  { path: 'index.html', bytes: enc('<!doctype html>') },
  { path: 'assets/index-1.js', bytes: enc('console.log(1)') },
  { path: 'assets/index-1.js.map', bytes: enc('{}') },
  { path: 'assets/index-1.css', bytes: enc('body{}') },
  { path: 'fonts/saira-600.woff2', bytes: enc('font') },
  { path: 'manifest.webmanifest', bytes: enc('{}') },
  { path: 'textures/ground.jpg', bytes: enc('jpg-bytes') },
  { path: 'sounds/engine.mp3', bytes: enc('mp3-bytes') },
];

describe('offline file list', () => {
  it('drops sw.js and source maps, sorts by path', () => {
    const paths = buildEntries(FILES).map((e) => e.path);
    expect(paths).toEqual([
      'assets/index-1.css',
      'assets/index-1.js',
      'fonts/saira-600.woff2',
      'index.html',
      'manifest.webmanifest',
      'sounds/engine.mp3',
      'textures/ground.jpg',
    ]);
  });

  it('precaches only the app shell', () => {
    const shell = buildEntries(FILES)
      .filter((e) => e.shell)
      .map((e) => e.path);
    expect(shell).toEqual([
      'assets/index-1.css',
      'assets/index-1.js',
      'fonts/saira-600.woff2',
      'index.html',
      'manifest.webmanifest',
    ]);
  });

  it('classifies shell paths', () => {
    expect(isShellPath('index.html')).toBe(true);
    expect(isShellPath('assets/x.js')).toBe(true);
    expect(isShellPath('assets/x.css')).toBe(true);
    expect(isShellPath('fonts/a.woff2')).toBe(true);
    expect(isShellPath('textures/a.jpg')).toBe(false);
    expect(isShellPath('sounds/a.mp3')).toBe(false);
    expect(isShellPath('models/a.glb')).toBe(false);
  });

  it('rejects duplicate paths and paths that need URL encoding', () => {
    expect(() => buildEntries([FILES[1]!, FILES[1]!])).toThrow(/duplicate/);
    expect(() => buildEntries([{ path: 'a b.jpg', bytes: enc('x') }])).toThrow(/encoding/);
  });
});

describe('content hash', () => {
  it('is sha256 truncated to 16 hex digits', () => {
    // sha256("abc") 的前缀,锁住算法本身。
    expect(contentHash(enc('abc'))).toBe('ba7816bf8f01cfea');
  });

  it('changes when the bytes change', () => {
    expect(contentHash(enc('a'))).not.toBe(contentHash(enc('b')));
    expect(contentHash(enc('a'))).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('offline version', () => {
  it('is the same for the same input, regardless of order', () => {
    const entries = buildEntries(FILES);
    const again = buildEntries([...FILES].reverse());
    expect(offlineVersion(entries)).toBe(offlineVersion(again));
    expect(offlineVersion(entries)).toMatch(/^[0-9a-f]{12}$/);
  });

  it('changes when one file changes content', () => {
    const before = offlineVersion(buildEntries(FILES));
    const edited = FILES.map((f) =>
      f.path === 'textures/ground.jpg' ? { path: f.path, bytes: enc('jpg-bytez') } : f,
    );
    expect(offlineVersion(buildEntries(edited))).not.toBe(before);
  });

  it('changes when a path is renamed even if the bytes are the same', () => {
    const before = offlineVersion(buildEntries(FILES));
    const renamed = FILES.map((f) =>
      f.path === 'sounds/engine.mp3' ? { path: 'sounds/engine2.mp3', bytes: f.bytes } : f,
    );
    expect(offlineVersion(buildEntries(renamed))).not.toBe(before);
  });
});

describe('chooseStrategy', () => {
  const known = {
    'assets/index-1.js': { hash: 'h1' },
    'textures/ground.jpg': { hash: 'h2' },
  };
  const base = { origin: 'https://game.test', base: '/driftline/', known };
  const get = (url: string, extra: { method?: string; hasRange?: boolean; origin?: string } = {}) =>
    chooseStrategy({
      ...base,
      method: extra.method ?? 'GET',
      hasRange: extra.hasRange ?? false,
      url: `${extra.origin ?? base.origin}${url}`,
    });

  it('sends the page itself to the network-first index strategy', () => {
    expect(get('/driftline/')).toBe('index');
    expect(get('/driftline/index.html')).toBe('index');
    expect(get('/driftline/?test=1')).toBe('index');
  });

  it('serves known files cache-first, ignoring the query string', () => {
    expect(get('/driftline/assets/index-1.js')).toBe('asset');
    expect(get('/driftline/textures/ground.jpg?v=2')).toBe('asset');
  });

  it('bypasses unknown paths, sw.js and anything outside base', () => {
    expect(get('/driftline/textures/missing.jpg')).toBe('bypass');
    expect(get('/driftline/sw.js')).toBe('bypass');
    expect(get('/other/assets/index-1.js')).toBe('bypass');
  });

  it('bypasses non-GET, range requests and cross-origin requests', () => {
    expect(get('/driftline/assets/index-1.js', { method: 'POST' })).toBe('bypass');
    expect(get('/driftline/assets/index-1.js', { method: 'HEAD' })).toBe('bypass');
    expect(get('/driftline/textures/ground.jpg', { hasRange: true })).toBe('bypass');
    expect(get('/driftline/assets/index-1.js', { origin: 'https://cdn.test' })).toBe('bypass');
  });

  it('keeps working when the function is re-created from its source text', () => {
    // plugin 把它 toString() 后嵌进 sw.js;这里模拟同一条路径,确保嵌入后语义不变。
    const copy = new Function(`return (${chooseStrategy.toString()})`)() as typeof chooseStrategy;
    const cases = [
      { method: 'GET', url: 'https://game.test/driftline/', hasRange: false },
      { method: 'GET', url: 'https://game.test/driftline/textures/ground.jpg', hasRange: false },
      { method: 'POST', url: 'https://game.test/driftline/textures/ground.jpg', hasRange: false },
      { method: 'GET', url: 'https://game.test/driftline/nope.png', hasRange: false },
    ];
    for (const c of cases) {
      const input = { ...c, origin: base.origin, base: base.base, known };
      expect(copy(input)).toBe(chooseStrategy(input));
    }
  });
});
