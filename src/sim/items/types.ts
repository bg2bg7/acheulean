export const enum EquipSlot {
  Head = 0,     // Hide hood, antler headdress (cold/prestige)
  Torso = 1,    // Fur tunic, grass cape (insulation/slash armor)
  Legs = 2,     // Hide leggings (brush speed/cold)
  Feet = 3,     // Leather wraps (speed/foot injury)
  Back = 4,     // Woven basket, quiver, or hauled carcass quarter
  MainHand = 5, // Spear, handaxe, biface, hammerstone, torch, digging stick
  OffHand = 6,  // Buckler, flint core, antler billet, spare javelin, basket
}

export const EQUIP_SLOT_COUNT = 7;
export const BAND_COMMONS_OWNER = 0;

/**
 * Acheulean material tech catalog: both preserved lithics AND perishable organic tech
 * (wood, bark, bone, antler, sinew, hide, fiber cordage, pine resin/pitch).
 */
export const enum ItemTypeId {
  None = 0,
  // Lithics
  FlintShard = 1,
  Hammerstone = 23,
  FlintCore = 24,
  FlintFlake = 25,
  AcheuleanBiface = 26,
  StoneHandaxe = 9,

  // Wood, Bark & Resin
  WoodShaft = 2,
  FireHardenedSpear = 27,
  BarkStrip = 28,
  PineResin = 29,
  PitchAdhesive = 30,

  // Bone, Antler & Sinew
  AntlerBillet = 31,
  BoneAwl = 32,
  Sinew = 33,

  // Hide & Fiber
  RawHide = 3,
  SoakedHide = 34,
  CuredHide = 35,
  PlantFiber = 4,
  Cordage = 36,

  // Food & Carcass
  RawMeat = 5,
  CookedMeat = 6,
  SmokedMeat = 37,
  Berries = 7,
  FermentedFruit = 38,
  CarcassQuarter = 8,
  RawTuber = 39,
  EmberRoastedTuber = 40,
  PitRoastedTuber = 41,
  MarrowBone = 42,
  WrappedMarrowBone = 43,
  CrackedMarrow = 44,
  WildNuts = 45,
  CrackedNuts = 46,
  RawFish = 47,
  SmokedFish = 48,
  Shellfish = 49,
  RoastedTortoise = 50,
  WildHoneycomb = 51,
  Insects = 52,

  // Weapons, Tools & Clothing
  WoodenSpear = 10,
  FlintSpear = 11,
  Javelin = 12,
  Torch = 13,
  DiggingStick = 14,
  HideBuckler = 15,
  HideHood = 16,
  AntlerHeaddress = 17,
  FurTunic = 18,
  GrassCape = 19,
  HideLeggings = 20,
  LeatherWraps = 21,
  WovenBasket = 22,
}

export interface ItemTypeDef {
  readonly typeId: ItemTypeId;
  readonly name: string;
  readonly allowedSlots: readonly EquipSlot[];
  readonly twoHanded: boolean;
  readonly isHeavyHaul: boolean;
  readonly insulation: number;
  readonly slashArmor: number;
  readonly damage: number;
  readonly bleedPower: number;
  readonly range: number;
  readonly calories: number;
  readonly paletteId: number;
}

const HANDS: readonly EquipSlot[] = [EquipSlot.MainHand, EquipSlot.OffHand];

