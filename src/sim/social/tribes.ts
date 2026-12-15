import type { WorldClockState } from "../clock.ts";
import { createOutbredGenome, expressPhenotype } from "../entities/genetics.ts";
import {
  ControllerKind,
  Faction,
  LifeStage,
  MAX_HUMANS,
  Sex,
  Species,
  releaseActorSlot,
  spawnActor,
  type ActorRecord,
  type EntityPool,
} from "../entities/pool.ts";
import { getSeasonTicks, pairMates } from "../entities/reproduction.ts";
import {
  rollFoodPreferences,
  rollPersonality,
  rollSkills,
  type ActorPersonality,
  type ActorSkills,
} from "../entities/traits.ts";
import type { FoodFamily } from "../items/food.ts";
import type { SeededPRNG } from "../prng.ts";
import { clearHumanSlot, adjustAffinity, type SocialGraph } from "./graph.ts";

export interface ExternalTribe {
  readonly id: number;
  readonly name: string;
  /** Inter-tribal sentiment in [-100, +100]. <= -25 risks warband raids; > -30 permits suitors/exogamy. */
  disposition: number;
  /** Perceived deterrence of the player's band [0, 100]. */
  fear: number;
  /** Inter-marriage / kinship bridge strength [0, 100]. */
  exogamyTies: number;
  lastContactTick: number;
}

export interface OffMapExpedition {
  readonly name: string;
  readonly originalLineageId: number;
  readonly ageTicks: number;
  readonly departTick: number;
  readonly returnTick: number;
  readonly targetTribeId: number;
  readonly genome: Uint8Array;
  readonly skills: ActorSkills;
  readonly personality: ActorPersonality;
  readonly foodPreferences: FoodFamily[];
  readonly composure: number;
  readonly perceptiveness: number;
}

export interface TribeSystemState {
  readonly tribes: ExternalTribe[];
  readonly expeditions: OffMapExpedition[];
  exogamyMarriagesIn: number;
  exogamyDeparturesOut: number;
  suitorsExpelled: number;
}

export interface ExogamyStepResult {
  readonly returns: number;
  readonly suitorsArrived: number;
  readonly expeditionsSent: number;
}

export const BRIDE_SERVICE_THRESHOLD = 60;

export function createTribeSystemState(): TribeSystemState {
  return {
    tribes: [
      { id: 1, name: "Riverfolk", disposition: 15, fear: 10, exogamyTies: 10, lastContactTick: 0 },
      { id: 2, name: "Ridgeclan", disposition: 0, fear: 15, exogamyTies: 5, lastContactTick: 0 },
      { id: 3, name: "Northsteppe", disposition: -20, fear: 20, exogamyTies: 0, lastContactTick: 0 },
    ],
    expeditions: [],
    exogamyMarriagesIn: 0,
    exogamyDeparturesOut: 0,
    suitorsExpelled: 0,
  };
}

export function getExternalTribe(state: Readonly<TribeSystemState>, tribeId: number): ExternalTribe | undefined {
  return state.tribes.find((t) => t.id === tribeId);
}

export function adjustTribeDisposition(
  state: TribeSystemState,
  tribeId: number,
  delta: number,
  currentTick: number,
): void {
  const tribe = getExternalTribe(state, tribeId);
  if (!tribe) return;
  tribe.disposition = Math.max(-100, Math.min(100, tribe.disposition + delta));
  tribe.lastContactTick = currentTick;
}

/** Returns the most hostile tribe eligible to launch a lean-season warband raid (disposition <= -25). */
export function selectHostileTribe(state: Readonly<TribeSystemState>): ExternalTribe | null {
  let worst: ExternalTribe | null = null;
  for (const t of state.tribes) {
    if (t.disposition <= -25 && (!worst || t.disposition < worst.disposition)) {
      worst = t;
    }
  }
  return worst;
}

function countLivingTribeSlots(pool: Readonly<EntityPool>): number {
  let count = 0;
  for (const a of pool.records.values()) {
    if (a.alive && a.species === Species.Human && (a.faction === Faction.Band || a.faction === Faction.Outcast)) {
      count++;
    }
  }
  return count;
}

