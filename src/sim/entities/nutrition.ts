import { TICK_DT } from "../clock.ts";
import { getFoodProfile } from "../items/food.ts";
import type { ItemInstance } from "../items/types.ts";

/**
 * Diegetic bodily symptoms — the ONLY outward projection of the hidden nutrition engine.
 * Raw macro/micro pools are never exposed in RenderSnapshot.
 */
export const enum SomaticSymptom {
  GnawingHunger = 0,
  Lethargic = 1,
  Shivering = 2,
  Cramping = 3,
  SlowClotting = 4,
  Nauseous = 5,
  RabbitStarvation = 6,
  Robust = 7,
}

export const enum CravingCue {
  None = 0,
  CravingFat = 1,
  CravingFresh = 2,
  CravingSaltMinerals = 3,
  CravingSweet = 4,
}

/**
 * Complex, hidden physiological state. Never exposed numerically to players.
 */
export interface NutritionState {
  shortEnergy: number;   // 0..2500 (quick glycogen / starch)
  fatReserves: number;   // 0..4000 (adipose long-term buffer)
  proteinPool: number;   // 0..1000 (tissue repair & stamina recovery)
  lipidPool: number;     // 0..1000 (essential fatty acids; prevents rabbit starvation)
  forageMicro: number;   // 0..1000 (opaque fresh-plant/organ ascorbate cluster)
  mineralMicro: number;  // 0..1000 (opaque electrolyte/mineral cluster)
  gutLoad: number;       // 0..1000 (undigested food volume)
  pendingEnergy: number;
  pendingFat: number;
  pendingProtein: number;
  pendingForage: number;
  pendingMineral: number;
  toxinLoad: number;     // 0..100 (raw anti-nutrients, spoiled food, protein toxicity)
  /** Exponential moving average of lean-protein fraction of recent intake [0..1] */
  leanProteinRatio: number;
}

export interface DiegeticSomaticReport {
  readonly symptoms: readonly SomaticSymptom[];
  readonly craving: CravingCue;
  readonly staminaCapMultiplier: number;
  readonly clottingMultiplier: number;
  readonly healingMultiplier: number;
}

export function createNutritionState(): NutritionState {
  return {
    shortEnergy: 1600,
    fatReserves: 2200,
    proteinPool: 650,
    lipidPool: 600,
    forageMicro: 600,
    mineralMicro: 600,
    gutLoad: 0,
    pendingEnergy: 0,
    pendingFat: 0,
    pendingProtein: 0,
    pendingForage: 0,
    pendingMineral: 0,
    toxinLoad: 0,
    leanProteinRatio: 0.3,
  };
}

/**
 * Ingests an edible ItemInstance into the actor's gut digestion queue.
 * Low freshness (< 60) spikes toxinLoad and impairs absorption.
 */
export function ingestFood(state: NutritionState, item: Readonly<ItemInstance>): boolean {
  const profile = getFoodProfile(item.typeId);
  if (!profile || !profile.edible) return false;

  const n = profile.nutrients;
  const freshness = Math.max(0, Math.min(255, item.durability));
  const spoilageToxin = freshness < 60 ? ((60 - freshness) / 60) * 45 : 0;

  state.gutLoad = Math.min(1000, state.gutLoad + n.gutVolume);
  state.pendingEnergy += n.energy;
  state.pendingFat += n.fat;
  state.pendingProtein += n.protein;
  state.pendingForage += n.forageMicro;
  state.pendingMineral += n.mineralMicro;
  state.toxinLoad = Math.min(100, state.toxinLoad + n.rawToxin + spoilageToxin);

  // Track lean-protein vs fat+energy ratio (for rabbit starvation)
  const totalMacro = n.protein + n.fat + n.energy;
  if (totalMacro > 0) {
    const mealProteinFrac = n.protein / totalMacro;
    state.leanProteinRatio = state.leanProteinRatio * 0.65 + mealProteinFrac * 0.35;
  }
  return true;
}

/**
 * Steps hidden digestion, metabolic burn, rabbit starvation, and toxin clearance.
 * Returns the actor's effective calorie reserve for survival integration.
 */
