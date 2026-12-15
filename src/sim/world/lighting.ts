import { getBlockEmission, isBlockOpaque } from "../blocks.ts";
import {
  BLOCK_ID_MASK,
  BLOCKLIGHT_MASK,
  SKYLIGHT_MASK,
  SKYLIGHT_SHIFT,
  WORLD_X,
  WORLD_Y,
  WORLD_Z,
  inBounds,
  setBlockId,
  setMetadata,
  voxelIndex,
  type WorldBuffers,
} from "./buffers.ts";
import { markVoxelDirty, type ChunkTracker } from "./chunks.ts";

const Y_STRIDE = 1 << 18; // 262,144
const Z_STRIDE = 1 << 9;  // 512

/** Power-of-2 circular ring buffer queue — zero copyWithin, zero GC churn. */
class RingQueue {
  private data: Int32Array;
  private mask: number;
  private head = 0;
  private tail = 0;
  private count = 0;

  constructor(initialPowerOf2 = 65536) {
    this.data = new Int32Array(initialPowerOf2);
    this.mask = initialPowerOf2 - 1;
  }

  get length(): number {
    return this.count;
  }

  push(val: number): void {
    if (this.count >= this.data.length) {
      const oldLen = this.data.length;
      const newLen = oldLen << 1;
      const next = new Int32Array(newLen);
      for (let i = 0; i < this.count; i++) {
        next[i] = this.data[(this.head + i) & this.mask]!;
      }
      this.data = next;
      this.mask = newLen - 1;
      this.head = 0;
      this.tail = this.count;
    }
    this.data[this.tail] = val;
    this.tail = (this.tail + 1) & this.mask;
    this.count++;
  }

  shift(): number {
    const v = this.data[this.head]!;
    this.head = (this.head + 1) & this.mask;
    this.count--;
    return v;
  }

  reset(): void {
    this.head = 0;
    this.tail = 0;
    this.count = 0;
  }
}

const skyAddQ = new RingQueue(65536);
const skyRemIdxQ = new RingQueue(65536);
const skyRemValQ = new RingQueue(65536);

const blkAddQ = new RingQueue(32768);
const blkRemIdxQ = new RingQueue(32768);
const blkRemValQ = new RingQueue(32768);

// Reusable 256 KB column-blocked mask for cache-friendly Y-major skylight init
const skyBlockedMask = new Uint8Array(WORLD_X * WORLD_Z);

/**
 * Cache-friendly Y-major full-world skylight initialization:
 * Sweeps y = 127 down to 0 sequentially (zero 262 KB column striding),
 * tracking opaque columns in a 256 KB L2-resident mask and seeding BFS
 * only along sunlit boundaries bordering shaded non-opaque cavities.
 */
export function initSkylight(buffers: WorldBuffers, assumeClear = false): void {
  const { voxels, light } = buffers;
  if (!assumeClear) {
    for (let i = 0; i < light.length; i++) {
      light[i] = light[i]! & BLOCKLIGHT_MASK;
    }
  }

  skyBlockedMask.fill(0);
  skyAddQ.reset();

  for (let y = WORLD_Y - 1; y >= 0; y--) {
    const yBase = y << 18;
    for (let z = 0; z < WORLD_Z; z++) {
      const colRow = z << 9;
      const rowBase = yBase | colRow;
      for (let x = 0; x < WORLD_X; x++) {
        const col = colRow | x;
        if (skyBlockedMask[col] === 1) continue;
        const idx = rowBase | x;
        if (isBlockOpaque(voxels[idx]! & BLOCK_ID_MASK)) {
          skyBlockedMask[col] = 1;
        } else {
          light[idx] = (light[idx]! & BLOCKLIGHT_MASK) | (15 << SKYLIGHT_SHIFT);
        }
      }
    }

    // Enqueue sunlit voxels on this slice that border a blocked non-opaque neighbor
    for (let z = 0; z < WORLD_Z; z++) {
      const colRow = z << 9;
      const rowBase = yBase | colRow;
      for (let x = 0; x < WORLD_X; x++) {
        const col = colRow | x;
        if (skyBlockedMask[col] === 1) continue;
        const idx = rowBase | x;
        if (
          (x > 0 && skyBlockedMask[col - 1] === 1 && !isBlockOpaque(voxels[idx - 1]! & BLOCK_ID_MASK)) ||
          (x < WORLD_X - 1 && skyBlockedMask[col + 1] === 1 && !isBlockOpaque(voxels[idx + 1]! & BLOCK_ID_MASK)) ||
          (z > 0 && skyBlockedMask[col - Z_STRIDE] === 1 && !isBlockOpaque(voxels[idx - Z_STRIDE]! & BLOCK_ID_MASK)) ||
          (z < WORLD_Z - 1 && skyBlockedMask[col + Z_STRIDE] === 1 && !isBlockOpaque(voxels[idx + Z_STRIDE]! & BLOCK_ID_MASK))
        ) {
          skyAddQ.push(idx);
        }
      }
    }
  }

  propagateSkylightBFS(buffers, null);
}

