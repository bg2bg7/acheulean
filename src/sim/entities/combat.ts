import { getSlashArmor } from "../items/inventory.ts";
import { EquipSlot, getItemDef } from "../items/types.ts";
import { ActorState, Faction, isHerbivore, type EntityPool } from "./pool.ts";

export interface AttackResult {
  hit: boolean;
  damageDealt: number;
  bleedApplied: number;
  targetKilled: boolean;
}

/**
 * Executes a melee or spear/javelin strike from attacker to target.
 * Applies slash armor mitigation, piercing bleedRate, durability wear,
 * and morale shock for warbands.
 */
export function executeAttack(
  pool: EntityPool,
  attackerId: number,
  targetId: number,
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
  const reach = weaponDef && weaponDef.range > 0 ? weaponDef.range : 1.8;
  const baseDamage = weaponDef && weaponDef.damage > 0 ? weaponDef.damage : 8;
  const bleedPower = weaponDef ? weaponDef.bleedPower : 0.2;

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

  // Wounded herbivores immediately flee
  if (isHerbivore(target.species) && pool.health[targetId]! > 0) {
    target.state = ActorState.Flee;
    target.targetEntityId = attackerId;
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
    target.alive = false;
    target.state = ActorState.Dead;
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
