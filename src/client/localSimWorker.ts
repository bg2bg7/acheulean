import { extractRenderSnapshot } from "../render/snapshot.ts";
import { buildChunkMeshBatch } from "../render/worker.ts";
import { Simulation } from "../sim/simulation.ts";
import { drainDirtyChunks } from "../sim/world/chunks.ts";
import { encodeChunkMeshFrame, type ClientMessage } from "../server/protocol.ts";
import { buildStateFrame, collectInitialChunkIndices } from "../server/stateFrame.ts";

/**
 * Browser Web Worker hosting the full 20 Hz headless Acheulean simulation
 * for static GitHub Pages deployment (zero backend server required).
 */

const workerScope = self as unknown as {
  postMessage: (msg: unknown, transfer?: Transferable[]) => void;
  addEventListener: (type: "message", fn: (ev: { data: unknown }) => void) => void;
};

let sim: Simulation | null = null;
let tickTimer: ReturnType<typeof setInterval> | null = null;

function postChunkFrame(chunkIdx: number, bytes: Uint8Array): void {
  const buf = bytes.buffer as ArrayBuffer;
  workerScope.postMessage({ type: "chunk", chunkIdx, buffer: buf }, [buf]);
}

function startLocalSimulation(seed: number, chunkRadius: number): void {
  if (tickTimer !== null) clearInterval(tickTimer);

  workerScope.postMessage({ type: "status", text: "Generating 512×512×128 valley..." });
  sim = new Simulation({
    seed,
    worldMode: "valley",
    populateBand: true,
    enableAutonomousSurvival: true,
  });
  drainDirtyChunks(sim.chunks);

  workerScope.postMessage({ type: "status", text: "Meshing camp valley chunks..." });
  const campCx = sim.campCenter.x >> 4;
  const campCz = sim.campCenter.z >> 4;
  const initialIndices = collectInitialChunkIndices(campCx, campCz, chunkRadius);
  const initialMeshes = buildChunkMeshBatch(sim.buffers, initialIndices).filter((m) => m.mesh.quadCount > 0);
  for (const m of initialMeshes) {
    postChunkFrame(m.chunkIdx, encodeChunkMeshFrame(m.chunkIdx, m.mesh));
  }

  const initialSnap = extractRenderSnapshot(sim, "local");
  workerScope.postMessage(buildStateFrame(sim, initialSnap));
  workerScope.postMessage({ type: "ready" });

  // Fixed 20 Hz simulation tick inside worker
  tickTimer = setInterval(() => {
    if (!sim) return;
    sim.step();
    const dirty = drainDirtyChunks(sim.chunks);
    if (dirty.length > 0) {
      const rebuilt = buildChunkMeshBatch(sim.buffers, dirty);
      for (const m of rebuilt) {
        postChunkFrame(m.chunkIdx, encodeChunkMeshFrame(m.chunkIdx, m.mesh));
      }
    }
    const snap = extractRenderSnapshot(sim, "local");
    workerScope.postMessage(buildStateFrame(sim, snap));
  }, 50);
}

workerScope.addEventListener("message", (ev) => {
  const msg = ev.data as
    | { type: "init"; seed?: number; chunkRadius?: number }
    | ClientMessage;

  if (msg.type === "init") {
    startLocalSimulation(msg.seed ?? 1337, msg.chunkRadius ?? 5);
    return;
  }
  if (!sim) return;

  if (msg.type === "action") {
    sim.submitAction("local", msg.action);
  } else if (msg.type === "look") {
    const pid = sim.pool.playerEntityId;
    if (pid > 0 && Number.isFinite(msg.yaw)) {
      sim.pool.yaw[pid] = msg.yaw;
    }
  }
});
