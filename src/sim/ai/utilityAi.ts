import { Season, isLeanSeason, isNight, type WorldClockState } from "../clock.ts";
import { executeAttack } from "../entities/combat.ts";
import { CravingCue, evaluateSomaticReport } from "../entities/nutrition.ts";
import {
  ActorState,
  ControllerKind,
  Faction,
  LifeStage,
  Species,
  isHerbivore,
  isPredator,
  type ActorRecord,
  type EntityPool,
} from "../entities/pool.ts";
import { gainSkill } from "../entities/traits.ts";
import { createHuntSquad, type HuntSquad } from "../fauna/huntSquad.ts";
import {
  attemptRelightHearth,
  breakdownCarcassQuarter,
  fieldDressCarcass,
} from "../items/crafting.ts";
import { isEdibleFood } from "../items/food.ts";
import { equipItem, getSprintSpeedMultiplier } from "../items/inventory.ts";
import {
  BAND_COMMONS_OWNER,
  EquipSlot,
  ItemIdAllocator,
  ItemTypeId,
  type ItemInstance,
} from "../items/types.ts";
import type { SeededPRNG } from "../prng.ts";
import {
  INJURY_CARE_MIN_FEELING,
  applyDefenseBonding,
  applyHearthTendingGratitude,
  applyHuntBonding,
  applyStructureMaintenanceGratitude,
  findBondedBuddy,
  giftItemWithBonding,
  isActorInjured,
  tendInjuredActor,
} from "../social/bonding.ts";
import {
  CommToken,
  emitProtoUtterance,
  type CommunicationBus,
} from "../social/communication.ts";
import { getAffinity, getKinship, type SocialGraph } from "../social/graph.ts";
import {
  depositToStorage,
  takeFromStorage,
  type MemoryStore,
} from "../social/memory.ts";
import {
  recordSuitorBrideService,
  type TribeSystemState,
} from "../social/tribes.ts";
import type { WorldBuffers } from "../world/buffers.ts";
import type { ChunkTracker } from "../world/chunks.ts";
import { buildStructure, repairStructure } from "../world/construction.ts";
import {
  StructureKind,
  type HearthNode,
  type StorageNode,
  type WorldOverlays,
} from "../world/overlays.ts";
import {
  forageSeasonalFood,
  harvestWoodFuel,
  type ValleyResourceEcology,
} from "../world/resources.ts";

export interface BandSurvivalMetrics {
  huntsInitiated: number;
  huntsCompleted: number;
  defensesEngaged: number;
  threatsRepelled: number;
  woundsTended: number;
  sharesCount: number;
  theftsCount: number;
  hearthTends: number;
  hearthRelights: number;
  foodsPrepared: number;
  garmentsCrafted: number;
  structuresBuilt: number;
  structuresRepaired: number;
  structuresCollapsed: number;
  hearthLitTicks: number;
  totalTicks: number;
}

export function createBandSurvivalMetrics(): BandSurvivalMetrics {
  return {
    huntsInitiated: 0,
    huntsCompleted: 0,
    defensesEngaged: 0,
    threatsRepelled: 0,
    woundsTended: 0,
    sharesCount: 0,
    theftsCount: 0,
    hearthTends: 0,
    hearthRelights: 0,
    foodsPrepared: 0,
    garmentsCrafted: 0,
    structuresBuilt: 0,
    structuresRepaired: 0,
    structuresCollapsed: 0,
    hearthLitTicks: 0,
    totalTicks: 0,
  };
}

export interface AutonomousAiContext {
  readonly buffers: WorldBuffers;
  readonly chunks: ChunkTracker;
  readonly pool: EntityPool;
  readonly clock: WorldClockState;
  readonly overlays: WorldOverlays;
  readonly resources: ValleyResourceEcology;
  readonly items: ItemIdAllocator;
  readonly social: SocialGraph;
  readonly memories: MemoryStore;
  readonly comms: CommunicationBus;
  readonly prng: SeededPRNG;
  readonly huntSquads: HuntSquad[];
  readonly campCenter: { x: number; y: number; z: number };
  readonly metrics: BandSurvivalMetrics;
  readonly tribes?: TribeSystemState;
  readonly consumeHeldFood: (actorId: number, slot?: EquipSlot) => unknown;
}

/**
 * 20 Hz movement steering & active defense for autonomous Band humans and Suitors
 * not currently controlled by a player or assigned to an active HuntSquad.
 */
