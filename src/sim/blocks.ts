/**
 * Block ID registry (12-bit ID: 0..4095).
 * Pure simulation metadata — zero graphics imports.
 */
export const enum BlockId {
  Air = 0,
  Stone = 1,
  Dirt = 2,
  Grass = 3,
  Sand = 4,
  Water = 5,
  Log = 6,
  Leaves = 7,
  Thatch = 8,
  HearthUnlit = 9,
  HearthLit = 10,
  Torch = 11,
  FlintDeposit = 12,
  CachePit = 13,
  DryingRack = 14,
  BerryBush = 15,
  Snow = 16,
  Clay = 17,
  EarthOven = 18,
  StoneAnvil = 19,
  WildHive = 20,
}

export interface BlockDefinition {
  readonly id: BlockId;
  readonly name: string;
  readonly solid: boolean;
  readonly opaque: boolean;
  readonly fluid: boolean;
  readonly lightEmission: number; // 0..15
  readonly textureId: number; // Logical texture index (0..4095)
  readonly movementCost: number; // Multiplier for pathfinding/speed (1.0 = normal)
}

const DEFAULT_DEF: BlockDefinition = {
  id: BlockId.Air,
  name: "air",
  solid: false,
  opaque: false,
  fluid: false,
  lightEmission: 0,
  textureId: 0,
  movementCost: 1.0,
};

const BLOCK_TABLE: readonly BlockDefinition[] = [
  { id: BlockId.Air, name: "air", solid: false, opaque: false, fluid: false, lightEmission: 0, textureId: 0, movementCost: 1.0 },
  { id: BlockId.Stone, name: "stone", solid: true, opaque: true, fluid: false, lightEmission: 0, textureId: 1, movementCost: 1.0 },
  { id: BlockId.Dirt, name: "dirt", solid: true, opaque: true, fluid: false, lightEmission: 0, textureId: 2, movementCost: 1.0 },
  { id: BlockId.Grass, name: "grass", solid: true, opaque: true, fluid: false, lightEmission: 0, textureId: 3, movementCost: 1.0 },
  { id: BlockId.Sand, name: "sand", solid: true, opaque: true, fluid: false, lightEmission: 0, textureId: 4, movementCost: 1.15 },
  { id: BlockId.Water, name: "water", solid: false, opaque: false, fluid: true, lightEmission: 0, textureId: 5, movementCost: 2.5 },
  { id: BlockId.Log, name: "log", solid: true, opaque: true, fluid: false, lightEmission: 0, textureId: 6, movementCost: 1.0 },
  { id: BlockId.Leaves, name: "leaves", solid: false, opaque: false, fluid: false, lightEmission: 0, textureId: 7, movementCost: 1.4 },
  { id: BlockId.Thatch, name: "thatch", solid: true, opaque: true, fluid: false, lightEmission: 0, textureId: 8, movementCost: 1.0 },
  { id: BlockId.HearthUnlit, name: "hearth_unlit", solid: true, opaque: false, fluid: false, lightEmission: 0, textureId: 9, movementCost: 1.0 },
  { id: BlockId.HearthLit, name: "hearth_lit", solid: true, opaque: false, fluid: false, lightEmission: 15, textureId: 10, movementCost: 1.0 },
  { id: BlockId.Torch, name: "torch", solid: false, opaque: false, fluid: false, lightEmission: 14, textureId: 11, movementCost: 1.0 },
  { id: BlockId.FlintDeposit, name: "flint_deposit", solid: true, opaque: true, fluid: false, lightEmission: 0, textureId: 12, movementCost: 1.0 },
  { id: BlockId.CachePit, name: "cache_pit", solid: true, opaque: true, fluid: false, lightEmission: 0, textureId: 13, movementCost: 1.0 },
  { id: BlockId.DryingRack, name: "drying_rack", solid: true, opaque: false, fluid: false, lightEmission: 0, textureId: 14, movementCost: 1.0 },
  { id: BlockId.BerryBush, name: "berry_bush", solid: false, opaque: false, fluid: false, lightEmission: 0, textureId: 15, movementCost: 1.5 },
  { id: BlockId.Snow, name: "snow", solid: true, opaque: true, fluid: false, lightEmission: 0, textureId: 16, movementCost: 1.3 },
  { id: BlockId.Clay, name: "clay", solid: true, opaque: true, fluid: false, lightEmission: 0, textureId: 17, movementCost: 1.1 },
  { id: BlockId.EarthOven, name: "earth_oven", solid: true, opaque: true, fluid: false, lightEmission: 6, textureId: 18, movementCost: 1.0 },
  { id: BlockId.StoneAnvil, name: "stone_anvil", solid: true, opaque: true, fluid: false, lightEmission: 0, textureId: 19, movementCost: 1.0 },
  { id: BlockId.WildHive, name: "wild_hive", solid: true, opaque: true, fluid: false, lightEmission: 0, textureId: 20, movementCost: 1.0 },
];

export function getBlockDef(id: number): BlockDefinition {
  return BLOCK_TABLE[id] ?? DEFAULT_DEF;
}

export function isBlockSolid(id: number): boolean {
  return (BLOCK_TABLE[id] ?? DEFAULT_DEF).solid;
}

export function isBlockOpaque(id: number): boolean {
  return (BLOCK_TABLE[id] ?? DEFAULT_DEF).opaque;
}

export function getBlockEmission(id: number): number {
  return (BLOCK_TABLE[id] ?? DEFAULT_DEF).lightEmission;
}

export function isBlockFluid(id: number): boolean {
  return (BLOCK_TABLE[id] ?? DEFAULT_DEF).fluid;
}
