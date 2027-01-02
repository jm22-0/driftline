import type { MeshStandardMaterial } from 'three';

/**
 * 预制混凝土板:看台的山墙和背面有几百平方米,一个颜色刷到底,镜头一拉近就是一块空白灰板。
 * 真的是一块块吊上去的,板缝发黑,每块深浅不一,雨水从缝里往下淌出污渍。只管立着的面。
 */
export function precast(material: MeshStandardMaterial): MeshStandardMaterial {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSlabAt;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSlabAt = ( modelMatrix * vec4( position, 1.0 ) ).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
varying vec3 vSlabAt;
float slabHash( vec2 p ) { return fract( sin( dot( floor( p ), vec2( 41.3, 289.1 ) ) ) * 43758.5453 ); }
float slabNoise( vec2 p ) {
  vec2 f = fract( p );
  f *= f * ( 3.0 - 2.0 * f );
  return mix( mix( slabHash( p ), slabHash( p + vec2( 1.0, 0.0 ) ), f.x ), mix( slabHash( p + vec2( 0.0, 1.0 ) ), slabHash( p + 1.0 ), f.x ), f.y );
}`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
{
  vec3 face = normalize( cross( dFdx( vSlabAt ), dFdy( vSlabAt ) ) );
  float upright = 1.0 - smoothstep( 0.4, 0.7, abs( face.y ) );
  vec2 along = normalize( vec2( - face.z, face.x ) + vec2( 1e-5, 0.0 ) );
  // 弯着的墙朝向一直在变,取八个方向里最近的一个,板缝才是竖直的。
  float turn = floor( atan( along.y, along.x ) * 1.2732395 + 0.5 ) * 0.7853982;
  vec2 at = vec2( dot( vSlabAt.xz, vec2( cos( turn ), sin( turn ) ) ), vSlabAt.y );
  vec2 slab = at / vec2( 3.0, 1.5 );
  vec2 edge = abs( fract( slab ) - 0.5 ) * vec2( 3.0, 1.5 );
  vec2 wide = fwidth( at ) + 1e-4;
  // 远到一条缝不足一像素时,按它占的面积变淡。
  float joint = max(
    ( 1.0 - smoothstep( 0.012, 0.012 + wide.x, 1.5 - edge.x ) ) * min( 1.0, 0.024 / wide.x + 0.25 ),
    ( 1.0 - smoothstep( 0.012, 0.012 + wide.y, 0.75 - edge.y ) ) * min( 1.0, 0.024 / wide.y + 0.25 ) );
  float below = fract( - slab.y );
  float streak = smoothstep( 0.45, 0.85, slabNoise( vec2( at.x * 5.0, at.y * 0.35 ) ) ) * ( 1.0 - below * 0.7 );
  float mottle = slabNoise( at * 1.3 ) * 0.6 + slabNoise( at * 6.0 ) * 0.4;
  float shade = ( 0.86 + 0.22 * slabHash( slab ) ) * ( 0.88 + 0.22 * mottle ) * ( 1.0 - 0.3 * streak ) * ( 1.0 - 0.6 * joint );
  diffuseColor.rgb *= mix( 1.0, shade, upright ) * mix( vec3( 1.0 ), vec3( 1.0, 0.985, 0.95 ), upright * streak );
}`,
      );
  };
  material.customProgramCacheKey = () => 'driftline-precast';
  return material;
}
