import { describe, expect, test } from "bun:test";
import { setWindDirection } from "../src/sim/clock.ts";
import { executeAttack } from "../src/sim/entities/combat.ts";
import { ActorState, Faction, Species, spawnActor } from "../src/sim/entities/pool.ts";
import { evaluateHerbivoreDetection } from "../src/sim/fauna/ecology.ts";
import { computeSquadAngularVariance, createHuntSquad } from "../src/sim/fauna/huntSquad.ts";
import { equipItem } from "../src/sim/items/inventory.ts";
import { EquipSlot, ItemTypeId } from "../src/sim/items/types.ts";
import { Simulation } from "../src/sim/simulation.ts";

describe("D. Fauna Ecology & HuntSquad (Invariants 15 & 17)", () => {
  test("Invariant 15 (Wind Asymmetry): identical stealth approaches toward a stationary herbivore trigger FLEE at a strictly greater Euclidean distance upwind than downwind", () => {
    const sim = new Simulation({ seed: 101, worldMode: "flat", flatFloorY: 16 });
    // Wind blows toward +X (1, 0): so -X is UPWIND (carries scent to deer), +X is DOWNWIND
    setWindDirection(sim.clock, 1, 0, 1.0);

    // Stationary deer facing +Z (perpendicular to both +X and -X approaches so vision cone is symmetric)
    const deer = spawnActor(sim.pool, {
      name: "Stag",
      species: Species.Deer,
      faction: Faction.Fauna,
      x: 200,
      y: 16,
      z: 200,
      yaw: Math.PI / 2,
    });

    const hunter = spawnActor(sim.pool, {
      name: "Stalker",
      species: Species.Human,
      faction: Faction.Band,
      x: 160,
      y: 16,
      z: 200,
    });
    hunter.stealth = true;

    // Approach from UPWIND (-X side, moving toward +X)
    let upwindFleeDist = 0;
    for (let dist = 35; dist >= 1; dist -= 0.5) {
      sim.pool.x[hunter.id] = 200 - dist;
      sim.pool.z[hunter.id] = 200;
      const det = evaluateHerbivoreDetection(sim.buffers, sim.pool, sim.clock, deer, hunter);
      if (det.detected) {
        upwindFleeDist = dist;
        break;
      }
    }

    // Identical stealth approach from DOWNWIND (+X side, moving toward -X)
    let downwindFleeDist = 0;
    for (let dist = 35; dist >= 1; dist -= 0.5) {
      sim.pool.x[hunter.id] = 200 + dist;
      sim.pool.z[hunter.id] = 200;
      const det = evaluateHerbivoreDetection(sim.buffers, sim.pool, sim.clock, deer, hunter);
      if (det.detected) {
        downwindFleeDist = dist;
        break;
      }
    }

    expect(upwindFleeDist).toBeGreaterThan(downwindFleeDist);
    expect(upwindFleeDist).toBeGreaterThanOrEqual(20);
    expect(downwindFleeDist).toBeLessThanOrEqual(5);
  });

  test("Invariant 17 (Squad Dispersion): active HuntSquad with 3+ hunters maintains angular variance around target XZ strictly above single-file pursuit thresholds", () => {
    const sim = new Simulation({ seed: 202, worldMode: "flat", flatFloorY: 16 });
    setWindDirection(sim.clock, 1, 0, 1.0);

    const mammoth = spawnActor(sim.pool, {
      name: "Mammoth",
      species: Species.Mammoth,
      faction: Faction.Fauna,
      x: 200,
      y: 16,
      z: 200,
    });

    // Start 4 hunters clustered together on one side (single-file initial bearing)
    const hunterIds: number[] = [];
    for (let i = 0; i < 4; i++) {
      const h = spawnActor(sim.pool, {
        name: `Hunter ${i}`,
        species: Species.Human,
        faction: Faction.Band,
        x: 186 - i * 1.5,
        y: 16,
        z: 200,
      });
      equipItem(h.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.FlintSpear, h.id, h.id));
      hunterIds.push(h.id);
    }

    const squad = createHuntSquad(sim.pool, sim.clock, mammoth.id, hunterIds);
    sim.huntSquads.push(squad);

    // Initial angular variance is near 0 (single-file)
    const initialVar = computeSquadAngularVariance(sim.pool, squad);
    expect(initialVar).toBeLessThan(0.05);

    // Step simulation so squad overtakes and fans out into Driver / Flanker / Engager ring positions
    sim.stepMany(160);
    const dispersedVar = computeSquadAngularVariance(sim.pool, squad);
    expect(dispersedVar).toBeGreaterThan(0.35);
  });

  test("Bleeding & blood-splatter decals deposit on top voxel faces while wounded prey flees", () => {
    const sim = new Simulation({ seed: 303, worldMode: "flat", flatFloorY: 16 });
    const deer = spawnActor(sim.pool, {
      name: "Doe",
      species: Species.Deer,
      faction: Faction.Fauna,
      x: 150,
      y: 16,
      z: 150,
    });
    const hunter = spawnActor(sim.pool, {
      name: "Spearman",
      species: Species.Human,
      faction: Faction.Band,
      x: 148,
      y: 16,
      z: 150,
    });
    equipItem(hunter.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.FlintSpear, hunter.id, hunter.id));

    const atk = executeAttack(sim.pool, hunter.id, deer.id);
    expect(atk.hit).toBe(true);
    expect(atk.bleedApplied).toBeGreaterThan(0);
    expect(deer.state).toBe(ActorState.Flee);

    sim.stepMany(25);
    expect(sim.overlays.bloodDecals.size).toBeGreaterThan(0);
  });
});
