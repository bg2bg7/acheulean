import { describe, expect, test } from "bun:test";
import {
  ActorState,
  BlockId,
  ControllerKind,
  EquipSlot,
  Faction,
  ItemTypeId,
  LifeStage,
  Simulation,
  Species,
  WORLD_X,
  WORLD_Y,
  WORLD_Z,
  equipItem,
  generateValleyWorld,
  getBlockId,
  getSkylight,
  isBlockSolid,
  spawnActor,
} from "../src/index.ts";

describe("Playtest Fixes: Varied Worldgen, Hillside Cave Spawn, and Combat/Death Pipeline", () => {
  test("Valley worldgen creates high vertical relief, exposed cliff stone, and a roofed hillside cave for the starting band", () => {
    const world = generateValleyWorld(1337);
    const { buffers, campCenter } = world;

    // 1. Verify high vertical relief across the 512x512 valley (not flat)
    let minSurface = WORLD_Y;
    let maxSurface = 0;
    let stoneSurfaceCount = 0;
    for (let z = 16; z < WORLD_Z - 16; z += 4) {
      for (let x = 16; x < WORLD_X - 16; x += 4) {
        for (let y = WORLD_Y - 2; y >= 1; y--) {
          const b = getBlockId(buffers, x, y, z);
          if (isBlockSolid(b) && b !== BlockId.Log && b !== BlockId.Leaves) {
            if (y < minSurface) minSurface = y;
            if (y > maxSurface) maxSurface = y;
            if (b === BlockId.Stone) stoneSurfaceCount++;
            break;
          }
        }
      }
    }
    expect(maxSurface - minSurface).toBeGreaterThanOrEqual(55);
    expect(stoneSurfaceCount).toBeGreaterThan(200);

    // 2. Verify campCenter is inside a roofed hillside cave (skylight < 15, solid stone overhead)
    const skyAtHearth = getSkylight(buffers, campCenter.x, campCenter.y + 1, campCenter.z);
    expect(skyAtHearth).toBeLessThan(15);

    let hasSolidRoof = false;
    for (let y = campCenter.y + 2; y <= Math.min(WORLD_Y - 1, campCenter.y + 12); y++) {
      if (getBlockId(buffers, campCenter.x, y, campCenter.z) === BlockId.Stone) {
        hasSolidRoof = true;
        break;
      }
    }
    expect(hasSolidRoof).toBe(true);

    // 3. Verify cave opens onto a dry, walkable Home Basin (no water or immediate cliff blocking exit)
    for (let dx = 5; dx <= 28; dx++) {
      const tx = campCenter.x + dx;
      const tz = campCenter.z;
      let surfY = 0;
      let surfBlock = BlockId.Air;
      for (let y = WORLD_Y - 2; y >= 1; y--) {
        const b = getBlockId(buffers, tx, y, tz);
        if (b !== BlockId.Air) {
          surfY = y;
          surfBlock = b;
          break;
        }
      }
      expect(surfBlock).not.toBe(BlockId.Water);
      expect(surfY).toBeLessThanOrEqual(campCenter.y + 4);
      expect(surfY).toBeGreaterThanOrEqual(campCenter.y - 6);
    }

    // 4. Verify populated band spawns on walkable air floor inside the cave and stays alive
    const sim = new Simulation({ seed: 1337, worldMode: "valley", populateBand: true });
    const player = sim.pool.records.get(sim.pool.playerEntityId)!;
    expect(player).toBeDefined();
    expect(player.alive).toBe(true);
    const px = Math.floor(sim.pool.x[player.id]!);
    const py = Math.floor(sim.pool.y[player.id]!);
    const pz = Math.floor(sim.pool.z[player.id]!);
    expect(isBlockSolid(getBlockId(sim.buffers, px, py, pz))).toBe(false);
    expect(isBlockSolid(getBlockId(sim.buffers, px, py + 1, pz))).toBe(false);
    expect(getSkylight(sim.buffers, px, py + 1, pz)).toBeLessThan(15);
  });

  test("Lethal Mammoth retaliation transfers player control to eligible heir so player never freezes", () => {
    const sim = new Simulation({ worldMode: "flat", seed: 707, populateBand: false, enableAutonomousSurvival: false });

    const founder = spawnActor(sim.pool, {
      name: "Kael",
      species: Species.Human,
      faction: Faction.Band,
      x: 40,
      y: 17,
      z: 40,
      playerId: "local",
    });
    equipItem(founder.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.FlintSpear, founder.id, founder.id));

    const heir = spawnActor(sim.pool, {
      name: "Tala",
      species: Species.Human,
      faction: Faction.Band,
      lifeStage: LifeStage.Child,
      x: 50,
      y: 17,
      z: 40,
      parentIds: [founder.id],
    });

    const mammoth = spawnActor(sim.pool, {
      name: "Steppe Mammoth",
      species: Species.Mammoth,
      faction: Faction.Fauna,
      x: 42.2,
      y: 17,
      z: 40,
    });

    // Player pokes Mammoth -> Mammoth retaliates until Kael dies
    sim.submitPlayerAction({ type: "attack", targetEntityId: mammoth.id });
    sim.stepMany(140);

    expect(founder.alive).toBe(false);
    expect(founder.state).toBe(ActorState.Dead);
    // Control must automatically transfer to Tala, and Tala must be able to move!
    expect(sim.pool.playerEntityId).toBe(heir.id);
    expect(heir.controller).toBe(ControllerKind.Player);

    const heirXBefore = sim.pool.x[heir.id]!;
    sim.submitPlayerAction({ type: "move", vx: 4.5, vz: 0 });
    sim.stepMany(10);
    expect(sim.pool.x[heir.id]!).toBeGreaterThan(heirXBefore + 0.5);
  });

  test("Attacking a bold armed bandmate triggers self-defense retaliation; attacking a child triggers flee", () => {
    const sim = new Simulation({ worldMode: "flat", seed: 708, populateBand: false, enableAutonomousSurvival: false });

    const player = spawnActor(sim.pool, {
      name: "Kael",
      species: Species.Human,
      faction: Faction.Band,
      x: 40,
      y: 17,
      z: 40,
      playerId: "local",
    });
    equipItem(player.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.WoodenSpear, player.id, player.id));

    const warrior = spawnActor(sim.pool, {
      name: "Bram",
      species: Species.Human,
      faction: Faction.Band,
      x: 42.0,
      y: 17,
      z: 40,
      personality: { generosity: 50, boldness: 80, sociability: 50 },
    });
    equipItem(warrior.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.WoodenSpear, warrior.id, warrior.id));

    const child = spawnActor(sim.pool, {
      name: "Tala",
      species: Species.Human,
      faction: Faction.Band,
      lifeStage: LifeStage.Child,
      x: 38.2,
      y: 17,
      z: 40,
    });

    const hpBefore = sim.pool.health[player.id]!;
    sim.submitPlayerAction({ type: "attack", targetEntityId: warrior.id });
    sim.stepMany(25);

    expect(warrior.state).toBe(ActorState.Combat);
    expect(sim.pool.health[player.id]!).toBeLessThan(hpBefore);

    // Move warrior away, place child in spear reach, and poke child -> child flees
    sim.pool.x[warrior.id] = 100;
    sim.pool.x[child.id] = sim.pool.x[player.id]! - 1.8;
    sim.pool.z[child.id] = sim.pool.z[player.id]!;
    player.attackCooldown = 0;
    sim.submitPlayerAction({ type: "attack", targetEntityId: child.id });
    sim.step();
    expect(child.state).toBe(ActorState.Flee);
  });
});
