import { describe, expect, test } from "bun:test";
import { extractRenderSnapshot } from "../src/render/snapshot.ts";
import { BlockId } from "../src/sim/blocks.ts";
import { WeatherKind, setWeather, setWindDirection } from "../src/sim/clock.ts";
import { Faction, Species, spawnActor } from "../src/sim/entities/pool.ts";
import { equipItem } from "../src/sim/items/inventory.ts";
import { EquipSlot, ItemTypeId } from "../src/sim/items/types.ts";
import { Simulation } from "../src/sim/simulation.ts";
import { getAffinity } from "../src/sim/social/graph.ts";
import { getBlockId, getSkylight, setBlockId, voxelIndex } from "../src/sim/world/buffers.ts";
import {
  buildStructure,
  digSoftEarth,
  repairStructure,
  stepStructureDecay,
} from "../src/sim/world/construction.ts";
import { evaluateMicroclimate, getHearthBurnRate } from "../src/sim/world/microclimate.ts";
import { StructureKind, registerHearth } from "../src/sim/world/overlays.ts";

describe("Micro-Climate, Comfort, Paleolithic Construction & Structural Decay", () => {
  test("Shade & heat stress: LeanToCanopy blocks direct Summer sun (skylight < 15) and prevents heat stress", () => {
    const sim = new Simulation({ seed: 1101, worldMode: "flat", flatFloorY: 16, enableAutonomousSurvival: false });
    sim.clock.ambientTempC = 25;
    setWeather(sim.clock, WeatherKind.Clear);
    setWindDirection(sim.clock, 1, 0, 0.2);

    // Build grounded support post + LeanToCanopy overhead at (100, 18, 100)
    expect(buildStructure(sim.buffers, sim.chunks, sim.overlays, StructureKind.DryStoneWall, 99, 16, 100, 1, 0, 0).ok).toBe(true);
    expect(buildStructure(sim.buffers, sim.chunks, sim.overlays, StructureKind.DryStoneWall, 99, 17, 100, 1, 0, 0).ok).toBe(true);
    expect(buildStructure(sim.buffers, sim.chunks, sim.overlays, StructureKind.LeanToCanopy, 100, 18, 100, 1, 0, 0).ok).toBe(true);

    const exposed = evaluateMicroclimate(sim.buffers, sim.clock, 120.5, 16, 100.5, false);
    const shaded = evaluateMicroclimate(sim.buffers, sim.clock, 100.5, 16, 100.5, false);

    expect(exposed.shaded).toBe(false);
    expect(exposed.heatStressed).toBe(true);
    expect(shaded.shaded).toBe(true);
    expect(shaded.heatStressed).toBe(false);
    expect(shaded.effectiveTempC).toBeLessThan(exposed.effectiveTempC);
  });

  test("Upwind windbreaks & rain shelter: DryStoneWall halves hearth burn & blocks wind chill; LeanToCanopy keeps hides dry in Rain; LogCrossing keeps waders dry", () => {
    const sim = new Simulation({ seed: 1102, worldMode: "flat", flatFloorY: 16, enableAutonomousSurvival: false });
    // Wind blows toward +X -> upwind is -X
    setWindDirection(sim.clock, 1, 0, 1.5);
    setWeather(sim.clock, WeatherKind.Rain);

    // Hearth A: open & exposed; Hearth B: upwind DryStoneWall + overhead LeanToCanopy
    const hearthExposed = registerHearth(sim.overlays, 130, 16, 100, true, 5000);
    const hearthSheltered = registerHearth(sim.overlays, 100, 16, 100, true, 5000);
    expect(buildStructure(sim.buffers, sim.chunks, sim.overlays, StructureKind.DryStoneWall, 98, 16, 100, 1, 0, 0).ok).toBe(true);
    expect(buildStructure(sim.buffers, sim.chunks, sim.overlays, StructureKind.DryStoneWall, 98, 17, 100, 1, 0, 0).ok).toBe(true);
    expect(buildStructure(sim.buffers, sim.chunks, sim.overlays, StructureKind.LeanToCanopy, 100, 18, 100, 1, 0, 0).ok).toBe(true);

    const burnExposed = getHearthBurnRate(sim.buffers, sim.clock, hearthExposed);
    const burnSheltered = getHearthBurnRate(sim.buffers, sim.clock, hearthSheltered);
    expect(burnExposed).toBeGreaterThan(burnSheltered * 4);

    // Rain wetting: sheltered actor stays dry, exposed actor's FurTunic gets soaked
    const dryActor = spawnActor(sim.pool, { name: "Sheltered", species: Species.Human, faction: Faction.Band, x: 100.5, y: 16, z: 100.5, playerId: "local" });
    const wetActor = spawnActor(sim.pool, { name: "Exposed", species: Species.Human, faction: Faction.Band, x: 130.5, y: 16, z: 100.5 });
    const dryTunic = sim.items.create(ItemTypeId.FurTunic, dryActor.id, dryActor.id, 255, 0);
    const wetTunic = sim.items.create(ItemTypeId.FurTunic, wetActor.id, wetActor.id, 255, 0);
    equipItem(dryActor.inventory, EquipSlot.Torso, dryTunic);
    equipItem(wetActor.inventory, EquipSlot.Torso, wetTunic);

    sim.stepMany(40);
    expect(dryTunic.wetness).toBe(0);
    expect(wetTunic.wetness).toBeGreaterThan(0);

    // Water wading vs LogCrossing
    setBlockId(sim.buffers, 140, 16, 100, BlockId.Water);
    setBlockId(sim.buffers, 141, 15, 100, BlockId.Water);
    expect(buildStructure(sim.buffers, sim.chunks, sim.overlays, StructureKind.LogCrossing, 141, 15, 100, 1, 0, 0).ok).toBe(true);
    setWeather(sim.clock, WeatherKind.Clear);
    const wading = evaluateMicroclimate(sim.buffers, sim.clock, 140.5, 16, 100.5, false);
    const onCrossing = evaluateMicroclimate(sim.buffers, sim.clock, 141.5, 16, 100.5, false);
    expect(wading.inWater).toBe(true);
    expect(onCrossing.inWater).toBe(false);

    // RenderSnapshot exposes viewerMicroclimate and weather
    const snap = extractRenderSnapshot(sim, "local");
    expect(snap.viewerMicroclimate).not.toBeNull();
    expect(snap.viewerMicroclimate!.windSheltered).toBe(true);
  });

  test("Paleolithic build/dig constraints: soft earth only (Stone unbreakable), DryStoneWall max 2 high, floating LeanToCanopy rejected", () => {
    const sim = new Simulation({ seed: 1103, worldMode: "flat", flatFloorY: 16, enableAutonomousSurvival: false });

    // Surface Grass (y=15) is diggable; Stone below (y=14) is strictly rejected!
    expect(digSoftEarth(sim.buffers, sim.chunks, sim.overlays, 80, 15, 80).ok).toBe(true);
    expect(getBlockId(sim.buffers, 80, 15, 80)).toBe(BlockId.Air);
    const stoneDig = digSoftEarth(sim.buffers, sim.chunks, sim.overlays, 80, 14, 80);
    expect(stoneDig.ok).toBe(false);
    expect(stoneDig.reason).toBe("not_soft_earth");

    // DryStoneWall: 1 and 2 high succeed, 3rd stacked block rejected
    expect(buildStructure(sim.buffers, sim.chunks, sim.overlays, StructureKind.DryStoneWall, 85, 16, 85, 1, 0, 0).ok).toBe(true);
    expect(buildStructure(sim.buffers, sim.chunks, sim.overlays, StructureKind.DryStoneWall, 85, 17, 85, 1, 0, 0).ok).toBe(true);
    const wall3 = buildStructure(sim.buffers, sim.chunks, sim.overlays, StructureKind.DryStoneWall, 85, 18, 85, 1, 0, 0);
    expect(wall3.ok).toBe(false);
    expect(wall3.reason).toBe("max_wall_height_exceeded");

    // Floating LeanToCanopy far from any support rejected
    const floating = buildStructure(sim.buffers, sim.chunks, sim.overlays, StructureKind.LeanToCanopy, 95, 22, 95, 1, 0, 0);
    expect(floating.ok).toBe(false);
    expect(floating.reason).toBe("unsupported_canopy");
  });

  test("Structural weathering, collapse, and repair: Storm erodes LeanToCanopy -> collapses to AIR & restores skylight 15; repair restores integrity & earns gratitude", () => {
    const sim = new Simulation({ seed: 1104, worldMode: "flat", flatFloorY: 16, enableAutonomousSurvival: false });
    const builder = spawnActor(sim.pool, { name: "Builder", species: Species.Human, faction: Faction.Band, x: 100, y: 16, z: 100, playerId: "local" });
    const peer = spawnActor(sim.pool, { name: "Peer", species: Species.Human, faction: Faction.Band, x: 102, y: 16, z: 100 });

    buildStructure(sim.buffers, sim.chunks, sim.overlays, StructureKind.DryStoneWall, 99, 16, 100, builder.id, 0, 0);
    buildStructure(sim.buffers, sim.chunks, sim.overlays, StructureKind.DryStoneWall, 99, 17, 100, builder.id, 0, 0);
    buildStructure(sim.buffers, sim.chunks, sim.overlays, StructureKind.LeanToCanopy, 100, 18, 100, builder.id, 0, 0);
    expect(getSkylight(sim.buffers, 100, 17, 100)).toBeLessThan(15);

    // Storm decays canopy much faster than DryStoneWall
    stepStructureDecay(sim.buffers, sim.chunks, sim.overlays, WeatherKind.Storm, 100);
    const canopyRec = sim.overlays.structures.get(voxelIndex(100, 18, 100))!;
    const wallRec = sim.overlays.structures.get(voxelIndex(99, 16, 100))!;
    expect(canopyRec.integrity).toBeLessThan(wallRec.integrity);

    // Player repair action restores integrity to 255 and earns peer gratitude
    const affBefore = getAffinity(sim.social, peer.humanIndex, builder.humanIndex);
    sim.submitAction("local", { type: "repair", x: 100, y: 18, z: 100 });
    sim.step();
    expect(canopyRec.integrity).toBeGreaterThan(250);
    expect(getAffinity(sim.social, peer.humanIndex, builder.humanIndex)).toBeGreaterThan(affBefore);

    // Prolonged storm without maintenance collapses canopy back to AIR and restores skylight 15!
    const collapsed = stepStructureDecay(sim.buffers, sim.chunks, sim.overlays, WeatherKind.Storm, 400);
    expect(collapsed).toBeGreaterThanOrEqual(1);
    expect(getBlockId(sim.buffers, 100, 18, 100)).toBe(BlockId.Air);
    expect(getSkylight(sim.buffers, 100, 17, 100)).toBe(15);
  });

  test("Bedding & sheltered comfort accelerates stress relief", () => {
    const sim = new Simulation({ seed: 1105, worldMode: "flat", flatFloorY: 16, enableAutonomousSurvival: false });
    registerHearth(sim.overlays, 100, 16, 100, true, 5000);
    expect(buildStructure(sim.buffers, sim.chunks, sim.overlays, StructureKind.Bedding, 101, 16, 100, 1, 0, 0).ok).toBe(true);

    const onBed = spawnActor(sim.pool, { name: "OnBed", species: Species.Human, faction: Faction.Band, x: 101.5, y: 16, z: 100.5 });
    const onDirt = spawnActor(sim.pool, { name: "OnDirt", species: Species.Human, faction: Faction.Band, x: 140.5, y: 16, z: 140.5 });
    onBed.stress = 60;
    onDirt.stress = 60;

    sim.stepMany(100);
    expect(onBed.stress).toBeLessThan(onDirt.stress);
  });
});
