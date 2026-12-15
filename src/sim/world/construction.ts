import {
  BlockId,
  isBlockFluid,
  isBlockSolid,
  isSoftEarthDiggable,
} from "../blocks.ts";
import { WeatherKind } from "../clock.ts";
import {
  getBlockId,
  inBounds,
  voxelIndex,
  type WorldBuffers,
} from "./buffers.ts";
import type { ChunkTracker } from "./chunks.ts";
import { setVoxelAndRelight } from "./lighting.ts";
import {
  StructureKind,
  type StructureRecord,
  type WorldOverlays,
} from "./overlays.ts";

export interface ConstructionResult {
  readonly ok: boolean;
  readonly reason?: string;
}

function structureKindToBlockId(kind: StructureKind): BlockId {
  switch (kind) {
    case StructureKind.DryStoneWall: return BlockId.DryStoneWall;
    case StructureKind.LeanToCanopy: return BlockId.LeanToCanopy;
    case StructureKind.ThornBarrier: return BlockId.ThornBarrier;
    case StructureKind.LogCrossing: return BlockId.LogCrossing;
    case StructureKind.Bedding: return BlockId.Bedding;
  }
}

/**
 * Soft-earth Paleolithic excavation: allows digging Dirt, Grass, Sand, Clay, and Snow.
 * Strictly rejects solid Stone bedrock.
 */
export function digSoftEarth(
  buffers: WorldBuffers,
  chunks: ChunkTracker | null,
  overlays: WorldOverlays,
  x: number,
  y: number,
  z: number,
): ConstructionResult {
  if (!inBounds(x, y, z) || y <= 1) return { ok: false, reason: "out_of_bounds" };
  const cur = getBlockId(buffers, x, y, z);
  if (cur === BlockId.Air) return { ok: false, reason: "already_air" };
  if (!isSoftEarthDiggable(cur)) return { ok: false, reason: "not_soft_earth" };

  setVoxelAndRelight(buffers, chunks, x, y, z, BlockId.Air);
  overlays.structures.delete(voxelIndex(x, y, z));
  return { ok: true };
}

/**
 * Strictly Paleolithic construction with grounded physical constraints:
 * - DryStoneWall: grounded, max 2 voxels tall (no castles/towers)
 * - LeanToCanopy: requires solid support within 2 horizontal voxels (no floating sky-bridges)
 * - ThornBarrier: grounded
 * - LogCrossing: placed in Water or adjacent to solid ground/crossing
 * - Bedding: placed on dry solid floor
 */
