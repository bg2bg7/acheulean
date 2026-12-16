/**
 * Pure WebGPU (WGSL) shaders for Acheulean:
 * 1. CHUNK_WGSL: Unpacks 2 x u32 chunk vertices directly from src/render/mesher.ts
 * 2. BOX_WGSL: Instanced colored voxel-box shader for 8-part entity rigs, decals & first-person hands
 */

export const CHUNK_WGSL = /* wgsl */ `
struct FrameUniforms {
  viewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,   // xyz = eye, w = timeSec
  skyLightColor: vec4<f32>, // rgb = sky tint, w = skyBrightness (0.12..1.0)
  fogColor: vec4<f32>,    // rgb = fog, w = fogEndDist
};

struct ChunkUniforms {
  origin: vec4<f32>, // xyz = chunk world origin (cx*16, cy*16, cz*16)
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<uniform> chunk: ChunkUniforms;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) color: vec3<f32>,
  @location(1) worldPos: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) @interpolate(flat) texId: u32,
  @location(4) @interpolate(flat) normalIdx: u32,
  @location(5) lightFactor: vec2<f32>, // x = sky*ao, y = block*ao
};

fn blockPalette(texId: u32, normalIdx: u32) -> vec3<f32> {
  switch (texId) {
    case 1u:  { return vec3<f32>(0.45, 0.44, 0.43); } // Stone
    case 2u:  { return vec3<f32>(0.42, 0.29, 0.19); } // Dirt
    case 3u:  {
      if (normalIdx == 2u) { return vec3<f32>(0.34, 0.47, 0.23); } // Grass top
      return vec3<f32>(0.40, 0.30, 0.19); // Grass side
    }
    case 4u:  { return vec3<f32>(0.73, 0.65, 0.47); } // Sand
    case 5u:  { return vec3<f32>(0.18, 0.37, 0.48); } // Water
    case 6u:  { return vec3<f32>(0.35, 0.23, 0.13); } // Log
    case 7u:  { return vec3<f32>(0.22, 0.38, 0.17); } // Leaves
    case 8u:  { return vec3<f32>(0.64, 0.54, 0.31); } // Thatch
    case 9u:  { return vec3<f32>(0.24, 0.21, 0.19); } // HearthUnlit
    case 10u: { return vec3<f32>(0.96, 0.46, 0.12); } // HearthLit
    case 11u: { return vec3<f32>(0.98, 0.65, 0.22); } // Torch
    case 12u: { return vec3<f32>(0.26, 0.27, 0.31); } // FlintDeposit
    case 13u: { return vec3<f32>(0.32, 0.23, 0.15); } // CachePit
    case 14u: { return vec3<f32>(0.50, 0.36, 0.21); } // DryingRack
    case 15u: { return vec3<f32>(0.25, 0.39, 0.18); } // BerryBush
    case 16u: { return vec3<f32>(0.86, 0.89, 0.92); } // Snow
    case 17u: { return vec3<f32>(0.56, 0.45, 0.38); } // Clay
    case 18u: { return vec3<f32>(0.55, 0.31, 0.20); } // EarthOven
    case 19u: { return vec3<f32>(0.38, 0.39, 0.41); } // StoneAnvil
    case 20u: { return vec3<f32>(0.76, 0.58, 0.20); } // WildHive
    case 21u: { return vec3<f32>(0.52, 0.49, 0.45); } // DryStoneWall
    case 22u: { return vec3<f32>(0.56, 0.45, 0.27); } // LeanToCanopy
    case 23u: { return vec3<f32>(0.33, 0.28, 0.16); } // ThornBarrier
    case 24u: { return vec3<f32>(0.42, 0.28, 0.16); } // LogCrossing
    case 25u: { return vec3<f32>(0.68, 0.58, 0.38); } // Bedding
    default:  { return vec3<f32>(0.60, 0.55, 0.50); }
  }
}

fn faceShade(normalIdx: u32) -> f32 {
  switch (normalIdx) {
    case 2u: { return 1.00; } // +Y top
    case 3u: { return 0.55; } // -Y bottom
    case 0u: { return 0.84; } // +X
    case 1u: { return 0.78; } // -X
    case 4u: { return 0.88; } // +Z
    default: { return 0.72; } // -Z
  }
}

@vertex
fn vsMain(@location(0) u0: u32, @location(1) u1: u32) -> VsOut {
  let lx = f32(u0 & 0x1fu);
  let ly = f32((u0 >> 5u) & 0x1fu);
  let lz = f32((u0 >> 10u) & 0x1fu);
  let normalIdx = (u0 >> 15u) & 0x7u;
  let aoRaw = (u0 >> 18u) & 0x3u;
  let skyRaw = (u0 >> 20u) & 0xfu;
  let blockRaw = (u0 >> 24u) & 0xfu;

  let texId = u1 & 0xfffu;
  let uCoord = f32((u1 >> 12u) & 0x3ffu);
  let vCoord = f32((u1 >> 22u) & 0x3ffu);

  let worldPos = chunk.origin.xyz + vec3<f32>(lx, ly, lz);
  let ao = 0.56 + f32(aoRaw) * 0.146;
  let sky = f32(skyRaw) / 15.0;
  let blk = f32(blockRaw) / 15.0;

  var out: VsOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.color = blockPalette(texId, normalIdx) * faceShade(normalIdx);
  out.worldPos = worldPos;
  out.uv = vec2<f32>(uCoord, vCoord);
  out.texId = texId;
  out.normalIdx = normalIdx;
  out.lightFactor = vec2<f32>(sky * ao, blk * ao);
  return out;
}

fn hash2(p: vec2<f32>) -> f32 {
  return fract(sin(dot(p, vec2<f32>(127.1, 311.7))) * 43758.5453123);
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  // Hearths (9 = unlit, 10 = lit) are rendered as detailed 1-voxel campfire assemblies in BOX_WGSL
  if (in.texId == 9u || in.texId == 10u) {
    discard;
  }

  let t = frame.cameraPos.w;
  let uv = fract(in.uv);
  let cell16 = floor(uv * 16.0);
  let blockSeed = floor(in.worldPos.xz) * 0.37 + floor(in.worldPos.y) * 0.71;
  let n16 = hash2(cell16 + blockSeed);
  let n8 = hash2(floor(uv * 8.0) + blockSeed * 0.5);

  var albedo = in.color;
  var grain = 0.90 + n16 * 0.18;

  if (in.texId == 1u || in.texId == 21u) {
    // Limestone strata & subtle rock cracks
    let strata = sin((in.worldPos.y * 2.8) + n8 * 1.4) * 0.06;
    let crack = select(1.0, 0.78, n16 > 0.93);
    albedo = albedo * (1.0 + strata) * crack;
  } else if (in.texId == 3u) {
    if (in.normalIdx == 2u) {
      // Grass top: clumped blades + subtle warm/cool variation
      let tuft = mix(0.88, 1.14, n16);
      albedo = albedo * tuft;
    } else if (in.normalIdx != 3u) {
      // Grass side: overhanging green grass lip on top ~24% of voxel
      let lip = 0.76 + (hash2(vec2<f32>(cell16.x, blockSeed.x)) - 0.5) * 0.14;
      if (uv.y > lip) {
        albedo = vec3<f32>(0.34, 0.47, 0.23) * faceShade(in.normalIdx) * (0.9 + n16 * 0.2);
      } else {
        // Pebbled dirt underneath
        albedo = albedo * select(1.0, 0.82, n16 > 0.86);
      }
    }
  } else if (in.texId == 2u || in.texId == 17u) {
    // Dirt & clay: organic clods/pebbles
    albedo = albedo * select(0.95 + n8 * 0.12, 0.78, n16 > 0.88);
  } else if (in.texId == 6u || in.texId == 24u) {
    // Log: vertical bark grooves on sides, concentric rings on ends
    if (in.normalIdx == 2u || in.normalIdx == 3u) {
      let d = length(uv - vec2<f32>(0.5, 0.5));
      let rings = 0.85 + 0.18 * sin(d * 34.0);
      albedo = vec3<f32>(0.56, 0.42, 0.24) * faceShade(in.normalIdx) * rings;
    } else {
      let bark = 0.82 + 0.24 * hash2(vec2<f32>(cell16.x, floor(in.worldPos.y) + floor(cell16.y * 0.25)));
      albedo = albedo * bark;
    }
  } else if (in.texId == 7u || in.texId == 15u) {
    // Leaves & BerryBush: dappled sunlit clusters + crimson berries on bushes
    let dapple = 0.80 + 0.34 * n8;
    albedo = albedo * dapple;
    if (in.texId == 15u && n16 > 0.90) {
      albedo = vec3<f32>(0.68, 0.12, 0.16);
    }
  } else if (in.texId == 12u) {
    // Flint deposit: dark glossy chert nodules in pale chalk
    if (n8 > 0.55) {
      albedo = vec3<f32>(0.15, 0.16, 0.19) * faceShade(in.normalIdx);
    } else {
      albedo = vec3<f32>(0.52, 0.50, 0.47) * faceShade(in.normalIdx);
    }
  } else if (in.texId == 5u) {
    // Animated water ripples, crest shimmer, and grazing sky reflection
    let w1 = sin(in.worldPos.x * 2.3 + t * 2.2 + in.worldPos.z * 0.9);
    let w2 = cos(in.worldPos.z * 2.7 - t * 1.8 + in.worldPos.x * 0.7);
    let ripple = (w1 + w2) * 0.5;
    let viewDir = normalize(frame.cameraPos.xyz - in.worldPos);
    let fresnel = pow(1.0 - max(0.0, abs(viewDir.y)), 2.5);
    let deepWater = vec3<f32>(0.11, 0.28, 0.40);
    let shallowHighlight = vec3<f32>(0.26, 0.52, 0.64);
    albedo = mix(deepWater, shallowHighlight, clamp(ripple * 0.4 + 0.45, 0.0, 1.0));
    albedo = mix(albedo, frame.fogColor.rgb * 0.95, fresnel * 0.42);
    if (ripple > 0.74) {
      albedo = mix(albedo, vec3<f32>(0.78, 0.89, 0.94), 0.35);
    }
    grain = 1.0;
  } else if (in.texId == 16u) {
    // Snow: subtle crisp sparkle
    let glint = select(1.0, 1.12, n16 > 0.94);
    albedo = albedo * glint;
    grain = 0.96 + n8 * 0.05;
  } else if (in.texId == 25u) {
    // Woven grass/hide bedding stripes
    let weave = select(0.92, 1.08, ((u32(cell16.x) + u32(cell16.y)) & 1u) == 0u);
    albedo = albedo * weave;
  }

  // Warm flickering firelight vs. cool day/night skylight
  let flicker = 0.91 + 0.06 * sin(t * 11.5 + in.worldPos.x * 1.4 + in.worldPos.z * 1.9)
                     + 0.03 * cos(t * 19.3 - in.worldPos.y * 2.1);
  let skyContrib = frame.skyLightColor.rgb * (frame.skyLightColor.w * in.lightFactor.x);
  let fireContrib = vec3<f32>(1.28, 0.60, 0.20) * (in.lightFactor.y * flicker);
  let ambient = vec3<f32>(0.055, 0.058, 0.075);

  var lit = albedo * grain * (ambient + skyContrib + fireContrib);
  if (in.texId == 11u) {
    lit = mix(lit, vec3<f32>(1.0, 0.62, 0.18) * flicker, 0.78);
  }

  let dist = length(in.worldPos - frame.cameraPos.xyz);
  let fogT = clamp((dist - 28.0) / max(24.0, frame.fogColor.w - 28.0), 0.0, 1.0);
  let finalRgb = mix(lit, frame.fogColor.rgb, fogT * fogT);
  return vec4<f32>(finalRgb, 1.0);
}
`;

