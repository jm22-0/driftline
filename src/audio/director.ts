import { type Horn, hornOn } from './horn';
import type { PaceNote } from '../game/paceNotes';
import { CoDriver } from './coDriver';
import type { InputFrame } from '../core/input';
import { FIXED_DT } from '../core/loop';
import { normalize01 } from '../core/mathx';
import type { Rng } from '../core/rng';
import { CROWD_SOUND, ENGINE_SOUND, GEARBOX, LIMITED_TOP_SPEED, RACE_CALL, REFERENCE_TOP_SPEED } from '../game/tuning';
import { FIRST_LINEUP } from '../game/drivers';
import type { Vehicle } from '../game/vehicle';
import { type CallSign, type Caption, Commentator, RecordedVoice, prepareVoices } from './commentator';
import { AudioBus, loadCommentary, saveCommentary } from './context';
import { CrowdMood, CrowdSound, type CrowdSource, loopRecording } from './crowd';
import { CabinAlerts, type CabinReadings, CabinSound } from './cabin';
import { RainSound } from './rain';
import { RewindSound } from './rewind';
import { type Moment, type MomentCar, type MomentScene, RaceMoments } from './raceMoments';
import { Samples } from './samples';
import { EngineSound } from './engine';
import { type GravelState, GravelSound } from './gravel';
import { ImpactPlayer } from './impact';
import { type Pedals, type RivalCar, RivalEngines } from './rivals';
import { ScrapeNoise } from './scrape';
import { TireSqueal } from './skid';
import { KerbGrowl } from './kerbGrowl';
import { SurfaceNoise } from './surface';
import { playUiClick } from './ui';
import { WindNoise } from './wind';

/** 玩家这辆车以外、声音需要知道的东西。`World` 直接满足。 */
export interface SoundScene extends Pick<MomentScene, 'wetness' | 'dryLine' | 'duel' | 'duelBraking' | 'unlit'> {
  readonly rivals: readonly (RivalCar & MomentCar)[];
  readonly rivalControls: readonly Pedals[];
  /** 0 号是玩家。 */
  readonly standings: MomentScene['standings'];
  readonly session: (MomentScene['session'] & { readonly countdown: number }) | null;
  readonly race: { readonly isNewBestLap: boolean } | null;
  readonly lapFraction: number;
  readonly pit: { readonly phase: string };
  readonly cameraPreset: string;
  /** 正在演赛前扫格或领奖台。 */
  readonly showing: string | null;
  /** 练习、排位、计时赛:各跑各的。 */
  readonly timed?: boolean;
  /** 雨有多大(0 不下)、画面上的钟(秒)。 */
  readonly raining: number;
  /** 砂石路上压进多深的水坑,0..1。 */
  readonly splash?: number;
  readonly seconds: number;
}

/**
 * 音频总控。持有唯一的 `AudioContext`/`AudioBus` 和各路声源。UI 音是一次性的,
 * 不需要长期持有实例(见 `ui.ts`);撞击音(`ImpactPlayer`)虽然也是事件驱动,
 * 但波形要预先渲染(见 `impact.ts` 的类注释),所以同样长期持有一个实例。
 *
 * 要随机数的消费者各 `rng.fork()` 一份:它们都要预先渲染自己的波形,共用同一条随机数流
 * 的话,任何一处改了取数个数都会连带改掉其他几处的内容。
 *
 * 和 `Hud`/`Menu` 一样,测试模式下不构造这个类——`?test=1` 下没有真实
 * 用户手势,`AudioContext` 也起不来,构造了也是白白多一个悬空的音频图。
 */