export function stepNutrition(
  state: NutritionState,
  coldDelta: number,
  dt = TICK_DT,
): { effectiveCalories: number; rabbitStarving: boolean } {
  const rabbitStarving = isRabbitStarving(state);

  // Digestion releases buffered gut nutrients gradually; toxin/rabbit starvation impairs absorption
  const absorptionEfficiency =
    Math.max(0.25, 1 - (state.toxinLoad / 100) * 0.55 - (rabbitStarving ? 0.45 : 0));

  const digestFrac = Math.min(1, 0.08 * dt * 20);
  if (state.gutLoad > 0) {
    state.gutLoad = Math.max(0, state.gutLoad - 14 * dt);

    const dE = state.pendingEnergy * digestFrac;
    const dF = state.pendingFat * digestFrac;
    const dP = state.pendingProtein * digestFrac;
    const dFo = state.pendingForage * digestFrac;
    const dMi = state.pendingMineral * digestFrac;

    state.pendingEnergy -= dE;
    state.pendingFat -= dF;
    state.pendingProtein -= dP;
    state.pendingForage -= dFo;
    state.pendingMineral -= dMi;

    state.shortEnergy = Math.min(2500, state.shortEnergy + dE * absorptionEfficiency);
    state.fatReserves = Math.min(4000, state.fatReserves + dF * absorptionEfficiency * 1.4);
    state.lipidPool = Math.min(1000, state.lipidPool + dF * absorptionEfficiency);
    state.proteinPool = Math.min(1000, state.proteinPool + dP * absorptionEfficiency);
    state.forageMicro = Math.min(1000, state.forageMicro + dFo * absorptionEfficiency);
    state.mineralMicro = Math.min(1000, state.mineralMicro + dMi * absorptionEfficiency);
  }

  // Metabolic burn (shortEnergy first, then fatReserves) — cold + wind chill burn calories rapidly
  const energyBurn = (2.4 + coldDelta * 1.4) * dt;
  if (state.shortEnergy >= energyBurn) {
    state.shortEnergy -= energyBurn;
  } else {
    const rem = energyBurn - state.shortEnergy;
    state.shortEnergy = 0;
    state.fatReserves = Math.max(0, state.fatReserves - rem * 1.1);
  }

  // Slow physiological depletion of hidden pools
  state.proteinPool = Math.max(0, state.proteinPool - 0.18 * dt);
  state.lipidPool = Math.max(0, state.lipidPool - (0.14 + coldDelta * 0.03) * dt);
  state.forageMicro = Math.max(0, state.forageMicro - 0.1 * dt);
  state.mineralMicro = Math.max(0, state.mineralMicro - 0.12 * dt);

  if (rabbitStarving) {
    state.toxinLoad = Math.min(100, state.toxinLoad + 1.2 * dt);
  } else {
    state.toxinLoad = Math.max(0, state.toxinLoad - 0.65 * dt);
  }

  return {
    effectiveCalories: state.shortEnergy + state.fatReserves * 0.35,
    rabbitStarving,
  };
}

export function isRabbitStarving(state: Readonly<NutritionState>): boolean {
  return state.leanProteinRatio > 0.5 && state.lipidPool < 220 && state.fatReserves < 900;
}

/** Zero-allocation stamina cap multiplier for 20 Hz survival ticks. */
export function getStaminaCapMultiplier(state: Readonly<NutritionState>): number {
  let mult = 1.0;
  if (state.mineralMicro < 200) mult *= 0.78;
  if (state.shortEnergy < 250 || state.proteinPool < 180) mult *= 0.8;
  if (isRabbitStarving(state)) mult *= 0.7;
  return mult;
}

/** Zero-allocation clotting multiplier for 20 Hz survival ticks. */
export function getClottingMultiplier(state: Readonly<NutritionState>): number {
  return state.forageMicro < 200 ? 0.45 : 1.0;
}

/**
 * Projects hidden physiological state into strictly diegetic somatic symptoms and vague cravings.
 */
export function evaluateSomaticReport(
  state: Readonly<NutritionState>,
  bodyTempC: number,
): DiegeticSomaticReport {
  const symptoms: SomaticSymptom[] = [];
  const rabbit = isRabbitStarving(state);

  if (rabbit) symptoms.push(SomaticSymptom.RabbitStarvation);
  if (state.shortEnergy < 350 && state.fatReserves < 600) symptoms.push(SomaticSymptom.GnawingHunger);
  if (state.shortEnergy < 250 || state.proteinPool < 180) symptoms.push(SomaticSymptom.Lethargic);
  if (bodyTempC < 35.8 || state.lipidPool < 180) symptoms.push(SomaticSymptom.Shivering);
  if (state.mineralMicro < 200) symptoms.push(SomaticSymptom.Cramping);
  if (state.forageMicro < 200) symptoms.push(SomaticSymptom.SlowClotting);
  if (state.toxinLoad >= 25) symptoms.push(SomaticSymptom.Nauseous);

  if (
    symptoms.length === 0 &&
    state.shortEnergy >= 1000 &&
    state.proteinPool >= 450 &&
    state.lipidPool >= 400 &&
    state.forageMicro >= 400 &&
    state.mineralMicro >= 400
  ) {
    symptoms.push(SomaticSymptom.Robust);
  }

  // Vague bodily craving cue (never shows numbers)
  let craving = CravingCue.None;
  if (rabbit || state.lipidPool < 260) {
    craving = CravingCue.CravingFat;
  } else if (state.forageMicro < 260) {
    craving = CravingCue.CravingFresh;
  } else if (state.mineralMicro < 260) {
    craving = CravingCue.CravingSaltMinerals;
  } else if (state.shortEnergy < 450) {
    craving = CravingCue.CravingSweet;
  }

  const staminaCapMultiplier =
    (symptoms.includes(SomaticSymptom.Cramping) ? 0.78 : 1.0) *
    (symptoms.includes(SomaticSymptom.Lethargic) ? 0.8 : 1.0) *
    (rabbit ? 0.7 : 1.0);

  const clottingMultiplier = symptoms.includes(SomaticSymptom.SlowClotting) ? 0.45 : 1.0;
  const healingMultiplier = state.proteinPool >= 400 && !rabbit ? 1.0 : 0.45;

  return {
    symptoms,
    craving,
    staminaCapMultiplier,
    clottingMultiplier,
    healingMultiplier,
  };
}
