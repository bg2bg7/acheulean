import { BlockId } from "../blocks.ts";
import { getBlockId, inBounds, voxelIndex, type WorldBuffers } from "../world/buffers.ts";
import { CraftProcessKind, type WorldCraftProcess, type WorldOverlays } from "../world/overlays.ts";
import type { PhysicalInventory } from "./inventory.ts";
import {
  EquipSlot,
  ItemIdAllocator,
  ItemTypeId,
  type ItemInstance,
} from "./types.ts";

export interface TwoHandCraftResult {
  readonly ok: boolean;
  readonly action: string;
  readonly primaryResult: ItemInstance | null;
  readonly byproduct: ItemInstance | null;
  readonly reason?: string;
}

/**
 * Pure physicalized two-hand crafting (MainHand + OffHand) — zero abstract crafting menus.
 * Supports lithic knapping (hard-hammer & soft-hammer antler billet), organic cordage/weaving,
 * bone/antler stitching, and resin/sinew hafting.
 */
export function performTwoHandCraft(
  allocator: ItemIdAllocator,
  inv: PhysicalInventory,
  crafterId: number,
): TwoHandCraftResult {
  const main = inv.slots[EquipSlot.MainHand] ?? null;
  const off = inv.slots[EquipSlot.OffHand] ?? null;
  if (!main || !off) {
    return { ok: false, action: "none", primaryResult: null, byproduct: null, reason: "requires_both_hands" };
  }

  // 1. Lithic knapping: Hammerstone or AntlerBillet (MainHand) strikes FlintCore (OffHand)
  if (
    (main.typeId === ItemTypeId.Hammerstone || main.typeId === ItemTypeId.AntlerBillet) &&
    off.typeId === ItemTypeId.FlintCore
  ) {
    const softHammer = main.typeId === ItemTypeId.AntlerBillet;
    const bifaceDurability = softHammer ? 255 : 210;
    const biface = allocator.create(ItemTypeId.AcheuleanBiface, crafterId, crafterId, bifaceDurability);
    const flake = allocator.create(ItemTypeId.FlintFlake, crafterId, crafterId, 180);
    main.durability = Math.max(1, main.durability - (softHammer ? 6 : 10));
    inv.slots[EquipSlot.OffHand] = biface;
    return {
      ok: true,
      action: softHammer ? "soft_hammer_knap" : "hard_hammer_knap",
      primaryResult: biface,
      byproduct: flake,
    };
  }

  // 2. Organic cordage: twisting PlantFiber in both hands -> Cordage
  if (main.typeId === ItemTypeId.PlantFiber && off.typeId === ItemTypeId.PlantFiber) {
    const cordage = allocator.create(ItemTypeId.Cordage, crafterId, crafterId);
    inv.slots[EquipSlot.MainHand] = cordage;
    inv.slots[EquipSlot.OffHand] = null;
    return { ok: true, action: "twist_cordage", primaryResult: cordage, byproduct: null };
  }

  // 3. Shaping a spear shaft: FlintFlake or AcheuleanBiface (MainHand) shaves WoodShaft (OffHand) -> WoodenSpear
  if (
    (main.typeId === ItemTypeId.FlintFlake || main.typeId === ItemTypeId.AcheuleanBiface) &&
    off.typeId === ItemTypeId.WoodShaft
  ) {
    const spear = allocator.create(ItemTypeId.WoodenSpear, crafterId, crafterId);
    main.durability = Math.max(1, main.durability - 8);
    inv.slots[EquipSlot.MainHand] = spear;
    inv.slots[EquipSlot.OffHand] = null;
    return { ok: true, action: "shave_spear", primaryResult: spear, byproduct: null };
  }

  // 4. Hafting a flint spear: WoodenSpear or FireHardenedSpear (MainHand) + PitchAdhesive or Sinew (OffHand) -> FlintSpear
  if (
    (main.typeId === ItemTypeId.WoodenSpear || main.typeId === ItemTypeId.FireHardenedSpear) &&
    (off.typeId === ItemTypeId.PitchAdhesive || off.typeId === ItemTypeId.Sinew)
  ) {
    const flintSpear = allocator.create(ItemTypeId.FlintSpear, crafterId, crafterId);
    inv.slots[EquipSlot.MainHand] = flintSpear;
    inv.slots[EquipSlot.OffHand] = null;
    return { ok: true, action: "haft_spear", primaryResult: flintSpear, byproduct: null };
  }

  // 5. Hide working: BoneAwl (MainHand) stitches CuredHide (OffHand) -> FurTunic
  if (main.typeId === ItemTypeId.BoneAwl && off.typeId === ItemTypeId.CuredHide) {
    const tunic = allocator.create(ItemTypeId.FurTunic, crafterId, crafterId);
    main.durability = Math.max(1, main.durability - 10);
    inv.slots[EquipSlot.OffHand] = tunic;
    return { ok: true, action: "stitch_tunic", primaryResult: tunic, byproduct: null };
  }

  // 6. Basketry: BarkStrip + Cordage -> WovenBasket
  if (
    (main.typeId === ItemTypeId.BarkStrip && off.typeId === ItemTypeId.Cordage) ||
    (main.typeId === ItemTypeId.Cordage && off.typeId === ItemTypeId.BarkStrip)
  ) {
    const basket = allocator.create(ItemTypeId.WovenBasket, crafterId, crafterId);
    inv.slots[EquipSlot.MainHand] = null;
    inv.slots[EquipSlot.OffHand] = basket;
    return { ok: true, action: "weave_basket", primaryResult: basket, byproduct: null };
  }

  // 7. Qesem Cave marrow caching: MarrowBone + RawHide -> WrappedMarrowBone (slows spoilage 10x)
  if (
    (main.typeId === ItemTypeId.MarrowBone && off.typeId === ItemTypeId.RawHide) ||
    (main.typeId === ItemTypeId.RawHide && off.typeId === ItemTypeId.MarrowBone)
  ) {
    const bone = main.typeId === ItemTypeId.MarrowBone ? main : off;
    const wrapped = allocator.create(ItemTypeId.WrappedMarrowBone, crafterId, crafterId, bone.durability);
    inv.slots[EquipSlot.MainHand] = wrapped;
    inv.slots[EquipSlot.OffHand] = null;
    return { ok: true, action: "wrap_marrow_bone", primaryResult: wrapped, byproduct: null };
  }

  // 8. Hammerstone cracking: Hammerstone (MainHand) + MarrowBone/WrappedMarrowBone (OffHand) -> CrackedMarrow
  if (
    main.typeId === ItemTypeId.Hammerstone &&
    (off.typeId === ItemTypeId.MarrowBone || off.typeId === ItemTypeId.WrappedMarrowBone)
  ) {
    const marrow = allocator.create(ItemTypeId.CrackedMarrow, crafterId, crafterId, off.durability);
    main.durability = Math.max(1, main.durability - 4);
    inv.slots[EquipSlot.OffHand] = marrow;
    return { ok: true, action: "crack_marrow", primaryResult: marrow, byproduct: null };
  }

  // 9. Hammerstone cracking: Hammerstone (MainHand) + WildNuts (OffHand) -> CrackedNuts
  if (main.typeId === ItemTypeId.Hammerstone && off.typeId === ItemTypeId.WildNuts) {
    const nuts = allocator.create(ItemTypeId.CrackedNuts, crafterId, crafterId, off.durability);
    main.durability = Math.max(1, main.durability - 2);
    inv.slots[EquipSlot.OffHand] = nuts;
    return { ok: true, action: "crack_nuts", primaryResult: nuts, byproduct: null };
  }

  return { ok: false, action: "none", primaryResult: null, byproduct: null, reason: "no_physical_interaction" };
}

