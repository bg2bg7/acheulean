import {
  EQUIP_SLOT_COUNT,
  EquipSlot,
  getItemDef,
  type ItemInstance,
} from "./types.ts";

export interface PhysicalInventory {
  slots: Array<ItemInstance | null>;
}

export function createPhysicalInventory(): PhysicalInventory {
  return {
    slots: new Array<ItemInstance | null>(EQUIP_SLOT_COUNT).fill(null),
  };
}

export function isHaulingHeavy(inv: Readonly<PhysicalInventory>): boolean {
  const back = inv.slots[EquipSlot.Back];
  return back !== null && back !== undefined && getItemDef(back.typeId).isHeavyHaul;
}

/**
 * Attempts to equip an item into a specific physical slot.
 * Enforces slot compatibility and the rule that hauling a CarcassQuarter on Back blocks 2H weapons.
 */
export function equipItem(
  inv: PhysicalInventory,
  slot: EquipSlot,
  item: ItemInstance,
): { ok: boolean; displaced: ItemInstance | null; reason?: string } {
  const def = getItemDef(item.typeId);
  if (!def.allowedSlots.includes(slot)) {
    return { ok: false, displaced: null, reason: "incompatible_slot" };
  }
  if (def.twoHanded && isHaulingHeavy(inv)) {
    return { ok: false, displaced: null, reason: "blocked_by_heavy_haul" };
  }
  if (def.isHeavyHaul && slot === EquipSlot.Back) {
    const main = inv.slots[EquipSlot.MainHand];
    if (main && getItemDef(main.typeId).twoHanded) {
      return { ok: false, displaced: null, reason: "must_unequip_2h_first" };
    }
  }
  const displaced = inv.slots[slot] ?? null;
  inv.slots[slot] = item;
  return { ok: true, displaced };
}

export function unequipItem(inv: PhysicalInventory, slot: EquipSlot): ItemInstance | null {
  const item = inv.slots[slot] ?? null;
  inv.slots[slot] = null;
  return item;
}

/** Sprint speed multiplier: hauling a CarcassQuarter on Back halves sprint speed. */
export function getSprintSpeedMultiplier(inv: Readonly<PhysicalInventory>): number {
  let mult = 1.0;
  if (isHaulingHeavy(inv)) mult *= 0.5;
  const feet = inv.slots[EquipSlot.Feet];
  if (feet && feet.durability > 0) mult *= 1.06;
  return mult;
}

/**
 * Effective thermal insulation across worn slots.
 * Wet hides lose insulation proportionally to wetness (0..255).
 */
export function getEffectiveInsulation(inv: Readonly<PhysicalInventory>): number {
  let total = 0;
  for (const slot of [EquipSlot.Head, EquipSlot.Torso, EquipSlot.Legs, EquipSlot.Feet]) {
    const item = inv.slots[slot];
    if (!item || item.durability === 0) continue;
    const def = getItemDef(item.typeId);
    const dryFactor = 1 - (item.wetness / 255) * 0.85;
    total += def.insulation * dryFactor;
  }
  return total;
}

export function getSlashArmor(inv: Readonly<PhysicalInventory>): number {
  let total = 0;
  for (let s = 0; s < EQUIP_SLOT_COUNT; s++) {
    const item = inv.slots[s];
    if (!item || item.durability === 0) continue;
    total += getItemDef(item.typeId).slashArmor;
  }
  return Math.min(0.75, total);
}

/** Dries wet equipped items when standing near a lit hearth. */
export function dryInventoryNearFire(inv: PhysicalInventory, amount: number): void {
  for (let s = 0; s < EQUIP_SLOT_COUNT; s++) {
    const item = inv.slots[s];
    if (item && item.wetness > 0) {
      item.wetness = Math.max(0, item.wetness - amount);
    }
  }
}

/** Wets equipped items during rain exposure or wading in water (reduces hide insulation). */
export function wetInventory(inv: PhysicalInventory, amount: number): void {
  for (const slot of [EquipSlot.Head, EquipSlot.Torso, EquipSlot.Legs, EquipSlot.Feet]) {
    const item = inv.slots[slot];
    if (item && item.wetness < 255) {
      item.wetness = Math.min(255, item.wetness + amount);
    }
  }
}
