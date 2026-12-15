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

function fbm2D(x: number, z: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < 4; i++) {
    sum += valueNoise2D(x * freq, z * freq, seed + i * 1013) * amp;
    freq *= 2;
    amp *= 0.5;
  }
  return sum;
}

/**
 * Generates a bounded 512 x 512 x 128 Stone Age valley:
 * - Steep east/west mountain ridges enclosing the valley
 * - North & south valley entry corridors (used by rival warbands)
 * - Winding river down the valley floor
 * - Shallow caves/overhangs, timber, flint deposits, berry bushes
 * - Central camp hearth and communal cache pit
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

  // 1. Compute 2D heightmap first
  for (let z = 0; z < WORLD_Z; z++) {
    const riverCenterX = 256 + Math.sin(z * 0.022) * 36 + Math.cos(z * 0.05) * 10;
    const dzNorm = Math.abs(z - 256) / 256;
    const rowOffset = z << 9;

    for (let x = 0; x < WORLD_X; x++) {
      const dxNorm = Math.abs(x - 256) / 256;
      const ridgeHeight = Math.pow(dxNorm, 2.4) * 58;
      const inCorridor = Math.abs(x - 256) < 42;
      const endWall = inCorridor ? 0 : Math.pow(Math.max(0, dzNorm - 0.72) / 0.28, 2.0) * 44;

      const hills = fbm2D(x * 0.015, z * 0.015, seed) * 18;
      const riverDist = Math.abs(x - riverCenterX);
      const riverCarve = riverDist < 12 ? (1 - riverDist / 12) * 9 : 0;

      const rawH = Math.round(24 + ridgeHeight + endWall + hills - riverCarve);
      const h = Math.max(4, Math.min(WORLD_Y - 10, rawH));
      surfaceHeights[rowOffset | x] = h;
      if (h > maxH) maxH = h;
    }
  }

  // 2. Fill voxels in strictly Y-major sequential memory order (zero 262 KB striding)
  for (let y = 0; y <= maxH; y++) {
    const yBase = y << 18;
    for (let z = 0; z < WORLD_Z; z++) {
      const colRow = z << 9;
      const rowBase = yBase | colRow;
      for (let x = 0; x < WORLD_X; x++) {
        const h = surfaceHeights[colRow | x]!;
        if (y <= h) {
          if (y === h) {
            voxels[rowBase | x] = h <= waterLevel + 1 ? BlockId.Sand : h >= 66 ? BlockId.Snow : BlockId.Grass;
          } else if (y >= h - 3) {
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

  // Scatter trees, flint deposits, and berry bushes on valley floor
  for (let i = 0; i < 420; i++) {
    const tx = prng.nextInt(32, WORLD_X - 33);
    const tz = prng.nextInt(32, WORLD_Z - 33);
    const h = surfaceHeights[(tz << 9) | tx]!;
    if (h <= waterLevel + 2 || h >= 58) continue;
    // Keep camp clearing open
    if (Math.hypot(tx - 230, tz - 256) < 16) continue;

    const roll = prng.nextFloat();
    if (roll < 0.65) {
      // Simple voxel tree (trunk + canopy)
      const trunkH = prng.nextInt(4, 6);
      for (let dy = 1; dy <= trunkH; dy++) {
        setBlockId(buffers, tx, h + dy, tz, BlockId.Log);
      }
      for (let dy = trunkH - 1; dy <= trunkH + 1; dy++) {
        for (let dz = -2; dz <= 2; dz++) {
          for (let dx = -2; dx <= 2; dx++) {
            if (Math.abs(dx) + Math.abs(dz) > 3) continue;
            if (dx === 0 && dz === 0 && dy <= trunkH) continue;
            setBlockId(buffers, tx + dx, h + dy, tz + dz, BlockId.Leaves);
          }
        }
      }
    } else if (roll < 0.85) {
      setBlockId(buffers, tx, h + 1, tz, BlockId.BerryBush);
    } else {
      setBlockId(buffers, tx, h, tz, BlockId.FlintDeposit);
    }
  }

  // Camp center on west bank of river
  const campX = 228;
  const campZ = 256;
  const campY = surfaceHeights[(campZ << 9) | campX]! + 1;

  // Place lit central hearth & communal cache pit
  setBlockId(buffers, campX, campY, campZ, BlockId.HearthLit);
  registerHearth(overlays, campX, campY, campZ, true, 12_000);

  setBlockId(buffers, campX + 3, campY - 1, campZ, BlockId.CachePit);
  registerStorageNode(overlays, campX + 3, campY - 1, campZ, StorageKind.CachePit, 0);

  // Initialize skylight (fresh buffer: skip clearing pass) and hearth blocklight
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
