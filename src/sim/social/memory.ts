import { Species, type EntityPool } from "../entities/pool.ts";
import { BAND_COMMONS_OWNER, EQUIP_SLOT_COUNT, type ItemInstance } from "../items/types.ts";
import { hasLineOfSight } from "../physics/raycast.ts";
import type { WorldBuffers } from "../world/buffers.ts";
import type { StorageNode } from "../world/overlays.ts";
import { adjustAffinity, adjustDebt, adjustFear, type SocialGraph } from "./graph.ts";

export const enum SalientEventKind {
  ShareMeat = 0,
  FleeCombat = 1,
  Theft = 2,
  KillPredator = 3,
  MissingItemSuspicion = 4,
}

export interface MemoryEntry {
  readonly kind: SalientEventKind;
  readonly actorId: number;   // Subject who performed the act
  readonly targetId: number;  // Victim / beneficiary (0 if none)
  readonly tick: number;
  salience: number;           // 1..100
  readonly firsthand: boolean;
}

export const MAX_MEMORIES_PER_AGENT = 24;

export interface MemoryStore {
  byEntityId: Map<number, MemoryEntry[]>;
}

export function createMemoryStore(): MemoryStore {
  return { byEntityId: new Map() };
}

export function getMemories(store: Readonly<MemoryStore>, entityId: number): MemoryEntry[] {
  let list = store.byEntityId.get(entityId);
  if (!list) {
    list = [];
    store.byEntityId.set(entityId, list);
  }
  return list;
}

export function recordMemoryForObserver(
  store: MemoryStore,
  graph: SocialGraph,
  pool: Readonly<EntityPool>,
  observerId: number,
  entry: MemoryEntry,
): void {
  const observer = pool.records.get(observerId);
  const subject = pool.records.get(entry.actorId);
  if (!observer || observer.humanIndex < 0) return;

  const list = getMemories(store, observerId);
  // Deduplicate identical event already known
  if (list.some((m) => m.kind === entry.kind && m.actorId === entry.actorId && m.tick === entry.tick)) {
    return;
  }

  list.push(entry);
  if (list.length > MAX_MEMORIES_PER_AGENT) {
    list.sort((a, b) => b.salience - a.salience);
    list.length = MAX_MEMORIES_PER_AGENT;
  }

  if (subject && subject.humanIndex >= 0 && observer.id !== subject.id) {
    const scale = entry.firsthand ? 1.0 : 0.6;
    switch (entry.kind) {
      case SalientEventKind.ShareMeat:
        adjustAffinity(graph, observer.humanIndex, subject.humanIndex, 18 * scale);
        if (entry.targetId === observer.id) {
          adjustDebt(graph, observer.humanIndex, subject.humanIndex, 15);
        }
        break;
      case SalientEventKind.FleeCombat:
        adjustAffinity(graph, observer.humanIndex, subject.humanIndex, -14 * scale);
        break;
      case SalientEventKind.Theft:
        adjustAffinity(graph, observer.humanIndex, subject.humanIndex, -30 * scale);
        break;
      case SalientEventKind.KillPredator:
        adjustAffinity(graph, observer.humanIndex, subject.humanIndex, 20 * scale);
        adjustFear(graph, observer.humanIndex, subject.humanIndex, 12 * scale);
        break;
      case SalientEventKind.MissingItemSuspicion:
        // Suspicion alone does not assign blame to a third party until detected
        break;
    }
  }
}

/**
 * Broadcasts a salient event ONLY to humans with direct line-of-sight or within hearing radius.
 * Enforces strict information asymmetry (no global reputation).
 */
export function emitLocalSalientEvent(
  buffers: Readonly<WorldBuffers>,
  pool: Readonly<EntityPool>,
  graph: SocialGraph,
  store: MemoryStore,
  kind: SalientEventKind,
  actorId: number,
  targetId: number,
  tick: number,
  sightRadius = 22,
  hearingRadius = 0,
): number[] {
  const witnessIds: number[] = [];
  const ax = pool.x[actorId]!;
  const ay = pool.y[actorId]! + 1.5;
  const az = pool.z[actorId]!;

  for (const candidate of pool.records.values()) {
    if (!candidate.alive || candidate.species !== Species.Human || candidate.id === actorId) continue;
    const cx = pool.x[candidate.id]!;
    const cy = pool.y[candidate.id]! + 1.5;
    const cz = pool.z[candidate.id]!;
    const dist = Math.hypot(cx - ax, cy - ay, cz - az);

    const heard = hearingRadius > 0 && dist <= hearingRadius;
    const seen = dist <= sightRadius && hasLineOfSight(buffers, cx, cy, cz, ax, ay, az);
    if (heard || seen) {
      witnessIds.push(candidate.id);
      recordMemoryForObserver(store, graph, pool, candidate.id, {
        kind,
        actorId,
        targetId,
        tick,
        salience: kind === SalientEventKind.Theft ? 90 : 75,
        firsthand: true,
      });
    }
  }

  return witnessIds;
}

/**
 * Deposits an item into a storage node and updates ownerExpectedItemIds if deposited by owner.
 */
