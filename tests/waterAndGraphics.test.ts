import { describe, expect, test } from "bun:test";
import {
  ActorState,
  BlockId,
  Faction,
  LifeStage,
  Simulation,
  Species,
  extractRenderSnapshot,
  getBlockId,
  setBlockId,
  spawnActor,
} from "../src/index.ts";
import { buildStateFrame } from "../src/server/stateFrame.ts";

describe("Water Physics, Swimming, Drowning, AI/Animal Water Aversion & Campfire State", () => {
  test("Player can swim upward in deep water and drowns (with heir transfer) if submerged without surfacing", () => {
    const sim = new Simulation({ worldMode: "flat", flatFloorY: 10, seed: 801, populateBand: false, enableAutonomousSurvival: false });

    // Create a deep water pool at x in [30..45], z in [30..45], y in [10..17]
    for (let y = 10; y <= 17; y++) {
      for (let z = 30; z <= 45; z++) {
        for (let x = 30; x <= 45; x++) {
          setBlockId(sim.buffers, x, y, z, BlockId.Water);
        }
      }
    }

    const swimmer = spawnActor(sim.pool, {
      name: "Kael",
      species: Species.Human,
      faction: Faction.Band,
      x: 38,
      y: 12,
      z: 38,
      playerId: "local",
    });
    const heir = spawnActor(sim.pool, {
      name: "Tala",
      species: Species.Human,
      faction: Faction.Band,
      lifeStage: LifeStage.Child,
      x: 20,
      y: 11,
      z: 20,
      parentIds: [swimmer.id],
    });

    // 1. Holding jump swims upward even though not grounded
    const yStart = sim.pool.y[swimmer.id]!;
    for (let i = 0; i < 15; i++) {
      sim.submitPlayerAction({ type: "move", vx: 0, vz: 0, jump: true });
      sim.step();
    }
    expect(sim.pool.y[swimmer.id]!).toBeGreaterThan(yStart + 1.2);

    // 2. Submerged without swimming drains breath -> drowning -> heir transfer
    sim.pool.y[swimmer.id] = 10.2;
    sim.pool.vy[swimmer.id] = 0;
    const snap = extractRenderSnapshot(sim, "local");
    const frame = buildStateFrame(sim, snap);
    expect(frame.viewerUnderwater).toBe(true);

    // ~15s to drain breath + ~7.5s to drown = ~450 ticks
    sim.stepMany(500);
    expect(swimmer.alive).toBe(false);
    expect(swimmer.state).toBe(ActorState.Dead);
    expect(sim.pool.playerEntityId).toBe(heir.id);
  });

  test("Both human AI and animal AI (Wolf & Deer) avoid walking into water and swim to shore if immersed", () => {
    const sim = new Simulation({ worldMode: "flat", flatFloorY: 16, seed: 802, populateBand: false, enableAutonomousSurvival: false });

    // Carve a river channel at x in [50..58], z in [20..80], y in [12..15]
    for (let z = 20; z <= 80; z++) {
      for (let x = 50; x <= 58; x++) {
        for (let y = 12; y <= 15; y++) {
          setBlockId(sim.buffers, x, y, z, BlockId.Water);
        }
      }
    }

    // Human on west bank pushed east toward the river
    const human = spawnActor(sim.pool, {
      name: "Bram",
      species: Species.Human,
      faction: Faction.Band,
      x: 47.5,
      y: 16,
      z: 50,
    });
    // Wolf on west bank stalking a human across the river
    const wolf = spawnActor(sim.pool, {
      name: "Grey Wolf",
      species: Species.Wolf,
      faction: Faction.Fauna,
      x: 47.5,
      y: 16,
      z: 56,
    });
    // Prey across the river to entice the wolf eastward
    spawnActor(sim.pool, {
      name: "Target",
      species: Species.Human,
      faction: Faction.Band,
      x: 63,
      y: 16,
      z: 56,
    });

    for (let i = 0; i < 40; i++) {
      sim.pool.vx[human.id] = 4.0;
      sim.pool.vz[human.id] = 0;
      sim.step();
    }

    // Neither the human nor the wolf plunged into the river channel
    expect(getBlockId(sim.buffers, Math.floor(sim.pool.x[human.id]!), Math.floor(sim.pool.y[human.id]!), Math.floor(sim.pool.z[human.id]!))).not.toBe(BlockId.Water);
    expect(getBlockId(sim.buffers, Math.floor(sim.pool.x[wolf.id]!), Math.floor(sim.pool.y[wolf.id]!), Math.floor(sim.pool.z[wolf.id]!))).not.toBe(BlockId.Water);

    // Drop a Deer directly into the river -> it actively swims upward & stays alive (doesn't passively drown)
    const deer = spawnActor(sim.pool, {
      name: "Swimming Deer",
      species: Species.Deer,
      faction: Faction.Fauna,
      x: 52.5,
      y: 13.0,
      z: 40,
    });
    sim.stepMany(80);
    expect(deer.alive).toBe(true);
    expect(sim.pool.y[deer.id]!).toBeGreaterThan(14.5);
  });

  test("StateFrame includes cave hearth positions for 1-voxel campfire rendering", () => {
    const sim = new Simulation({ seed: 1337, worldMode: "valley", populateBand: true });
    const snap = extractRenderSnapshot(sim, "local");
    const frame = buildStateFrame(sim, snap);
    expect(frame.hearths.length).toBeGreaterThanOrEqual(1);
    expect(frame.hearths[0]!.lit).toBe(true);
    expect(frame.viewerBreathFrac).toBe(1);
    expect(frame.viewerUnderwater).toBe(false);
  });
});
