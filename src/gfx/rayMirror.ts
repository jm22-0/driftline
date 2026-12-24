import {
  BufferGeometry,
  DataTexture,
  type DirectionalLight,
  FloatType,
  type Group,
  type Material,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NearestFilter,
  type Object3D,
  type Quaternion,
  RGBAFormat,
  type Texture,
  Vector3,
} from 'three';
import type { Color } from 'three';
import { CAR, NIGHT, RAYS } from '../game/tuning';
import type { DamageZones } from '../game/condition';
import { CAR_COLORS } from './carBody';
import type { CarPart } from './carParts';
import { Part } from './carShell';
import type { CarStyle } from './carStyles';
import { KIND_RIM, KIND_SCUFF, KIND_TIRE, bendProxy, carProxy, copyForest, sharedCorners } from './rayProxy';
import { type Forest, RayData, type Triangles } from './rayTree';

/*
 * 反射光追:车漆、车窗和路面上,每个像素沿反射方向真的射一条光线出去,看打中了哪辆车、哪段护墙。
 *
 * 浏览器不开放显卡的光追单元,所以树的遍历在片元着色器里自己走。能实时的前提是三条:
 *  - 只追反射,只追一次;打中的东西再反射什么,查环境贴图。
 *  - 场景是替身:每种车型减到几千个面,护墙只有朝赛道那一面。树、看台、天空不进树,
 *    没打中就用原来的倒影贴图(`carReflections.ts`)。
 *  - 护墙的颜色不自己算,拿打中的那一点去查倒影贴图,广告牌和灯光就都对。
 */

const CARS = 8;
const SLOTS = CARS + RAYS.loose;
const WIDTH = 512;

const f = (v: number): string => v.toFixed(4);
const rgb = (c: Color): string => `vec3( ${f(c.r)}, ${f(c.g)}, ${f(c.b)} )`;

const DECLARE = /* glsl */ `
#define RAYS_HERE
uniform highp sampler2D rayTree;
uniform samplerCube rayProbe;
uniform vec4 rayProbeAt;
// (开着没有, 护墙的树从哪到哪, 几辆车)
uniform vec4 rayState;
// 每辆车四格:(原点, 树的起点)、(左, 树的终点)、(前, 尾灯亮度)、(车漆颜色, 大灯亮度;负的是掉在地上的零件)
uniform vec4 rayCars[ ${SLOTS * 4} ];
uniform mat4 rayShadow;
uniform float rayWet;
`;

