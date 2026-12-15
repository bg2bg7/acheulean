import {
  ActorState,
  ControllerKind,
  Faction,
  Species,
  type ActorRecord,
  type EntityPool,
} from "./pool.ts";

export interface LineageTransferResult {
  transferred: boolean;
  previousPlayerId: number;
  newPlayerId: number;
  lineageExtinct: boolean;
}

/**
 * Finds the highest-priority eligible living heir (direct child first, then grandchild)
 * in the same Band.
 */
export function findEligibleHeir(pool: EntityPool, deceased: ActorRecord): ActorRecord | null {
  // 1. Direct children
  for (const childId of deceased.childrenIds) {
    const child = pool.records.get(childId);
    if (child && child.alive && child.species === Species.Human && child.faction === Faction.Band) {
      return child;
    }
  }
  // 2. Grandchildren
  for (const childId of deceased.childrenIds) {
    const child = pool.records.get(childId);
    if (!child) continue;
    for (const grandId of child.childrenIds) {
      const grand = pool.records.get(grandId);
      if (grand && grand.alive && grand.species === Species.Human && grand.faction === Faction.Band) {
        return grand;
      }
    }
  }
  return null;
}

/**
 * Kills an actor and, if it was the PLAYER, transfers PLAYER possession to an eligible
 * child/grandchild without resetting world tick, item ownership, or social matrices.
 */
export function killActorAndHandleLineage(
  pool: EntityPool,
  entityId: number,
): LineageTransferResult {
  const actor = pool.records.get(entityId);
  if (!actor) {
    return { transferred: false, previousPlayerId: entityId, newPlayerId: 0, lineageExtinct: pool.lineageExtinct };
  }

  actor.alive = false;
  actor.state = ActorState.Dead;
  pool.health[entityId] = 0;
  pool.vx[entityId] = 0;
  pool.vz[entityId] = 0;

  if (actor.controller !== ControllerKind.Player) {
    return { transferred: false, previousPlayerId: 0, newPlayerId: pool.playerEntityId, lineageExtinct: pool.lineageExtinct };
  }

  const owningPlayerId = actor.playerId ?? "local";
  actor.controller = ControllerKind.AI;
  actor.playerId = null;
  const heir = findEligibleHeir(pool, actor);
  if (heir) {
    heir.controller = ControllerKind.Player;
    heir.playerId = owningPlayerId;
    pool.controlledEntities.set(owningPlayerId, heir.id);
    if (owningPlayerId === "local" || pool.playerEntityId === entityId) {
      pool.playerEntityId = heir.id;
    }
    return {
      transferred: true,
      previousPlayerId: entityId,
      newPlayerId: heir.id,
      lineageExtinct: false,
    };
  }

  pool.controlledEntities.delete(owningPlayerId);
  if (pool.playerEntityId === entityId) {
    pool.playerEntityId = 0;
  }
  pool.lineageExtinct = pool.controlledEntities.size === 0;
  return {
    transferred: false,
    previousPlayerId: entityId,
    newPlayerId: 0,
    lineageExtinct: pool.lineageExtinct,
  };
}
