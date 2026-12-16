import { BlockId } from "../blocks.ts";
import { SeededPRNG } from "../prng.ts";
import {
  WORLD_X,
  WORLD_Y,
  WORLD_Z,
  createWorldBuffers,
  setBlockId,
  voxelIndex,
  type WorldBuffers,
} from "./buffers.ts";
import { createChunkTracker, type ChunkTracker } from "./chunks.ts";
import { addBlocklight, initSkylight } from "./lighting.ts";
import {
  StorageKind,
  createWorldOverlays,
  registerHearth,
  registerStorageNode,
  type WorldOverlays,
} from "./overlays.ts";

export interface GeneratedWorld {
  buffers: WorldBuffers;
  chunks: ChunkTracker;
  overlays: WorldOverlays;
  campCenter: { x: number; y: number; z: number };
  northCorridor: { x: number; y: number; z: number };
  southCorridor: { x: number; y: number; z: number };
}

/** Creates an all-AIR world with skylight 15 everywhere (fast for unit tests). */
export function createEmptyWorld(useSharedArrayBuffer = false): GeneratedWorld {
  const buffers = createWorldBuffers(useSharedArrayBuffer);
  // All AIR -> skylight 15 everywhere (0xF0)
  buffers.light.fill(0xf0);
  return {
    buffers,
    chunks: createChunkTracker(),
    overlays: createWorldOverlays(),
    campCenter: { x: 256, y: 1, z: 256 },
    northCorridor: { x: 256, y: 1, z: 16 },
    southCorridor: { x: 256, y: 1, z: 496 },
  };
}

/** Creates a flat solid world for y < floorY, AIR above, skylight 15 above floorY. */
export function createFlatWorld(
  floorY = 16,
  surfaceBlock: BlockId = BlockId.Grass,
  useSharedArrayBuffer = false,
): GeneratedWorld {
  const buffers = createWorldBuffers(useSharedArrayBuffer);
  const { voxels, light } = buffers;
  const clampedFloor = Math.max(1, Math.min(WORLD_Y - 1, floorY));

  for (let y = 0; y < clampedFloor; y++) {
    const block = y === clampedFloor - 1 ? surfaceBlock : BlockId.Stone;
    const sliceStart = y << 18;
    const sliceEnd = sliceStart + (WORLD_X * WORLD_Z);
    voxels.fill(block, sliceStart, sliceEnd);
  }
  // Above floorY is open sky
  light.fill(0xf0, clampedFloor << 18);

  return {
    buffers,
    chunks: createChunkTracker(),
    overlays: createWorldOverlays(),
    campCenter: { x: 256, y: clampedFloor, z: 256 },
    northCorridor: { x: 256, y: clampedFloor, z: 16 },
    southCorridor: { x: 256, y: clampedFloor, z: 496 },
  };
}

/** Deterministic 2D value noise in [0, 1]. */
function valueNoise2D(x: number, z: number, seed: number): number {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const xf = x - xi;
  const zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = zf * zf * (3 - 2 * zf);

  const hash = (ix: number, iz: number): number => {
    let h = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(seed, 1442695041)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };

  const a = hash(xi, zi);
  const b = hash(xi + 1, zi);
  const c = hash(xi, zi + 1);
  const d = hash(xi + 1, zi + 1);

  return (a + (b - a) * u) + ((c - a) + (a - b - c + d) * u) * v;
}

function fbm2D(x: number, z: number, seed: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise2D(x * freq, z * freq, seed + i * 1013) * amp;
    norm += amp;
    freq *= 2;
    amp *= 0.5;
  }
  return sum / norm;
}

/** Ridged multifractal 2D noise in [0, 1] for craggy spurs, escarpments, and ravines. */
function ridged2D(x: number, z: number, seed: number, octaves = 3): number {
  let sum = 0;
  let amp = 0.55;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = valueNoise2D(x * freq, z * freq, seed + i * 2029);
    const ridge = 1 - Math.abs(n * 2 - 1);
    sum += ridge * ridge * amp;
    norm += amp;
    freq *= 2.05;
    amp *= 0.48;
  }
  return sum / norm;
}

