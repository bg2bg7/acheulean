import { BlockId } from "../sim/blocks.ts";
import { Faction, Species, spawnActor } from "../sim/entities/pool.ts";
import {
  rollFoodPreferences,
  rollPersonality,
  rollSkills,
} from "../sim/entities/traits.ts";
import { equipItem } from "../sim/items/inventory.ts";
import { BAND_COMMONS_OWNER, EquipSlot, ItemTypeId } from "../sim/items/types.ts";
import { Simulation } from "../sim/simulation.ts";
import { rollHumanComposure } from "../sim/social/emotions.ts";
import {
  adjustAffinity,
  computeSocialGraphMetrics,
  type SocialGraphMetrics,
} from "../sim/social/graph.ts";
import { setBlockId } from "../sim/world/buffers.ts";
import {
  StorageKind,
  registerHearth,
  registerStorageNode,
} from "../sim/world/overlays.ts";

export interface SoakRunResult {
  readonly seed: number;
  readonly survived: boolean;
  readonly initialMembers: number;
  readonly survivors: number;
  readonly graph: SocialGraphMetrics;
  readonly hearthUptimePct: number;
  readonly huntsInitiated: number;
  readonly huntsCompleted: number;
  readonly defensesEngaged: number;
  readonly threatsRepelled: number;
  readonly woundsTended: number;
  readonly sharesCount: number;
  readonly theftsCount: number;
  readonly garmentsCrafted: number;
  readonly foodsPrepared: number;
}

export interface SoakOptions {
  seed: number;
  bandSize?: number;
  ticksPerDay?: number;
  daysPerSeason?: number;
  /** Optional personality bias (-40..+40) to model cooperative vs fractious bands. */
  generosityBias?: number;
  sociabilityBias?: number;
  initialAffinityBias?: number;
}

/**
 * Runs a single autonomous band (no player intervention) through a full 4-season year
 * (Spring -> Summer -> Autumn -> Winter) and returns survival + social-graph telemetry.
 */
export function runSeasonalSoak(opts: SoakOptions): SoakRunResult {
  const bandSize = opts.bandSize ?? 8;
  const ticksPerDay = opts.ticksPerDay ?? 800;
  const daysPerSeason = opts.daysPerSeason ?? 2;
  const totalTicks = ticksPerDay * daysPerSeason * 4; // Full 4-season year ending after Winter

  const sim = new Simulation({
    seed: opts.seed,
    worldMode: "flat",
    flatFloorY: 16,
    ticksPerDay,
    daysPerSeason,
    enableAutonomousSurvival: true,
  });

  const cx = sim.campCenter.x;
  const cy = sim.campCenter.y;
  const cz = sim.campCenter.z;

  // Camp hearth (limited starting fuel so band MUST tend it) & communal cache
  setBlockId(sim.buffers, cx, cy, cz, BlockId.HearthLit);
  registerHearth(sim.overlays, cx, cy, cz, true, 1200);
  setBlockId(sim.buffers, cx + 3, cy - 1, cz, BlockId.CachePit);
  registerStorageNode(sim.overlays, cx + 3, cy - 1, cz, StorageKind.CachePit, BAND_COMMONS_OWNER);

  const genBias = opts.generosityBias ?? sim.prng.nextInt(-40, 35);
  const socBias = opts.sociabilityBias ?? sim.prng.nextInt(-40, 35);
  const affBias = opts.initialAffinityBias ?? Math.round((genBias + socBias) * 0.45);

  const humanIndices: number[] = [];
  for (let i = 0; i < bandSize; i++) {
    const member = spawnActor(sim.pool, {
      name: `Band_${i + 1}`,
      species: Species.Human,
      faction: Faction.Band,
      x: cx + ((i % 4) - 1.5) * 2.2,
      y: cy,
      z: cz + (Math.floor(i / 4) - 0.5) * 2.2,
      composure: rollHumanComposure(sim.prng.nextFloat()),
      perceptiveness: sim.prng.nextInt(30, 75),
      skills: rollSkills(sim.prng),
      personality: rollPersonality(sim.prng, genBias, socBias),
      foodPreferences: rollFoodPreferences(sim.prng),
    });
    // Start with modest energy/fat so survival requires active foraging/hunting/fire
    member.nutrition.shortEnergy = 900;
    member.nutrition.fatReserves = 700;
    equipItem(member.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.WoodenSpear, member.id, member.id));
    humanIndices.push(member.humanIndex);
  }

  // Seed initial pairwise affinity according to band cohesion bias
  for (let i = 0; i < humanIndices.length; i++) {
    for (let j = i + 1; j < humanIndices.length; j++) {
      const base = affBias + sim.prng.nextInt(-10, 10);
      adjustAffinity(sim.social, humanIndices[i]!, humanIndices[j]!, base);
      adjustAffinity(sim.social, humanIndices[j]!, humanIndices[i]!, base + sim.prng.nextInt(-5, 5));
    }
  }

  // Spawn local deer herd and wolves within night/lean-season probing range
  for (let i = 0; i < 4; i++) {
    spawnActor(sim.pool, {
      name: `Deer_${i + 1}`,
      species: Species.Deer,
      faction: Faction.Fauna,
      x: cx + 18 + i * 3,
      y: cy,
      z: cz + 14,
    });
  }
  for (let i = 0; i < 2; i++) {
    spawnActor(sim.pool, {
      name: `Wolf_${i + 1}`,
      species: Species.Wolf,
      faction: Faction.Fauna,
      x: cx - 20 - i * 4,
      y: cy,
      z: cz - 16,
    });
  }

  sim.stepMany(totalTicks);

  let survivors = 0;
  for (const a of sim.pool.records.values()) {
    if (a.alive && a.species === Species.Human && a.faction === Faction.Band) {
      survivors++;
    }
  }

  const graph = computeSocialGraphMetrics(humanIndices, sim.social);
  const hearthUptimePct = sim.metrics.totalTicks > 0
    ? (sim.metrics.hearthLitTicks / sim.metrics.totalTicks) * 100
    : 0;

  return {
    seed: opts.seed,
    survived: survivors >= Math.ceil(bandSize * 0.5),
    initialMembers: bandSize,
    survivors,
    graph,
    hearthUptimePct,
    huntsInitiated: sim.metrics.huntsInitiated,
    huntsCompleted: sim.metrics.huntsCompleted,
    defensesEngaged: sim.metrics.defensesEngaged,
    threatsRepelled: sim.metrics.threatsRepelled,
    woundsTended: sim.metrics.woundsTended,
    sharesCount: sim.metrics.sharesCount,
    theftsCount: sim.metrics.theftsCount,
    garmentsCrafted: sim.metrics.garmentsCrafted,
    foodsPrepared: sim.metrics.foodsPrepared,
  };
}

