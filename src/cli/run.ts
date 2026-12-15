import { extractRenderSnapshot } from "../render/snapshot.ts";
import { Species } from "../sim/entities/pool.ts";
import { Simulation } from "../sim/simulation.ts";

const args = process.argv.slice(2);
const seed = Number(args[0] ?? 42);
const ticks = Number(args[1] ?? 200);

const sim = new Simulation({
  seed,
  worldMode: "valley",
  populateBand: true,
});

const t0 = performance.now();
sim.stepMany(ticks);
const elapsedMs = performance.now() - t0;

const snapshot = extractRenderSnapshot(sim);
let livingHumans = 0;
let livingFauna = 0;
for (const a of sim.pool.records.values()) {
  if (!a.alive) continue;
  if (a.species === Species.Human) livingHumans++;
  else livingFauna++;
}

console.log(
  JSON.stringify(
    {
      seed,
      ticks: sim.clock.tick,
      elapsedMs: Number(elapsedMs.toFixed(2)),
      ambientTempC: Number(sim.clock.ambientTempC.toFixed(1)),
      wind: [Number(sim.clock.windX.toFixed(3)), Number(sim.clock.windZ.toFixed(3))],
      playerEntityId: sim.pool.playerEntityId,
      livingHumans,
      livingFauna,
      rigs: snapshot.rigs.length,
      bloodDecals: snapshot.bloodDecals.length,
      events: sim.eventLog.slice(-10),
    },
    null,
    2,
  ),
);
