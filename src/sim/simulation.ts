import {
  createBandSurvivalMetrics,
  stepAutonomousBandDecisions,
  stepHominidUtilityAi,
  type BandSurvivalMetrics,
} from "./ai/utilityAi.ts";
import { BlockId, isBlockSolid } from "./blocks.ts";
import {
  advanceClock,
  createWorldClock,
  type WorldClockState,
} from "./clock.ts";
import type { ActionEnvelope, PlayerAction } from "./commands.ts";
import { executeAttack } from "./entities/combat.ts";
import { createOutbredGenome } from "./entities/genetics.ts";
import {
  killActorAndHandleLineage,
  type LineageTransferResult,
} from "./entities/lineage.ts";
import { ingestFood } from "./entities/nutrition.ts";
import {
  ControllerKind,
  Faction,
  LifeStage,
  Sex,
  Species,
  createEntityPool,
  readPhysicsBodyInto,
  spawnActor,
  writePhysicsBody,
  type EntityPool,
} from "./entities/pool.ts";
import {
  recordSensoryConsumption,
  type MealPsychologicalOutcome,
} from "./entities/psychology.ts";
import {
  getSeasonTicks,
  stepAgingAndReproduction,
} from "./entities/reproduction.ts";
import { stepSurvival } from "./entities/survival.ts";
import {
  rollFoodPreferences,
  rollPersonality,
  rollSkills,
} from "./entities/traits.ts";
import { stepFaunaEcology } from "./fauna/ecology.ts";
import {
  createHuntSquad,
  stepHuntSquads,
  type HuntSquad,
} from "./fauna/huntSquad.ts";
import {
  performTwoHandCraft,
  startWorldCraftProcess,
  stepWorldCraftProcesses,
} from "./items/crafting.ts";
import { isEdibleFood } from "./items/food.ts";
import { equipItem, getSprintSpeedMultiplier, unequipItem } from "./items/inventory.ts";
import { EquipSlot, ItemIdAllocator, ItemTypeId } from "./items/types.ts";
import { stepSweptAABB, type PhysicsBody } from "./physics/aabb.ts";
import { SeededPRNG } from "./prng.ts";
import {
  createAggressorState,
  stepExternalAggressors,
  type AggressorState,
} from "./social/aggressors.ts";
import {
  applyStructureMaintenanceGratitude,
  tendInjuredActor,
} from "./social/bonding.ts";
import {
  createCommunicationBus,
  emitProtoUtterance,
  pruneExpiredUtterances,
  type CommunicationBus,
} from "./social/communication.ts";
import { rollHumanComposure } from "./social/emotions.ts";
import { stepHearthGossip } from "./social/gossip.ts";
import {
  adjustAffinity,
  createSocialGraph,
  getAffinity,
  getKinship,
  setKinship,
  type SocialGraph,
} from "./social/graph.ts";
import {
  SalientEventKind,
  checkVisualStolenItemDetection,
  createMemoryStore,
  emitLocalSalientEvent,
  inspectStorageNode,
  takeFromStorage,
  type MemoryStore,
} from "./social/memory.ts";
import {
  createTribeSystemState,
  expelForeignSuitor,
  selectHostileTribe,
  stepPatrilocalExogamy,
  type TribeSystemState,
} from "./social/tribes.ts";
import { getBlockId, WORLD_Y, type WorldBuffers } from "./world/buffers.ts";
import type { ChunkTracker } from "./world/chunks.ts";
import {
  buildStructure,
  digSoftEarth,
  repairStructure,
  stepStructureDecay,
} from "./world/construction.ts";
import { setVoxelAndRelight } from "./world/lighting.ts";
import { getHearthBurnRate } from "./world/microclimate.ts";
import { decayBloodDecals, type WorldOverlays } from "./world/overlays.ts";
import {
  createValleyResourceEcology,
  stepResourceEcology,
  type ValleyResourceEcology,
} from "./world/resources.ts";
import {
  createEmptyWorld,
  createFlatWorld,
  generateValleyWorld,
  type GeneratedWorld,
} from "./world/worldgen.ts";

export interface SimulationEventLog {
  tick: number;
  kind: string;
  detail: string;
}

