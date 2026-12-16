import { extractRenderSnapshot } from "../render/snapshot.ts";
import { BlockId } from "../sim/blocks.ts";
import { getItemDef } from "../sim/items/types.ts";
import type { Simulation } from "../sim/simulation.ts";
import { getBlockId } from "../sim/world/buffers.ts";
import { CHUNKS_X, CHUNKS_Y, CHUNKS_Z, chunkIndex } from "../sim/world/chunks.ts";
import type { ServerStateFrame, ViewerSlotSummary } from "./protocol.ts";

/**
 * Pure TypeScript (browser + Bun compatible) helpers shared by both
 * the Bun WebSocket server and the in-browser Web Worker for GitHub Pages.
 */

export function collectInitialChunkIndices(cxCenter: number, czCenter: number, radius: number): number[] {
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

export function buildStateFrame(
  sim: Simulation,
  snap: ReturnType<typeof extractRenderSnapshot>,
): ServerStateFrame {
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

  const viewerMaxHp = viewer ? Math.max(1, sim.pool.maxHealth[viewer.id] ?? 100) : 100;
  const viewerHp = viewer ? (sim.pool.health[viewer.id] ?? 0) : 0;
  const viewerHealthFrac = viewer && viewer.alive ? Math.max(0, Math.min(1, viewerHp / viewerMaxHp)) : 0;
  const viewerBleeding = viewer && viewer.alive ? (sim.pool.bleedRate[viewer.id] ?? 0) : 0;
  const viewerBreathFrac = viewer && viewer.alive ? Math.max(0, Math.min(1, (sim.pool.breath[viewer.id] ?? 100) / 100)) : 1;
  const viewerEyeHeight = viewer ? Math.max(0.7, (sim.pool.height[viewer.id] ?? 1.8) - 0.18) : 1.62;
  const viewerUnderwater = viewer && viewer.alive
    ? getBlockId(
        sim.buffers,
        Math.floor(sim.pool.x[viewer.id]!),
        Math.floor(sim.pool.y[viewer.id]! + viewerEyeHeight - 0.05),
        Math.floor(sim.pool.z[viewer.id]!),
      ) === BlockId.Water
    : false;

  const hearths = Array.from(sim.overlays.hearths.values()).map((h) => ({
    x: h.x,
    y: h.y,
    z: h.z,
    lit: h.lit,
  }));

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
    viewerHealthFrac,
    viewerBleeding,
    viewerBreathFrac,
    viewerUnderwater,
    lineageExtinct: sim.pool.lineageExtinct,
    viewerEyeHeight,
    rigs: snap.rigs,
    hearths,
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
