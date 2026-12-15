import { isBlockSolid } from "../blocks.ts";
import { TICK_DT } from "../clock.ts";
import {
  WORLD_X,
  WORLD_Y,
  WORLD_Z,
  getBlockId,
  type WorldBuffers,
} from "../world/buffers.ts";

export const GRAVITY = -28.0; // voxels / s^2
export const TERMINAL_VELOCITY = -40.0;
const EPS = 1e-6;

export interface PhysicsBody {
  x: number;
  y: number; // Bottom-center Y
  z: number;
  vx: number;
  vy: number;
  vz: number;
  halfWidth: number;
  height: number;
  grounded: boolean;
}

/** Returns true if the axis-aligned bounding box intersects any solid voxel. */
export function intersectsSolid(
  buffers: Readonly<WorldBuffers>,
  x: number,
  y: number,
  z: number,
  halfWidth: number,
  height: number,
): boolean {
  const minX = Math.floor(x - halfWidth + EPS);
  const maxX = Math.floor(x + halfWidth - EPS);
  const minY = Math.floor(y + EPS);
  const maxY = Math.floor(y + height - EPS);
  const minZ = Math.floor(z - halfWidth + EPS);
  const maxZ = Math.floor(z + halfWidth - EPS);

  for (let vy = minY; vy <= maxY; vy++) {
    for (let vz = minZ; vz <= maxZ; vz++) {
      for (let vx = minX; vx <= maxX; vx++) {
        if (isBlockSolid(getBlockId(buffers, vx, vy, vz))) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Axis-by-axis swept AABB step (Y -> X -> Z) with optional 1-voxel auto-step.
 * Guarantees the body never terminates intersecting a solid voxel, and resting
 * bodies under gravity hold exact `y = floorTop`, `vy === 0`.
 */
export function stepSweptAABB(
  buffers: Readonly<WorldBuffers>,
  body: PhysicsBody,
  dt = TICK_DT,
  enableAutoStep = true,
): void {
  // Apply gravity
  body.vy = Math.max(TERMINAL_VELOCITY, body.vy + GRAVITY * dt);

  const hw = body.halfWidth;
  const h = body.height;

  // --- 1. Y AXIS SWEEP ---
  let dy = body.vy * dt;
  body.grounded = false;
  if (dy !== 0) {
    const targetY = body.y + dy;
    const minX = Math.floor(body.x - hw + EPS);
    const maxX = Math.floor(body.x + hw - EPS);
    const minZ = Math.floor(body.z - hw + EPS);
    const maxZ = Math.floor(body.z + hw - EPS);

    if (dy < 0) {
      const startY = Math.floor(body.y + EPS);
      const endY = Math.floor(targetY);
      let resolvedY = targetY;
      let hit = false;
      for (let vy = startY; vy >= endY; vy--) {
        if (vy < 0) {
          resolvedY = 0;
          hit = true;
          break;
        }
        let solidLayer = false;
        for (let vz = minZ; vz <= maxZ && !solidLayer; vz++) {
          for (let vx = minX; vx <= maxX; vx++) {
            if (isBlockSolid(getBlockId(buffers, vx, vy, vz))) {
              solidLayer = true;
              break;
            }
          }
        }
        if (solidLayer) {
          resolvedY = vy + 1; // Exact integer floorTop
          hit = true;
          break;
        }
      }
      body.y = Math.max(0, resolvedY);
      if (hit) {
        body.vy = 0;
        body.grounded = true;
      }
    } else {
      // Moving upward
      const startY = Math.floor(body.y + h - EPS);
      const endY = Math.floor(targetY + h - EPS);
      let resolvedY = targetY;
      let hit = false;
      for (let vy = startY; vy <= endY; vy++) {
        if (vy >= WORLD_Y) {
          resolvedY = WORLD_Y - h;
          hit = true;
          break;
        }
        let solidLayer = false;
        for (let vz = minZ; vz <= maxZ && !solidLayer; vz++) {
          for (let vx = minX; vx <= maxX; vx++) {
            if (isBlockSolid(getBlockId(buffers, vx, vy, vz))) {
              solidLayer = true;
              break;
            }
          }
        }
        if (solidLayer) {
          resolvedY = vy - h;
          hit = true;
          break;
        }
      }
      body.y = Math.min(WORLD_Y - h, resolvedY);
      if (hit) {
        body.vy = 0;
      }
    }
  }

  // --- 2. X AXIS SWEEP ---
  const dx = body.vx * dt;
  if (dx !== 0) {
    const targetX = clamp(body.x + dx, hw, WORLD_X - hw);
    if (!intersectsSolid(buffers, targetX, body.y, body.z, hw, h)) {
      body.x = targetX;
    } else if (
      enableAutoStep &&
      body.grounded &&
      !intersectsSolid(buffers, targetX, Math.floor(body.y) + 1, body.z, hw, h) &&
      !intersectsSolid(buffers, body.x, Math.floor(body.y) + 1, body.z, hw, h)
    ) {
      body.y = Math.floor(body.y) + 1;
      body.x = targetX;
    } else {
      body.x = sweepAxisX(buffers, body.x, targetX, body.y, body.z, hw, h);
      body.vx = 0;
    }
  }

  // --- 3. Z AXIS SWEEP ---
  const dz = body.vz * dt;
  if (dz !== 0) {
    const targetZ = clamp(body.z + dz, hw, WORLD_Z - hw);
    if (!intersectsSolid(buffers, body.x, body.y, targetZ, hw, h)) {
      body.z = targetZ;
    } else if (
      enableAutoStep &&
      body.grounded &&
      !intersectsSolid(buffers, body.x, Math.floor(body.y) + 1, targetZ, hw, h) &&
      !intersectsSolid(buffers, body.x, Math.floor(body.y) + 1, body.z, hw, h)
    ) {
      body.y = Math.floor(body.y) + 1;
      body.z = targetZ;
    } else {
      body.z = sweepAxisZ(buffers, body.z, targetZ, body.x, body.y, hw, h);
      body.vz = 0;
    }
  }
}

function sweepAxisX(
  buffers: Readonly<WorldBuffers>,
  startX: number,
  targetX: number,
  y: number,
  z: number,
  hw: number,
  h: number,
): number {
  const minY = Math.floor(y + EPS);
  const maxY = Math.floor(y + h - EPS);
  const minZ = Math.floor(z - hw + EPS);
  const maxZ = Math.floor(z + hw - EPS);

  if (targetX > startX) {
    const fromVoxel = Math.floor(startX + hw - EPS);
    const toVoxel = Math.floor(targetX + hw - EPS);
    for (let vx = fromVoxel; vx <= toVoxel; vx++) {
      for (let vy = minY; vy <= maxY; vy++) {
        for (let vz = minZ; vz <= maxZ; vz++) {
          if (isBlockSolid(getBlockId(buffers, vx, vy, vz))) {
            return Math.max(startX, vx - hw);
          }
        }
      }
    }
  } else {
    const fromVoxel = Math.floor(startX - hw + EPS);
    const toVoxel = Math.floor(targetX - hw + EPS);
    for (let vx = fromVoxel; vx >= toVoxel; vx--) {
      for (let vy = minY; vy <= maxY; vy++) {
        for (let vz = minZ; vz <= maxZ; vz++) {
          if (isBlockSolid(getBlockId(buffers, vx, vy, vz))) {
            return Math.min(startX, vx + 1 + hw);
          }
        }
      }
    }
  }
  return startX;
}

function sweepAxisZ(
  buffers: Readonly<WorldBuffers>,
  startZ: number,
  targetZ: number,
  x: number,
  y: number,
  hw: number,
  h: number,
): number {
  const minY = Math.floor(y + EPS);
  const maxY = Math.floor(y + h - EPS);
  const minX = Math.floor(x - hw + EPS);
  const maxX = Math.floor(x + hw - EPS);

  if (targetZ > startZ) {
    const fromVoxel = Math.floor(startZ + hw - EPS);
    const toVoxel = Math.floor(targetZ + hw - EPS);
    for (let vz = fromVoxel; vz <= toVoxel; vz++) {
      for (let vy = minY; vy <= maxY; vy++) {
        for (let vx = minX; vx <= maxX; vx++) {
          if (isBlockSolid(getBlockId(buffers, vx, vy, vz))) {
            return Math.max(startZ, vz - hw);
          }
        }
      }
    }
  } else {
    const fromVoxel = Math.floor(startZ - hw + EPS);
    const toVoxel = Math.floor(targetZ - hw + EPS);
    for (let vz = fromVoxel; vz >= toVoxel; vz--) {
      for (let vy = minY; vy <= maxY; vy++) {
        for (let vx = minX; vx <= maxX; vx++) {
          if (isBlockSolid(getBlockId(buffers, vx, vy, vz))) {
            return Math.min(startZ, vz + 1 + hw);
          }
        }
      }
    }
  }
  return startZ;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}
