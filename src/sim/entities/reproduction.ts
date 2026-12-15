import type { WorldClockState } from "../clock.ts";
import type { SeededPRNG } from "../prng.ts";
import { setKinship, type SocialGraph } from "../social/graph.ts";
import {
  expressPhenotype,
  recombineGenomes,
} from "./genetics.ts";
import {
  Faction,
  LifeStage,
  MAX_HUMANS,
  Sex,
  Species,
  spawnActor,
  type ActorRecord,
  type EntityPool,
} from "./pool.ts";
import { rollFoodPreferences, rollPersonality, rollSkills } from "./traits.ts";

export interface ReproductionStepResult {
  readonly conceptions: number;
  readonly births: number;
  readonly senescenceDeaths: number;
}

export function getSeasonTicks(clock: Readonly<WorldClockState>): number {
  return Math.max(100, clock.ticksPerDay * clock.daysPerSeason);
}

/** Computes LifeStage from ageTicks under the compressed playable seasonal timescale. */
export function computeLifeStage(ageTicks: number, seasonTicks: number): LifeStage {
  if (ageTicks < seasonTicks) return LifeStage.Infant;
  if (ageTicks < seasonTicks * 3) return LifeStage.Child;
  if (ageTicks < seasonTicks * 11) return LifeStage.Adult;
  return LifeStage.Elder;
}

/** Pairs two living adults as mates (symmetric mateLineageId link). */
export function pairMates(a: ActorRecord, b: ActorRecord): boolean {
  if (!a.alive || !b.alive || a.id === b.id) return false;
  if (a.sex === b.sex) return false;
  a.mateLineageId = b.lineageId;
  b.mateLineageId = a.lineageId;
  return true;
}

/**
 * 1 Hz aging, life-stage progression, metabolic fertility, gestation, birth, and senescence.
 * Fertility is gated by hidden fatReserves & lipidPool (low-fat amenorrhea) and
 * penalized by diploid inbreedingLoad.
 */
export function stepAgingAndReproduction(
  pool: EntityPool,
  clock: Readonly<WorldClockState>,
  social: SocialGraph,
  prng: SeededPRNG,
  onSenescenceDeath?: (entityId: number) => void,
): ReproductionStepResult {
  const seasonTicks = getSeasonTicks(clock);
  let conceptions = 0;
  let births = 0;
  let senescenceDeaths = 0;

  let livingTribeCount = 0;
  for (const a of pool.records.values()) {
    if (a.alive && a.species === Species.Human && (a.faction === Faction.Band || a.faction === Faction.Outcast)) {
      livingTribeCount++;
    }
  }

  // Snapshot current actors so births during loop don't re-enter
  const actors = Array.from(pool.records.values());

  for (const actor of actors) {
    if (!actor.alive || actor.species !== Species.Human) continue;
    const id = actor.id;

    // 1. Life-stage transition (monotonic: Infant -> Child -> Adult -> Elder)
    const nextStage = computeLifeStage(actor.ageTicks, seasonTicks);
    if (nextStage > actor.lifeStage) {
      actor.lifeStage = nextStage;
      if (nextStage === LifeStage.Child) {
        pool.height[id] = 1.3;
        pool.maxHealth[id] = 85;
      } else if (nextStage === LifeStage.Adult) {
        pool.height[id] = 1.8;
        pool.maxHealth[id] = 100;
      } else if (nextStage === LifeStage.Elder) {
        pool.maxHealth[id] = 85;
        if (pool.health[id]! > 85) pool.health[id] = 85;
      }
    }

    // 2. Elder senescence risk past 15 seasons
    if (actor.lifeStage === LifeStage.Elder && actor.ageTicks > seasonTicks * 15) {
      const yearsOver = (actor.ageTicks - seasonTicks * 15) / (seasonTicks * 4);
      const deathProb = Math.min(0.08, 0.002 + yearsOver * 0.008);
      if (prng.chance(deathProb)) {
        senescenceDeaths++;
        if (onSenescenceDeath) {
          onSenescenceDeath(id);
        } else {
          actor.alive = false;
          pool.health[id] = 0;
        }
        continue;
      }
    }

    // 3. Female gestation & birth (Band members)
    if (actor.faction === Faction.Band && actor.sex === Sex.Female) {
      if (actor.gestationTicks > 0) {
        actor.gestationTicks = Math.max(0, actor.gestationTicks - 20);
        if (actor.gestationTicks === 0 && livingTribeCount < MAX_HUMANS) {
          const fatherGenome = actor.gestationFatherGenome ?? actor.genome;
          const childGenome = recombineGenomes(actor.genome, fatherGenome, prng);
          const pheno = expressPhenotype(childGenome);

          // Inbreeding depression reduces infant survival at birth
          const stillbornChance = Math.max(0, (pheno.inbreedingLoad - 0.3) * 0.45);
          if (!prng.chance(stillbornChance)) {
            const parentIds = actor.gestationFatherId > 0 ? [actor.id, actor.gestationFatherId] : [actor.id];
            const childSex = prng.chance(0.5) ? Sex.Female : Sex.Male;
            const child = spawnActor(pool, {
              name: `Child_${pool.nextLineageId}`,
              species: Species.Human,
              faction: Faction.Band,
              x: pool.x[id]! + 0.6,
              y: pool.y[id]!,
              z: pool.z[id]!,
              sex: childSex,
              lifeStage: LifeStage.Infant,
              ageTicks: 0,
              parentIds,
              composure: pheno.composureBase,
              perceptiveness: pheno.perceptivenessBase,
              skills: rollSkills(prng),
              personality: rollPersonality(prng, pheno.generosityBias, pheno.sociabilityBias),
              foodPreferences: rollFoodPreferences(prng),
              genome: childGenome,
              birthTick: clock.tick,
            });
            // Set kinship = 100 with mother and father in SocialGraph
            if (actor.humanIndex >= 0 && child.humanIndex >= 0) {
              setKinship(social, actor.humanIndex, child.humanIndex, 100);
            }
            if (actor.gestationFatherId > 0) {
              const father = pool.records.get(actor.gestationFatherId);
              if (father && father.humanIndex >= 0 && child.humanIndex >= 0) {
                setKinship(social, father.humanIndex, child.humanIndex, 100);
              }
            }
            livingTribeCount++;
            births++;
          }
          actor.gestationFatherGenome = null;
          actor.gestationFatherId = 0;
        }
      } else if (
        actor.lifeStage === LifeStage.Adult &&
        actor.mateLineageId > 0 &&
        livingTribeCount < MAX_HUMANS - 1 &&
        actor.nutrition.fatReserves >= 950 &&
        actor.nutrition.lipidPool >= 300
      ) {
        // Locate living mate (or mate's recorded genealogy genome)
        let mateActor: ActorRecord | undefined;
        for (const cand of pool.records.values()) {
          if (cand.alive && cand.lineageId === actor.mateLineageId) {
            mateActor = cand;
            break;
          }
        }
        if (mateActor) {
          const pheno = expressPhenotype(actor.genome);
          const fertilityFactor = Math.max(0.25, 1 - pheno.inbreedingLoad * 0.7);
          if (prng.chance(0.015 * fertilityFactor)) {
            actor.gestationTicks = Math.max(40, Math.round(seasonTicks * 0.75));
            actor.gestationFatherGenome = new Uint8Array(mateActor.genome);
            actor.gestationFatherId = mateActor.id;
            conceptions++;
          }
        }
      }
    }
  }

  return { conceptions, births, senescenceDeaths };
}
