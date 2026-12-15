import { ItemTypeId, type ItemInstance } from "./types.ts";

export const enum FoodFamily {
  RedMeat = 0,
  MarrowFat = 1,
  TuberStarch = 2,
  NutSeed = 3,
  Aquatic = 4,
  SweetHoney = 5,
  TartBerry = 6,
  Insect = 7,
  Fermented = 8,
}

export const enum PrepMethod {
  Raw = 0,
  EmberRoasted = 1,
  PitRoasted = 2,
  SmokedDried = 3,
  AnvilCracked = 4,
  Fermented = 5,
  SkinWrapped = 6,
}

/**
 * Decoupled food profile:
 * - `nutrients` feeds the hidden opaque physiological simulation (never shown directly to players)
 * - `sensory` feeds the psychological variety / hedonic reward system (deliberately decoupled from nutrition)
 * - `spoilagePerSecond` drives freshness decay stored in ItemInstance.durability (0..255)
 */
export interface FoodProfile {
  readonly typeId: ItemTypeId;
  readonly edible: boolean;
  readonly family: FoodFamily;
  readonly prep: PrepMethod;
  /** Hidden physiological nutrient yield (opaque to player) */
  readonly nutrients: {
    readonly energy: number;       // Quick glycogen / starch / sugar
    readonly fat: number;          // Adipose + lipid pool
    readonly protein: number;      // Lean amino / tissue repair
    readonly forageMicro: number;  // Fresh plant / organ ascorbate cluster
    readonly mineralMicro: number; // Electrolytes / trace minerals
    readonly gutVolume: number;    // Digestion load
    readonly rawToxin: number;     // Inherent raw pathogen / anti-nutrient risk
  };
  /** Decoupled psychological/sensory signature (0..10 each) */
  readonly sensory: {
    readonly sweetness: number;
    readonly savoryFat: number;
    readonly crunch: number;
    readonly aromaSmoke: number;
    readonly intoxicant: number;
  };
  /** Base freshness loss per second at 15C (applied to ItemInstance.durability 0..255) */
  readonly spoilagePerSecond: number;
}

