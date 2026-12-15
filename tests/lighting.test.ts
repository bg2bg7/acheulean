import { describe, expect, test } from "bun:test";
import { BlockId } from "../src/sim/blocks.ts";
import {
  getBlocklight,
  getSkylight,
} from "../src/sim/world/buffers.ts";
import {
  addBlocklight,
  removeBlocklight,
  setVoxelAndRelight,
} from "../src/sim/world/lighting.ts";
import { createEmptyWorld } from "../src/sim/world/worldgen.ts";

describe("C. Lighting (Invariants 11-12)", () => {
  test("Invariant 11 (Skylight Column): empty world = 15 everywhere; opaque block drops skylight below; removing restores 15 to y = 0", () => {
    const world = createEmptyWorld();
    const x = 100, z = 100;

    // Empty world has skylight 15 everywhere in column
    for (let y = 0; y < 128; y++) {
      expect(getSkylight(world.buffers, x, y, z)).toBe(15);
    }

    // Place opaque block at (100, 64, 100)
    setVoxelAndRelight(world.buffers, world.chunks, x, 64, z, BlockId.Stone);
    expect(getSkylight(world.buffers, x, 65, z)).toBe(15);
    expect(getSkylight(world.buffers, x, 64, z)).toBe(0);
    // Directly below receives side-fill of 14 rather than direct 15
    expect(getSkylight(world.buffers, x, 63, z)).toBeLessThan(15);
    expect(getSkylight(world.buffers, x, 0, z)).toBeLessThan(15);

    // Removing the opaque block restores skylight 15 all the way down to y = 0
    setVoxelAndRelight(world.buffers, world.chunks, x, 64, z, BlockId.Air);
    for (let y = 0; y < 128; y++) {
      expect(getSkylight(world.buffers, x, y, z)).toBe(15);
    }
  });

  test("Invariant 12 (Manhattan Decay & Zero Ghost Light): point light 15 equals max(0, 15 - (|dx|+|dy|+|dz|)); removal returns all to 0", () => {
    const world = createEmptyWorld();
    const cx = 128, cy = 64, cz = 128;

    addBlocklight(world.buffers, world.chunks, cx, cy, cz, 15);

    for (let dy = -16; dy <= 16; dy++) {
      for (let dz = -16; dz <= 16; dz++) {
        for (let dx = -16; dx <= 16; dx++) {
          const expected = Math.max(0, 15 - (Math.abs(dx) + Math.abs(dy) + Math.abs(dz)));
          expect(getBlocklight(world.buffers, cx + dx, cy + dy, cz + dz)).toBe(expected);
        }
      }
    }

    // Remove the point light source and verify zero ghost light anywhere in affected volume
    removeBlocklight(world.buffers, world.chunks, cx, cy, cz);
    for (let dy = -16; dy <= 16; dy++) {
      for (let dz = -16; dz <= 16; dz++) {
        for (let dx = -16; dx <= 16; dx++) {
          expect(getBlocklight(world.buffers, cx + dx, cy + dy, cz + dz)).toBe(0);
        }
      }
    }
  });
});