export interface SimulationOptions {
  seed?: number;
  worldMode?: "valley" | "flat" | "empty";
  flatFloorY?: number;
  useSharedArrayBuffer?: boolean;
  populateBand?: boolean;
  ticksPerDay?: number;
  daysPerSeason?: number;
  /** Enable full autonomous 1 Hz band survival decisions (default true). */
  enableAutonomousSurvival?: boolean;
}

/**
 * Headless Simulation Engine (fixed 20 Hz tick, seeded PRNG, zero graphics imports).
 * Supports 1..N player-controlled entities via submitAction(playerId, action).
 */
export class Simulation {
  readonly prng: SeededPRNG;
  readonly clock: WorldClockState;
  readonly buffers: WorldBuffers;
  readonly chunks: ChunkTracker;
  readonly overlays: WorldOverlays;
  readonly resources: ValleyResourceEcology;
  readonly pool: EntityPool;
  readonly items: ItemIdAllocator;
  readonly social: SocialGraph;
  readonly memories: MemoryStore;
  readonly comms: CommunicationBus;
  readonly huntSquads: HuntSquad[] = [];
  readonly aggressors: AggressorState;
  readonly tribes: TribeSystemState;
  readonly metrics: BandSurvivalMetrics;
  readonly eventLog: SimulationEventLog[] = [];
  readonly campCenter: { x: number; y: number; z: number };
  readonly northCorridor: { x: number; y: number; z: number };
  readonly southCorridor: { x: number; y: number; z: number };

  private readonly enableAutonomousSurvival: boolean;
  private actionQueue: ActionEnvelope[] = [];
  private readonly scratchBody: PhysicsBody = {
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, halfWidth: 0.3, height: 1.8, grounded: false,
  };

  constructor(options: SimulationOptions = {}) {
    const seed = options.seed ?? 1337;
    this.prng = new SeededPRNG(seed);
    this.clock = createWorldClock(this.prng, options.ticksPerDay, options.daysPerSeason);
    this.enableAutonomousSurvival = options.enableAutonomousSurvival ?? true;

    let generated: GeneratedWorld;
    const mode = options.worldMode ?? "valley";
    if (mode === "empty") {
      generated = createEmptyWorld(options.useSharedArrayBuffer ?? false);
    } else if (mode === "flat") {
      generated = createFlatWorld(options.flatFloorY ?? 16, BlockId.Grass, options.useSharedArrayBuffer ?? false);
    } else {
      generated = generateValleyWorld(seed, options.useSharedArrayBuffer ?? false);
    }

    this.buffers = generated.buffers;
    this.chunks = generated.chunks;
    this.overlays = generated.overlays;
    this.resources = createValleyResourceEcology();
    this.campCenter = generated.campCenter;
    this.northCorridor = generated.northCorridor;
    this.southCorridor = generated.southCorridor;

    this.pool = createEntityPool();
    this.items = new ItemIdAllocator();
    this.social = createSocialGraph();
    this.memories = createMemoryStore();
    this.comms = createCommunicationBus();
    this.aggressors = createAggressorState();
    this.tribes = createTribeSystemState();
    this.metrics = createBandSurvivalMetrics();

    if (options.populateBand) {
      this.populateInitialValley();
    }
  }

