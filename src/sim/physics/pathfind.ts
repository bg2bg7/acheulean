import { getBlockDef, isBlockSolid } from "../blocks.ts";
import { getBlockId, inBounds, voxelIndex, type WorldBuffers } from "../world/buffers.ts";

export interface PathNode {
  x: number;
  y: number;
  z: number;
}

const HORIZONTAL_DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** True if an entity of height 2 can stand at integer voxel (x, y, z). */
export function isStandable(buffers: Readonly<WorldBuffers>, x: number, y: number, z: number): boolean {
  if (!inBounds(x, y, z) || y <= 0 || y >= 126) return false;
  const below = getBlockId(buffers, x, y - 1, z);
  const feet = getBlockId(buffers, x, y, z);
  const head = getBlockId(buffers, x, y + 1, z);
  return isBlockSolid(below) && !isBlockSolid(feet) && !isBlockSolid(head);
}

/**
 * Bounded 3D voxel A* supporting 1-voxel step-up/step-down and caves/shelters.
 * Falls back to a direct local-steering waypoint if node budget is exhausted.
 */
export function findVoxelPath(
  buffers: Readonly<WorldBuffers>,
  startX: number,
  startY: number,
  startZ: number,
  goalX: number,
  goalY: number,
  goalZ: number,
  maxExpandedNodes = 256,
): PathNode[] {
  const sx = Math.floor(startX);
  const sy = Math.floor(startY);
  const sz = Math.floor(startZ);
  const gx = Math.floor(goalX);
  const gy = Math.floor(goalY);
  const gz = Math.floor(goalZ);

  if (sx === gx && sy === gy && sz === gz) return [];
  if (!inBounds(sx, sy, sz) || !inBounds(gx, gy, gz)) return [];

  const startKey = voxelIndex(sx, sy, sz);
  const goalKey = voxelIndex(gx, gy, gz);

  const gScore = new Map<number, number>();
  const cameFrom = new Map<number, number>();
  const closed = new Set<number>();

  // Lightweight binary min-heap on [fScore, voxelKey]
  const heapKeys: number[] = [];
  const heapF: number[] = [];

  const pushHeap = (key: number, f: number): void => {
    let i = heapKeys.length;
    heapKeys.push(key);
    heapF.push(f);
    while (i > 0) {
      const p = (i - 1) >>> 1;
      if (heapF[p]! <= f) break;
      heapKeys[i] = heapKeys[p]!;
      heapF[i] = heapF[p]!;
      i = p;
    }
    heapKeys[i] = key;
    heapF[i] = f;
  };

  const popHeap = (): number => {
    const top = heapKeys[0]!;
    const lastKey = heapKeys.pop()!;
    const lastF = heapF.pop()!;
    if (heapKeys.length > 0) {
      let i = 0;
      const n = heapKeys.length;
      while (true) {
        const l = (i << 1) + 1;
        const r = l + 1;
        let smallest = i;
        if (l < n && heapF[l]! < lastF) smallest = l;
        if (r < n && heapF[r]! < (smallest === i ? lastF : heapF[l]!)) smallest = r;
        if (smallest === i) break;
        heapKeys[i] = heapKeys[smallest]!;
        heapF[i] = heapF[smallest]!;
        i = smallest;
      }
      heapKeys[i] = lastKey;
      heapF[i] = lastF;
    }
    return top;
  };

  const heuristic = (x: number, y: number, z: number): number =>
    Math.abs(x - gx) + Math.abs(y - gy) + Math.abs(z - gz);

  gScore.set(startKey, 0);
  pushHeap(startKey, heuristic(sx, sy, sz));

  let bestKey = startKey;
  let bestH = heuristic(sx, sy, sz);
  let expanded = 0;

  while (heapKeys.length > 0 && expanded < maxExpandedNodes) {
    const current = popHeap();
    if (closed.has(current)) continue;
    closed.add(current);
    expanded++;

    if (current === goalKey) {
      return reconstructPath(cameFrom, current);
    }

    const cx = current & 0x1ff;
    const cz = (current >>> 9) & 0x1ff;
    const cy = (current >>> 18) & 0x7f;

    const hCur = heuristic(cx, cy, cz);
    if (hCur < bestH) {
      bestH = hCur;
      bestKey = current;
    }

    const curG = gScore.get(current) ?? Number.POSITIVE_INFINITY;

    for (let d = 0; d < 4; d++) {
      const dir = HORIZONTAL_DIRS[d]!;
      const nx = cx + dir[0];
      const nz = cz + dir[1];

      // Try same level, step up (+1), or step down (-1)
      for (const dy of [0, 1, -1]) {
        const ny = cy + dy;
        if (!isStandable(buffers, nx, ny, nz)) continue;
        // For step-up, ensure headroom above current position
        if (dy === 1 && isBlockSolid(getBlockId(buffers, cx, cy + 2, cz))) continue;

        const nKey = voxelIndex(nx, ny, nz);
        if (closed.has(nKey)) continue;

        const feetDef = getBlockDef(getBlockId(buffers, nx, ny, nz));
        const stepCost = feetDef.movementCost + (dy !== 0 ? 0.35 : 0);
        const tentativeG = curG + stepCost;

        if (tentativeG < (gScore.get(nKey) ?? Number.POSITIVE_INFINITY)) {
          cameFrom.set(nKey, current);
          gScore.set(nKey, tentativeG);
          pushHeap(nKey, tentativeG + heuristic(nx, ny, nz));
        }
        break; // Found valid elevation at (nx, nz)
      }
    }
  }

  // Fallback: return best partial path, or direct steering waypoint
  if (bestKey !== startKey) {
    return reconstructPath(cameFrom, bestKey);
  }
  return [{ x: gx, y: gy, z: gz }];
}

function reconstructPath(cameFrom: Map<number, number>, endKey: number): PathNode[] {
  const path: PathNode[] = [];
  let cur: number | undefined = endKey;
  while (cur !== undefined && cameFrom.has(cur)) {
    path.push({
      x: cur & 0x1ff,
      z: (cur >>> 9) & 0x1ff,
      y: (cur >>> 18) & 0x7f,
    });
    cur = cameFrom.get(cur);
  }
  path.reverse();
  return path;
}
