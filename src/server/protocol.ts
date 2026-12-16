import type { Season, WeatherKind } from "../sim/clock.ts";
import type { PlayerAction } from "../sim/commands.ts";
import type { DiegeticSomaticReport } from "../sim/entities/nutrition.ts";
import type { HedonicState } from "../sim/entities/psychology.ts";
import type { ProtoUtterance } from "../sim/social/communication.ts";
import type { EmotionReading } from "../sim/social/emotions.ts";
import type { MicroclimateSample } from "../sim/world/microclimate.ts";
import type { BloodDecal } from "../sim/world/overlays.ts";
import type { ChunkMeshData } from "../render/mesher.ts";
import type { RigInstance } from "../render/rig.ts";

export const CHUNK_BINARY_MAGIC = 0x41434843; // "ACHC"

export interface ViewerSlotSummary {
  readonly typeId: number;
  readonly name: string;
  readonly durability: number;
  readonly wetness: number;
}

export interface HearthVisualSummary {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly lit: boolean;
}

export interface ServerStateFrame {
  readonly type: "state";
  readonly tick: number;
  readonly dayTick: number;
  readonly ticksPerDay: number;
  readonly season: Season;
  readonly weather: WeatherKind;
  readonly ambientTempC: number;
  readonly windX: number;
  readonly windZ: number;
  readonly viewerEntityId: number;
  readonly viewerAlive: boolean;
  readonly viewerHealthFrac: number;
  readonly viewerBleeding: number;
  readonly viewerBreathFrac: number;
  readonly viewerUnderwater: boolean;
  readonly lineageExtinct: boolean;
  readonly viewerEyeHeight: number;
  readonly rigs: ReadonlyArray<RigInstance>;
  readonly hearths: ReadonlyArray<HearthVisualSummary>;
  readonly actorNames: Record<number, string>;
  readonly bloodDecals: ReadonlyArray<Readonly<BloodDecal>>;
  readonly activeUtterances: ReadonlyArray<Readonly<ProtoUtterance>>;
  readonly perceivedEmotions: ReadonlyArray<EmotionReading>;
  readonly viewerSomatic: DiegeticSomaticReport | null;
  readonly viewerHedonic: HedonicState | null;
  readonly viewerMicroclimate: MicroclimateSample | null;
  readonly viewerSlots: ReadonlyArray<ViewerSlotSummary | null>;
}

export type ClientMessage =
  | { readonly type: "action"; readonly action: PlayerAction }
  | { readonly type: "look"; readonly yaw: number };

/**
 * Encodes a single ChunkMeshData into a compact binary WebSocket frame:
 * Header (16 bytes): [magic: u32, chunkIdx: u32, vertexU32Len: u32, indexU32Len: u32]
 * Body: raw Uint32Array vertices followed by raw Uint32Array indices.
 */
export function encodeChunkMeshFrame(chunkIdx: number, mesh: Readonly<ChunkMeshData>): Uint8Array {
  const vLen = mesh.vertices.length;
  const iLen = mesh.indices.length;
  const totalU32 = 4 + vLen + iLen;
  const out = new Uint32Array(totalU32);
  out[0] = CHUNK_BINARY_MAGIC;
  out[1] = chunkIdx >>> 0;
  out[2] = vLen >>> 0;
  out[3] = iLen >>> 0;
  out.set(mesh.vertices, 4);
  out.set(mesh.indices, 4 + vLen);
  return new Uint8Array(out.buffer);
}

/** Decodes a binary chunk mesh frame back into { chunkIdx, vertices, indices }. */
export function decodeChunkMeshFrame(
  buffer: ArrayBuffer,
): { chunkIdx: number; vertices: Uint32Array; indices: Uint32Array } | null {
  if (buffer.byteLength < 16) return null;
  const u32 = new Uint32Array(buffer);
  if (u32[0] !== CHUNK_BINARY_MAGIC) return null;
  const chunkIdx = u32[1]!;
  const vLen = u32[2]!;
  const iLen = u32[3]!;
  if (4 + vLen + iLen > u32.length) return null;
  return {
    chunkIdx,
    vertices: u32.subarray(4, 4 + vLen),
    indices: u32.subarray(4 + vLen, 4 + vLen + iLen),
  };
}
