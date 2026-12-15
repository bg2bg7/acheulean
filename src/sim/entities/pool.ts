import type { FoodFamily } from "../items/food.ts";
import { createPhysicalInventory, type PhysicalInventory } from "../items/inventory.ts";
import type { PhysicsBody } from "../physics/aabb.ts";
import { createNutritionState, type NutritionState } from "./nutrition.ts";
import { createFoodPsychologyState, type FoodPsychologyState } from "./psychology.ts";
import {
  createDefaultPersonality,
  createDefaultSkills,
  type ActorPersonality,
  type ActorSkills,
} from "./traits.ts";

export const MAX_ENTITIES = 256;
export const MAX_HUMANS = 64;

export const enum ControllerKind {
  AI = 0,
  Player = 1,
}

export const enum Species {
  Human = 0,
  Deer = 1,
  Mammoth = 2,
  Wolf = 3,
  Hyena = 4,
  CaveLion = 5,
}

export const enum Faction {
  Band = 0,
  Outcast = 1,
  Warband = 2,
  Fauna = 3,
}

export const enum ActorState {
  Idle = 0,
  Forage = 1,
  Hunt = 2,
  Flee = 3,
  Combat = 4,
  WarmByHearth = 5,
  HaulCarcass = 6,
  Stalk = 7,
  Raid = 8,
  Rout = 9,
  Dead = 10,
}

export interface ActorRecord {
  readonly id: number; // EntityId (1..MAX_ENTITIES-1; 0 reserved for none/BAND_COMMONS)
  readonly humanIndex: number; // 0..MAX_HUMANS-1 for humans, -1 for fauna
  name: string;
  species: Species;
  faction: Faction;
  controller: ControllerKind;
  state: ActorState;
  alive: boolean;
  /** Lineage links for permadeath heir transfer */
  parentIds: number[];
  childrenIds: number[];
  ageTicks: number;
  /** Physicalized 7-slot inventory */
  inventory: PhysicalInventory;
  /** Labor contribution score (allows taking from BAND_COMMONS) */
  laborContribution: number;
  /** Carcass state when dead fauna has not been butchered yet */
  butchered: boolean;
  quartersYield: number;
  /** Condition visuals (0..255 each, packed into 16-bit condition tint) */
  dirt: number;
  bloodStain: number;
  /** Warband/group leader flag */
  isLeader: boolean;
  /** Stealth crouch toggle */
  stealth: boolean;
  /** Attack cooldown in ticks */
  attackCooldown: number;
  /** Current target entity id (0 = none) */
  targetEntityId: number;
  /** Optional home/den coordinates for predators or outcasts */
  homeX: number;
  homeZ: number;
  /** Emotional concealment skill (0..100; skewed low, rare poker-face outliers) */
  composure: number;
  /** Ability to read micro-expressions and posture cues (0..100) */
  perceptiveness: number;
  /** Acute psychological/physical stress (0..100) that erodes composure */
  stress: number;
  /** Last tick when this actor committed an unwitnessed theft/betrayal */
  recentGuiltTick: number;
  /** Owning player ID if human-controlled ("local" for single-player, null for AI) */
  playerId: string | null;
  /** Hidden opaque physiological nutrition state */
  nutrition: NutritionState;
  /** Decoupled psychological variety-reward & hedonic state */
  foodPsych: FoodPsychologyState;
  /** Practice-improved survival skills */
  skills: ActorSkills;
  /** Personality traits driving cooperation vs friction */
  personality: ActorPersonality;
  /** 1-2 personally favored food families */
  foodPreferences: FoodFamily[];
  /** Current bonded pair-foraging buddy entityId (0 = solo) */
  buddyEntityId: number;
}

/**
 * SoA typed pools for hot per-tick entity data + actor records map.
 */
export interface EntityPool {
  // Spatial & Physics (SoA)
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  vx: Float32Array;
  vy: Float32Array;
  vz: Float32Array;
  yaw: Float32Array;
  halfWidth: Float32Array;
  height: Float32Array;
  grounded: Uint8Array;