const FOOD_PROFILES: Partial<Record<ItemTypeId, FoodProfile>> = {
  [ItemTypeId.RawMeat]: {
    typeId: ItemTypeId.RawMeat, edible: true, family: FoodFamily.RedMeat, prep: PrepMethod.Raw,
    nutrients: { energy: 120, fat: 35, protein: 260, forageMicro: 35, mineralMicro: 80, gutVolume: 220, rawToxin: 18 },
    sensory: { sweetness: 0, savoryFat: 2, crunch: 0, aromaSmoke: 0, intoxicant: 0 },
    spoilagePerSecond: 0.45,
  },
  [ItemTypeId.CookedMeat]: {
    typeId: ItemTypeId.CookedMeat, edible: true, family: FoodFamily.RedMeat, prep: PrepMethod.EmberRoasted,
    nutrients: { energy: 210, fat: 40, protein: 300, forageMicro: 15, mineralMicro: 85, gutVolume: 180, rawToxin: 0 },
    sensory: { sweetness: 0, savoryFat: 5, crunch: 2, aromaSmoke: 7, intoxicant: 0 },
    spoilagePerSecond: 0.22,
  },
  [ItemTypeId.SmokedMeat]: {
    typeId: ItemTypeId.SmokedMeat, edible: true, family: FoodFamily.RedMeat, prep: PrepMethod.SmokedDried,
    nutrients: { energy: 190, fat: 35, protein: 280, forageMicro: 5, mineralMicro: 90, gutVolume: 160, rawToxin: 0 },
    sensory: { sweetness: 0, savoryFat: 4, crunch: 4, aromaSmoke: 8, intoxicant: 0 },
    spoilagePerSecond: 0.03,
  },
  [ItemTypeId.MarrowBone]: {
    typeId: ItemTypeId.MarrowBone, edible: false, family: FoodFamily.MarrowFat, prep: PrepMethod.Raw,
    nutrients: { energy: 0, fat: 0, protein: 0, forageMicro: 0, mineralMicro: 0, gutVolume: 0, rawToxin: 0 },
    sensory: { sweetness: 0, savoryFat: 0, crunch: 0, aromaSmoke: 0, intoxicant: 0 },
    spoilagePerSecond: 0.25,
  },
  [ItemTypeId.WrappedMarrowBone]: {
    typeId: ItemTypeId.WrappedMarrowBone, edible: false, family: FoodFamily.MarrowFat, prep: PrepMethod.SkinWrapped,
    nutrients: { energy: 0, fat: 0, protein: 0, forageMicro: 0, mineralMicro: 0, gutVolume: 0, rawToxin: 0 },
    sensory: { sweetness: 0, savoryFat: 0, crunch: 0, aromaSmoke: 0, intoxicant: 0 },
    spoilagePerSecond: 0.025, // Qesem Cave skin-wrapped marrow preservation
  },
  [ItemTypeId.CrackedMarrow]: {
    typeId: ItemTypeId.CrackedMarrow, edible: true, family: FoodFamily.MarrowFat, prep: PrepMethod.AnvilCracked,
    nutrients: { energy: 160, fat: 420, protein: 90, forageMicro: 25, mineralMicro: 110, gutVolume: 160, rawToxin: 0 },
    sensory: { sweetness: 1, savoryFat: 10, crunch: 1, aromaSmoke: 2, intoxicant: 0 },
    spoilagePerSecond: 0.5,
  },
  [ItemTypeId.RawTuber]: {
    typeId: ItemTypeId.RawTuber, edible: true, family: FoodFamily.TuberStarch, prep: PrepMethod.Raw,
    nutrients: { energy: 140, fat: 5, protein: 20, forageMicro: 110, mineralMicro: 70, gutVolume: 240, rawToxin: 22 },
    sensory: { sweetness: 1, savoryFat: 0, crunch: 4, aromaSmoke: 0, intoxicant: 0 },
    spoilagePerSecond: 0.06,
  },
  [ItemTypeId.EmberRoastedTuber]: {
    typeId: ItemTypeId.EmberRoastedTuber, edible: true, family: FoodFamily.TuberStarch, prep: PrepMethod.EmberRoasted,
    nutrients: { energy: 340, fat: 8, protein: 30, forageMicro: 75, mineralMicro: 80, gutVolume: 180, rawToxin: 0 },
    sensory: { sweetness: 3, savoryFat: 1, crunch: 3, aromaSmoke: 6, intoxicant: 0 },
    spoilagePerSecond: 0.14,
  },
  [ItemTypeId.PitRoastedTuber]: {
    typeId: ItemTypeId.PitRoastedTuber, edible: true, family: FoodFamily.TuberStarch, prep: PrepMethod.PitRoasted,
    nutrients: { energy: 430, fat: 10, protein: 35, forageMicro: 90, mineralMicro: 95, gutVolume: 160, rawToxin: 0 },
    sensory: { sweetness: 5, savoryFat: 2, crunch: 2, aromaSmoke: 8, intoxicant: 0 },
    spoilagePerSecond: 0.12,
  },
  [ItemTypeId.WildNuts]: {
    typeId: ItemTypeId.WildNuts, edible: false, family: FoodFamily.NutSeed, prep: PrepMethod.Raw,
    nutrients: { energy: 0, fat: 0, protein: 0, forageMicro: 0, mineralMicro: 0, gutVolume: 0, rawToxin: 0 },
    sensory: { sweetness: 0, savoryFat: 0, crunch: 0, aromaSmoke: 0, intoxicant: 0 },
    spoilagePerSecond: 0.01,
  },
  [ItemTypeId.CrackedNuts]: {
    typeId: ItemTypeId.CrackedNuts, edible: true, family: FoodFamily.NutSeed, prep: PrepMethod.AnvilCracked,
    nutrients: { energy: 140, fat: 260, protein: 110, forageMicro: 30, mineralMicro: 160, gutVolume: 130, rawToxin: 0 },
    sensory: { sweetness: 2, savoryFat: 6, crunch: 9, aromaSmoke: 1, intoxicant: 0 },
    spoilagePerSecond: 0.04,
  },
  [ItemTypeId.RawFish]: {
    typeId: ItemTypeId.RawFish, edible: true, family: FoodFamily.Aquatic, prep: PrepMethod.Raw,
    nutrients: { energy: 110, fat: 110, protein: 190, forageMicro: 30, mineralMicro: 150, gutVolume: 170, rawToxin: 14 },
    sensory: { sweetness: 0, savoryFat: 3, crunch: 0, aromaSmoke: 0, intoxicant: 0 },
    spoilagePerSecond: 0.6,
  },
  [ItemTypeId.SmokedFish]: {
    typeId: ItemTypeId.SmokedFish, edible: true, family: FoodFamily.Aquatic, prep: PrepMethod.SmokedDried,
    nutrients: { energy: 180, fat: 130, protein: 230, forageMicro: 15, mineralMicro: 165, gutVolume: 140, rawToxin: 0 },
    sensory: { sweetness: 0, savoryFat: 6, crunch: 3, aromaSmoke: 8, intoxicant: 0 },
    spoilagePerSecond: 0.05,
  },
  [ItemTypeId.Shellfish]: {
    typeId: ItemTypeId.Shellfish, edible: true, family: FoodFamily.Aquatic, prep: PrepMethod.EmberRoasted,
    nutrients: { energy: 120, fat: 40, protein: 160, forageMicro: 60, mineralMicro: 260, gutVolume: 120, rawToxin: 0 },
    sensory: { sweetness: 1, savoryFat: 3, crunch: 4, aromaSmoke: 4, intoxicant: 0 },
    spoilagePerSecond: 0.55,
  },
  [ItemTypeId.RoastedTortoise]: {
    typeId: ItemTypeId.RoastedTortoise, edible: true, family: FoodFamily.RedMeat, prep: PrepMethod.PitRoasted,
    nutrients: { energy: 240, fat: 180, protein: 240, forageMicro: 45, mineralMicro: 140, gutVolume: 180, rawToxin: 0 },
    sensory: { sweetness: 0, savoryFat: 8, crunch: 3, aromaSmoke: 9, intoxicant: 0 },
    spoilagePerSecond: 0.18,
  },
  [ItemTypeId.Berries]: {
    typeId: ItemTypeId.Berries, edible: true, family: FoodFamily.TartBerry, prep: PrepMethod.Raw,
    nutrients: { energy: 95, fat: 5, protein: 10, forageMicro: 240, mineralMicro: 55, gutVolume: 90, rawToxin: 0 },
    sensory: { sweetness: 6, savoryFat: 0, crunch: 2, aromaSmoke: 0, intoxicant: 0 },
    spoilagePerSecond: 0.3,
  },
  [ItemTypeId.WildHoneycomb]: {
    // Supernormal hedonic treat: huge sweetness & quick energy, very low protein/minerals
    typeId: ItemTypeId.WildHoneycomb, edible: true, family: FoodFamily.SweetHoney, prep: PrepMethod.Raw,
    nutrients: { energy: 480, fat: 45, protein: 35, forageMicro: 30, mineralMicro: 20, gutVolume: 110, rawToxin: 0 },
    sensory: { sweetness: 10, savoryFat: 4, crunch: 4, aromaSmoke: 2, intoxicant: 0 },
    spoilagePerSecond: 0.005, // Honey practically never spoils
  },
  [ItemTypeId.Insects]: {
    typeId: ItemTypeId.Insects, edible: true, family: FoodFamily.Insect, prep: PrepMethod.Raw,
    nutrients: { energy: 90, fat: 75, protein: 140, forageMicro: 35, mineralMicro: 120, gutVolume: 90, rawToxin: 0 },
    sensory: { sweetness: 0, savoryFat: 3, crunch: 7, aromaSmoke: 0, intoxicant: 0 },
    spoilagePerSecond: 0.35,
  },
  [ItemTypeId.FermentedFruit]: {
    // Naturally fermented fallen fruit / sap: big hedonic buzz & stress relief, mild toxin, weak protein
    typeId: ItemTypeId.FermentedFruit, edible: true, family: FoodFamily.Fermented, prep: PrepMethod.Fermented,
    nutrients: { energy: 140, fat: 0, protein: 5, forageMicro: 90, mineralMicro: 30, gutVolume: 100, rawToxin: 8 },
    sensory: { sweetness: 7, savoryFat: 0, crunch: 0, aromaSmoke: 0, intoxicant: 8 },
    spoilagePerSecond: 0.18,
  },
};

export function getFoodProfile(typeId: ItemTypeId): FoodProfile | null {
  return FOOD_PROFILES[typeId] ?? null;
}

export function isEdibleFood(typeId: ItemTypeId): boolean {
  const p = FOOD_PROFILES[typeId];
  return p !== undefined && p.edible;
}

/**
 * Decays freshness (stored in ItemInstance.durability, 0..255) for perishable food items.
 * Warm ambient temperature & wetness accelerate spoilage; CachePit slows decay to 0.35x.
 */
export function decayFoodFreshness(
  item: ItemInstance,
  dtSeconds: number,
  ambientTempC: number,
  inCachePit: boolean,
): void {
  const profile = FOOD_PROFILES[item.typeId];
  if (!profile || item.durability <= 0) return;

  const tempFactor = Math.max(0.25, 1 + (ambientTempC - 15) * 0.05);
  const wetFactor = 1 + (item.wetness / 255) * 0.6;
  const cacheFactor = inCachePit ? 0.35 : 1.0;

  const loss = profile.spoilagePerSecond * dtSeconds * tempFactor * wetFactor * cacheFactor;
  if (loss > 0) {
    item.durability = Math.max(0, item.durability - loss);
  }
}