  /** Populates an initial band inside the hillside cave camp and local fauna in the valley below. */
  populateInitialValley(): void {
    const cx = this.campCenter.x;
    const cy = this.campCenter.y;
    const cz = this.campCenter.z;
    const seasonTicks = getSeasonTicks(this.clock);

    const findSurfaceY = (wx: number, wz: number): number => {
      const ix = Math.floor(wx);
      const iz = Math.floor(wz);
      for (let y = WORLD_Y - 2; y >= 1; y--) {
        if (isBlockSolid(getBlockId(this.buffers, ix, y, iz))) {
          return y + 1;
        }
      }
      return cy;
    };

    // Founder spawns inside the cave behind the hearth, looking East (yaw = 0) out over the valley
    const founder = spawnActor(this.pool, {
      name: "Kael",
      species: Species.Human,
      faction: Faction.Band,
      sex: Sex.Male,
      lifeStage: LifeStage.Adult,
      ageTicks: seasonTicks * 4,
      x: cx - 2.2,
      y: cy + 0.1,
      z: cz + 1.2,
      yaw: 0,
      controller: ControllerKind.Player,
      playerId: "local",
      composure: rollHumanComposure(this.prng.nextFloat()),
      perceptiveness: this.prng.nextInt(35, 70),
      skills: rollSkills(this.prng),
      personality: rollPersonality(this.prng),
      foodPreferences: rollFoodPreferences(this.prng),
      genome: createOutbredGenome(this.prng, 1),
    });
    equipItem(founder.inventory, EquipSlot.MainHand, this.items.create(ItemTypeId.FlintSpear, founder.id, founder.id));
    equipItem(founder.inventory, EquipSlot.Torso, this.items.create(ItemTypeId.FurTunic, founder.id, founder.id));

    const child = spawnActor(this.pool, {
      name: "Tala",
      species: Species.Human,
      faction: Faction.Band,
      sex: Sex.Female,
      lifeStage: LifeStage.Child,
      ageTicks: Math.round(seasonTicks * 1.5),
      x: cx - 3.6,
      y: cy + 0.1,
      z: cz - 0.8,
      parentIds: [founder.id],
      composure: rollHumanComposure(this.prng.nextFloat()),
      perceptiveness: this.prng.nextInt(30, 65),
      skills: rollSkills(this.prng),
      personality: rollPersonality(this.prng),
      foodPreferences: rollFoodPreferences(this.prng),
      genome: createOutbredGenome(this.prng, 2),
    });
    setKinship(this.social, founder.humanIndex, child.humanIndex, 100);

    const peerSpecs: Array<[string, Sex, number, number]> = [
      ["Bram", Sex.Male, cx - 1.5, cz - 2.4],
      ["Nora", Sex.Female, cx - 3.8, cz + 2.2],
      ["Orin", Sex.Male, cx + 1.4, cz - 2.0],
      ["Sera", Sex.Female, cx + 1.2, cz + 2.4],
    ];
    for (let i = 0; i < peerSpecs.length; i++) {
      const [peerName, peerSex, px, pz] = peerSpecs[i]!;
      const peer = spawnActor(this.pool, {
        name: peerName,
        species: Species.Human,
        faction: Faction.Band,
        sex: peerSex,
        lifeStage: LifeStage.Adult,
        ageTicks: seasonTicks * 4,
        x: px,
        y: cy + 0.1,
        z: pz,
        composure: rollHumanComposure(this.prng.nextFloat()),
        perceptiveness: this.prng.nextInt(25, 75),
        skills: rollSkills(this.prng),
        personality: rollPersonality(this.prng),
        foodPreferences: rollFoodPreferences(this.prng),
        genome: createOutbredGenome(this.prng, 3 + i),
      });
      equipItem(peer.inventory, EquipSlot.MainHand, this.items.create(ItemTypeId.WoodenSpear, peer.id, peer.id));
    }

    // Spawn valley fauna on valid outdoor surface heights below the hillside cave
    for (let i = 0; i < 3; i++) {
      const dx = cx + 26 + i * 3;
      const dz = cz + 18;
      spawnActor(this.pool, {
        name: `Deer ${i + 1}`,
        species: Species.Deer,
        faction: Faction.Fauna,
        x: dx,
        y: findSurfaceY(dx, dz) + 0.2,
        z: dz,
      });
    }
    const wolfX = cx + 24;
    const wolfZ = cz - 26;
    spawnActor(this.pool, {
      name: "Grey Wolf",
      species: Species.Wolf,
      faction: Faction.Fauna,
      x: wolfX,
      y: findSurfaceY(wolfX, wolfZ) + 0.2,
      z: wolfZ,
    });
    const hyenaX = cx + 34;
    const hyenaZ = cz - 20;
    spawnActor(this.pool, {
      name: "Spotted Hyena",
      species: Species.Hyena,
      faction: Faction.Fauna,
      x: hyenaX,
      y: findSurfaceY(hyenaX, hyenaZ) + 0.2,
      z: hyenaZ,
    });
    const mamX = cx + 22;
    const mamZ = cz + 26;
    spawnActor(this.pool, {
      name: "Steppe Mammoth",
      species: Species.Mammoth,
      faction: Faction.Fauna,
      x: mamX,
      y: findSurfaceY(mamX, mamZ) + 0.2,
      z: mamZ,
    });
  }

  /** Single-player convenience wrapper (routes to playerId = "local"). */
  submitPlayerAction(action: PlayerAction): void {
    this.submitAction("local", action);
  }

