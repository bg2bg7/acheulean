import { Species, type EntityPool } from "../entities/pool.ts";
import { hasLineOfSight } from "../physics/raycast.ts";
import type { WorldBuffers } from "../world/buffers.ts";
import { adjustAffinity, adjustFear, type SocialGraph } from "./graph.ts";
import { SalientEventKind, recordMemoryForObserver, type MemoryStore } from "./memory.ts";

/**
 * Atomic pre-linguistic communication tokens (gestures, vocalizations, posture shifts).
 * Composed into 2-3 token proto-utterances: [primary, subject?, qualifier?].
 * Hominids have no spoken grammar; these tokens carry diegetic visual/posture cues.
 */
export const enum CommToken {
  // Primary intent / vocalization / gesture tokens
  Alarm = 1,      // Sharp bark + pointing/crouching
  Rally = 2,      // Beckoning sweep + spear tap
  Share = 3,      // Open palms offering food/item
  Threaten = 4,   // Chest puff + weapon brandish + stare
  Appease = 5,    // Lowered shoulders, averted gaze, open hands
  Accuse = 6,     // Aggressive point + mimicry of taking/hiding
  Distress = 7,   // Whimper / clutching wound / calling kin
  Groom = 8,      // Affiliative touch / mutual care gesture
  FollowMe = 9,   // Chin/arm beckon toward direction

  // Subject / object referent tokens (non-linguistic pantomime / pointing)
  Predator = 20,
  Prey = 21,
  Meat = 22,
  Fire = 23,
  Raider = 24,
  Self = 25,

  // Directional / spatial qualifier tokens
  North = 40,
  South = 41,
  East = 42,
  West = 43,
  Here = 44,
}

export const enum VisualCueKind {
  None = 0,
  PointingAlarm = 1,
  BeckonRally = 2,
  OpenPalmOffer = 3,
  DominanceDisplay = 4,
  SubmissiveCrouch = 5,
  AccusatoryPoint = 6,
  DistressClutch = 7,
  AffiliativeGroom = 8,
}

export interface ProtoUtterance {
  readonly id: number;
  readonly speakerId: number;
  readonly tick: number;
  readonly expiresTick: number;
  /** Composable 1-3 token sequence, e.g. [Alarm, Predator, North] or [Accuse, Meat] */
  readonly tokens: readonly CommToken[];
  /** Optional referenced entity (e.g., accused thief, threatened rival, hunted prey) */
  readonly subjectEntityId: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly visualCue: VisualCueKind;
  readonly audibleRadius: number;
  readonly visualRadius: number;
  readonly perceivedBy: number[];
}

export interface CommunicationBus {
  activeUtterances: ProtoUtterance[];
  nextUtteranceId: number;
}

export function createCommunicationBus(): CommunicationBus {
  return {
    activeUtterances: [],
    nextUtteranceId: 1,
  };
}

function tokenToVisualCue(primary: CommToken): VisualCueKind {
  switch (primary) {
    case CommToken.Alarm: return VisualCueKind.PointingAlarm;
    case CommToken.Rally:
    case CommToken.FollowMe: return VisualCueKind.BeckonRally;
    case CommToken.Share: return VisualCueKind.OpenPalmOffer;
    case CommToken.Threaten: return VisualCueKind.DominanceDisplay;
    case CommToken.Appease: return VisualCueKind.SubmissiveCrouch;
    case CommToken.Accuse: return VisualCueKind.AccusatoryPoint;
    case CommToken.Distress: return VisualCueKind.DistressClutch;
    case CommToken.Groom: return VisualCueKind.AffiliativeGroom;
    default: return VisualCueKind.None;
  }
}

/**
 * Emits a 1-3 token proto-utterance into local space.
 * Only living humans within hearing radius or direct 3D DDA LOS perceive it.
 * Also updates the speaker's own outward social row (symmetric reciprocity!).
 */
