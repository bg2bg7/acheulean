![A small fire flickering in a dark cave surrounded by Acheulean stone tools and spears](assets/cave_hearth.jpg)

# Acheulean

**Acheulean** is a bounded, ironman/permadeath early Stone Age **social predator survival** engine built in strict TypeScript on Bun.

You are not a lone crafting god in an infinite procedurally streamed sandbox. You are one hominid in a small band living inside a fixed `512 × 512 × 128` valley — hunting megafauna together, hoarding or sharing meat around a fragile hearth, reading the posture and eyes of bandmates who have no spoken language, and surviving long enough to pass control to a child or grandchild when you die.

---

## Core Design Pillars

### 1. Pre-Linguistic Communication (Proto-Utterance Tokens)
Hominids in the Acheulean do not have grammar or spoken language, but they communicate constantly through **composable 2–3 token proto-utterances** (gestures, vocalizations, posture shifts, and pointing) — e.g., `[ALARM, WOLF, NORTH]`, `[RALLY, MAMMOTH]`, `[ACCUSE, BRAM, MEAT]`, `[APPEASE, SELF]`.
- Signals propagate strictly within local line-of-sight or hearing radius (zero global knowledge).
- Utterances carry diegetic visual/posture representations in `RenderSnapshot` so both players and NPCs interpret the same world signals.