/**
 * Initiates a multi-tick in-world physical crafting / food-prep process on a target voxel:
 * - HearthLit + WoodShaft / PineResin / RawMeat / RawTuber / RawFish
 * - EarthOven + RawTuber (pit-roasting)
 * - DryingRack + SoakedHide / RawMeat / RawFish (curing & smoking)
 * - StoneAnvil + MarrowBone / WrappedMarrowBone / WildNuts
 * - WildHive + Torch (smoking bees to harvest WildHoneycomb)
 * - Water + RawHide (soaking)
 */
export function startWorldCraftProcess(
  buffers: Readonly<WorldBuffers>,
  overlays: WorldOverlays,
  inv: PhysicalInventory,
  actorId: number,
  x: number,
  y: number,
  z: number,
  currentTick: number,
): { ok: boolean; process: WorldCraftProcess | null; reason?: string } {
  if (!inBounds(x, y, z)) return { ok: false, process: null, reason: "out_of_bounds" };
  const idx = voxelIndex(x, y, z);
  if (overlays.craftProcesses.has(idx)) {
    return { ok: false, process: null, reason: "station_occupied" };
  }

  const blockId = getBlockId(buffers, x, y, z);
  const slotToUse: EquipSlot | null =
    inv.slots[EquipSlot.MainHand] ? EquipSlot.MainHand :
    inv.slots[EquipSlot.OffHand] ? EquipSlot.OffHand :
    null;

  if (slotToUse === null) return { ok: false, process: null, reason: "empty_hands" };
  const held = inv.slots[slotToUse]!;

  let kind: CraftProcessKind | null = null;
  let durationTicks = 0;
  let consumeInput = true;

  if (blockId === BlockId.HearthLit) {
    if (held.typeId === ItemTypeId.WoodShaft) {
      kind = CraftProcessKind.FireHardenSpear;
      durationTicks = 60;
    } else if (held.typeId === ItemTypeId.PineResin) {
      kind = CraftProcessKind.RenderPitch;
      durationTicks = 40;
    } else if (held.typeId === ItemTypeId.RawMeat) {
      kind = CraftProcessKind.RoastMeat;
      durationTicks = 50;
    } else if (held.typeId === ItemTypeId.RawTuber) {
      kind = CraftProcessKind.EmberRoastTuber;
      durationTicks = 40;
    } else if (held.typeId === ItemTypeId.RawFish) {
      kind = CraftProcessKind.SmokeFish;
      durationTicks = 45;
    }
  } else if (blockId === BlockId.EarthOven) {
    if (held.typeId === ItemTypeId.RawTuber) {
      kind = CraftProcessKind.PitRoastTuber;
      durationTicks = 80;
    }
  } else if (blockId === BlockId.Water && held.typeId === ItemTypeId.RawHide) {
    kind = CraftProcessKind.SoakHide;
    durationTicks = 80;
  } else if (blockId === BlockId.DryingRack) {
    if (held.typeId === ItemTypeId.SoakedHide) {
      kind = CraftProcessKind.CureHideOnRack;
      durationTicks = 40;
    } else if (held.typeId === ItemTypeId.RawMeat) {
      kind = CraftProcessKind.SmokeMeat;
      durationTicks = 90;
    } else if (held.typeId === ItemTypeId.RawFish) {
      kind = CraftProcessKind.SmokeFish;
      durationTicks = 70;
    }
  } else if (blockId === BlockId.StoneAnvil) {
    if (held.typeId === ItemTypeId.MarrowBone || held.typeId === ItemTypeId.WrappedMarrowBone) {
      kind = CraftProcessKind.CrackMarrowOnAnvil;
      durationTicks = 10;
    } else if (held.typeId === ItemTypeId.WildNuts) {
      kind = CraftProcessKind.CrackNutsOnAnvil;
      durationTicks = 10;
    }
  } else if (blockId === BlockId.WildHive && held.typeId === ItemTypeId.Torch) {
    kind = CraftProcessKind.SmokeWildHive;
    durationTicks = 20;
    consumeInput = false; // Torch stays in hand while smoking the hive
  }

  if (kind === null) {
    return { ok: false, process: null, reason: "incompatible_voxel_or_item" };
  }

  if (consumeInput) {
    inv.slots[slotToUse] = null;
  }
  const proc: WorldCraftProcess = {
    x,
    y,
    z,
    kind,
    inputItem: held,
    ownerId: actorId,
    startedTick: currentTick,
    durationTicks,
    completedItem: null,
  };
  overlays.craftProcesses.set(idx, proc);
  return { ok: true, process: proc };
}