function propagateSkylightBFS(buffers: WorldBuffers, tracker: ChunkTracker | null): void {
  const { voxels, light } = buffers;
  while (skyAddQ.length > 0) {
    const idx = skyAddQ.shift();
    const level = (light[idx]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT;
    if (level <= 1) continue;

    const x = idx & 0x1ff;
    const z = (idx >>> 9) & 0x1ff;
    const y = (idx >>> 18) & 0x7f;
    const nextSide = level - 1;

    // +X
    if (x < WORLD_X - 1) {
      const nIdx = idx + 1;
      if (!isBlockOpaque(voxels[nIdx]! & BLOCK_ID_MASK) && ((light[nIdx]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) < nextSide) {
        light[nIdx] = (light[nIdx]! & BLOCKLIGHT_MASK) | (nextSide << SKYLIGHT_SHIFT);
        skyAddQ.push(nIdx);
        if (tracker) markVoxelDirty(tracker, x + 1, y, z);
      }
    }
    // -X
    if (x > 0) {
      const nIdx = idx - 1;
      if (!isBlockOpaque(voxels[nIdx]! & BLOCK_ID_MASK) && ((light[nIdx]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) < nextSide) {
        light[nIdx] = (light[nIdx]! & BLOCKLIGHT_MASK) | (nextSide << SKYLIGHT_SHIFT);
        skyAddQ.push(nIdx);
        if (tracker) markVoxelDirty(tracker, x - 1, y, z);
      }
    }
    // +Z
    if (z < WORLD_Z - 1) {
      const nIdx = idx + Z_STRIDE;
      if (!isBlockOpaque(voxels[nIdx]! & BLOCK_ID_MASK) && ((light[nIdx]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) < nextSide) {
        light[nIdx] = (light[nIdx]! & BLOCKLIGHT_MASK) | (nextSide << SKYLIGHT_SHIFT);
        skyAddQ.push(nIdx);
        if (tracker) markVoxelDirty(tracker, x, y, z + 1);
      }
    }
    // -Z
    if (z > 0) {
      const nIdx = idx - Z_STRIDE;
      if (!isBlockOpaque(voxels[nIdx]! & BLOCK_ID_MASK) && ((light[nIdx]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) < nextSide) {
        light[nIdx] = (light[nIdx]! & BLOCKLIGHT_MASK) | (nextSide << SKYLIGHT_SHIFT);
        skyAddQ.push(nIdx);
        if (tracker) markVoxelDirty(tracker, x, y, z - 1);
      }
    }
    // +Y
    if (y < WORLD_Y - 1) {
      const nIdx = idx + Y_STRIDE;
      if (!isBlockOpaque(voxels[nIdx]! & BLOCK_ID_MASK) && ((light[nIdx]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) < nextSide) {
        light[nIdx] = (light[nIdx]! & BLOCKLIGHT_MASK) | (nextSide << SKYLIGHT_SHIFT);
        skyAddQ.push(nIdx);
        if (tracker) markVoxelDirty(tracker, x, y + 1, z);
      }
    }
    // -Y (skylight 15 propagates downward without attenuation)
    if (y > 0) {
      const nIdx = idx - Y_STRIDE;
      const nextDown = level === 15 ? 15 : nextSide;
      if (!isBlockOpaque(voxels[nIdx]! & BLOCK_ID_MASK) && ((light[nIdx]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) < nextDown) {
        light[nIdx] = (light[nIdx]! & BLOCKLIGHT_MASK) | (nextDown << SKYLIGHT_SHIFT);
        skyAddQ.push(nIdx);
        if (tracker) markVoxelDirty(tracker, x, y - 1, z);
      }
    }
  }
}

function removeSkylightAt(buffers: WorldBuffers, tracker: ChunkTracker | null, sx: number, sy: number, sz: number): void {
  const { light } = buffers;
  const startIdx = voxelIndex(sx, sy, sz);
  const startVal = (light[startIdx]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT;
  if (startVal === 0) return;

  skyRemIdxQ.reset();
  skyRemValQ.reset();
  skyAddQ.reset();

  light[startIdx] = light[startIdx]! & BLOCKLIGHT_MASK;
  if (tracker) markVoxelDirty(tracker, sx, sy, sz);
  skyRemIdxQ.push(startIdx);
  skyRemValQ.push(startVal);

  const checkNeighbor = (nIdx: number, nx: number, ny: number, nz: number, oldVal: number, isDown: boolean): void => {
    const nVal = (light[nIdx]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT;
    if (nVal === 0) return;
    if ((isDown && oldVal === 15 && nVal === 15) || nVal < oldVal) {
      light[nIdx] = light[nIdx]! & BLOCKLIGHT_MASK;
      if (tracker) markVoxelDirty(tracker, nx, ny, nz);
      skyRemIdxQ.push(nIdx);
      skyRemValQ.push(nVal);
    } else {
      skyAddQ.push(nIdx);
    }
  };

  while (skyRemIdxQ.length > 0) {
    const idx = skyRemIdxQ.shift();
    const oldVal = skyRemValQ.shift();
    const x = idx & 0x1ff;
    const z = (idx >>> 9) & 0x1ff;
    const y = (idx >>> 18) & 0x7f;

    if (x < WORLD_X - 1) checkNeighbor(idx + 1, x + 1, y, z, oldVal, false);
    if (x > 0) checkNeighbor(idx - 1, x - 1, y, z, oldVal, false);
    if (z < WORLD_Z - 1) checkNeighbor(idx + Z_STRIDE, x, y, z + 1, oldVal, false);
    if (z > 0) checkNeighbor(idx - Z_STRIDE, x, y, z - 1, oldVal, false);
    if (y < WORLD_Y - 1) checkNeighbor(idx + Y_STRIDE, x, y + 1, z, oldVal, false);
    if (y > 0) checkNeighbor(idx - Y_STRIDE, x, y - 1, z, oldVal, true);
  }

  propagateSkylightBFS(buffers, tracker);
}

function restoreSkylightAt(buffers: WorldBuffers, tracker: ChunkTracker | null, x: number, y: number, z: number): void {
  const { light } = buffers;
  skyAddQ.reset();

  const idx = voxelIndex(x, y, z);
  const aboveHasFullSky =
    y === WORLD_Y - 1 ||
    (((light[idx + Y_STRIDE]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) === 15);

  if (aboveHasFullSky) {
    light[idx] = (light[idx]! & BLOCKLIGHT_MASK) | (15 << SKYLIGHT_SHIFT);
    if (tracker) markVoxelDirty(tracker, x, y, z);
    skyAddQ.push(idx);
  }

  if (x < WORLD_X - 1 && ((light[idx + 1]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) > 1) skyAddQ.push(idx + 1);
  if (x > 0 && ((light[idx - 1]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) > 1) skyAddQ.push(idx - 1);
  if (z < WORLD_Z - 1 && ((light[idx + Z_STRIDE]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) > 1) skyAddQ.push(idx + Z_STRIDE);
  if (z > 0 && ((light[idx - Z_STRIDE]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) > 1) skyAddQ.push(idx - Z_STRIDE);
  if (y < WORLD_Y - 1 && ((light[idx + Y_STRIDE]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) > 1) skyAddQ.push(idx + Y_STRIDE);
  if (y > 0 && ((light[idx - Y_STRIDE]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) > 1) skyAddQ.push(idx - Y_STRIDE);

  propagateSkylightBFS(buffers, tracker);
}

function propagateBlocklightBFS(buffers: WorldBuffers, tracker: ChunkTracker | null): void {
  const { voxels, light } = buffers;
  while (blkAddQ.length > 0) {
    const idx = blkAddQ.shift();
    const level = light[idx]! & BLOCKLIGHT_MASK;
    if (level <= 1) continue;

    const x = idx & 0x1ff;
    const z = (idx >>> 9) & 0x1ff;
    const y = (idx >>> 18) & 0x7f;
    const nextLevel = level - 1;

    if (x < WORLD_X - 1) {
      const nIdx = idx + 1;
      if ((light[nIdx]! & BLOCKLIGHT_MASK) < nextLevel && !isBlockOpaque(voxels[nIdx]! & BLOCK_ID_MASK)) {
        light[nIdx] = (light[nIdx]! & SKYLIGHT_MASK) | nextLevel;
        blkAddQ.push(nIdx);
        if (tracker) markVoxelDirty(tracker, x + 1, y, z);
      }
    }
    if (x > 0) {
      const nIdx = idx - 1;
      if ((light[nIdx]! & BLOCKLIGHT_MASK) < nextLevel && !isBlockOpaque(voxels[nIdx]! & BLOCK_ID_MASK)) {
        light[nIdx] = (light[nIdx]! & SKYLIGHT_MASK) | nextLevel;
        blkAddQ.push(nIdx);
        if (tracker) markVoxelDirty(tracker, x - 1, y, z);
      }
    }
    if (z < WORLD_Z - 1) {
      const nIdx = idx + Z_STRIDE;
      if ((light[nIdx]! & BLOCKLIGHT_MASK) < nextLevel && !isBlockOpaque(voxels[nIdx]! & BLOCK_ID_MASK)) {
        light[nIdx] = (light[nIdx]! & SKYLIGHT_MASK) | nextLevel;
        blkAddQ.push(nIdx);
        if (tracker) markVoxelDirty(tracker, x, y, z + 1);
      }
    }
    if (z > 0) {
      const nIdx = idx - Z_STRIDE;
      if ((light[nIdx]! & BLOCKLIGHT_MASK) < nextLevel && !isBlockOpaque(voxels[nIdx]! & BLOCK_ID_MASK)) {
        light[nIdx] = (light[nIdx]! & SKYLIGHT_MASK) | nextLevel;
        blkAddQ.push(nIdx);
        if (tracker) markVoxelDirty(tracker, x, y, z - 1);
      }
    }
    if (y < WORLD_Y - 1) {
      const nIdx = idx + Y_STRIDE;
      if ((light[nIdx]! & BLOCKLIGHT_MASK) < nextLevel && !isBlockOpaque(voxels[nIdx]! & BLOCK_ID_MASK)) {
        light[nIdx] = (light[nIdx]! & SKYLIGHT_MASK) | nextLevel;
        blkAddQ.push(nIdx);
        if (tracker) markVoxelDirty(tracker, x, y + 1, z);
      }
    }
    if (y > 0) {
      const nIdx = idx - Y_STRIDE;
      if ((light[nIdx]! & BLOCKLIGHT_MASK) < nextLevel && !isBlockOpaque(voxels[nIdx]! & BLOCK_ID_MASK)) {
        light[nIdx] = (light[nIdx]! & SKYLIGHT_MASK) | nextLevel;
        blkAddQ.push(nIdx);
        if (tracker) markVoxelDirty(tracker, x, y - 1, z);
      }
    }
  }
}

/** Places a point blocklight source (1..15) and BFS-propagates Manhattan decay. */
export function addBlocklight(
  buffers: WorldBuffers,
  tracker: ChunkTracker | null,
  x: number,
  y: number,
  z: number,
  level: number,
): void {
  if (!inBounds(x, y, z)) return;
  const clamped = Math.max(0, Math.min(15, level | 0));
  if (clamped === 0) return;

  const idx = voxelIndex(x, y, z);
  const cur = buffers.light[idx]! & BLOCKLIGHT_MASK;
  if (clamped <= cur) return;

  blkAddQ.reset();
  buffers.light[idx] = (buffers.light[idx]! & SKYLIGHT_MASK) | clamped;
  if (tracker) markVoxelDirty(tracker, x, y, z);
  blkAddQ.push(idx);
  propagateBlocklightBFS(buffers, tracker);
}

/** Removes blocklight at (x, y, z) using two-queue BFS with zero ghost light and zero allocations. */
export function removeBlocklight(
  buffers: WorldBuffers,
  tracker: ChunkTracker | null,
  sx: number,
  sy: number,
  sz: number,
): void {
  if (!inBounds(sx, sy, sz)) return;
  const { voxels, light } = buffers;
  const startIdx = voxelIndex(sx, sy, sz);
  const startVal = light[startIdx]! & BLOCKLIGHT_MASK;
  if (startVal === 0) return;

  blkRemIdxQ.reset();
  blkRemValQ.reset();
  blkAddQ.reset();

  light[startIdx] = light[startIdx]! & SKYLIGHT_MASK;
  if (tracker) markVoxelDirty(tracker, sx, sy, sz);
  blkRemIdxQ.push(startIdx);
  blkRemValQ.push(startVal);

  const checkNeighbor = (nIdx: number, nx: number, ny: number, nz: number, oldVal: number): void => {
    const nVal = light[nIdx]! & BLOCKLIGHT_MASK;
    if (nVal === 0) return;
    const nEmission = getBlockEmission(voxels[nIdx]! & BLOCK_ID_MASK);
    if (nVal < oldVal && nEmission === 0) {
      light[nIdx] = light[nIdx]! & SKYLIGHT_MASK;
      if (tracker) markVoxelDirty(tracker, nx, ny, nz);
      blkRemIdxQ.push(nIdx);
      blkRemValQ.push(nVal);
    } else if (nVal >= oldVal || nEmission > 0) {
      blkAddQ.push(nIdx);
    }
  };

  while (blkRemIdxQ.length > 0) {
    const idx = blkRemIdxQ.shift();
    const oldVal = blkRemValQ.shift();
    const x = idx & 0x1ff;
    const z = (idx >>> 9) & 0x1ff;
    const y = (idx >>> 18) & 0x7f;

    if (x < WORLD_X - 1) checkNeighbor(idx + 1, x + 1, y, z, oldVal);
    if (x > 0) checkNeighbor(idx - 1, x - 1, y, z, oldVal);
    if (z < WORLD_Z - 1) checkNeighbor(idx + Z_STRIDE, x, y, z + 1, oldVal);
    if (z > 0) checkNeighbor(idx - Z_STRIDE, x, y, z - 1, oldVal);
    if (y < WORLD_Y - 1) checkNeighbor(idx + Y_STRIDE, x, y + 1, z, oldVal);
    if (y > 0) checkNeighbor(idx - Y_STRIDE, x, y - 1, z, oldVal);
  }

  propagateBlocklightBFS(buffers, tracker);
}

/**
 * Mutates a voxel, dirties affected chunks (with diagonal AO neighbors),
 * and updates skylight + blocklight via incremental BFS.
 */
export function setVoxelAndRelight(
  buffers: WorldBuffers,
  tracker: ChunkTracker | null,
  x: number,
  y: number,
  z: number,
  newBlockId: number,
  metadata?: number,
): boolean {
  if (!inBounds(x, y, z)) return false;
  const idx = voxelIndex(x, y, z);
  const oldBlockId = buffers.voxels[idx]! & BLOCK_ID_MASK;
  const oldOpaque = isBlockOpaque(oldBlockId);
  const newOpaque = isBlockOpaque(newBlockId);
  const oldEmission = getBlockEmission(oldBlockId);
  const newEmission = getBlockEmission(newBlockId);

  setBlockId(buffers, x, y, z, newBlockId);
  if (metadata !== undefined) {
    setMetadata(buffers, x, y, z, metadata);
  }
  if (tracker) {
    markVoxelDirty(tracker, x, y, z);
  }

  // Skylight update on opacity change
  if (!oldOpaque && newOpaque) {
    removeSkylightAt(buffers, tracker, x, y, z);
  } else if (oldOpaque && !newOpaque) {
    restoreSkylightAt(buffers, tracker, x, y, z);
  }

  // Blocklight update
  if (oldEmission > newEmission || (!oldOpaque && newOpaque)) {
    removeBlocklight(buffers, tracker, x, y, z);
  }
  if (newEmission > 0) {
    addBlocklight(buffers, tracker, x, y, z, newEmission);
  } else if (oldOpaque && !newOpaque) {
    blkAddQ.reset();
    if (x < WORLD_X - 1 && (buffers.light[idx + 1]! & BLOCKLIGHT_MASK) > 1) blkAddQ.push(idx + 1);
    if (x > 0 && (buffers.light[idx - 1]! & BLOCKLIGHT_MASK) > 1) blkAddQ.push(idx - 1);
    if (z < WORLD_Z - 1 && (buffers.light[idx + Z_STRIDE]! & BLOCKLIGHT_MASK) > 1) blkAddQ.push(idx + Z_STRIDE);
    if (z > 0 && (buffers.light[idx - Z_STRIDE]! & BLOCKLIGHT_MASK) > 1) blkAddQ.push(idx - Z_STRIDE);
    if (y < WORLD_Y - 1 && (buffers.light[idx + Y_STRIDE]! & BLOCKLIGHT_MASK) > 1) blkAddQ.push(idx + Y_STRIDE);
    if (y > 0 && (buffers.light[idx - Y_STRIDE]! & BLOCKLIGHT_MASK) > 1) blkAddQ.push(idx - Y_STRIDE);
    propagateBlocklightBFS(buffers, tracker);
  }

  return true;
}
