/**
 * 实录和语音(`public/sounds/`)。下载或解码失败就返回 null,用的人自己退回合成音或者不出声。
 *
 * 下好的压缩数据留着,解码后的不留:五十多句解说全解开要占几十兆内存。
 */
export class Samples {
  private readonly files = new Map<string, Promise<ArrayBuffer | null>>();

  private readonly absent = new Set<string>();

  constructor(
    private readonly context: AudioContext,
    private readonly base: string,
  ) {}

  /** 下载过、确知拿不到。还没下完的不算。 */
  missing(name: string): boolean {
    return this.absent.has(name);
  }

  /** 只下载,不解码。 */
  fetch(name: string): Promise<ArrayBuffer | null> {
    let file = this.files.get(name);
    if (file === undefined) {
      file = fetch(`${this.base}sounds/${name}.mp3`)
        // 开发服务器对没有的文件回 200 的首页。
        .then((response) => (response.ok && response.headers.get('content-type')?.startsWith('text/html') !== true ? response.arrayBuffer() : null))
        .catch(() => null)
        .then((data) => {
          if (data === null) this.absent.add(name);
          return data;
        });
      this.files.set(name, file);
    }
    return file;
  }

  async load(name: string): Promise<AudioBuffer | null> {
    const data = await this.fetch(name);
    if (data === null) return null;
    try {
      // `decodeAudioData` 会把传进去的那份拿走,给它一份拷贝。
      return await this.context.decodeAudioData(data.slice(0));
    } catch {
      return null;
    }
  }
}
