import type { SeededPRNG } from "./prng.ts";

export const TICK_RATE_HZ = 20;
export const TICK_DT = 1 / TICK_RATE_HZ; // 0.05s fixed timestep
export const TICKS_PER_DAY = 24_000; // 20 minutes real-time per full day
export const DAYS_PER_SEASON = 15;

export const enum Season {
  Spring = 0,
  Summer = 1,
  Autumn = 2,
  Winter = 3,
}

export interface WorldClockState {
  tick: number;
  day: number;
  dayTick: number;
  season: Season;
  readonly ticksPerDay: number;
  readonly daysPerSeason: number;
  /** Ambient temperature in Celsius. */
  ambientTempC: number;
  /** Normalized 2D wind direction (points in the direction the wind is blowing TO). */
  windX: number;
  windZ: number;
  /** Wind strength in [0.2, 2.0]. */
  windSpeed: number;
  /** Internal angle for smooth deterministic wind drift. */
  windAngle: number;
}

const SEASON_BASE_TEMP_C: readonly [number, number, number, number] = [10, 22, 8, -10];

export function createWorldClock(
  prng: SeededPRNG,
  ticksPerDay = TICKS_PER_DAY,
  daysPerSeason = DAYS_PER_SEASON,
): WorldClockState {
  const angle = prng.nextRange(0, Math.PI * 2);
  const state: WorldClockState = {
    tick: 0,
    day: 0,
    dayTick: 0,
    season: Season.Spring,
    ticksPerDay: Math.max(100, ticksPerDay),
    daysPerSeason: Math.max(1, daysPerSeason),
    ambientTempC: SEASON_BASE_TEMP_C[Season.Spring],
    windX: Math.cos(angle),
    windZ: Math.sin(angle),
    windSpeed: 1.0,
    windAngle: angle,
  };
  updateAmbientTemp(state);
  return state;
}

export function advanceClock(clock: WorldClockState, prng: SeededPRNG): void {
  clock.tick += 1;
  clock.dayTick = clock.tick % clock.ticksPerDay;
  clock.day = Math.floor(clock.tick / clock.ticksPerDay);
  clock.season = (Math.floor(clock.day / clock.daysPerSeason) % 4) as Season;

  // Slowly shift global 2D wind vector every 20 ticks (1 second)
  if ((clock.tick % 20) === 0) {
    clock.windAngle += prng.nextRange(-0.04, 0.04);
    clock.windX = Math.cos(clock.windAngle);
    clock.windZ = Math.sin(clock.windAngle);
    clock.windSpeed = Math.max(0.2, Math.min(2.0, clock.windSpeed + prng.nextRange(-0.05, 0.05)));
  }

  updateAmbientTemp(clock);
}

/** Explicitly sets the normalized 2D wind vector (useful for deterministic tests). */
export function setWindDirection(clock: WorldClockState, dx: number, dz: number, speed = 1.0): void {
  const len = Math.hypot(dx, dz);
  if (len > 1e-6) {
    clock.windX = dx / len;
    clock.windZ = dz / len;
    clock.windAngle = Math.atan2(clock.windZ, clock.windX);
  }
  clock.windSpeed = speed;
}

/** True during night hours (last 40% of the day cycle). */
export function isNight(clock: WorldClockState): boolean {
  return clock.dayTick >= Math.floor(clock.ticksPerDay * 0.6);
}

/** True during lean seasons (Autumn/Winter) when rival warbands probe valley corridors. */
export function isLeanSeason(clock: WorldClockState): boolean {
  return clock.season === Season.Autumn || clock.season === Season.Winter;
}

function updateAmbientTemp(clock: WorldClockState): void {
  const base = SEASON_BASE_TEMP_C[clock.season] ?? 10;
  // Diurnal swing: warmest at 30% of day, coldest at 80% of day
  const phase = (clock.dayTick / clock.ticksPerDay) * Math.PI * 2;
  const diurnal = Math.sin(phase - 0.3) * 7;
  clock.ambientTempC = base + diurnal;
}