const TRACE = /* glsl */ `
float rayGrid( vec2 p ) {
  vec2 i = floor( p );
  vec2 w = fract( p );
  w = w * w * ( 3.0 - 2.0 * w );
  vec4 h = fract( sin( vec4( dot( i, vec2( 12.99, 78.23 ) ), dot( i + vec2( 1.0, 0.0 ), vec2( 12.99, 78.23 ) ), dot( i + vec2( 0.0, 1.0 ), vec2( 12.99, 78.23 ) ), dot( i + 1.0, vec2( 12.99, 78.23 ) ) ) ) * 4375.85 );
  return mix( mix( h.x, h.y, w.x ), mix( h.z, h.w, w.x ), w.y );
}
vec4 rayTexel( int i ) { return texelFetch( rayTree, ivec2( i % ${WIDTH}, i / ${WIDTH} ), 0 ); }
vec3 rayNormal( float code ) {
  float rest = mod( code, 1048576.0 );
  vec2 e = vec2( floor( rest / 1024.0 ), mod( rest, 1024.0 ) ) / 1023.0 * 2.0 - 1.0;
  vec3 n = vec3( e, 1.0 - abs( e.x ) - abs( e.y ) );
  if ( n.z < 0.0 ) n.xy = ( 1.0 - abs( n.yx ) ) * vec2( n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0 );
  return normalize( n );
}
// 走一棵树。打中比 far 更近的就改 far,并给出法线和材质号。
bool rayWalk( int node, int end, vec3 from, vec3 dir, inout float far, out vec4 found ) {
  vec3 inv = 1.0 / dir;
  bool hit = false;
  vec3 where = vec3( 0.0 );
  for ( int i = 0; i < ${RAYS.steps}; i ++ ) {
    if ( node >= end ) break;
    vec4 lo = rayTexel( node );
    vec4 hi = rayTexel( node + 1 );
    vec3 a = ( lo.xyz - from ) * inv;
    vec3 b = ( hi.xyz - from ) * inv;
    vec3 n = min( a, b );
    vec3 m = max( a, b );
    float enter = max( max( n.x, n.y ), max( n.z, 0.0 ) );
    float leave = min( min( m.x, m.y ), min( m.z, far ) );
    if ( enter > leave ) { node = int( hi.w ); continue; }
    node += 2;
    if ( lo.w < 0.0 ) continue;
    int code = int( lo.w );
    for ( int k = 0; k < ( code & 7 ); k ++ ) {
      int at = ( code >> 3 ) + k * 3;
      vec3 p = rayTexel( at ).xyz;
      vec3 e = rayTexel( at + 1 ).xyz - p;
      vec3 g = rayTexel( at + 2 ).xyz - p;
      vec3 h = cross( dir, g );
      float det = dot( e, h );
      if ( abs( det ) < 1e-9 ) continue;
      vec3 s = ( from - p ) / det;
      float u = dot( s, h );
      vec3 q = cross( s, e );
      float v = dot( dir, q );
      float t = dot( g, q );
      if ( u < 0.0 || v < 0.0 || u + v > 1.0 || t < 1e-3 || t > far ) continue;
      far = t;
      where = vec3( u, v, float( at ) );
      hit = true;
    }
  }
  if ( ! hit ) return false;
  int at = int( where.z );
  float code = rayTexel( at ).w;
  found.xyz = normalize( rayNormal( code ) * ( 1.0 - where.x - where.y ) + rayNormal( rayTexel( at + 1 ).w ) * where.x + rayNormal( rayTexel( at + 2 ).w ) * where.y );
  found.w = floor( code / 1048576.0 );
  return true;
}
vec3 raySky( vec3 dir, float rough ) {
  #if defined( USE_ENVMAP ) && defined( ENVMAP_TYPE_CUBE_UV )
    return textureCubeUV( envMap, envMapRotation * dir, rough ).rgb * envMapIntensity;
  #else
    return vec3( 0.1 );
  #endif
}
// 倒影里的那辆车长什么样。
vec3 rayShade( int car, vec3 at, vec3 n, vec3 dir, int kind ) {
  vec4 livery = rayCars[ car * 4 + 3 ];
  vec3 base = ${rgb(CAR_COLORS.trim)};
  vec3 glow = vec3( 0.0 );
  float gloss = 0.25;
  if ( kind == ${Part.Paint} ) { base = livery.rgb; gloss = 1.0; }
  else if ( kind == ${Part.Glass} ) { base = ${rgb(CAR_COLORS.glass)} * 0.5; gloss = 1.0; }
  else if ( kind == ${Part.TailLamp} || kind == ${Part.TailLampRight} ) glow = ${rgb(CAR_COLORS.tailLamp)} * rayCars[ car * 4 + 2 ].w;
  else if ( kind == ${Part.Drl} || kind == ${Part.Lamp} ) glow = ${rgb(CAR_COLORS.daytimeLight)} * max( livery.w, 0.0 );
  else if ( kind == ${KIND_TIRE} ) { base = ${rgb(CAR_COLORS.tire)}; gloss = 0.0; }
  else if ( kind == ${KIND_RIM} ) { base = vec3( 0.07 ); gloss = 0.5; }
  else if ( kind == ${KIND_SCUFF} ) { base = mix( livery.rgb, vec3( 0.16 ), 0.65 ); gloss = 0.15; }
  if ( dot( n, dir ) > 0.0 ) n = -n;
  vec3 light = raySky( n, 1.0 );
  float open = 1.0;
  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
    open = getShadow( directionalShadowMap[ 0 ], directionalLightShadows[ 0 ].shadowMapSize, directionalLightShadows[ 0 ].shadowIntensity, directionalLightShadows[ 0 ].shadowBias, directionalLightShadows[ 0 ].shadowRadius, rayShadow * vec4( at + n * 0.05, 1.0 ) );
  #endif
  #if NUM_DIR_LIGHTS > 0
    light += directionalLights[ 0 ].color * max( dot( n, directionalLights[ 0 ].direction * mat3( viewMatrix ) ), 0.0 ) * open * RECIPROCAL_PI;
  #endif
  if ( nightOn > 0.0 ) {
    vec4 flood = texture2D( nightMap, ( at.xz - nightArea.xy ) * nightArea.zw );
    vec3 lamp = normalize( vec3( flood.r * 2.0 - 1.0, max( flood.g, 0.08 ), flood.b * 2.0 - 1.0 ) );
    light += vec3( ${NIGHT.floodColor.map(f).join(', ')} ) * flood.a * flood.a * ${f(NIGHT.floodPeak)} * max( dot( n, lamp ), 0.0 ) * mix( ${f(NIGHT.shadowFill)}, 1.0, open ) * RECIPROCAL_PI;
  }
  float graze = 1.0 - max( dot( n, - dir ), 0.0 );
  float mirror = gloss * ( 0.04 + 0.96 * graze * graze * graze * graze * graze );
  return mix( base * light, raySky( reflect( dir, n ), 0.15 ), mirror ) + glow;
}
// 世界坐标里的一条反射光线。a 是打中了没有(0 或 1),range 是多远。
vec4 rayTrace( vec3 from, vec3 dir, bool walls, out float range ) {
  range = ${f(RAYS.reach)};
  // 分量正好是零的方向,除法会出无穷大乘零。
  dir += vec3( equal( dir, vec3( 0.0 ) ) ) * 1e-5;
  int car = -1;
  vec4 found;
  vec4 best = vec4( 0.0 );
  for ( int i = 0; i < int( rayState.w ); i ++ ) {
    vec4 origin = rayCars[ i * 4 ];
    if ( origin.w < 0.0 ) continue;
    vec3 to = origin.xyz - from;
    // 先拿一个球挡掉绝大多数。
    float along = dot( to, dir );
    float off = dot( to, to ) - along * along;
    if ( off > 6.0 || along < -2.5 || along - 2.5 > range ) continue;
    vec3 side = rayCars[ i * 4 + 1 ].xyz;
    vec3 ahead = rayCars[ i * 4 + 2 ].xyz;
    mat3 turn = mat3( side, cross( ahead, side ), ahead );
    vec3 local = - to * turn;
    // 自己不照自己:替身比真车壳粗,贴着表面出发会打中自己。
    if ( rayCars[ i * 4 + 3 ].w >= 0.0 && abs( local.x ) < ${f(CAR.bodyWidth / 2 + 0.16)} && abs( local.z ) < ${f(CAR.bodyLength / 2 + 0.06)} && local.y > -0.3 && local.y < 1.0 ) continue;
    if ( rayWalk( int( origin.w ), int( rayCars[ i * 4 + 1 ].w ), local, dir * turn, range, found ) ) {
      car = i;
      best = vec4( turn * found.xyz, found.w );
    }
  }
  if ( walls && rayWalk( int( rayState.y ), int( rayState.z ), from, dir, range, found ) ) {
    return vec4( texture( rayProbe, from + dir * range - rayProbeAt.xyz ).rgb, 1.0 );
  }
  if ( car < 0 ) return vec4( 0.0 );
  return vec4( rayShade( car, from + dir * range, best.xyz, dir, int( best.w ) ), 1.0 );
}
`;

