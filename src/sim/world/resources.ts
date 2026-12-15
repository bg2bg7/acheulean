import { Season } from "../clock.ts";
import { ItemIdAllocator, ItemTypeId, type ItemInstance } from "../items/types.ts";
import type { SeededPRNG } from "../prng.ts";

/**
 * Depletable, seasonally regenerating valley resource pools around camp.
 * Passive foraging sustains a band in Spring/Summer, peaks in nuts/fermented fruit
 * during Autumn, and collapses in Winter — forcing hunting, preservation, and cooperation.
 */
export interface ValleyResourceEcology {
  woodFuel: number;
  maxWoodFuel: number;
  flintCores: number;
  maxFlintCores: number;
  berries: number;
  maxBerries: number;
  tubers: number;
  maxTubers: number;
  nuts: number;
  maxNuts: number;
  fish: number;
  maxFish: number;
  honey: number;
  maxHoney: number;
  plantFiber: number;
  maxPlantFiber: number;
}

export function createValleyResourceEcology(): ValleyResourceEcology {
  return {
    woodFuel: 60,
    maxWoodFuel: 80,
    flintCores: 24,
    maxFlintCores: 32,
    berries: 32,
    maxBerries: 40,
    tubers: 28,
    maxTubers: 36,
    nuts: 16,
    maxNuts: 32,
    fish: 20,
    maxFish: 26,
    honey: 6,
    maxHoney: 8,
    plantFiber: 30,
    maxPlantFiber: 40,
  };
}

/**
 * Steps seasonal resource regeneration/dormancy (called at 1 Hz = every 20 ticks).
 */
export function stepResourceEcology(eco: ValleyResourceEcology, season: Season): void {
  // Wood & flint regenerate very slowly year-round
  eco.woodFuel = Math.min(eco.maxWoodFuel, eco.woodFuel + 0.08);
  eco.flintCores = Math.min(eco.maxFlintCores, eco.flintCores + 0.02);

  switch (season) {
    case Season.Spring:
      eco.berries = Math.min(eco.maxBerries, eco.berries + 0.14);
      eco.tubers = Math.min(eco.maxTubers, eco.tubers + 0.12);
      eco.nuts = Math.min(eco.maxNuts, eco.nuts + 0.03);
      eco.fish = Math.min(eco.maxFish, eco.fish + 0.1);
      eco.honey = Math.min(eco.maxHoney, eco.honey + 0.02);
      eco.plantFiber = Math.min(eco.maxPlantFiber, eco.plantFiber + 0.15);
      break;
    case Season.Summer:
      eco.berries = Math.min(eco.maxBerries, eco.berries + 0.2);
      eco.tubers = Math.min(eco.maxTubers, eco.tubers + 0.12);
      eco.nuts = Math.min(eco.maxNuts, eco.nuts + 0.05);
      eco.fish = Math.min(eco.maxFish, eco.fish + 0.12);
      eco.honey = Math.min(eco.maxHoney, eco.honey + 0.035);
      eco.plantFiber = Math.min(eco.maxPlantFiber, eco.plantFiber + 0.15);
      break;
    case Season.Autumn:
      // Nuts peak; berries taper off (and yield occasional FermentedFruit)
      eco.berries = Math.max(0, eco.berries - 0.05);
      eco.tubers = Math.min(eco.maxTubers, eco.tubers + 0.08);
      eco.nuts = Math.min(eco.maxNuts, eco.nuts + 0.22);
      eco.fish = Math.min(eco.maxFish, eco.fish + 0.08);
      eco.honey = Math.max(0, eco.honey - 0.01);
      eco.plantFiber = Math.min(eco.maxPlantFiber, eco.plantFiber + 0.06);
      break;
    case Season.Winter:
      // Harsh winter crunch: berries/honey/fiber dormant, frozen ground restricts tubers
      eco.berries = Math.max(0, eco.berries - 0.25);
      eco.honey = Math.max(0, eco.honey - 0.1);
      eco.tubers = Math.max(0, eco.tubers - 0.06);
      eco.nuts = Math.max(0, eco.nuts - 0.03);
      eco.fish = Math.min(eco.maxFish * 0.4, eco.fish + 0.02);
      eco.plantFiber = Math.max(0, eco.plantFiber - 0.05);
      break;
  }
}

/**
 * Attempts to forage an edible seasonal item from the valley ecology.
 * Higher `foragingSkill` and holding a `DiggingStick` boost success rate.
 */
export function forageSeasonalFood(
  eco: ValleyResourceEcology,
  allocator: ItemIdAllocator,
  prng: SeededPRNG,
  season: Season,
  foragerId: number,
  foragingSkill: number,
  hasDiggingStick: boolean,
  hasTorch: boolean,
): ItemInstance | null {
  const skillProb = Math.min(0.95, 0.42 + foragingSkill * 0.005 + (hasDiggingStick ? 0.12 : 0));
  if (!prng.chance(skillProb)) return null;

  // Priority by seasonal availability & richness
  if (hasTorch && eco.honey >= 1 && (season === Season.Spring || season === Season.Summer) && prng.chance(0.25)) {
    eco.honey -= 1;
    return allocator.create(ItemTypeId.WildHoneycomb, foragerId, foragerId);
  }
  if (season === Season.Autumn && eco.nuts >= 1) {
    eco.nuts -= 1;
    return allocator.create(ItemTypeId.WildNuts, foragerId, foragerId);
  }
  if (season === Season.Autumn && eco.berries >= 1 && prng.chance(0.3)) {
    eco.berries -= 1;
    return allocator.create(ItemTypeId.FermentedFruit, foragerId, foragerId);
  }
  if (eco.tubers >= 1 && (season !== Season.Winter || hasDiggingStick)) {
    eco.tubers -= 1;
    return allocator.create(ItemTypeId.RawTuber, foragerId, foragerId);
  }
  if (eco.fish >= 1 && prng.chance(0.45)) {
    eco.fish -= 1;
    return allocator.create(ItemTypeId.RawFish, foragerId, foragerId);
  }
  if (eco.berries >= 1) {
    eco.berries -= 1;
    return allocator.create(ItemTypeId.Berries, foragerId, foragerId);
  }
  if (eco.nuts >= 1) {
    eco.nuts -= 1;
    return allocator.create(ItemTypeId.WildNuts, foragerId, foragerId);
  }
  return null;
}

export function harvestWoodFuel(eco: ValleyResourceEcology): boolean {
  if (eco.woodFuel < 1) return false;
  eco.woodFuel -= 1;
  return true;
}

export function harvestFlintCore(eco: ValleyResourceEcology, allocator: ItemIdAllocator, actorId: number): ItemInstance | null {
  if (eco.flintCores < 1) return null;
  eco.flintCores -= 1;
  return allocator.create(ItemTypeId.FlintCore, actorId, actorId);
}
