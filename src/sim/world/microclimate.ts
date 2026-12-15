import { BlockId } from "../blocks.ts";
import {
  WeatherKind,
  isNight,
  isWetWeather,
  type WorldClockState,
} from "../clock.ts";
import { raycastOpaque } from "../physics/raycast.ts";
import {
  getBlockId,
  getSkylight,
  type WorldBuffers,
} from "./buffers.ts";
import type { HearthNode } from "./overlays.ts";

export interface MicroclimateSample {
  readonly shaded: boolean;
  readonly windSheltered: boolean;
  readonly rainExposed: boolean;
  readonly inWater: boolean;
  readonly onBedding: boolean;
  readonly heatStressed: boolean;
  readonly effectiveTempC: number;
  readonly windChillC: number;
  readonly solarHeatC: number;
  /** 0..100 diegetic comfort score driving overnight stress relief and recovery */
  readonly comfortScore: number;
}

/**
 * Checks whether an opaque wall/ridge/shelter stands within `range` voxels UPWIND
 * of (x, y, z) along (-windX, 0, -windZ).
 */
export function hasUpwindWindbreak(
  buffers: Readonly<WorldBuffers>,
  x: number,
  y: number,
  z: number,
  windX: number,
  windZ: number,
  range = 5.0,
): boolean {
  const hit = raycastOpaque(buffers, x, y + 0.8, z, -windX, 0, -windZ, range);
  return hit.hit;
}

/**
 * Evaluates an actor's local micro-climate using existing RAM voxel & skylight buffers:
 * - Shade & Summer solar heat from 4-bit skylight
 * - Wind chill & upwind windbreaks via 5-voxel DDA raycast
 * - Rain exposure & water-wading wetness
 * - Comfort score from Bedding, dryness, wind shelter, and hearth warmth
 */
export function evaluateMicroclimate(
  buffers: Readonly<WorldBuffers>,
  clock: Readonly<WorldClockState>,
  x: number,
  y: number,
  z: number,
  nearLitHearth: boolean,
): MicroclimateSample {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const fz = Math.floor(z);

  const sky = getSkylight(buffers, fx, fy + 1, fz);
  const shaded = sky < 15;
  const windSheltered = hasUpwindWindbreak(buffers, x, y, z, clock.windX, clock.windZ, 5.0);
  const rainExposed = isWetWeather(clock.weather) && !shaded;

  const feetBlock = getBlockId(buffers, fx, fy, fz);
  const belowBlock = getBlockId(buffers, fx, fy - 1, fz);
  const inWater = feetBlock === BlockId.Water && belowBlock !== BlockId.LogCrossing;
  const onBedding = feetBlock === BlockId.Bedding;

  const solarHeatC =
    !shaded &&
    clock.weather === WeatherKind.Clear &&
    !isNight(clock) &&
    clock.ambientTempC >= 22
      ? 6.5
      : 0;

  const rawWindChill = windSheltered ? 0 : clock.windSpeed * 3.2;
  const windChillC = nearLitHearth ? rawWindChill * 0.4 : rawWindChill;
  const baseAmbient = nearLitHearth ? Math.max(clock.ambientTempC, 22) : clock.ambientTempC;
  const effectiveTempC = baseAmbient + solarHeatC - windChillC;
  const heatStressed = effectiveTempC >= 28;

  let comfort = 40;
  if (onBedding) comfort += 30;
  if (nearLitHearth) comfort += 18;
  if (windSheltered) comfort += 12;
  if (shaded && clock.ambientTempC >= 22) comfort += 10;
  if (rainExposed) comfort -= 28;
  if (inWater) comfort -= 35;
  if (heatStressed) comfort -= 20;

  return {
    shaded,
    windSheltered,
    rainExposed,
    inWater,
    onBedding,
    heatStressed,
    effectiveTempC,
    windChillC,
    solarHeatC,
    comfortScore: Math.max(0, Math.min(100, comfort)),
  };
}

/**
 * Computes hearth fuel burn rate per tick:
 * - Upwind windbreak within 5 voxels halves fuel burn (0.5x)
 * - Unroofed hearth (skylight === 15) during Rain/Storm burns 2.5x faster
 */
export function getHearthBurnRate(
  buffers: Readonly<WorldBuffers>,
  clock: Readonly<WorldClockState>,
  hearth: Readonly<HearthNode>,
): number {
  let rate = clock.ambientTempC < 0 ? 3.0 : 1.5;
  const shelteredFromWind = hasUpwindWindbreak(
    buffers,
    hearth.x + 0.5,
    hearth.y,
    hearth.z + 0.5,
    clock.windX,
    clock.windZ,
    5.0,
  );
  if (shelteredFromWind) {
    rate *= 0.5;
  }
  const unroofed = getSkylight(buffers, hearth.x, hearth.y + 1, hearth.z) === 15;
  if (unroofed && isWetWeather(clock.weather)) {
    rate *= 2.5;
  }
  return rate;
}
