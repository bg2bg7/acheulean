import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { extractRenderSnapshot } from "../src/render/snapshot.ts";
import { fieldDressCarcass, performTwoHandCraft } from "../src/sim/items/crafting.ts";
import {
  createPhysicalInventory,
  equipItem,
  getEffectiveInsulation,
  getSprintSpeedMultiplier,
} from "../src/sim/items/inventory.ts";
import { EquipSlot, ItemIdAllocator, ItemTypeId } from "../src/sim/items/types.ts";
import { Simulation } from "../src/sim/simulation.ts";

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (full.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("Integration, Determinism & Architectural Split", () => {
  test("Seeded simulation determinism: identical seeds produce identical world & entity state after 100 ticks", () => {
    const simA = new Simulation({ seed: 9001, worldMode: "flat", flatFloorY: 16, populateBand: true });
    const simB = new Simulation({ seed: 9001, worldMode: "flat", flatFloorY: 16, populateBand: true });

    simA.stepMany(100);
    simB.stepMany(100);

    expect(simA.clock).toEqual(simB.clock);
    expect(simA.pool.x).toEqual(simB.pool.x);
    expect(simA.pool.y).toEqual(simB.pool.y);
    expect(simA.pool.z).toEqual(simB.pool.z);
    expect(simA.pool.calories).toEqual(simB.pool.calories);
  });

  test("Inventory tradeoffs: CarcassQuarter halves sprint speed & blocks 2H weapons; wet hides lose insulation", () => {
    const alloc = new ItemIdAllocator();
    const inv = createPhysicalInventory();

    const quarters = fieldDressCarcass(alloc, 1, 1, 5);
    expect(quarters.length).toBe(5);

    const equipQuarter = equipItem(inv, EquipSlot.Back, quarters[0]!);
    expect(equipQuarter.ok).toBe(true);
    expect(getSprintSpeedMultiplier(inv)).toBeCloseTo(0.5, 5);

    // 2H spear is blocked while hauling CarcassQuarter
    const spear = alloc.create(ItemTypeId.FlintSpear, 1, 1);
    const equipSpear = equipItem(inv, EquipSlot.MainHand, spear);
    expect(equipSpear.ok).toBe(false);

    // Dry vs wet hide insulation
    const tunic = alloc.create(ItemTypeId.FurTunic, 1, 1, 255, 0);
    equipItem(inv, EquipSlot.Torso, tunic);
    const dryIns = getEffectiveInsulation(inv);
    tunic.wetness = 255;
    const wetIns = getEffectiveInsulation(inv);
    expect(dryIns).toBeGreaterThan(wetIns * 4);

    // Physical two-hand knapping (no abstract crafting menu)
    const craftInv = createPhysicalInventory();
    equipItem(craftInv, EquipSlot.MainHand, alloc.create(ItemTypeId.Hammerstone, 1, 1));
    equipItem(craftInv, EquipSlot.OffHand, alloc.create(ItemTypeId.FlintCore, 1, 1));
    const knap = performTwoHandCraft(alloc, craftInv, 1);
    expect(knap.ok).toBe(true);
    expect(knap.primaryResult?.typeId).toBe(ItemTypeId.AcheuleanBiface);
    expect(knap.byproduct?.typeId).toBe(ItemTypeId.FlintFlake);
  });

  test("RenderSnapshot extracts read-only rigs & meshes without mutating simulation tick", () => {
    const sim = new Simulation({ seed: 123, worldMode: "flat", flatFloorY: 16, populateBand: true });
    sim.stepMany(10);
    const tickBefore = sim.clock.tick;
    const snap = extractRenderSnapshot(sim);
    expect(sim.clock.tick).toBe(tickBefore);
    expect(snap.rigs.length).toBe(sim.pool.records.size);
    expect(snap.playerEntityId).toBe(sim.pool.playerEntityId);
  });

  test("Hard Architectural Split: src/sim/ has zero graphics or renderer imports", () => {
    const simDir = join(import.meta.dir, "..", "src", "sim");
    const files = collectTsFiles(simDir);
    expect(files.length).toBeGreaterThan(10);

    const forbidden = [/from\s+["'].*render/i, /webgpu/i, /sdl3/i, /webgl/i, /canvas/i, /document\./];
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      for (const pattern of forbidden) {
        expect(pattern.test(content)).toBe(false);
      }
    }
  });
});