  // Vitals & Survival (SoA)
  health: Float32Array;
  maxHealth: Float32Array;
  calories: Float32Array;
  stamina: Float32Array;
  bodyTempC: Float32Array;
  bleedRate: Float32Array; // Health lost per second
  morale: Float32Array;    // 0..100

  // Bookkeeping
  active: Uint8Array;
  records: Map<number, ActorRecord>;
  humanIdByIndex: Int32Array; // humanIndex -> entityId (-1 if unused)
  nextEntityId: number;
  nextHumanIndex: number;
  /** Primary local player entity ID (kept in sync with controlledEntities.get("local")) */
  playerEntityId: number;
  /** Multiplayer-ready mapping from playerId -> controlled entityId */
  controlledEntities: Map<string, number>;
  lineageExtinct: boolean;
}

export function createEntityPool(): EntityPool {
  const humanIdByIndex = new Int32Array(MAX_HUMANS);
  humanIdByIndex.fill(-1);
  return {
    x: new Float64Array(MAX_ENTITIES),
    y: new Float64Array(MAX_ENTITIES),
    z: new Float64Array(MAX_ENTITIES),
    vx: new Float32Array(MAX_ENTITIES),
    vy: new Float32Array(MAX_ENTITIES),
    vz: new Float32Array(MAX_ENTITIES),
    yaw: new Float32Array(MAX_ENTITIES),
    halfWidth: new Float32Array(MAX_ENTITIES),
    height: new Float32Array(MAX_ENTITIES),
    grounded: new Uint8Array(MAX_ENTITIES),
    health: new Float32Array(MAX_ENTITIES),
    maxHealth: new Float32Array(MAX_ENTITIES),
    calories: new Float32Array(MAX_ENTITIES),
    stamina: new Float32Array(MAX_ENTITIES),
    bodyTempC: new Float32Array(MAX_ENTITIES),
    bleedRate: new Float32Array(MAX_ENTITIES),
    morale: new Float32Array(MAX_ENTITIES),
    active: new Uint8Array(MAX_ENTITIES),
    records: new Map(),
    humanIdByIndex,
    nextEntityId: 1,
    nextHumanIndex: 0,
    playerEntityId: 0,
    controlledEntities: new Map(),
    lineageExtinct: false,
  };
}

export interface SpawnActorOptions {
  name: string;
  species: Species;
  faction: Faction;
  x: number;
  y: number;
  z: number;
  controller?: ControllerKind;
  playerId?: string;
  yaw?: number;
  parentIds?: number[];
  isLeader?: boolean;
  composure?: number;
  perceptiveness?: number;
  skills?: ActorSkills;
  personality?: ActorPersonality;
  foodPreferences?: FoodFamily[];
}

