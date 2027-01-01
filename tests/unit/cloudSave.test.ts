import { describe, expect, it } from 'vitest';
import { CloudSave, newCode, tidy } from '../../src/game/cloudSave';
import { packCode, unpackCode } from '../../src/game/saveCode';

class Memory implements Storage {
  private readonly map = new Map<string, string>();
  constructor(entries: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(entries)) this.map.set(k, v);
  }
  get length(): number {
    return this.map.size;
  }
  key(i: number): string | null {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
  clear(): void {
    this.map.clear();
  }
}

/** 假的 Firestore:带版本号和写入条件。 */
function server(): { request: typeof fetch; docs: Map<string, { save: string; at: number }>; down: boolean } {
  const state = { docs: new Map<string, { save: string; at: number }>(), down: false, clock: 1, request: null as unknown as typeof fetch };
  state.request = (async (input: URL, init?: RequestInit) => {
    if (state.down) throw new TypeError('没网');
    const id = input.pathname.split('/').at(-1) as string;
    const doc = state.docs.get(id);
    const reply = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status });
    if (init?.method !== 'PATCH') return doc === undefined ? reply(404, {}) : reply(200, { updateTime: String(doc.at), fields: { save: { stringValue: doc.save } } });
    const wanted = input.searchParams.get('currentDocument.updateTime');
    if (wanted === null ? doc !== undefined : doc === undefined || wanted !== String(doc.at)) return reply(400, { error: { status: 'FAILED_PRECONDITION' } });
    const { fields } = JSON.parse(String(init.body)) as { fields: { save: { stringValue: string } } };
    state.docs.set(id, { save: fields.save.stringValue, at: ++state.clock });
    return reply(200, { updateTime: String(state.clock) });
  }) as typeof fetch;
  return state;
}
const cloud = { project: 'p', key: 'k' };

describe('线上存档码', () => {
  it('手打的码不计较大小写和横杠,看混的字母也认', () => {
    const code = newCode((b) => b.fill(0));
    expect(code).toBe('00000-00000-00000-00000');
    expect(tidy('ooooo 00000-00000 0000o')).toBe(code);
    expect(tidy('abc')).toBeNull();
    expect(newCode()).not.toBe(newCode());
  });

  it('一台传上去,另一台输码就拿到;之后只有一边变时不问人', async () => {
    const s = server();
    const [a, b] = [new Memory({ 'driftline:career': '1', other: 'x' }), new Memory({ 'driftline:career': '0' })];
    const [one, two] = [new CloudSave(a, cloud, s.request), new CloudSave(b, cloud, s.request)];
    expect(await one.start()).toBe('uploaded');
    expect([...s.docs.keys()][0]).not.toContain((one.code as string).slice(0, 5));
    expect(await two.join(one.code as string)).toBe('downloaded');
    expect(b.getItem('driftline:career')).toBe('1');
    expect(b.getItem('other')).toBeNull();
    b.setItem('driftline:career', '2');
    expect(await two.sync()).toBe('uploaded');
    expect(await one.sync()).toBe('downloaded');
    expect(a.getItem('driftline:career')).toBe('2');
    expect(await one.sync()).toBe('same');
  });

  it('两边都改过就问人,选哪边就是哪边', async () => {
    const s = server();
    const [a, b] = [new Memory({ 'driftline:career': '1' }), new Memory()];
    const [one, two] = [new CloudSave(a, cloud, s.request), new CloudSave(b, cloud, s.request)];
    await one.start();
    await two.join(one.code as string);
    a.setItem('driftline:career', 'A');
    b.setItem('driftline:career', 'B');
    await one.sync();
    expect(await two.sync()).toBe('conflict');
    expect(b.getItem('driftline:career')).toBe('B');
    expect(await two.sync('mine')).toBe('uploaded');
    expect(await one.sync()).toBe('downloaded');
    expect(a.getItem('driftline:career')).toBe('B');
  });

  it('没网、码不存在都不动本机的存档', async () => {
    const s = server();
    const a = new Memory({ 'driftline:career': '1' });
    const one = new CloudSave(a, cloud, s.request);
    expect(await one.join(newCode())).toBe('missing');
    expect(one.code).toBeNull();
    s.down = true;
    expect(await one.start()).toBe('offline');
    expect(one.code).toBeNull();
    expect(a.getItem('driftline:career')).toBe('1');
  });
});

describe('离线存档码', () => {
  it('搬得过去,不带幽灵和这台机器的画质;中间多了换行也认', async () => {
    const record = JSON.stringify({ bestLapTime: 91.2, ghostTrace: 'x'.repeat(50_000), ghostInput: 'y' });
    const a = new Memory({ 'driftline:record:110': record, 'driftline:season': '{}', 'driftline:quality': '3' });
    const code = await packCode(a);
    expect(code.length).toBeLessThan(400);
    const b = new Memory({ 'driftline:quality': '0' });
    expect(await unpackCode(`${code.slice(0, 20)}\n${code.slice(20)} `, b)).toEqual({ ok: true, count: 2 });
    expect(JSON.parse(b.getItem('driftline:record:110') as string)).toEqual({ bestLapTime: 91.2 });
    expect(b.getItem('driftline:quality')).toBe('0');
  });

  it('乱写的、截断的、解出来大得离谱的都拒绝', async () => {
    const b = new Memory({ 'driftline:career': '1' });
    const code = await packCode(new Memory({ 'driftline:career': '2' }));
    for (const bad of ['', 'hello', 'DL1.@@@', code.slice(0, 20)]) expect((await unpackCode(bad, b)).ok).toBe(false);
    const bomb = await packCode(new Memory({ 'driftline:career': 'a'.repeat(6_000_000) })).catch(() => null);
    if (bomb !== null) expect((await unpackCode(bomb, b)).ok).toBe(false);
    expect(b.getItem('driftline:career')).toBe('1');
  });
});
