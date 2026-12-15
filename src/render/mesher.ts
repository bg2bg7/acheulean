import { BlockId, getBlockDef, isBlockOpaque } from "../sim/blocks.ts";
import {
  getBlockId,
  getBlocklight,
  getSkylight,
  type WorldBuffers,
} from "../sim/world/buffers.ts";
import { CHUNK_SIZE, chunkInBounds } from "../sim/world/chunks.ts";

export interface ChunkMeshData {
  /**
   * 2 x u32 per vertex:
   * u32[0]: local x(5b) | y(5b) | z(5b) | normal(3b) | ao(2b) | sky(4b) | block(4b)
   * u32[1]: textureId(12b) | u(10b) | v(10b)
   */
  vertices: Uint32Array;
  indices: Uint32Array;
  quadCount: number;
}

export const FACE_NORMALS: readonly (readonly [number, number, number])[] = [
  [1, 0, 0],  // 0: +X
  [-1, 0, 0], // 1: -X
  [0, 1, 0],  // 2: +Y
  [0, -1, 0], // 3: -Y
  [0, 0, 1],  // 4: +Z
  [0, 0, -1], // 5: -Z
];

interface FaceCorner {
  readonly dx: number; // 0 or 1
  readonly dy: number; // 0 or 1
  readonly dz: number; // 0 or 1
  readonly u: number;  // 0 or 1
  readonly v: number;  // 0 or 1
  readonly aoS1: readonly [number, number, number]; // Coplanar side 1 offset in neighbor plane
  readonly aoS2: readonly [number, number, number]; // Coplanar side 2 offset in neighbor plane
  readonly aoC: readonly [number, number, number];  // Coplanar corner offset in neighbor plane
}

interface FaceDef {
  readonly normalIdx: number;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly corners: readonly [FaceCorner, FaceCorner, FaceCorner, FaceCorner];
}

