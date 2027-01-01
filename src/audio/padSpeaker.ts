/**
 * 解说从手柄的喇叭里出来。
 *
 * PS5、PS4 的手柄**插着线**时,系统把它当成一个音箱;蓝牙连着就没有这个音箱。网页只能挑音箱,
 * 摸不到手柄本身,所以做法是:解说那一路单独接成一条流,交给一个指定了音箱的 `<audio>` 播。
 * 找不到、浏览器不支持、中途拔了线,都退回电脑。
 */

const PAD = /dualsense|dualshock|wireless controller/i;

interface Steerable extends HTMLAudioElement {
  setSinkId(id: string): Promise<void>;
}

/** 列出来的音箱里哪个是手柄。 */
export function padOutput(devices: readonly { readonly kind: string; readonly label: string; readonly deviceId: string }[]): string | null {
  // 系统会把当前默认的音箱再列一遍,那一条会跟着系统设置换掉。
  return devices.find((d) => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications' && PAD.test(d.label))?.deviceId ?? null;
}

export const padSpeakerSupported = (): boolean =>
  typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype && typeof navigator.mediaDevices?.enumerateDevices === 'function';

/**
 * 找手柄的喇叭。浏览器不给看设备名字,除非给过一次声音权限;`ask` 时才弹那个框,拿到就立刻放掉,不录音。
 */
export async function findPadSpeaker(ask: boolean): Promise<string | null> {
  if (!padSpeakerSupported()) return null;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const found = padOutput(devices);
    if (found !== null || !ask || devices.some((d) => d.label !== '')) return found;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    return padOutput(await navigator.mediaDevices.enumerateDevices());
  } catch {
    return null;
  }
}

/** 把一路声音在「电脑」和「手柄」之间切换。 */
export class PadSpeaker {
  private readonly player = new Audio() as Steerable;
  private readonly stream: MediaStreamAudioDestinationNode;
  private active = false;

  /** `computer` 是平时接的地方;`level` 跟着总音量走,手柄那一路不经过总音量。 */
  constructor(
    context: AudioContext,
    private readonly voice: AudioNode,
    private readonly computer: AudioNode,
    private readonly level: GainNode,
  ) {
    this.stream = context.createMediaStreamDestination();
    this.level.connect(this.stream);
    this.player.srcObject = this.stream.stream;
    navigator.mediaDevices.addEventListener('devicechange', this.follow);
  }

  /** 插上、拔下都重新找一次。 */
  readonly follow = (): void => {
    void findPadSpeaker(false).then((id) => this.use(id));
  };

  private async use(id: string | null): Promise<void> {
    if (id !== null) {
      try {
        await this.player.setSinkId(id);
        await this.player.play();
        if (!this.active) {
          this.voice.disconnect();
          this.voice.connect(this.level);
          this.active = true;
        }
        return;
      } catch {
        // 选不上就当没有。
      }
    }
    if (!this.active) return;
    this.active = false;
    this.player.pause();
    this.voice.disconnect();
    this.voice.connect(this.computer);
  }

  dispose(): void {
    navigator.mediaDevices.removeEventListener('devicechange', this.follow);
    this.player.pause();
  }
}
