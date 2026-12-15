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

export const enum WeatherKind {
  Clear = 0,
  Overcast = 1,
  Rain = 2,
  Snow = 3,
  Storm = 4,
}

export interface WorldClockState {
  tick: number;
  day: number;
  dayTick: number;
  season: Season;
  weather: WeatherKind;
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
    weather: WeatherKind.Clear,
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
    const stormWindBoost = clock.weather === WeatherKind.Storm ? 0.35 : 0;
    clock.windSpeed = Math.max(0.2, Math.min(2.0, clock.windSpeed + prng.nextRange(-0.05, 0.05) + stormWindBoost * 0.05));
  }

  // Deterministic seasonal weather transition check every 200 ticks (10 seconds)
  if ((clock.tick % 200) === 0) {
    const r = prng.nextFloat();
    if (clock.season === Season.Summer) {
      clock.weather = r < 0.65 ? WeatherKind.Clear : r < 0.85 ? WeatherKind.Overcast : r < 0.96 ? WeatherKind.Rain : WeatherKind.Storm;
    } else if (clock.season === Season.Winter) {
      clock.weather = r < 0.35 ? WeatherKind.Clear : r < 0.55 ? WeatherKind.Overcast : r < 0.85 ? WeatherKind.Snow : WeatherKind.Storm;
    } else {
      // Spring / Autumn: frequent rain & occasional storms
      clock.weather = r < 0.4 ? WeatherKind.Clear : r < 0.65 ? WeatherKind.Overcast : r < 0.9 ? WeatherKind.Rain : WeatherKind.Storm;
    }
  }

  updateAmbientTemp(clock);
}

/** Explicitly sets weather state (useful for deterministic tests). */
export function setWeather(clock: WorldClockState, weather: WeatherKind): void {
  clock.weather = weather;
  if (weather === WeatherKind.Storm && clock.windSpeed < 1.5) {
    clock.windSpeed = 1.6;
  }
}

export function isWetWeather(weather: WeatherKind): boolean {
  return weather === WeatherKind.Rain || weather === WeatherKind.Storm;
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
  const weatherMod =
    clock.weather === WeatherKind.Storm ? -3 :
    clock.weather === WeatherKind.Rain || clock.weather === WeatherKind.Snow ? -2 :
    clock.weather === WeatherKind.Overcast ? -1 : 0;
  clock.ambientTempC = base + diurnal + weatherMod;
}
