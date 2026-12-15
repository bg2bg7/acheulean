import { describe, expect, test } from "bun:test";
import { FACE_NORMALS, meshChunk, unpackVertex } from "../src/render/mesher.ts";
import { BlockId } from "../src/sim/blocks.ts";
import { createWorldBuffers, setBlockId } from "../src/sim/world/buffers.ts";

describe("C. Meshing (Invariants 8-10)", () => {
  test("Invariant 8 (Empty/Buried): all-AIR chunk or fully enclosed solid chunk emits quadCount === 0", () => {
    const buffers = createWorldBuffers();
    const emptyMesh = meshChunk(buffers, 4, 2, 4);
    expect(emptyMesh.quadCount).toBe(0);
    expect(emptyMesh.vertices.length).toBe(0);
    expect(emptyMesh.indices.length).toBe(0);

    // Fill chunk (4,2,4) and a 1-voxel solid shell around it so chunk (4,2,4) is fully buried
    for (let y = 31; y <= 48; y++) {
      for (let z = 63; z <= 80; z++) {
        for (let x = 63; x <= 80; x++) {
          setBlockId(buffers, x, y, z, BlockId.Stone);
        }
      }
    }
    const buriedMesh = meshChunk(buffers, 4, 2, 4);
    expect(buriedMesh.quadCount).toBe(0);
  });

  test("Invariant 9 (Isolated/Adjacent): 1 solid voxel emits 6 quads (24 verts, 36 indices); 2 adjacent emit 10 quads", () => {
    const buffers = createWorldBuffers();
    setBlockId(buffers, 20, 20, 20, BlockId.Stone);

    const single = meshChunk(buffers, 1, 1, 1);
    expect(single.quadCount).toBe(6);
    expect(single.vertices.length).toBe(24 * 2); // 2 u32 per vertex
    expect(single.indices.length).toBe(36);

    // Place adjacent solid voxel
    setBlockId(buffers, 21, 20, 20, BlockId.Stone);
    const pair = meshChunk(buffers, 1, 1, 1);
    expect(pair.quadCount).toBe(10);
    expect(pair.vertices.length).toBe(40 * 2);
    expect(pair.indices.length).toBe(60);
  });

  test("Invariant 10 (Winding Order): every triangle cross-product normal matches declared face normal", () => {
    const buffers = createWorldBuffers();
    // Build an L-shape to exercise both regular and AO-flipped quad diagonals
    setBlockId(buffers, 20, 20, 20, BlockId.Stone);
    setBlockId(buffers, 21, 20, 20, BlockId.Dirt);
    setBlockId(buffers, 20, 21, 20, BlockId.Grass);
    setBlockId(buffers, 20, 20, 21, BlockId.Log);

    const mesh = meshChunk(buffers, 1, 1, 1);
    expect(mesh.quadCount).toBeGreaterThan(0);

    for (let i = 0; i < mesh.indices.length; i += 3) {
      const i0 = mesh.indices[i]!;
      const i1 = mesh.indices[i + 1]!;
      const i2 = mesh.indices[i + 2]!;

      const v0 = unpackVertex(mesh.vertices[i0 * 2]!, mesh.vertices[i0 * 2 + 1]!);
      const v1 = unpackVertex(mesh.vertices[i1 * 2]!, mesh.vertices[i1 * 2 + 1]!);
      const v2 = unpackVertex(mesh.vertices[i2 * 2]!, mesh.vertices[i2 * 2 + 1]!);

      expect(v0.normalIdx).toBe(v1.normalIdx);
      expect(v1.normalIdx).toBe(v2.normalIdx);

      const e1x = v1.x - v0.x;
      const e1y = v1.y - v0.y;
      const e1z = v1.z - v0.z;

      const e2x = v2.x - v0.x;
      const e2y = v2.y - v0.y;
      const e2z = v2.z - v0.z;

      // Cross product e1 x e2
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      const len = Math.hypot(cx, cy, cz);
      expect(len).toBeGreaterThan(0);

      const declared = FACE_NORMALS[v0.normalIdx]!;
      expect(cx / len).toBeCloseTo(declared[0], 5);
      expect(cy / len).toBeCloseTo(declared[1], 5);
      expect(cz / len).toBeCloseTo(declared[2], 5);
    }
  });
});
