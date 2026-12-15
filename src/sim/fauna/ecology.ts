import { isLeanSeason, isNight, type WorldClockState } from "../clock.ts";
import { executeAttack } from "../entities/combat.ts";
import {
  ActorState,
  Species,
  isHerbivore,
  isPredator,
  type ActorRecord,
  type EntityPool,
} from "../entities/pool.ts";
import { hasLineOfSight } from "../physics/raycast.ts";
import type { WorldBuffers } from "../world/buffers.ts";

export interface DetectionResult {
  detected: boolean;
  byScent: boolean;
  byVision: boolean;
  byProximity: boolean;
  distance: number;
}

const SCENT_BASE_RANGE = 24.0;
const SCENT_CONE_COS = Math.cos((55 * Math.PI) / 180); // Wide 110-degree scent cone
const VISION_RANGE_NORMAL = 16.0;
const VISION_RANGE_STEALTH = 9.0;
const VISION_CONE_COS = Math.cos((35 * Math.PI) / 180); // Narrow 70-degree forward vision cone
const PROXIMITY_RANGE_NORMAL = 5.0;
const PROXIMITY_RANGE_STEALTH = 2.5;

/**
 * Evaluates whether a herbivore detects an approaching threat via:
 * 1. Wide downwind scent cone (threat is UPWIND of the herbivore, so wind carries scent to herbivore)
 * 2. Narrow forward vision cone (gated by 3D DDA line-of-sight)
 * 3. Immediate proximity hearing/spook radius
 */
export function evaluateHerbivoreDetection(
  buffers: Readonly<WorldBuffers>,
  pool: Readonly<EntityPool>,
  clock: Readonly<WorldClockState>,
  herbivore: ActorRecord,
  threat: ActorRecord,
): DetectionResult {
  const hx = pool.x[herbivore.id]!;
  const hy = pool.y[herbivore.id]!;
  const hz = pool.z[herbivore.id]!;
  const tx = pool.x[threat.id]!;
  const ty = pool.y[threat.id]!;
  const tz = pool.z[threat.id]!;

  const dx = tx - hx;
  const dz = tz - hz;
  const dist = Math.hypot(dx, dz);
  if (dist < 1e-4) {
    return { detected: true, byScent: true, byVision: true, byProximity: true, distance: 0 };
  }

  const ndx = dx / dist;
  const ndz = dz / dist;

  // 1. Scent cone: wind blows FROM threat TO herbivore when dot(herbivore->threat, -wind) > cos(halfAngle)
  const scentRange = SCENT_BASE_RANGE * Math.max(0.5, clock.windSpeed);
  const dotUpwind = ndx * (-clock.windX) + ndz * (-clock.windZ);
  const byScent = dist <= scentRange && dotUpwind >= SCENT_CONE_COS;

  // 2. Forward vision cone (narrow)
  const visionRange = threat.stealth ? VISION_RANGE_STEALTH : VISION_RANGE_NORMAL;
  const fwdX = Math.cos(pool.yaw[herbivore.id]!);
  const fwdZ = Math.sin(pool.yaw[herbivore.id]!);
  const dotForward = ndx * fwdX + ndz * fwdZ;
  let byVision = false;
  if (dist <= visionRange && dotForward >= VISION_CONE_COS) {
    byVision = hasLineOfSight(buffers, hx, hy + 1.0, hz, tx, ty + (threat.stealth ? 1.0 : 1.5), tz);
  }

  // 3. Close proximity
  const proxRange = threat.stealth ? PROXIMITY_RANGE_STEALTH : PROXIMITY_RANGE_NORMAL;
  const byProximity = dist <= proxRange;

  return {
    detected: byScent || byVision || byProximity,
    byScent,
    byVision,
    byProximity,
    distance: dist,
  };
}

const scratchLivingHumans: ActorRecord[] = [];
const scratchDeadCarcasses: ActorRecord[] = [];

/**
 * Steps herbivore sensory checks & flee behavior, and predator stalking/scavenging.
 */
export function stepFaunaEcology(
  buffers: Readonly<WorldBuffers>,
  pool: EntityPool,
  clock: Readonly<WorldClockState>,
): void {
  scratchLivingHumans.length = 0;
  scratchDeadCarcasses.length = 0;

  for (const actor of pool.records.values()) {
    if (actor.species === Species.Human && actor.alive) {
      scratchLivingHumans.push(actor);
    } else if (isHerbivore(actor.species) && !actor.alive && !actor.butchered) {
      scratchDeadCarcasses.push(actor);
    }
  }

  for (const actor of pool.records.values()) {
    if (!actor.alive) continue;

    if (isHerbivore(actor.species)) {
      stepHerbivore(buffers, pool, clock, actor, scratchLivingHumans);
    } else if (isPredator(actor.species)) {
      stepPredator(pool, clock, actor, scratchLivingHumans, scratchDeadCarcasses);
    }
  }
}

