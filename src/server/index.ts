import { resolve } from "node:path";
import { buildChunkMeshBatch } from "../render/worker.ts";
import { extractRenderSnapshot } from "../render/snapshot.ts";
import { Simulation } from "../sim/simulation.ts";
import { drainDirtyChunks } from "../sim/world/chunks.ts";
import { encodeChunkMeshFrame, type ClientMessage } from "./protocol.ts";
import { buildStateFrame, collectInitialChunkIndices } from "./stateFrame.ts";

const PORT = Number(process.env.PORT ?? 3000);
const SEED = Number(process.env.SEED ?? 1337);
const INITIAL_CHUNK_RADIUS = Number(process.env.CHUNK_RADIUS ?? 5);

const CLIENT_DIR = resolve(import.meta.dir, "../client");
const HTML_PATH = resolve(CLIENT_DIR, "index.html");
const CLIENT_ENTRY = resolve(CLIENT_DIR, "main.ts");
const WORKER_ENTRY = resolve(CLIENT_DIR, "localSimWorker.ts");

async function bundleBrowserEntry(entry: string): Promise<string> {
  const res = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "esm",
    minify: false,
  });
  if (!res.success) {
    const msgs = res.logs.map((l) => l.message).join("\n");
    throw new Error(`Failed to bundle ${entry}:\n${msgs}`);
  }
  return await res.outputs[0]!.text();
}

export async function startAcheuleanServer(port = PORT, seed = SEED) {
  console.log(`[acheulean] Generating bounded 512x512x128 valley (seed=${seed})...`);
  const t0 = performance.now();
  const sim = new Simulation({
    seed,
    worldMode: "valley",
    populateBand: true,
    enableAutonomousSurvival: true,
  });
  // Drain worldgen dirty flags since we stream initial radius on connect
  drainDirtyChunks(sim.chunks);
  console.log(`[acheulean] Valley ready in ${(performance.now() - t0).toFixed(0)} ms. Bundling WebGPU client...`);

  const [clientJs, workerJs, indexHtml] = await Promise.all([
    bundleBrowserEntry(CLIENT_ENTRY),
    bundleBrowserEntry(WORKER_ENTRY),
    Bun.file(HTML_PATH).text(),
  ]);

  // Pre-mesh initial chunks around campCenter for instant client load
  const campCx = sim.campCenter.x >> 4;
  const campCz = sim.campCenter.z >> 4;
  const initialIndices = collectInitialChunkIndices(campCx, campCz, INITIAL_CHUNK_RADIUS);
  const initialMeshes = buildChunkMeshBatch(sim.buffers, initialIndices).filter((m) => m.mesh.quadCount > 0);
  const initialFrames = initialMeshes.map((m) => encodeChunkMeshFrame(m.chunkIdx, m.mesh));
  console.log(`[acheulean] Pre-meshed ${initialFrames.length} non-empty chunks around camp (${sim.campCenter.x},${sim.campCenter.y},${sim.campCenter.z}).`);

  interface WsData {
    playerId: string;
  }

  const clients = new Set<Bun.ServerWebSocket<WsData>>();

  const server = Bun.serve<WsData>({
    port,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === "/ws") {
        const playerId = url.searchParams.get("playerId") ?? "local";
        if (srv.upgrade(req, { data: { playerId } })) {
          return undefined;
        }
        return new Response("WebSocket upgrade failed", { status: 400 });
      }
      if (url.pathname === "/client.js") {
        return new Response(clientJs, {
          headers: { "content-type": "application/javascript; charset=utf-8" },
        });
      }
      if (url.pathname === "/worker.js") {
        return new Response(workerJs, {
          headers: { "content-type": "application/javascript; charset=utf-8" },
        });
      }
      return new Response(indexHtml, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
    websocket: {
      open(ws) {
        clients.add(ws);
        // Send initial chunk geometry around camp
        for (const frame of initialFrames) {
          ws.sendBinary(frame);
        }
        const snap = extractRenderSnapshot(sim, ws.data.playerId);
        ws.sendText(JSON.stringify(buildStateFrame(sim, snap)));
      },
      message(ws, raw) {
        if (typeof raw !== "string") return;
        try {
          const msg = JSON.parse(raw) as ClientMessage;
          if (msg.type === "action") {
            sim.submitAction(ws.data.playerId, msg.action);
          } else if (msg.type === "look") {
            const pid =
              sim.pool.controlledEntities.get(ws.data.playerId) ??
              (ws.data.playerId === "local" ? sim.pool.playerEntityId : 0);
            if (pid > 0 && Number.isFinite(msg.yaw)) {
              sim.pool.yaw[pid] = msg.yaw;
            }
          }
        } catch {
          // Ignore malformed client frames
        }
      },
      close(ws) {
        clients.delete(ws);
      },
    },
  });

  // Fixed 20 Hz simulation tick + snapshot broadcast
  const timer = setInterval(() => {
    if (clients.size === 0) return;
    sim.step();
    const dirty = drainDirtyChunks(sim.chunks);
    const rebuilt = dirty.length > 0 ? buildChunkMeshBatch(sim.buffers, dirty) : [];
    const binaryFrames = rebuilt.map((m) => encodeChunkMeshFrame(m.chunkIdx, m.mesh));

    for (const ws of clients) {
      for (const frame of binaryFrames) {
        ws.sendBinary(frame);
      }
      const snap = extractRenderSnapshot(sim, ws.data.playerId);
      ws.sendText(JSON.stringify(buildStateFrame(sim, snap)));
    }
  }, 50);

  console.log(`[acheulean] WebGPU server listening on http://localhost:${server.port}`);
  return { server, sim, stop: () => { clearInterval(timer); server.stop(); } };
}

if (import.meta.main) {
  await startAcheuleanServer();
}