export class AudioDirector {
  private readonly bus: AudioBus;
  private readonly engine: EngineSound;
  private readonly wind: WindNoise;
  private readonly impact: ImpactPlayer;
  private readonly scrape: ScrapeNoise;
  private readonly squeal: TireSqueal;
  private readonly surface: SurfaceNoise;
  private readonly kerb: KerbGrowl;
  private readonly rivals: RivalEngines;
  private readonly crowd: CrowdSound;
  private readonly mood: CrowdMood;
  private phase = '';
  /** 上一帧是否接地,用来抓「落地」这个瞬间。 */
  private wasGrounded = true;
  private readonly dice: Rng;
  private readonly voice: RecordedVoice;
  private readonly partner: RecordedVoice;
  private readonly commentator: Commentator;
  private readonly coDriver: CoDriver | null;
  private readonly moments = new RaceMoments((moment) => this.onMoment(moment));
  private readonly cabin: CabinSound;
  private readonly alerts = new CabinAlerts((alert) => this.cabin.play(alert));
  private stale = false;
  private readonly rewindSound: RewindSound;
  private readonly horn: Horn;
  private readonly gravel: GravelSound | null;
  private readonly rain: RainSound;
  private readonly ambience: GainNode;
  private commentaryOn = loadCommentary();
  private gone = false;
  private rewinding = false;
  private arrivedAt = 0;
  private readonly underfoot: { -readonly [K in keyof GravelState]: GravelState[K] } = { onGravel: false, grounded: false, groundSpeed: 0, lateralSpeed: 0, slide: 0, looseShare: 0, wet: false, splash: 0 };
  private readonly readings: { -readonly [K in keyof CabinReadings]: CabinReadings[K] } = {
    rpm: 0, gear: 0, throttle: 0, fuel: 1, brakeHeat: 0, tyreWear: 0, damage: 0, inPit: false, pitPhase: 'idle', laps: 0, best: false, countdown: 0,
  };

  constructor(rng: Rng, crowdSources: readonly CrowdSource[] = [], options: { readonly night: boolean; readonly base: string; readonly place: number; readonly lineup?: readonly number[]; readonly player: CallSign; /** 拉力赛段的路书:有它就由领航员说话,不要解说。 */ readonly notes?: readonly PaceNote[] | null }) {
    this.bus = new AudioBus();
    this.engine = new EngineSound(this.bus, rng.fork());
    this.wind = new WindNoise(this.bus, rng.fork());
    this.impact = new ImpactPlayer(this.bus, rng.fork());
    this.scrape = new ScrapeNoise(this.bus, rng.fork());
    this.squeal = new TireSqueal(this.bus, rng.fork());
    this.surface = new SurfaceNoise(this.bus, rng.fork());
    this.kerb = new KerbGrowl(this.bus);
    // 新声源的 fork 只能排在后面,前面几个的波形才不变。
    this.rivals = new RivalEngines(this.bus, rng.fork());
    this.crowd = new CrowdSound(this.bus, rng.fork());
    this.mood = new CrowdMood(crowdSources);
    this.dice = rng.fork();
    const samples = new Samples(this.bus.context, options.base);
    void this.crowd.useRecordings(samples);
    // 引擎和对手切的是同一张录音,解码一次两家用。
    const sheet = samples.load('engine');
    const tape = { load: () => sheet };
    void this.engine.useRecordings(tape, this.bus.context);
    void this.rivals.useRecordings(tape, this.bus.context);
    const clips = prepareVoices(samples, options.lineup ?? FIRST_LINEUP, options.player);
    this.voice = new RecordedVoice(this.bus.context, this.bus.booth, samples, clips, -RACE_CALL.pan);
    this.partner = new RecordedVoice(this.bus.context, this.bus.booth, samples, clips, RACE_CALL.pan);
    this.commentator = new Commentator(this.voice, this.dice, options.night, this.partner, options.place, options.lineup, options.player);
    this.coDriver = options.notes == null ? null : new CoDriver(this.bus.context, this.bus.booth, samples, options.notes);
    this.cabin = new CabinSound(this.bus);
    this.rewindSound = new RewindSound(this.bus, rng.fork());
    this.horn = hornOn(this.bus);
    this.rain = new RainSound(this.bus, rng.fork());
    this.gravel = options.notes == null ? null : new GravelSound(this.bus, rng.fork());
    this.ambience = this.bus.context.createGain();
    this.ambience.gain.value = 0;
    this.ambience.connect(this.bus.master);
    void samples.load(options.night ? 'night' : 'birds').then((buffer) => {
      if (buffer === null || this.gone) return;
      const source = loopRecording(this.bus.context, buffer);
      source.connect(this.ambience);
      source.start(0, source.loopStart);
    });
  }

