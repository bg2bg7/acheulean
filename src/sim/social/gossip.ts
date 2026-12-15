import { Faction, Species, type ActorRecord, type EntityPool } from "../entities/pool.ts";
import { EquipSlot, getItemDef } from "../items/types.ts";
import type { WorldOverlays } from "../world/overlays.ts";
import { getAffinity, getKinship, type SocialGraph } from "./graph.ts";
import { getMemories, recordMemoryForObserver, type MemoryStore } from "./memory.ts";

export interface CoalitionPlan {
  instigatorId: number;
  targetId: number;
  allyIds: number[];
  combinedPower: number;
  targetPower: number;
}

/**
 * Hearth-anchored gossip: agents resting/clustering near a lit hearth exchange
 * high-salience memories with trusted peers (affinity >= 10 or kinship > 0).
 */
export function stepHearthGossip(
  pool: Readonly<EntityPool>,
  overlays: Readonly<WorldOverlays>,
  graph: SocialGraph,
  store: MemoryStore,
): number {
  let exchangedCount = 0;

  for (const hearth of overlays.hearths.values()) {
    if (!hearth.lit) continue;

    // Collect living band humans within 6 voxels of this lit hearth
    const clustered: ActorRecord[] = [];
    for (const actor of pool.records.values()) {
      if (!actor.alive || actor.species !== Species.Human || actor.faction !== Faction.Band) continue;
      const distSq = (pool.x[actor.id]! - hearth.x) ** 2 + (pool.z[actor.id]! - hearth.z) ** 2;
      if (distSq <= 36) {
        clustered.push(actor);
      }
    }

    if (clustered.length < 2) continue;

    for (let i = 0; i < clustered.length; i++) {
      const speaker = clustered[i]!;
      const speakerMems = getMemories(store, speaker.id);
      if (speakerMems.length === 0) continue;

      // Pick highest-salience memory
      let top = speakerMems[0]!;
      for (const m of speakerMems) {
        if (m.salience > top.salience) top = m;
      }
      if (top.salience < 40) continue;

      for (let j = 0; j < clustered.length; j++) {
        if (i === j) continue;
        const listener = clustered[j]!;
        const trust = getAffinity(graph, listener.humanIndex, speaker.humanIndex) +
          getKinship(graph, listener.humanIndex, speaker.humanIndex);
        if (trust < 10) continue;

        const beforeLen = getMemories(store, listener.id).length;
        recordMemoryForObserver(store, graph, pool, listener.id, {
          kind: top.kind,
          actorId: top.actorId,
          targetId: top.targetId,
          tick: top.tick,
          salience: Math.max(10, Math.floor(top.salience * 0.75)),
          firsthand: false,
        });
        if (getMemories(store, listener.id).length > beforeLen) {
          exchangedCount++;
        }
      }
    }
  }

  return exchangedCount;
}

/** Estimates an actor's combat power for coalition evaluation. */
export function estimateCombatPower(pool: Readonly<EntityPool>, actor: ActorRecord): number {
  const hpFactor = Math.max(0.2, pool.health[actor.id]! / Math.max(1, pool.maxHealth[actor.id]!));
  const weapon = actor.inventory.slots[EquipSlot.MainHand];
  const weaponBonus = weapon ? getItemDef(weapon.typeId).damage : 6;
  return (10 + weaponBonus) * hpFactor;
}

/**
 * Grieved agents evaluate `sum(willing_allies_power) > target_power`
 * before confronting, extorting, exiling, or ambushing a stronger rival/hoarder.
 */
export function evaluateCoalition(
  pool: Readonly<EntityPool>,
  graph: Readonly<SocialGraph>,
  instigatorId: number,
  targetId: number,
): CoalitionPlan | null {
  const instigator = pool.records.get(instigatorId);
  const target = pool.records.get(targetId);
  if (!instigator || !target || !instigator.alive || !target.alive) return null;
  if (getAffinity(graph, instigator.humanIndex, target.humanIndex) > -20) return null;

  const targetPower = estimateCombatPower(pool, target);
  let combinedPower = estimateCombatPower(pool, instigator);
  const allyIds: number[] = [instigatorId];

  for (const peer of pool.records.values()) {
    if (!peer.alive || peer.species !== Species.Human || peer.faction !== Faction.Band) continue;
    if (peer.id === instigatorId || peer.id === targetId) continue;

    const likesInstigator = getAffinity(graph, peer.humanIndex, instigator.humanIndex) +
      getKinship(graph, peer.humanIndex, instigator.humanIndex) >= 15;
    const dislikesTarget = getAffinity(graph, peer.humanIndex, target.humanIndex) <= -10;

    if (likesInstigator && dislikesTarget) {
      allyIds.push(peer.id);
      combinedPower += estimateCombatPower(pool, peer);
    }
  }

  if (combinedPower > targetPower) {
    return {
      instigatorId,
      targetId,
      allyIds,
      combinedPower,
      targetPower,
    };
  }
  return null;
}

/** Exiles an agent from the Band to the valley margins as an Outcast. */
export function exileActor(pool: EntityPool, actorId: number, marginX = 32, marginZ = 32): boolean {
  const actor = pool.records.get(actorId);
  if (!actor || !actor.alive) return false;
  actor.faction = Faction.Outcast;
  actor.homeX = marginX;
  actor.homeZ = marginZ;
  return true;
}
