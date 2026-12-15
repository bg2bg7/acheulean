import { isBlockOpaque } from "../blocks.ts";
import { getBlockId, inBounds, type WorldBuffers } from "../world/buffers.ts";

export interface RaycastHit {
  hit: boolean;
  x: number;
  y: number;
  z: number;
  distance: number;
}

/**
 * 3D DDA (Amanatides & Woo) voxel raycaster.
 * Returns the first opaque voxel intersected along the ray up to maxDist.
 */
export function raycastOpaque(
  buffers: Readonly<WorldBuffers>,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
): RaycastHit {
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-8) {
    return { hit: false, x: Math.floor(ox), y: Math.floor(oy), z: Math.floor(oz), distance: 0 };
  }
  const ndx = dx / len;
  const ndy = dy / len;
  const ndz = dz / len;

  let vx = Math.floor(ox);
  let vy = Math.floor(oy);
  let vz = Math.floor(oz);

  const stepX = ndx >= 0 ? 1 : -1;
  const stepY = ndy >= 0 ? 1 : -1;
  const stepZ = ndz >= 0 ? 1 : -1;

  const tDeltaX = ndx !== 0 ? Math.abs(1 / ndx) : Number.POSITIVE_INFINITY;
  const tDeltaY = ndy !== 0 ? Math.abs(1 / ndy) : Number.POSITIVE_INFINITY;
  const tDeltaZ = ndz !== 0 ? Math.abs(1 / ndz) : Number.POSITIVE_INFINITY;

  let tMaxX = ndx !== 0
    ? ((ndx > 0 ? vx + 1 - ox : ox - vx) * tDeltaX)
    : Number.POSITIVE_INFINITY;
  let tMaxY = ndy !== 0
    ? ((ndy > 0 ? vy + 1 - oy : oy - vy) * tDeltaY)
    : Number.POSITIVE_INFINITY;
  let tMaxZ = ndz !== 0
    ? ((ndz > 0 ? vz + 1 - oz : oz - vz) * tDeltaZ)
    : Number.POSITIVE_INFINITY;

  let t = 0;
  const maxSteps = Math.ceil(maxDist * 3) + 4;

  for (let step = 0; step < maxSteps && t <= maxDist; step++) {
    if (inBounds(vx, vy, vz) && isBlockOpaque(getBlockId(buffers, vx, vy, vz))) {
      return { hit: true, x: vx, y: vy, z: vz, distance: t };
    }

    if (tMaxX < tMaxY) {
      if (tMaxX < tMaxZ) {
        t = tMaxX;
        tMaxX += tDeltaX;
        vx += stepX;
      } else {
        t = tMaxZ;
        tMaxZ += tDeltaZ;
        vz += stepZ;
      }
    } else {
      if (tMaxY < tMaxZ) {
        t = tMaxY;
        tMaxY += tDeltaY;
        vy += stepY;
      } else {
        t = tMaxZ;
        tMaxZ += tDeltaZ;
        vz += stepZ;
      }
    }
  }

  return { hit: false, x: vx, y: vy, z: vz, distance: maxDist };
}

/** True if there is an unobstructed line-of-sight between two world points. */
export function hasLineOfSight(
  buffers: Readonly<WorldBuffers>,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 1e-4) return true;
  const res = raycastOpaque(buffers, ax, ay, az, dx, dy, dz, Math.max(0, dist - 0.1));
  return !res.hit;
}
