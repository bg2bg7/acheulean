import { MAX_HUMANS } from "../entities/pool.ts";

/**
 * Flat Int8Array pairwise social matrices for up to 64 humans.
 * Total memory: 4 * (64 * 64) = 16,384 bytes (16 KB, well under 32 KB budget).
 * Values are clamped to [-100, 100].
 */
export interface SocialGraph {
  readonly capacity: number;
  affinity: Int8Array; // (observer, subject)
  fear: Int8Array;     // (observer, subject)
  debt: Int8Array;     // (observer, subject) positive = observer owes subject
  kinship: Int8Array;  // (observer, subject) 100 = parent/child, 60 = sibling/grandchild
}

export function createSocialGraph(capacity = MAX_HUMANS): SocialGraph {
  const size = capacity * capacity;
  return {
    capacity,
    affinity: new Int8Array(size),
    fear: new Int8Array(size),
    debt: new Int8Array(size),
    kinship: new Int8Array(size),
  };
}

function pairIdx(graph: Readonly<SocialGraph>, obsIdx: number, subjIdx: number): number {
  return obsIdx * graph.capacity + subjIdx;
}

function clampI8(v: number): number {
  return v < -100 ? -100 : v > 100 ? 100 : Math.round(v);
}

export function getAffinity(graph: Readonly<SocialGraph>, obsIdx: number, subjIdx: number): number {
  if (obsIdx < 0 || subjIdx < 0 || obsIdx >= graph.capacity || subjIdx >= graph.capacity) return 0;
  return graph.affinity[pairIdx(graph, obsIdx, subjIdx)]!;
}

export function adjustAffinity(graph: SocialGraph, obsIdx: number, subjIdx: number, delta: number): void {
  if (obsIdx < 0 || subjIdx < 0 || obsIdx === subjIdx) return;
  const idx = pairIdx(graph, obsIdx, subjIdx);
  graph.affinity[idx] = clampI8(graph.affinity[idx]! + delta);
}

export function getFear(graph: Readonly<SocialGraph>, obsIdx: number, subjIdx: number): number {
  if (obsIdx < 0 || subjIdx < 0) return 0;
  return graph.fear[pairIdx(graph, obsIdx, subjIdx)]!;
}

export function adjustFear(graph: SocialGraph, obsIdx: number, subjIdx: number, delta: number): void {
  if (obsIdx < 0 || subjIdx < 0 || obsIdx === subjIdx) return;
  const idx = pairIdx(graph, obsIdx, subjIdx);
  graph.fear[idx] = clampI8(graph.fear[idx]! + delta);
}

export function getDebt(graph: Readonly<SocialGraph>, obsIdx: number, subjIdx: number): number {
  if (obsIdx < 0 || subjIdx < 0) return 0;
  return graph.debt[pairIdx(graph, obsIdx, subjIdx)]!;
}

export function adjustDebt(graph: SocialGraph, obsIdx: number, subjIdx: number, delta: number): void {
  if (obsIdx < 0 || subjIdx < 0 || obsIdx === subjIdx) return;
  const idx = pairIdx(graph, obsIdx, subjIdx);
  graph.debt[idx] = clampI8(graph.debt[idx]! + delta);
}

export function setKinship(graph: SocialGraph, aIdx: number, bIdx: number, value: number): void {
  if (aIdx < 0 || bIdx < 0 || aIdx === bIdx) return;
  const clamped = clampI8(value);
  graph.kinship[pairIdx(graph, aIdx, bIdx)] = clamped;
  graph.kinship[pairIdx(graph, bIdx, aIdx)] = clamped;
}

export function getKinship(graph: Readonly<SocialGraph>, aIdx: number, bIdx: number): number {
  if (aIdx < 0 || bIdx < 0) return 0;
  return graph.kinship[pairIdx(graph, aIdx, bIdx)]!;
}

/** Zeroes both row and column for a recycled tribe humanIndex (0..63). */
export function clearHumanSlot(graph: SocialGraph, slotIdx: number): void {
  if (slotIdx < 0 || slotIdx >= graph.capacity) return;
  const cap = graph.capacity;
  const rowBase = slotIdx * cap;
  for (let i = 0; i < cap; i++) {
    graph.affinity[rowBase + i] = 0;
    graph.fear[rowBase + i] = 0;
    graph.debt[rowBase + i] = 0;
    graph.kinship[rowBase + i] = 0;

    const colIdx = i * cap + slotIdx;
    graph.affinity[colIdx] = 0;
    graph.fear[colIdx] = 0;
    graph.debt[colIdx] = 0;
    graph.kinship[colIdx] = 0;
  }
}

export interface SocialGraphMetrics {
  readonly memberCount: number;
  readonly meanAffinity: number;
  /** Fraction of directed pairs with affinity >= 30 (strong trust bonds). */
  readonly strongBondDensity: number;
  /** Mean symmetry in [0, 1] between (i,j) and (j,i) affinity pairs. */
  readonly reciprocityIndex: number;
  /** Number of members with zero strong incoming bonds or negative mean incoming affinity. */
  readonly isolatedCount: number;
}

/**
 * Computes structural social-graph cohesion metrics over a set of human indices.
 * Used to compare surviving bands against collapsing bands across seasonal soaks.
 */
export function computeSocialGraphMetrics(
  humanIndices: readonly number[],
  graph: Readonly<SocialGraph>,
): SocialGraphMetrics {
  const n = humanIndices.length;
  if (n < 2) {
    return {
      memberCount: n,
      meanAffinity: 0,
      strongBondDensity: 0,
      reciprocityIndex: 1,
      isolatedCount: n,
    };
  }

  let sumAff = 0;
  let strongCount = 0;
  let pairCount = 0;
  let symDiffSum = 0;
  let unorderedPairs = 0;
  let isolatedCount = 0;

  for (let i = 0; i < n; i++) {
    const ai = humanIndices[i]!;
    let incomingSum = 0;
    let strongIn = 0;
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const aj = humanIndices[j]!;
      const aff = getAffinity(graph, aj, ai); // j's affinity toward i
      sumAff += aff;
      incomingSum += aff;
      pairCount++;
      if (aff >= 30) {
        strongCount++;
        strongIn++;
      }
      if (j > i) {
        const rev = getAffinity(graph, ai, aj);
        symDiffSum += Math.abs(aff - rev);
        unorderedPairs++;
      }
    }
    if (strongIn === 0 || incomingSum < 0) {
      isolatedCount++;
    }
  }

  const meanAbsDiff = unorderedPairs > 0 ? symDiffSum / unorderedPairs : 0;
  return {
    memberCount: n,
    meanAffinity: pairCount > 0 ? sumAff / pairCount : 0,
    strongBondDensity: pairCount > 0 ? strongCount / pairCount : 0,
    reciprocityIndex: Math.max(0, 1 - meanAbsDiff / 100),
    isolatedCount,
  };
}
