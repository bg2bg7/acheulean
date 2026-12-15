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