const APPLY = /* glsl */ `
#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
if ( rayState.x > 0.0 ) {
  vec3 rayAt = cameraPosition - vViewPosition * mat3( viewMatrix );
  float rayRange;
  #ifdef USE_CLEARCOAT
    vec3 rayDir = normalize( reflect( - geometryViewDir, geometryClearcoatNormal ) * mat3( viewMatrix ) );
    // 弯的漆面把一大片景物压进几个像素,一条光线会出锯齿:在一个像素里错开射两条。
    vec3 raySpread = clamp( dFdx( rayDir ), -0.08, 0.08 ) * 0.25 + clamp( dFdy( rayDir ), -0.08, 0.08 ) * 0.25;
    vec4 traced = 0.5 * ( rayTrace( rayAt, normalize( rayDir + raySpread ), true, rayRange ) + rayTrace( rayAt, normalize( rayDir - raySpread ), true, rayRange ) );
    if ( traced.a > 0.0 ) traced.rgb /= traced.a;
    clearcoatRadiance = mix( clearcoatRadiance, traced.rgb, traced.a );
    // 清漆底下的金属漆粗一些,只跟着暗下去一部分。
    radiance = mix( radiance, traced.rgb, traced.a * ${f(RAYS.baseShare)} );
  #else
    float rayFace = dot( geometryNormal, geometryViewDir );
    if ( rayWet > 0.0 && vViewPosition.z < ${f(RAYS.roadRange * 2)} ) {
      // 潮湿的路面盖着一层水膜,低洼处厚、凸起处露出石子。水膜是平的,所以倒影比沥青自己的清楚得多。
      float patchy = rayGrid( rayAt.xz * 0.35 ) * 0.65 + rayGrid( rayAt.xz * 1.7 ) * 0.35;
      float film = smoothstep( 0.75 - rayWet * 0.6, 1.0 - rayWet * 0.45, patchy );
      vec3 rayDir = normalize( reflect( - geometryViewDir, normalize( mix( nonPerturbedNormal, geometryNormal, ${f(RAYS.filmGrain)} ) + rainRipple ) ) * mat3( viewMatrix ) );
      rayDir.y = abs( rayDir.y );
      vec4 traced = rayTrace( rayAt + vec3( 0.0, 0.01, 0.0 ), rayDir, true, rayRange );
      if ( traced.a < 1.0 ) {
        // 水面的细波把灯上下拉长,横着几乎不动:沿俯仰方向取几次平均。
        vec3 smear = vec3( 0.0 );
        // 每个像素错开一点,几个取样点才连成一条光带;跟着路面走,不会闪。
        float shift = fract( sin( dot( floor( rayAt.xz * 90.0 ), vec2( 12.99, 78.23 ) ) ) * 4375.85 ) - 0.5;
        for ( int i = -3; i <= 3; i ++ ) smear += min( texture( rayProbe, rayDir + vec3( 0.0, ( float( i ) + shift ) * ${f(RAYS.filmSmear)}, 0.0 ) ).rgb, vec3( ${f(RAYS.filmPeak)} ) );
        traced.rgb = smear / 7.0;
      }
      float graze = 1.0 - saturate( rayFace );
      reflectedLight.indirectSpecular += traced.rgb * film * ( 0.02 + 0.98 * graze * graze * graze * graze * graze ) * ${f(RAYS.filmShare)};
    } else
    // 干沥青正对着看几乎不反光,不值得追。
    if ( ( material.roughness < 0.75 || rayFace < 0.3 ) && vViewPosition.z < ${f(RAYS.roadRange)} ) {
      // 路面的颗粒把倒影抖碎,但不能抖成一片雪花。
      vec3 rayDir = normalize( reflect( - geometryViewDir, normalize( mix( nonPerturbedNormal, geometryNormal, ${f(RAYS.roadGrain)} ) ) ) * mat3( viewMatrix ) );
      vec4 traced = rayTrace( rayAt + vec3( 0.0, 0.01, 0.0 ), rayDir, material.roughness < 0.75, rayRange );
      // 越糙、离得越远越糊,糊到最后就是没有。
      float keep = traced.a * exp( - rayRange * material.roughness * material.roughness * ${f(RAYS.roadBlur)} );
      radiance = mix( radiance, traced.rgb, keep );
    }
  #endif
}
#endif
`;