### 2. Reading Feelings & Emotional Concealment
Humans are social predators — and most humans are bad at hiding how they feel.
- Every hominid has a true internal social state (`affinity`, `fear`, `debt`, `kinship`) and a **composure** trait (skewed low across the population, with rare high-composure outliers capable of maintaining a "poker face").
- Observers (players and NPCs alike) perceive diegetic **emotional cues** (warmth, guardedness, hostility, fear, evasive guilt, or masked neutrality) based on target composure vs. observer **perceptiveness** and familiarity.
- Acute stress (bleeding, being caught near another's cache, confrontation) causes micro-expression tells to leak even through high composure.

### 3. Symmetric Reciprocal Relations & Multiplayer-Ready Architecture
- There is no special-case "player reputation" separate from NPCs. Every human — AI or player-controlled — occupies a symmetric row and column in the flat `Int8Array` `SocialGraph` (`< 32 KB`).
- A player's outward attitude rows update from their overt actions and communicative gestures (sharing meat, grooming/appeasing, threatening, stealing, standing alongside in a hunt), enabling true reciprocity and seamless AI/heir handover.
- Player input routes through `submitAction(playerId, action)` backed by `Map<playerId, entityId>`, keeping the deterministic 20 Hz simulation natively ready for future `1..N` multiplayer.

### 4. Hardcore Physicalized Survival & Organic + Lithic Tech
No abstract inventory grids. No abstract crafting menus.
- **Physicalized Inventory:** 7 body slots (`Head`, `Torso`, `Legs`, `Feet`, `Back`, `MainHand`, `OffHand`). Hauling a `CarcassQuarter` on `Back` halves sprint speed and blocks two-handed spears; wet hides lose insulation until dried beside a lit hearth.
- **Beyond Stone:** Stone bifaces and flakes are simply what survived for archaeologists. Acheulean technology is overwhelmingly organic and perishable — **wood, bark, bone, antler, sinew, raw/cured hide, plant fiber cordage, pine resin/pitch, and fire-hardening**.
- **In-Hand & In-World Crafting:** Craft directly by combining `MainHand` + `OffHand` (knapping a `FlintCore` with a `Hammerstone` or `AntlerBillet` to shed `FlintFlake`s and shape an `AcheuleanBiface`; twisting `PlantFiber` into `Cordage`; hafting with `Sinew` and heated `Pitch`) or through multi-tick world-voxel processes (fire-hardening a `WoodShaft` in a lit `HearthLit`, soaking `RawHide` in `Water`, scraping and curing hides on a `DryingRack`).

### 5. Food Variety, Opaque Nutrition & Psychological Reward
- **Acheulean Diet & Physical Prep:** Tubers (ember-roasted or earth-oven pit-roasted), lean meat & marrow bones (Qesem Cave skin-wrapped caching & anvil/hammerstone cracking), wild nuts, smoked fish, shellfish, roasted tortoises, insects, wild honeycomb (smoked from hives with a torch), and seasonal fermented fruit.
- **Opaque Physiology:** Hidden internal energy, fat, protein, lipid, micronutrient, and gut/toxin pools (including **rabbit starvation**) are never shown as raw HUD bars — surfaced only through diegetic somatic symptoms and bodily cravings.
- **Decoupled Psychological Variety:** A rolling 12-meal sensory-input history tracks novelty vs. monotony independently of nutrition. Monotony spikes stress (eroding composure and driving AI hominids to forage further afield), changing preparation methods restores novelty, supernormal treats (wild honey, fermented fruit) deliver immediate hedonic relief even when nutritionally poor, and eating around a lit hearth with trusted bandmates amplifies morale and warmth.

### 6. Bounded Valley, Hard Architectural Split
- **Fixed World:** `512 × 512 × 128` (`33,554,432` voxels) in two flat contiguous `TypedArray`s (`67.1 MB` voxels, `33.5 MB` lighting). No chunk streaming, no entity hibernation, no origin shifting.
- **Headless Simulation (`src/sim/`):** Fixed 20 Hz tick, seeded `Xoshiro128**` PRNG, swept AABB physics (`Y -> X -> Z`), 3D DDA raycasting, bounded 3D voxel A*, BFS skylight/blocklight, fauna ecology, `HuntSquad` tactical flanking, and social/gossip/raid AI. **Zero graphics imports.**
- **Dumb Renderer Contract (`src/render/`):** Subscribes to dirty `16 × 16 × 16` chunk queues, builds face-culled meshes with 2-bit baked vertex AO (`2 × u32` per vertex), and consumes read-only `RenderSnapshot`s containing 8-part modular voxel rig instances and 16-bit diegetic condition tints.

---

## Project Layout

```text
assets/                      # README & diegetic visual assets
src/
├── index.ts                 # Public engine exports
├── sim/                     # Headless deterministic simulation (zero graphics imports)
│   ├── blocks.ts            # BlockId registry (terrain, hearth, earth oven, stone anvil, hive)
│   ├── clock.ts             # 20 Hz clock, day/night, 4 seasons, ambient temp, 2D wind
│   ├── commands.ts          # Typed Action union & multiplayer-ready command routing
│   ├── prng.ts              # Seeded Xoshiro128** PRNG
│   ├── simulation.ts        # Top-level 20 Hz orchestrator
│   ├── world/               # WorldBuffers, ChunkTracker, BFS lighting, overlays, worldgen
│   ├── physics/             # Swept AABB (Y->X->Z), 3D DDA raycast, bounded 3D A*
│   ├── items/               # 7-slot physical inventory, organic + lithic items, food profiles, physical crafting
│   ├── entities/            # SoA entity pools, opaque nutrition, psychological variety, survival, combat, lineage
│   ├── fauna/               # Wind/vision sensory cones, predators, HuntSquad blackboard
│   ├── social/              # SocialGraph, proto-utterance tokens, emotion/composure, memory, gossip, raids
│   └── ai/                  # Hominid utility AI
├── render/                  # Read-only mesher, worker batching, 8-part rigs, RenderSnapshot
└── cli/                     # Headless CLI valley runner
tests/                       # All 17 architectural invariants + social/crafting/nutrition/determinism suites
```

---

## Quick Start

Requires [Bun](https://bun.sh/) (`>= 1.2`).

```bash
# Install dev dependencies (TypeScript & Bun types)
bun install

# Run all headless invariant & simulation tests
bun test

# Strict TypeScript typecheck
bun run typecheck

# Step a seeded 512x512x128 valley simulation from the CLI
bun run sim 42 200
```

---

## Architecture & Verification

See [ARCHITECTURE.md](ARCHITECTURE.md) for the memory layout, chunk dirtying rules, vertex packing, and the 17 headless `bun test` invariants that gate engine correctness.

## License

GNU Affero General Public License v3.0 (AGPL-3.0-only) — see [LICENSE](LICENSE).
