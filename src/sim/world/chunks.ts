import { inBounds } from "./buffers.ts";

export const CHUNK_SIZE = 16;
export const CHUNKS_X = 32;
export const CHUNKS_Z = 32;
export const CHUNKS_Y = 8;
export const CHUNK_COUNT = 8192;

export interface ChunkTracker {
  dirtyFlags: Uint8Array; // 1 = needs remesh, 0 = clean (8 KB)
  dirtyQueue: Uint16Array; // Compact FIFO/set of dirty chunk indices
  dirtyCount: number;
}

export const chunkInBounds = (cx: number, cy: number, cz: number): boolean =>
  ((cx | cz) >>> 5) === 0 && (cy >>> 3) === 0;

export const chunkIndex = (cx: number, cy: number, cz: number): number =>
  (cy << 10) | (cz << 5) | cx;

export function decodeChunkIndex(idx: number): { cx: number; cy: number; cz: number } {
  return {
    cx: idx & 0x1f,
    cz: (idx >>> 5) & 0x1f,
    cy: (idx >>> 10) & 0x07,
  };
}

export function createChunkTracker(): ChunkTracker {
  return {
    dirtyFlags: new Uint8Array(CHUNK_COUNT),
    dirtyQueue: new Uint16Array(CHUNK_COUNT),
    dirtyCount: 0,
  };
}

export function markChunkDirty(tracker: ChunkTracker, cx: number, cy: number, cz: number): void {
  if (!chunkInBounds(cx, cy, cz)) return;
  const idx = chunkIndex(cx, cy, cz);
  if (tracker.dirtyFlags[idx] === 0) {
    tracker.dirtyFlags[idx] = 1;
    tracker.dirtyQueue[tracker.dirtyCount++] = idx;
  }
}

/**
 * Marks the owning chunk dirty, plus any adjacent chunks (including diagonals for vertex AO)
 * whenever any local coordinate (coord & 15) lies on 0 or 15, clamped to world bounds.
 */
export function markVoxelDirty(tracker: ChunkTracker, x: number, y: number, z: number): void {
  if (!inBounds(x, y, z)) return;
  const cx = x >>> 4;
  const cy = y >>> 4;
  const cz = z >>> 4;
  const lx = x & 15;
  const ly = y & 15;
  const lz = z & 15;

  const dxStart = lx === 0 ? -1 : 0;
  const dxEnd = lx === 15 ? 1 : 0;
  const dyStart = ly === 0 ? -1 : 0;
  const dyEnd = ly === 15 ? 1 : 0;
  const dzStart = lz === 0 ? -1 : 0;
  const dzEnd = lz === 15 ? 1 : 0;

  for (let dy = dyStart; dy <= dyEnd; dy++) {
    const ncy = cy + dy;
    if ((ncy >>> 3) !== 0) continue;
    for (let dz = dzStart; dz <= dzEnd; dz++) {
      const ncz = cz + dz;
      if ((ncz >>> 5) !== 0) continue;
      for (let dx = dxStart; dx <= dxEnd; dx++) {
        const ncx = cx + dx;
        if ((ncx >>> 5) !== 0) continue;
        const idx = chunkIndex(ncx, ncy, ncz);
        if (tracker.dirtyFlags[idx] === 0) {
          tracker.dirtyFlags[idx] = 1;
          tracker.dirtyQueue[tracker.dirtyCount++] = idx;
        }
      }
    }
  }
}

/** Drains all queued dirty chunk indices and resets dirtyFlags to 0. */
export function drainDirtyChunks(tracker: ChunkTracker): Uint16Array {
  const count = tracker.dirtyCount;
  const result = tracker.dirtyQueue.slice(0, count);
  for (let i = 0; i < count; i++) {
    tracker.dirtyFlags[result[i]!] = 0;
  }
  tracker.dirtyCount = 0;
  return result;
}

export function clearDirtyChunks(tracker: ChunkTracker): void {
  for (let i = 0; i < tracker.dirtyCount; i++) {
    tracker.dirtyFlags[tracker.dirtyQueue[i]!] = 0;
  }
  tracker.dirtyCount = 0;
}
