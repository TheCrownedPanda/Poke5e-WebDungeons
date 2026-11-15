# Inventory — Poke Dungeons (Poke5e Table Companion build)

Written 2026-11-14 at the start of phase 1. Covers the forked Poke5e repo and the two Foundry modules used as data and logic sources.

Layout on disk:

```
PokeApp/
  poke5e/                      fork of Auroratide/poke5e (branch: table-companion, remote "upstream")
  refs/pokemon5e-foundry-module  MissingGlitch module (read-only reference)
  refs/Pokemon5e-Tools-Module    TheCrownedPanda module (read-only reference)
```

> **Windows note:** this machine has `core.autocrlf=true`. That corrupts Foundry LevelDB packs (the `CURRENT` file gets a CR). Clone the Foundry module with `git -c core.autocrlf=false clone ...`.

---

## 1. Poke5e (Auroratide/poke5e)

### Stack

- SvelteKit 2 + Svelte 5, static adapter, Vite 8, pnpm 10, TypeScript, Paraglide i18n (en, es, fr, de, pt).
- Vitest in browser mode (Playwright Chromium) for unit tests; Playwright for smoke tests; Deno for Supabase edge functions.
- Supabase via the Supabase CLI (`pnpm supabase start`, Docker required). A separate `docker-compose.yml` runs a SeaweedFS S3 store (`storage/`) for user-uploaded assets (trainer and Fakémon avatars) on ports 9000/9001. **There is no `minio/` folder**; `storage/` replaced it.

### Folders

| Folder | Contents |
| --- | --- |
| `src/lib/` | All app logic. Rules modules live in `src/lib/poke5e/` (catching, encounters, experience, level-up, habitat, sr, species, resting, pokeslots…), `src/lib/dnd/` (attributes, dice, hit dice, level, skills…), `src/lib/moves`, `src/lib/pokemon` (types, nature, status, evolution, ability, STAB), `src/lib/trainers`, `src/lib/fakemon`, `src/lib/items`. |
| `src/routes/` | Pages: pokemon, moves, tms, items, rules, reference, fakemon, trainers, encounter-tool, backups, settings, resources, version-history, plus API routes under `(api)`. |
| `static/data/` | Game data as JSON (see below), translated copies in `de/ es/ fr/ pt/`. |
| `static/assets/` | 304 MB of art: `pokemon/<id>/{main,main-shiny,sprite,sprite-shiny}.png` (1,139 species) and `items/<id>/sprite.png`. |
| `static/unofficial/` | Fakémon art plus `attribution.json` per Fakémon. |
| `supabase/` | `migrations/` (26 files), `seed.sql`, `functions/user-assets` (Deno), `config.toml`. |
| `scripts/` | Data build scripts (PokéAPI/Showdown scrapers, moveset builders, localization). |
| `test/` | `db/` (RLS/RPC tests against local Supabase), `smoke/`, `srd/` Playwright suites. |
| `messages/` | Paraglide UI strings per language. |
| `docs/` | `localization.md` (plus this file). |

### Where data lives

All reference data is static JSON served from `static/data/` and fetched at runtime by stores (`$lib/*/store`). Supabase only holds user content (trainers, Pokémon instances, Fakémon, evolutions, errors).

| File | Shape | Count |
| --- | --- | --- |
| `pokemon.json` | `{ items: Species[] }` — id, name, number, type[], size, sr, minLevel, eggGroup, gender, ac, hp, hitDice, speed[], attributes, skills, savingThrows, senses, abilities[{id, hidden}], moves{start, level2…level18, tm[], egg[]}, media{main, sprite, mainShiny, spriteShiny, attribution?}, habitat{biomes, nativeRegion, regions} | 1,151 |
| `moves.json` | `{ moves: Move[] }` — id, name, type, power[], time, pp, duration, range, description[], higherLevels, damage{dice by level, …} | 830 |
| `items.json` | `{ items: Item[] }` — id, name, type, cost, description[], media.sprite | 366 |
| `tms.json` | `{ tms: [{ id, move, cost }] }` | — |
| `evolution.json` | `{ items: [{ id, from, to, conditions[], effects[] }] }` | 538 |
| `abilities.json`, `biomes.json` (25), `origins.json` (8), `contest*.json` | `{ items: [...] }` | — |

### Sprites and art

