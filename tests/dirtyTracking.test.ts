import { describe, expect, test } from "bun:test";
import { WORLD_X, WORLD_Y, WORLD_Z } from "../src/sim/world/buffers.ts";
import {
  CHUNK_COUNT,
  createChunkTracker,
  drainDirtyChunks,
  markVoxelDirty,
} from "../src/sim/world/chunks.ts";

describe("B. Dirty Tracking (Invariants 4-7)", () => {
  test("Invariant 4 (Interior): mutating (1..14, 1..14, 1..14) mod 16 dirties exactly 1 chunk", () => {
    const tracker = createChunkTracker();
    markVoxelDirty(tracker, 32 + 7, 16 + 5, 48 + 11);
    expect(tracker.dirtyCount).toBe(1);
    const drained = drainDirtyChunks(tracker);
    expect(drained.length).toBe(1);
    expect(tracker.dirtyCount).toBe(0);
  });

  test("Invariant 5 (Face Boundary): mutating 1 axis at 0 or 15 (world-interior) dirties exactly 2 chunks", () => {
    const tracker = createChunkTracker();
    markVoxelDirty(tracker, 32 + 0, 16 + 5, 48 + 7);
    expect(tracker.dirtyCount).toBe(2);

    drainDirtyChunks(tracker);
    markVoxelDirty(tracker, 32 + 15, 16 + 5, 48 + 7);
    expect(tracker.dirtyCount).toBe(2);

    drainDirtyChunks(tracker);
    markVoxelDirty(tracker, 32 + 5, 16 + 0, 48 + 7);
    expect(tracker.dirtyCount).toBe(2);
  });

  test("Invariant 6 (Corner Boundary): mutating all 3 axes at 0 or 15 (world-interior) dirties exactly 8 chunks", () => {
    const tracker = createChunkTracker();
    markVoxelDirty(tracker, 32, 32, 32); // (0, 0, 0) mod 16 in world interior
    expect(tracker.dirtyCount).toBe(8);

    drainDirtyChunks(tracker);
    markVoxelDirty(tracker, 31, 31, 31); // (15, 15, 15) mod 16 in world interior
    expect(tracker.dirtyCount).toBe(8);
  });

  test("Invariant 7 (World Border): mutating outer world borders never enqueues out-of-bounds chunk indices", () => {
    const tracker = createChunkTracker();
    const borderCoords: [number, number, number][] = [
      [0, 0, 0],
      [WORLD_X - 1, 0, 0],
      [0, WORLD_Y - 1, 0],
      [0, 0, WORLD_Z - 1],
      [WORLD_X - 1, WORLD_Y - 1, WORLD_Z - 1],
    ];

    for (const [x, y, z] of borderCoords) {
      markVoxelDirty(tracker, x, y, z);
      // Outer world corner touches only 1 valid chunk
      expect(tracker.dirtyCount).toBe(1);
      const drained = drainDirtyChunks(tracker);
      for (const idx of drained) {
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(idx).toBeLessThan(CHUNK_COUNT);
      }
    }
  });
});