export function stepHominidUtilityAi(
  pool: EntityPool,
  clock: Readonly<WorldClockState>,
  overlays: Readonly<WorldOverlays>,
  squads: readonly HuntSquad[],
  campCenter: { x: number; y: number; z: number },
  social?: Readonly<SocialGraph>,
  metrics?: BandSurvivalMetrics,
): void {
  const inSquad = new Set<number>();
  for (const s of squads) {
    for (const m of s.members) inSquad.add(m.entityId);
  }

  let litHearth: { x: number; z: number } | null = null;
  for (const h of overlays.hearths.values()) {
    if (h.lit) {
      litHearth = { x: h.x, z: h.z };
      break;
    }
  }

  // Collect living Band members and active threats near camp or bandmates
  const bandMembers: ActorRecord[] = [];
  const activeThreats: ActorRecord[] = [];
  for (const a of pool.records.values()) {
    if (!a.alive) continue;
    if (a.species === Species.Human && a.faction === Faction.Band) {
      bandMembers.push(a);
    }
  }

  for (const a of pool.records.values()) {
    if (!a.alive) continue;
    const isHostileHuman =
      a.species === Species.Human &&
      ((a.faction === Faction.Warband && a.state !== ActorState.Rout) ||
        (a.faction === Faction.Outcast && a.state === ActorState.Raid));
    const isActivePredator = isPredator(a.species) && a.state !== ActorState.Flee;
    const isRampagingMegafauna = a.species === Species.Mammoth && a.state === ActorState.Combat;

    if (!isHostileHuman && !isActivePredator && !isRampagingMegafauna) continue;

    const ax = pool.x[a.id]!;
    const az = pool.z[a.id]!;
    let threatensCamp = Math.hypot(ax - campCenter.x, az - campCenter.z) <= 28;
    if (!threatensCamp) {
      for (const b of bandMembers) {
        if (Math.hypot(ax - pool.x[b.id]!, az - pool.z[b.id]!) <= 20) {
          threatensCamp = true;
          break;
        }
      }
    }
    if (threatensCamp) {
      activeThreats.push(a);
    }
  }

  const night = isNight(clock);

  for (const actor of pool.records.values()) {
    if (
      !actor.alive ||
      actor.species !== Species.Human ||
      (actor.faction !== Faction.Band && actor.faction !== Faction.Suitor) ||
      actor.controller === ControllerKind.Player ||
      inSquad.has(actor.id)
    ) {
      continue;
    }

    const id = actor.id;
    const speed = 3.6 * getSprintSpeedMultiplier(actor.inventory);

    // 0. Personal self-defense or fleeing when directly attacked (e.g., by a hostile bandmate or player)
    if ((actor.state === ActorState.Combat || actor.state === ActorState.Flee) && actor.targetEntityId > 0) {
      const foe = pool.records.get(actor.targetEntityId);
      if (foe && foe.alive && foe.species === Species.Human && foe.faction === Faction.Band) {
        const dx = pool.x[foe.id]! - pool.x[id]!;
        const dz = pool.z[foe.id]! - pool.z[id]!;
        const dist = Math.hypot(dx, dz) || 1;
        if (actor.state === ActorState.Flee || pool.health[id]! < 30) {
          if (dist < 18) {
            actor.state = ActorState.Flee;
            const fleeSpeed = 5.0 * getSprintSpeedMultiplier(actor.inventory);
            pool.vx[id] = (-dx / dist) * fleeSpeed;
            pool.vz[id] = (-dz / dist) * fleeSpeed;
            pool.yaw[id] = Math.atan2(-dz, -dx);
            continue;
          }
          actor.state = ActorState.Idle;
          actor.targetEntityId = 0;
        } else if (dist <= 16) {
          const combatSpeed = 4.6 * getSprintSpeedMultiplier(actor.inventory);
          steerToward(pool, id, pool.x[foe.id]!, pool.z[foe.id]!, 2.2, combatSpeed);
          if (dist <= 3.1) {
            executeAttack(pool, id, foe.id);
          }
          continue;
        } else {
          actor.state = ActorState.Idle;
          actor.targetEntityId = 0;
        }
      } else if (!foe || !foe.alive) {
        actor.state = ActorState.Idle;
        actor.targetEntityId = 0;
      }
    }

    // 1. Active defense against nearby predators, warbands, outcast raiders, or rampaging mammoths
    if (activeThreats.length > 0) {
      let nearestThreat: ActorRecord | null = null;
      let nearestDist = Number.POSITIVE_INFINITY;
      for (const t of activeThreats) {
        if (!t.alive) continue;
        const d = Math.hypot(pool.x[t.id]! - pool.x[id]!, pool.z[t.id]! - pool.z[id]!);
        if (d < nearestDist) {
          nearestDist = d;
          nearestThreat = t;
        }
      }

      if (nearestThreat) {
        const isVulnerable =
          actor.lifeStage === LifeStage.Infant ||
          actor.lifeStage === LifeStage.Child ||
          pool.health[id]! < 28 ||
          (actor.faction === Faction.Band && actor.personality.boldness < 20 && nearestDist > 6);

        if (isVulnerable) {
          actor.state = ActorState.Flee;
          actor.targetEntityId = nearestThreat.id;
          const safeX = litHearth ? litHearth.x : campCenter.x;
          const safeZ = litHearth ? litHearth.z : campCenter.z;
          steerToward(pool, id, safeX, safeZ, 2.0, speed * 1.15);
        } else {
          actor.state = ActorState.Combat;
          actor.targetEntityId = nearestThreat.id;
          const combatSpeed = 5.0 * getSprintSpeedMultiplier(actor.inventory);
          steerToward(pool, id, pool.x[nearestThreat.id]!, pool.z[nearestThreat.id]!, 2.2, combatSpeed);
          if (nearestDist <= 3.2) {
            const res = executeAttack(pool, id, nearestThreat.id);
            if (metrics && res.hit && (res.targetKilled || nearestThreat.state === ActorState.Flee || nearestThreat.state === ActorState.Rout)) {
              metrics.threatsRepelled++;
            }
          }
        }
        continue;
      }
    }

    // 2. Move toward a cared-for injured/bleeding bandmate to tend their wounds
    if (social && actor.faction === Faction.Band && actor.lifeStage !== LifeStage.Infant && !isActorInjured(pool, id)) {
      let bestPatient: ActorRecord | null = null;
      let bestFeeling = INJURY_CARE_MIN_FEELING - 1;
      for (const peer of bandMembers) {
        if (peer.id === id || !isActorInjured(pool, peer.id)) continue;
        const dist = Math.hypot(pool.x[peer.id]! - pool.x[id]!, pool.z[peer.id]! - pool.z[id]!);
        if (dist > 22) continue;
        const feeling =
          getAffinity(social, actor.humanIndex, peer.humanIndex) +
          getKinship(social, actor.humanIndex, peer.humanIndex);
        if (feeling > bestFeeling) {
          bestFeeling = feeling;
          bestPatient = peer;
        }
      }
      if (bestPatient) {
        actor.state = ActorState.Idle;
        steerToward(pool, id, pool.x[bestPatient.id]!, pool.z[bestPatient.id]!, 2.2, speed * 1.15);
        continue;
      }
    }

    // 3. Normal warmth, monotony-driven foraging, or camp loitering
    const coldNeed = Math.max(0, 36.8 - pool.bodyTempC[id]!) * 40 + (night ? 35 : 0);
    const campNeed = 15;

    if (litHearth && coldNeed >= campNeed) {
      actor.state = ActorState.WarmByHearth;
      steerToward(pool, id, litHearth.x, litHearth.z, 3.2, speed);
    } else if (!night && actor.foodPsych.monotony >= 60) {
      // Chronic monotony pushes AI hominids to range further from camp seeking novel foods
      actor.state = ActorState.Forage;
      // Bonded pair-foraging: stick near buddy if one is also out foraging
      const buddy = actor.buddyEntityId > 0 ? pool.records.get(actor.buddyEntityId) : undefined;
      if (buddy && buddy.alive && buddy.state === ActorState.Forage && buddy.id < actor.id) {
        steerToward(pool, id, pool.x[buddy.id]!, pool.z[buddy.id]!, 2.2, speed);
      } else {
        const angle = (actor.id * 2.39996) % (Math.PI * 2);
        const targetX = campCenter.x + Math.cos(angle) * 42;
        const targetZ = campCenter.z + Math.sin(angle) * 42;
        steerToward(pool, id, targetX, targetZ, 2.0, speed);
      }
    } else {
      actor.state = ActorState.Idle;
      steerToward(pool, id, campCenter.x, campCenter.z, 14, speed);
    }
  }
}