  private onMoment(moment: Moment): void {
    if (this.talkative) this.commentator.hear(moment);
    const pick = this.dice.next();
    if (moment.kind === 'crash' && moment.hard >= RACE_CALL.bigCrash) this.crowd.react('gasp', 0.6 + 0.4 * moment.hard, pick);
    else if (moment.kind === 'start' || moment.kind === 'finish') this.crowd.react('cheer', 1, pick * 0.2);
    else if (moment.kind === 'place' && moment.by > 0) this.crowd.react('cheer', moment.position <= 3 ? 1 : 0.7, pick);
    else if (moment.kind === 'lap' && moment.last) this.crowd.react('cheer', 0.8, pick);
  }

  /** 浏览器自动播放策略要求先有一次用户手势才能出声,`main.ts` 在每次手势时调用直到真的跑起来。 */
  resume(): void {
    this.bus.resume();
  }

  /** 音频上下文是否真的在跑(不是"没被 suspend",见 `AudioBus.resume()` 的注释)。 */
  get isRunning(): boolean {
    return this.bus.isRunning;
  }

  /** 每个固定步调一次,和物理同频率——引擎/气流的参数平滑内建在节点自己的 setTargetAtTime 里。 */
  update(vehicle: Vehicle, input: InputFrame, scene?: SoundScene): void {
    this.bus.hold(false);
    const speed01 = normalize01(vehicle.groundSpeed, 0, REFERENCE_TOP_SPEED);
    /*
     * 引擎音读**物理变速箱**的真转速与真挡位,不再按车速自己编一套。
     * `speed01` 会在 217 km/h 以上饱和(参考极速 60.3 m/s,实际能跑到 68.9),
     * 拿它当转速代理的话一大半时间音调是冻住的 —— 见 `engine.ts` 的类注释。
     * 气流和地面噪声仍然用 `speed01`:它们本来就该跟车速走,饱和了也无所谓。
     */
    const rpm01 = normalize01(vehicle.gearbox.rpm, GEARBOX.idleRpm, GEARBOX.redlineRpm);
    const limit = normalize01(
      vehicle.groundSpeed / LIMITED_TOP_SPEED,
      ENGINE_SOUND.limiterFrom,
      ENGINE_SOUND.limiterFull,
    );
    this.engine.update(rpm01, vehicle.gearbox.gear, input.throttle, this.bus.context, limit);
    this.wind.update(speed01, this.bus.context);
    // 撞击是事件、刮擦是状态,两条独立喂:正面撞进去只有撞击,贴着墙磨过去只有刮擦,
    // 斜着撞两个都有。轮胎墙是橡胶,刮不出金属声。
    this.scrape.update(Math.max(vehicle.wallSoft ? 0 : vehicle.wallTangentSpeed, vehicle.hullSlide), this.bus.context);
    if (vehicle.wallNormalSpeed > 0) {
      this.impact.play(vehicle.wallNormalSpeed, vehicle.wallTangentSpeed, vehicle.wallSoft);
    }
    if (vehicle.snapped > 0) this.impact.playSnap(vehicle.snapped);
    if (vehicle.bumpSpeed > 0) {
      this.impact.playBump(vehicle.bumpSpeed);
    }

    // 甩尾:抓地饱和 + 真的滑出速度,两个条件都在 TireSqueal 里判。
    // 石子和土上胎面不粘不滑,叫不起来。
    this.squeal.update(vehicle.onGravel ? 0 : vehicle.gripSaturation, vehicle.lateralSpeed, this.bus.context);
    if (this.gravel !== null) {
      let slide = 0;
      for (const wheel of vehicle.wheelViews) if (wheel.grounded) slide = Math.max(slide, wheel.slide);
      this.underfoot.slide = slide;
      this.underfoot.onGravel = vehicle.onGravel;
      this.underfoot.grounded = vehicle.grounded;
      this.underfoot.groundSpeed = vehicle.groundSpeed;
      this.underfoot.lateralSpeed = vehicle.lateralSpeed;
      this.underfoot.looseShare = vehicle.looseShare;
      this.underfoot.wet = (scene?.raining ?? 0) > 0;
      this.underfoot.splash = scene?.splash ?? 0;
      this.gravel.update(this.underfoot, FIXED_DT);
    }
    // 出界:压在土石上的滚动噪声,和气流音色刻意分开。
    this.kerb.update(vehicle.grounded ? vehicle.kerbShare : 0, vehicle.groundSpeed, this.bus.context);
    this.surface.update(vehicle.onTrack ? vehicle.looseShare : 1, speed01, this.bus.context);

    // 落地:只在「上一帧腾空、这一帧接地」的那一瞬间放一次。用垂直速度定
    // 强度 —— 轻轻压过路肩和从跳台砸下来不该是同一声。
    if (vehicle.grounded && !this.wasGrounded) {
      this.impact.playLanding(Math.max(0, -vehicle.velocity.y));
    }
    this.wasGrounded = vehicle.grounded;

    if (scene !== undefined) {
      this.rivals.update(vehicle, scene.rivals, scene.rivalControls, this.bus.context);
      const player = scene.standings?.rows[0];
      const timed = scene.timed === true;
      this.mood.update(
        vehicle.position.x,
        vehicle.position.z,
        vehicle.groundSpeed,
        player?.position ?? 0,
        player?.laps ?? 0,
        scene.session?.totalLaps ?? 0,
        FIXED_DT,
      );
      // 练习、排位里没有名次可争,那些话都对不上。
      if (!timed) this.moments.update(scene, vehicle, scene.rivals, FIXED_DT);
      this.dashboard(vehicle, input, scene, player?.laps ?? 0);
      this.rain.update(scene.raining, scene.seconds, scene.cameraPreset === 'cockpit', this.bus.context);
      const phase = scene.session?.phase ?? '';
      // 第一次倒计时接着飞进来时的招呼说,重开才换话。
      if (phase === 'countdown' && this.phase !== 'countdown' && this.phase !== 'formation' && this.phase !== '') {
        if (this.talkative) this.commentator.again();
        else this.commentator.hush();
      }
      this.phase = phase;
      if (this.coDriver !== null) {
        if (this.commentaryOn && phase === 'running') this.coDriver.update(vehicle.arc, vehicle.groundSpeed);
        else this.coDriver.hush();
      }
      if (this.talkative) this.commentator.update(player?.position ?? 0, (phase === 'running' && !timed) || (phase === 'formation' && scene.showing === null), FIXED_DT);
      this.bus.speech(this.commentator.speaking || this.coDriver?.speaking === true);
      this.crowd.update(this.mood.closeness, this.mood.excitement, this.bus.context, this.commentator.speaking ? 1 : 0);
      const calm = Math.exp(-vehicle.groundSpeed / CROWD_SOUND.ambienceSpeed);
      this.ambience.gain.setTargetAtTime(CROWD_SOUND.ambienceGain * calm, this.bus.context.currentTime, 0.4);
    }
  }