/** Advances all active in-world craft processes and materializes finished organic/lithic/food items. */
export function stepWorldCraftProcesses(
  overlays: WorldOverlays,
  allocator: ItemIdAllocator,
  currentTick: number,
): number {
  let completedCount = 0;
  for (const proc of overlays.craftProcesses.values()) {
    if (proc.completedItem !== null) continue;
    if (currentTick - proc.startedTick < proc.durationTicks) continue;

    let outType = ItemTypeId.None;
    let outWetness = 0;
    let outDurability = 255;
    switch (proc.kind) {
      case CraftProcessKind.FireHardenSpear:
        outType = ItemTypeId.FireHardenedSpear;
        break;
      case CraftProcessKind.RenderPitch:
        outType = ItemTypeId.PitchAdhesive;
        break;
      case CraftProcessKind.RoastMeat:
        outType = ItemTypeId.CookedMeat;
        break;
      case CraftProcessKind.EmberRoastTuber:
        outType = ItemTypeId.EmberRoastedTuber;
        break;
      case CraftProcessKind.PitRoastTuber:
        outType = ItemTypeId.PitRoastedTuber;
        break;
      case CraftProcessKind.SmokeMeat:
        outType = ItemTypeId.SmokedMeat;
        break;
      case CraftProcessKind.SmokeFish:
        outType = ItemTypeId.SmokedFish;
        break;
      case CraftProcessKind.CrackMarrowOnAnvil:
        outType = ItemTypeId.CrackedMarrow;
        outDurability = proc.inputItem.durability;
        break;
      case CraftProcessKind.CrackNutsOnAnvil:
        outType = ItemTypeId.CrackedNuts;
        outDurability = proc.inputItem.durability;
        break;
      case CraftProcessKind.SmokeWildHive:
        outType = ItemTypeId.WildHoneycomb;
        break;
      case CraftProcessKind.SoakHide:
        outType = ItemTypeId.SoakedHide;
        outWetness = 255;
        break;
      case CraftProcessKind.CureHideOnRack:
        outType = ItemTypeId.CuredHide;
        outWetness = 0;
        break;
    }

    proc.completedItem = allocator.create(outType, proc.ownerId, proc.ownerId, outDurability, outWetness);
    completedCount++;
  }
  return completedCount;
}

/** Collects a completed in-world craft item from a voxel station. */
export function collectWorldCraftResult(
  overlays: WorldOverlays,
  x: number,
  y: number,
  z: number,
): ItemInstance | null {
  if (!inBounds(x, y, z)) return null;
  const idx = voxelIndex(x, y, z);
  const proc = overlays.craftProcesses.get(idx);
  if (!proc || !proc.completedItem) return null;
  overlays.craftProcesses.delete(idx);
  return proc.completedItem;
}

/**
 * Field-dresses a large carcass into 4-6 heavy CarcassQuarter items
 * hauled on Back slots, creating the ambush window on the return trip.
 */
export function fieldDressCarcass(
  allocator: ItemIdAllocator,
  butcherId: number,
  ownerId: number,
  quarterCount: number,
): ItemInstance[] {
  const clamped = Math.max(4, Math.min(6, Math.round(quarterCount)));
  const quarters: ItemInstance[] = [];
  for (let i = 0; i < clamped; i++) {
    quarters.push(allocator.create(ItemTypeId.CarcassQuarter, ownerId, butcherId));
  }
  return quarters;
}