- Served locally from `static/assets/...` and `static/unofficial/...`, referenced by absolute paths in `pokemon.json` (`/assets/pokemon/bulbasaur/sprite.png`). **No runtime dependency on poke5e.app** — verified: `/assets/pokemon/bulbasaur/sprite-shiny.png` loads from the local dev server.
- Shiny art is already present for every official species (`main-shiny.png`, `sprite-shiny.png`).
- Originally downloaded from PokéAPI by the scripts in `scripts/` (`script:get-pokemon-images`).
- User uploads (trainer avatars, custom Fakémon art) go to the S3 store at `PUBLIC_USER_ASSETS_BASE_URL`.

### Existing Trainers feature

- **Storage model:** no accounts. Each trainer row has a random `read_key` and `write_key`; keys are kept in the browser's localStorage (`TrainerLocalStorage`). Reads go through RPC `get_trainers(_read_keys)`, writes through RPCs that check the write key. Sharing = sharing the read key; editing = knowing the write key. This is the main thing phase 2 replaces with Supabase Auth + campaign RLS.
- **Already automated** (reuse these, don't rewrite):
  - Trainer level-up with a guided flow (`src/lib/poke5e/level-up`): `TrainerLevelTable`/`PokemonLevelTable` plus effect steps — IncreaseHp, IncreaseLevel, AsiOrFeat, NewMoves, StabIncrease, DamageIncrease, MaxSrIncrease, PokeslotIncrease, NewTrainerPath, AdditionalSpecialization, AcquiredPathFeature, MasterTrainer, PeakPower, TrainerResolve, EpicBoonFeat, PokemonTracker.
  - Trainer paths and specializations for both 2018 and 2024 rules (`trainers/paths`, `trainers/specializations`).
  - Pokémon level-up (`LevelUpPokemonPage`), evolution prompts (`EvolvePokemonPrompt`, evolution table), rest (`RestPokemonCard`), held items, moves with PP, status, nature, STAB customization, tera type, gender.
  - Inventory and money per trainer; trainer avatar upload.
  - Pokémon transfer between trainers via transfer codes (`pokemon-transfer`).
  - XP tables (`experience.ts`: 2024 formula `200 × level × SR` and the 2018 matrix), catch DC (`catching/CatchDc.ts`), HP by level (`DynamicLeveler`), random movesets (`MovesetGenerator`).
- **Backups** (`/backups`, `src/lib/site/backups`): exports the trainers and Fakémon the browser knows to a JSON file and re-imports them; schema at `/backups/schemas/2026-02`. This is the route for "import existing poke5e.app trainers".

### Versus Encounters (`/encounter-tool`)

Pick party (players' levels and Pokémon counts), difficulty (low ×1 / moderate ×1.5 / high ×2), optional biome, primary type, region (native to / found in), Pokémon limit. It builds an XP budget, rolls species from the filtered pool until the budget is met (max 20 Pokémon), lets you add/remove, and shows total XP. **Save to Trainers** creates a new read/write-key trainer holding the rolled Pokémon at their levels with HP and moves leveled (`Encounter.saveToTrainers`).

### Licence (`LICENSE`, verbatim summary)

- Code (`src/`): **ISC**, Copyright (c) 2021 Timothy Foster. Requires the copyright and permission notice to appear in all copies.
- Homebrew data (`static/data/`): **unlicensed**, with the disclaimer: "This is unofficial Fan Content and is not approved/endorsed by © Wizards of the Coast, © Game Freak, or © Nintendo Company Inc. Portions of the material may be property of © Wizards of the Coast, © Game Freak, or © Nintendo Company Inc."
- The owner states they have permission from the creators to reuse content and assets, on condition of a Credits page.

### Local run status

| Check | Result |
| --- | --- |
| `pnpm install` | OK |
| `pnpm dev` — home, `/pokemon/bulbasaur`, `/moves`, `/encounter-tool`, data JSON, shiny sprite | All 200, served locally |
| `pnpm test:unit` | 624 pass, 106 fail. **Every failure is a test that needs local Supabase** (trainers, fakemon, evolutions, transfer codes, backups). |
| `pnpm supabase start` | **Blocked: Docker is not installed on this machine.** Deno is also not installed (only needed for edge-function tests). |

---

## 2. MissingGlitch/pokemon5e-foundry-module (v0.13.0, MIT)

### Pack format

`packs/<name>/` are **LevelDB** databases (Foundry v11+ format). Keys look like `!actors!<id>`, `!actors.items!<actorId>.<itemId>`, `!items!<id>`, `!folders!<id>`, `!journal.pages!…`. Values are JSON Foundry documents.

Extractor: `node scripts/foundry-import/extract-packs.mjs <module-path> [outDir]` (uses `classic-level`; copies each pack to a temp dir so the source is never locked). Output goes to `scripts/foundry-import/out/<pack>.json` (git-ignored, regenerate on module update).

| Pack | Type | Documents |
| --- | --- | --- |
| `pokedex_bestiary` | Actor (dnd5e `npc`) | 1,140 actors, 9,103 embedded items, 3,294 effects |
| `pokemon_moves` | Item (`weapon`) | 800 moves, 397 effects |
| `items_and_consumables` | Item | 513 items in 26 folders (TMs, Medicine, Pokéballs, Berries, Held Items, Evolutionary Items, Mega Stones, Z-Crystals…) |
| `pokemon_features` | Item (`feat`) | 440: abilities, natures ('18 and '24), types, loyalty, feats, specialization bonuses |
| `trainers` | Item | 218: `class` (Trainer '18, Trainer '24), `subclass` (Ace Trainer, Breeder, Researcher…), `race` (regional origins), `background`, `feat` |
| `rules` | JournalEntry | 2 journals ("Pokémon Status Conditions", "Pokédex"), 1,151 pages |

Fields per document type:

- **Pokémon actor:** `system.abilities.<str..cha>.value/proficient`, `system.attributes.ac.flat`, `hp.value/formula` (hit die), `movement.walk/fly/swim/burrow/climb`, `system.details.cr` (= SR), `system.traits.size`, `skills`, embedded items (moves, abilities). Type, min level, egg group, gender, evolution and the level-by-level move list exist **only as HTML inside `system.details.biography`**, with `@UUID[...]{Name}` links — the compare script parses them.
- **Move:** `system.uses.max` = PP, `system.activities.*` (attack/save, `damage.parts[].custom.formula` like `1d4 + @mod`, damage type `pokemon_<type>`, range, save ability), description HTML with "Power:" and "At Higher Levels:" lines.
- **Item:** `system.price.value` (gp), `system.type.value`, `rarity`, `img`, folder.

### Automations to port

`esmodules/`: `inputUpdateMoves.js` (move damage scaling with level), `inputMoveManager.js` (learning moves on level-up), `inputEvolvePokemon.js`, `addPokemonSystemProperties.js`. Poke5e already has equivalents for both (`moves.json` `damage.dice` by level; `NewMoves` level-up effect), so port only behaviour that differs.

### Images

The module ships **no images**. Actor/item `img` fields point to `raw.githubusercontent.com/MissingGlitch/pokemon-images`. Sprites will continue to come from Poke5e's local `static/assets`.

### Comparison with Poke5e

Full table: [`DATA_CONFLICTS.md`](DATA_CONFLICTS.md), regenerate with `node scripts/foundry-import/compare.mjs > docs/DATA_CONFLICTS.md`.

| Area | Finding |
| --- | --- |
| Species HP | 177 species differ (mostly Gen 8–9 and regional forms, e.g. Toedscruel 49 vs 61, Ursaluna 125 vs 145) |
| Species other | SR 7, size 7, starting moves 13, speed 4, ability scores ~13, min level 3, hit dice 2, type 1 |
| Species coverage | 94 Poke5e ids not matched in Foundry, 83 Foundry names not matched in Poke5e — mostly form naming (e.g. "Toxtricity (Low Key)") plus Fakémon present only in Poke5e |
| Moves | PP agrees everywhere; 13 damage-type and 9 power differences; 30 Poke5e moves absent from Foundry |
| Items | Foundry has 232 items Poke5e lacks (gear, kits, food, herbs, Z-crystals, plates); 16 price differences |

**Decision needed from the owner: which source wins on conflicts.** Nothing is merged yet. The default proposed: Poke5e wins for species/moves (it's what the app's rules code was built against), Foundry *adds* the 232 missing items.

---

## 3. TheCrownedPanda/Pokemon5e-Tools-Module (v0.11.0)

Requires Foundry 13+, dnd5e 5.x, and the `pokemon5e` module.

### Scripts

| Script | What it does | Foundry APIs to replace |
| --- | --- | --- |
| `generator.js` | **Pure.** Encounter generation ported from Poke5e: 2018 XP matrix and 2024 formula, XP budget (`levels × 50 × (1 + 0.1 per extra Pokémon) × difficulty`), difficulty labels, pool filter (biome, type, region native/found-in, SR range), guaranteed Pokémon, limit, shiny roll | `Roll` (replace with app dice) |
| `scaling.js` | Sets level and HP, picks up to 4 moves from the species' level list (TM/egg ignored), one random ability | `fromUuid`, `foundry.utils.deepClone`; parses actor biography → use `pokemon.json` directly |
| `fakemon.js` | Optional Fakémon in the pool (Poke5e "official" Fakémon + custom bestiary actors) | `game.packs`, `game.settings`, `getRoute` |
| `encounter-app.js` | UI; places generated actors in folders, shiny odds setting (default 1/100) | ApplicationV2, `game.actors/folders/scenes`, `ui.notifications` |
| `loot-logic.js` | **Pure.** Weighted loot by item category (compendium folders), biome affinity weighting, rarity, row locking | `Roll` |
| `loot-app.js` | UI, give-to-character | ApplicationV2, `Item.implementation`, `game.actors` |
| `shop-logic.js` | **Pure.** Kanto Poké Mart presets, Celadon Dept. Store floors, random mart, custom shop, name aliases, TM lookup by move | none |
| `shop-app.js` | UI, price edit, sell for gp, saved custom shops | `game.settings`, `game.actors`, ApplicationV2 |
| `pokedex-logic.js` | **Pure.** Per-user `{ seen, caught }` with shiny + timestamp, rarity from SR bands, habitat summary | none |
| `pokedex-app.js` | UI, DM edit/clear per user | `game.users`, `DialogV2`, ApplicationV2 |
| `main.js` | Settings registration, hooks, scene controls, clean-up of unowned generated Pokémon | `Hooks`, `game.settings.register`, `game.user.isGM` |

Mapping in this app: Foundry `game.settings` → campaign settings table; actors → `pokemon_instances`/`trainers` rows; `game.users` → campaign members; ApplicationV2 → Svelte routes; `Roll` → `$lib/dnd/dice`.

### Data files

- `data/species.json`: `{ source, biomes[25], species[1144]: { id, name, actors[], type[], sr, minLevel, biomes[], native, regions[], shiny }, shinyBaseUrl }` — a slice of Poke5e's `pokemon.json`, redundant with it.
- `data/pokedex.json`: `{ source, baseUrl, biomes{}, abilities{id: {n, d}}, moves{id: name}, species[1151] }` — compact copy of Poke5e species for the Pokédex UI.
- Loot weights and shop stock are **in code** (`loot-logic.js`, `shop-logic.js`), not in `data/`.

### Licences

- `LICENSE`: **ISC**, Copyright (c) 2026 TheCrownedPanda.
- `LICENSE-poke5e.txt`: copy of Poke5e's ISC notice (Copyright (c) 2021 Timothy Foster) covering the ported encounter algorithm and species/biome/region data.

### Images

Loads Pokédex and shiny art from `https://poke5e.app/assets/pokemon/<id>/main(-shiny).png` at runtime. In this app those same files are already local in `static/assets/pokemon/`, so no copying is needed; Fakémon art stays in `static/unofficial/` with its `attribution.json`.

---

## 4. Credits sources found in the repos

- Poke5e: site by Auroratide (Timothy Foster); "content by the community". No individual rule authors are named in the repo.
- Fakémon art (`static/unofficial/*/attribution.json`): Nyjee (Aereon), DayBreakMachine (Belseraph), SplatterParrot (Brawleon, Pesteon, Toxeon), Unknown / pokemonpics101 (Drakeon), u/salomestrange (Droideon), Wabatte-Meru (Eeveon, Specteon, Terreon), badafra (Minereon), Ryan James Elegado Valdez (Rookite).
- Sprite source: PokéAPI.
- Foundry module: Moge and Missing Glitch (leads); Auroratide, Vik DaBom, Kytako, Estratega583, Darkizard (contributors). MIT.
- Tools module: TheCrownedPanda. ISC.
