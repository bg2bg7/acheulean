import type { FoodFamily } from "../items/food.ts";
import { createPhysicalInventory, type PhysicalInventory } from "../items/inventory.ts";
import type { PhysicsBody } from "../physics/aabb.ts";
import { GENOME_BYTES } from "./genetics.ts";
import { createNutritionState, type NutritionState } from "./nutrition.ts";
import { createFoodPsychologyState, type FoodPsychologyState } from "./psychology.ts";
import {
  createDefaultPersonality,
  createDefaultSkills,
  type ActorPersonality,
  type ActorSkills,
} from "./traits.ts";

export const MAX_ENTITIES = 256;
export const MAX_HUMANS = 64; // Permanent cap on living tribe members in SocialGraph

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
  Suitor = 4, // Peaceful visiting foreign male performing bride-service labor
}

export const enum Sex {
  Male = 0,
  Female = 1,
}

export const enum LifeStage {
  Infant = 0,
  Child = 1,
  Adult = 2,
  Elder = 3,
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

/** Permanent lightweight genealogy record preserved even after a live 64-slot humanIndex is recycled. */
export interface GenealogyRecord {
  readonly lineageId: number;
  readonly name: string;
  readonly sex: Sex;
  readonly parentLineageIds: readonly number[];
  readonly birthTick: number;
  deathTick: number;
  readonly genome: Uint8Array;
}

export interface ActorRecord {
  readonly id: number; // Recyclable live EntityId (1..MAX_ENTITIES-1)
  readonly lineageId: number; // Immutable permanent global ID for genealogy & provenance
  readonly humanIndex: number; // Recyclable 0..MAX_HUMANS-1 for tribe/band humans, -1 for fauna/outsiders
  name: string;
  species: Species;
  faction: Faction;
  sex: Sex;
  lifeStage: LifeStage;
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
  /** 16-locus diploid genome (32 bytes) */
  genome: Uint8Array;
  /** LineageId of current mate (0 = unmarried) */
  mateLineageId: number;
  /** Remaining ticks of pregnancy (0 = not pregnant) */
  gestationTicks: number;
  /** Father's genome snapshot stored at conception */
  gestationFatherGenome: Uint8Array | null;
  gestationFatherId: number;
  /** External tribe ID (0 = local tribe / none; 1..N = neighboring valley tribe) */
  externalTribeId: number;
  /** Accumulated bride-service score for visiting foreign male suitors */
  brideServiceScore: number;
}

/**
 * SoA typed pools for hot per-tick entity data + actor records map.
 * Supports recyclable 64-slot tribe humanIndex & permanent lineageId genealogy.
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
  breath: Float32Array;    // 0..100 (drains underwater, drowning damage at 0)

  // Bookkeeping & Recyclable Slot Free-Lists
  active: Uint8Array;
  records: Map<number, ActorRecord>;
  genealogy: Map<number, GenealogyRecord>;
  humanIdByIndex: Int32Array; // humanIndex -> entityId (-1 if unused)
  freeEntityIds: number[];
  freeHumanIndices: number[];
  nextEntityId: number;
  nextHumanIndex: number;
  nextLineageId: number;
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
    breath: new Float32Array(MAX_ENTITIES),
    active: new Uint8Array(MAX_ENTITIES),
    records: new Map(),
    genealogy: new Map(),
    humanIdByIndex,
    freeEntityIds: [],
    freeHumanIndices: [],
    nextEntityId: 1,
    nextHumanIndex: 0,
    nextLineageId: 1,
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
  sex?: Sex;
  lifeStage?: LifeStage;
  ageTicks?: number;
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
  genome?: Uint8Array;
  externalTribeId?: number;
  birthTick?: number;
}

export function spawnActor(pool: EntityPool, opts: SpawnActorOptions): ActorRecord {
  const id = pool.freeEntityIds.length > 0 ? pool.freeEntityIds.pop()! : pool.nextEntityId++;
  if (id >= MAX_ENTITIES) {
    throw new Error(`EntityPool capacity (${MAX_ENTITIES}) exceeded`);
  }

  const lineageId = pool.nextLineageId++;

  // Only local tribe/outcast humans consume one of the 64 internal SocialGraph slots.
  // Foreign warbands and visiting suitors are tracked at the tribe level (humanIndex = -1).
  let humanIndex = -1;
  const usesTribeSlot =
    opts.species === Species.Human &&
    (opts.faction === Faction.Band || opts.faction === Faction.Outcast);

  if (usesTribeSlot) {
    humanIndex =
      pool.freeHumanIndices.length > 0
        ? pool.freeHumanIndices.pop()!
        : pool.nextHumanIndex++;
    if (humanIndex >= MAX_HUMANS) {
      throw new Error(`Tribe capacity (${MAX_HUMANS}) exceeded`);
    }
    pool.humanIdByIndex[humanIndex] = id;
  }

  const isMammoth = opts.species === Species.Mammoth;
  const isHuman = opts.species === Species.Human;
  const stage = opts.lifeStage ?? LifeStage.Adult;
  const hw = isMammoth ? 0.9 : isHuman ? (stage === LifeStage.Infant ? 0.2 : 0.3) : 0.4;
  const h = isMammoth ? 2.8 : isHuman ? (stage === LifeStage.Infant ? 0.9 : stage === LifeStage.Child ? 1.3 : 1.8) : 1.2;
  const maxHp = isMammoth ? 220 : opts.species === Species.CaveLion ? 130 : stage === LifeStage.Infant ? 65 : 100;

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
  pool.breath[id] = 100;

  const controller = opts.playerId ? ControllerKind.Player : (opts.controller ?? ControllerKind.AI);
  const playerId = controller === ControllerKind.Player ? (opts.playerId ?? "local") : null;
  const sex = opts.sex ?? ((lineageId & 1) === 0 ? Sex.Female : Sex.Male);
  const genome = opts.genome ? new Uint8Array(opts.genome) : new Uint8Array(GENOME_BYTES).fill(128);

  const record: ActorRecord = {
    id,
    lineageId,
    humanIndex,
    name: opts.name,
    species: opts.species,
    faction: opts.faction,
    sex,
    lifeStage: stage,
    controller,
    state: ActorState.Idle,
    alive: true,
    parentIds: opts.parentIds ? [...opts.parentIds] : [],
    childrenIds: [],
    ageTicks: opts.ageTicks ?? 0,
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
    genome,
    mateLineageId: 0,
    gestationTicks: 0,
    gestationFatherGenome: null,
    gestationFatherId: 0,
    externalTribeId: opts.externalTribeId ?? 0,
    brideServiceScore: 0,
  };

  const parentLineageIds: number[] = [];
  if (opts.parentIds) {
    for (const pid of opts.parentIds) {
      const parent = pool.records.get(pid);
      if (parent) {
        if (!parent.childrenIds.includes(id)) {
          parent.childrenIds.push(id);
        }
        parentLineageIds.push(parent.lineageId);
      }
    }
  }

  if (isHuman) {
    pool.genealogy.set(lineageId, {
      lineageId,
      name: record.name,
      sex,
      parentLineageIds,
      birthTick: opts.birthTick ?? 0,
      deathTick: -1,
      genome,
    });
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

/**
 * Releases a dead or departed actor's live EntityId and 64-slot humanIndex back to free-lists
 * so the tribe can turn over across unlimited generations within the 16 KB SocialGraph.
 */
export function releaseActorSlot(
  pool: EntityPool,
  entityId: number,
  currentTick: number,
  onClearHumanSlot?: (humanIndex: number) => void,
): boolean {
  const actor = pool.records.get(entityId);
  if (!actor) return false;

  const gen = pool.genealogy.get(actor.lineageId);
  if (gen && gen.deathTick === -1) {
    gen.deathTick = currentTick;
  }

  if (actor.humanIndex >= 0) {
    pool.humanIdByIndex[actor.humanIndex] = -1;
    if (onClearHumanSlot) onClearHumanSlot(actor.humanIndex);
    pool.freeHumanIndices.push(actor.humanIndex);
  }

  pool.active[entityId] = 0;
  pool.records.delete(entityId);
  pool.freeEntityIds.push(entityId);
  return true;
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
