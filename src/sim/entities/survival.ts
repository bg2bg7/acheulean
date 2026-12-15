import { TICK_DT, type WorldClockState } from "../clock.ts";
import { decayFoodFreshness } from "../items/food.ts";
import { dryInventoryNearFire, getEffectiveInsulation } from "../items/inventory.ts";
import { StorageKind, addBloodDecal, type WorldOverlays } from "../world/overlays.ts";
import { getClottingMultiplier, getStaminaCapMultiplier, stepNutrition } from "./nutrition.ts";
import { ActorState, Species, type EntityPool } from "./pool.ts";
import { stepFoodPsychology } from "./psychology.ts";

/**
 * Updates metabolic needs, hidden opaque nutrition digestion, psychological monotony/intoxication,
 * food freshness spoilage, thermal exposure, wetness drying near lit hearths, and bleeding.
 */
export function stepSurvival(
  pool: EntityPool,
  clock: Readonly<WorldClockState>,
  overlays: WorldOverlays,
): number[] {
  const newlyDeadIds: number[] = [];
  const doSpoilageTick = (clock.tick % 20) === 0;

  // Decay stored food freshness once per second (CachePit slows spoilage to 0.35x)
  if (doSpoilageTick) {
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
    if (doSpoilageTick) {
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

    // Thermal, hidden nutrition, & psychological variety loop for humans
    if (actor.species === Species.Human) {
      const insulation = getEffectiveInsulation(actor.inventory);
      const effectiveAmbient = nearLitHearth ? Math.max(clock.ambientTempC, 22) : clock.ambientTempC;
      const coldDelta = Math.max(0, 18 - effectiveAmbient - insulation);

      // Step hidden multi-channel physiology & sync effective calorie reserve
      const nut = stepNutrition(actor.nutrition, coldDelta, TICK_DT);
      pool.calories[id] = nut.effectiveCalories;

      // Step decoupled psychological state
      stepFoodPsychology(actor.foodPsych, TICK_DT);
      if (actor.foodPsych.monotony >= 65) {
        // Chronic dietary monotony erodes composure via stress
        actor.stress = Math.min(100, actor.stress + 0.12 * TICK_DT);
      }

      // Body temperature drift (lipid reserves slightly cushion cold)
      const lipidBuffer = Math.min(1.5, (actor.nutrition.lipidPool / 1000) * 1.5);
      const targetTemp = nearLitHearth ? 37.0 : 37.0 - Math.max(0, coldDelta - lipidBuffer) * 0.24;
      pool.bodyTempC[id] = pool.bodyTempC[id]! + (targetTemp - pool.bodyTempC[id]!) * 0.025;

      clottingMult = getClottingMultiplier(actor.nutrition);

      if (nearLitHearth && (clock.tick % 10) === 0) {
        dryInventoryNearFire(actor.inventory, 4);
      }

      // Starvation or severe hypothermia drains health
      if (pool.calories[id]! <= 0) {
        pool.health[id] = Math.max(0, pool.health[id]! - 2.2 * TICK_DT);
      }
      if (pool.bodyTempC[id]! < 33.5) {
        pool.health[id] = Math.max(0, pool.health[id]! - 3.0 * TICK_DT);
      }

      // Stamina recovery capped by hidden mineral/protein/rabbit-starvation state
      const staminaCap = 100 * getStaminaCapMultiplier(actor.nutrition);
      const speedSq = pool.vx[id]! ** 2 + pool.vz[id]! ** 2;
      if (speedSq < 4) {
        pool.stamina[id] = Math.min(staminaCap, pool.stamina[id]! + 6 * TICK_DT);
      } else {
        pool.stamina[id] = Math.max(0, pool.stamina[id]! - 3 * TICK_DT);
      }
      if (pool.stamina[id]! > staminaCap) {
        pool.stamina[id] = staminaCap;
      }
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
      // Natural slow clotting impaired by forage/ascorbate deficiency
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
