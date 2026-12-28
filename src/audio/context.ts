import { clamp } from '../core/mathx';
import { AUDIO, RACE_CALL, REWIND_SOUND } from '../game/tuning';

const STORAGE_KEY = 'driftline:audio';

interface StoredAudioSettings {
  volume: number;
  muted: boolean;
}

/**
 * 拿可用的 Storage 对象。**不能直接写 `window.localStorage`**——单测跑在
 * Node 环境下没有 `window`,直接引用会抛 `ReferenceError`,被下面的 try/catch
 * 悄悄吞掉,音量偏好就永远读不到也存不下,而且不会有任何测试变红(这个项目
 * 在 `records.ts` 上已经踩过一次同样的坑,见 `getStorage()` 的写法)。
 */
function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
      return window.localStorage;
    }
    if (
      typeof globalThis !== 'undefined' &&
      'localStorage' in globalThis &&
      (globalThis as unknown as { localStorage?: Storage }).localStorage
    ) {
      return (globalThis as unknown as { localStorage: Storage }).localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function loadSettings(): StoredAudioSettings {
  const storage = getStorage();
  if (storage === null) {
    return { volume: AUDIO.masterVolume, muted: false };
  }
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (raw === null) {
      return { volume: AUDIO.masterVolume, muted: false };
    }
    // 存成 `silenced`:以前的 `muted` 会被「换场地」误存成静音,那些旧值不能信。
    const parsed = JSON.parse(raw) as { volume?: unknown; silenced?: unknown };
    const volume =
      typeof parsed.volume === 'number' && parsed.volume >= 0 && parsed.volume <= 1
        ? parsed.volume
        : AUDIO.masterVolume;
    return { volume, muted: parsed.silenced === true };
  } catch {
    return { volume: AUDIO.masterVolume, muted: false };
  }
}

function saveSettings(settings: StoredAudioSettings): void {
  const storage = getStorage();
  if (storage === null) {
    return;
  }
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify({ volume: settings.volume, silenced: settings.muted }));
  } catch {
    // 存不下就算了,音量控件本身还能用,只是刷新后回到默认值。
  }
}

const COMMENTARY_KEY = 'driftline:commentary';

