/**
 * 一步一停的活:`yield` 的地方可以让出主线程。造赛道、造车都是几秒的活,一口气干完
 * 界面就冻在那儿。随机数的取用顺序写在步骤里,停不停、停多久都不影响结果。
 */
export type Steps<T> = Generator<void, T, void>;

/** 不停,一口气走完。 */
export function finish<T>(steps: Steps<T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
  }
}
