import { Species, type ActorRecord, type EntityPool } from "../entities/pool.ts";
import { hasLineOfSight } from "../physics/raycast.ts";
import type { WorldBuffers } from "../world/buffers.ts";
import { getAffinity, getFear, getKinship, type SocialGraph } from "./graph.ts";

/**
 * Diegetic observable behavioral/posture/gaze cues — no raw numbers exposed to players.
 */
export const enum PerceivedEmotionCue {
  Unknown = 0,       // Out of LOS or too far to read
  NeutralMasked = 1, // Calm / unreadable poker face (either truly neutral or high composure)
  Warm = 2,          // Relaxed posture, soft gaze, open shoulders
  Guarded = 3,       // Tense jaw, side-glances, slight distance
  Hostile = 4,       // Hard stare, tight grip, squared shoulders
  Fearful = 5,       // Flinching, averted eyes, hunched posture
  GuiltyEvasive = 6, // Restless hands, avoiding gaze near caches/peers
}

export interface EmotionReading {
  readonly observerId: number;
  readonly subjectId: number;
  readonly cue: PerceivedEmotionCue;
  /** True if the subject tried to mask a strong negative/guilty emotion and succeeded. */
  readonly masked: boolean;
  /** True if acute stress or high observer perceptiveness caused a micro-expression tell. */
  readonly microExpressionTell: boolean;
  /** Confidence in [0, 1] based on proximity and perceptiveness. */
  readonly confidence: number;
}

/**
 * Evaluates how `observer` reads `subject`'s feelings toward `observer`.
 * - Most humans have low composure and leak their true feelings readily.
 * - Rare high-composure humans can mask hostility/guilt as NeutralMasked or Warm,
 *   unless pierced by observer perceptiveness + familiarity or acute stress tells.
 */
export function readActorEmotion(
  buffers: Readonly<WorldBuffers>,
  pool: Readonly<EntityPool>,
  graph: Readonly<SocialGraph>,
  observerId: number,
  subjectId: number,
  currentTick: number,
): EmotionReading {
  const observer = pool.records.get(observerId);
  const subject = pool.records.get(subjectId);
  if (
    !observer || !subject ||
    !observer.alive || !subject.alive ||
    observer.species !== Species.Human || subject.species !== Species.Human ||
    observer.id === subject.id
  ) {
    return {
      observerId,
      subjectId,
      cue: PerceivedEmotionCue.Unknown,
      masked: false,
      microExpressionTell: false,
      confidence: 0,
    };
  }

  const ox = pool.x[observerId]!;
  const oy = pool.y[observerId]! + 1.5;
  const oz = pool.z[observerId]!;
  const sx = pool.x[subjectId]!;
  const sy = pool.y[subjectId]! + 1.5;
  const sz = pool.z[subjectId]!;
  const dist = Math.hypot(sx - ox, sy - oy, sz - oz);

  if (dist > 16 || !hasLineOfSight(buffers, ox, oy, oz, sx, sy, sz)) {
    return {
      observerId,
      subjectId,
      cue: PerceivedEmotionCue.Unknown,
      masked: false,
      microExpressionTell: false,
      confidence: 0,
    };
  }

  // Subject's true internal attitude toward observer
  const affinity = getAffinity(graph, subject.humanIndex, observer.humanIndex);
  const fear = getFear(graph, subject.humanIndex, observer.humanIndex);
  const kinship = getKinship(graph, subject.humanIndex, observer.humanIndex);
  const recentlyGuilty = subject.recentGuiltTick > 0 && (currentTick - subject.recentGuiltTick) < 1200;

  // Determine true underlying emotional cue
  let trueCue = PerceivedEmotionCue.NeutralMasked;
  if (fear >= 30) {
    trueCue = PerceivedEmotionCue.Fearful;
  } else if (recentlyGuilty && affinity < 20) {
    trueCue = PerceivedEmotionCue.GuiltyEvasive;
  } else if (affinity <= -25) {
    trueCue = PerceivedEmotionCue.Hostile;
  } else if (affinity <= -8) {
    trueCue = PerceivedEmotionCue.Guarded;
  } else if (affinity >= 20 || kinship >= 60) {
    trueCue = PerceivedEmotionCue.Warm;
  }

  // Acute stress (bleeding, low health, guilt stress) undermines composure
  const acuteStress = Math.min(
    100,
    subject.stress + pool.bleedRate[subjectId]! * 20 + (recentlyGuilty ? 15 : 0),
  );
  const effectiveComposure = Math.max(0, subject.composure - acuteStress * 0.55);

  // Observer's ability to read subtle cues (closer = much easier to read)
  const proximityBonus = Math.max(0, (12 - dist) * 2.5);
  const familiarityBonus = kinship > 0 ? 15 : 0;
  const readPower = observer.perceptiveness + proximityBonus + familiarityBonus;

  const isConcealableNegative =
    trueCue === PerceivedEmotionCue.Hostile ||
    trueCue === PerceivedEmotionCue.Guarded ||
    trueCue === PerceivedEmotionCue.GuiltyEvasive ||
    trueCue === PerceivedEmotionCue.Fearful;

  if (isConcealableNegative && effectiveComposure > readPower) {
    // High-composure poker face succeeds!
    return {
      observerId,
      subjectId,
      cue: PerceivedEmotionCue.NeutralMasked,
      masked: true,
      microExpressionTell: false,
      confidence: Math.max(0.15, Math.min(0.6, readPower / 120)),
    };
  }

  const microTell = isConcealableNegative && subject.composure >= 60 && effectiveComposure <= readPower;

  return {
    observerId,
    subjectId,
    cue: trueCue,
    masked: false,
    microExpressionTell: microTell,
    confidence: Math.max(0.25, Math.min(1.0, (readPower - effectiveComposure + 50) / 100)),
  };
}

/** Collects emotion readings for all visible nearby humans from `observerId`'s perspective. */
export function readNearbyEmotions(
  buffers: Readonly<WorldBuffers>,
  pool: Readonly<EntityPool>,
  graph: Readonly<SocialGraph>,
  observerId: number,
  currentTick: number,
): EmotionReading[] {
  const out: EmotionReading[] = [];
  for (const actor of pool.records.values()) {
    if (!actor.alive || actor.species !== Species.Human || actor.id === observerId) continue;
    const reading = readActorEmotion(buffers, pool, graph, observerId, actor.id, currentTick);
    if (reading.cue !== PerceivedEmotionCue.Unknown) {
      out.push(reading);
    }
  }
  return out;
}

/** Deterministic skewed composure roll: most humans are poor at hiding feelings (10..40), rare outliers reach 75..95. */
export function rollHumanComposure(u01: number): number {
  if (u01 > 0.88) {
    // Rare poker-face outlier (~12% of population)
    return Math.round(75 + ((u01 - 0.88) / 0.12) * 20);
  }
  return Math.round(10 + (u01 / 0.88) * 35);
}

export function getActorComposure(actor: Readonly<ActorRecord>): number {
  return actor.composure;
}