/** Smoothstep helper in [0, 1]. */
function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Sharp stepped limestone terracing (flat benches separated by sheer vertical cliff risers). */
function applySharpTerracing(h: number, stepSize: number, strength: number): number {
  const scaled = h / stepSize;
  const base = Math.floor(scaled);
  const frac = scaled - base;
  // Flat walkable bench over 0..0.78, sheer cliff riser over 0.78..1.0
  const stepped = frac < 0.78
    ? (frac / 0.78) * 0.14
    : 0.14 + smoothstep(0.78, 1.0, frac) * 0.86;
  const terraced = (base + stepped) * stepSize;
  return h * (1 - strength) + terraced * strength;
}

interface ValleyBasin {
  readonly x: number;
  readonly z: number;
  readonly floorY: number;
  readonly radiusScale: number;
}

interface MountainPass {
  readonly ax: number;
  readonly az: number;
  readonly bx: number;
  readonly bz: number;
  readonly halfWidth: number;
  readonly startY: number;
  readonly endY: number;
}

/** Distance from point (px, pz) to line segment AB, plus projection t in [0, 1]. */
function distToSegment(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): { dist: number; t: number } {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / lenSq));
  const cx = ax + abx * t;
  const cz = az + abz * t;
  return { dist: Math.hypot(px - cx, pz - cz), t };
}

/**
 * Generates a bounded 512 x 512 x 128 Paleolithic karst landscape of actually closed valleys:
 * - Multiple enclosed cellular basins at varied elevations (y 24..54), ringed by sheer limestone cliffs
 * - Navigable sloped passes, defiles, and stepped benches connecting basins through the cliffs
 * - Winding river gorge well east of the starting cave (never flooding the cave mouth)
 * - Prominent west-cliff starting hillside cave opening onto a dry, cliff-ringed Home Basin
 * - Extensive 3D cliff-base overhangs, undercuts, and rock shelters across the valley walls
 * - Varied mountain conifers, valley broadleafs, boulders, flint seams, and berry patches
 */
