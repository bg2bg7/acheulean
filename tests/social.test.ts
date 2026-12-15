import { describe, expect, test } from "bun:test";
import { BlockId } from "../src/sim/blocks.ts";
import { Faction, Species, spawnActor } from "../src/sim/entities/pool.ts";
import { equipItem } from "../src/sim/items/inventory.ts";
import { EquipSlot, ItemTypeId } from "../src/sim/items/types.ts";
import { Simulation } from "../src/sim/simulation.ts";
import { evaluateCoalition, exileActor, stepHearthGossip } from "../src/sim/social/gossip.ts";
import { adjustAffinity, getAffinity } from "../src/sim/social/graph.ts";
import {
  SalientEventKind,
  checkVisualStolenItemDetection,
  depositToStorage,
  getMemories,
  inspectStorageNode,
  takeFromStorage,
} from "../src/sim/social/memory.ts";
import { setBlockId } from "../src/sim/world/buffers.ts";
import { StorageKind, registerHearth, registerStorageNode } from "../src/sim/world/overlays.ts";

describe("D. Social Graph, Information Asymmetry & Gossip (Invariant 16)", () => {
  test("Invariant 16 (Witnessed vs. Unwitnessed Theft): taking an owned item outside all humans' LOS leaves third-party affinity unchanged until cache inspection or visual detection", () => {
    const sim = new Simulation({ seed: 404, worldMode: "flat", flatFloorY: 16 });

    const owner = spawnActor(sim.pool, {
      name: "Owner",
      species: Species.Human,
      faction: Faction.Band,
      x: 100,
      y: 16,
      z: 100,
    });
    const thief = spawnActor(sim.pool, {
      name: "Thief",
      species: Species.Human,
      faction: Faction.Band,
      x: 106,
      y: 16,
      z: 100,
    });
    const bystander = spawnActor(sim.pool, {
      name: "Bystander",
      species: Species.Human,
      faction: Faction.Band,
      x: 100,
      y: 16,
      z: 102,
    });

    // Build an opaque wall at x = 103 blocking LOS between (Owner, Bystander) and Thief
    for (let y = 16; y < 20; y++) {
      for (let z = 96; z <= 106; z++) {
        setBlockId(sim.buffers, 103, y, z, BlockId.Stone);
      }
    }

    const cache = registerStorageNode(sim.overlays, 106, 15, 100, StorageKind.CachePit, owner.id);
    const axe = sim.items.create(ItemTypeId.StoneHandaxe, owner.id, owner.id);
    depositToStorage(cache, owner.id, axe);

    const ownerAffBefore = getAffinity(sim.social, owner.humanIndex, thief.humanIndex);
    const bystanderAffBefore = getAffinity(sim.social, bystander.humanIndex, thief.humanIndex);

    // Unwitnessed theft behind opaque wall
    const res = takeFromStorage(
      sim.buffers,
      sim.pool,
      sim.social,
      sim.memories,
      cache,
      thief.id,
      axe.itemId,
      sim.clock.tick,
    );
    expect(res.isTheft).toBe(true);
    expect(res.witnessIds.length).toBe(0);
    equipItem(thief.inventory, EquipSlot.MainHand, res.item!);

    // Third-party & owner affinity MUST remain completely unchanged
    expect(getAffinity(sim.social, owner.humanIndex, thief.humanIndex)).toBe(ownerAffBefore);
    expect(getAffinity(sim.social, bystander.humanIndex, thief.humanIndex)).toBe(bystanderAffBefore);

    // Owner inspects cache -> detects missing item suspicion (still doesn't magically know thief)
    const missing = inspectStorageNode(sim.pool, sim.social, sim.memories, cache, owner.id, sim.clock.tick);
    expect(missing).toEqual([axe.itemId]);
    expect(getAffinity(sim.social, owner.humanIndex, thief.humanIndex)).toBe(ownerAffBefore);

    // Thief steps around the wall into Owner's LOS carrying the stolen axe -> visual detection!
    sim.pool.x[thief.id] = 102;
    sim.pool.z[thief.id] = 100;
    const detected = checkVisualStolenItemDetection(
      sim.buffers,
      sim.pool,
      sim.social,
      sim.memories,
      owner.id,
      thief.id,
      sim.clock.tick,
    );
    expect(detected).toBe(true);
    expect(getAffinity(sim.social, owner.humanIndex, thief.humanIndex)).toBeLessThan(ownerAffBefore);
  });

  test("Hearth gossip propagates theft reputation to trusted peers and enables coalition evaluation & exile", () => {
    const sim = new Simulation({ seed: 505, worldMode: "flat", flatFloorY: 16 });
    registerHearth(sim.overlays, 100, 16, 100, true, 5000);

    const alice = spawnActor(sim.pool, { name: "Alice", species: Species.Human, faction: Faction.Band, x: 101, y: 16, z: 100 });
    const bob = spawnActor(sim.pool, { name: "Bob", species: Species.Human, faction: Faction.Band, x: 99, y: 16, z: 100 });
    const rival = spawnActor(sim.pool, { name: "Rival", species: Species.Human, faction: Faction.Band, x: 120, y: 16, z: 100 });

    // Bob trusts Alice
    adjustAffinity(sim.social, bob.humanIndex, alice.humanIndex, 40);
    // Alice witnessed Rival stealing
    const cache = registerStorageNode(sim.overlays, 120, 15, 100, StorageKind.CachePit, alice.id);
    const item = sim.items.create(ItemTypeId.FlintSpear, alice.id, alice.id);
    depositToStorage(cache, alice.id, item);
    // Direct LOS (19 voxels apart)
    const res = takeFromStorage(sim.buffers, sim.pool, sim.social, sim.memories, cache, rival.id, item.itemId, 10);
    expect(res.witnessIds).toContain(alice.id);
    expect(getAffinity(sim.social, bob.humanIndex, rival.humanIndex)).toBe(0);

    // Hearth gossip transfers memory from Alice -> Bob
    const transferred = stepHearthGossip(sim.pool, sim.overlays, sim.social, sim.memories);
    expect(transferred).toBeGreaterThanOrEqual(1);
    expect(getMemories(sim.memories, bob.id).some((m) => m.kind === SalientEventKind.Theft && m.actorId === rival.id)).toBe(true);
    expect(getAffinity(sim.social, bob.humanIndex, rival.humanIndex)).toBeLessThan(0);

    // Coalition evaluation: Alice + Bob outpower Rival
    const plan = evaluateCoalition(sim.pool, sim.social, alice.id, rival.id);
    expect(plan).not.toBeNull();
    expect(plan!.allyIds).toContain(bob.id);
    expect(plan!.combinedPower).toBeGreaterThan(plan!.targetPower);

    // Exile Rival to valley margins
    expect(exileActor(sim.pool, rival.id)).toBe(true);
    expect(rival.faction).toBe(Faction.Outcast);
  });
});
