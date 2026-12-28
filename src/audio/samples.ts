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

  /** 问过服务器、确知没有这个文件。还没下完的、网断了没问到的都不算:那两种字幕照出。 */
  missing(name: string): boolean {
    return this.absent.has(name);
  }

  /** 只下载,不解码。 */
  fetch(name: string): Promise<ArrayBuffer | null> {
    let file = this.files.get(name);
    if (file === undefined) {
      file = fetch(`${this.base}sounds/${name}.mp3`)
        .then((response) => {
          // 开发服务器对没有的文件回 200 的首页。
          const page = response.headers.get('content-type')?.startsWith('text/html') === true;
          if (response.ok && !page) return response.arrayBuffer();
          // 只有「没这个文件」才记下来;服务器一时出错(5xx、限流)和断网一样,下回再要。
          if (response.ok || response.status === 404 || response.status === 410) this.absent.add(name);
          else this.files.delete(name);
          return null;
        })
        .catch(() => {
          // 断一下网不该哑一整场:忘掉这次,下回要用再下。
          this.files.delete(name);
          return null;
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
