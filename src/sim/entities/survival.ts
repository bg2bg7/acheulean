import { BlockId } from "../blocks.ts";
import { TICK_DT, type WorldClockState } from "../clock.ts";
import { decayFoodFreshness } from "../items/food.ts";
import {
  dryInventoryNearFire,
  getEffectiveInsulation,
  wetInventory,
} from "../items/inventory.ts";
import { getBlockId, type WorldBuffers } from "../world/buffers.ts";
import { evaluateMicroclimate } from "../world/microclimate.ts";
import { StorageKind, addBloodDecal, type WorldOverlays } from "../world/overlays.ts";
import { expressPhenotype } from "./genetics.ts";
import { getClottingMultiplier, getStaminaCapMultiplier, stepNutrition } from "./nutrition.ts";
import { ActorState, LifeStage, Species, type EntityPool } from "./pool.ts";
import { stepFoodPsychology } from "./psychology.ts";

/**
 * Updates metabolic needs, hidden opaque nutrition digestion, micro-climate (shade, heat stress,
 * wind chill, rain/wading wetness, comfort/bedding), genetic resilience, life-stage modifiers,
 * psychological monotony, food spoilage, and bleeding.
 */
export function stepSurvival(
  buffers: Readonly<WorldBuffers>,
  pool: EntityPool,
  clock: Readonly<WorldClockState>,
  overlays: WorldOverlays,
): number[] {
  const newlyDeadIds: number[] = [];
  const doOneHz = (clock.tick % 20) === 0;

  // Decay stored food freshness once per second (CachePit slows spoilage to 0.35x)
  if (doOneHz) {
    for (const node of overlays.storageNodes.values()) {
      const inCache = node.kind === StorageKind.CachePit;
      for (const item of node.items) {
        decayFoodFreshness(item, 1.0, clock.ambientTempC, inCache);
      }
    }
  }

  for (const actor of pool.records.values()) {
    if (!actor.alive) continue;
    const id = actor.id;
    actor.ageTicks += 1;
    if (actor.attackCooldown > 0) actor.attackCooldown -= 1;

    const ax = pool.x[id]!;
    const ay = pool.y[id]!;
    const az = pool.z[id]!;

    // Decay carried food freshness once per second
    if (doOneHz) {
      for (const item of actor.inventory.slots) {
        if (item) {
          decayFoodFreshness(item, 1.0, clock.ambientTempC, false);
        }
      }
    }

    // Check proximity to any lit hearth
    let nearLitHearth = false;
    for (const hearth of overlays.hearths.values()) {
      if (!hearth.lit) continue;
      const distSq = (ax - hearth.x) ** 2 + (ay - hearth.y) ** 2 + (az - hearth.z) ** 2;
      if (distSq <= 36) {
        nearLitHearth = true;
        break;
      }
    }

    let clottingMult = 1.0;

    // Thermal, micro-climate, genetic, hidden nutrition, & psychological loop for humans
    if (actor.species === Species.Human) {
      const micro = evaluateMicroclimate(buffers, clock, ax, ay, az, nearLitHearth);
      const pheno = expressPhenotype(actor.genome);

      // Rain exposure & wading in water soak hides (reducing insulation!)
      if (doOneHz) {
        if (micro.inWater) {
          wetInventory(actor.inventory, 18);
        } else if (micro.rainExposed) {
          wetInventory(actor.inventory, 6);
        }
      }

      const stageColdMod =
        actor.lifeStage === LifeStage.Infant ? -2.0 :
        actor.lifeStage === LifeStage.Elder ? -1.5 : 0;
      const insulation = getEffectiveInsulation(actor.inventory) + pheno.coldResilienceC + stageColdMod;
      const coldDelta = Math.max(0, 18 - micro.effectiveTempC - insulation);

      // Step hidden multi-channel physiology & sync effective calorie reserve
      const nut = stepNutrition(actor.nutrition, coldDelta, TICK_DT);
      pool.calories[id] = nut.effectiveCalories;

      // Step decoupled psychological state
      stepFoodPsychology(actor.foodPsych, TICK_DT);
      if (actor.foodPsych.monotony >= 65) {
        actor.stress = Math.min(100, actor.stress + 0.12 * TICK_DT);
      }

      // Summer solar heat stress drains stamina & raises stress; comfort/bedding relieves stress
      if (micro.heatStressed) {
        pool.stamina[id] = Math.max(0, pool.stamina[id]! - 2.2 * TICK_DT);
        actor.stress = Math.min(100, actor.stress + 0.25 * TICK_DT);
      } else if (micro.comfortScore >= 70) {
        actor.stress = Math.max(0, actor.stress - 0.35 * TICK_DT);
      }

      // Body temperature drift (lipid reserves slightly cushion cold)
      const lipidBuffer = Math.min(1.5, (actor.nutrition.lipidPool / 1000) * 1.5);
      const targetTemp = nearLitHearth
        ? 37.0
        : micro.heatStressed
          ? 37.6
          : 37.0 - Math.max(0, coldDelta - lipidBuffer) * 0.17;
      pool.bodyTempC[id] = pool.bodyTempC[id]! + (targetTemp - pool.bodyTempC[id]!) * 0.018;

      clottingMult = getClottingMultiplier(actor.nutrition);

      if (nearLitHearth && !micro.rainExposed && !micro.inWater && (clock.tick % 10) === 0) {
        dryInventoryNearFire(actor.inventory, 4);
      }

      // Starvation or severe hypothermia drains health
      if (pool.calories[id]! <= 0) {
        pool.health[id] = Math.max(0, pool.health[id]! - 2.2 * TICK_DT);
      }
      if (pool.bodyTempC[id]! < 33.5) {
        pool.health[id] = Math.max(0, pool.health[id]! - 3.0 * TICK_DT);
      }

      // Natural health recovery when warm, fed, and not bleeding (boosted by comfort/bedding)
      if (
        pool.health[id]! > 0 &&
        pool.health[id]! < pool.maxHealth[id]! &&
        pool.bodyTempC[id]! >= 36.0 &&
        pool.calories[id]! >= 700 &&
        pool.bleedRate[id]! <= 0
      ) {
        const healRate = (micro.comfortScore >= 70 ? 1.4 : 0.7) * (actor.nutrition.proteinPool >= 300 ? 1.0 : 0.45);
        pool.health[id] = Math.min(pool.maxHealth[id]!, pool.health[id]! + healRate * TICK_DT);
      }

      // Stamina recovery capped by hidden nutrition, genetics, and life stage
      const stageStaminaMult =
        actor.lifeStage === LifeStage.Infant ? 0.45 :
        actor.lifeStage === LifeStage.Child ? 0.75 :
        actor.lifeStage === LifeStage.Elder ? 0.72 : 1.0;
      const staminaCap = 100 * getStaminaCapMultiplier(actor.nutrition) * pheno.peakStaminaMult * stageStaminaMult;
      const comfortRegen = micro.comfortScore >= 70 ? 8.5 : 6.0;
      const speedSq = pool.vx[id]! ** 2 + pool.vz[id]! ** 2;
      if (speedSq < 4 && !micro.heatStressed) {
        pool.stamina[id] = Math.min(staminaCap, pool.stamina[id]! + comfortRegen * TICK_DT);
      } else if (speedSq >= 4) {
        pool.stamina[id] = Math.max(0, pool.stamina[id]! - 3 * TICK_DT);
      }
      if (pool.stamina[id]! > staminaCap) {
        pool.stamina[id] = staminaCap;
      }
    }

    // Underwater breath & drowning (applies to humans and fauna alike)
    const headBlock = getBlockId(
      buffers,
      Math.floor(ax),
      Math.floor(ay + Math.max(0.4, pool.height[id]! - 0.22)),
      Math.floor(az),
    );
    if (headBlock === BlockId.Water) {
      pool.breath[id] = Math.max(0, pool.breath[id]! - 6.8 * TICK_DT);
      if (pool.breath[id]! <= 0) {
        pool.health[id] = Math.max(0, pool.health[id]! - 14.0 * TICK_DT);
      }
    } else if (pool.breath[id]! < 100) {
      pool.breath[id] = Math.min(100, pool.breath[id]! + 28.0 * TICK_DT);
    }

    // Bleeding & blood-splatter decals
    const bleed = pool.bleedRate[id]!;
    if (bleed > 0) {
      pool.health[id] = Math.max(0, pool.health[id]! - bleed * TICK_DT);
      actor.bloodStain = Math.min(255, actor.bloodStain + Math.ceil(bleed));
      if ((clock.tick % 5) === 0) {
        const floorY = Math.max(0, Math.floor(ay) - 1);
        addBloodDecal(overlays, Math.floor(ax), floorY, Math.floor(az), Math.ceil(bleed * 15), clock.tick, id);
      }
      pool.bleedRate[id] = Math.max(0, bleed - 0.02 * clottingMult * TICK_DT);
    }

    if (pool.health[id]! <= 0) {
      actor.alive = false;
      actor.state = ActorState.Dead;
      pool.vx[id] = 0;
      pool.vz[id] = 0;
      newlyDeadIds.push(id);
    }
  }

  return newlyDeadIds;
}