/** 护墙朝赛道的那几面(顶面算,背面不算)。没有索引,每三个顶点一个三角形。 */
function wallTriangles(walls: BufferGeometry | null): Triangles {
  const out: Triangles = { corners: [], kinds: [] };
  if (walls === null) return out;
  const position = walls.getAttribute('position');
  const normal = walls.getAttribute('normal');
  const index = walls.getIndex();
  const count = index?.count ?? position.count;
  for (let i = 0; i < count; i++) {
    const v = index === null ? i : index.getX(i);
    out.corners.push(position.getX(v), position.getY(v), position.getZ(v), normal.getX(v), normal.getY(v), normal.getZ(v));
    if (i % 3 === 0) out.kinds.push(0);
  }
  return out;
}

export interface RayCar {
  readonly style: CarStyle;
  readonly color: Color;
  readonly group: Group;
  /** 建的时候必须还没撞过。 */
  readonly parts: readonly CarPart[];
}

interface Slot {
  /** 同车型共用的,没撞过的样子。 */
  readonly rest: Forest;
  /** 贴图里给这辆车留的地方,撞了才用。 */
  readonly room: number;
  readonly same: () => Uint32Array;
  own: Forest | null;
  shown: Forest;
}

const axis = new Vector3();
const offset = new Vector3();