export function spawnActor(pool: EntityPool, opts: SpawnActorOptions): ActorRecord {
  const id = pool.nextEntityId++;
  if (id >= MAX_ENTITIES) {
    throw new Error(`EntityPool capacity (${MAX_ENTITIES}) exceeded`);
  }

  let humanIndex = -1;
  if (opts.species === Species.Human) {
    humanIndex = pool.nextHumanIndex++;
    if (humanIndex >= MAX_HUMANS) {
      throw new Error(`Human capacity (${MAX_HUMANS}) exceeded`);
    }
    pool.humanIdByIndex[humanIndex] = id;
  }

  const isMammoth = opts.species === Species.Mammoth;
  const isHuman = opts.species === Species.Human;
  const hw = isMammoth ? 0.9 : isHuman ? 0.3 : 0.4;
  const h = isMammoth ? 2.8 : isHuman ? 1.8 : 1.2;
  const maxHp = isMammoth ? 220 : opts.species === Species.CaveLion ? 130 : 100;

  pool.active[id] = 1;
  pool.x[id] = opts.x;
  pool.y[id] = opts.y;
  pool.z[id] = opts.z;
  pool.vx[id] = 0;
  pool.vy[id] = 0;
  pool.vz[id] = 0;
  pool.yaw[id] = opts.yaw ?? 0;
  pool.halfWidth[id] = hw;
  pool.height[id] = h;
  pool.grounded[id] = 0;
  pool.health[id] = maxHp;
  pool.maxHealth[id] = maxHp;
  pool.calories[id] = 2000;
  pool.stamina[id] = 100;
  pool.bodyTempC[id] = 37.0;
  pool.bleedRate[id] = 0;
  pool.morale[id] = 100;

  const controller = opts.playerId ? ControllerKind.Player : (opts.controller ?? ControllerKind.AI);
  const playerId = controller === ControllerKind.Player ? (opts.playerId ?? "local") : null;

  const record: ActorRecord = {
    id,
    humanIndex,
    name: opts.name,
    species: opts.species,
    faction: opts.faction,
    controller,
    state: ActorState.Idle,
    alive: true,
    parentIds: opts.parentIds ? [...opts.parentIds] : [],
    childrenIds: [],
    ageTicks: 0,
    inventory: createPhysicalInventory(),
    laborContribution: 10,
    butchered: false,
    quartersYield: isMammoth ? 6 : opts.species === Species.Deer ? 4 : 4,
    dirt: 0,
    bloodStain: 0,
    isLeader: opts.isLeader ?? false,
    stealth: false,
    attackCooldown: 0,
    targetEntityId: 0,
    homeX: opts.x,
    homeZ: opts.z,
    composure: opts.composure ?? 25,
    perceptiveness: opts.perceptiveness ?? 45,
    stress: 0,
    recentGuiltTick: -1,
    playerId,
    nutrition: createNutritionState(),
    foodPsych: createFoodPsychologyState(),
    skills: opts.skills ? { ...opts.skills } : createDefaultSkills(),
    personality: opts.personality ? { ...opts.personality } : createDefaultPersonality(),
    foodPreferences: opts.foodPreferences ? [...opts.foodPreferences] : [],
    buddyEntityId: 0,
  };

  if (opts.parentIds) {
    for (const pid of opts.parentIds) {
      const parent = pool.records.get(pid);
      if (parent && !parent.childrenIds.includes(id)) {
        parent.childrenIds.push(id);
      }
    }
  }

  pool.records.set(id, record);
  if (playerId !== null) {
    pool.controlledEntities.set(playerId, id);
    if (playerId === "local" || pool.playerEntityId === 0) {
      pool.playerEntityId = id;
    }
  }
  return record;
}

export function readPhysicsBodyInto(pool: Readonly<EntityPool>, id: number, out: PhysicsBody): void {
  out.x = pool.x[id]!;
  out.y = pool.y[id]!;
  out.z = pool.z[id]!;
  out.vx = pool.vx[id]!;
  out.vy = pool.vy[id]!;
  out.vz = pool.vz[id]!;
  out.halfWidth = pool.halfWidth[id]!;
  out.height = pool.height[id]!;
  out.grounded = pool.grounded[id] === 1;
}

export function readPhysicsBody(pool: EntityPool, id: number): PhysicsBody {
  return {
    x: pool.x[id]!,
    y: pool.y[id]!,
    z: pool.z[id]!,
    vx: pool.vx[id]!,
    vy: pool.vy[id]!,
    vz: pool.vz[id]!,
    halfWidth: pool.halfWidth[id]!,
    height: pool.height[id]!,
    grounded: pool.grounded[id] === 1,
  };
}

export function writePhysicsBody(pool: EntityPool, id: number, body: PhysicsBody): void {
  pool.x[id] = body.x;
  pool.y[id] = body.y;
  pool.z[id] = body.z;
  pool.vx[id] = body.vx;
  pool.vy[id] = body.vy;
  pool.vz[id] = body.vz;
  pool.grounded[id] = body.grounded ? 1 : 0;
}

export function isHerbivore(species: Species): boolean {
  return species === Species.Deer || species === Species.Mammoth;
}

export function isPredator(species: Species): boolean {
  return species === Species.Wolf || species === Species.Hyena || species === Species.CaveLion;
}
