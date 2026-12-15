export const WORLD_X = 512; // 2^9
export const WORLD_Z = 512; // 2^9
export const WORLD_Y = 128; // 2^7
export const WORLD_VOLUME = WORLD_X * WORLD_Z * WORLD_Y; // 33,554,432

export const BLOCK_ID_MASK = 0x0fff;
export const METADATA_MASK = 0xf000;
export const METADATA_SHIFT = 12;

export const BLOCKLIGHT_MASK = 0x0f;
export const SKYLIGHT_MASK = 0xf0;
export const SKYLIGHT_SHIFT = 4;

export interface WorldBuffers {
  /**
   * 67.1 MB total.
   * Bits 0-11  (0x0FFF): Block ID (0 = AIR; max 4,096 types)
   * Bits 12-15 (0xF000): 4-bit Metadata (rotation, fluid level, wear)
   */
  voxels: Uint16Array;

  /**
   * 33.5 MB total.
   * Bits 4-7 (0xF0): Skylight (0-15)
   * Bits 0-3 (0x0F): Blocklight / firelight (0-15)
   */
  light: Uint8Array;
}

/**
 * Checks whether integer coordinates (x, y, z) lie within [0, 511] x [0, 127] x [0, 511].
 * Note: requires integer coordinates (caller should floor floats before calling).
 */
export const inBounds = (x: number, y: number, z: number): boolean =>
  ((x | z) >>> 9) === 0 && (y >>> 7) === 0;

/** Y-major ordering keeps horizontal slices cache-contiguous for worldgen, pathing, fluids. */
export const voxelIndex = (x: number, y: number, z: number): number =>
  (y << 18) | (z << 9) | x;

export function decodeVoxelIndex(index: number): { x: number; y: number; z: number } {
  return {
    x: index & 0x1ff,
    z: (index >>> 9) & 0x1ff,
    y: (index >>> 18) & 0x7f,
  };
}

export function createWorldBuffers(useSharedArrayBuffer = false): WorldBuffers {
  if (useSharedArrayBuffer) {
    const voxelBuf = new SharedArrayBuffer(WORLD_VOLUME * Uint16Array.BYTES_PER_ELEMENT);
    const lightBuf = new SharedArrayBuffer(WORLD_VOLUME * Uint8Array.BYTES_PER_ELEMENT);
    return {
      voxels: new Uint16Array(voxelBuf),
      light: new Uint8Array(lightBuf),
    };
  }
  return {
    voxels: new Uint16Array(WORLD_VOLUME),
    light: new Uint8Array(WORLD_VOLUME),
  };
}

/** Out-of-bounds coordinates safely return 0 (AIR) without row-wrapping. */
export function getBlockId(buffers: Readonly<WorldBuffers>, x: number, y: number, z: number): number {
  if (!inBounds(x, y, z)) return 0;
  return buffers.voxels[voxelIndex(x, y, z)]! & BLOCK_ID_MASK;
}

export function setBlockId(buffers: WorldBuffers, x: number, y: number, z: number, blockId: number): boolean {
  if (!inBounds(x, y, z)) return false;
  const idx = voxelIndex(x, y, z);
  const existing = buffers.voxels[idx]!;
  buffers.voxels[idx] = (existing & METADATA_MASK) | (blockId & BLOCK_ID_MASK);
  return true;
}

export function getMetadata(buffers: Readonly<WorldBuffers>, x: number, y: number, z: number): number {
  if (!inBounds(x, y, z)) return 0;
  return (buffers.voxels[voxelIndex(x, y, z)]! & METADATA_MASK) >>> METADATA_SHIFT;
}

export function setMetadata(buffers: WorldBuffers, x: number, y: number, z: number, meta: number): boolean {
  if (!inBounds(x, y, z)) return false;
  const idx = voxelIndex(x, y, z);
  const existing = buffers.voxels[idx]!;
  buffers.voxels[idx] = (existing & BLOCK_ID_MASK) | ((meta & 0x0f) << METADATA_SHIFT);
  return true;
}

export function getSkylight(buffers: Readonly<WorldBuffers>, x: number, y: number, z: number): number {
  if (!inBounds(x, y, z)) return y >= WORLD_Y ? 15 : 0;
  return (buffers.light[voxelIndex(x, y, z)]! & SKYLIGHT_MASK) >>> SKYLIGHT_SHIFT;
}

export function setSkylight(buffers: WorldBuffers, x: number, y: number, z: number, level: number): boolean {
  if (!inBounds(x, y, z)) return false;
  const idx = voxelIndex(x, y, z);
  const existing = buffers.light[idx]!;
  buffers.light[idx] = (existing & BLOCKLIGHT_MASK) | ((level & 0x0f) << SKYLIGHT_SHIFT);
  return true;
}

export function getBlocklight(buffers: Readonly<WorldBuffers>, x: number, y: number, z: number): number {
  if (!inBounds(x, y, z)) return 0;
  return buffers.light[voxelIndex(x, y, z)]! & BLOCKLIGHT_MASK;
}

export function setBlocklight(buffers: WorldBuffers, x: number, y: number, z: number, level: number): boolean {
  if (!inBounds(x, y, z)) return false;
  const idx = voxelIndex(x, y, z);
  const existing = buffers.light[idx]!;
  buffers.light[idx] = (existing & SKYLIGHT_MASK) | (level & BLOCKLIGHT_MASK);
  return true;
}