export class RayMirror {
  private readonly tree: DataTexture;
  private readonly data: Float32Array;
  private readonly forests: Slot[] = [];
  /** 每个零件是哪辆车的第几棵树。 */
  private readonly owners = new Map<CarPart, readonly [car: number, tree: number]>();
  private uploaded = false;
  private readonly state = new Float32Array(4);
  private readonly probeAt = new Float32Array(4);
  private readonly slots = new Float32Array(SLOTS * 16);
  private readonly shadow = new Float32Array(16);
  private readonly wet = { value: 0 };
  private readonly probe: { value: Texture | null } = { value: null };

  constructor(private readonly cars: readonly RayCar[], walls: BufferGeometry | null, roads: readonly Object3D[]) {
    const data = new RayData();
    const known = new Map<CarStyle, { rest: Forest; same: () => Uint32Array }>();
    const models = cars.slice(0, CARS).map(({ style, parts }) => {
      let model = known.get(style);
      if (model === undefined) {
        const rest = data.plant(carProxy(style, parts).trees);
        let same: Uint32Array | null = null;
        // 只有真撞了才用得上。
        model = { rest, same: () => (same ??= sharedCorners(this.data, rest)) };
        known.set(style, model);
      }
      return model;
    });
    const wall = data.add(wallTriangles(walls));
    // 每辆车的那一块从整行开始,上传时才能按行传。
    let row = Math.ceil(data.texels.length / 4 / WIDTH);
    models.forEach(({ rest, same }, i) => {
      const { color, parts } = cars[i] as RayCar;
      this.forests.push({ rest, same, room: row * WIDTH, own: null, shown: rest });
      row += Math.ceil(((rest.roots.at(-1) as number) - (rest.cuts[0] as number)) / WIDTH);
      this.slots.set([color.r, color.g, color.b, 0], i * 16 + 12);
      parts.forEach((part, k) => this.owners.set(part, [i, k + 1]));
    });
    this.state.set([0, wall[0], wall[1], this.forests.length]);
    this.data = new Float32Array(WIDTH * row * 4);
    this.data.set(data.texels);
    this.tree = new DataTexture(this.data, WIDTH, row, RGBAFormat, FloatType);
    this.tree.onUpdate = () => (this.uploaded = true);
    this.tree.minFilter = NearestFilter;
    this.tree.magFilter = NearestFilter;
    this.tree.needsUpdate = true;

    const seen = new Set<Material>();
    const take = (root: Object3D, wants: (m: MeshStandardMaterial) => boolean): void => {
      root.traverse((child) => {
        if (!(child instanceof Mesh)) return;
        for (const m of [child.material].flat() as Material[]) {
          if (!(m instanceof MeshStandardMaterial) || seen.has(m) || !wants(m)) continue;
          seen.add(m);
          this.attach(m);
        }
      });
    };
    for (const { group } of cars) take(group, (m) => m instanceof MeshPhysicalMaterial && m.clearcoat > 0);
    for (const road of roads) take(road, () => true);
    // 换赛道时材质会被释放,这张图跟着走。
    [...seen][0]?.addEventListener('dispose', () => this.tree.dispose());
  }

