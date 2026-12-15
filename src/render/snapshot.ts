import type { WeatherKind } from "../sim/clock.ts";
import { evaluateSomaticReport, type DiegeticSomaticReport } from "../sim/entities/nutrition.ts";
import { getHedonicState, type HedonicState } from "../sim/entities/psychology.ts";
import type { Simulation } from "../sim/simulation.ts";
import type { ProtoUtterance } from "../sim/social/communication.ts";
import { readNearbyEmotions, type EmotionReading } from "../sim/social/emotions.ts";
import { drainDirtyChunks } from "../sim/world/chunks.ts";
import { evaluateMicroclimate, type MicroclimateSample } from "../sim/world/microclimate.ts";
import type { BloodDecal } from "../sim/world/overlays.ts";
import type { ChunkMeshData } from "./mesher.ts";
import { buildRigInstance, type RigInstance } from "./rig.ts";
import { buildChunkMeshBatch } from "./worker.ts";

export interface RenderSnapshot {
  readonly tick: number;
  readonly dayTick: number;
  readonly weather: WeatherKind;
  readonly ambientTempC: number;
  readonly windX: number;
  readonly windZ: number;
  readonly viewerEntityId: number;
  readonly playerEntityId: number;
  readonly rebuiltMeshes: ReadonlyArray<{ readonly chunkIdx: number; readonly mesh: ChunkMeshData }>;
  readonly rigs: ReadonlyArray<RigInstance>;
  readonly bloodDecals: ReadonlyArray<Readonly<BloodDecal>>;
  /** Active pre-linguistic proto-utterances visible/audible to the viewer */
  readonly activeUtterances: ReadonlyArray<Readonly<ProtoUtterance>>;
  /** Diegetic emotional posture/gaze cues perceived by the viewer (respecting composure & LOS) */
  readonly perceivedEmotions: ReadonlyArray<EmotionReading>;
  /** Strictly diegetic somatic symptoms & vague cravings (ZERO raw nutrient numbers exposed) */
  readonly viewerSomatic: DiegeticSomaticReport | null;
  /** Strictly diegetic hedonic/monotony mood state (decoupled from nutrition) */
  readonly viewerHedonic: HedonicState | null;
  /** Local micro-climate cues (shade, wind shelter, rain exposure, heat stress, comfort) */
  readonly viewerMicroclimate: MicroclimateSample | null;
}

/**
 * Produces a read-only RenderSnapshot for a dumb GPU renderer (SDL3 GPU / WebGPU)
 * from a specific player's perspective (supporting future multiplayer clients).
 * Only drains the dirty chunk queue — never mutates simulation logic state.
 */
export function extractRenderSnapshot(sim: Simulation, viewerPlayerId = "local"): RenderSnapshot {
  const dirtyIndices = drainDirtyChunks(sim.chunks);
  const rebuiltMeshes = buildChunkMeshBatch(sim.buffers, dirtyIndices);

  const rigs: RigInstance[] = [];
  for (const actor of sim.pool.records.values()) {
    rigs.push(buildRigInstance(sim.pool, actor));
  }

  const viewerEntityId =
    sim.pool.controlledEntities.get(viewerPlayerId) ??
    (viewerPlayerId === "local" ? sim.pool.playerEntityId : 0);

  const viewer = viewerEntityId > 0 ? sim.pool.records.get(viewerEntityId) : undefined;

  const perceivedEmotions = viewerEntityId > 0
    ? readNearbyEmotions(sim.buffers, sim.pool, sim.social, viewerEntityId, sim.clock.tick)
    : [];

  const activeUtterances = viewerEntityId > 0
    ? sim.comms.activeUtterances.filter(
        (u) => u.speakerId === viewerEntityId || u.perceivedBy.includes(viewerEntityId),
      )
    : sim.comms.activeUtterances;

  const viewerSomatic = viewer && viewer.alive
    ? evaluateSomaticReport(viewer.nutrition, sim.pool.bodyTempC[viewer.id]!)
    : null;

  const viewerHedonic = viewer && viewer.alive
    ? getHedonicState(viewer.foodPsych)
    : null;

  let viewerMicroclimate: MicroclimateSample | null = null;
  if (viewer && viewer.alive) {
    const vx = sim.pool.x[viewer.id]!;
    const vy = sim.pool.y[viewer.id]!;
    const vz = sim.pool.z[viewer.id]!;
    let nearLit = false;
    for (const h of sim.overlays.hearths.values()) {
      if (h.lit && (vx - h.x) ** 2 + (vy - h.y) ** 2 + (vz - h.z) ** 2 <= 36) {
        nearLit = true;
        break;
      }
    }
    viewerMicroclimate = evaluateMicroclimate(sim.buffers, sim.clock, vx, vy, vz, nearLit);
  }

  return {
    tick: sim.clock.tick,
    dayTick: sim.clock.dayTick,
    weather: sim.clock.weather,
    ambientTempC: sim.clock.ambientTempC,
    windX: sim.clock.windX,
    windZ: sim.clock.windZ,
    viewerEntityId,
    playerEntityId: sim.pool.playerEntityId,
    rebuiltMeshes,
    rigs,
    bloodDecals: Array.from(sim.overlays.bloodDecals.values()),
    activeUtterances,
    perceivedEmotions,
    viewerSomatic,
    viewerHedonic,
    viewerMicroclimate,
  };
}