// Counter-clockwise outward-facing quad definitions for right-handed coordinates
const FACES: readonly FaceDef[] = [
  // 0: +X
  {
    normalIdx: 0, nx: 1, ny: 0, nz: 0,
    corners: [
      { dx: 1, dy: 0, dz: 1, u: 0, v: 0, aoS1: [1, -1, 0], aoS2: [1, 0, 1], aoC: [1, -1, 1] },
      { dx: 1, dy: 0, dz: 0, u: 1, v: 0, aoS1: [1, -1, 0], aoS2: [1, 0, -1], aoC: [1, -1, -1] },
      { dx: 1, dy: 1, dz: 0, u: 1, v: 1, aoS1: [1, 1, 0], aoS2: [1, 0, -1], aoC: [1, 1, -1] },
      { dx: 1, dy: 1, dz: 1, u: 0, v: 1, aoS1: [1, 1, 0], aoS2: [1, 0, 1], aoC: [1, 1, 1] },
    ],
  },
  // 1: -X
  {
    normalIdx: 1, nx: -1, ny: 0, nz: 0,
    corners: [
      { dx: 0, dy: 0, dz: 0, u: 0, v: 0, aoS1: [-1, -1, 0], aoS2: [-1, 0, -1], aoC: [-1, -1, -1] },
      { dx: 0, dy: 0, dz: 1, u: 1, v: 0, aoS1: [-1, -1, 0], aoS2: [-1, 0, 1], aoC: [-1, -1, 1] },
      { dx: 0, dy: 1, dz: 1, u: 1, v: 1, aoS1: [-1, 1, 0], aoS2: [-1, 0, 1], aoC: [-1, 1, 1] },
      { dx: 0, dy: 1, dz: 0, u: 0, v: 1, aoS1: [-1, 1, 0], aoS2: [-1, 0, -1], aoC: [-1, 1, -1] },
    ],
  },
  // 2: +Y
  {
    normalIdx: 2, nx: 0, ny: 1, nz: 0,
    corners: [
      { dx: 0, dy: 1, dz: 1, u: 0, v: 0, aoS1: [-1, 1, 0], aoS2: [0, 1, 1], aoC: [-1, 1, 1] },
      { dx: 1, dy: 1, dz: 1, u: 1, v: 0, aoS1: [1, 1, 0], aoS2: [0, 1, 1], aoC: [1, 1, 1] },
      { dx: 1, dy: 1, dz: 0, u: 1, v: 1, aoS1: [1, 1, 0], aoS2: [0, 1, -1], aoC: [1, 1, -1] },
      { dx: 0, dy: 1, dz: 0, u: 0, v: 1, aoS1: [-1, 1, 0], aoS2: [0, 1, -1], aoC: [-1, 1, -1] },
    ],
  },
  // 3: -Y
  {
    normalIdx: 3, nx: 0, ny: -1, nz: 0,
    corners: [
      { dx: 0, dy: 0, dz: 0, u: 0, v: 0, aoS1: [-1, -1, 0], aoS2: [0, -1, -1], aoC: [-1, -1, -1] },
      { dx: 1, dy: 0, dz: 0, u: 1, v: 0, aoS1: [1, -1, 0], aoS2: [0, -1, -1], aoC: [1, -1, -1] },
      { dx: 1, dy: 0, dz: 1, u: 1, v: 1, aoS1: [1, -1, 0], aoS2: [0, -1, 1], aoC: [1, -1, 1] },
      { dx: 0, dy: 0, dz: 1, u: 0, v: 1, aoS1: [-1, -1, 0], aoS2: [0, -1, 1], aoC: [-1, -1, 1] },
    ],
  },
  // 4: +Z
  {
    normalIdx: 4, nx: 0, ny: 0, nz: 1,
    corners: [
      { dx: 0, dy: 0, dz: 1, u: 0, v: 0, aoS1: [-1, 0, 1], aoS2: [0, -1, 1], aoC: [-1, -1, 1] },
      { dx: 1, dy: 0, dz: 1, u: 1, v: 0, aoS1: [1, 0, 1], aoS2: [0, -1, 1], aoC: [1, -1, 1] },
      { dx: 1, dy: 1, dz: 1, u: 1, v: 1, aoS1: [1, 0, 1], aoS2: [0, 1, 1], aoC: [1, 1, 1] },
      { dx: 0, dy: 1, dz: 1, u: 0, v: 1, aoS1: [-1, 0, 1], aoS2: [0, 1, 1], aoC: [-1, 1, 1] },
    ],
  },
  // 5: -Z
  {
    normalIdx: 5, nx: 0, ny: 0, nz: -1,
    corners: [
      { dx: 1, dy: 0, dz: 0, u: 0, v: 0, aoS1: [1, 0, -1], aoS2: [0, -1, -1], aoC: [1, -1, -1] },
      { dx: 0, dy: 0, dz: 0, u: 1, v: 0, aoS1: [-1, 0, -1], aoS2: [0, -1, -1], aoC: [-1, -1, -1] },
      { dx: 0, dy: 1, dz: 0, u: 1, v: 1, aoS1: [-1, 0, -1], aoS2: [0, 1, -1], aoC: [-1, 1, -1] },
      { dx: 1, dy: 1, dz: 0, u: 0, v: 1, aoS1: [1, 0, -1], aoS2: [0, 1, -1], aoC: [1, 1, -1] },
    ],
  },
];

export function packVertexU32_0(
  lx: number,
  ly: number,
  lz: number,
  normalIdx: number,
  ao: number,
  sky: number,
  block: number,
): number {
  return (
    (lx & 0x1f) |
    ((ly & 0x1f) << 5) |
    ((lz & 0x1f) << 10) |
    ((normalIdx & 0x07) << 15) |
    ((ao & 0x03) << 18) |
    ((sky & 0x0f) << 20) |
    ((block & 0x0f) << 24)
  ) >>> 0;
}

export function packVertexU32_1(textureId: number, u: number, v: number): number {
  return (
    (textureId & 0x0fff) |
    ((u & 0x03ff) << 12) |
    ((v & 0x03ff) << 22)
  ) >>> 0;
}

export function unpackVertex(u0: number, u1: number): {
  x: number;
  y: number;
  z: number;
  normalIdx: number;
  ao: number;
  sky: number;
  block: number;
  textureId: number;
  u: number;
  v: number;
} {
  return {
    x: u0 & 0x1f,
    y: (u0 >>> 5) & 0x1f,
    z: (u0 >>> 10) & 0x1f,
    normalIdx: (u0 >>> 15) & 0x07,
    ao: (u0 >>> 18) & 0x03,
    sky: (u0 >>> 20) & 0x0f,
    block: (u0 >>> 24) & 0x0f,
    textureId: u1 & 0x0fff,
    u: (u1 >>> 12) & 0x03ff,
    v: (u1 >>> 22) & 0x03ff,
  };
}

