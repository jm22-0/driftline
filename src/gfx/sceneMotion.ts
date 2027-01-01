import { MeshDepthMaterial, Vector3, Vector4 } from 'three';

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
  /** 玩家的车心(x、z)和车头方向(x、z):草和灌木给它让路。 */
  press: { value: new Vector4(0, 1e6, 0, 1) },
};

/** 车压过去的草木:车底下的按倒,车边上的往外拨开。接在 `project_vertex` 后面。 */
export const PRESS_GLSL = /* glsl */ `
#ifdef USE_INSTANCING
{
  vec2 off = ( modelMatrix * instanceMatrix * vec4( transformed, 1.0 ) ).xz - plantPress.xy;
  if ( dot( off, off ) < 12.0 ) {
    vec2 nose = plantPress.zw;
    vec2 flank = vec2( nose.y, - nose.x );
    float across = dot( off, flank );
    float under = ( 1.0 - smoothstep( 0.75, 1.3, abs( across ) ) ) * ( 1.0 - smoothstep( 1.9, 2.7, abs( dot( off, nose ) ) ) );
    float high = max( 0.0, transformed.y ) * length( instanceMatrix[ 1 ].xyz );
    vec2 aside = ( flank * ( across < 0.0 ? - 0.5 : 0.5 ) + nose * 0.7 ) * high * under;
    mvPosition += viewMatrix * vec4( aside.x, - high * under * 0.9, aside.y, 0.0 );
    gl_Position = projectionMatrix * mvPosition;
  }
}
#endif`;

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

/**
 * 画影子用的材质,带着和身体同一段动作。three 画影子用的是自己的材质,不知道顶点动过 ——
 * 人在跳,影子站着不动。`pars` 是动作里用到、标准着色器没有的声明。
 */
export function movingShadow(name: string, pars: string, move: string): MeshDepthMaterial {
  const material = new MeshDepthMaterial();
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uCrowdTime'] = SCENE_MOTION.time;
    shader.uniforms['uCrowdFocus'] = SCENE_MOTION.focus;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nuniform float uCrowdTime;\nuniform vec3 uCrowdFocus;\n${pars}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${move}`);
  };
  material.customProgramCacheKey = () => `driftline-moving-shadow-${name}`;
  return material;
}
