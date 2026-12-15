import type { SeededPRNG } from "../prng.ts";

export const GENOME_LOCI = 16;
export const GENOME_BYTES = GENOME_LOCI * 2; // 32 bytes per diploid human (2 alleles per locus)

export interface GeneticPhenotype {
  /** Base emotional concealment composure (10..85) */
  readonly composureBase: number;
  /** Base micro-expression perceptiveness (20..85) */
  readonly perceptivenessBase: number;
  /** Temperament biases (-20..+20) */
  readonly generosityBias: number;
  readonly boldnessBias: number;
  readonly sociabilityBias: number;
  /** Cold resilience offset (-2.0..+3.0 C) */
  readonly coldResilienceC: number;
  /** Peak stamina multiplier (0.85..1.20) */
  readonly peakStaminaMult: number;
  /** Toxin resistance multiplier (0.75..1.25; higher = faster clearance / lower damage) */
  readonly toxinResistance: number;
  /** Fraction of tightly homozygous loci in [0, 1]; > 0.30 indicates inbreeding depression */
  readonly inbreedingLoad: number;
}

/** Generates a fresh, outbred diploid genome (e.g. founding tribe or foreign tribe member). */
export function createOutbredGenome(prng: SeededPRNG, tribeSeedOffset = 0): Uint8Array {
  const g = new Uint8Array(GENOME_BYTES);
  for (let i = 0; i < GENOME_LOCI; i++) {
    const a = (prng.nextInt(15, 240) + tribeSeedOffset * 17) & 0xff;
    // Ensure outbred founders have genuinely distinct allele pairs
    let b = (prng.nextInt(15, 240) + tribeSeedOffset * 31) & 0xff;
    if (Math.abs(a - b) <= 12) {
      b = (b + 64) & 0xff;
    }
    g[i * 2] = a;
    g[i * 2 + 1] = b;
  }
  return g;
}

/**
 * Mendelian diploid recombination: for each of 16 loci, inherits 1 random allele
 * from mother and 1 from father, with a 3% per-allele small mutation drift.
 */
export function recombineGenomes(
  mother: Readonly<Uint8Array>,
  father: Readonly<Uint8Array>,
  prng: SeededPRNG,
): Uint8Array {
  const child = new Uint8Array(GENOME_BYTES);
  for (let i = 0; i < GENOME_LOCI; i++) {
    let mAllele = mother[i * 2 + (prng.nextU32() & 1)]!;
    let fAllele = father[i * 2 + (prng.nextU32() & 1)]!;

    if (prng.chance(0.03)) {
      mAllele = clampByte(mAllele + prng.nextInt(-12, 12));
    }
    if (prng.chance(0.03)) {
      fAllele = clampByte(fAllele + prng.nextInt(-12, 12));
    }

    child[i * 2] = mAllele;
    child[i * 2 + 1] = fAllele;
  }
  return child;
}

/**
 * Computes homozygosity / inbreeding load in [0, 1].
 * Outbred offspring typically sit < 0.15; close-kin inbred offspring exceed 0.30–0.55.
 */
export function computeInbreedingLoad(genome: Readonly<Uint8Array>): number {
  let homozygous = 0;
  for (let i = 0; i < GENOME_LOCI; i++) {
    const a = genome[i * 2]!;
    const b = genome[i * 2 + 1]!;
    if (Math.abs(a - b) <= 8) {
      homozygous++;
    }
  }
  return homozygous / GENOME_LOCI;
}

/** Projects a 16-locus diploid genome onto existing Acheulean survival & social traits. */
export function expressPhenotype(genome: Readonly<Uint8Array>): GeneticPhenotype {
  const locusMean = (idx: number): number => (genome[idx * 2]! + genome[idx * 2 + 1]!) / 510; // [0, 1]
  const inbreedingLoad = computeInbreedingLoad(genome);
  // Inbreeding depression kicks in above 0.25 homozygosity
  const depression = Math.max(0, (inbreedingLoad - 0.25) / 0.75);

  const compRaw = (locusMean(0) + locusMean(1) + locusMean(2)) / 3;
  const percRaw = (locusMean(3) + locusMean(4)) / 2;
  const genRaw = locusMean(5);
  const boldRaw = locusMean(6);
  const socRaw = locusMean(7);
  const coldRaw = (locusMean(8) + locusMean(9) + locusMean(10)) / 3;
  const stamRaw = (locusMean(11) + locusMean(12) + locusMean(13)) / 3;
  const toxRaw = (locusMean(14) + locusMean(15)) / 2;

  return {
    composureBase: Math.round(12 + compRaw * 73),
    perceptivenessBase: Math.round(20 + percRaw * 65),
    generosityBias: Math.round((genRaw - 0.5) * 40),
    boldnessBias: Math.round((boldRaw - 0.5) * 40),
    sociabilityBias: Math.round((socRaw - 0.5) * 40),
    coldResilienceC: (-2.0 + coldRaw * 5.0) - depression * 2.5,
    peakStaminaMult: Math.max(0.7, (0.85 + stamRaw * 0.35) - depression * 0.2),
    toxinResistance: Math.max(0.55, (0.75 + toxRaw * 0.5) - depression * 0.25),
    inbreedingLoad,
  };
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}
