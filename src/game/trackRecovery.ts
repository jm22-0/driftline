import type { TrackLayout } from './trackLayout';
import { RACING_AI, RALLY_RECOVERY, ROLLOVER, TRACK } from './tuning';
import type { Vehicle } from './vehicle';

/**
 * 出界回收:一辆车在赛道外待够久就把它放回赛道上。
 *
 * **为什么单独拆出来**:这套逻辑原本长在 `Race` 里,而 `Race` 是玩家专属的
 * (它还管圈速、分段 delta、纪录持久化)。M7 加了对手车之后,`World` 只把
 * 玩家传给 `Race.update()`,于是**对手车出界之后没有任何东西会把它拉回来**
 * —— 被撞出赛道就永远躺在山坡上,而名次表还在认真统计它。拆成这个类之后
 * 每辆车各持有一份,谁出界谁被拉回来。
 *
 * `Race` 现在也用它,行为保持逐位一致:宽限时间、判定条件、`resets` 计数
 * 全部原样搬过来,只是换了个位置。
 */
export class TrackRecovery {
  /** 连续在界外待了多久(秒)。 */
  offTrackTime = 0;
  /** 累计被拉回来几次。 */
  resets = 0;
  /** 连续几乎不动了多久(秒)。只在开了 `detectStall` 时累计。 */
  stalledTime = 0;

  /** 在赛段路外几乎停着多久了(秒)。 */
  strandedTime = 0;

  private readonly margin: number;
  private readonly grace: number;
  private readonly layout: TrackLayout;
  private readonly detectStall: boolean;
  /** 路外能开的赛段:离得很远、或者困在林子里出不来,才拉回来。 */
  private readonly open: boolean;

  /**
   * `detectStall` 只给 AI 开。玩家在赛道上停着是合法操作(看风景、等发车),
   * 把玩家传送走会非常突兀;AI 虽然会倒车(`RacingPilot.mustBackUp()`),
   * 那只管车头朝外和顶住停着的车,顶在墙上照样可能出不来。
   */
  constructor(layout: TrackLayout, options: { detectStall?: boolean } = {}) {
    this.layout = layout;
    const open = (layout.shape?.gravel ?? 0) > 0;
    this.margin = open ? RALLY_RECOVERY.margin : TRACK.outOfBoundsMargin;
    this.grace = open ? RALLY_RECOVERY.grace : TRACK.outOfBoundsGrace;
    this.open = open;
    this.detectStall = options.detectStall === true;
  }

  reset(): void {
    this.offTrackTime = 0;
    this.stalledTime = 0;
    this.strandedTime = 0;
    this.resets = 0;
  }

  /**
   * 每个固定步调一次。`respawnArc` 是要被放回去的弧长位置(米)——玩家用
   * 「最近通过的检查点」(不许靠出界抄近道),对手用「它自己当前的弧长」
   * (AI 不刷成绩,原地扶起来就行,送回检查点反而是平白惩罚)。
   *
   * 返回这一帧是否真的把车放回去了。
   */
  update(
    vehicle: Vehicle,
    dt: number,
    respawnArc: number,
    others: readonly Vehicle[] = [],
  ): boolean {
    /*
     * 卡住:**不出界也可能卡死**。实测 seed 107 的 AI 会顶在护墙上,出界判定
     * 一次都不成立(出界帧 0、回收 0 次),而车速 0 持续了 230 秒。只看出界
     * 的回收对这种情况完全无效。
     */
    if (this.detectStall) {
      if (vehicle.groundSpeed < RACING_AI.stallSpeed) {
        this.stalledTime += dt;
        if (this.stalledTime >= RACING_AI.stallGrace) {
          this.respawn(vehicle, respawnArc, others);
          return true;
        }
      } else {
        this.stalledTime = 0;
      }
    }

    const outside =
      !vehicle.onTrack &&
      Math.abs(vehicle.lateral) > this.layout.halfWidth + this.margin;

    if (this.open) {
      this.strandedTime = !vehicle.onTrack && vehicle.groundSpeed < RALLY_RECOVERY.stuckSpeed ? this.strandedTime + dt : 0;
      if (this.strandedTime >= RALLY_RECOVERY.stuckGrace) {
        this.respawn(vehicle, respawnArc, others);
        return true;
      }
    }

    // 翻过去躺住了,自己起不来:就近扶正,不送回检查点 —— 翻车本身已经丢了好几秒。
    if (vehicle.restTime >= ROLLOVER.rightAfter) {
      this.respawn(vehicle, outside ? respawnArc : vehicle.arc, others);
      return true;
    }

    if (!outside) {
      this.offTrackTime = 0;
      return false;
    }

    this.offTrackTime += dt;
    // 给一段宽限时间:压出路肩、飞出去再落回来都不该被立刻拽走,
    // 那种「刚出界就传送」的处理比出界本身更破坏手感。
    if (this.offTrackTime < this.grace) {
      return false;
    }

    this.respawn(vehicle, respawnArc, others);
    return true;
  }

  /**
   * 把载具放回指定弧长处的赛道上,速度清零、车头朝赛道方向。
   *
   * 默认放在中心线上。传了 `others` 就在几条横向位置里挑**离别的车最远**的
   * 一条:AI 卡住多半就是卡在另一辆车上(比如顶着一辆停在路上的车),原地
   * 放回中心线等于把它直接塞进那辆车里,Rapier 把两车弹开 —— 实测这正是
   * 「停着的车每隔几秒被撞一下」的来源,也是卡住检测反复触发的原因
   * (HANDOFF 第八十二节)。
   */
  respawn(vehicle: Vehicle, respawnArc: number, others: readonly Vehicle[] = []): void {
    const samples = this.layout.samples;
    if (samples.length === 0) {
      return;
    }
    const index = Math.floor(respawnArc / this.layout.spacing);
    const sample = samples[((index % samples.length) + samples.length) % samples.length];
    if (sample === undefined) {
      return;
    }
    const offset = this.clearOffset(vehicle, sample.x, sample.z, sample.tangentX, sample.tangentZ, others);
    // 赛道右手法向 = (tangentZ, -tangentX)。
    vehicle.reset(
      sample.x + sample.tangentZ * offset,
      sample.z - sample.tangentX * offset,
      Math.atan2(sample.tangentX, sample.tangentZ),
    );
    this.offTrackTime = 0;
    this.stalledTime = 0;
    this.strandedTime = 0;
    this.resets++;
  }

  /**
   * 横向放在哪(米,右为正):依次试 `RESPAWN_LANES`,第一条离所有别的车都
   * 超过 `respawnClearance` 的就用;都不够就用离得最远的那条。中心线排在
   * 第一位,所以周围没车时和原来逐位一样。
   */
  private clearOffset(
    vehicle: Vehicle,
    x: number,
    z: number,
    tx: number,
    tz: number,
    others: readonly Vehicle[],
  ): number {
    const room = this.layout.halfWidth - RACING_AI.respawnEdgeMargin;
    let best = 0;
    let bestClear = -1;
    for (const lane of RACING_AI.respawnLanes) {
      const offset = Math.max(-room, Math.min(room, lane));
      const px = x + tz * offset;
      const pz = z - tx * offset;
      let clear = Number.POSITIVE_INFINITY;
      for (const other of others) {
        if (other === vehicle) {
          continue;
        }
        const d = Math.hypot(other.position.x - px, other.position.z - pz);
        if (d < clear) {
          clear = d;
        }
      }
      if (clear >= RACING_AI.respawnClearance) {
        return offset;
      }
      if (clear > bestClear) {
        bestClear = clear;
        best = offset;
      }
    }
    return best;
  }
}