/**
 * Dispatches an unmarried adult Band male off-map to seek a wife from a neighboring tribe.
 * Releases his live 64-slot humanIndex while away and schedules his return in 2–4 seasons.
 */
export function dispatchMaleMateSeeker(
  pool: EntityPool,
  social: SocialGraph,
  tribes: TribeSystemState,
  maleId: number,
  tribeId: number,
  clock: Readonly<WorldClockState>,
  prng: SeededPRNG,
): OffMapExpedition | null {
  const male = pool.records.get(maleId);
  if (
    !male ||
    !male.alive ||
    male.species !== Species.Human ||
    male.faction !== Faction.Band ||
    male.sex !== Sex.Male ||
    male.lifeStage !== LifeStage.Adult ||
    male.mateLineageId !== 0 ||
    male.controller === ControllerKind.Player
  ) {
    return null;
  }

  const tribe = getExternalTribe(tribes, tribeId);
  if (!tribe) return null;

  const seasonTicks = getSeasonTicks(clock);
  const duration = prng.nextInt(seasonTicks * 2, seasonTicks * 4);
  const expedition: OffMapExpedition = {
    name: male.name,
    originalLineageId: male.lineageId,
    ageTicks: male.ageTicks,
    departTick: clock.tick,
    returnTick: clock.tick + duration,
    targetTribeId: tribeId,
    genome: new Uint8Array(male.genome),
    skills: { ...male.skills },
    personality: { ...male.personality },
    foodPreferences: [...male.foodPreferences],
    composure: male.composure,
    perceptiveness: male.perceptiveness,
  };

  tribes.expeditions.push(expedition);
  tribe.lastContactTick = clock.tick;

  // Release his live slot while off-map, preserving deathTick = -1 in genealogy since he is alive
  const gen = pool.genealogy.get(male.lineageId);
  releaseActorSlot(pool, male.id, clock.tick, (slot) => clearHumanSlot(social, slot));
  if (gen) gen.deathTick = -1;

  return expedition;
}

/**
 * Spawns a peaceful visiting foreign male suitor (Faction.Suitor).
 * Suitors have humanIndex = -1 and consume ZERO internal 64-slot SocialGraph capacity.
 */
export function spawnForeignSuitor(
  pool: EntityPool,
  tribes: TribeSystemState,
  tribeId: number,
  spawnPos: { x: number; y: number; z: number },
  prng: SeededPRNG,
  currentTick: number,
): ActorRecord | null {
  const tribe = getExternalTribe(tribes, tribeId);
  if (!tribe) return null;

  const genome = createOutbredGenome(prng, tribeId * 17 + (currentTick & 0xff));
  const pheno = expressPhenotype(genome);
  const suitor = spawnActor(pool, {
    name: `${tribe.name} Suitor`,
    species: Species.Human,
    faction: Faction.Suitor,
    x: spawnPos.x,
    y: spawnPos.y,
    z: spawnPos.z,
    sex: Sex.Male,
    lifeStage: LifeStage.Adult,
    ageTicks: 4000,
    composure: pheno.composureBase,
    perceptiveness: pheno.perceptivenessBase,
    skills: rollSkills(prng),
    personality: rollPersonality(prng, Math.max(10, pheno.generosityBias), pheno.sociabilityBias),
    foodPreferences: rollFoodPreferences(prng),
    genome,
    externalTribeId: tribeId,
    birthTick: currentTick,
  });
  tribe.lastContactTick = currentTick;
  return suitor;
}

/**
 * Credits bride-service labor performed by a visiting foreign suitor.
 * Once brideServiceScore >= BRIDE_SERVICE_THRESHOLD, an unmarried adult Band woman
 * accepts him and departs off-map to his tribe — freeing her tribe slot and boosting
 * inter-tribal disposition & exogamy ties.
 */
