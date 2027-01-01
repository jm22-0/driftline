import { exportSave, importSave } from './saveFile';

/** Firebase 项目。这两项本来就是公开的,谁能读写由数据库规则管(`docs/CLOUD_SAVE.md`)。空着就没有线上存档。 */
export interface CloudProject {
  readonly project: string;
  readonly key: string;
}

export const CLOUD: CloudProject | null = null;

/** 不用容易看混的字母:I、L、O、U。 */
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 20;
const SYNC_KEY = 'driftline:sync';
/** Firestore 一份文件最多 1 MiB,留点余地。 */
const MAX_BYTES = 900_000;

/** 100 位随机数:猜不着,也不会撞。 */
export function newCode(fill: (bytes: Uint8Array) => void = (bytes) => void crypto.getRandomValues(bytes as Uint8Array<ArrayBuffer>)): string {
  const bytes = new Uint8Array(CODE_LENGTH);
  fill(bytes);
  return tidy(Array.from(bytes, (b) => LETTERS[b & 31]).join('')) as string;
}

/** 手打的码:大小写、空格、横杠都不计较,O 当 0、I 和 L 当 1。认不出来是 null。 */
export function tidy(text: string): string | null {
  const plain = text.toUpperCase().replace(/[\s-]/g, '').replaceAll('O', '0').replace(/[IL]/g, '1');
  if (plain.length !== CODE_LENGTH || [...plain].some((c) => !LETTERS.includes(c))) return null;
  return (plain.match(/.{5}/g) as string[]).join('-');
}

interface Remote {
  readonly save: string;
  /** 服务器给的版本号,写的时候带上它:别人先改过就写不进去。 */
  readonly version: string;
}

interface Link {
  readonly code: string;
  /** 上次对上的时候,服务器是哪一版、本机存档是什么样。 */
  readonly version: string | null;
  readonly digest: string | null;
}

export type SyncResult =
  | 'same'
  | 'uploaded'
  /** 换成了线上那份,要重新载入页面。 */
  | 'downloaded'
  /** 两边都改过,要问人留哪一份。 */
  | 'conflict'
  | 'missing'
  | 'offline'
  | 'too-big';

/**
 * 线上存档。一串随机码对应一份存档,没有账号。服务器上的文件名是码的哈希,翻数据库的人看不到码。
 *
 * 每次同步先看两边各自变没变过:只有一边变了就照那一边,两边都变了才问人。
 */
export class CloudSave {
  constructor(
    private readonly storage: Storage,
    private readonly cloud: CloudProject,
    private readonly request: typeof fetch = (...args) => fetch(...args),
  ) {}

  get code(): string | null {
    return this.link()?.code ?? null;
  }

  /** 第一次用:开一个新码,把现在的进度传上去。没传成就不算开过。 */
  async start(): Promise<SyncResult> {
    this.remember({ code: newCode(), version: null, digest: null });
    const result = await this.sync('mine');
    if (result !== 'uploaded') this.forget();
    return result;
  }

  /** 在另一台机器上输入码。本机有没传过的进度时由调用的人先问清楚。 */
  async join(code: string): Promise<SyncResult> {
    const before = this.storage.getItem(SYNC_KEY);
    this.remember({ code, version: null, digest: null });
    const result = await this.sync('theirs');
    if (result !== 'downloaded' && result !== 'same') {
      if (before === null) this.forget();
      else this.storage.setItem(SYNC_KEY, before);
    }
    return result;
  }

  forget(): void {
    this.storage.removeItem(SYNC_KEY);
  }

  async sync(prefer: 'ask' | 'mine' | 'theirs' = 'ask'): Promise<SyncResult> {
    const link = this.link();
    if (link === null) return 'missing';
    const mine = exportSave(this.storage);
    const digest = await hash(mine);
    let remote: Remote | null;
    try {
      remote = await this.read(link.code);
    } catch {
      return 'offline';
    }
    if (remote === null && prefer === 'theirs') return 'missing';
    if (remote !== null && remote.save === mine) {
      this.remember({ code: link.code, version: remote.version, digest });
      return 'same';
    }
    const changedThere = remote !== null && remote.version !== link.version;
    const changedHere = digest !== link.digest;
    if (remote !== null && (prefer === 'theirs' || (prefer === 'ask' && changedThere && !changedHere))) {
      const { ok } = importSave(remote.save, this.storage);
      if (!ok) return 'missing';
      this.remember({ code: link.code, version: remote.version, digest: await hash(exportSave(this.storage)) });
      return 'downloaded';
    }
    if (prefer === 'ask' && changedThere) return 'conflict';
    if (new TextEncoder().encode(mine).byteLength > MAX_BYTES) return 'too-big';
    try {
      const version = await this.write(link.code, mine, remote?.version ?? null);
      // 刚才那一下被别的机器抢了先:当成两边都改过,让人来选。
      if (version === null) return 'conflict';
      this.remember({ code: link.code, version, digest });
      return 'uploaded';
    } catch {
      return 'offline';
    }
  }

  private link(): Link | null {
    try {
      const raw = JSON.parse(this.storage.getItem(SYNC_KEY) ?? 'null') as Partial<Record<keyof Link, unknown>> | null;
      const code = typeof raw?.code === 'string' ? tidy(raw.code) : null;
      if (raw === null || code === null) return null;
      return { code, version: typeof raw.version === 'string' ? raw.version : null, digest: typeof raw.digest === 'string' ? raw.digest : null };
    } catch {
      return null;
    }
  }

  private remember(link: Link): void {
    this.storage.setItem(SYNC_KEY, JSON.stringify(link));
  }

  private async url(code: string): Promise<URL> {
    const { project, key } = this.cloud;
    const url = new URL(`https://firestore.googleapis.com/v1/projects/${encodeURIComponent(project)}/databases/(default)/documents/saves/${await hash(code)}`);
    url.searchParams.set('key', key);
    return url;
  }

  private async read(code: string): Promise<Remote | null> {
    const response = await this.request(await this.url(code), { cache: 'no-store' });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`读线上存档失败:${response.status}`);
    const body = (await response.json()) as { updateTime?: unknown; fields?: { save?: { stringValue?: unknown } } };
    const save = body.fields?.save?.stringValue;
    if (typeof save !== 'string' || typeof body.updateTime !== 'string') throw new Error('线上存档读不懂');
    return { save, version: body.updateTime };
  }

  /** 返回新的版本号;被别人抢先改过是 null。 */
  private async write(code: string, save: string, version: string | null): Promise<string | null> {
    const url = await this.url(code);
    if (version === null) url.searchParams.set('currentDocument.exists', 'false');
    else url.searchParams.set('currentDocument.updateTime', version);
    const response = await this.request(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { save: { stringValue: save } } }),
    });
    if (response.status === 400 || response.status === 409 || response.status === 412) {
      const reason = (await response.json().catch(() => null)) as { error?: { status?: unknown } } | null;
      if (reason?.error?.status === 'FAILED_PRECONDITION' || response.status !== 400) return null;
    }
    if (!response.ok) throw new Error(`写线上存档失败:${response.status}`);
    const body = (await response.json()) as { updateTime?: unknown };
    if (typeof body.updateTime !== 'string') throw new Error('线上存档没有回版本号');
    return body.updateTime;
  }
}

async function hash(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