export function buildStructure(
  buffers: WorldBuffers,
  chunks: ChunkTracker | null,
  overlays: WorldOverlays,
  kind: StructureKind,
  x: number,
  y: number,
  z: number,
  builderId: number,
  ownerId: number,
  currentTick: number,
): ConstructionResult {
  if (!inBounds(x, y, z) || y <= 0 || y >= 126) return { ok: false, reason: "out_of_bounds" };

  const cur = getBlockId(buffers, x, y, z);
  const below = getBlockId(buffers, x, y - 1, z);

  if (kind === StructureKind.LogCrossing) {
    if (cur !== BlockId.Air && cur !== BlockId.Water) {
      return { ok: false, reason: "occupied" };
    }
    const supported =
      isBlockSolid(below) ||
      isBlockSolid(getBlockId(buffers, x + 1, y, z)) ||
      isBlockSolid(getBlockId(buffers, x - 1, y, z)) ||
      isBlockSolid(getBlockId(buffers, x, y, z + 1)) ||
      isBlockSolid(getBlockId(buffers, x, y, z - 1)) ||
      isBlockSolid(getBlockId(buffers, x + 1, y - 1, z)) ||
      isBlockSolid(getBlockId(buffers, x - 1, y - 1, z)) ||
      isBlockSolid(getBlockId(buffers, x, y - 1, z + 1)) ||
      isBlockSolid(getBlockId(buffers, x, y - 1, z - 1));
    if (!supported) return { ok: false, reason: "needs_bank_support" };
  } else {
    if (cur !== BlockId.Air) return { ok: false, reason: "occupied" };
  }

  switch (kind) {
    case StructureKind.DryStoneWall: {
      if (!isBlockSolid(below)) return { ok: false, reason: "must_be_grounded" };
      // Max 2 voxels high (reject 3rd stacked DryStoneWall)
      if (below === BlockId.DryStoneWall && getBlockId(buffers, x, y - 2, z) === BlockId.DryStoneWall) {
        return { ok: false, reason: "max_wall_height_exceeded" };
      }
      break;
    }
    case StructureKind.LeanToCanopy: {
      // Must have a solid support (Log, Stone, DryStoneWall, or supported LeanToCanopy) within 2 horizontal voxels
      let hasSupport = isBlockSolid(below);
      for (let dz = -2; dz <= 2 && !hasSupport; dz++) {
        for (let dx = -2; dx <= 2 && !hasSupport; dx++) {
          if (dx === 0 && dz === 0) continue;
          const bSame = getBlockId(buffers, x + dx, y, z + dz);
          const bBelow = getBlockId(buffers, x + dx, y - 1, z + dz);
          if (isBlockSolid(bSame) || isBlockSolid(bBelow)) {
            hasSupport = true;
          }
        }
      }
      if (!hasSupport) return { ok: false, reason: "unsupported_canopy" };
      break;
    }
    case StructureKind.ThornBarrier: {
      if (!isBlockSolid(below)) return { ok: false, reason: "must_be_grounded" };
      break;
    }
    case StructureKind.Bedding: {
      if (!isBlockSolid(below) || isBlockFluid(below)) {
        return { ok: false, reason: "requires_dry_floor" };
      }
      break;
    }
    case StructureKind.LogCrossing:
      break;
  }

  const blockId = structureKindToBlockId(kind);
  setVoxelAndRelight(buffers, chunks, x, y, z, blockId);

  const record: StructureRecord = {
    x,
    y,
    z,
    kind,
    integrity: 255,
    ownerId,
    creatorId: builderId,
    lastMaintainedTick: currentTick,
  };
  overlays.structures.set(voxelIndex(x, y, z), record);
  return { ok: true };
}

/** Restores structural integrity to 255. */
export function repairStructure(
  overlays: WorldOverlays,
  x: number,
  y: number,
  z: number,
  currentTick: number,
): boolean {
  if (!inBounds(x, y, z)) return false;
  const rec = overlays.structures.get(voxelIndex(x, y, z));
  if (!rec) return false;
  rec.integrity = 255;
  rec.lastMaintainedTick = currentTick;
  return true;
}

/**
 * Steps 1 Hz structural weathering & erosion.
 * Organic structures decay sharply in Rain/Storm; hitting 0 integrity collapses
 * the structure back to AIR (dirtying chunks and restoring skylight).
 */
export function stepStructureDecay(
  buffers: WorldBuffers,
  chunks: ChunkTracker | null,
  overlays: WorldOverlays,
  weather: WeatherKind,
  dtSeconds = 1.0,
): number {
  let collapsed = 0;
  const rainMult = weather === WeatherKind.Storm ? 5.0 : weather === WeatherKind.Rain ? 3.0 : weather === WeatherKind.Snow ? 1.8 : 1.0;

  for (const [idx, rec] of overlays.structures) {
    let baseRate: number;
    switch (rec.kind) {
      case StructureKind.DryStoneWall:
        baseRate = 0.015 * (weather === WeatherKind.Storm ? 3.0 : 1.0);
        break;
      case StructureKind.LogCrossing:
        baseRate = 0.06 * (weather === WeatherKind.Storm ? 2.5 : 1.0);
        break;
      case StructureKind.LeanToCanopy:
      case StructureKind.ThornBarrier:
      case StructureKind.Bedding:
        baseRate = 0.15 * rainMult;
        break;
    }

    rec.integrity -= baseRate * dtSeconds;
    if (rec.integrity <= 0) {
      overlays.structures.delete(idx);
      setVoxelAndRelight(buffers, chunks, rec.x, rec.y, rec.z, BlockId.Air);
      collapsed++;
    }
  }

  return collapsed;
}