export function recordSuitorBrideService(
  pool: EntityPool,
  social: SocialGraph,
  tribes: TribeSystemState,
  suitorId: number,
  amount: number,
  currentTick: number,
): { departedWomanName: string; tribeId: number } | null {
  const suitor = pool.records.get(suitorId);
  if (!suitor || !suitor.alive || suitor.faction !== Faction.Suitor) return null;

  suitor.brideServiceScore += amount;
  if (suitor.brideServiceScore < BRIDE_SERVICE_THRESHOLD) return null;

  // Find an eligible unmarried adult AI Band woman
  let bride: ActorRecord | undefined;
  for (const a of pool.records.values()) {
    if (
      a.alive &&
      a.species === Species.Human &&
      a.faction === Faction.Band &&
      a.sex === Sex.Female &&
      a.lifeStage === LifeStage.Adult &&
      a.mateLineageId === 0 &&
      a.controller !== ControllerKind.Player
    ) {
      bride = a;
      break;
    }
  }
  if (!bride) return null;

  const tribeId = suitor.externalTribeId;
  const tribe = getExternalTribe(tribes, tribeId);
  if (tribe) {
    tribe.disposition = Math.min(100, tribe.disposition + 18);
    tribe.exogamyTies = Math.min(100, tribe.exogamyTies + 20);
    tribe.lastContactTick = currentTick;
  }
  tribes.exogamyDeparturesOut++;

  const departedWomanName = bride.name;
  const brideGen = pool.genealogy.get(bride.lineageId);
  releaseActorSlot(pool, bride.id, currentTick, (slot) => clearHumanSlot(social, slot));
  if (brideGen) brideGen.deathTick = -1; // Married out alive

  const suitorGen = pool.genealogy.get(suitor.lineageId);
  releaseActorSlot(pool, suitor.id, currentTick);
  if (suitorGen) suitorGen.deathTick = -1;

  return { departedWomanName, tribeId };
}

/**
 * Expels a visiting foreign suitor (e.g. via player `expel_suitor` action).
 * Frees the suitor's entity slot and sours disposition with his home tribe.
 */
export function expelForeignSuitor(
  pool: EntityPool,
  tribes: TribeSystemState,
  suitorId: number,
  currentTick: number,
): boolean {
  const suitor = pool.records.get(suitorId);
  if (!suitor || !suitor.alive || suitor.faction !== Faction.Suitor) return false;

  adjustTribeDisposition(tribes, suitor.externalTribeId, -25, currentTick);
  tribes.suitorsExpelled++;
  const gen = pool.genealogy.get(suitor.lineageId);
  releaseActorSlot(pool, suitor.id, currentTick);
  if (gen) gen.deathTick = -1;
  return true;
}

/**
 * 1 Hz patrilocal exogamy stepper:
 * - Returns off-map male mate-seekers (with an outbred foreign wife on success)
 * - Occasionally dispatches unmarried adult Band males to friendly/neutral tribes
 * - Occasionally spawns a visiting foreign male suitor when unmarried Band women exist
 */
