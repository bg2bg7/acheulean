import { describe, expect, test } from "bun:test";
import {
  ActorState,
  EquipSlot,
  Faction,
  ItemTypeId,
  LifeStage,
  Simulation,
  Species,
  adjustAffinity,
  equipItem,
  executeAttack,
  getAffinity,
  spawnActor,
  tendInjuredActor,
} from "../src/index.ts";

describe("Active Camp Defense, Wildlife Retaliation & Social-Feeling Injury Care", () => {
  test("Wildlife fights back: wounded Mammoth charges & gores attacker; attacked Wolf retaliates until critically wounded", () => {
    const sim = new Simulation({ worldMode: "flat", seed: 501, populateBand: false, enableAutonomousSurvival: false });

    const hunter = spawnActor(sim.pool, {
      name: "Hunter",
      species: Species.Human,
      faction: Faction.Band,
      x: 30,
      y: 17,
      z: 30,
      playerId: "local",
    });
    equipItem(hunter.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.FlintSpear, hunter.id, hunter.id));

    const mammoth = spawnActor(sim.pool, {
      name: "Steppe Mammoth",
      species: Species.Mammoth,
      faction: Faction.Fauna,
      x: 32.5,
      y: 17,
      z: 30,
    });

    // Hunter strikes Mammoth -> Mammoth enters Combat targeting hunter and gores back
    const strike = executeAttack(sim.pool, hunter.id, mammoth.id);
    expect(strike.hit).toBe(true);
    expect(mammoth.state).toBe(ActorState.Combat);
    expect(mammoth.targetEntityId).toBe(hunter.id);

    const hpBefore = sim.pool.health[hunter.id]!;
    sim.stepMany(30);
    expect(sim.pool.health[hunter.id]!).toBeLessThan(hpBefore - 15);
    expect(sim.pool.bleedRate[hunter.id]!).toBeGreaterThan(0);

    // Wolf retaliates when attacked, then flees once critically wounded (< 25% HP)
    const wolf = spawnActor(sim.pool, {
      name: "Wolf",
      species: Species.Wolf,
      faction: Faction.Fauna,
      x: 60,
      y: 17,
      z: 60,
    });
    const scout = spawnActor(sim.pool, {
      name: "Scout",
      species: Species.Human,
      faction: Faction.Band,
      x: 62,
      y: 17,
      z: 60,
      playerId: "p2",
    });
    equipItem(scout.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.WoodenSpear, scout.id, scout.id));

    executeAttack(sim.pool, scout.id, wolf.id);
    expect(wolf.state).toBe(ActorState.Combat);
    expect(wolf.targetEntityId).toBe(scout.id);

    // Drop wolf below 25% HP -> next hit forces Flee
    sim.pool.health[wolf.id] = 20;
    scout.attackCooldown = 0;
    executeAttack(sim.pool, scout.id, wolf.id);
    expect(wolf.state).toBe(ActorState.Flee);
  });

  test("Active camp defense: armed adult Band members converge on approaching Wolf and repel it while Children flee", () => {
    const sim = new Simulation({ worldMode: "flat", seed: 502, populateBand: false });
    const cx = sim.campCenter.x;
    const cy = sim.campCenter.y;
    const cz = sim.campCenter.z;

    const defenders = [];
    for (let i = 0; i < 3; i++) {
      const d = spawnActor(sim.pool, {
        name: `Defender_${i + 1}`,
        species: Species.Human,
        faction: Faction.Band,
        lifeStage: LifeStage.Adult,
        x: cx + i * 1.5,
        y: cy,
        z: cz,
        personality: { generosity: 60, boldness: 70, sociability: 60 },
      });
      equipItem(d.inventory, EquipSlot.MainHand, sim.items.create(ItemTypeId.FlintSpear, d.id, d.id));
      defenders.push(d);
    }

    const child = spawnActor(sim.pool, {
      name: "Child_1",
      species: Species.Human,
      faction: Faction.Band,
      lifeStage: LifeStage.Child,
      x: cx + 6,
      y: cy,
      z: cz,
    });

    const wolf = spawnActor(sim.pool, {
      name: "Camp Wolf",
      species: Species.Wolf,
      faction: Faction.Fauna,
      x: cx + 10,
      y: cy,
      z: cz,
    });

    const affBefore = getAffinity(sim.social, defenders[0]!.humanIndex, defenders[1]!.humanIndex);
    sim.stepMany(80);

    // Defenders engaged and repelled/killed the wolf, earning cooperative defense bonding
    expect(sim.metrics.defensesEngaged).toBeGreaterThanOrEqual(1);
    expect(!wolf.alive || wolf.state === ActorState.Flee).toBe(true);
    expect(getAffinity(sim.social, defenders[0]!.humanIndex, defenders[1]!.humanIndex)).toBeGreaterThan(affBefore);
    // Child stayed alive by fleeing rather than charging the wolf
    expect(child.alive).toBe(true);
  });

  test("Injury care is strictly gated by social feeling: warm bandmates tend wounds while despised rivals are left to bleed", () => {
    const sim = new Simulation({ worldMode: "flat", seed: 503, populateBand: false });
    const cx = sim.campCenter.x;
    const cy = sim.campCenter.y;
    const cz = sim.campCenter.z;

    const caregiver = spawnActor(sim.pool, {
      name: "Healer",
      species: Species.Human,
      faction: Faction.Band,
      x: cx,
      y: cy,
      z: cz,
    });
    const hatedRival = spawnActor(sim.pool, {
      name: "Thief",
      species: Species.Human,
      faction: Faction.Band,
      x: cx + 2,
      y: cy,
      z: cz,
    });
    const lovedFriend = spawnActor(sim.pool, {
      name: "Friend",
      species: Species.Human,
      faction: Faction.Band,
      x: cx - 2,
      y: cy,
      z: cz,
    });

    // Make rival despised (-45) and friend warmly regarded (+35)
    adjustAffinity(sim.social, caregiver.humanIndex, hatedRival.humanIndex, -45);
    adjustAffinity(sim.social, caregiver.humanIndex, lovedFriend.humanIndex, 35);

    // Injure both with active bleeding
    sim.pool.health[hatedRival.id] = 60;
    sim.pool.bleedRate[hatedRival.id] = 1.2;
    sim.pool.health[lovedFriend.id] = 60;
    sim.pool.bleedRate[lovedFriend.id] = 1.2;

    // Direct AI-gated check refuses despised rival
    const refused = tendInjuredActor(sim.pool, sim.social, caregiver.id, hatedRival.id, false);
    expect(refused.tended).toBe(false);
    expect(refused.refusedReason).toBe("cold_social_feeling");

    // Autonomous simulation steps: caregiver tends Friend, ignores hated Rival
    sim.stepMany(40);
    expect(sim.metrics.woundsTended).toBeGreaterThanOrEqual(1);
    expect(sim.pool.bleedRate[lovedFriend.id]!).toBeLessThan(0.5);
    expect(sim.pool.bleedRate[hatedRival.id]!).toBeGreaterThan(1.0);
    expect(getAffinity(sim.social, lovedFriend.humanIndex, caregiver.humanIndex)).toBeGreaterThan(0);

    // Player `tend_wounds` command can still directly tend any injured actor
    const player = spawnActor(sim.pool, {
      name: "Player",
      species: Species.Human,
      faction: Faction.Band,
      x: cx + 2.5,
      y: cy,
      z: cz,
      playerId: "local",
    });
    const bleedBeforePlayerCare = sim.pool.bleedRate[hatedRival.id]!;
    sim.submitPlayerAction({ type: "tend_wounds", patientEntityId: hatedRival.id });
    sim.step();
    expect(sim.pool.bleedRate[hatedRival.id]!).toBeLessThan(bleedBeforePlayerCare);
    expect(player.alive).toBe(true);
  });
});