  /** 接在材质已有的着色器改动后面。要在第一次画之前调。 */
  private attach(material: MeshStandardMaterial): void {
    const before = material.onBeforeCompile;
    const key = material.customProgramCacheKey;
    const base = key.call(material);
    material.onBeforeCompile = (shader, renderer) => {
      before.call(material, shader, renderer);
      Object.assign(shader.uniforms, {
        rayTree: { value: this.tree },
        rayProbe: this.probe,
        rayProbeAt: { value: this.probeAt },
        rayState: { value: this.state },
        rayCars: { value: this.slots },
        rayShadow: { value: this.shadow },
        rayWet: this.wet,
      });
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${DECLARE}`)
        .replace('#include <shadowmap_pars_fragment>', `#include <shadowmap_pars_fragment>\n${TRACE}`)
        .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>\n${APPLY}`);
    };
    material.customProgramCacheKey = () => `${base}-rays`;
  }

  get on(): boolean {
    return this.state[0] === 1;
  }

  set on(value: boolean) {
    this.state[0] = value ? 1 : 0;
  }

  /** 路面有多湿,0..1。 */
  setWet(damp: number): void {
    this.wet.value = damp;
  }

  /** 倒影贴图拍好了,在哪拍的。拍的过程中要传 null:一张图不能边画边读。 */
  setProbe(cube: Texture | null, at: Vector3 | null): void {
    this.probe.value = cube;
    at?.toArray(this.probeAt);
  }

  /** 每帧摆好第 `i` 辆车。灯的亮度和画面里那辆车一致。 */
  place(i: number, position: Vector3, orientation: Quaternion, tail: number, head: number): void {
    const slot = this.forests[i];
    const car = this.cars[i];
    if (slot === undefined || car === undefined) return;
    const o = i * 16;
    position.toArray(this.slots, o);
    this.slots[o + 3] = car.group.visible ? (slot.shown.roots[0] as number) : -1;
    axis.set(1, 0, 0).applyQuaternion(orientation).toArray(this.slots, o + 4);
    this.slots[o + 7] = slot.shown.roots.at(-1) as number;
    axis.set(0, 0, 1).applyQuaternion(orientation).toArray(this.slots, o + 8);
    this.slots[o + 11] = tail;
    this.slots[o + 15] = head;
  }

  /** 第 `i` 辆车的钣金变了,倒影里的那辆跟着弯。零件要先摆好(`Craft.setDamage` 之后调)。 */
  bend(i: number, zones: DamageZones, spots: DamageZones): void {
    const slot = this.forests[i];
    const car = this.cars[i];
    if (slot === undefined || car === undefined) return;
    if (zones.front + zones.rear + zones.left + zones.right === 0) {
      slot.shown = slot.rest;
      return;
    }
    slot.own ??= copyForest(this.data, slot.rest, slot.room);
    slot.shown = slot.own;
    bendProxy(this.data, slot.rest, slot.own, slot.same(), zones, spots, car.parts);
    const rows = Math.ceil(((slot.own.roots.at(-1) as number) - slot.room) / WIDTH);
    // 第一次整张上传;之后只传这辆车的几行,三维库的分段上传一次只认一行。
    if (this.uploaded) for (let r = 0; r < rows; r++) this.tree.addUpdateRange((slot.room + r * WIDTH) * 4, WIDTH * 4);
    this.tree.needsUpdate = true;
  }

  /** 地上的零件从头摆:先 `clearLoose()`,再一块块 `addLoose()`,放满了返回 false。 */
  clearLoose(): void {
    this.state[3] = this.forests.length;
  }

  addLoose(part: CarPart, position: Vector3, orientation: Quaternion): boolean {
    const owner = this.owners.get(part);
    const i = this.state[3] as number;
    if (owner === undefined) return true;
    if (i >= this.forests.length + RAYS.loose) return false;
    const [car, tree] = owner;
    const { rest } = this.forests[car] as Slot;
    const o = i * 16;
    // 替身是车身坐标,零件自己的位置是它的中心。
    offset.copy(part.centre).applyQuaternion(orientation);
    axis.copy(position).sub(offset).toArray(this.slots, o);
    this.slots[o + 3] = rest.roots[tree] as number;
    axis.set(1, 0, 0).applyQuaternion(orientation).toArray(this.slots, o + 4);
    this.slots[o + 7] = rest.roots[tree + 1] as number;
    axis.set(0, 0, 1).applyQuaternion(orientation).toArray(this.slots, o + 8);
    this.slots[o + 11] = 0;
    this.slots.copyWithin(o + 12, car * 16 + 12, car * 16 + 15);
    this.slots[o + 15] = -1;
    this.state[3] = i + 1;
    return true;
  }

  /** 倒影里的车也要知道自己在不在影子里。阴影相机挪完之后调。 */
  followShadow(light: DirectionalLight): void {
    light.updateMatrixWorld();
    light.shadow.updateMatrices(light);
    light.shadow.matrix.toArray(this.shadow);
  }
}
