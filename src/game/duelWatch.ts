import type { Duel } from '../audio/raceMoments';
import { RACE_CALL } from './tuning';

/** 认缠斗只要这几样。 */
export interface DuelCar {
  readonly arc: number;
  readonly lateral: number;
  readonly groundSpeed: number;
  readonly inPit: boolean;
}

/**
 * 玩家和身边那辆车正在演哪一出:从内侧扎进去、守住内侧、没超成。只给解说听,不影响比赛。
 *
 * 只认玩家参与的:全场别处的缠斗镜头里看不见,说出来观众找不着。
 */
export class DuelWatch {
  duel: Duel | null = null;
  private hold = 0;
  /** 正并排着的那一辆,并上之前它在前(1)还是在后(-1),并了多久(秒)。 */
  private beside = -1;
  private ahead = 0;
  private overlap = 0;

  reset(): void {
    this.duel = null;
    this.beside = -1;
    this.ahead = this.overlap = this.hold = 0;
  }

  /** `inside`:前面那个弯内侧在哪边(和瞄点偏移同号),没有弯是 0。 */
  update(dt: number, player: DuelCar, rivals: readonly DuelCar[], length: number, inside: number, braking: boolean): void {
    const C = RACE_CALL.duel;
    if (this.hold > 0) {
      this.hold -= dt;
      if (this.hold <= 0) this.duel = null;
    }
    if (player.inPit || player.groundSpeed < C.speed) {
      this.reset();
      return;
    }
    let nearest = -1;
    let gap = Infinity;
    for (let i = 0; i < rivals.length; i++) {
      const rival = rivals[i];
      if (rival === undefined || rival.inPit || rival.groundSpeed < C.speed) continue;
      const along = rival.arc - player.arc;
      const signed = along - length * Math.round(along / length);
      if (Math.abs(signed) < Math.abs(gap)) {
        gap = signed;
        nearest = i;
      }
    }
    const rival = rivals[nearest];
    if (this.beside >= 0 && (nearest !== this.beside || Math.abs(gap) > C.apart)) {
      // 分开了:谁本来在后面、现在还在后面,就是没超成。
      if (nearest === this.beside && this.overlap >= C.tried && Math.sign(gap) === this.ahead) this.show('failedPass');
      this.beside = -1;
      this.ahead = this.overlap = 0;
    }
    if (rival === undefined || Math.abs(gap) > C.apart) return;
    if (this.beside < 0) {
      // 从远处接近时记下谁在前;一露面就并排着的(发车、倒带),分不清是谁超谁。
      this.beside = nearest;
      this.ahead = Math.abs(gap) > C.alongside ? Math.sign(gap) : 0;
      return;
    }
    if (Math.abs(gap) > C.alongside || Math.abs(rival.lateral - player.lateral) < C.aside) return;
    this.overlap += dt;
    if (this.ahead === 0 || !braking || inside === 0 || this.duel !== null) return;
    // 横向坐标和瞄点偏移反号,所以是「对方减自己」。
    const playerInside = (rival.lateral - player.lateral) * inside > 0;
    const playerAttacks = this.ahead > 0;
    this.show(playerInside === playerAttacks ? 'insidePass' : 'defendInside');
  }

  private show(duel: Duel): void {
    this.duel = duel;
    this.hold = RACE_CALL.duel.show;
  }
}