export function depositToStorage(node: StorageNode, actorId: number, item: ItemInstance): void {
  node.items.push(item);
  if (actorId === node.ownerId || item.ownerId === node.ownerId) {
    node.ownerExpectedItemIds.add(item.itemId);
  }
}

/**
 * Takes an item from a storage node.
 * - Taking from BAND_COMMONS (ownerId === 0) is allowed if actor contributed labor.
 * - Taking from another agent's ownerId triggers a THEFT event ONLY for witnesses with LOS.
 */
export function takeFromStorage(
  buffers: Readonly<WorldBuffers>,
  pool: Readonly<EntityPool>,
  graph: SocialGraph,
  store: MemoryStore,
  node: StorageNode,
  takerId: number,
  itemId: number,
  tick: number,
): { item: ItemInstance | null; isTheft: boolean; witnessIds: number[] } {
  const idx = node.items.findIndex((it) => it.itemId === itemId);
  if (idx === -1) return { item: null, isTheft: false, witnessIds: [] };

  const item = node.items.splice(idx, 1)[0]!;
  const taker = pool.records.get(takerId);

  const effectiveOwner = item.ownerId !== BAND_COMMONS_OWNER ? item.ownerId : node.ownerId;
  const isTheft =
    effectiveOwner !== BAND_COMMONS_OWNER &&
    effectiveOwner !== takerId;

  if (isTheft) {
    if (taker) {
      taker.recentGuiltTick = tick;
      taker.stress = Math.min(100, taker.stress + 25);
    }
    // Theft is quiet (hearingRadius = 0): only direct LOS witnesses observe it
    const witnessIds = emitLocalSalientEvent(
      buffers,
      pool,
      graph,
      store,
      SalientEventKind.Theft,
      takerId,
      effectiveOwner,
      tick,
      20,
      0,
    );
    return { item, isTheft: true, witnessIds };
  }

  if (effectiveOwner === takerId) {
    node.ownerExpectedItemIds.delete(item.itemId);
  } else if (taker && effectiveOwner === BAND_COMMONS_OWNER && taker.laborContribution < 5) {
    // Low-labor freeloading from commons
    const witnessIds = emitLocalSalientEvent(
      buffers,
      pool,
      graph,
      store,
      SalientEventKind.Theft,
      takerId,
      BAND_COMMONS_OWNER,
      tick,
      16,
      0,
    );
    return { item, isTheft: true, witnessIds };
  }

  return { item, isTheft: false, witnessIds: [] };
}

/**
 * Owner inspects their storage node; missing expected items trigger a suspicion check.
 */
export function inspectStorageNode(
  pool: Readonly<EntityPool>,
  graph: SocialGraph,
  store: MemoryStore,
  node: StorageNode,
  inspectorId: number,
  tick: number,
): number[] {
  if (node.ownerId !== inspectorId) return [];
  const presentIds = new Set(node.items.map((it) => it.itemId));
  const missingIds: number[] = [];

  for (const expectedId of node.ownerExpectedItemIds) {
    if (!presentIds.has(expectedId)) {
      missingIds.push(expectedId);
    }
  }

  if (missingIds.length > 0) {
    recordMemoryForObserver(store, graph, pool, inspectorId, {
      kind: SalientEventKind.MissingItemSuspicion,
      actorId: 0,
      targetId: inspectorId,
      tick,
      salience: 80,
      firsthand: true,
    });
    for (const mid of missingIds) {
      node.ownerExpectedItemIds.delete(mid);
    }
  }

  return missingIds;
}

/**
 * Visual detection check: if observer has LOS to suspect carrying an item owned by observer,
 * confirms THEFT and updates observer's affinity.
 */
export function checkVisualStolenItemDetection(
  buffers: Readonly<WorldBuffers>,
  pool: Readonly<EntityPool>,
  graph: SocialGraph,
  store: MemoryStore,
  observerId: number,
  suspectId: number,
  tick: number,
): boolean {
  const observer = pool.records.get(observerId);
  const suspect = pool.records.get(suspectId);
  if (!observer || !suspect || !observer.alive || !suspect.alive) return false;

  let carryingStolen = false;
  for (let s = 0; s < EQUIP_SLOT_COUNT; s++) {
    const item = suspect.inventory.slots[s];
    if (item && item.ownerId === observerId) {
      carryingStolen = true;
      break;
    }
  }
  if (!carryingStolen) return false;

  const dist = Math.hypot(
    pool.x[suspectId]! - pool.x[observerId]!,
    pool.y[suspectId]! - pool.y[observerId]!,
    pool.z[suspectId]! - pool.z[observerId]!,
  );
  if (dist > 18) return false;

  const visible = hasLineOfSight(
    buffers,
    pool.x[observerId]!,
    pool.y[observerId]! + 1.5,
    pool.z[observerId]!,
    pool.x[suspectId]!,
    pool.y[suspectId]! + 1.5,
    pool.z[suspectId]!,
  );
  if (!visible) return false;

  recordMemoryForObserver(store, graph, pool, observerId, {
    kind: SalientEventKind.Theft,
    actorId: suspectId,
    targetId: observerId,
    tick,
    salience: 95,
    firsthand: true,
  });
  return true;
}