  /** 暂停:赛道静下来,解说别对着菜单说下去。尖叫、刮墙、碾土石归零:接着跑的头一刻它们不该还在。 */
  pause(): void {
    const { context } = this.bus;
    this.squeal.update(0, 0, context);
    this.scrape.update(0, context);
    this.surface.update(0, 0, context);
    this.gravel?.hush();
    this.commentator.hush();
    this.coDriver?.hush();
    this.bus.speech(false);
    this.bus.hold(true);
  }

  private get talkative(): boolean {
    return this.commentaryOn && this.coDriver === null;
  }

  /** 正在说的那句,字幕用。 */
  get caption(): Caption | null {
    return this.commentaryOn ? this.commentator.caption : null;
  }

  get commentary(): boolean {
    return this.commentaryOn;
  }

  setCommentary(on: boolean): void {
    this.commentaryOn = on;
    if (!on) this.commentator.hush();
    if (!on) this.coDriver?.hush();
    saveCommentary(on);
  }

  private dashboard(vehicle: Vehicle, input: InputFrame, scene: SoundScene, laps: number): void {
    const r = this.readings;
    r.rpm = vehicle.gearbox.rpm;
    r.gear = vehicle.gearbox.gear;
    r.throttle = input.throttle;
    r.fuel = vehicle.fuel.fraction;
    r.brakeHeat = vehicle.condition.brakeHeat;
    r.tyreWear = vehicle.condition.tireWear;
    r.damage = vehicle.condition.damage;
    r.inPit = vehicle.inPit;
    r.pitPhase = scene.pit.phase;
    r.laps = laps;
    r.best = scene.race?.isNewBestLap ?? false;
    r.countdown = scene.showing === null && scene.session?.phase === 'countdown' ? scene.session.countdown : 0;
    this.cabin.setInside(scene.cameraPreset === 'cockpit');
    if (this.stale) this.alerts.sync(r);
    else this.alerts.update(r, FIXED_DT);
    this.stale = false;
  }