export function stepPatrilocalExogamy(
  pool: EntityPool,
  social: SocialGraph,
  tribes: TribeSystemState,
  clock: Readonly<WorldClockState>,
  prng: SeededPRNG,
  campCenter: { x: number; y: number; z: number },
  northCorridor: { x: number; y: number; z: number },
): ExogamyStepResult {
  let returns = 0;
  let suitorsArrived = 0;
  let expeditionsSent = 0;

  let livingTribeCount = countLivingTribeSlots(pool);

  // 1. Process returning off-map male expeditions
  for (let i = tribes.expeditions.length - 1; i >= 0; i--) {
    const exp = tribes.expeditions[i]!;
    if (clock.tick < exp.returnTick) continue;
    if (livingTribeCount > MAX_HUMANS - 2) continue; // Wait until 2 slots are free

    tribes.expeditions.splice(i, 1);
    const tribe = getExternalTribe(tribes, exp.targetTribeId);
    const elapsed = clock.tick - exp.departTick;

    const returnedMale = spawnActor(pool, {
      name: exp.name,
      species: Species.Human,
      faction: Faction.Band,
      x: campCenter.x + 2,
      y: campCenter.y + 1,
      z: campCenter.z + 2,
      sex: Sex.Male,
      lifeStage: LifeStage.Adult,
      ageTicks: exp.ageTicks + elapsed,
      composure: exp.composure,
      perceptiveness: exp.perceptiveness,
      skills: exp.skills,
      personality: exp.personality,
      foodPreferences: exp.foodPreferences,
      genome: exp.genome,
      birthTick: clock.tick - (exp.ageTicks + elapsed),
    });
    livingTribeCount++;
    returns++;

    // Success probability scales with target tribe disposition
    const disp = tribe ? tribe.disposition : 0;
    const successChance = Math.max(0.15, Math.min(0.95, 0.75 + disp / 400));
    if (disp > -40 && livingTribeCount < MAX_HUMANS && prng.chance(successChance)) {
      const wifeGenome = createOutbredGenome(prng, exp.targetTribeId * 29 + (clock.tick & 0xff));
      const wifePheno = expressPhenotype(wifeGenome);
      const wife = spawnActor(pool, {
        name: `${tribe?.name ?? "Valley"}_Bride_${pool.nextLineageId}`,
        species: Species.Human,
        faction: Faction.Band,
        x: campCenter.x + 3,
        y: campCenter.y + 1,
        z: campCenter.z + 2,
        sex: Sex.Female,
        lifeStage: LifeStage.Adult,
        ageTicks: getSeasonTicks(clock) * 4,
        composure: wifePheno.composureBase,
        perceptiveness: wifePheno.perceptivenessBase,
        skills: rollSkills(prng),
        personality: rollPersonality(prng, wifePheno.generosityBias, wifePheno.sociabilityBias),
        foodPreferences: rollFoodPreferences(prng),
        genome: wifeGenome,
        externalTribeId: exp.targetTribeId,
        birthTick: clock.tick,
      });
      pairMates(returnedMale, wife);
      if (returnedMale.humanIndex >= 0 && wife.humanIndex >= 0) {
        adjustAffinity(social, returnedMale.humanIndex, wife.humanIndex, 45);
        adjustAffinity(social, wife.humanIndex, returnedMale.humanIndex, 45);
      }
      if (tribe) {
        tribe.disposition = Math.min(100, tribe.disposition + 10);
        tribe.exogamyTies = Math.min(100, tribe.exogamyTies + 15);
        tribe.lastContactTick = clock.tick;
      }
      tribes.exogamyMarriagesIn++;
      livingTribeCount++;
    }
  }

  // 2. Rare autonomous outbound male mate-seeking expedition
  if (tribes.expeditions.length < 2 && livingTribeCount >= 5 && livingTribeCount < MAX_HUMANS - 2 && prng.chance(0.002)) {
    const friendlyTribe = tribes.tribes.find((t) => t.disposition > -20);
    if (friendlyTribe) {
      for (const a of pool.records.values()) {
        if (
          a.alive &&
          a.species === Species.Human &&
          a.faction === Faction.Band &&
          a.sex === Sex.Male &&
          a.lifeStage === LifeStage.Adult &&
          a.mateLineageId === 0 &&
          a.controller !== ControllerKind.Player
        ) {
          if (dispatchMaleMateSeeker(pool, social, tribes, a.id, friendlyTribe.id, clock, prng)) {
            expeditionsSent++;
          }
          break;
        }
      }
    }
  }

  // 3. Rare autonomous foreign suitor arrival if an unmarried adult Band female exists
  let activeSuitors = 0;
  let hasUnmarriedBandWoman = false;
  for (const a of pool.records.values()) {
    if (!a.alive || a.species !== Species.Human) continue;
    if (a.faction === Faction.Suitor) activeSuitors++;
    if (
      a.faction === Faction.Band &&
      a.sex === Sex.Female &&
      a.lifeStage === LifeStage.Adult &&
      a.mateLineageId === 0 &&
      a.controller !== ControllerKind.Player
    ) {
      hasUnmarriedBandWoman = true;
    }
  }

  if (activeSuitors === 0 && hasUnmarriedBandWoman && prng.chance(0.003)) {
    const openTribes = tribes.tribes.filter((t) => t.disposition > -30);
    if (openTribes.length > 0) {
      const chosen = openTribes[prng.nextInt(0, openTribes.length - 1)]!;
      if (spawnForeignSuitor(pool, tribes, chosen.id, northCorridor, prng, clock.tick)) {
        suitorsArrived++;
      }
    }
  }

  return { returns, suitorsArrived, expeditionsSent };
}
