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

const Y_STRIDE = 1 << 18;

// Generation-stamped open-addressed hash table (4,096 slots, zero Map/Set allocations per search)
const TABLE_SIZE = 4096;
const TABLE_MASK = TABLE_SIZE - 1;
const tblKey = new Int32Array(TABLE_SIZE);
const tblStamp = new Uint32Array(TABLE_SIZE);
const tblG = new Float32Array(TABLE_SIZE);
const tblParent = new Int32Array(TABLE_SIZE);
const tblClosed = new Uint8Array(TABLE_SIZE);
let currentStamp = 1;

// Reusable binary min-heap typed arrays
const heapKeys = new Int32Array(TABLE_SIZE);
const heapF = new Float32Array(TABLE_SIZE);

function hashVoxelKey(key: number): number {
  let h = Math.imul(key ^ (key >>> 16), 0x45d9f3b);
  h = h ^ (h >>> 16);
  return h & TABLE_MASK;
}

function findOrInsertSlot(key: number): number {
  let slot = hashVoxelKey(key);
  for (let probe = 0; probe < TABLE_SIZE; probe++) {
    if (tblStamp[slot] !== currentStamp) {
      tblStamp[slot] = currentStamp;
      tblKey[slot] = key;
      tblG[slot] = Number.POSITIVE_INFINITY;
      tblParent[slot] = -1;
      tblClosed[slot] = 0;
      return slot;
    }
    if (tblKey[slot] === key) return slot;
    slot = (slot + 1) & TABLE_MASK;
  }
  return -1;
}

function findSlot(key: number): number {
  let slot = hashVoxelKey(key);
  for (let probe = 0; probe < TABLE_SIZE; probe++) {
    if (tblStamp[slot] !== currentStamp) return -1;
    if (tblKey[slot] === key) return slot;
    slot = (slot + 1) & TABLE_MASK;
  }
  return -1;
}

/** True if an entity of height 2 can stand at integer voxel (x, y, z). */
export function isStandable(buffers: Readonly<WorldBuffers>, x: number, y: number, z: number): boolean {
  if (!inBounds(x, y, z) || y <= 0 || y >= 126) return false;
  const idx = voxelIndex(x, y, z);
  const { voxels } = buffers;
  return (
    isBlockSolid(voxels[idx - Y_STRIDE]! & 0x0fff) &&
    !isBlockSolid(voxels[idx]! & 0x0fff) &&
    !isBlockSolid(voxels[idx + Y_STRIDE]! & 0x0fff)
  );
}

/**
 * Bounded 3D voxel A* supporting 1-voxel step-up/step-down and caves/shelters.
 * Uses a generation-stamped flat scratch hash table and typed heap (zero Map/Set GC churn).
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

  // Advance generation stamp (handle 32-bit wrap cleanly)
  currentStamp = (currentStamp + 1) >>> 0;
  if (currentStamp === 0) {
    tblStamp.fill(0);
    currentStamp = 1;
  }

  const startKey = voxelIndex(sx, sy, sz);
  const goalKey = voxelIndex(gx, gy, gz);

  let heapSize = 0;
  const pushHeap = (key: number, f: number): void => {
    if (heapSize >= TABLE_SIZE) return;
    let i = heapSize++;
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
    heapSize--;
    if (heapSize > 0) {
      const lastKey = heapKeys[heapSize]!;
      const lastF = heapF[heapSize]!;
      let i = 0;
      while (true) {
        const l = (i << 1) + 1;
        const r = l + 1;
        let smallest = i;
        if (l < heapSize && heapF[l]! < lastF) smallest = l;
        if (r < heapSize && heapF[r]! < (smallest === i ? lastF : heapF[l]!)) smallest = r;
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

  const startSlot = findOrInsertSlot(startKey);
  tblG[startSlot] = 0;
  pushHeap(startKey, heuristic(sx, sy, sz));

  let bestKey = startKey;
  let bestH = heuristic(sx, sy, sz);
  let expanded = 0;
  const { voxels } = buffers;

  while (heapSize > 0 && expanded < maxExpandedNodes) {
    const current = popHeap();
    const curSlot = findSlot(current);
    if (curSlot === -1 || tblClosed[curSlot] === 1) continue;
    tblClosed[curSlot] = 1;
    expanded++;

    if (current === goalKey) {
      return reconstructPath(current);
    }

    const cx = current & 0x1ff;
    const cz = (current >>> 9) & 0x1ff;
    const cy = (current >>> 18) & 0x7f;

    const hCur = heuristic(cx, cy, cz);
    if (hCur < bestH) {
      bestH = hCur;
      bestKey = current;
    }

    const curG = tblG[curSlot]!;

    for (let d = 0; d < 4; d++) {
      const dir = HORIZONTAL_DIRS[d]!;
      const nx = cx + dir[0];
      const nz = cz + dir[1];
      if (((nx | nz) >>> 9) !== 0) continue;

      for (let dyIdx = 0; dyIdx < 3; dyIdx++) {
        const dy = dyIdx === 0 ? 0 : dyIdx === 1 ? 1 : -1;
        const ny = cy + dy;
        if (ny <= 0 || ny >= 126) continue;

        const nKey = (ny << 18) | (nz << 9) | nx;
        if (
          !isBlockSolid(voxels[nKey - Y_STRIDE]! & 0x0fff) ||
          isBlockSolid(voxels[nKey]! & 0x0fff) ||
          isBlockSolid(voxels[nKey + Y_STRIDE]! & 0x0fff)
        ) {
          continue;
        }
        if (dy === 1 && isBlockSolid(getBlockId(buffers, cx, cy + 2, cz))) continue;

        const nSlot = findOrInsertSlot(nKey);
        if (nSlot === -1 || tblClosed[nSlot] === 1) break;

        const feetDef = getBlockDef(voxels[nKey]! & 0x0fff);
        const stepCost = feetDef.movementCost + (dy !== 0 ? 0.35 : 0);
        const tentativeG = curG + stepCost;

        if (tentativeG < tblG[nSlot]!) {
          tblParent[nSlot] = current;
          tblG[nSlot] = tentativeG;
          pushHeap(nKey, tentativeG + heuristic(nx, ny, nz));
        }
        break;
      }
    }
  }

  if (bestKey !== startKey) {
    return reconstructPath(bestKey);
  }
  return [{ x: gx, y: gy, z: gz }];
}

function reconstructPath(endKey: number): PathNode[] {
  const path: PathNode[] = [];
  let cur = endKey;
  while (cur !== -1) {
    const slot = findSlot(cur);
    if (slot === -1 || tblParent[slot] === -1) break;
    path.push({
      x: cur & 0x1ff,
      z: (cur >>> 9) & 0x1ff,
      y: (cur >>> 18) & 0x7f,
    });
    cur = tblParent[slot]!;
  }
  path.reverse();
  return path;
}