function steerToward(
  pool: EntityPool,
  id: number,
  tx: number,
  tz: number,
  stopDist: number,
  speed: number,
): void {
  const dx = tx - pool.x[id]!;
  const dz = tz - pool.z[id]!;
  const dist = Math.hypot(dx, dz);
  if (dist > stopDist) {
    pool.vx[id] = (dx / dist) * speed;
    pool.vz[id] = (dz / dist) * speed;
    pool.yaw[id] = Math.atan2(dz, dx);
  } else {
    pool.vx[id] = 0;
    pool.vz[id] = 0;
  }
}

/**
 * 1 Hz closed-loop autonomous Band survival decisions:
 * hearth tending/relighting, eating/sharing/pilfering, seasonal foraging & preservation,
 * winter hide clothing crafting, carcass breakdown, autonomous HuntSquad recruitment,
 * and nightly hearth grooming.
 */
export function stepAutonomousBandDecisions(ctx: AutonomousAiContext): void {
  const { pool, clock, overlays, resources, items, social, memories, comms, prng, metrics } = ctx;

  // Locate primary hearth & communal cache
  let primaryHearth: HearthNode | null = null;
  for (const h of overlays.hearths.values()) {
    primaryHearth = h;
    break;
  }
  let commonsCache: StorageNode | null = null;
  for (const s of overlays.storageNodes.values()) {
    if (s.ownerId === BAND_COMMONS_OWNER) {
      commonsCache = s;
      break;
    }
  }

  const bandHumans: ActorRecord[] = [];
  for (const a of pool.records.values()) {
    if (a.alive && a.species === Species.Human && a.faction === Faction.Band) {
      bandHumans.push(a);
    }
  }
  if (bandHumans.length === 0) return;

  const night = isNight(clock);
  const lean = isLeanSeason(clock);

  // Abort active AI hunts if camp has a hearth and night falls or hunters get hypothermic
  if (primaryHearth) {
    for (let s = ctx.huntSquads.length - 1; s >= 0; s--) {
      const squad = ctx.huntSquads[s]!;
      const hasPlayer = squad.members.some((m) => pool.records.get(m.entityId)?.controller === ControllerKind.Player);
      if (hasPlayer) continue;
      const anyFreezing = squad.members.some((m) => (pool.bodyTempC[m.entityId] ?? 37) < 35.2);
      if (night || anyFreezing) {
        ctx.huntSquads.splice(s, 1);
      }
    }
  }

  // 1. Butcher any unbutchered dead herbivores and reward squadmates
  for (const carcass of pool.records.values()) {
    if (!carcass.alive && isHerbivore(carcass.species) && !carcass.butchered) {
      carcass.butchered = true;
      metrics.huntsCompleted++;

      // Find nearest living band hunters to credit bonding & breakdown
      const nearbyHunters = bandHumans
        .filter((h) => Math.hypot(pool.x[h.id]! - pool.x[carcass.id]!, pool.z[h.id]! - pool.z[carcass.id]!) < 45)
        .slice(0, 4);
      if (nearbyHunters.length >= 2) {
        applyHuntBonding(pool, social, nearbyHunters.map((h) => h.id));
      }

      const butcher = nearbyHunters[0] ?? bandHumans[0]!;
      const quarters = fieldDressCarcass(items, butcher.id, BAND_COMMONS_OWNER, carcass.quartersYield);
      for (const q of quarters) {
        const owner = butcher.personality.generosity >= 40 ? BAND_COMMONS_OWNER : butcher.id;
        const parts = breakdownCarcassQuarter(items, q, butcher.id, owner, true, butcher.skills.foodPrep);
        for (const p of parts) {
          if (commonsCache) {
            // Preserve/smoke meat & wrap marrow bones in Autumn/Winter when hearth is lit
            if (p.typeId === ItemTypeId.RawMeat && primaryHearth?.lit) {
              const cookedType = lean ? ItemTypeId.SmokedMeat : ItemTypeId.CookedMeat;
              depositToStorage(commonsCache, butcher.id, items.create(cookedType, owner, butcher.id));
              metrics.foodsPrepared++;
            } else if (p.typeId === ItemTypeId.MarrowBone) {
              const boneType = lean ? ItemTypeId.WrappedMarrowBone : ItemTypeId.CrackedMarrow;
              depositToStorage(commonsCache, butcher.id, items.create(boneType, owner, butcher.id));
              metrics.foodsPrepared++;
            } else {
              depositToStorage(commonsCache, butcher.id, p);
            }
          }
        }
      }
      gainSkill(butcher.skills, "hunting", 3);
      gainSkill(butcher.skills, "foodPrep", 2);
    }
  }

  // 2. Per-actor autonomous survival loop (AI humans only)
  for (const actor of bandHumans) {
    if (actor.controller === ControllerKind.Player) continue;
    const id = actor.id;

    // Refresh bonded pair-foraging buddy
    actor.buddyEntityId = findBondedBuddy(pool, social, id);

    // A. Hearth relighting & fuel tending (requires communal generosity AND reciprocal trust — fractious bands shirk!)
    if (primaryHearth) {
      let incomingSum = 0;
      let peerCount = 0;
      for (const p of bandHumans) {
        if (p.id !== id) {
          incomingSum += getAffinity(social, p.humanIndex, actor.humanIndex);
          peerCount++;
        }
      }
      const meanIncoming = peerCount > 0 ? incomingSum / peerCount : 0;
      const willingForCommunalFire =
        (actor.personality.generosity >= 45 && meanIncoming >= -5) ||
        (meanIncoming >= 15 && actor.personality.generosity >= 30);

      if (!primaryHearth.lit) {
        if (willingForCommunalFire && harvestWoodFuel(resources)) {
          if (attemptRelightHearth(ctx.buffers, ctx.chunks, primaryHearth, actor.skills.firecraft, clock.ambientTempC, prng, 1800)) {
            gainSkill(actor.skills, "firecraft", 4);
            applyHearthTendingGratitude(pool, social, id, primaryHearth.x, primaryHearth.z);
            metrics.hearthRelights++;
          }
        }
      } else if (primaryHearth.fuelTicks < 1400 && willingForCommunalFire) {
        const dutyChance = (actor.personality.generosity + actor.skills.firecraft) / 360;
        if (prng.chance(dutyChance) && harvestWoodFuel(resources)) {
          primaryHearth.fuelTicks += 1400;
          gainSkill(actor.skills, "firecraft", 1.5);
          applyHearthTendingGratitude(pool, social, id, primaryHearth.x, primaryHearth.z);
          metrics.hearthTends++;
        }
      }
    }

    // B. Eating when hungry or craving fat/fresh nutrients
    const somatic = evaluateSomaticReport(actor.nutrition, pool.bodyTempC[id]!);
    const hungry =
      actor.nutrition.shortEnergy < 1150 ||
      somatic.craving === CravingCue.CravingFat ||
      somatic.craving === CravingCue.CravingFresh;

    if (hungry && commonsCache && commonsCache.items.length > 0) {
      const meal = selectBestMealFromCache(commonsCache, actor, somatic.craving);
      if (meal) {
        const isOwnedByOther = meal.ownerId !== BAND_COMMONS_OWNER && meal.ownerId !== id;
        if (!isOwnedByOther || actor.personality.generosity < 38 || actor.stress > 55) {
          const taken = takeFromStorage(
            ctx.buffers,
            pool,
            social,
            memories,
            commonsCache,
            id,
            meal.itemId,
            clock.tick,
          );
          if (taken.isTheft) metrics.theftsCount++;
          if (taken.item) {
            const prepared = prepareHeldFoodIfNeeded(taken.item, primaryHearth?.lit ?? false, items, actor, metrics);
            actor.inventory.slots[EquipSlot.OffHand] = prepared;
            ctx.consumeHeldFood(id, EquipSlot.OffHand);
          }
        }
      }
    }

    // C. Winter hide clothing crafting (when hides sit in camp cache and actor lacks insulation)
    if (lean && commonsCache) {
      const missingSlot =
        !actor.inventory.slots[EquipSlot.Torso] ? EquipSlot.Torso :
        !actor.inventory.slots[EquipSlot.Head] ? EquipSlot.Head :
        !actor.inventory.slots[EquipSlot.Legs] ? EquipSlot.Legs :
        null;
      if (missingSlot !== null) {
        const hideIdx = commonsCache.items.findIndex((it) => it.typeId === ItemTypeId.RawHide || it.typeId === ItemTypeId.CuredHide);
        if (hideIdx !== -1) {
          commonsCache.items.splice(hideIdx, 1);
          const garmentType =
            missingSlot === EquipSlot.Head ? ItemTypeId.HideHood :
            missingSlot === EquipSlot.Legs ? ItemTypeId.HideLeggings :
            ItemTypeId.FurTunic;
          const garment = items.create(garmentType, id, id);
          equipItem(actor.inventory, missingSlot, garment);
          gainSkill(actor.skills, "foodPrep", 2);
          metrics.garmentsCrafted++;
        }
      }
    }

    // D. Daytime seasonal foraging, preparation, sharing/gifting, and caching
    if (!night) {
      const hasDiggingStick = actor.inventory.slots[EquipSlot.MainHand]?.typeId === ItemTypeId.DiggingStick;
      const hasTorch = actor.inventory.slots[EquipSlot.OffHand]?.typeId === ItemTypeId.Torch;
      if (prng.chance(0.32)) {
        const found = forageSeasonalFood(
          resources,
          items,
          prng,
          clock.season,
          id,
          actor.skills.foraging,
          hasDiggingStick,
          hasTorch,
        );
        if (found) {
          gainSkill(actor.skills, "foraging", 1.2);
          const prepared = prepareHeldFoodIfNeeded(found, primaryHearth?.lit ?? false, items, actor, metrics);

          // Generous hominids share/gift directly to a hungry peer or deposit to BAND_COMMONS
          const hungryPeer = bandHumans.find(
            (p) => p.id !== id && p.nutrition.shortEnergy < 1200,
          );
          if (hungryPeer && actor.personality.generosity >= 45) {
            const peerSomatic = evaluateSomaticReport(hungryPeer.nutrition, pool.bodyTempC[hungryPeer.id]!);
            const matchesCraving = peerSomatic.craving !== CravingCue.None;
            giftItemWithBonding(pool, social, id, hungryPeer.id, prepared, matchesCraving);
            hungryPeer.inventory.slots[EquipSlot.OffHand] = prepared;
            ctx.consumeHeldFood(hungryPeer.id, EquipSlot.OffHand);
            metrics.sharesCount++;
          } else if (commonsCache) {
            prepared.ownerId = actor.personality.generosity >= 42 ? BAND_COMMONS_OWNER : id;
            depositToStorage(commonsCache, id, prepared);
            if (prepared.ownerId === BAND_COMMONS_OWNER) {
              actor.laborContribution += 2;
            }
          }
        }
      }
    }

    // E. Nightly hearth grooming (builds strong positive bonds for sociable bands)
    if (night && primaryHearth?.lit && actor.personality.sociability >= 42 && prng.chance(0.18)) {
      const partner = bandHumans.find(
        (p) =>
          p.id !== id &&
          getAffinity(social, actor.humanIndex, p.humanIndex) >= -5 &&
          Math.hypot(pool.x[p.id]! - primaryHearth!.x, pool.z[p.id]! - primaryHearth!.z) <= 8,
      );
      if (partner) {
        emitProtoUtterance(comms, ctx.buffers, pool, social, memories, id, [CommToken.Groom, CommToken.Self], clock.tick, partner.id);
      }
    }

    // F. Communal camp construction & maintenance (windbreak, lean-to canopy, bedding)
    if (!night && primaryHearth && actor.personality.generosity >= 45 && prng.chance(0.12)) {
      // Repair any degrading camp structure first (integrity < 120)
      let repaired = false;
      for (const rec of overlays.structures.values()) {
        if (rec.integrity < 120) {
          if (repairStructure(overlays, rec.x, rec.y, rec.z, clock.tick)) {
            applyStructureMaintenanceGratitude(pool, social, id, rec.x, rec.z);
            metrics.structuresRepaired++;
            repaired = true;
            break;
          }
        }
      }

      // Otherwise build basic camp shelter around hearth if missing (windbreak + hearth roof + bedding)
      if (!repaired && overlays.structures.size < 4) {
        const hx = primaryHearth.x;
        const hy = primaryHearth.y;
        const hz = primaryHearth.z;
        const plans: Array<[StructureKind, number, number, number]> = [
          [StructureKind.DryStoneWall, hx - 1, hy, hz],
          [StructureKind.DryStoneWall, hx - 1, hy + 1, hz],
          [StructureKind.LeanToCanopy, hx, hy + 2, hz],
          [StructureKind.Bedding, hx + 1, hy, hz],
        ];
        for (const [kind, sx, sy, sz] of plans) {
          const built = buildStructure(
            ctx.buffers,
            ctx.chunks,
            overlays,
            kind,
            sx,
            sy,
            sz,
            id,
            BAND_COMMONS_OWNER,
            clock.tick,
          );
          if (built.ok) {
            applyStructureMaintenanceGratitude(pool, social, id, sx, sz);
            metrics.structuresBuilt++;
            break;
          }
        }
      }
    }

    // G. Child hearth-observation learning from skilled Adults & Elders
    if (actor.lifeStage === LifeStage.Child && primaryHearth?.lit && prng.chance(0.25)) {
      const mentor = bandHumans.find(
        (m) =>
          m.id !== id &&
          (m.lifeStage === LifeStage.Adult || m.lifeStage === LifeStage.Elder) &&
          Math.hypot(pool.x[m.id]! - pool.x[id]!, pool.z[m.id]! - pool.z[id]!) <= 10,
      );
      if (mentor) {
        const boost = mentor.lifeStage === LifeStage.Elder ? 1.5 : 1.0;
        if (mentor.skills.foraging > actor.skills.foraging) gainSkill(actor.skills, "foraging", boost);
        if (mentor.skills.firecraft > actor.skills.firecraft) gainSkill(actor.skills, "firecraft", boost);
        if (mentor.skills.foodPrep > actor.skills.foodPrep) gainSkill(actor.skills, "foodPrep", boost);
      }
    }

    // H. Care for injured or bleeding bandmates according to social feeling (affinity + kinship >= 5)
    if (actor.lifeStage !== LifeStage.Infant && actor.state !== ActorState.Combat && !isActorInjured(pool, id)) {
      let bestPatient: ActorRecord | null = null;
      let bestFeeling = INJURY_CARE_MIN_FEELING - 1;
      for (const peer of bandHumans) {
        if (peer.id === id || !isActorInjured(pool, peer.id)) continue;
        const dist = Math.hypot(pool.x[peer.id]! - pool.x[id]!, pool.z[peer.id]! - pool.z[id]!);
        if (dist > 5.0) continue;
        const feeling =
          getAffinity(social, actor.humanIndex, peer.humanIndex) +
          getKinship(social, actor.humanIndex, peer.humanIndex);
        if (feeling > bestFeeling) {
          bestFeeling = feeling;
          bestPatient = peer;
        }
      }
      if (bestPatient) {
        const res = tendInjuredActor(pool, social, id, bestPatient.id, false);
        if (res.tended) {
          metrics.woundsTended++;
          gainSkill(actor.skills, "foodPrep", 1.0);
          // Also feed the injured bandmate from camp cache if they are hungry
          if (bestPatient.nutrition.shortEnergy < 1300 && commonsCache && commonsCache.items.length > 0) {
            const meal = selectBestMealFromCache(commonsCache, bestPatient, CravingCue.None);
            if (meal && (meal.ownerId === BAND_COMMONS_OWNER || meal.ownerId === id)) {
              const taken = takeFromStorage(ctx.buffers, pool, social, memories, commonsCache, id, meal.itemId, clock.tick);
              if (taken.item) {
                const prepared = prepareHeldFoodIfNeeded(taken.item, primaryHearth?.lit ?? false, items, actor, metrics);
                bestPatient.inventory.slots[EquipSlot.OffHand] = prepared;
                ctx.consumeHeldFood(bestPatient.id, EquipSlot.OffHand);
                metrics.sharesCount++;
              }
            }
          }
        }
      }
    }
  }

  // 2a. Active defense alarm & cooperative defense bonding when bandmates fight off threats
  const activeDefenders = bandHumans.filter((a) => a.state === ActorState.Combat && a.targetEntityId > 0);
  if (activeDefenders.length > 0) {
    metrics.defensesEngaged++;
    const caller = activeDefenders[0]!;
    emitProtoUtterance(
      comms,
      ctx.buffers,
      pool,
      social,
      memories,
      caller.id,
      [CommToken.Alarm, CommToken.Predator],
      clock.tick,
      caller.targetEntityId,
    );
    if (activeDefenders.length >= 2) {
      applyDefenseBonding(pool, social, activeDefenders.map((d) => d.id));
    }
  }

  // 2b. Visiting foreign male Suitors perform bride-service labor (or camp defense!) alongside the Band
  if (ctx.tribes) {
    const suitors: ActorRecord[] = [];
    for (const a of pool.records.values()) {
      if (a.alive && a.species === Species.Human && a.faction === Faction.Suitor) {
        suitors.push(a);
      }
    }
    for (const suitor of suitors) {
      let laborCredited = 0;
      if (suitor.state === ActorState.Combat && suitor.targetEntityId > 0) {
        laborCredited += 15;
      } else if (primaryHearth && primaryHearth.lit && primaryHearth.fuelTicks < 1600 && harvestWoodFuel(resources)) {
        primaryHearth.fuelTicks += 1200;
        metrics.hearthTends++;
        laborCredited += 10;
      } else if (!night && commonsCache && prng.chance(0.45)) {
        // Forage food directly into BAND_COMMONS
        const found = forageSeasonalFood(resources, items, prng, clock.season, suitor.id, suitor.skills.foraging, false, false);
        if (found) {
          const prepared = prepareHeldFoodIfNeeded(found, primaryHearth?.lit ?? false, items, suitor, metrics);
          prepared.ownerId = BAND_COMMONS_OWNER;
          depositToStorage(commonsCache, suitor.id, prepared);
          laborCredited += 8;
        }
      } else {
        // Repair degrading camp structures
        for (const rec of overlays.structures.values()) {
          if (rec.integrity < 160 && repairStructure(overlays, rec.x, rec.y, rec.z, clock.tick)) {
            metrics.structuresRepaired++;
            laborCredited += 10;
            break;
          }
        }
      }

      if (laborCredited > 0) {
        recordSuitorBrideService(pool, social, ctx.tribes, suitor.id, laborCredited, clock.tick);
      }
    }
  }

  // 3. Autonomous HuntSquad recruitment when band food is scarce or in Autumn/Winter
  const edibleInCache = commonsCache
    ? commonsCache.items.filter((it) => isEdibleFood(it.typeId) || it.typeId === ItemTypeId.WrappedMarrowBone).length
    : 0;

  if (ctx.huntSquads.length === 0 && !night && clock.ambientTempC > -8 && (edibleInCache < bandHumans.length * 2 || lean)) {
    let prey: ActorRecord | null = null;
    let bestPreyDist = 65;
    for (const a of pool.records.values()) {
      if (a.alive && isHerbivore(a.species)) {
        const d = Math.hypot(pool.x[a.id]! - ctx.campCenter.x, pool.z[a.id]! - ctx.campCenter.z);
        if (d < bestPreyDist) {
          bestPreyDist = d;
          prey = a;
        }
      }
    }
    if (prey) {
      // Find a bold adult initiator who can recruit >= 2 willing trusted adult bandmates (affinity + kinship >= 5)
      for (const leader of bandHumans) {
        if (leader.lifeStage !== LifeStage.Adult || leader.personality.boldness < 35) continue;
        const recruits: number[] = [leader.id];
        for (const peer of bandHumans) {
          if (peer.id === leader.id || peer.controller === ControllerKind.Player || peer.lifeStage !== LifeStage.Adult) continue;
          const trust =
            getAffinity(social, peer.humanIndex, leader.humanIndex) +
            getKinship(social, peer.humanIndex, leader.humanIndex);
          if (trust >= 5 && peer.personality.boldness >= 25) {
            recruits.push(peer.id);
            if (recruits.length >= 4) break;
          }
        }
        if (recruits.length >= 3) {
          ctx.huntSquads.push(createHuntSquad(pool, clock, prey.id, recruits));
          metrics.huntsInitiated++;
          break;
        }
      }
    }
  }
}

