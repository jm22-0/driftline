import { ShaderChunk } from 'three';
import { SKY } from '../game/tuning';

/*
 * GT7 的色调映射:Polyphony Digital 在 SIGGRAPH 2025「Driving Toward Reality: Physically Based Tone
 * Mapping and Perceptual Fidelity in Gran Turismo 7」里公开的曲线,MIT 许可,SDR 那组参数。
 * GLSL 取自 github.com/mmarklar/gt7-tonemapper(MIT License, Copyright (c) 2026 mmarklar)。
 *
 * 原来用 ACES:暗部压得死、亮的颜色又艳又偏色,红的发橙、蓝的发紫 —— 游戏画面一眼认得出,多半是它。
 * 这一条中段接近直线,亮到头的颜色顺着自己的色相淡到白,照片就是这样。
 */
const GT7_GLSL = /* glsl */ `
const float GT7_REFERENCE_LUMINANCE = 100.0;
const float GT7_PQ_N = 2610.0 / 16384.0;
const float GT7_PQ_M = 2523.0 / 32.0;
const float GT7_PQ_C1 = 3424.0 / 4096.0;
const float GT7_PQ_C2 = 2413.0 / 128.0;
const float GT7_PQ_C3 = 2392.0 / 128.0;

vec3 linearSRGBToRec2020( vec3 c ) {
  return vec3(
    0.6274040 * c.r + 0.3292820 * c.g + 0.0433136 * c.b,
    0.0690970 * c.r + 0.9195400 * c.g + 0.0113612 * c.b,
    0.0163916 * c.r + 0.0880132 * c.g + 0.8955952 * c.b
  );
}

vec3 rec2020ToLinearSRGB( vec3 c ) {
  return vec3(
     1.6604910 * c.r - 0.5876411 * c.g - 0.0728499 * c.b,
    -0.1245505 * c.r + 1.1328999 * c.g - 0.0083494 * c.b,
    -0.0181508 * c.r - 0.1005789 * c.g + 1.1187297 * c.b
  );
}

vec3 pqEncode( vec3 luminance ) {
  vec3 p = pow( max( luminance / 10000.0, 0.0 ), vec3( GT7_PQ_N ) );
  return pow( ( GT7_PQ_C1 + GT7_PQ_C2 * p ) / ( 1.0 + GT7_PQ_C3 * p ), vec3( GT7_PQ_M ) );
}

vec3 pqDecode( vec3 signal ) {
  vec3 p = pow( clamp( signal, 0.0, 1.0 ), vec3( 1.0 / GT7_PQ_M ) );
  return 10000.0 * pow( max( p - GT7_PQ_C1, 0.0 ) / ( GT7_PQ_C2 - GT7_PQ_C3 * p ), vec3( 1.0 / GT7_PQ_N ) );
}

vec3 rec2020ToICtCp( vec3 physicalRgb ) {
  vec3 lms = vec3(
    ( 1688.0 * physicalRgb.r + 2146.0 * physicalRgb.g + 262.0 * physicalRgb.b ) / 4096.0,
    ( 683.0 * physicalRgb.r + 2951.0 * physicalRgb.g + 462.0 * physicalRgb.b ) / 4096.0,
    ( 99.0 * physicalRgb.r + 309.0 * physicalRgb.g + 3688.0 * physicalRgb.b ) / 4096.0
  );
  lms = pqEncode( lms );
  return vec3(
    0.5 * ( lms.r + lms.g ),
    ( 6610.0 * lms.r - 13613.0 * lms.g + 7003.0 * lms.b ) / 4096.0,
    ( 17933.0 * lms.r - 17390.0 * lms.g - 543.0 * lms.b ) / 4096.0
  );
}

vec3 iCtCpToRec2020( vec3 ictcp ) {
  vec3 lms = pqDecode( vec3(
    ictcp.r + 0.00860904 * ictcp.g + 0.11103000 * ictcp.b,
    ictcp.r - 0.00860904 * ictcp.g - 0.11103000 * ictcp.b,
    ictcp.r + 0.56003100 * ictcp.g - 0.32062700 * ictcp.b
  ) );
  return max( vec3( 0.0 ), vec3(
     3.4366100 * lms.r - 2.5064500 * lms.g + 0.0698454 * lms.b,
    -0.7913300 * lms.r + 1.9836000 * lms.g - 0.1922710 * lms.b,
    -0.0259499 * lms.r - 0.0989137 * lms.g + 1.1248600 * lms.b
  ) );
}

float gt7Curve( float x, float peakIntensity ) {
  if ( x < 0.0 ) return 0.0;

  const float alpha = 0.25;
  const float grayPoint = 0.538;
  const float linearSection = 0.444;
  const float toeStrength = 1.280;
  float k = ( linearSection - 1.0 ) / ( alpha - 1.0 );
  float ka = peakIntensity * ( linearSection + k );
  float kb = -peakIntensity * k * exp( linearSection / k );
  float kc = -1.0 / ( k * peakIntensity );
  float linearWeight = smoothstep( 0.0, grayPoint, x );
  float toe = grayPoint * pow( x / grayPoint, toeStrength );

  return x < linearSection * peakIntensity
    ? mix( toe, x, linearWeight )
    : ka + kb * exp( x * kc );
}

vec3 gt7ToneMap( vec3 color ) {
  float peak = 250.0 / GT7_REFERENCE_LUMINANCE;
  vec3 sourceIctcp = rec2020ToICtCp( color * GT7_REFERENCE_LUMINANCE );
  vec3 skewed = vec3(
    gt7Curve( color.r, peak ),
    gt7Curve( color.g, peak ),
    gt7Curve( color.b, peak )
  );
  vec3 skewedIctcp = rec2020ToICtCp( skewed * GT7_REFERENCE_LUMINANCE );
  float targetI = rec2020ToICtCp( vec3( 250.0 ) ).r;
  float chromaScale = 1.0 - smoothstep( 0.98, 1.16, sourceIctcp.r / targetI );
  vec3 gamutMapped = iCtCpToRec2020( vec3(
    skewedIctcp.r,
    sourceIctcp.g * chromaScale,
    sourceIctcp.b * chromaScale
  ) ) / GT7_REFERENCE_LUMINANCE;

  return 0.4 * min( mix( skewed, gamutMapped, 0.6 ), vec3( peak ) );
}

vec3 CustomToneMapping(vec3 color) {
  vec3 wide = linearSRGBToRec2020(max(color * toneMappingExposure * ${SKY.toneGain.toFixed(3)}, 0.0));
  return clamp(rec2020ToLinearSRGB(gt7ToneMap(wide)), 0.0, 1.0);
}`;

const STUB = 'vec3 CustomToneMapping( vec3 color ) { return color; }';

/** 之后 `renderer.toneMapping = CustomToneMapping` 就是它。造渲染器之前叫一次。 */
export function installGt7ToneMapping(): void {
  ShaderChunk.tonemapping_pars_fragment = ShaderChunk.tonemapping_pars_fragment.replace(STUB, GT7_GLSL);
}
