![A small fire flickering in a dark cave surrounded by Acheulean stone tools and spears](assets/cave_hearth.jpg)

# Acheulean

**[Play in Browser (Pure WebGPU)](https://bg2bg7.github.io/acheulean/)** — runs the full 20 Hz simulation locally in a browser Web Worker (requires a WebGPU-capable browser).

**Acheulean** is a bounded, ironman/permadeath early Stone Age **social predator survival** engine built in strict TypeScript on Bun.

You are not a lone crafting god in an infinite procedurally streamed sandbox. You are one hominid in a small band living inside a fixed `512 × 512 × 128` valley — hunting megafauna together, hoarding or sharing meat around a fragile hearth, reading the posture and eyes of bandmates who have no spoken language, maintaining perishable windbreaks and lean-to shelters against winter storms, and surviving long enough to pass control to a child or grandchild when you die.

---

## Core Design Pillars

### 1. Pre-Linguistic Communication (Proto-Utterance Tokens)
Hominids in the Acheulean do not have grammar or spoken language, but they communicate constantly through **composable 1–3 token proto-utterances** (gestures, vocalizations, posture shifts, and pointing) — e.g., `[ALARM, PREDATOR, NORTH]`, `[RALLY, PREY]`, `[ACCUSE, MEAT]`, `[APPEASE, SELF]`, `[GROOM, SELF]`.
- Signals propagate strictly within local line-of-sight or hearing radius (zero global knowledge).
- Utterances carry diegetic visual/posture representations in `RenderSnapshot` so both players and NPCs interpret the same world signals.

### 2. Reading Feelings & Emotional Concealment
Humans are social predators — and most humans are bad at hiding how they feel.
- Every hominid has a true internal social state (`affinity`, `fear`, `debt`, `kinship`) and a **composure** trait (skewed low across the population, with rare high-composure outliers capable of maintaining a "poker face").
- Observers (players and NPCs alike) perceive diegetic **emotional cues** (`Warm`, `Guarded`, `Hostile`, `Fearful`, `GuiltyEvasive`, or `NeutralMasked`) based on target composure vs. observer **perceptiveness**, proximity, and kinship.
- Acute stress (bleeding, theft guilt, dietary monotony, confrontation) causes micro-expression tells to leak even through high composure.

### 3. Symmetric Reciprocal Relations, Bonding & Multiplayer-Ready Architecture
- Every human — AI or player-controlled — occupies a symmetric row and column in the flat `Int8Array` `SocialGraph` (`16 KB`).
- Overt actions (`share_meat`, `attack`, `communicate`, `build`, `repair`) update both inward and outward rows symmetrically.
- **Positive Bonding vs. Friction:** Cooperative `HuntSquad` kills, preference/craving-matched food & crafted-tool gifting (`creatorId` provenance), witnessed hearth tending & shelter maintenance, nightly hearth grooming, and bonded pair-foraging forge strong trust graphs that survive winter — while stinginess, hoarding, and cache pilfering fracture bands into collapse.
- Player input routes through `submitAction(playerId, action)` backed by `Map<playerId, entityId>`, keeping the deterministic 20 Hz simulation natively ready for `1..N` multiplayer.

### 4. Hardcore Physicalized Crafting & Organic + Lithic Tech
No abstract inventory grids. No abstract crafting menus.
- **Physicalized Inventory:** 7 body slots (`Head`, `Torso`, `Legs`, `Feet`, `Back`, `MainHand`, `OffHand`). Hauling a `CarcassQuarter` on `Back` halves sprint speed and blocks two-handed spears; wet hides lose up to 85% of their insulation until dried beside a lit hearth.
- **Beyond Stone:** Stone bifaces and flakes are simply what survived for archaeologists. Acheulean technology is overwhelmingly organic and perishable — **wood, bark, bone, antler, sinew, raw/cured hide, plant fiber cordage, pine resin/pitch, and fire-hardening**.
- **In-Hand & In-World Crafting:** Combine `MainHand` + `OffHand` (knapping a `FlintCore` with a `Hammerstone` or `AntlerBillet` into an `AcheuleanBiface` + `FlintFlake`; twisting `PlantFiber` into `Cordage`; weaving `WovenBasket` / `GrassCape`; stitching `FurTunic` / `HideHood` / `HideLeggings` / `LeatherWraps` with a `BoneAwl`; making `Torch` / `DiggingStick`; Qesem Cave skin-wrapped `MarrowBone` caching) or run multi-tick world-voxel processes (`HearthLit`, `EarthOven`, `DryingRack`, `StoneAnvil`, `Water`, `WildHive`), plus full `CarcassQuarter` breakdown and `firecraft`-gated hearth relighting.

### 5. Food Variety, Opaque Nutrition & Psychological Reward
- **Acheulean Diet & Physical Prep:** Tubers (ember-roasted or earth-oven pit-roasted), lean meat & marrow bones (skin-wrapped caching & anvil/hammerstone cracking), wild nuts, smoked fish, shellfish, roasted tortoises, insects, wild honeycomb (smoked from hives with a torch), and seasonal fermented fruit.
- **Opaque Physiology:** Hidden internal energy, fat, protein, lipid, micronutrient, and gut/toxin pools (including **rabbit starvation**) are never shown as raw HUD bars — surfaced only through diegetic somatic symptoms (`GnawingHunger`, `Lethargic`, `Shivering`, `Cramping`, `SlowClotting`, `Nauseous`, `RabbitStarvation`, `Robust`) and vague bodily cravings.
- **Decoupled Psychological Variety:** A rolling 12-meal sensory-input history tracks novelty vs. monotony independently of nutrition. Monotony spikes stress (eroding composure and driving AI hominids to forage further afield), changing preparation methods restores novelty, personal `FoodFamily` preferences and supernormal treats (`WildHoneycomb`, `FermentedFruit`) deliver immediate hedonic relief even when nutritionally poor, and eating around a lit hearth with trusted bandmates amplifies morale (`1.4×`).

### 6. Micro-Climate, Comfort & Limited Paleolithic Construction
- **Deterministic Weather & Micro-Climate:** 5-state seasonal weather (`Clear`, `Overcast`, `Rain`, `Snow`, `Storm`). Existing RAM buffers drive O(1) **shade & Summer solar heat stress** (`skylight === 15`), **5-voxel upwind windbreaks** (cutting wind chill on actors and halving hearth fuel burn), **rain & water-wading wetness** (soaking hides and burning unroofed hearths `2.5×` faster), and **comfort/bedding** (accelerating overnight stress relief and natural health recovery).
- **Strictly Paleolithic Landscaping & Building:** Soft-earth excavation (`Dirt`, `Grass`, `Sand`, `Clay`, `Snow` — never solid `Stone` bedrock) and grounded low-tech structures (`DryStoneWall` capped at 2 high, supported `LeanToCanopy`, `ThornBarrier`, `LogCrossing` over `Water`, and `Bedding`).
- **Weathering & Communal Maintenance:** All built structures erode with time, rain, and storms — collapsing back to `AIR` (dirtying chunks & restoring skylight) at `0` integrity unless repaired by band members.

### 7. Diploid Genetics, Life-Stage Aging & Patrilocal Exogamy
- **Permanent 64-Member Tribe Cap & Unlimited Turnover:** Internal `SocialGraph` slots (`MAX_HUMANS = 64`, `16 KB`) are cleanly recycled via free-lists (`releaseActorSlot` + `clearHumanSlot`) while every human retains an immutable `lineageId` in a permanent genealogy registry.
- **16-Locus Diploid Genetics:** Each human carries a 32-byte diploid genome (`Uint8Array(32)`) inherited via Mendelian recombination with 3% mutation drift. Alleles express directly onto `composure`, `perceptiveness`, temperament biases, `coldResilienceC`, `peakStaminaMult`, and `toxinResistance`, with homozygosity-driven **inbreeding depression** penalizing fertility, cold resilience, and stamina.
- **Compressed Playable Life Stages & Metabolic Fertility:** `Infant` (1 season) → `Child` (2 seasons, hearth-observation skill learning from Adults & Elders) → `Adult` (8 seasons) → `Elder` (4+ seasons, higher skill mentorship, gradual senescence past 15 seasons). Female conception is gated by hidden `fatReserves` and `lipidPool` (low-fat amenorrhea).
- **Tribe-Level External Relations & Patrilocal Exogamy:** Neighboring valley tribes (`Riverfolk`, `Ridgeclan`, `Northsteppe`) are tracked at the tribe level (`disposition`, `fear`, `exogamyTies`) without consuming any of the 64 internal `SocialGraph` slots. Unmarried adult band males can venture off-map for 2–4 seasons and return with an outbred foreign wife; visiting foreign males (`Faction.Suitor`) enter to perform bride-service labor (hearth tending, foraging into `BAND_COMMONS`, camp repair) until an unmarried band woman departs with them — or until expelled (`expel_suitor`), which sours tribe disposition and raises warband raid risk.

### 8. Autonomous Survival Loops, Active Defense & Hard Split
- **Autonomous, Not Effortless:** NPCs have practice-improved skills (`knapping`, `foraging`, `hunting`, `foodPrep`, `firecraft`), personality traits (`generosity`, `boldness`, `sociability`), and seasonal resource scarcity. Cooperative bands keep fire lit, build/repair camp shelter, hunt in squads, **actively defend camp against probing predators, raiding outcasts, warbands, and retaliating megafauna (`Mammoth`s charge & gore; cornered `Deer` kick back)**, and **tend injured/bleeding bandmates according to social feeling (`affinity + kinship >= 5`)** while despised rivals are left to bleed out.
- **Fixed World:** `512 × 512 × 128` (`33,554,432` voxels) in two flat contiguous `TypedArray`s (`67.1 MB` voxels, `33.5 MB` lighting). No chunk streaming, no entity hibernation, no origin shifting.
- **Headless Simulation (`src/sim/`):** Fixed 20 Hz tick (`~0.27 ms/tick` with 60 active actors), seeded `Xoshiro128**` PRNG, swept AABB physics (`Y -> X -> Z`), 3D DDA raycasting, bounded 3D voxel A*, BFS skylight/blocklight. **Zero graphics imports.**
- **Dumb Renderer Contract (`src/render/`):** Subscribes to dirty `16 × 16 × 16` chunk queues, builds face-culled meshes with 2-bit baked vertex AO (`2 × u32` per vertex), and consumes read-only `RenderSnapshot`s containing 8-part modular voxel rig instances, 16-bit diegetic condition tints, proto-utterances, perceived emotion cues, somatic/hedonic state, and micro-climate cues.

---

## Project Layout

```text
assets/                      # README & diegetic visual assets
src/
├── index.ts                 # Public engine exports
├── sim/                     # Headless deterministic simulation (zero graphics imports)
│   ├── blocks.ts            # BlockId registry (terrain, stations, Paleolithic structures)
│   ├── clock.ts             # 20 Hz clock, day/night, 4 seasons, 5-state weather, temp, 2D wind
│   ├── commands.ts          # Typed Action union & multiplayer-ready command routing
│   ├── prng.ts              # Seeded Xoshiro128** PRNG
│   ├── simulation.ts        # Top-level 20 Hz orchestrator
│   ├── world/               # WorldBuffers, ChunkTracker, BFS lighting, overlays, microclimate, construction, resources, worldgen
│   ├── physics/             # Swept AABB (Y->X->Z), 3D DDA raycast, bounded 3D A*
│   ├── items/               # 7-slot physical inventory, organic + lithic items, food profiles, physical crafting
│   ├── entities/            # SoA pools (64-slot recycling), diploid genetics, aging/reproduction, traits, nutrition, psychology, survival, combat, lineage
│   ├── fauna/               # Wind/vision sensory cones, retaliating wildlife, predators, HuntSquad blackboard
│   ├── social/              # SocialGraph & metrics, bonding & wound care, proto-utterances, emotion/composure, memory, gossip, external tribes & exogamy, raids
│   └── ai/                  # Closed-loop autonomous hominid utility AI, camp defense & suitor bride-service
├── render/                  # Read-only mesher, worker batching, 8-part rigs, RenderSnapshot
├── server/                  # Bun HTTP + WebSocket host & binary chunk mesh protocol (`bun run play`)
├── client/                  # Pure WebGPU first-person renderer (WGSL), dual-hand viewmodel & diegetic HUD
└── cli/                     # Headless valley runner (`sim`) & multi-seed winter soak analyzer (`soak`)
tests/                       # 51 tests across 17 files (all 17 core invariants + social/crafting/nutrition/survival/microclimate/genetics/defense/webgpu)
```

---

## Quick Start

Requires [Bun](https://bun.sh/) (`>= 1.2`) and a WebGPU-capable browser (Chrome/Edge 113+, Firefox/Safari with WebGPU).

```bash
# Install dev dependencies (TypeScript & Bun types)
bun install

# Launch the first-person pure WebGPU client & 20 Hz Bun valley server
bun run play

# Build the 100% static GitHub Pages bundle (dist/index.html + client.js + worker.js)
bun run build:pages

# Run all 51 headless invariant, simulation & WebGPU protocol tests
bun test

# Strict TypeScript typecheck
bun run typecheck

# Step a seeded 512x512x128 valley simulation from the CLI
bun run sim 42 200

# Run a 16-seed Spring->Winter autonomous soak & compare surviving vs. collapsing social graphs
bun run soak 16
```

---

## Architecture & Verification

See [ARCHITECTURE.md](ARCHITECTURE.md) for the memory layout, chunk dirtying rules, vertex packing, micro-climate/construction rules, and the headless `bun test` invariants that gate engine correctness.

## License

GNU Affero General Public License v3.0 (AGPL-3.0-only) — see [LICENSE](LICENSE).