export function emitProtoUtterance(
  bus: CommunicationBus,
  buffers: Readonly<WorldBuffers>,
  pool: Readonly<EntityPool>,
  graph: SocialGraph,
  memories: MemoryStore,
  speakerId: number,
  tokens: readonly CommToken[],
  tick: number,
  subjectEntityId = 0,
): ProtoUtterance | null {
  const speaker = pool.records.get(speakerId);
  if (!speaker || !speaker.alive || tokens.length === 0) return null;

  const clampedTokens = tokens.slice(0, 3);
  const primary = clampedTokens[0]!;
  const isLoud = primary === CommToken.Alarm || primary === CommToken.Rally || primary === CommToken.Distress;
  const audibleRadius = isLoud ? 28 : 10;
  const visualRadius = 22;

  const sx = pool.x[speakerId]!;
  const sy = pool.y[speakerId]!;
  const sz = pool.z[speakerId]!;

  const perceivedBy: number[] = [];

  for (const listener of pool.records.values()) {
    if (!listener.alive || listener.species !== Species.Human || listener.id === speakerId) continue;
    const lx = pool.x[listener.id]!;
    const ly = pool.y[listener.id]!;
    const lz = pool.z[listener.id]!;
    const dist = Math.hypot(lx - sx, ly - sy, lz - sz);

    const heard = dist <= audibleRadius;
    const seen = dist <= visualRadius && hasLineOfSight(buffers, lx, ly + 1.5, lz, sx, sy + 1.5, sz);
    if (!heard && !seen) continue;

    perceivedBy.push(listener.id);

    // Apply reciprocal social effects of the communicated gesture
    if (speaker.humanIndex >= 0 && listener.humanIndex >= 0) {
      applyCommunicationEffects(
        pool,
        graph,
        memories,
        speakerId,
        speaker.humanIndex,
        listener.id,
        listener.humanIndex,
        primary,
        subjectEntityId,
        tick,
      );
    }
  }

  // Symmetric outward attitude update on the speaker's own row toward the subject
  if (subjectEntityId > 0 && speaker.humanIndex >= 0) {
    const subject = pool.records.get(subjectEntityId);
    if (subject && subject.humanIndex >= 0 && subject.id !== speakerId) {
      if (primary === CommToken.Threaten || primary === CommToken.Accuse) {
        adjustAffinity(graph, speaker.humanIndex, subject.humanIndex, -10);
      } else if (primary === CommToken.Share || primary === CommToken.Groom || primary === CommToken.Appease) {
        adjustAffinity(graph, speaker.humanIndex, subject.humanIndex, 8);
      }
    }
  }

  const utterance: ProtoUtterance = {
    id: bus.nextUtteranceId++,
    speakerId,
    tick,
    expiresTick: tick + 40, // Visible/active for 2 seconds at 20 Hz
    tokens: clampedTokens,
    subjectEntityId,
    x: sx,
    y: sy,
    z: sz,
    visualCue: tokenToVisualCue(primary),
    audibleRadius,
    visualRadius,
    perceivedBy,
  };

  bus.activeUtterances.push(utterance);
  if (bus.activeUtterances.length > 64) {
    bus.activeUtterances.shift();
  }
  return utterance;
}

function applyCommunicationEffects(
  pool: Readonly<EntityPool>,
  graph: SocialGraph,
  memories: MemoryStore,
  speakerId: number,
  speakerIdx: number,
  listenerId: number,
  listenerIdx: number,
  primary: CommToken,
  subjectEntityId: number,
  tick: number,
): void {
  switch (primary) {
    case CommToken.Threaten:
      if (subjectEntityId === 0 || subjectEntityId === listenerId) {
        adjustAffinity(graph, listenerIdx, speakerIdx, -12);
        adjustFear(graph, listenerIdx, speakerIdx, 14);
      }
      break;
    case CommToken.Appease:
      if (subjectEntityId === 0 || subjectEntityId === listenerId) {
        adjustAffinity(graph, listenerIdx, speakerIdx, 6);
        adjustFear(graph, listenerIdx, speakerIdx, -8);
      }
      break;
    case CommToken.Groom:
      if (subjectEntityId === 0 || subjectEntityId === listenerId) {
        adjustAffinity(graph, listenerIdx, speakerIdx, 10);
      }
      break;
    case CommToken.Accuse:
      if (subjectEntityId > 0 && subjectEntityId !== listenerId) {
        // Secondhand accusation propagates as low-salience memory if listener trusts speaker
        recordMemoryForObserver(memories, graph, pool, listenerId, {
          kind: SalientEventKind.Theft,
          actorId: subjectEntityId,
          targetId: speakerId,
          tick,
          salience: 55,
          firsthand: false,
        });
      }
      break;
    default:
      break;
  }
}

export function pruneExpiredUtterances(bus: CommunicationBus, currentTick: number): void {
  bus.activeUtterances = bus.activeUtterances.filter((u) => u.expiresTick > currentTick);
}
