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

/** Smoothly terraces elevation into stepped limestone benches while preserving organic slopes. */
function applyTerracing(h: number, stepSize: number, strength: number): number {
  const scaled = h / stepSize;
  const base = Math.floor(scaled);
  const frac = scaled - base;
  // Steep riser near 0.75..1.0, gentle bench across 0..0.75
  const smooth = frac < 0.72
    ? (frac / 0.72) * 0.25
    : 0.25 + ((frac - 0.72) / 0.28) * 0.75;
  const terraced = (base + smooth) * stepSize;
  return h * (1 - strength) + terraced * strength;
}

/**
 * Generates a bounded 512 x 512 x 128 Stone Age valley with dramatic vertical relief:
 * - Domain-warped ridged ridges, jutting valley spurs (breaking sightlines), and terraced limestone benches
 * - Winding river gorge down the valley floor with sandy/clay banks
 * - North & south valley entry corridors (used by rival warbands & exogamy scouts)
 * - Prominent west-hillside limestone bluff with a wide-mouthed starting cave overlooking the valley
 * - Secondary 3D rock shelters/overhangs, scree boulders, flint seams, berry patches, and varied conifers/broadleafs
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

  // Starting hillside bluff center (west of the river, overlooking the valley to the east)
  const bluffCenterX = 196;
  const bluffCenterZ = 256;

  // 1. Compute varied, variable-height 2D heightmap with spurs, ridges, terraces, and river gorge
  for (let z = 0; z < WORLD_Z; z++) {
    const riverCenterX = 258 + Math.sin(z * 0.018) * 46 + Math.cos(z * 0.044) * 16;
    const dzNorm = Math.abs(z - 256) / 256;
    const rowOffset = z << 9;

    for (let x = 0; x < WORLD_X; x++) {
      const dxFromCenter = x - 256;
      const dxNorm = Math.abs(dxFromCenter) / 256;

      // Subtle domain warp so ridges and terraces curve organically instead of grid-aligning
      const warpX = (fbm2D(x * 0.009, z * 0.009, seed + 17, 2) - 0.5) * 34;
      const warpZ = (fbm2D(x * 0.009, z * 0.009, seed + 53, 2) - 0.5) * 34;
      const wx = x + warpX;
      const wz = z + warpZ;

      // Enclosing east/west mountain walls (steeper, higher relief up to y ~108)
      const wallProfile = Math.pow(dxNorm, 1.85) * 64;
      const inCorridor = Math.abs(dxFromCenter) < 38;
      const corridorBlend = inCorridor ? 0 : Math.min(1, (Math.abs(dxFromCenter) - 38) / 26);
      const endWall = corridorBlend * Math.pow(Math.max(0, dzNorm - 0.68) / 0.32, 1.8) * 52;

      // Mid-scale ridged spurs & crags that jut into the valley to break sightlines
      const spurs = Math.max(0, ridged2D(wx * 0.0075, wz * 0.0075, seed + 101, 3) - 0.28) * 38;
      const rolling = (fbm2D(wx * 0.014, wz * 0.014, seed + 307, 4) - 0.35) * 26;
      const micro = (valueNoise2D(x * 0.055, z * 0.055, seed + 709) - 0.5) * 4.5;

      // Deep winding river gorge
      const riverDist = Math.abs(x - riverCenterX);
      const riverFactor = riverDist < 22 ? Math.max(0, 1 - riverDist / 22) : 0;
      const riverCarve = riverFactor * riverFactor * 16;

      // Suppress spurs directly inside the river channel and north/south travel corridors
      const spurMask = Math.min(1, riverDist / 26) * (inCorridor && dzNorm > 0.6 ? 0.25 : 1);

      // Guaranteed prominent limestone hillside bluff on the west flank for the starting cave
      const bdx = (x - bluffCenterX) / 21;
      const bdz = (z - bluffCenterZ) / 30;
      const bluffDistSq = bdx * bdx + bdz * bdz;
      const caveBluff = bluffDistSq < 4.5 ? Math.exp(-bluffDistSq * 0.85) * 26 : 0;

      let rawH = 25 + wallProfile + endWall + (spurs + rolling) * spurMask + micro + caveBluff - riverCarve;

      // Apply stepped limestone terracing on mid-elevation slopes (y 28..76) for natural benches & bluffs
      if (rawH > 27 && rawH < 78) {
        const terraceWeight = Math.min(1, (rawH - 27) / 10) * Math.min(1, (78 - rawH) / 12) * 0.62;
        rawH = applyTerracing(rawH, 7.5, terraceWeight);
      }

      const h = Math.max(4, Math.min(WORLD_Y - 10, Math.round(rawH)));
      surfaceHeights[rowOffset | x] = h;
      if (h > maxH) maxH = h;
    }
  }

  // 2. Compute local slope map so steep cliff faces expose bare limestone instead of grass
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
            } else if (h >= 74) {
              voxels[rowBase | x] = slopes[idx2d]! >= 3 ? BlockId.Stone : BlockId.Snow;
            } else if (steep || h >= 64) {
              voxels[rowBase | x] = BlockId.Stone;
            } else {
              voxels[rowBase | x] = BlockId.Grass;
            }
          } else if (y >= h - 2 && !steep && h < 64) {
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

  // 4. Carve the starting band's hillside cave / rock shelter into the west bluff (facing East toward the river)
  const caveMouthX = 214;
  const caveBackX = 200;
  const caveCenterZ = bluffCenterZ;
  const mouthSurfaceY = surfaceHeights[(caveCenterZ << 9) | (caveMouthX + 4)]!;
  const caveFloorY = Math.max(waterLevel + 8, Math.min(46, mouthSurfaceY + 1));

  // Ensure solid stone ceiling & hillside cap directly above the cave so it is always fully roofed
  for (let z = caveCenterZ - 11; z <= caveCenterZ + 11; z++) {
    for (let x = caveBackX - 4; x <= caveMouthX + 1; x++) {
      const dz = (z - caveCenterZ) / 11;
      const dx = (x - caveMouthX) / 16;
      const roofTop = caveFloorY + 6 + Math.round((1 - Math.min(1, dz * dz * 0.7)) * Math.max(0, -dx) * 6);
      const curH = surfaceHeights[(z << 9) | x]!;
      const targetTop = Math.max(curH, roofTop);
      for (let y = caveFloorY - 2; y <= Math.min(WORLD_Y - 4, targetTop); y++) {
        setBlockId(buffers, x, y, z, y === targetTop && targetTop < 64 ? BlockId.Grass : BlockId.Stone);
      }
      if (targetTop > curH) {
        surfaceHeights[(z << 9) | x] = Math.min(WORLD_Y - 4, targetTop);
      }
    }
  }

  // Carve wide arched cave interior (x: caveBackX..caveMouthX, z: caveCenterZ-7..caveCenterZ+7)
  for (let x = caveBackX; x <= caveMouthX + 2; x++) {
    const depthFrac = Math.max(0, Math.min(1, (caveMouthX - x) / (caveMouthX - caveBackX))); // 0 at mouth, 1 at back
    const halfW = 7.2 - depthFrac * 2.2;
    const archH = 5.4 - depthFrac * 1.4;
    for (let z = caveCenterZ - 8; z <= caveCenterZ + 8; z++) {
      const nz = (z - caveCenterZ) / halfW;
      if (Math.abs(nz) >= 1.0) continue;
      const localCeiling = Math.floor(caveFloorY + archH * Math.sqrt(1 - nz * nz));
      // Solid level cave floor (stone/dirt)
      setBlockId(buffers, x, caveFloorY - 1, z, depthFrac > 0.35 ? BlockId.Stone : BlockId.Dirt);
      setBlockId(buffers, x, caveFloorY - 2, z, BlockId.Stone);
      for (let y = caveFloorY; y <= localCeiling; y++) {
        setBlockId(buffers, x, y, z, BlockId.Air);
      }
    }
  }

  // Sculpt a gentle walkable apron outside the cave mouth sloping smoothly down to the valley terrace
  for (let x = caveMouthX + 1; x <= caveMouthX + 11; x++) {
    const t = (x - caveMouthX) / 11; // 0..1 moving east away from cave mouth
    const halfW = 7 - t * 2;
    for (let z = caveCenterZ - 7; z <= caveCenterZ + 7; z++) {
      if (Math.abs(z - caveCenterZ) > halfW) continue;
      const naturalH = surfaceHeights[(z << 9) | x]!;
      const rampH = Math.round((caveFloorY - 1) * (1 - t) + naturalH * t);
      for (let y = Math.min(naturalH, rampH) - 2; y <= rampH; y++) {
        setBlockId(buffers, x, y, z, y === rampH ? (t < 0.35 ? BlockId.Dirt : BlockId.Grass) : BlockId.Stone);
      }
      for (let y = rampH + 1; y <= Math.max(naturalH, caveFloorY + 6); y++) {
        setBlockId(buffers, x, y, z, BlockId.Air);
      }
      surfaceHeights[(z << 9) | x] = rampH;
    }
  }

  // 5. Carve secondary 3D rock shelters / shallow overhangs along steep hillsides across the valley
  for (let i = 0; i < 10; i++) {
    const sx = prng.nextInt(56, WORLD_X - 57);
    const sz = prng.nextInt(56, WORLD_Z - 57);
    if (Math.hypot(sx - caveMouthX, sz - caveCenterZ) < 36) continue;
    const sh = surfaceHeights[(sz << 9) | sx]!;
    if (sh < waterLevel + 6 || sh > 64 || slopes[(sz << 9) | sx]! < 2) continue;

    // Carve an irregular 3D overhang pocket into the uphill side
    const rx = prng.nextInt(4, 6);
    const rz = prng.nextInt(4, 6);
    const ry = 3;
    const floorY = sh - 2;
    for (let dy = 0; dy <= ry; dy++) {
      for (let dz = -rz; dz <= rz; dz++) {
        for (let dx = -rx; dx <= rx; dx++) {
          const e = (dx * dx) / (rx * rx) + (dz * dz) / (rz * rz) + (dy * dy) / ((ry + 0.5) * (ry + 0.5));
          if (e <= 1.0) {
            setBlockId(buffers, sx + dx, floorY + dy, sz + dz, BlockId.Air);
          }
        }
      }
    }
  }

  // 6. Scatter varied trees (tall mountain conifers + broadleaf valley trees), boulders, flint seams, and berry bushes
  for (let i = 0; i < 620; i++) {
    const tx = prng.nextInt(28, WORLD_X - 29);
    const tz = prng.nextInt(28, WORLD_Z - 29);
    const h = surfaceHeights[(tz << 9) | tx]!;
    const slope = slopes[(tz << 9) | tx]!;
    if (h <= waterLevel + 1 || h >= 70) continue;
    // Keep starting cave bluff, mouth, and apron clear
    if (tx >= caveBackX - 6 && tx <= caveMouthX + 14 && Math.abs(tz - caveCenterZ) < 14) continue;

    const roll = prng.nextFloat();
    if (roll < 0.56 && slope <= 2) {
      if (h >= 40) {
        // Tall mountain conifer (6-9 voxel trunk, tiered conical canopy)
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
        // Broadleaf valley tree (4-7 voxel trunk, wider rounded crown)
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
    } else if (roll < 0.72 && slope <= 2) {
      setBlockId(buffers, tx, h + 1, tz, BlockId.BerryBush);
    } else if (roll < 0.86) {
      setBlockId(buffers, tx, h, tz, BlockId.FlintDeposit);
    } else if (slope <= 2) {
      // Natural stone boulder outcrop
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

  // 7. Furnish the starting hillside cave camp: hearth near the mouth, cache pit, and dry bedding inside
  const campX = caveMouthX - 3; // Sheltered just inside the cave overhang
  const campZ = caveCenterZ;
  const campY = caveFloorY;

  setBlockId(buffers, campX, campY, campZ, BlockId.HearthLit);
  registerHearth(overlays, campX, campY, campZ, true, 12_000);

  setBlockId(buffers, campX - 2, campY - 1, campZ - 3, BlockId.CachePit);
  registerStorageNode(overlays, campX - 2, campY - 1, campZ - 3, StorageKind.CachePit, 0);

  // Lay paleolithic bedding deeper inside the dry cave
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
