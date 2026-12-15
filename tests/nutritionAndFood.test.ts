import { describe, expect, test } from "bun:test";
import { extractRenderSnapshot } from "../src/render/snapshot.ts";
import { BlockId } from "../src/sim/blocks.ts";
import { CravingCue, SomaticSymptom, evaluateSomaticReport } from "../src/sim/entities/nutrition.ts";
import { ActorState, Faction, Species, spawnActor } from "../src/sim/entities/pool.ts";
import { HedonicState, getHedonicState } from "../src/sim/entities/psychology.ts";
import {
  collectWorldCraftResult,
  performTwoHandCraft,
  startWorldCraftProcess,
} from "../src/sim/items/crafting.ts";
import { decayFoodFreshness } from "../src/sim/items/food.ts";
import { equipItem } from "../src/sim/items/inventory.ts";
import { EquipSlot, ItemTypeId } from "../src/sim/items/types.ts";
import { Simulation } from "../src/sim/simulation.ts";
import { adjustAffinity } from "../src/sim/social/graph.ts";
import { depositToStorage } from "../src/sim/social/memory.ts";
import { setBlockId } from "../src/sim/world/buffers.ts";
import { StorageKind, registerHearth, registerStorageNode } from "../src/sim/world/overlays.ts";

describe("Food Variety, Opaque Nutrition & Decoupled Psychological Variety", () => {
  test("Physical food preparation: marrow wrapping, hammerstone cracking, hearth ember-roast, earth-oven pit-roast, drying-rack smoking, and smoking a wild hive", () => {
    const sim = new Simulation({ seed: 801, worldMode: "flat", flatFloorY: 16 });
    const cook = spawnActor(sim.pool, {
      name: "Cook",
      species: Species.Human,
      faction: Faction.Band,
      x: 100,
      y: 16,
      z: 100,
      playerId: "local",
    });

    // 1. Two-hand Qesem Cave marrow wrapping + hammerstone cracking
    equipItem(cook.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.MarrowBone, cook.id, cook.id));
    equipItem(cook.inventory, EquipSlot.OffHand, sim.items.create(ItemTypeId.RawHide, cook.id, cook.id));
    const wrap = performTwoHandCraft(sim.items, cook.inventory, cook.id);
    expect(wrap.ok).toBe(true);
    expect(wrap.primaryResult?.typeId).toBe(ItemTypeId.WrappedMarrowBone);

    equipItem(cook.inventory, EquipSlot.OffHand, wrap.primaryResult!);
    equipItem(cook.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.Hammerstone, cook.id, cook.id));
    const crack = performTwoHandCraft(sim.items, cook.inventory, cook.id);
    expect(crack.ok).toBe(true);
    expect(crack.primaryResult?.typeId).toBe(ItemTypeId.CrackedMarrow);

    // 2. In-world stations: HearthLit, EarthOven, DryingRack, WildHive
    setBlockId(sim.buffers, 101, 16, 100, BlockId.HearthLit);
    setBlockId(sim.buffers, 102, 16, 100, BlockId.EarthOven);
    setBlockId(sim.buffers, 103, 16, 100, BlockId.DryingRack);
    setBlockId(sim.buffers, 104, 16, 100, BlockId.WildHive);

    cook.inventory.slots[EquipSlot.OffHand] = null;
    equipItem(cook.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.RawTuber, cook.id, cook.id));
    expect(startWorldCraftProcess(sim.buffers, sim.overlays, cook.inventory, cook.id, 101, 16, 100, sim.clock.tick).ok).toBe(true);

    equipItem(cook.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.RawTuber, cook.id, cook.id));
    expect(startWorldCraftProcess(sim.buffers, sim.overlays, cook.inventory, cook.id, 102, 16, 100, sim.clock.tick).ok).toBe(true);

    equipItem(cook.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.RawMeat, cook.id, cook.id));
    expect(startWorldCraftProcess(sim.buffers, sim.overlays, cook.inventory, cook.id, 103, 16, 100, sim.clock.tick).ok).toBe(true);

    // Smoking a wild hive keeps the Torch in hand while harvesting WildHoneycomb
    equipItem(cook.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.Torch, cook.id, cook.id));
    expect(startWorldCraftProcess(sim.buffers, sim.overlays, cook.inventory, cook.id, 104, 16, 100, sim.clock.tick).ok).toBe(true);
    expect(cook.inventory.slots[EquipSlot.MainHand]?.typeId).toBe(ItemTypeId.Torch);

    sim.stepMany(95);

    expect(collectWorldCraftResult(sim.overlays, 101, 16, 100)?.typeId).toBe(ItemTypeId.EmberRoastedTuber);
    expect(collectWorldCraftResult(sim.overlays, 102, 16, 100)?.typeId).toBe(ItemTypeId.PitRoastedTuber);
    expect(collectWorldCraftResult(sim.overlays, 103, 16, 100)?.typeId).toBe(ItemTypeId.SmokedMeat);
    expect(collectWorldCraftResult(sim.overlays, 104, 16, 100)?.typeId).toBe(ItemTypeId.WildHoneycomb);
  });

  test("Opaque nutrition & rabbit starvation: lean-only diet triggers RabbitStarvation + CravingFat; RenderSnapshot exposes only diegetic cues", () => {
    const sim = new Simulation({ seed: 802, worldMode: "flat", flatFloorY: 16 });
    const hunter = spawnActor(sim.pool, {
      name: "Hunter",
      species: Species.Human,
      faction: Faction.Band,
      x: 100,
      y: 16,
      z: 100,
      playerId: "local",
    });

    // Deplete fat/lipids and eat exclusively lean CookedMeat
    hunter.nutrition.lipidPool = 100;
    hunter.nutrition.fatReserves = 400;
    for (let i = 0; i < 4; i++) {
      equipItem(hunter.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.CookedMeat, hunter.id, hunter.id));
      sim.consumeHeldFood(hunter.id, EquipSlot.MainHand);
    }

    const snap = extractRenderSnapshot(sim, "local");
    expect(snap.viewerSomatic).not.toBeNull();
    expect(snap.viewerSomatic!.symptoms).toContain(SomaticSymptom.RabbitStarvation);
    expect(snap.viewerSomatic!.craving).toBe(CravingCue.CravingFat);
    // Strict opacity check: RenderSnapshot contains no raw nutrient pool fields
    expect("lipidPool" in (snap.viewerSomatic as object)).toBe(false);
    expect("proteinPool" in (snap.viewerSomatic as object)).toBe(false);

    // Eating fatty CrackedMarrow and digesting resolves rabbit starvation
    equipItem(hunter.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.CrackedMarrow, hunter.id, hunter.id));
    sim.consumeHeldFood(hunter.id, EquipSlot.MainHand);
    sim.stepMany(80);
    const afterMarrow = evaluateSomaticReport(hunter.nutrition, sim.pool.bodyTempC[hunter.id]!);
    expect(afterMarrow.symptoms).not.toContain(SomaticSymptom.RabbitStarvation);
  });

  test("Decoupled psychological variety: monotonous diet spikes stress & drives AI foraging; prep change restores novelty; supernormal honey boosts mood despite low protein", () => {
    const sim = new Simulation({ seed: 803, worldMode: "flat", flatFloorY: 16 });
    const forager = spawnActor(sim.pool, {
      name: "Forager",
      species: Species.Human,
      faction: Faction.Band,
      x: 100,
      y: 16,
      z: 100,
    });

    // Eat the exact same EmberRoastedTuber 6 times -> severe monotony & stress spike
    const stressBefore = forager.stress;
    for (let i = 0; i < 6; i++) {
      equipItem(forager.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.EmberRoastedTuber, forager.id, forager.id));
      sim.consumeHeldFood(forager.id, EquipSlot.MainHand);
    }
    expect(forager.foodPsych.monotony).toBeGreaterThanOrEqual(65);
    expect(forager.stress).toBeGreaterThan(stressBefore);
    expect(getHedonicState(forager.foodPsych)).toBe(HedonicState.BleakMonotony);

    // Monotony pushes daytime AI hominid to forage further afield
    sim.step();
    expect(forager.state).toBe(ActorState.Forage);

    // Simply changing preparation method (EmberRoastedTuber -> PitRoastedTuber) triggers positive novelty!
    equipItem(forager.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.PitRoastedTuber, forager.id, forager.id));
    const pitOutcome = sim.consumeHeldFood(forager.id, EquipSlot.MainHand)!;
    expect(pitOutcome.noveltyBonus).toBeGreaterThan(0);
    expect(pitOutcome.stressDelta).toBeLessThan(0);

    // Supernormal treat (WildHoneycomb) yields big psychological reward even with depleted proteinPool
    forager.nutrition.proteinPool = 100;
    equipItem(forager.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.WildHoneycomb, forager.id, forager.id));
    const honeyOutcome = sim.consumeHeldFood(forager.id, EquipSlot.MainHand)!;
    expect(honeyOutcome.supernormalBonus).toBeGreaterThan(12);
    expect(honeyOutcome.moraleDelta).toBeGreaterThan(15);
    expect(forager.nutrition.proteinPool).toBeLessThan(150); // Still protein-deficient!
  });

  test("Spoilage & preservation: warm raw meat spoils faster than SmokedMeat, WrappedMarrowBone, and CachePit; spoiled food causes Nauseous", () => {
    const sim = new Simulation({ seed: 804, worldMode: "flat", flatFloorY: 16 });
    const rawMeat = sim.items.create(ItemTypeId.RawMeat, 1, 1);
    const smokedMeat = sim.items.create(ItemTypeId.SmokedMeat, 1, 1);
    const wrappedMarrow = sim.items.create(ItemTypeId.WrappedMarrowBone, 1, 1);
    const cachedMeat = sim.items.create(ItemTypeId.RawMeat, 1, 1);

    const cache = registerStorageNode(sim.overlays, 100, 15, 100, StorageKind.CachePit, 1);
    depositToStorage(cache, 1, cachedMeat);

    // Simulate 300 seconds at 28C
    decayFoodFreshness(rawMeat, 300, 28, false);
    decayFoodFreshness(smokedMeat, 300, 28, false);
    decayFoodFreshness(wrappedMarrow, 300, 28, false);
    decayFoodFreshness(cachedMeat, 300, 28, true);

    expect(rawMeat.durability).toBeLessThan(cachedMeat.durability);
    expect(cachedMeat.durability).toBeLessThan(smokedMeat.durability);
    expect(wrappedMarrow.durability).toBeGreaterThan(smokedMeat.durability);

    // Eating spoiled meat (< 60 freshness) spikes toxinLoad -> Nauseous
    const eater = spawnActor(sim.pool, { name: "Eater", species: Species.Human, faction: Faction.Band, x: 100, y: 16, z: 100 });
    const rotten = sim.items.create(ItemTypeId.RawMeat, eater.id, eater.id, 10);
    equipItem(eater.inventory, EquipSlot.MainHand, rotten);
    sim.consumeHeldFood(eater.id, EquipSlot.MainHand);
    const report = evaluateSomaticReport(eater.nutrition, sim.pool.bodyTempC[eater.id]!);
    expect(report.symptoms).toContain(SomaticSymptom.Nauseous);
  });

  test("Hearth social feasting amplifies psychological morale reward and mutual warmth", () => {
    const sim = new Simulation({ seed: 805, worldMode: "flat", flatFloorY: 16 });
    registerHearth(sim.overlays, 100, 16, 100, true, 5000);

    const solo = spawnActor(sim.pool, { name: "Solo", species: Species.Human, faction: Faction.Band, x: 150, y: 16, z: 150 });
    const feaster = spawnActor(sim.pool, { name: "Feaster", species: Species.Human, faction: Faction.Band, x: 101, y: 16, z: 100 });
    const friend = spawnActor(sim.pool, { name: "Friend", species: Species.Human, faction: Faction.Band, x: 99, y: 16, z: 100 });
    adjustAffinity(sim.social, feaster.humanIndex, friend.humanIndex, 25);

    equipItem(solo.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.RoastedTortoise, solo.id, solo.id));
    equipItem(feaster.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.RoastedTortoise, feaster.id, feaster.id));

    const soloOut = sim.consumeHeldFood(solo.id, EquipSlot.MainHand)!;
    const feastOut = sim.consumeHeldFood(feaster.id, EquipSlot.MainHand)!;

    expect(feastOut.socialMultiplier).toBeGreaterThan(soloOut.socialMultiplier);
    expect(feastOut.moraleDelta).toBeGreaterThan(soloOut.moraleDelta);
  });
});
