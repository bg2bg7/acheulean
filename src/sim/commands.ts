import type { EquipSlot } from "./items/types.ts";
import type { CommToken } from "./social/communication.ts";
import type { StructureKind } from "./world/overlays.ts";

export type PlayerAction =
  | { readonly type: "move"; readonly vx: number; readonly vz: number; readonly jump?: boolean; readonly stealth?: boolean }
  | { readonly type: "attack"; readonly targetEntityId: number }
  | { readonly type: "hunt_rally"; readonly targetEntityId: number; readonly recruitIds: readonly number[] }
  | { readonly type: "share_meat"; readonly recipientId: number }
  | { readonly type: "communicate"; readonly tokens: readonly CommToken[]; readonly subjectEntityId?: number }
  | { readonly type: "craft_hands" }
  | { readonly type: "craft_world"; readonly targetX: number; readonly targetY: number; readonly targetZ: number }
  | { readonly type: "eat"; readonly slot?: EquipSlot }
  | { readonly type: "dig"; readonly x: number; readonly y: number; readonly z: number }
  | { readonly type: "build"; readonly kind: StructureKind; readonly x: number; readonly y: number; readonly z: number }
  | { readonly type: "repair"; readonly x: number; readonly y: number; readonly z: number }
  | { readonly type: "take_from_storage"; readonly storageVoxelIndex: number; readonly itemId: number }
  | { readonly type: "inspect_storage"; readonly storageVoxelIndex: number }
  | { readonly type: "tend_hearth"; readonly hearthVoxelIndex: number; readonly fuelTicks: number }
  | { readonly type: "unequip"; readonly slot: EquipSlot }
  | { readonly type: "expel_suitor"; readonly suitorEntityId: number }
  | { readonly type: "tend_wounds"; readonly patientEntityId: number };

export interface ActionEnvelope {
  readonly playerId: string;
  readonly action: PlayerAction;
}