export interface GroupSummary {
  readonly count: number;
  readonly avgSurvivors: number;
  readonly meanAffinity: number;
  readonly strongBondDensity: number;
  readonly reciprocityIndex: number;
  readonly isolatedCount: number;
  readonly hearthUptimePct: number;
  readonly avgShares: number;
  readonly avgThefts: number;
  readonly avgHuntsCompleted: number;
  readonly avgDefensesEngaged: number;
  readonly avgThreatsRepelled: number;
  readonly avgWoundsTended: number;
}

export function summarizeSoakGroup(runs: readonly SoakRunResult[]): GroupSummary {
  const n = runs.length;
  if (n === 0) {
    return {
      count: 0, avgSurvivors: 0, meanAffinity: 0, strongBondDensity: 0,
      reciprocityIndex: 0, isolatedCount: 0, hearthUptimePct: 0,
      avgShares: 0, avgThefts: 0, avgHuntsCompleted: 0,
      avgDefensesEngaged: 0, avgThreatsRepelled: 0, avgWoundsTended: 0,
    };
  }
  const avg = (fn: (r: SoakRunResult) => number): number =>
    Number((runs.reduce((acc, r) => acc + fn(r), 0) / n).toFixed(2));

  return {
    count: n,
    avgSurvivors: avg((r) => r.survivors),
    meanAffinity: avg((r) => r.graph.meanAffinity),
    strongBondDensity: avg((r) => r.graph.strongBondDensity),
    reciprocityIndex: avg((r) => r.graph.reciprocityIndex),
    isolatedCount: avg((r) => r.graph.isolatedCount),
    hearthUptimePct: avg((r) => r.hearthUptimePct),
    avgShares: avg((r) => r.sharesCount),
    avgThefts: avg((r) => r.theftsCount),
    avgHuntsCompleted: avg((r) => r.huntsCompleted),
    avgDefensesEngaged: avg((r) => r.defensesEngaged),
    avgThreatsRepelled: avg((r) => r.threatsRepelled),
    avgWoundsTended: avg((r) => r.woundsTended),
  };
}

// CLI entrypoint when executed directly (`bun run soak [numSeeds]`)
if (import.meta.main) {
  const numSeeds = Math.max(2, Number(process.argv[2] ?? 16));
  const t0 = performance.now();
  const results: SoakRunResult[] = [];
  for (let i = 0; i < numSeeds; i++) {
    results.push(runSeasonalSoak({ seed: 1000 + i * 37 }));
  }
  const elapsedMs = Number((performance.now() - t0).toFixed(1));
  const survived = results.filter((r) => r.survived);
  const collapsed = results.filter((r) => !r.survived);

  console.log(
    JSON.stringify(
      {
        seedsRun: numSeeds,
        elapsedMs,
        survivingGroups: summarizeSoakGroup(survived),
        collapsingGroups: summarizeSoakGroup(collapsed),
      },
      null,
      2,
    ),
  );
}