function stepHerbivore(
  buffers: Readonly<WorldBuffers>,
  pool: EntityPool,
  clock: Readonly<WorldClockState>,
  herbivore: ActorRecord,
  humans: readonly ActorRecord[],
): void {
  const id = herbivore.id;

  // Provoked megafauna (Mammoth) in Combat charges and gores its attacker
  if (herbivore.state === ActorState.Combat && herbivore.targetEntityId > 0) {
    const target = pool.records.get(herbivore.targetEntityId);
    if (!target || !target.alive || pool.health[id]! <= pool.maxHealth[id]! * 0.25) {
      herbivore.state = pool.bleedRate[id]! > 0 ? ActorState.Flee : ActorState.Idle;
      if (!target || !target.alive) herbivore.targetEntityId = 0;
    } else {
      const dx = pool.x[target.id]! - pool.x[id]!;
      const dz = pool.z[target.id]! - pool.z[id]!;
      const dist = Math.hypot(dx, dz) || 1;
      if (dist > 28) {
        herbivore.state = ActorState.Idle;
        herbivore.targetEntityId = 0;
        pool.vx[id] = 0;
        pool.vz[id] = 0;
        return;
      }
      pool.yaw[id] = Math.atan2(dz, dx);
      if (dist > 2.8) {
        pool.vx[id] = (dx / dist) * 5.0;
        pool.vz[id] = (dz / dist) * 5.0;
      } else {
        pool.vx[id] = 0;
        pool.vz[id] = 0;
        executeAttack(pool, id, target.id);
      }
      return;
    }
  }

  let threatId = herbivore.targetEntityId;
  let detectedThreat = false;

  // Wounded herbivores continue fleeing from their attacker
  if (pool.bleedRate[id]! > 0 && threatId > 0) {
    detectedThreat = true;
  } else {
    let closestDist = Number.POSITIVE_INFINITY;
    for (const human of humans) {
      const det = evaluateHerbivoreDetection(buffers, pool, clock, herbivore, human);
      if (det.detected && det.distance < closestDist) {
        closestDist = det.distance;
        threatId = human.id;
        detectedThreat = true;
      }
    }
  }

  if (detectedThreat && threatId > 0) {
    herbivore.state = ActorState.Flee;
    herbivore.targetEntityId = threatId;
    const fx = pool.x[id]! - pool.x[threatId]!;
    const fz = pool.z[id]! - pool.z[threatId]!;
    const len = Math.hypot(fx, fz);

    // Cornered wounded Deer kicks/antler-strikes back if attacker closes right on top of it
    if (
      herbivore.species === Species.Deer &&
      pool.bleedRate[id]! > 0 &&
      pool.health[id]! < pool.maxHealth[id]! * 0.65 &&
      len <= 2.5
    ) {
      executeAttack(pool, id, threatId);
    }

    if (len > 1e-4) {
      const speed = herbivore.species === Species.Mammoth ? 4.2 : 6.5;
      pool.vx[id] = (fx / len) * speed;
      pool.vz[id] = (fz / len) * speed;
      pool.yaw[id] = Math.atan2(fz, fx);
    }
    // Calm down if far enough and not bleeding
    if (len > 36 && pool.bleedRate[id]! <= 0) {
      herbivore.state = ActorState.Idle;
      herbivore.targetEntityId = 0;
      pool.vx[id] = 0;
      pool.vz[id] = 0;
    }
  } else if (herbivore.state === ActorState.Flee) {
    herbivore.state = ActorState.Idle;
    herbivore.targetEntityId = 0;
    pool.vx[id] = 0;
    pool.vz[id] = 0;
  }
}

