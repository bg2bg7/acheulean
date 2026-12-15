import type { WorldBuffers } from "../sim/world/buffers.ts";
import { decodeChunkIndex } from "../sim/world/chunks.ts";
import { meshChunk, type ChunkMeshData } from "./mesher.ts";

export interface MeshWorkerRequest {
  readonly chunkIndices: Uint16Array;
  readonly voxels: Uint16Array;
  readonly light: Uint8Array;
}

export interface MeshWorkerResponse {
  readonly meshes: Array<{ chunkIdx: number; mesh: ChunkMeshData }>;
}

/**
 * Pure batch mesher usable synchronously or inside a Bun Worker thread
 * with zero-copy SharedArrayBuffer WorldBuffers.
 */
export function buildChunkMeshBatch(
  buffers: Readonly<WorldBuffers>,
  chunkIndices: Uint16Array,
): Array<{ chunkIdx: number; mesh: ChunkMeshData }> {
  const out: Array<{ chunkIdx: number; mesh: ChunkMeshData }> = [];
  for (let i = 0; i < chunkIndices.length; i++) {
    const chunkIdx = chunkIndices[i]!;
    const { cx, cy, cz } = decodeChunkIndex(chunkIdx);
    out.push({ chunkIdx, mesh: meshChunk(buffers, cx, cy, cz) });
  }
  return out;
}
