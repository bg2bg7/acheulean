import { describe, expect, test } from "bun:test";
import { runSeasonalSoak, summarizeSoakGroup } from "../src/cli/soak.ts";
import { BlockId } from "../src/sim/blocks.ts";
import { Faction, Species, spawnActor } from "../src/sim/entities/pool.ts";
import {
  attemptRelightHearth,
  breakdownCarcassQuarter,
  fieldDressCarcass,
  performTwoHandCraft,
} from "../src/sim/items/crafting.ts";
import { FoodFamily } from "../src/sim/items/food.ts";
import { createPhysicalInventory, equipItem } from "../src/sim/items/inventory.ts";
import { EquipSlot, ItemIdAllocator, ItemTypeId } from "../src/sim/items/types.ts";
import { SeededPRNG } from "../src/sim/prng.ts";
import { Simulation } from "../src/sim/simulation.ts";
import {
  applyHearthTendingGratitude,
  applyHuntBonding,
  findBondedBuddy,
  giftItemWithBonding,
} from "../src/sim/social/bonding.ts";
import { getAffinity, getDebt } from "../src/sim/social/graph.ts";
import { registerHearth } from "../src/sim/world/overlays.ts";

describe("Autonomous NPC Survival Loops, Complete Crafting Tree & Social Graph Divergence", () => {
  test("Complete crafting tree: carcass breakdown, winter clothing (hood/leggings/wraps/cape), torch, digging stick, and skill-gated hearth relighting", () => {
    const alloc = new ItemIdAllocator();
    const inv = createPhysicalInventory();

    // 1. Carcass breakdown into RawMeat, MarrowBone, RawHide, Sinew, BoneAwl
    const quarters = fieldDressCarcass(alloc, 1, 0, 4);
    const parts = breakdownCarcassQuarter(alloc, quarters[0]!, 1, 0, true, 50);
    const types = parts.map((p) => p.typeId);
    expect(types).toContain(ItemTypeId.RawMeat);
    expect(types).toContain(ItemTypeId.MarrowBone);
    expect(types).toContain(ItemTypeId.RawHide);
    expect(types).toContain(ItemTypeId.Sinew);
    expect(types).toContain(ItemTypeId.BoneAwl);

    // 2. Torch & DiggingStick & GrassCape
    equipItem(inv, EquipSlot.MainHand, alloc.create(ItemTypeId.WoodShaft, 1, 1));
    equipItem(inv, EquipSlot.OffHand, alloc.create(ItemTypeId.PineResin, 1, 1));
    expect(performTwoHandCraft(alloc, inv, 1).primaryResult?.typeId).toBe(ItemTypeId.Torch);

    equipItem(inv, EquipSlot.MainHand, alloc.create(ItemTypeId.WoodShaft, 1, 1));
    equipItem(inv, EquipSlot.OffHand, alloc.create(ItemTypeId.FlintShard, 1, 1));
    expect(performTwoHandCraft(alloc, inv, 1).primaryResult?.typeId).toBe(ItemTypeId.DiggingStick);

    equipItem(inv, EquipSlot.MainHand, alloc.create(ItemTypeId.PlantFiber, 1, 1));
    equipItem(inv, EquipSlot.OffHand, alloc.create(ItemTypeId.Cordage, 1, 1));
    expect(performTwoHandCraft(alloc, inv, 1).primaryResult?.typeId).toBe(ItemTypeId.GrassCape);

    // 3. Targeted winter hide clothing (HideHood, HideLeggings, LeatherWraps)
    for (const [slot, expected] of [
      [EquipSlot.Head, ItemTypeId.HideHood],
      [EquipSlot.Legs, ItemTypeId.HideLeggings],
      [EquipSlot.Feet, ItemTypeId.LeatherWraps],
    ] as const) {
      equipItem(inv, EquipSlot.MainHand, alloc.create(ItemTypeId.BoneAwl, 1, 1));
      equipItem(inv, EquipSlot.OffHand, alloc.create(ItemTypeId.CuredHide, 1, 1));
      const res = performTwoHandCraft(alloc, inv, 1, slot);
      expect(res.ok).toBe(true);
      expect(res.primaryResult?.typeId).toBe(expected);
    }

    // 4. Skill-gated hearth relighting
    const sim = new Simulation({ seed: 901, worldMode: "flat", flatFloorY: 16 });
    const hearth = registerHearth(sim.overlays, 100, 16, 100, false, 0);
    const prng = new SeededPRNG(901);
    let lit = false;
    for (let attempt = 0; attempt < 20 && !lit; attempt++) {
      lit = attemptRelightHearth(sim.buffers, sim.chunks, hearth, 80, -8, prng, 3000);
    }
    expect(lit).toBe(true);
    expect(hearth.lit).toBe(true);
    expect(sim.buffers.voxels[(16 << 18) | (100 << 9) | 100]! & 0x0fff).toBe(BlockId.HearthLit);
  });

  test("Positive bonding: hunt bonding, preference-matched gifting, hearth-tending gratitude, and bonded buddy selection", () => {
    const sim = new Simulation({ seed: 902, worldMode: "flat", flatFloorY: 16 });
    const a = spawnActor(sim.pool, {
      name: "A", species: Species.Human, faction: Faction.Band, x: 100, y: 16, z: 100,
      foodPreferences: [FoodFamily.MarrowFat],
    });
    const b = spawnActor(sim.pool, {
      name: "B", species: Species.Human, faction: Faction.Band, x: 102, y: 16, z: 100,
      foodPreferences: [FoodFamily.SweetHoney],
    });
    const c = spawnActor(sim.pool, {
      name: "C", species: Species.Human, faction: Faction.Band, x: 104, y: 16, z: 100,
    });

    // Hunt bonding
    applyHuntBonding(sim.pool, sim.social, [a.id, b.id, c.id]);
    expect(getAffinity(sim.social, a.humanIndex, b.humanIndex)).toBe(12);
    expect(getAffinity(sim.social, b.humanIndex, a.humanIndex)).toBe(12);

    // Preference-matched food gifting (honey to sweet-tooth B)
    const honey = sim.items.create(ItemTypeId.WildHoneycomb, a.id, a.id);
    const gift = giftItemWithBonding(sim.pool, sim.social, a.id, b.id, honey, true);
    expect(gift.preferenceMatched).toBe(true);
    expect(honey.ownerId).toBe(b.id);
    expect(honey.creatorId).toBe(a.id);
    expect(getAffinity(sim.social, b.humanIndex, a.humanIndex)).toBeGreaterThanOrEqual(35);
    expect(getDebt(sim.social, b.humanIndex, a.humanIndex)).toBeGreaterThan(0);

    // Hearth tending gratitude
    const witnesses = applyHearthTendingGratitude(sim.pool, sim.social, c.id, 100, 100);
    expect(witnesses).toBe(2);
    expect(getAffinity(sim.social, a.humanIndex, c.humanIndex)).toBeGreaterThan(12);

    // Bonded buddy selection picks A for B (strong bond >= 30)
    expect(findBondedBuddy(sim.pool, sim.social, b.id)).toBe(a.id);
  });

  test("Autonomous survival & social graph divergence: cooperative bands survive Spring->Winter with stronger social graphs than fractious bands", () => {
    const coopRuns = [
      runSeasonalSoak({ seed: 2001, generosityBias: 25, sociabilityBias: 25, initialAffinityBias: 15 }),
      runSeasonalSoak({ seed: 2002, generosityBias: 25, sociabilityBias: 25, initialAffinityBias: 15 }),
      runSeasonalSoak({ seed: 2003, generosityBias: 25, sociabilityBias: 25, initialAffinityBias: 15 }),
    ];
    const fractiousRuns = [
      runSeasonalSoak({ seed: 3001, generosityBias: -35, sociabilityBias: -35, initialAffinityBias: -25 }),
      runSeasonalSoak({ seed: 3002, generosityBias: -35, sociabilityBias: -35, initialAffinityBias: -25 }),
      runSeasonalSoak({ seed: 3003, generosityBias: -35, sociabilityBias: -35, initialAffinityBias: -25 }),
    ];

    const coopSummary = summarizeSoakGroup(coopRuns);
    const fractiousSummary = summarizeSoakGroup(fractiousRuns);

    // Cooperative bands survive autonomously with active hearth tending, sharing, and strong social bonds
    expect(coopSummary.avgSurvivors).toBeGreaterThanOrEqual(5);
    expect(coopSummary.meanAffinity).toBeGreaterThan(fractiousSummary.meanAffinity);
    expect(coopSummary.strongBondDensity).toBeGreaterThan(fractiousSummary.strongBondDensity);
    expect(coopSummary.avgShares).toBeGreaterThan(fractiousSummary.avgShares);
    expect(coopSummary.hearthUptimePct).toBeGreaterThan(50);
  });
});
