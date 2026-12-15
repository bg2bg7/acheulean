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

export const INJURY_CARE_MIN_FEELING = 5;

export interface WoundCareResult {
  readonly tended: boolean;
  readonly refusedReason?: "invalid" | "not_injured" | "too_far" | "cold_social_feeling";
  readonly bleedReduced: number;
  readonly healthRestored: number;
  readonly affinityGain: number;
}

export function isActorInjured(pool: Readonly<EntityPool>, entityId: number): boolean {
  const rec = pool.records.get(entityId);
  if (!rec || !rec.alive) return false;
  return pool.bleedRate[entityId]! > 0.05 || pool.health[entityId]! < pool.maxHealth[entityId]! * 0.85;
}

/**
 * Tends an injured or bleeding bandmate: binds wounds (reduces bleedRate), stabilizes health,
 * relieves acute stress, and forges strong reciprocal bonding & debt.
 * For AI caregivers (bypassSocialGate = false), care is strictly gated by social feeling
 * (affinity + kinship >= INJURY_CARE_MIN_FEELING), and care quality scales with warmth/kinship.
 */
export function tendInjuredActor(
  pool: EntityPool,
  graph: SocialGraph,
  caregiverId: number,
  patientId: number,
  bypassSocialGate = false,
): WoundCareResult {
  const caregiver = pool.records.get(caregiverId);
  const patient = pool.records.get(patientId);
  if (!caregiver || !patient || !caregiver.alive || !patient.alive || caregiverId === patientId) {
    return { tended: false, refusedReason: "invalid", bleedReduced: 0, healthRestored: 0, affinityGain: 0 };
  }
  if (!isActorInjured(pool, patientId)) {
    return { tended: false, refusedReason: "not_injured", bleedReduced: 0, healthRestored: 0, affinityGain: 0 };
  }

  const dist = Math.hypot(pool.x[patientId]! - pool.x[caregiverId]!, pool.z[patientId]! - pool.z[caregiverId]!);
  if (dist > 5.0) {
    return { tended: false, refusedReason: "too_far", bleedReduced: 0, healthRestored: 0, affinityGain: 0 };
  }

  let feeling = 20;
  if (caregiver.humanIndex >= 0 && patient.humanIndex >= 0) {
    feeling =
      getAffinity(graph, caregiver.humanIndex, patient.humanIndex) +
      getKinship(graph, caregiver.humanIndex, patient.humanIndex);
    if (!bypassSocialGate && feeling < INJURY_CARE_MIN_FEELING) {
      return { tended: false, refusedReason: "cold_social_feeling", bleedReduced: 0, healthRestored: 0, affinityGain: 0 };
    }
  }

  const careQuality = Math.min(2.0, 0.75 + Math.max(0, feeling) / 80 + caregiver.skills.foodPrep / 150);
  const bleedBefore = pool.bleedRate[patientId]!;
  const bleedReduced = Math.min(bleedBefore, 0.9 * careQuality);
  pool.bleedRate[patientId] = Math.max(0, bleedBefore - bleedReduced);

  const hpBefore = pool.health[patientId]!;
  const maxHp = pool.maxHealth[patientId]!;
  const healthRestored = Math.min(maxHp - hpBefore, 5.0 * careQuality);
  pool.health[patientId] = hpBefore + healthRestored;

  patient.stress = Math.max(0, patient.stress - 12);
  pool.morale[patientId] = Math.min(100, pool.morale[patientId]! + 8);

  const affinityGain = Math.round(10 + careQuality * 3);
  if (caregiver.humanIndex >= 0 && patient.humanIndex >= 0) {
    adjustAffinity(graph, patient.humanIndex, caregiver.humanIndex, affinityGain);
    adjustAffinity(graph, caregiver.humanIndex, patient.humanIndex, 6);
    adjustDebt(graph, patient.humanIndex, caregiver.humanIndex, 12);
  }
  caregiver.laborContribution += 5;

  return { tended: true, bleedReduced, healthRestored, affinityGain };
}

/**
 * Cooperative camp defense bonding: fighting off a predator or raider together
 * forges strong mutual affinity among participating defenders.
 */
export function applyDefenseBonding(
  pool: Readonly<EntityPool>,
  graph: SocialGraph,
  defenderIds: readonly number[],
): number {
  const livingIndices: number[] = [];
  for (const id of defenderIds) {
    const a = pool.records.get(id);
    if (a && a.alive && a.humanIndex >= 0) {
      livingIndices.push(a.humanIndex);
      a.laborContribution += 6;
    }
  }
  let pairsBonded = 0;
  for (let i = 0; i < livingIndices.length; i++) {
    for (let j = i + 1; j < livingIndices.length; j++) {
      adjustAffinity(graph, livingIndices[i]!, livingIndices[j]!, 4);
      adjustAffinity(graph, livingIndices[j]!, livingIndices[i]!, 4);
      pairsBonded++;
    }
  }
  return pairsBonded;
}

