import type { ItemInstance } from "../items/types.ts";
import { inBounds, voxelIndex } from "./buffers.ts";

export interface BloodDecal {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  intensity: number; // 1..255
  createdTick: number;
  sourceEntityId: number;
}

export const enum StorageKind {
  CachePit = 0,
  DryingRack = 1,
  Basket = 2,
}

export interface StorageNode {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly kind: StorageKind;
  ownerId: number; // EntityId, or 0 for BAND_COMMONS
  items: ItemInstance[];
  /** Snapshot of expected itemIds last seen by owner (used for missing-item suspicion check). */
  ownerExpectedItemIds: Set<number>;
}

export interface HearthNode {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  lit: boolean;
  fuelTicks: number;
}

export const enum CraftProcessKind {
  FireHardenSpear = 0,
  RenderPitch = 1,
  RoastMeat = 2,
  SoakHide = 3,
  CureHideOnRack = 4,
  EmberRoastTuber = 5,
  PitRoastTuber = 6,
  SmokeMeat = 7,
  SmokeFish = 8,
  CrackMarrowOnAnvil = 9,
  CrackNutsOnAnvil = 10,
  SmokeWildHive = 11,
}

export interface WorldCraftProcess {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly kind: CraftProcessKind;
  readonly inputItem: ItemInstance;
  readonly ownerId: number;
  readonly startedTick: number;
  readonly durationTicks: number;
  completedItem: ItemInstance | null;
}

export const enum StructureKind {
  DryStoneWall = 0,
  LeanToCanopy = 1,
  ThornBarrier = 2,
  LogCrossing = 3,
  Bedding = 4,
}

export interface StructureRecord {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly kind: StructureKind;
  integrity: number; // 0..255 (collapses to AIR at 0)
  ownerId: number;   // EntityId or 0 (BAND_COMMONS)
  readonly creatorId: number;
  lastMaintainedTick: number;
}

export interface WorldOverlays {
  bloodDecals: Map<number, BloodDecal>;
  storageNodes: Map<number, StorageNode>;
  hearths: Map<number, HearthNode>;
  craftProcesses: Map<number, WorldCraftProcess>;
  structures: Map<number, StructureRecord>;
}

export function createWorldOverlays(): WorldOverlays {
  return {
    bloodDecals: new Map(),
    storageNodes: new Map(),
    hearths: new Map(),
    craftProcesses: new Map(),
    structures: new Map(),
  };
}

export function addBloodDecal(
  overlays: WorldOverlays,
  x: number,
  y: number,
  z: number,
  intensity: number,
  tick: number,
  sourceEntityId: number,
): void {
  if (!inBounds(x, y, z)) return;
  const idx = voxelIndex(x, y, z);
  const existing = overlays.bloodDecals.get(idx);
  if (existing) {
    existing.intensity = Math.min(255, existing.intensity + intensity);
    existing.createdTick = tick;
    existing.sourceEntityId = sourceEntityId;
  } else {
    overlays.bloodDecals.set(idx, {
      x,
      y,
      z,
      intensity: Math.min(255, Math.max(1, intensity)),
      createdTick: tick,
      sourceEntityId,
    });
  }
}

export function decayBloodDecals(overlays: WorldOverlays, currentTick: number, maxAgeTicks = 6000): void {
  for (const [idx, decal] of overlays.bloodDecals) {
    if (currentTick - decal.createdTick > maxAgeTicks) {
      overlays.bloodDecals.delete(idx);
    }
  }
}

export function registerStorageNode(
  overlays: WorldOverlays,
  x: number,
  y: number,
  z: number,
  kind: StorageKind,
  ownerId: number,
): StorageNode {
  const idx = voxelIndex(x, y, z);
  const node: StorageNode = {
    x,
    y,
    z,
    kind,
    ownerId,
    items: [],
    ownerExpectedItemIds: new Set(),
  };
  overlays.storageNodes.set(idx, node);
  return node;
}

export function registerHearth(
  overlays: WorldOverlays,
  x: number,
  y: number,
  z: number,
  lit: boolean,
  fuelTicks: number,
): HearthNode {
  const idx = voxelIndex(x, y, z);
  const hearth: HearthNode = { x, y, z, lit, fuelTicks };
  overlays.hearths.set(idx, hearth);
  return hearth;
}
