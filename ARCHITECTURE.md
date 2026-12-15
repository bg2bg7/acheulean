# ARCHITECTURE.md — Acheulean: Bounded Stone Age Voxel Survival Engine

## 1. System Overview & Constraints
- **Genre / Loop:** Ironman/permadeath early Stone Age social predator survival in a bounded valley. Emergent hominid cooperation, pre-linguistic communication, emotional concealment, group hunting, camp upkeep, and external raids. On death, player control transfers to an eligible child/grandchild entity.
- **Stack:** Strict TypeScript on Bun + Native GPU (SDL3 GPU API / WebGPU) behind a read-only `RenderSnapshot` contract.
- **Bounded World:** Fixed `512 × 512 × 128` voxel grid (33,554,432 voxels). No infinite chunk streaming, no entity hibernation, no floating-point origin shifting. All entities, caches, and AI remain active in RAM.
- **Hard Architectural Split:**
  - **Headless Simulation (`src/sim/`):** Owns voxel buffers, swept AABB physics, BFS lighting, micro-climate, Paleolithic construction/decay, physicalized crafting, opaque nutrition, decoupled food psychology, fauna, pre-linguistic communication, and autonomous social/utility AI. Runs on a fixed 20 Hz tick with a seeded deterministic PRNG (`Xoshiro128**`). **Zero graphics imports.**
  - **Dumb Renderer (`src/render/`):** Subscribes to dirty `16 × 16 × 16` chunk queues, builds face-culled meshes with baked 2-bit vertex AO (`2 × u32` per vertex), and consumes read-only `RenderSnapshot`s. **Never mutates simulation state.**
- **Multiplayer Readiness:** All player input routes through `submitAction(playerId, action)` with `Map<playerId, entityId>` ownership, `extractRenderSnapshot(sim, viewerPlayerId)` filters perceptual cues per viewer, and every human (AI or player) shares the exact same symmetric `SocialGraph` matrices.
- **Verification Model:** All core systems are gated by headless `bun test` invariants (48 tests across 16 files) and multi-seed seasonal soak analysis (`bun run soak`).

---

## 2. Core Memory Layout & Addressing
- `WORLD_X = 512`, `WORLD_Z = 512`, `WORLD_Y = 128`, `WORLD_VOLUME = 33,554,432`.
- `voxels: Uint16Array` (67.1 MB): bits `0..11` Block ID (`0 = AIR`), bits `12..15` 4-bit Metadata.
- `light: Uint8Array` (33.5 MB): bits `4..7` Skylight (`0..15`), bits `0..3` Blocklight (`0..15`).
- Y-major index: `(y << 18) | (z << 9) | x` — worldgen and `initSkylight` sweep in strictly Y-major sequential order with a 256 KB L2-resident blocked-column mask.
- `ChunkTracker`: `32 × 32 × 8 = 8,192` logical chunks (`16 × 16 × 16`), with boundary + diagonal AO dirtying clamped to world bounds.
- `WorldOverlays`: sparse `Map<voxelIndex, ...>` overlays for `bloodDecals`, `storageNodes`, `hearths`, `craftProcesses`, and `structures`.

---

## 3. Physicalized Inventory, Organic + Lithic Crafting & Paleolithic Construction
- **No abstract grid inventory, no abstract crafting menus.**
- 7 physical slots: `Head`, `Torso`, `Legs`, `Feet`, `Back`, `MainHand`, `OffHand`.
- **Two-Hand Crafting (`MainHand` + `OffHand`):** Hammerstone / AntlerBillet knapping on `FlintCore` -> `AcheuleanBiface` + `FlintFlake`; twisting `PlantFiber` -> `Cordage`; weaving `WovenBasket` / `GrassCape`; stitching `FurTunic` / `HideHood` / `HideLeggings` / `LeatherWraps` with `BoneAwl`; assembling `Torch` / `DiggingStick`; hafting with `Sinew` / `PitchAdhesive`; skin-wrapping `MarrowBone`s; cracking marrow & wild nuts.
- **In-World Voxel Processes:** Fire-hardening `WoodShaft` & ember-roasting in `HearthLit`; pit-roasting in `EarthOven`; soaking `RawHide` in `Water`; curing hide & smoking meat/fish on `DryingRack`; anvil-cracking on `StoneAnvil`; smoking `WildHive` with a `Torch`; `CarcassQuarter` breakdown; skill-gated hearth relighting.
- **Limited Paleolithic Construction & Decay:** Soft-earth excavation only (`Dirt`, `Grass`, `Sand`, `Clay`, `Snow` — never `Stone` bedrock). Grounded structures (`DryStoneWall` max 2 high, supported `LeanToCanopy`, `ThornBarrier`, `LogCrossing`, `Bedding`) tracked in `WorldOverlays.structures` with weather-accelerated integrity decay that collapses back to `AIR` (dirtying chunks & restoring skylight) at `0` integrity.

---