  /** Multiplayer-ready action submission routed by playerId -> entityId. */
  submitAction(playerId: string, action: PlayerAction): void {
    this.actionQueue.push({ playerId, action });
  }

  /** Kills any actor and handles ironman PLAYER -> heir possession transfer. */
  killActor(entityId: number): LineageTransferResult {
    const res = killActorAndHandleLineage(this.pool, entityId);
    if (res.transferred) {
      this.log("lineage_transfer", `Control transferred from #${res.previousPlayerId} to heir #${res.newPlayerId}`);
    } else if (res.lineageExtinct) {
      this.log("lineage_extinct", `Player #${res.previousPlayerId} died with no eligible heir`);
    }
    return res;
  }

  /** Advances the simulation by exactly one fixed 20 Hz tick. */
  step(): void {
    advanceClock(this.clock, this.prng);
    this.metrics.totalTicks++;
    this.processActionQueue();
    this.stepHearths();
    stepWorldCraftProcesses(this.overlays, this.items, this.clock.tick);
    pruneExpiredUtterances(this.comms, this.clock.tick);

    // 1 Hz seasonal resource ecology, structural decay, aging/reproduction, exogamy, & autonomous band survival
    if ((this.clock.tick % 20) === 0) {
      stepResourceEcology(this.resources, this.clock.season);
      const collapsed = stepStructureDecay(this.buffers, this.chunks, this.overlays, this.clock.weather, 1.0);
      if (collapsed > 0) {
        this.metrics.structuresCollapsed += collapsed;
      }
      stepAgingAndReproduction(this.pool, this.clock, this.social, this.prng, (id) => this.killActor(id));
      stepPatrilocalExogamy(
        this.pool,
        this.social,
        this.tribes,
        this.clock,
        this.prng,
        this.campCenter,
        this.northCorridor,
      );
      if (this.enableAutonomousSurvival) {
        stepAutonomousBandDecisions({
          buffers: this.buffers,
          chunks: this.chunks,
          pool: this.pool,
          clock: this.clock,
          overlays: this.overlays,
          resources: this.resources,
          items: this.items,
          social: this.social,
          memories: this.memories,
          comms: this.comms,
          prng: this.prng,
          huntSquads: this.huntSquads,
          campCenter: this.campCenter,
          metrics: this.metrics,
          tribes: this.tribes,
          consumeHeldFood: (actorId, slot) => this.consumeHeldFood(actorId, slot),
        });
      }
    }

    // Track hearth uptime metric
    for (const h of this.overlays.hearths.values()) {
      if (h.lit) {
        this.metrics.hearthLitTicks++;
        break;
      }
    }

    // AI & Ecology
    stepHuntSquads(this.pool, this.huntSquads);
    stepHominidUtilityAi(
      this.pool,
      this.clock,
      this.overlays,
      this.huntSquads,
      this.campCenter,
      this.social,
      this.metrics,
    );
    stepFaunaEcology(this.buffers, this.pool, this.clock);
    const hostileTribe = selectHostileTribe(this.tribes);
    stepExternalAggressors(
      this.pool,
      this.clock,
      this.overlays,
      this.aggressors,
      this.campCenter,
      this.northCorridor,
      this.items,
      hostileTribe ? hostileTribe.id : 0,
    );

    // Swept AABB physics (Y -> X -> Z) + water buoyancy/drag + AI & animal water aversion
    for (const actor of this.pool.records.values()) {
      if (!actor.alive) continue;
      const id = actor.id;
      const fx = Math.floor(this.pool.x[id]!);
      const fy = Math.floor(this.pool.y[id]!);
      const fz = Math.floor(this.pool.z[id]!);
      const feetBlock = getBlockId(this.buffers, fx, fy, fz);
      const belowBlock = getBlockId(this.buffers, fx, fy - 1, fz);
      const waistBlock = getBlockId(this.buffers, fx, Math.floor(this.pool.y[id]! + this.pool.height[id]! * 0.55), fz);
      const inWater = (feetBlock === BlockId.Water || waistBlock === BlockId.Water) && belowBlock !== BlockId.LogCrossing;

      // Universal AI & animal water awareness: skirt around water on land, swim to nearest bank if immersed
      if (actor.controller !== ControllerKind.Player) {
        this.applyAiWaterAwareness(id, inWater, waistBlock === BlockId.Water);
      }

      if (inWater) {
        // Horizontal water drag and buoyancy counteracting gravity
        this.pool.vx[id] = this.pool.vx[id]! * 0.68;
        this.pool.vz[id] = this.pool.vz[id]! * 0.68;
        // Buoyancy cancels most of gravity so entities tread/sink slowly instead of plummeting
        this.pool.vy[id] = Math.max(-1.6, Math.min(4.6, this.pool.vy[id]! + 1.05));
      }

      readPhysicsBodyInto(this.pool, id, this.scratchBody);
      stepSweptAABB(this.buffers, this.scratchBody);
      writePhysicsBody(this.pool, id, this.scratchBody);

      // Ground/water/air horizontal damping so knockback impulses settle cleanly instead of sliding indefinitely
      const damp = inWater ? 0.76 : this.scratchBody.grounded ? 0.72 : 0.92;
      const nvx = this.pool.vx[id]! * damp;
      const nvz = this.pool.vz[id]! * damp;
      this.pool.vx[id] = Math.abs(nvx) < 0.05 ? 0 : nvx;
      this.pool.vz[id] = Math.abs(nvz) < 0.05 ? 0 : nvz;
    }

    // Survival, micro-climate, bleeding & deaths
    const newlyDead = stepSurvival(this.buffers, this.pool, this.clock, this.overlays);
    for (const deadId of newlyDead) {
      this.killActor(deadId);
    }
    // Safety net: ensure no player controller ever remains bound to a dead actor
    for (const pid of Array.from(this.pool.controlledEntities.values())) {
      const controlled = this.pool.records.get(pid);
      if (controlled && !controlled.alive) {
        this.killActor(pid);
      }
    }

    // Social graph & hearth gossip at 2 Hz (every 10 ticks)
    if ((this.clock.tick % 10) === 0) {
      const gossipCount = stepHearthGossip(this.pool, this.overlays, this.social, this.memories);
      if (gossipCount > 0) {
        this.log("gossip", `${gossipCount} memory transfer(s) around lit hearths`);
      }
      this.checkStolenItemsInLOS();
      decayBloodDecals(this.overlays, this.clock.tick);
    }
  }

