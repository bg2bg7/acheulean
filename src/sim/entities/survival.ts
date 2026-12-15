import { TICK_DT, type WorldClockState } from "../clock.ts";
import { dryInventoryNearFire, getEffectiveInsulation } from "../items/inventory.ts";
import { addBloodDecal, type WorldOverlays } from "../world/overlays.ts";
import { ActorState, Species, type EntityPool } from "./pool.ts";

/**
 * Updates metabolic needs, thermal exposure, wetness drying near lit hearths,
 * and bleeding (including blood-splatter decal deposition on top voxel faces).
 */
export function stepSurvival(
  pool: EntityPool,
  clock: Readonly<WorldClockState>,
  overlays: WorldOverlays,
): number[] {
  const newlyDeadIds: number[] = [];

  for (const actor of pool.records.values()) {
    if (!actor.alive) continue;
    const id = actor.id;
    actor.ageTicks += 1;
    if (actor.attackCooldown > 0) actor.attackCooldown -= 1;

    const ax = pool.x[id]!;
    const ay = pool.y[id]!;
    const az = pool.z[id]!;

    // Check proximity to any lit hearth
    let nearLitHearth = false;
    for (const hearth of overlays.hearths.values()) {
      if (!hearth.lit) continue;
      const distSq = (ax - hearth.x) ** 2 + (ay - hearth.y) ** 2 + (az - hearth.z) ** 2;
      if (distSq <= 36) { // Within 6 voxels
        nearLitHearth = true;
        break;
      }
    }

    // Thermal & metabolic burn (humans wear layered hides)
    if (actor.species === Species.Human) {
      const insulation = getEffectiveInsulation(actor.inventory);
      const effectiveAmbient = nearLitHearth ? Math.max(clock.ambientTempC, 22) : clock.ambientTempC;
      const coldDelta = Math.max(0, 18 - effectiveAmbient - insulation);

      // Cold exposure drains calories rapidly; dry layered hides reduce metabolic burn
      const baseCalorieBurn = 0.08;
      const coldCalorieBurn = coldDelta * 0.045;
      pool.calories[id] = Math.max(0, pool.calories[id]! - (baseCalorieBurn + coldCalorieBurn) * TICK_DT * 20);

      // Body temperature drift
      const targetTemp = nearLitHearth ? 37.0 : 37.0 - coldDelta * 0.15;
      pool.bodyTempC[id] = pool.bodyTempC[id]! + (targetTemp - pool.bodyTempC[id]!) * 0.01;

      if (nearLitHearth && (clock.tick % 10) === 0) {
        dryInventoryNearFire(actor.inventory, 4);
      }

      // Starvation or severe hypothermia drains health
      if (pool.calories[id]! <= 0 || pool.bodyTempC[id]! < 33.5) {
        pool.health[id] = Math.max(0, pool.health[id]! - 0.5 * TICK_DT);
      }

      // Stamina recovery when not moving fast
      const speedSq = pool.vx[id]! ** 2 + pool.vz[id]! ** 2;
      if (speedSq < 4) {
        pool.stamina[id] = Math.min(100, pool.stamina[id]! + 6 * TICK_DT);
      } else {
        pool.stamina[id] = Math.max(0, pool.stamina[id]! - 3 * TICK_DT);
      }
    }

    // Bleeding & blood-splatter decals
    const bleed = pool.bleedRate[id]!;
    if (bleed > 0) {
      pool.health[id] = Math.max(0, pool.health[id]! - bleed * TICK_DT);
      actor.bloodStain = Math.min(255, actor.bloodStain + Math.ceil(bleed));
      // Deposit blood-splatter decal on top voxel face beneath wounded entity every 5 ticks
      if ((clock.tick % 5) === 0) {
        const floorY = Math.max(0, Math.floor(ay) - 1);
        addBloodDecal(overlays, Math.floor(ax), floorY, Math.floor(az), Math.ceil(bleed * 15), clock.tick, id);
      }
      // Natural slow clotting
      pool.bleedRate[id] = Math.max(0, bleed - 0.02 * TICK_DT);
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
