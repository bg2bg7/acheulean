import { getBlockEmission, isBlockOpaque } from "../blocks.ts";
import {
  BLOCK_ID_MASK,
  BLOCKLIGHT_MASK,
  SKYLIGHT_MASK,
  SKYLIGHT_SHIFT,
  WORLD_X,
  WORLD_Y,
  WORLD_Z,
  decodeVoxelIndex,
  inBounds,
  setBlockId,
  setMetadata,
  voxelIndex,
  type WorldBuffers,
} from "./buffers.ts";
import { markVoxelDirty, type ChunkTracker } from "./chunks.ts";

const DIRS: readonly (readonly [number, number, number])[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

class IntQueue {
  private data: Int32Array;
  private head = 0;
  private tail = 0;

  constructor(initialCapacity = 16384) {
    this.data = new Int32Array(initialCapacity);
  }

  get length(): number {
    return this.tail - this.head;
  }

  push(val: number): void {
    if (this.tail >= this.data.length) {
      if (this.head > 0) {
        const len = this.tail - this.head;
        this.data.copyWithin(0, this.head, this.tail);
        this.head = 0;
        this.tail = len;
      }
      if (this.tail >= this.data.length) {
        const next = new Int32Array(this.data.length * 2);
        next.set(this.data);
        this.data = next;
      }
    }
    this.data[this.tail++] = val;
  }

  shift(): number {
    return this.data[this.head++]!;
  }

  reset(): void {
    this.head = 0;
    this.tail = 0;
  }
}

const skyAddQ = new IntQueue(65536);
const skyRemIdxQ = new IntQueue(65536);
const skyRemValQ = new IntQueue(65536);

const blkAddQ = new IntQueue(32768);
const blkRemIdxQ = new IntQueue(32768);
const blkRemValQ = new IntQueue(32768);

/**
 * Full-world skylight initialization:
 * 1. Top-down pass fills unobstructed columns with skylight 15.
 * 2. Seeds BFS for voxels adjacent to shaded cavities/overhangs.
 */
export function initSkylight(buffers: WorldBuffers): void {
  const { voxels, light } = buffers;
  // Clear skylight bits while preserving blocklight
  for (let i = 0; i < light.length; i++) {
    light[i] = light[i]! & BLOCKLIGHT_MASK;
  }

  skyAddQ.reset();

  for (let z = 0; z < WORLD_Z; z++) {
    for (let x = 0; x < WORLD_X; x++) {
      for (let y = WORLD_Y - 1; y >= 0; y--) {
        const idx = voxelIndex(x, y, z);
        if (isBlockOpaque(voxels[idx]! & BLOCK_ID_MASK)) {
          break;
        }
        light[idx] = (light[idx]! & BLOCKLIGHT_MASK) | (15 << SKYLIGHT_SHIFT);
      }
    }
  }

  // Enqueue sunlit voxels that border a non-opaque voxel with skylight < 14
  for (let y = 0; y < WORLD_Y; y++) {
    for (let z = 0; z < WORLD_Z; z++) {
      for (let x = 0; x < WORLD_X; x++) {
        const idx = voxelIndex(x, y, z);
        if (((light[idx]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) !== 15) continue;
        let bordersDark = false;
        if (x > 0 && !isBlockOpaque(voxels[idx - 1]! & BLOCK_ID_MASK) && ((light[idx - 1]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) < 14) bordersDark = true;
        else if (x < WORLD_X - 1 && !isBlockOpaque(voxels[idx + 1]! & BLOCK_ID_MASK) && ((light[idx + 1]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) < 14) bordersDark = true;
        else if (z > 0 && !isBlockOpaque(voxels[idx - 512]! & BLOCK_ID_MASK) && ((light[idx - 512]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) < 14) bordersDark = true;
        else if (z < WORLD_Z - 1 && !isBlockOpaque(voxels[idx + 512]! & BLOCK_ID_MASK) && ((light[idx + 512]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) < 14) bordersDark = true;
        if (bordersDark) {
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
    const { x, y, z } = decodeVoxelIndex(idx);

    for (let d = 0; d < 6; d++) {
      const dir = DIRS[d]!;
      const nx = x + dir[0];
      const ny = y + dir[1];
      const nz = z + dir[2];
      if (!inBounds(nx, ny, nz)) continue;

      const nIdx = voxelIndex(nx, ny, nz);
      if (isBlockOpaque(voxels[nIdx]! & BLOCK_ID_MASK)) continue;

      // Skylight 15 propagates straight down without attenuation
      const nextLevel = (dir[1] === -1 && level === 15) ? 15 : level - 1;
      const curLevel = (light[nIdx]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT;
      if (nextLevel > curLevel) {
        light[nIdx] = (light[nIdx]! & BLOCKLIGHT_MASK) | (nextLevel << SKYLIGHT_SHIFT);
        skyAddQ.push(nIdx);
        if (tracker) markVoxelDirty(tracker, nx, ny, nz);
      }
    }
  }
}

function removeSkylightAt(buffers: WorldBuffers, tracker: ChunkTracker | null, x: number, y: number, z: number): void {
  const { voxels, light } = buffers;
  const startIdx = voxelIndex(x, y, z);
  const startVal = (light[startIdx]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT;
  if (startVal === 0) return;

  skyRemIdxQ.reset();
  skyRemValQ.reset();
  skyAddQ.reset();

  light[startIdx] = light[startIdx]! & BLOCKLIGHT_MASK;
  if (tracker) markVoxelDirty(tracker, x, y, z);
  skyRemIdxQ.push(startIdx);
  skyRemValQ.push(startVal);

  while (skyRemIdxQ.length > 0) {
    const idx = skyRemIdxQ.shift();
    const oldVal = skyRemValQ.shift();
    const pos = decodeVoxelIndex(idx);

    for (let d = 0; d < 6; d++) {
      const dir = DIRS[d]!;
      const nx = pos.x + dir[0];
      const ny = pos.y + dir[1];
      const nz = pos.z + dir[2];
      if (!inBounds(nx, ny, nz)) continue;

      const nIdx = voxelIndex(nx, ny, nz);
      const nVal = (light[nIdx]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT;
      if (nVal === 0) continue;

      const isDirectColumnDrop = dir[1] === -1 && oldVal === 15 && nVal === 15;
      if (isDirectColumnDrop || nVal < oldVal) {
        light[nIdx] = light[nIdx]! & BLOCKLIGHT_MASK;
        if (tracker) markVoxelDirty(tracker, nx, ny, nz);
        skyRemIdxQ.push(nIdx);
        skyRemValQ.push(nVal);
      } else {
        // Boundary light source >= oldVal survives and refills vacated space
        skyAddQ.push(nIdx);
      }
    }
  }

  propagateSkylightBFS(buffers, tracker);
}

function restoreSkylightAt(buffers: WorldBuffers, tracker: ChunkTracker | null, x: number, y: number, z: number): void {
  const { light } = buffers;
  skyAddQ.reset();

  const idx = voxelIndex(x, y, z);
  const aboveHasFullSky =
    y === WORLD_Y - 1 ||
    (((light[voxelIndex(x, y + 1, z)]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) === 15);

  if (aboveHasFullSky) {
    light[idx] = (light[idx]! & BLOCKLIGHT_MASK) | (15 << SKYLIGHT_SHIFT);
    if (tracker) markVoxelDirty(tracker, x, y, z);
    skyAddQ.push(idx);
  }

  for (let d = 0; d < 6; d++) {
    const dir = DIRS[d]!;
    const nx = x + dir[0];
    const ny = y + dir[1];
    const nz = z + dir[2];
    if (!inBounds(nx, ny, nz)) continue;
    const nIdx = voxelIndex(nx, ny, nz);
    if (((light[nIdx]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT) > 1) {
      skyAddQ.push(nIdx);
    }
  }

  propagateSkylightBFS(buffers, tracker);
}

function propagateBlocklightBFS(buffers: WorldBuffers, tracker: ChunkTracker | null): void {
  const { voxels, light } = buffers;
  while (blkAddQ.length > 0) {
    const idx = blkAddQ.shift();
    const level = light[idx]! & BLOCKLIGHT_MASK;
    if (level <= 1) continue;
    const pos = decodeVoxelIndex(idx);
    const nextLevel = level - 1;

    for (let d = 0; d < 6; d++) {
      const dir = DIRS[d]!;
      const nx = pos.x + dir[0];
      const ny = pos.y + dir[1];
      const nz = pos.z + dir[2];
      if (!inBounds(nx, ny, nz)) continue;

      const nIdx = voxelIndex(nx, ny, nz);
      if (isBlockOpaque(voxels[nIdx]! & BLOCK_ID_MASK)) continue;

      const curLevel = light[nIdx]! & BLOCKLIGHT_MASK;
      if (nextLevel > curLevel) {
        light[nIdx] = (light[nIdx]! & SKYLIGHT_MASK) | nextLevel;
        blkAddQ.push(nIdx);
        if (tracker) markVoxelDirty(tracker, nx, ny, nz);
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

/** Removes blocklight at (x, y, z) using two-queue BFS with zero ghost light. */
export function removeBlocklight(
  buffers: WorldBuffers,
  tracker: ChunkTracker | null,
  x: number,
  y: number,
  z: number,
): void {
  if (!inBounds(x, y, z)) return;
  const { voxels, light } = buffers;
  const startIdx = voxelIndex(x, y, z);
  const startVal = light[startIdx]! & BLOCKLIGHT_MASK;
  if (startVal === 0) return;

  blkRemIdxQ.reset();
  blkRemValQ.reset();
  blkAddQ.reset();

  light[startIdx] = light[startIdx]! & SKYLIGHT_MASK;
  if (tracker) markVoxelDirty(tracker, x, y, z);
  blkRemIdxQ.push(startIdx);
  blkRemValQ.push(startVal);

  while (blkRemIdxQ.length > 0) {
    const idx = blkRemIdxQ.shift();
    const oldVal = blkRemValQ.shift();
    const pos = decodeVoxelIndex(idx);

    for (let d = 0; d < 6; d++) {
      const dir = DIRS[d]!;
      const nx = pos.x + dir[0];
      const ny = pos.y + dir[1];
      const nz = pos.z + dir[2];
      if (!inBounds(nx, ny, nz)) continue;

      const nIdx = voxelIndex(nx, ny, nz);
      const nVal = light[nIdx]! & BLOCKLIGHT_MASK;
      if (nVal === 0) continue;

      // Check if neighbor itself is a blocklight emitter
      const nEmission = getBlockEmission(voxels[nIdx]! & BLOCK_ID_MASK);
      if (nVal < oldVal && nEmission === 0) {
        light[nIdx] = light[nIdx]! & SKYLIGHT_MASK;
        if (tracker) markVoxelDirty(tracker, nx, ny, nz);
        blkRemIdxQ.push(nIdx);
        blkRemValQ.push(nVal);
      } else if (nVal >= oldVal || nEmission > 0) {
        blkAddQ.push(nIdx);
      }
    }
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
    // Allow neighboring blocklights to flow into newly opened voxel
    blkAddQ.reset();
    for (let d = 0; d < 6; d++) {
      const dir = DIRS[d]!;
      const nx = x + dir[0];
      const ny = y + dir[1];
      const nz = z + dir[2];
      if (!inBounds(nx, ny, nz)) continue;
      const nIdx = voxelIndex(nx, ny, nz);
      if ((buffers.light[nIdx]! & BLOCKLIGHT_MASK) > 1) {
        blkAddQ.push(nIdx);
      }
    }
    propagateBlocklightBFS(buffers, tracker);
  }

  return true;
}
