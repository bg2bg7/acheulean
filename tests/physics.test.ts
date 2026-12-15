import { describe, expect, test } from "bun:test";
import { BlockId } from "../src/sim/blocks.ts";
import {
  intersectsSolid,
  stepSweptAABB,
  type PhysicsBody,
} from "../src/sim/physics/aabb.ts";
import { findVoxelPath } from "../src/sim/physics/pathfind.ts";
import { hasLineOfSight } from "../src/sim/physics/raycast.ts";
import { setBlockId } from "../src/sim/world/buffers.ts";
import { createFlatWorld } from "../src/sim/world/worldgen.ts";

describe("D. Physics & Navigation (Invariant 13)", () => {
  test("Invariant 13 (Swept AABB): Y->X->Z sweep never intersects solid; resting entity holds exact y = floorTop, vy === 0 for 1,000 ticks", () => {
    const floorTop = 16;
    const world = createFlatWorld(floorTop, BlockId.Stone);

    // Place a vertical wall ahead on +X and +Z to verify X/Z collision never penetrates solid
    for (let y = floorTop; y < floorTop + 4; y++) {
      setBlockId(world.buffers, 105, y, 100, BlockId.Stone);
      setBlockId(world.buffers, 100, y, 105, BlockId.Stone);
    }

    const body: PhysicsBody = {
      x: 100.5,
      y: floorTop + 4.25,
      z: 100.5,
      vx: 6.0,
      vy: 0,
      vz: 6.0,
      halfWidth: 0.3,
      height: 1.8,
      grounded: false,
    };

    // Fall and slam into walls for 60 ticks
    for (let t = 0; t < 60; t++) {
      body.vx = 4.0;
      body.vz = 4.0;
      stepSweptAABB(world.buffers, body);
      expect(intersectsSolid(world.buffers, body.x, body.y, body.z, body.halfWidth, body.height)).toBe(false);
    }

    // Resting stability under gravity for 1,000 ticks
    const resting: PhysicsBody = {
      x: 200.5,
      y: floorTop + 2.0,
      z: 200.5,
      vx: 0,
      vy: 0,
      vz: 0,
      halfWidth: 0.3,
      height: 1.8,
      grounded: false,
    };

    // Let it land
    for (let t = 0; t < 40; t++) {
      stepSweptAABB(world.buffers, resting);
    }
    expect(resting.grounded).toBe(true);
    expect(resting.y).toBe(floorTop);
    expect(resting.vy).toBe(0);

    // Hold exact floorTop and vy === 0 for 1,000 consecutive ticks
    for (let t = 0; t < 1000; t++) {
      stepSweptAABB(world.buffers, resting);
      expect(resting.y).toBe(floorTop);
      expect(resting.vy).toBe(0);
      expect(intersectsSolid(world.buffers, resting.x, resting.y, resting.z, resting.halfWidth, resting.height)).toBe(false);
    }
  });

  test("3D DDA raycast and bounded 3D voxel A* navigate around walls and ledges", () => {
    const world = createFlatWorld(16, BlockId.Stone);
    expect(hasLineOfSight(world.buffers, 50.5, 17.5, 50.5, 60.5, 17.5, 50.5)).toBe(true);

    // Build opaque wall at x = 55
    for (let y = 16; y < 20; y++) {
      for (let z = 48; z <= 52; z++) {
        setBlockId(world.buffers, 55, y, z, BlockId.Stone);
      }
    }
    expect(hasLineOfSight(world.buffers, 50.5, 17.5, 50.5, 60.5, 17.5, 50.5)).toBe(false);

    // 3D A* routes around the wall
    const path = findVoxelPath(world.buffers, 53, 16, 50, 57, 16, 50, 400);
    expect(path.length).toBeGreaterThan(4);
    expect(path[path.length - 1]).toEqual({ x: 57, y: 16, z: 50 });
  });
});