function selectBestMealFromCache(
  cache: Readonly<StorageNode>,
  actor: Readonly<ActorRecord>,
  craving: CravingCue,
): ItemInstance | null {
  let best: ItemInstance | null = null;
  let bestScore = -1e9;

  for (const item of cache.items) {
    const canCrack = item.typeId === ItemTypeId.WrappedMarrowBone || item.typeId === ItemTypeId.MarrowBone || item.typeId === ItemTypeId.WildNuts;
    if (!isEdibleFood(item.typeId) && !canCrack) continue;

    let score = item.durability * 0.2;
    if (item.ownerId === BAND_COMMONS_OWNER || item.ownerId === actor.id) score += 25;
    if (craving === CravingCue.CravingFat && (item.typeId === ItemTypeId.CrackedMarrow || item.typeId === ItemTypeId.WrappedMarrowBone || item.typeId === ItemTypeId.CrackedNuts)) {
      score += 50;
    }
    if (craving === CravingCue.CravingFresh && (item.typeId === ItemTypeId.Berries || item.typeId === ItemTypeId.PitRoastedTuber)) {
      score += 40;
    }
    if (item.typeId === ItemTypeId.CookedMeat || item.typeId === ItemTypeId.SmokedMeat || item.typeId === ItemTypeId.PitRoastedTuber) {
      score += 20;
    }
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

function prepareHeldFoodIfNeeded(
  item: ItemInstance,
  hearthLit: boolean,
  allocator: ItemIdAllocator,
  actor: ActorRecord,
  metrics: BandSurvivalMetrics,
): ItemInstance {
  if (item.typeId === ItemTypeId.MarrowBone || item.typeId === ItemTypeId.WrappedMarrowBone) {
    metrics.foodsPrepared++;
    gainSkill(actor.skills, "foodPrep", 1);
    return allocator.create(ItemTypeId.CrackedMarrow, item.ownerId, actor.id, item.durability);
  }
  if (item.typeId === ItemTypeId.WildNuts) {
    metrics.foodsPrepared++;
    gainSkill(actor.skills, "foodPrep", 0.5);
    return allocator.create(ItemTypeId.CrackedNuts, item.ownerId, actor.id, item.durability);
  }
  if (hearthLit && item.typeId === ItemTypeId.RawTuber) {
    metrics.foodsPrepared++;
    gainSkill(actor.skills, "foodPrep", 1);
    return allocator.create(ItemTypeId.PitRoastedTuber, item.ownerId, actor.id, 255);
  }
  if (hearthLit && item.typeId === ItemTypeId.RawMeat) {
    metrics.foodsPrepared++;
    gainSkill(actor.skills, "foodPrep", 1);
    return allocator.create(ItemTypeId.CookedMeat, item.ownerId, actor.id, 255);
  }
  if (hearthLit && item.typeId === ItemTypeId.RawFish) {
    metrics.foodsPrepared++;
    gainSkill(actor.skills, "foodPrep", 1);
    return allocator.create(ItemTypeId.SmokedFish, item.ownerId, actor.id, 255);
  }
  return item;
}
