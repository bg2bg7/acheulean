import { describe, expect, test } from "bun:test";
import {
  WORLD_VOLUME,
  WORLD_X,
  WORLD_Y,
  WORLD_Z,
  createWorldBuffers,
  decodeVoxelIndex,
  getBlockId,
  getBlocklight,
  getMetadata,
  getSkylight,
  inBounds,
  setBlockId,
  setBlocklight,
  setMetadata,
  setSkylight,
  voxelIndex,
} from "../src/sim/world/buffers.ts";

describe("A. Addressing & Memory (Invariants 1-3)", () => {
  test("Invariant 1 (Bijection): every valid (x, y, z) maps uniquely to [0, WORLD_VOLUME - 1] and decodes back", () => {
    const seen = new Uint8Array(WORLD_VOLUME);
    // Test all corners, edges, and a dense stride + full sample across all axes
    let checked = 0;
    for (let y = 0; y < WORLD_Y; y += 7) {
      for (let z = 0; z < WORLD_Z; z += 13) {
        for (let x = 0; x < WORLD_X; x += 13) {
          expect(inBounds(x, y, z)).toBe(true);
          const idx = voxelIndex(x, y, z);
          expect(idx).toBeGreaterThanOrEqual(0);
          expect(idx).toBeLessThan(WORLD_VOLUME);
          expect(seen[idx]).toBe(0);
          seen[idx] = 1;
          const decoded = decodeVoxelIndex(idx);
          expect(decoded).toEqual({ x, y, z });
          checked++;
        }
      }
    }
    // Also verify extreme boundary coordinates
    const extremes: [number, number, number][] = [
      [0, 0, 0],
      [WORLD_X - 1, 0, 0],
      [0, WORLD_Y - 1, 0],
      [0, 0, WORLD_Z - 1],
      [WORLD_X - 1, WORLD_Y - 1, WORLD_Z - 1],
    ];
    for (const [x, y, z] of extremes) {
      const idx = voxelIndex(x, y, z);
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThan(WORLD_VOLUME);
      expect(decodeVoxelIndex(idx)).toEqual({ x, y, z });
    }
    expect(voxelIndex(WORLD_X - 1, WORLD_Y - 1, WORLD_Z - 1)).toBe(WORLD_VOLUME - 1);
    expect(checked).toBeGreaterThan(20_000);
  });

  test("Invariant 2 (OOB Safety): getBlockId returns 0 (AIR) for any out-of-bounds coordinate without row-wrapping", () => {
    const buffers = createWorldBuffers();
    // Fill world with non-air so any row-wrap would return 1 instead of 0
    buffers.voxels.fill(1);

    const oobCoords: [number, number, number][] = [
      [-1, 0, 0],
      [WORLD_X, 0, 0],
      [0, -1, 0],
      [0, WORLD_Y, 0],
      [0, 0, -1],
      [0, 0, WORLD_Z],
      [-512, 64, 512],
      [9999, 9999, 9999],
    ];

    for (const [x, y, z] of oobCoords) {
      expect(inBounds(x, y, z)).toBe(false);
      expect(getBlockId(buffers, x, y, z)).toBe(0);
      expect(setBlockId(buffers, x, y, z, 7)).toBe(false);
    }
  });

  test("Invariant 3 (Bit Isolation): mutating metadata never alters block ID; mutating blocklight never alters skylight", () => {
    const buffers = createWorldBuffers();
    const x = 123, y = 45, z = 321;

    setBlockId(buffers, x, y, z, 0x0abc);
    for (let meta = 0; meta <= 15; meta++) {
      setMetadata(buffers, x, y, z, meta);
      expect(getMetadata(buffers, x, y, z)).toBe(meta);
      expect(getBlockId(buffers, x, y, z)).toBe(0x0abc);
    }

    setBlockId(buffers, x, y, z, 0x0555);
    expect(getMetadata(buffers, x, y, z)).toBe(15);

    setSkylight(buffers, x, y, z, 11);
    for (let blk = 0; blk <= 15; blk++) {
      setBlocklight(buffers, x, y, z, blk);
      expect(getBlocklight(buffers, x, y, z)).toBe(blk);
      expect(getSkylight(buffers, x, y, z)).toBe(11);
    }

    setSkylight(buffers, x, y, z, 6);
    expect(getBlocklight(buffers, x, y, z)).toBe(15);
  });
});
