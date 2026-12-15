import { isNight, type WorldClockState } from "../clock.ts";
import {
  ActorState,
  ControllerKind,
  Faction,
  Species,
  type EntityPool,
} from "../entities/pool.ts";
import type { HuntSquad } from "../fauna/huntSquad.ts";
import { getSprintSpeedMultiplier } from "../items/inventory.ts";
import type { WorldOverlays } from "../world/overlays.ts";

/**
 * Utility AI for autonomous Band humans not currently controlled by the player
 * or assigned to an active HuntSquad.
 */
export function stepHominidUtilityAi(
  pool: EntityPool,
  clock: Readonly<WorldClockState>,
  overlays: Readonly<WorldOverlays>,
  squads: readonly HuntSquad[],
  campCenter: { x: number; y: number; z: number },
): void {
  const inSquad = new Set<number>();
  for (const s of squads) {
    for (const m of s.members) inSquad.add(m.entityId);
  }

  // Locate primary lit hearth
  let litHearth: { x: number; z: number } | null = null;
  for (const h of overlays.hearths.values()) {
    if (h.lit) {
      litHearth = { x: h.x, z: h.z };
      break;
    }
  }

  const night = isNight(clock);

  for (const actor of pool.records.values()) {
    if (
      !actor.alive ||
      actor.species !== Species.Human ||
      actor.faction !== Faction.Band ||
      actor.controller === ControllerKind.Player ||
      inSquad.has(actor.id)
    ) {
      continue;
    }

    const id = actor.id;
    const coldNeed = Math.max(0, 36.8 - pool.bodyTempC[id]!) * 40 + (night ? 35 : 0);
    const campNeed = 15;

    const speed = 3.6 * getSprintSpeedMultiplier(actor.inventory);

    if (litHearth && coldNeed >= campNeed) {
      actor.state = ActorState.WarmByHearth;
      const dx = litHearth.x - pool.x[id]!;
      const dz = litHearth.z - pool.z[id]!;
      const dist = Math.hypot(dx, dz);
      if (dist > 3.2) {
        pool.vx[id] = (dx / dist) * speed;
        pool.vz[id] = (dz / dist) * speed;
        pool.yaw[id] = Math.atan2(dz, dx);
      } else {
        pool.vx[id] = 0;
        pool.vz[id] = 0;
      }
    } else if (!night && actor.foodPsych.monotony >= 60) {
      // Chronic monotony pushes AI hominids to range further from camp seeking novel foods
      actor.state = ActorState.Forage;
      const angle = (actor.id * 2.39996) % (Math.PI * 2); // Deterministic golden-angle heading
      const targetX = campCenter.x + Math.cos(angle) * 42;
      const targetZ = campCenter.z + Math.sin(angle) * 42;
      const dx = targetX - pool.x[id]!;
      const dz = targetZ - pool.z[id]!;
      const dist = Math.hypot(dx, dz);
      if (dist > 2.0) {
        pool.vx[id] = (dx / dist) * speed;
        pool.vz[id] = (dz / dist) * speed;
        pool.yaw[id] = Math.atan2(dz, dx);
      } else {
        pool.vx[id] = 0;
        pool.vz[id] = 0;
      }
    } else {
      actor.state = ActorState.Idle;
      const dx = campCenter.x - pool.x[id]!;
      const dz = campCenter.z - pool.z[id]!;
      const dist = Math.hypot(dx, dz);
      if (dist > 14) {
        pool.vx[id] = (dx / dist) * speed;
        pool.vz[id] = (dz / dist) * speed;
        pool.yaw[id] = Math.atan2(dz, dx);
      } else {
        pool.vx[id] = 0;
        pool.vz[id] = 0;
      }
    }
  }
}
