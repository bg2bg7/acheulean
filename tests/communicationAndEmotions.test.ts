import { describe, expect, test } from "bun:test";
import { extractRenderSnapshot } from "../src/render/snapshot.ts";
import { Faction, Species, spawnActor } from "../src/sim/entities/pool.ts";
import { Simulation } from "../src/sim/simulation.ts";
import { CommToken, VisualCueKind } from "../src/sim/social/communication.ts";
import { PerceivedEmotionCue, readActorEmotion } from "../src/sim/social/emotions.ts";
import { adjustAffinity, getAffinity } from "../src/sim/social/graph.ts";

describe("Pre-Linguistic Communication, Emotional Concealment & Multiplayer Reciprocity", () => {
  test("Composable 2-3 token proto-utterances propagate locally, surface in RenderSnapshot, and update symmetric outward player relations", () => {
    const sim = new Simulation({ seed: 601, worldMode: "flat", flatFloorY: 16 });

    const p1 = spawnActor(sim.pool, {
      name: "PlayerOne",
      species: Species.Human,
      faction: Faction.Band,
      x: 100,
      y: 16,
      z: 100,
      playerId: "p1",
    });
    const p2 = spawnActor(sim.pool, {
      name: "PlayerTwo",
      species: Species.Human,
      faction: Faction.Band,
      x: 104,
      y: 16,
      z: 100,
      playerId: "p2",
    });
    const distant = spawnActor(sim.pool, {
      name: "DistantPeer",
      species: Species.Human,
      faction: Faction.Band,
      x: 180,
      y: 16,
      z: 100,
    });

    // Player 1 threatens Player 2 via pre-linguistic token utterance
    sim.submitAction("p1", {
      type: "communicate",
      tokens: [CommToken.Threaten, CommToken.Self],
      subjectEntityId: p2.id,
    });
    sim.step();

    // Symmetric reciprocity: BOTH p1->p2 (outward) and p2->p1 (inward) affinity drop
    expect(getAffinity(sim.social, p1.humanIndex, p2.humanIndex)).toBeLessThan(0);
    expect(getAffinity(sim.social, p2.humanIndex, p1.humanIndex)).toBeLessThan(0);

    // P2 sees the dominance display in their RenderSnapshot; distant peer does not
    const snapP2 = extractRenderSnapshot(sim, "p2");
    expect(snapP2.activeUtterances.length).toBe(1);
    expect(snapP2.activeUtterances[0]!.visualCue).toBe(VisualCueKind.DominanceDisplay);
    expect(snapP2.activeUtterances[0]!.perceivedBy).toContain(p2.id);
    expect(snapP2.activeUtterances[0]!.perceivedBy).not.toContain(distant.id);
  });

  test("Emotional concealment: low-composure humans leak hostility, high-composure poker face masks it until acute stress causes micro-expression tells", () => {
    const sim = new Simulation({ seed: 602, worldMode: "flat", flatFloorY: 16 });

    const observer = spawnActor(sim.pool, {
      name: "Observer",
      species: Species.Human,
      faction: Faction.Band,
      x: 100,
      y: 16,
      z: 100,
      playerId: "local",
      perceptiveness: 45,
    });
    const leakyRival = spawnActor(sim.pool, {
      name: "LeakyRival",
      species: Species.Human,
      faction: Faction.Band,
      x: 105,
      y: 16,
      z: 100,
      composure: 20, // Typical human: bad at hiding feelings
    });
    const pokerFace = spawnActor(sim.pool, {
      name: "PokerFace",
      species: Species.Human,
      faction: Faction.Band,
      x: 105,
      y: 16,
      z: 102,
      composure: 90, // Rare high-composure outlier
    });

    adjustAffinity(sim.social, leakyRival.humanIndex, observer.humanIndex, -50);
    adjustAffinity(sim.social, pokerFace.humanIndex, observer.humanIndex, -50);

    // Low-composure rival visibly leaks Hostile
    const readLeaky = readActorEmotion(sim.buffers, sim.pool, sim.social, observer.id, leakyRival.id, sim.clock.tick);
    expect(readLeaky.cue).toBe(PerceivedEmotionCue.Hostile);
    expect(readLeaky.masked).toBe(false);

    // High-composure rival successfully masks hostility as NeutralMasked
    const readMasked = readActorEmotion(sim.buffers, sim.pool, sim.social, observer.id, pokerFace.id, sim.clock.tick);
    expect(readMasked.cue).toBe(PerceivedEmotionCue.NeutralMasked);
    expect(readMasked.masked).toBe(true);

    // Under acute stress (wounded / bleeding / high stress), micro-expression tell breaks through!
    pokerFace.stress = 70;
    const readTell = readActorEmotion(sim.buffers, sim.pool, sim.social, observer.id, pokerFace.id, sim.clock.tick);
    expect(readTell.cue).toBe(PerceivedEmotionCue.Hostile);
    expect(readTell.masked).toBe(false);
    expect(readTell.microExpressionTell).toBe(true);
  });
});