function stepPredator(
  pool: EntityPool,
  clock: Readonly<WorldClockState>,
  predator: ActorRecord,
  humans: readonly ActorRecord[],
  carcasses: readonly ActorRecord[],
): void {
  const id = predator.id;
  const px = pool.x[id]!;
  const pz = pool.z[id]!;

  // 0a. Critically wounded predator flees from its attacker
  if (predator.state === ActorState.Flee || pool.health[id]! <= pool.maxHealth[id]! * 0.25) {
    predator.state = ActorState.Flee;
    const tx = predator.targetEntityId > 0 ? (pool.x[predator.targetEntityId] ?? predator.homeX) : predator.homeX;
    const tz = predator.targetEntityId > 0 ? (pool.z[predator.targetEntityId] ?? predator.homeZ) : predator.homeZ;
    const fx = px - tx;
    const fz = pz - tz;
    const len = Math.hypot(fx, fz) || 1;
    if (len < 36) {
      pool.vx[id] = (fx / len) * 6.0;
      pool.vz[id] = (fz / len) * 6.0;
      pool.yaw[id] = Math.atan2(fz, fx);
    } else {
      pool.vx[id] = 0;
      pool.vz[id] = 0;
    }
    return;
  }

  // 0b. Active Combat retaliation (predator fights back against whoever attacked it)
  if (predator.state === ActorState.Combat && predator.targetEntityId > 0) {
    const target = pool.records.get(predator.targetEntityId);
    if (target && target.alive) {
      const dx = pool.x[target.id]! - px;
      const dz = pool.z[target.id]! - pz;
      const len = Math.hypot(dx, dz) || 1;
      if (len <= 28) {
        pool.yaw[id] = Math.atan2(dz, dx);
        if (len > 2.0) {
          pool.vx[id] = (dx / len) * 5.8;
          pool.vz[id] = (dz / len) * 5.8;
        } else {
          pool.vx[id] = 0;
          pool.vz[id] = 0;
          executeAttack(pool, id, target.id);
        }
        return;
      }
    }
    predator.state = ActorState.Idle;
    predator.targetEntityId = 0;
  }

  // 1. Contest unguarded carcasses first
  let bestCarcass: ActorRecord | null = null;
  let bestCarcassDist = 32;
  for (const carcass of carcasses) {
    const d = Math.hypot(pool.x[carcass.id]! - px, pool.z[carcass.id]! - pz);
    if (d < bestCarcassDist) {
      bestCarcassDist = d;
      bestCarcass = carcass;
    }
  }

  if (bestCarcass) {
    const cx = pool.x[bestCarcass.id]!;
    const cz = pool.z[bestCarcass.id]!;
    if (bestCarcassDist > 2.0) {
      predator.state = ActorState.Stalk;
      const dx = cx - px;
      const dz = cz - pz;
      const len = Math.hypot(dx, dz) || 1;
      pool.vx[id] = (dx / len) * 4.5;
      pool.vz[id] = (dz / len) * 4.5;
      pool.yaw[id] = Math.atan2(dz, dx);
    } else {
      pool.vx[id] = 0;
      pool.vz[id] = 0;
    }
    return;
  }

  // 2. Stalk isolated gatherers OR probe humans at night / in lean seasons (or Cave Lions)
  const boldProbe = isNight(clock) || isLeanSeason(clock) || predator.species === Species.CaveLion;
  let prey: ActorRecord | null = null;
  let bestDist = boldProbe ? 38 : 30;
  for (const h of humans) {
    const d = Math.hypot(pool.x[h.id]! - px, pool.z[h.id]! - pz);
    if (d >= bestDist) continue;
    let nearbyAllies = 0;
    for (const other of humans) {
      if (other.id === h.id) continue;
      if (Math.hypot(pool.x[other.id]! - pool.x[h.id]!, pool.z[other.id]! - pool.z[h.id]!) < 9) {
        nearbyAllies++;
      }
    }
    const vulnerable = nearbyAllies === 0 || (boldProbe && nearbyAllies <= 2);
    if (vulnerable) {
      bestDist = d;
      prey = h;
    }
  }

  if (prey) {
    predator.state = ActorState.Stalk;
    predator.targetEntityId = prey.id;
    const dx = pool.x[prey.id]! - px;
    const dz = pool.z[prey.id]! - pz;
    const len = Math.hypot(dx, dz) || 1;
    if (len > 2.0) {
      const speed = len < 10 ? 5.8 : 4.0;
      pool.vx[id] = (dx / len) * speed;
      pool.vz[id] = (dz / len) * speed;
      pool.yaw[id] = Math.atan2(dz, dx);
    } else {
      pool.vx[id] = 0;
      pool.vz[id] = 0;
      executeAttack(pool, id, prey.id);
    }
  } else {
    predator.state = ActorState.Idle;
    predator.targetEntityId = 0;
    pool.vx[id] = 0;
    pool.vz[id] = 0;
  }
}
