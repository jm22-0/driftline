import { BufferAttribute, BufferGeometry, Mesh, MeshBasicMaterial } from 'three';
import type { Course } from '../game/course';
import { createGroundHit } from '../game/groundQuery';
import { racingLine, speedProfile } from '../game/racingLine';
import { DRIVING_LINE } from '../game/tuning';

/**
 * 地上的行车线:一节节的虚线铺在走线上,颜色告诉玩家前面要不要刹车。
 *
 * 整圈只建一次网格,每一节带着自己的弧长和「到这儿最快能开多少」;车开到哪、多快,
 * 是两个 uniform。所以每帧只写几个数,不碰顶点。
 *
 * 颜色按**现在的车速原样开过去**算:照这个速度到那儿会超,就是红的。踩下刹车,车速掉到
 * 该有的数,前面的红就自己退掉 —— 不用猜刹多重。
 */
export class DrivingLine {
  readonly mesh: Mesh;
  private readonly uniforms = {
    uLineArc: { value: 0 },
    uLineSpeed: { value: 0 },
    uLineLength: { value: 1 },
  };

  constructor(course: Course) {
    const { samples, spacing } = course.layout;
    const count = samples.length;
    const line = racingLine(course.layout);
    const limits = speedProfile(course.layout, DRIVING_LINE.pace);
    const length = count * spacing;
    this.uniforms.uLineLength.value = length;

    const dashes = Math.floor(length / DRIVING_LINE.pitch);
    const pitch = length / dashes;
    const steps = DRIVING_LINE.steps;
    const position = new Float32Array(dashes * (steps + 1) * 2 * 3);
    const info = new Float32Array(dashes * (steps + 1) * 2 * 2);
    const index = new Uint32Array(dashes * steps * 6);
    const hit = createGroundHit();
    const at = (a: Float32Array, i: number): number => a[((i % count) + count) % count] ?? 0;

    /** 走线在弧长 `s` 处的点(世界 x、z)。 */
    const point = (s: number): [number, number] => {
      const row = Math.floor(s / spacing);
      const t = s / spacing - row;
      const a = samples[((row % count) + count) % count];
      const b = samples[(((row + 1) % count) + count) % count];
      if (a === undefined || b === undefined) {
        return [0, 0];
      }
      const oa = at(line.offset, row);
      const ob = at(line.offset, row + 1);
      return [
        (a.x + a.tangentZ * oa) * (1 - t) + (b.x + b.tangentZ * ob) * t,
        (a.z - a.tangentX * oa) * (1 - t) + (b.z - b.tangentX * ob) * t,
      ];
    };

    let v = 0;
    let q = 0;
    for (let d = 0; d < dashes; d++) {
      const first = v;
      for (let k = 0; k <= steps; k++) {
        const s = d * pitch + (k / steps) * DRIVING_LINE.dash;
        const [x, z] = point(s);
        const [bx, bz] = point(s - 0.5);
        const [ax, az] = point(s + 0.5);
        const dl = Math.hypot(ax - bx, az - bz) || 1;
        const nx = ((az - bz) / dl) * DRIVING_LINE.width * 0.5;
        const nz = (-(ax - bx) / dl) * DRIVING_LINE.width * 0.5;
        for (const side of [-1, 1]) {
          const px = x + nx * side;
          const pz = z + nz * side;
          course.sample(px, pz, hit);
          position.set([px, hit.height + DRIVING_LINE.lift, pz], v * 3);
          info.set([s, at(limits, Math.floor(s / spacing))], v * 2);
          v++;
        }
      }
      for (let k = 0; k < steps; k++) {
        const o = first + k * 2;
        index.set([o, o + 2, o + 1, o + 1, o + 2, o + 3], q);
        q += 6;
      }
    }

    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(position, 3));
    geometry.setAttribute('lineInfo', new BufferAttribute(info, 2));
    geometry.setIndex(new BufferAttribute(index, 1));

    const material = new MeshBasicMaterial({
      transparent: true,
      depthWrite: false,
      // 贴着路面,远处深度精度不够会闪。
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec2 lineInfo;\nvarying vec2 vLine;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLine = lineInfo;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec2 vLine;\nuniform float uLineArc;\nuniform float uLineSpeed;\nuniform float uLineLength;',
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
{
  float ahead = mod(vLine.x - uLineArc, uLineLength);
  float near = smoothstep(${DRIVING_LINE.nearFrom.toFixed(1)}, ${DRIVING_LINE.nearTo.toFixed(1)}, ahead);
  float far = 1.0 - smoothstep(${DRIVING_LINE.farFrom.toFixed(1)}, ${DRIVING_LINE.farTo.toFixed(1)}, ahead);
  float over = uLineSpeed / max(vLine.y, 0.1);
  vec3 go = vec3(${DRIVING_LINE.go.join(', ')});
  vec3 lift = vec3(${DRIVING_LINE.coast.join(', ')});
  vec3 brake = vec3(${DRIVING_LINE.brake.join(', ')});
  diffuseColor.rgb = mix(mix(go, lift, smoothstep(${DRIVING_LINE.liftFrom}, ${DRIVING_LINE.liftTo}, over)), brake,
    smoothstep(${DRIVING_LINE.brakeFrom}, ${DRIVING_LINE.brakeTo}, over));
  diffuseColor.a = near * far * ${DRIVING_LINE.alpha.toFixed(2)};
  if (diffuseColor.a < 0.01) discard;
}`,
        );
    };
    material.customProgramCacheKey = () => 'driftline-driving-line';
    this.mesh = new Mesh(geometry, material);
    this.mesh.name = 'driving-line';
    // 在路面之后画;自己不写深度,车身照样挡得住它。
    this.mesh.renderOrder = 1;
  }

  /** `grip` = 这台车现在的抓地比例:胎磨了、路湿了,该刹的地方跟着提前。 */
  update(arc: number, speed: number, grip: number): void {
    this.uniforms.uLineArc.value = arc;
    this.uniforms.uLineSpeed.value = speed / Math.sqrt(Math.max(grip, 0.1));
  }
}
