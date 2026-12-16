import { getSlashArmor } from "../items/inventory.ts";
import { EquipSlot, getItemDef } from "../items/types.ts";
import { killActorAndHandleLineage } from "./lineage.ts";
import { ActorState, Faction, LifeStage, Species, isHerbivore, isPredator, type EntityPool } from "./pool.ts";

export interface AttackResult {
  hit: boolean;
  damageDealt: number;
  bleedApplied: number;
  targetKilled: boolean;
}

function getNaturalStrikeStats(species: Species): { reach: number; damage: number; bleedPower: number } {
  switch (species) {
    case Species.Mammoth:
      return { reach: 2.8, damage: 28, bleedPower: 0.9 };
    case Species.CaveLion:
      return { reach: 2.2, damage: 22, bleedPower: 1.4 };
    case Species.Wolf:
    case Species.Hyena:
      return { reach: 2.0, damage: 14, bleedPower: 0.9 };
    case Species.Deer:
      return { reach: 1.9, damage: 10, bleedPower: 0.5 };
    default:
      return { reach: 1.8, damage: 8, bleedPower: 0.2 };
  }
}

/**
 * Executes a melee, spear/javelin, or natural animal strike from attacker to target.
 * Applies slash armor mitigation, piercing bleedRate, knockback, durability wear,
 * wildlife/bandmate retaliation, morale shock for warbands, and proper lineage-aware death.
 */
export function executeAttack(
  pool: EntityPool,
  attackerId: number,
  targetId: number,
  onActorKilled?: (entityId: number) => void,
): AttackResult {
  const attacker = pool.records.get(attackerId);
  const target = pool.records.get(targetId);
  if (!attacker || !target || !attacker.alive || !target.alive) {
    return { hit: false, damageDealt: 0, bleedApplied: 0, targetKilled: false };
  }
  if (attacker.attackCooldown > 0) {
    return { hit: false, damageDealt: 0, bleedApplied: 0, targetKilled: false };
  }

  const weapon = attacker.inventory.slots[EquipSlot.MainHand];
  const weaponDef = weapon && weapon.durability > 0 ? getItemDef(weapon.typeId) : null;
  const natural = getNaturalStrikeStats(attacker.species);
  const reach = weaponDef && weaponDef.range > 0 ? weaponDef.range : natural.reach;
  const baseDamage = weaponDef && weaponDef.damage > 0 ? weaponDef.damage : natural.damage;
  const bleedPower = weaponDef ? weaponDef.bleedPower : natural.bleedPower;

  const dx = pool.x[targetId]! - pool.x[attackerId]!;
  const dy = pool.y[targetId]! - pool.y[attackerId]!;
  const dz = pool.z[targetId]! - pool.z[attackerId]!;
  const dist = Math.hypot(dx, dy, dz);
  if (dist > reach + pool.halfWidth[targetId]! + pool.halfWidth[attackerId]!) {
    return { hit: false, damageDealt: 0, bleedApplied: 0, targetKilled: false };
  }

  const armor = getSlashArmor(target.inventory);
  const damage = Math.max(1, baseDamage * (1 - armor));
  pool.health[targetId] = Math.max(0, pool.health[targetId]! - damage);
  pool.bleedRate[targetId] = pool.bleedRate[targetId]! + bleedPower;
  target.bloodStain = Math.min(255, target.bloodStain + 35);

  if (weapon && weapon.durability > 0) {
    weapon.durability = Math.max(0, weapon.durability - 2);
  }
  attacker.attackCooldown = 12; // 0.6s at 20 Hz

  // Physical knockback impulse away from attacker (lighter on megafauna)
  const hDist = Math.hypot(dx, dz);
  if (hDist > 1e-4) {
    const kb = target.species === Species.Mammoth ? 0.9 : attacker.species === Species.Mammoth ? 3.4 : 2.0;
    pool.vx[targetId] = (dx / hDist) * kb;
    pool.vz[targetId] = (dz / hDist) * kb;
    if (pool.grounded[targetId] === 1 && target.species !== Species.Mammoth) {
      pool.vy[targetId] = Math.max(pool.vy[targetId]!, attacker.species === Species.Mammoth ? 3.2 : 1.8);
      pool.grounded[targetId] = 0;
    }
  }

  // Retaliation vs flee response
  if (pool.health[targetId]! > 0) {
    if (target.species === Species.Mammoth) {
      // Mammoths charge and gore attackers unless near collapse (< 25% HP)
      if (pool.health[targetId]! > pool.maxHealth[targetId]! * 0.25) {
        target.state = ActorState.Combat;
        target.targetEntityId = attackerId;
      } else {
        target.state = ActorState.Flee;
        target.targetEntityId = attackerId;
      }
    } else if (isPredator(target.species)) {
      // Predators retaliate against attackers unless critically wounded (< 25% HP)
      if (pool.health[targetId]! > pool.maxHealth[targetId]! * 0.25) {
        target.state = ActorState.Combat;
        target.targetEntityId = attackerId;
      } else {
        target.state = ActorState.Flee;
        target.targetEntityId = attackerId;
      }
    } else if (isHerbivore(target.species)) {
      // Smaller herbivores (Deer) normally flee when wounded
      target.state = ActorState.Flee;
      target.targetEntityId = attackerId;
    } else if (target.species === Species.Human && (target.faction === Faction.Band || target.faction === Faction.Suitor)) {
      // Attacked human bandmates either fight back in self-defense or flee if vulnerable/timid
      const vulnerable =
        target.lifeStage === LifeStage.Infant ||
        target.lifeStage === LifeStage.Child ||
        pool.health[targetId]! <= pool.maxHealth[targetId]! * 0.35 ||
        target.personality.boldness < 35;
      target.state = vulnerable ? ActorState.Flee : ActorState.Combat;
      target.targetEntityId = attackerId;
    }
  }

  // Heavy bleeding reduces morale
  if (pool.bleedRate[targetId]! >= 2.0) {
    pool.morale[targetId] = Math.max(0, pool.morale[targetId]! - 35);
    if (pool.morale[targetId]! < 25 && target.faction === Faction.Warband) {
      target.state = ActorState.Rout;
    }
  }

  const killed = pool.health[targetId]! <= 0;
  if (killed) {
    if (onActorKilled) {
      onActorKilled(targetId);
    } else {
      killActorAndHandleLineage(pool, targetId);
    }
    // Leader death triggers morale collapse & rout for same-faction warband members
    if (target.isLeader && target.faction === Faction.Warband) {
      for (const peer of pool.records.values()) {
        if (peer.alive && peer.faction === Faction.Warband) {
          pool.morale[peer.id] = Math.max(0, pool.morale[peer.id]! - 65);
          if (pool.morale[peer.id]! < 35) {
            peer.state = ActorState.Rout;
          }
        }
      }
    }
  }

  return {
    hit: true,
    damageDealt: damage,
    bleedApplied: bleedPower,
    targetKilled: killed,
  };
}
