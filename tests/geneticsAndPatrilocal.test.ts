import { describe, expect, test } from "bun:test";
import {
  BRIDE_SERVICE_THRESHOLD,
  Faction,
  LifeStage,
  MAX_HUMANS,
  SeededPRNG,
  Sex,
  Simulation,
  Species,
  clearHumanSlot,
  computeInbreedingLoad,
  computeLifeStage,
  createOutbredGenome,
  dispatchMaleMateSeeker,
  expressPhenotype,
  getAffinity,
  getExternalTribe,
  getKinship,
  getSeasonTicks,
  pairMates,
  recombineGenomes,
  recordSuitorBrideService,
  releaseActorSlot,
  adjustAffinity,
  spawnActor,
  spawnForeignSuitor,
  stepAgingAndReproduction,
  stepPatrilocalExogamy,
} from "../src/index.ts";

describe("Genetics, 64-Slot Recycling, Life Stages & Patrilocal Exogamy", () => {
  test("64-slot recycling handles >80 sequential tribe humans while preserving permanent genealogy", () => {
    const sim = new Simulation({ worldMode: "flat", seed: 101, populateBand: false });
    const spawnedLineages: number[] = [];

    // Spawn and recycle 90 humans in waves of 10 (exceeding MAX_HUMANS = 64)
    for (let wave = 0; wave < 9; wave++) {
      const waveIds: number[] = [];
      for (let i = 0; i < 10; i++) {
        const actor = spawnActor(sim.pool, {
          name: `Gen_${wave}_${i}`,
          species: Species.Human,
          faction: Faction.Band,
          x: 20 + i,
          y: 17,
          z: 20,
          genome: createOutbredGenome(sim.prng, wave * 10 + i),
        });
        expect(actor.humanIndex).toBeGreaterThanOrEqual(0);
        expect(actor.humanIndex).toBeLessThan(MAX_HUMANS);
        waveIds.push(actor.id);
        spawnedLineages.push(actor.lineageId);
      }

      // Stamp non-zero affinity between first two in wave
      const a0 = sim.pool.records.get(waveIds[0]!)!;
      const a1 = sim.pool.records.get(waveIds[1]!)!;
      adjustAffinity(sim.social, a0.humanIndex, a1.humanIndex, 77);
      expect(getAffinity(sim.social, a0.humanIndex, a1.humanIndex)).toBe(77);

      // Release all 10 slots back to the free-list
      const releasedSlot = a0.humanIndex;
      for (const id of waveIds) {
        releaseActorSlot(sim.pool, id, wave * 100, (slot) => clearHumanSlot(sim.social, slot));
      }

      // Recycled slot's SocialGraph row & column must be zeroed
      expect(getAffinity(sim.social, releasedSlot, a1.humanIndex)).toBe(0);
      expect(getAffinity(sim.social, a1.humanIndex, releasedSlot)).toBe(0);
    }

    // All 90 permanent lineageIds are preserved in genealogy despite fixed 64-slot SocialGraph
    expect(sim.pool.genealogy.size).toBe(90);
    expect(sim.pool.nextHumanIndex).toBeLessThanOrEqual(MAX_HUMANS);
    expect(spawnedLineages.length).toBe(90);
  });

  test("16-locus diploid recombination shows higher inbreeding load for close-kin vs outbred foreign crosses", () => {
    const prng = new SeededPRNG(4242);
    const founderA = createOutbredGenome(prng, 1);
    const founderB = createOutbredGenome(prng, 2);
    const foreignMate = createOutbredGenome(prng, 99);

    // Create two siblings from founderA x founderB
    const sib1 = recombineGenomes(founderA, founderB, prng);
    const sib2 = recombineGenomes(founderA, founderB, prng);

    // Average inbreeding load across 40 offspring of sibling-cross vs outbred-foreign cross
    let inbredSum = 0;
    let outbredSum = 0;
    const samples = 40;
    for (let i = 0; i < samples; i++) {
      // Self/repeated-inbred line vs outbred foreign mate
      const inbredChild = recombineGenomes(sib1, sib1, prng);
      const outbredChild = recombineGenomes(sib1, foreignMate, prng);
      inbredSum += computeInbreedingLoad(inbredChild);
      outbredSum += computeInbreedingLoad(outbredChild);
    }

    const avgInbred = inbredSum / samples;
    const avgOutbred = outbredSum / samples;
    expect(avgInbred).toBeGreaterThan(avgOutbred + 0.25);

    // Phenotype expression maps inbreeding depression onto cold resilience & peak stamina
    const extremeInbred = new Uint8Array(32).fill(128);
    const extremeOutbred = createOutbredGenome(prng, 7);
    const pInbred = expressPhenotype(extremeInbred);
    const pOutbred = expressPhenotype(extremeOutbred);
    expect(pInbred.inbreedingLoad).toBe(1);
    expect(pOutbred.inbreedingLoad).toBeLessThan(0.25);
    expect(pInbred.coldResilienceC).toBeLessThan(pOutbred.coldResilienceC + 1.5);
    expect(pInbred.peakStaminaMult).toBeLessThan(1.0);
  });

  test("Life-stage progression (Infant -> Child -> Adult -> Elder) and metabolic fertility gating", () => {
    const sim = new Simulation({
      worldMode: "flat",
      seed: 202,
      populateBand: false,
      ticksPerDay: 200,
      daysPerSeason: 1,
    });
    const seasonTicks = getSeasonTicks(sim.clock); // 200 ticks/season

    // 1. Verify life-stage thresholds
    expect(computeLifeStage(0, seasonTicks)).toBe(LifeStage.Infant);
    expect(computeLifeStage(seasonTicks, seasonTicks)).toBe(LifeStage.Child);
    expect(computeLifeStage(seasonTicks * 3, seasonTicks)).toBe(LifeStage.Adult);
    expect(computeLifeStage(seasonTicks * 11, seasonTicks)).toBe(LifeStage.Elder);

    // 2. Spawn paired adults: one fat-depleted female, one well-fed female
    const father = spawnActor(sim.pool, {
      name: "Father",
      species: Species.Human,
      faction: Faction.Band,
      sex: Sex.Male,
      lifeStage: LifeStage.Adult,
      ageTicks: seasonTicks * 4,
      x: 20,
      y: 17,
      z: 20,
      genome: createOutbredGenome(sim.prng, 11),
    });

    const starvingMother = spawnActor(sim.pool, {
      name: "StarvingMother",
      species: Species.Human,
      faction: Faction.Band,
      sex: Sex.Female,
      lifeStage: LifeStage.Adult,
      ageTicks: seasonTicks * 4,
      x: 21,
      y: 17,
      z: 20,
      genome: createOutbredGenome(sim.prng, 22),
    });
    starvingMother.nutrition.fatReserves = 400; // Below 950 amenorrhea threshold
    starvingMother.nutrition.lipidPool = 100;
    pairMates(father, starvingMother);

    // Run 300 1 Hz reproduction steps — starving mother must NOT conceive
    for (let i = 0; i < 300; i++) {
      stepAgingAndReproduction(sim.pool, sim.clock, sim.social, sim.prng);
    }
    expect(starvingMother.gestationTicks).toBe(0);

    // Now restore fat reserves & lipid pool — mother conceives and births a kin-linked Infant
    starvingMother.nutrition.fatReserves = 2200;
    starvingMother.nutrition.lipidPool = 700;
    let totalConceptions = 0;
    let totalBirths = 0;
    for (let i = 0; i < 400 && totalBirths === 0; i++) {
      const res = stepAgingAndReproduction(sim.pool, sim.clock, sim.social, sim.prng);
      totalConceptions += res.conceptions;
      totalBirths += res.births;
    }

    expect(totalConceptions).toBeGreaterThanOrEqual(1);
    expect(totalBirths).toBe(1);

    const infants = Array.from(sim.pool.records.values()).filter((a) => a.lifeStage === LifeStage.Infant);
    expect(infants.length).toBe(1);
    const baby = infants[0]!;
    expect(getKinship(sim.social, starvingMother.humanIndex, baby.humanIndex)).toBe(100);
    expect(getKinship(sim.social, father.humanIndex, baby.humanIndex)).toBe(100);
  });

  test("Patrilocal exogamy: outbound male returns with outbred wife, inbound suitor performs bride-service, and expulsion sours tribe", () => {
    const sim = new Simulation({
      worldMode: "flat",
      seed: 303,
      populateBand: false,
      ticksPerDay: 100,
      daysPerSeason: 1,
    });
    const seasonTicks = getSeasonTicks(sim.clock);

    // Spawn player + unmarried adult male + unmarried adult female
    const player = spawnActor(sim.pool, {
      name: "Chief",
      species: Species.Human,
      faction: Faction.Band,
      sex: Sex.Male,
      lifeStage: LifeStage.Adult,
      ageTicks: seasonTicks * 4,
      x: 20,
      y: 17,
      z: 20,
      playerId: "local",
      genome: createOutbredGenome(sim.prng, 1),
    });
    const bachelor = spawnActor(sim.pool, {
      name: "Ronan",
      species: Species.Human,
      faction: Faction.Band,
      sex: Sex.Male,
      lifeStage: LifeStage.Adult,
      ageTicks: seasonTicks * 4,
      x: 22,
      y: 17,
      z: 20,
      genome: createOutbredGenome(sim.prng, 2),
    });
    const woman = spawnActor(sim.pool, {
      name: "Mila",
      species: Species.Human,
      faction: Faction.Band,
      sex: Sex.Female,
      lifeStage: LifeStage.Adult,
      ageTicks: seasonTicks * 4,
      x: 24,
      y: 17,
      z: 20,
      genome: createOutbredGenome(sim.prng, 3),
    });

    // 1. Outbound male mate-seeking expedition to friendly Riverfolk (id=1)
    const exp = dispatchMaleMateSeeker(sim.pool, sim.social, sim.tribes, bachelor.id, 1, sim.clock, sim.prng);
    expect(exp).not.toBeNull();
    expect(sim.pool.records.has(bachelor.id)).toBe(false); // Slot released while off-map

    // Advance clock to returnTick and step exogamy
    sim.clock.tick = exp!.returnTick + 1;
    const riverfolk = getExternalTribe(sim.tribes, 1)!;
    riverfolk.disposition = 80; // High disposition guarantees successful foreign bride
    const ret = stepPatrilocalExogamy(
      sim.pool,
      sim.social,
      sim.tribes,
      sim.clock,
      sim.prng,
      sim.campCenter,
      sim.northCorridor,
    );
    expect(ret.returns).toBe(1);
    expect(sim.tribes.exogamyMarriagesIn).toBe(1);

    const returnedRonan = Array.from(sim.pool.records.values()).find((a) => a.name === "Ronan");
    expect(returnedRonan).toBeDefined();
    expect(returnedRonan!.mateLineageId).toBeGreaterThan(0);

    // 2. Inbound foreign male suitor from Ridgeclan (id=2) consumes ZERO internal SocialGraph slots
    const ridgeclan = getExternalTribe(sim.tribes, 2)!;
    const dispBefore = ridgeclan.disposition;
    const suitor = spawnForeignSuitor(sim.pool, sim.tribes, 2, sim.campCenter, sim.prng, sim.clock.tick);
    expect(suitor).not.toBeNull();
    expect(suitor!.faction).toBe(Faction.Suitor);
    expect(suitor!.humanIndex).toBe(-1); // Zero internal SocialGraph slot overhead

    // Credit bride-service labor past threshold -> Mila departs with him, freeing her slot & boosting Ridgeclan disposition
    const marriageOut = recordSuitorBrideService(
      sim.pool,
      sim.social,
      sim.tribes,
      suitor!.id,
      BRIDE_SERVICE_THRESHOLD,
      sim.clock.tick,
    );
    expect(marriageOut).not.toBeNull();
    expect(marriageOut!.departedWomanName).toBe("Mila");
    expect(sim.pool.records.has(woman.id)).toBe(false); // Slot freed
    expect(sim.pool.records.has(suitor!.id)).toBe(false);
    expect(ridgeclan.disposition).toBeGreaterThan(dispBefore);
    expect(sim.tribes.exogamyDeparturesOut).toBe(1);

    // 3. Expelling a suitor via player command sours tribe disposition
    const suitor2 = spawnForeignSuitor(sim.pool, sim.tribes, 3, sim.campCenter, sim.prng, sim.clock.tick)!;
    const northsteppe = getExternalTribe(sim.tribes, 3)!;
    const nsBefore = northsteppe.disposition;
    sim.submitPlayerAction({ type: "expel_suitor", suitorEntityId: suitor2.id });
    sim.step();
    expect(sim.pool.records.has(suitor2.id)).toBe(false);
    expect(northsteppe.disposition).toBe(nsBefore - 25);
    expect(sim.tribes.suitorsExpelled).toBe(1);
    expect(player.alive).toBe(true);
  });
});