export function generateValleyWorld(seed: number, useSharedArrayBuffer = false): GeneratedWorld {
  const prng = new SeededPRNG(seed);
  const buffers = createWorldBuffers(useSharedArrayBuffer);
  const chunks = createChunkTracker();
  const overlays = createWorldOverlays();
  const { voxels } = buffers;

  const waterLevel = 22;
  const surfaceHeights = new Uint8Array(WORLD_X * WORLD_Z);
  let maxH = waterLevel;

  // Deterministic jitter per seed while keeping the Home Basin & river corridor coherent
  const j = (range: number): number => (prng.nextFloat() * 2 - 1) * range;

  // Enclosed sub-valleys at varied elevations separated by sheer cliff walls
  const basins: ValleyBasin[] = [
    // 0: Home Basin (dry mid-elevation amphitheater right outside the starting cave)
    { x: 244, z: 256, floorY: 31, radiusScale: 1.05 },
    // 1: Central River Gorge Basin (lower elevation east of Home Basin)
    { x: 324, z: 256 + j(18), floorY: 25, radiusScale: 1.1 },
    // 2: North-West Highland Bowl (elevated closed valley)
    { x: 165 + j(16), z: 145 + j(16), floorY: 44, radiusScale: 1.0 },
    // 3: North-East Canyon Valley
    { x: 345 + j(16), z: 130 + j(16), floorY: 33, radiusScale: 1.0 },
    // 4: South-West Terraced Hollow (highland basin)
    { x: 165 + j(16), z: 372 + j(16), floorY: 41, radiusScale: 1.0 },
    // 5: South-East Meadow Basin
    { x: 350 + j(16), z: 382 + j(16), floorY: 29, radiusScale: 1.0 },
    // 6: North Entry Valley (corridor for rival warbands & scouts)
    { x: 256, z: 58, floorY: 28, radiusScale: 0.95 },
    // 7: South Entry Valley
    { x: 256, z: 454, floorY: 28, radiusScale: 0.95 },
  ];

  // Navigable sloped passes & defiles cutting cleanly through the cliff walls between closed valleys
  const passes: MountainPass[] = [
    // Home Basin -> Central River Gorge (sloped east pass)
    { ax: 256, az: 256, bx: 316, bz: 256, halfWidth: 16, startY: 31, endY: 25 },
    // Home Basin -> North-West Highland Bowl (sloped climb up north-west cleft)
    { ax: 232, az: 230, bx: basins[2]!.x, bz: basins[2]!.z, halfWidth: 13, startY: 31, endY: 44 },
    // Home Basin -> South-West Hollow (sloped climb south-west)
    { ax: 232, az: 282, bx: basins[4]!.x, bz: basins[4]!.z, halfWidth: 13, startY: 31, endY: 41 },
    // Central River Gorge -> North-East Valley
    { ax: 326, az: 230, bx: basins[3]!.x, bz: basins[3]!.z, halfWidth: 15, startY: 25, endY: 33 },
    // Central River Gorge -> South-East Valley
    { ax: 326, az: 282, bx: basins[5]!.x, bz: basins[5]!.z, halfWidth: 15, startY: 25, endY: 29 },
    // North-West Bowl -> North Entry Valley
    { ax: basins[2]!.x, az: basins[2]!.z, bx: 256, bz: 70, halfWidth: 14, startY: 44, endY: 28 },
    // North-East Valley -> North Entry Valley
    { ax: basins[3]!.x, az: basins[3]!.z, bx: 256, bz: 70, halfWidth: 14, startY: 33, endY: 28 },
    // South-West Hollow -> South Entry Valley
    { ax: basins[4]!.x, az: basins[4]!.z, bx: 256, bz: 442, halfWidth: 14, startY: 41, endY: 28 },
    // South-East Valley -> South Entry Valley
    { ax: basins[5]!.x, az: basins[5]!.z, bx: 256, bz: 442, halfWidth: 14, startY: 29, endY: 28 },
    // North & South border defiles
    { ax: 256, az: 0, bx: 256, bz: 64, halfWidth: 18, startY: 28, endY: 28 },
    { ax: 256, az: 448, bx: 256, bz: 511, halfWidth: 18, startY: 28, endY: 28 },
  ];

  // Starting cave carved into the western limestone cliff wall of the Home Basin
  const caveBackX = 198;
  const caveMouthX = 213;
  const caveCenterZ = 256;
  const caveFloorY = 33;

  // 1. Compute cliff-ringed closed-valley heightmap
  for (let z = 0; z < WORLD_Z; z++) {
    // River winds down the eastern gorge (~x=312 at z=256, ~99 voxels east of the starting cave)
    const riverCenterX = 312 + Math.sin((z - 256) * 0.017) * 28 + Math.cos((z - 256) * 0.041) * 12;
    const dzNorm = Math.abs(z - 256) / 256;
    const rowOffset = z << 9;

    for (let x = 0; x < WORLD_X; x++) {
      const dxFromCenter = x - 256;
      const dxNorm = Math.abs(dxFromCenter) / 256;

      // Domain warp so cliff walls bend organically instead of straight Voronoi edges
      const warpX = (fbm2D(x * 0.011, z * 0.011, seed + 19, 2) - 0.5) * 32;
      const warpZ = (fbm2D(x * 0.011, z * 0.011, seed + 59, 2) - 0.5) * 32;
      const wx = x + warpX;
      const wz = z + warpZ;

      // Find nearest & second-nearest closed basin
      let d1 = 1e9;
      let d2 = 1e9;
      let b1 = basins[0]!;
      for (let i = 0; i < basins.length; i++) {
        const b = basins[i]!;
        const d = Math.hypot(wx - b.x, wz - b.z) / b.radiusScale;
        if (d < d1) {
          d2 = d1;
          d1 = d;
          b1 = b;
        } else if (d < d2) {
          d2 = d;
        }
      }

      // Sheer cliff ridge along the border between basins (sharp cliff rise when edgeDist < 26)
      const edgeDist = d2 - d1;
      const wallFactor = 1 - smoothstep(6, 30, edgeDist);
      const ridgeNoise = ridged2D(wx * 0.012, wz * 0.012, seed + 131, 3);
      const dividerCliff = wallFactor * (22 + ridgeNoise * 26);

      // Outer enclosing mountain walls around the 512x512 world perimeter (except N/S defiles)
      const inEntryCorridor = Math.abs(dxFromCenter) < 28;
      const edgeNorm = Math.max(dxNorm, inEntryCorridor ? 0 : dzNorm);
      const outerWall = smoothstep(0.66, 0.96, edgeNorm) * (54 + ridgeNoise * 24);

      // Subtle stepped benches & outcrops inside basins (not smooth Minecraft rolling hills)
      const benchNoise = fbm2D(wx * 0.018, wz * 0.018, seed + 313, 3);
      const interiorRelief = (benchNoise - 0.42) * 14 + (valueNoise2D(x * 0.06, z * 0.06, seed + 701) - 0.5) * 2.4;

      let rawH = b1.floorY + interiorRelief + dividerCliff + outerWall;

      // Carve navigable sloped passes cleanly through divider cliffs
      for (let p = 0; p < passes.length; p++) {
        const pass = passes[p]!;
        const seg = distToSegment(x, z, pass.ax, pass.az, pass.bx, pass.bz);
        if (seg.dist < pass.halfWidth * 1.45) {
          const blend = 1 - smoothstep(pass.halfWidth * 0.55, pass.halfWidth * 1.45, seg.dist);
          const passY = pass.startY + (pass.endY - pass.startY) * seg.t + (benchNoise - 0.5) * 2.5;
          rawH = rawH * (1 - blend) + Math.min(rawH, passY) * blend;
        }
      }

      // Keep the Home Basin meadow directly in front of the starting cave dry, open, and scenic
      const homeClearingDist = Math.hypot((x - 234) / 24, (z - caveCenterZ) / 24);
      if (homeClearingDist < 1.35) {
        const clearBlend = 1 - smoothstep(0.55, 1.35, homeClearingDist);
        const homeTarget = 31.2 + (benchNoise - 0.5) * 2.2;
        rawH = rawH * (1 - clearBlend) + homeTarget * clearBlend;
      }

      // Prominent sheer limestone cliff bluff immediately behind the starting cave (west of x = 212)
      const bdx = (x - (caveBackX - 2)) / 18;
      const bdz = (z - caveCenterZ) / 28;
      const bluffDistSq = bdx * bdx + bdz * bdz;
      if (bluffDistSq < 3.6) {
        const bluffRise = Math.exp(-bluffDistSq * 0.95) * 30;
        rawH = Math.max(rawH, 32 + bluffRise);
      }

      // Deep winding river gorge in the eastern basin (strictly east of x = 272)
      const riverDist = Math.abs(x - riverCenterX);
      if (riverDist < 19) {
        const rf = 1 - smoothstep(4, 19, riverDist);
        const riverFloor = waterLevel - 5;
        rawH = rawH * (1 - rf) + riverFloor * rf;
      }

      // Sharp stepped limestone terracing for dramatic vertical cliff faces & walkable benches
      if (rawH > waterLevel + 3 && rawH < 88) {
        const tWeight = smoothstep(waterLevel + 3, waterLevel + 10, rawH) * (1 - smoothstep(78, 88, rawH)) * 0.78;
        rawH = applySharpTerracing(rawH, 8.0, tWeight);
      }

      const h = Math.max(4, Math.min(WORLD_Y - 8, Math.round(rawH)));
      surfaceHeights[rowOffset | x] = h;
      if (h > maxH) maxH = h;
    }
  }

  // 2. Compute local slope map so sheer cliffs expose bare stratified limestone
  const slopes = new Uint8Array(WORLD_X * WORLD_Z);
  for (let z = 1; z < WORLD_Z - 1; z++) {
    const row = z << 9;
    for (let x = 1; x < WORLD_X - 1; x++) {
      const h = surfaceHeights[row | x]!;
      const s1 = Math.abs(surfaceHeights[row | (x + 1)]! - h);
      const s2 = Math.abs(surfaceHeights[row | (x - 1)]! - h);
      const s3 = Math.abs(surfaceHeights[((z + 1) << 9) | x]! - h);
      const s4 = Math.abs(surfaceHeights[((z - 1) << 9) | x]! - h);
      slopes[row | x] = Math.max(s1, s2, s3, s4);
    }
  }

  // 3. Fill voxels in strictly Y-major sequential memory order (zero 262 KB striding)
  for (let y = 0; y <= maxH; y++) {
    const yBase = y << 18;
    for (let z = 0; z < WORLD_Z; z++) {
      const colRow = z << 9;
      const rowBase = yBase | colRow;
      for (let x = 0; x < WORLD_X; x++) {
        const idx2d = colRow | x;
        const h = surfaceHeights[idx2d]!;
        if (y <= h) {
          const steep = slopes[idx2d]! >= 2;
          if (y === h) {
            if (h <= waterLevel + 1) {
              voxels[rowBase | x] = BlockId.Sand;
            } else if (h >= 76) {
              voxels[rowBase | x] = slopes[idx2d]! >= 3 ? BlockId.Stone : BlockId.Snow;
            } else if (steep || h >= 66) {
              voxels[rowBase | x] = BlockId.Stone;
            } else {
              voxels[rowBase | x] = BlockId.Grass;
            }
          } else if (y >= h - 2 && !steep && h < 66) {
            voxels[rowBase | x] = h <= waterLevel + 1 ? BlockId.Clay : BlockId.Dirt;
          } else {
            voxels[rowBase | x] = BlockId.Stone;
          }
        } else if (y <= waterLevel) {
          voxels[rowBase | x] = BlockId.Water;
        }
      }
    }
  }

  // 4. Carve the starting band's hillside cave into the west cliff of the Home Basin (facing East)
  // Ensure thick solid limestone cliff cap overhead so the cave is deeply roofed & overhanging
  for (let z = caveCenterZ - 12; z <= caveCenterZ + 12; z++) {
    for (let x = caveBackX - 5; x <= caveMouthX + 1; x++) {
      const dz = (z - caveCenterZ) / 12;
      const dx = (x - caveMouthX) / 17;
      const roofTop = caveFloorY + 7 + Math.round((1 - Math.min(1, dz * dz * 0.65)) * Math.max(0, -dx) * 8);
      const curH = surfaceHeights[(z << 9) | x]!;
      const targetTop = Math.max(curH, roofTop);
      for (let y = caveFloorY - 2; y <= Math.min(WORLD_Y - 4, targetTop); y++) {
        setBlockId(buffers, x, y, z, y === targetTop && targetTop < 64 && x < caveMouthX - 1 ? BlockId.Grass : BlockId.Stone);
      }
      if (targetTop > curH) {
        surfaceHeights[(z << 9) | x] = Math.min(WORLD_Y - 4, targetTop);
      }
    }
  }

  // Carve wide arched cave interior (x: caveBackX..caveMouthX, z: caveCenterZ-7..caveCenterZ+7)
  for (let x = caveBackX; x <= caveMouthX + 2; x++) {
    const depthFrac = Math.max(0, Math.min(1, (caveMouthX - x) / (caveMouthX - caveBackX)));
    const halfW = 7.4 - depthFrac * 2.2;
    const archH = 5.4 - depthFrac * 1.4;
    for (let z = caveCenterZ - 8; z <= caveCenterZ + 8; z++) {
      const nz = (z - caveCenterZ) / halfW;
      if (Math.abs(nz) >= 1.0) continue;
      const localCeiling = Math.floor(caveFloorY + archH * Math.sqrt(1 - nz * nz));
      setBlockId(buffers, x, caveFloorY - 1, z, depthFrac > 0.35 ? BlockId.Stone : BlockId.Dirt);
      setBlockId(buffers, x, caveFloorY - 2, z, BlockId.Stone);
      for (let y = caveFloorY; y <= localCeiling; y++) {
        setBlockId(buffers, x, y, z, BlockId.Air);
      }
    }
  }

  // Sculpt a wide, dry, gently sloped apron outside the cave mouth into the Home Basin meadow
  for (let x = caveMouthX + 1; x <= caveMouthX + 14; x++) {
    const t = (x - caveMouthX) / 14;
    const halfW = 8 - t * 1.5;
    for (let z = caveCenterZ - 8; z <= caveCenterZ + 8; z++) {
      if (Math.abs(z - caveCenterZ) > halfW) continue;
      const naturalH = Math.max(waterLevel + 6, surfaceHeights[(z << 9) | x]!);
      const rampH = Math.round((caveFloorY - 1) * (1 - t) + naturalH * t);
      for (let y = Math.min(naturalH, rampH) - 2; y <= rampH; y++) {
        setBlockId(buffers, x, y, z, y === rampH ? (t < 0.3 ? BlockId.Dirt : BlockId.Grass) : BlockId.Stone);
      }
      for (let y = rampH + 1; y <= Math.max(naturalH, caveFloorY + 7); y++) {
        setBlockId(buffers, x, y, z, BlockId.Air);
      }
      surfaceHeights[(z << 9) | x] = rampH;
    }
  }

  // 5. Carve extensive 3D cliff-base overhangs, undercuts, and karst rock shelters along steep cliffs
  let overhangsCarved = 0;
  for (let attempt = 0; attempt < 260 && overhangsCarved < 42; attempt++) {
    const sx = prng.nextInt(44, WORLD_X - 45);
    const sz = prng.nextInt(44, WORLD_Z - 45);
    // Don't carve into the starting cave bluff
    if (Math.hypot(sx - caveMouthX, sz - caveCenterZ) < 28) continue;

    const idx2d = (sz << 9) | sx;
    const sh = surfaceHeights[idx2d]!;
    const slope = slopes[idx2d]!;
    if (sh < waterLevel + 5 || sh > 70 || slope < 3) continue;

    // Find the uphill cliff direction so we undercut INTO the cliff face while leaving a stone roof above
    const hE = surfaceHeights[(sz << 9) | (sx + 2)]!;
    const hW = surfaceHeights[(sz << 9) | (sx - 2)]!;
    const hS = surfaceHeights[((sz + 2) << 9) | sx]!;
    const hN = surfaceHeights[((sz - 2) << 9) | sx]!;
    const gx = hE - hW;
    const gz = hS - hN;
    const gLen = Math.hypot(gx, gz);
    if (gLen < 3) continue;

    // Center the undercut pocket slightly into the cliff wall, keeping >= 3 voxels of stone roof overhead
    const ux = Math.round(sx + (gx / gLen) * 2.5);
    const uz = Math.round(sz + (gz / gLen) * 2.5);
    const roofH = surfaceHeights[(uz << 9) | ux]!;
    const floorY = Math.max(waterLevel + 2, sh - 2);
    const pocketH = prng.nextInt(3, 4);
    if (roofH < floorY + pocketH + 3) continue;

    const rx = prng.nextInt(4, 7);
    const rz = prng.nextInt(4, 7);
    for (let dy = 0; dy <= pocketH; dy++) {
      for (let dz = -rz; dz <= rz; dz++) {
        for (let dx = -rx; dx <= rx; dx++) {
          const e = (dx * dx) / (rx * rx) + (dz * dz) / (rz * rz) + (dy * dy) / ((pocketH + 0.6) * (pocketH + 0.6));
          if (e <= 1.0) {
            setBlockId(buffers, ux + dx, floorY + dy, uz + dz, BlockId.Air);
          }
        }
      }
    }
    overhangsCarved++;
  }

  // 6. Scatter varied trees (tall conifers on upper benches + broadleafs in valleys), boulders, flint seams, berry bushes
  for (let i = 0; i < 650; i++) {
    const tx = prng.nextInt(28, WORLD_X - 29);
    const tz = prng.nextInt(28, WORLD_Z - 29);
    const h = surfaceHeights[(tz << 9) | tx]!;
    const slope = slopes[(tz << 9) | tx]!;
    if (h <= waterLevel + 1 || h >= 72) continue;
    // Keep starting cave bluff, mouth, and Home Basin immediate foreground open
    if (tx >= caveBackX - 6 && tx <= caveMouthX + 18 && Math.abs(tz - caveCenterZ) < 14) continue;

    const roll = prng.nextFloat();
    if (roll < 0.54 && slope <= 1) {
      if (h >= 38) {
        // Tall highland conifer
        const trunkH = prng.nextInt(6, 9);
        for (let dy = 1; dy <= trunkH; dy++) {
          setBlockId(buffers, tx, h + dy, tz, BlockId.Log);
        }
        for (let dy = 2; dy <= trunkH + 2; dy++) {
          const tierR = dy >= trunkH + 1 ? 0 : dy >= trunkH - 1 ? 1 : 2;
          for (let dz = -tierR; dz <= tierR; dz++) {
            for (let dx = -tierR; dx <= tierR; dx++) {
              if (Math.abs(dx) + Math.abs(dz) > tierR + 1) continue;
              if (dx === 0 && dz === 0 && dy <= trunkH) continue;
              setBlockId(buffers, tx + dx, h + dy, tz + dz, BlockId.Leaves);
            }
          }
        }
      } else {
        // Broadleaf basin tree
        const trunkH = prng.nextInt(4, 7);
        for (let dy = 1; dy <= trunkH; dy++) {
          setBlockId(buffers, tx, h + dy, tz, BlockId.Log);
        }
        const crownR = trunkH >= 6 ? 3 : 2;
        for (let dy = trunkH - 1; dy <= trunkH + 1; dy++) {
          const r = dy === trunkH + 1 ? Math.max(1, crownR - 1) : crownR;
          for (let dz = -r; dz <= r; dz++) {
            for (let dx = -r; dx <= r; dx++) {
              if (dx * dx + dz * dz > r * r + 1) continue;
              if (dx === 0 && dz === 0 && dy <= trunkH) continue;
              setBlockId(buffers, tx + dx, h + dy, tz + dz, BlockId.Leaves);
            }
          }
        }
      }
    } else if (roll < 0.70 && slope <= 2) {
      setBlockId(buffers, tx, h + 1, tz, BlockId.BerryBush);
    } else if (roll < 0.86) {
      setBlockId(buffers, tx, h, tz, BlockId.FlintDeposit);
    } else if (slope <= 2) {
      // Talus boulder outcrop
      const br = prng.nextInt(1, 2);
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (Math.abs(dx) + Math.abs(dz) > br) continue;
          setBlockId(buffers, tx + dx, h + 1, tz + dz, BlockId.Stone);
          if (dx === 0 && dz === 0 && br === 2) {
            setBlockId(buffers, tx, h + 2, tz, BlockId.Stone);
          }
        }
      }
    }
  }

  // 7. Furnish the starting hillside cave camp: 1-voxel campfire near the mouth, cache pit, and dry bedding
  const campX = caveMouthX - 3;
  const campZ = caveCenterZ;
  const campY = caveFloorY;

  setBlockId(buffers, campX, campY, campZ, BlockId.HearthLit);
  registerHearth(overlays, campX, campY, campZ, true, 12_000);

  setBlockId(buffers, campX - 2, campY - 1, campZ - 3, BlockId.CachePit);
  registerStorageNode(overlays, campX - 2, campY - 1, campZ - 3, StorageKind.CachePit, 0);

  setBlockId(buffers, campX - 6, campY, campZ - 2, BlockId.Bedding);
  setBlockId(buffers, campX - 6, campY, campZ, BlockId.Bedding);
  setBlockId(buffers, campX - 6, campY, campZ + 2, BlockId.Bedding);

  // Initialize skylight (fresh buffer: skip clearing pass) and warm cave hearth blocklight
  initSkylight(buffers, true);
  addBlocklight(buffers, null, campX, campY, campZ, 15);

  const northY = surfaceHeights[(16 << 9) | 256]! + 1;
  const southY = surfaceHeights[(496 << 9) | 256]! + 1;

  return {
    buffers,
    chunks,
    overlays,
    campCenter: { x: campX, y: campY, z: campZ },
    northCorridor: { x: 256, y: northY, z: 16 },
    southCorridor: { x: 256, y: southY, z: 496 },
  };
}