  stepMany(ticks: number): void {
    for (let i = 0; i < ticks; i++) {
      this.step();
    }
  }

  /**
   * Consumes an edible item held in `slot` (or MainHand/OffHand by default).
   * Feeds both the hidden opaque nutrition engine and the decoupled psychological variety system,
   * applying a 1.4x social-feasting bonus when eating near a lit hearth with a trusted bandmate.
   */
  consumeHeldFood(actorId: number, slot?: EquipSlot): MealPsychologicalOutcome | null {
    const actor = this.pool.records.get(actorId);
    if (!actor || !actor.alive) return null;

    const candidateSlots: EquipSlot[] = slot !== undefined
      ? [slot]
      : [EquipSlot.MainHand, EquipSlot.OffHand];

    let chosenSlot: EquipSlot | null = null;
    for (const s of candidateSlots) {
      const it = actor.inventory.slots[s];
      if (it && isEdibleFood(it.typeId)) {
        chosenSlot = s;
        break;
      }
    }
    if (chosenSlot === null) return null;

    const item = actor.inventory.slots[chosenSlot]!;
    if (!ingestFood(actor.nutrition, item)) return null;

    // Check hearth social feasting (within 6 voxels of a lit hearth + >=1 trusted peer nearby)
    const ax = this.pool.x[actorId]!;
    const ay = this.pool.y[actorId]!;
    const az = this.pool.z[actorId]!;
    let nearLitHearth = false;
    for (const h of this.overlays.hearths.values()) {
      if (!h.lit) continue;
      if ((ax - h.x) ** 2 + (ay - h.y) ** 2 + (az - h.z) ** 2 <= 36) {
        nearLitHearth = true;
        break;
      }
    }

    const trustedCompanions: number[] = [];
    if (nearLitHearth && actor.humanIndex >= 0) {
      for (const peer of this.pool.records.values()) {
        if (!peer.alive || peer.id === actorId || peer.species !== Species.Human || peer.humanIndex < 0) continue;
        const distSq = (this.pool.x[peer.id]! - ax) ** 2 + (this.pool.z[peer.id]! - az) ** 2;
        if (distSq > 36) continue;
        const trust = getAffinity(this.social, actor.humanIndex, peer.humanIndex) +
          getKinship(this.social, actor.humanIndex, peer.humanIndex);
        if (trust >= 10) {
          trustedCompanions.push(peer.humanIndex);
        }
      }
    }

    const socialFeast = nearLitHearth && trustedCompanions.length > 0;
    const outcome = recordSensoryConsumption(
      actor.foodPsych,
      item.typeId,
      this.clock.tick,
      socialFeast,
      actor.foodPreferences,
    );

    this.pool.morale[actorId] = Math.max(0, Math.min(100, this.pool.morale[actorId]! + outcome.moraleDelta));
    actor.stress = Math.max(0, Math.min(100, actor.stress + outcome.stressDelta));

    if (socialFeast && actor.humanIndex >= 0) {
      for (const peerIdx of trustedCompanions) {
        adjustAffinity(this.social, actor.humanIndex, peerIdx, 3);
        adjustAffinity(this.social, peerIdx, actor.humanIndex, 3);
      }
    }

    actor.inventory.slots[chosenSlot] = null;
    return outcome;
  }