const ITEM_DEFS: Record<ItemTypeId, ItemTypeDef> = {
  [ItemTypeId.None]: { typeId: ItemTypeId.None, name: "none", allowedSlots: [], twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 0, paletteId: 0 },
  [ItemTypeId.FlintShard]: { typeId: ItemTypeId.FlintShard, name: "flint_shard", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 5, bleedPower: 0.4, range: 1.4, calories: 0, paletteId: 1 },
  [ItemTypeId.WoodShaft]: { typeId: ItemTypeId.WoodShaft, name: "wood_shaft", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 4, bleedPower: 0, range: 1.8, calories: 0, paletteId: 2 },
  [ItemTypeId.RawHide]: { typeId: ItemTypeId.RawHide, name: "raw_hide", allowedSlots: [EquipSlot.MainHand, EquipSlot.OffHand, EquipSlot.Back], twoHanded: false, isHeavyHaul: false, insulation: 1, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 0, paletteId: 3 },
  [ItemTypeId.PlantFiber]: { typeId: ItemTypeId.PlantFiber, name: "plant_fiber", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 0, paletteId: 4 },
  [ItemTypeId.RawMeat]: { typeId: ItemTypeId.RawMeat, name: "raw_meat", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 260, paletteId: 5 },
  [ItemTypeId.CookedMeat]: { typeId: ItemTypeId.CookedMeat, name: "cooked_meat", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 420, paletteId: 6 },
  [ItemTypeId.SmokedMeat]: { typeId: ItemTypeId.SmokedMeat, name: "smoked_meat", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 390, paletteId: 37 },
  [ItemTypeId.Berries]: { typeId: ItemTypeId.Berries, name: "berries", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 90, paletteId: 7 },
  [ItemTypeId.FermentedFruit]: { typeId: ItemTypeId.FermentedFruit, name: "fermented_fruit", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 130, paletteId: 38 },
  [ItemTypeId.CarcassQuarter]: { typeId: ItemTypeId.CarcassQuarter, name: "carcass_quarter", allowedSlots: [EquipSlot.Back], twoHanded: false, isHeavyHaul: true, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 1400, paletteId: 8 },
  [ItemTypeId.RawTuber]: { typeId: ItemTypeId.RawTuber, name: "raw_tuber", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 140, paletteId: 39 },
  [ItemTypeId.EmberRoastedTuber]: { typeId: ItemTypeId.EmberRoastedTuber, name: "ember_roasted_tuber", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 320, paletteId: 40 },
  [ItemTypeId.PitRoastedTuber]: { typeId: ItemTypeId.PitRoastedTuber, name: "pit_roasted_tuber", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 410, paletteId: 41 },
  [ItemTypeId.MarrowBone]: { typeId: ItemTypeId.MarrowBone, name: "marrow_bone", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 6, bleedPower: 0, range: 1.5, calories: 0, paletteId: 42 },
  [ItemTypeId.WrappedMarrowBone]: { typeId: ItemTypeId.WrappedMarrowBone, name: "wrapped_marrow_bone", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 4, bleedPower: 0, range: 1.4, calories: 0, paletteId: 43 },
  [ItemTypeId.CrackedMarrow]: { typeId: ItemTypeId.CrackedMarrow, name: "cracked_marrow", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 580, paletteId: 44 },
  [ItemTypeId.WildNuts]: { typeId: ItemTypeId.WildNuts, name: "wild_nuts", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 0, paletteId: 45 },
  [ItemTypeId.CrackedNuts]: { typeId: ItemTypeId.CrackedNuts, name: "cracked_nuts", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 360, paletteId: 46 },
  [ItemTypeId.RawFish]: { typeId: ItemTypeId.RawFish, name: "raw_fish", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 220, paletteId: 47 },
  [ItemTypeId.SmokedFish]: { typeId: ItemTypeId.SmokedFish, name: "smoked_fish", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 370, paletteId: 48 },
  [ItemTypeId.Shellfish]: { typeId: ItemTypeId.Shellfish, name: "shellfish", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 190, paletteId: 49 },
  [ItemTypeId.RoastedTortoise]: { typeId: ItemTypeId.RoastedTortoise, name: "roasted_tortoise", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 460, paletteId: 50 },
  [ItemTypeId.WildHoneycomb]: { typeId: ItemTypeId.WildHoneycomb, name: "wild_honeycomb", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 520, paletteId: 51 },
  [ItemTypeId.Insects]: { typeId: ItemTypeId.Insects, name: "insects", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 160, paletteId: 52 },
  [ItemTypeId.StoneHandaxe]: { typeId: ItemTypeId.StoneHandaxe, name: "stone_handaxe", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 14, bleedPower: 0.6, range: 1.7, calories: 0, paletteId: 9 },
  [ItemTypeId.WoodenSpear]: { typeId: ItemTypeId.WoodenSpear, name: "wooden_spear", allowedSlots: [EquipSlot.MainHand], twoHanded: true, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 16, bleedPower: 1.2, range: 2.8, calories: 0, paletteId: 10 },
  [ItemTypeId.FlintSpear]: { typeId: ItemTypeId.FlintSpear, name: "flint_spear", allowedSlots: [EquipSlot.MainHand], twoHanded: true, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 24, bleedPower: 2.2, range: 3.0, calories: 0, paletteId: 11 },
  [ItemTypeId.Javelin]: { typeId: ItemTypeId.Javelin, name: "javelin", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 18, bleedPower: 1.8, range: 12.0, calories: 0, paletteId: 12 },
  [ItemTypeId.Torch]: { typeId: ItemTypeId.Torch, name: "torch", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 1, slashArmor: 0, damage: 8, bleedPower: 0, range: 1.6, calories: 0, paletteId: 13 },
  [ItemTypeId.DiggingStick]: { typeId: ItemTypeId.DiggingStick, name: "digging_stick", allowedSlots: [EquipSlot.MainHand], twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 6, bleedPower: 0, range: 1.8, calories: 0, paletteId: 14 },
  [ItemTypeId.HideBuckler]: { typeId: ItemTypeId.HideBuckler, name: "hide_buckler", allowedSlots: [EquipSlot.OffHand], twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0.2, damage: 4, bleedPower: 0, range: 1.2, calories: 0, paletteId: 15 },
  [ItemTypeId.HideHood]: { typeId: ItemTypeId.HideHood, name: "hide_hood", allowedSlots: [EquipSlot.Head], twoHanded: false, isHeavyHaul: false, insulation: 4, slashArmor: 0.05, damage: 0, bleedPower: 0, range: 0, calories: 0, paletteId: 16 },
  [ItemTypeId.AntlerHeaddress]: { typeId: ItemTypeId.AntlerHeaddress, name: "antler_headdress", allowedSlots: [EquipSlot.Head], twoHanded: false, isHeavyHaul: false, insulation: 3, slashArmor: 0.08, damage: 0, bleedPower: 0, range: 0, calories: 0, paletteId: 17 },
  [ItemTypeId.FurTunic]: { typeId: ItemTypeId.FurTunic, name: "fur_tunic", allowedSlots: [EquipSlot.Torso], twoHanded: false, isHeavyHaul: false, insulation: 8, slashArmor: 0.25, damage: 0, bleedPower: 0, range: 0, calories: 0, paletteId: 18 },
  [ItemTypeId.GrassCape]: { typeId: ItemTypeId.GrassCape, name: "grass_cape", allowedSlots: [EquipSlot.Torso], twoHanded: false, isHeavyHaul: false, insulation: 4, slashArmor: 0.08, damage: 0, bleedPower: 0, range: 0, calories: 0, paletteId: 19 },
  [ItemTypeId.HideLeggings]: { typeId: ItemTypeId.HideLeggings, name: "hide_leggings", allowedSlots: [EquipSlot.Legs], twoHanded: false, isHeavyHaul: false, insulation: 5, slashArmor: 0.12, damage: 0, bleedPower: 0, range: 0, calories: 0, paletteId: 20 },
  [ItemTypeId.LeatherWraps]: { typeId: ItemTypeId.LeatherWraps, name: "leather_wraps", allowedSlots: [EquipSlot.Feet], twoHanded: false, isHeavyHaul: false, insulation: 3, slashArmor: 0.05, damage: 0, bleedPower: 0, range: 0, calories: 0, paletteId: 21 },
  [ItemTypeId.WovenBasket]: { typeId: ItemTypeId.WovenBasket, name: "woven_basket", allowedSlots: [EquipSlot.Back, EquipSlot.OffHand], twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 0, paletteId: 22 },
  [ItemTypeId.Hammerstone]: { typeId: ItemTypeId.Hammerstone, name: "hammerstone", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 11, bleedPower: 0, range: 1.5, calories: 0, paletteId: 23 },
  [ItemTypeId.FlintCore]: { typeId: ItemTypeId.FlintCore, name: "flint_core", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 7, bleedPower: 0.2, range: 1.4, calories: 0, paletteId: 24 },
  [ItemTypeId.FlintFlake]: { typeId: ItemTypeId.FlintFlake, name: "flint_flake", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 8, bleedPower: 1.1, range: 1.4, calories: 0, paletteId: 25 },
  [ItemTypeId.AcheuleanBiface]: { typeId: ItemTypeId.AcheuleanBiface, name: "acheulean_biface", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 17, bleedPower: 1.3, range: 1.7, calories: 0, paletteId: 26 },
  [ItemTypeId.FireHardenedSpear]: { typeId: ItemTypeId.FireHardenedSpear, name: "fire_hardened_spear", allowedSlots: [EquipSlot.MainHand], twoHanded: true, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 20, bleedPower: 1.6, range: 2.9, calories: 0, paletteId: 27 },
  [ItemTypeId.BarkStrip]: { typeId: ItemTypeId.BarkStrip, name: "bark_strip", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 0, paletteId: 28 },
  [ItemTypeId.PineResin]: { typeId: ItemTypeId.PineResin, name: "pine_resin", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 0, paletteId: 29 },
  [ItemTypeId.PitchAdhesive]: { typeId: ItemTypeId.PitchAdhesive, name: "pitch_adhesive", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 0, paletteId: 30 },
  [ItemTypeId.AntlerBillet]: { typeId: ItemTypeId.AntlerBillet, name: "antler_billet", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 9, bleedPower: 0.2, range: 1.5, calories: 0, paletteId: 31 },
  [ItemTypeId.BoneAwl]: { typeId: ItemTypeId.BoneAwl, name: "bone_awl", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 7, bleedPower: 0.9, range: 1.4, calories: 0, paletteId: 32 },
  [ItemTypeId.Sinew]: { typeId: ItemTypeId.Sinew, name: "sinew", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 0, paletteId: 33 },
  [ItemTypeId.SoakedHide]: { typeId: ItemTypeId.SoakedHide, name: "soaked_hide", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 0, paletteId: 34 },
  [ItemTypeId.CuredHide]: { typeId: ItemTypeId.CuredHide, name: "cured_hide", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 3, slashArmor: 0.05, damage: 0, bleedPower: 0, range: 0, calories: 0, paletteId: 35 },
  [ItemTypeId.Cordage]: { typeId: ItemTypeId.Cordage, name: "cordage", allowedSlots: HANDS, twoHanded: false, isHeavyHaul: false, insulation: 0, slashArmor: 0, damage: 0, bleedPower: 0, range: 0, calories: 0, paletteId: 36 },
};

export interface ItemInstance {
  itemId: number;
  typeId: ItemTypeId;
  durability: number; // 0-255
  wetness: number;    // 0-255 (wet hides lose insulation until dried by fire)
  ownerId: number;    // EntityId, or 0 for BAND_COMMONS
  creatorId: number;  // Craftsmanship & provenance
}

export function getItemDef(typeId: ItemTypeId): ItemTypeDef {
  return ITEM_DEFS[typeId] ?? ITEM_DEFS[ItemTypeId.None];
}

export class ItemIdAllocator {
  private nextId = 1;

  create(
    typeId: ItemTypeId,
    ownerId: number,
    creatorId: number,
    durability = 255,
    wetness = 0,
  ): ItemInstance {
    return {
      itemId: this.nextId++,
      typeId,
      durability: Math.max(0, Math.min(255, durability)),
      wetness: Math.max(0, Math.min(255, wetness)),
      ownerId,
      creatorId,
    };
  }
}