export const BOX_WGSL = /* wgsl */ `
struct BoxUniforms {
  viewProj: mat4x4<f32>,
  lightTint: vec4<f32>, // rgb = ambient+sky, w = timeSec
};

@group(0) @binding(0) var<uniform> u: BoxUniforms;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) color: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) emissive: f32,
};

@vertex
fn vsMain(
  @location(0) localPos: vec3<f32>,
  @location(1) localNormal: vec3<f32>,
  @location(2) instPosYaw: vec4<f32>,   // xyz = center, w = yaw
  @location(3) instScalePitch: vec4<f32>, // xyz = scale, w = pitch
  @location(4) instColorEmissive: vec4<f32>, // rgb = albedo, w = emissive
) -> VsOut {
  let s = localPos * instScalePitch.xyz;

  // Pitch around X
  let cp = cos(instScalePitch.w);
  let sp = sin(instScalePitch.w);
  let pPos = vec3<f32>(s.x, s.y * cp - s.z * sp, s.y * sp + s.z * cp);
  let pNrm = vec3<f32>(localNormal.x, localNormal.y * cp - localNormal.z * sp, localNormal.y * sp + localNormal.z * cp);

  // Yaw around Y
  let cy = cos(instPosYaw.w);
  let sy = sin(instPosYaw.w);
  let wPos = vec3<f32>(pPos.x * cy - pPos.z * sy, pPos.y, pPos.x * sy + pPos.z * cy) + instPosYaw.xyz;
  let wNrm = vec3<f32>(pNrm.x * cy - pNrm.z * sy, pNrm.y, pNrm.x * sy + pNrm.z * cy);

  var out: VsOut;
  out.clipPos = u.viewProj * vec4<f32>(wPos, 1.0);
  out.color = instColorEmissive.rgb;
  out.normal = normalize(wNrm);
  out.emissive = instColorEmissive.w;
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let nrm = normalize(in.normal);
  let sunDir = normalize(vec3<f32>(0.45, 0.82, 0.35));
  let ndl = max(0.0, dot(nrm, sunDir));
  let hemi = mix(vec3<f32>(0.28, 0.25, 0.24), vec3<f32>(0.65, 0.68, 0.72), nrm.y * 0.5 + 0.5);
  let lit = in.color * (hemi + vec3<f32>(0.68, 0.62, 0.54) * ndl) * u.lightTint.rgb;
  let outRgb = mix(lit, in.color * 1.35, clamp(in.emissive, 0.0, 1.0));
  return vec4<f32>(outRgb, 1.0);
}
`;
