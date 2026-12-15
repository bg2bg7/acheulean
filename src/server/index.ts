import { resolve } from "node:path";
import { buildChunkMeshBatch } from "../render/worker.ts";
import { extractRenderSnapshot } from "../render/snapshot.ts";
import { getItemDef } from "../sim/items/types.ts";
import { Simulation } from "../sim/simulation.ts";
import {
  CHUNKS_X,
  CHUNKS_Y,
  CHUNKS_Z,
  chunkIndex,
  drainDirtyChunks,
} from "../sim/world/chunks.ts";
import {
  encodeChunkMeshFrame,
  type ClientMessage,
  type ServerStateFrame,
  type ViewerSlotSummary,
} from "./protocol.ts";

const PORT = Number(process.env.PORT ?? 3000);
const SEED = Number(process.env.SEED ?? 1337);
const INITIAL_CHUNK_RADIUS = Number(process.env.CHUNK_RADIUS ?? 5);

const CLIENT_DIR = resolve(import.meta.dir, "../client");
const HTML_PATH = resolve(CLIENT_DIR, "index.html");
const CLIENT_ENTRY = resolve(CLIENT_DIR, "main.ts");

async function buildClientBundle(): Promise<string> {
  const res = await Bun.build({
    entrypoints: [CLIENT_ENTRY],
    target: "browser",
    format: "esm",
    minify: false,
  });
  if (!res.success) {
    const msgs = res.logs.map((l) => l.message).join("\n");
    throw new Error(`Failed to bundle WebGPU client:\n${msgs}`);
  }
  return await res.outputs[0]!.text();
}

function collectInitialChunkIndices(cxCenter: number, czCenter: number, radius: number): number[] {
  const out: number[] = [];
  const minX = Math.max(0, cxCenter - radius);
  const maxX = Math.min(CHUNKS_X - 1, cxCenter + radius);
  const minZ = Math.max(0, czCenter - radius);
  const maxZ = Math.min(CHUNKS_Z - 1, czCenter + radius);

  for (let cy = 0; cy < CHUNKS_Y; cy++) {
    for (let cz = minZ; cz <= maxZ; cz++) {
      for (let cx = minX; cx <= maxX; cx++) {
        out.push(chunkIndex(cx, cy, cz));
      }
    }
  }
  return out;
}

function buildStateFrame(sim: Simulation, snap: ReturnType<typeof extractRenderSnapshot>): ServerStateFrame {
  const actorNames: Record<number, string> = {};
  for (const a of sim.pool.records.values()) {
    actorNames[a.id] = a.name;
  }

  const viewer = snap.viewerEntityId > 0 ? sim.pool.records.get(snap.viewerEntityId) : undefined;
  const viewerSlots: Array<ViewerSlotSummary | null> = [];
  if (viewer) {
    for (const item of viewer.inventory.slots) {
      if (!item) {
        viewerSlots.push(null);
      } else {
        viewerSlots.push({
          typeId: item.typeId,
          name: getItemDef(item.typeId).name,
          durability: item.durability,
          wetness: item.wetness,
        });
      }
    }
  }

  return {
    type: "state",
    tick: snap.tick,
    dayTick: snap.dayTick,
    ticksPerDay: sim.clock.ticksPerDay,
    season: sim.clock.season,
    weather: snap.weather,
    ambientTempC: snap.ambientTempC,
    windX: snap.windX,
    windZ: snap.windZ,
    viewerEntityId: snap.viewerEntityId,
    viewerAlive: viewer ? viewer.alive : false,
    viewerEyeHeight: viewer ? Math.max(0.7, (sim.pool.height[viewer.id] ?? 1.8) - 0.18) : 1.62,
    rigs: snap.rigs,
    actorNames,
    bloodDecals: snap.bloodDecals,
    activeUtterances: snap.activeUtterances,
    perceivedEmotions: snap.perceivedEmotions,
    viewerSomatic: snap.viewerSomatic,
    viewerHedonic: snap.viewerHedonic,
    viewerMicroclimate: snap.viewerMicroclimate,
    viewerSlots,
  };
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

  const clientJs = await buildClientBundle();
  const indexHtml = await Bun.file(HTML_PATH).text();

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
