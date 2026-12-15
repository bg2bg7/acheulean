import { isLeanSeason, isNight, type WorldClockState } from "../clock.ts";
import { executeAttack } from "../entities/combat.ts";
import {
  ActorState,
  Faction,
  Species,
  spawnActor,
  type ActorRecord,
  type EntityPool,
} from "../entities/pool.ts";
import { equipItem } from "../items/inventory.ts";
import { EquipSlot, ItemIdAllocator, ItemTypeId } from "../items/types.ts";
import type { WorldOverlays } from "../world/overlays.ts";
import { estimateCombatPower } from "./gossip.ts";

export const enum WarbandStance {
  Marching = 0,
  ExtortionStandoff = 1,
  Skirmish = 2,
  Routed = 3,
}

export interface AggressorState {
  warbandStance: WarbandStance;
  lastRaidDay: number;
}

export function createAggressorState(): AggressorState {
  return {
    warbandStance: WarbandStance.Marching,
    lastRaidDay: -1,
  };
}

/**
 * Spawns a rival warband at the north or south valley corridor during lean seasons.
 */
export function spawnRivalWarband(
  pool: EntityPool,
  itemAlloc: ItemIdAllocator,
  corridor: { x: number; y: number; z: number },
  size = 4,
): ActorRecord[] {
  const members: ActorRecord[] = [];
  for (let i = 0; i < size; i++) {
    const raider = spawnActor(pool, {
      name: i === 0 ? "Warband Chief" : `Raider ${i}`,
      species: Species.Human,
      faction: Faction.Warband,
      x: corridor.x + (i - size / 2) * 2,
      y: corridor.y,
      z: corridor.z,
      isLeader: i === 0,
    });
    const spear = itemAlloc.create(ItemTypeId.FlintSpear, raider.id, raider.id);
    equipItem(raider.inventory, EquipSlot.MainHand, spear);
    members.push(raider);
  }
  return members;
}

/**
 * Steps exiled Outcasts (night raids against known caches) and
 * rival Warbands (lean-season corridor entry, extortion standoff vs skirmish, morale rout).
 */
export function stepExternalAggressors(
  pool: EntityPool,
  clock: Readonly<WorldClockState>,
  overlays: Readonly<WorldOverlays>,
  aggressors: AggressorState,
  campCenter: { x: number; y: number; z: number },
  northCorridor: { x: number; y: number; z: number },
  itemAlloc: ItemIdAllocator,
  hostileTribeId = 0,
): void {
  const bandMembers: ActorRecord[] = [];
  const outcasts: ActorRecord[] = [];
  const warband: ActorRecord[] = [];

  for (const actor of pool.records.values()) {
    if (!actor.alive || actor.species !== Species.Human) continue;
    if (actor.faction === Faction.Band) bandMembers.push(actor);
    else if (actor.faction === Faction.Outcast) outcasts.push(actor);
    else if (actor.faction === Faction.Warband) warband.push(actor);
  }

  // 1. Exiled Outcasts raid camp caches at night, retreat to margins by day
  const night = isNight(clock);
  for (const outcast of outcasts) {
    const id = outcast.id;
    let targetX = outcast.homeX;
    let targetZ = outcast.homeZ;
    if (night) {
      outcast.state = ActorState.Raid;
      outcast.stealth = true;
      // Head toward first known storage cache or camp center
      const firstCache = overlays.storageNodes.values().next().value;
      targetX = firstCache ? firstCache.x : campCenter.x;
      targetZ = firstCache ? firstCache.z : campCenter.z;
    } else {
      outcast.state = ActorState.Idle;
      outcast.stealth = false;
    }

    const dx = targetX - pool.x[id]!;
    const dz = targetZ - pool.z[id]!;
    const dist = Math.hypot(dx, dz);
    if (dist > 1.5) {
      pool.vx[id] = (dx / dist) * 3.8;
      pool.vz[id] = (dz / dist) * 3.8;
      pool.yaw[id] = Math.atan2(dz, dx);
    } else {
      pool.vx[id] = 0;
      pool.vz[id] = 0;
    }
  }

  // 2. Rival Warbands enter in lean seasons if none active
  if (isLeanSeason(clock) && warband.length === 0 && clock.day > aggressors.lastRaidDay + 5) {
    aggressors.lastRaidDay = clock.day;
    aggressors.warbandStance = WarbandStance.Marching;
    const spawned = spawnRivalWarband(pool, itemAlloc, northCorridor, 4);
    if (hostileTribeId > 0) {
      for (const r of spawned) r.externalTribeId = hostileTribeId;
    }
    warband.push(...spawned);
  }

  if (warband.length === 0) return;

  // Evaluate perceived strength vs band strength
  const warbandPower = warband.reduce((acc, a) => acc + estimateCombatPower(pool, a), 0);
  const bandPower = bandMembers.reduce((acc, a) => acc + estimateCombatPower(pool, a), 0);

  for (const raider of warband) {
    const id = raider.id;
    if (raider.state === ActorState.Rout || pool.morale[id]! < 25) {
      aggressors.warbandStance = WarbandStance.Routed;
      const rx = northCorridor.x - pool.x[id]!;
      const rz = northCorridor.z - pool.z[id]!;
      const rDist = Math.hypot(rx, rz) || 1;
      pool.vx[id] = (rx / rDist) * 5.2;
      pool.vz[id] = (rz / rDist) * 5.2;
      continue;
    }

    const dx = campCenter.x - pool.x[id]!;
    const dz = campCenter.z - pool.z[id]!;
    const distToCamp = Math.hypot(dx, dz);

    // Halt at spear-throw range (~11 voxels) for extortion standoff if matched
    if (distToCamp <= 12 && warbandPower <= bandPower * 1.15) {
      aggressors.warbandStance = WarbandStance.ExtortionStandoff;
      raider.state = ActorState.Combat;
      pool.vx[id] = 0;
      pool.vz[id] = 0;
      continue;
    }

    if (distToCamp > 12) {
      aggressors.warbandStance = WarbandStance.Marching;
      pool.vx[id] = (dx / distToCamp) * 4.0;
      pool.vz[id] = (dz / distToCamp) * 4.0;
    } else {
      // Skirmish against nearest band member
      aggressors.warbandStance = WarbandStance.Skirmish;
      raider.state = ActorState.Combat;
      let nearest: ActorRecord | null = null;
      let bestD = Number.POSITIVE_INFINITY;
      for (const b of bandMembers) {
        const d = Math.hypot(pool.x[b.id]! - pool.x[id]!, pool.z[b.id]! - pool.z[id]!);
        if (d < bestD) {
          bestD = d;
          nearest = b;
        }
      }
      if (nearest) {
        if (bestD > 2.6) {
          const sx = pool.x[nearest.id]! - pool.x[id]!;
          const sz = pool.z[nearest.id]! - pool.z[id]!;
          pool.vx[id] = (sx / bestD) * 4.4;
          pool.vz[id] = (sz / bestD) * 4.4;
        } else {
          pool.vx[id] = 0;
          pool.vz[id] = 0;
          executeAttack(pool, id, nearest.id);
        }
      }
    }
  }
}