/** 解说开没开。没存过、读不到都算开。 */
export function loadCommentary(): boolean {
  try {
    return getStorage()?.getItem(COMMENTARY_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function saveCommentary(on: boolean): void {
  try {
    getStorage()?.setItem(COMMENTARY_KEY, on ? 'on' : 'off');
  } catch {
    // 存不下就算了,这一局仍然按选的来。
  }
}

/**
 * 唯一的 `AudioContext` 与主音量总线。
 *
 * 浏览器自动播放策略要求 `AudioContext` 在用户手势之后才会真正出声——
 * 构造时创建的上下文是 `suspended` 的,`resume()` 由 `main.ts` 在首次
 * 按键/点击时调用一次,不在这里自己猜「什么算用户手势」。
 */
export class AudioBus {
  readonly context: AudioContext;
  /** 赛道上的声音都接到这儿。 */
  readonly master: GainNode;
  /** 总音量。倒带的声音直接接这儿,不跟着赛道的声音一起压低。 */
  readonly over: GainNode;
  /** 解说接这儿:赛道的声音压低时它不变,放大之后的尖峰由限幅器收住。 */
  readonly booth: DynamicsCompressorNode;

  private volume: number;
  private muted: boolean;
  private rewinding = false;
  private speaking = false;

  constructor() {
    this.context = new AudioContext();
    this.master = this.context.createGain();
    this.over = this.context.createGain();
    this.master.connect(this.over);
    this.over.connect(this.context.destination);
    this.booth = this.context.createDynamicsCompressor();
    this.booth.threshold.value = -9;
    this.booth.knee.value = 6;
    this.booth.ratio.value = 12;
    this.booth.attack.value = 0.003;
    this.booth.release.value = 0.15;
    this.booth.connect(this.over);

    const settings = loadSettings();
    this.volume = settings.volume;
    this.muted = settings.muted;
    this.applyGain();

    if (typeof document !== 'undefined') {
      // 切走标签页后画面和物理都停了,循环声源却会一直按最后一帧的音量响下去:整个挂起。
      document.addEventListener('visibilitychange', this.follow);
      // 回来时浏览器可能不肯直接放行,下一次按键、点击再试。
      document.addEventListener('pointerdown', this.wake);
      document.addEventListener('keydown', this.wake);
    }
  }

  private readonly follow = (): void => {
    if (document.hidden) void this.context.suspend().catch(() => {});
    else this.wake();
  };

  /** 只叫醒上下文,不碰音量:看录像时的静音要保住。 */
  private readonly wake = (): void => {
    if (!document.hidden && this.context.state !== 'running') void this.context.resume().catch(() => {});
  };

  /**
   * 在用户手势里调。**无条件调 `context.resume()`,不要按 `state` 判断是否
   * 需要调。**
   *
   * 老代码写的是 `if (state === 'suspended') resume()`,人类实际听到的症状是
   * 「刚进游戏没声音,得撞一下车之后引擎声才出来」。原因就在这个判断上:
   * Chrome 的自动播放策略下,未经手势创建的 `AudioContext` **可以报告
   * `state === 'running'` 却根本不出声**——被策略挡住和被 `suspend()` 挂起
   * 是两回事,`state` 只反映后者。于是这个 if 把唯一能解锁它的那次调用跳过了。
   *
   * `resume()` 在已经运行的上下文上是无害的空操作,所以这里不做任何判断。
   */
  resume(): void {
    void this.context.resume().then(() => {
      // 解锁之后按当前(已经开始走动的)时钟重新锚一次主音量:构造时那次
      // setTargetAtTime 锚在冻结的 currentTime 上,解锁后可能是一条已经过期的
      // 自动化曲线。
      this.applyGain();
    });
  }

  /** 上下文是否真的在跑。`main.ts` 用它决定要不要继续等下一次手势。 */
  get isRunning(): boolean {
    return this.context.state === 'running';
  }

  get currentVolume(): number {
    return this.volume;
  }

  setVolume(volume: number): void {
    this.volume = clamp(volume, 0, 1);
    this.applyGain();
    saveSettings({ volume: this.volume, muted: this.muted });
  }

  get isMuted(): boolean {
    return this.muted;
  }

  /** 离场时收声。不动玩家自己的静音设置,也不存:整页重来之后还得有声音。 */
  fadeOut(): void {
    this.over.gain.setTargetAtTime(0, this.context.currentTime, 0.12);
  }

  fadeIn(): void {
    this.applyGain();
  }

  /** 倒带时把赛道上的声音压低。 */
  duck(on: boolean): void {
    this.rewinding = on;
    this.settle(on ? 0.08 : 0.25);
  }

  /** 解说开口、说完。每一步都会来问,没变就不重排。 */
  speech(on: boolean): void {
    if (on === this.speaking) return;
    this.speaking = on;
    this.settle(on ? 0.12 : 0.5);
  }

  private settle(seconds: number): void {
    const level = this.rewinding ? REWIND_SOUND.duck : this.speaking ? RACE_CALL.duck : 1;
    this.master.gain.setTargetAtTime(level, this.context.currentTime, seconds);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyGain();
    saveSettings({ volume: this.volume, muted: this.muted });
  }

  private applyGain(): void {
    // setTargetAtTime 而不是直接赋值:音量滑块拖动时不能有咔哒声。
    this.over.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.context.currentTime, 0.05);
  }

  dispose(): void {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.follow);
      document.removeEventListener('pointerdown', this.wake);
      document.removeEventListener('keydown', this.wake);
    }
    void this.context.close();
  }
}