  /** 镜头开始飞向赛道:解说员打招呼。 */
  welcome(pole: number | null = 0): void {
    if (this.talkative) this.commentator.welcome(pole);
    this.arrivedAt = this.bus.context.currentTime;
  }

  /** 排位之后扫发车格。 */
  grid(pole: number): void {
    if (this.talkative) this.commentator.grid(pole);
  }

  /** 切到前三名的车:只有欢呼,不解说(人类要求)。 */
  topThree(): void {
    this.crowd.react('cheer', 1, 0.3);
  }

  /** 飞的那几秒主循环还没转,每画一帧调一次,解说才能接着往下说。 */
  arriving(): void {
    const now = this.bus.context.currentTime;
    this.commentator.update(0, false, Math.min(0.1, now - this.arrivedAt));
    this.arrivedAt = now;
  }

  /** 倒带开始、结束。期间不要调 `update()`。 */
  setRewinding(on: boolean): void {
    if (on === this.rewinding) return;
    this.rewinding = on;
    this.bus.duck(on);
    this.rewindSound.set(on);
    if (on) {
      this.commentator.hush();
      this.coDriver?.hush();
    } else {
      this.moments.jump();
      this.stale = true;
    }
  }

  triggerUiClick(): void {
    playUiClick(this.bus);
  }

  get masterVolume(): number {
    return this.bus.currentVolume;
  }

  setMasterVolume(volume: number): void {
    this.bus.setVolume(volume);
  }

  get muted(): boolean {
    return this.bus.isMuted;
  }

  /** 按喇叭。`level` 是装的第几种。 */
  honk(level: number): void {
    this.horn.press(level);
  }

  hush(): void {
    this.horn.release();
  }

  fadeOut(): void {
    this.commentator.hush();
    this.coDriver?.hush();
    this.bus.fadeOut();
  }

  /** 看录像时整个静音。不走 `setMuted`:那个会存成玩家的设置。 */
  hold(on: boolean): void {
    if (on) this.fadeOut();
    else this.bus.fadeIn();
  }

  setMuted(muted: boolean): void {
    this.bus.setMuted(muted);
  }

  dispose(): void {
    this.engine.dispose();
    this.wind.dispose();
    this.scrape.dispose();
    this.squeal.dispose();
    this.surface.dispose();
    this.kerb.dispose();
    this.gravel?.dispose();
    this.rivals.dispose();
    this.crowd.dispose();
    this.gone = true;
    this.voice.stop();
    this.partner.stop();
    this.cabin.dispose();
    this.rewindSound.dispose();
    this.rain.dispose();
    this.ambience.disconnect();
    this.bus.dispose();
  }
}
