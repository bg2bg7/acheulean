# ARCHITECTURE.md — Acheulean: Bounded Stone Age Voxel Survival Engine

## 1. System Overview & Constraints
- **Genre / Loop:** Ironman/permadeath early Stone Age social predator survival in a bounded valley. Emergent hominid cooperation, pre-linguistic communication, emotional concealment, group hunting, and external raids. On death, player control transfers to an eligible child/grandchild entity.
- **Stack:** Strict TypeScript on Bun + Native GPU (SDL3 GPU API / WebGPU) behind a read-only `RenderSnapshot` contract.
- **Bounded World:** Fixed `512 × 512 × 128` voxel grid (33,554,432 voxels). No infinite chunk streaming, no entity hibernation, no floating-point origin shifting. All entities, caches, and AI remain active in RAM.
- **Hard Architectural Split:**
  - **Headless Simulation (`src/sim/`):** Owns voxel buffers, swept AABB physics, BFS lighting, physicalized crafting, fauna, pre-linguistic communication, and social/utility AI. Runs on a fixed 20 Hz tick with a seeded deterministic PRNG. **Zero graphics imports.**
  - **Dumb Renderer (`src/render/`):** Subscribes to dirty `16 × 16 × 16` chunk queues, builds meshes on worker threads, uploads vertex buffers, and renders instanced rigs. **Never mutates simulation state.**
- **Multiplayer Readiness:** All player input routes through `submitAction(playerId, action)` with `Map<playerId, entityId>` ownership, and every human (AI or player) shares the exact same symmetric `SocialGraph` matrices.
- **Verification Model:** All core systems are gated by headless `bun test` invariants.

---

## 2. Core Memory Layout & Addressing
- `WORLD_X = 512`, `WORLD_Z = 512`, `WORLD_Y = 128`, `WORLD_VOLUME = 33,554,432`.
- `voxels: Uint16Array` (67.1 MB): bits `0..11` Block ID (`0 = AIR`), bits `12..15` 4-bit Metadata.
- `light: Uint8Array` (33.5 MB): bits `4..7` Skylight (`0..15`), bits `0..3` Blocklight (`0..15`).
- Y-major index: `(y << 18) | (z << 9) | x`.
- `ChunkTracker`: `32 × 32 × 8 = 8,192` logical chunks (`16 × 16 × 16`), with boundary + diagonal AO dirtying clamped to world bounds.

---

## 3. Physicalized Inventory & Organic + Lithic Crafting
- **No abstract grid inventory, no abstract crafting menus.**
- 7 physical slots: `Head`, `Torso`, `Legs`, `Feet`, `Back`, `MainHand`, `OffHand`.
- **Two-Hand Crafting (`MainHand` + `OffHand`):** Hammerstone / AntlerBillet knapping on `FlintCore` -> `FlintFlake` + `AcheuleanBiface`; twisting `PlantFiber` -> `Cordage`; hafting stone/antler points to `WoodShaft` with `Sinew` / `Pitch`.
- **In-World Voxel Processes:** Fire-hardening `WoodShaft` in `HearthLit`; soaking `RawHide` in `Water`; scraping/curing hide on `DryingRack`; heating `PineResin` beside a lit hearth into `Pitch`.

---

## 4. Social Graph, Pre-Linguistic Tokens & Emotional Concealment
- **Symmetric Pairwise Matrices (<32 KB):** Flat `Int8Array` (`64 × 64`) for `affinity`, `fear`, `debt`, and `kinship` across all humans (both AI and player-controlled).
- **Pre-Linguistic Tokens:** Composable 2–3 token proto-utterances (`[SignalToken, Subject?, Qualifier?]`) emitted locally within LOS/hearing radius and surfaced as diegetic visual/posture cues in `RenderSnapshot`.
- **Composure & Reading Feelings:** Most humans have low `composure` and visibly leak true attitudes (`Warm`, `Guarded`, `Hostile`, `Fearful`, `Guilty`); rare high-composure individuals can mask intent unless pierced by high observer `perceptiveness`, familiarity, or acute stress tells.

---

## 5. Headless Test Invariants (`bun test`)
All 17 core engine invariants (Addressing & Memory 1–3, Dirty Tracking 4–7, Meshing & Lighting 8–12, Physics & Gameplay AI 13–17) plus communication tokens, composure/emotion reading, symmetric player outward relations, physicalized organic+lithic crafting, determinism, and zero-graphics-import checks.