  private processActionQueue(): void {
    while (this.actionQueue.length > 0) {
      const env = this.actionQueue.shift()!;
      const pid = this.pool.controlledEntities.get(env.playerId) ?? (env.playerId === "local" ? this.pool.playerEntityId : 0);
      const player = pid > 0 ? this.pool.records.get(pid) : undefined;
      if (!player || !player.alive) continue;

      const act = env.action;
      switch (act.type) {
        case "move": {
          const mult = getSprintSpeedMultiplier(player.inventory);
          this.pool.vx[pid] = act.vx * mult;
          this.pool.vz[pid] = act.vz * mult;
          if (act.stealth !== undefined) player.stealth = act.stealth;
          if (act.jump) {
            const pfx = Math.floor(this.pool.x[pid]!);
            const pfy = Math.floor(this.pool.y[pid]!);
            const pfz = Math.floor(this.pool.z[pid]!);
            const inWater =
              getBlockId(this.buffers, pfx, pfy, pfz) === BlockId.Water ||
              getBlockId(this.buffers, pfx, Math.floor(this.pool.y[pid]! + 0.8), pfz) === BlockId.Water;
            if (inWater) {
              this.pool.vy[pid] = Math.max(this.pool.vy[pid]!, 4.2);
              this.pool.grounded[pid] = 0;
            } else if (this.pool.grounded[pid] === 1) {
              this.pool.vy[pid] = 9.2;
              this.pool.grounded[pid] = 0;
            }
          }
          break;
        }
        case "attack": {
          const res = executeAttack(this.pool, pid, act.targetEntityId, (id) => this.killActor(id));
          // Symmetric outward hostility update on attacker's social row
          if (res.hit && player.humanIndex >= 0) {
            const target = this.pool.records.get(act.targetEntityId);
            if (target && target.humanIndex >= 0) {
              adjustAffinity(this.social, player.humanIndex, target.humanIndex, -25);
              adjustAffinity(this.social, target.humanIndex, player.humanIndex, -35);
            }
          }
          break;
        }
        case "hunt_rally": {
          const members = [pid, ...act.recruitIds.filter((id) => id !== pid)];
          const squad = createHuntSquad(this.pool, this.clock, act.targetEntityId, members);
          this.huntSquads.push(squad);
          this.log("hunt_rally", `Squad of ${members.length} rallied on target #${act.targetEntityId}`);
          break;
        }
        case "share_meat": {
          // Symmetric outward warmth update on giver's row + local salient event
          if (player.humanIndex >= 0) {
            const recipient = this.pool.records.get(act.recipientId);
            if (recipient && recipient.humanIndex >= 0) {
              adjustAffinity(this.social, player.humanIndex, recipient.humanIndex, 10);
            }
          }
          emitLocalSalientEvent(
            this.buffers,
            this.pool,
            this.social,
            this.memories,
            SalientEventKind.ShareMeat,
            pid,
            act.recipientId,
            this.clock.tick,
            18,
            8,
          );
          break;
        }
        case "communicate": {
          emitProtoUtterance(
            this.comms,
            this.buffers,
            this.pool,
            this.social,
            this.memories,
            pid,
            act.tokens,
            this.clock.tick,
            act.subjectEntityId ?? 0,
          );
          break;
        }
        case "craft_hands": {
          performTwoHandCraft(this.items, player.inventory, pid);
          break;
        }
        case "craft_world": {
          startWorldCraftProcess(
            this.buffers,
            this.overlays,
            player.inventory,
            pid,
            act.targetX,
            act.targetY,
            act.targetZ,
            this.clock.tick,
          );
          break;
        }
        case "eat": {
          this.consumeHeldFood(pid, act.slot);
          break;
        }
        case "dig": {
          digSoftEarth(this.buffers, this.chunks, this.overlays, act.x, act.y, act.z);
          break;
        }
        case "build": {
          const built = buildStructure(
            this.buffers,
            this.chunks,
            this.overlays,
            act.kind,
            act.x,
            act.y,
            act.z,
            pid,
            0,
            this.clock.tick,
          );
          if (built.ok) {
            applyStructureMaintenanceGratitude(this.pool, this.social, pid, act.x, act.z);
            this.metrics.structuresBuilt++;
          }
          break;
        }
        case "repair": {
          if (repairStructure(this.overlays, act.x, act.y, act.z, this.clock.tick)) {
            applyStructureMaintenanceGratitude(this.pool, this.social, pid, act.x, act.z);
            this.metrics.structuresRepaired++;
          }
          break;
        }
        case "take_from_storage": {
          const node = this.overlays.storageNodes.get(act.storageVoxelIndex);
          if (node) {
            const res = takeFromStorage(
              this.buffers,
              this.pool,
              this.social,
              this.memories,
              node,
              pid,
              act.itemId,
              this.clock.tick,
            );
            if (res.item) {
              equipItem(player.inventory, EquipSlot.OffHand, res.item);
            }
          }
          break;
        }
        case "inspect_storage": {
          const node = this.overlays.storageNodes.get(act.storageVoxelIndex);
          if (node) {
            inspectStorageNode(this.pool, this.social, this.memories, node, pid, this.clock.tick);
          }
          break;
        }
        case "tend_hearth": {
          const hearth = this.overlays.hearths.get(act.hearthVoxelIndex);
          if (hearth) {
            hearth.fuelTicks += act.fuelTicks;
            if (!hearth.lit && hearth.fuelTicks > 0) {
              hearth.lit = true;
              setVoxelAndRelight(this.buffers, this.chunks, hearth.x, hearth.y, hearth.z, BlockId.HearthLit);
            }
          }
          break;
        }
        case "unequip": {
          unequipItem(player.inventory, act.slot);
          break;
        }
        case "expel_suitor": {
          if (expelForeignSuitor(this.pool, this.tribes, act.suitorEntityId, this.clock.tick)) {
            this.log("suitor_expelled", `Player #${pid} expelled foreign suitor #${act.suitorEntityId}`);
          }
          break;
        }
        case "tend_wounds": {
          const cared = tendInjuredActor(this.pool, this.social, pid, act.patientEntityId, true);
          if (cared.tended) {
            this.metrics.woundsTended++;
            this.log("tend_wounds", `Player #${pid} tended wounds of #${act.patientEntityId}`);
          }
          break;
        }
      }
    }
  }

