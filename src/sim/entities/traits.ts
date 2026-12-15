import { FoodFamily } from "../items/food.ts";
import type { SeededPRNG } from "../prng.ts";

/** Practice-improved survival skills (0..100). */
export interface ActorSkills {
  knapping: number;
  foraging: number;
  hunting: number;
  foodPrep: number;
  firecraft: number;
}

/** Personality traits driving specialization, bonding, and friction (0..100). */
export interface ActorPersonality {
  /** Willingness to share food/tools and deposit into BAND_COMMONS vs private hoarding. */
  generosity: number;
  /** Willingness to initiate/join HuntSquads, confront predators, or forage far afield. */
  boldness: number;
  /** Frequency of nightly hearth grooming, token communication, and buddy pair-foraging. */
  sociability: number;
}

const PREF_FAMILIES: readonly FoodFamily[] = [
  FoodFamily.RedMeat,
  FoodFamily.MarrowFat,
  FoodFamily.TuberStarch,
  FoodFamily.NutSeed,
  FoodFamily.Aquatic,
  FoodFamily.SweetHoney,
  FoodFamily.TartBerry,
];

export function createDefaultSkills(): ActorSkills {
  return {
    knapping: 25,
    foraging: 30,
    hunting: 25,
    foodPrep: 25,
    firecraft: 25,
  };
}

export function createDefaultPersonality(): ActorPersonality {
  return {
    generosity: 50,
    boldness: 50,
    sociability: 50,
  };
}

export function rollSkills(prng: SeededPRNG): ActorSkills {
  return {
    knapping: prng.nextInt(15, 55),
    foraging: prng.nextInt(20, 60),
    hunting: prng.nextInt(15, 55),
    foodPrep: prng.nextInt(15, 55),
    firecraft: prng.nextInt(15, 55),
  };
}

export function rollPersonality(prng: SeededPRNG, biasGenerosity = 0, biasSociability = 0): ActorPersonality {
  const clamp = (v: number): number => Math.max(5, Math.min(95, Math.round(v)));
  return {
    generosity: clamp(prng.nextInt(20, 80) + biasGenerosity),
    boldness: clamp(prng.nextInt(20, 80)),
    sociability: clamp(prng.nextInt(20, 80) + biasSociability),
  };
}

export function rollFoodPreferences(prng: SeededPRNG): FoodFamily[] {
  const first = PREF_FAMILIES[prng.nextInt(0, PREF_FAMILIES.length - 1)]!;
  const second = PREF_FAMILIES[prng.nextInt(0, PREF_FAMILIES.length - 1)]!;
  return first === second ? [first] : [first, second];
}

/** Increments a practice-improved skill with diminishing returns near 100. */
export function gainSkill(skills: ActorSkills, key: keyof ActorSkills, baseGain: number): void {
  const cur = skills[key];
  const factor = Math.max(0.15, 1 - cur / 115);
  skills[key] = Math.min(100, cur + baseGain * factor);
}