function computeCornerAO(
  buffers: Readonly<WorldBuffers>,
  wx: number,
  wy: number,
  wz: number,
  c: FaceCorner,
): number {
  const s1 = isBlockOpaque(getBlockId(buffers, wx + c.aoS1[0], wy + c.aoS1[1], wz + c.aoS1[2])) ? 1 : 0;
  const s2 = isBlockOpaque(getBlockId(buffers, wx + c.aoS2[0], wy + c.aoS2[1], wz + c.aoS2[2])) ? 1 : 0;
  if (s1 && s2) return 0;
  const corner = isBlockOpaque(getBlockId(buffers, wx + c.aoC[0], wy + c.aoC[1], wz + c.aoC[2])) ? 1 : 0;
  return 3 - (s1 + s2 + corner);
}

/**
 * Pure, read-only face-culling mesher with 2-bit baked vertex AO and 4-bit sky/block lighting.
 * Emits faces only when adjacent to AIR or non-opaque voxels.
 */
export function meshChunk(
  buffers: Readonly<WorldBuffers>,
  cx: number,
  cy: number,
  cz: number,
): ChunkMeshData {
  if (!chunkInBounds(cx, cy, cz)) {
    return { vertices: new Uint32Array(0), indices: new Uint32Array(0), quadCount: 0 };
  }

  const baseX = cx << 4;
  const baseY = cy << 4;
  const baseZ = cz << 4;

  // Dynamic growth buffers (initial capacity for 512 quads)
  let vertCap = 512 * 4 * 2;
  let idxCap = 512 * 6;
  let vertices = new Uint32Array(vertCap);
  let indices = new Uint32Array(idxCap);
  let vertCursor = 0;
  let idxCursor = 0;
  let quadCount = 0;

  for (let ly = 0; ly < CHUNK_SIZE; ly++) {
    const wy = baseY + ly;
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      const wz = baseZ + lz;
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const wx = baseX + lx;
        const blockId = getBlockId(buffers, wx, wy, wz);
        if (blockId === BlockId.Air) continue;

        const def = getBlockDef(blockId);

        for (let f = 0; f < 6; f++) {
          const face = FACES[f]!;
          const nx = wx + face.nx;
          const ny = wy + face.ny;
          const nz = wz + face.nz;
          const neighborId = getBlockId(buffers, nx, ny, nz);

          // Face culling: skip if neighbor is opaque (or identical fluid/transparent block)
          if (isBlockOpaque(neighborId) || (!def.opaque && neighborId === blockId)) {
            continue;
          }

          // Ensure capacity
          if (vertCursor + 8 > vertCap) {
            vertCap *= 2;
            const nextV = new Uint32Array(vertCap);
            nextV.set(vertices);
            vertices = nextV;
          }
          if (idxCursor + 6 > idxCap) {
            idxCap *= 2;
            const nextI = new Uint32Array(idxCap);
            nextI.set(indices);
            indices = nextI;
          }

          const sky = getSkylight(buffers, nx, ny, nz);
          const blk = getBlocklight(buffers, nx, ny, nz);
          const baseVertex = quadCount * 4;
          const aos: [number, number, number, number] = [3, 3, 3, 3];

          for (let ci = 0; ci < 4; ci++) {
            const c = face.corners[ci]!;
            const ao = computeCornerAO(buffers, wx, wy, wz, c);
            aos[ci] = ao;
            vertices[vertCursor++] = packVertexU32_0(
              lx + c.dx,
              ly + c.dy,
              lz + c.dz,
              face.normalIdx,
              ao,
              sky,
              blk,
            );
            vertices[vertCursor++] = packVertexU32_1(def.textureId, c.u, c.v);
          }

          // Flip quad diagonal to eliminate AO interpolation anisotropy while preserving CCW winding
          if (aos[0] + aos[2] > aos[1] + aos[3]) {
            indices[idxCursor++] = baseVertex;
            indices[idxCursor++] = baseVertex + 1;
            indices[idxCursor++] = baseVertex + 2;
            indices[idxCursor++] = baseVertex;
            indices[idxCursor++] = baseVertex + 2;
            indices[idxCursor++] = baseVertex + 3;
          } else {
            indices[idxCursor++] = baseVertex + 1;
            indices[idxCursor++] = baseVertex + 2;
            indices[idxCursor++] = baseVertex + 3;
            indices[idxCursor++] = baseVertex + 1;
            indices[idxCursor++] = baseVertex + 3;
            indices[idxCursor++] = baseVertex;
          }

          quadCount++;
        }
      }
    }
  }

  return {
    vertices: vertices.subarray(0, vertCursor),
    indices: indices.subarray(0, idxCursor),
    quadCount,
  };
}
