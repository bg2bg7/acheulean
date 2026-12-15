import type { WorldClockState } from "../clock.ts";
import { executeAttack } from "../entities/combat.ts";
import { ActorState, type EntityPool } from "../entities/pool.ts";
import { getSprintSpeedMultiplier } from "../items/inventory.ts";

export const enum HuntRole {
  Driver = 0,  // Moves upwind/noisily to push prey toward terrain traps or ambushers
  Flanker = 1, // Stealth-paths downwind to cut off escape vectors
  Engager = 2, // Circles target at spear range; strikes when target faces away
}

export interface HuntSquadMember {
  entityId: number;
  role: HuntRole;
  assignedAngle: number;
}

export interface HuntSquad {
  targetEntityId: number;
  centroidX: number;
  centroidZ: number;
  rallyPointX: number;
  rallyPointZ: number;
  members: HuntSquadMember[];
}

/**
 * Instantiates a coordinated HuntSquad around a target prey, assigning
 * Driver (upwind), Flanker (downwind cut-off), and Engager (ring-spaced angles)
 * to prevent conga-line pursuit.
 */
export function createHuntSquad(
  pool: Readonly<EntityPool>,
  clock: Readonly<WorldClockState>,
  targetEntityId: number,
  hunterIds: readonly number[],
): HuntSquad {
  const tx = pool.x[targetEntityId] ?? 0;
  const tz = pool.z[targetEntityId] ?? 0;
  const upwindAngle = Math.atan2(-clock.windZ, -clock.windX);
  const count = hunterIds.length;
  const members: HuntSquadMember[] = [];

  for (let i = 0; i < count; i++) {
    const entityId = hunterIds[i]!;
    const role: HuntRole =
      i === 0 ? HuntRole.Driver :
      i === 1 ? HuntRole.Flanker :
      HuntRole.Engager;
    // Evenly distribute around the target starting from upwindAngle
    const assignedAngle = normalizeAngle(upwindAngle + (i * Math.PI * 2) / Math.max(1, count));
    members.push({ entityId, role, assignedAngle });
  }

  return {
    targetEntityId,
    centroidX: tx,
    centroidZ: tz,
    rallyPointX: tx,
    rallyPointZ: tz,
    members,
  };
}

/**
 * Steps all active HuntSquads:
 * - Each member steers to its assigned angular slot around the target XZ.
 * - If prey charges Hunter A, A switches to EVADE/GUARD while other Engagers close from behind.
 */
export function stepHuntSquads(
  pool: EntityPool,
  squads: HuntSquad[],
): void {
  for (let s = squads.length - 1; s >= 0; s--) {
    const squad = squads[s]!;
    const target = pool.records.get(squad.targetEntityId);
    if (!target || !target.alive) {
      squads.splice(s, 1);
      continue;
    }

    const tx = pool.x[target.id]!;
    const tz = pool.z[target.id]!;
    const tvx = pool.vx[target.id]!;
    const tvz = pool.vz[target.id]!;
    const targetFwdX = Math.cos(pool.yaw[target.id]!);
    const targetFwdZ = Math.sin(pool.yaw[target.id]!);

    let sumX = 0;
    let sumZ = 0;
    let aliveCount = 0;

    for (const member of squad.members) {
      const hunter = pool.records.get(member.entityId);
      if (!hunter || !hunter.alive) continue;
      aliveCount++;
      sumX += pool.x[hunter.id]!;
      sumZ += pool.z[hunter.id]!;

      hunter.state = ActorState.Hunt;
      hunter.targetEntityId = target.id;
      hunter.stealth = member.role === HuntRole.Flanker;

      const hx = pool.x[hunter.id]!;
      const hz = pool.z[hunter.id]!;
      const relX = hx - tx;
      const relZ = hz - tz;
      const dist = Math.hypot(relX, relZ) || 1;

      // Detect if target is facing/charging this hunter
      const targetFacingHunter = (relX / dist) * targetFwdX + (relZ / dist) * targetFwdZ > 0.7;
      const mult = getSprintSpeedMultiplier(hunter.inventory);
      const baseSpeed = (member.role === HuntRole.Driver ? 5.2 : 6.8) * mult;

      if (targetFacingHunter && dist < 4.5 && member.role === HuntRole.Engager) {
        // EVADE/GUARD: step back radially while allies strike from behind
        pool.vx[hunter.id] = (relX / dist) * (baseSpeed * 0.7);
        pool.vz[hunter.id] = (relZ / dist) * (baseSpeed * 0.7);
        pool.yaw[hunter.id] = Math.atan2(-relZ, -relX);
        continue;
      }

      const desiredRadius =
        member.role === HuntRole.Driver ? 6.5 :
        member.role === HuntRole.Flanker ? 5.5 :
        targetFacingHunter ? 4.0 : 2.6;

      // Lead fleeing prey so Flankers/Engagers cut off escape vectors; encircle charging prey directly
      const leadSec =
        target.state === ActorState.Combat ? 0 :
        member.role === HuntRole.Driver ? 0.3 : 1.4;
      const goalX = tx + tvx * leadSec + Math.cos(member.assignedAngle) * desiredRadius;
      const goalZ = tz + tvz * leadSec + Math.sin(member.assignedAngle) * desiredRadius;
      const gx = goalX - hx;
      const gz = goalZ - hz;
      const gDist = Math.hypot(gx, gz);

      if (gDist > 0.4) {
        pool.vx[hunter.id] = (gx / gDist) * baseSpeed;
        pool.vz[hunter.id] = (gz / gDist) * baseSpeed;
        pool.yaw[hunter.id] = Math.atan2(tz - hz, tx - hx);
      } else {
        pool.vx[hunter.id] = 0;
        pool.vz[hunter.id] = 0;
        pool.yaw[hunter.id] = Math.atan2(tz - hz, tx - hx);
      }

      // Strike when in spear range and target is not facing us directly
      if (dist <= 3.2 && !targetFacingHunter) {
        executeAttack(pool, hunter.id, target.id);
      }
    }

    if (aliveCount === 0) {
      squads.splice(s, 1);
    } else {
      squad.centroidX = sumX / aliveCount;
      squad.centroidZ = sumZ / aliveCount;
    }
  }
}

/**
 * Circular angular variance in [0, 1] of squad members around the target XZ:
 * 0.0 = single-file / identical bearing; approaches 1.0 = evenly dispersed around target.
 */
export function computeSquadAngularVariance(pool: Readonly<EntityPool>, squad: Readonly<HuntSquad>): number {
  const tx = pool.x[squad.targetEntityId];
  const tz = pool.z[squad.targetEntityId];
  if (tx === undefined || tz === undefined) return 0;

  let sumCos = 0;
  let sumSin = 0;
  let n = 0;

  for (const m of squad.members) {
    const actor = pool.records.get(m.entityId);
    if (!actor || !actor.alive) continue;
    const angle = Math.atan2(pool.z[m.entityId]! - tz, pool.x[m.entityId]! - tx);
    sumCos += Math.cos(angle);
    sumSin += Math.sin(angle);
    n++;
  }

  if (n < 2) return 0;
  const meanResultantLength = Math.hypot(sumCos / n, sumSin / n);
  return Math.max(0, Math.min(1, 1 - meanResultantLength));
}

function normalizeAngle(a: number): number {
  let r = a % (Math.PI * 2);
  if (r < 0) r += Math.PI * 2;
  return r;
}