  private stepHearths(): void {
    for (const hearth of this.overlays.hearths.values()) {
      if (!hearth.lit) continue;
      const burnRate = getHearthBurnRate(this.buffers, this.clock, hearth);
      hearth.fuelTicks -= burnRate;
      if (hearth.fuelTicks <= 0) {
        hearth.fuelTicks = 0;
        hearth.lit = false;
        setVoxelAndRelight(this.buffers, this.chunks, hearth.x, hearth.y, hearth.z, BlockId.HearthUnlit);
        this.log("hearth_out", `Hearth at (${hearth.x},${hearth.y},${hearth.z}) burned out`);
      }
    }
  }

  private checkStolenItemsInLOS(): void {
    // O(H) pre-filter: only check owners whose items are actually being carried by someone else
    for (const suspect of this.pool.records.values()) {
      if (!suspect.alive || suspect.species !== Species.Human) continue;
      for (const item of suspect.inventory.slots) {
        if (!item || item.ownerId === 0 || item.ownerId === suspect.id) continue;
        checkVisualStolenItemDetection(
          this.buffers,
          this.pool,
          this.social,
          this.memories,
          item.ownerId,
          suspect.id,
          this.clock.tick,
        );
      }
    }
  }

  /**
   * Universal water awareness for all non-player actors (bandmates, raiders, herbivores, predators):
   * - On dry land: probes ahead for BlockId.Water (respecting LogCrossing bridges) and steers along the bank.
   * - In water: swims upward to stay afloat and steers toward the nearest dry bank to climb out.
   */
  private applyAiWaterAwareness(id: number, inWater: boolean, waistInWater: boolean): void {
    const x = this.pool.x[id]!;
    const y = this.pool.y[id]!;
    const z = this.pool.z[id]!;
    const vx = this.pool.vx[id]!;
    const vz = this.pool.vz[id]!;
    const fy = Math.floor(y);

    const isWaterHazard = (wx: number, wz: number): boolean => {
      const ix = Math.floor(wx);
      const iz = Math.floor(wz);
      const b0 = getBlockId(this.buffers, ix, fy, iz);
      const bm1 = getBlockId(this.buffers, ix, fy - 1, iz);
      if (b0 === BlockId.LogCrossing || bm1 === BlockId.LogCrossing) return false;
      if (b0 === BlockId.Water || bm1 === BlockId.Water) return true;
      if (b0 === BlockId.Air && bm1 === BlockId.Air) {
        return getBlockId(this.buffers, ix, fy - 2, iz) === BlockId.Water;
      }
      return false;
    };

    if (inWater) {
      // Actively swim upward so AI & animals never passively sink and drown
      if (waistInWater || this.pool.breath[id]! < 95) {
        this.pool.vy[id] = Math.max(this.pool.vy[id]!, 3.8);
      }
      // Seek nearest dry bank in 8 compass directions
      const speed = Math.max(3.2, Math.hypot(vx, vz));
      for (const dist of [2.5, 5.0, 8.0]) {
        for (let k = 0; k < 8; k++) {
          const ang = (k * Math.PI) / 4;
          const nx = x + Math.cos(ang) * dist;
          const nz = z + Math.sin(ang) * dist;
          const ix = Math.floor(nx);
          const iz = Math.floor(nz);
          const bAt = getBlockId(this.buffers, ix, fy, iz);
          const bAbove = getBlockId(this.buffers, ix, fy + 1, iz);
          const bBelow = getBlockId(this.buffers, ix, fy - 1, iz);
          const isDryBank =
            bAt !== BlockId.Water &&
            bAbove !== BlockId.Water &&
            (isBlockSolid(bBelow) || isBlockSolid(bAt));
          if (isDryBank) {
            this.pool.vx[id] = Math.cos(ang) * speed;
            this.pool.vz[id] = Math.sin(ang) * speed;
            this.pool.yaw[id] = ang;
            return;
          }
        }
      }
      return;
    }

    const speed = Math.hypot(vx, vz);
    if (speed < 0.2) return;
    const dirX = vx / speed;
    const dirZ = vz / speed;
    const probeDist = 1.45;
    if (!isWaterHazard(x + dirX * probeDist, z + dirZ * probeDist)) {
      return;
    }

    // Water directly ahead -> try skirting along the bank at progressive turn angles
    const baseAngle = Math.atan2(dirZ, dirX);
    const offsets = [0.95, -0.95, 1.75, -1.75, 2.45, -2.45];
    for (const off of offsets) {
      const ang = baseAngle + off;
      const cx = Math.cos(ang);
      const cz = Math.sin(ang);
      if (!isWaterHazard(x + cx * probeDist, z + cz * probeDist)) {
        this.pool.vx[id] = cx * speed * 0.85;
        this.pool.vz[id] = cz * speed * 0.85;
        this.pool.yaw[id] = ang;
        return;
      }
    }

    // Cornered by water on all forward/side probes -> stop at the bank
    this.pool.vx[id] = 0;
    this.pool.vz[id] = 0;
  }

  private log(kind: string, detail: string): void {
    this.eventLog.push({ tick: this.clock.tick, kind, detail });
    if (this.eventLog.length > 256) {
      this.eventLog.shift();
    }
  }
}
