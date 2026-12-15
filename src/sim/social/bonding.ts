import { Faction, Species, type EntityPool } from "../entities/pool.ts";
import { getFoodProfile } from "../items/food.ts";
import type { ItemInstance } from "../items/types.ts";
import {
  adjustAffinity,
  adjustDebt,
  getAffinity,
  getKinship,
  type SocialGraph,
} from "./graph.ts";

/**
 * Cooperative hunt bonding: surviving a HuntSquad kill together forges strong
 * mutual affinity among all living participating hunters.
 */
export function applyHuntBonding(
  pool: Readonly<EntityPool>,
  graph: SocialGraph,
  hunterIds: readonly number[],
): number {
  const livingIndices: number[] = [];
  for (const id of hunterIds) {
    const a = pool.records.get(id);
    if (a && a.alive && a.humanIndex >= 0) {
      livingIndices.push(a.humanIndex);
      a.laborContribution += 8;
    }
  }
  let pairsBonded = 0;
  for (let i = 0; i < livingIndices.length; i++) {
    for (let j = i + 1; j < livingIndices.length; j++) {
      adjustAffinity(graph, livingIndices[i]!, livingIndices[j]!, 12);
      adjustAffinity(graph, livingIndices[j]!, livingIndices[i]!, 12);
      pairsBonded++;
    }
  }
  return pairsBonded;
}

/**
 * Gifts a food item or crafted tool/garment from giver to recipient.
 * Preserves `creatorId` provenance, transfers `ownerId`, and grants extra reciprocal
 * affinity + debt if the item matches the recipient's food preference or active craving.
 */
export function giftItemWithBonding(
  pool: Readonly<EntityPool>,
  graph: SocialGraph,
  giverId: number,
  recipientId: number,
  item: ItemInstance,
  matchesCraving = false,
): { affinityGain: number; preferenceMatched: boolean } {
  const giver = pool.records.get(giverId);
  const recipient = pool.records.get(recipientId);
  if (!giver || !recipient || !giver.alive || !recipient.alive) {
    return { affinityGain: 0, preferenceMatched: false };
  }

  item.ownerId = recipientId;

  const food = getFoodProfile(item.typeId);
  const preferenceMatched =
    food !== null && recipient.foodPreferences.includes(food.family);

  const isCraftedByGiver = item.creatorId === giverId && food === null;
  const baseGain = isCraftedByGiver ? 16 : 12;
  const bonus = (preferenceMatched ? 8 : 0) + (matchesCraving ? 6 : 0);
  const affinityGain = baseGain + bonus;

  if (giver.humanIndex >= 0 && recipient.humanIndex >= 0) {
    // Symmetric reciprocal bonding + debt
    adjustAffinity(graph, recipient.humanIndex, giver.humanIndex, affinityGain);
    adjustAffinity(graph, giver.humanIndex, recipient.humanIndex, Math.round(affinityGain * 0.65));
    adjustDebt(graph, recipient.humanIndex, giver.humanIndex, 10 + (isCraftedByGiver ? 8 : 0));
  }
  giver.laborContribution += 4;
  return { affinityGain, preferenceMatched };
}

/**
 * Witnessed communal hearth tending earns gratitude and labor standing across nearby bandmates.
 */
export function applyHearthTendingGratitude(
  pool: Readonly<EntityPool>,
  graph: SocialGraph,
  tenderId: number,
  hearthX: number,
  hearthZ: number,
): number {
  const tender = pool.records.get(tenderId);
  if (!tender || !tender.alive || tender.humanIndex < 0) return 0;

  tender.laborContribution += 5;
  let witnesses = 0;

  for (const peer of pool.records.values()) {
    if (
      !peer.alive ||
      peer.id === tenderId ||
      peer.species !== Species.Human ||
      peer.faction !== Faction.Band ||
      peer.humanIndex < 0
    ) {
      continue;
    }
    const distSq = (pool.x[peer.id]! - hearthX) ** 2 + (pool.z[peer.id]! - hearthZ) ** 2;
    if (distSq <= 400) {
      adjustAffinity(graph, peer.humanIndex, tender.humanIndex, 6);
      adjustDebt(graph, peer.humanIndex, tender.humanIndex, 4);
      witnesses++;
    }
  }
  return witnesses;
}

/**
 * Finds the highest-trust living bandmate (affinity + kinship >= 30) to pair-forage with.
 */
export function findBondedBuddy(
  pool: Readonly<EntityPool>,
  graph: Readonly<SocialGraph>,
  actorId: number,
): number {
  const actor = pool.records.get(actorId);
  if (!actor || !actor.alive || actor.humanIndex < 0) return 0;

  let bestId = 0;
  let bestScore = 29;
  for (const peer of pool.records.values()) {
    if (
      !peer.alive ||
      peer.id === actorId ||
      peer.species !== Species.Human ||
      peer.faction !== Faction.Band ||
      peer.humanIndex < 0
    ) {
      continue;
    }
    const score =
      getAffinity(graph, actor.humanIndex, peer.humanIndex) +
      getKinship(graph, actor.humanIndex, peer.humanIndex);
    if (score > bestScore) {
      bestScore = score;
      bestId = peer.id;
    }
  }
  return bestId;
}

/**
 * Witnessed camp structure construction or repair earns communal gratitude & labor standing.
 */
export function applyStructureMaintenanceGratitude(
  pool: Readonly<EntityPool>,
  graph: SocialGraph,
  builderId: number,
  sx: number,
  sz: number,
): number {
  const builder = pool.records.get(builderId);
  if (!builder || !builder.alive || builder.humanIndex < 0) return 0;

  builder.laborContribution += 4;
  let witnesses = 0;

  for (const peer of pool.records.values()) {
    if (
      !peer.alive ||
      peer.id === builderId ||
      peer.species !== Species.Human ||
      peer.faction !== Faction.Band ||
      peer.humanIndex < 0
    ) {
      continue;
    }
    const distSq = (pool.x[peer.id]! - sx) ** 2 + (pool.z[peer.id]! - sz) ** 2;
    if (distSq <= 400) {
      adjustAffinity(graph, peer.humanIndex, builder.humanIndex, 4);
      adjustDebt(graph, peer.humanIndex, builder.humanIndex, 3);
      witnesses++;
    }
  }
  return witnesses;
}
