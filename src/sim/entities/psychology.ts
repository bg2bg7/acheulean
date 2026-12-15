import { TICK_DT } from "../clock.ts";
import { FoodFamily, PrepMethod, getFoodProfile } from "../items/food.ts";
import type { ItemTypeId } from "../items/types.ts";

export const SENSORY_HISTORY_WINDOW = 12;

export const enum HedonicState {
  BleakMonotony = 0,
  Dull = 1,
  Content = 2,
  Delighted = 3,
  Buzzed = 4,
}

export interface SensoryMealRecord {
  readonly family: FoodFamily;
  readonly prep: PrepMethod;
  readonly tick: number;
}

/**
 * Psychological reward state for variety of sensory inputs.
 * Deliberately DECOUPLED from strict physiological nutrition:
 * - Eating the same nutritionally complete food repeatedly builds monotony & stress.
 * - Switching preparation method or food family triggers novelty reward.
 * - Supernormal hedonic hits (wild honey, fatty marrow, fermented fruit) grant big
 *   immediate morale/stress relief even when nutritionally unbalanced.
 */
export interface FoodPsychologyState {
  recentInputs: SensoryMealRecord[];
  /** 0..100: rises on repeated identical inputs, falls on novel inputs */
  monotony: number;
  /** 0..100: mild ethanol/fermentation buzz from naturally fermented fruit/sap */
  intoxication: number;
  /** Last computed variety score in [0, 1] */
  varietyScore: number;
}

export interface MealPsychologicalOutcome {
  readonly noveltyBonus: number;
  readonly supernormalBonus: number;
  readonly socialMultiplier: number;
  readonly moraleDelta: number;
  readonly stressDelta: number;
  readonly monotonyAfter: number;
}

export function createFoodPsychologyState(): FoodPsychologyState {
  return {
    recentInputs: [],
    monotony: 15,
    intoxication: 0,
    varietyScore: 0.5,
  };
}

/**
 * Evaluates the psychological reward of consuming `typeId`.
 * Returns moraleDelta and stressDelta to apply to the actor.
 */
export function recordSensoryConsumption(
  psych: FoodPsychologyState,
  typeId: ItemTypeId,
  tick: number,
  nearLitHearthWithTrustedPeer: boolean,
  preferredFamilies?: readonly FoodFamily[],
): MealPsychologicalOutcome {
  const profile = getFoodProfile(typeId);
  if (!profile || !profile.edible) {
    return {
      noveltyBonus: 0,
      supernormalBonus: 0,
      socialMultiplier: 1,
      moraleDelta: 0,
      stressDelta: 0,
      monotonyAfter: psych.monotony,
    };
  }

  // Count how many times this exact (family, prep) or same family appears in recent window
  let exactRepeats = 0;
  let familyRepeats = 0;
  for (const rec of psych.recentInputs) {
    if (rec.family === profile.family) {
      familyRepeats++;
      if (rec.prep === profile.prep) exactRepeats++;
    }
  }

  // Push into rolling 12-meal ring buffer
  psych.recentInputs.push({ family: profile.family, prep: profile.prep, tick });
  if (psych.recentInputs.length > SENSORY_HISTORY_WINDOW) {
    psych.recentInputs.shift();
  }

  // Recompute distinct (family, prep) variety ratio
  const distinctKeys = new Set<number>();
  for (const rec of psych.recentInputs) {
    distinctKeys.add((rec.family << 4) | rec.prep);
  }
  psych.varietyScore = distinctKeys.size / Math.max(1, Math.min(6, psych.recentInputs.length));

  // Novelty vs monotony (strictly sensory, independent of nutrition!)
  let noveltyBonus = 0;
  if (exactRepeats === 0) {
    noveltyBonus = familyRepeats === 0 ? 14 : 8; // Even changing prep method gives +8 novelty!
    psych.monotony = Math.max(0, psych.monotony - (familyRepeats === 0 ? 22 : 12));
  } else if (exactRepeats === 1) {
    noveltyBonus = 2;
    psych.monotony = Math.min(100, psych.monotony + 4);
  } else {
    // Sensory-specific satiety / hedonic monotony
    noveltyBonus = -Math.min(16, exactRepeats * 4);
    psych.monotony = Math.min(100, psych.monotony + 10 + exactRepeats * 3);
  }

  // Supernormal hedonic reward + personal food preference match
  const s = profile.sensory;
  const prefBonus = preferredFamilies && preferredFamilies.includes(profile.family) ? 6 : 0;
  const supernormalBonus =
    s.sweetness * 1.3 +
    s.savoryFat * 0.8 +
    s.aromaSmoke * 0.45 +
    s.crunch * 0.25 +
    s.intoxicant * 1.8 +
    prefBonus;

  if (s.intoxicant > 0) {
    psych.intoxication = Math.min(100, psych.intoxication + s.intoxicant * 4);
  }

  const rawReward = noveltyBonus + supernormalBonus;
  const socialMultiplier = nearLitHearthWithTrustedPeer && rawReward > 0 ? 1.4 : 1.0;
  const moraleDelta = rawReward * socialMultiplier;
  // Positive sensory reward relieves stress; monotony raises stress (eroding composure!)
  const stressDelta =
    rawReward >= 0
      ? -Math.min(28, rawReward * 0.7 * socialMultiplier)
      : Math.min(24, Math.abs(rawReward) * 0.9 + (psych.monotony > 55 ? 6 : 0));

  return {
    noveltyBonus,
    supernormalBonus,
    socialMultiplier,
    moraleDelta,
    stressDelta,
    monotonyAfter: psych.monotony,
  };
}

export function stepFoodPsychology(psych: FoodPsychologyState, dt = TICK_DT): void {
  if (psych.intoxication > 0) {
    psych.intoxication = Math.max(0, psych.intoxication - 0.8 * dt);
  }
}

export function getHedonicState(psych: Readonly<FoodPsychologyState>): HedonicState {
  if (psych.intoxication >= 20) return HedonicState.Buzzed;
  if (psych.monotony >= 65) return HedonicState.BleakMonotony;
  if (psych.monotony >= 40) return HedonicState.Dull;
  if (psych.varietyScore >= 0.75 && psych.monotony <= 20) return HedonicState.Delighted;
  return HedonicState.Content;
}