## 4. Micro-Climate, Opaque Nutrition & Decoupled Food Psychology
- **Deterministic Weather & Micro-Climate:** 5-state seasonal weather (`Clear`, `Overcast`, `Rain`, `Snow`, `Storm`). O(1) per-actor evaluation computes shade/Summer solar heat from 4-bit skylight, upwind windbreaks via 5-voxel 3D DDA raycast (halving hearth fuel burn & blocking wind chill), rain/water-wading wetness (soaking hides & accelerating unroofed hearth burn `2.5×`), and comfort/bedding (overnight stress relief & natural healing).
- **Opaque Nutrition (`src/sim/entities/nutrition.ts`):** Hidden physiological pools (`shortEnergy`, `fatReserves`, `proteinPool`, `lipidPool`, `forageMicro`, `mineralMicro`, `gutLoad`, `toxinLoad`, `leanProteinRatio` for **rabbit starvation**). Strictly hidden from `RenderSnapshot`, which surfaces only diegetic `SomaticSymptom`s and `CravingCue`s.
- **Decoupled Psychological Variety (`src/sim/entities/psychology.ts`):** Rolling 12-meal sensory-input history tracking `(FoodFamily, PrepMethod)` novelty vs. monotony independently of strict nutrition, plus personal food preferences, supernormal treats (`WildHoneycomb`, `FermentedFruit`), and `1.4×` hearth social-feasting bonuses.

---

## 5. Social Graph, Pre-Linguistic Tokens, Composure & Autonomous Survival
- **Symmetric Pairwise Matrices (16 KB):** Flat `Int8Array` (`64 × 64`) for `affinity`, `fear`, `debt`, and `kinship` across all humans, with structural cohesion metrics (`computeSocialGraphMetrics`: `meanAffinity`, `strongBondDensity`, `reciprocityIndex`, `isolatedCount`).
- **Pre-Linguistic Tokens:** Composable 1–3 token proto-utterances (`[CommToken, Subject?, Qualifier?]`) emitted locally within LOS/hearing radius and surfaced as diegetic visual/posture cues in `RenderSnapshot`.
- **Composure & Reading Feelings:** Skewed-low `composure` vs. observer `perceptiveness`, proximity, and kinship; rare high-composure outliers mask hostility/guilt unless pierced by acute stress micro-expression tells.
- **Autonomous Survival & Winter Soak:** Practice-improved skills (`knapping`, `foraging`, `hunting`, `foodPrep`, `firecraft`), personality traits (`generosity`, `boldness`, `sociability`), seasonal resource ecology (`ValleyResourceEcology`), positive bonding (`bonding.ts`), and closed-loop 1 Hz autonomous AI (`utilityAi.ts`), validated across multi-seed Spring → Winter soaks (`bun run soak`).

---

## 6. Diploid Genetics, 64-Slot Recycling, Life Stages & Patrilocal Exogamy
- **64-Slot Internal Cap + Unlimited Turnover (`src/sim/entities/pool.ts`, `src/sim/social/graph.ts`):** Only local `Faction.Band` and `Faction.Outcast` humans consume one of the `MAX_HUMANS = 64` internal `SocialGraph` slots (`16 KB`). Departed/dead slots recycle via `freeHumanIndices` + `clearHumanSlot()`, while permanent `lineageId` records persist in `pool.genealogy`.
- **16-Locus Diploid Genetics (`src/sim/entities/genetics.ts`):** `Uint8Array(32)` per human, Mendelian recombination with 3% mutation drift, projecting directly onto `composure`, `perceptiveness`, temperament biases, `coldResilienceC`, `peakStaminaMult`, and `toxinResistance`, with homozygosity-based `inbreedingLoad` penalties.
- **Compressed Playable Life Stages & Fertility (`src/sim/entities/reproduction.ts`):** `Infant` (1 season) → `Child` (2 seasons, hearth-observation skill learning) → `Adult` (8 seasons) → `Elder` (4+ seasons, mentorship + gradual senescence past 15 seasons). Conception requires `fatReserves >= 950 && lipidPool >= 300`.
- **Tribe-Level External Relations & Patrilocal Exogamy (`src/sim/social/tribes.ts`):** External tribes (`Riverfolk`, `Ridgeclan`, `Northsteppe`) are tracked at the tribe level (`disposition`, `fear`, `exogamyTies`) with zero internal `SocialGraph` slot overhead (`humanIndex = -1` for `Warband` and `Suitor`). Outbound unmarried band males depart off-map for 2–4 seasons and return with an outbred foreign wife; inbound foreign suitors perform bride-service labor until an unmarried band woman departs with them — or are expelled via `expel_suitor` (`disposition -= 25`).

---

## 7. Headless Test Invariants (`bun test`)
48 tests across 16 suites covering all 17 core engine invariants (Addressing & Memory 1–3, Dirty Tracking 4–7, Meshing & Lighting 8–12, Physics & Gameplay AI 13–17), pre-linguistic communication & composure, physicalized organic+lithic crafting, opaque nutrition & psychological variety, autonomous winter survival & social-graph divergence, micro-climate & Paleolithic construction/decay, diploid genetics & 64-slot recycling, life-stage aging & patrilocal exogamy, active camp defense, wildlife retaliation & social-feeling injury care, determinism, and zero-graphics-import enforcement in `src/sim/`.

