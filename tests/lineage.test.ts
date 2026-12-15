import { describe, expect, test } from "bun:test";
import { ControllerKind, Faction, Species, spawnActor } from "../src/sim/entities/pool.ts";
import { equipItem } from "../src/sim/items/inventory.ts";
import { EquipSlot, ItemTypeId } from "../src/sim/items/types.ts";
import { Simulation } from "../src/sim/simulation.ts";
import { adjustAffinity, getAffinity, setKinship } from "../src/sim/social/graph.ts";

describe("D. Lineage Continuity (Invariant 14)", () => {
  test("Invariant 14 (Lineage Continuity): killing PLAYER and transferring control to heir preserves world tick, item ownership, and pairwise social matrices", () => {
    const sim = new Simulation({ seed: 77, worldMode: "flat", flatFloorY: 16 });

    const player = spawnActor(sim.pool, {
      name: "Elder",
      species: Species.Human,
      faction: Faction.Band,
      x: 100,
      y: 16,
      z: 100,
      controller: ControllerKind.Player,
    });
    const child = spawnActor(sim.pool, {
      name: "Heir",
      species: Species.Human,
      faction: Faction.Band,
      x: 102,
      y: 16,
      z: 100,
      parentIds: [player.id],
    });
    const peer = spawnActor(sim.pool, {
      name: "Peer",
      species: Species.Human,
      faction: Faction.Band,
      x: 104,
      y: 16,
      z: 100,
    });

    const spear = sim.items.create(ItemTypeId.FlintSpear, player.id, player.id);
    equipItem(player.inventory, EquipSlot.MainHand, spear);
    setKinship(sim.social, player.humanIndex, child.humanIndex, 100);
    adjustAffinity(sim.social, peer.humanIndex, child.humanIndex, 42);
    adjustAffinity(sim.social, peer.humanIndex, player.humanIndex, 55);

    sim.stepMany(50);
    const tickBeforeDeath = sim.clock.tick;
    const affinitySnapshot = new Int8Array(sim.social.affinity);
    const kinshipSnapshot = new Int8Array(sim.social.kinship);

    const res = sim.killActor(player.id);
    expect(res.transferred).toBe(true);
    expect(res.newPlayerId).toBe(child.id);
    expect(sim.pool.playerEntityId).toBe(child.id);
    expect(child.controller).toBe(ControllerKind.Player);
    expect(player.controller).toBe(ControllerKind.AI);

    // Preserves world tick, item ownership, and pairwise social matrices
    expect(sim.clock.tick).toBe(tickBeforeDeath);
    expect(spear.ownerId).toBe(player.id);
    expect(sim.social.affinity).toEqual(affinitySnapshot);
    expect(sim.social.kinship).toEqual(kinshipSnapshot);
    expect(getAffinity(sim.social, peer.humanIndex, child.humanIndex)).toBe(42);
  });
});
