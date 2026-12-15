import { describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { buildPagesBundle } from "../src/cli/buildPages.ts";
import { BlockId, createEmptyWorld, meshChunk, setBlockId } from "../src/index.ts";
import {
  decodeChunkMeshFrame,
  encodeChunkMeshFrame,
} from "../src/server/protocol.ts";
import { startAcheuleanServer } from "../src/server/index.ts";

describe("Pure WebGPU Client Bundle & Bun WebSocket Protocol", () => {
  test("Binary chunk mesh frame round-trips ChunkMeshData bit-for-bit", () => {
    const world = createEmptyWorld();
    setBlockId(world.buffers, 5, 5, 5, BlockId.Stone);
    setBlockId(world.buffers, 6, 5, 5, BlockId.HearthLit);
    const mesh = meshChunk(world.buffers, 0, 0, 0);
    expect(mesh.quadCount).toBe(11);

    const encoded = encodeChunkMeshFrame(42, mesh);
    const decoded = decodeChunkMeshFrame(encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength));
    expect(decoded).not.toBeNull();
    expect(decoded!.chunkIdx).toBe(42);
    expect(Array.from(decoded!.vertices)).toEqual(Array.from(mesh.vertices));
    expect(Array.from(decoded!.indices)).toEqual(Array.from(mesh.indices));
  });

  test("Static GitHub Pages bundle builds client.js, worker.js, and index.html with zero Bun/Node runtime imports", async () => {
    const outDir = resolve(tmpdir(), `acheulean-pages-test-${Date.now()}`);
    try {
      const res = await buildPagesBundle(outDir);
      expect(res.htmlBytes).toBeGreaterThan(500);
      expect(res.clientBytes).toBeGreaterThan(2000);
      expect(res.workerBytes).toBeGreaterThan(10000);

      const workerJs = await Bun.file(resolve(outDir, "worker.js")).text();
      expect(workerJs).not.toContain("node:path");
      expect(workerJs).not.toContain("Bun.serve");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  test("WebGPU client bundles cleanly and Bun server serves HTML, JS, and streams binary chunks + state over WebSocket", async () => {
    const entry = resolve(import.meta.dir, "../src/client/main.ts");
    const built = await Bun.build({ entrypoints: [entry], target: "browser", format: "esm" });
    expect(built.success).toBe(true);
    const jsText = await built.outputs[0]!.text();
    expect(jsText).toContain("navigator.gpu");
    expect(jsText).toContain("vsMain");

    const handle = await startAcheuleanServer(0, 777);
    try {
      const baseUrl = `http://127.0.0.1:${handle.server.port}`;
      const htmlRes = await fetch(baseUrl);
      expect(htmlRes.status).toBe(200);
      expect(await htmlRes.text()).toContain("gpu-canvas");

      const jsRes = await fetch(`${baseUrl}/client.js`);
      expect(jsRes.status).toBe(200);
      expect((await jsRes.text()).length).toBeGreaterThan(2000);

      const workerRes = await fetch(`${baseUrl}/worker.js`);
      expect(workerRes.status).toBe(200);
      expect((await workerRes.text()).length).toBeGreaterThan(10000);

      // Connect WebSocket and verify binary chunk frames + JSON state frame arrive
      const received = await new Promise<{ binaryChunks: number; stateTick: number }>((resolvePromise, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${handle.server.port}/ws`);
        ws.binaryType = "arraybuffer";
        let binaryChunks = 0;
        const timer = setTimeout(() => {
          ws.close();
          reject(new Error("Timed out waiting for WebSocket frames"));
        }, 4000);

        ws.addEventListener("message", (ev) => {
          if (ev.data instanceof ArrayBuffer) {
            const dec = decodeChunkMeshFrame(ev.data);
            if (dec) binaryChunks++;
          } else if (typeof ev.data === "string") {
            const msg = JSON.parse(ev.data) as { type: string; tick: number };
            if (msg.type === "state") {
              clearTimeout(timer);
              ws.close();
              resolvePromise({ binaryChunks, stateTick: msg.tick });
            }
          }
        });
      });

      expect(received.binaryChunks).toBeGreaterThan(0);
      expect(received.stateTick).toBeGreaterThanOrEqual(0);
    } finally {
      handle.stop();
    }
  });
});
