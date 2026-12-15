import { ActorState, Species, type ActorRecord, type EntityPool } from "../sim/entities/pool.ts";
import { EquipSlot, getItemDef } from "../sim/items/types.ts";

/**
 * Hierarchical 8-part modular voxel rig:
 * 0: Head, 1: Torso, 2: LeftUpperArm, 3: LeftLowerArm,
 * 4: RightUpperArm, 5: RightLowerArm, 6: LeftLeg, 7: RightLeg
 */
export const enum RigPart {
  Head = 0,
  Torso = 1,
  LeftUpperArm = 2,
  LeftLowerArm = 3,
  RightUpperArm = 4,
  RightLowerArm = 5,
  LeftLeg = 6,
  RightLeg = 7,
}

export interface RigInstance {
  readonly entityId: number;
  readonly species: Species;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly state: ActorState;
  /** Palette/texture IDs swapped per limb for equipped hides/clothing */
  readonly limbPalettes: readonly [number, number, number, number, number, number, number, number];
  /** Socket item typeIds: MainHand, OffHand, Head, Back */
  readonly sockets: {
    readonly mainHand: number;
    readonly offHand: number;
    readonly head: number;
    readonly back: number;
  };
  /** 16-bit packed diegetic condition tint: wear(4b) | blood(4b) | dirt(4b) | wetness(4b) */
  readonly conditionTint16: number;
}

/**
 * Packs diegetic wear/blood/dirt/wetness feedback into 16 bits (no floating UI bars).
 */
export function packConditionTint16(wear: number, blood: number, dirt: number, wetness: number): number {
  const w = Math.min(15, Math.max(0, Math.round((wear / 255) * 15)));
  const b = Math.min(15, Math.max(0, Math.round((blood / 255) * 15)));
  const d = Math.min(15, Math.max(0, Math.round((dirt / 255) * 15)));
  const wt = Math.min(15, Math.max(0, Math.round((wetness / 255) * 15)));
  return (w | (b << 4) | (d << 8) | (wt << 12)) & 0xffff;
}

export function buildRigInstance(pool: Readonly<EntityPool>, actor: Readonly<ActorRecord>): RigInstance {
  const headItem = actor.inventory.slots[EquipSlot.Head];
  const torsoItem = actor.inventory.slots[EquipSlot.Torso];
  const legsItem = actor.inventory.slots[EquipSlot.Legs];
  const mainItem = actor.inventory.slots[EquipSlot.MainHand];
  const offItem = actor.inventory.slots[EquipSlot.OffHand];
  const backItem = actor.inventory.slots[EquipSlot.Back];

  const headPal = headItem ? getItemDef(headItem.typeId).paletteId : 0;
  const torsoPal = torsoItem ? getItemDef(torsoItem.typeId).paletteId : 0;
  const legPal = legsItem ? getItemDef(legsItem.typeId).paletteId : 0;

  let maxWetness = 0;
  let minDurability = 255;
  for (const item of actor.inventory.slots) {
    if (!item) continue;
    if (item.wetness > maxWetness) maxWetness = item.wetness;
    if (item.durability < minDurability) minDurability = item.durability;
  }

  return {
    entityId: actor.id,
    species: actor.species,
    x: pool.x[actor.id]!,
    y: pool.y[actor.id]!,
    z: pool.z[actor.id]!,
    yaw: pool.yaw[actor.id]!,
    state: actor.state,
    limbPalettes: [headPal, torsoPal, torsoPal, 0, torsoPal, 0, legPal, legPal],
    sockets: {
      mainHand: mainItem ? mainItem.typeId : 0,
      offHand: offItem ? offItem.typeId : 0,
      head: headItem ? headItem.typeId : 0,
      back: backItem ? backItem.typeId : 0,
    },
    conditionTint16: packConditionTint16(255 - minDurability, actor.bloodStain, actor.dirt, maxWetness),
  };
}
