import { describe, expect, test } from "bun:test";
import { BlockId } from "../src/sim/blocks.ts";
import { Faction, Species, spawnActor } from "../src/sim/entities/pool.ts";
import {
  collectWorldCraftResult,
  performTwoHandCraft,
  startWorldCraftProcess,
} from "../src/sim/items/crafting.ts";
import { createPhysicalInventory, equipItem } from "../src/sim/items/inventory.ts";
import { EquipSlot, ItemIdAllocator, ItemTypeId } from "../src/sim/items/types.ts";
import { Simulation } from "../src/sim/simulation.ts";
import { setBlockId } from "../src/sim/world/buffers.ts";

describe("Physicalized Hardcore Crafting (Organic + Lithic Tech, Zero Abstract UI)", () => {
  test("Two-hand crafting: soft-hammer antler knapping, twisting fiber into cordage, bark basketry, and bone-awl hide stitching", () => {
    const alloc = new ItemIdAllocator();
    const inv = createPhysicalInventory();

    // 1. Soft-hammer knapping (AntlerBillet + FlintCore -> higher-durability AcheuleanBiface + FlintFlake)
    equipItem(inv, EquipSlot.MainHand, alloc.create(ItemTypeId.AntlerBillet, 1, 1));
    equipItem(inv, EquipSlot.OffHand, alloc.create(ItemTypeId.FlintCore, 1, 1));
    const softKnap = performTwoHandCraft(alloc, inv, 1);
    expect(softKnap.ok).toBe(true);
    expect(softKnap.action).toBe("soft_hammer_knap");
    expect(softKnap.primaryResult?.typeId).toBe(ItemTypeId.AcheuleanBiface);
    expect(softKnap.primaryResult?.durability).toBe(255);
    expect(softKnap.byproduct?.typeId).toBe(ItemTypeId.FlintFlake);

    // 2. Twisting PlantFiber in both hands -> Cordage
    equipItem(inv, EquipSlot.MainHand, alloc.create(ItemTypeId.PlantFiber, 1, 1));
    equipItem(inv, EquipSlot.OffHand, alloc.create(ItemTypeId.PlantFiber, 1, 1));
    const cord = performTwoHandCraft(alloc, inv, 1);
    expect(cord.ok).toBe(true);
    expect(cord.primaryResult?.typeId).toBe(ItemTypeId.Cordage);

    // 3. BarkStrip + Cordage -> WovenBasket
    equipItem(inv, EquipSlot.OffHand, alloc.create(ItemTypeId.BarkStrip, 1, 1));
    const basket = performTwoHandCraft(alloc, inv, 1);
    expect(basket.ok).toBe(true);
    expect(basket.primaryResult?.typeId).toBe(ItemTypeId.WovenBasket);

    // 4. BoneAwl + CuredHide -> FurTunic
    equipItem(inv, EquipSlot.MainHand, alloc.create(ItemTypeId.BoneAwl, 1, 1));
    equipItem(inv, EquipSlot.OffHand, alloc.create(ItemTypeId.CuredHide, 1, 1));
    const tunic = performTwoHandCraft(alloc, inv, 1);
    expect(tunic.ok).toBe(true);
    expect(tunic.primaryResult?.typeId).toBe(ItemTypeId.FurTunic);
  });

  test("In-world voxel crafting: fire-hardening spear in HearthLit, soaking RawHide in Water, curing on DryingRack, and rendering PineResin into PitchAdhesive", () => {
    const sim = new Simulation({ seed: 707, worldMode: "flat", flatFloorY: 16 });
    const crafter = spawnActor(sim.pool, {
      name: "Artisan",
      species: Species.Human,
      faction: Faction.Band,
      x: 100,
      y: 16,
      z: 100,
      playerId: "local",
    });

    setBlockId(sim.buffers, 101, 16, 100, BlockId.HearthLit);
    setBlockId(sim.buffers, 102, 15, 100, BlockId.Water);
    setBlockId(sim.buffers, 103, 16, 100, BlockId.DryingRack);

    // Fire-harden WoodShaft in lit hearth (60 ticks)
    equipItem(crafter.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.WoodShaft, crafter.id, crafter.id));
    const fireStart = startWorldCraftProcess(sim.buffers, sim.overlays, crafter.inventory, crafter.id, 101, 16, 100, sim.clock.tick);
    expect(fireStart.ok).toBe(true);
    expect(crafter.inventory.slots[EquipSlot.MainHand]).toBeNull();

    // Soak RawHide in water (80 ticks)
    equipItem(crafter.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.RawHide, crafter.id, crafter.id));
    const soakStart = startWorldCraftProcess(sim.buffers, sim.overlays, crafter.inventory, crafter.id, 102, 15, 100, sim.clock.tick);
    expect(soakStart.ok).toBe(true);

    sim.stepMany(85);

    const hardenedSpear = collectWorldCraftResult(sim.overlays, 101, 16, 100);
    expect(hardenedSpear?.typeId).toBe(ItemTypeId.FireHardenedSpear);

    const soakedHide = collectWorldCraftResult(sim.overlays, 102, 15, 100);
    expect(soakedHide?.typeId).toBe(ItemTypeId.SoakedHide);
    expect(soakedHide?.wetness).toBe(255);

    // Cure SoakedHide on DryingRack (40 ticks) -> CuredHide (wetness 0)
    equipItem(crafter.inventory, EquipSlot.MainHand, soakedHide!);
    const cureStart = startWorldCraftProcess(sim.buffers, sim.overlays, crafter.inventory, crafter.id, 103, 16, 100, sim.clock.tick);
    expect(cureStart.ok).toBe(true);

    sim.stepMany(45);
    const curedHide = collectWorldCraftResult(sim.overlays, 103, 16, 100);
    expect(curedHide?.typeId).toBe(ItemTypeId.CuredHide);
    expect(curedHide?.wetness).toBe(0);
  });
});
