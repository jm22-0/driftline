import { Vector3 } from 'three';

/**
 * 场景里会自己动的东西(观众、旗子、飞艇)共用的两个数,直接当 uniform 用。
 *
 * 时间取**物理步累计**而不是墙上时钟:暂停时跟着停,截图也可复现。每次 `World.present()`
 * 都会写,所以同时有两个 World 也不会串。
 */
export const SCENE_MOTION = {
  /** 秒。 */
  time: { value: 0 },
  /** 玩家在哪:离得近的观众更激动。 */
  focus: { value: new Vector3() },
};

/** 观众的动作:蹦、左右晃。放在实例自己的坐标里,`wave` = 0 只轻轻晃,1 会跳。 */
export const CROWD_MOTION_GLSL = /* glsl */ `
#ifdef USE_INSTANCING
{
  vec3 at = instanceMatrix[3].xyz;
  float seed = fract(sin(dot(at.xz, vec2(12.9898, 78.233))) * 43758.5453);
  float close = 1.0 - smoothstep(25.0, 85.0, distance(at.xz, uCrowdFocus.xz));
  // 有人天生坐不住,有人一直站着看。
  float mood = smoothstep(0.35, 0.95, fract(seed * 7.31)) * (0.25 + 0.75 * close) * uCrowdWave;
  float beat = uCrowdTime * (5.5 + 3.0 * seed) + seed * 40.0;
  float high = clamp(transformed.y / 1.6, 0.0, 1.2);
  transformed.y += abs(sin(beat)) * 0.16 * mood;
  transformed.x += sin(beat * 0.5) * (0.02 + 0.09 * mood) * high * high;
  transformed.z += sin(uCrowdTime * (0.7 + seed) + seed * 20.0) * 0.025 * high;
}
#endif`;
